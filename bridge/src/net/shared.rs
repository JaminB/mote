// The routes of sharing, and where the layer learns what music is here. Nothing here sends anything to a network.

use super::api::{body, no, text, S};
use super::facts::{music, Can};
use super::layer::No;
use super::share::{From, Holding, Its, List, Own as Called, Saved};
use crate::api::Own;
use crate::cache::TorrentEntry;
use crate::App;
use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use librqbit::dht::Id20;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::str::FromStr;
use std::sync::Arc;

const NAMES_BODY: usize = 256 * 1024;
const SMALL: usize = 4096;
/// The numbers of 2,000 files.
const FILES_BODY: usize = 16 * 1024;
const PAGE: usize = 500;

pub fn join(to: Router<Arc<App>>) -> Router<Arc<App>> {
    let small = || DefaultBodyLimit::max(SMALL);
    let names = DefaultBodyLimit::max(NAMES_BODY);
    let files = DefaultBodyLimit::max(FILES_BODY);
    to.route("/{token}/net/{id}/shared", get(shared))
        .route("/{token}/net/{id}/shared/summary", get(summary))
        .route("/{token}/net/shared/names", put(set_names).layer(names))
        .route("/{token}/net/shared/artist", put(artist).layer(small()))
        .route("/{token}/net/shared/looked", post(looked).layer(small()))
        .route("/{token}/net/shared/vouch", post(vouch).layer(files))
        .route("/{token}/net/shared/gone", post(gone).layer(small()))
        .route("/{token}/net/shared/{h}", put(item).layer(small()))
        .route("/{token}/net/shared/{h}/{i}", put(file).layer(small()))
}

/// Is this file here because another Mote asked for it, and has the owner neither played nor kept it since? By the index, and beside it
/// by the book of requests: one that is there and could not be read says yes.
fn asked(app: &App, e: &TorrentEntry, id: &Id20, i: u32) -> bool {
    crate::store::shared::asked(e, i)
        || match &app.wants {
            Some(w) => w.read(|w| w.marked(id, Some(i))),
            None => {
                let book = app.store.dirs.data.join("wants.json");
                !matches!(book.symlink_metadata(), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
            }
        }
}

/// `look`: find out which files are whole. Only for one that may be shared at all.
fn torrent(app: &App, h: &str, e: &TorrentEntry, look: bool) -> Option<Holding> {
    let id = Id20::from_str(h).ok()?;
    if !e.files.iter().any(|f| music(&f.path)) {
        return None;
    }
    let private = crate::store::shared::private(app, id);
    let tracker = e.own_tracker();
    let mut at = match look && !private && !tracker {
        true => crate::store::shared::whole_files(&app.store, id, |id| {
            crate::store::session_bits(&app.session, id)
        }),
        false => Vec::new(),
    };
    at.resize(e.files.len(), None);
    let one = |(i, (f, at)): (usize, (&crate::cache::FileEntry, _))| {
        let name = f.path.rsplit('/').next().unwrap_or("");
        Its {
            name: name.into(),
            called: name.into(),
            now: None,
            length: f.length,
            at,
            asked: asked(app, e, &id, i as u32),
            untold: crate::store::shared::untold(e, i as u32),
        }
    };
    Some(Holding {
        h: h.into(),
        from: From::Torrent,
        private,
        tracker,
        files: e.files.iter().zip(at).enumerate().map(one).collect(),
    })
}

pub fn is_here(app: &App, h: &str) -> bool {
    app.store.has(h) || app.net.is_item(h)
}

fn holding(app: &App, h: &str) -> Option<Holding> {
    let own = app.net.holding(h);
    own.or_else(|| torrent(app, h, &app.store.entry(h)?, false))
}

/// What others would see now. `anew`: also when one was made a moment ago.
async fn list(app: &Arc<App>, anew: bool) -> Arc<List> {
    let share = &app.net.share;
    let _one = share.making.lock().await;
    if let Some(l) = share.recent().filter(|_| !anew) {
        return l;
    }
    let me = app.clone();
    let made = tokio::task::spawn_blocking(move || {
        let named = me.net.share.named();
        let mut all = me.net.holdings();
        for (h, e) in me.store.entries() {
            all.extend(torrent(&me, &h, &e, named.contains(&h)));
        }
        me.net.share.list(all)
    });
    made.await.unwrap_or_default()
}

/// A network that shares music.
fn shares(app: &App, id: &str) -> Result<usize, No> {
    let n = app.net.slot_of(id).ok_or(No(404, "no-driver", None))?;
    match app.net.facts(n).can(Can::Share) {
        true => Ok(n),
        false => Err(no("share")),
    }
}

async fn shared(
    State(app): S,
    Path((_t, id)): Path<(String, String)>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let limit = q.get("limit").map_or(Ok(PAGE), |l| l.parse::<usize>());
    let go = async {
        shares(&app, &id)?;
        let limit = limit.map_err(|_| no("limit"))?.clamp(1, PAGE);
        let l = list(&app, false).await;
        let after = q.get("after").map(String::as_str);
        l.page(after, limit).ok_or(no("after"))
    };
    answer(go.await)
}

async fn summary(State(app): S, Path((_t, id)): Path<(String, String)>) -> Response {
    let go = async {
        shares(&app, &id)?;
        Ok(app.net.share.summary(&*list(&app, false).await))
    };
    answer(go.await)
}

fn answer(r: Result<Value, No>) -> Response {
    match r {
        Ok(v) => Json(v).into_response(),
        Err(no) => no.into_response(),
    }
}

/// The words of `Sharing` as this route answers them.
fn refused(word: &'static str) -> No {
    let code = match word {
        "not-saved" | "no-random" => 500,
        "artist" | "h" | "i" => 400,
        _ => 409,
    };
    No(code, word, None)
}

async fn set_names(State(app): S, b: Bytes) -> Response {
    let go = tokio::task::spawn_blocking(move || {
        let Ok(Value::Object(o)) = serde_json::from_slice(&b) else {
            return Err(no("body"));
        };
        let all = super::share::parse_names(&o).map_err(no)?;
        let may = |h: &str| {
            if let Some(t) = app.net.holding(h) {
                let own = app.net.named_there(h);
                return Some((t, Called::of(own.iter().map(String::as_str))));
            }
            let e = app.store.entry(h)?;
            let t = torrent(&app, h, &e, false).filter(|t| !t.private)?;
            let files = e.files.iter().map(|f| &f.path[..]);
            Some((t, Called::of([&e.name[..]].into_iter().chain(files))))
        };
        let here = |h: &str| is_here(&app, h);
        let (taken, saved) = app.net.share.name(all, may, here).map_err(refused)?;
        app.net.look_again();
        Ok(json!({ "taken": taken, "saved": saved }))
    });
    answer(go.await.unwrap_or(Err(refused("not-saved"))))
}

/// To share more than before is for a page on this bridge's own computer, as the sign-in is. Less, for every page.
fn may(own: bool, share: bool) -> Result<bool, No> {
    match own || !share {
        true => Ok(share),
        false => Err(No(403, "not-this-computer", None)),
    }
}

async fn change(
    app: Arc<App>,
    with: impl FnOnce(&App) -> Result<Saved, No> + Send + 'static,
) -> Response {
    let go = tokio::task::spawn_blocking(move || {
        let saved = with(&app)?.map_err(refused)?;
        app.net.look_again();
        Ok(json!({ "saved": saved }))
    });
    answer(go.await.unwrap_or(Err(refused("not-saved"))))
}

fn said(b: &[u8], own: bool) -> Result<bool, No> {
    let o = body(b, &["share"])?;
    may(
        own,
        o.get("share").and_then(Value::as_bool).ok_or(no("share"))?,
    )
}

async fn leave(app: Arc<App>, own: bool, h: String, i: Option<String>, b: Bytes) -> Response {
    change(app, move |app| {
        let share = said(&b, own)?;
        if !crate::cache::is_hex_hash(&h) {
            return Err(no("h"));
        }
        let i = i
            .map(|i| i.parse::<u32>().map_err(|_| no("i")))
            .transpose()?;
        let unknown = No(404, "unknown", None);
        let Some(t) = holding(app, &h) else {
            // of what is gone an entry can still be taken back
            return match share && !is_here(app, &h) {
                true => app.net.share.back(&h, i).ok_or(unknown),
                false => Err(unknown),
            };
        };
        if i.is_some_and(|i| i as usize >= t.files.len()) {
            return Err(No(404, "unknown", None));
        }
        let saved = app.net.share.set(&t, i, share);
        // bound to another copy meanwhile: that place too
        let now = |t: &Holding| t.files.iter().map(|f| f.now.clone()).collect::<Vec<_>>();
        match holding(app, &h).filter(|x| now(x) != now(&t)) {
            Some(t) => Ok(app.net.share.set(&t, i, share)),
            None => Ok(saved),
        }
    })
    .await
}

async fn item(
    State(app): S,
    Own(own): Own,
    Path((_t, h)): Path<(String, String)>,
    b: Bytes,
) -> Response {
    leave(app, own, h, None, b).await
}

async fn file(
    State(app): S,
    Own(own): Own,
    Path((_t, h, i)): Path<(String, String, String)>,
    b: Bytes,
) -> Response {
    leave(app, own, h, Some(i), b).await
}

/// `took`: how many songs this press left out, but for those that were left out already. It is counted afterwards: a list of many songs
/// takes a while, and by then they are left out, also when the page is gone.
async fn artist(State(app): S, Own(own): Own, b: Bytes) -> Response {
    let go = async {
        let o = body(&b, &["artist", "share"])?;
        let share = o.get("share").and_then(Value::as_bool).ok_or(no("share"))?;
        let (artist, share) = (text(&o, "artist")?.to_string(), may(own, share)?);
        let (me, a) = (app.clone(), artist.clone());
        let set = tokio::task::spawn_blocking(move || {
            let saved = me.net.share.set_artist(&a, share);
            me.net.look_again();
            saved
        });
        let (saved, new) = set.await.unwrap_or(Err("not-saved")).map_err(refused)?;
        if share {
            return Ok(json!({ "saved": saved }));
        }
        let took = match new {
            true => list(&app, true).await.left_by(&artist),
            false => 0,
        };
        Ok(json!({ "saved": saved, "took": took }))
    };
    answer(go.await)
}

/// The owner vouches for the songs that are `untold` now, of one item, of it only `files`, or of all: `all` is what the summary said, and with anything new it
/// is another. Nothing else of the item is vouched for, whatever comes of it later.
async fn vouch(State(app): S, Own(own): Own, b: Bytes) -> Response {
    let go = async {
        may(own, true)?;
        let o = body(&b, &["h", "all", "files"])?;
        let one = o.contains_key("h");
        if one == o.contains_key("all") {
            return Err(no("h"));
        }
        let some = match o.get("files") {
            None => None,
            Some(f) => {
                let f: Option<Vec<u32>> = serde_json::from_value(f.clone()).ok();
                let f = f.filter(|f| one && !f.is_empty());
                Some(f.ok_or(no("files"))?)
            }
        };
        let l = list(&app, true).await;
        let (items, all) = l.untold();
        let mut gone = false;
        let of: Vec<(String, Vec<u32>)> = match one {
            true => {
                let h = text(&o, "h")?;
                let mut songs = items.get(h).cloned().unwrap_or_default();
                if let Some(some) = some {
                    gone = !some.iter().all(|i| songs.contains(i));
                    songs.retain(|i| !gone && some.contains(i));
                }
                vec![(h.to_string(), songs)]
            }
            false if text(&o, "all")? != all => return Err(No(409, "changed", None)),
            false => items.clone().into_iter().collect(),
        };
        let done = tokio::task::spawn_blocking(move || {
            let (mut n, mut songs) = (0, 0);
            for (h, files) in &of {
                match vouch_for(&app, h, files) {
                    Ok(new) => (n, songs) = (n + usize::from(new > 0), songs + new),
                    Err(no) if one => return Err(no),
                    // it became one that nobody can vouch for
                    Err(_) => {}
                }
            }
            // one of these is not `untold` any more, and nothing was changed
            if gone {
                return Err(No(409, "changed", None));
            }
            app.net.share.changed();
            app.net.look_again();
            Ok(json!({ "items": n, "songs": songs }))
        });
        done.await.unwrap_or(Err(refused("not-saved")))
    };
    answer(go.await)
}

fn vouch_for(app: &App, h: &str, files: &[u32]) -> Result<usize, No> {
    let unknown = || No(404, "unknown", None);
    if !crate::cache::is_hex_hash(h) {
        return Err(no("h"));
    }
    let id = Id20::from_str(h).map_err(|_| no("h"))?;
    let e = app.store.entry(h).ok_or_else(unknown)?;
    let songs = || (0..).zip(&e.files).filter(|(_, f)| music(&f.path));
    // while the book of requests cannot be read, that is all of them
    if songs().next().is_some() && songs().all(|(i, _)| asked(app, &e, &id, i)) {
        return Err(No(409, "asked", None));
    }
    crate::store::shared::vouch(app, id, files).map_err(|word| match word {
        "unknown" => unknown(),
        _ => No(409, word, None),
    })
}

/// Takes everything off the list of what was left out that is not here any more.
async fn gone(State(app): S, Own(own): Own) -> Response {
    if let Err(no) = may(own, true) {
        return no.into_response();
    }
    let go = tokio::task::spawn_blocking(move || {
        let r = app
            .net
            .share
            .drop_gone(|h| is_here(&app, h), &app.net.holdings());
        app.net.look_again();
        let (dropped, saved) = r.map_err(refused)?;
        Ok(json!({ "dropped": dropped, "saved": saved }))
    });
    answer(go.await.unwrap_or(Err(refused("not-saved"))))
}

async fn looked(State(app): S, Own(own): Own) -> Response {
    if let Err(no) = may(own, true) {
        return no.into_response();
    }
    let go = tokio::task::spawn_blocking(move || {
        let r = app.net.share.looked();
        app.net.look_again();
        r
    });
    match go.await.unwrap_or(Err("not-saved")) {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(word) => refused(word).into_response(),
    }
}
