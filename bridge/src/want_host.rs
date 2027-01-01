//! The asked side of "download on another Mote" (#280): the door that a pair's sealed request comes through
//! (`POST /pair/{pid}/want`), and the one place that keeps the book (`wants::Wants`) and its file. What the book says is
//! carried out by `store/asked.rs`; nothing here opens a connection or touches a torrent.
//!
//! Locks: `nearby`, then the book, then the index. What asks for something new is saved before it counts (`change`);
//! what already happened, or must hold in any case (a permission taken away), counts at once and is saved then (`must`).

use crate::{
    nearby::{hex, SEAL_EXTRA},
    relay::Window64,
    store::Store,
    wants::{parse_op, Door as At, Op, Request, Rid, Taken, Wants, BODY_MAX},
    App,
};
use axum::{
    body::Body,
    http::{header, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
};
use librqbit::dht::Id20;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    net::{IpAddr, SocketAddr},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::{Notify, OwnedSemaphorePermit, Semaphore};

pub const WANT: &str = "/pair/{pid}/want";
/// Requests being answered, of all pairs and of one.
pub const IN_FLIGHT: usize = 4;
pub const PER_PAIR: usize = 2;
/// One look per pair in so long.
pub const LOOK_EVERY_MS: u64 = 1000;
/// How long a request may take to arrive.
const BODY_WITHIN: Duration = Duration::from_secs(5);
/// What came of itself (an end, a question nobody answered) is written after so long at the earliest, a large book more
/// rarely: this much of it a second.
const SAVE_EVERY: Duration = Duration::from_secs(5);
const SAVE_RATE: u64 = 50_000;

/// Why nothing can be asked of this bridge.
pub fn cannot(android: bool, book: bool) -> Option<&'static str> {
    match (android, book) {
        (true, _) => Some("android"),
        (_, false) => Some("no-data-dir"),
        _ => None,
    }
}

struct Kept {
    wants: Wants,
    /// `Wants::outline` of what the file holds; `None`: not known.
    saved: Option<u64>,
    at: Option<Instant>,
    took: u64,
    said: bool,
}

#[derive(Default)]
struct Door {
    windows: HashMap<String, Window64>,
    pairs: HashMap<String, Arc<Semaphore>>,
    looked: HashMap<String, u64>,
}

/// Is this the path of a sealed request of a pair, here or to keep in step (`instep_run.rs`)? Both have one form and one
/// check (`request_ok`).
pub fn is_want(path: &str) -> bool {
    let mut s = path.strip_prefix("/pair/").unwrap_or("").split('/');
    s.next().is_some_and(|p| !p.is_empty())
        && matches!(s.next(), Some("want" | "sync"))
        && s.next().is_none()
}

/// What `share_guard` checks of one: `POST` only, sealed bytes, then what a pair's list asks (`Host`, peer, no
/// `Origin`, the id's shape).
pub fn request_ok(
    method: &Method,
    path: &str,
    host: (&str, u16),
    peer: SocketAddr,
    origin: Option<&[u8]>,
    kind: Option<&[u8]>,
) -> Result<(), StatusCode> {
    if method != Method::POST {
        return Err(StatusCode::METHOD_NOT_ALLOWED);
    }
    let pid = path.split('/').nth(2).unwrap_or("");
    crate::share::pair_request_ok(&Method::GET, host, peer, origin, pid)?;
    match kind {
        Some(b"application/octet-stream") => Ok(()),
        _ => Err(StatusCode::UNSUPPORTED_MEDIA_TYPE),
    }
}

/// Places of one request.
pub type Places = (OwnedSemaphorePermit, OwnedSemaphorePermit);

#[derive(Debug, PartialEq, Eq)]
pub enum Shut {
    /// Another run's epoch, or a counter that was taken.
    Epoch,
    Slow,
}

/// What was cleared for one request: never more in all than it needs and one torrent.
#[derive(Clone, Copy, Debug, Default)]
pub struct Spent {
    need: u64,
    sum: u64,
    most: u64,
}

impl Spent {
    /// May these go too, of so many bytes each? `need`: what is still to come.
    pub fn allows(&mut self, goes: &[u64], need: u64) -> bool {
        let sum = goes.iter().fold(0u64, |s, b| s.saturating_add(*b));
        if self.sum == 0 {
            // the first choice is no larger than needed: without its last it was too little
            self.need = need.max(sum - goes.last().unwrap_or(&0));
        }
        let most = goes.iter().fold(self.most, |m, b| m.max(*b));
        self.sum.saturating_add(sum) <= self.need.saturating_add(most)
    }

    pub fn went(&mut self, bytes: u64) {
        self.sum = self.sum.saturating_add(bytes);
        self.most = self.most.max(bytes);
    }
}

/// What was cleared for the disk since it said `free`, whatever request it was for. Until the disk has answered nothing
/// more goes, so that one that does not get freer (snapshots, another program that fills it) costs one round.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Round {
    free: u64,
    pub bytes: u64,
    /// One reading showed too little. Some file systems free what is deleted a little later.
    again: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Freed {
    Yes,
    AskAgain(Round),
    No,
}

impl Round {
    pub fn new(free: u64) -> Round {
        Round {
            free,
            bytes: 0,
            again: false,
        }
    }

    /// `free`: by a reading from after it. At least half of what went must show.
    pub fn freed(self, free: u64) -> Freed {
        if free.saturating_sub(self.free) >= self.bytes.div_ceil(2) {
            return Freed::Yes;
        }
        match self.again {
            true => Freed::No,
            false => Freed::AskAgain(Round {
                again: true,
                ..self
            }),
        }
    }
}

pub struct Host {
    dir: PathBuf,
    book: Mutex<Kept>,
    door: Mutex<Door>,
    all: Arc<Semaphore>,
    epoch: [u8; 8],
    /// Lines whose file details are being looked for.
    looking: Mutex<HashSet<Rid>>,
    /// The runner has something to do before its next turn.
    pub wake: Notify,
    /// When something was last cleared because the disk ran full.
    pub cleared: Mutex<Option<Instant>>,
    /// Per line that has not begun yet.
    pub spent: Mutex<HashMap<Rid, Spent>>,
    /// Cleared, and the disk has not answered yet.
    pub round: Mutex<Option<Round>>,
}

impl Host {
    pub fn load(dir: &Path, now: u64) -> Option<Host> {
        Wants::load(dir, now).map(|w| Host::with(dir, w))
    }

    fn with(dir: &Path, wants: Wants) -> Host {
        Host {
            dir: dir.to_path_buf(),
            book: Mutex::new(Kept {
                wants,
                saved: None,
                at: None,
                took: 0,
                said: false,
            }),
            door: Mutex::default(),
            all: Arc::new(Semaphore::new(IN_FLIGHT)),
            epoch: rand::random(),
            looking: Mutex::default(),
            wake: Notify::new(),
            cleared: Mutex::default(),
            spent: Mutex::default(),
            round: Mutex::default(),
        }
    }

    pub fn read<R>(&self, f: impl FnOnce(&Wants) -> R) -> R {
        f(&self.book.lock().unwrap().wants)
    }

    /// Saved first, and only then so: a save that fails changes nothing. What `f` refuses (`Err`) changes nothing
    /// either.
    pub fn change<T, E>(
        &self,
        store: &Store,
        f: impl FnOnce(&mut Wants) -> Result<T, E>,
    ) -> std::io::Result<Result<T, E>> {
        let mut k = self.book.lock().unwrap();
        let mut next = k.wants.clone();
        let done = f(&mut next);
        if done.is_ok() {
            self.write(&mut k, &mut next, store)?;
            k.wants = next;
        }
        Ok(done)
    }

    /// So at once, and saved. A save that fails is tried again by the runner (`save_due`).
    pub fn must<R>(&self, store: &Store, f: impl FnOnce(&mut Wants) -> R) -> R {
        let mut k = self.book.lock().unwrap();
        let done = f(&mut k.wants);
        self.write_mine(&mut k, store);
        done
    }

    /// What passes by itself; `save_due` writes it.
    pub fn pass<R>(&self, f: impl FnOnce(&mut Wants) -> R) -> R {
        f(&mut self.book.lock().unwrap().wants)
    }

    /// Is all of it in the file?
    pub fn save(&self, store: &Store) -> bool {
        self.write_mine(&mut self.book.lock().unwrap(), store)
    }

    /// `save`, but a large book not at every turn.
    pub fn save_due(&self, store: &Store) {
        let mut k = self.book.lock().unwrap();
        let every = SAVE_EVERY + Duration::from_secs(k.took / SAVE_RATE);
        if k.at.is_none_or(|at| at.elapsed() >= every) {
            self.write_mine(&mut k, store);
        }
    }

    fn write_mine(&self, k: &mut Kept, store: &Store) -> bool {
        let mut w = std::mem::take(&mut k.wants);
        let done = self.write(k, &mut w, store);
        k.wants = w;
        let failed = done.is_err();
        if let (Err(e), false) = (&done, k.said) {
            elogln!("asked downloads: the book is not saved ({:?})", e.kind());
        }
        k.said = failed;
        !failed
    }

    fn write(&self, k: &mut Kept, w: &mut Wants, store: &Store) -> std::io::Result<()> {
        let used: HashMap<Id20, u64> = {
            let idx = store.index.lock().unwrap();
            let of = |h: [u8; 20]| {
                let h = Id20::new(h);
                Some((h, idx.torrents.get(&h.as_string())?.last_used))
            };
            w.hashes().into_iter().filter_map(of).collect()
        };
        let used = |h: &Id20| used.get(h).copied();
        let now = w.outline();
        if k.saved == Some(now) && !w.stale(used) {
            return Ok(());
        }
        k.at = Some(Instant::now());
        k.took = w.save(&self.dir, used)?;
        k.saved = Some(now);
        Ok(())
    }

    /// A request whose MAC passed: its counter once under this run's epoch, then a place.
    pub fn admit(&self, r: &Request) -> Result<Places, Shut> {
        let mut d = self.door.lock().unwrap();
        let pid = r.pid.as_str().to_string();
        let new = || Window64::new(self.epoch);
        let w = d.windows.entry(pid.clone()).or_insert_with(new);
        if !w.admit(&r.epoch, r.counter) {
            return Err(Shut::Epoch);
        }
        let new = || Arc::new(Semaphore::new(PER_PAIR));
        let mine = d.pairs.entry(pid).or_insert_with(new).clone();
        let mine = mine.try_acquire_owned().map_err(|_| Shut::Slow)?;
        let one = self.all.clone().try_acquire_owned();
        Ok((mine, one.map_err(|_| Shut::Slow)?))
    }

    fn may_look(&self, pid: &str, now: u64) -> bool {
        let mut d = self.door.lock().unwrap();
        let due = d.looked.get(pid).is_none_or(|at| now >= at + LOOK_EVERY_MS);
        if due {
            d.looked.insert(pid.to_string(), now);
        }
        due
    }

    /// This run's epoch and the first counter `pid` may use.
    fn next(&self, pid: &str) -> Value {
        let d = self.door.lock().unwrap();
        let next = d.windows.get(pid).map_or(0, Window64::next);
        json!({ "epoch": hex(&self.epoch), "next": next })
    }

    /// Is this one to be looked for now? Not while it is already.
    pub fn look_begins(self: &Arc<Host>, rid: Rid) -> Option<Looking> {
        let new = self.looking.lock().unwrap().insert(rid);
        new.then(|| Looking(self.clone(), rid))
    }
}

/// One search for file details, until it is dropped.
pub struct Looking(Arc<Host>, Rid);

impl Drop for Looking {
    fn drop(&mut self) {
        self.0.looking.lock().unwrap().remove(&self.1);
    }
}

/// A pair's list says that it may ask (`"fetch": 1`, outside the etag, as `relay_host::mark_list`).
pub fn mark_list(v: &mut Value, asks: bool) {
    if asks {
        v["fetch"] = 1.into();
    }
}

fn empty(code: StatusCode) -> Response {
    code.into_response()
}

/// One request of a pair, after `share_guard`. Every refusal before its MAC is the same empty 404, and nothing of the
/// body is opened before it.
pub async fn answer(
    app: Arc<App>,
    from: IpAddr,
    pid: String,
    query: Option<String>,
    body: Body,
) -> Response {
    let nothing = || empty(StatusCode::NOT_FOUND);
    let (Some(host), Some(cell)) = (&app.wants, &app.nearby) else {
        return nothing();
    };
    let read = axum::body::to_bytes(body, BODY_MAX + SEAL_EXTRA);
    let Ok(Ok(sealed)) = tokio::time::timeout(BODY_WITHIN, read).await else {
        return nothing();
    };
    let Some((r, mac)) = Request::parse(At::Want, &pid, query.as_deref(), &sealed) else {
        return nothing();
    };
    let Ok(secret) = cell.lock().unwrap().check_want(&r, &mac) else {
        return nothing();
    };
    let say = |code: StatusCode, v: &Value| match r.seal_answer(&secret, code.as_u16(), v) {
        Some(b) => {
            let kind = HeaderValue::from_static("application/octet-stream");
            (code, [(header::CONTENT_TYPE, kind)], b).into_response()
        }
        None => empty(StatusCode::INTERNAL_SERVER_ERROR),
    };
    let places = match host.admit(&r) {
        Ok(p) => p,
        Err(Shut::Epoch) => return say(StatusCode::CONFLICT, &host.next(&pid)),
        Err(Shut::Slow) => return empty(StatusCode::TOO_MANY_REQUESTS),
    };
    if crate::api::share_port(&app).is_none() {
        return nothing(); // stopped meanwhile
    }
    cell.lock().unwrap().note_use(&pid, crate::api::now(), from);
    let op = r.open_body(&secret, &sealed);
    let Some(op) = op.and_then(|b| parse_op(&b)) else {
        return say(StatusCode::BAD_REQUEST, &json!({ "v": 1 }));
    };
    if op == Op::Look && !host.may_look(&pid, crate::api::mono(&app)) {
        return empty(StatusCode::TOO_MANY_REQUESTS);
    }
    let a = app.clone();
    // it writes a file
    let done = tokio::task::spawn_blocking(move || {
        let _places = places;
        serve(&a, &pid, op)
    });
    match done.await {
        Ok(Some((code, v))) => say(code, &v),
        Ok(None) => nothing(),
        Err(_) => empty(StatusCode::INTERNAL_SERVER_ERROR),
    }
}

/// `None`: it may not ask (any more).
fn serve(app: &App, pid: &str, op: Op) -> Option<(StatusCode, Value)> {
    let host = app.wants.as_ref()?;
    let known = match &op {
        Op::Ask(w) => crate::store::asked::known(app, w),
        _ => Default::default(),
    };
    // held until the book has it: a switch turned off meanwhile comes before this, or finds the line and ends it.
    // The price: while a slow disk writes the book, every route that needs `nearby` waits
    let nearby = app.nearby.as_ref()?.lock().unwrap();
    if !shared(app) {
        return None;
    }
    let (ask, room) = nearby.asks(pid)?;
    let now = crate::api::now();
    let done = match op {
        Op::Look => Ok(Ok(())),
        Op::Drop(rid) => host.change(&app.store, |w| {
            w.drop_own(pid, &rid, now);
            Ok(())
        }),
        Op::Ask(want) => host.change(&app.store, |w| match w.ask(pid, want, &known, ask, now) {
            Taken::Busy(b) => Err(b),
            Taken::Listed(_) | Taken::There(_) => Ok(()),
        }),
    };
    Some(match done {
        Ok(Ok(())) => {
            host.wake.notify_one();
            (StatusCode::OK, host.read(|w| w.book(pid, ask, room)))
        }
        Ok(Err(busy)) => {
            let v = json!({ "busy": busy.word() });
            (StatusCode::TOO_MANY_REQUESTS, v)
        }
        Err(e) => {
            elogln!("asked downloads: the book is not saved ({:?})", e.kind());
            (StatusCode::INTERNAL_SERVER_ERROR, json!({ "v": 1 }))
        }
    })
}

/// After any change to a pair, to sharing, and at a start: whoever may not ask now has nothing waiting or running
/// here any more. The first time it also says what is still the asked one's (`Wants::settle`).
pub fn pairs_changed(app: &App) {
    crate::instep_run::follow(app);
    settle(app, shared(app));
    crate::nudge::changed(app);
}

/// Has the owner sharing on, whether or not the network lets it run now?
pub fn shared(app: &App) -> bool {
    let saved = app.shares.as_ref().is_some_and(|s| s.lock().unwrap().on);
    saved || app.keep.lock().unwrap().share.wanted()
}

/// `pairs_changed`, with `shared` as the start will have it.
pub fn settle(app: &App, shared: bool) {
    let (Some(host), Some(cell)) = (&app.wants, &app.nearby) else {
        return;
    };
    let n = cell.lock().unwrap();
    let may = if shared { n.fetching() } else { vec![] };
    let all: Vec<String> = n.data.pairs.iter().map(|p| p.pid.clone()).collect();
    let index = |h: &Id20| {
        let idx = app.store.index.lock().unwrap();
        let e = idx.torrents.get(&h.as_string())?;
        let kept = |f: &crate::cache::FileEntry| f.mode == crate::cache::Mode::Keep;
        let files = e.files.iter().enumerate();
        let files = files.filter(|(_, f)| kept(f) || f.kept.is_some());
        Some(crate::wants::Indexed {
            last_used: e.last_used,
            kept: files.map(|(i, _)| i as u32).collect(),
        })
    };
    let marked = host.read(|w| w.hashes());
    crate::store::asked::note(app, host, marked.into_iter().map(Id20::new));
    host.must(&app.store, |w| w.settle(&may, &all, index));
    drop(n);
    host.wake.notify_one();
}

/// The torrents a list or a loan leaves out for this pair (`None`: a link's guest).
pub fn hidden(app: &App, pid: Option<&str>) -> HashSet<Id20> {
    let host = app.wants.as_ref();
    host.map(|h| h.read(|w| w.hidden_from(pid)))
        .unwrap_or_default()
}

/// A pair's name, for the owner's page.
pub fn names(app: &App) -> HashMap<String, String> {
    let n = app.nearby.as_ref().map(|n| n.lock().unwrap());
    let pairs = n.iter().flat_map(|n| &n.data.pairs);
    pairs.map(|p| (p.pid.clone(), p.name.clone())).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_costs_no_more_than_it_needs_and_one_torrent() {
        // it needs 50
        let after = |goes: &[u64]| {
            let mut s = Spent::default();
            assert!(s.allows(goes, 50));
            goes.iter().for_each(|b| s.went(*b));
            s
        };
        let mut s = after(&[40, 20]);
        assert!(!s.allows(&[31], 50));
        assert!(s.allows(&[20], 50));
        s.went(20);
        assert!(s.allows(&[10], 50));
        s.went(10);
        assert!(!s.allows(&[1], 50), "50 and 40 went");
        // a disk that is far too full may cost more than the request has, but not twice
        let mut s = Spent::default();
        assert!(s.allows(&[40, 40, 40], 5));
        (0..3).for_each(|_| s.went(40));
        assert!(!s.allows(&[40], 5));
        assert!(Spent::default().allows(&[], 0));
    }

    #[test]
    fn the_disk_is_read_twice_before_it_did_not_get_freer() {
        let round = Round {
            bytes: 60,
            ..Round::new(10)
        };
        assert_eq!(round.freed(40), Freed::Yes, "half of it");
        let Freed::AskAgain(again) = round.freed(39) else {
            panic!("one reading is not enough");
        };
        assert_eq!(again.freed(40), Freed::Yes, "it came a little later");
        assert_eq!(again.freed(39), Freed::No);
        assert_eq!(again.freed(0), Freed::No);
        assert_eq!(Round::new(10).freed(10), Freed::Yes, "nothing went");
    }

    #[test]
    fn android_and_no_data_directory_cannot_be_asked() {
        assert_eq!(cannot(false, true), None);
        assert_eq!(cannot(false, false), Some("no-data-dir"));
        assert_eq!(cannot(true, false), Some("android"));
        assert_eq!(cannot(true, true), Some("android"));
    }

    #[test]
    fn only_a_sealed_post_to_that_path_is_a_request() {
        for p in ["/pair/p0000001/want", "/pair/x/want", "/pair/x/sync"] {
            assert!(is_want(p), "{p}");
        }
        for p in [
            "/pair/p0000001/want/",
            "/pair/p0000001/want/x",
            "/pair//want",
            "/pair/want",
            "/pair/p0000001/list",
            "/pair/p0000001/sync/x",
            "/pair//sync",
            "/want",
            "",
        ] {
            assert!(!is_want(p), "{p}");
        }
        let sealed: Option<&[u8]> = Some(b"application/octet-stream");
        let ask = |m: Method, p: &str, host: &str, peer: [u8; 4], origin, kind| {
            request_ok(&m, p, (host, 9), (peer, 1).into(), origin, kind).map_err(|c| c.as_u16())
        };
        let (p, h, near) = ("/pair/p0000001/want", "192.168.1.2:9", [192, 168, 1, 3]);
        assert_eq!(ask(Method::POST, p, h, near, None, sealed), Ok(()));
        let web: Option<&[u8]> = Some(b"https://a.example");
        for (got, code) in [
            (ask(Method::GET, p, h, near, None, sealed), 405),
            (ask(Method::HEAD, p, h, near, None, sealed), 405),
            (
                ask(Method::POST, "/pair/x/want", h, near, None, sealed),
                404,
            ),
            (ask(Method::POST, p, "a.example:9", near, None, sealed), 403),
            (ask(Method::POST, p, h, [203, 0, 113, 7], None, sealed), 403),
            (ask(Method::POST, p, h, near, web, sealed), 403),
            (
                ask(Method::POST, p, h, near, None, Some(b"text/plain")),
                415,
            ),
            (ask(Method::POST, p, h, near, None, None), 415),
        ] {
            assert_eq!(got, Err(code));
        }
    }

    #[test]
    fn a_counter_once_and_two_places_for_each_pair() {
        let h = Host::with(Path::new("nowhere"), Wants::default());
        let r = |pid: &str, epoch, counter| Request {
            door: At::Want,
            pid: crate::relay::Pid::parse(pid).unwrap(),
            epoch,
            counter,
            nonce: [0; 12],
            body_sha: [0; 32],
        };
        let (a, b, c) = ("p0000001", "p0000002", "p0000003");
        let shut = |x: Result<Places, Shut>| x.map(|_| ()).unwrap_err();
        assert_eq!(shut(h.admit(&r(a, [0; 8], 0))), Shut::Epoch);
        let one = h.admit(&r(a, h.epoch, 0)).unwrap();
        assert_eq!(shut(h.admit(&r(a, h.epoch, 0))), Shut::Epoch);
        assert_eq!(h.next(a)["next"], 1);
        assert_eq!(h.next(b)["next"], 0);
        let _two = h.admit(&r(a, h.epoch, 1)).unwrap();
        assert_eq!(shut(h.admit(&r(a, h.epoch, 2))), Shut::Slow);
        let _b = [0, 1].map(|n| h.admit(&r(b, h.epoch, n)).unwrap());
        assert_eq!(shut(h.admit(&r(c, h.epoch, 0))), Shut::Slow, "4 in all");
        drop(one);
        assert!(h.admit(&r(c, h.epoch, 1)).is_ok());
        assert!(h.may_look(a, 5) && !h.may_look(a, 5 + LOOK_EVERY_MS - 1));
        assert!(h.may_look(b, 5) && h.may_look(a, 5 + LOOK_EVERY_MS));
    }
}
