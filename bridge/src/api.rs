//! The whole page<->bridge surface: four token-guarded routes on loopback.
//!   POST   /{token}/t              body = magnet text | .torrent bytes   -> metadata JSON
//!   GET    /{token}/t/{hash}/{i}   file bytes (Range ok, ?dl=1 -> attachment)
//!   DELETE /{token}/t/{hash}       forget + delete data
//!   GET    /{token}/events         SSE, 1 Hz stats for every torrent

use crate::App;
use axum::{
    body::{Body, Bytes},
    extract::{Path, Query, Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    middleware::{from_fn_with_state, Next},
    response::{
        sse::{Event, KeepAlive, Sse},
        IntoResponse, Response,
    },
    routing::{delete, get, post},
    Json, Router,
};
use librqbit::{
    api::TorrentIdOrHash, dht::Id20, AddTorrent, AddTorrentOptions, AddTorrentResponse,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::SeekFrom,
    str::FromStr,
    sync::{atomic::Ordering, Arc},
    time::Duration,
};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio_stream::{wrappers::IntervalStream, StreamExt};
use tokio_util::io::ReaderStream;
use tower_http::cors::{AllowOrigin, CorsLayer};

type S = State<Arc<App>>;

pub fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

pub fn router(app: Arc<App>) -> Router {
    let a = app.clone();
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::predicate(move |o: &HeaderValue, _| {
            o.to_str().is_ok_and(|o| origin_ok(&a, o))
        }))
        .allow_methods([Method::GET, Method::POST, Method::DELETE])
        .allow_headers([header::RANGE, header::CONTENT_TYPE])
        .expose_headers([
            header::CONTENT_RANGE,
            header::CONTENT_LENGTH,
            header::ACCEPT_RANGES,
        ])
        .allow_private_network(true);
    Router::new()
        .route("/{token}/t", post(add))
        .route("/{token}/t/{hash}", delete(remove))
        .route("/{token}/t/{hash}/{idx}", get(file))
        .route("/{token}/events", get(events))
        .layer(from_fn_with_state(app.clone(), guard))
        .layer(cors) // outermost: answers preflights itself
        .with_state(app)
}

/// Host must be loopback; with --lan also a bare IPv4 literal (never a hostname, which is what DNS rebinding needs).
fn host_ok(app: &App, host: &str) -> bool {
    host_allowed(host, app.port, app.lan)
}

fn host_allowed(host: &str, port: u16, lan: bool) -> bool {
    if host == format!("127.0.0.1:{port}") || host == format!("localhost:{port}") {
        return true;
    }
    lan && host
        .strip_suffix(&format!(":{port}"))
        .is_some_and(|h| h.parse::<std::net::Ipv4Addr>().is_ok())
}

/// The page's origin: the configured site; with --lan also the same scheme/port served from an IPv4 literal.
fn origin_ok(app: &App, origin: &str) -> bool {
    origin_allowed(origin, &app.origin, app.lan, app.site_port)
}

fn origin_allowed(origin: &str, site: &str, lan: bool, site_port: Option<u16>) -> bool {
    if origin == site {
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
    h.parse::<std::net::Ipv4Addr>().is_ok() && p.parse::<u16>().ok() == site_port
}

/// Host must be our loopback address (DNS-rebinding), Origin (if any) must be the page, token in path.
async fn guard(State(app): S, req: Request, next: Next) -> Response {
    let h = req.headers();
    let host = h
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !host_ok(&app, host) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if let Some(o) = h.get(header::ORIGIN) {
        if !o.to_str().is_ok_and(|o| origin_ok(&app, o)) {
            return StatusCode::FORBIDDEN.into_response();
        }
    }
    if req.uri().path().split('/').nth(1) != Some(app.token.as_str()) {
        return StatusCode::NOT_FOUND.into_response();
    }
    app.seen.store(now(), Ordering::Relaxed);
    next.run(req).await
}

fn err(code: StatusCode, m: impl ToString) -> Response {
    (code, m.to_string()).into_response()
}
fn parse_hash(s: &str) -> Result<Id20, Response> {
    Id20::from_str(s).map_err(|_| err(StatusCode::BAD_REQUEST, "bad info-hash"))
}

async fn add(State(app): S, body: Bytes) -> Response {
    let text = std::str::from_utf8(&body).ok().map(str::trim);
    let add = match text {
        Some(t)
            if t.starts_with("magnet:")
                || t.starts_with("http://")
                || t.starts_with("https://") =>
        {
            AddTorrent::Url(t.to_string().into())
        }
        _ => AddTorrent::TorrentFileBytes(body.clone()),
    };
    let opts = AddTorrentOptions {
        only_files: Some(vec![]), // metadata only; files are selected when the page streams them
        overwrite: true,
        ..Default::default()
    };
    let res = tokio::time::timeout(
        Duration::from_secs(60),
        app.session.add_torrent(add, Some(opts)),
    )
    .await;
    let handle = match res {
        Err(_) => {
            return err(
                StatusCode::GATEWAY_TIMEOUT,
                "no metadata from peers within 60s",
            )
        }
        Ok(Err(e)) => return err(StatusCode::BAD_REQUEST, e),
        Ok(Ok(AddTorrentResponse::Added(_, h) | AddTorrentResponse::AlreadyManaged(_, h))) => h,
        Ok(Ok(_)) => return err(StatusCode::INTERNAL_SERVER_ERROR, "unexpected response"),
    };
    let hash = handle.info_hash();
    app.selected.lock().unwrap().entry(hash).or_default();
    let name = handle.name().unwrap_or_default();
    let files = handle.with_metadata(|m| {
        let list: Vec<(Vec<String>, u64)> = m
            .info
            .iter_file_details()
            .map(|d| (d.filename.to_vec(), d.len))
            .collect();
        list
    });
    let Ok(files) = files else {
        return err(StatusCode::BAD_GATEWAY, "metadata unavailable");
    };
    let multi = files.len() > 1;
    let files: Vec<Value> = files
        .into_iter()
        .map(|(parts, len)| {
            let mut p = parts;
            if multi {
                p.insert(0, name.clone());
            } // match WebTorrent: multi-file paths start with the torrent name
            json!({ "path": p.join("/"), "length": len })
        })
        .collect();
    let length: u64 = files
        .iter()
        .map(|f| f["length"].as_u64().unwrap_or(0))
        .sum();
    let announce: Vec<String> = handle
        .shared()
        .trackers
        .iter()
        .map(|u| u.to_string())
        .collect();
    Json(json!({ "infoHash": hash.as_string(), "name": name, "length": length, "announce": announce, "files": files })).into_response()
}

async fn remove(State(app): S, Path((_t, hash)): Path<(String, String)>) -> Response {
    let id = match parse_hash(&hash) {
        Ok(i) => i,
        Err(r) => return r,
    };
    app.selected.lock().unwrap().remove(&id);
    match app.session.delete(TorrentIdOrHash::Hash(id), true).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => err(StatusCode::NOT_FOUND, e),
    }
}

async fn file(
    State(app): S,
    Path((_t, hash, idx)): Path<(String, String, usize)>,
    Query(q): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    let id = match parse_hash(&hash) {
        Ok(i) => i,
        Err(r) => return r,
    };
    let Some(handle) = app.session.get(TorrentIdOrHash::Hash(id)) else {
        return err(StatusCode::NOT_FOUND, "unknown torrent");
    };
    let fname = handle.with_metadata(|m| {
        m.info
            .iter_file_details()
            .nth(idx)
            .and_then(|d| d.filename.to_vec().pop())
    });
    let Ok(Some(fname)) = fname else {
        return err(StatusCode::NOT_FOUND, "no such file");
    };

    // select this file on first use (idempotent), so only what is played gets downloaded
    let to_update = {
        let mut sel = app.selected.lock().unwrap();
        let set = sel.entry(id).or_default();
        if set.insert(idx) {
            Some(set.clone())
        } else {
            None
        }
    };
    if let Some(set) = to_update {
        if let Err(e) = app.session.update_only_files(&handle, &set).await {
            return err(StatusCode::INTERNAL_SERVER_ERROR, e);
        }
    }

    let mut stream = match handle.clone().stream(idx).await {
        Ok(s) => s,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    let len = stream.len();
    let (status, start, end) = match headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
        None => (StatusCode::OK, 0, len.saturating_sub(1)),
        Some(r) => match parse_range(r, len) {
            Some((s, e)) => (StatusCode::PARTIAL_CONTENT, s, e),
            None => {
                return (
                    StatusCode::RANGE_NOT_SATISFIABLE,
                    [(header::CONTENT_RANGE, format!("bytes */{len}"))],
                )
                    .into_response()
            }
        },
    };
    let n = if len == 0 { 0 } else { end - start + 1 };
    if start > 0 && stream.seek(SeekFrom::Start(start)).await.is_err() {
        return err(StatusCode::INTERNAL_SERVER_ERROR, "seek failed");
    }
    let mime = mime_for(&fname);
    let mut res = Response::new(Body::from_stream(ReaderStream::with_capacity(
        stream.take(n),
        64 * 1024,
    )));
    *res.status_mut() = status;
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    h.insert(header::CONTENT_LENGTH, n.into());
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if status == StatusCode::PARTIAL_CONTENT {
        h.insert(
            header::CONTENT_RANGE,
            HeaderValue::from_str(&format!("bytes {start}-{end}/{len}")).unwrap(),
        );
    }
    if q.contains_key("dl") {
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
    let ticks = IntervalStream::new(tokio::time::interval(Duration::from_secs(1))).map(move |_| {
        app.seen.store(now(), Ordering::Relaxed);
        let all = app.session.with_torrents(|it| it.map(|(_, h)| (h.info_hash().as_string(), h.stats())).collect::<Vec<_>>());
        let mut out = serde_json::Map::new();
        for (hash, s) in all {
            let (peers, down, up) = s.live.as_ref().map_or((0, 0, 0), |l| (l.snapshot.peer_stats.live, l.download_speed.as_bytes(), l.upload_speed.as_bytes()));
            out.insert(hash, json!({ "peers": peers, "down": down, "up": up, "have": s.progress_bytes, "files": s.file_progress, "err": s.error }));
        }
        Ok(Event::default().data(Value::Object(out).to_string()))
    });
    Sse::new(ticks).keep_alive(KeepAlive::default())
}

/// If no page has been in touch for 90s, drop everything so a closed tab doesn't keep us seeding/downloading.
pub async fn deadman(app: Arc<App>) {
    let mut t = tokio::time::interval(Duration::from_secs(10));
    loop {
        t.tick().await;
        if now().saturating_sub(app.seen.load(Ordering::Relaxed)) < 90 {
            continue;
        }
        let ids: Vec<_> = app
            .session
            .with_torrents(|it| it.map(|(id, _)| id).collect());
        for id in ids {
            let _ = app.session.delete(TorrentIdOrHash::Id(id), true).await;
        }
        app.selected.lock().unwrap().clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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

    #[test]
    fn origin_exact_site_always_ok() {
        let site = "https://jaminb.github.io";
        assert!(origin_allowed(site, site, false, None));
        assert!(!origin_allowed("https://evil.example", site, false, None));
        assert!(
            !origin_allowed("http://192.168.1.5:8137", site, false, Some(8137)),
            "LAN origin without --lan"
        );
    }

    #[test]
    fn origin_lan_requires_http_ipv4_and_site_port() {
        let site = "http://192.168.1.9:8137";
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

    #[test]
    fn range_rejects_garbage() {
        assert_eq!(parse_range("bytes=1000-", 1000), None, "start past end");
        assert_eq!(parse_range("bytes=50-10", 1000), None, "inverted");
        assert_eq!(parse_range("bytes=0-1", 0), None, "empty file");
        assert_eq!(parse_range("items=0-1", 1000), None);
        assert_eq!(parse_range("bytes=abc-def", 1000), None);
        assert_eq!(parse_range("bytes=", 1000), None);
    }
}
