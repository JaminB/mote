//! The whole page<->bridge surface: token-guarded routes on loopback. See `API.md`.
//!   POST   /{token}/t                     magnet | .torrent URL | .torrent bytes -> metadata
//!   GET    /{token}/state                 cache usage, keep dir, every known torrent
//!   GET    /{token}/t/{hash}/{i}          file bytes (Range ok, ?dl=1 -> attachment, ?peek=1 -> a read
//!                                         for tags and covers that never makes the file "watched")
//!   GET    /{token}/t/{hash}/{i}/have     byte ranges verified on disk
//!   PUT    /{token}/t/{hash}/mode         {"mode": "stream"|"warm"|"keep"} for every file
//!   PUT    /{token}/t/{hash}/{i}/mode     same, one file
//!   DELETE /{token}/t/{hash}              forget (?scope=cache: drop cached data only;
//!                                         kept files need ?kept=delete|leave)
//!   DELETE /{token}/t/{hash}/{i}/kept     delete one kept file
//!   GET    /{token}/events                SSE, 1 Hz stats for every loaded torrent (+ "_lib": rev)
//!   POST   /{token}/library               {"full", "items"}: merge the page's library documents
//!   GET    /{token}/library?since=&att=   documents changed after a rev
//!   GET    /{token}/library/{id}          one stored document
//!   POST   /{token}/fetch                 outbound HTTP for plugins (public addresses only, see netguard.rs)
//!   POST   /{token}/lan/ssdp              find media renderers on the LAN (media search targets only)
//!   POST   /{token}/t/{hash}/{i}/ticket   tokenless stream URL for one file (--lan only)
//!   DELETE /{token}/ticket/{ticket}       revoke it
//!   GET    /{token}/plugins               stored plugin packages
//!   PUT|GET|DELETE /{token}/plugins/{id}  one package (validated zip, opaque to the bridge)
//!   GET    /{token}/bridge                this bridge: version, uptime, traffic, directories, settings
//!   GET|PUT /{token}/gate                 may torrents and plugins send anything (egress/); changed on this computer only
//!   POST   /{token}/gate/test             tries a proxy out, stores nothing; on this computer only
//!   POST   /{token}/proxy/test            is there a proxy at these addresses? for a plugin; on this computer only
//!   PUT    /{token}/settings              change settings (a closed set of checked fields, settings.rs)
//!   PUT    /{token}/door                  may browsers here find this bridge by themselves (door.rs)
//!   POST   /{token}/restart               shut down cleanly and start this program again, still paired
//!   POST   /{token}/quit                  shut down cleanly, like Ctrl+C
//!   POST   /{token}/update                update the installed program (signed releases only, update.rs)
//!   POST   /{token}/pairing/rotate        a new token: every page pairs again
//!   PUT    /{token}/t/{hash}/watched      files watched to the end, or not (store/watched.rs)
//!   PUT    /{token}/viewing               this page's viewing lease: what its players show (viewers.rs)
//!   GET|PUT /{token}/share                sharing this bridge's list with other bridges (share.rs)
//!   POST   /{token}/share/links           a new share link (at most 8)
//!   DELETE /{token}/share/links/{id}      revoke one
//!   GET|POST /{token}/remotes             other bridges this one connects to (remotes.rs)
//!   POST   /{token}/remotes/play          open another bridge's play link (playlink.rs)
//!   PUT|DELETE /{token}/remotes/{id}      rename, forget
//!   GET    /{token}/remotes/{id}/list     that bridge's list, asked for and checked
//!   GET|POST /{token}/remotes/{id}/wants  what this bridge asked that one to download; ask it for more
//!   DELETE /{token}/remotes/{id}/wants/{rid}  take a request back
//!   GET|PUT /{token}/nearby               bridges nearby: visibility, requests, who is allowed (nearby.rs)
//!   POST   /{token}/nearby/search         look for bridges on this network
//!   POST   /{token}/nearby/ask            ask one that was found; DELETE /nearby/ask/{id} stops asking
//!   POST   /{token}/nearby/answer         allow or deny a request
//!   POST   /{token}/nearby/confirm        the other screen says "linked": the other direction counts, or not
//!   DELETE /{token}/nearby/pairs/{pid}    take access away; /nearby/blocked/{bid}: unblock
//!   PUT    /{token}/nearby/pairs/{pid}    let it stream from this one, or not: {"stream": bool};
//!                                         a new pair was seen: {"seen": true}
//!   PUT    /{token}/nearby/own/{id}      whose a linked device is, and what that opens: {"own": "mine" or "other"}
//!   DELETE /{token}/nearby/homes/{id}     forget a network this bridge is found on without an end
//!   GET    /{token}/sync                  linked Motes that keep in step (instep_run.rs); PUT /sync/{id} turns it
//!                                         on or off, POST /sync/{id}/back puts back what it removed here
//!   GET    /{token}/told                  what linked Motes ended, and who was told of changes here (nudge.rs);
//!                                         POST /told/seen: the owner has read these
//!   GET|HEAD /s/{ticket}/{name}           the one route without the token: a ticket's file,
//!                                         --lan only, IPv4-literal Host, private/loopback peer
//!
//! The share listener (only while sharing is on) is another router (`share_router`) with exactly eight
//! routes: GET|HEAD /guest/{key}/list, POST /knock, GET|HEAD /pair/{pid}/list, for a pair the
//! owner lets stream GET /pair/{pid}/have/{tid} and GET /pair/{pid}/piece/{tid}/{index}
//! (`relay_host.rs`: whole verified pieces, sealed), and, each with a switch of its own, POST /pair/{pid}/want
//! (`want_host.rs`) and POST /pair/{pid}/sync (`instep_run.rs`). POST /pair/{pid}/nudge (`nudge.rs`): "ask me now". A link's guest gets the list, never data.

use crate::{
    cache::Mode,
    steady::Why,
    store::{self, Fail, KeptAction, Tracked},
    App,
};
use axum::{
    body::{Body, Bytes},
    extract::DefaultBodyLimit,
    extract::{ConnectInfo, Path, Query, RawQuery, Request, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode},
    middleware::{from_fn_with_state, Next},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    routing::{delete, get, post, put},
    Json, Router,
};
use librqbit::dht::Id20;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::SeekFrom,
    net::{Ipv4Addr, SocketAddr},
    str::FromStr,
    sync::{atomic::Ordering, Arc, Mutex},
    time::Duration,
};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeek, AsyncSeekExt};
use tokio_stream::{wrappers::IntervalStream, StreamExt};
use tokio_util::io::ReaderStream;
use tower_http::cors::{AllowOrigin, CorsLayer};

type S = State<Arc<App>>;

trait ReadSeek: AsyncRead + AsyncSeek + Unpin + Send {}
impl<T: AsyncRead + AsyncSeek + Unpin + Send> ReadSeek for T {}

pub fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

/// The headers an allowed page reads answers by: they name the origin that asked, never `*`, and say
/// that the answer depends on it (`Vary`).
fn cors(allowed: impl Fn(&str) -> bool + Clone + Send + Sync + 'static) -> CorsLayer {
    CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(move |o: &HeaderValue, _| {
            o.to_str().is_ok_and(&allowed)
        }))
        .allow_methods([Method::GET, Method::POST, Method::PUT, Method::DELETE])
        .allow_headers([header::RANGE, header::CONTENT_TYPE])
        .expose_headers([
            header::CONTENT_RANGE,
            header::CONTENT_LENGTH,
            header::ACCEPT_RANGES,
            header::RETRY_AFTER,
            HeaderName::from_static(X_STATUS),
            HeaderName::from_static(X_URL),
            HeaderName::from_static(X_CTYPE),
            HeaderName::from_static(X_TRUNC),
            HeaderName::from_static(X_DROPPED),
        ])
        .allow_private_network(true)
}

pub fn router(app: Arc<App>) -> Router {
    let a = app.clone();
    let cors = cors(move |o| origin_ok(&a, o));
    let api = Router::new()
        .route("/{token}/t", post(add))
        .route("/{token}/state", get(state))
        .route("/{token}/t/{hash}", axum::routing::delete(remove))
        .route("/{token}/t/{hash}/mode", put(mode_all))
        .route(
            "/{token}/t/{hash}/pause",
            post(pause_torrent).layer(DefaultBodyLimit::max(NO_BODY_LIMIT)),
        )
        .route(
            "/{token}/t/{hash}/resume",
            post(resume_torrent).layer(DefaultBodyLimit::max(NO_BODY_LIMIT)),
        )
        .route(
            "/{token}/t/{hash}/{idx}/pause",
            post(pause_file).layer(DefaultBodyLimit::max(NO_BODY_LIMIT)),
        )
        .route(
            "/{token}/t/{hash}/{idx}/resume",
            post(resume_file).layer(DefaultBodyLimit::max(NO_BODY_LIMIT)),
        )
        .route("/{token}/downloads", get(downloads_get))
        .route(
            "/{token}/downloads/stop",
            post(downloads_stop).layer(DefaultBodyLimit::max(STOP_BODY_LIMIT)),
        )
        .route(
            "/{token}/downloads/resume",
            post(downloads_resume).layer(DefaultBodyLimit::max(NO_BODY_LIMIT)),
        )
        .route("/{token}/t/{hash}/{idx}/have", get(have))
        .route(
            "/{token}/t/{hash}/watched",
            put(tell_watched).layer(DefaultBodyLimit::max(store::watched::BODY_LIMIT)),
        )
        .route("/{token}/t/{hash}/{idx}/mode", put(mode_one))
        .route(
            "/{token}/t/{hash}/{idx}/kept",
            axum::routing::delete(remove_kept),
        )
        .route("/{token}/events", get(events))
        .route(
            "/{token}/library",
            post(library_push)
                .get(library_get)
                .layer(DefaultBodyLimit::max(crate::library::MAX_BODY)),
        )
        .route("/{token}/library/{id}", get(library_one))
        .route(
            "/{token}/fetch",
            post(fetch).layer(DefaultBodyLimit::max(FETCH_BODY_LIMIT)),
        )
        .route("/{token}/lan/ssdp", post(ssdp_discover))
        .route("/{token}/t/{hash}/{idx}/ticket", post(ticket_issue))
        .route("/{token}/ticket/{ticket}", delete(ticket_revoke))
        .route("/{token}/plugins", get(plugins_list))
        .route(
            "/{token}/plugins/{id}",
            put(plugin_put)
                .get(plugin_get)
                .delete(plugin_delete)
                .layer(DefaultBodyLimit::max(crate::plugins::MAX_ZIP + 1)),
        )
        .route("/{token}/bridge", get(bridge_info))
        .route(
            "/{token}/gate",
            get(gate_get)
                .put(gate_put)
                .layer(DefaultBodyLimit::max(crate::egress::BODY_LIMIT))
                .layer(axum::middleware::map_response(no_store)),
        )
        .route(
            "/{token}/gate/test",
            post(gate_test)
                .layer(DefaultBodyLimit::max(crate::egress::BODY_LIMIT))
                .layer(axum::middleware::map_response(no_store)),
        )
        .route(
            "/{token}/proxy/test",
            post(proxy_test)
                .layer(DefaultBodyLimit::max(crate::egress::finder::BODY_LIMIT))
                .layer(axum::middleware::map_response(no_store)),
        )
        .route(
            "/{token}/health",
            post(health).layer(DefaultBodyLimit::max(crate::health::BODY_LIMIT)),
        )
        .route(
            "/{token}/settings",
            put(settings_put).layer(DefaultBodyLimit::max(SETTINGS_BODY_LIMIT)),
        )
        .route(
            "/{token}/door",
            put(door_put).layer(DefaultBodyLimit::max(crate::door::BODY_LIMIT)),
        )
        .route("/{token}/restart", post(restart))
        .route(
            "/{token}/quit",
            post(quit).layer(DefaultBodyLimit::max(NO_BODY_LIMIT)),
        )
        .route(
            "/{token}/update",
            post(update).layer(DefaultBodyLimit::max(NO_BODY_LIMIT)),
        )
        .route(
            "/{token}/pairing/rotate",
            post(pairing_rotate).layer(DefaultBodyLimit::max(NO_BODY_LIMIT)),
        )
        .route(
            "/{token}/viewing",
            put(viewing).layer(DefaultBodyLimit::max(crate::viewers::BODY_LIMIT)),
        )
        .route("/{token}/share", get(share_get).put(share_put))
        .route(
            "/{token}/share/links",
            post(share_link_new).layer(DefaultBodyLimit::max(REMOTE_BODY_LIMIT)),
        )
        .route("/{token}/share/links/{id}", delete(share_link_revoke))
        .route(
            "/{token}/remotes",
            get(remotes_list)
                .post(remotes_add)
                .layer(DefaultBodyLimit::max(REMOTE_BODY_LIMIT)),
        )
        .route(
            "/{token}/remotes/play",
            post(remotes_play).layer(DefaultBodyLimit::max(REMOTE_BODY_LIMIT)),
        )
        .route(
            "/{token}/remotes/{id}",
            put(remotes_rename)
                .delete(remotes_remove)
                .layer(DefaultBodyLimit::max(REMOTE_BODY_LIMIT)),
        )
        .route("/{token}/remotes/{id}/list", get(remotes_relay_list))
        .route(
            "/{token}/remotes/{id}/wants",
            get(there_look)
                .post(there_ask)
                .layer(DefaultBodyLimit::max(REMOTE_BODY_LIMIT)),
        )
        .route("/{token}/remotes/{id}/wants/{rid}", delete(there_drop))
        .route(
            "/{token}/nearby",
            get(nearby_get)
                .put(nearby_put)
                .layer(DefaultBodyLimit::max(REMOTE_BODY_LIMIT)),
        )
        .route(
            "/{token}/nearby/search",
            post(nearby_search).layer(DefaultBodyLimit::max(NO_BODY_LIMIT)),
        )
        .route(
            "/{token}/nearby/ask",
            post(nearby_ask).layer(DefaultBodyLimit::max(REMOTE_BODY_LIMIT)),
        )
        .route("/{token}/nearby/ask/{id}", delete(nearby_ask_stop))
        .route(
            "/{token}/nearby/answer",
            post(nearby_answer).layer(DefaultBodyLimit::max(REMOTE_BODY_LIMIT)),
        )
        .route(
            "/{token}/nearby/confirm",
            post(nearby_confirm).layer(DefaultBodyLimit::max(REMOTE_BODY_LIMIT)),
        )
        .route(
            "/{token}/nearby/pairs/{pid}",
            delete(nearby_unpair).put(nearby_pair_put),
        )
        .route(
            "/{token}/nearby/own/{id}",
            put(nearby_own).layer(DefaultBodyLimit::max(REMOTE_BODY_LIMIT)),
        )
        .route("/{token}/nearby/homes/{id}", delete(nearby_home_forget))
        .route("/{token}/nearby/blocked/{bid}", delete(nearby_unblock))
        .route("/{token}/sync", get(sync_get))
        .route(
            "/{token}/sync/{id}/back",
            post(sync_back).layer(DefaultBodyLimit::max(REMOTE_BODY_LIMIT)),
        )
        .route(
            "/{token}/sync/{id}",
            put(sync_put).layer(DefaultBodyLimit::max(REMOTE_BODY_LIMIT)),
        )
        .route("/{token}/told", get(told_get))
        .route(
            "/{token}/told/seen",
            post(told_seen).layer(DefaultBodyLimit::max(REMOTE_BODY_LIMIT)),
        )
        .route("/{token}/wants", get(wants_get))
        .route(
            "/{token}/wants/seen",
            post(wants_seen).layer(DefaultBodyLimit::max(NO_BODY_LIMIT)),
        )
        .route(
            "/{token}/wants/{id}",
            post(want_answer)
                .delete(want_remove)
                .layer(DefaultBodyLimit::max(REMOTE_BODY_LIMIT)),
        )
        .route("/{token}/t/{hash}/{idx}", get(file));
    #[cfg(feature = "networks")]
    let api = crate::net::api::join(api, &app);
    let api = api
        .layer(from_fn_with_state(app.clone(), guard))
        .layer(cors); // outermost: answers preflights itself

    // Merged after the guard and CORS layers, so neither applies (see the test
    // `routes_merged_after_a_layer_skip_it`): the one tokenless route, for a media renderer on the
    // LAN, with its own checks (`ticket_stream`) and no CORS headers at all.
    let stream = Router::new().route("/s/{ticket}/{name}", get(ticket_stream));
    api.merge(stream).with_state(app)
}

/// Host must be loopback; with --lan also a bare IPv4 literal (never a hostname, which is what DNS rebinding needs).
fn host_allowed(host: &str, port: u16, lan: bool) -> bool {
    if host == format!("127.0.0.1:{port}") || host == format!("localhost:{port}") {
        return true;
    }
    lan && host
        .strip_suffix(&format!(":{port}"))
        .is_some_and(|h| h.parse::<std::net::Ipv4Addr>().is_ok())
}

/// The page's origin: one of the configured ones, whole; with --lan also the same scheme/port served from an IPv4 literal.
fn origin_ok(app: &App, origin: &str) -> bool {
    origin_allowed(origin, &app.origins, app.lan, app.site_port)
}

fn origin_allowed(origin: &str, sites: &[String], lan: bool, site_port: Option<u16>) -> bool {
    if sites.iter().any(|s| s == origin) {
        return true;
    }
    if !lan {
        return false;
    }
    let Some(rest) = origin.strip_prefix("http://") else {
        return false;
    };
    let Some((h, p)) = rest.rsplit_once(':') else {
        return false;
    };
    h.parse::<std::net::Ipv4Addr>().is_ok()
        && site_port.is_some()
        && p.parse::<u16>().ok() == site_port
}

/// Host must be our loopback address (DNS-rebinding), Origin (if any) must be the page, token in path.
async fn guard(State(app): S, req: Request, next: Next) -> Response {
    let gate = Gate {
        port: app.port,
        lan: app.lan,
        sites: &app.origins,
        site_port: app.site_port,
        token: &app.token,
    };
    if let Err(code) = gate.check(req.headers(), req.uri().path()) {
        return code.into_response();
    }
    app.seen.store(now(), Ordering::Relaxed);
    next.run(req).await
}

/// What the guard checks a request against.
struct Gate<'a> {
    port: u16,
    lan: bool,
    sites: &'a [String],
    site_port: Option<u16>,
    token: &'a str,
}

impl Gate<'_> {
    fn check(&self, h: &HeaderMap, path: &str) -> Result<(), StatusCode> {
        let host = h
            .get(header::HOST)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        if !host_allowed(host, self.port, self.lan) {
            return Err(StatusCode::FORBIDDEN);
        }
        // a browser sends one: of two, the one checked here need not be the one read elsewhere
        if h.get_all(header::ORIGIN).iter().count() > 1 {
            return Err(StatusCode::FORBIDDEN);
        }
        if let Some(o) = h.get(header::ORIGIN) {
            if !o
                .to_str()
                .is_ok_and(|o| origin_allowed(o, self.sites, self.lan, self.site_port))
            {
                return Err(StatusCode::FORBIDDEN);
            }
        }
        if path.split('/').nth(1) != Some(self.token) {
            return Err(StatusCode::NOT_FOUND);
        }
        Ok(())
    }
}

pub(crate) fn err(code: StatusCode, m: impl ToString) -> Response {
    (code, m.to_string()).into_response()
}

impl IntoResponse for Fail {
    fn into_response(self) -> Response {
        match self {
            Fail::BadRequest(m) => err(StatusCode::BAD_REQUEST, m),
            Fail::NotFound(m) => err(StatusCode::NOT_FOUND, m),
            Fail::Conflict(m) => err(StatusCode::CONFLICT, m),
            Fail::Upstream(m) => err(StatusCode::GATEWAY_TIMEOUT, m),
            Fail::Internal(m) => err(StatusCode::INTERNAL_SERVER_ERROR, m),
            Fail::Busy(m) => err(StatusCode::SERVICE_UNAVAILABLE, m),
        }
    }
}

/// Lowercase 40-hex info-hash; anything else is refused before it can name a directory.
pub(crate) fn parse_hash(s: &str) -> Result<(Id20, String), Response> {
    let id = Id20::from_str(s).map_err(|_| err(StatusCode::BAD_REQUEST, "bad info-hash"))?;
    Ok((id, id.as_string()))
}

/// `?bg=1`: the page's background resolve, which waits while a stream plays (503).
/// `?trackers=1`: only a known torrent's trackers added (the page's own copy brought back).
async fn add(State(app): S, Query(q): Query<HashMap<String, String>>, body: Bytes) -> Response {
    let r = if q.contains_key("trackers") {
        store::add_trackers(&app, &body).await
    } else {
        store::add(&app, &body, q.contains_key("bg")).await
    };
    match r {
        Ok(v) => Json(v).into_response(),
        Err(e) => e.into_response(),
    }
}

// ---- "fetching now" (downloads.rs): a hash and an index from the bridge's own index, no body. ----

fn json_str(s: Arc<str>) -> Response {
    (
        [(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        )],
        s.to_string(),
    )
        .into_response()
}

async fn downloads_get(State(app): S) -> Response {
    let s = app.downloads.lock().unwrap().clone();
    json_str(s)
}

async fn hold_route(
    app: Arc<App>,
    hash: &str,
    idx: Option<usize>,
    body: &[u8],
    pause: bool,
) -> Response {
    if !body.is_empty() {
        return err(StatusCode::BAD_REQUEST, "no body");
    }
    let (_, hx) = match parse_hash(hash) {
        Ok(h) => h,
        Err(r) => return r,
    };
    let r = if pause {
        store::pause_files(&app, &hx, idx).await
    } else {
        store::resume_files(&app, &hx, idx).await
    };
    match r {
        Ok(v) => Json(v).into_response(),
        Err(e) => e.into_response(),
    }
}

async fn pause_torrent(
    State(app): S,
    Path((_t, hash)): Path<(String, String)>,
    body: Bytes,
) -> Response {
    hold_route(app, &hash, None, &body, true).await
}

async fn resume_torrent(
    State(app): S,
    Path((_t, hash)): Path<(String, String)>,
    body: Bytes,
) -> Response {
    hold_route(app, &hash, None, &body, false).await
}

async fn pause_file(
    State(app): S,
    Path((_t, hash, idx)): Path<(String, String, usize)>,
    body: Bytes,
) -> Response {
    hold_route(app, &hash, Some(idx), &body, true).await
}

async fn resume_file(
    State(app): S,
    Path((_t, hash, idx)): Path<(String, String, usize)>,
    body: Bytes,
) -> Response {
    hold_route(app, &hash, Some(idx), &body, false).await
}

async fn downloads_stop(State(app): S, body: Bytes) -> Response {
    let ask = stop_ask(&body);
    let v = match ask {
        Some(StopAsk::All) => {
            #[cfg(feature = "networks")]
            {
                // the torrents first, and neither waits for the other or for the disk
                let nets = async { app.net.hold_all(true) };
                tokio::join!(store::stop_all(&app), nets);
                store::refresh_downloads(&app)
            }
            #[cfg(not(feature = "networks"))]
            store::stop_all(&app).await
        }
        Some(StopAsk::Unwatched) => {
            #[cfg(feature = "networks")]
            {
                let nets = async { crate::net::api::stop_unwatched(&app) };
                let (mut of, count) = tokio::join!(store::stop_unwatched(&app), nets);
                let mut v = store::refresh_downloads(&app);
                for k in ["paused", "pausedLater"] {
                    v[k] = of[k].take();
                }
                count(&mut v);
                v
            }
            #[cfg(not(feature = "networks"))]
            store::stop_unwatched(&app).await
        }
        None => {
            return err(
                StatusCode::BAD_REQUEST,
                r#"no body, or {"except":"watched"}"#,
            )
        }
    };
    Json(v).into_response()
}

#[derive(Debug, PartialEq, Eq)]
enum StopAsk {
    All,
    Unwatched,
}

fn stop_ask(body: &[u8]) -> Option<StopAsk> {
    if body.is_empty() {
        return Some(StopAsk::All);
    }
    let v: Value = serde_json::from_slice(body).ok()?;
    (v == json!({ "except": "watched" })).then_some(StopAsk::Unwatched)
}

async fn downloads_resume(State(app): S, body: Bytes) -> Response {
    if !body.is_empty() {
        return err(StatusCode::BAD_REQUEST, "no body");
    }
    #[cfg(feature = "networks")]
    app.net.hold_all(false);
    match store::resume_all(&app).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => e.into_response(),
    }
}

async fn state(State(app): S) -> Response {
    let now = std::time::Instant::now();
    if let Some(s) = &app.space {
        s.refresh(now);
    }
    let mut v = store::state_json(&app);
    crate::space::put(&mut v, app.space.as_ref(), now);
    Json(v).into_response()
}

pub(crate) fn parse_mode(body: &[u8]) -> Result<Mode, Response> {
    serde_json::from_slice::<Value>(body)
        .ok()
        .and_then(|v| v.get("mode").and_then(|m| m.as_str()).and_then(Mode::parse))
        .ok_or_else(|| {
            err(
                StatusCode::BAD_REQUEST,
                r#"body must be {"mode":"stream"|"warm"|"keep"}"#,
            )
        })
}

async fn mode_all(
    State(app): S,
    Path((_t, hash)): Path<(String, String)>,
    body: Bytes,
) -> Response {
    set_mode(&app, &hash, None, &body).await
}

async fn mode_one(
    State(app): S,
    Path((_t, hash, idx)): Path<(String, String, usize)>,
    body: Bytes,
) -> Response {
    set_mode(&app, &hash, Some(idx), &body).await
}

async fn set_mode(app: &Arc<App>, hash: &str, idx: Option<usize>, body: &[u8]) -> Response {
    let (_, hx) = match parse_hash(hash) {
        Ok(h) => h,
        Err(r) => return r,
    };
    let mode = match parse_mode(body) {
        Ok(m) => m,
        Err(r) => return r,
    };
    match store::set_mode(app, &hx, idx, mode).await {
        Ok(v) => Json(v).into_response(),
        Err(e) => e.into_response(),
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum DeleteWhat {
    Forget(Option<KeptAction>),
    CacheOnly,
}

/// `scope=cache` drops cached data only; otherwise forget, with `kept=delete|leave` when
/// the torrent has kept files.
pub(crate) fn delete_what(q: &HashMap<String, String>) -> Result<DeleteWhat, &'static str> {
    let kept = match q.get("kept").map(String::as_str) {
        None => None,
        Some("delete") => Some(KeptAction::Delete),
        Some("leave") => Some(KeptAction::Leave),
        Some(_) => return Err("kept must be delete or leave"),
    };
    match q.get("scope").map(String::as_str) {
        None | Some("all") => Ok(DeleteWhat::Forget(kept)),
        Some("cache") if kept.is_none() => Ok(DeleteWhat::CacheOnly),
        Some("cache") => Err("scope=cache never touches kept files"),
        Some(_) => Err("scope must be cache or all"),
    }
}

async fn remove(
    State(app): S,
    Path((_t, hash)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let (_, hx) = match parse_hash(&hash) {
        Ok(h) => h,
        Err(r) => return r,
    };
    let res = match delete_what(&q) {
        Err(m) => return err(StatusCode::BAD_REQUEST, m),
        Ok(DeleteWhat::CacheOnly) => store::drop_cache(&app, &hx).await,
        Ok(DeleteWhat::Forget(k)) => store::forget(&app, &hx, k).await,
    };
    match res {
        Ok(()) => {
            // one torrent less leaves the limit: the owner made room for another
            if cache_cleared(&app) {
                limit_again(&app);
            }
            StatusCode::NO_CONTENT.into_response()
        }
        Err(e) => e.into_response(),
    }
}

async fn remove_kept(
    State(app): S,
    Path((_t, hash, idx)): Path<(String, String, usize)>,
) -> Response {
    let (_, hx) = match parse_hash(&hash) {
        Ok(h) => h,
        Err(r) => return r,
    };
    match store::delete_kept(&app, &hx, idx).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => e.into_response(),
    }
}

/// Library routes need the data directory; without one they are 409.
fn library(app: &App) -> Result<&crate::library::Library, Response> {
    app.library.as_ref().ok_or_else(|| {
        err(
            StatusCode::CONFLICT,
            "library sync needs the bridge's data directory: this bridge runs with --no-cache \
             (or another bridge is using the data directory)",
        )
    })
}

fn json_bytes(b: Vec<u8>) -> Response {
    (
        [(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        )],
        b,
    )
        .into_response()
}

async fn library_push(State(app): S, body: Bytes) -> Response {
    let lib = match library(&app) {
        Ok(l) => l,
        Err(r) => return r,
    };
    match crate::instep_run::push(&app, lib, &body) {
        Ok(b) => json_bytes(b),
        Err(m) => err(StatusCode::BAD_REQUEST, m),
    }
}

async fn library_get(State(app): S, Query(q): Query<HashMap<String, String>>) -> Response {
    let lib = match library(&app) {
        Ok(l) => l,
        Err(r) => return r,
    };
    match crate::library::parse_query(
        q.get("since").map(String::as_str),
        q.get("att").map(String::as_str),
    ) {
        Ok((since, att)) => json_bytes(lib.changes(since, att)),
        Err(m) => err(StatusCode::BAD_REQUEST, m),
    }
}

async fn library_one(State(app): S, Path((_t, id)): Path<(String, String)>) -> Response {
    let lib = match library(&app) {
        Ok(l) => l,
        Err(r) => return r,
    };
    if !crate::library::id_ok(&id) {
        return err(StatusCode::BAD_REQUEST, "bad library id");
    }
    match lib.one(&id) {
        Some(d) => json_bytes(d.into_bytes()),
        None => err(StatusCode::NOT_FOUND, "no such document"),
    }
}

/// What the page says was watched to its end, or is not watched after all (`store/watched.rs`).
async fn tell_watched(
    State(app): S,
    Path((_t, hash)): Path<(String, String)>,
    body: Bytes,
) -> Response {
    use store::watched::{held_open, parse_told};
    let (id, _) = match parse_hash(&hash) {
        Ok(h) => h,
        Err(r) => return r,
    };
    let told = match parse_told(&body) {
        Ok(t) => t,
        Err(m) => return err(StatusCode::BAD_REQUEST, m),
    };
    let done = app
        .store
        .tell_watched(id, &told, now(), |i| held_open(&app, id, i));
    match done {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => e.into_response(),
    }
}

async fn have(State(app): S, Path((_t, hash, idx)): Path<(String, String, usize)>) -> Response {
    let (_, hx) = match parse_hash(&hash) {
        Ok(h) => h,
        Err(r) => return r,
    };
    match store::have_ranges(&app, &hx, idx) {
        Ok(v) => Json(v).into_response(),
        Err(e) => e.into_response(),
    }
}

pub(crate) async fn file(
    State(app): S,
    Path((_t, hash, idx)): Path<(String, String, usize)>,
    Query(q): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    let (id, hx) = match parse_hash(&hash) {
        Ok(h) => h,
        Err(r) => return r,
    };
    let how = if q.contains_key("peek") {
        Reader::Peek
    } else {
        Reader::Page
    };
    serve(app, id, hx, idx, &headers, q.contains_key("dl"), how).await
}

/// Who reads: a page's player, a page reading inside the file (`?peek=1`), or a LAN renderer.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Reader {
    Page,
    Peek,
    Renderer,
}

/// File bytes with Range support: the page's stream route and the ticket route share this.
/// `renderer`: a LAN device reading through a ticket; its reads keep the bridge "in touch"
/// (the page may be closed while the TV plays) and it gets the DLNA streaming headers.
async fn serve(
    app: Arc<App>,
    id: Id20,
    hx: String,
    idx: usize,
    headers: &HeaderMap,
    dl: bool,
    how: Reader,
) -> Response {
    #[cfg(feature = "networks")]
    if app.net.is_item(&hx) {
        return crate::net::api::serve(app, hx, idx, headers, dl, how).await;
    }
    let renderer = how == Reader::Renderer;
    let Some(entry) = app.store.entry(&hx) else {
        return err(StatusCode::NOT_FOUND, "unknown torrent");
    };
    let Some(f) = entry.files.get(idx) else {
        return err(StatusCode::NOT_FOUND, "no such file");
    };
    let fname = f.path.rsplit('/').next().unwrap_or("").to_string();
    if how == Reader::Peek {
        if let Some(f) = store::peek_refused(&app, id, &entry, idx) {
            // While a stream plays, all is stopped or the file is paused, a peek reads only what is on disk.
            return f.into_response();
        }
    }
    // Each librqbit stream holds one of its blocking permits for its whole life: the bridge
    // refuses one over its own cap rather than let reads take every permit (`streams.rs`). A
    // kept file is read from the keep directory and takes none. Refused before `touch`, so a
    // refused read leaves no trace that could start the torrent.
    // Asked once: a kept file deleted meanwhile must not open a librqbit stream without a slot.
    let mut kept_at = app.store.kept_path(f);
    let slot = match crate::streams::admit(
        kept_at.is_some(),
        how == Reader::Peek,
        &app.stream_slots,
        &app.peek_slots,
    ) {
        Ok(s) => s,
        Err(why) => return busy(&why),
    };
    if how != Reader::Peek {
        app.store.touch(&hx);
    }
    let act = app.store.activity(id, idx);
    let tv_read = renderer.then(|| store::RendererRead::new(&act));
    // Held until the reader is registered (or this request ends): a tracker refresh must not
    // take away the handle this request is about to read from.
    let opening = store::Opening::new(&act);

    let mut streamed: Option<(Box<dyn ReadSeek>, u64)> = None;
    if kept_at.is_none() {
        // Trackers this run has not checked are checked first, outside `ops` (3 s at most).
        store::prepare_load(&app, &hx).await;
        // Under `ops` to its end (`with_ops`): it may take the torrent out and load it again, which
        // must end even if this read's client leaves meanwhile; the wait for `ops` does not.
        // One whose data is still being synced after its pause and must be loaded again first waits
        // for that without `ops`.
        let (h2, h3) = (hx.clone(), hx.clone());
        let blocked = move |a: &App| {
            a.store.kept_path_of(&h3, idx).is_none() && store::start_blocked(a, id, Some(idx))
        };
        let opened = store::with_ops_clear(&app, blocked, move |a| async move {
            // A keep move may have ended while this request waited for `ops`: the file is in the
            // keep directory now and its pieces are cleared in the torrent, which would fetch it
            // again. It is read from the keep copy instead.
            if let Some(p) = a.store.kept_path_of(&h2, idx) {
                return Ok((Some(p), None));
            }
            stream_handle(&a, &h2, idx, how)
                .await
                .map(|h| (None, Some(h)))
        })
        .await;
        let handle = match opened {
            Ok((k, h)) => {
                kept_at = k;
                h
            }
            Err(r) => return r,
        };
        if let Some(handle) = handle {
            let s = match handle.stream(idx).await {
                Ok(s) => s,
                Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, e),
            };
            let len = s.len();
            streamed = Some((Box::new(s), len));
        }
    }
    // A kept file is served straight from the keep directory: no torrent, no peers.
    let (reader, len): (Box<dyn ReadSeek>, u64) = match (streamed, &kept_at) {
        (Some(s), _) => s,
        (None, Some(p)) => match tokio::fs::File::open(&p).await {
            Ok(fh) => (Box::new(fh), f.length),
            Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, e),
        },
        (None, None) => return err(StatusCode::INTERNAL_SERVER_ERROR, "no source"),
    };
    let kept = kept_at.is_some();
    let span = match Span::of(headers, len) {
        Ok(s) => s,
        Err(r) => return r,
    };
    let (start, n) = (span.start, span.bytes());
    if how != Reader::Peek {
        app.store.read_by_player(id, idx, start);
        store::asked::played(&app, &hx, idx);
    }
    let mut reader = reader;
    if start > 0 && reader.seek(SeekFrom::Start(start)).await.is_err() {
        return err(StatusCode::INTERNAL_SERVER_ERROR, "seek failed");
    }
    // Register the reader, then select the file and resume the torrent if pieces are missing.
    let tracked = if how == Reader::Peek {
        Tracked::new_peek(reader.take(n), act, kept)
    } else {
        Tracked::new(reader.take(n), act, kept, start)
    };
    // before the plan is made below: with no page in touch it selects nothing for this read otherwise
    let tv = (renderer && !kept).then(|| app.tv_waits.clone());
    let tracked = crate::streams::Waits::new(tracked, tv);
    drop(opening);
    if !kept {
        // to its end like the load above: `apply` may restart or reload the torrent
        store::with_ops(&app, move |a| async move {
            if how != Reader::Peek {
                store::observe(&a);
            }
            store::apply(&a, id).await;
        })
        .await;
    }
    // A read librqbit keeps waiting for 10 minutes is ended unless a viewing lease names the file
    // (watched or held idle): a paused player keeps its read, a read nobody is behind gives its
    // permit back.
    let watched = {
        let a = app.clone();
        let hx = hx.clone();
        move || {
            let v = a.viewers.lock().unwrap().view(now(), &hx, idx);
            v.watch || v.idle
        }
    };
    let guarded = crate::streams::Guarded::new(tracked, slot, crate::streams::STALL, watched);
    deliver(&app, guarded, &fname, &span, dl, renderer, tv_read)
}

/// The part of a file that is asked for.
pub(crate) struct Span {
    status: StatusCode,
    pub(crate) start: u64,
    end: u64,
    len: u64,
}

impl Span {
    pub(crate) fn of(headers: &HeaderMap, len: u64) -> Result<Span, Response> {
        let (status, start, end) = match headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
            None => (StatusCode::OK, 0, len.saturating_sub(1)),
            Some(r) => match parse_range(r, len) {
                Some((s, e)) => (StatusCode::PARTIAL_CONTENT, s, e),
                None => {
                    return Err((
                        StatusCode::RANGE_NOT_SATISFIABLE,
                        [(header::CONTENT_RANGE, format!("bytes */{len}"))],
                    )
                        .into_response())
                }
            },
        };
        Ok(Span {
            status,
            start,
            end,
            len,
        })
    }

    pub(crate) fn bytes(&self) -> u64 {
        if self.len == 0 {
            0
        } else {
            self.end - self.start + 1
        }
    }
}

/// The answer that carries them. `bytes` begins at the span's start and ends with it.
pub(crate) fn deliver(
    app: &Arc<App>,
    bytes: impl AsyncRead + Send + 'static,
    fname: &str,
    span: &Span,
    dl: bool,
    renderer: bool,
    // counted until the answer has ended; an item of a network keeps no such count
    tv_read: Option<store::RendererRead>,
) -> Response {
    let mime = mime_for(fname);
    let chunks = ReaderStream::with_capacity(bytes, 64 * 1024);
    let mut res = if renderer {
        let a = app.clone();
        Response::new(Body::from_stream(chunks.map(move |c| {
            let _open = &tv_read;
            a.seen.store(now(), Ordering::Relaxed);
            c
        })))
    } else {
        Response::new(Body::from_stream(chunks))
    };
    *res.status_mut() = span.status;
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    h.insert(header::CONTENT_LENGTH, span.bytes().into());
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    if span.status == StatusCode::PARTIAL_CONTENT {
        h.insert(
            header::CONTENT_RANGE,
            HeaderValue::from_str(&format!("bytes {}-{}/{}", span.start, span.end, span.len))
                .unwrap(),
        );
    }
    if renderer {
        h.insert(
            HeaderName::from_static("transfermode.dlna.org"),
            HeaderValue::from_static("Streaming"),
        );
        h.insert(
            HeaderName::from_static("contentfeatures.dlna.org"),
            HeaderValue::from_static(
                "DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000",
            ),
        );
    }
    if dl {
        let safe: String = fname
            .chars()
            .map(|c| {
                if c.is_control() || c == '"' || c == '\\' {
                    '_'
                } else {
                    c
                }
            })
            .collect();
        let enc: String = fname
            .bytes()
            .map(|b| {
                if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
                    (b as char).to_string()
                } else {
                    format!("%{b:02X}")
                }
            })
            .collect();
        if let Ok(v) = HeaderValue::from_str(&format!(
            "attachment; filename=\"{safe}\"; filename*=UTF-8''{enc}"
        )) {
            h.insert(header::CONTENT_DISPOSITION, v);
        }
    }
    res
}

/// A read's section under `ops` cancelled (the runtime shutting down): 503.
impl<T> store::Ended for Result<T, Response> {
    fn ended() -> Self {
        Err(err(
            StatusCode::SERVICE_UNAVAILABLE,
            "the bridge is stopping",
        ))
    }
}

/// The handle a stream reads from, loaded and started again as needed. Caller holds `ops`.
async fn stream_handle(
    app: &App,
    hx: &str,
    idx: usize,
    how: Reader,
) -> Result<store::Handle, Response> {
    let h = store::ensure_loaded(app, hx, true, vec![])
        .await
        .map_err(IntoResponse::into_response)?;
    // librqbit stopped it with an error: never waited on. A play (the user's, or a renderer's: any
    // read but a peek) wants it to run, so it is loaded again if its backoff allows, even when
    // that checks all its data; a peek is the page's own and only restarts a cheap one. This
    // request is answered at once either way; within the backoff with when the bridge starts it
    // by itself (`Retry-After`).
    if let Some(why) = store::torrent_error(&h) {
        let asked = if how == Reader::Peek {
            store::Asked::Auto
        } else {
            store::Asked::User
        };
        let r = store::restart_errored(app, &h, asked).await;
        return Err(errored(&why, retry_after(asked, &r)));
    }
    // A paused handle holding a tracker this run refused is loaded again before this read starts
    // it (this request's own `Opening` does not stand in the way; another reader's does, and then
    // the handle is running for that reader already). Which states count is `trackers::action`'s
    // (`At::BeforeStart`): paused, or checking with the paused flag set.
    store::reload_refused(app, h, Some(idx))
        .await
        .map_err(IntoResponse::into_response)
}

/// The answer for a torrent librqbit stopped with an error (0.7.4): `503`, `x-mote-status: error`
/// and its error text, so the page can say why instead of blaming the file's format.
pub(crate) fn errored(why: &str, retry: Option<u64>) -> Response {
    let mut r = (
        StatusCode::SERVICE_UNAVAILABLE,
        [(
            HeaderName::from_static(X_STATUS),
            HeaderValue::from_static("error"),
        )],
        format!("torrent error: {why}"),
    )
        .into_response();
    if let Some(s) = retry {
        r.headers_mut().insert(header::RETRY_AFTER, s.into());
    }
    r
}

/// Seconds to wait before a read that counts as the user's (not a peek) asks again about an errored
/// torrent: within its backoff, until the bridge starts it by itself, whose ask the start then
/// honours (`ErrorRetry::take`), at least 1; just loaded again by this read, `STARTED_RETRY_S`,
/// for the next tick to start it.
fn retry_after(asked: store::Asked, r: &store::Restart) -> Option<u64> {
    match (asked, r) {
        (store::Asked::User, store::Restart::Started) => Some(STARTED_RETRY_S),
        (store::Asked::User, store::Restart::Wait(left)) => {
            Some(left.as_secs() + u64::from(left.subsec_nanos() > 0)).map(|s| s.max(1))
        }
        _ => None,
    }
}

/// `Retry-After` for a read whose torrent it just loaded again after an error: the tick (every 2 s)
/// starts it.
const STARTED_RETRY_S: u64 = 3;

/// Too many reads open at once (`streams.rs`): `503`, `x-mote-status: busy` and why, at once.
pub(crate) fn busy(why: &str) -> Response {
    (
        StatusCode::SERVICE_UNAVAILABLE,
        [(
            HeaderName::from_static(X_STATUS),
            HeaderValue::from_static("busy"),
        )],
        why.to_string(),
    )
        .into_response()
}

/// Content type by extension: just the media a browser can be asked to play or show.
fn mime_for(name: &str) -> &'static str {
    let ext = name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mov" => "video/quicktime",
        "avi" => "video/x-msvideo",
        "ogv" => "video/ogg",
        "ts" | "m2ts" => "video/mp2t",
        "mpg" | "mpeg" => "video/mpeg",
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "weba" => "audio/webm",
        "mka" => "audio/x-matroska",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "vtt" => "text/vtt; charset=utf-8",
        "srt" | "ass" | "ssa" | "sub" | "txt" | "nfo" | "md" | "log" | "cue" => {
            "text/plain; charset=utf-8"
        }
        // Never text/html or image/svg+xml: a torrent must not be able to serve active content from our origin.
        _ => "application/octet-stream",
    }
}

/// "bytes=a-b" | "bytes=a-" | "bytes=-n"  ->  inclusive (start, end)
fn parse_range(r: &str, len: u64) -> Option<(u64, u64)> {
    let spec = r.strip_prefix("bytes=")?.split(',').next()?.trim();
    let (a, b) = spec.split_once('-')?;
    if len == 0 {
        return None;
    }
    let (s, e) = if a.is_empty() {
        let n: u64 = b.parse().ok()?;
        (len.saturating_sub(n), len - 1)
    } else {
        let s: u64 = a.parse().ok()?;
        let e = if b.is_empty() {
            len - 1
        } else {
            b.parse::<u64>().ok()?.min(len - 1)
        };
        (s, e)
    };
    (s <= e && s < len).then_some((s, e))
}

async fn events(
    State(app): S,
) -> Sse<impl tokio_stream::Stream<Item = Result<Event, std::convert::Infallible>>> {
    // what this stream's last message told of each watched torrent's peers
    let mut told = HashMap::<[u8; 20], crate::peers::Told>::new();
    let ticks = IntervalStream::new(tokio::time::interval(Duration::from_secs(1))).map(move |_| {
        app.seen.store(now(), Ordering::Relaxed);
        // so that the next `/state` has it
        if let Some(s) = &app.space {
            s.refresh(std::time::Instant::now());
        }
        let all = app.session.with_torrents(|it| it.map(|(_, h)| h.clone()).collect::<Vec<_>>());
        let watched = app.viewers.lock().unwrap().watched(now());
        let mut before = std::mem::take(&mut told);
        let mut out = serde_json::Map::new();
        for h in all {
            let s = h.stats();
            let (peers, down, up) = s.live.as_ref().map_or((0, 0, 0), |l| {
                (l.snapshot.peer_stats.live, l.download_speed.as_bytes(), l.upload_speed.as_bytes())
            });
            // the bitfield's bytes, not librqbit's counter, which can count a piece twice
            let files = store::file_bytes(&app.session, &h);
            let on_disk: u64 = files.iter().sum();
            let state = store::Run::from(&s.state).name();
            let id = h.info_hash();
            let mut t = json!({
                "peers": peers, "down": down, "up": up, "have": s.progress_bytes, "files": files, "err": s.error,
                "state": state, "onDisk": on_disk, "fromPeers": app.store.fetched(&h), "serving": app.store.serving(id),
            });
            // the peers one by one only for a torrent a page plays now
            if watched.contains(&id.as_string()) {
                let lent = app.pull.lent(&id.0);
                let mut last = before.remove(&id.0).unwrap_or_default();
                if let Some(v) = crate::peers::swarm(&h, lent, &app.peer_ids, &mut last) {
                    t["swarm"] = v;
                    told.insert(id.0, last);
                }
            }
            out.insert(id.as_string(), t);
        }
        // Not an info-hash, so pages that look every key up as a torrent ignore it.
        if let Some(l) = &app.library {
            out.insert("_lib".into(), l.rev().into());
        }
        // How many bridges nearby wait for an answer.
        if let Some(n) = asking(&app) {
            out.insert("_ask".into(), n.into());
        }
        // How many pairs a play link made that the owner has not acknowledged.
        if let Some(n) = &app.nearby {
            out.insert("_new".into(), n.lock().unwrap().new_pairs().into());
        }
        // What other Motes asked for: waiting for the owner, and begun since the owner last looked.
        if let Some(w) = &app.wants {
            let (wait, new) = w.read(|w| w.counts());
            out.insert("_wants".into(), json!({ "wait": wait, "new": new }));
        }
        // What linked Motes ended, and who was told: `GET /told` has it.
        if let Some(t) = &app.told {
            out.insert("_told".into(), t.short());
        }
        out.insert("_gate".into(), app.gate.short());
        #[cfg(feature = "networks")]
        out.insert("_net".into(), app.net.json());
        // "fetching now", as built on the last tick, spliced in without parsing it again.
        let mut s = Value::Object(out).to_string();
        s.pop();
        if s.len() > 1 {
            s.push(',');
        }
        s.push_str("\"_dl\":");
        s.push_str(&app.downloads.lock().unwrap());
        s.push('}');
        Ok(Event::default().data(s))
    });
    Sse::new(ticks).keep_alive(KeepAlive::default())
}

// ---- This bridge: what it is, what it may do, and starting it again. ----

const SETTINGS_BODY_LIMIT: usize = 4096;
const TURNED_OFF: &str = "turned off in the bridge settings";

async fn bridge_info(State(app): S, Own(own): Own) -> Response {
    Json(info_json(&app, own)).into_response()
}

/// Is the page that asks on this computer (`egress::own_computer`)?
pub(crate) struct Own(pub(crate) bool);

impl axum::extract::FromRequestParts<Arc<App>> for Own {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(
        parts: &mut axum::http::request::Parts,
        app: &Arc<App>,
    ) -> Result<Own, Self::Rejection> {
        let peer = parts.extensions.get::<ConnectInfo<SocketAddr>>();
        let text = |k| parts.headers.get(k).and_then(|v| v.to_str().ok());
        Ok(Own(crate::egress::own_computer(
            peer.map(|p| p.0),
            text(header::HOST).unwrap_or(""),
            text(header::ORIGIN),
            |o| origin_allowed(o, &app.origins, app.lan, app.site_port),
        )))
    }
}

async fn gate_get(State(app): S, Own(own): Own) -> Response {
    Json(app.gate.full_now(own).await).into_response()
}

async fn gate_put(State(app): S, Own(own): Own, body: Bytes) -> Response {
    use crate::egress::{parse_ask, Ask, No};
    if !own {
        return jerr(StatusCode::FORBIDDEN, "not-this-computer");
    }
    let Some(ask) = parse_ask(&body) else {
        return jerr(StatusCode::BAD_REQUEST, "bad-body");
    };
    // the pages a new pairing shuts out still have the old token for a moment; they may stop, and open nothing
    let shut_out =
        |app: &App, ask: &Ask| *ask != Ask::Stop(true) && app.next_token.lock().unwrap().is_some();
    if shut_out(&app, &ask) {
        return jerr(StatusCode::CONFLICT, "pairing");
    }
    // numbered here: what follows may start and end in another order
    let n = app.gate.press(&ask);
    // a task of its own: a page that closes does not end it halfway, neither the writing nor the try of a proxy
    let done = tokio::spawn(async move {
        let mut trying = None;
        let mut stored = None;
        if let Ask::Proxy(p) = &ask {
            if let Err(no) = app.gate.may_proxy() {
                return jerr(StatusCode::CONFLICT, no.word());
            }
            trying = Some(app.gate.trying());
            // the way that holds stays as it is until this one has shown what it is
            match app.gate.prove(p, &crate::own_ports(&app)).await {
                None => return jerr(StatusCode::TOO_MANY_REQUESTS, "busy"),
                Some(t) if !t.may_be_stored() => {
                    let mut v = tried_json(&t);
                    v["error"] = "not-stored".into();
                    return (StatusCode::UNPROCESSABLE_ENTITY, Json(v)).into_response();
                }
                Some(t) => stored = Some((p.clone(), t)),
            }
            if shut_out(&app, &ask) {
                return jerr(StatusCode::CONFLICT, "pairing");
            }
        }
        let gate = app.gate.clone();
        let done = match ask {
            Ask::Vpn(id) => gate.hold(&id, n).await,
            // it writes a file
            ask => tokio::task::spawn_blocking(move || gate.carry_out(&ask, n))
                .await
                .unwrap_or(Err(No::NotSaved)),
        };
        drop(trying);
        match done {
            Ok(()) => {
                if let Some((p, t)) = stored {
                    app.gate.reached_in_try(&p, t);
                }
                Json(app.gate.full_now(own).await).into_response()
            }
            Err(no @ No::NotSaved) => jerr(StatusCode::INTERNAL_SERVER_ERROR, no.word()),
            Err(no) => jerr(StatusCode::CONFLICT, no.word()),
        }
    });
    done.await
        .unwrap_or_else(|_| jerr(StatusCode::INTERNAL_SERVER_ERROR, No::NotSaved.word()))
}

fn tried_json(t: &crate::egress::Tried) -> Value {
    json!({ "answers": t.answers, "login": t.login, "check": t.check, "says": t.says(), "reach": t.reach().word(),
        "asked": t.asked() })
}

/// Chrome holds a request back while one to the same address is under way whose answer it might keep: a stop would wait
/// for the try of a proxy.
async fn no_store(mut r: Response) -> Response {
    let h = r.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    r
}

/// The try alone, with the body that would set it.
async fn gate_test(State(app): S, Own(own): Own, body: Bytes) -> Response {
    use crate::egress::{parse_ask, Ask};
    if !own {
        return jerr(StatusCode::FORBIDDEN, "not-this-computer");
    }
    let Some(Ask::Proxy(p)) = parse_ask(&body) else {
        return jerr(StatusCode::BAD_REQUEST, "bad-body");
    };
    match app.gate.prove(&p, &crate::own_ports(&app)).await {
        Some(t) => Json(tried_json(&t)).into_response(),
        None => jerr(StatusCode::TOO_MANY_REQUESTS, "busy"),
    }
}

/// One step of a plugin's search for proxies, at addresses from its lists (`egress::finder`).
async fn proxy_test(State(app): S, Own(own): Own, body: Bytes) -> Response {
    use crate::egress::finder;
    if !own {
        return jerr(StatusCode::FORBIDDEN, "not-this-computer");
    }
    let Some(ask) = finder::parse(&body) else {
        return jerr(StatusCode::BAD_REQUEST, "bad-body");
    };
    let Some(mut book) = app.finder.take() else {
        return jerr(StatusCode::TOO_MANY_REQUESTS, "busy");
    };
    let gate = app.gate.clone();
    // a task of its own: a page that goes away in the middle must not make the bridge forget whom it has asked
    let done = tokio::spawn(async move {
        let (here, sites) = (Arc::new(finder::Here), Arc::new(finder::Ours));
        finder::run(here, sites, &gate, &mut book.1, ask).await
    });
    match done.await {
        Ok(l) => {
            let l: Vec<Value> = l.into_iter().map(finder::Is::to_json).collect();
            Json(json!({ "results": l })).into_response()
        }
        Err(_) => jerr(StatusCode::INTERNAL_SERVER_ERROR, "failed"),
    }
}

/// `/bridge`'s `running`: the settings in effect, and the peers per torrent librqbit was given
/// (the setting held to the open files; `peerLimit` itself stays what was set).
fn running_json(running: &crate::settings::Settings, peers: usize) -> Value {
    let mut r = running.to_json();
    r["peerLimitInEffect"] = json!(peers);
    r
}

/// `/bridge`'s `incoming` (0.8.0): numbers and booleans only. `on`: the setting this run started
/// with; `listening` and `port`: librqbit's listener (`listen`), the one source of truth, so a port
/// that could not be bound reads `on` and not `listening`; `peers`: live peers that connected in
/// (`peers::sample`); `reached`: one has in this run.
fn incoming_json(on: bool, listen: Option<SocketAddr>, peers: u64, reached: bool) -> Value {
    json!({
        "on": on,
        "port": listen.map(|a| a.port()),
        "listening": listen.is_some(),
        "peers": peers,
        "reached": reached || peers > 0,
    })
}

/// `/bridge`'s `traffic`: from librqbit's session snapshot (as JSON) and the peer counters.
fn traffic_json(snap: &Value, peers: &crate::peers::PeersSample) -> Value {
    let mbps = |k: &str| (snap[k]["mbps"].as_f64().unwrap_or(0.0) * 1024.0 * 1024.0) as u64;
    json!({
        "down": mbps("download_speed"),
        "up": mbps("upload_speed"),
        "fetched": snap["counters"]["fetched_bytes"].as_u64().unwrap_or(0),
        "uploaded": snap["counters"]["uploaded_bytes"].as_u64().unwrap_or(0),
        "peers": snap["peers"]["live"].as_u64().unwrap_or(0),
        "connecting": peers.connecting,
        "connects": { "tried": peers.tried(), "made": peers.made() },
    })
}

fn info_json(app: &App, own: bool) -> Value {
    let snap = serde_json::to_value(app.session.stats_snapshot()).unwrap_or(Value::Null);
    let states: Vec<store::Run> = app
        .session
        .with_torrents(|it| it.map(|(_, h)| store::run_of(h)).collect());
    let (loaded, live) = (
        states.len(),
        states.iter().filter(|s| **s == store::Run::Live).count(),
    );
    let known = app.store.index.lock().unwrap().torrents.len();
    let cache_default = cache_default(app);
    let mut running = app.running.lock().unwrap().clone();
    let mut saved = app.settings.as_ref().map(|s| s.lock().unwrap().clone());
    running.share_plugins = tells_plugins(app, None);
    if let Some(s) = &mut saved {
        s.share_plugins = running.share_plugins;
    }
    let pending: Vec<&str> = saved
        .as_ref()
        .map(|s| s.pending(&running))
        .unwrap_or_default()
        .into_iter()
        .filter(|k| !app.locks.names().contains(k))
        .collect();
    let lan_address = app.lan.then(lan_address).flatten().map(|ip| ip.to_string());
    let peers = crate::peers::sample(&app.session, app.incoming_reached.load(Ordering::Relaxed));
    if peers.incoming_seen > 0 {
        app.incoming_reached.store(true, Ordering::Relaxed);
    }
    let incoming = incoming_json(
        running.incoming,
        app.session.listen_addr(),
        peers.incoming,
        app.incoming_reached.load(Ordering::Relaxed),
    );
    #[cfg(feature = "networks")]
    let networks = app.net.ids();
    #[cfg(not(feature = "networks"))]
    let networks: [&str; 0] = [];
    json!({
        "networks": networks,
        "version": env!("CARGO_PKG_VERSION"),
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "pid": std::process::id(),
        "started": app.started,
        "uptime": now().saturating_sub(app.started),
        "site": app.site,
        "origins": app.origins,
        "port": app.port,
        "lan": { "on": app.lan, "address": lan_address, "sitePort": app.site_port },
        "persistent": app.store.persistent,
        "heldBy": app.held_by,
        "dirs": {
            "data": app.store.persistent.then(|| app.store.dirs.data.display().to_string()),
            "cache": app.store.dirs.cache.display().to_string(),
            "keep": app.store.persistent.then(|| app.store.dirs.keep.display().to_string()),
        },
        "cacheLimit": app.store.persistent.then(|| app.store.limit()),
        "cacheDefault": app.store.persistent.then_some(cache_default),
        "traffic": traffic_json(&snap, &peers),
        "torrents": { "known": known, "loaded": loaded, "live": live },
        "renderers": app.renderers.lock().unwrap().len(),
        "tickets": app.tickets.lock().unwrap().len(),
        "settings": saved.as_ref().map(|s| s.to_json()),
        "running": running_json(&running, app.peers),
        "locked": app.locks.names(),
        "pending": pending,
        "live": crate::settings::LIVE,
        "atStart": crate::settings::AT_START,
        "install": install_json(app),
        "update": update_json(app),
        "trackerList": crate::tracklist::info_json(app),
        "incoming": incoming,
        "health": health_json(app),
        "fromMotes": app.pull.bridge_json(),
        // may other Motes be let ask this one to download? null: yes; else why not
        "wants": { "can": wants_can(app).is_none(), "why": wants_can(app) },
        "watched": app.store.marks_id(), // it takes `PUT /t/{hash}/watched`
        "meet": meet_json(app),
        "door": app.door.as_ref().map(|d| d.lock().unwrap().json()),
        "gate": app.gate.full(own),
    })
}

/// `/bridge`'s `meet` (its presence says the bridge has a meeting point, `meet.rs`).
fn meet_json(app: &App) -> Value {
    let (on, open) = (app.meet.lock().unwrap().on(), udp_open(app));
    // the interfaces are read only when that says something
    let reachable =
        on && crate::meet::Here::of(&crate::nearby::ifaces().unwrap_or_default()).reachable();
    let waiting = app.keep.lock().unwrap().udp.waiting(open, reachable);
    app.meet.lock().unwrap().json(mono(app), open, waiting)
}

/// `/bridge`'s `health` (its presence says the bridge answers `POST /health`): the setting, the
/// usable public trackers and of them those that answered when last asked, and the highest rate
/// this bridge measured.
fn health_json(app: &App) -> Value {
    let (usable, answering) = app.health.trackers(&app.store.usable_public());
    json!({
        "on": app.health.on.load(Ordering::Relaxed),
        "trackers": { "usable": usable, "answering": answering },
        "peak": app.store.line_peak(),
    })
}

/// What `POST /health` answers a refused request with.
fn health_refusal(r: crate::healthnet::Refusal) -> (StatusCode, String) {
    use crate::healthnet::Refusal;
    match r {
        Refusal::Off => (StatusCode::FORBIDDEN, TURNED_OFF.to_string()),
        Refusal::Busy => (
            StatusCode::TOO_MANY_REQUESTS,
            format!(
                "at most {} health checks a minute",
                crate::health::CALLS_PER_MIN
            ),
        ),
        Refusal::Stopped => (
            StatusCode::SERVICE_UNAVAILABLE,
            "unavailable: torrent traffic is stopped".into(),
        ),
        Refusal::Proxied => (
            StatusCode::SERVICE_UNAVAILABLE,
            "unavailable: not asked behind a proxy".into(),
        ),
        Refusal::Bad(m) => (StatusCode::BAD_REQUEST, m),
    }
}

/// One hash of `POST /health` as the bridge knows it (`Store::health_ask`: in the index or not,
/// private, its own usable trackers). `private` decides that nothing is asked anywhere.
fn health_ask_of(
    hash: crate::health::Hash,
    known: Option<(bool, Vec<String>)>,
) -> crate::healthnet::Ask {
    crate::healthnet::Ask {
        hash,
        known: known.is_some(),
        private: known.as_ref().is_some_and(|k| k.0),
        own: known.map(|k| k.1).unwrap_or_default(),
    }
}

/// Which hashes the DHT sample looks up: none unless `deep` and the setting `dht` is on, and never
/// a private torrent.
fn health_dht_wanted(deep: bool, dht_on: bool, asks: &[crate::healthnet::Ask]) -> Vec<bool> {
    asks.iter().map(|a| deep && dht_on && !a.private).collect()
}

/// `POST /health` (stream health, `health.rs`): facts per info-hash, from the bridge's own lists
/// of trackers only. Answers in a temporary run and while everything is stopped.
async fn health(State(app): S, body: Bytes) -> Response {
    use crate::health as h;
    let started = std::time::Instant::now();
    let req = match app.health.admit(&body, started) {
        Ok(r) => r,
        Err(r) => {
            let (code, m) = health_refusal(r);
            return jerr(code, m);
        }
    };
    let mut req = req;
    (req.hashes).retain(|x| !store::not_a_torrent(&app, &Id20::new(*x).as_string()));
    let ids: Vec<Id20> = req.hashes.iter().map(|x| Id20::new(*x)).collect();
    // an info dict may be read from disk for each (`private_of`): off the async threads
    let asks: Vec<crate::healthnet::Ask> = {
        let (app, hashes) = (app.clone(), req.hashes.clone());
        tokio::task::spawn_blocking(move || {
            hashes
                .iter()
                .map(|x| health_ask_of(*x, app.store.health_ask(&app.session, Id20::new(*x))))
                .collect()
        })
        .await
        .unwrap_or_default()
    };
    if asks.len() != ids.len() {
        return jerr(
            StatusCode::INTERNAL_SERVER_ERROR,
            "could not read the index",
        );
    }
    let public = app.store.usable_public();
    let deep = async {
        let dht_on = app.running.lock().unwrap().dht;
        let wanted = health_dht_wanted(req.deep, dht_on, &asks);
        if !wanted.contains(&true) {
            return vec![None; ids.len()];
        }
        // the slot first, so a busy one spends no budget; held until every lookup has ended
        let Ok(slot) = app.health.dht_slot.clone().try_acquire_owned() else {
            return vec![None; ids.len()];
        };
        if !app.health.deep_ok(started) {
            return vec![None; ids.len()];
        }
        // the setting may have been turned off while the index was read: no lookup starts then
        if !app.health.on.load(Ordering::Relaxed) {
            return vec![None; ids.len()];
        }
        let slot = Arc::new(slot);
        // a private torrent is never asked about, on the DHT either; the others (at most 2) at once
        let tasks: Vec<Option<tokio::task::JoinHandle<Option<u32>>>> = ids
            .iter()
            .zip(&wanted)
            .map(|(id, w)| {
                let (session, id, slot) = (app.session.clone(), *id, slot.clone());
                w.then(|| {
                    tokio::spawn(async move {
                        let _slot = slot;
                        crate::healthnet::dht_count(&session, id).await
                    })
                })
            })
            .collect();
        let mut out = Vec::new();
        for t in tasks {
            out.push(match t {
                Some(t) => t.await.ok().flatten(),
                None => None,
            });
        }
        out
    };
    let ((mut facts, (asked, answered)), dht) =
        tokio::join!(app.health.check(&asks, &public), deep);
    let unix = now();
    for ((f, id), d) in facts.iter_mut().zip(&ids).zip(dht) {
        f.1.dht = d;
        f.1.own = app.store.health_own(*id, unix);
        f.1.piece = app
            .session
            .get(librqbit::api::TorrentIdOrHash::Hash(*id))
            .and_then(|t| {
                t.with_metadata(|m| m.lengths().default_piece_length() as u64)
                    .ok()
            });
    }
    let me = h::Me {
        incoming: app.incoming_reached.load(Ordering::Relaxed),
        peak: app.store.line_peak(),
        limit: app.running.lock().unwrap().down_limit,
    };
    Json(h::facts_json(unix, &me, asked, answered, &facts)).into_response()
}

/// Where this program runs from (display only: the page cannot name a path) and start at login.
fn install_json(app: &App) -> Value {
    use crate::install::State;
    let env = crate::paths::Env::current();
    let installed = app.install == State::Installed;
    let path = match (&app.install_target, app.install) {
        (Some(t), State::Installed) => Some(t.display().to_string()),
        (_, State::Embedded) => None, // the app's own process: no program of the bridge's
        _ => Some(app.exe.display().to_string()),
    };
    let supported = installed && crate::install::autostart_supported(&env);
    let on = supported
        && app
            .install_target
            .as_deref()
            .is_some_and(|t| crate::install::autostart_on(&env, t));
    json!({
        "state": app.install.name(),
        "path": path,
        "autostart": { "supported": supported, "on": on },
    })
}

/// Change settings: checked as a whole (settings.rs), saved, and the live ones applied at once.
async fn settings_put(State(app): S, Own(own): Own, body: Bytes) -> Response {
    let Some(cell) = &app.settings else {
        return jerr(
            StatusCode::CONFLICT,
            "settings need a persistent data directory (not with --no-cache)",
        );
    };
    // one change at a time, from read to file to memory: two quick saves must not both start from the
    // same old settings (or write settings.json.tmp at once). Nothing in here awaits.
    {
        let mut cur = cell.lock().unwrap();
        // what an older page knows as one setting for all is each pair's own (`Pair::plugins`)
        let told = tells_plugins(&app, None);
        let shown = crate::settings::Settings {
            share_plugins: told,
            ..cur.clone()
        };
        let mut next = match shown.patch(&body, app.locks) {
            Ok(n) => n,
            Err(m) => return jerr(StatusCode::BAD_REQUEST, m),
        };
        if let Some(m) = crate::settings::save_clash(&cur, &next, app.port, share_port_wanted(&app))
        {
            return jerr(StatusCode::BAD_REQUEST, m);
        }
        let all = std::mem::replace(&mut next.share_plugins, cur.share_plugins);
        if let (true, Some(n)) = (all != told, &app.nearby) {
            let save = |d: &crate::nearby::Data| save_nearby(&app, d);
            if let Err(r) = n.lock().unwrap().set_plugins(None, all, save) {
                return r;
            }
            next.share_plugins = false;
        }
        let env = crate::paths::Env::current();
        let mut login = |on: bool| match &app.install_target {
            Some(t) => crate::install::set_autostart(&env, t, on),
            None => Err(crate::settings::AUTOSTART_LOCKED.to_string()),
        };
        let saved = save_with_login(cur.autostart, next.autostart, &mut login, || {
            crate::settings::save(&app.store.dirs.data, &next).map_err(|e| e.to_string())
        });
        if let Err(e) = saved {
            return jerr(StatusCode::INTERNAL_SERVER_ERROR, e);
        }
        *cur = next;
        apply_live(&app, &cur);
    }
    crate::nudge::changed(&app);
    {
        let _g = app.share_op.lock().await;
        answer_udp(&app).await;
    }
    Json(info_json(&app, own)).into_response()
}

const NO_DOOR: &str = "browsers cannot find this bridge by themselves";

/// The owner's choice in `door.rs`, saved and in effect at once.
async fn door_put(State(app): S, Own(own): Own, body: Bytes) -> Response {
    let Some(door) = &app.door else {
        return jerr(StatusCode::CONFLICT, NO_DOOR);
    };
    let r = {
        let mut d = door.lock().unwrap();
        // the pages a new pairing shuts out still have the old token for a moment: they must not open the
        // door to the new one. Looked at under the door's lock, as `pairing_rotate` holds it.
        if crate::door::Door::asks_on(&body) && app.next_token.lock().unwrap().is_some() {
            return jerr(StatusCode::CONFLICT, "a new pairing is being made");
        }
        d.change(&body)
    };
    match r {
        Ok(()) => {
            #[cfg(any(windows, target_os = "linux"))]
            crate::hello::follow(&app, false).await;
            Json(info_json(&app, own)).into_response()
        }
        Err(None) => jerr(
            StatusCode::BAD_REQUEST,
            r#"body must be {"on": true|false}, {"told": true} or both"#,
        ),
        Err(Some(e)) => jerr(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("saving {}: {e}", crate::door::FILE),
        ),
    }
}

/// Start at login changes the system first; if that fails nothing is saved, and if saving fails the
/// login entry goes back to what the saved settings say.
fn save_with_login(
    was: bool,
    next: bool,
    login: &mut dyn FnMut(bool) -> Result<(), String>,
    save: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    if next != was {
        login(next).map_err(|e| format!("start at login: {e}"))?;
    }
    let Err(e) = save() else { return Ok(()) };
    let e = format!("saving settings: {e}");
    if next != was {
        if let Err(u) = login(was) {
            let now = if next { "on" } else { "off" };
            return Err(format!(
                "{e}; start at login is now {now} and could not be put back: {u}"
            ));
        }
    }
    Err(e)
}

/// Inside an app that gives no limit.
fn by_disk(app: &App) -> bool {
    !crate::PROGRAM && app.space.as_ref().is_some_and(|s| s.counts)
}

/// What the cache limit is, or would be, without one from the owner.
fn cache_default(app: &App) -> u64 {
    let Some(s) = app.space.as_ref().filter(|s| !crate::PROGRAM && s.counts) else {
        return app.cache_default;
    };
    if app.running.lock().unwrap().cache_limit.is_none() {
        return app.store.limit();
    }
    s.cache_room(std::time::Instant::now())
        .map_or(app.cache_default, |(free, taken)| {
            limit_for(app, free, taken)
        })
}

/// What the cache holds counts no further than the limit there is.
fn limit_for(app: &App, free: u64, taken: u64) -> u64 {
    crate::host::default_limit(Some(free), taken.min(app.store.limit()))
}

/// No torrent has data in the cache; a kept file's is not there.
fn cache_cleared(app: &App) -> bool {
    let idx = app.store.index.lock().unwrap();
    let kept = |e: &crate::cache::TorrentEntry| e.files.iter().all(|f| f.kept.is_some());
    idx.torrents.values().all(|e| !e.cached || kept(e))
}

/// The limit nobody set is to be worked out anew. Only what the owner does asks for it, never an eviction: the
/// limit would follow the shrinking cache, and evict it all.
fn limit_again(app: &App) {
    if by_disk(app) {
        *app.limit_due.lock().unwrap() = Some(std::time::Instant::now());
    }
}

/// In the tick: works it out once the disk was read after that. Waits for no disk.
pub fn limit_from_disk(app: &App) {
    if crate::PROGRAM {
        return;
    }
    let since = *app.limit_due.lock().unwrap();
    let (Some(since), Some(s)) = (since, &app.space) else {
        return;
    };
    let Some((free, taken)) = s.cache_room_since(since, std::time::Instant::now()) else {
        return;
    };
    // `running` before `limit_due`, as in `apply_live`
    let running = app.running.lock().unwrap();
    let mut due = app.limit_due.lock().unwrap();
    if *due != Some(since) {
        return; // asked for again meanwhile
    }
    *due = None;
    if running.cache_limit.is_none() {
        app.store.set_limit(limit_for(app, free, taken));
    }
}

fn apply_live(app: &App, s: &crate::settings::Settings) {
    use std::num::NonZeroU32;
    let bps = |v: Option<u64>| v.and_then(|n| NonZeroU32::new(n.min(u32::MAX as u64) as u32));
    app.session.ratelimits.set_download_bps(bps(s.down_limit));
    app.session.ratelimits.set_upload_bps(bps(s.up_limit));
    app.fetch_on.store(s.fetch, Ordering::Relaxed);
    app.discover_on.store(s.discover, Ordering::Relaxed);
    if !s.discover {
        stop_sweep(app);
    }
    app.health.on.store(s.health, Ordering::Relaxed);
    crate::tracklist::set_on(app, s.tracker_list);
    app.pull.set_on(s.plays_from_motes());
    app.meet.lock().unwrap().set_on(s.meet); // its socket: `answer_udp`
    let mut r = app.running.lock().unwrap();
    if !app.locks.cache_limit {
        let had = std::mem::replace(&mut r.cache_limit, s.cache_limit).is_some();
        match s.cache_limit {
            Some(n) => app.store.set_limit(n),
            None if !by_disk(app) => app.store.set_limit(app.cache_default),
            // the owner's stays until the disk was read
            None if had => limit_again(app),
            None => {}
        }
    }
    r.down_limit = s.down_limit;
    r.up_limit = s.up_limit;
    r.fetch = s.fetch;
    r.discover = s.discover;
    r.autostart = s.autostart;
    r.tracker_list = s.tracker_list;
    r.health = s.health;
    r.meet = s.meet;
    r.from_motes = s.from_motes;
}

/// Answer first, then shut down cleanly; `main` starts the same program again (same path, same
/// arguments, same port and token). The page sees the events stream drop and come back.
async fn restart(State(app): S) -> Response {
    let a = app.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        a.restart.notify_one();
    });
    (StatusCode::ACCEPTED, Json(json!({ "restarting": true }))).into_response()
}

/// `/quit` and `/update` carry nothing, `/pairing/rotate` at most `{"door":false}`.
const NO_BODY_LIMIT: usize = 16;
const STOP_BODY_LIMIT: usize = 64;

/// Inside an app (`host.rs`) the app ends the bridge, updates it and hands out its token: a page asking for
/// that is refused.
fn host_owns(app: &App) -> Option<Response> {
    (!crate::PROGRAM && app.install == crate::install::State::Embedded)
        .then(|| jerr(StatusCode::CONFLICT, "the app owns this bridge"))
}

/// Answer first, then shut down as Ctrl+C does.
async fn quit(State(app): S, body: Bytes) -> Response {
    if !body.is_empty() {
        return jerr(StatusCode::BAD_REQUEST, "no body");
    }
    if let Some(r) = host_owns(&app) {
        return r;
    }
    let a = app.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        a.quit.notify_one();
    });
    (StatusCode::ACCEPTED, Json(json!({ "quitting": true }))).into_response()
}

#[cfg(not(feature = "self-update"))]
fn update_can(_: &App) -> Result<(), &'static str> {
    Err("host")
}

#[cfg(feature = "self-update")]
fn update_can(app: &App) -> Result<(), &'static str> {
    crate::update::can(
        app.install,
        crate::update::keys(crate::update::KEYS_FILE).len(),
        app.store.persistent,
    )
}

fn update_json(app: &App) -> Value {
    app.update.lock().unwrap().to_json(update_can(app))
}

/// Start an update (update.rs), or, while one waits for playback to stop, apply it now.
async fn update(State(app): S, body: Bytes) -> Response {
    if !body.is_empty() {
        return jerr(StatusCode::BAD_REQUEST, "no body");
    }
    if let Some(r) = host_owns(&app) {
        return r;
    }
    if let Err(why) = update_can(&app) {
        return jerr(StatusCode::CONFLICT, why);
    }
    #[cfg(feature = "self-update")]
    {
        let mut s = app.update.lock().unwrap();
        match s.phase {
            p if p.busy() => {}
            crate::update::Phase::Ready => s.now = true,
            _ => {
                *s = crate::update::Status {
                    phase: crate::update::Phase::Checking,
                    ..Default::default()
                };
                tokio::spawn(crate::update::run(app.clone()));
            }
        }
    }
    (
        StatusCode::ACCEPTED,
        Json(json!({ "update": update_json(&app) })),
    )
        .into_response()
}

/// A new token, saved, then a restart: every page holding the old link loses the bridge, and the
/// new process opens its pairing link on this computer, unless browsers here find it by themselves.
/// With `{"door":false}` they no longer do: that is off, and saved, before there is a new token, so what a
/// crash or a full disk leaves in between lets in fewer, not more.
async fn pairing_rotate(State(app): S, body: Bytes) -> Response {
    let alone = body.is_empty();
    if !alone && serde_json::from_slice::<Value>(&body).ok() != Some(json!({ "door": false })) {
        return jerr(StatusCode::BAD_REQUEST, r#"no body, or {"door": false}"#);
    }
    if let Some(r) = host_owns(&app) {
        return r;
    }
    // held until the new token is there: nobody turns the door on in between (`door_put`). The door's lock
    // first, then `next_token`'s.
    let mut door = app.door.as_ref().map(|d| d.lock().unwrap());
    if !alone {
        let Some(door) = &mut door else {
            return jerr(StatusCode::CONFLICT, NO_DOOR);
        };
        if let Err(e) = door.turn_off() {
            return jerr(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("saving {}: {e}; nothing changed", crate::door::FILE),
            );
        }
    }
    let saved = crate::pairing::rotate(&app.next_token, |t| {
        if !app.store.persistent {
            return Ok(());
        }
        crate::pairing::save(&app.store.dirs.data, app.port, t)
    });
    drop(door);
    let token = match saved {
        Ok(t) => t,
        Err(e) => {
            let mut say = json!({ "error": format!("saving the pairing: {e}") });
            if !alone {
                say["door"] = json!(false); // the pairing is the old one, but this did change
            }
            return (StatusCode::INTERNAL_SERVER_ERROR, Json(say)).into_response();
        }
    };
    let a = app.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(300)).await;
        a.restart.notify_one();
    });
    // never the token itself: whoever is being shut out can ask this too
    let say = json!({ "rotating": true, "proof": crate::pairing::proof(&token) });
    (StatusCode::ACCEPTED, Json(say)).into_response()
}

/// This page's lease: replaces its last one; an empty one releases it at once. Any torrent named
/// now or before is brought in line straight away, so a release pauses at once.
async fn viewing(State(app): S, body: Bytes) -> Response {
    let (client, lease) = match crate::viewers::parse(&body) {
        Ok(x) => x,
        Err(m) => return err(StatusCode::BAD_REQUEST, m),
    };
    let mut hashes: Vec<String> = lease.hashes().map(str::to_string).collect();
    let old = app.viewers.lock().unwrap().set(now(), client, lease);
    match old {
        Ok(Some(o)) => hashes.extend(o.hashes().map(str::to_string)),
        Ok(None) => {}
        Err(m) => return err(StatusCode::CONFLICT, m),
    }
    #[cfg(feature = "networks")]
    app.net.look_again();
    store::with_ops(&app, move |app| async move {
        store::observe(&app);
        let mut hashes = hashes;
        // a pre-roll this lease displaced (or one stream first now stops) pauses at once too
        hashes.extend(store::preroll_holders(&app));
        hashes.sort();
        hashes.dedup();
        for h in hashes {
            if let Ok(id) = Id20::from_str(&h) {
                store::apply(&app, id).await;
            }
        }
    })
    .await;
    StatusCode::NO_CONTENT.into_response()
}

// ---- Plugin-facing routes. Errors are JSON `{"error": "..."}`. ----

pub(crate) const X_STATUS: &str = "x-mote-status";
const X_URL: &str = "x-mote-url";
const X_CTYPE: &str = "x-mote-content-type";
const X_TRUNC: &str = "x-mote-truncated";
const X_DROPPED: &str = "x-mote-dropped";
/// The JSON request: a 256 KiB body string may double when JSON-escaped, plus headers.
const FETCH_BODY_LIMIT: usize = 1024 * 1024;

pub(crate) fn jerr(code: StatusCode, m: impl ToString) -> Response {
    (code, Json(json!({ "error": m.to_string() }))).into_response()
}

fn code(c: u16) -> StatusCode {
    StatusCode::from_u16(c).unwrap_or(StatusCode::BAD_REQUEST)
}

async fn fetch(State(app): S, body: Bytes) -> Response {
    if !app.fetch_on.load(Ordering::Relaxed) {
        return jerr(StatusCode::FORBIDDEN, TURNED_OFF);
    }
    use crate::{
        fetch::FetchErr,
        netguard::{dropped_header, parse_request, Scope},
    };
    let req = match parse_request(&body) {
        Ok(r) => r,
        Err((c, m)) => return jerr(code(c), m),
    };
    let Ok(_slot) = app.fetch_slots.try_acquire() else {
        return jerr(
            StatusCode::TOO_MANY_REQUESTS,
            "too many fetches in flight (at most 8)",
        );
    };
    let scope = if req.lan {
        Scope::Lan(app.renderers.lock().unwrap().set())
    } else {
        Scope::Public
    };
    let dropped = dropped_header(&req.dropped);
    match crate::fetch::run(req, scope, &app.gate).await {
        Ok(o) => {
            let mut res = Response::new(Body::from(o.body));
            let h = res.headers_mut();
            h.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/octet-stream"),
            );
            h.insert(
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            );
            h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            h.insert(X_STATUS, o.status.into());
            if let Ok(v) = HeaderValue::from_str(&o.url) {
                h.insert(X_URL, v);
            }
            if let Some(v) = o.content_type.and_then(|c| HeaderValue::from_str(&c).ok()) {
                h.insert(X_CTYPE, v);
            }
            h.insert(
                X_TRUNC,
                HeaderValue::from_static(if o.truncated { "1" } else { "0" }),
            );
            if let Ok(v) = HeaderValue::from_str(&dropped) {
                if !dropped.is_empty() {
                    h.insert(X_DROPPED, v);
                }
            }
            res
        }
        Err(FetchErr::Blocked(b)) => jerr(code(b.status()), b.message()),
        Err(FetchErr::Upstream(m)) => jerr(StatusCode::BAD_GATEWAY, m),
        Err(FetchErr::Busy) => jerr(
            StatusCode::TOO_MANY_REQUESTS,
            "too many name lookups still running; retry shortly",
        ),
        Err(FetchErr::Timeout(ms)) => jerr(
            StatusCode::GATEWAY_TIMEOUT,
            format!("no complete answer within {ms} ms"),
        ),
    }
}

async fn ssdp_discover(State(app): S, body: Bytes) -> Response {
    if !app.discover_on.load(Ordering::Relaxed) {
        return jerr(StatusCode::FORBIDDEN, TURNED_OFF);
    }
    let (st, wait) = match crate::ssdp::parse_request(&body) {
        Ok(r) => r,
        Err(m) => return jerr(StatusCode::BAD_REQUEST, m),
    };
    let Ok(_slot) = app.ssdp_slot.try_acquire() else {
        return jerr(
            StatusCode::TOO_MANY_REQUESTS,
            "a discovery is already running",
        );
    };
    match crate::ssdp::discover(&st, Duration::from_millis(wait)).await {
        Ok(devices) => {
            let mut r = app.renderers.lock().unwrap();
            for d in &devices {
                r.add(d.addr);
            }
            drop(r);
            Json(json!({ "devices": devices })).into_response()
        }
        Err(e) => jerr(
            StatusCode::BAD_GATEWAY,
            format!("could not send the search on this network: {e}"),
        ),
    }
}

fn now_ms() -> u64 {
    crate::library::now_ms()
}

async fn ticket_issue(
    State(app): S,
    Path((_t, hash, idx)): Path<(String, String, usize)>,
    body: Bytes,
) -> Response {
    if !app.lan {
        return jerr(
            StatusCode::CONFLICT,
            "casting needs the bridge to run with --lan, so devices on the network can reach it",
        );
    }
    let hx = match Id20::from_str(&hash) {
        Ok(id) => id.as_string(),
        Err(_) => return jerr(StatusCode::BAD_REQUEST, "bad info-hash"),
    };
    let path = match path_of(&app, &hx, idx) {
        Ok(p) => p,
        Err(m) => return jerr(StatusCode::NOT_FOUND, m),
    };
    let toward = match parse_ticket_body(&body) {
        Ok(t) => t,
        Err(m) => return jerr(StatusCode::BAD_REQUEST, m),
    };
    let ip = match toward {
        Some(a) => {
            if !app.renderers.lock().unwrap().contains(&a) {
                return jerr(
                    StatusCode::BAD_REQUEST,
                    "for must be an ip:port origin found by a discovery in this run",
                );
            }
            crate::tickets::local_ip_toward(SocketAddr::V4(a))
        }
        None => lan_address(),
    };
    let Some(std::net::IpAddr::V4(ip)) = ip else {
        return jerr(
            StatusCode::CONFLICT,
            "this machine has no IPv4 address on the network",
        );
    };
    let id = match crate::tickets::new_id() {
        Ok(i) => i,
        Err(m) => return jerr(StatusCode::INTERNAL_SERVER_ERROR, m),
    };
    let url = format!(
        "http://{ip}:{}/s/{id}/{}",
        app.port,
        crate::tickets::url_name(&path)
    );
    let expires = app.tickets.lock().unwrap().issue(id, &hx, idx, now_ms());
    Json(json!({ "url": url, "expires": expires })).into_response()
}

fn path_of(app: &App, hx: &str, idx: usize) -> Result<String, &'static str> {
    #[cfg(feature = "networks")]
    if app.net.is_item(hx) {
        return app.net.file(hx, idx).map(|f| f.0).ok_or("no such file");
    }
    let entry = app.store.entry(hx).ok_or("unknown torrent")?;
    entry
        .files
        .get(idx)
        .map(|f| f.path.clone())
        .ok_or("no such file")
}

/// Optional `{ "for": "ip:port" }`.
fn parse_ticket_body(body: &[u8]) -> Result<Option<std::net::SocketAddrV4>, &'static str> {
    if body.iter().all(u8::is_ascii_whitespace) {
        return Ok(None);
    }
    let v: Value = serde_json::from_slice(body).map_err(|_| "body must be JSON")?;
    match v.get("for") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => s
            .parse()
            .map(Some)
            .map_err(|_| "for must be an IPv4 ip:port"),
        Some(_) => Err("for must be an IPv4 ip:port"),
    }
}

async fn ticket_revoke(State(app): S, Path((_t, ticket)): Path<(String, String)>) -> Response {
    app.tickets.lock().unwrap().revoke(&ticket);
    StatusCode::NO_CONTENT.into_response()
}

/// The tokenless route. Every refusal is a bare status with an empty body.
pub(crate) async fn ticket_stream(
    State(app): S,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path((ticket, _name)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    if !app.lan {
        return StatusCode::NOT_FOUND.into_response();
    }
    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !crate::tickets::stream_host_ok(host, app.port) || !crate::tickets::peer_ok(peer) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let found = app.tickets.lock().unwrap().get(&ticket, now_ms());
    let Some((hx, idx)) = found else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Ok(id) = Id20::from_str(&hx) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut res = serve(app, id, hx, idx, &headers, false, Reader::Renderer).await;
    if !res.status().is_success() && res.status() != StatusCode::RANGE_NOT_SATISFIABLE {
        // No bridge error text towards the LAN.
        *res.body_mut() = Body::empty();
    }
    res
}

fn plugins(app: &App) -> Result<&crate::plugins::Plugins, Response> {
    app.plugins.as_ref().ok_or_else(|| {
        jerr(
            StatusCode::CONFLICT,
            "plugin storage needs the bridge's data directory: this bridge runs with --no-cache \
             (or another bridge is using the data directory)",
        )
    })
}

async fn plugins_list(State(app): S) -> Response {
    match plugins(&app) {
        Ok(p) => Json(p.list()).into_response(),
        Err(r) => r,
    }
}

async fn plugin_put(
    State(app): S,
    Path((_t, id)): Path<(String, String)>,
    body: Bytes,
) -> Response {
    if let Err(r) = plugins(&app) {
        return r;
    }
    if body.len() > crate::plugins::MAX_ZIP {
        return jerr(StatusCode::PAYLOAD_TOO_LARGE, "package larger than 2 MiB");
    }
    let t = now_ms();
    let r = on_plugins(app, move |p| p.put(&id, &body, t)).await;
    match r {
        None => jerr(
            StatusCode::INTERNAL_SERVER_ERROR,
            "plugin store task failed",
        ),
        Some(Ok(v)) => Json(v).into_response(),
        Some(Err(crate::plugins::PutErr::Bad(m))) => jerr(StatusCode::BAD_REQUEST, m),
        Some(Err(crate::plugins::PutErr::Full)) => jerr(
            StatusCode::CONFLICT,
            format!(
                "at most {} plugin packages; delete one first",
                crate::plugins::MAX_PACKAGES
            ),
        ),
        Some(Err(crate::plugins::PutErr::Io(m))) => jerr(StatusCode::INTERNAL_SERVER_ERROR, m),
    }
}

/// Disk work of the plugin store on a blocking thread, never on an async worker.
async fn on_plugins<T: Send + 'static>(
    app: Arc<App>,
    f: impl FnOnce(&crate::plugins::Plugins) -> T + Send + 'static,
) -> Option<T> {
    tokio::task::spawn_blocking(move || app.plugins.as_ref().map(f))
        .await
        .ok()
        .flatten()
}

async fn plugin_get(State(app): S, Path((_t, id)): Path<(String, String)>) -> Response {
    if let Err(r) = plugins(&app) {
        return r;
    }
    if !crate::plugins::id_ok(&id) {
        return jerr(StatusCode::BAD_REQUEST, "bad plugin id");
    }
    let i = id.clone();
    match on_plugins(app, move |p| p.get(&i)).await.flatten() {
        Some(b) => {
            let mut res = Response::new(Body::from(b));
            let h = res.headers_mut();
            h.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/zip"),
            );
            h.insert(
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            );
            h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            if let Ok(v) = HeaderValue::from_str(&format!("attachment; filename=\"{id}.zip\"")) {
                h.insert(header::CONTENT_DISPOSITION, v);
            }
            res
        }
        None => jerr(StatusCode::NOT_FOUND, "no such plugin"),
    }
}

async fn plugin_delete(State(app): S, Path((_t, id)): Path<(String, String)>) -> Response {
    if let Err(r) = plugins(&app) {
        return r;
    }
    if !crate::plugins::id_ok(&id) {
        return jerr(StatusCode::BAD_REQUEST, "bad plugin id");
    }
    let i = id.clone();
    match on_plugins(app, move |p| p.delete(&i)).await {
        Some(Ok(())) => Json(json!({ "deleted": id })).into_response(),
        Some(Err(m)) => jerr(StatusCode::INTERNAL_SERVER_ERROR, m),
        None => jerr(
            StatusCode::INTERNAL_SERVER_ERROR,
            "plugin store task failed",
        ),
    }
}

// ---- Sharing this bridge's list (share.rs) and other bridges (remotes.rs). Errors are JSON. ----

const REMOTE_BODY_LIMIT: usize = 4096;
const NO_DATA_DIR: &str =
    "sharing and other bridges need the bridge's data directory: this bridge \
                           runs with --no-cache (or another bridge is using the data directory)";

/// The share listener's port while it is open.
pub fn share_port(app: &App) -> Option<u16> {
    app.share_listener.lock().unwrap().as_ref().map(|(p, _)| *p)
}

/// The port the share listener has, or would take next: open, saved, else the default.
pub(crate) fn share_port_wanted(app: &App) -> u16 {
    share_port(app)
        .or_else(|| app.shares.as_ref().and_then(|s| s.lock().unwrap().port))
        .unwrap_or(crate::share::DEFAULT_PORT)
}

/// Every torrent of the index as the guest list sees it (from the index, never the library mirror).
/// `pid`: the pair that reads it; `None`: a link's guest. What another Mote asked for is in that one's list only.
pub(crate) fn share_torrents(app: &App, pid: Option<&str>) -> Vec<crate::share::ListTorrent> {
    let hidden = crate::want_host::hidden(app, pid);
    let entries: Vec<(String, crate::cache::TorrentEntry)> = app
        .store
        .index
        .lock()
        .unwrap()
        .torrents
        .iter()
        .filter(|(k, _)| hidden.is_empty() || !Id20::from_str(k).is_ok_and(|h| hidden.contains(&h)))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    entries
        .iter()
        .map(|(hx, e)| crate::share::ListTorrent::from_entry(hx, e))
        .collect()
}

/// This machine's address on its home network, and its Tailscale address (`nearby::share_addrs_from`).
pub fn share_addrs() -> crate::nearby::ShareAddrs {
    let ifs = crate::nearby::ifaces();
    crate::nearby::share_addrs_from(ifs.as_deref(), crate::lan_ip())
}

/// The address a phone on the home network opens the page at (`--lan`): the home network's, never a
/// VPN's own; else, as before, the default route's.
pub fn lan_address() -> Option<std::net::IpAddr> {
    share_addrs()
        .lan
        .map(std::net::IpAddr::V4)
        .or_else(crate::lan_ip)
}

/// `own`: the page that asks is on this computer (`share::same_machine`), and may have a play link's key.
fn share_json(app: &App, own: bool) -> Value {
    let a = share_addrs();
    let listening = share_port(app);
    let (wanted, waiting) = {
        let keep = app.keep.lock().unwrap();
        let reachable = !a.ordered().is_empty();
        (
            keep.share.wanted(),
            keep.share.waiting(listening.is_some(), reachable),
        )
    };
    let (ifs, route) = (crate::nearby::ifaces().unwrap_or_default(), crate::lan_ip());
    let pin = app.nearby.as_ref();
    let pin = pin.map(|n| crate::playlink::pin_of(&n.lock().unwrap().public_key()));
    let facts = crate::share::ShareFacts {
        available: app.shares.is_some(),
        listening,
        wanted,
        waiting,
        addr: a.lan.map(|i| i.to_string()),
        tailscale: a.tailscale.map(|i| i.to_string()),
        addr_vpn: a.lan.is_some_and(|i| crate::nearby::on_vpn(&ifs, i)),
        vpn: crate::nearby::vpn_on(&ifs, route),
        vpn_addr: crate::nearby::vpn_addr(&ifs, route).map(|i| i.to_string()),
        site: app.site.clone(),
        name: app.name(),
        torrents: app.store.index.lock().unwrap().torrents.len(),
        pin,
        now: play_now(app),
        own,
    };
    let Some(cell) = &app.shares else {
        return crate::share::Shares::default().to_json(facts, &Default::default());
    };
    let usage = app.share_usage.lock().unwrap().clone();
    let mut s = cell.lock().unwrap();
    s.settle(facts.now);
    s.to_json(facts, &usage)
}

/// What a play link's ten minutes are counted by.
fn play_now(app: &App) -> crate::playlink::Now {
    (mono(app), now())
}

/// Owner-only and on the disk when this returns, like `nearby.json`: a play link is stored as used
/// before the pair it makes is.
fn write_shares(app: &App, s: &crate::share::Shares) -> std::io::Result<()> {
    crate::pairing::save_private(&app.store.dirs.data, crate::share::FILE, &s.file_bytes())
}

fn save_shares(app: &App, s: &crate::share::Shares) -> Result<(), Response> {
    write_shares(app, s).map_err(|e| {
        jerr(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("saving share.json: {e}"),
        )
    })
}

async fn share_get(State(app): S, ConnectInfo(peer): ConnectInfo<SocketAddr>) -> Response {
    Json(share_json(&app, crate::share::same_machine(peer))).into_response()
}

/// `{"on": true|false, "wait": true|false, "link": true|false}` (`share::parse_ask`). On without `wait` opens it now or changes nothing. With
/// `wait` it is the owner's wish: saved first, tried at once, and tried again by `keep_up` while there is
/// no network or the port is taken.
async fn share_put(
    State(app): S,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    body: Bytes,
) -> Response {
    let Some(cell) = &app.shares else {
        return jerr(StatusCode::CONFLICT, NO_DATA_DIR);
    };
    let Some(crate::share::Ask { on, wait, link }) = crate::share::parse_ask(&body) else {
        return jerr(
            StatusCode::BAD_REQUEST,
            r#"body must be {"on": true|false}, with "wait" and "link": true|false if any"#,
        );
    };
    let _g = app.share_op.lock().await;
    if on {
        if share_port(&app).is_none() && !wait {
            // an older page shows only that sharing is off, so it could not take a saved wish back
            match start_sharing(&app, Some(link)).await {
                Ok(port) => sharing_opened(&app, port, false),
                Err((why, m)) => {
                    let code = match why {
                        Why::Network => StatusCode::CONFLICT,
                        Why::Port | Why::Save => StatusCode::INTERNAL_SERVER_ERROR,
                    };
                    return jerr(code, m);
                }
            }
        } else if share_port(&app).is_none() {
            let saved = crate::share::commit(
                &mut *cell.lock().unwrap(),
                |x| {
                    x.ask_link(link);
                    x.on = true;
                    Ok(())
                },
                |x| save_shares(&app, x),
            );
            if let Err(r) = saved {
                return r;
            }
            app.keep.lock().unwrap().share.want(true);
            open_sharing(&app, false).await;
        }
    } else {
        // saved off first: if that fails, sharing stays on, as the file says
        let saved = crate::share::commit(
            &mut *cell.lock().unwrap(),
            |x| {
                x.on = false;
                Ok(())
            },
            |x| save_shares(&app, x),
        );
        if let Err(r) = saved {
            return r;
        }
        app.keep.lock().unwrap().share.want(false);
        // before the listener closes: sharing on again is not visible again by an earlier press
        if let Some(n) = &app.nearby {
            let mut n = n.lock().unwrap();
            n.unsaved |= n.data.brief.take().is_some();
        }
        save_settled(&app);
        stop_sharing(&app).await;
        crate::want_host::pairs_changed(&app);
    }
    if on {
        // who changed something meanwhile could not say it
        crate::nudge::changed(&app);
        crate::nudge::look_around(&app);
    }
    Json(share_json(&app, crate::share::same_machine(peer))).into_response()
}

/// One try at what the owner turned on (one at a time: `share_op`, or the start). The first failure
/// in a row gets a line, and so does the success after one, or any with `say`.
pub async fn open_sharing(app: &Arc<App>, say: bool) {
    match start_sharing(app, None).await {
        Ok(port) => sharing_opened(app, port, say),
        Err((why, m)) => {
            let first = app.keep.lock().unwrap().share.failed(why);
            if first {
                logln!("{}", crate::sharing_waits_line(&m));
            }
        }
    }
}

/// `start_sharing` opened `port`: it is what the owner wants from now on.
fn sharing_opened(app: &App, port: u16, say: bool) {
    let at = share_addrs();
    let failed_before = {
        let mut keep = app.keep.lock().unwrap();
        keep.told.said(at);
        keep.share.want(true);
        keep.share.opened()
    };
    if say || failed_before {
        let links = app
            .shares
            .as_ref()
            .map_or(0, |s| s.lock().unwrap().links.len());
        let at = crate::share::addrs_line(&at, port);
        logln!("{}", crate::sharing_line(&at, links));
    }
}

/// Until the bridge exits: open what the owner turned on and is not open yet, and say in the
/// log when the address sharing is at has changed. Everything the page and other devices are given is
/// read from the interfaces when they ask, so nothing else waits for this.
pub async fn keep_up(app: Arc<App>) {
    loop {
        let wait = app.keep.lock().unwrap().delay();
        tokio::time::sleep(wait).await;
        if !look_again(&app).await {
            return;
        }
    }
}

/// One look of `keep_up`. False once the bridge is exiting: then nothing is opened or saved any more (a
/// bridge started in its place reads the same files and needs the same ports).
async fn look_again(app: &Arc<App>) -> bool {
    let _g = app.share_op.lock().await;
    if app.store.exiting() {
        return false;
    }
    let wanted = app.keep.lock().unwrap().share.wanted();
    if wanted && share_port(app).is_none() {
        open_sharing(app, false).await;
    }
    answer_udp(app).await;
    save_settled(app);
    if let Some(port) = share_port(app) {
        let at = share_addrs();
        let due = app.keep.lock().unwrap().told.due(mono(app), at);
        if due {
            let at = crate::share::addrs_line(&at, port);
            logln!("{}", crate::sharing_moved_line(&at));
        }
    }
    true
}

/// A time to be visible for that is over goes from the file too. It ended in memory before (`Nearby::settle`);
/// a write that failed is tried again at the next look.
fn save_settled(app: &App) {
    let Some(cell) = &app.nearby else { return };
    let mut n = cell.lock().unwrap();
    n.settle(play_now(app));
    if n.unsaved && save_nearby(app, &n.data).is_ok() {
        n.unsaved = false;
    }
}

/// Open the share listener on every interface: the saved port, else 6683, else one the OS picks.
/// Saves `on` and the port, and makes the first link if there is none and one is wanted (`Shares::opened`). Not without an address on a
/// home network or Tailscale: nobody it would answer could ask.
async fn start_sharing(app: &Arc<App>, link: Option<bool>) -> Result<u16, (Why, String)> {
    let Some(cell) = &app.shares else {
        return Err((Why::Save, NO_DATA_DIR.into()));
    };
    if share_addrs().ordered().is_empty() {
        return Err((
            Why::Network,
            "this computer has no address on a home network or Tailscale".into(),
        ));
    }
    let saved = cell.lock().unwrap().port;
    let mut got: Option<std::net::TcpListener> = None;
    crate::share::pick_port(saved, |p| {
        got = std::net::TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], p))).ok();
        got.is_some()
    })
    .map_err(|m| (Why::Port, m))?;
    let std_listener = got.ok_or((Why::Port, "no listener".into()))?;
    let fail = |e: std::io::Error| (Why::Port, e.to_string());
    std_listener.set_nonblocking(true).map_err(fail)?;
    let port = std_listener.local_addr().map_err(fail)?.port();
    let listener = tokio::net::TcpListener::from_std(std_listener).map_err(fail)?;
    {
        // saved first: if that fails, the listener just bound closes and nothing in memory changed
        crate::share::commit(
            &mut *cell.lock().unwrap(),
            |s| {
                s.opened(port, link, now(), crate::share::new_link)
                    .map_err(|m| (Why::Save, m))
            },
            |s| write_shares(app, s).map_err(|e| (Why::Save, format!("saving share.json: {e}"))),
        )?;
    }
    let router = share_router(app.clone());
    // every connection closed at its deadline, a few per peer (`share::Conns`)
    let conns = crate::share::Conns::new(
        listener,
        crate::relay_host::CONN_DEADLINE,
        crate::share::CONNS_PER_PEER,
    );
    let task = tokio::spawn(async move {
        use axum::serve::ListenerExt;
        let _ = axum::serve(
            conns.tap_io(|_| {}),
            router.into_make_service_with_connect_info::<crate::share::Ends>(),
        )
        .await;
    });
    *app.share_listener.lock().unwrap() = Some((port, task));
    answer_udp(app).await;
    Ok(port)
}

/// The UDP port for searches and the meeting point is open.
fn udp_open(app: &App) -> bool {
    app.nearby_task.lock().unwrap().is_some()
}

/// Open the UDP port, or close it, as sharing and the setting `meet` ask (`meet::socket_wanted`).
/// `answer_to` decides what is answered. When the port is taken this bridge cannot be found and
/// `/bridge`'s `meet.port` is null; links still work, and the next call tries again (`keep_up`). One
/// call at a time (`share_op`, or the start).
pub async fn answer_udp(app: &Arc<App>) {
    let sharing = share_port(app).is_some() && app.nearby.is_some();
    let meet = app.meet.lock().unwrap().on();
    let wanted = crate::meet::socket_wanted(sharing, meet);
    app.keep.lock().unwrap().udp.want(wanted);
    if !wanted {
        let old = app.nearby_task.lock().unwrap().take();
        if let Some(task) = old {
            // until the task is gone its socket holds the port
            task.abort();
            let _ = task.await;
        }
        return;
    }
    if udp_open(app) {
        return;
    }
    let bind = || {
        let s = std::net::UdpSocket::bind(("0.0.0.0", crate::nearby::UDP_PORT)).ok()?;
        s.set_nonblocking(true).ok()?;
        tokio::net::UdpSocket::from_std(s).ok()
    };
    let Some(sock) = bind() else {
        let first = app.keep.lock().unwrap().udp.failed(Why::Port);
        if first {
            logln!(
                "UDP port {} is in use: other bridges and phones cannot find this one until it is free. The bridge keeps trying.",
                crate::nearby::UDP_PORT
            );
        }
        return;
    };
    let failed_before = app.keep.lock().unwrap().udp.opened();
    if failed_before {
        logln!("UDP port {} is open now.", crate::nearby::UDP_PORT);
    }
    let a = app.clone();
    // the interfaces are listed at most every 5 s, however many questions arrive
    let mut seen: Option<Looked> = None;
    let name = app.name();
    let task = tokio::spawn(crate::nearby::respond(sock, move |b, src| {
        answer_to(&a, b, src, &mut seen, &name)
    }));
    *app.nearby_task.lock().unwrap() = Some(task);
}

/// When this machine's networks were last read, they, and their routers.
type Looked = (
    std::time::Instant,
    crate::meet::Here,
    Vec<crate::home::Router>,
);

/// One datagram: the meeting point's question (`Meet::answer` decides, only while `meet` is on), else
/// a search (`Nearby::discovery` decides, only while sharing is on, silent unless the owner made this
/// bridge visible on that network).
fn answer_to(
    app: &App,
    b: &[u8],
    src: std::net::SocketAddrV4,
    seen: &mut Option<Looked>,
    name: &str,
) -> Option<Vec<u8>> {
    let stun = crate::meet::stun_request_ok(b).is_some();
    let port = share_port(app);
    let on = if stun {
        app.meet.lock().unwrap().on()
    } else {
        port.is_some()
    };
    if !on {
        return None;
    }
    if seen
        .as_ref()
        .is_none_or(|(at, ..)| at.elapsed() > Duration::from_secs(5))
    {
        let ifs = crate::nearby::ifaces().unwrap_or_default();
        *seen = Some((
            std::time::Instant::now(),
            crate::meet::Here::of(&ifs),
            crate::neighbours::routers(&ifs),
        ));
    }
    let (_, here, routers) = seen.as_ref()?;
    if stun {
        let mut m = app.meet.lock().unwrap();
        return m.answer(mono(app), b, src, here).map(Vec::from);
    }
    let mut n = app.nearby.as_ref()?.lock().unwrap();
    n.routers.clone_from(routers);
    n.settle(play_now(app));
    n.discovery(
        mono(app),
        b,
        *src.ip(),
        (&here.nets, &here.asked),
        name,
        port?,
    )
}

/// Close the share listener. A connection kept open is refused at its next request (`share_guard`).
/// Searches get no answer any more, requests that wait are dropped, and pieces on their way are cut.
async fn stop_sharing(app: &Arc<App>) {
    if let Some((_, task)) = app.share_listener.lock().unwrap().take() {
        task.abort();
    }
    app.lender.only(&[]);
    if let Some(n) = &app.nearby {
        let mut n = n.lock().unwrap();
        n.drop_requests();
        n.holds.clear(); // what was not confirmed does not wait for sharing to start again
    }
    answer_udp(app).await;
}

/// A new link: an ordinary one (no body), or with `{"play": true}` a play link, made only for a page on
/// this computer, since its key goes to the page.
async fn share_link_new(
    State(app): S,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    body: Bytes,
) -> Response {
    use crate::playlink::New;
    let Some(cell) = &app.shares else {
        return jerr(StatusCode::CONFLICT, NO_DATA_DIR);
    };
    let own = crate::share::same_machine(peer);
    match crate::playlink::parse_new(&body) {
        Some(New::Link) => {}
        Some(_) if app.nearby.is_none() => return jerr(StatusCode::CONFLICT, NO_DATA_DIR),
        Some(New::Play { stream }) if own => return play_link_new(&app, cell, stream),
        Some(_) => return jerr(StatusCode::FORBIDDEN, NOT_HERE),
        None => {
            return jerr(
                StatusCode::BAD_REQUEST,
                r#"body must be empty, {"play": true|false} or {"play": true, "stream": true|false}"#,
            )
        }
    }
    let (id, key) = match crate::share::new_link() {
        Ok(x) => x,
        Err(m) => return jerr(StatusCode::INTERNAL_SERVER_ERROR, m),
    };
    let added = crate::share::commit(
        &mut *cell.lock().unwrap(),
        |s| {
            s.add_link(id, key, now()).map_err(|_| {
                jerr(
                    StatusCode::CONFLICT,
                    format!(
                        "at most {} links; revoke one first",
                        crate::share::MAX_LINKS
                    ),
                )
            })
        },
        |s| save_shares(&app, s),
    );
    if let Err(r) = added {
        return r;
    }
    Json(share_json(&app, own)).into_response()
}

const NOT_HERE: &str =
    "a code that lets a device play is handled only on the computer the bridge runs on";

/// `stream`: whether the device that claims it may play from here.
fn play_link_new(app: &App, cell: &Mutex<crate::share::Shares>, stream: bool) -> Response {
    let made = crate::share::new_link();
    let (id, key) = match made.and_then(|(id, _)| Ok((id, crate::playlink::new_key()?))) {
        Ok(x) => x,
        Err(m) => return jerr(StatusCode::INTERNAL_SERVER_ERROR, m),
    };
    // held until the link is saved (`nearby`, then `shares`): no pair comes or goes meanwhile
    let n = match nearby(app) {
        Ok(c) => c.lock().unwrap(),
        Err(r) => return r,
    };
    let paired = |link: &str| n.data.pairs.iter().any(|p| p.via.as_deref() == Some(link));
    let added = crate::share::commit(
        &mut *cell.lock().unwrap(),
        |s| {
            s.add_play(id, key, stream, play_now(app), paired).map_err(|()| {
                jerr(
                    StatusCode::CONFLICT,
                    format!(
                        "at most {} codes, counting each whose device can still play from here; revoke one first",
                        crate::playlink::MAX_PLAYS
                    ),
                )
            })
        },
        |s| save_shares(app, s),
    );
    drop(n);
    if let Err(r) = added {
        return r;
    }
    Json(share_json(app, true)).into_response()
}

/// Revoked: a guest's link stops at its next request, a play link takes its pair with it.
async fn share_link_revoke(State(app): S, Path((_t, id)): Path<(String, String)>) -> Response {
    match &app.shares {
        Some(cell) => link_revoke(&app, cell, &id),
        None => jerr(StatusCode::CONFLICT, NO_DATA_DIR),
    }
}

/// The pair first, then the link: when the second save fails, asking again finishes it. `nearby` is held
/// over both, so a claim comes before them or finds the link gone.
fn link_revoke(app: &App, cell: &Mutex<crate::share::Shares>, id: &str) -> Response {
    crate::nudge::remember(app);
    let mut pairs = app.nearby.as_ref().map(|n| n.lock().unwrap());
    // whatever `plays` still holds: a pair this link made goes with it. An ordinary link made none.
    if let Some(n) = &mut pairs {
        match n.unpair_link(id, |d| save_nearby(app, d)) {
            Ok(gone) => gone.iter().for_each(|pid| app.lender.forget(pid)),
            Err(r) => return r,
        }
    }
    let mut s = cell.lock().unwrap();
    let play = s.plays.iter().any(|p| p.id == id);
    if play && pairs.is_none() {
        return jerr(StatusCode::CONFLICT, NO_DATA_DIR);
    }
    if play || s.links.iter().any(|l| l.id == id) {
        // saved first: a failed save leaves the key live in memory as it is on disk
        if let Err(r) = crate::share::commit(
            &mut *s,
            |x| {
                x.revoke(id);
                Ok(())
            },
            |x| save_shares(app, x),
        ) {
            return r;
        }
    }
    drop((s, pairs));
    crate::want_host::pairs_changed(app);
    StatusCode::NO_CONTENT.into_response()
}

/// The share listener's router: a link's list, a knock, a pair's list, and for a pair the owner lets
/// stream what this bridge holds of a torrent and its whole pieces, a request to download, the changes of a pair that
/// keeps in step, and a pair's "ask me now"; nothing else, ever.
pub fn share_router(app: Arc<App>) -> Router {
    Router::new()
        .route(crate::share::GUEST_LIST, get(guest_list))
        .route(crate::share::KNOCK, post(knock))
        .route(crate::share::PAIR_LIST, get(pair_list))
        .route(crate::relay_host::HAVE, get(relay_have))
        .route(crate::relay_host::PIECE, get(relay_piece))
        .route(crate::want_host::WANT, post(pair_want))
        .route(crate::instep_run::SYNC, post(pair_sync))
        .route(crate::nudge::NUDGE, post(pair_nudge))
        .layer(from_fn_with_state(app.clone(), share_guard))
        .with_state(app)
}

/// Every request of the share listener: method, `Host`, peer, no `Origin`, then what its route needs
/// (a live key; for a knock JSON and a peer on the home network, or on this machine's own Tailscale, which
/// `knock` takes for a play link only; for a pair a well-formed id, whose MAC
/// `pair_list` checks). Refusals have empty bodies.
async fn share_guard(
    State(app): S,
    ConnectInfo(at): ConnectInfo<crate::share::Ends>,
    mut req: Request,
    next: Next,
) -> Response {
    let Some(port) = share_port(&app) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    // before every other check: whatever else the request is, the key was in it
    if let Some(key) = crate::playlink::key_in_path(req.uri().path()) {
        burn_play(&app, key);
        return StatusCode::NOT_FOUND.into_response();
    }
    let peer = at.peer;
    let h = req.headers();
    let host = h
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let origin = h.get(header::ORIGIN).map(|v| v.as_bytes());
    let path = req.uri().path();
    if path == crate::share::KNOCK {
        let ifaces = crate::nearby::ifaces().unwrap_or_default();
        let nets = crate::nearby::home_nets(&ifaces);
        let way = crate::share::knock_way(at, &nets, crate::nearby::tailscale_ip(&ifaces));
        let ct = h.get(header::CONTENT_TYPE).map(|v| v.as_bytes());
        let ok = crate::share::knock_request_ok(req.method(), (host, port), way, origin, ct);
        if let Err(code) = ok {
            return code.into_response();
        }
        let home = way == Some(crate::share::Way::Home);
        req.extensions_mut().insert(HomeNets(nets, home));
    } else if crate::want_host::is_want(path) {
        let kind = h.get(header::CONTENT_TYPE).map(|v| v.as_bytes());
        let ok = crate::want_host::request_ok(req.method(), path, (host, port), peer, origin, kind);
        if let Err(code) = ok {
            return code.into_response();
        }
    } else if crate::nudge::is_nudge(path) {
        let ok = crate::nudge::request_ok(req.method(), path, (host, port), peer, origin);
        if let Err(code) = ok {
            return code.into_response();
        }
    } else if path.starts_with("/pair/") {
        let ok = crate::relay_host::pair_path_ok(req.method(), path, (host, port), peer, origin);
        if let Err(code) = ok {
            return code.into_response();
        }
    } else {
        if let Err(code) = crate::share::guest_request_ok(req.method(), host, port, peer, origin) {
            return code.into_response();
        }
        let key = path.split('/').nth(2).unwrap_or("");
        let id = app
            .shares
            .as_ref()
            .and_then(|s| s.lock().unwrap().check(key).map(str::to_string));
        let Some(id) = id else {
            return StatusCode::NOT_FOUND.into_response();
        };
        app.share_usage.lock().unwrap().note(&id, now(), peer.ip());
    }
    req.extensions_mut().insert(ConnectInfo(peer)); // what the routes take
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    res
}

/// A play link's key came in a request's path: void, in memory whether or not it can be saved. A save
/// that failed is tried again at the next such request; a start ends every unclaimed link anyway.
fn burn_play(app: &App, key: &str) {
    let Some(cell) = &app.shares else { return };
    let mut s = cell.lock().unwrap();
    if s.burn(key) {
        match write_shares(app, &s) {
            Ok(()) => s.unsaved = false,
            Err(e) => elogln!("saving share.json: {e}"),
        }
    }
}

/// A body that holds `permit` until it has been sent (or dropped), so the guest limit counts
/// answers in flight, not answers being built.
fn held_body(b: Vec<u8>, permit: tokio::sync::OwnedSemaphorePermit) -> Body {
    let chunks = tokio_stream::iter([Ok::<Bytes, std::convert::Infallible>(Bytes::from(b))]);
    Body::from_stream(chunks.map(move |c| {
        let _held = &permit;
        c
    }))
}

/// This machine's own addresses, Tailscale first, as a list tells them: a guest learns where else
/// the bridge it already reached can be reached (a link carries the same).
fn own_addrs() -> Value {
    share_addrs()
        .ordered()
        .iter()
        .map(|a| Value::from(a.to_string()))
        .collect()
}

/// What a list says about this bridge beside the etag's part: where it is now, and its install id.
fn name_self(app: &App, v: &mut Value) {
    v["addrs"] = own_addrs();
    if let Some(n) = &app.nearby {
        v["bid"] = n.lock().unwrap().data.bid.clone().into();
    }
}

/// Does the owner tell the pair `pid`, or any, which plugins are here?
fn tells_plugins(app: &App, pid: Option<&str>) -> bool {
    let n = app.nearby.as_ref().map(|n| n.lock().unwrap());
    n.is_some_and(|n| n.tells_plugins(pid))
}

/// The installed plugins, while the owner tells them to this pair: for `pair_list` only.
fn told_plugins(app: &App, pid: &str) -> Option<Value> {
    let on = tells_plugins(app, Some(pid));
    app.plugins.as_ref().filter(|_| on).map(|p| p.list())
}

async fn guest_list(State(app): S, Query(q): Query<HashMap<String, String>>) -> Response {
    let Ok(slot) = app.guest_slots.clone().try_acquire_owned() else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    let full = crate::share::listing(
        &app.name(),
        share_torrents(&app, None),
        crate::share::LIST_MAX_BYTES,
    );
    let mut v = crate::share::list_answer(full, q.get("etag").map(String::as_str));
    name_self(&app, &mut v);
    (
        [(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/json"),
        )],
        held_body(v.to_string().into_bytes(), slot),
    )
        .into_response()
}

// ---- Bridges nearby (nearby.rs) ----

/// The home networks a knock was checked against (`share_guard`), and whether it came from one.
#[derive(Clone)]
struct HomeNets(Vec<crate::nearby::Net>, bool);

fn home_nets() -> Vec<crate::nearby::Net> {
    crate::nearby::home_nets(&crate::nearby::ifaces().unwrap_or_default())
}

/// Milliseconds this bridge runs: what every limit in `nearby.rs` counts in.
pub fn mono(app: &App) -> u64 {
    app.clock.elapsed().as_millis() as u64
}

fn empty(code: u16) -> Response {
    StatusCode::from_u16(code)
        .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR)
        .into_response()
}

/// Another bridge on the home network asks for access, or asks again for the answer; or one there or on
/// this machine's Tailscale claims a play link.
async fn knock(
    State(app): S,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    axum::Extension(HomeNets(nets, home)): axum::Extension<HomeNets>,
    body: Body,
) -> Response {
    let std::net::IpAddr::V4(src) = peer.ip() else {
        return empty(403);
    };
    let read = axum::body::to_bytes(body, crate::nearby::KNOCK_BODY_LIMIT);
    let b = match tokio::time::timeout(Duration::from_secs(5), read).await {
        Ok(Ok(b)) => b,
        Ok(Err(_)) => return empty(413),
        Err(_) => return empty(408),
    };
    let Some(cell) = &app.nearby else {
        return empty(400);
    };
    let (code, v) = if let Some(k) = crate::playlink::parse_knock(&b) {
        claim_play(&app, cell, src, &k)
    } else if !home {
        return empty(403); // asking a stranger happens at home only
    } else if let Some(k) = crate::nearby::parse_knock(&b) {
        let routers = routers_now();
        let mut n = cell.lock().unwrap();
        n.routers = routers;
        n.settle(play_now(&app));
        n.knock(mono(&app), src, &nets, &k)
    } else {
        return empty(400);
    };
    match v {
        Some(v) => (self::code(code), Json(v)).into_response(),
        None => empty(code),
    }
}

/// `Nearby::play_knock` with this bridge's files: the link is saved as used, then the pair is saved.
fn claim_play(
    app: &App,
    cell: &Mutex<crate::nearby::Nearby>,
    src: Ipv4Addr,
    k: &crate::playlink::PlayKnock,
) -> crate::nearby::Reply {
    let Some(shares) = &app.shares else {
        return (404, None);
    };
    let linked = links_kept(app);
    let (mut n, mut s) = (cell.lock().unwrap(), shares.lock().unwrap());
    // stopped since `share_guard` let the request in (its body may take 5 s): no link is used up, and no
    // pair waits for sharing to start again
    if !s.on {
        return (404, None);
    }
    let at = play_now(app);
    s.settle(at);
    let plays = s.plays.clone();
    let spend = |id: &str| {
        crate::share::commit(
            &mut *s,
            |x| x.spend(id, at).then_some(()).ok_or_else(|| empty(409)),
            |x| save_shares(app, x),
        )
    };
    let before = n.data.pairs.len();
    let r = n.play_knock(at, src, (&plays, linked), k, spend, |d| save_nearby(app, d));
    let made = n.data.pairs.get(before).map(|p| p.pid.clone());
    drop((n, s));
    // it counts when the owner says that the device is his own, which may be later and elsewhere
    if let Some(pid) = made {
        linked_at(app, &pid, home_of(src));
    }
    r
}

/// The list for a bridge the owner allowed, sealed under the pair's key.
async fn pair_list(
    State(app): S,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(pid): Path<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let Some(cell) = &app.nearby else {
        return empty(404);
    };
    let of = |k: &str| q.get(k).map(String::as_str).unwrap_or("");
    let (n, etag) = (of("n"), of("etag"));
    let ok = cell
        .lock()
        .unwrap()
        .check_pair(mono(&app), &pid, (n, etag, of("m")));
    let secret = match ok {
        Ok(s) => s,
        Err(c) => return empty(c),
    };
    let Ok(slot) = app.guest_slots.clone().try_acquire_owned() else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    cell.lock().unwrap().note_use(&pid, now(), peer.ip());
    let full = crate::share::pair_listing(
        &app.name(),
        share_torrents(&app, Some(&pid)),
        crate::share::LIST_MAX_BYTES,
        told_plugins(&app, &pid).as_ref(),
    );
    let mut v = crate::share::list_answer(full, Some(etag));
    name_self(&app, &mut v);
    crate::relay_host::mark_list(&mut v, cell.lock().unwrap().streams(&pid));
    let asks = app.wants.is_some() && cell.lock().unwrap().asks(&pid).is_some();
    crate::want_host::mark_list(&mut v, asks);
    let gives = crate::nudge::gives(&app, &cell.lock().unwrap(), &pid);
    crate::told::mark_list(&mut v, gives);
    cell.lock().unwrap().mark_ties(&pid, &mut v);
    match crate::nearby::seal(&secret, &pid, n, v.to_string().into_bytes()) {
        Some(b) => (
            [(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/octet-stream"),
            )],
            held_body(b, slot),
        )
            .into_response(),
        None => empty(500),
    }
}

/// A sealed request of a pair to download something here (`want_host::answer`).
async fn pair_want(
    State(app): S,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(pid): Path<String>,
    RawQuery(q): RawQuery,
    body: axum::body::Body,
) -> Response {
    crate::want_host::answer(app, peer.ip(), pid, q, body).await
}

/// A sealed message of a pair that keeps in step (`instep_run::answer`).
async fn pair_sync(
    State(app): S,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(pid): Path<String>,
    RawQuery(q): RawQuery,
    body: axum::body::Body,
) -> Response {
    crate::instep_run::answer(app, peer.ip(), pid, q, body).await
}

/// "Ask me now" from a pair (`nudge::answer`).
async fn pair_nudge(
    State(app): S,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path(pid): Path<String>,
    RawQuery(q): RawQuery,
    body: axum::body::Body,
) -> Response {
    crate::nudge::answer(app, peer.ip(), pid, q, body).await
}

async fn relay_have(
    State(app): S,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path((pid, hash)): Path<(String, String)>,
    RawQuery(q): RawQuery,
) -> Response {
    lend(app, peer, ("have", &pid, &hash, None), q).await
}

async fn relay_piece(
    State(app): S,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Path((pid, hash, index)): Path<(String, String, String)>,
    RawQuery(q): RawQuery,
) -> Response {
    lend(app, peer, ("piece", &pid, &hash, Some(&index)), q).await
}

/// A piece or `have` for a pair (`relay_host::answer`); `share_guard` checked the request.
async fn lend(
    app: Arc<App>,
    peer: SocketAddr,
    (kind, pid, tid, index): (&str, &str, &str, Option<&str>),
    q: Option<String>,
) -> Response {
    let Some(cell) = &app.nearby else {
        return empty(404);
    };
    let asked = crate::relay_host::Asked {
        kind,
        pid,
        tid,
        index,
        query: q.as_deref(),
    };
    let holder = Arc::new(store::Lending(app.clone(), Some(pid.to_string())));
    let at = (mono(&app), now(), peer.ip());
    let open = || share_port(&app).is_some();
    crate::relay_host::answer(app.lender.clone(), cell, holder, open, at, asked).await
}

/// What waits for the owner: requests, and the questions about another screen (`bothways.rs`). `None` without a data directory.
pub fn asking(app: &App) -> Option<usize> {
    let mut n = app.nearby.as_ref()?.lock().unwrap();
    n.settle(play_now(app));
    Some(n.asking(mono(app)) + n.questions())
}

fn nearby(app: &App) -> Result<&std::sync::Mutex<crate::nearby::Nearby>, Response> {
    app.nearby
        .as_ref()
        .ok_or_else(|| jerr(StatusCode::CONFLICT, NO_DATA_DIR))
}

/// Owner-only: the file holds the pairs' secrets.
fn save_nearby(app: &App, d: &crate::nearby::Data) -> Result<(), Response> {
    let dir = &app.store.dirs.data;
    crate::pairing::save_private(dir, crate::nearby::FILE, &d.file_bytes()).map_err(|e| {
        jerr(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("saving nearby.json: {e}"),
        )
    })
}

/// Change the stored part: saved first, then in memory.
fn change_nearby<R>(
    app: &App,
    f: impl FnOnce(&mut crate::nearby::Data) -> Result<R, Response>,
) -> Result<R, Response> {
    let mut n = nearby(app)?.lock().unwrap();
    crate::share::commit(&mut n.data, f, |d| save_nearby(app, d))
}

/// The sealed `list` of a bridge that let this one in may show that it is one of the pairs: then they are one device.
pub(crate) fn join_device(app: &App, h: &crate::nearby::Host, list: &[u8]) {
    let Some(cell) = &app.nearby else { return };
    let (fetch, save) = (wants_can(app).is_none(), |d: &_| save_nearby(app, d));
    let done = cell.lock().unwrap().join(h, list, fetch, save);
    if matches!(done, Ok(true)) {
        // nobody is told: a list that was read never makes this Mote send anything
        crate::instep_run::follow(app);
        crate::want_host::settle(app, crate::want_host::shared(app));
    }
}

/// The network this machine is on now, as nearby.json names it.
fn here_net() -> Option<String> {
    crate::nearby::home(&crate::nearby::ifaces()?, crate::lan_ip()).map(|n| n.cidr())
}

fn routers_now() -> Vec<crate::home::Router> {
    crate::neighbours::routers(&crate::nearby::ifaces().unwrap_or_default())
}

/// The home network the device at `ip` is on beside this machine now, as it would be kept (`home.rs`). `None`: it came
/// over Tailscale, or the network's router is not known.
fn home_of(ip: Ipv4Addr) -> Option<crate::home::Home> {
    let ifs = crate::nearby::ifaces()?;
    let net = crate::nearby::on_link(&crate::nearby::home_nets(&ifs), ip)?;
    crate::home::home_on(&crate::neighbours::routers(&ifs), &net.cidr())
}

/// The device `who` (a pair or a bridge that let this one in) was linked on the network `home`. This bridge stays findable there
/// only while the owner calls that device his own (`Data::found_at`). One that could not be saved is not noted; the link is
/// made all the same.
fn linked_at(app: &App, who: &str, home: Option<crate::home::Home>) {
    let (Some(cell), Some(h)) = (&app.nearby, home) else {
        return;
    };
    let mut n = cell.lock().unwrap();
    if n.data.clone().linked_at(who, h.clone()) {
        let note = |d: &mut crate::nearby::Data| Ok(d.linked_at(who, h));
        let _ = crate::share::commit(&mut n.data, note, |d| save_nearby(app, d));
    }
}

/// `own`: for a page on this bridge's own computer (`Own`).
fn nearby_json(app: &App, own: bool) -> Response {
    let Some(cell) = &app.nearby else {
        return Json(json!({ "available": false })).into_response();
    };
    let facts = crate::nearby::Facts {
        name: &app.name(),
        here: here_net(),
        nets: home_nets().iter().map(|n| n.cidr()).collect(),
        port: share_port(app).is_some() && udp_open(app),
        own,
    };
    let (search, routers) = (heard_json(app), routers_now());
    let mut n = cell.lock().unwrap();
    n.routers = routers;
    n.settle(play_now(app));
    let mut v = n.view(mono(app), &facts);
    v["search"] = search;
    Json(v).into_response()
}

/// What the page's searches under way have heard, as rows of the same form as their answer's.
fn heard_json(app: &App) -> Value {
    let (running, found) = {
        let h = app.hearing.lock().unwrap();
        (h.running(), h.found().to_vec())
    };
    let hosts = app
        .nearby
        .as_ref()
        .map_or_else(Vec::new, |n| n.lock().unwrap().data.hosts.clone());
    let found = crate::nearby::showable(&found, &hosts);
    json!({ "running": running, "found": found_rows(app, found, &hosts) })
}

/// One row for each bridge that answered. A paired one that answered only from another address than its
/// stored one is `known` only after it proved itself there (`follow_moved`).
fn found_rows(
    app: &App,
    all: Vec<crate::nearby::Found>,
    hosts: &[crate::nearby::Host],
) -> Vec<Value> {
    use crate::nearby as nb;
    let links = app
        .remotes
        .as_ref()
        .map(|r| r.lock().unwrap().list.clone())
        .unwrap_or_default();
    nb::one_each(all.clone(), hosts)
        .iter()
        .map(|f| {
            let known = match nb::known_host(hosts, f) {
                Some(h) => nb::stands(h, &all).then(|| h.id.clone()),
                None => links
                    .iter()
                    .find(|r| (r.ip, r.port) == (f.ip, f.port))
                    .map(|r| r.id.clone()),
            };
            // a link's bridge at an address the link does not have: only said, never asked with the key
            let moved = links
                .iter()
                .find(|r| known.is_none() && r.bid.as_ref() == Some(&f.bid))
                .map(|r| r.id.clone());
            json!({ "bid": f.bid, "name": f.name, "addr": format!("{}:{}", f.ip, f.port),
                    "known": known, "moved": moved })
        })
        .collect()
}

async fn nearby_get(State(app): S, Own(own): Own) -> Response {
    nearby_json(&app, own)
}

async fn nearby_put(State(app): S, Own(own): Own, body: Bytes) -> Response {
    use crate::nearby::Change;
    let Some(c) = crate::nearby::parse_change(&body) else {
        return jerr(
            StatusCode::BAD_REQUEST,
            r#"body must be one of {"visible": true|false}, {"asks": true|false}, {"here": true}, {"here": true, "for": 60 to 600}"#,
        );
    };
    let here = here_net();
    let on: Vec<String> = home_nets().iter().map(|n| n.cidr()).collect();
    let routers = routers_now();
    let done = change_nearby(&app, |d| {
        let home = here.as_ref();
        let home = home.and_then(|n| crate::home::home_on(&routers, n));
        let is_home =
            |d: &crate::nearby::Data, n: &str| crate::home::is_home(&d.found_at(), &routers, n);
        match (&c, here) {
            (Change::Visible(false), _) => d.hide(&on),
            (Change::Asks(take), _) => d.asks = *take,
            // known by its router too, where that can be read
            (Change::Visible(true) | Change::Here, Some(_)) if home.is_some() => {
                home.into_iter().for_each(|h| d.show_at_home(h));
            }
            // it has no end there already
            (Change::HereFor(_), Some(net)) if is_home(d, &net) => {}
            // visible means visible somewhere: here
            (Change::Visible(true) | Change::Here, Some(net)) => d.show_on(&net),
            (Change::HereFor(secs), Some(net)) => d.show_for(&net, *secs, play_now(&app)),
            (Change::Visible(true) | Change::Here | Change::HereFor(_), None) => {
                return Err(jerr(
                    StatusCode::CONFLICT,
                    "this computer is not on a home network",
                ))
            }
        }
        Ok(())
    });
    if let Err(r) = done {
        return r;
    }
    if c == Change::Asks(false) {
        if let Some(n) = &app.nearby {
            n.lock().unwrap().drop_requests();
        }
    }
    nearby_json(&app, own)
}

/// The owner takes back one of the networks this bridge is found on without an end (`homes` in `GET /nearby`).
async fn nearby_home_forget(
    State(app): S,
    Own(own): Own,
    Path((_t, id)): Path<(String, String)>,
) -> Response {
    let cell = match nearby(&app) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let gone = cell
        .lock()
        .unwrap()
        .forget_home(&id, |d| save_nearby(&app, d));
    match gone {
        Ok(true) => nearby_json(&app, own),
        Ok(false) => jerr(StatusCode::NOT_FOUND, "no such network"),
        Err(r) => r,
    }
}

/// Ask on this machine's own home networks and list what answers: by broadcast, and directly the
/// addresses the system knows there and those that answered before (`nb::direct_targets`). When that
/// found no Mote and the page is this computer's, each address of the network in use too (`ask_each`).
async fn nearby_search(
    State(app): S,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    body: Bytes,
) -> Response {
    use crate::nearby as nb;
    let cell = match nearby(&app) {
        Ok(c) => c,
        Err(r) => return r,
    };
    if !body.is_empty() {
        return jerr(StatusCode::BAD_REQUEST, "this request takes no body");
    }
    if !app.discover_on.load(Ordering::Relaxed) {
        return jerr(StatusCode::CONFLICT, TURNED_OFF);
    }
    let Ok(_slot) = app.search_slot.try_acquire() else {
        return jerr(StatusCode::TOO_MANY_REQUESTS, "a search is already running");
    };
    let _hearing = Heard::start(&app);
    let ifaces = crate::nearby::ifaces().unwrap_or_default();
    let nets = nb::home_nets(&ifaces);
    let errands = nb::usual_errands(&nets, &ask_directly(cell, &ifaces));
    let mut all = match run_search(&app, cell, errands, &nets, None).await {
        Ok(f) => f,
        Err(m) => return jerr(StatusCode::INTERNAL_SERVER_ERROR, m),
    };
    if all.is_empty() && crate::share::same_machine(peer) {
        let net = nb::here(&nb::asked_nets(&ifaces), crate::lan_ip());
        if let Some(net) = net {
            all = ask_each(&app, cell, net, &nets).await;
        }
    }
    // whoever answers with a paired bridge's id can hold each proof to its own time limit, and the page
    // gives up on the search after a minute
    let _ = tokio::time::timeout(PROVE_WITHIN, follow_moved(&app, &all, true)).await;
    let hosts = cell.lock().unwrap().data.hosts.clone();
    Json(json!({ "found": found_rows(&app, all, &hosts) })).into_response()
}

/// Whom a search asks directly, besides by broadcast: what the system's neighbour table holds and what
/// answered before, where that may be asked.
fn ask_directly(
    cell: &Mutex<crate::nearby::Nearby>,
    ifaces: &[crate::nearby::Iface],
) -> Vec<(Ipv4Addr, Ipv4Addr)> {
    let mut known = cell.lock().unwrap().seen_addresses();
    known.extend(crate::neighbours::neighbours());
    let asked = crate::nearby::asked_nets(ifaces);
    crate::nearby::direct_targets(&asked, known, route_to)
}

/// From which address of its own this computer would send to `a`. Nothing is sent to find that out.
fn route_to(a: Ipv4Addr) -> Option<std::net::IpAddr> {
    crate::tickets::local_ip_toward(SocketAddr::from((a, crate::nearby::UDP_PORT)))
}

/// A search of the page's, while it runs: what it hears is in `GET /nearby`.
struct Heard(Arc<App>);

impl Heard {
    fn start(app: &Arc<App>) -> Heard {
        app.hearing.lock().unwrap().start();
        Heard(app.clone())
    }
}

impl Drop for Heard {
    fn drop(&mut self) {
        self.0.hearing.lock().unwrap().end();
    }
}

/// Run the errands of a search, until `stop` if there is one, and give what answered. Each answer is
/// recorded and told as it comes.
async fn run_search(
    app: &App,
    cell: &Mutex<crate::nearby::Nearby>,
    errands: Vec<crate::nearby::Errand>,
    nets: &[crate::nearby::Net],
    stop: Option<&tokio_util::sync::CancellationToken>,
) -> Result<Vec<crate::nearby::Found>, String> {
    let bid = cell.lock().unwrap().data.bid.clone();
    let mut all = Vec::new();
    let run = crate::nearby::search(errands, nets, &bid, |f| {
        cell.lock().unwrap().record_heard(f, &all);
        app.hearing.lock().unwrap().hear(f);
        all.push(f.clone());
    });
    match stop {
        Some(stop) => {
            tokio::select! {
                r = run => r?,
                () = stop.cancelled() => {}
            }
        }
        None => run.await?,
    }
    Ok(all)
}

/// The one round by address under way, until it is dropped (`nb::Sweeps` says when one may start).
struct Sweeping<'a>(&'a App);

impl Drop for Sweeping<'_> {
    fn drop(&mut self) {
        self.0.sweep.lock().unwrap().end();
    }
}

fn stop_sweep(app: &App) {
    app.sweep.lock().unwrap().stop();
}

/// The question once to each address around this computer's own on `net`, 256 at most, unless a round
/// runs or `net` had one in the last 5 minutes. What answered.
async fn ask_each(
    app: &App,
    cell: &Mutex<crate::nearby::Nearby>,
    net: crate::nearby::Net,
    nets: &[crate::nearby::Net],
) -> Vec<crate::nearby::Found> {
    use crate::nearby as nb;
    let Some(stop) = app.sweep.lock().unwrap().start(mono(app), &net) else {
        return Vec::new();
    };
    let _run = Sweeping(app);
    // turned off before there was a round for that to stop
    if !app.discover_on.load(Ordering::Relaxed) {
        return Vec::new();
    }
    let direct = nb::direct_targets(&[net], nb::sweep_addresses(&net), route_to);
    run_search(app, cell, nb::sweep_errands(&direct), nets, Some(&stop))
        .await
        .unwrap_or_default()
}

/// How long a search of the page's waits for moved bridges to prove themselves.
const PROVE_WITHIN: Duration = Duration::from_secs(20);

/// Every paired bridge that did not answer where it is stored is asked for its list where its id did
/// (`nb::moved`), and its new address is kept only when that opens. `named`: one that says its stored
/// address is still among its own is left alone. The ids of those that proved a new address.
async fn follow_moved(app: &App, all: &[crate::nearby::Found], named: bool) -> Vec<String> {
    let mut done: Vec<String> = Vec::new();
    let Some(cell) = &app.nearby else { return done };
    let mut hosts = cell.lock().unwrap().data.hosts.clone();
    if named {
        hosts.retain(|h| !crate::nearby::stands(h, all));
    }
    for (h, ip, port) in crate::nearby::moved(all, &hosts) {
        if !done.contains(&h.id) && follow_host(app, &h, ip, port).await {
            done.push(h.id);
        }
    }
    done
}

/// A paired bridge may be at `ip:port` now: kept once its list, asked for only there with the pair's
/// MAC, opens under the pair's key. No secret goes to an address that is not it.
async fn follow_host(app: &App, h: &crate::nearby::Host, ip: Ipv4Addr, port: u16) -> bool {
    use crate::remotes::{is_there, Scope, ADD_TIMEOUT};
    let there = crate::nearby::Host {
        ip,
        port,
        alt: None,
        ..h.clone()
    };
    is_there(Scope::Lan, &there, ADD_TIMEOUT).await
        && change_nearby(app, |d| {
            for x in d.hosts.iter_mut().filter(|x| x.id == h.id) {
                (x.ip, x.port) = (ip, port);
            }
            Ok(())
        })
        .is_ok()
}

/// A paired bridge does not answer where it is stored: one search on the home networks, as the page's
/// (only while `discover` is on, at most one in 5 minutes), and what answers with a pair's id is
/// tried. When that does not bring `sought`, `ask_each` on the network of its stored address. Never for a link: its key goes to no address a search found.
pub(crate) async fn find_hosts_again(app: Arc<App>, sought: crate::nearby::Host) {
    use crate::nearby as nb;
    let Some(cell) = &app.nearby else { return };
    let nets = home_nets();
    if nets.is_empty() || !app.discover_on.load(Ordering::Relaxed) {
        return;
    }
    let (all, ifaces) = {
        let Ok(_slot) = app.search_slot.try_acquire() else {
            return;
        };
        if !app.follow.lock().unwrap().search(mono(&app)) {
            return;
        }
        let ifaces = crate::nearby::ifaces().unwrap_or_default();
        let errands = nb::usual_errands(&nets, &ask_directly(cell, &ifaces));
        let all = run_search(&app, cell, errands, &nets, None).await;
        (all.unwrap_or_default(), ifaces)
    };
    // its stored address just failed, so what it says about it does not count
    let proven = follow_moved(&app, &all, false).await;
    if nb::brought(&sought, &all, &proven) {
        return;
    }
    // each address, but only on the network it was stored on: never on another one
    let asked = nb::asked_nets(&ifaces);
    if let Some(net) = nb::net_of(&asked, crate::lan_ip(), sought.ip) {
        let all = ask_each(&app, cell, net, &nets).await;
        follow_moved(&app, &all, false).await;
    }
}

/// This machine's address on the home network it shares with `a`, when a home address a list named may
/// be asked now (`remotes::via_home`, `Follow::home`).
fn home_way(app: &App, a: Ipv4Addr, port: u16, link: Option<&str>) -> Option<Ipv4Addr> {
    let route = crate::tickets::local_ip_toward(SocketAddr::from((a, port)));
    let mine = crate::remotes::via_home(route, &home_nets(), a)?;
    let now = mono(app);
    let mut follow = app.follow.lock().unwrap();
    let may = match link {
        Some(id) => follow.link_home(now, id, a),
        None => follow.home(now, a),
    };
    may.then_some(mine)
}

fn too_many_bridges() -> Response {
    let n = crate::remotes::MAX_REMOTES;
    jerr(
        StatusCode::CONFLICT,
        format!("this bridge already remembers {n} others; remove one first"),
    )
}

/// How many bridges are connected by a link.
fn links_kept(app: &App) -> usize {
    app.remotes
        .as_ref()
        .map_or(0, |r| r.lock().unwrap().list.len())
}

/// Ask a bridge a search of this run found. Answers once the other bridge shows the request (or did
/// not take it); the answer itself is waited for in the background, page or no page.
async fn nearby_ask(State(app): S, body: Bytes) -> Response {
    use crate::nearby as nb;
    let cell = match nearby(&app) {
        Ok(c) => c,
        Err(r) => return r,
    };
    if !app.discover_on.load(Ordering::Relaxed) {
        return jerr(StatusCode::CONFLICT, TURNED_OFF);
    }
    let Some((bid, both)) = nb::parse_ask(&body) else {
        return jerr(
            StatusCode::BAD_REQUEST,
            r#"body must be {"bid": "<16 hex>"}, optionally with "both": bool"#,
        );
    };
    // what cannot be offered now leaves the ask one way, as before
    let back = both.then(|| offer_back(&app, cell).ok()).flatten();
    let id = match crate::remotes::new_id() {
        Ok(i) => i,
        Err(m) => return jerr(StatusCode::INTERNAL_SERVER_ERROR, m),
    };
    let links = links_kept(&app);
    let nets = home_nets();
    let (f, asker, near) = {
        let mut n = cell.lock().unwrap();
        let Some(f) = n.found(&bid) else {
            return jerr(StatusCode::NOT_FOUND, "no search found that bridge");
        };
        if let Some(o) = n.out.iter().find(|o| o.bid == bid && o.state == "wait") {
            return Json(o.to_json(mono(&app))).into_response();
        }
        if !n.room_for(&bid, links) {
            return too_many_bridges();
        }
        if n.asks_out() >= nb::MAX_OUT {
            return jerr(
                StatusCode::TOO_MANY_REQUESTS,
                "two bridges are being asked already",
            );
        }
        let asker = match nb::Asker::with_offer(&f, &n.data.bid, &app.name(), back) {
            Ok(a) => a,
            Err(m) => return jerr(StatusCode::BAD_GATEWAY, m),
        };
        n.out.retain(|o| o.bid != bid);
        n.out.push(nb::Out {
            id: id.clone(),
            bid: bid.clone(),
            name: f.name.clone(),
            addr: format!("{}:{}", f.ip, f.port),
            code: None,
            state: "wait",
            at: mono(&app),
            remote: None,
        });
        let near = nb::on_link(&nets, f.ip).is_some(); // still on the network it was found on
        (f, asker, near)
    };
    // on its own task: a page that closes now drops this request, and the ask must still go on or end
    let (tx, rx) = tokio::sync::oneshot::channel();
    let run = run_ask(app.clone(), id.clone(), f, asker, near, tx);
    if let Some(shown) = nb::on_its_own(run, rx).await {
        return Json(shown).into_response();
    }
    let listed = cell.lock().unwrap().out.iter().any(|o| o.id == id);
    if listed {
        jerr(StatusCode::INTERNAL_SERVER_ERROR, "the ask failed")
    } else {
        jerr(StatusCode::NOT_FOUND, "cancelled")
    }
}

/// `nearby::run_ask` with this bridge's clock, network and files.
async fn run_ask(
    app: Arc<App>,
    id: String,
    f: crate::nearby::Found,
    asker: crate::nearby::Asker,
    near: bool,
    shown: tokio::sync::oneshot::Sender<Value>,
) {
    use crate::nearby as nb;
    let Some(cell) = &app.nearby else { return };
    let line = nb::Line {
        scope: crate::remotes::Scope::Lan,
        near,
        every: nb::POLL_EVERY,
        clock: || mono(&app),
    };
    nb::run_ask(cell, &id, &f, asker, line, shown, |pid, secret, back| {
        keep_host(&app, &id, &f, (pid, secret), back)
    })
    .await
}

/// Store a bridge that allowed our ask `id`, unless that was cancelled. `back`: it took up the other direction, which is
/// held until the owner's press (`bothways.rs`).
async fn keep_host(
    app: &App,
    id: &str,
    f: &crate::nearby::Found,
    (pid, secret): (String, [u8; 32]),
    back: Option<crate::playlink::Back>,
) {
    let (Some(cell), Ok(remote)) = (&app.nearby, crate::remotes::new_id()) else {
        return; // `nearby::run_ask` ends the ask
    };
    let h = crate::nearby::Host {
        id: remote,
        pid,
        secret,
        bid: f.bid.clone(),
        ip: f.ip,
        port: f.port,
        alt: None,
        name: f.name.clone(),
        added: now(),
        pair: None,
        sync: false,
        own: None,
        look: true,
    };
    let _g = app.remote_op.lock().await;
    let links = links_kept(app);
    let mut n = cell.lock().unwrap();
    let ip = h.ip;
    // the digits the other owner typed: the card shows them again
    let code = n
        .out
        .iter()
        .find(|o| o.id == id)
        .and_then(|o| o.code.clone());
    n.keep(id, h, links, |d| save_nearby(app, d));
    let kept = n.out.iter().find(|o| o.id == id);
    let kept = kept.and_then(|o| o.remote.clone());
    // stopped meanwhile: no pair that would wait for sharing to start again
    let back = back.filter(|_| share_port(app).is_some());
    if let Some((host, code)) = kept.clone().zip(code) {
        n.ask_look((&host, &code), back, play_now(app));
    }
    drop(n);
    if let Some(host) = kept {
        linked_at(app, &host, home_of(ip));
    }
    crate::instep_run::follow(app); // connected anew, its switch is off
}

async fn nearby_ask_stop(State(app): S, Path((_t, id)): Path<(String, String)>) -> Response {
    let cell = match nearby(&app) {
        Ok(c) => c,
        Err(r) => return r,
    };
    crate::nudge::remember(&app);
    let mut n = cell.lock().unwrap();
    let before: Vec<String> = n.data.hosts.iter().map(|h| h.id.clone()).collect();
    let done = n.cancel(&id, |d| save_nearby(&app, d));
    // a yes taken back: no piece is asked of that bridge again, from now on
    for gone in before
        .iter()
        .filter(|b| !n.data.hosts.iter().any(|h| &h.id == *b))
    {
        app.asker.forget(gone);
        app.pull.forget_host(gone);
    }
    drop(n);
    crate::want_host::pairs_changed(&app);
    done.map_or_else(|r| r, |()| StatusCode::NO_CONTENT.into_response())
}

async fn nearby_answer(State(app): S, Own(own): Own, body: Bytes) -> Response {
    use crate::nearby::AnswerErr;
    let cell = match nearby(&app) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let Some(mut v) = crate::nearby::parse_answer(&body) else {
        return jerr(
            StatusCode::BAD_REQUEST,
            r#"body must be {"rid": "<8 hex>", "allow": bool, "block": bool}, with an allow optionally "stream": bool and "both": bool"#,
        );
    };
    let links = links_kept(&app);
    crate::nudge::remember(&app);
    let (done, made) = {
        let mut n = cell.lock().unwrap();
        n.settle(play_now(&app));
        v.back = v.back && n.room_to_return(links);
        let before = n.returns.len();
        let done = n.answer(mono(&app), now(), &v, |d| save_nearby(&app, d));
        // the pair made just now
        let pair = n.data.pairs.last().filter(|_| done.is_ok() && v.allow);
        let pair = pair.map(|p| (p.pid.clone(), p.ip));
        // it offered the other direction, and that was taken up
        if let (true, Some((pid, _))) = (n.returns.len() > before, &pair) {
            tokio::spawn(seek_return(app.clone(), pid.clone()));
        }
        (done, pair)
    };
    if let Some((pid, ip)) = made {
        linked_at(&app, &pid, home_of(ip));
    }
    // a block, or the same bridge allowed again, may have taken a pair away
    let live = cell.lock().unwrap().streaming();
    app.lender.only(&live);
    crate::want_host::pairs_changed(&app);
    match done {
        Ok(_) => nearby_json(&app, own),
        Err(AnswerErr::Gone | AnswerErr::Held) => {
            jerr(StatusCode::NOT_FOUND, "that request is gone")
        }
        Err(AnswerErr::Full) => jerr(
            StatusCode::CONFLICT,
            "at most 16 bridges can be allowed; remove one first",
        ),
        Err(AnswerErr::Save(r)) => r,
    }
}

/// How often the other direction is tried, until the press on that computer, and how long one try may take.
const RETURN_EVERY: Duration = Duration::from_secs(3);
const RETURN_WITHIN: Duration = Duration::from_secs(4);

/// The bridge of the pair `pid` offered to let this one in, and the owner typed its digits: it is asked for its sealed
/// list at the address its knock came from, until that opens (its owner pressed) or the time is over. Nothing is stored before.
async fn seek_return(app: Arc<App>, pid: String) {
    use crate::{
        bothways::Next,
        remotes::{fetch_usual, Scope},
    };
    loop {
        tokio::time::sleep(RETURN_EVERY).await;
        let Some(n) = &app.nearby else { return };
        let nets = home_nets();
        let next = n.lock().unwrap().returning(&pid, &nets, play_now(&app));
        let h = match next {
            Next::Over => return,
            Next::Away => continue,
            Next::Ask(h) => h,
        };
        let since = app.pull.generation();
        let Ok((list, at)) = fetch_usual(Scope::Lan, &h, RETURN_WITHIN).await else {
            continue;
        };
        if keep_return(&app, &pid, &h.name, (&list, at, since)).await {
            return;
        }
    }
}

/// -> false: it could not be saved or there is no place for it now, and it is tried again.
async fn keep_return(
    app: &App,
    pid: &str,
    called: &str,
    (list, at, since): (&[u8], Ipv4Addr, u64),
) -> bool {
    use crate::{bothways::Returned, remotes as rm};
    let (Some(cell), Ok(id)) = (&app.nearby, rm::new_id()) else {
        return true;
    };
    let _g = app.remote_op.lock().await; // the 8 places are counted by one at a time
    let said = serde_json::from_slice::<Value>(list).ok();
    let said = said.as_ref().and_then(|v| v["name"].as_str());
    let name = crate::share::clean_name(&rm::final_name("", said, called));
    let links = links_kept(app);
    let new = (id.clone(), name);
    let save = |d: &crate::nearby::Data| save_nearby(app, d);
    let done = cell
        .lock()
        .unwrap()
        .returned(pid, new, links, play_now(app), save);
    match done {
        Ok(Returned::Stored) => {
            app.reached.lock().unwrap().insert(id.clone(), at);
            app.pull.note_list_since(&id, list, since);
            crate::instep_run::follow(app); // the owner may have said already that it is his own
            true
        }
        Ok(Returned::Gone) => true,
        Ok(Returned::Full) | Err(_) => false,
    }
}

/// The asking side's owner: does the other screen say "linked"? Until this press nothing is answered under that pair, so it
/// is taken only from a page on this computer.
async fn nearby_confirm(State(app): S, Own(own): Own, body: Bytes) -> Response {
    use crate::nearby::AnswerErr;
    let cell = match nearby(&app) {
        Ok(c) => c,
        Err(r) => return r,
    };
    if !own {
        return jerr(StatusCode::FORBIDDEN, NOT_THIS);
    }
    let Some(c) = crate::bothways::parse_confirm(&body) else {
        return jerr(
            StatusCode::BAD_REQUEST,
            r#"body must be {"pid": "<p and 7 hex>", "yes": bool}, with a yes optionally "stream": bool, or {"remote": "<8 hex>", "yes": bool}"#,
        );
    };
    crate::nudge::remember(&app);
    let at = play_now(&app);
    let save = |d: &crate::nearby::Data| save_nearby(&app, d);
    const OVER: &str = "that is over; ask again";
    if !c.yes {
        let gone = cell.lock().unwrap().refuse(at, &c.who, save);
        return match gone {
            Ok(Some(id)) => {
                crate::want_host::pairs_changed(&app);
                app.asker.forget(&id);
                app.pull.forget_host(&id);
                app.reached.lock().unwrap().remove(&id);
                nearby_json(&app, own)
            }
            Ok(None) => jerr(StatusCode::NOT_FOUND, OVER),
            Err(r) => r,
        };
    }
    let (done, ip) = {
        let mut n = cell.lock().unwrap();
        let done = n.confirm(at, &c, save);
        let pair = n.data.pairs.iter().find(|p| p.pid == c.who);
        let ip = pair.map(|p| p.ip).filter(|_| matches!(done, Ok(true)));
        (done, ip)
    };
    // noted with the bridge itself already, unless the network's router was not known then
    linked_at(&app, &c.who, ip.and_then(home_of));
    // the same bridge linked anew may have taken a pair away
    let live = cell.lock().unwrap().streaming();
    app.lender.only(&live);
    crate::want_host::pairs_changed(&app);
    match done {
        Ok(true) => nearby_json(&app, own),
        Ok(false) | Err(AnswerErr::Gone | AnswerErr::Held) => jerr(StatusCode::NOT_FOUND, OVER),
        Err(AnswerErr::Full) => jerr(
            StatusCode::CONFLICT,
            "at most 16 bridges can be allowed; remove one first",
        ),
        Err(AnswerErr::Save(r)) => r,
    }
}

async fn nearby_unpair(
    State(app): S,
    Path((_t, pid)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let cell = match nearby(&app) {
        Ok(c) => c,
        Err(r) => return r,
    };
    unpair_now(&app, cell, &pid, both_ways(&q))
}

/// `?both=1`: the device goes in both directions.
fn both_ways(q: &HashMap<String, String>) -> bool {
    q.get("both").is_some_and(|b| b == "1")
}

/// The pair `pid` goes, and with `both`, in the same write, the bridge the same claim made.
fn unpair_now(app: &App, cell: &Mutex<crate::nearby::Nearby>, pid: &str, both: bool) -> Response {
    crate::nudge::remember(app);
    let mut n = cell.lock().unwrap();
    let hosts = n.data.hosts.iter();
    let same = hosts.filter(|h| both && h.pair.as_deref() == Some(pid));
    let same: Vec<String> = same.map(|h| h.id.clone()).collect();
    let done = n.unpair(pid, both, |d| save_nearby(app, d));
    drop(n);
    pair_changed(app, cell, pid);
    crate::want_host::pairs_changed(app);
    for id in &same {
        app.asker.forget(id);
        app.pull.forget_host(id); // no piece is asked of it again, from now on
        if done.is_ok() {
            app.reached.lock().unwrap().remove(id);
        }
    }
    done.map_or_else(|r| r, |()| StatusCode::NO_CONTENT.into_response())
}

/// After a change to a pair, or a try: what is under way to it is cut only when it may not stream now. A
/// change that could not be saved took nothing away.
fn pair_changed(app: &App, cell: &Mutex<crate::nearby::Nearby>, pid: &str) {
    app.lender.forget_ids(pid); // worked out again when it next asks
    let streams = cell.lock().unwrap().streams(pid);
    if !streams {
        app.lender.forget(pid);
    }
}

/// The owner says that a new pair is theirs: this bridge plays from it too, where its claim offered that.
async fn pair_mine(
    app: &App,
    cell: &Mutex<crate::nearby::Nearby>,
    pid: &str,
    own: bool,
) -> Response {
    use crate::nearby::AnswerErr;
    let id = match crate::remotes::new_id() {
        Ok(i) => i,
        Err(m) => return jerr(StatusCode::INTERNAL_SERVER_ERROR, m),
    };
    let _g = app.remote_op.lock().await; // the 8 places are counted by one at a time
    let links = links_kept(app);
    let save = |d: &crate::nearby::Data| save_nearby(app, d);
    let done = cell.lock().unwrap().mine(pid, id, links, now(), save);
    crate::want_host::pairs_changed(app);
    match done {
        Ok(true) => nearby_json(app, own),
        Ok(false) | Err(AnswerErr::Gone | AnswerErr::Held) => {
            jerr(StatusCode::NOT_FOUND, "that bridge is not allowed")
        }
        Err(AnswerErr::Full) => too_many_bridges(),
        Err(AnswerErr::Save(r)) => r,
    }
}

/// The owner lets an allowed bridge stream from this one, or stops it; or has seen a new pair.
async fn nearby_pair_put(
    State(app): S,
    Own(own): Own,
    Path((_t, pid)): Path<(String, String)>,
    body: Bytes,
) -> Response {
    let cell = match nearby(&app) {
        Ok(c) => c,
        Err(r) => return r,
    };
    if let Some(back) = crate::nearby::seen_change(&body) {
        if back {
            return pair_mine(&app, cell, &pid, own).await;
        }
        let done = cell.lock().unwrap().seen(&pid, |d| save_nearby(&app, d));
        crate::want_host::pairs_changed(&app);
        return match done {
            Ok(true) => nearby_json(&app, own),
            Ok(false) => jerr(StatusCode::NOT_FOUND, "that bridge is not allowed"),
            Err(r) => r,
        };
    }
    use crate::nearby::PairChange as P;
    if let Some(to @ (P::Fetch(_) | P::FetchAsk(_) | P::FetchRoom(_))) =
        crate::nearby::parse_pair_change(&body)
    {
        return pair_fetch(&app, cell, &pid, to, own);
    }
    if let Some(P::Plugins(on)) = crate::nearby::parse_pair_change(&body) {
        let save = |d: &crate::nearby::Data| save_nearby(&app, d);
        let done = cell.lock().unwrap().set_plugins(Some(&pid), on, save);
        crate::nudge::changed(&app);
        return match done {
            Ok(true) => nearby_json(&app, own),
            Ok(false) => jerr(StatusCode::NOT_FOUND, "that bridge is not allowed"),
            Err(r) => r,
        };
    }
    let done = cell
        .lock()
        .unwrap()
        .put_pair(&pid, &body, |d| save_nearby(&app, d));
    pair_changed(&app, cell, &pid);
    crate::nudge::changed(&app);
    match done {
        None => jerr(
            StatusCode::BAD_REQUEST,
            r#"body must be {"stream": bool}, {"seen": true}, {"seen": true, "back": true}, {"fetch": bool}, {"fetchAsk": bool}, {"fetchRoom": bytes or null} or {"plugins": bool}"#,
        ),
        Some(Ok(true)) => nearby_json(&app, own),
        Some(Ok(false)) => jerr(StatusCode::NOT_FOUND, "that bridge is not allowed"),
        Some(Err(r)) => r,
    }
}

const LOOK_FIRST: &str = "say first whether its screen says that you are linked";
const NOT_THIS: &str = "not-this-computer";

/// The owner says whose a linked device is (`Nearby::set_own`): from this computer only.
async fn nearby_own(
    State(app): S,
    Own(own): Own,
    Path((_t, id)): Path<(String, String)>,
    body: Bytes,
) -> Response {
    use crate::nearby::AnswerErr;
    if !own {
        return jerr(StatusCode::FORBIDDEN, NOT_THIS);
    }
    let Some(whose) = crate::nearby::parse_own(&body) else {
        return jerr(
            StatusCode::BAD_REQUEST,
            r#"body must be {"own": "mine"} or {"own": "other"}"#,
        );
    };
    let (cell, new) = match (nearby(&app), crate::remotes::new_id()) {
        (Ok(c), Ok(i)) => (c, i),
        (Err(r), _) => return r,
        (_, Err(m)) => return jerr(StatusCode::INTERNAL_SERVER_ERROR, m),
    };
    let _g = app.remote_op.lock().await; // as in `pair_mine`
    let at = (new, links_kept(&app), now());
    let fetch = wants_can(&app).is_none();
    crate::nudge::remember(&app);
    let save = |d: &crate::nearby::Data| save_nearby(&app, d);
    let done = {
        let mut n = cell.lock().unwrap();
        n.settle(play_now(&app)); // a wait for the press that is over keeps nobody
        n.set_own(&id, whose, fetch, at, save)
    };
    crate::want_host::pairs_changed(&app);
    match done {
        Ok(true) => nearby_json(&app, own),
        Ok(false) | Err(AnswerErr::Gone) => jerr(StatusCode::NOT_FOUND, "no such device"),
        Err(AnswerErr::Held) => jerr(StatusCode::CONFLICT, LOOK_FIRST),
        Err(AnswerErr::Full) => too_many_bridges(),
        Err(AnswerErr::Save(r)) => r,
    }
}

/// Whether an allowed bridge may ask this one to download: only from the computer the bridge runs on.
fn pair_fetch(
    app: &App,
    cell: &Mutex<crate::nearby::Nearby>,
    pid: &str,
    to: crate::nearby::PairChange,
    own: bool,
) -> Response {
    use crate::nearby::{FetchSet, PairChange};
    if !own {
        return jerr(StatusCode::FORBIDDEN, NOT_THIS);
    }
    if let (PairChange::Fetch(true), Some(why)) = (to, wants_can(app)) {
        return jerr(StatusCode::CONFLICT, why);
    }
    let set = |d: &crate::nearby::Data| save_nearby(app, d);
    let done = cell.lock().unwrap().set_fetch(pid, to, set);
    crate::want_host::pairs_changed(app);
    match done {
        Ok(FetchSet::Done) => nearby_json(app, own),
        Ok(FetchSet::New) => jerr(StatusCode::CONFLICT, "say first that this device is yours"),
        Ok(FetchSet::Missing | FetchSet::Held | FetchSet::Other) => {
            jerr(StatusCode::NOT_FOUND, "that bridge is not allowed")
        }
        Err(r) => r,
    }
}

fn sync_json(app: &App) -> Response {
    match crate::instep_run::view(app) {
        Some(v) => Json(v).into_response(),
        None => jerr(StatusCode::CONFLICT, NO_DATA_DIR),
    }
}

async fn sync_get(State(app): S) -> Response {
    sync_json(&app)
}

/// The owner's switch for keeping in step with one device: from this computer only.
async fn sync_put(
    State(app): S,
    Own(own): Own,
    Path((_t, id)): Path<(String, String)>,
    body: Bytes,
) -> Response {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Switch {
        on: bool,
    }
    use crate::nearby::FetchSet;
    if !own {
        return jerr(StatusCode::FORBIDDEN, NOT_THIS);
    }
    let Ok(Switch { on }) = serde_json::from_slice(&body) else {
        return jerr(StatusCode::BAD_REQUEST, r#"body must be {"on": bool}"#);
    };
    let (Ok(cell), true) = (nearby(&app), app.instep.is_some()) else {
        return jerr(StatusCode::CONFLICT, NO_DATA_DIR);
    };
    let done = {
        let mut n = cell.lock().unwrap();
        n.settle(play_now(&app));
        n.set_sync(&id, on, |d| save_nearby(&app, d))
    };
    crate::instep_run::follow(&app);
    crate::nudge::changed(&app);
    match done {
        Ok(FetchSet::Done) => sync_json(&app),
        Ok(FetchSet::Held) => jerr(StatusCode::CONFLICT, LOOK_FIRST),
        Ok(FetchSet::New) => jerr(StatusCode::CONFLICT, "say first that this device is yours"),
        Ok(_) => jerr(StatusCode::NOT_FOUND, "no such device"),
        Err(r) => r,
    }
}

/// What one device removed here comes back (`instep_run::put_back`): from this computer only.
async fn sync_back(
    State(app): S,
    Own(own): Own,
    Path((_t, id)): Path<(String, String)>,
) -> Response {
    if !own {
        return jerr(StatusCode::FORBIDDEN, NOT_THIS);
    }
    if app.instep.is_none() {
        return jerr(StatusCode::CONFLICT, NO_DATA_DIR);
    }
    let a = app.clone();
    let done = tokio::task::spawn_blocking(move || crate::instep_run::put_back(&a, &id));
    match done.await {
        Ok(Some(true)) => sync_json(&app),
        Ok(Some(false)) => jerr(
            StatusCode::CONFLICT,
            "the library has no room for all of it",
        ),
        Ok(None) => jerr(StatusCode::NOT_FOUND, "no such device"),
        Err(_) => jerr(
            StatusCode::INTERNAL_SERVER_ERROR,
            "it did not work: try again",
        ),
    }
}

/// What linked Motes ended, how they stand, and who was told of the last changes here (`nudge::view`).
async fn told_get(State(app): S) -> Response {
    match crate::nudge::view(&app) {
        Some(v) => Json(v).into_response(),
        None => jerr(StatusCode::CONFLICT, NO_DATA_DIR),
    }
}

/// The owner has read these: they are not said again.
async fn told_seen(State(app): S, body: Bytes) -> Response {
    let Some(t) = &app.told else {
        return jerr(StatusCode::CONFLICT, NO_DATA_DIR);
    };
    let Some(read) = crate::nudge::parse_seen(&body) else {
        return jerr(StatusCode::BAD_REQUEST, r#"body must be {"n": [numbers]}"#);
    };
    match crate::nudge::seen(t, &read) {
        Ok(()) => told_get(State(app)).await,
        Err(e) => jerr(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("saving told.json: {e}"),
        ),
    }
}

/// Why no other Mote can ask this one to download; `None`: it can be let.
fn wants_can(app: &App) -> Option<&'static str> {
    crate::want_host::cannot(cfg!(target_os = "android"), app.wants.is_some())
}

fn wants(app: &App) -> Result<&crate::want_host::Host, Response> {
    let host = app.wants.as_deref();
    host.ok_or_else(|| jerr(StatusCode::CONFLICT, wants_can(app).unwrap_or("")))
}

fn wants_json(app: &App, host: &crate::want_host::Host) -> Response {
    let names = crate::want_host::names(app);
    Json(host.read(|w| w.owners_view(&|p| names.get(p).cloned()))).into_response()
}

/// What other Motes asked for.
async fn wants_get(State(app): S) -> Response {
    wants(&app).map_or_else(|r| r, |host| wants_json(&app, host))
}

/// A change of the owner's to what was asked: only from the computer the bridge runs on, saved first. `f`: does it
/// name something that is there?
fn wants_change(
    app: &App,
    own: bool,
    f: impl FnOnce(&mut crate::wants::Wants) -> bool,
) -> Response {
    let host = match wants(app) {
        Ok(h) => h,
        Err(r) => return r,
    };
    if !own {
        return jerr(StatusCode::FORBIDDEN, NOT_THIS);
    }
    match host.change(&app.store, |w| f(w).then_some(()).ok_or(())) {
        Ok(Ok(())) => {
            host.wake.notify_one();
            wants_json(app, host)
        }
        Ok(Err(())) => jerr(StatusCode::NOT_FOUND, "that request is gone"),
        Err(e) => jerr(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("saving wants.json: {e}"),
        ),
    }
}

async fn wants_seen(State(app): S, Own(own): Own) -> Response {
    wants_change(&app, own, |w| {
        w.seen();
        true
    })
}

/// `{"allow": bool}` to a request that waits for it.
async fn want_answer(
    State(app): S,
    Own(own): Own,
    Path((_t, id)): Path<(String, String)>,
    body: Bytes,
) -> Response {
    let allow = match serde_json::from_slice(&body) {
        Ok(Value::Object(m)) if m.len() == 1 => m.get("allow").and_then(Value::as_bool),
        _ => None,
    };
    let Some(allow) = allow else {
        return jerr(StatusCode::BAD_REQUEST, r#"body must be {"allow": bool}"#);
    };
    let Some(rid) = crate::nearby::unhex(&id) else {
        return jerr(StatusCode::NOT_FOUND, "that request is gone");
    };
    wants_change(&app, own, |w| {
        w.answer(&rid, allow) != crate::wants::Next::Nothing
    })
}

/// A request goes; `?data=1`: with what was fetched for it. A torrent's hash in its place: what requests that are in no
/// book any more left of it.
async fn want_remove(
    State(app): S,
    Own(own): Own,
    Path((_t, id)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let data = q.get("data").is_some_and(|d| d == "1");
    wants_change(&app, own, |w| {
        if let Some(rid) = crate::nearby::unhex(&id) {
            let there = w.line(&rid).is_some();
            w.remove(&rid, data);
            return there;
        }
        let left = crate::nearby::unhex::<20>(&id).map(Id20::new);
        left.is_some_and(|h| {
            let there = w.marked(&h, None);
            w.remove_left(&h);
            there
        })
    })
}

async fn nearby_unblock(State(app): S, Path((_t, bid)): Path<(String, String)>) -> Response {
    if let Err(r) = change_nearby(&app, |d| {
        d.blocked.retain(|b| b.bid != bid);
        Ok(())
    }) {
        return r;
    }
    if let Some(n) = &app.nearby {
        n.lock().unwrap().forget_denial(&bid);
    }
    StatusCode::NO_CONTENT.into_response()
}

fn remotes(app: &App) -> Result<&std::sync::Mutex<crate::remotes::Remotes>, Response> {
    app.remotes
        .as_ref()
        .ok_or_else(|| jerr(StatusCode::CONFLICT, NO_DATA_DIR))
}

fn relay_err(e: crate::remotes::RelayErr) -> Response {
    jerr(e.status(), e.message())
}

fn save_remotes(app: &App, r: &crate::remotes::Remotes) -> Result<(), Response> {
    crate::share::save_file(&app.store.dirs.data, crate::remotes::FILE, &r.file_bytes()).map_err(
        |e| {
            jerr(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("saving remotes.json: {e}"),
            )
        },
    )
}

/// Bridges connected by a link and those that allowed this one, in one list.
async fn remotes_list(State(app): S) -> Response {
    let reached = app.reached.lock().unwrap().clone();
    let at = |id: &str| reached.get(id).copied();
    let mut v = match remotes(&app) {
        Ok(c) => c.lock().unwrap().to_json(at),
        Err(r) => return r,
    };
    if let (Some(list), Some(n)) = (v["remotes"].as_array_mut(), &app.nearby) {
        list.extend(
            n.lock()
                .unwrap()
                .data
                .hosts
                .iter()
                .map(|h| h.to_json(at(&h.id))),
        );
        list.sort_by_key(|r| r["added"].as_u64());
    }
    Json(v).into_response()
}

fn paired_host(app: &App, id: &str) -> Option<crate::nearby::Host> {
    let n = app.nearby.as_ref()?.lock().unwrap();
    n.data.hosts.iter().find(|h| h.id == id).cloned()
}

/// Does this machine have a Tailscale address? `None`: the system does not say.
fn on_tailscale() -> Option<bool> {
    crate::nearby::ifaces().map(|i| crate::nearby::tailscale_ip(&i).is_some())
}

/// Checked, then the other bridge is asked for its list once; only when it answers is anything stored.
async fn remotes_add(State(app): S, body: Bytes) -> Response {
    use crate::remotes::{self as rm, RelayErr, Scope};
    let cell = match remotes(&app) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let n = match rm::parse_remote(&body) {
        Ok(n) => n,
        Err(m) => return jerr(StatusCode::BAD_REQUEST, m),
    };
    let _g = app.remote_op.lock().await;
    let local = |ip| crate::tickets::local_ip_toward(std::net::SocketAddr::from((ip, n.port)));
    if !rm::addresses_ok(&n, local) {
        return relay_err(RelayErr::Blocked);
    }
    let nearby = app
        .nearby
        .as_ref()
        .map_or(0, |x| x.lock().unwrap().data.hosts.len());
    if !cell.lock().unwrap().room_for(&n.key, nearby) {
        return too_many_bridges();
    }
    let probe = rm::Remote {
        id: String::new(),
        ip: n.ip,
        port: n.port,
        key: n.key.clone(),
        name: String::new(),
        added: 0,
        alt: n.alt,
        bid: None,
    };
    let (list, from) =
        match rm::fetch_any(Scope::Lan, &probe, on_tailscale(), None, rm::ADD_TIMEOUT).await {
            Ok(x) => x,
            Err(e) => return relay_err(e),
        };
    // stored only once that address answered as a bridge: a version-1 list, not just any object
    if !rm::list_envelope_ok(&list) {
        return relay_err(RelayErr::BadAnswer);
    }
    let reported = serde_json::from_slice::<Value>(&list)
        .ok()
        .and_then(|v| v.get("name").and_then(Value::as_str).map(str::to_string));
    let name = rm::final_name(&n.name, reported.as_deref(), &probe.addr());
    let id = match rm::new_id() {
        Ok(i) => i,
        Err(m) => return jerr(StatusCode::INTERNAL_SERVER_ERROR, m),
    };
    let put = crate::share::commit(
        &mut *cell.lock().unwrap(),
        |c| {
            c.put(&n, &name, id, now())
                .map_err(|_| jerr(StatusCode::CONFLICT, "at most 8 other bridges"))
        },
        |c| save_remotes(&app, c),
    );
    let (r, updated) = match put {
        Ok(x) => x,
        Err(res) => return res,
    };
    app.reached.lock().unwrap().insert(r.id.clone(), from);
    let mut v = r.to_json(Some(from));
    v["updated"] = updated.into();
    Json(v).into_response()
}

/// Open a play link another bridge made: `{ip, port, key, name, alt}` as for a link, with a play key. The
/// claim runs on a task of its own: it uses the code up, so a page that closes must not end it halfway.
async fn remotes_play(
    State(app): S,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    body: Bytes,
) -> Response {
    if !crate::share::same_machine(peer) {
        return jerr(StatusCode::FORBIDDEN, NOT_HERE);
    }
    let n = match crate::remotes::parse_play(&body) {
        Ok(n) => n,
        Err(m) => return jerr(StatusCode::BAD_REQUEST, m),
    };
    tokio::spawn(open_play(app, n))
        .await
        .unwrap_or_else(|_| jerr(StatusCode::INTERNAL_SERVER_ERROR, "the claim failed"))
}

fn claim_failed(code: StatusCode, f: &crate::playlink::Fail) -> Response {
    let (why, m) = f.says();
    (code, Json(json!({ "error": m, "why": why }))).into_response()
}

/// Both directions, as the page asked: the pair this bridge would make for the other one, or why it cannot,
/// which leaves the claim one way.
fn offer_back(
    app: &App,
    cell: &Mutex<crate::nearby::Nearby>,
) -> Result<crate::playlink::Back, &'static str> {
    let port = share_port(app).ok_or("sharing")?;
    let n = cell.lock().unwrap();
    if n.data.pairs.len() >= crate::nearby::MAX_PAIRS {
        return Err("allowed");
    }
    let pid = n.new_pid().ok_or("allowed")?;
    Ok(crate::playlink::Back { pid, port })
}

async fn open_play(app: Arc<App>, play: crate::remotes::NewPlay) -> Response {
    use crate::{
        playlink::{self as pl, Fail},
        remotes::{self as rm, RelayErr, Scope},
    };
    let cell = match nearby(&app) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let n = play.at;
    let _g = app.remote_op.lock().await;
    // always a new place: an entry of the same bridge is not replaced
    if cell.lock().unwrap().data.hosts.len() + links_kept(&app) >= rm::MAX_REMOTES {
        return too_many_bridges();
    }
    let ifaces = crate::nearby::ifaces().unwrap_or_default();
    let ways = pl::ways(
        n.ip,
        n.alt,
        crate::nearby::tailscale_ip(&ifaces),
        &crate::nearby::home_nets(&ifaces),
        |a| crate::tickets::local_ip_toward(SocketAddr::from((a, n.port))),
    );
    if ways.is_empty() {
        return relay_err(RelayErr::Blocked);
    }
    let own = cell.lock().unwrap().data.bid.clone();
    let offer = play.both.then(|| offer_back(&app, cell));
    let back = offer.clone().and_then(Result::ok);
    let new = pl::Claimer::new(&n.key, &own, &app.name())
        .and_then(|c| Ok((c.pinned(play.pin).both(back.clone()), rm::new_id()?)));
    let (mut claimer, id) = match new {
        Ok(x) => x,
        Err(m) => return jerr(StatusCode::INTERNAL_SERVER_ERROR, m),
    };
    let ask = |to, from, body: Value| {
        crate::nearby::post_knock(Scope::Lan, (to, n.port), Some(from), body.to_string())
    };
    let got = match pl::claim(&mut claimer, &ways, ask, Duration::from_secs(1)).await {
        Ok(g) => g,
        Err(f) => {
            let code = match f {
                Fail::End(_) | Fail::Refused => StatusCode::CONFLICT,
                Fail::Busy => StatusCode::TOO_MANY_REQUESTS,
                _ => StatusCode::BAD_GATEWAY,
            };
            return claim_failed(code, &f);
        }
    };
    let at = got.at;
    // nearby.json takes only names that are clean already
    let given = crate::share::clean_name(&n.name);
    let name = rm::final_name(&given, None, &at.to_string());
    let mut both = offer.map(|o| match (o, got.both) {
        (Err(why), _) => why,
        (Ok(_), Some(true)) => "yes",
        (Ok(_), _) => "full",
    });
    let mut pair = back
        .filter(|_| both == Some("yes"))
        .map(|b| got.pair(b, name.clone(), now()));
    let mut h = got.host(id, n.port, name, now());
    // entries this bridge already has for the same one stay; the page may offer to remove them
    let mut same: Vec<String> = Vec::new();
    if let Some(r) = &app.remotes {
        let r = r.lock().unwrap();
        let of = r.list.iter().filter(|x| x.bid.as_ref() == Some(&h.bid));
        same.extend(of.map(|x| x.id.clone()));
    }
    // stored at once: the code is used up
    let since = app.pull.generation();
    let stored = change_nearby(&app, |d| {
        let of = d.hosts.iter().filter(|x| x.bid == h.bid);
        same.extend(of.map(|x| x.id.clone()));
        // in one write with the bridge itself, beside every pair there is; stopped meanwhile: none that would
        // wait for sharing to start again
        if pair.is_some() && share_port(&app).is_none() {
            (pair, both) = (None, Some("sharing"));
        }
        let taken = |p: &crate::nearby::Pair| d.pairs.iter().any(|x| x.pid == p.pid);
        if pair
            .as_ref()
            .is_some_and(|p| d.pairs.len() >= crate::nearby::MAX_PAIRS || taken(p))
        {
            (pair, both) = (None, Some("allowed"));
        }
        h.pair = pair.as_ref().map(|p| p.pid.clone());
        d.pairs.extend(pair.take());
        d.hosts.push(h.clone());
        Ok(())
    });
    // the other bridge has made the pair, and this one cannot use it
    if stored.is_err() {
        elogln!("nearby.json could not be saved: a bridge that let this one play is not kept");
        return claim_failed(StatusCode::INTERNAL_SERVER_ERROR, &Fail::Lost);
    }
    app.reached.lock().unwrap().insert(h.id.clone(), at);
    linked_at(&app, &h.id, home_of(at));
    if let Some(pid) = &h.pair {
        linked_at(&app, pid, home_of(at));
    }
    crate::want_host::pairs_changed(&app);
    // its first list, sealed: what it calls itself, and that it lends
    let list = rm::fetch_sealed(Scope::Lan, &h, on_tailscale(), None, rm::ADD_TIMEOUT).await;
    if let Ok((bytes, _)) = &list {
        app.pull.note_list_since(&h.id, bytes, since);
        let said = serde_json::from_slice::<Value>(bytes).ok();
        let said = said.as_ref().and_then(|v| v["name"].as_str());
        let name = rm::final_name(&given, said, &h.name);
        let named = change_nearby(&app, |d| {
            for x in d.hosts.iter_mut().filter(|x| x.id == h.id) {
                x.name = name.clone();
            }
            // the same device in the list of those allowed here
            for p in d
                .pairs
                .iter_mut()
                .filter(|p| h.pair.as_ref() == Some(&p.pid))
            {
                p.name = crate::share::clean_name(&name);
            }
            Ok(())
        });
        if named.is_ok() {
            h.name = name;
        }
    }
    let mut v = h.to_json(Some(at));
    v["same"] = same.into();
    v["both"] = both.into();
    Json(v).into_response()
}

async fn remotes_rename(
    State(app): S,
    Path((_t, id)): Path<(String, String)>,
    body: Bytes,
) -> Response {
    let name = match crate::remotes::parse_rename(&body) {
        Ok(n) => n,
        Err(m) => return jerr(StatusCode::BAD_REQUEST, m),
    };
    if paired_host(&app, &id).is_some() {
        let name = crate::share::clean_name(&name);
        if name.is_empty() {
            return jerr(StatusCode::BAD_REQUEST, "that name has nothing to show");
        }
        let done = change_nearby(&app, |d| {
            for h in d.hosts.iter_mut().filter(|h| h.id == id) {
                h.name = name.clone();
            }
            Ok(())
        });
        let at = app.reached.lock().unwrap().get(&id).copied();
        let v = paired_host(&app, &id).map_or(Value::Null, |h| h.to_json(at));
        return done.map_or_else(|r| r, |()| Json(v).into_response());
    }
    let cell = match remotes(&app) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let mut c = cell.lock().unwrap();
    let renamed = crate::share::commit(
        &mut *c,
        |x| {
            x.rename(&id, &name)
                .then_some(())
                .ok_or_else(|| jerr(StatusCode::NOT_FOUND, "no such bridge"))
        },
        |x| save_remotes(&app, x),
    );
    if let Err(r) = renamed {
        return r;
    }
    let at = app.reached.lock().unwrap().get(&id).copied();
    Json(c.get(&id).map(|r| r.to_json(at)).unwrap_or(Value::Null)).into_response()
}

async fn remotes_remove(
    State(app): S,
    Path((_t, id)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    if let Some(h) = paired_host(&app, &id) {
        if let (true, Some(pid), Ok(cell)) = (both_ways(&q), &h.pair, nearby(&app)) {
            return unpair_now(&app, cell, pid, true);
        }
        crate::nudge::remember(&app);
        let done = change_nearby(&app, |d| {
            d.hosts.retain(|h| h.id != id);
            // the other direction stays, but keeping in step was for both
            for p in d
                .pairs
                .iter_mut()
                .filter(|p| h.pair.as_ref() == Some(&p.pid))
            {
                p.sync = false;
            }
            Ok(())
        });
        crate::instep_run::follow(&app);
        crate::nudge::changed(&app);
        // no piece is asked of it again, and nothing to download there, from now on
        app.asker.forget(&id);
        app.pull.forget_host(&id);
        return forget_reached_if_gone(done, &app.reached, &id)
            .map_or_else(|r| r, |()| StatusCode::NO_CONTENT.into_response());
    }
    let cell = match remotes(&app) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let mut c = cell.lock().unwrap();
    let done = if c.get(&id).is_some() {
        crate::share::commit(
            &mut *c,
            |x| {
                x.remove(&id);
                Ok(())
            },
            |x| save_remotes(&app, x),
        )
    } else {
        Ok(())
    };
    // what it listed is no reason any more why a torrent is not played from it
    app.pull.forget_host(&id);
    forget_reached_if_gone(done, &app.reached, &id)
        .map_or_else(|r| r, |()| StatusCode::NO_CONTENT.into_response())
}

/// The address a bridge answered on is forgotten only once its removal was saved: a removal that failed
/// keeps the bridge, and with it what `GET /remotes` says about it.
fn forget_reached_if_gone<T, E>(
    done: Result<T, E>,
    reached: &Mutex<HashMap<String, Ipv4Addr>>,
    id: &str,
) -> Result<T, E> {
    if done.is_ok() {
        reached.lock().unwrap().remove(id);
    }
    done
}

fn remote_of(app: &App, id: &str) -> Result<crate::remotes::Remote, Response> {
    remotes(app)?
        .lock()
        .unwrap()
        .get(id)
        .ok_or_else(|| jerr(StatusCode::NOT_FOUND, "no such bridge"))
}

/// Keep the Tailscale address a link's bridge named in its own list as that link's second address,
/// once it proved itself there (`remotes::confirm_alt`): reached over this machine's Tailscale, and
/// answering as a bridge with the same key. In the background: the page's list does not wait for it.
async fn learn_remote_alt(
    app: Arc<App>,
    r: crate::remotes::Remote,
    said: Option<std::net::Ipv4Addr>,
) {
    use crate::remotes as rm;
    let mine = crate::nearby::ifaces().and_then(|i| crate::nearby::tailscale_ip(&i));
    let route = |a| crate::tickets::local_ip_toward(SocketAddr::from((a, r.port)));
    // sent from this machine's Tailscale address: it leaves that way or not at all (fetch_list_from)
    let ask = |a, from| {
        let there = rm::Remote {
            ip: a,
            alt: None,
            ..r.clone()
        };
        async move {
            rm::fetch_list_from(rm::Scope::Lan, &there, None, rm::ADD_TIMEOUT, Some(from)).await
        }
    };
    let Some(alt) = rm::confirm_alt(&r, said, route, mine, ask).await else {
        return;
    };
    change_link(&app, |x| x.learn(&r.id, &r.key, (r.ip, r.alt), alt));
}

/// Keep the home address a link's bridge named in a list that came over Tailscale, once it answered
/// there with the same key (`remotes::confirm_home`). In the background, like `learn_remote_alt`.
async fn learn_remote_home(
    app: Arc<App>,
    r: crate::remotes::Remote,
    from: Ipv4Addr,
    said: Option<Ipv4Addr>,
) {
    use crate::remotes as rm;
    let mine = |a| home_way(&app, a, r.port, Some(&r.id));
    let ask = |a, mine| {
        let there = rm::Remote {
            ip: a,
            alt: None,
            ..r.clone()
        };
        async move {
            rm::fetch_list_from(rm::Scope::Lan, &there, None, rm::ADD_TIMEOUT, Some(mine)).await
        }
    };
    let Some(next) = rm::confirm_home(&r, from, said, mine, ask).await else {
        return;
    };
    if let Some(a) = said {
        app.follow.lock().unwrap().proven(&r.id, a);
    }
    change_link(&app, |x| x.learn_home(&r.id, &r.key, (r.ip, r.alt), next));
}

/// A change this bridge makes to a link by itself: saved, or not made. `f` says whether it changed.
fn change_link(app: &App, f: impl FnOnce(&mut crate::remotes::Remotes) -> bool) {
    let Ok(cell) = remotes(app) else { return };
    let mut c = cell.lock().unwrap();
    let _ = crate::share::commit(
        &mut *c,
        |x| {
            f(x).then_some(())
                .ok_or_else(|| StatusCode::NOT_MODIFIED.into_response())
        },
        |x| save_remotes(app, x),
    );
}

async fn remotes_relay_list(
    State(app): S,
    Path((_t, id)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    use crate::remotes::{
        fetch_any, fetch_sealed, learn_home, said_alt, said_bid, said_home, RelayErr, Scope,
        LIST_TIMEOUT,
    };
    let etag = q.get("etag").map(String::as_str);
    let ts = on_tailscale();
    // before the bridge is read: taken away while its list is asked, the list is not kept
    let (since, asked) = (app.pull.generation(), app.asker.now());
    let got = if let Some(h) = paired_host(&app, &id) {
        let turn = crate::nudge::begin(&app, &h);
        let r = fetch_sealed(Scope::Lan, &h, ts, etag, LIST_TIMEOUT).await;
        // what it lends this bridge (`"relay": 1`) and which torrents: memory only
        if let Ok((b, from)) = &r {
            app.pull.note_list_since(&h.id, b, since);
            app.asker.note_list(&h, b, *from, asked);
            join_device(&app, &h, b);
        }
        let list = r.as_ref().map(|(b, _)| b.as_slice());
        crate::nudge::note(&app, &h, list, None, turn);
        // where it is reached from outside the home, in its own (sealed) words
        let alt = r.as_ref().ok().and_then(|(b, _)| said_alt(b));
        if alt.is_some() && alt != h.alt {
            let _ = change_nearby(&app, |d| {
                for x in d.hosts.iter_mut().filter(|x| x.id == id) {
                    x.alt = alt;
                }
                Ok(())
            });
        }
        match &r {
            // it came over Tailscale and says where it is at home now
            Ok((b, from)) => {
                if let Some((ip, _)) = learn_home(h.ip, h.alt, *from, said_home(b)) {
                    let a = app.clone();
                    tokio::spawn(async move {
                        if home_way(&a, ip, h.port, None).is_some() {
                            follow_host(&a, &h, ip, h.port).await;
                        }
                    });
                }
            }
            Err(RelayErr::Unreachable | RelayErr::Blocked) => {
                tokio::spawn(find_hosts_again(app.clone(), h.clone()));
            }
            Err(_) => {}
        }
        r
    } else {
        let r = match remote_of(&app, &id) {
            Ok(r) => r,
            Err(res) => return res,
        };
        let got = fetch_any(Scope::Lan, &r, ts, etag, LIST_TIMEOUT).await;
        if let Ok((b, from)) = &got {
            // what it lists: a link never lends, and the page says why
            app.pull.note_link(&r.id, b, since);
            // its install id and its home address, in its own words (0.10)
            if let Some(bid) = said_bid(b).filter(|x| r.bid.as_ref() != Some(x)) {
                change_link(&app, |x| x.learn_bid(&r.id, &r.key, &bid));
            }
            let home = said_home(b);
            if learn_home(r.ip, r.alt, *from, home).is_some() {
                tokio::spawn(learn_remote_home(app.clone(), r.clone(), *from, home));
            }
        }
        // a link's bridge names its Tailscale address in its own list (0.7.2)
        let said = got.as_ref().ok().and_then(|(b, _)| said_alt(b));
        if ts == Some(true) && crate::remotes::learn_alt(r.ip, r.alt, said).is_some() {
            tokio::spawn(learn_remote_alt(app.clone(), r, said));
        }
        got
    };
    {
        let mut at = app.reached.lock().unwrap();
        match &got {
            Ok((_, from)) => at.insert(id.clone(), *from),
            Err(_) => at.remove(&id),
        };
    }
    match got {
        Ok((b, _)) => {
            let mut res = json_bytes(b);
            res.headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            res
        }
        Err(RelayErr::Unreachable) => {
            let ifaces = crate::nearby::ifaces().unwrap_or_default();
            not_reached(crate::nearby::vpn_there(&ifaces))
        }
        Err(e) => relay_err(e),
    }
}

/// `vpn`: one seems to be on here, which may be why. Nobody can know.
fn not_reached(vpn: bool) -> Response {
    let e = crate::remotes::RelayErr::Unreachable;
    (
        e.status(),
        Json(json!({ "error": e.message(), "vpn": vpn })),
    )
        .into_response()
}

/// One request to download on another Mote (`want_ask.rs`), and that Mote's book. A link's bridge has no way to be
/// asked: 409.
async fn there(app: &App, id: &str, op: Value) -> Response {
    use crate::want_ask::Fail;
    let since = app.asker.now();
    let Some(h) = paired_host(app, id) else {
        return match remote_of(app, id) {
            Ok(_) => jerr(
                StatusCode::CONFLICT,
                "a bridge known by a link cannot be asked",
            ),
            Err(r) => r,
        };
    };
    let lan = crate::remotes::Scope::Lan;
    match app.asker.ask(lan, &h, on_tailscale(), &op, since).await {
        Ok(book) => Json(book).into_response(),
        Err(Fail::NotAllowed) => jerr(StatusCode::FORBIDDEN, "refused"),
        Err(Fail::Gone) => jerr(StatusCode::NOT_FOUND, "no such bridge"),
        Err(Fail::Unreachable) => jerr(StatusCode::BAD_GATEWAY, "unreachable"),
        Err(Fail::BadAnswer) => jerr(StatusCode::BAD_GATEWAY, "bad answer"),
        Err(Fail::Busy(w)) => {
            let v = json!({ "error": "too many requests", "why": w });
            (StatusCode::TOO_MANY_REQUESTS, Json(v)).into_response()
        }
    }
}

async fn there_look(State(app): S, Path((_t, id)): Path<(String, String)>) -> Response {
    there(&app, &id, json!({ "v": 1, "op": "look" })).await
}

async fn there_ask(State(app): S, Path((_t, id)): Path<(String, String)>, body: Bytes) -> Response {
    let Some((op, want)) = crate::want_ask::ask_body(&body) else {
        return jerr(
            StatusCode::BAD_REQUEST,
            r#"body must be {"hash", "name", "len"?, "files"?}"#,
        );
    };
    // its name and its hash stay on this computer
    if let Some(why) = crate::store::asked::stays_here(&app, &want) {
        return jerr(StatusCode::CONFLICT, why);
    }
    there(&app, &id, op).await
}

async fn there_drop(
    State(app): S,
    Path((_t, id, rid)): Path<(String, String, String)>,
) -> Response {
    if crate::nearby::unhex::<8>(&rid).is_none() {
        return jerr(StatusCode::NOT_FOUND, "that request is gone");
    }
    there(&app, &id, json!({ "v": 1, "op": "drop", "rid": rid })).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn running_says_the_peer_limit_in_effect_beside_the_setting() {
        let s = crate::settings::Settings {
            peer_limit: Some(500),
            ..Default::default()
        };
        let r = running_json(&s, 224);
        assert_eq!(
            (r["peerLimit"].clone(), r["peerLimitInEffect"].clone()),
            (json!(500), json!(224))
        );
        let r = running_json(&Default::default(), 128);
        assert_eq!(
            (r["peerLimit"].clone(), r["peerLimitInEffect"].clone()),
            (Value::Null, json!(128))
        );
        // Every setting is still there as it was.
        let mut r = running_json(&s, 224);
        r.as_object_mut().unwrap().remove("peerLimitInEffect");
        assert_eq!(r, s.to_json());
    }

    #[test]
    fn the_traffic_says_the_connects_from_the_peer_counters() {
        let snap = json!({
            "download_speed": { "mbps": 2.0 }, "upload_speed": { "mbps": 0.5 },
            "counters": { "fetched_bytes": 3000, "uploaded_bytes": 40 },
            "peers": { "live": 12 },
        });
        let p = crate::peers::PeersSample {
            running: 2,
            live: 12,
            connecting: 40,
            v4_tried: 1900,
            v4_made: 190,
            v6_tried: 310,
            v6_made: 11,
            ..Default::default()
        };
        assert_eq!(
            traffic_json(&snap, &p),
            json!({
                "down": 2 * 1024 * 1024, "up": 512 * 1024, "fetched": 3000, "uploaded": 40, "peers": 12,
                "connecting": 40, "connects": { "tried": 2210, "made": 201 },
            })
        );
        // A snapshot librqbit could not give: zeros, never a missing key.
        assert_eq!(
            traffic_json(&Value::Null, &Default::default()),
            json!({ "down": 0, "up": 0, "fetched": 0, "uploaded": 0, "peers": 0,
                    "connecting": 0, "connects": { "tried": 0, "made": 0 } })
        );
    }

    #[tokio::test]
    async fn a_mote_not_reached_says_whether_a_vpn_is_on_and_no_address() {
        for vpn in [true, false] {
            let r = not_reached(vpn);
            assert_eq!(r.status(), StatusCode::BAD_GATEWAY);
            let b = axum::body::to_bytes(r.into_body(), 1000).await.unwrap();
            let v: Value = serde_json::from_slice(&b).unwrap();
            assert_eq!(v, json!({ "error": "unreachable", "vpn": vpn }));
        }
    }

    #[test]
    fn incoming_says_numbers_and_booleans_only() {
        let at = |p| Some(SocketAddr::from(([0u16, 0, 0, 0, 0, 0, 0, 0], p)));
        assert_eq!(
            incoming_json(false, None, 0, false),
            json!({ "on": false, "port": null, "listening": false, "peers": 0, "reached": false })
        );
        assert_eq!(
            incoming_json(true, at(6684), 3, false),
            json!({ "on": true, "port": 6684, "listening": true, "peers": 3, "reached": true })
        );
        assert_eq!(
            incoming_json(true, at(50000), 0, true),
            json!({ "on": true, "port": 50000, "listening": true, "peers": 0, "reached": true })
        );
        assert_eq!(
            incoming_json(true, at(6684), 0, false)["reached"],
            json!(false)
        );
        // could not listen: on, not listening, no port
        assert_eq!(
            incoming_json(true, None, 0, false),
            json!({ "on": true, "port": null, "listening": false, "peers": 0, "reached": false })
        );
        // never an address: every value a number, a boolean or null
        let v = incoming_json(true, at(6684), 2, true);
        for (k, x) in v.as_object().unwrap() {
            assert!(x.is_number() || x.is_boolean() || x.is_null(), "{k}: {x}");
        }
    }

    #[test]
    fn a_removal_forgets_where_the_bridge_answered_only_once_saved() {
        let reached = Mutex::new(HashMap::from([
            ("a1b2c3d4".to_string(), Ipv4Addr::new(100, 101, 102, 103)),
            ("e5f6a7b8".to_string(), Ipv4Addr::new(192, 168, 1, 44)),
        ]));
        // the save failed: the bridge stays, and so does its address
        let failed: Result<(), &str> = Err("disk full");
        assert!(forget_reached_if_gone(failed, &reached, "a1b2c3d4").is_err());
        assert!(reached.lock().unwrap().contains_key("a1b2c3d4"));
        // saved: forgotten, and only that one
        assert!(forget_reached_if_gone(Ok::<(), &str>(()), &reached, "a1b2c3d4").is_ok());
        let left = reached.lock().unwrap();
        assert!(!left.contains_key("a1b2c3d4") && left.contains_key("e5f6a7b8"));
    }

    #[test]
    fn a_failed_save_puts_start_at_login_back() {
        let run = |was, next, fail_login_at: usize, save: Result<(), String>| {
            let mut calls = Vec::new();
            let res = save_with_login(
                was,
                next,
                &mut |on| {
                    calls.push(on);
                    if calls.len() == fail_login_at {
                        return Err("denied".into());
                    }
                    Ok(())
                },
                || save,
            );
            (calls, res)
        };
        let full = || Err("disk full".to_string());
        assert_eq!(run(true, false, 0, Ok(())), (vec![false], Ok(())));
        assert_eq!(run(true, true, 0, Ok(())), (vec![], Ok(())), "no change");
        // the login entry could not change: nothing was saved, nothing to undo
        let (calls, res) = run(true, false, 1, Ok(()));
        assert_eq!((calls, res.is_err()), (vec![false], true));
        // the save failed: the entry goes back
        let (calls, res) = run(true, false, 0, full());
        assert_eq!(calls, [false, true]);
        assert_eq!(res.unwrap_err(), "saving settings: disk full");
        let (calls, _) = run(false, true, 0, full());
        assert_eq!(calls, [true, false]);
        // and when it cannot go back, the answer says how it is now
        let (_, res) = run(true, false, 2, full());
        let m = res.unwrap_err();
        assert!(m.contains("now off") && m.contains("denied"), "{m}");
        let (calls, res) = run(true, true, 0, full());
        assert!(calls.is_empty() && res.is_err());
    }

    /// `router()` relies on this axum rule: a layer covers only the routes added before it, and
    /// `merge` keeps it that way. The guard and CORS must not wrap `/s/`, and must wrap the rest.
    #[tokio::test]
    async fn routes_merged_after_a_layer_skip_it() {
        use tower::ServiceExt;
        async fn deny(_req: Request, _next: Next) -> Response {
            StatusCode::FORBIDDEN.into_response()
        }
        let guarded = Router::new()
            .route("/{token}/state", get(|| async { "state" }))
            .layer(axum::middleware::from_fn(deny));
        let app =
            guarded.merge(Router::new().route("/s/{ticket}/{name}", get(|| async { "file" })));
        let status = |uri: &'static str| {
            let app = app.clone();
            async move {
                let req = Request::builder().uri(uri).body(Body::empty()).unwrap();
                app.oneshot(req).await.unwrap().status()
            }
        };
        assert_eq!(status("/abc/state").await, StatusCode::FORBIDDEN);
        assert_eq!(status("/s/abc/x.mp4").await, StatusCode::OK);
    }

    /// The share listener's router shape: built from the same paths `share_router` uses, it
    /// answers those five and nothing else; the owner's paths are not on it, and its paths do not open
    /// the owner's routes (a share key is not a token).
    #[tokio::test]
    async fn the_share_router_holds_its_eight_routes_only() {
        use tower::ServiceExt;
        let share = Router::new()
            .route(crate::share::GUEST_LIST, get(|| async { "list" }))
            .route(crate::share::KNOCK, post(|| async { "knock" }))
            .route(crate::share::PAIR_LIST, get(|| async { "sealed" }))
            .route(crate::relay_host::HAVE, get(|| async { "have" }))
            .route(crate::relay_host::PIECE, get(|| async { "piece" }));
        // the real one has exactly these routes and no other
        let code = include_str!("api.rs");
        let real = &code[code.find("pub fn share_router").unwrap()..];
        let real = &real[..real.find("\n}\n").unwrap()];
        assert_eq!(real.matches(".route(").count(), 8, "{real}");
        for r in [
            "GUEST_LIST",
            "KNOCK",
            "PAIR_LIST",
            "relay_host::HAVE",
            "relay_host::PIECE",
            "want_host::WANT",
            "instep_run::SYNC",
            "nudge::NUDGE",
        ] {
            assert!(real.contains(r), "{r}");
        }
        // the guard checks every pair path through `pair_path_ok` (lending: GET only), the list
        // says `relay` only as the pair's own switch says, the PUT goes through `put_pair`, and
        // the listener is served through `share::Conns`; a pair taken away or switched drops its
        // torrent ids at once
        let body = &code[..code.find("#[cfg(test)]").unwrap()];
        let squeezed: String = body.chars().filter(|c| !c.is_whitespace()).collect();
        for want in [
            "elseifpath.starts_with(\"/pair/\"){letok=crate::relay_host::pair_path_ok(req.method(),path,(host,port),peer,origin);",
            "crate::relay_host::mark_list(&mutv,cell.lock().unwrap().streams(&pid));",
            // what a pair asks for goes through its own check; who may not ask any more has nothing running, after
            // each change to a pair, a play link or sharing
            "elseifcrate::want_host::is_want(path){letkind=h.get(header::CONTENT_TYPE).map(|v|v.as_bytes());letok=crate::want_host::request_ok(",
            "letdone=cell.lock().unwrap().set_fetch(pid,to,set);crate::want_host::pairs_changed(app);",
            "pair_changed(app,cell,pid);crate::want_host::pairs_changed(app);",
            "app.lender.only(&live);crate::want_host::pairs_changed(&app);matchdone{Ok(_)=>nearby_json(&app,own),",
            "app.lender.only(&live);crate::want_host::pairs_changed(&app);matchdone{Ok(true)=>nearby_json(&app,own),",
            // a pair held until the owner's press is no wish that outlives sharing, and is made only while that is on
            "n.drop_requests();n.holds.clear();",
            "letback=back.filter(|_|share_port(app).is_some());ifletSome((host,code))=kept.clone().zip(code){n.ask_look((&host,&code),back,play_now(app));}",
            // whoever says yes to four digits is in doubt from the first write on
            "sync:false,own:None,look:true,};let_g=app.remote_op.lock().await;",
            // the other direction is looked for the usual way only, at the address that is not stored yet
            "letOk((list,at))=fetch_usual(Scope::Lan,&h,RETURN_WITHIN).awaitelse{continue;};",
            "drop((s,pairs));crate::want_host::pairs_changed(app);",
            "stop_sharing(&app).await;crate::want_host::pairs_changed(&app);",
            ".put_pair(&pid,&body,|d|save_nearby(&app,d));",
            "letconns=crate::share::Conns::new(listener,crate::relay_host::CONN_DEADLINE,crate::share::CONNS_PER_PEER,);",
            "axum::serve(conns.tap_io(|_|{}),",
            "unpair(pid,both,|d|save_nearby(app,d));drop(n);pair_changed(app,cell,pid);",
            ".put_pair(&pid,&body,|d|save_nearby(&app,d));pair_changed(&app,cell,&pid);",
            // the code is used up over there: the page is told what to do about it
            "ifstored.is_err(){elogln!(\"nearby.jsoncouldnotbesaved:abridgethatletthisoneplayisnotkept\");returnclaim_failed(StatusCode::INTERNAL_SERVER_ERROR,&Fail::Lost);}",
            "app.asker.forget(&id);app.pull.forget_host(&id);returnforget_reached_if_gone(done,&app.reached,&id)",
            "let(since,asked)=(app.pull.generation(),app.asker.now());letgot=ifletSome(h)=paired_host(&app,&id){",
            "app.pull.note_list_since(&h.id,b,since);",
            "app.pull.note_link(&r.id,b,since);",
            "app.pull.set_on(s.plays_from_motes());",
            "letdone=n.cancel(&id,|d|save_nearby(&app,d));",
            "{app.asker.forget(gone);app.pull.forget_host(gone);}drop(n);",
            "{app.asker.forget(id);app.pull.forget_host(id);",
            "letsince=app.asker.now();letSome(h)=paired_host(app,id)else",
            // a play key in any path ends its link before anything else is looked at
            "ifletSome(key)=crate::playlink::key_in_path(req.uri().path()){burn_play(&app,key);returnStatusCode::NOT_FOUND.into_response();}letpeer=at.peer;",
            "letway=crate::share::knock_way(at,&nets,crate::nearby::tailscale_ip(&ifaces));",
            "crate::share::knock_request_ok(req.method(),(host,port),way,origin,ct);",
            // over Tailscale a knock is a play link's claim or nothing
            "claim_play(&app,cell,src,&k)}elseif!home{returnempty(403);",
            // the pair goes before its link, and what is under way with it
            "matchn.unpair_link(id,|d|save_nearby(app,d)){Ok(gone)=>gone.iter().for_each(|pid|app.lender.forget(pid)),",
            // the listener is gone first: a request that still saw sharing on is among those cut
            "app.share_listener.lock().unwrap().take(){task.abort();}app.lender.only(&[]);",
            "letopen=||share_port(&app).is_some();crate::relay_host::answer(app.lender.clone(),cell,holder,open,at,asked).await",
            "letat=play_now(app);s.settle(at);letplays=s.plays.clone();",
            "s.settle(facts.now);",
            // a Mote's new address is kept only once it proved itself there, and a run is one at a time, by this computer's page
            "let_=tokio::time::timeout(PROVE_WITHIN,follow_moved(&app,&all,true)).await;lethosts=cell.lock().unwrap().data.hosts.clone();Json(json!({\"found\":found_rows(&app,all,&hosts)})).into_response()",
            // each address is asked only when a search found no Mote, for this computer's page, or for a paired bridge
            // on the network it was stored on
            "ifall.is_empty()&&crate::share::same_machine(peer){",
            "ifnb::brought(&sought,&all,&proven){return;}",
            "ifletSome(net)=nb::net_of(&asked,crate::lan_ip(),sought.ip){letall=ask_each(&app,cell,net,&nets).await;",
            // a play key goes to a page on this computer only, and comes from one only
            "Some(New::Play{stream})ifown=>returnplay_link_new(&app,cell,stream),Some(_)=>returnjerr(StatusCode::FORBIDDEN,NOT_HERE),",
            "if!crate::share::same_machine(peer){returnjerr(StatusCode::FORBIDDEN,NOT_HERE);}letn=matchcrate::remotes::parse_play(&body)",
        ] {
            assert_eq!(squeezed.matches(want).count(), 1, "{want}");
        }
        let status = |app: Router, uri: &'static str, m: Method| async move {
            let req = Request::builder()
                .method(m)
                .uri(uri)
                .body(Body::empty())
                .unwrap();
            app.oneshot(req).await.unwrap().status()
        };
        let key = "/guest/3f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40";
        let list: &'static str = Box::leak(format!("{key}/list").into_boxed_str());
        let file: &'static str = Box::leak(
            format!("{key}/t/08ada5a7a6183aae1e09d831df6748d566095a10/0").into_boxed_str(),
        );
        assert_eq!(
            status(share.clone(), list, Method::GET).await,
            StatusCode::OK
        );
        assert_eq!(
            status(share.clone(), list, Method::HEAD).await,
            StatusCode::OK
        );
        for (uri, m, code) in [
            ("/knock", Method::POST, StatusCode::OK),
            ("/knock", Method::GET, StatusCode::METHOD_NOT_ALLOWED),
            ("/knock/x", Method::POST, StatusCode::NOT_FOUND),
            ("/pair/p3f9c0a6/list", Method::GET, StatusCode::OK),
            ("/pair/p3f9c0a6/list", Method::HEAD, StatusCode::OK),
            (
                "/pair/p3f9c0a6/list",
                Method::POST,
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            ("/pair/p3f9c0a6", Method::GET, StatusCode::NOT_FOUND),
            (
                "/pair/p3f9c0a6/have/08ada5a7a6183aae1e09d831df6748d566095a10",
                Method::GET,
                StatusCode::OK,
            ),
            (
                "/pair/p3f9c0a6/piece/08ada5a7a6183aae1e09d831df6748d566095a10/0",
                Method::GET,
                StatusCode::OK,
            ),
            (
                "/pair/p3f9c0a6/piece/08ada5a7a6183aae1e09d831df6748d566095a10/0",
                Method::POST,
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                "/pair/p3f9c0a6/piece/08ada5a7a6183aae1e09d831df6748d566095a10",
                Method::GET,
                StatusCode::NOT_FOUND,
            ),
            (
                "/pair/p3f9c0a6/piece/08ada5a7a6183aae1e09d831df6748d566095a10/0/1",
                Method::GET,
                StatusCode::NOT_FOUND,
            ),
            (
                "/pair/p3f9c0a6/t/08ada5a7a6183aae1e09d831df6748d566095a10/0",
                Method::GET,
                StatusCode::NOT_FOUND,
            ),
        ] {
            assert_eq!(
                status(share.clone(), uri, m.clone()).await,
                code,
                "{m} {uri}"
            );
        }
        // No file route: a guest can never ask this bridge for torrent data.
        assert_eq!(
            status(share.clone(), file, Method::GET).await,
            StatusCode::NOT_FOUND
        );
        for owner in [
            "/3f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40/state",
            "/3f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40/share",
            "/3f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40/remotes",
            "/3f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40/nearby",
            "/s/abc/x.mp4",
        ] {
            assert_eq!(
                status(share.clone(), owner, Method::GET).await,
                StatusCode::NOT_FOUND,
                "{owner}"
            );
        }
        assert_eq!(
            status(share.clone(), list, Method::POST).await,
            StatusCode::METHOD_NOT_ALLOWED
        );
        // The main router's paths never take the guest shape: with a share key in the token's
        // place, a guest path matches no owner route.
        let owner = Router::new()
            .route("/{token}/state", get(|| async { "state" }))
            .route("/{token}/t/{hash}/{idx}", get(|| async { "file" }))
            .route("/{token}/remotes/{id}/list", get(|| async { "relay" }));
        assert_eq!(
            status(owner, list, Method::GET).await,
            StatusCode::NOT_FOUND
        );
    }

    #[test]
    fn a_stop_has_no_body_or_exactly_one() {
        assert_eq!(stop_ask(b""), Some(StopAsk::All));
        for b in [
            &br#"{"except":"watched"}"#[..],
            br#" { "except" : "watched" } "#,
        ] {
            assert_eq!(stop_ask(b), Some(StopAsk::Unwatched));
            assert!(b.len() <= STOP_BODY_LIMIT);
        }
        for bad in [
            &b"{}"[..],
            b"null",
            b"x",
            br#"{"except":"next"}"#,
            br#"{"except":["watched"]}"#,
            br#"{"except":"watched","all":true}"#,
        ] {
            assert_eq!(stop_ask(bad), None);
        }
    }

    /// The 0.6 routes (`/viewing`, `/quit`, `/update`, `/pairing/rotate`) sit behind the same gate as
    /// every other: the token, a loopback Host and the site's Origin (none for a plain request).
    #[tokio::test]
    async fn the_new_routes_need_token_host_and_origin() {
        use tower::ServiceExt;
        const TOKEN: &str = "0123456789abcdef0123456789abcdef";
        async fn gate(req: Request, next: Next) -> Response {
            let sites = two_sites();
            let g = Gate {
                port: 5000,
                lan: false,
                sites: &sites,
                site_port: None,
                token: TOKEN,
            };
            match g.check(req.headers(), req.uri().path()) {
                Ok(()) => next.run(req).await,
                Err(c) => c.into_response(),
            }
        }
        let app = Router::new()
            .route("/{token}/viewing", put(|| async { StatusCode::NO_CONTENT }))
            .route("/{token}/door", put(|| async { "{}" }))
            .route("/{token}/t/{hash}/watched", put(|| async { "" }))
            .route("/{token}/quit", post(|| async { StatusCode::ACCEPTED }))
            .route("/{token}/update", post(|| async { StatusCode::ACCEPTED }))
            .route(
                "/{token}/pairing/rotate",
                post(|| async { StatusCode::ACCEPTED }),
            )
            .route("/{token}/t/{hash}/{idx}", get(|| async { "file" }))
            .route("/{token}/t/{hash}/pause", post(|| async { "p" }))
            .route("/{token}/t/{hash}/resume", post(|| async { "r" }))
            .route("/{token}/t/{hash}/{idx}/pause", post(|| async { "p" }))
            .route("/{token}/t/{hash}/{idx}/resume", post(|| async { "r" }))
            .route("/{token}/downloads", get(|| async { "{}" }))
            .route("/{token}/downloads/stop", post(|| async { "{}" }))
            .route("/{token}/downloads/resume", post(|| async { "{}" }))
            .route(
                "/{token}/nearby",
                get(|| async { "{}" }).put(|| async { "{}" }),
            )
            .route("/{token}/nearby/search", post(|| async { "{}" }))
            .route("/{token}/nearby/ask", post(|| async { "{}" }))
            .route("/{token}/nearby/ask/{id}", delete(|| async { "" }))
            .route("/{token}/nearby/answer", post(|| async { "{}" }))
            .route("/{token}/nearby/confirm", post(|| async { "{}" }))
            .route(
                "/{token}/nearby/pairs/{pid}",
                delete(|| async { "" }).put(|| async { "{}" }),
            )
            .route("/{token}/nearby/own/{id}", put(|| async { "{}" }))
            .route("/{token}/nearby/homes/{id}", delete(|| async { "{}" }))
            .route("/{token}/nearby/blocked/{bid}", delete(|| async { "" }))
            .route("/{token}/remotes/play", post(|| async { "{}" }))
            .route(
                "/{token}/remotes/{id}",
                put(|| async { "{}" }).delete(|| async { "" }),
            )
            .layer(axum::middleware::from_fn(gate));
        let send = |m: Method, path: String, host: &'static str, origin: Option<&'static str>| {
            let app = app.clone();
            async move {
                let mut b = Request::builder().method(m).uri(path).header("host", host);
                if let Some(o) = origin {
                    b = b.header("origin", o);
                }
                app.oneshot(b.body(Body::empty()).unwrap())
                    .await
                    .unwrap()
                    .status()
            }
        };
        let site = Some("https://jaminb.github.io");
        for (m, route) in [
            (Method::PUT, "viewing"),
            (Method::PUT, "door"),
            (
                Method::PUT,
                "t/08ada5a7a6183aae1e09d831df6748d566095a10/watched",
            ),
            (Method::POST, "quit"),
            (Method::POST, "update"),
            (Method::POST, "pairing/rotate"),
            (
                Method::POST,
                "t/08ada5a7a6183aae1e09d831df6748d566095a10/pause",
            ),
            (
                Method::POST,
                "t/08ada5a7a6183aae1e09d831df6748d566095a10/resume",
            ),
            (
                Method::POST,
                "t/08ada5a7a6183aae1e09d831df6748d566095a10/3/pause",
            ),
            (
                Method::POST,
                "t/08ada5a7a6183aae1e09d831df6748d566095a10/3/resume",
            ),
            (Method::GET, "downloads"),
            (Method::POST, "downloads/stop"),
            (Method::POST, "downloads/resume"),
            (Method::GET, "nearby"),
            (Method::PUT, "nearby"),
            (Method::POST, "nearby/search"),
            (Method::POST, "nearby/ask"),
            (Method::DELETE, "nearby/ask/a1b2c3d4"),
            (Method::POST, "nearby/answer"),
            (Method::POST, "nearby/confirm"),
            (Method::DELETE, "nearby/pairs/p3f9c0a6"),
            (Method::PUT, "nearby/pairs/p3f9c0a6"),
            (Method::PUT, "nearby/own/p3f9c0a6"),
            (Method::DELETE, "nearby/homes/0a1b2c3d"),
            (Method::DELETE, "nearby/blocked/0123456789abcdef"),
            (Method::POST, "remotes/play"),
        ] {
            let good = format!("/{TOKEN}/{route}");
            let ok = send(m.clone(), good.clone(), "127.0.0.1:5000", site).await;
            assert!(ok.is_success(), "{route}: {ok}");
            assert!(send(m.clone(), good.clone(), "localhost:5000", None)
                .await
                .is_success());
            assert_eq!(
                send(
                    m.clone(),
                    format!("/{}/{route}", "f".repeat(32)),
                    "127.0.0.1:5000",
                    site
                )
                .await,
                StatusCode::NOT_FOUND,
                "{route}: wrong token"
            );
            assert_eq!(
                send(m.clone(), good.clone(), "evil.example:5000", site).await,
                StatusCode::FORBIDDEN,
                "{route}: rebinding Host"
            );
            assert_eq!(
                send(
                    m.clone(),
                    good.clone(),
                    "127.0.0.1:5000",
                    Some("https://evil.example")
                )
                .await,
                StatusCode::FORBIDDEN,
                "{route}: another site"
            );
        }
        let h = "08ada5a7a6183aae1e09d831df6748d566095a10";
        assert_eq!(
            send(
                Method::GET,
                format!("/{TOKEN}/t/{h}/pause"),
                "127.0.0.1:5000",
                site
            )
            .await,
            StatusCode::METHOD_NOT_ALLOWED,
            "pause is POST only, and never read as a file index"
        );
        assert!(send(
            Method::GET,
            format!("/{TOKEN}/t/{h}/3"),
            "127.0.0.1:5000",
            site
        )
        .await
        .is_success());
    }

    #[tokio::test]
    async fn a_guest_answer_holds_its_permit_until_the_body_is_sent() {
        let slots = Arc::new(tokio::sync::Semaphore::new(1));
        let body = held_body(b"{}".to_vec(), slots.clone().try_acquire_owned().unwrap());
        assert_eq!(
            slots.available_permits(),
            0,
            "held while the body waits to be sent"
        );
        let sent = axum::body::to_bytes(body, 1024).await.unwrap();
        assert_eq!(&sent[..], b"{}");
        assert_eq!(slots.available_permits(), 1, "released once it is sent");
        let dropped = held_body(b"x".to_vec(), slots.clone().try_acquire_owned().unwrap());
        assert_eq!(slots.available_permits(), 0);
        drop(dropped);
        assert_eq!(
            slots.available_permits(),
            1,
            "released when the client goes away"
        );
    }

    #[test]
    fn ticket_body_names_an_ipv4_renderer_or_nothing() {
        assert_eq!(parse_ticket_body(b""), Ok(None));
        assert_eq!(parse_ticket_body(b"  "), Ok(None));
        assert_eq!(parse_ticket_body(b"{}"), Ok(None));
        assert_eq!(
            parse_ticket_body(br#"{"for":"192.168.1.40:49152"}"#),
            Ok(Some("192.168.1.40:49152".parse().unwrap()))
        );
        assert!(parse_ticket_body(br#"{"for":"tv.local:80"}"#).is_err());
        assert!(parse_ticket_body(br#"{"for":"[::1]:80"}"#).is_err());
        assert!(parse_ticket_body(br#"{"for":"192.168.1.40"}"#).is_err());
        assert!(parse_ticket_body(br#"{"for":7}"#).is_err());
        assert!(parse_ticket_body(b"nope").is_err());
    }

    #[tokio::test]
    async fn a_torrent_in_error_is_answered_at_once_with_its_reason() {
        let r = errored(
            "error writing to file 0: There is not enough space on the disk (os error 112)",
            None,
        );
        assert_eq!(r.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(r.headers().get(X_STATUS).unwrap(), "error");
        assert!(r.headers().get(header::RETRY_AFTER).is_none());
        let b = axum::body::to_bytes(r.into_body(), 4096).await.unwrap();
        let t = String::from_utf8(b.to_vec()).unwrap();
        assert!(
            t.starts_with("torrent error: ") && t.contains("os error 112"),
            "{t}"
        );
    }

    /// Through a router, as a route uses it: a request whose client leaves while it waits for the
    /// lock never runs its section; one whose client leaves once the section began runs it to its
    /// end (`store::to_end`).
    #[tokio::test]
    async fn a_request_whose_client_left_ends_unless_its_section_began() {
        use std::sync::atomic::AtomicUsize;
        use tower::ServiceExt;
        let lock = Arc::new(tokio::sync::Mutex::new(()));
        let ran = Arc::new(AtomicUsize::new(0));
        let (go, wait) = tokio::sync::mpsc::unbounded_channel::<()>();
        let wait = Arc::new(tokio::sync::Mutex::new(wait));
        let (l, r, w) = (lock.clone(), ran.clone(), wait.clone());
        let router: Router = Router::new().route(
            "/x",
            get(move || {
                let (l, r, w) = (l.clone(), r.clone(), w.clone());
                async move {
                    let g = l.lock_owned().await;
                    store::to_end(g, async move {
                        let _ = w.lock().await.recv().await;
                        r.fetch_add(1, Ordering::SeqCst);
                    })
                    .await;
                    "ok"
                }
            }),
        );
        let ms = std::time::Duration::from_millis;
        let call = |router: Router| {
            router.oneshot(Request::builder().uri("/x").body(Body::empty()).unwrap())
        };
        // the client leaves while the lock is taken elsewhere: nothing runs, then or later
        let held = lock.clone().lock_owned().await;
        assert!(tokio::time::timeout(ms(30), call(router.clone()))
            .await
            .is_err());
        drop(held);
        tokio::time::sleep(ms(50)).await;
        assert_eq!(ran.load(Ordering::SeqCst), 0, "never ran its section");
        assert!(lock.try_lock().is_ok(), "nothing waits behind the lock");
        // the client leaves inside the section: it runs to its end
        assert!(tokio::time::timeout(ms(30), call(router)).await.is_err());
        go.send(()).unwrap();
        for _ in 0..100 {
            if ran.load(Ordering::SeqCst) == 1 {
                break;
            }
            tokio::time::sleep(ms(5)).await;
        }
        assert_eq!(ran.load(Ordering::SeqCst), 1, "ran to its end");
    }

    /// A read touches `ops` only through `store::with_ops` (its load and its apply), so its stream
    /// slot and its wait for the lock end with its client. By the sources.
    #[test]
    fn a_read_takes_ops_only_through_the_helper() {
        let src = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("src")
                .join("api.rs"),
        )
        .unwrap();
        let code: String = src
            .lines()
            .filter(|l| !l.trim_start().starts_with("//"))
            .flat_map(|l| l.chars())
            .filter(|c| !c.is_whitespace())
            .collect();
        let code = &code[..code.find("#[cfg(test)]modtests{").unwrap()];
        let from = code.find("asyncfnserve(").unwrap();
        let to = from + code[from..].find("asyncfnstream_handle(").unwrap();
        let serve = &code[from..to];
        assert!(
            !serve
                .replace("store::with_ops(", "")
                .replace("store::with_ops_clear(", "")
                .contains("ops"),
            "only the helper"
        );
        assert_eq!(
            serve.matches("store::with_ops(&app,").count(),
            1,
            "the apply"
        );
        assert!(
            serve.contains(
                "a.store.kept_path_of(&h3,idx).is_none()&&store::start_blocked(a,id,Some(idx))};\
                 letopened=store::with_ops_clear(&app,blocked,"
            ),
            "the load, after a save it would wait for"
        );
        assert!(
            !code.contains("from_fn(detach)"),
            "no request is detached whole"
        );
    }

    /// A read of a torrent in error within its backoff says when the bridge starts it by itself:
    /// only a read that counts as the user's, whose ask that start honours (a peek's does not).
    #[test]
    fn a_read_within_the_backoff_says_when_it_starts_again() {
        use store::{Asked, Restart};
        let s = std::time::Duration::from_millis;
        assert_eq!(
            retry_after(Asked::User, &Restart::Wait(s(29_100))),
            Some(30)
        );
        assert_eq!(
            retry_after(Asked::User, &Restart::Wait(s(30_000))),
            Some(30)
        );
        assert_eq!(retry_after(Asked::User, &Restart::Wait(s(0))), Some(1));
        assert_eq!(retry_after(Asked::Auto, &Restart::Wait(s(5_000))), None);
        // started again just now: the next tick (2 s) runs it, so ask again in a moment
        assert_eq!(retry_after(Asked::User, &Restart::Started), Some(3));
        assert_eq!(retry_after(Asked::Auto, &Restart::Started), None);
        assert_eq!(retry_after(Asked::User, &Restart::GaveUp), None);
        assert_eq!(retry_after(Asked::User, &Restart::NotErrored), None);
        let r = errored("x", Some(30));
        assert_eq!(r.headers().get(header::RETRY_AFTER).unwrap(), "30");
    }

    #[tokio::test]
    async fn a_stream_over_the_cap_is_refused_at_once_with_busy() {
        let slots = Arc::new(tokio::sync::Semaphore::new(1));
        let _held = crate::streams::take(&slots, false).unwrap();
        let why = crate::streams::take(&slots, false).unwrap_err();
        let r = busy(&why);
        assert_eq!(r.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(r.headers().get(X_STATUS).unwrap(), "busy");
        let b = axum::body::to_bytes(r.into_body(), 4096).await.unwrap();
        assert!(String::from_utf8(b.to_vec())
            .unwrap()
            .starts_with("too many streams open"));
    }

    #[test]
    fn exposed_and_dlna_header_names_are_valid() {
        // from_static panics on anything but lowercase tokens; router() and serve() use these.
        for n in [
            X_STATUS,
            X_URL,
            X_CTYPE,
            X_TRUNC,
            X_DROPPED,
            "transfermode.dlna.org",
            "contentfeatures.dlna.org",
        ] {
            assert_eq!(HeaderName::from_static(n).as_str(), n);
        }
    }

    #[test]
    fn host_loopback_only_by_default() {
        assert!(host_allowed("127.0.0.1:5000", 5000, false));
        assert!(host_allowed("localhost:5000", 5000, false));
        assert!(!host_allowed("127.0.0.1:5001", 5000, false), "wrong port");
        assert!(
            !host_allowed("192.168.1.5:5000", 5000, false),
            "LAN IP without --lan"
        );
        assert!(!host_allowed("", 5000, false));
    }

    #[test]
    fn host_lan_accepts_ipv4_literals_never_hostnames() {
        assert!(host_allowed("192.168.1.5:5000", 5000, true));
        assert!(host_allowed("100.64.0.7:5000", 5000, true));
        assert!(
            !host_allowed("evil.example:5000", 5000, true),
            "DNS rebinding needs a hostname"
        );
        assert!(!host_allowed("192.168.1.5", 5000, true), "no port");
        assert!(!host_allowed("192.168.1.5:5001", 5000, true));
        assert!(
            !host_allowed("999.1.1.1:5000", 5000, true),
            "not an IPv4 address"
        );
        assert!(!host_allowed("[::1]:5000", 5000, true));
    }

    fn two_sites() -> [String; 2] {
        ["https://mote.watch", "https://jaminb.github.io"].map(str::to_string)
    }

    /// Everything near the two built-in origins that is neither.
    const NOT_OURS: [&str; 19] = [
        "http://192.168.1.5:abc",
        "http://192.168.1.5:99999",
        "http://mote.watch",
        "https://mote.watch.",
        "https://mote.watch/",
        "https://mote.watch:443",
        "https://mote.watch:444",
        "https://www.mote.watch",
        "https://mote.watch.evil.example",
        "https://evilmote.watch",
        "https://mote.watch@evil.example",
        "https://MOTE.watch",
        "http://jaminb.github.io",
        "https://jaminb.github.io/mote",
        "https://github.io",
        "https://other.github.io",
        "https://evil.example",
        "null",
        "",
    ];

    #[test]
    fn origin_exact_site_always_ok() {
        let sites = two_sites();
        for s in &sites {
            assert!(origin_allowed(s, &sites, false, None), "{s}");
        }
        for o in NOT_OURS {
            assert!(!origin_allowed(o, &sites, false, None), "{o}");
            // a hosted page has no port of its own, so `--lan` adds nothing to it
            assert!(!origin_allowed(o, &sites, true, None), "{o} with --lan");
        }
        assert!(
            !origin_allowed("http://192.168.1.5:8137", &sites, false, Some(8137)),
            "LAN origin without --lan"
        );
        // `--site`: that one alone, neither built-in one
        let own = ["http://127.0.0.1:8137".to_string()];
        assert!(origin_allowed(&own[0], &own, false, Some(8137)));
        for s in &sites {
            assert!(!origin_allowed(s, &own, true, Some(8137)), "{s}");
        }
    }

    /// The guard and the CORS headers together, as `router` lays them: an answer names the origin that
    /// asked and varies by it, a preflight too, the events stream too; any other origin gets no header
    /// and a refusal.
    #[tokio::test]
    async fn an_answer_names_the_origin_that_asked_and_no_other() {
        use tower::ServiceExt;
        const TOKEN: &str = "0123456789abcdef0123456789abcdef";
        async fn gate(req: Request, next: Next) -> Response {
            let sites = two_sites();
            let g = Gate {
                port: 5000,
                lan: false,
                sites: &sites,
                site_port: None,
                token: TOKEN,
            };
            match g.check(req.headers(), req.uri().path()) {
                Ok(()) => next.run(req).await,
                Err(c) => c.into_response(),
            }
        }
        let app = Router::new()
            .route("/{token}/state", get(|| async { "{}" }))
            .route("/{token}/events", get(|| async { "data: 1" }))
            .layer(axum::middleware::from_fn(gate))
            .layer(cors(|o| origin_allowed(o, &two_sites(), false, None)));
        let send = |m: Method, route: &str, origin: Option<&str>| {
            let mut b = Request::builder()
                .method(m.clone())
                .uri(format!("/{TOKEN}/{route}"))
                .header("host", "127.0.0.1:5000");
            if m == Method::OPTIONS {
                b = b.header("access-control-request-method", "PUT");
            }
            if let Some(o) = origin {
                b = b.header("origin", o);
            }
            let r = app.clone().oneshot(b.body(Body::empty()).unwrap());
            async move {
                let r = r.await.unwrap();
                let all = |k: &str| {
                    let v: Vec<_> = r.headers().get_all(k).iter().collect();
                    v.iter()
                        .map(|v| v.to_str().unwrap().to_ascii_lowercase())
                        .collect::<Vec<_>>()
                        .join(", ")
                };
                (
                    r.status(),
                    all("access-control-allow-origin"),
                    all("vary").split(", ").any(|v| v == "origin"),
                )
            }
        };
        for route in ["state", "events"] {
            for m in [Method::GET, Method::OPTIONS] {
                for o in two_sites() {
                    let got = send(m.clone(), route, Some(&o)).await;
                    assert_eq!(got, (StatusCode::OK, o.clone(), true), "{m} {route}");
                }
                for o in NOT_OURS {
                    let (code, said, _) = send(m.clone(), route, Some(o)).await;
                    assert_eq!(said, "", "{m} {route} {o}");
                    assert!(m == Method::OPTIONS || code == StatusCode::FORBIDDEN, "{o}");
                }
            }
            // no Origin (a plain request): answered, and no page is named
            let got = send(Method::GET, route, None).await;
            assert_eq!(got, (StatusCode::OK, String::new(), true));
        }
        // two of them, even two of ours
        for second in ["https://mote.watch", "https://evil.example"] {
            let r = Request::builder()
                .uri(format!("/{TOKEN}/state"))
                .header("host", "127.0.0.1:5000")
                .header("origin", "https://mote.watch")
                .header("origin", second);
            let r = app.clone().oneshot(r.body(Body::empty()).unwrap()).await;
            assert_eq!(r.unwrap().status(), StatusCode::FORBIDDEN, "{second}");
        }
        // the real router uses these two, and nothing else lets an origin in
        let code: String = include_str!("api.rs")
            .split("mod tests {")
            .next()
            .unwrap()
            .split_whitespace()
            .collect();
        assert!(code.contains("letcors=cors(move|o|origin_ok(&a,o));"));
        assert!(code.contains(".layer(from_fn_with_state(app.clone(),guard)).layer(cors);"));
        assert_eq!(code.matches("AllowOrigin::").count(), 1);
    }

    #[test]
    fn origin_lan_requires_http_ipv4_and_site_port() {
        let site = &["http://192.168.1.9:8137".to_string()];
        assert!(origin_allowed(
            "http://192.168.1.77:8137",
            site,
            true,
            Some(8137)
        ));
        assert!(
            !origin_allowed("http://192.168.1.77:9999", site, true, Some(8137)),
            "wrong port"
        );
        assert!(
            !origin_allowed("https://192.168.1.77:8137", site, true, Some(8137)),
            "https"
        );
        assert!(
            !origin_allowed("http://evil.example:8137", site, true, Some(8137)),
            "hostname"
        );
        assert!(
            !origin_allowed("http://192.168.1.77", site, true, Some(8137)),
            "no port"
        );
        assert!(
            !origin_allowed("http://192.168.1.77:8137", site, true, None),
            "site has no port"
        );
    }

    #[test]
    fn mime_known_media_and_safe_default() {
        assert_eq!(mime_for("Movie.2020.MKV"), "video/x-matroska");
        assert_eq!(mime_for("a/b/song.flac"), "audio/flac");
        assert_eq!(mime_for("subs.vtt"), "text/vtt; charset=utf-8");
        assert_eq!(mime_for("noext"), "application/octet-stream");
        assert_eq!(
            mime_for("page.html"),
            "application/octet-stream",
            "no active content"
        );
        assert_eq!(
            mime_for("pic.svg"),
            "application/octet-stream",
            "svg can run script"
        );
        assert_eq!(mime_for("x.exe"), "application/octet-stream");
    }

    #[test]
    fn range_forms() {
        assert_eq!(parse_range("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(parse_range("bytes=500-", 1000), Some((500, 999)));
        assert_eq!(parse_range("bytes=-100", 1000), Some((900, 999)));
        assert_eq!(
            parse_range("bytes=0-99999", 1000),
            Some((0, 999)),
            "end clamps"
        );
        assert_eq!(
            parse_range("bytes=-5000", 1000),
            Some((0, 999)),
            "suffix larger than file"
        );
        assert_eq!(
            parse_range("bytes=0-1,5-9", 1000),
            Some((0, 1)),
            "first range only"
        );
    }

    fn q(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn delete_options() {
        assert_eq!(
            delete_what(&q(&[])),
            Ok(DeleteWhat::Forget(None)),
            "legacy form"
        );
        assert_eq!(
            delete_what(&q(&[("scope", "cache")])),
            Ok(DeleteWhat::CacheOnly)
        );
        assert_eq!(
            delete_what(&q(&[("kept", "delete")])),
            Ok(DeleteWhat::Forget(Some(KeptAction::Delete)))
        );
        assert_eq!(
            delete_what(&q(&[("scope", "all"), ("kept", "leave")])),
            Ok(DeleteWhat::Forget(Some(KeptAction::Leave)))
        );
        assert!(
            delete_what(&q(&[("scope", "cache"), ("kept", "delete")])).is_err(),
            "deleting kept files is never a side effect of dropping the cache"
        );
        assert!(delete_what(&q(&[("kept", "yes")])).is_err());
        assert!(delete_what(&q(&[("scope", "everything")])).is_err());
    }

    #[test]
    fn mode_bodies() {
        assert_eq!(parse_mode(br#"{"mode":"warm"}"#).ok(), Some(Mode::Warm));
        assert_eq!(parse_mode(br#"{"mode":"keep"}"#).ok(), Some(Mode::Keep));
        assert!(parse_mode(br#"{"mode":"/etc"}"#).is_err());
        assert!(parse_mode(br#"{"path":"C:/x"}"#).is_err());
        assert!(parse_mode(b"warm").is_err());
    }

    #[test]
    fn hashes_must_be_info_hashes() {
        assert!(parse_hash("08ada5a7a6183aae1e09d831df6748d566095a10").is_ok());
        assert_eq!(
            parse_hash("08ADA5A7A6183AAE1E09D831DF6748D566095A10")
                .unwrap()
                .1,
            "08ada5a7a6183aae1e09d831df6748d566095a10",
            "directory names are always lowercase hex"
        );
        assert!(parse_hash("..").is_err());
        assert!(parse_hash("../../etc/passwd").is_err());
    }

    #[test]
    fn range_rejects_garbage() {
        assert_eq!(parse_range("bytes=1000-", 1000), None, "start past end");
        assert_eq!(parse_range("bytes=50-10", 1000), None, "inverted");
        assert_eq!(parse_range("bytes=0-1", 0), None, "empty file");
        assert_eq!(parse_range("items=0-1", 1000), None);
        assert_eq!(parse_range("bytes=abc-def", 1000), None);
        assert_eq!(parse_range("bytes=", 1000), None);
    }

    /// `POST /health`: privacy reaches the ask, the DHT sample skips a private torrent and runs
    /// only when asked and with the setting `dht` on; each refusal has its status.
    #[test]
    fn the_health_route_keeps_a_private_torrent_private() {
        use crate::healthnet::Refusal;
        let h = [7u8; 20];
        let private = health_ask_of(h, Some((true, vec![])));
        assert!(private.private && private.known && private.own.is_empty());
        let own = vec!["udp://own.example.org:1337/announce".to_string()];
        let public = health_ask_of(h, Some((false, own.clone())));
        assert!(!public.private && public.known);
        assert_eq!(public.own, own);
        let stranger = health_ask_of(h, None);
        assert!(!stranger.private && !stranger.known && stranger.own.is_empty());
        let asks = [private, public, stranger];
        assert_eq!(
            health_dht_wanted(true, true, &asks),
            vec![false, true, true]
        );
        assert_eq!(health_dht_wanted(true, false, &asks), vec![false; 3]);
        assert_eq!(health_dht_wanted(false, true, &asks), vec![false; 3]);
        assert_eq!(
            health_refusal(Refusal::Off),
            (StatusCode::FORBIDDEN, TURNED_OFF.to_string())
        );
        assert_eq!(
            health_refusal(Refusal::Busy).0,
            StatusCode::TOO_MANY_REQUESTS
        );
        assert_eq!(
            health_refusal(Refusal::Bad("no".into())),
            (StatusCode::BAD_REQUEST, "no".to_string())
        );
    }

    /// The setting turned off while a request read the index starts no DHT sample: it is read
    /// again once the slot is held, before any lookup is spawned.
    #[test]
    fn the_health_route_reads_the_setting_again_before_the_dht() {
        let code: String = include_str!("api.rs")
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect();
        let at = code.find("if!app.health.deep_ok(started){").unwrap();
        let next = &code[at..];
        let spawn = next.find("tokio::spawn(").unwrap();
        let on = next
            .find("if!app.health.on.load(Ordering::Relaxed){returnvec![None;ids.len()];}")
            .expect("the setting is read again");
        assert!(on < spawn);
    }

    /// `/events` reads a torrent's peers one by one only when a page plays it, and nowhere else does
    /// the bridge tell a page about single peers.
    #[test]
    fn only_a_watched_torrent_gets_a_swarm() {
        let code = include_str!("api.rs");
        let code = &code[..code.find("#[cfg(test)]").unwrap()];
        let code: String = code.chars().filter(|c| !c.is_whitespace()).collect();
        for want in [
            "letwatched=app.viewers.lock().unwrap().watched(now());",
            "ifwatched.contains(&id.as_string()){letlent=app.pull.lent(&id.0);",
            "letmutlast=before.remove(&id.0).unwrap_or_default();",
            "crate::peers::swarm(&h,lent,&app.peer_ids,&mutlast){t[\"swarm\"]=v;told.insert(id.0,last);}",
        ] {
            assert_eq!(code.matches(want).count(), 1, "{want}");
        }
        assert_eq!(code.matches("peers::swarm").count(), 1);
        assert_eq!(code.matches("peer_ids").count(), 1);
    }

    /// `/bridge` says how stream health and streaming from other Motes stand, side by side.
    #[test]
    fn bridge_info_names_health_and_from_motes() {
        let code = include_str!("api.rs");
        let info = &code[code.find("fn info_json(").unwrap()..];
        let info = &info[..info.find("\n}\n").unwrap()];
        assert!(info.contains("\"health\": health_json(app),"), "{info}");
        assert!(
            info.contains("\"fromMotes\": app.pull.bridge_json(),"),
            "{info}"
        );
        assert!(info.contains("\"origins\": app.origins,"), "{info}");
    }

    /// The UDP port: each question has its own switch (a search sharing, a STUN request `meet`), so
    /// neither opens the way for the other, and every change of either looks at the socket again.
    #[test]
    fn a_search_needs_sharing_and_a_stun_request_the_setting() {
        let code = include_str!("api.rs");
        let code = &code[..code.find("#[cfg(test)]").unwrap()];
        let code: String = code.chars().filter(|c| !c.is_whitespace()).collect();
        for want in [
            "leton=ifstun{app.meet.lock().unwrap().on()}else{port.is_some()};if!on{returnNone;}",
            "ifstun{letmutm=app.meet.lock().unwrap();returnm.answer(mono(app),b,src,here).map(Vec::from);}",
            // a time to be visible for is over by either clock before anyone is answered, and ends in the file
            "n.settle(play_now(app));n.discovery(mono(app),b,*src.ip(),(&here.nets,&here.asked),name,port?,)",
            "letsharing=share_port(app).is_some()&&app.nearby.is_some();",
            "app.meet.lock().unwrap().set_on(s.meet);",
            "r.meet=s.meet;",
            "let_g=app.share_op.lock().await;answer_udp(&app).await;}Json(info_json(&app,own))",
            "port:share_port(app).is_some()&&udp_open(app),",
            "\"meet\":meet_json(app),",
            // a failed try never turns it off: only PUT /share does
            "ifwanted&&share_port(app).is_none(){open_sharing(app,false).await;}",
            "ifapp.store.exiting(){returnfalse;}letwanted=app.keep.lock().unwrap().share.wanted();",
            "app.keep.lock().unwrap().share.want(true);",
            "app.keep.lock().unwrap().share.want(false);",
            "x.on=false;",
            "n.settle(play_now(&app));n.knock(mono(&app),src,&nets,&k)",
            "answer_udp(app).await;save_settled(app);",
        ] {
            assert_eq!(code.matches(want).count(), 1, "{want}");
        }
        // a link's key goes to no address a search found: what follows a search asks with a pair's MAC
        let search = |from: &str, to: &str| {
            let s = &code[code.find(from).unwrap()..];
            s[..s.find(to).unwrap()].to_string()
        };
        for part in [
            search("asyncfnnearby_search(", "asyncfnfollow_host("),
            search("asyncfnfollow_host(", "fnhome_way("),
        ] {
            assert!(!part.contains("fetch_list") && !part.contains("fetch_any"));
        }
        // sharing turned on, turned off, a setting saved, and `keep_up`; the start is in lib.rs
        assert_eq!(code.matches("answer_udp(app).await;").count(), 3);
        assert_eq!(code.matches("answer_udp(&app).await;").count(), 1);
        assert!(include_str!("lib.rs").contains("api::answer_udp(&app).await;"));
    }

    /// What is saved and what is still served when each step of it fails, and when none does.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_new_pairing_can_shut_the_door_and_does_that_first() {
        let d = std::env::temp_dir().join(format!("mote-rotate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let data = d.join("index");
        std::fs::create_dir_all(&data).unwrap();
        let mut app = crate::store::test_support::test_app(&d, u64::MAX).await;
        let ask = |app: &Arc<App>, body: &'static str| {
            let app = app.clone();
            async move {
                let r = pairing_rotate(State(app), Bytes::from(body)).await;
                let code = r.status().as_u16();
                let b = axum::body::to_bytes(r.into_body(), 4096).await.unwrap();
                (code, serde_json::from_slice::<Value>(&b).unwrap())
            }
        };
        const OFF: &str = r#"{"door":false}"#;
        // a system without a door
        assert_eq!(ask(&app, OFF).await.0, 409);
        assert!(app.next_token.lock().unwrap().is_none());

        let mut door = crate::door::Door::load(&data, true, 5);
        door.change(br#"{"told":true}"#).unwrap();
        let task = tokio::spawn(std::future::pending());
        door.tried(Some((16_683, task)), Vec::new());
        Arc::get_mut(&mut app).unwrap().door = Some(Mutex::new(door));
        let state = |app: &App| {
            let door = app.door.as_ref().unwrap().lock().unwrap();
            let saved = crate::door::Door::load(&data, true, 6).json()["on"].clone();
            let new = app.next_token.lock().unwrap().is_some();
            (door.is_open(), saved == json!(true), new)
        };
        for bad in [
            "{}",
            "x",
            "null",
            "false",
            r#"{"door":true}"#,
            r#"{"door":null}"#,
            r#"{"door":0}"#,
            r#"{"on":false}"#,
        ] {
            assert_eq!(ask(&app, bad).await.0, 400, "{bad}");
        }
        assert_eq!(state(&app), (true, true, false));

        // "off" cannot be saved
        let block = data.join("door.json.tmp");
        std::fs::create_dir(&block).unwrap();
        let (code, say) = ask(&app, OFF).await;
        assert_eq!((code, &say["door"]), (500, &Value::Null));
        assert!(say["error"].as_str().unwrap().contains("nothing changed"));
        assert_eq!(state(&app), (true, true, false));
        std::fs::remove_dir(&block).unwrap();

        // the token cannot be: with no body nothing changes, else the door is shut and the answer says so
        let block = data.join("pairing.json.tmp");
        std::fs::create_dir(&block).unwrap();
        let (code, say) = ask(&app, "").await;
        assert_eq!((code, &say["door"]), (500, &Value::Null));
        assert_eq!(say["proof"], Value::Null, "of nothing");
        assert_eq!(state(&app), (true, true, false));
        let (code, say) = ask(&app, OFF).await;
        assert_eq!((code, &say["door"]), (500, &json!(false)));
        assert_eq!(say["proof"], Value::Null, "of nothing");
        assert_eq!(state(&app), (false, false, false));
        std::fs::remove_dir(&block).unwrap();

        let first = ask(&app, OFF).await;
        assert_eq!(state(&app), (false, false, true));
        // the proof is of the token that is saved and that the restart hands over, which is not told
        let token = app.next_token.lock().unwrap().clone().unwrap();
        let file = std::fs::read(data.join(crate::pairing::FILE)).unwrap();
        let file: Value = serde_json::from_slice(&file).unwrap();
        assert_eq!(file["token"], json!(token));
        let proof = crate::plugins::sha256_hex(token.as_bytes());
        assert_eq!(first, (202, json!({ "rotating": true, "proof": proof })));
        // asked again: the same token, the same proof
        assert_eq!(ask(&app, "").await, first);
        assert_eq!(ask(&app, OFF).await, first);
        assert_eq!(app.next_token.lock().unwrap().as_ref(), Some(&token));
        assert!(!info_json(&app, true).to_string().contains(&proof));

        // who is being shut out still has the old token, and may not open the door to the new one
        let put = |body: &'static str| door_put(State(app.clone()), Own(true), Bytes::from(body));
        for on in [r#"{"on":true}"#, r#"{"told":true,"on":true}"#] {
            assert_eq!(put(on).await.status(), 409, "{on}");
            assert_eq!(state(&app), (false, false, true));
        }
        assert_eq!(
            put(r#"{"on":false}"#).await.status(),
            200,
            "off may be said"
        );
        assert_eq!(state(&app), (false, false, true));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Through the real router, as a page asks it.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn the_gate_is_read_by_any_page_and_changed_on_this_computer() {
        use tower::ServiceExt;
        let d = std::env::temp_dir().join(format!("mote-gate-route-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("index")).unwrap();
        let mut app = crate::store::test_support::test_app(&d, u64::MAX).await;
        let site = "https://mote.example";
        {
            let a = Arc::get_mut(&mut app).unwrap();
            a.origins = vec![site.into()];
            let place = crate::egress::Place {
                dir: Some(d.join("index")),
                mine: true,
            };
            a.gate = crate::egress::Gate::at(place);
        }
        let path = format!("/{}/gate", app.token);
        let ask = async |method: &str, peer: &str, origin: Option<&str>, body: &str| {
            let peer: SocketAddr = peer.parse().unwrap();
            let mut req = Request::builder()
                .method(method)
                .uri(&path)
                .header(header::HOST, format!("127.0.0.1:{}", app.port))
                .extension(ConnectInfo(peer));
            if let Some(o) = origin {
                req = req.header(header::ORIGIN, o);
            }
            let req = req.body(Body::from(body.to_string())).unwrap();
            let res = router(app.clone()).oneshot(req).await.unwrap();
            let status = res.status().as_u16();
            let b = axum::body::to_bytes(res.into_body(), 1 << 20)
                .await
                .unwrap();
            (
                status,
                serde_json::from_slice::<Value>(&b).unwrap_or(Value::Null),
            )
        };
        let (here, lan) = ("127.0.0.1:50000", "192.0.2.7:50000");
        let stop = r#"{"stop":true}"#;
        // a device on the network that holds the token and writes the right `Host` and `Origin`
        let (code, v) = ask("GET", lan, Some(site), "").await;
        assert_eq!((code, &v["editable"]), (200, &json!(false)));
        assert!(v.get("offer").is_none());
        for body in [
            stop,
            r#"{"stop":false}"#,
            r#"{"off":true}"#,
            r#"{"hint":false}"#,
            r#"{"hint":"never"}"#,
        ] {
            // a plugin's frame, should it ever get past its own policy and know the token
            assert_eq!(ask("PUT", here, Some("null"), body).await.0, 403);
            for (peer, origin) in [(lan, Some(site)), (here, None)] {
                let (code, v) = ask("PUT", peer, origin, body).await;
                assert_eq!((code, &v["error"]), (403, &json!("not-this-computer")));
            }
            assert_eq!(
                ask("PUT", here, Some("https://other.example"), body)
                    .await
                    .0,
                403
            );
        }
        assert!(!app.gate.closed());

        let (code, v) = ask("PUT", here, Some(site), stop).await;
        assert_eq!(
            (code, &v["why"], &v["editable"]),
            (200, &json!("stopped"), &json!(true))
        );
        assert!(app.stopped());
        assert_eq!(info_json(&app, true)["gate"], app.gate.full(true));
        let (code, v) = ask("PUT", here, Some(site), r#"{"vpn":{"id":"a1"}}"#).await;
        assert_eq!((code, &v["error"]), (409, &json!("not-yet")));
        let (code, v) = ask("PUT", here, Some(site), r#"{"stop":0}"#).await;
        assert_eq!((code, &v["error"]), (400, &json!("bad-body")));
        // a page that a new pairing shuts out may stop, and open nothing
        *app.next_token.lock().unwrap() = Some("new".into());
        let (code, v) = ask("PUT", here, Some(site), r#"{"stop":false}"#).await;
        assert_eq!((code, &v["error"]), (409, &json!("pairing")));
        assert_eq!(ask("PUT", here, Some(site), stop).await.0, 200);
        *app.next_token.lock().unwrap() = None;
        assert_eq!(
            ask("PUT", here, Some(site), r#"{"stop":false}"#).await.0,
            200
        );
        assert!(!app.stopped());
        app.session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(not(windows))]
    /// Only addresses that are refused before anything is sent: the tests of what is sent are in `finder.rs`.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_search_for_proxies_is_asked_for_on_this_computer_and_one_at_a_time() {
        use tower::ServiceExt;
        let d = std::env::temp_dir().join(format!("mote-finder-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let mut app = crate::store::test_support::test_app(&d, u64::MAX).await;
        let site = "https://mote.example";
        Arc::get_mut(&mut app).unwrap().origins = vec![site.into()];
        let ask = async |peer: &str, origin: Option<&str>, step: &str, host: &str| {
            let peer: SocketAddr = peer.parse().unwrap();
            let body = format!(r#"{{"step":"{step}","list":[{{"host":"{host}","port":1080}}]}}"#);
            let mut req = Request::builder()
                .method("POST")
                .uri(format!("/{}/proxy/test", app.token))
                .header(header::HOST, format!("127.0.0.1:{}", app.port))
                .extension(ConnectInfo(peer));
            if let Some(o) = origin {
                req = req.header(header::ORIGIN, o);
            }
            let req = req.body(Body::from(body)).unwrap();
            let res = router(app.clone()).oneshot(req).await.unwrap();
            let status = res.status().as_u16();
            let b = axum::body::to_bytes(res.into_body(), 1 << 20).await;
            let v = serde_json::from_slice::<Value>(&b.unwrap()).unwrap_or(Value::Null);
            (status, v)
        };
        let (here, home) = ("127.0.0.1:50000", "192.168.0.9");
        let refused = json!({ "results": [{ "is": "not-allowed" }] });
        for host in [home, "127.0.0.1", "192.0.2.7", "proxy.example"] {
            let got = ask(here, Some(site), "greet", host).await;
            assert_eq!(got, (200, refused.clone()), "{host}");
        }
        for (peer, origin) in [("192.0.2.7:50000", Some(site)), (here, None)] {
            let (code, v) = ask(peer, origin, "greet", home).await;
            assert_eq!((code, &v["error"]), (403, &json!("not-this-computer")));
        }
        for (step, code, word) in [
            ("check", 200, Value::Null),
            ("rate", 200, Value::Null),
            ("udp", 400, json!("bad-body")),
        ] {
            let (got, v) = ask(here, Some(site), step, home).await;
            assert_eq!((got, &v["error"]), (code, &word), "{step}");
        }
        let book = app.finder.take().unwrap();
        let (code, v) = ask(here, Some(site), "greet", home).await;
        assert_eq!((code, &v["error"]), (429, &json!("busy")));
        drop(book);
        app.gate.stop(true);
        let held = json!({ "results": [{ "is": "held" }] });
        assert_eq!(ask(here, Some(site), "greet", home).await, (200, held));
        app.session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_proxy_is_tried_before_it_is_stored_and_its_login_never_comes_back() {
        use crate::egress::testkit::{FakeProxy, Manners};
        use tower::ServiceExt;
        let d = std::env::temp_dir().join(format!("mote-gate-proxy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("index")).unwrap();
        let mut app = crate::store::test_support::test_app(&d, u64::MAX).await;
        let site = "https://mote.example";
        {
            let a = Arc::get_mut(&mut app).unwrap();
            a.origins = vec![site.into()];
            // 0 is no port a body may name; this one the system hands to nobody
            a.port = 9;
            let place = crate::egress::Place {
                dir: Some(d.join("index")),
                mine: true,
            };
            a.gate = crate::egress::Gate::at(place);
        }
        let ask = async |method: &str, to: &str, peer: &str, body: String| {
            let peer: SocketAddr = peer.parse().unwrap();
            let req = Request::builder()
                .method(method)
                .uri(format!("/{}/{to}", app.token))
                .header(header::HOST, format!("127.0.0.1:{}", app.port))
                .header(header::ORIGIN, site)
                .extension(ConnectInfo(peer))
                .body(Body::from(body))
                .unwrap();
            let res = router(app.clone()).oneshot(req).await.unwrap();
            let status = res.status().as_u16();
            if to.starts_with("gate") {
                assert_eq!(res.headers()[header::CACHE_CONTROL], "no-store");
            }
            let b = axum::body::to_bytes(res.into_body(), 1 << 20).await;
            let b = b.unwrap();
            assert!(!String::from_utf8_lossy(&b).contains("Tt-"));
            let v = serde_json::from_slice::<Value>(&b).unwrap_or(Value::Null);
            (status, v)
        };
        let (here, lan) = ("127.0.0.1:50000", "192.0.2.7:50000");
        let f = FakeProxy::start(Manners {
            login: Some(("Tt-user-7", "Tt-pass-7")),
            ..Default::default()
        })
        .await;
        let with = |port: u16, pass: &str| {
            format!(
                r#"{{"proxy":{{"host":"127.0.0.1","port":{port},"user":"Tt-user-7","pass":"{pass}"}},"by":"owner"}}"#
            )
        };
        let port = f.addr.port();
        for (method, to) in [("POST", "gate/test"), ("PUT", "gate")] {
            let (code, v) = ask(method, to, lan, with(port, "Tt-pass-7")).await;
            assert_eq!((code, &v["error"]), (403, &json!("not-this-computer")));
        }
        assert!(f.heard().is_empty());
        let (code, _) = ask("POST", "gate/test", here, r#"{"stop":true}"#.into()).await;
        assert!(code == 400 && !app.gate.closed());

        // over a VPN it is refused before anybody is asked
        let mut other = crate::store::test_support::test_app(&d.join("vpn"), u64::MAX).await;
        {
            let a = Arc::get_mut(&mut other).unwrap();
            a.origins = vec![site.into()];
            a.gate = crate::egress::Gate::vpn_set(crate::egress::Place {
                dir: Some(d.join("vpn")),
                mine: true,
            });
        }
        let body = Bytes::from(with(port, "Tt-pass-7"));
        let res = gate_put(State(other.clone()), Own(true), body).await;
        assert_eq!(res.status(), StatusCode::CONFLICT);
        let b = axum::body::to_bytes(res.into_body(), 1 << 20).await;
        assert_eq!(b.unwrap(), r#"{"error":"hold-and-proxy"}"#);
        assert!(f.heard().is_empty() && !d.join("vpn/gate.json").exists());
        other.session.stop().await;

        // 1: a try stores nothing
        let (code, v) = ask("POST", "gate/test", here, with(port, "Tt-pass-7")).await;
        assert_eq!((code, &v["login"]), (200, &json!("ok")));
        // 2, 3: a wrong login, and one of the bridge's own ports
        for (port, pass, login) in [(port, "Tt-wrong", "refused"), (app.port, "Tt-a", "unknown")] {
            let (code, v) = ask("PUT", "gate", here, with(port, pass)).await;
            assert_eq!((code, &v["error"]), (422, &json!("not-stored")));
            assert_eq!(v["login"], login);
            assert!(v["says"].as_str().is_some_and(|s| s.ends_with('.')));
        }
        assert!(!app.gate.closed() && !d.join("index/gate.json").exists());
        // 4: and one that is good
        let (code, v) = ask("PUT", "gate", here, with(port, "Tt-pass-7")).await;
        assert_eq!((code, &v["why"]), (200, &json!("starting")));
        assert_eq!(
            (&v["proxy"]["auth"], &v["proxy"]["by"]),
            (&json!(true), &json!("owner"))
        );
        assert!(app.stopped() && d.join("index/gate.json").exists());
        for (_, to) in [("", "gate"), ("", "bridge"), ("", "state")] {
            assert_eq!(ask("GET", to, here, String::new()).await.0, 200);
        }
        // 5: the page that asked goes away, and it is stored all the same
        assert_eq!(
            ask("PUT", "gate", here, r#"{"off":true}"#.into()).await.0,
            200
        );
        assert!(!app.gate.proxied());
        let begun = async {
            while app.gate.full(true)["trying"] == json!(false) {
                tokio::task::yield_now().await;
            }
        };
        tokio::select! {
            _ = ask("PUT", "gate", here, with(port, "Tt-pass-7")) => {}
            () = begun => {}
        }
        let stored = async {
            while !app.gate.proxied() || app.gate.full(true)["trying"] == json!(true) {
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
        };
        let wait = std::time::Duration::from_secs(30);
        assert!(tokio::time::timeout(wait, stored).await.is_ok());
        // 6, and no more
        for want in [200, 429] {
            let (code, _) = ask("POST", "gate/test", here, with(port, "Tt-pass-7")).await;
            assert_eq!(code, want);
        }
        app.session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }

    /// One route, one method of the gate, and no flag: nothing else sets or lifts anything of it.
    #[test]
    fn only_the_gates_route_changes_it() {
        let code: String = include_str!("api.rs").split_whitespace().collect();
        let code = code.split("modtests{").next().unwrap();
        assert_eq!(code.matches("gate.carry_out(").count(), 1);
        let at = code.find("asyncfngate_put(").unwrap();
        let body = &code[at..code.find("gate.press(").unwrap()];
        assert!(body.contains("if!own{returnjerr(StatusCode::FORBIDDEN"));
        for other in [
            include_str!("lib.rs"),
            include_str!("host.rs"),
            include_str!("hello.rs"),
        ] {
            let other: String = other.split_whitespace().collect();
            assert!(
                !other.contains(".change(&crate::egress") && !other.contains("gate.carry_out(")
            );
        }
        // each message of the stream has it, the first too
        assert!(code.contains(r#"out.insert("_gate".into(),app.gate.short());"#));
        let store: String = include_str!("store/mod.rs").split_whitespace().collect();
        assert!(store.contains(r#""gate":app.gate.short(),"#));
    }

    /// The share port is held on 127.0.0.1 by the test, so sharing never opens. Linux only: elsewhere
    /// the listener on every address may be let in beside it.
    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread")]
    async fn sharing_that_cannot_start_is_saved_only_for_a_page_that_asked_to_wait() {
        let d = std::env::temp_dir().join(format!("mote-share-wait-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("index")).unwrap();
        let held = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let mut app = crate::store::test_support::test_app(&d, u64::MAX).await;
        let shares = crate::share::Shares {
            port: Some(held.local_addr().unwrap().port()),
            ..Default::default()
        };
        Arc::get_mut(&mut app).unwrap().shares = Some(Mutex::new(shares));
        let file = d.join("index").join(crate::share::FILE);
        let put = |body: &'static str| {
            let peer = ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000)));
            share_put(
                State(app.clone()),
                peer,
                Bytes::from_static(body.as_bytes()),
            )
        };
        let state = || {
            let on = app.shares.as_ref().unwrap().lock().unwrap().on;
            (on, app.keep.lock().unwrap().share.wanted())
        };
        // as before 0.10: an error (409 without a network, 500 for the port) and nothing saved
        let old = put(r#"{"on":true}"#).await.status();
        assert!(old == StatusCode::CONFLICT || old == StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!((state(), file.exists()), ((false, false), false));
        // asked to wait: saved, and shown as waiting
        let res = put(r#"{"on":true,"wait":true}"#).await;
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!((state(), file.exists()), ((true, true), true));
        let shown = share_json(&app, true);
        assert_eq!(
            (&shown["on"], &shown["wanted"]),
            (&json!(false), &json!(true))
        );
        assert!(shown["waiting"] == "port" || shown["waiting"] == "network");
        // without a link: kept with the wish, for when it opens
        let no_link = || app.shares.as_ref().unwrap().lock().unwrap().no_link;
        assert!(!no_link());
        let bare = r#"{"on":true,"wait":true,"link":false}"#;
        assert_eq!(put(bare).await.status(), StatusCode::OK);
        assert!(no_link() && state() == (true, true));
        let saved = crate::share::Shares::parse_file(&std::fs::read(&file).unwrap()).unwrap();
        assert!(saved.no_link && saved.links.is_empty());
        assert_ne!(put(r#"{"on":true}"#).await.status(), StatusCode::OK);
        assert!(no_link(), "a request that failed changed nothing");
        assert_eq!(put(r#"{"on":true,"wait":true}"#).await.status(), 200);
        assert!(no_link(), "it was never off: an older page's request");
        assert_eq!(put(r#"{"on":false}"#).await.status(), 200);
        assert!(no_link());
        assert_eq!(put(r#"{"on":true,"wait":true}"#).await.status(), 200);
        assert!(!no_link(), "from off");
        assert_eq!(put(r#"{"on":true,"link":1}"#).await.status(), 400);
        // and it can be taken back
        assert_eq!(put(r#"{"on":false}"#).await.status(), StatusCode::OK);
        assert_eq!(state(), (false, false));
        assert!(share_port(&app).is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Over the whole `App`, with no listener: the time ends in the answer and in the file without a page,
    /// and stopping sharing ends it at once.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn being_visible_for_a_time_ends_in_memory_and_in_the_file() {
        use crate::nearby::{Data, Nearby};
        let d = std::env::temp_dir().join(format!("mote-brief-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("index")).unwrap();
        let mut app = crate::store::test_support::test_app(&d, u64::MAX).await;
        {
            let a = Arc::get_mut(&mut app).unwrap();
            a.shares = Some(Mutex::default());
            a.nearby = Some(Mutex::new(Nearby::new(Data::default()).unwrap().0));
        }
        let file = d.join("index").join(crate::nearby::FILE);
        let on_disk = || Data::parse_file(&std::fs::read(&file).unwrap()).unwrap();
        let show = |from: u64| {
            change_nearby(&app, |x| {
                x.show_for("192.168.1.0/24", 60, (mono(&app), from));
                Ok(())
            })
            .unwrap_or_else(|_| panic!("not saved"))
        };
        let brief = || {
            app.nearby
                .as_ref()
                .unwrap()
                .lock()
                .unwrap()
                .data
                .brief
                .clone()
        };
        show(now());
        save_settled(&app);
        assert!(brief().is_some() && on_disk().brief.is_some());
        // the wall clock says it is over
        show(now() - 60);
        assert!(on_disk().brief.is_some());
        save_settled(&app);
        assert!(brief().is_none() && on_disk().brief.is_none());
        // sharing stopped
        show(now());
        let peer = ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000)));
        let off = share_put(
            State(app.clone()),
            peer,
            Bytes::from_static(br#"{"on":false}"#),
        );
        assert_eq!(off.await.status(), StatusCode::OK);
        assert!(brief().is_none() && on_disk().brief.is_none());
        // the route: refused out of range, else visible here for that long, or on no network at all
        let put = |b: &'static str| {
            nearby_put(
                State(app.clone()),
                Own(true),
                Bytes::from_static(b.as_bytes()),
            )
        };
        for bad in [r#"{"here":true,"for":59}"#, r#"{"here":true,"for":601}"#] {
            assert_eq!(put(bad).await.status(), StatusCode::BAD_REQUEST);
        }
        assert!(brief().is_none());
        let good = put(r#"{"here":true,"for":600}"#).await;
        if here_net().is_some() {
            assert_eq!(good.status(), StatusCode::OK);
            let b = axum::body::to_bytes(good.into_body(), 1 << 20)
                .await
                .unwrap();
            let v: Value = serde_json::from_slice(&b).unwrap();
            assert!((590..=600).contains(&v["left"].as_u64().unwrap()), "{v}");
            assert!(on_disk().brief.is_some() && !on_disk().visible);
        } else {
            assert_eq!(good.status(), StatusCode::CONFLICT);
            assert!(brief().is_none());
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    /// The router is read before anybody is answered, and every way to link a device notes where: an answer that allows, a
    /// claim, an ask that was allowed there, the press after it, and a code opened here. What counts of it is in `Data::found_at`.
    #[test]
    fn every_way_to_link_a_device_notes_its_network() {
        let code = include_str!("api.rs");
        let code = &code[..code.find("#[cfg(test)]").unwrap()];
        let code: String = code.chars().filter(|c| !c.is_whitespace()).collect();
        for want in [
            "n.routers.clone_from(routers);n.settle(play_now(app));n.discovery(",
            "n.routers=routers;n.settle(play_now(&app));n.knock(",
            "filter(|_|done.is_ok()&&v.allow);",
            "ifletSome((pid,ip))=made{linked_at(&app,&pid,home_of(ip));}",
            "ifletSome(pid)=made{linked_at(app,&pid,home_of(src));}",
            "ifletSome(host)=kept{linked_at(app,&host,home_of(ip));}",
            "linked_at(&app,&c.who,ip.and_then(home_of));",
            "insert(h.id.clone(),at);linked_at(&app,&h.id,home_of(at));",
            "linked_at(&app,pid,home_of(at));",
        ] {
            assert_eq!(code.matches(want).count(), 1, "{want}");
        }
        assert_eq!(code.matches("linked_at(").count(), 9); // with itself and the two in it
                                                           // no address of a router in what the page gets, nor in the log
        for file in [
            code.as_str(),
            include_str!("home.rs"),
            include_str!("neighbours.rs"),
        ] {
            let file = file.split("#[cfg(test)]").next().unwrap();
            assert!(!file.contains("digits()") && !file.contains("logln!(\"router"));
        }
    }

    /// Whatever writes `nearby.json` is here: a linked Mote is told of each change to what it is given (`nudge::changed`), and
    /// before a device may go it is noted how that one is reached (`nudge::remember`). A new route fails until it does both or
    /// is named below with its reason.
    #[test]
    fn every_route_that_changes_a_pair_tells_the_linked_mote() {
        // changes nothing that a pair is given by this owner
        const NO_CHANGE: [&str; 14] = [
            "save_nearby", // the two ways to write
            "change_nearby",
            "save_settled",       // what ended by itself
            "claim_play",         // another Mote's claim
            "join_device",        // a list that was read: never a reason to send
            "linked_at",          // where a device was linked
            "nearby_put",         // who finds this bridge
            "nearby_home_forget", // the same
            "follow_host",        // a new address
            "keep_host",          // a bridge that let this one in
            "keep_return",        // the same
            "nearby_unblock",
            "remotes_rename",
            "remotes_relay_list", // an address it said itself
        ];
        // it may add a pair or move a switch, and takes none away
        const NONE_GOES: [&str; 6] = [
            "settings_put",
            "pair_mine",
            "nearby_pair_put",
            "pair_fetch",
            "sync_put",
            "open_play",
        ];
        let code = include_str!("api.rs").replace("\r\n", "\n");
        let code = &code[..code.find("#[cfg(test)]\nmod tests").unwrap()];
        let mut seen = Vec::new();
        for part in code.split("\n}\n") {
            let writes = ["save_nearby(", "change_nearby("];
            let Some(at) = writes.iter().filter_map(|w| part.find(w)).min() else {
                continue;
            };
            let head = part.lines().find(|l| {
                let l = l
                    .trim_start_matches("pub(crate) ")
                    .trim_start_matches("pub ");
                l.starts_with("fn ") || l.starts_with("async fn ")
            });
            let name = head.unwrap().split("fn ").nth(1).unwrap();
            let name = name.split(['(', '<']).next().unwrap();
            seen.push(name);
            if NO_CHANGE.contains(&name) {
                continue;
            }
            assert!(
                part.contains("nudge::changed(") || part.contains("want_host::pairs_changed("),
                "{name} tells nobody"
            );
            if !NONE_GOES.contains(&name) {
                let noted = part.find("nudge::remember(");
                assert!(noted.is_some_and(|r| r < at), "{name} notes nobody before");
            }
        }
        for name in NO_CHANGE.iter().chain(&NONE_GOES) {
            assert!(seen.contains(name), "{name} is not there any more");
        }
        for name in [
            "nearby_own",
            "nearby_confirm",
            "nearby_answer",
            "unpair_now",
        ] {
            assert!(seen.contains(&name), "{name}");
        }
    }

    /// The plugins an allowed bridge may be told of have one way out: the sealed list, by the setting.
    #[test]
    fn plugins_are_told_in_the_pairs_list_only() {
        let code = include_str!("api.rs");
        let code = &code[..code.find("#[cfg(test)]").unwrap()];
        let code: String = code.chars().filter(|c| !c.is_whitespace()).collect();
        let body = |name: &str| {
            let s = &code[code.find(name).unwrap()..];
            s[..s[1..].find("asyncfn").unwrap()].to_string()
        };
        let (guest, pair) = (body("asyncfnguest_list("), body("asyncfnpair_list("));
        assert!(guest.contains("crate::share::listing(") && !guest.contains("plugins"));
        assert!(
            pair.contains("crate::share::pair_listing(")
                && pair.contains("told_plugins(&app,&pid)")
        );
        for want in [
            "told_plugins(&app,&pid)",
            "share::pair_listing(",
            "leton=tells_plugins(app,Some(pid));app.plugins.as_ref().filter(|_|on).map(|p|p.list())",
        ] {
            assert_eq!(code.matches(want).count(), 1, "{want}");
        }
    }

    /// Both list routes for real over the whole `App`, with no listener: off, on, off again.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn an_allowed_bridge_is_told_the_plugins_and_a_guest_never() {
        use crate::nearby::{list_path, open, Data, Nearby, Pair};
        let d = std::env::temp_dir().join(format!("mote-told-plugins-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("index")).unwrap();
        let mut app = crate::store::test_support::test_app(&d, u64::MAX).await;
        // one pair a request: each may ask once a second
        let pair = |i: u8| Pair {
            pid: format!("p000000{i}"),
            secret: [i; 32],
            name: format!("den {i}"),
            bid: format!("{i:016x}"),
            ip: Ipv4Addr::new(192, 168, 1, 9),
            made: 1,
            stream: false,
            via: None,
            new: false,
            fetch: false,
            fetch_ask: false,
            fetch_room: None,
            sync: false,
            plugins: false,
            own: None,
            back: None,
        };
        let data = Data {
            pairs: (0..3).map(pair).collect(),
            ..Data::default()
        };
        let meta = crate::plugins::Meta {
            version: "1.2.0".into(),
            sha256: "ab".repeat(32),
            bytes: 1234,
            updated: 5,
        };
        {
            let a = Arc::get_mut(&mut app).unwrap();
            a.nearby = Some(Mutex::new(Nearby::new(data).unwrap().0));
            a.plugins = Some(crate::plugins::Plugins::listed(
                &d,
                &[("org.example.one", meta)],
            ));
        }
        let read = |r: Response| async {
            assert_eq!(r.status(), StatusCode::OK);
            axum::body::to_bytes(r.into_body(), 1 << 20).await.unwrap()
        };
        let query = |uri: &str| Query::try_from_uri(&uri.parse().unwrap()).unwrap();
        let n = "000102030405060708090a0b";
        for (i, on) in [(0u8, false), (1, true), (2, false)] {
            let cell = app.nearby.as_ref().unwrap();
            cell.lock().unwrap().data.pairs[i as usize].plugins = on;
            let (pid, secret) = (format!("p000000{i}"), [i; 32]);
            let peer = ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 40000)));
            let q = query(&list_path(&secret, &pid, n, None));
            let r = pair_list(State(app.clone()), peer, Path(pid.clone()), q).await;
            let sealed = read(r).await;
            let v: Value =
                serde_json::from_slice(&open(&secret, &pid, n, &sealed).unwrap()).unwrap();
            assert_eq!(v["v"], 1);
            let told =
                json!([{ "id": "org.example.one", "version": "1.2.0", "sha256": "ab".repeat(32) }]);
            assert_eq!(v.get("plugins"), on.then_some(&told), "{on}");
            let guest = read(guest_list(State(app.clone()), query("/list")).await).await;
            let guest = String::from_utf8(guest.to_vec()).unwrap();
            assert!(guest.contains("\"torrents\""), "{guest}");
            assert!(!guest.contains("plugins") && !guest.contains("org.example"));
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    /// The page's requests, for real over the whole `App`, with no listener: eight used links whose pairs
    /// play, a ninth, a revoke; then a pair whose link is no longer listed; then an ordinary link.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn revoking_a_play_link_always_takes_its_pair_and_what_it_is_sent() {
        use crate::nearby::{Data, Nearby, Pair};
        let d = std::env::temp_dir().join(format!("mote-play-revoke-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("index")).unwrap();
        let mut app = crate::store::test_support::test_app(&d, u64::MAX).await;
        let mut shares = crate::share::Shares::default();
        let mut data = Data::default();
        let pair = |i: usize, link: String| Pair {
            pid: format!("p000000{i}"),
            secret: [i as u8; 32],
            name: format!("phone {i}"),
            bid: format!("{i:016x}"),
            ip: Ipv4Addr::new(192, 168, 1, 9),
            made: 1,
            stream: true,
            via: Some(link),
            new: false,
            fetch: false,
            fetch_ask: false,
            fetch_room: None,
            sync: false,
            plugins: false,
            own: None,
            back: None,
        };
        for i in 0..crate::playlink::MAX_PLAYS {
            let (link, key) = (format!("k000000{i}"), crate::playlink::new_key().unwrap());
            let at = (0, now());
            shares
                .add_play(link.clone(), key, true, at, |_| false)
                .unwrap();
            assert!(shares.spend(&link, at));
            data.pairs.push(pair(i, link));
        }
        // as 0.10's first builds left it: the link dropped, its pair still there
        data.pairs.push(pair(8, "k0000008".into()));
        let key = "3f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40";
        shares.add_link("k00000aa".into(), key.into(), 1).unwrap();
        {
            let a = Arc::get_mut(&mut app).unwrap();
            a.shares = Some(Mutex::new(shares));
            a.nearby = Some(Mutex::new(Nearby::new(data).unwrap().0));
        }
        let cell = app.shares.as_ref().unwrap();
        let revoke = |id: &str| {
            let at = Path((String::new(), id.to_string()));
            share_link_revoke(State(app.clone()), at)
        };
        let pids = || -> Vec<String> {
            let n = app.nearby.as_ref().unwrap().lock().unwrap();
            n.data.pairs.iter().map(|p| p.pid.clone()).collect()
        };
        // a ninth: refused, and every link stays to be revoked
        assert_eq!(
            play_link_new(&app, cell, true).status(),
            StatusCode::CONFLICT
        );
        assert_eq!(cell.lock().unwrap().plays.len(), 8);
        // the first one revoked: its pair is gone and what was under way to it is cut, no other's
        let (first, second) = (app.lender.cut_of("p0000000"), app.lender.cut_of("p0000001"));
        assert_eq!(revoke("k0000000").await.status(), StatusCode::NO_CONTENT);
        assert!(!pids().contains(&"p0000000".to_string()));
        assert!(first.is_cancelled() && !second.is_cancelled());
        assert_eq!((pids().len(), cell.lock().unwrap().plays.len()), (8, 7));
        // now there is room again
        assert_eq!(play_link_new(&app, cell, true).status(), StatusCode::OK);
        // a pair whose link `plays` no longer holds goes too
        let cut = app.lender.cut_of("p0000008");
        assert_eq!(revoke("k0000008").await.status(), StatusCode::NO_CONTENT);
        assert!(cut.is_cancelled() && !pids().contains(&"p0000008".to_string()));
        // an ordinary link: only that link; an unknown id: nothing
        let before = pids();
        assert_eq!(revoke("k00000aa").await.status(), StatusCode::NO_CONTENT);
        assert!(cell.lock().unwrap().links.is_empty());
        assert_eq!(revoke("k00000bb").await.status(), StatusCode::NO_CONTENT);
        assert_eq!((pids(), cell.lock().unwrap().plays.len()), (before, 8));
        assert!(!second.is_cancelled());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A temp dir and the whole `App` over it, sharing on, with one play link and one pair that plays.
    #[cfg(not(windows))]
    async fn lending_app(name: &str, key: &str) -> (std::path::PathBuf, Arc<App>) {
        use crate::nearby::{Data, Nearby, Pair};
        let d = std::env::temp_dir().join(format!("mote-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("index")).unwrap();
        let mut app = crate::store::test_support::test_app(&d, u64::MAX).await;
        let mut shares = crate::share::Shares {
            on: true,
            ..Default::default()
        };
        shares
            .add_play("k0000001".into(), key.into(), true, play_now(&app), |_| {
                false
            })
            .unwrap();
        let data = Data {
            pairs: vec![Pair {
                pid: "p0000001".into(),
                secret: [1; 32],
                name: "phone".into(),
                bid: "1111111111111111".into(),
                ip: Ipv4Addr::new(192, 168, 1, 9),
                made: 1,
                stream: true,
                via: None,
                new: false,
                fetch: false,
                fetch_ask: false,
                fetch_room: None,
                sync: false,
                plugins: false,
                own: None,
                back: None,
            }],
            ..Data::default()
        };
        let a = Arc::get_mut(&mut app).unwrap();
        a.shares = Some(Mutex::new(shares));
        a.nearby = Some(Mutex::new(Nearby::new(data).unwrap().0));
        (d, app)
    }

    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn keeping_in_step_is_changed_on_this_computer_only() {
        let key = format!("p{}", "4f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40");
        let (d, mut app) = lending_app("instep", &key).await;
        let get = |app: &Arc<App>| sync_get(State(app.clone()));
        assert_eq!(get(&app).await.status(), StatusCode::CONFLICT);
        let index = d.join("index");
        let a = Arc::get_mut(&mut app).unwrap();
        a.library = Some(crate::library::Library::open(&index, 1).unwrap());
        let steps = crate::instep_run::Steps::load(&index, 1);
        a.instep = Some(Arc::new(steps));
        let put = |own, id: &str, body: &'static str| {
            let at = Path((String::new(), id.to_string()));
            sync_put(
                State(app.clone()),
                Own(own),
                at,
                Bytes::from_static(body.as_bytes()),
            )
        };
        let (pid, on) = ("p0000001", r#"{"on":true}"#);
        let is_on = || app.nearby.as_ref().unwrap().lock().unwrap().data.pairs[0].sync;
        assert_eq!(put(false, pid, on).await.status(), StatusCode::FORBIDDEN);
        for bad in [r#"{"on":1}"#, "{}", r#"{"on":true,"x":1}"#] {
            assert_eq!(put(true, pid, bad).await.status(), StatusCode::BAD_REQUEST);
        }
        let other = put(true, "p0000009", on).await;
        assert_eq!((other.status(), is_on()), (StatusCode::NOT_FOUND, false));
        assert_eq!(
            (put(true, pid, on).await.status(), is_on()),
            (StatusCode::OK, true)
        );
        assert_eq!(get(&app).await.status(), StatusCode::OK);
        let back = |own, id: &str| {
            let at = Path((String::new(), id.to_string()));
            sync_back(State(app.clone()), Own(own), at)
        };
        assert_eq!(back(false, pid).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(back(true, "p0000009").await.status(), StatusCode::NOT_FOUND);
        assert_eq!(back(true, pid).await.status(), StatusCode::OK);
        // a page's changes still go through
        let page = r#"{"full":false,"items":[],"seen":0}"#;
        let page = library_push(State(app.clone()), Bytes::from_static(page.as_bytes()));
        assert_eq!(page.await.status(), StatusCode::OK);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Whose a device is, is said on this computer only, and an older page's one switch for plugins is one of every pair.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn whose_a_device_is_is_said_on_this_computer_only() {
        let key = format!("p{}", "5f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40");
        let (d, mut app) = lending_app("whose", &key).await;
        let host = crate::want_host::Host::load(&d.join("index"), now()).unwrap();
        let a = Arc::get_mut(&mut app).unwrap();
        a.wants = Some(Arc::new(host));
        a.settings = Some(Mutex::new(crate::settings::Settings::default()));
        let pid = "p0000001";
        let say = |own, id: &str, body: &'static str| {
            let at = Path((String::new(), id.to_string()));
            let body = Bytes::from_static(body.as_bytes());
            nearby_own(State(app.clone()), Own(own), at, body)
        };
        let pair = || app.nearby.as_ref().unwrap().lock().unwrap().data.pairs[0].clone();
        let (mine, was) = (r#"{"own":"mine"}"#, pair());
        assert_eq!(say(false, pid, mine).await.status(), StatusCode::FORBIDDEN);
        let bad = say(true, pid, r#"{"own":1}"#).await;
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
        let none = say(true, "p0000009", mine).await;
        assert_eq!(none.status(), StatusCode::NOT_FOUND);
        assert!(pair() == was);
        let r = say(true, pid, mine).await;
        assert_eq!(r.status(), StatusCode::OK);
        let b = axum::body::to_bytes(r.into_body(), 1 << 20).await.unwrap();
        let v: Value = serde_json::from_slice(&b).unwrap();
        let shown = &v["pairs"][0];
        assert_eq!(shown["own"], "mine");
        for on in ["stream", "fetch", "plugins"] {
            assert_eq!(shown[on], true, "{on}");
        }
        assert!(pair().sync);

        let told = || info_json(&app, true)["settings"]["sharePlugins"].clone();
        assert_eq!(told(), true);
        let set = |body: &'static str| {
            settings_put(
                State(app.clone()),
                Own(true),
                Bytes::from_static(body.as_bytes()),
            )
        };
        for (body, on) in [
            (r#"{"discover":true}"#, true),
            (r#"{"sharePlugins":false}"#, false),
            (r#"{"sharePlugins":true}"#, true),
        ] {
            assert_eq!(set(body).await.status(), StatusCode::OK, "{body}");
            assert_eq!((pair().plugins, told()), (on, json!(on)), "{body}");
            let kept = app.settings.as_ref().unwrap().lock().unwrap().share_plugins;
            assert!(!kept, "only the pairs know it");
        }
        // one switch alone, from any page as `stream`
        let at = Path((String::new(), pid.to_string()));
        let off = Bytes::from_static(br#"{"plugins":false}"#);
        let r = nearby_pair_put(State(app.clone()), Own(false), at, off).await;
        assert_eq!((r.status(), pair().plugins), (StatusCode::OK, false));
        assert_eq!(pair().own, Some(crate::nearby::Whose::Mine));
        let r = say(true, pid, r#"{"own":"other"}"#).await;
        assert_eq!(r.status(), StatusCode::OK);
        let p = pair();
        assert!(p.stream && !p.fetch && !p.sync && !p.plugins);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// The press that opens the other direction after four digits (`bothways.rs`).
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_held_pair_is_confirmed_on_this_computer_only() {
        let key = format!("p{}", "5f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40");
        let (d, app) = lending_app("bothways", &key).await;
        let host = |id: &str, secret| crate::nearby::Host {
            id: id.into(),
            pid: "p0000005".into(),
            secret,
            bid: "2222222222222222".into(),
            ip: Ipv4Addr::new(192, 168, 1, 20),
            port: 6683,
            alt: None,
            name: "desk".into(),
            added: 1,
            pair: None,
            sync: false,
            own: None,
            look: true,
        };
        let back = |pid: &str| crate::playlink::Back {
            pid: pid.into(),
            port: 6683,
        };
        {
            let mut n = app.nearby.as_ref().unwrap().lock().unwrap();
            for (id, secret, pid) in [
                ("0000000a", [7; 32], "p0000abc"),
                ("0000000b", [8; 32], "p0000abd"),
            ] {
                n.data.hosts.push(host(id, secret));
                n.ask_look((id, "4827"), Some(back(pid)), play_now(&app));
            }
        }
        let post = |own, body: &'static str| {
            nearby_confirm(
                State(app.clone()),
                Own(own),
                Bytes::from_static(body.as_bytes()),
            )
        };
        let pids = || {
            let n = app.nearby.as_ref().unwrap().lock().unwrap();
            let pids: Vec<String> = n.data.pairs.iter().map(|p| p.pid.clone()).collect();
            (pids, n.data.hosts.len())
        };
        let yes = r#"{"pid":"p0000abc","yes":true,"stream":true}"#;
        let no = r#"{"pid":"p0000abd","yes":false}"#;
        assert_eq!(
            asking(&app),
            Some(2),
            "every page of this bridge hears of it"
        );
        for own in [true, false] {
            let res = nearby_get(State(app.clone()), Own(own)).await;
            let body = axum::body::to_bytes(res.into_body(), 1 << 20).await;
            let v: Value = serde_json::from_slice(&body.unwrap()).unwrap();
            let code = v["confirm"][0].get("code").and_then(Value::as_str);
            assert_eq!(code, own.then_some("4827"));
        }
        for body in [yes, no] {
            assert_eq!(post(false, body).await.status(), StatusCode::FORBIDDEN);
        }
        let bad = post(true, r#"{"pid":"p0000abc"}"#).await;
        assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
        // whose it is, is a question for after the press
        let at = Path((String::new(), "0000000a".to_string()));
        let mine = Bytes::from_static(br#"{"own":"mine"}"#);
        let early = nearby_own(State(app.clone()), Own(true), at, mine).await;
        assert_eq!(early.status(), StatusCode::CONFLICT);
        let other = post(true, r#"{"pid":"p0000abe","yes":true}"#).await;
        assert_eq!(other.status(), StatusCode::NOT_FOUND);
        assert_eq!(pids(), (vec!["p0000001".to_string()], 2));
        assert_eq!(post(true, no).await.status(), StatusCode::OK);
        assert_eq!(pids().1, 1, "what said yes in its place goes too");
        assert_eq!(post(true, yes).await.status(), StatusCode::OK);
        let now = (vec!["p0000001".to_string(), "p0000abc".to_string()], 1);
        assert_eq!(pids(), now);
        assert_eq!(post(true, yes).await.status(), StatusCode::NOT_FOUND);
        assert_eq!(asking(&app), Some(0));
        // one that offered nothing back: no step and no word about whose it is before the press either
        {
            let mut n = app.nearby.as_ref().unwrap().lock().unwrap();
            let other = crate::nearby::Host {
                bid: "3333333333333333".into(),
                ..host("0000000c", [9; 32])
            };
            n.data.hosts.push(other);
            n.ask_look(("0000000c", "0815"), None, play_now(&app));
        }
        let say = || {
            let at = Path((String::new(), "0000000c".to_string()));
            let other = Bytes::from_static(br#"{"own":"other"}"#);
            nearby_own(State(app.clone()), Own(true), at, other)
        };
        assert_eq!(asking(&app), Some(1));
        assert_eq!(say().await.status(), StatusCode::CONFLICT);
        let press = r#"{"remote":"0000000c","yes":true}"#;
        assert_eq!(post(false, press).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(post(true, press).await.status(), StatusCode::OK);
        assert_eq!((asking(&app), pids()), (Some(0), (now.0, 2)));
        assert_eq!(say().await.status(), StatusCode::OK);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A bridge that offered the other direction is stored when its list opened, and takes no other entry's place, whatever
    /// that one answers now: an unsealed `404` at its address anybody can bring about.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn the_other_direction_replaces_no_entry() {
        let key = format!("p{}", "6f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40");
        let (d, app) = lending_app("returns", &key).await;
        // an address where every request is an empty 404
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(l, Router::new()).await.unwrap() });
        let cell = app.nearby.as_ref().unwrap();
        let offer = crate::playlink::Back {
            pid: "p0000abc".into(),
            port: 6683,
        };
        let old = {
            let mut n = cell.lock().unwrap();
            let p = n.data.pairs[0].clone();
            let who = (p.name.as_str(), p.bid.as_str(), Ipv4Addr::LOCALHOST, "4827");
            let r = crate::bothways::Return::new(&offer, &p.pid, &p.secret, who, play_now(&app));
            n.returns = vec![r];
            let old = crate::nearby::Host {
                id: "0000000a".into(),
                pid: "p0000005".into(),
                secret: [9; 32],
                bid: p.bid.clone(),
                ip: Ipv4Addr::LOCALHOST,
                port,
                alt: None,
                name: "attic".into(),
                added: 1,
                pair: None,
                sync: true,
                own: None,
                look: false,
            };
            n.data.hosts = vec![old.clone()];
            old
        };
        let list = br#"{"v":1,"name":"Laptop","torrents":[]}"#;
        let got = (&list[..], Ipv4Addr::LOCALHOST, app.pull.generation());
        assert!(keep_return(&app, "p0000001", "phone", got).await);
        {
            let n = cell.lock().unwrap();
            let hosts = &n.data.hosts;
            assert!(hosts.len() == 2 && hosts[0] == old);
            assert!(hosts[1].name == "Laptop" && !hosts[1].sync);
            assert_eq!(hosts[1].pair.as_deref(), Some("p0000001"));
            assert!(n.returns.is_empty());
        }
        // it is over: nothing more is stored
        assert!(keep_return(&app, "p0000001", "phone", got).await);
        assert_eq!(cell.lock().unwrap().data.hosts.len(), 2);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Who may ask, and what is done with a request, is changed on this computer only; the pair removed ends all of it.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn what_other_motes_ask_is_changed_on_this_computer_only() {
        let key = format!("p{}", "3f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40");
        let (d, mut app) = lending_app("wants", &key).await;
        let pid = "p0000001";
        let put = |app: &Arc<App>, own, body: &'static str| {
            nearby_pair_put(
                State(app.clone()),
                Own(own),
                Path((String::new(), pid.into())),
                Bytes::from_static(body.as_bytes()),
            )
        };
        let on = r#"{"fetch":true}"#;
        assert_eq!(put(&app, true, on).await.status(), StatusCode::CONFLICT);
        assert_eq!(
            wants_get(State(app.clone())).await.status(),
            StatusCode::CONFLICT
        );
        let host = crate::want_host::Host::load(&d.join("index"), now()).unwrap();
        Arc::get_mut(&mut app).unwrap().wants = Some(Arc::new(host));
        let asks = || app.nearby.as_ref().unwrap().lock().unwrap().asks(pid);
        for body in [on, r#"{"fetchAsk":true}"#, r#"{"fetchRoom":null}"#] {
            assert_eq!(put(&app, false, body).await.status(), StatusCode::FORBIDDEN);
        }
        assert_eq!(asks(), None);
        assert_eq!(put(&app, true, on).await.status(), StatusCode::OK);
        let ask = put(&app, true, r#"{"fetchAsk":true}"#).await;
        assert_eq!((ask.status(), asks()), (StatusCode::OK, Some((true, None))));

        let host = app.wants.clone().unwrap();
        let want = crate::wants::Want {
            hash: Id20::new([7; 20]),
            name: "a".into(),
            len: None,
            files: None,
        };
        let taken = host.must(&app.store, |w| {
            w.ask(pid, want, &Default::default(), true, now())
        });
        let crate::wants::Taken::Listed(rid) = taken else {
            panic!("{taken:?}")
        };
        let at = || Path((String::new(), crate::nearby::hex(&rid)));
        let yes = || Bytes::from_static(br#"{"allow":true}"#);
        let answer = |own, b| want_answer(State(app.clone()), Own(own), at(), b);
        let remove = |own| {
            let none = Query(HashMap::new());
            want_remove(State(app.clone()), Own(own), at(), none)
        };
        assert_eq!(answer(false, yes()).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(remove(false).await.status(), StatusCode::FORBIDDEN);
        let seen = wants_seen(State(app.clone()), Own(false)).await;
        assert_eq!(seen.status(), StatusCode::FORBIDDEN);
        assert_eq!(host.read(|w| w.counts()), (1, 0), "nothing changed");
        let bad = Bytes::from_static(br#"{"allow":true,"x":1}"#);
        assert_eq!(answer(true, bad).await.status(), StatusCode::BAD_REQUEST);
        assert_eq!(answer(true, yes()).await.status(), StatusCode::OK);
        assert_eq!(host.read(|w| w.counts()), (0, 0));
        assert_eq!(answer(true, yes()).await.status(), StatusCode::NOT_FOUND);

        let cell = app.nearby.as_ref().unwrap();
        let gone = unpair_now(&app, cell, pid, false);
        assert_eq!(gone.status(), StatusCode::NO_CONTENT);
        assert!(host.read(|w| w.is_empty()), "with the pair");
        let _ = std::fs::remove_dir_all(&d);
    }

    /// The page's routes to ask another Mote: which can be asked, and what stays here.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn only_a_bridge_that_allowed_this_one_is_asked() {
        let key = format!("p{}", "3f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40");
        let (d, mut app) = lending_app("there", &key).await;
        let guest = crate::remotes::NewRemote {
            ip: Ipv4Addr::LOCALHOST,
            port: 6683,
            key,
            name: "Den".into(),
            alt: None,
        };
        let mut remotes = crate::remotes::Remotes::default();
        assert!(remotes.put(&guest, "Den", "guest".into(), 1).is_ok());
        Arc::get_mut(&mut app).unwrap().remotes = Some(Mutex::new(remotes));
        // this machine's own address: a request to it is refused before a connection
        let h = crate::want_ask::tests::host_at(6683, [0xab; 32], "p0000009");
        let cell = app.nearby.as_ref().unwrap();
        cell.lock().unwrap().data.hosts.push(h.clone());
        let look = |id: &str| there_look(State(app.clone()), Path((String::new(), id.into())));
        let info = b"d6:lengthi1e4:name1:x12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaa7:privatei1ee";
        let id = crate::store::test_support::test_register(&app, info).await;
        let ask = |hash: String| {
            let b = json!({ "hash": hash, "name": "A film" }).to_string();
            there_ask(
                State(app.clone()),
                Path((String::new(), "h1".into())),
                b.into(),
            )
        };
        let said = |r: Response| async {
            let code = r.status().as_u16();
            let b = axum::body::to_bytes(r.into_body(), 1 << 20).await.unwrap();
            let b = String::from_utf8(b.to_vec()).unwrap();
            assert!(!b.contains("abab") && !b.contains("p0000009"), "{b}");
            (code, b)
        };
        assert_eq!(said(look("guest").await).await.0, 409);
        assert_eq!(said(look("nobody").await).await.0, 404);
        app.asker.note_list(&h, b"{}", h.ip, 0);
        assert_eq!(said(look("h1").await).await.0, 403);
        app.asker.note_list(&h, br#"{"fetch":1}"#, h.ip, 0);
        let (code, b) = said(ask(id.info_hash().as_string()).await).await;
        assert_eq!((code, b.as_str()), (409, r#"{"error":"private"}"#));
        assert_eq!(said(ask("11".repeat(20)).await).await.0, 502);
        assert_eq!(said(ask("11".into()).await).await.0, 400);
        // in the index, not loaded, its info file gone: with trackers of its own nobody can tell
        let mut e = app.store.entry(&id.info_hash().as_string()).unwrap();
        for (hash, own, code) in [("22", false, 502), ("33", true, 409)] {
            e.trackers = own
                .then(|| "udp://tracker.invalid:1/x".into())
                .into_iter()
                .collect();
            let put = |e| {
                app.store
                    .index
                    .lock()
                    .unwrap()
                    .torrents
                    .insert(hash.repeat(20), e)
            };
            put(e.clone());
            let (got, b) = said(ask(hash.repeat(20)).await).await;
            assert_eq!((got, b.contains("maybe private")), (code, own), "{b}");
        }
        // taken away: nothing goes there any more
        assert!(app.asker.now() == 0);
        let gone = Path((String::new(), "h1".to_string()));
        let _ = remotes_remove(State(app.clone()), gone, Query(HashMap::new())).await;
        assert_eq!(app.asker.now(), 1);
        assert_eq!(said(look("h1").await).await.0, 404);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Sharing stopped between a claim's knock and its reveal, as when the reveal's body came slowly.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_claim_that_ends_after_sharing_was_stopped_makes_no_pair() {
        use crate::playlink::{claim, parse_knock, Claimer, Fail};
        let key = crate::playlink::new_key().unwrap();
        let (d, app) = lending_app("play-late", &key).await;
        let app = &app;
        let (cell, shares) = (app.nearby.as_ref().unwrap(), app.shares.as_ref().unwrap());
        let src = Ipv4Addr::new(192, 168, 1, 33);
        let ways = [(Ipv4Addr::new(192, 168, 1, 20), src)];
        let run = |stops: bool| {
            let ask = move |_: Ipv4Addr, from: Ipv4Addr, body: Value| {
                if stops && body.get("gn").is_some() {
                    shares.lock().unwrap().on = false;
                }
                let k = parse_knock(body.to_string().as_bytes()).unwrap();
                let (code, v) = claim_play(app, cell, from, &k);
                std::future::ready(Some((code, v.unwrap_or(Value::Null))))
            };
            let mut c = Claimer::new(&key, "bbbbbbbbbbbbbbbb", "pocket").unwrap();
            async move { claim(&mut c, &ways, ask, Duration::ZERO).await.err() }
        };
        assert_eq!(run(true).await, Some(Fail::Lost));
        assert_eq!(cell.lock().unwrap().data.pairs.len(), 1, "no new pair");
        let state = shares.lock().unwrap().plays[0].stands(play_now(app));
        assert_eq!(state, "open", "and the link is not used up");
        shares.lock().unwrap().on = true;
        assert_eq!(run(false).await, None, "claimed");
        assert_eq!(cell.lock().unwrap().data.pairs.len(), 2);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Both directions over the page's routes: the claimer is no bridge to ask before the owner's word.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_device_that_offered_both_is_asked_only_once_the_owner_says_it_is_theirs() {
        use crate::playlink::{claim, parse_knock, pin_of, Back, Claimer};
        let key = crate::playlink::new_key().unwrap();
        let (d, app) = lending_app("play-both", &key).await;
        let cell = app.nearby.as_ref().unwrap();
        let pin = pin_of(&cell.lock().unwrap().public_key());
        assert_eq!(share_json(&app, true)["pin"], pin.as_str());
        let src = Ipv4Addr::new(192, 168, 1, 33);
        let ways = [(Ipv4Addr::new(192, 168, 1, 20), src)];
        let ask = |_: Ipv4Addr, from: Ipv4Addr, body: Value| {
            let k = parse_knock(body.to_string().as_bytes()).unwrap();
            let (code, v) = claim_play(&app, cell, from, &k);
            std::future::ready(Some((code, v.unwrap_or(Value::Null))))
        };
        let back = Back {
            pid: "p0000abc".into(),
            port: 6683,
        };
        let mut c = Claimer::new(&key, "bbbbbbbbbbbbbbbb", "laptop")
            .unwrap()
            .pinned(Some(pin))
            .both(Some(back));
        let Ok(got) = claim(&mut c, &ways, ask, Duration::ZERO).await else {
            panic!("claimed")
        };
        assert_eq!(got.both, Some(true));
        let hosts = || cell.lock().unwrap().data.hosts.clone();
        let put = |body: &'static str| {
            nearby_pair_put(
                State(app.clone()),
                Own(true),
                Path((String::new(), got.pid.clone())),
                Bytes::from_static(body.as_bytes()),
            )
        };
        assert!(hosts().is_empty());
        // where it was claimed counts at the word "mine", not before (this computer's own networks play no part here)
        let home = crate::home::Home {
            net: "192.168.1.0/24".into(),
            router: crate::home::Mac::parse("3c0102030401").unwrap(),
        };
        let homes = || cell.lock().unwrap().data.found_at();
        cell.lock().unwrap().data.met.clear();
        linked_at(&app, &got.pid, Some(home.clone()));
        assert_eq!(put(r#"{"seen":true}"#).await.status(), StatusCode::OK);
        assert!(hosts().is_empty(), "an older page's word is not that word");
        let r = put(r#"{"seen":true,"back":true}"#).await;
        assert_eq!(r.status(), StatusCode::OK);
        assert!(hosts().len() == 1 && hosts()[0].pair.as_ref() == Some(&got.pid));
        assert!(homes().is_empty(), "nor does it keep a network");
        let say = |body: &'static str| {
            let at = Path((String::new(), got.pid.clone()));
            nearby_own(
                State(app.clone()),
                Own(true),
                at,
                Bytes::from_static(body.as_bytes()),
            )
        };
        assert_eq!(say(r#"{"own":"mine"}"#).await.status(), StatusCode::OK);
        assert!(homes() == [home], "kept");
        let row = || {
            let n = cell.lock().unwrap().view(
                mono(&app),
                &crate::nearby::Facts {
                    name: "x",
                    here: None,
                    nets: vec![],
                    port: true,
                    own: true,
                },
            );
            n["homes"][0]["id"].as_str().unwrap_or("").to_string()
        };
        let forget = |id: String| {
            nearby_home_forget(State(app.clone()), Own(true), Path((String::new(), id)))
        };
        assert_eq!(
            forget("00000000".into()).await.status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(forget(row()).await.status(), StatusCode::OK);
        assert!(homes().is_empty() && row().is_empty());
        let shown = String::from_utf8(
            axum::body::to_bytes(r.into_body(), 1 << 20)
                .await
                .unwrap()
                .to_vec(),
        );
        let secret = crate::nearby::hex(&hosts()[0].secret);
        assert!(!shown.unwrap().contains(&secret));
        let file = std::fs::read(d.join("index").join(crate::nearby::FILE)).unwrap();
        let saved = crate::nearby::Data::parse_file(&file).unwrap();
        assert!(saved.hosts == hosts());
        // nothing to offer without a listener
        assert_eq!(offer_back(&app, cell).err(), Some("sharing"));
        // one press ends both directions, from either row; without the word only the one it names
        let id = hosts()[0].id.clone();
        let both = |b: &str| Query(HashMap::from([("both".to_string(), b.to_string())]));
        let was = cell.lock().unwrap().data.clone();
        let counts = || {
            let n = cell.lock().unwrap();
            (n.data.pairs.len(), n.data.hosts.len())
        };
        let begin = counts();
        assert_eq!(begin.1, 1);
        // renaming one needs no list of linked bridges either
        let at = Path((String::new(), id.clone()));
        let r = remotes_rename(State(app.clone()), at, Bytes::from(r#"{"name":"Attic"}"#)).await;
        assert_eq!(
            (r.status(), hosts()[0].name.as_str()),
            (StatusCode::OK, "Attic")
        );
        cell.lock().unwrap().data = was.clone();
        for (word, left) in [("1", (begin.0 - 1, 0)), ("0", (begin.0, 0))] {
            let at = Path((String::new(), id.clone()));
            let r = remotes_remove(State(app.clone()), at, both(word)).await;
            assert_eq!((r.status(), counts()), (StatusCode::NO_CONTENT, left));
            cell.lock().unwrap().data = was.clone();
        }
        for (word, left) in [("0", (begin.0 - 1, 1)), ("1", (begin.0 - 1, 0))] {
            let at = Path((String::new(), got.pid.clone()));
            let r = nearby_unpair(State(app.clone()), at, both(word)).await;
            assert_eq!((r.status(), counts()), (StatusCode::NO_CONTENT, left));
            let file = std::fs::read(d.join("index").join(crate::nearby::FILE)).unwrap();
            assert!(crate::nearby::Data::parse_file(&file).unwrap().hosts.len() == left.1);
            cell.lock().unwrap().data = was.clone();
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    /// `nearby.json` and `share.json` cannot be written while their folder is gone.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn only_a_change_that_took_access_away_cuts_and_an_unsaved_end_is_saved_later() {
        let key = crate::playlink::new_key().unwrap();
        let (d, app) = lending_app("play-cut", &key).await;
        let (index, pid) = (d.join("index"), "p0000001");
        let at = || Path((String::new(), pid.to_string()));
        let put = |body: &'static str| {
            nearby_pair_put(
                State(app.clone()),
                Own(true),
                at(),
                Bytes::from_static(body.as_bytes()),
            )
        };
        let plays = || app.nearby.as_ref().unwrap().lock().unwrap().streams(pid);
        let cut = app.lender.cut_of(pid);
        assert_eq!(put("nonsense").await.status(), StatusCode::BAD_REQUEST);
        assert_eq!(put(r#"{"stream":true}"#).await.status(), StatusCode::OK);
        assert!(!cut.is_cancelled());
        std::fs::remove_dir_all(&index).unwrap();
        let failed = StatusCode::INTERNAL_SERVER_ERROR;
        assert_eq!(put(r#"{"stream":false}"#).await.status(), failed);
        assert_eq!(
            nearby_unpair(State(app.clone()), at(), Query(HashMap::new()))
                .await
                .status(),
            failed
        );
        assert!(plays() && !cut.is_cancelled(), "not saved: nothing changed");
        // a play key in the clear: over at once, and written as soon as it can be
        burn_play(&app, &key);
        let cell = app.shares.as_ref().unwrap();
        assert_eq!(cell.lock().unwrap().plays[0].stands(play_now(&app)), "void");
        let file = index.join(crate::share::FILE);
        assert!(!file.exists());
        std::fs::create_dir_all(&index).unwrap();
        burn_play(&app, &key);
        let text = std::fs::read_to_string(&file).unwrap();
        assert!(text.contains("\"void\"") && !text.contains("\"fresh\""));
        std::fs::remove_file(&file).unwrap();
        burn_play(&app, &key);
        assert!(!file.exists(), "saved: not written again");
        // really turned off, and really removed
        assert_eq!(put(r#"{"stream":false}"#).await.status(), StatusCode::OK);
        assert!(!plays() && cut.is_cancelled());
        assert_eq!(put(r#"{"stream":true}"#).await.status(), StatusCode::OK);
        let cut = app.lender.cut_of(pid);
        assert!(!cut.is_cancelled());
        let done = nearby_unpair(State(app.clone()), at(), Query(HashMap::new()))
            .await
            .status();
        assert_eq!(done, StatusCode::NO_CONTENT);
        assert!(!plays() && cut.is_cancelled());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[tokio::test]
    async fn a_claim_that_could_not_be_stored_says_what_to_do_there() {
        let r = claim_failed(
            StatusCode::INTERNAL_SERVER_ERROR,
            &crate::playlink::Fail::Lost,
        );
        assert_eq!(r.status(), StatusCode::INTERNAL_SERVER_ERROR);
        let b = axum::body::to_bytes(r.into_body(), 4096).await.unwrap();
        let v: Value = serde_json::from_slice(&b).unwrap();
        let says = v["error"].as_str().unwrap();
        assert_eq!(v["why"], "lost");
        assert!(says.contains("remove it there") && says.contains("make a new code"));
    }

    /// An app whose disk is `disk`: free and what the cache holds, in MB.
    #[cfg(not(windows))]
    async fn app_on(
        name: &str,
        limit: u64,
        disk: &Arc<Mutex<(u64, u64)>>,
    ) -> (std::path::PathBuf, Arc<App>) {
        let d = std::env::temp_dir().join(format!("mote-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("index")).unwrap();
        let mut app = crate::store::test_support::test_app(&d, limit * MB).await;
        let disk = disk.clone();
        let space = crate::space::Space::counting(move || {
            let (free, taken) = *disk.lock().unwrap();
            (free * MB, taken * MB)
        });
        Arc::get_mut(&mut app).unwrap().space = Some(space);
        (d, app)
    }

    #[cfg(not(windows))]
    const MB: u64 = 1_000_000;

    /// Ticks until the limit nobody set is worked out anew.
    #[cfg(not(windows))]
    async fn worked_out(app: &App) -> u64 {
        assert!(app.limit_due.lock().unwrap().is_some());
        for _ in 0..1000 {
            crate::store::tick(app).await;
            if app.limit_due.lock().unwrap().is_none() {
                return app.store.limit() / MB;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("the disk was not read");
    }

    /// A full phone: 12 films of 1 GB in the cache, 1 GB free, and one of 2 GB is fetched. The disk is read again
    /// before every tick, as with a page open.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn an_eviction_never_lowers_the_limit() {
        let disk = Arc::new(Mutex::new((1_000, 12_000)));
        let (d, app) = app_on("evict", 12_000, &disk).await;
        let names: Vec<String> = (0..12).map(|i| format!("{i:02}")).collect();
        let (mut old, mut new) = (names.iter().map(String::as_str).collect::<Vec<_>>(), 0);
        let mut at = std::time::Instant::now();
        for _ in 0..60 {
            new = (new + 100).min(2_000);
            let taken = old.len() as u64 * 1_000 + new;
            *disk.lock().unwrap() = (13_000u64.saturating_sub(taken), taken);
            at += crate::space::EVERY;
            app.space.as_ref().unwrap().refresh(at);
            tokio::time::sleep(Duration::from_millis(5)).await;
            crate::store::tick(&app).await;
            let item = |hash, bytes: u64, pinned| crate::cache::CacheItem {
                hash,
                bytes: bytes * MB,
                last_used: 0,
                pinned,
                saving: false,
                asked: crate::cache::Asked::No,
                watched: false,
            };
            let mut items: Vec<_> = old.iter().map(|h| item(h, 1_000, false)).collect();
            items.push(item("new", new, true));
            let go = crate::cache::pick_evictions(&items, app.store.limit());
            old.retain(|h| !go.iter().any(|g| g.hash == *h));
        }
        assert_eq!((new, old.len()), (2_000, 10), "room for the new one only");
        assert_eq!(app.store.limit(), 12_000 * MB);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// 12 films of 1 GB, 1 GB free: two are deleted for a new one of 2 GB, which then takes no other's place.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn only_the_last_film_deleted_works_the_limit_out_anew() {
        let disk = Arc::new(Mutex::new((1_000, 12_000)));
        let (d, app) = app_on("delete", 12_000, &disk).await;
        let films: Vec<String> = (0..12).map(|i| format!("{i:040}")).collect();
        for f in &films {
            let mut e = crate::cache::leak::entry();
            e.cached = true;
            let mut idx = app.store.index.lock().unwrap();
            idx.torrents.insert(f.clone(), e);
        }
        let due = || app.limit_due.lock().unwrap().is_some();
        let delete = async |f: &str, scope: &str| {
            let at = Path(("t".to_string(), f.to_string()));
            let q = Query(HashMap::from([("scope".to_string(), scope.to_string())]));
            remove(State(app.clone()), at, q).await.status()
        };
        assert_eq!(delete(&films[0], "cache").await, StatusCode::NO_CONTENT);
        assert_eq!(delete(&films[1], "all").await, StatusCode::NO_CONTENT);
        *disk.lock().unwrap() = (3_000, 10_000);
        assert!(!due());
        limit_from_disk(&app);
        assert_eq!(app.store.limit(), 12_000 * MB, "room for the new one");
        // the others too; the last one leaves an empty cache
        for f in &films[2..] {
            assert!(!due());
            assert_eq!(delete(f, "all").await, StatusCode::NO_CONTENT);
        }
        assert!(due());
        assert_eq!(delete(&films[2], "all").await, StatusCode::NOT_FOUND);
        delete(&films[0], "all").await;
        *disk.lock().unwrap() = (13_000, 0);
        assert_eq!(worked_out(&app).await, 3_250);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn the_limit_nobody_set_is_worked_out_when_the_owner_asks_for_it() {
        let disk = Arc::new(Mutex::new((0, 12_000)));
        let (d, app) = app_on("limit", 12_000, &disk).await;
        *disk.lock().unwrap() = (12_000, 0);
        crate::store::tick(&app).await;
        assert_eq!(app.store.limit(), 12_000 * MB, "nobody asked");
        limit_again(&app);
        assert_eq!(worked_out(&app).await, 3_000);
        assert_eq!(cache_default(&app), 3_000 * MB);
        // the owner sets one: it holds at once, and what is asked for the other does not change it
        let mut s = crate::settings::Settings {
            cache_limit: Some(20_000 * MB),
            ..Default::default()
        };
        apply_live(&app, &s);
        *disk.lock().unwrap() = (14_000, 18_000);
        limit_again(&app);
        assert_eq!(worked_out(&app).await, 20_000);
        assert_eq!(cache_default(&app), 18_000 * MB, "what it would be");
        // back to the default: nothing of the 18 GB goes, not even before the disk is read
        s.cache_limit = None;
        apply_live(&app, &s);
        assert_eq!(app.store.limit(), 20_000 * MB);
        assert_eq!(worked_out(&app).await, 18_000);
        // another setting saved later asks for nothing
        apply_live(&app, &s);
        assert!(app.limit_due.lock().unwrap().is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Without `share.json` a try fails before any listener, so what is seen is whether it was made.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn nothing_is_opened_or_saved_once_the_bridge_exits() {
        let d = std::env::temp_dir().join(format!("mote-share-exit-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("index")).unwrap();
        let app = crate::store::test_support::test_app(&d, u64::MAX).await;
        let tried = || app.keep.lock().unwrap().share.waiting(false, true);
        app.keep.lock().unwrap().share.want(true);
        crate::store::pause_all(&app).await;
        assert!(!look_again(&app).await, "exiting: the loop ends");
        assert_eq!(tried(), None, "and nothing was tried");
        // the same bridge, not exiting: it is tried, and looked at again later
        let e = std::env::temp_dir().join(format!("mote-share-stay-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&e);
        std::fs::create_dir_all(e.join("index")).unwrap();
        let app = crate::store::test_support::test_app(&e, u64::MAX).await;
        app.keep.lock().unwrap().share.want(true);
        assert!(look_again(&app).await);
        assert_eq!(
            app.keep.lock().unwrap().share.waiting(false, true),
            Some("save")
        );
        let _ = std::fs::remove_dir_all(&d);
        let _ = std::fs::remove_dir_all(&e);
    }
}
