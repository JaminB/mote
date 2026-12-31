// The routes of the networks, and the places where the rest of the bridge asks the layer. Everything here stands behind the guard of
// api.rs: only a page with the token reaches it.

use super::account::{self, Account, Kind};
use super::again::Want;
use super::facts::{AccountKind, Can, Facts};
use super::handles::Asker;
use super::id::{self, Listed};
use super::layer::{Around, Ask, May, No};
use super::send::Up;
use crate::api::{
    self, err, jerr, parse_hash, parse_mode, DeleteWhat, Own, Reader, Span, X_STATUS,
};
use crate::cache::Mode;
use crate::egress::Never;
use crate::store::{self, Fail, KeptAction};
use crate::App;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, FromRequestParts, Path, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::middleware::{from_fn_with_state, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, delete, get, post, put};
use axum::{Json, Router};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncReadExt;

pub(super) type S = State<Arc<App>>;

/// How often the names of what is gone are looked for.
const TIDY: Duration = Duration::from_secs(60);
const SMALL: usize = 4096;
/// A song in words, or a link, however they are escaped.
const WANT_BODY: usize = 16 * 1024;
const ITEMS_BODY: usize = 128 * 1024;
const ITEM_FILES: usize = 200;
const LIST_FILES: usize = 2000;
const WAIT_MOST: u64 = 10_000;
const ROWS_MOST: usize = 200;
/// Until a page asks again for a file that waits in a line. Shorter than a wish nobody reads lasts, so its place is kept.
const ASK_AGAIN: &str = "5";

/// Onto the other routes, before the guard is laid over all of them.
pub fn join(to: Router<Arc<App>>, app: &Arc<App>) -> Router<Arc<App>> {
    let to = to
        .route("/{token}/net", get(nets))
        .route("/{token}/net/drivers", get(drivers));
    let to = match app.net.count() {
        // what is searched, listed and made needs a network, whatever is asked
        0 => to.route("/{token}/net/{*rest}", any(no_network)),
        _ => work(to),
    };
    // an item that a network left is still an item
    to.route("/{token}/t/{hash}/{idx}/copy", any(no_item))
        .route("/{token}/t/{hash}/link", any(no_item))
        .route("/{token}/t/{hash}/{idx}/link", any(no_item))
        .layer(from_fn_with_state(app.clone(), of_item))
}

/// A torrent has no other copies, and no link of a network.
async fn no_item() -> Response {
    err(StatusCode::NOT_FOUND, "unknown")
}

async fn no_network() -> No {
    No(404, "no-driver", None)
}

fn work(to: Router<Arc<App>>) -> Router<Arc<App>> {
    let small = || DefaultBodyLimit::max(SMALL);
    super::shared::join(to)
        .route("/{token}/net/{id}", put(turn).layer(small()))
        .route("/{token}/net/{id}/search", post(search).layer(small()))
        .route(
            "/{token}/net/{id}/account",
            put(set_account).delete(forget_account).layer(small()),
        )
        .route("/{token}/net/{id}/account/name", post(account_name))
        .route("/{token}/net/{id}/account/show", post(show_password))
        .route("/{token}/net/{id}/signin", post(sign_in))
        .route("/{token}/net/{id}/wrote", get(wrote))
        .route(
            "/{token}/net/{id}/wrote/read",
            post(messages).layer(small()),
        )
        .route("/{token}/net/{id}/wrote/hide", post(hide).layer(small()))
        .route("/{token}/net/{id}/about", post(about).layer(small()))
        .route(
            "/{token}/net/search/{sid}",
            get(results).delete(delete_search),
        )
        .route(
            "/{token}/net/{id}/looking",
            get(looking)
                .post(look_for)
                .layer(DefaultBodyLimit::max(WANT_BODY)),
        )
        .route("/{token}/net/{id}/looking/{lid}", delete(look_no_more))
        .route(
            "/{token}/net/find",
            post(find).layer(DefaultBodyLimit::max(WANT_BODY)),
        )
        .route(
            "/{token}/net/link",
            post(link_says).layer(DefaultBodyLimit::max(WANT_BODY)),
        )
        .route(
            "/{token}/net/browse",
            post(browse).layer(DefaultBodyLimit::max(WANT_BODY)),
        )
        .route(
            "/{token}/net/items",
            post(items).layer(DefaultBodyLimit::max(ITEMS_BODY)),
        )
}

/// Ticks each second, and at once when something changed. The gate's change is one of them, so nothing waits for a timer to end.
pub async fn run(app: Arc<App>) {
    if app.net.nothing_to_do() {
        return;
    }
    let music = super::shared::Music(Arc::downgrade(&app));
    app.net.sends.open(Arc::new(music));
    let mut gate = app.gate.state();
    let mut tidied = std::time::Instant::now();
    loop {
        tokio::select! {
            _ = app.net.poked() => {}
            _ = gate.changed() => {}
            _ = tokio::time::sleep(Duration::from_secs(1)) => {}
        }
        if app.store.exiting() {
            return;
        }
        let here = |h: &str| super::shared::is_here(&app, h);
        let tidy = tidied.elapsed() >= TIDY;
        if tidy {
            tidied = std::time::Instant::now();
        }
        app.net.tend_share(tidy.then_some(&here));
        app.net.tick(&Around {
            starved: app.level.borrow().starved,
            quiet: app.stopped(),
            limit: app.store.limit(),
            watched: &|h, i| watched(&app, h, i),
            own: &|| own_places(&app),
        });
    }
}

/// This computer's own addresses and ports, which no network is dialled at.
fn own_places(app: &App) -> Never {
    Never {
        ports: crate::own_ports(app),
        ips: (crate::nearby::ifaces().into_iter().flatten())
            .map(|i| i.ip.into())
            .collect(),
    }
}

/// Does a page's lease name this file?
pub fn watched(app: &App, h: &str, i: usize) -> bool {
    let v = app.viewers.lock().unwrap().view(api::now(), h, i);
    v.watch || v.idle
}

impl IntoResponse for No {
    fn into_response(self) -> Response {
        let No(code, word, again) = self;
        let code = StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_REQUEST);
        let mut r = jerr(code, word);
        if let Some(s) = again {
            r.headers_mut().insert(header::RETRY_AFTER, s.into());
        }
        r
    }
}

pub(super) fn no(word: &'static str) -> No {
    No(400, word, None)
}

/// An object with none but these keys.
pub(super) fn body(b: &[u8], keys: &[&str]) -> Result<Map<String, Value>, No> {
    match serde_json::from_slice(b) {
        Ok(Value::Object(o)) if o.keys().all(|k| keys.contains(&k.as_str())) => Ok(o),
        Ok(Value::Object(_)) => Err(no("key")),
        _ => Err(no("body")),
    }
}

pub(super) fn text<'a>(o: &'a Map<String, Value>, key: &'static str) -> Result<&'a str, No> {
    o.get(key).and_then(Value::as_str).ok_or(no(key))
}

fn asker(o: &Map<String, Value>) -> Result<Asker, No> {
    let who = match o.get("for") {
        None => Asker::parse(None),
        Some(v) => v.as_str().and_then(|k| Asker::parse(Some(k))),
    };
    who.ok_or(no("for"))
}

// ---- the networks ----

async fn drivers(State(app): S) -> Response {
    Json(app.net.drivers()).into_response()
}

async fn nets(State(app): S, Own(own): Own) -> Response {
    Json(match own {
        true => app.net.json_here(),
        false => app.net.json(),
    })
    .into_response()
}

async fn turn(
    State(app): S,
    Own(own): Own,
    Path((_t, id)): Path<(String, String)>,
    b: Bytes,
) -> Response {
    let go = async {
        let n = app.net.slot_of(&id).ok_or(No(404, "no-driver", None))?;
        let keys = [
            "on", "seen", "share", "slots", "limit", "listen", "search", "asked",
        ];
        let o = body(&b, &keys)?;
        let is = |k: &'static str| match o.get(k) {
            None => Ok(None),
            Some(v) => v.as_bool().map(Some).ok_or(no(k)),
        };
        let f = app.net.facts(n);
        // that is not there yet: only "not" can be said
        if is("listen")? == Some(true) {
            return Err(no("listen"));
        }
        let share = is("share")?;
        if share.is_some() && !f.can(Can::Share) {
            return Err(no("share"));
        }
        // to share again is for a page on this bridge's own computer, as the sign-in that begins it
        if share == Some(true) && !own {
            return Err(No(403, "not-this-computer", None));
        }
        let num = |k: &'static str, ok: fn(u64) -> bool| match o.get(k) {
            None => Ok(None),
            Some(v) => v.as_u64().filter(|n| ok(*n)).map(Some).ok_or(no(k)),
        };
        let slots = num("slots", Up::slots_ok)?.map(|n| n as usize);
        let limit = num("limit", Up::limit_ok)?;
        let up = slots.is_some() || limit.is_some();
        if up && !f.can(Can::Share) {
            return Err(no("share"));
        }
        if app.net.is_more(n, slots, limit) && !own {
            return Err(No(403, "not-this-computer", None));
        }
        let seen = is("seen")? == Some(true);
        let on = is("on")?;
        if on == Some(true) && f.account == AccountKind::None && !seen {
            return Err(no("seen"));
        }
        let search = is("search")?;
        if search == Some(true) && !f.can(Can::Search) {
            return Err(no("search"));
        }
        let asked = is("asked")?;
        if asked == Some(false) {
            return Err(no("asked"));
        }
        if (asked.is_some() || search.is_some()) && !own {
            return Err(No(403, "not-this-computer", None));
        }
        // "off" first: whatever becomes of the rest, it holds
        if on == Some(false) {
            app.net.turn(n, false);
        }
        if let Some(search) = search {
            app.net.set_search(n, search);
        }
        if asked.is_some() {
            app.net.was_asked(n);
        }
        if let Some(share) = share {
            app.net.set_share(n, share).await?;
        }
        if up {
            app.net.set_up(n, slots, limit);
        }
        if on == Some(true) {
            app.net.turn(n, true);
        }
        Ok(app.net.json()["networks"][n].take())
    };
    match go.await {
        Ok(v) => Json(v).into_response(),
        Err(n) => n.into_response(),
    }
}

/// What only a page on this bridge's own computer may do: it sets, shows and forgets a login. -> which network
fn owners(app: &App, own: bool, id: &str) -> Result<usize, No> {
    if !own {
        return Err(No(403, "not-this-computer", None));
    }
    app.net.slot_of(id).ok_or(No(404, "no-driver", None))
}

/// `{ kind, share }`, and by kind `user` with `pass` or `make`, or nothing. -> and whether the password was made here
fn account(b: &[u8], f: &Facts) -> Result<(Account, bool), No> {
    let o = body(b, &["kind", "share", "user", "pass", "make"])?;
    let kind = Kind::parse(text(&o, "kind")?).filter(|k| k.fits(f));
    let kind = kind.ok_or(no("kind"))?;
    let share = o.get("share").and_then(Value::as_bool).ok_or(no("share"))?;
    if share && !f.can(Can::Share) {
        return Err(no("share"));
    }
    let has = |k: &str| o.contains_key(k);
    let made = match (kind, has("pass"), o.get("make")) {
        (Kind::Fresh, false, None) if !has("user") => {
            let login = None;
            let a = Account {
                kind,
                share,
                auto: false,
                login,
            };
            return Ok((a, false));
        }
        (Kind::Fresh, ..) => return Err(no("key")),
        (Kind::Kept, false, Some(Value::Bool(true))) => true,
        (_, _, Some(_)) => return Err(no("make")),
        _ => false,
    };
    let user = text(&o, "user")?;
    let login = match made {
        true => {
            let pass = account::password().ok_or(No(500, "no-random", None))?;
            account::login(f, user, &pass)
        }
        false => account::login(f, user, text(&o, "pass")?),
    };
    let login = Some(login.map_err(no)?);
    let a = Account {
        kind,
        share,
        auto: false,
        login,
    };
    Ok((a, made))
}

async fn set_account(
    State(app): S,
    Own(own): Own,
    Path((_t, id)): Path<(String, String)>,
    b: Bytes,
) -> Response {
    let chosen = owners(&app, own, &id)
        .and_then(|n| account(&b, app.net.facts(n)).map(|(a, made)| (n, a, made)));
    let (n, a, made) = match chosen {
        Ok(v) => v,
        Err(no) => return no.into_response(),
    };
    // to its end, also when the page goes away meanwhile
    let done = tokio::spawn(async move {
        let never = || own_places(&app);
        app.net.sign_in_as(n, a, made, never).await
    });
    match done.await.unwrap_or(Err(No(500, "not-saved", None))) {
        Ok(()) => connecting(),
        Err(no) => no.into_response(),
    }
}

fn connecting() -> Response {
    (StatusCode::ACCEPTED, Json(json!({ "state": "connecting" }))).into_response()
}

async fn forget_account(
    State(app): S,
    Own(own): Own,
    Path((_t, id)): Path<(String, String)>,
) -> Response {
    let n = match owners(&app, own, &id) {
        Ok(n) => n,
        Err(no) => return no.into_response(),
    };
    let done = tokio::spawn(async move { app.net.forget_account(n).await });
    match done.await.unwrap_or(Err(No(500, "not-saved", None))) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(no) => no.into_response(),
    }
}

async fn account_name(
    State(app): S,
    Own(own): Own,
    Path((_t, id)): Path<(String, String)>,
) -> Response {
    match owners(&app, own, &id).and_then(|n| app.net.propose_name(n)) {
        Ok(user) => Json(json!({ "user": user })).into_response(),
        Err(no) => no.into_response(),
    }
}

/// The only answer with a password in it.
async fn show_password(
    State(app): S,
    Own(own): Own,
    Path((_t, id)): Path<(String, String)>,
) -> Response {
    match owners(&app, own, &id).and_then(|n| app.net.show_password(n)) {
        Ok(pass) => {
            let no_store = [(header::CACHE_CONTROL, "no-store")];
            (no_store, Json(json!({ "pass": pass }))).into_response()
        }
        Err(no) => no.into_response(),
    }
}

async fn sign_in(State(app): S, Own(own): Own, Path((_t, id)): Path<(String, String)>) -> Response {
    let Some(n) = app.net.slot_of(&id) else {
        return No(404, "no-driver", None).into_response();
    };
    match app.net.sign_in_again(n, own).await {
        Ok(()) => connecting(),
        Err(no) => no.into_response(),
    }
}

// ---- what a source wrote: the owner's own screen alone ----

/// `{ "at" }`: the handle of a source, as a row of the owner's own screen has it. -> the network and it
fn whose(app: &App, own: bool, id: &str, b: &[u8]) -> Result<(usize, String), No> {
    let n = owners(app, own, id)?;
    let o = body(b, &["at"])?;
    Ok((n, text(&o, "at")?.into()))
}

/// Strangers' words are not for a browser to keep.
fn unkept(r: Result<Value, No>) -> Response {
    match r {
        Ok(v) => ([(header::CACHE_CONTROL, "no-store")], Json(v)).into_response(),
        Err(no) => no.into_response(),
    }
}

async fn wrote(State(app): S, Own(own): Own, Path((_t, id)): Path<(String, String)>) -> Response {
    unkept(owners(&app, own, &id).map(|n| app.net.wrote(n)))
}

async fn messages(
    State(app): S,
    Own(own): Own,
    Path((_t, id)): Path<(String, String)>,
    b: Bytes,
) -> Response {
    unkept(whose(&app, own, &id, &b).and_then(|(n, at)| app.net.messages(n, &at)))
}

async fn hide(
    State(app): S,
    Own(own): Own,
    Path((_t, id)): Path<(String, String)>,
    b: Bytes,
) -> Response {
    match whose(&app, own, &id, &b).and_then(|(n, at)| app.net.hide(n, &at)) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(no) => no.into_response(),
    }
}

async fn about(
    State(app): S,
    Own(own): Own,
    Path((_t, id)): Path<(String, String)>,
    b: Bytes,
) -> Response {
    let (n, at) = match whose(&app, own, &id, &b) {
        Ok(v) => v,
        Err(no) => return no.into_response(),
    };
    unkept(app.net.about(n, &at).await)
}

// ---- search and browse ----

async fn search(
    State(app): S,
    Own(own): Own,
    Path((_t, id)): Path<(String, String)>,
    b: Bytes,
) -> Response {
    let go = async {
        let n = app.net.slot_of(&id).ok_or(No(404, "no-driver", None))?;
        let o = body(&b, &["q", "kind", "for", "first"])?;
        let audio = match text(&o, "kind")? {
            "audio" => true,
            "any" => false,
            _ => return Err(no("kind")),
        };
        let (who, q) = (asker(&o)?, text(&o, "q")?);
        // The page's word that the owner pressed for this network here. A plugin has to bring typed words.
        let first = match o.get("first").map(Value::as_str) {
            None => false,
            Some(Some("typed")) if audio => true,
            Some(Some("pressed")) if audio && !o.contains_key("for") => true,
            _ => return Err(no("first")),
        };
        if first {
            app.net.may_ask(n, q)?;
            let a = app.clone();
            app.net
                .connect_first(n, own, move || own_places(&a))
                .await?;
        }
        app.net.search(n, who, q.into(), audio)
    };
    match go.await {
        Ok(sid) => Json(json!({ "search": sid })).into_response(),
        Err(n) => n.into_response(),
    }
}

async fn results(
    State(app): S,
    Path((_t, sid)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let num = |k: &'static str, or: u64| match q.get(k) {
        None => Ok(or),
        Some(v) => v.parse::<u64>().map_err(|_| no(k)),
    };
    let go = async {
        let limit = (num("limit", 100)? as usize).clamp(1, ROWS_MOST);
        let wait = Duration::from_millis(num("wait", 0)?.min(WAIT_MOST));
        app.net
            .results(&sid, num("after", 0)? as usize, limit, wait)
            .await
    };
    match go.await {
        Ok(v) => Json(v).into_response(),
        Err(n) => n.into_response(),
    }
}

async fn delete_search(State(app): S, Path((_t, sid)): Path<(String, String)>) -> StatusCode {
    app.net.close(&sid);
    StatusCode::NO_CONTENT
}

type Wish = (Option<(String, usize)>, Option<Want>);

/// `{ h, i }` for a file, with or without what song it is, or that alone.
fn wish(b: &[u8]) -> Result<Wish, No> {
    let o = body(b, &["h", "i", "want"])?;
    let of = match (o.get("h"), o.get("i")) {
        (None, None) => None,
        _ => {
            let h = Some(text(&o, "h")?).filter(|h| crate::cache::is_hex_hash(h));
            let i = o.get("i").and_then(Value::as_u64).ok_or(no("i"))?;
            Some((h.ok_or(no("h"))?.to_string(), i as usize))
        }
    };
    let want = o.get("want").map(|w| Want::parse(w).ok_or(no("want")));
    Ok((of, want.transpose()?))
}

/// What lets the bridge ask, or change a file, by itself later is pressed on its own computer.
fn here(own: bool) -> Result<(), No> {
    own.then_some(()).ok_or(No(403, "not-this-computer", None))
}

async fn find(State(app): S, Own(own): Own, b: Bytes) -> Response {
    let go = wish(&b).and_then(|(of, want)| {
        // with a file the song is noted
        here(own || of.is_none())?;
        app.net.find(of, want)
    });
    match go {
        Ok(v) => Json(v).into_response(),
        Err(n) => n.into_response(),
    }
}

async fn looking(State(app): S, Path((_t, id)): Path<(String, String)>) -> Response {
    let Some(n) = app.net.slot_of(&id) else {
        return No(404, "no-driver", None).into_response();
    };
    match app.net.may_search(n) {
        Ok(()) => Json(app.net.looking(n)).into_response(),
        Err(no) => no.into_response(),
    }
}

async fn look_for(
    State(app): S,
    Own(own): Own,
    Path((_t, id)): Path<(String, String)>,
    b: Bytes,
) -> Response {
    let go = async {
        here(own)?;
        let n = app.net.slot_of(&id).ok_or(No(404, "no-driver", None))?;
        let (of, want) = wish(&b)?;
        app.net.look_for(n, of, want, app.store.limit()).await
    };
    match go.await {
        Ok(v) => Json(v).into_response(),
        Err(n) => n.into_response(),
    }
}

async fn look_no_more(
    State(app): S,
    Own(own): Own,
    Path((_t, id, lid)): Path<(String, String, String)>,
) -> Response {
    let Some(n) = app.net.slot_of(&id) else {
        return No(404, "no-driver", None).into_response();
    };
    if let Err(n) = here(own) {
        return n.into_response();
    }
    match app.net.look_no_more(n, &lid).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(n) => n.into_response(),
    }
}

/// For the page alone: a link names a person, so no plugin has a way here.
async fn link_says(State(app): S, b: Bytes) -> Response {
    match body(&b, &["link"]).and_then(|o| app.net.link_says(text(&o, "link")?)) {
        Ok(v) => Json(v).into_response(),
        Err(n) => n.into_response(),
    }
}

/// What a link leads to. That asks its network and a person there, so only a page on this bridge's own computer may, and it says when the
/// owner pressed for that network.
async fn browse_link(app: &Arc<App>, own: bool, o: &Map<String, Value>) -> Result<Value, No> {
    for k in ["at", "network", "after", "for"] {
        if o.contains_key(k) {
            return Err(no(k));
        }
    }
    let first = match o.get("first").map(Value::as_str) {
        None => false,
        Some(Some("pressed")) => true,
        _ => return Err(no("first")),
    };
    let link = text(o, "link")?;
    here(own)?;
    let (n, ..) = app.net.link_place(link)?;
    if first {
        let a = app.clone();
        let never = move || own_places(&a);
        app.net.connect_first(n, own, never).await?;
    }
    app.net.browse_link(link).await
}

async fn browse(State(app): S, Own(own): Own, b: Bytes) -> Response {
    let go = async {
        let o = body(&b, &["at", "network", "after", "for", "link", "first"])?;
        if o.contains_key("link") {
            return browse_link(&app, own, &o).await;
        }
        if o.contains_key("first") {
            return Err(no("first"));
        }
        let at = match (o.get("at"), o.get("network")) {
            (Some(_), None) => Ok(text(&o, "at")?),
            (None, Some(_)) => {
                let n = app.net.slot_of(text(&o, "network")?);
                Err(n.ok_or(No(404, "no-driver", None))?)
            }
            _ => return Err(no("at")),
        };
        let after = o.get("after").map(|_| text(&o, "after")).transpose()?;
        app.net.browse(asker(&o)?, at, after).await
    };
    match go.await {
        Ok(v) => Json(v).into_response(),
        Err(n) => n.into_response(),
    }
}

// ---- items ----

async fn items(State(app): S, Own(own): Own, b: Bytes) -> Response {
    let go = async {
        let (ask, mode, wants) = item_ask(&b)?;
        here(own || wants.iter().all(Option::is_none))?;
        let limit = app.store.limit();
        app.net.make_with(ask, mode, limit, wants).await
    };
    match go.await {
        Ok(v) => Json(v).into_response(),
        Err(n) => n.into_response(),
    }
}

fn item_ask(b: &[u8]) -> Result<(Ask, Mode, Vec<Option<Want>>), No> {
    const OF_HANDLES: &[&str] = &[
        "folder", "files", "mode", "count", "size", "by", "for", "want",
    ];
    const OF_DOCUMENT: &[&str] = &["h", "nw", "list", "select", "mode"];
    let doc = serde_json::from_slice::<Value>(b).is_ok_and(|v| v.get("h").is_some());
    let o = body(b, if doc { OF_DOCUMENT } else { OF_HANDLES })?;
    let mode = match o.get("mode") {
        None => Mode::Warm,
        Some(m) => m.as_str().and_then(Mode::parse).ok_or(no("mode"))?,
    };
    if doc {
        return Ok((document(&o)?, mode, Vec::new()));
    }
    let folder = o.get("folder").map(|_| text(&o, "folder")).transpose()?;
    let files = match o.get("files") {
        None => Vec::new(),
        Some(v) => {
            let all = v.as_array().filter(|a| (1..=ITEM_FILES).contains(&a.len()));
            let all = all.ok_or(no("files"))?.iter();
            let all = all.map(|f| f.as_str().map(str::to_string));
            all.collect::<Option<Vec<_>>>().ok_or(no("files"))?
        }
    };
    if folder.is_some() != files.is_empty() {
        return Err(no("files"));
    }
    let wants = match o.get("want") {
        None => Vec::new(),
        Some(v) => {
            let all = v.as_array().filter(|a| a.len() == files.len());
            let one = |v: &Value| match v {
                Value::Null => Some(None),
                v => Want::parse(v).map(Some),
            };
            let all = all.and_then(|a| a.iter().map(one).collect::<Option<Vec<_>>>());
            all.ok_or(no("want"))?
        }
    };
    // a plugin's id: whose wish it is
    if (o.get("by")).is_some_and(|v| v.as_str().is_none_or(|s| s.len() > 64)) {
        return Err(no("by"));
    }
    let num = |k: &'static str| o.get(k).and_then(Value::as_u64).ok_or(no(k));
    let ask = Ask::Handles {
        who: asker(&o)?,
        folder: folder.map(str::to_string),
        files,
        count: num("count")? as usize,
        size: num("size")?,
    };
    Ok((ask, mode, wants))
}

fn document(o: &Map<String, Value>) -> Result<Ask, No> {
    let nw = o.get("nw").and_then(Value::as_object).ok_or(no("nw"))?;
    if nw.len() != 4 {
        return Err(no("nw"));
    }
    let h = text(o, "h")?;
    if !crate::cache::is_hex_hash(h) {
        return Err(no("h"));
    }
    let list = o.get("list").and_then(Value::as_array).ok_or(no("list"))?;
    if list.len() > LIST_FILES {
        return Err(no("list"));
    }
    let one = |v: &Value| {
        let a = v.as_array().filter(|a| (2..=3).contains(&a.len()))?;
        Some(Listed {
            name: a[0].as_str()?.into(),
            size: a[1].as_u64()?,
            raw: match a.get(2) {
                None => None,
                Some(r) => Some(super::item::hex_of(r.as_str()?)?),
            },
        })
    };
    let select = o.get("select").and_then(Value::as_array);
    let select = select.filter(|a| a.len() <= LIST_FILES);
    let number = |v: &Value| v.as_u64().map(|n| n as usize);
    Ok(Ask::Document {
        h: h.into(),
        net: text(nw, "n")?.into(),
        source: text(nw, "s")?.into(),
        folder: text(nw, "d")?.into(),
        k: id::bytes(text(nw, "k")?).ok_or(no("k"))?,
        list: (list.iter().map(one).collect::<Option<_>>()).ok_or(no("list"))?,
        select: select
            .and_then(|a| a.iter().map(number).collect())
            .ok_or(no("select"))?,
    })
}

// ---- the routes of torrents, for an item ----

/// `/t/{h}…` of an item is answered here, with the forms a torrent's has. Its bytes go through `api::serve`, which asks `serve` below,
/// and so do those a renderer reads.
async fn of_item(State(app): S, req: Request, next: Next) -> Response {
    let path = req.uri().path().to_string();
    let at: Vec<&str> = path.split('/').skip(2).collect();
    let h = match at.as_slice() {
        ["t", h, ..] => match parse_hash(h) {
            Ok((_, h)) if app.net.is_item(&h) => h,
            _ => return next.run(req).await,
        },
        _ => return next.run(req).await,
    };
    let (method, query) = (req.method().clone(), req.uri().query().map(str::to_string));
    let i = match at.get(2).map(|i| i.parse::<usize>()) {
        Some(Ok(i)) => Some(i),
        _ => None,
    };
    let what = at[if i.is_some() { 3 } else { 2 }..].to_vec();
    let small = async |req: Request| axum::body::to_bytes(req.into_body(), SMALL).await;
    let net = &app.net;
    let done = |r: Result<Value, No>| match r {
        Ok(Value::Null) => StatusCode::NO_CONTENT.into_response(),
        Ok(v) => Json(v).into_response(),
        Err(No(code, word, _)) => err(
            StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_REQUEST),
            word,
        ),
    };
    match (method, what.as_slice(), i) {
        (Method::PUT, ["mode"], _) => {
            let Ok(b) = small(req).await else {
                return StatusCode::PAYLOAD_TOO_LARGE.into_response();
            };
            match parse_mode(&b) {
                Ok(m) => done(net.set_mode(&h, i, m, app.store.limit())),
                Err(r) => r,
            }
        }
        (Method::POST, ["pause" | "resume"], _) => {
            if small(req).await.map_or(true, |b| !b.is_empty()) {
                return err(StatusCode::BAD_REQUEST, "no body");
            }
            let r = net.hold(&h, i, what == ["pause"]);
            done(r.map(|_| store::refresh_downloads(&app)))
        }
        (Method::PUT, ["copy"], Some(i)) => {
            let (mut parts, b) = req.into_parts();
            let own = Own::from_request_parts(&mut parts, &app).await;
            if let Err(n) = here(own.is_ok_and(|o| o.0)) {
                return n.into_response();
            }
            let req = Request::from_parts(parts, b);
            let Ok(b) = small(req).await else {
                return StatusCode::PAYLOAD_TOO_LARGE.into_response();
            };
            let use_it =
                |o: Map<String, Value>| net.use_copy(&h, i, text(&o, "file")?, app.store.limit());
            match body(&b, &["file"]).and_then(use_it) {
                Ok(v) => Json(v).into_response(),
                Err(n) => n.into_response(),
            }
        }
        (Method::GET, ["link"], i) => match net.link_of(&h, i) {
            Ok(v) => Json(v).into_response(),
            Err(n) => n.into_response(),
        },
        (Method::GET, ["copy"], Some(i)) => done(net.copy_of(&h, i)),
        (Method::GET, ["have"], Some(i)) => done(net.have(&h, i)),
        (Method::DELETE, ["kept"], Some(i)) => done(net.delete_kept(&h, i).map(|_| Value::Null)),
        (Method::DELETE, [], None) => {
            let q = Query::<HashMap<String, String>>::try_from_uri(
                &format!("/?{}", query.unwrap_or_default())
                    .parse()
                    .unwrap_or_default(),
            );
            let r = match q.map(|q| api::delete_what(&q.0)) {
                Ok(Ok(DeleteWhat::CacheOnly)) => net.drop_cache(&h),
                Ok(Ok(DeleteWhat::Forget(k))) => net.forget(&h, k.map(|k| k == KeptAction::Delete)),
                Ok(Err(m)) => return err(StatusCode::BAD_REQUEST, m),
                Err(_) => return err(StatusCode::BAD_REQUEST, "bad query"),
            };
            done(r.map(|_| Value::Null))
        }
        _ => next.run(req).await,
    }
}

/// Not here yet, and when to ask again.
fn waits(word: &'static str, why: String, again: Option<&'static str>) -> Response {
    let mut r = err(StatusCode::SERVICE_UNAVAILABLE, why);
    let h = r.headers_mut();
    h.insert(
        HeaderName::from_static(X_STATUS),
        HeaderValue::from_static(word),
    );
    if let Some(s) = again {
        h.insert(header::RETRY_AFTER, HeaderValue::from_static(s));
    }
    r
}

/// The answer to a read of what cannot come now.
fn not_now(may: May) -> Option<Response> {
    Some(match may {
        May::Read => return None,
        May::Not(word) => {
            // the others wait for the owner, not for a moment
            let again = (word == "connecting").then_some(ASK_AGAIN);
            waits(word, word.into(), again)
        }
        May::Queued(place) => {
            let why = place.map_or("in line".into(), |p| format!("in line, place {p}"));
            waits("queued", why, Some(ASK_AGAIN))
        }
        May::Failed(why) => api::errored(why, None),
    })
}

/// The bytes of a file, as `api::serve` gives a torrent's.
pub async fn serve(
    app: Arc<App>,
    h: String,
    i: usize,
    headers: &HeaderMap,
    dl: bool,
    how: Reader,
) -> Response {
    let Some((name, len, whole)) = app.net.file(&h, i) else {
        return err(StatusCode::NOT_FOUND, "no such file");
    };
    let tag = app.net.tag(&h, i).unwrap_or_default();
    // it began to read another copy: the whole of this one, not a part to put behind those bytes
    let other = |v: &HeaderValue| v.as_bytes() != tag.as_bytes();
    let whole_of = HeaderMap::new();
    let of = match headers.get(header::IF_RANGE).is_some_and(other) {
        true => &whole_of,
        false => headers,
    };
    let span = match Span::of(of, len) {
        Ok(s) => s,
        Err(r) => return r,
    };
    let peek = how == Reader::Peek;
    let slot = match crate::streams::admit(whole, peek, &app.stream_slots, &app.peek_slots) {
        Ok(s) => s,
        Err(why) => return api::busy(&why),
    };
    match app.net.can_read(&h, i, span.start) {
        // a play tries again, as one of a torrent does
        May::Failed(_) if !peek => {}
        may => {
            if matches!(may, May::Queued(_)) && !peek {
                // the wish goes on, and its place in the line with it
                drop(app.net.read(&h, i, span.start, false));
            }
            if let Some(r) = not_now(may) {
                return r;
            }
        }
    }
    // a look inside reads what is here while anything else goes first
    if peek && !app.net.is_here(&h, i, span.start) {
        if app.net.held(&h, i) {
            return Fail::Conflict("paused".into()).into_response();
        }
        if let Some(why) = store::blocked(&app) {
            return Fail::Busy(why.into()).into_response();
        }
    }
    let reader = match app.net.read(&h, i, span.start, !peek) {
        Ok(r) => r,
        Err(No(_, word, _)) => return err(StatusCode::NOT_FOUND, word),
    };
    if let Some(r) = not_now(app.net.answer(&h, i, span.start).await) {
        return r;
    }
    if reader.is_old(len) || app.net.tag(&h, i).unwrap_or_default() != tag {
        return waits("changed", "another copy".into(), Some(ASK_AGAIN));
    }
    let reader = reader.take(span.bytes());
    let renderer = how == Reader::Renderer;
    let tv = (renderer && !whole).then(|| app.tv_waits.clone());
    let (a, h2) = (app.clone(), h);
    let watched = move || watched(&a, &h2, i);
    let bytes = crate::streams::Waits::new(reader, tv);
    let bytes = crate::streams::Guarded::new(bytes, slot, crate::streams::STALL, watched);
    let mut r = api::deliver(&app, bytes, &name, &span, dl, renderer, None);
    if let Ok(tag) = HeaderValue::from_str(&tag) {
        r.headers_mut().insert(header::ETAG, tag);
    }
    r
}

// ---- asked by the rest of the bridge ----

/// Instead of adding a torrent of this id: the item it is, or a refusal, when only the library says that it is one. No tracker is asked.
pub fn instead(app: &App, h: &str) -> Option<Result<Value, Fail>> {
    if let Some(v) = app.net.item_json(h) {
        return Some(Ok(v));
    }
    let in_library = store::not_a_torrent(app, h);
    in_library.then(|| Err(Fail::Conflict("net-item".into())))
}

/// `{"except":"watched"}`, for the items: what it did goes into the answer's two numbers.
pub fn stop_unwatched(app: &App) -> impl FnOnce(&mut Value) {
    let (paused, later) = app.net.hold_unwatched(&|h, i| watched(app, h, i));
    move |v| {
        for (k, n) in [("paused", paused), ("pausedLater", later)] {
            v[k] = (v[k].as_u64().unwrap_or(0) + n).into();
        }
    }
}

/// "Fetching now" with the items in it.
pub fn with_rows(app: &App, mut v: Value) -> Value {
    let (rows, down, held) = app.net.downloads();
    v["held"] = (v["held"].as_u64().unwrap_or(0) + held).into();
    v["down"] = (v["down"].as_u64().unwrap_or(0) + down).into();
    if let Some(items) = v["items"].as_array_mut() {
        items.extend(rows);
    }
    (v["moved"], v["arrived"]) = app.net.told();
    v
}
