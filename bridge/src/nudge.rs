//! "Ask me now": when the owner changed what a linked Mote is given, that one is told to read its list again
//! (`POST /pair/{pid}/nudge`). The message says nothing and changes nothing: what is so stands in the list alone, and the one
//! that gets it reads that list once, soon. What it finds there is kept for its owner (`told.rs`).
//!
//! No two Motes can keep each other busy with it: only a change of the owner's own sends one (`changed`), never a message that
//! came nor a list that was read.
//!
//! Locks: `nearby` first and let go, then one of these at a time.

use crate::{
    api::{mono, now},
    nearby::{hex, random, Host, Nearby},
    relay::{Pid, Window64},
    relay_pull::conflict_ok,
    remotes::{fetch_sealed, send_want, RelayErr, Scope, Wanted, LIST_TIMEOUT},
    told::{self, Book, Gives, Stands},
    wants::{sha256, Door as At, Request},
    App,
};
use axum::{
    body::Body,
    http::{header, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::Notify;

pub const NUDGE: &str = "/pair/{pid}/nudge";
/// A pair's list is read for its messages once in so long.
const EVERY: Duration = Duration::from_secs(5);
/// Messages of one pair that are answered in a minute.
const A_MINUTE: u32 = 60;
/// How long a request may take to arrive, though nothing but its head is wanted.
const BODY_WITHIN: Duration = Duration::from_secs(5);
/// One message there and its answer, over every address.
const WITHIN: Duration = Duration::from_secs(10);
/// A Mote that did not answer is told again after these. Then it reads the list itself, at its next start.
const TELL_AGAIN: [Duration; 3] = [
    Duration::from_secs(5),
    Duration::from_secs(30),
    Duration::from_secs(120),
];
/// So many looks in a row, `EVERY` apart, that found nobody right after its own message: it shares no more.
const GONE_AFTER: u32 = 2;
/// A Mote that was not heard yet in this run is asked again after this, doubled each time up to `RARELY`.
const AGAIN: Duration = Duration::from_secs(30);
const RARELY: Duration = Duration::from_secs(900);
/// "No such pair" without a seal can come from anybody at that address: it counts at the second time, so much later.
const SURE_AFTER: Duration = Duration::from_secs(60);

/// Is this the path of such a message?
pub fn is_nudge(path: &str) -> bool {
    let mut s = path.strip_prefix("/pair/").unwrap_or("").split('/');
    s.next().is_some_and(|p| !p.is_empty()) && s.next() == Some("nudge") && s.next().is_none()
}

/// What `share_guard` checks of one: `POST` only, then what a pair's list asks (`Host`, peer, no `Origin`, the id's shape).
pub fn request_ok(
    method: &Method,
    path: &str,
    host: (&str, u16),
    peer: SocketAddr,
    origin: Option<&[u8]>,
) -> Result<(), StatusCode> {
    if method != Method::POST {
        return Err(StatusCode::METHOD_NOT_ALLOWED);
    }
    let pid = path.split('/').nth(2).unwrap_or("");
    crate::share::pair_request_ok(&Method::GET, host, peer, origin, pid)
}

/// The door, per pair.
struct Visits {
    window: Window64,
    minute: u64,
    count: u32,
}

/// What a pair is given, and how it is reached: the Mote that is the same device, the other way round.
#[derive(Clone)]
struct Given {
    name: String,
    gives: Gives,
    open: bool,
    host: Option<Host>,
}

/// A pair that is being told of a change.
struct Tell {
    given: Given,
    /// Which change it is for.
    change: u64,
    due: Option<Instant>,
    busy: bool,
    tries: u32,
    state: &'static str,
    at: u64,
}

/// A Mote whose list is to be read.
#[derive(Default)]
struct Look {
    pid: String,
    due: Option<Instant>,
    /// It asked for it itself; from an address this Mote has for it?
    nudged: Option<bool>,
    last: Option<Instant>,
    busy: bool,
    fails: u32,
    /// It was heard in this run.
    heard: bool,
    refused: Option<Instant>,
    /// Sharing opened again: it is asked until it answers, though it was heard before.
    owed: bool,
    /// Questions for its list, by when they began: the last one, and the latest whose answer counted.
    asked: u64,
    took: u64,
    etag: Option<String>,
}

impl Look {
    fn nudge(&mut self, known: bool, now: Instant) {
        self.nudged = Some(known || self.nudged == Some(true));
        self.fails = 0;
        self.due = Some(self.last.map_or(now, |l| now.max(l + EVERY)));
    }

    /// Time to read it? Then that is under way from now on. -> whether it asked for it itself
    fn take(&mut self, now: Instant) -> Option<Option<bool>> {
        if self.busy || self.due.is_none_or(|d| d > now) {
            return None;
        }
        (self.due, self.busy, self.last) = (None, true, Some(now));
        Some(self.nudged.take())
    }

    /// It was read: when again? `sure`: what came of it is known, so not by itself.
    fn done(&mut self, nudged: Option<bool>, sure: bool, now: Instant) {
        self.busy = false;
        if sure {
            (self.fails, self.owed) = (0, false);
        }
        // another message that came meanwhile stands
        if sure || self.due.is_some() {
            return;
        }
        self.fails = self.fails.saturating_add(1);
        let after = match nudged {
            Some(_) if self.fails < GONE_AFTER => EVERY,
            _ if !self.heard || self.owed => {
                (AGAIN * 2u32.pow(self.fails.saturating_sub(1).min(5))).min(RARELY)
            }
            // one that was heard says by itself when there is something to read
            _ => return,
        };
        self.nudged = nudged;
        self.due = Some(now + after);
    }

    /// "No such pair". -> does it count?
    fn refused(&mut self, nudged: Option<bool>, now: Instant) -> bool {
        let first = *self.refused.get_or_insert(now);
        nudged == Some(true) || now.saturating_duration_since(first) >= SURE_AFTER
    }
}

struct Kept {
    book: Book,
    /// What is in the file is not this.
    unsaved: bool,
    /// Goes up with everything the page may want to read.
    rev: u64,
}

#[derive(Default)]
struct Out {
    /// What each pair had at the last look, by its id.
    before: HashMap<String, Given>,
    tells: HashMap<String, Tell>,
    changes: u64,
}

/// `None` in `App` without a data directory.
pub struct Nudges {
    dir: PathBuf,
    kept: Mutex<Kept>,
    visits: Mutex<HashMap<String, Visits>>,
    epoch: [u8; 8],
    looks: Mutex<HashMap<String, Look>>,
    out: Mutex<Out>,
    wake: Notify,
}

impl Nudges {
    pub fn load(dir: &Path, at: u64) -> Option<Nudges> {
        let book = crate::share::load_file(dir, told::FILE, at, Book::parse_file)?;
        Some(Nudges {
            dir: dir.to_path_buf(),
            kept: Mutex::new(Kept {
                book,
                unsaved: false,
                rev: 0,
            }),
            visits: Mutex::default(),
            epoch: rand::random(),
            looks: Mutex::default(),
            out: Mutex::default(),
            wake: Notify::new(),
        })
    }

    fn moved(&self) {
        self.kept.lock().unwrap().rev += 1;
    }

    /// For the events: the page reads `view` when it changed.
    pub fn short(&self) -> Value {
        let k = self.kept.lock().unwrap();
        json!({ "run": hex(&self.epoch), "rev": k.rev, "news": k.book.news().len() })
    }

    /// A message whose MAC passed: a counter above all before it under this run's epoch, and not too many.
    fn admit(&self, r: &Request, ms: u64) -> Result<(), Option<Value>> {
        let mut all = self.visits.lock().unwrap();
        let new = || Visits {
            window: Window64::new(self.epoch),
            minute: 0,
            count: 0,
        };
        let v = all.entry(r.pid.as_str().to_string()).or_insert_with(new);
        if r.counter < v.window.next() || !v.window.admit(&r.epoch, r.counter) {
            let next = json!({ "epoch": hex(&self.epoch), "next": v.window.next() });
            return Err(Some(next));
        }
        if v.minute != ms / 60_000 {
            (v.minute, v.count) = (ms / 60_000, 0);
        }
        v.count += 1;
        (v.count <= A_MINUTE).then_some(()).ok_or(None)
    }

    /// Of the Mote `h`, as it is linked now.
    fn look<R>(&self, h: &Host, f: impl FnOnce(&mut Look) -> R) -> R {
        let mut all = self.looks.lock().unwrap();
        let l = all.entry(h.id.clone()).or_default();
        if l.pid != h.pid {
            *l = Look {
                pid: h.pid.clone(),
                ..Look::default()
            };
        }
        f(l)
    }

    /// Changes the book, and writes it if that changed anything. What was heard holds also when it cannot be written.
    fn change(&self, f: impl FnOnce(&mut Book)) {
        let mut k = self.kept.lock().unwrap();
        let before = k.book.clone();
        f(&mut k.book);
        if k.book == before && !k.unsaved {
            return;
        }
        k.rev += 1;
        let saved = crate::pairing::save_private(&self.dir, told::FILE, &k.book.file_bytes());
        if let (Err(e), false) = (&saved, k.unsaved) {
            elogln!("told.json is not saved ({:?})", e.kind());
        }
        k.unsaved = saved.is_err();
    }
}

/// What the pair `pid` is given here now, as its list says it.
pub fn gives(app: &App, n: &Nearby, pid: &str) -> Gives {
    let sync = |p: &crate::nearby::Pair| p.pid == pid && p.sync && !p.new;
    Gives {
        stream: n.streams(pid),
        fetch: app.wants.is_some() && n.asks(pid).is_some(),
        sync: app.instep.is_some() && n.data.pairs.iter().any(sync),
        plugins: app.plugins.is_some() && n.tells_plugins(Some(pid)),
    }
}

fn given(app: &App) -> HashMap<String, Given> {
    let open = crate::want_host::shared(app);
    let Some(cell) = &app.nearby else {
        return HashMap::new();
    };
    let n = cell.lock().unwrap();
    let of = |p: &crate::nearby::Pair| {
        let its = |h: &&Host| h.pair.as_ref() == Some(&p.pid);
        let one = Given {
            name: p.name.clone(),
            gives: gives(app, &n, &p.pid),
            open,
            host: n.data.hosts.iter().find(its).cloned(),
        };
        (p.pid.clone(), one)
    };
    n.data.pairs.iter().map(of).collect()
}

/// After a change of the owner's to a pair, to sharing or to what is shared: whoever has something else now is told. Never
/// called for what another Mote sent.
pub fn changed(app: &App) {
    let Some(t) = &app.told else { return };
    let is = given(app);
    t.visits
        .lock()
        .unwrap()
        .retain(|pid, _| is.contains_key(pid));
    let now = Instant::now();
    let mut any = false;
    {
        let mut out = t.out.lock().unwrap();
        let was = std::mem::replace(&mut out.before, is.clone());
        let gone = was.iter().filter(|(pid, _)| !is.contains_key(*pid));
        let same = |pid: &String, g: &Given| {
            let b = was.get(pid);
            b.is_some_and(|b| (b.gives, b.open) == (g.gives, g.open))
        };
        let new = is.iter().filter(|(pid, g)| !same(pid, g));
        for (pid, g) in gone.chain(new) {
            let mut g = g.clone();
            // taken away in the same change: it is still told so, this once
            g.host = g.host.or_else(|| was.get(pid)?.host.clone());
            let can = g.host.is_some();
            out.changes += 1;
            let tell = Tell {
                given: g,
                change: out.changes,
                due: can.then_some(now),
                busy: false,
                tries: 0,
                state: if can { "asking" } else { "later" },
                at: crate::api::now(),
            };
            out.tells.insert(pid.clone(), tell);
            any = true;
        }
        // of a pair that is gone nothing is said for long
        let fresh = crate::api::now().saturating_sub(600);
        let keep = |pid: &String, x: &mut Tell| {
            is.contains_key(pid) || x.due.is_some() || x.busy || x.at > fresh
        };
        out.tells.retain(keep);
    }
    if any {
        t.moved();
        t.wake.notify_one();
    }
}

/// Before the owner takes a device away: one linked since the last change is still told, where it was reached till now.
pub fn remember(app: &App) {
    let Some(t) = &app.told else { return };
    let is = given(app);
    let mut out = t.out.lock().unwrap();
    for (pid, g) in is {
        match out.before.get_mut(&pid) {
            Some(b) => b.host = g.host,
            None => drop(out.before.insert(pid, g)),
        }
    }
}

/// The list of every linked Mote is to be read: at a start, and when sharing opens again, since nobody could say
/// anything to this one until then.
pub fn look_around(app: &App) {
    let (Some(t), Some(cell)) = (&app.told, &app.nearby) else {
        return;
    };
    let hosts = cell.lock().unwrap().data.hosts.clone();
    let now = Instant::now();
    for h in &hosts {
        t.look(h, |l| {
            l.due = Some(l.due.unwrap_or(now).min(now));
            (l.fails, l.owed) = (0, true);
        });
    }
    t.wake.notify_one();
}

/// At a start: what the pairs have now is no change.
pub fn start(app: &Arc<App>) {
    let Some(t) = &app.told else { return };
    t.out.lock().unwrap().before = given(app);
    look_around(app);
    tokio::spawn(run(app.clone()));
}

async fn run(app: Arc<App>) {
    let Some(t) = app.told.clone() else { return };
    loop {
        let next = step(&app, Scope::Lan, Instant::now());
        let wait = async {
            match next {
                Some(at) => tokio::time::sleep_until(at.into()).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            () = wait => {}
            () = t.wake.notified() => {}
        }
    }
}

/// Begins whatever is due at `now`. -> when the next is; what is under way says so itself (`wake`).
fn step(app: &Arc<App>, scope: Scope, now: Instant) -> Option<Instant> {
    let (t, cell) = (app.told.as_ref()?, app.nearby.as_ref()?);
    let hosts = cell.lock().unwrap().data.hosts.clone();
    let mut next: Vec<Instant> = Vec::new();
    {
        let mut looks = t.looks.lock().unwrap();
        looks.retain(|id, l| hosts.iter().any(|h| h.id == *id && h.pid == l.pid));
        for h in hosts {
            let Some(l) = looks.get_mut(&h.id) else {
                continue;
            };
            match l.take(now) {
                Some(nudged) => drop(tokio::spawn(read(app.clone(), scope, h, nudged))),
                None if !l.busy => next.extend(l.due),
                None => {}
            }
        }
    }
    let mut out = t.out.lock().unwrap();
    for (pid, x) in &mut out.tells {
        match (x.due, &x.given.host) {
            (Some(at), Some(h)) if at <= now && !x.busy => {
                (x.due, x.busy) = (None, true);
                tokio::spawn(tell(app.clone(), scope, pid.clone(), h.clone(), x.change));
            }
            (Some(at), _) if !x.busy => next.push(at),
            _ => {}
        }
    }
    next.into_iter().min()
}

fn tailscale() -> Option<bool> {
    crate::nearby::ifaces().map(|i| crate::nearby::tailscale_ip(&i).is_some())
}

/// How one message went: it was taken, nobody answered, or that Mote cannot take one.
#[derive(Debug, PartialEq, Eq)]
enum Sent {
    Taken,
    Silent,
    Never,
}

async fn send(scope: Scope, h: &Host) -> Sent {
    let Some(pid) = Pid::parse(&h.pid) else {
        return Sent::Never;
    };
    let ts = tailscale();
    let end = Instant::now() + WITHIN;
    // its epoch and the first counter it takes are not known: it says both in its 409
    let at = Mutex::new(([0; 8], 0));
    for _ in 0..3 {
        let sealed = || {
            let (epoch, counter) = {
                let mut at = at.lock().unwrap();
                at.1 += 1;
                (at.0, at.1 - 1)
            };
            let r = Request {
                door: At::Nudge,
                pid,
                epoch,
                counter,
                nonce: random().ok()?,
                body_sha: sha256(&[]),
            };
            Some((r, Vec::new()))
        };
        let left = end.saturating_duration_since(Instant::now());
        match send_want(scope, h, ts, None, sealed, left).await {
            Ok(Wanted::Opened(200, ..)) => return Sent::Taken,
            Ok(Wanted::Opened(409, b, _)) => match conflict_ok(&b) {
                Some(next) => *at.lock().unwrap() = next,
                None => return Sent::Never,
            },
            Ok(Wanted::Bare(429)) | Err(RelayErr::Unreachable | RelayErr::Blocked) => {
                return Sent::Silent
            }
            // it removed this Mote, or is from before this
            Ok(_) | Err(_) => return Sent::Never,
        }
    }
    Sent::Silent
}

/// Says "ask me now" to the Mote of the pair `pid`, for its change `change`.
async fn tell(app: Arc<App>, scope: Scope, pid: String, h: Host, change: u64) {
    let sent = send(scope, &h).await;
    let Some(t) = &app.told else { return };
    if let Some(x) = t.out.lock().unwrap().tells.get_mut(&pid) {
        // after another change there is another message to send
        if x.change == change {
            x.busy = false;
            x.state = if sent == Sent::Taken { "told" } else { "later" };
            let again = TELL_AGAIN.get(x.tries as usize);
            x.due = again
                .filter(|_| sent == Sent::Silent)
                .map(|d| Instant::now() + *d);
            x.tries += 1;
        }
    }
    t.moved();
    t.wake.notify_one();
}

/// Reads the list of `h`, as the page's own question does.
async fn read(app: Arc<App>, scope: Scope, h: Host, nudged: Option<bool>) {
    let Some(t) = &app.told else { return };
    let (since, asked) = (app.pull.generation(), app.asker.now());
    let (etag, turn) = (t.look(&h, |l| l.etag.clone()), begin(&app, &h));
    let got = fetch_sealed(scope, &h, tailscale(), etag.as_deref(), LIST_TIMEOUT).await;
    match &got {
        Ok((b, from)) => {
            app.pull.note_list_since(&h.id, b, since);
            app.asker.note_list(&h, b, *from, asked);
            crate::api::join_device(&app, &h, b);
            app.reached.lock().unwrap().insert(h.id.clone(), *from);
        }
        Err(_) => {
            app.reached.lock().unwrap().remove(&h.id);
        }
    }
    let silent = matches!(got, Err(RelayErr::Unreachable | RelayErr::Blocked));
    let fails = t.look(&h, |l| l.fails);
    let list = got.as_ref().map(|(b, _)| b.as_slice());
    let sure = note(&app, &h, list, nudged, turn);
    if silent && nudged == Some(true) && fails + 1 >= GONE_AFTER {
        // it spoke a moment ago and is not to be had: it closed
        end(t, &h, Stands::Paused, nudged);
    } else if silent && matches!(scope, Scope::Lan) && (nudged == Some(false) || fails == 0) {
        // it is at another address, or may be
        tokio::spawn(crate::api::find_hosts_again(app.clone(), h.clone()));
    }
    t.look(&h, |l| l.done(nudged, sure, Instant::now()));
    t.wake.notify_one();
}

/// Before the list of `h` is asked for: the number of that question, for `note`.
pub fn begin(app: &App, h: &Host) -> u64 {
    let asked = |l: &mut Look| {
        l.asked += 1;
        l.asked
    };
    app.told.as_ref().map_or(0, |t| t.look(h, asked))
}

/// What the question `turn` for the list of `h` came to, whoever asked it: this bridge, or the page through it. An answer that
/// comes after the one to a later question is from before it and says nothing. -> is it known now how that Mote stands?
pub fn note(
    app: &App,
    h: &Host,
    got: Result<&[u8], &RelayErr>,
    nudged: Option<bool>,
    turn: u64,
) -> bool {
    let (Some(t), Some(cell)) = (&app.told, &app.nearby) else {
        return true;
    };
    let plays = app.pull.on();
    let hosts = cell.lock().unwrap().data.hosts.clone();
    // removed or linked anew while it was asked
    let Some(x) = hosts.iter().find(|x| x.id == h.id && x.pid == h.pid) else {
        return true;
    };
    let late = |l: &mut Look| {
        let late = turn < l.took;
        l.took = l.took.max(turn);
        late
    };
    if matches!(got, Ok(_) | Err(RelayErr::Refused)) && t.look(h, late) {
        return true;
    }
    match got {
        Ok(list) => {
            let (etag, gives) = told::read(list);
            let missed = t.look(h, |l| {
                let first = !std::mem::replace(&mut l.heard, true);
                (l.etag, l.refused, l.owed) = (etag, None, false);
                if l.nudged.is_none() {
                    l.due = None;
                }
                first && nudged.is_none()
            });
            let all: Vec<(&str, &str)> = hosts.iter().map(|h| (&*h.id, &*h.pid)).collect();
            t.change(|b| {
                b.only(&all);
                let uses = [plays, true, x.sync, true];
                b.heard((&h.id, &h.pid), gives, uses, (now(), missed));
            });
            true
        }
        Err(RelayErr::Refused) => {
            let sure = t.look(h, |l| l.refused(nudged, Instant::now()));
            if sure {
                end(t, h, Stands::Unlinked, nudged);
            }
            sure
        }
        Err(_) => false,
    }
}

fn end(t: &Nudges, h: &Host, how: Stands, nudged: Option<bool>) {
    let first = t.look(h, |l| !std::mem::replace(&mut l.heard, true));
    let missed = first && nudged.is_none();
    t.change(|b| b.ended((&h.id, &h.pid), how, (now(), missed)));
}

fn empty(code: StatusCode) -> Response {
    code.into_response()
}

/// One message of a pair, after `share_guard`. Every refusal before its MAC is the same empty 404, and nothing is looked up
/// before it but the pair's key.
pub async fn answer(
    app: Arc<App>,
    from: IpAddr,
    pid: String,
    query: Option<String>,
    body: Body,
) -> Response {
    let nothing = || empty(StatusCode::NOT_FOUND);
    let (Some(t), Some(cell)) = (&app.told, &app.nearby) else {
        return nothing();
    };
    let read = axum::body::to_bytes(body, 0);
    let Ok(Ok(body)) = tokio::time::timeout(BODY_WITHIN, read).await else {
        return nothing();
    };
    let Some((r, mac)) = Request::parse(At::Nudge, &pid, query.as_deref(), &body) else {
        return nothing();
    };
    let Ok(secret) = cell.lock().unwrap().check_nudge(&r, &mac) else {
        return nothing();
    };
    let say = |code: StatusCode, v: &Value| match r.seal_answer(&secret, code.as_u16(), v) {
        Some(b) => {
            let kind = HeaderValue::from_static("application/octet-stream");
            (code, [(header::CONTENT_TYPE, kind)], b).into_response()
        }
        None => empty(StatusCode::INTERNAL_SERVER_ERROR),
    };
    match t.admit(&r, mono(&app)) {
        Ok(()) => {}
        Err(Some(next)) => return say(StatusCode::CONFLICT, &next),
        Err(None) => return empty(StatusCode::TOO_MANY_REQUESTS),
    }
    if crate::api::share_port(&app).is_none() {
        return nothing(); // stopped meanwhile
    }
    let host = {
        let mut n = cell.lock().unwrap();
        n.note_use(&pid, now(), from);
        let its = |h: &&Host| h.pair.as_ref() == Some(&pid);
        n.data.hosts.iter().find(its).cloned()
    };
    // one that this Mote asks nothing has nothing to say to it
    if let Some(h) = host {
        let known = match from.to_canonical() {
            IpAddr::V4(ip) => ip == h.ip || Some(ip) == h.alt,
            IpAddr::V6(_) => false,
        };
        t.look(&h, |l| l.nudge(known, Instant::now()));
        t.wake.notify_one();
    }
    say(StatusCode::OK, &json!({ "v": 1 }))
}

// ---- the owner's page ----

/// What ended, how each linked Mote stands, and who was told of the last changes here.
pub fn view(app: &App) -> Option<Value> {
    let (t, cell) = (app.told.as_ref()?, app.nearby.as_ref()?);
    let (hosts, here) = {
        let n = cell.lock().unwrap();
        let of = |p: &crate::nearby::Pair| (p.pid.clone(), gives(app, &n, &p.pid));
        let here: HashMap<String, Gives> = n.data.pairs.iter().map(of).collect();
        (n.data.hosts.clone(), here)
    };
    let k = t.kept.lock().unwrap();
    let news = k.book.news().iter().filter_map(|x| {
        let h = hosts.iter().find(|h| h.id == x.id)?;
        let on = h.pair.as_ref().and_then(|p| here.get(p));
        // the same is on here too, and could be turned off in the same way
        let on = on.is_some_and(|g| json!(g)[&x.what] == json!(true));
        Some(
            json!({ "n": x.n, "id": x.id, "pair": h.pair, "name": h.name, "what": x.what,
                     "at": x.at, "missed": x.missed, "here": on }),
        )
    });
    let news: Vec<Value> = news.collect();
    let there = k.book.there_json();
    let rev = k.rev;
    drop(k);
    let out = t.out.lock().unwrap();
    let mut tells: Vec<(&String, &Tell)> = out.tells.iter().collect();
    tells.sort_by_key(|(pid, x)| (x.at, pid.as_str()));
    let told: Vec<Value> = tells
        .iter()
        .map(|(pid, x)| json!({ "pair": pid, "name": x.given.name, "state": x.state, "at": x.at, "change": x.change }))
        .collect();
    Some(json!({ "rev": rev, "name": app.name(), "news": news, "there": there, "told": told }))
}

/// `{"n": [1, 2]}`: the owner has read these.
pub fn parse_seen(body: &[u8]) -> Option<Vec<u64>> {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Seen {
        n: Vec<u64>,
    }
    let s: Seen = serde_json::from_slice(body).ok()?;
    (!s.n.is_empty() && s.n.len() <= 64).then_some(s.n)
}

/// Saved first: what cannot be written comes again.
pub fn seen(t: &Nudges, read: &[u64]) -> std::io::Result<()> {
    let mut k = t.kept.lock().unwrap();
    let mut next = k.book.clone();
    if next.seen(read) {
        crate::pairing::save_private(&t.dir, told::FILE, &next.file_bytes())?;
        (k.book, k.unsaved) = (next, false);
        k.rev += 1;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nearby::{Data, Pair};

    pub(super) fn pair(pid: &str, secret: [u8; 32]) -> Pair {
        Pair {
            pid: pid.into(),
            secret,
            name: "Desk".into(),
            bid: "1".repeat(16),
            ip: std::net::Ipv4Addr::LOCALHOST,
            made: 1,
            stream: true,
            via: None,
            new: false,
            fetch: false,
            fetch_ask: false,
            fetch_room: None,
            sync: true,
            plugins: false,
            own: None,
            back: None,
        }
    }

    pub(super) fn message(pid: &str, epoch: [u8; 8], counter: u64) -> Request {
        Request {
            door: At::Nudge,
            pid: Pid::parse(pid).unwrap(),
            epoch,
            counter,
            nonce: [3; 12],
            body_sha: sha256(&[]),
        }
    }

    pub(super) fn query(r: &Request, secret: &[u8; 32]) -> String {
        let (e, n, m) = (hex(&r.epoch), hex(&r.nonce), hex(&r.tag(secret)));
        format!("e={e}&c={}&n={n}&m={m}", r.counter)
    }

    #[test]
    fn only_a_pairs_own_post_from_another_device_gets_in() {
        let path = "/pair/p0000001/nudge";
        assert!(is_nudge(path));
        for no in [
            "/pair//nudge",
            "/pair/p0000001/nudge/x",
            "/pair/p0000001/sync",
            "/nudge",
        ] {
            assert!(!is_nudge(no), "{no}");
        }
        let home: SocketAddr = ([192, 168, 1, 9], 40_000).into();
        let ok = |m: Method, path: &str, host: &str, peer: SocketAddr, origin: Option<&[u8]>| {
            request_ok(&m, path, (host, 6683), peer, origin)
        };
        let host = "192.168.1.2:6683";
        assert_eq!(ok(Method::POST, path, host, home, None), Ok(()));
        let get = ok(Method::GET, path, host, home, None);
        assert_eq!(get, Err(StatusCode::METHOD_NOT_ALLOWED));
        for (host, peer, origin) in [
            ("mote.example:6683", home, None),
            ("192.168.1.2:1", home, None),
            (host, ([203, 0, 113, 7], 40_000).into(), None),
            (host, home, Some(&b"https://mote.watch"[..])),
        ] {
            let no = ok(Method::POST, path, host, peer, origin);
            assert_eq!(no, Err(StatusCode::FORBIDDEN), "{host} {peer}");
        }
        let no = ok(Method::POST, "/pair/../nudge", host, home, None);
        assert_eq!(no, Err(StatusCode::NOT_FOUND));
    }

    /// Rule 9, `check_nudge` and the door's `parse`.
    #[test]
    fn only_a_right_mac_of_a_live_pair_counts_and_no_body_is_taken() {
        let (pid, secret) = ("p0000001", [7; 32]);
        let data = |p: Pair| Data {
            pairs: vec![p],
            ..Data::default()
        };
        // whatever it may do
        let plain = Pair {
            stream: false,
            sync: false,
            ..pair(pid, secret)
        };
        let n = Nearby::new(data(plain)).unwrap().0;
        let r = message(pid, [1; 8], 5);
        let q = query(&r, &secret);
        let (got, mac) = Request::parse(At::Nudge, pid, Some(&q), b"").unwrap();
        assert_eq!(got, r);
        assert_eq!(n.check_nudge(&got, &mac), Ok(secret));
        assert!(Request::parse(At::Nudge, pid, Some(&q), b"x").is_none());
        assert!(Request::parse(At::Nudge, pid, Some(&q), &[0; 60]).is_none());
        assert!(Request::parse(At::Nudge, pid, Some(&format!("{q}&x=1")), b"").is_none());
        // and an empty body at no other door
        assert!(Request::parse(At::Want, pid, Some(&q), b"").is_none());
        assert!(Request::parse(At::Sync, pid, Some(&q), b"").is_none());
        for (why, r, mac) in [
            ("another counter", Request { counter: 6, ..r }, mac.clone()),
            ("another epoch", Request { epoch: [2; 8], ..r }, mac.clone()),
            (
                "another nonce",
                Request {
                    nonce: [4; 12],
                    ..r
                },
                mac.clone(),
            ),
            ("another key", r, hex(&r.tag(&[8; 32]))),
            (
                "another door",
                r,
                hex(&Request {
                    door: At::Sync,
                    ..r
                }
                .tag(&secret)),
            ),
            ("no MAC", r, String::new()),
            ("another pair", message("p0000002", [1; 8], 5), mac.clone()),
        ] {
            assert_eq!(n.check_nudge(&r, &mac), Err(404), "{why}");
        }
        let new = Pair {
            new: true,
            ..pair(pid, secret)
        };
        let n = Nearby::new(data(new)).unwrap().0;
        assert_eq!(
            n.check_nudge(&r, &mac),
            Err(404),
            "the owner has not said yet"
        );
    }

    #[test]
    fn a_counter_counts_once_and_only_so_many_messages_a_minute() {
        let t = Nudges::load(Path::new("nowhere"), 1).unwrap();
        let pid = "p0000001";
        let admit = |epoch, c, ms| t.admit(&message(pid, epoch, c), ms);
        let next = |r: Result<(), Option<Value>>| r.unwrap_err().unwrap()["next"].clone();
        assert_eq!(next(admit([0; 8], 0, 0)), json!(0), "of another run");
        assert_eq!(admit(t.epoch, 3, 0), Ok(()));
        assert_eq!(next(admit(t.epoch, 3, 0)), json!(4), "again");
        assert_eq!(next(admit(t.epoch, 2, 0)), json!(4), "held back on the way");
        for c in 4..3 + u64::from(A_MINUTE) {
            assert_eq!(admit(t.epoch, c, 9), Ok(()), "{c}");
        }
        assert_eq!(admit(t.epoch, 100, 59_999), Err(None));
        assert_eq!(
            next(admit(t.epoch, 100, 60_000)),
            json!(101),
            "used up all the same"
        );
        assert_eq!(admit(t.epoch, 101, 60_000), Ok(()));
        // another pair has its own
        assert_eq!(t.admit(&message("p0000002", t.epoch, 0), 60_000), Ok(()));
    }

    const S: Duration = Duration::from_secs(1);

    #[test]
    fn many_messages_are_one_look_every_five_seconds() {
        let t0 = Instant::now();
        let mut l = Look::default();
        assert_eq!(l.take(t0), None, "nothing to read");
        for _ in 0..50 {
            l.nudge(true, t0);
        }
        assert_eq!(l.take(t0), Some(Some(true)));
        // while it reads: kept for later, and not lost when that one is done
        l.nudge(false, t0 + S);
        assert_eq!(l.take(t0 + 9 * S), None, "one at a time");
        l.done(Some(true), true, t0 + S);
        l.nudge(true, t0 + 2 * S);
        assert_eq!(l.take(t0 + EVERY - S), None);
        assert_eq!(l.take(t0 + EVERY), Some(Some(true)));
        l.done(Some(true), true, t0 + 6 * S);
        assert_eq!((l.take(t0 + 3600 * S), l.due), (None, None));
    }

    #[test]
    fn one_that_is_not_there_is_asked_again_until_it_was_heard() {
        let t0 = Instant::now();
        let mut l = Look {
            due: Some(t0),
            ..Look::default()
        };
        let mut waits = Vec::new();
        let mut at = t0;
        for _ in 0..8 {
            assert_eq!(l.take(at), Some(None));
            l.done(None, false, at);
            waits.push((l.due.unwrap() - at).as_secs());
            at = l.due.unwrap();
        }
        assert_eq!(waits, [30, 60, 120, 240, 480, 900, 900, 900]);
        l.heard = true;
        l.take(at);
        l.done(None, false, at);
        assert_eq!(l.due, None, "it says by itself when there is something");
        // after its own message: once more soon, and then no more
        l.nudge(true, at + EVERY);
        assert_eq!(l.take(at + EVERY), Some(Some(true)));
        l.done(Some(true), false, at + EVERY);
        assert_eq!(l.due, Some(at + 2 * EVERY));
        assert_eq!(l.take(at + 2 * EVERY), Some(Some(true)));
        l.done(Some(true), false, at + 2 * EVERY);
        assert_eq!(l.due, None);
        // sharing was off meanwhile: it may have missed something, so until it answers
        let mut l = Look {
            heard: true,
            owed: true,
            due: Some(at),
            ..Look::default()
        };
        l.take(at);
        l.done(None, false, at);
        assert!(l.due.is_some());
        l.take(l.due.unwrap());
        l.done(None, true, at);
        assert_eq!((l.due, l.owed), (None, false));
    }

    #[test]
    fn a_no_that_anybody_can_say_counts_only_right_after_its_own_message_or_twice() {
        let t0 = Instant::now();
        let mut l = Look::default();
        assert!(!l.refused(None, t0));
        assert!(
            !l.refused(Some(false), t0 + S),
            "from another address than is known"
        );
        assert!(!l.refused(None, t0 + SURE_AFTER - S));
        assert!(l.refused(None, t0 + SURE_AFTER));
        assert!(Look::default().refused(Some(true), t0));
    }

    #[test]
    fn what_the_owner_has_read_is_named_strictly() {
        assert_eq!(parse_seen(br#"{"n":[1,2]}"#), Some(vec![1, 2]));
        let many = json!({ "n": vec![1; 65] }).to_string();
        for bad in [
            &br#"{"n":[]}"#[..],
            br#"{"n":1}"#,
            br#"{"n":[-1]}"#,
            b"{}",
            b"",
        ] {
            assert_eq!(parse_seen(bad), None);
        }
        assert_eq!(parse_seen(br#"{"n":[1],"x":1}"#), None);
        assert_eq!(parse_seen(many.as_bytes()), None);
    }

    /// Only a change of the owner's sends a message: neither one that came nor a list that was read leads to another, so two
    /// Motes cannot keep each other busy.
    #[test]
    fn nothing_another_mote_sends_makes_this_one_send() {
        let code = include_str!("nudge.rs").replace("\r\n", "\n");
        let code = &code[..code.find("#[cfg(test)]").unwrap()];
        let body = |f: &str| {
            let at = code.find(&format!("fn {f}(")).unwrap();
            &code[at..at + code[at..].find("\n}\n").unwrap()]
        };
        for f in ["answer", "read", "note", "end", "look_around"] {
            for no in ["changed(", "tell(", "send(", ".tells"] {
                assert!(!body(f).contains(no), "{f} has {no}");
            }
        }
        let api = include_str!("api.rs").replace("\r\n", "\n");
        let at = api.find("fn join_device(").unwrap();
        let join = &api[at..at + api[at..].find("\n}\n").unwrap()];
        assert!(!join.contains("nudge") && !join.contains("pairs_changed"));
    }
}

/// Two whole bridges in one process that let each other in, each asking the other's own share routes on 127.0.0.1.
#[cfg(test)]
#[cfg(not(windows))]
mod with_two {
    use super::tests::{message, pair, query};
    use super::*;
    use crate::{nearby::Data, want_ask::tests::host_at};
    use axum::http::Request as Http;
    use tokio::task::JoinHandle;
    use tower::ServiceExt;

    const PORT: u16 = 8765;
    /// What lets B in at A, and A in at B.
    const B_AT_A: (&str, [u8; 32]) = ("p000000b", [7; 32]);
    const A_AT_B: (&str, [u8; 32]) = ("p000000a", [8; 32]);

    struct Mote {
        dir: PathBuf,
        app: Arc<App>,
        /// How far ahead of the clock its steps are.
        ahead: Duration,
    }

    fn cell(app: &App) -> std::sync::MutexGuard<'_, Nearby> {
        app.nearby.as_ref().unwrap().lock().unwrap()
    }

    impl Mote {
        async fn new(name: &str, data: Data) -> Mote {
            let dir =
                std::env::temp_dir().join(format!("mote-nudge-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            Mote::at(dir, data).await
        }

        async fn at(dir: PathBuf, data: Data) -> Mote {
            let index = dir.join("index");
            std::fs::create_dir_all(&index).unwrap();
            let mut app = crate::store::test_support::test_app(&dir, u64::MAX).await;
            let a = Arc::get_mut(&mut app).unwrap();
            a.shares = Some(Mutex::new(crate::share::Shares {
                on: true,
                ..Default::default()
            }));
            a.nearby = Some(Mutex::new(Nearby::new(data).unwrap().0));
            a.library = Some(crate::library::Library::open(&index, 1).unwrap());
            a.instep = Some(Arc::new(crate::instep_run::Steps::load(&index, 1)));
            a.pull = Arc::new(crate::relay_pull::Pull::with(true, Scope::TestLoopback));
            a.told = Some(Arc::new(Nudges::load(&index, 1).unwrap()));
            let none = tokio::spawn(async {});
            *app.share_listener.lock().unwrap() = Some((PORT, none));
            // as `start`, without its timer
            app.told.as_ref().unwrap().out.lock().unwrap().before = given(&app);
            look_around(&app);
            Mote {
                dir,
                app,
                ahead: Duration::ZERO,
            }
        }

        fn told(&self) -> &Nudges {
            self.app.told.as_ref().unwrap()
        }

        /// Everything that is due within the next 6 s, and what comes of it.
        async fn run(&mut self) {
            self.ahead += Duration::from_secs(6);
            step(&self.app, Scope::TestLoopback, Instant::now() + self.ahead);
            for _ in 0..1000 {
                let busy = self.told().looks.lock().unwrap().values().any(|l| l.busy)
                    || self
                        .told()
                        .out
                        .lock()
                        .unwrap()
                        .tells
                        .values()
                        .any(|x| x.busy);
                if !busy {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            panic!("it does not end");
        }

        fn news(&self) -> Vec<(String, bool)> {
            let k = self.told().kept.lock().unwrap();
            let news = k.book.news().iter();
            news.map(|n| (n.what.clone(), n.missed)).collect()
        }

        fn says(&self) -> &'static str {
            let out = self.told().out.lock().unwrap();
            out.tells.values().next().map_or("", |x| x.state)
        }

        fn rests(&self) -> bool {
            let looks = self.told().looks.lock().unwrap();
            let out = self.told().out.lock().unwrap();
            looks.values().all(|l| l.due.is_none()) && out.tells.values().all(|x| x.due.is_none())
        }

        fn set(&self, f: impl FnOnce(&mut Pair2)) {
            f(&mut cell(&self.app).data.pairs[0]);
            changed(&self.app);
        }

        async fn send(&self, method: &str, uri: &str, body: Vec<u8>) -> (StatusCode, Vec<u8>) {
            answer_of(&self.app, method, uri, body).await
        }
    }
    type Pair2 = crate::nearby::Pair;

    async fn answer_of(
        app: &Arc<App>,
        method: &str,
        uri: &str,
        body: Vec<u8>,
    ) -> (StatusCode, Vec<u8>) {
        let ends = crate::share::Ends {
            peer: ([127, 0, 0, 1], 40_000).into(),
            local: ([127, 0, 0, 1], PORT).into(),
        };
        let r = Http::builder()
            .method(method)
            .uri(uri)
            .header(header::HOST, format!("192.168.1.2:{PORT}"))
            .extension(axum::extract::ConnectInfo(ends))
            .body(Body::from(body))
            .unwrap();
        let r = crate::api::share_router(app.clone()).oneshot(r).await;
        let r = r.unwrap();
        let code = r.status();
        let b = axum::body::to_bytes(r.into_body(), 1 << 20).await.unwrap();
        (code, b.to_vec())
    }

    /// Where the other one reaches `app`, until the task is ended.
    async fn door(app: &Arc<App>, port: u16) -> (u16, JoinHandle<()>) {
        let l = tokio::net::TcpListener::bind(("127.0.0.1", port)).await;
        let l = l.unwrap();
        let port = l.local_addr().unwrap().port();
        let a = app.clone();
        type Asked = (axum::http::Method, axum::http::Uri);
        let r = axum::Router::new().fallback(move |(m, u): Asked, b: axum::body::Bytes| {
            let a = a.clone();
            async move { answer_of(&a, m.as_str(), &u.to_string(), b.to_vec()).await }
        });
        let task = tokio::spawn(async move { axum::serve(l, r).await.unwrap() });
        (port, task)
    }

    fn data(own: (&str, [u8; 32])) -> Data {
        Data {
            pairs: vec![pair(own.0, own.1)],
            ..Data::default()
        }
    }

    fn link(app: &App, id: &str, port: u16, to: (&str, [u8; 32]), own: &str) {
        let h = Host {
            id: id.into(),
            pair: Some(own.into()),
            sync: true,
            ..host_at(port, to.1, to.0)
        };
        cell(app).data.hosts.push(h);
    }

    /// A and B, both running, each heard by the other; and A's door.
    async fn two(name: &str) -> (Mote, Mote, JoinHandle<()>) {
        let mut a = Mote::new(&format!("{name}-a"), data(B_AT_A)).await;
        let mut b = Mote::new(&format!("{name}-b"), data(A_AT_B)).await;
        let (at_a, door_a) = door(&a.app, 0).await;
        let (at_b, _) = door(&b.app, 0).await;
        link(&a.app, "0000000b", at_b, A_AT_B, B_AT_A.0);
        link(&b.app, "0000000a", at_a, B_AT_A, A_AT_B.0);
        for m in [&mut a, &mut b] {
            m.told().out.lock().unwrap().before = given(&m.app);
            look_around(&m.app);
            m.run().await;
            assert!(m.news().is_empty() && m.rests());
            tokio::time::sleep(Duration::from_millis(1050)).await; // a pair's list: one a second
        }
        (a, b, door_a)
    }

    fn s(what: &str, missed: bool) -> Vec<(String, bool)> {
        vec![(what.to_string(), missed)]
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_change_is_told_at_once_and_then_both_are_quiet() {
        let (mut a, mut b, _door) = two("once").await;
        a.set(|p| p.sync = false);
        assert_eq!(a.says(), "asking");
        a.run().await;
        assert_eq!(a.says(), "told");
        assert!(
            !b.rests() && b.news().is_empty(),
            "the message itself says nothing"
        );
        b.run().await;
        assert_eq!(b.news(), s("sync", false));
        // nothing goes back and forth
        for _ in 0..3 {
            a.run().await;
            b.run().await;
            assert!(a.rests() && b.rests());
        }
        assert!(a.news().is_empty() && b.told().out.lock().unwrap().tells.is_empty());
        // the same again is no change
        changed(&a.app);
        assert!(a.rests());
        let v = view(&b.app).unwrap();
        assert_eq!(v["name"], b.app.name());
        assert_eq!(v["news"][0]["name"], "Desk");
        assert_eq!(v["news"][0]["pair"], A_AT_B.0);
        assert_eq!(v["news"][0]["here"], true, "still on at B");
        assert_eq!(v["there"][0]["gives"]["sync"], false);
        assert_eq!(v["there"][0]["gives"]["stream"], true);
        // on again before the owner looked
        tokio::time::sleep(Duration::from_millis(1050)).await;
        a.set(|p| p.sync = true);
        a.run().await;
        b.run().await;
        assert!(b.news().is_empty());
        for m in [a, b] {
            let _ = std::fs::remove_dir_all(&m.dir);
        }
    }

    /// The links of 0.11.2 at the first start after the update: each is given what it was, nobody is told anything, and nothing is news.
    #[tokio::test(flavor = "multi_thread")]
    async fn an_update_from_0_11_2_is_no_change_to_anybody() {
        let old = Data::parse_file(crate::tests::OF_0_11_2.as_bytes()).unwrap();
        let m = Mote::new("old", old).await;
        let of = |pid: &str| given(&m.app)[pid].gives;
        let wants = m.app.wants.is_some();
        let (attic, robin) = (of("p0000001"), of("p0000002"));
        assert!(attic.stream && attic.fetch == wants && !attic.sync && !attic.plugins);
        assert!(robin.stream && !robin.fetch && !robin.sync && !robin.plugins);
        changed(&m.app);
        assert!(m.told().out.lock().unwrap().tells.is_empty() && m.news().is_empty());
        // the answer is the owner's change: that one is told, and nobody else
        let own = |n: &mut Nearby| {
            let as_host = ("000000ff".to_string(), 0, 5);
            let save = |_: &Data| Ok::<(), ()>(());
            n.set_own("p0000001", crate::nearby::Whose::Mine, true, as_host, save)
        };
        assert!(matches!(own(&mut cell(&m.app)), Ok(true)));
        changed(&m.app);
        let out = m.told().out.lock().unwrap();
        assert_eq!(out.tells.keys().collect::<Vec<_>>(), ["p0000001"]);
        drop(out);
        let _ = std::fs::remove_dir_all(&m.dir);
    }

    /// The plugins of a pair are its own switch, in the list and in what a change of it tells.
    #[tokio::test(flavor = "multi_thread")]
    async fn plugins_are_told_by_the_pairs_own_switch() {
        let m = Mote::new("plugins", data(B_AT_A)).await;
        let of = || given(&m.app)[B_AT_A.0].gives.plugins;
        assert!(!of());
        m.app.running.lock().unwrap().share_plugins = true;
        assert!(!of(), "the old setting for all says nothing any more");
        m.set(|p| p.plugins = true);
        assert_eq!(
            of(),
            m.app.plugins.is_some(),
            "only where there are any to tell of"
        );
        let _ = std::fs::remove_dir_all(&m.dir);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn what_changed_while_it_was_off_is_told_once_at_its_next_start() {
        let (mut a, b, _door) = two("off").await;
        let (dir, kept) = (b.dir.clone(), cell(&b.app).data.clone());
        // B is off: nobody answers at its address
        cell(&a.app).data.hosts[0].port = 9; // refused before it is asked
        drop(b);
        a.set(|p| p.stream = false);
        a.run().await;
        assert_eq!(a.says(), "later");
        let mut b = Mote::at(dir.clone(), kept.clone()).await;
        b.run().await;
        assert_eq!(b.news(), s("stream", true));
        // not read yet: it is still there after another start, and not twice
        drop(b);
        tokio::time::sleep(Duration::from_millis(1050)).await;
        let mut b = Mote::at(dir.clone(), kept.clone()).await;
        b.run().await;
        assert_eq!(b.news(), s("stream", true));
        let n = b.told().kept.lock().unwrap().book.news()[0].n;
        seen(b.told(), &[n]).unwrap();
        drop(b);
        tokio::time::sleep(Duration::from_millis(1050)).await;
        let mut b = Mote::at(dir, kept).await;
        b.run().await;
        assert!(b.news().is_empty() && b.rests());
        for m in [a, b] {
            let _ = std::fs::remove_dir_all(&m.dir);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_answer_from_before_a_later_one_takes_nothing_back() {
        let b = Mote::new("late", data(A_AT_B)).await;
        link(&b.app, "0000000a", 9, B_AT_A, A_AT_B.0);
        let h = cell(&b.app).data.hosts[0].clone();
        let list = |stream: bool| {
            let mut v = json!({ "v": 1, "etag": "x" });
            let g = Gives {
                stream,
                fetch: false,
                sync: true,
                plugins: false,
            };
            told::mark_list(&mut v, g);
            v.to_string().into_bytes()
        };
        let first = begin(&b.app, &h);
        note(&b.app, &h, Ok(&list(true)), Some(true), first);
        let (old, new) = (begin(&b.app, &h), begin(&b.app, &h));
        note(&b.app, &h, Ok(&list(false)), Some(true), new);
        assert_eq!(b.news(), s("stream", false));
        assert!(note(&b.app, &h, Ok(&list(true)), None, old));
        assert_eq!(b.news(), s("stream", false));
        let _ = std::fs::remove_dir_all(&b.dir);
    }

    /// Linked after the start, with no change since.
    #[tokio::test(flavor = "multi_thread")]
    async fn one_linked_a_moment_ago_is_told_that_it_was_removed() {
        let (mut a, _b, _door) = two("new").await;
        a.told().out.lock().unwrap().before.clear();
        remember(&a.app);
        cell(&a.app).data.pairs.clear();
        cell(&a.app).data.hosts.clear();
        changed(&a.app);
        a.run().await;
        assert_eq!(a.says(), "told");
        let _ = std::fs::remove_dir_all(&a.dir);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn unlinking_and_pausing_are_told() {
        let (mut a, mut b, door_a) = two("end").await;
        let pair = cell(&a.app).data.pairs.remove(0);
        cell(&a.app).data.hosts.clear(); // in both directions, as the page asks
        changed(&a.app);
        a.run().await;
        assert_eq!(a.says(), "told", "this once, though it is gone");
        b.run().await;
        assert_eq!(b.news(), s("link", false));
        // as if it had never been
        cell(&a.app).data.pairs.push(pair);
        tokio::time::sleep(Duration::from_millis(1050)).await;
        look_around(&b.app);
        b.run().await;
        assert!(b.news().is_empty());

        let (at_b, _) = door(&b.app, 0).await;
        link(&a.app, "0000000b", at_b, A_AT_B, B_AT_A.0);
        a.told().out.lock().unwrap().before = given(&a.app);
        a.app.shares.as_ref().unwrap().lock().unwrap().on = false;
        door_a.abort();
        let _ = door_a.await;
        changed(&a.app);
        a.run().await;
        b.run().await;
        assert!(b.news().is_empty(), "one that found nobody is not enough");
        b.run().await;
        assert_eq!(b.news(), s("sharing", false));
        for m in [a, b] {
            let _ = std::fs::remove_dir_all(&m.dir);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_message_that_is_not_right_does_nothing_and_one_counts_once() {
        let (_a, b, _door) = two("wrong").await;
        let (pid, secret) = A_AT_B;
        let post = |r: Request, key: [u8; 32], body: &'static [u8]| {
            let uri = format!("/pair/{pid}/nudge?{}", query(&r, &key));
            let b = &b;
            async move { b.send("POST", &uri, body.to_vec()).await }
        };
        let epoch = b.told().epoch;
        let r = message(pid, epoch, 4);
        for (key, body) in [([9; 32], &b""[..]), (secret, b"x")] {
            let (code, got) = post(r, key, body).await;
            assert_eq!((code, got.len()), (StatusCode::NOT_FOUND, 0));
            assert!(b.rests());
        }
        let (code, _) = b.send("GET", "/pair/p000000a/nudge", vec![]).await;
        assert_eq!(code, StatusCode::METHOD_NOT_ALLOWED);
        let (code, got) = post(r, secret, b"").await;
        assert_eq!(code, StatusCode::OK);
        assert_eq!(r.open_answer(&secret, 200, &got).unwrap(), br#"{"v":1}"#);
        assert!(!b.rests());
        b.told()
            .looks
            .lock()
            .unwrap()
            .values_mut()
            .for_each(|l| l.due = None);
        // the same one again, as anybody on the way could send it
        let (code, got) = post(r, secret, b"").await;
        assert_eq!(code, StatusCode::CONFLICT);
        let next = conflict_ok(&r.open_answer(&secret, 409, &got).unwrap());
        assert_eq!(next, Some((epoch, 5)));
        assert!(b.rests(), "nothing is read for it");
        // sharing was stopped
        *b.app.share_listener.lock().unwrap() = None;
        let (code, _) = post(message(pid, epoch, 9), secret, b"").await;
        assert_eq!((code, b.rests()), (StatusCode::NOT_FOUND, true));
        let _ = std::fs::remove_dir_all(&b.dir);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_mote_from_before_this_is_not_asked_twice() {
        let mut a = Mote::new("old", data(B_AT_A)).await;
        let asked = Arc::new(Mutex::new(0));
        let n = asked.clone();
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let r = axum::Router::new().fallback(move || {
            *n.lock().unwrap() += 1;
            async { StatusCode::METHOD_NOT_ALLOWED }
        });
        tokio::spawn(async move { axum::serve(l, r).await.unwrap() });
        link(&a.app, "0000000b", port, A_AT_B, B_AT_A.0);
        a.told().out.lock().unwrap().before = given(&a.app);
        a.set(|p| p.stream = false);
        a.run().await;
        assert_eq!((a.says(), *asked.lock().unwrap()), ("later", 1));
        a.run().await;
        assert_eq!(*asked.lock().unwrap(), 1);
        let _ = std::fs::remove_dir_all(&a.dir);
    }
}
