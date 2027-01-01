//! Linked Motes keep in step (#446): what `instep.rs` decides is kept, asked and answered here. The door is
//! `POST /pair/{pid}/sync`, built as the one for downloads (`want_host.rs`): the MAC before anything is opened, each counter
//! once, sealed both ways. The one that has the link asks, and one exchange carries the changes of both.
//!
//! Locks: `nearby`, then the ledger, then the library. The switch is read under the first at every step (`with`), so nothing is
//! told or taken once it is off, the device is removed or sharing with it ended. On the disk the library comes before the
//! ledger: a change counted as had is there.

use crate::{
    instep::{self, Ledger, Message, Taken},
    instep_back::{self, Back},
    library::{now_ms, Lib},
    nearby::{Data, Host, SEAL_EXTRA},
    relay::{Pid, Window64},
    relay_pull::{conflict_ok, Counter},
    remotes::{send_want, RelayErr, Scope, Wanted},
    wants::{seal_request, Door as At, Request},
    App,
};
use axum::{
    body::Body,
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use librqbit::dht::Id20;
use serde_json::{json, Value};
use std::{
    collections::{BTreeSet, HashMap},
    net::{IpAddr, Ipv4Addr},
    path::{Path, PathBuf},
    str::FromStr,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::{watch, Notify, OwnedSemaphorePermit, Semaphore};

pub const SYNC: &str = "/pair/{pid}/sync";
/// Requests being answered, of all pairs. Of one pair one.
const IN_FLIGHT: usize = 4;
/// Requests of one pair in a minute.
const A_MINUTE: u32 = 300;
/// How long a request may take to arrive.
const BODY_WITHIN: Duration = Duration::from_secs(20);
/// One message there and its answer, over every address.
const WITHIN: Duration = Duration::from_secs(30);
/// Messages of one exchange. What is left goes with the next.
const ROUNDS: usize = 100;
const TICK: Duration = Duration::from_secs(5);
/// From a change here to the next exchange, and without one.
const SOON: Duration = Duration::from_secs(10);
const EVERY: Duration = Duration::from_secs(60);
/// After one that failed, doubled each time, up to `RARELY`.
const AGAIN: Duration = Duration::from_secs(30);
const RARELY: Duration = Duration::from_secs(900);
/// A change is written so long after it at most; that there was nothing new, much more rarely.
const SAVE: Duration = Duration::from_secs(10);
const SAVE_LAST: Duration = Duration::from_secs(600);

/// How the last exchange that this Mote began went.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Went {
    Not,
    Well,
    Silent,
    /// It says no: not turned on there, or a version that cannot.
    Refused,
    Clock,
    Bad,
}

impl Went {
    fn word(self) -> &'static str {
        match self {
            Went::Not => "never",
            Went::Well => "ok",
            Went::Silent => "silent",
            Went::Refused => "refused",
            Went::Clock => "clock",
            Went::Bad => "bad",
        }
    }
}

/// How long until the next try after so many that failed.
fn again_after(fails: u32) -> Duration {
    (AGAIN * 2u32.pow(fails.saturating_sub(1).min(5))).min(RARELY)
}

/// A Mote that this one asks, in this run.
struct There {
    pid: String,
    counter: Mutex<Counter>,
    /// Where it answered last.
    at: Mutex<Option<Ipv4Addr>>,
    turn: Mutex<Turn>,
    busy: tokio::sync::Mutex<()>,
}

struct Turn {
    went: Went,
    fails: u32,
    next: Instant,
}

/// The door, per pair.
struct Visits {
    window: Window64,
    one: Arc<Semaphore>,
    minute: u64,
    count: u32,
}

#[derive(Default)]
struct Kept {
    /// `None`: with nobody. Then there is no file either.
    ledger: Option<Ledger>,
    /// What other Motes removed here.
    back: Back,
    save_by: Option<Instant>,
}

impl Kept {
    fn save_in(&mut self, d: Duration) {
        let at = Instant::now() + d;
        self.save_by = Some(self.save_by.map_or(at, |b| b.min(at)));
    }
}

/// `None` in `App` without a data directory.
pub struct Steps {
    dir: PathBuf,
    kept: Mutex<Kept>,
    /// Held for the whole of a save, before `kept`: the later state is written last.
    saving: Mutex<()>,
    visits: Mutex<HashMap<String, Visits>>,
    all: Arc<Semaphore>,
    epoch: [u8; 8],
    there: Mutex<HashMap<String, Arc<There>>>,
    /// The Motes this one asks now (`Host::id`): an exchange with another one is cut.
    on: watch::Sender<BTreeSet<String>>,
    wake: Notify,
}

/// A device with which it is turned on.
struct Link {
    /// Its name in the ledger: the pair, or, where only this Mote was let in, that link.
    key: String,
    host: Option<Host>,
}

/// The name in the ledger of a Mote that let this one in; `None`: the pair made with it is gone, and with it the switch.
fn host_key<'a>(d: &Data, h: &'a Host) -> Option<&'a str> {
    match &h.pair {
        Some(p) => d.pairs.iter().any(|x| x.pid == *p).then_some(p.as_str()),
        None => Some(&h.id),
    }
}

fn links(d: &Data) -> Vec<Link> {
    let mut out: Vec<Link> = Vec::new();
    for h in d.hosts.iter().filter(|h| h.sync) {
        if let Some(key) = host_key(d, h) {
            out.push(Link {
                key: key.to_string(),
                host: Some(h.clone()),
            });
        }
    }
    for p in d.pairs.iter().filter(|p| p.sync && !p.new) {
        if !out.iter().any(|l| l.key == p.pid) {
            out.push(Link {
                key: p.pid.clone(),
                host: None,
            });
        }
    }
    out
}

fn link_with(d: &Data, key: &str) -> bool {
    links(d).iter().any(|l| l.key == key)
}

impl Steps {
    /// Reads what the last run left. A file that cannot be used is set aside, and the Motes begin anew: that adds, and takes
    /// nothing away.
    pub fn load(dir: &Path, now: u64) -> Steps {
        let there = dir.join(instep::FILE).exists();
        let parse = |b: &[u8]| Ledger::parse_file(b).map(Some);
        let mut ledger = there
            .then(|| crate::share::load_file(dir, instep::FILE, now, parse))
            .flatten()
            .flatten();
        if let Some(l) = &mut ledger {
            l.started();
        }
        let kept = dir.join(instep_back::FILE).exists();
        let back =
            kept.then(|| crate::share::load_file(dir, instep_back::FILE, now, Back::parse_file));
        Steps {
            dir: dir.to_path_buf(),
            kept: Mutex::new(Kept {
                ledger,
                back: back.flatten().unwrap_or_default(),
                save_by: None,
            }),
            saving: Mutex::default(),
            visits: Mutex::default(),
            all: Arc::new(Semaphore::new(IN_FLIGHT)),
            epoch: rand::random(),
            there: Mutex::default(),
            on: watch::Sender::default(),
            wake: Notify::new(),
        }
    }

    fn there(&self, h: &Host) -> Arc<There> {
        let mut all = self.there.lock().unwrap();
        if all.get(&h.id).is_none_or(|t| t.pid != h.pid) {
            let t = There {
                pid: h.pid.clone(),
                counter: Mutex::default(),
                at: Mutex::default(),
                turn: Mutex::new(Turn {
                    went: Went::Not,
                    fails: 0,
                    next: Instant::now(),
                }),
                busy: Default::default(),
            };
            all.insert(h.id.clone(), Arc::new(t));
        }
        all[&h.id].clone()
    }

    /// Something changed here: whoever answered last time hears of it soon.
    fn changed(&self) {
        let by = Instant::now() + SOON;
        for t in self.there.lock().unwrap().values() {
            let mut t = t.turn.lock().unwrap();
            if t.fails == 0 {
                t.next = t.next.min(by);
            }
        }
    }

    /// A request whose MAC passed: a counter above all before it under this run's epoch, then a place.
    fn admit(
        &self,
        r: &Request,
        ms: u64,
    ) -> Result<(OwnedSemaphorePermit, OwnedSemaphorePermit), Option<Value>> {
        let mut all = self.visits.lock().unwrap();
        let new = || Visits {
            window: Window64::new(self.epoch),
            one: Arc::new(Semaphore::new(1)),
            minute: 0,
            count: 0,
        };
        let v = all.entry(r.pid.as_str().to_string()).or_insert_with(new);
        // only a new highest: one asks at a time, and a request that comes after a later one was held back or is a copy
        if r.counter < v.window.next() || !v.window.admit(&r.epoch, r.counter) {
            let epoch = crate::nearby::hex(&self.epoch);
            return Err(Some(json!({ "epoch": epoch, "next": v.window.next() })));
        }
        if v.minute != ms / 60_000 {
            (v.minute, v.count) = (ms / 60_000, 0);
        }
        v.count += 1;
        if v.count > A_MINUTE {
            return Err(None);
        }
        let one = v.one.clone().try_acquire_owned().map_err(|_| None)?;
        let all = self.all.clone().try_acquire_owned().map_err(|_| None)?;
        Ok((one, all))
    }

    /// With whom it is on, after any change to that.
    fn set(&self, d: &Data, lib: &crate::library::Library) {
        let links = links(d);
        let keys: BTreeSet<String> = links.iter().map(|l| l.key.clone()).collect();
        let hosts: Vec<&Host> = links.iter().filter_map(|l| l.host.as_ref()).collect();
        let ids: BTreeSet<String> = hosts.iter().map(|h| h.id.clone()).collect();
        self.there.lock().unwrap().retain(|id, t| {
            let same = |h: &&Host| h.id == *id && h.pid == t.pid;
            hosts.iter().any(same)
        });
        // as long as the pair, on or off: else what it once sent would count again. Without the pair its key is gone
        let pair = |id: &String| d.pairs.iter().any(|p| p.pid == *id);
        self.visits.lock().unwrap().retain(|id, _| pair(id));
        let mut k = self.kept.lock().unwrap();
        // a device that had two names has one now (`Nearby::join`): what is known under the other goes with it, also when
        // the last run ended before this was written
        let mut joined = false;
        for h in &d.hosts {
            if let Some(key) = host_key(d, h).filter(|k| *k != h.id) {
                k.back.join(&h.id, key);
                joined |= k.ledger.as_mut().is_some_and(|l| l.join(&h.id, key));
            }
        }
        k.back.devices(&devices(d));
        lib.with(|lib| k.back.prune(lib, now_ms()));
        if keys.is_empty() {
            (k.ledger, k.save_by) = (None, None);
            let gone = std::fs::remove_file(self.dir.join(instep::FILE));
            if gone.is_err_and(|e| e.kind() != std::io::ErrorKind::NotFound) {
                elogln!("sync.json could not be removed");
            }
        } else {
            if k.ledger.is_none() {
                match Ledger::new() {
                    Ok(l) => k.ledger = Some(l),
                    Err(e) => elogln!("keeping in step: {e}"),
                }
            }
            if let Some(l) = &mut k.ledger {
                let before = l.outline();
                let now = now_ms();
                l.only(&keys, now);
                lib.with(|lib| l.note(lib, None, now));
                if joined || l.outline() != before {
                    k.save_in(Duration::ZERO);
                }
            }
        }
        drop(k);
        self.save_back();
        self.on.send_if_modified(|on| {
            let new = *on != ids;
            *on = ids;
            new
        });
        self.wake.notify_one();
    }

    /// What was removed here, at once: before the library is saved without it.
    fn save_back(&self) {
        let _one = self.saving.lock().unwrap();
        let bytes = {
            let mut k = self.kept.lock().unwrap();
            if !std::mem::take(&mut k.back.new) {
                return;
            }
            k.back.file_bytes()
        };
        let done = match bytes {
            Some(b) => crate::pairing::save_private(&self.dir, instep_back::FILE, &b),
            None => std::fs::remove_file(self.dir.join(instep_back::FILE)),
        };
        if let Some(e) = done
            .err()
            .filter(|e| e.kind() != std::io::ErrorKind::NotFound)
        {
            elogln!("sync-back.json is not saved ({:?})", e.kind());
            self.kept.lock().unwrap().back.new = true;
        }
    }

    /// Writes the ledger when it is time, or now.
    fn save(&self, lib: &crate::library::Library, now: bool) {
        self.save_back();
        let _one = self.saving.lock().unwrap();
        // the bytes first: what the library gets after them is noted again at the next start
        let bytes = {
            let mut k = self.kept.lock().unwrap();
            if k.save_by.is_none_or(|at| !now && at > Instant::now()) {
                return;
            }
            k.save_by = None;
            let Some(l) = &mut k.ledger else { return };
            l.prune(now_ms());
            l.file_bytes()
        };
        let saved = lib.save() && {
            // turned off since: then the file stays away
            let mut k = self.kept.lock().unwrap();
            let on = k.ledger.is_some();
            let done = on.then(|| crate::pairing::save_private(&self.dir, instep::FILE, &bytes));
            if let Some(Err(e)) = done {
                elogln!("sync.json is not saved ({:?})", e.kind());
                k.save_in(SAVE);
            }
            true
        };
        if !saved {
            self.kept.lock().unwrap().save_in(SAVE);
        }
    }
}

/// The ledger and the library, for as long as it is on with `key` and no longer.
fn with<R>(app: &App, key: &str, f: impl FnOnce(&mut Ledger, &mut Lib, &Back) -> R) -> Option<R> {
    let (s, lib) = (app.instep.as_ref()?, app.library.as_ref()?);
    let n = app.nearby.as_ref()?.lock().unwrap();
    if !link_with(&n.data, key) {
        return None;
    }
    let mut k = s.kept.lock().unwrap();
    let Kept { ledger, back, .. } = &mut *k;
    let l = ledger.as_mut().filter(|l| l.is_on(key))?;
    let (before, rev) = (l.outline(), l.rev());
    let (out, again) = lib.with(|lib| (f(l, lib, back), back.here(lib)));
    let gone = l.removed();
    let (changed, new) = (l.outline() != before, l.rev() != rev);
    k.save_in(if changed { SAVE } else { SAVE_LAST });
    let out_of = !gone.is_empty();
    k.back.keep(key, gone, now_ms());
    drop(k);
    drop(n);
    if out_of {
        s.save_back();
    }
    // what came back from there is not kept any more, once the library is on the disk with it
    if again && lib.save() {
        let mut k = s.kept.lock().unwrap();
        lib.with(|lib| k.back.prune(lib, now_ms()));
        drop(k);
        s.save_back();
    }
    if new {
        s.changed(); // a third Mote hears of it too
    }
    Some(out)
}

/// Of `ids`, what this Mote may be told: what its list here shows it anyway, and what is known not to be private. Never
/// what another Mote asked for without its being shown to others.
fn tellable(app: &App, key: &str, ids: BTreeSet<String>) -> BTreeSet<String> {
    let paired = app.nearby.as_ref().is_some_and(|n| {
        let n = n.lock().unwrap();
        n.data.pairs.iter().any(|p| p.pid == key)
    });
    let hidden = crate::want_host::hidden(app, paired.then_some(key));
    let ids = ids
        .into_iter()
        .filter_map(|h| Some((Id20::from_str(&h).ok()?, h)));
    let ids: Vec<(Id20, String)> = ids.filter(|(id, _)| !hidden.contains(id)).collect();
    let listed: BTreeSet<String> = if paired && crate::want_host::shared(app) {
        let index = app.store.index.lock().unwrap();
        let there = ids.iter().filter(|(_, h)| index.torrents.contains_key(h));
        there.map(|(_, h)| h.clone()).collect()
    } else {
        BTreeSet::new()
    };
    let may = ids
        .into_iter()
        .filter(|(id, h)| listed.contains(h) || !app.store.private_of(&app.session, *id));
    may.map(|(_, h)| h).collect()
}

/// Takes `m`, if there is one, and makes the next message. -> what came of `m`, the message, and whether there is more
/// after it. `None`: it is off.
fn turn(app: &App, key: &str, m: Option<&Message>, ends: bool) -> Option<(Taken, Value, bool)> {
    let ids = with(app, key, |l, lib, _| {
        l.note(lib, None, now_ms());
        l.asks(lib, key, m)
    })?;
    let may = tellable(app, key, ids);
    with(app, key, |l, lib, back| {
        let (now, tell) = (now_ms(), |h: &str| may.contains(h));
        let taken = match m {
            Some(m) => l.take(lib, back, key, m, &tell, now),
            None => Taken::Yes,
        };
        // to one whose clock is wrong nothing is told, and nothing to one that has not said that it is on there too
        let hello = taken != Taken::Yes || (m.is_none() && l.is_new(key));
        let (v, more) = l.message(lib, key, &tell, hello, now)?;
        let all = m.is_some_and(|m| !m.more) && !more && v["recs"] == json!([]);
        if ends && all && taken == Taken::Yes {
            l.done(key, now);
        }
        Some((taken, v, more || hello))
    })?
    .filter(|(t, ..)| *t != Taken::Off)
}

fn empty(code: StatusCode) -> Response {
    code.into_response()
}

/// One request of a pair, after `share_guard`. Every refusal before its MAC is the same empty 404.
pub async fn answer(
    app: Arc<App>,
    from: IpAddr,
    pid: String,
    query: Option<String>,
    body: Body,
) -> Response {
    let nothing = || empty(StatusCode::NOT_FOUND);
    let (Some(s), Some(cell)) = (&app.instep, &app.nearby) else {
        return nothing();
    };
    // with the switch off not even the body is read
    if !link_with(&cell.lock().unwrap().data, &pid) {
        return nothing();
    }
    let read = axum::body::to_bytes(body, At::Sync.body_max() + SEAL_EXTRA);
    let Ok(Ok(sealed)) = tokio::time::timeout(BODY_WITHIN, read).await else {
        return nothing();
    };
    let Some((r, mac)) = Request::parse(At::Sync, &pid, query.as_deref(), &sealed) else {
        return nothing();
    };
    let Ok(secret) = cell.lock().unwrap().check_sync(&r, &mac) else {
        return nothing();
    };
    let say = |code: StatusCode, v: &Value| match r.seal_answer(&secret, code.as_u16(), v) {
        Some(b) => {
            let kind = HeaderValue::from_static("application/octet-stream");
            (code, [(header::CONTENT_TYPE, kind)], b).into_response()
        }
        None => empty(StatusCode::INTERNAL_SERVER_ERROR),
    };
    let places = match s.admit(&r, crate::api::mono(&app)) {
        Ok(p) => p,
        Err(Some(next)) => return say(StatusCode::CONFLICT, &next),
        Err(None) => return empty(StatusCode::TOO_MANY_REQUESTS),
    };
    if crate::api::share_port(&app).is_none() {
        return nothing(); // stopped meanwhile
    }
    cell.lock().unwrap().note_use(&pid, crate::api::now(), from);
    let Some(m) = r.open_body(&secret, &sealed).and_then(|b| instep::read(&b)) else {
        return say(StatusCode::BAD_REQUEST, &json!({ "v": 1 }));
    };
    let a = app.clone();
    let done = tokio::task::spawn_blocking(move || {
        let _places = places;
        turn(&a, &pid, Some(&m), true)
    });
    match done.await {
        Ok(Some((_, v, _))) => say(StatusCode::OK, &v),
        Ok(None) => nothing(),
        Err(_) => empty(StatusCode::INTERNAL_SERVER_ERROR),
    }
}

impl There {
    /// One message there, and what came back, opened.
    async fn send(&self, scope: Scope, h: &Host, plain: &[u8]) -> Result<Vec<u8>, Went> {
        let end = Instant::now() + WITHIN;
        let pid = Pid::parse(&h.pid).ok_or(Went::Bad)?;
        let ts = crate::nearby::ifaces().map(|i| crate::nearby::tailscale_ip(&i).is_some());
        // a 409 says its epoch, which changes when it starts
        for _ in 0..3 {
            let sealed = || {
                let (epoch, c) = self.counter.lock().unwrap().take()?;
                seal_request(At::Sync, &h.secret, pid, epoch, c, plain)
            };
            let first = *self.at.lock().unwrap();
            let left = end.saturating_duration_since(Instant::now());
            let got = send_want(scope, h, ts, first, sealed, left).await;
            match got {
                Ok(Wanted::Opened(status, b, from)) => {
                    *self.at.lock().unwrap() = Some(from);
                    match status {
                        200 => return Ok(b),
                        409 => {
                            let (epoch, next) = conflict_ok(&b).ok_or(Went::Bad)?;
                            self.counter.lock().unwrap().learn(epoch, next);
                        }
                        _ => return Err(Went::Bad),
                    }
                }
                Ok(Wanted::Bare(404)) | Err(RelayErr::Refused) => return Err(Went::Refused),
                Ok(Wanted::Bare(429)) | Err(RelayErr::Unreachable | RelayErr::Blocked) => {
                    return Err(Went::Silent)
                }
                // a version from before this answers 405 or another page of its own
                Ok(Wanted::Bare(_)) | Err(RelayErr::BadAnswer) => return Err(Went::Refused),
            }
        }
        Err(Went::Bad)
    }
}

async fn blocking<T: Send + 'static>(
    app: &Arc<App>,
    f: impl FnOnce(&App) -> Option<T> + Send + 'static,
) -> Result<T, Went> {
    let app = app.clone();
    let done = tokio::task::spawn_blocking(move || f(&app)).await;
    done.ok().flatten().ok_or(Went::Not)
}

/// Both say what the other does not have, until there is nothing left.
async fn exchange(
    app: &Arc<App>,
    scope: Scope,
    h: &Host,
    key: &str,
    t: &There,
) -> Result<(), Went> {
    let k = key.to_string();
    let (_, mut next, mut more) = blocking(app, move |a| turn(a, &k, None, false)).await?;
    for _ in 0..ROUNDS {
        let b = t.send(scope, h, next.to_string().as_bytes()).await?;
        let m = instep::read(&b).ok_or(Went::Bad)?;
        let last = !more && !m.more && !m.says();
        let k = key.to_string();
        let (taken, v, left) = blocking(app, move |a| turn(a, &k, Some(&m), last)).await?;
        match taken {
            Taken::Clock => return Err(Went::Clock),
            _ if last && v["recs"] == json!([]) => return Ok(()),
            _ => (next, more) = (v, left),
        }
    }
    Ok(())
}

/// One exchange with `h`, unless one is under way; cut at once when it is turned off.
async fn visit(app: Arc<App>, scope: Scope, h: Host, key: String) {
    let Some(s) = &app.instep else { return };
    let t = s.there(&h);
    let Ok(_one) = t.busy.try_lock() else { return };
    let mut on = s.on.subscribe();
    let off = async {
        let _ = on.wait_for(|on| !on.contains(&h.id)).await;
    };
    let went = tokio::select! {
        biased;
        _ = off => return,
        w = exchange(&app, scope, &h, &key, &t) => w,
    };
    let mut turn = t.turn.lock().unwrap();
    match went {
        Ok(()) => {
            (turn.went, turn.fails) = (Went::Well, 0);
            turn.next = Instant::now() + EVERY;
        }
        Err(w) => {
            turn.went = w;
            turn.fails = turn.fails.saturating_add(1);
            turn.next = Instant::now() + again_after(turn.fails);
        }
    }
}

/// Asks whoever is due. -> is there anybody at all?
fn step(app: &Arc<App>, scope: Scope) -> bool {
    let (Some(s), Some(lib), Some(cell)) = (&app.instep, &app.library, &app.nearby) else {
        return false;
    };
    let links = links(&cell.lock().unwrap().data);
    let any = !links.is_empty();
    for l in links {
        let Some(h) = l.host else { continue };
        let due = s.there(&h).turn.lock().unwrap().next <= Instant::now();
        if due {
            tokio::spawn(visit(app.clone(), scope, h, l.key));
        }
    }
    s.save(lib, false);
    any
}

/// Runs for as long as the bridge. With nobody there is no timer.
pub async fn run(app: Arc<App>) {
    let Some(s) = app.instep.clone() else { return };
    loop {
        let any = step(&app, Scope::Lan);
        tokio::select! {
            _ = tokio::time::sleep(TICK), if any => {}
            _ = s.wake.notified() => {}
        }
    }
}

/// After any change to a pair, a link, the switch, and at a start.
pub fn follow(app: &App) {
    if let (Some(s), Some(lib), Some(cell)) = (&app.instep, &app.library, &app.nearby) {
        let n = cell.lock().unwrap();
        s.set(&n.data, lib);
    }
}

pub fn save_at_exit(app: &App) {
    if let (Some(s), Some(lib)) = (&app.instep, &app.library) {
        s.save(lib, true);
    }
}

/// A page's changes to the library. While it is on they are noted with what that page had read (`seen`).
pub fn push(app: &App, lib: &crate::library::Library, body: &[u8]) -> Result<Vec<u8>, String> {
    #[derive(serde::Deserialize)]
    struct Seen {
        seen: Option<u64>,
    }
    let Some(s) = &app.instep else {
        return lib.push(body);
    };
    let mut k = s.kept.lock().unwrap();
    let Kept { ledger, back, .. } = &mut *k;
    let Some(l) = ledger.as_mut().filter(|l| l.on()) else {
        let done = lib.push(body);
        lib.with(|lib| back.prune(lib, now_ms()));
        return done;
    };
    let seen = serde_json::from_slice::<Seen>(body)
        .ok()
        .and_then(|s| s.seen);
    let (now, rev) = (now_ms(), l.rev());
    let done = lib.with(|lib| {
        l.note(lib, None, now);
        let done = crate::library::push(lib, body, now);
        l.note(lib, seen, now);
        back.prune(lib, now); // added again by hand
        done.map(|(_, b)| b)
    });
    if l.rev() != rev {
        k.save_in(SAVE);
        drop(k);
        s.changed();
    }
    done
}

// ---- the owner's page ----

/// Every device, turned on or not: a pair, or a link without one.
fn devices(d: &Data) -> BTreeSet<String> {
    let alone = |h: &&Host| host_key(d, h).is_none_or(|k| k == h.id);
    let hosts = d.hosts.iter().filter(alone).map(|h| h.id.clone());
    d.pairs.iter().map(|p| p.pid.clone()).chain(hosts).collect()
}

/// Every device that can keep in step.
pub fn view(app: &App) -> Option<Value> {
    app.library.as_ref()?;
    let s = app.instep.as_ref()?;
    let n = app.nearby.as_ref()?.lock().unwrap();
    let k = s.kept.lock().unwrap();
    let shown = |key: &str| k.ledger.as_ref().map(|l| l.shown(key)).unwrap_or_default();
    let went = |h: &Host| {
        let all = s.there.lock().unwrap();
        all.get(&h.id)
            .map_or(Went::Not, |t| t.turn.lock().unwrap().went)
    };
    let row = |id: &str, key: &str, name: &str, on: bool, new: bool, asks: Option<Went>| {
        let x = if on { shown(key) } else { Default::default() };
        let went = match asks {
            Some(w) => w,
            None if x.last > 0 => Went::Well,
            None => Went::Not,
        };
        let state = if on { went.word() } else { "off" };
        json!({ "id": id, "name": name, "on": on, "new": new, "state": state, "asks": asks.is_some(),
                "last": x.last / 1000, "waits": x.waits, "kept": x.untold, "full": x.full,
                "removed": k.back.count(key) })
    };
    let d = &n.data;
    let mut rows = Vec::new();
    for p in &d.pairs {
        let host = d.hosts.iter().find(|h| h.pair.as_ref() == Some(&p.pid));
        let asks = host.filter(|h| h.sync).map(went);
        let on = p.sync && !p.new;
        rows.push(row(&p.pid, &p.pid, &p.name, on, p.new, asks));
    }
    for h in &d.hosts {
        let key = host_key(d, h);
        if key.is_none_or(|k| k == h.id) {
            let on = h.sync && key.is_some();
            rows.push(row(&h.id, &h.id, &h.name, on, false, Some(went(h))));
        }
    }
    Some(json!({ "devices": rows }))
}

/// What the device `id` removed here comes back, as a change made here: every Mote in step hears of it. -> did all of it fit?
/// `None`: no such device.
pub fn put_back(app: &App, id: &str) -> Option<bool> {
    let (s, lib) = (app.instep.as_ref()?, app.library.as_ref()?);
    {
        let n = app.nearby.as_ref()?.lock().unwrap();
        devices(&n.data).get(id)?;
    }
    let now = now_ms();
    let mut k = s.kept.lock().unwrap();
    let Kept { ledger, back, .. } = &mut *k;
    let mut ledger = ledger.as_mut().filter(|l| l.on());
    if ledger.is_none() {
        back.added(id, now);
    }
    let all = lib.with(|lib| {
        if let Some(l) = &mut ledger {
            l.note(lib, None, now);
        }
        let all = back.put(lib, id, now);
        if let Some(l) = &mut ledger {
            let read = lib.rev;
            l.note(lib, Some(read), now);
        }
        all
    });
    if ledger.is_some() {
        k.save_in(SAVE);
    }
    drop(k);
    s.changed();
    if lib.save() {
        s.save_back(); // only now is it in the library on the disk
    }
    Some(all)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::want_ask::tests::host_at;

    fn data(pairs: &[(&str, bool, bool)]) -> Data {
        let pair = |(pid, sync, new): &(&str, bool, bool)| {
            json!({ "pid": pid, "secret": "07".repeat(32), "name": "Desk", "bid": "1".repeat(16),
                    "ip": "192.168.1.9", "made": 1, "stream": true, "new": new, "sync": sync })
        };
        let mut v: Value = serde_json::from_slice(&Data::default().file_bytes()).unwrap();
        v["pairs"] = pairs.iter().map(pair).collect();
        v["bid"] = "2".repeat(16).into();
        Data::parse_file(v.to_string().as_bytes()).unwrap()
    }

    #[test]
    fn it_is_on_only_with_whom_it_was_turned_on() {
        let mut d = data(&[
            ("p0000001", true, false),
            ("p0000002", false, false),
            ("p0000003", true, true),
        ]);
        assert_eq!(d.pairs.len(), 3);
        let host = |id: &str, pair: Option<&str>, sync| Host {
            id: id.into(),
            pair: pair.map(str::to_string),
            sync,
            ..host_at(1, [7; 32], "p0000009")
        };
        d.hosts = vec![
            host("both", Some("p0000001"), true),
            host("off", Some("p0000002"), false),
            host("only", None, true),
            // the pair that was made with it was taken away
            host("left", Some("p0000008"), true),
        ];
        let on: Vec<(String, Option<String>)> = links(&d)
            .into_iter()
            .map(|l| (l.key, l.host.map(|h| h.id)))
            .collect();
        let row = |k: &str, h: &str| (k.to_string(), Some(h.to_string()));
        assert_eq!(on, [row("p0000001", "both"), row("only", "only")]);
        assert!(link_with(&d, "p0000001"));
        for no in ["p0000002", "p0000003", "both", "left", ""] {
            assert!(!link_with(&d, no), "{no}");
        }
    }

    #[test]
    fn one_that_does_not_answer_is_asked_more_and_more_rarely() {
        let s: Vec<u64> = (1..=8).map(|n| again_after(n).as_secs()).collect();
        assert_eq!(s, [30, 60, 120, 240, 480, 900, 900, 900]);
        assert_eq!(again_after(u32::MAX), RARELY);
    }

    #[test]
    fn each_request_counts_once_one_at_a_time_and_so_many_a_minute() {
        let s = Steps::load(Path::new("nowhere"), 0);
        let r = |epoch, counter| Request {
            door: At::Sync,
            pid: Pid::parse("p0000001").unwrap(),
            epoch,
            counter,
            nonce: [0; 12],
            body_sha: [0; 32],
        };
        let next =
            |x: Result<_, Option<Value>>| x.map(|_| ()).unwrap_err().map(|v| v["next"].clone());
        assert_eq!(
            next(s.admit(&r([0; 8], 0), 0)),
            Some(json!(0)),
            "another run"
        );
        let one = s.admit(&r(s.epoch, 0), 0).unwrap();
        assert_eq!(next(s.admit(&r(s.epoch, 0), 0)), Some(json!(1)));
        assert_eq!(next(s.admit(&r(s.epoch, 1), 0)), None, "one is under way");
        drop(one);
        for n in 2..=u64::from(A_MINUTE) - 1 {
            assert!(s.admit(&r(s.epoch, n), 5).is_ok(), "{n}");
        }
        assert_eq!(next(s.admit(&r(s.epoch, 999), 59_999)), None);
        assert!(s.admit(&r(s.epoch, 1000), 60_000).is_ok());
        // held back on the way and brought later: never used, and too late all the same
        let late = next(s.admit(&r(s.epoch, 998), 60_001));
        assert_eq!(late, Some(json!(1001)));
    }
}

/// Two whole bridges in one process, one asking the other's own share routes on 127.0.0.1.
#[cfg(test)]
#[cfg(not(windows))]
mod with_two {
    use super::*;
    use crate::{
        library::Library,
        nearby::{FetchSet, Nearby},
        want_ask::tests::host_at,
    };
    use axum::http::Request as Http;
    use tower::ServiceExt;

    const PID: &str = "p0000001";
    const SECRET: [u8; 32] = [7; 32];
    const PORT: u16 = 8765;

    fn id(n: usize) -> String {
        format!("{n:040x}")
    }
    fn item(n: usize) -> Value {
        let now = now_ms();
        json!({ "h": id(n), "u": now, "n": format!("Film {n}"), "size": 5, "added": now })
    }

    async fn app(name: &str, d: Data) -> (PathBuf, Arc<App>) {
        let dir = std::env::temp_dir().join(format!("mote-instep-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let index = dir.join("index");
        std::fs::create_dir_all(&index).unwrap();
        let mut app = crate::store::test_support::test_app(&dir, u64::MAX).await;
        let a = Arc::get_mut(&mut app).unwrap();
        a.shares = Some(Mutex::new(crate::share::Shares {
            on: true,
            ..Default::default()
        }));
        a.nearby = Some(Mutex::new(Nearby::new(d).unwrap().0));
        a.library = Some(Library::open(&index, 1).unwrap());
        a.instep = Some(Arc::new(Steps::load(&index, 1)));
        let none = tokio::spawn(async {});
        *app.share_listener.lock().unwrap() = Some((PORT, none));
        follow(&app);
        (dir, app)
    }

    /// The one that is asked, and the one that asks. Both know that the items 1 to 9 are not private.
    async fn two(name: &str) -> [(PathBuf, Arc<App>); 2] {
        let mut d = Data::default();
        d.pairs.push(crate::nearby::Pair {
            pid: PID.into(),
            secret: SECRET,
            name: "Laptop".into(),
            bid: "1".repeat(16),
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
        });
        let asked = app(&format!("{name}-a"), d).await;
        let mut d = Data::default();
        d.hosts.push(host_at(door(&asked.1).await, SECRET, PID));
        let asks = app(&format!("{name}-b"), d).await;
        for (_, a) in [&asked, &asks] {
            for n in 1..10 {
                let h = Id20::from_str(&id(n)).unwrap();
                a.store.note_private(h, false);
            }
        }
        [asked, asks]
    }

    const PID2: &str = "p0000002";
    const SECRET2: [u8; 32] = [8; 32];

    /// The same two after a second knock, the other way round: `b` has `a` as "h1" and as the pair `PID2`, `a` has `b` as
    /// "h2" and as the pair `PID`.
    async fn both_ways(name: &str) -> [(PathBuf, Arc<App>); 2] {
        let [a, b] = two(name).await;
        let bid = |x: &App| x.nearby.as_ref().unwrap().lock().unwrap().data.bid.clone();
        let (bid_a, bid_b) = (bid(&a.1), bid(&b.1));
        let port = door(&b.1).await;
        {
            let mut n = a.1.nearby.as_ref().unwrap().lock().unwrap();
            n.data.pairs[0].bid = bid_b.clone();
            let mut h = host_at(port, SECRET2, PID2);
            (h.id, h.bid) = ("h2".into(), bid_b);
            n.data.hosts.push(h);
        }
        {
            let p = a.1.nearby.as_ref().unwrap().lock().unwrap().data.pairs[0].clone();
            let mut n = b.1.nearby.as_ref().unwrap().lock().unwrap();
            n.data.hosts[0].bid = bid_a.clone();
            n.data.pairs.push(crate::nearby::Pair {
                pid: PID2.into(),
                secret: SECRET2,
                bid: bid_a,
                ..p
            });
        }
        follow(&a.1);
        follow(&b.1);
        [a, b]
    }

    /// Reads the other one's list, as the page lets it, and looks whether it is a pair.
    async fn reads_list(app: &Arc<App>) {
        let h = app.nearby.as_ref().unwrap().lock().unwrap().data.hosts[0].clone();
        let t = Duration::from_secs(10);
        let got = crate::remotes::fetch_sealed(Scope::TestLoopback, &h, None, None, t).await;
        crate::api::join_device(app, &h, &got.unwrap().0);
    }

    fn rows(app: &App) -> usize {
        view(app).unwrap()["devices"].as_array().unwrap().len()
    }

    async fn post(app: &Arc<App>, uri: &str, body: Vec<u8>) -> (StatusCode, Vec<u8>) {
        send(app, "POST", uri, body).await
    }

    async fn send(app: &Arc<App>, method: &str, uri: &str, body: Vec<u8>) -> (StatusCode, Vec<u8>) {
        let ends = crate::share::Ends {
            peer: ([127, 0, 0, 1], 40_000).into(),
            local: ([127, 0, 0, 1], PORT).into(),
        };
        let r = Http::builder()
            .method(method)
            .uri(uri)
            .header(header::HOST, format!("192.168.1.2:{PORT}"))
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .extension(axum::extract::ConnectInfo(ends))
            .body(Body::from(body))
            .unwrap();
        let r = crate::api::share_router(app.clone())
            .oneshot(r)
            .await
            .unwrap();
        let code = r.status();
        let b = axum::body::to_bytes(r.into_body(), 1 << 20).await.unwrap();
        (code, b.to_vec())
    }

    async fn door(app: &Arc<App>) -> u16 {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let a = app.clone();
        type Asked = (axum::http::Method, axum::http::Uri);
        let r = axum::Router::new().fallback(move |(m, u): Asked, b: axum::body::Bytes| {
            let a = a.clone();
            async move { send(&a, m.as_str(), &u.to_string(), b.to_vec()).await }
        });
        tokio::spawn(async move { axum::serve(l, r).await.unwrap() });
        port
    }

    fn set(app: &App, who: &str, on: bool) {
        let done = {
            let mut n = app.nearby.as_ref().unwrap().lock().unwrap();
            n.set_sync(who, on, |_| Ok::<_, ()>(()))
        };
        assert_eq!(done, Ok(FetchSet::Done));
        follow(app);
    }

    /// What a page changed after it had read the library. That takes a page more than the millisecond in which the bridge wrote
    /// something from the other Mote; a test does it within one, and at the same `u` the stored document stays.
    fn page(app: &App, docs: &[Value]) {
        let lib = app.library.as_ref().unwrap();
        let last = lib.with(|lib| lib.items.values().map(|i| i.u).max());
        while last.is_some_and(|u| now_ms() <= u) {
            std::thread::sleep(Duration::from_millis(1));
        }
        let body = json!({ "full": false, "items": docs, "seen": lib.rev() });
        let out = push(app, lib, body.to_string().as_bytes()).unwrap();
        let out: Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(out["accepted"], docs.len(), "all of it is newer");
    }

    fn live(app: &App) -> usize {
        app.library.as_ref().unwrap().counts().items
    }

    fn row(app: &App) -> Value {
        view(app).unwrap()["devices"][0].clone()
    }

    async fn asks(app: &Arc<App>) -> String {
        let n = links(&app.nearby.as_ref().unwrap().lock().unwrap().data);
        for l in n {
            let Some(h) = l.host else { continue };
            visit(app.clone(), Scope::TestLoopback, h, l.key).await;
        }
        row(app)["state"].as_str().unwrap().to_string()
    }

    fn file(dir: &Path) -> PathBuf {
        dir.join("index").join(instep::FILE)
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn two_motes_keep_in_step_until_one_of_them_ends_it() {
        let [(da, a), (db, b)] = two("both").await;
        page(&a, &[item(1), item(2), item(3), item(77)]);
        page(&b, &[item(4)]);
        // off, and on with one of them only: nothing is asked, stored or told
        assert!(!step(&b, Scope::TestLoopback));
        assert_eq!(asks(&b).await, "off");
        set(&b, "h1", true);
        assert_eq!(asks(&b).await, "refused");
        assert_eq!((live(&a), live(&b)), (4, 1));
        assert!(!file(&da).exists());
        set(&a, PID, true);
        assert_eq!(asks(&b).await, "ok");
        assert_eq!(
            (live(&a), live(&b)),
            (5, 4),
            "all but the one that may be private"
        );
        let (ra, rb) = (row(&a), row(&b));
        assert_eq!(
            (&ra["state"], &ra["kept"], &ra["waits"]),
            (&json!("ok"), &json!(1), &json!(0))
        );
        assert_eq!((&rb["kept"], &rb["asks"]), (&json!(0), &json!(true)));
        assert!(rb["last"].as_u64().unwrap() > 0 && ra["last"].as_u64().unwrap() > 0);

        // removed on one: gone on the other without a question, and it can be put back on both
        // ahead: the library stamps it with its own now, after what `page` waited for
        let x = |n| json!({ "h": id(n), "u": now_ms() + 1000, "x": 1 });
        page(&a, &[x(1), x(2), x(3), x(4)]);
        assert_eq!(row(&a)["waits"], 4);
        assert_eq!(asks(&b).await, "ok");
        assert_eq!((live(&a), live(&b)), (1, 0));
        assert_eq!(
            (&row(&b)["removed"], &row(&a)["removed"]),
            (&json!(4), &json!(0))
        );
        let back = db.join("index").join(instep_back::FILE);
        assert!(back.exists(), "at once");
        assert_eq!(put_back(&b, "h9"), None);
        // also when it is turned off, or after a start
        set(&b, "h1", false);
        assert_eq!(row(&b)["removed"], 4);
        let again = Steps::load(&db.join("index"), 1);
        assert_eq!(again.kept.lock().unwrap().back.count("h1"), 4);
        set(&b, "h1", true);
        assert_eq!(put_back(&b, "h1"), Some(true));
        assert_eq!((live(&b), &row(&b)["removed"]), (4, &json!(0)));
        assert!(!back.exists());
        assert_eq!(asks(&b).await, "ok");
        assert_eq!((live(&a), live(&b)), (5, 4));
        page(&a, &[x(2), x(3), x(4)]);
        assert_eq!(asks(&b).await, "ok");
        assert_eq!((live(&a), live(&b)), (2, 1));

        // written, and read again by the next run
        save_at_exit(&b);
        assert!(file(&db).exists());
        let again = Steps::load(&db.join("index"), 1);
        assert!(again
            .kept
            .lock()
            .unwrap()
            .ledger
            .as_ref()
            .unwrap()
            .is_on("h1"));

        // taken away there: its file goes at once, both libraries stay, and the other is refused
        save_at_exit(&a);
        let cell = a.nearby.as_ref().unwrap();
        cell.lock()
            .unwrap()
            .unpair(PID, false, |_| Ok::<_, ()>(()))
            .unwrap();
        crate::want_host::pairs_changed(&a);
        assert!(!file(&da).exists());
        page(&b, &[item(5)]);
        assert_eq!(asks(&b).await, "refused");
        assert_eq!((live(&a), live(&b)), (2, 2));
        set(&b, "h1", false);
        assert!(back.exists() && !file(&db).exists() && !step(&b, Scope::TestLoopback));
        for d in [da, db] {
            let _ = std::fs::remove_dir_all(d);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn linked_by_two_knocks_it_is_one_device_with_one_switch() {
        let [(da, a), (db, b)] = both_ways("knocks").await;
        assert_eq!((rows(&a), rows(&b)), (2, 2));
        page(&a, &[item(1)]);
        page(&b, &[item(2)]);
        reads_list(&a).await;
        assert_eq!((rows(&a), rows(&b)), (1, 2));
        reads_list(&b).await;
        assert_eq!((rows(&a), rows(&b)), (1, 1));
        assert_eq!(
            (row(&a)["id"].as_str(), row(&b)["id"].as_str()),
            (Some(PID), Some(PID2))
        );
        // written, and no more than that
        let d = std::fs::read(a.store.dirs.data.join(crate::nearby::FILE)).unwrap();
        let d: Value = serde_json::from_slice(&d).unwrap();
        let h = &d["hosts"][0];
        assert_eq!((&h["pair"], &h["sync"]), (&json!(PID), &json!(false)));
        set(&a, PID, true);
        set(&b, PID2, true);
        assert_eq!((asks(&b).await, asks(&a).await), ("ok".into(), "ok".into()));
        assert_eq!((live(&a), live(&b)), (2, 2));
        assert_eq!(a.instep.as_ref().unwrap().visits.lock().unwrap().len(), 1);
        for d in [da, db] {
            let _ = std::fs::remove_dir_all(d);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn who_only_says_that_it_is_a_device_stays_apart() {
        let [(da, a), (db, b)] = both_ways("claims").await;
        // it has the `bid` of the one that `a` let in, and not its secret
        b.nearby.as_ref().unwrap().lock().unwrap().data.hosts[0].secret = [9; 32];
        set(&a, PID, true);
        reads_list(&a).await;
        assert_eq!(rows(&a), 2);
        let v = view(&a).unwrap();
        let on = |id: &str| {
            let all = v["devices"].as_array().unwrap();
            all.iter().find(|d| d["id"] == id).unwrap()["on"].clone()
        };
        assert_eq!((on(PID), on("h2")), (json!(true), json!(false)));
        for d in [da, db] {
            let _ = std::fs::remove_dir_all(d);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn on_under_both_names_before_it_goes_on_under_one() {
        let [(da, a), (db, b)] = both_ways("names").await;
        page(&a, &[item(1), item(2)]);
        for (x, who) in [(&a, PID), (&a, "h2"), (&b, PID2), (&b, "h1")] {
            set(x, who, true);
        }
        for x in [&b, &a] {
            asks(x).await;
        }
        assert_eq!((live(&a), live(&b)), (2, 2));
        // removed there, and kept under the name by which it came
        page(&a, &[json!({ "h": id(1), "u": now_ms() + 1000, "x": 1 })]);
        asks(&b).await;
        let kept = |x: &App| {
            let v = view(x).unwrap();
            let all = v["devices"].as_array().unwrap();
            all.iter()
                .map(|d| d["removed"].as_u64().unwrap())
                .sum::<u64>()
        };
        assert_eq!((live(&b), kept(&b)), (1, 1));
        // changes that wait on both while they are joined
        page(&a, &[item(3)]);
        page(&b, &[item(4)]);
        for x in [&a, &b] {
            reads_list(x).await;
            assert_eq!((rows(x), row(x)["on"].clone()), (1, json!(true)));
            save_at_exit(x);
        }
        let again = Steps::load(&db.join("index"), 1);
        {
            let k = again.kept.lock().unwrap();
            assert!(
                k.ledger.as_ref().unwrap().is_on(PID2) && !k.ledger.as_ref().unwrap().is_on("h1")
            );
            assert_eq!(k.back.count(PID2), 1);
        }
        assert_eq!((asks(&b).await, asks(&a).await), ("ok".into(), "ok".into()));
        assert_eq!((live(&a), live(&b)), (3, 3));
        assert_eq!(row(&b)["removed"], 1);
        assert_eq!(put_back(&b, PID2), Some(true));
        assert_eq!(asks(&a).await, "ok");
        assert_eq!((live(&a), live(&b)), (4, 4));
        // one press ends it
        set(&b, PID2, false);
        assert!(!step(&b, Scope::TestLoopback));
        for d in [da, db] {
            let _ = std::fs::remove_dir_all(d);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn what_was_removed_there_comes_back_as_it_was() {
        let [(da, a), (db, b)] = two("again").await;
        let mut own = item(1);
        own["ov"] = json!({ "t": "My name" });
        page(&b, &[own]);
        set(&a, PID, true);
        set(&b, "h1", true);
        assert_eq!(asks(&b).await, "ok");
        let x = || json!({ "h": id(1), "u": now_ms() + 1000, "x": 1 });
        let back = db.join("index").join(instep_back::FILE);
        let named = |app: &App| {
            let d = app.library.as_ref().unwrap().one(&id(1)).unwrap();
            serde_json::from_str::<Value>(&d).unwrap()["ov"]["t"] == "My name"
        };
        page(&a, &[x()]);
        assert_eq!(asks(&b).await, "ok");
        assert!(live(&b) == 0 && back.exists());
        // added again there
        std::thread::sleep(Duration::from_millis(5));
        page(&a, &[item(1)]);
        assert_eq!(asks(&b).await, "ok");
        assert!(live(&b) == 1 && named(&b) && !back.exists());
        // removed again, and put back while it is off: that counts once it is on again
        page(&a, &[x()]);
        assert_eq!(asks(&b).await, "ok");
        assert_eq!((live(&a), live(&b)), (0, 0));
        set(&b, "h1", false);
        std::thread::sleep(Duration::from_millis(5));
        assert_eq!(put_back(&b, "h1"), Some(true));
        set(&b, "h1", true);
        assert_eq!(asks(&b).await, "ok");
        assert_eq!((live(&a), live(&b)), (1, 1));
        assert!(named(&b));
        for d in [da, db] {
            let _ = std::fs::remove_dir_all(d);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn one_that_never_answers_is_left_when_it_is_turned_off() {
        let [(da, _), (db, b)] = two("silent").await;
        // it takes the connection and says nothing
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let change = |port: u16| {
            let mut n = b.nearby.as_ref().unwrap().lock().unwrap();
            n.data.hosts[0].port = port;
        };
        change(port);
        set(&b, "h1", true);
        page(&b, &[item(1)]);
        let trying = tokio::spawn({
            let b = b.clone();
            async move { asks(&b).await }
        });
        let _open = l.accept().await.unwrap();
        set(&b, "h1", false);
        let cut = tokio::time::timeout(Duration::from_secs(10), trying).await;
        assert_eq!(cut.unwrap().unwrap(), "off");
        // nobody is there at all
        drop(l);
        let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = free.local_addr().unwrap().port();
        drop(free);
        change(port);
        set(&b, "h1", true);
        assert_eq!(asks(&b).await, "silent");
        assert_eq!((live(&b), row(&b)["waits"].clone()), (1, json!(1)));
        let h = links(&b.nearby.as_ref().unwrap().lock().unwrap().data).remove(0);
        let t = b.instep.as_ref().unwrap().there(&h.host.unwrap());
        assert!(t.turn.lock().unwrap().next > Instant::now() + AGAIN / 2);
        for d in [da, db] {
            let _ = std::fs::remove_dir_all(d);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_door_opens_for_the_pair_alone() {
        let [(da, a), (db, _)] = two("door").await;
        page(&a, &[item(1)]);
        let e = a.instep.as_ref().unwrap().epoch;
        let made = |secret: [u8; 32], e, c: u64, body: &[u8]| {
            let pid = Pid::parse(PID).unwrap();
            let (r, b) = seal_request(At::Sync, &secret, pid, e, c, body).unwrap();
            let h = crate::nearby::hex;
            let tag = r.tag(&secret);
            let q = format!("e={}&c={c}&n={}&m={}", h(&r.epoch), h(&r.nonce), h(&tag));
            (r, b, format!("/pair/{PID}/sync?{q}"))
        };
        let hello = json!({ "v": 1, "now": now_ms(), "id": "a".repeat(16), "have": null, "after": 0,
                            "upto": 0, "more": false, "recs": [] });
        let hello = hello.to_string().into_bytes();
        let (_, b, uri) = made(SECRET, e, 0, &hello);
        assert_eq!(
            post(&a, &uri, b).await,
            (StatusCode::NOT_FOUND, vec![]),
            "off"
        );
        set(&a, PID, true);
        let (_, b, uri) = made([8; 32], e, 0, &hello);
        assert_eq!(post(&a, &uri, b).await, (StatusCode::NOT_FOUND, vec![]));
        let (r, b, uri) = made(SECRET, [0; 8], 0, &hello);
        let (code, got) = post(&a, &uri, b).await;
        assert_eq!(code, StatusCode::CONFLICT);
        assert!(conflict_ok(&r.open_answer(&SECRET, 409, &got).unwrap()).is_some());
        let (r, b, uri) = made(SECRET, e, 1, &hello);
        let (code, got) = post(&a, &uri, b.clone()).await;
        assert_eq!(code, StatusCode::OK);
        let got = r.open_answer(&SECRET, 200, &got).unwrap();
        assert!(instep::read(&got).unwrap().says());
        let again = post(&a, &uri, b.clone()).await.0;
        assert_eq!(again, StatusCode::CONFLICT, "once");
        // also after it was turned off and on again
        set(&a, PID, false);
        set(&a, PID, true);
        assert_eq!(post(&a, &uri, b).await.0, StatusCode::CONFLICT);
        for (c, bad) in [(2, &b"nonsense"[..]), (3, b"{}")] {
            let (r, b, uri) = made(SECRET, e, c, bad);
            let (code, got) = post(&a, &uri, b).await;
            assert_eq!(code, StatusCode::BAD_REQUEST);
            assert!(r.open_answer(&SECRET, 400, &got).is_some());
        }
        let (_, mut b, uri) = made(SECRET, e, 4, &hello);
        b.resize(instep::MESSAGE_MAX + SEAL_EXTRA + 1, 0);
        assert_eq!(post(&a, &uri, b).await.0, StatusCode::NOT_FOUND);
        assert_eq!(live(&a), 1);
        // sharing stopped
        a.share_listener.lock().unwrap().take();
        let (_, b, uri) = made(SECRET, e, 5, &hello);
        assert_eq!(post(&a, &uri, b).await.0, StatusCode::NOT_FOUND);
        for d in [da, db] {
            let _ = std::fs::remove_dir_all(d);
        }
    }
}
