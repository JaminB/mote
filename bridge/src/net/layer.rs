// The layer at work: which networks are on, what was searched and listed, the items, and the one place that fetches their files.
// One lock over all of it, never held over an await.

use super::driver::*;
use super::facts::{ending, largest, sound, Can, Facts};
use super::handles::{random, Asker, Handles, Thing, What};
use super::id::Listed;
use super::item::{self, Bad, Item, Items};
use super::registry::ANY;
use super::rules::{folder_ok, name_ok, query_ok, size_ok, source_ok, FOLDER_FILES, RAW_BYTES};
use super::Remote;
use crate::cache::Mode;
use crate::egress::{Gate, Never, Purpose};
use crate::log;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::sync::watch;
use tokio::task::JoinHandle;

/// Rows of one search, of one source in it, and how many sources.
const ROWS: usize = 2_000;
const ROWS_OF_ONE: usize = 100;
const PEOPLE: usize = 500;
/// Open searches, and how long one is kept after its end.
const SEARCHES: usize = 16;
const SEARCH_KEPT: u64 = 600_000;
const SEARCHES_A_MINUTE: u32 = 20;
/// A search ends after so long, when nothing came lately, and after `SEARCH_MOST` in any case.
const COLLECT: u64 = 10_000;
const QUIET: u64 = 5_000;
const SEARCH_MOST: u64 = 30_000;
/// Memory for what strangers sent.
const MEMORY: usize = if cfg!(target_os = "android") { 32 } else { 64 } * 1024 * 1024;
const LISTING: Duration = Duration::from_secs(30);
/// For the whole list of a folder, when only some of its files were asked for.
const LISTING_ITEM: Duration = Duration::from_secs(10);
const LISTING_FILES: usize = 50_000;
const LISTING_FOLDERS: usize = 5_000;
const LISTINGS: usize = 8;
const LISTING_KEPT: u64 = 120_000;
pub const PAGE: usize = 500;
/// A file that is only played is fetched to its end when it is this small and arrives from its start only.
const FINISH: u64 = 64 * 1024 * 1024;
/// How long a file nobody reads any more goes on.
const LINGER: u64 = 30_000;
/// A source that sends nothing for so long is given up.
const SILENT: Duration = Duration::from_secs(120);
const RETRY_MINUTES: [u64; 4] = [1, 5, 15, 60];
/// Then hourly, for a day.
const RETRIES: u32 = 4 + 24;
/// Files asked of one source at once.
const OF_ONE: usize = 2;
/// A read this far behind a transfer waits for it; one farther on gets its own.
const NEAR: u64 = 8 * 1024 * 1024;

/// What the layer refuses, as its routes answer it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct No(pub u16, pub &'static str, pub Option<u64>);

impl No {
    fn new(code: u16, word: &'static str) -> No {
        No(code, word, None)
    }
}

pub struct Net {
    slots: Vec<Slot>,
    gate: Gate,
    places: Places,
    now: Mutex<State>,
    poke: tokio::sync::Notify,
    clock: Instant,
    /// Time that a test let pass.
    #[cfg(test)]
    pub ahead: std::sync::atomic::AtomicU64,
    /// Without a network too, the work itself is asked: a test compares the two.
    #[cfg(test)]
    pub long_way: std::sync::atomic::AtomicBool,
}

pub struct Places {
    pub cache: PathBuf,
    pub keep: PathBuf,
    /// `None`: nothing is kept over a restart (`--no-cache`).
    pub data: Option<PathBuf>,
}

pub struct Slot {
    pub driver: Arc<dyn Driver>,
    /// Until there are accounts: a test driver's own.
    pub login: Option<Login>,
}

#[derive(Default)]
struct State {
    nets: Vec<Now>,
    handles: Handles,
    searches: HashMap<String, Search>,
    lists: HashMap<String, (Arc<List>, usize, u64)>,
    items: Items,
    live: HashMap<(String, usize), Live>,
}

#[derive(Default)]
struct Now {
    on: bool,
    saved: bool,
    signed: Signed,
    since: u64,
    retry_at: Option<u64>,
    tries: u32,
    me: Option<String>,
    run: Option<JoinHandle<()>>,
    gate: Option<NetGate>,
    /// When it searched.
    asked: VecDeque<u64>,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
enum Signed {
    #[default]
    Out,
    Connecting,
    /// It does not answer; tried again.
    Server,
    Ready,
    Refused,
}

struct Search {
    net: usize,
    rows: Vec<Value>,
    bytes: usize,
    from: HashMap<String, usize>,
    cut: usize,
    begun: u64,
    last: u64,
    ended: Option<u64>,
    says: watch::Sender<u64>,
    run: Option<JoinHandle<()>>,
}

/// A folder's list as it came, whole or cut.
pub struct List {
    pub net: usize,
    pub at: Place,
    pub files: Vec<Found>,
    pub folders: Vec<(String, String, Option<u32>)>,
    pub cut: bool,
}

impl List {
    /// About what it takes in memory.
    fn bytes(&self) -> usize {
        let files: usize = self
            .files
            .iter()
            .map(|f| f.file.name.len() + f.file.folder.len() + 200)
            .sum();
        files + self.folders.iter().map(|f| f.1.len() + 80).sum::<usize>()
    }
}

/// What this run knows of one file beside its record.
struct Live {
    says: watch::Sender<u64>,
    /// Reads that are open: where, and whether they wait.
    reads: HashMap<u64, (u64, bool)>,
    left: u64,
    /// A read began it, so a small one is fetched to its end.
    finish: bool,
    /// Paused while somebody read it: it waits with him. One paused before is fetched when it is played.
    stopped: bool,
    jobs: Vec<Job>,
    next: u64,
    tries: u32,
    try_at: u64,
    failed: Option<&'static str>,
    /// Its check value or its first bytes were wrong, so often.
    wrong: u32,
    busy: bool,
    rate: (u64, u64, u64), // bytes a second, since when, bytes at that time
}

struct Job {
    n: u64,
    at: u64,
    status: &'static str,
    place: Option<u32>,
    run: JoinHandle<()>,
}

impl Default for Live {
    fn default() -> Live {
        Live {
            says: watch::Sender::new(0),
            reads: HashMap::new(),
            left: 0,
            finish: false,
            stopped: false,
            jobs: Vec::new(),
            next: 0,
            tries: 0,
            try_at: 0,
            failed: None,
            wrong: 0,
            busy: false,
            rate: (0, 0, 0),
        }
    }
}

impl Live {
    fn tell(&self) {
        self.says.send_modify(|n| *n += 1);
    }
    fn stop(&mut self) {
        for j in self.jobs.drain(..) {
            j.run.abort();
        }
        self.rate = (0, 0, 0);
    }
}

/// What the rest of the bridge knows at a tick.
pub struct Around<'a> {
    pub starved: bool,
    /// Does a viewing lease name this file?
    pub watched: &'a dyn Fn(&str, usize) -> bool,
    /// This computer's own addresses and ports.
    pub own: &'a dyn Fn() -> Never,
}

/// The bodies of `POST /net/items`, checked for their form only.
pub enum Ask {
    Handles {
        who: Asker,
        folder: Option<String>,
        files: Vec<String>,
        count: usize,
        size: u64,
    },
    Document {
        h: String,
        net: String,
        source: String,
        folder: String,
        k: [u8; 16],
        list: Vec<Listed>,
        select: Vec<usize>,
    },
}

fn unix() -> u64 {
    crate::api::now()
}

impl Net {
    pub fn new(slots: Vec<Slot>, gate: Gate, places: Places) -> Arc<Net> {
        let mut st = State::default();
        for s in slots.iter().filter(|_| ANY) {
            let (on, note) = places.data.as_ref().map_or((false, None), |d| {
                super::settings::load(d, s.driver.facts().id)
            });
            if let Some(n) = note {
                log::line(log::Level::Error, &n);
            }
            st.nets.push(Now {
                on,
                saved: true,
                since: unix(),
                ..Now::default()
            });
        }
        if places.data.is_some() {
            for (h, i) in item::load_all(&places.cache) {
                st.items.insert(h, i);
            }
        }
        Arc::new(Net {
            slots,
            gate,
            places,
            now: Mutex::new(st),
            poke: Default::default(),
            clock: Instant::now(),
            #[cfg(test)]
            ahead: Default::default(),
            #[cfg(test)]
            long_way: Default::default(),
        })
    }

    fn st(&self) -> MutexGuard<'_, State> {
        self.now.lock().unwrap()
    }
    fn ms(&self) -> u64 {
        let ms = self.clock.elapsed().as_millis() as u64;
        #[cfg(test)]
        let ms = ms + self.ahead.load(std::sync::atomic::Ordering::Relaxed);
        ms
    }
    /// Is there a network at all? Every way into a network's work asks this first and answers by itself when there is none, as the
    /// work behind it would (`none_tests`).
    pub fn any(&self) -> bool {
        #[cfg(test)]
        if self.long_way.load(std::sync::atomic::Ordering::Relaxed) {
            return true;
        }
        ANY && !self.slots.is_empty()
    }
    /// How many networks: known to the compiler when none is built in.
    fn count(&self) -> usize {
        if ANY {
            self.slots.len()
        } else {
            0
        }
    }
    pub fn facts(&self, n: usize) -> &'static Facts {
        self.slots[n].driver.facts()
    }
    pub fn slot_of(&self, id: &str) -> Option<usize> {
        (0..self.count()).find(|n| self.facts(*n).id == id)
    }
    pub fn ids(&self) -> Vec<&'static str> {
        (0..self.count()).map(|n| self.facts(n).id).collect()
    }
    pub fn drivers(&self) -> Value {
        let all: Vec<&Facts> = (0..self.count()).map(|n| self.facts(n)).collect();
        json!({ "drivers": all })
    }
    /// Until something may have to begin or end.
    pub async fn poked(&self) {
        self.poke.notified().await;
    }

    // ---- the networks ----

    fn state_word(&self, n: usize, x: &Now, open: bool) -> (&'static str, Option<&'static str>) {
        if !x.on {
            return ("off", None);
        }
        let f = self.facts(n);
        if f.account != super::facts::AccountKind::None && self.slots[n].login.is_none() {
            return ("signed-out", None);
        }
        if !open {
            return ("stopped", Some("gate"));
        }
        match x.signed {
            Signed::Ready => ("ready", None),
            Signed::Refused => ("refused", Some("wrong-password")),
            Signed::Server => ("connecting", Some("server")),
            Signed::Out | Signed::Connecting => ("connecting", None),
        }
    }

    pub fn json(&self) -> Value {
        let (open, via) = self.gate.streams(Purpose::Net);
        let st = self.st();
        let nets: Vec<Value> = (0..self.count())
            .map(|n| {
                let x = &st.nets[n];
                let (state, why) = self.state_word(n, x, open);
                let user = self.slots[n].login.as_ref().map(|l| &l.user);
                json!({
                    "id": self.facts(n).id, "on": x.on, "state": state, "why": why, "since": x.since,
                    "retryAt": x.retry_at, "account": user.map(|u| json!({ "kind": "own", "user": u })), "via": via,
                    "share": { "on": false, "why": null, "saved": x.saved, "files": 0, "folders": 0, "bytes": 0, "left": 0 },
                    "uploads": { "now": 0, "waiting": 0, "slots": 2, "limit": 0 },
                    "listen": { "on": false, "port": null, "open": false },
                })
            })
            .collect();
        json!({ "networks": nets })
    }

    fn ready(&self, n: usize) -> Result<(), No> {
        let (open, _) = self.gate.streams(Purpose::Net);
        match self.state_word(n, &self.st().nets[n], open).0 {
            "ready" => Ok(()),
            word => Err(No::new(409, word)),
        }
    }

    /// Takes effect first and is saved after.
    pub fn turn(self: &Arc<Self>, n: usize, on: bool) {
        {
            let mut st = self.st();
            let x = &mut st.nets[n];
            if x.on != on {
                x.on = on;
                (x.since, x.tries, x.retry_at) = (unix(), 0, None);
            }
            if !on {
                self.end(&mut st, n);
            }
            let id = self.facts(n).id;
            let saved = match &self.places.data {
                Some(d) => super::settings::save(d, id, on).is_ok(),
                None => false,
            };
            st.nets[n].saved = saved;
        }
        self.poke.notify_one();
    }

    /// The sign-in, its searches and its transfers end. What was fetched stays.
    fn end(&self, st: &mut State, n: usize) {
        let id = self.facts(n).id;
        let x = &mut st.nets[n];
        if let Some(r) = x.run.take() {
            r.abort();
            self.slots[n].driver.stop();
        }
        (x.signed, x.gate, x.me) = (Signed::Out, None, None);
        for s in st.searches.values_mut().filter(|s| s.net == n) {
            if let Some(r) = s.run.take() {
                r.abort();
            }
            s.ended.get_or_insert(self.ms());
            s.says.send_modify(|x| *x += 1);
        }
        st.lists.retain(|_, l| l.0.net != n);
        if !st.nets[n].on {
            st.handles.forget(n);
        }
        for ((h, _), l) in st.live.iter_mut() {
            if st.items.get(h).is_some_and(|i| i.net == id) {
                l.stop();
                l.tell();
            }
        }
    }

    fn sign_in(self: &Arc<Self>, st: &mut State, n: usize, never: Never) {
        let gate = NetGate::new(self.gate.clone(), never);
        let x = &mut st.nets[n];
        x.signed = if x.tries == 0 {
            Signed::Connecting
        } else {
            Signed::Server
        };
        x.gate = Some(gate.clone());
        let me = self.clone();
        let (net, g) = (Arc::downgrade(self), gate.clone());
        let up = Up(Box::new(move |s| {
            let Some(net) = net.upgrade() else { return };
            let mut st = net.st();
            let x = &mut st.nets[n];
            match s {
                Said::Ready => {
                    (x.signed, x.tries, x.retry_at, x.since) = (Signed::Ready, 0, None, unix());
                    drop(st);
                    net.poke.notify_one();
                }
                Said::Connecting => x.signed = Signed::Connecting,
                Said::Me(m) => x.me = Some(m),
                Said::SeenAt(ip) => g.never_dial(ip),
            }
        }));
        x.run = Some(tokio::spawn(async move {
            let e = me.slots[n]
                .driver
                .start(me.slots[n].login.clone(), gate, up)
                .await;
            me.slots[n].driver.stop();
            let mut st = me.st();
            // its own task is this one: only forgotten, not cut
            st.nets[n].run = None;
            let on = st.nets[n].on;
            if on {
                me.end(&mut st, n);
            }
            let x = &mut st.nets[n];
            x.since = unix();
            match e {
                NetErr::Refused => x.signed = Signed::Refused,
                NetErr::Closed => {}
                _ => {
                    let wait = [15, 60, 300][(x.tries as usize).min(2)];
                    x.tries += 1;
                    (x.signed, x.retry_at) = (Signed::Server, Some(unix() + wait));
                }
            }
        }));
    }

    /// Everything that begins or ends by itself: sign-ins, transfers, keep moves. Called each second and when poked.
    pub fn tick(self: &Arc<Self>, around: &Around) {
        let (open, _) = self.gate.streams(Purpose::Net);
        let (now, t) = (self.ms(), unix());
        let mut st = self.st();
        for n in 0..self.count() {
            let x = &st.nets[n];
            let (word, _) = self.state_word(n, x, open);
            if !open && (x.run.is_some() || x.signed != Signed::Out) {
                self.end(&mut st, n);
                let x = &mut st.nets[n];
                (x.tries, x.retry_at, x.since) = (0, None, t);
            } else if word == "connecting" && x.run.is_none() && x.retry_at.is_none_or(|r| r <= t) {
                self.sign_in(&mut st, n, (around.own)());
            }
        }
        st.handles.sweep(now);
        st.searches
            .retain(|_, s| s.ended.is_none_or(|e| now - e < SEARCH_KEPT));
        st.lists.retain(|_, l| now < l.2);
        self.fetch(&mut st, open, around);
    }

    // ---- searches ----

    fn memory(st: &State) -> usize {
        let rows: usize = st.searches.values().map(|s| s.bytes).sum();
        let mut seen = HashSet::new();
        let lists = st.lists.values().filter(|l| seen.insert(Arc::as_ptr(&l.0)));
        rows + lists.map(|l| l.0.bytes()).sum::<usize>()
    }

    /// Room for one more: the oldest search that has ended goes first.
    fn room(st: &mut State, most: usize) -> Result<(), No> {
        while st.searches.len() >= SEARCHES || Self::memory(st) >= most {
            let ended = st
                .searches
                .iter()
                .filter_map(|(k, s)| Some((s.ended?, k.clone())));
            let Some((_, k)) = ended.min() else {
                return Err(No::new(503, "busy"));
            };
            st.searches.remove(&k);
        }
        Ok(())
    }

    pub fn search(
        self: &Arc<Self>,
        n: usize,
        who: Asker,
        text: String,
        audio: bool,
    ) -> Result<String, No> {
        let f = self.facts(n);
        if !f.can(Can::Search) {
            return Err(No::new(400, "no-search"));
        }
        if !query_ok(&text) {
            return Err(No::new(400, "query"));
        }
        self.ready(n)?;
        let now = self.ms();
        let mut st = self.st();
        let most = f
            .limits
            .searches_a_minute
            .unwrap_or(SEARCHES_A_MINUTE)
            .min(SEARCHES_A_MINUTE);
        let asked = &mut st.nets[n].asked;
        while asked.front().is_some_and(|t| now - t >= 60_000) {
            asked.pop_front();
        }
        if asked.len() >= most as usize {
            let wait = asked
                .front()
                .map_or(60, |t| (60_000 - (now - t)).div_ceil(1000));
            return Err(No(429, "limit", Some(wait)));
        }
        Self::room(&mut st, MEMORY)?;
        st.nets[n].asked.push_back(now);
        let sid = format!("ns_{}", random());
        let (net, key) = (Arc::downgrade(self), sid.clone());
        let rows = Rows(Box::new(move |f: Found| match net.upgrade() {
            Some(net) => net.found(&key, &who, f, audio),
            None => Push::Closed,
        }));
        let (me, key) = (self.clone(), sid.clone());
        let run = tokio::spawn(async move {
            let q = Query { text, audio };
            let driver = me.slots[n].driver.clone();
            let collect = me
                .facts(n)
                .limits
                .collect
                .map_or(COLLECT, |s| u64::from(s) * 1000);
            let over = async {
                loop {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    let st = me.st();
                    let Some(s) = st.searches.get(&key) else {
                        return;
                    };
                    let (age, quiet) = (me.ms() - s.begun, me.ms() - s.last);
                    if age >= SEARCH_MOST || (age >= collect && quiet >= QUIET) {
                        return;
                    }
                }
            };
            tokio::select! {
                _ = driver.search(&q, rows) => {}
                _ = over => {}
            }
            me.search_ended(&key);
        });
        st.searches.insert(
            sid.clone(),
            Search {
                net: n,
                rows: Vec::new(),
                bytes: 0,
                from: HashMap::new(),
                cut: 0,
                begun: now,
                last: now,
                ended: None,
                says: watch::Sender::new(0),
                run: Some(run),
            },
        );
        Ok(sid)
    }

    fn search_ended(&self, sid: &str) {
        let now = self.ms();
        if let Some(s) = self.st().searches.get_mut(sid) {
            s.ended.get_or_insert(now);
            s.run = None;
            s.says.send_modify(|n| *n += 1);
        }
    }

    /// Does a row pass the limits? Its numbers cleaned.
    fn row_ok(&self, n: usize, f: &mut Found) -> bool {
        let facts = self.facts(n);
        let r = &f.file;
        let parts = self.slots[n].driver.parts(&r.folder);
        f.audio = f.audio.clean();
        source_ok(&r.source, facts.name_form.as_ref())
            && folder_ok(&r.folder, &parts)
            && name_ok(&r.name)
            && r.raw.as_ref().is_none_or(|b| b.len() <= RAW_BYTES)
            && size_ok(r.size, largest(facts.kinds, &r.name))
    }

    fn mine(&self, x: &Now, n: usize, source: &str) -> bool {
        let same = |m: &String| self.slots[n].driver.same_source(m, source);
        x.me.as_ref().is_some_and(same)
    }

    fn found(&self, sid: &str, who: &Asker, mut f: Found, audio: bool) -> Push {
        let now = self.ms();
        let mut st = self.st();
        let Some((n, full)) = st
            .searches
            .get(sid)
            .filter(|s| s.ended.is_none())
            .map(|s| (s.net, s.rows.len() >= ROWS))
        else {
            return Push::Closed;
        };
        if full || Self::memory(&st) >= MEMORY {
            if let Some(s) = st.searches.get_mut(sid) {
                s.cut += 1;
            }
            return Push::Full;
        }
        // not counted: it was never wanted
        if audio && !sound(&f.file.name) {
            return Push::Dropped;
        }
        let ok = self.row_ok(n, &mut f) && !self.mine(&st.nets[n], n, &f.file.source);
        let Some(s) = st.searches.get_mut(sid) else {
            return Push::Closed;
        };
        let known = s.from.get(&f.file.source).copied();
        if !ok || known.unwrap_or(0) >= ROWS_OF_ONE || (known.is_none() && s.from.len() >= PEOPLE) {
            s.cut += 1;
            return Push::Dropped;
        }
        *s.from.entry(f.file.source.clone()).or_default() += 1;
        let row = self.row(&mut st.handles, n, who, &f, now);
        let Some(s) = st.searches.get_mut(sid) else {
            return Push::Closed;
        };
        s.bytes += row.to_string().len() * 2;
        s.rows.push(row);
        s.last = now;
        s.says.send_modify(|n| *n += 1);
        Push::Taken
    }

    /// A row for the owner's screens, with the source's name and the whole path: the page takes both out for a plugin.
    fn row(&self, handles: &mut Handles, n: usize, who: &Asker, f: &Found, now: u64) -> Value {
        let r = &f.file;
        let mut give = |what| handles.give(who, Thing { net: n, what }, now);
        json!({
            "file": give(What::File(r.clone())),
            "from": give(What::Source(r.source.clone())),
            "folder": give(What::Folder { source: r.source.clone(), folder: r.folder.clone() }),
            "fromName": r.source, "name": r.name, "path": self.slots[n].driver.parts(&r.folder), "size": r.size,
            "ext": ending(&r.name), "audio": f.audio, "free": f.free, "speed": f.speed, "queue": f.queue,
            "checked": r.check.is_some(),
        })
    }

    pub async fn results(
        &self,
        sid: &str,
        after: usize,
        limit: usize,
        wait: Duration,
    ) -> Result<Value, No> {
        if !self.any() {
            return Err(No::new(404, "unknown"));
        }
        let rows: BoxFut<_> = Box::pin(self.rows(sid, after, limit, wait));
        rows.await
    }

    async fn rows(
        &self,
        sid: &str,
        after: usize,
        limit: usize,
        wait: Duration,
    ) -> Result<Value, No> {
        let until = tokio::time::Instant::now() + wait;
        loop {
            let mut says = {
                let st = self.st();
                let s = st.searches.get(sid).ok_or(No::new(404, "unknown"))?;
                let end = s.rows.len().min(after.saturating_add(limit));
                let rows = s.rows.get(after..end).unwrap_or(&[]);
                let over = s.ended.is_some();
                if !rows.is_empty() || over || tokio::time::Instant::now() >= until {
                    return Ok(json!({
                        "items": rows, "next": after.max(end), "done": over && end >= s.rows.len(),
                        "cut": s.cut, "people": s.from.len(),
                    }));
                }
                s.says.subscribe()
            };
            let _ = tokio::time::timeout_at(until, says.changed()).await;
        }
    }

    pub fn close(&self, sid: &str) {
        if let Some(r) = self.st().searches.remove(sid).and_then(|s| s.run) {
            r.abort();
        }
    }

    // ---- listings ----

    async fn list(self: &Arc<Self>, n: usize, at: Place, most: Duration) -> Result<Arc<List>, No> {
        let got = Arc::new(Mutex::new(List {
            net: n,
            at: at.clone(),
            files: Vec::new(),
            folders: Vec::new(),
            cut: false,
        }));
        let of = match &at {
            Place::Top => None,
            Place::Source(s) | Place::Folder { source: s, .. } => Some(s.clone()),
        };
        let one = matches!(at, Place::Folder { .. });
        let files_most = if one { FOLDER_FILES } else { LISTING_FILES };
        let (me, l) = (self.clone(), Arc::downgrade(&got));
        let out = Rows(Box::new(move |e: Entry| {
            let Some(l) = l.upgrade() else {
                return Push::Closed;
            };
            let mut l = l.lock().unwrap();
            // one that tells of somebody else is no part of this list
            let theirs = |s: &str| of.as_ref().is_none_or(|o| o == s);
            match e {
                Entry::File(mut f) => {
                    if !theirs(&f.file.source) || !me.row_ok(n, &mut f) {
                        return Push::Dropped;
                    }
                    if l.files.len() >= files_most {
                        l.cut = true;
                        return Push::Full;
                    }
                    l.files.push(f);
                }
                Entry::Folder {
                    source,
                    folder,
                    files,
                } => {
                    let parts = me.slots[n].driver.parts(&folder);
                    let form = me.facts(n).name_form.as_ref();
                    if !theirs(&source) || !source_ok(&source, form) || !folder_ok(&folder, &parts)
                    {
                        return Push::Dropped;
                    }
                    if l.folders.len() >= LISTING_FOLDERS {
                        l.cut = true;
                        return Push::Full;
                    }
                    l.folders.push((source, folder, files));
                }
            }
            Push::Taken
        }));
        let driver = self.slots[n].driver.clone();
        let r = tokio::time::timeout(most, driver.browse(&at, out)).await;
        match r {
            Err(_) => return Err(No::new(504, "no-answer")),
            Ok(Err(NetErr::Closed)) => return Err(No::new(409, "stopped")),
            Ok(Err(NetErr::Gone)) => return Err(No::new(404, "gone")),
            Ok(Err(NetErr::Timeout)) => return Err(No::new(504, "no-answer")),
            Ok(Err(_)) => return Err(No::new(502, "unreachable")),
            Ok(Ok(())) => {}
        }
        let mut l = got.lock().unwrap();
        // a name twice in one folder: there is no telling which is meant
        let mut seen = HashSet::new();
        l.files
            .retain(|f| seen.insert((f.file.folder.clone(), f.file.name.clone())));
        let empty = List {
            net: n,
            at,
            files: Vec::new(),
            folders: Vec::new(),
            cut: false,
        };
        Ok(Arc::new(std::mem::replace(&mut *l, empty)))
    }

    pub async fn browse(
        self: &Arc<Self>,
        who: Asker,
        at: Result<&str, usize>,
        after: Option<&str>,
    ) -> Result<Value, No> {
        if !self.any() {
            return Err(No::new(404, "unknown"));
        }
        let page: BoxFut<_> = Box::pin(self.page(who, at, after));
        page.await
    }

    async fn page(
        self: &Arc<Self>,
        who: Asker,
        at: Result<&str, usize>,
        after: Option<&str>,
    ) -> Result<Value, No> {
        let unknown = No::new(404, "unknown");
        let (n, place) = match at {
            Err(n) if !self.slots[n].driver.top() => return Err(No::new(400, "no-top")),
            Err(n) => (n, Place::Top),
            Ok(h) => {
                let t = self.st().handles.get(&who, h, self.ms()).ok_or(unknown)?;
                let place = match &t.what {
                    What::Source(s) => Place::Source(s.clone()),
                    What::Folder { source, folder } => Place::Folder {
                        source: source.clone(),
                        folder: folder.clone(),
                    },
                    What::File(_) => return Err(unknown),
                };
                (t.net, place)
            }
        };
        self.ready(n)?;
        let (list, from) = match after {
            Some(c) => {
                let x = self.st().lists.get(c).cloned().ok_or(unknown)?;
                if x.0.net != n || x.0.at != place {
                    return Err(unknown);
                }
                (x.0, x.1)
            }
            None => {
                Self::room(&mut self.st(), MEMORY)?;
                (self.list(n, place.clone(), LISTING).await?, 0)
            }
        };
        let now = self.ms();
        let mut st = self.st();
        let end = (from + PAGE).min(list.files.len());
        let next = (end < list.files.len()).then(|| {
            if st.lists.len() >= LISTINGS {
                let old = st.lists.iter().min_by_key(|l| l.1 .2).map(|l| l.0.clone());
                old.map(|k| st.lists.remove(&k));
            }
            let c = format!("c{}", random());
            st.lists
                .insert(c.clone(), (list.clone(), end, now + LISTING_KEPT));
            c
        });
        let driver = &self.slots[n].driver;
        let (source, folder) = match &place {
            Place::Top => (None, None),
            Place::Source(s) => (Some(s), None),
            Place::Folder { source, folder } => (Some(source), Some(folder)),
        };
        let mut parts = folder.map_or(vec![], |f| driver.parts(f));
        // of a source or a network there is no folder to name, and a name there could be a person's
        let name = parts.pop().unwrap_or_default();
        let files: Vec<Value> = list.files[from..end]
            .iter()
            .map(|f| self.row(&mut st.handles, n, &who, f, now))
            .collect();
        let mut give = |what| st.handles.give(&who, Thing { net: n, what }, now);
        let folders: Vec<Value> = if from > 0 { &[][..] } else { &list.folders[..] }
            .iter()
            .map(|(s, f, c)| {
                let what = What::Folder { source: s.clone(), folder: f.clone() };
                json!({ "folder": give(what), "name": driver.parts(f).pop().unwrap_or_default(), "files": c.unwrap_or(0) })
            })
            .collect();
        let of = source.cloned().unwrap_or_default();
        Ok(json!({
            "folder": give(What::Folder { source: of.clone(), folder: folder.cloned().unwrap_or_default() }),
            "from": give(What::Source(of.clone())), "fromName": of, "name": name, "path": parts,
            "files": files, "folders": folders, "next": next, "cut": list.cut,
        }))
    }

    // ---- items ----

    pub fn is_item(&self, h: &str) -> bool {
        self.st().items.get(h).is_some()
    }

    /// `limit`: the cache's; a list to keep there that is larger is refused.
    pub async fn make(self: &Arc<Self>, ask: Ask, mode: Mode, limit: u64) -> Result<Value, No> {
        let fits = |bytes: u64| match mode == Mode::Warm && bytes > limit {
            true => Err(No::new(409, "too-large")),
            false => Ok(()),
        };
        if mode != Mode::Stream && self.places.data.is_none() {
            return Err(No::new(409, "cache-off"));
        }
        if !self.any() {
            return Err(match ask {
                Ask::Document { .. } => No::new(404, "no-driver"),
                Ask::Handles { size, .. } => fits(size).err().unwrap_or(No::new(404, "unknown")),
            });
        }
        let made: BoxFut<_> = Box::pin(self.item_of(ask, mode, fits));
        made.await
    }

    async fn item_of(
        self: &Arc<Self>,
        ask: Ask,
        mode: Mode,
        fits: impl Fn(u64) -> Result<(), No>,
    ) -> Result<Value, No> {
        let (h, select) = match ask {
            Ask::Document {
                h,
                net,
                source,
                folder,
                k,
                list,
                select,
            } => {
                let n = self.slot_of(&net).ok_or(No::new(404, "no-driver"))?;
                let parts = self.slots[n].driver.parts(&folder);
                let list = list.into_iter().map(|l| (l, None)).collect();
                let bad = |b: Bad| No::new(400, b.word());
                let at = (source.as_str(), folder.as_str(), parts.as_slice());
                let (id, item) = Item::make(self.facts(n), at, k, list, unix()).map_err(bad)?;
                if id != h {
                    return Err(No::new(400, "id"));
                }
                if select.iter().any(|i| *i >= item.files.len()) {
                    return Err(No::new(400, "select"));
                }
                fits(select.iter().map(|i| item.files[*i].length).sum())?;
                self.ready(n)?;
                self.put(&id, item)?;
                (id, select)
            }
            Ask::Handles {
                who,
                folder,
                files,
                count,
                size,
            } => {
                fits(size)?;
                self.of_handles(&who, folder, files, (count, size)).await?
            }
        };
        {
            let mut st = self.st();
            for &i in &select {
                let l = st.live.entry((h.clone(), i)).or_default();
                (l.tries, l.try_at, l.failed, l.wrong) = (0, 0, None, 0);
                if let Some(f) = st.items.get_mut(&h).and_then(|x| x.files.get_mut(i)) {
                    f.held = false;
                    if mode != Mode::Stream {
                        f.mode = mode;
                    }
                }
            }
        }
        self.save(&h);
        self.poke.notify_one();
        let mut v = self.item_json(&h).ok_or(No::new(404, "unknown"))?;
        if let Some(i) = self.st().items.get(&h) {
            let k = super::id::text(&i.k);
            v["nw"] = json!({ "n": i.net, "s": i.source, "d": i.folder, "k": k });
            // a name that was not UTF-8 is part of the id, and the document's list has to say it
            for (n, f) in i.files.iter().enumerate() {
                if let Some(raw) = &f.raw {
                    v["files"][n]["raw"] = crate::nearby::hex(raw).into();
                }
            }
        }
        Ok(v)
    }

    async fn of_handles(
        self: &Arc<Self>,
        who: &Asker,
        folder: Option<String>,
        files: Vec<String>,
        shown: (usize, u64),
    ) -> Result<(String, Vec<usize>), No> {
        let unknown = No::new(404, "unknown");
        let things: Vec<Arc<Thing>> = {
            let mut st = self.st();
            let now = self.ms();
            let all = folder.iter().chain(&files);
            let all = all.map(|h| st.handles.get(who, h, now));
            all.collect::<Option<_>>().ok_or(unknown)?
        };
        let n = things.first().ok_or(unknown)?.net;
        let mut picked: Vec<Remote> = Vec::new();
        let mut at = None;
        for t in &things {
            let place = match &t.what {
                What::Folder { source, folder } if things.len() == 1 => (source, folder),
                What::File(r) if folder.is_none() => {
                    picked.push(r.clone());
                    (&r.source, &r.folder)
                }
                _ => return Err(unknown),
            };
            if t.net != n || *at.get_or_insert(place) != place {
                return Err(No::new(400, "one-folder"));
            }
        }
        let (source, dir) = at.map(|(s, f)| (s.clone(), f.clone())).ok_or(unknown)?;
        let kinds = self.facts(n).kinds;
        if picked.iter().any(|r| largest(kinds, &r.name).is_none()) {
            return Err(No::new(400, "kind"));
        }
        let sum = |all: &[Remote]| (all.len(), all.iter().map(|r| r.size).sum::<u64>());
        if folder.is_none() && sum(&picked) != shown {
            return Err(No::new(409, "changed"));
        }
        self.ready(n)?;
        // one that is here already needs no question to its source
        if folder.is_none() {
            if let Some(x) = self.have_item(n, &source, &dir, &picked) {
                return Ok(x);
            }
        }
        let place = Place::Folder {
            source: source.clone(),
            folder: dir.clone(),
        };
        let whole = folder.is_some();
        let listed = if whole || self.facts(n).can(Can::Browse) {
            let most = if whole { LISTING } else { LISTING_ITEM };
            self.list(n, place, most).await
        } else {
            Err(unknown)
        };
        let mut all: Vec<Remote> = match listed {
            Ok(l) if whole && l.cut => return Err(No::new(409, "too-large")),
            Err(e) if whole => return Err(e),
            Ok(l) if !l.cut => l.files.iter().map(|f| f.file.clone()).collect(),
            _ => Vec::new(),
        };
        all.retain(|r| r.folder == dir);
        if whole {
            if sum(&all) != shown {
                return Err(No::new(409, "changed"));
            }
            picked = all.clone();
            picked.retain(|r| largest(kinds, &r.name).is_some());
            if picked.is_empty() {
                return Err(No::new(400, "kind"));
            }
        }
        all.retain(|r| largest(kinds, &r.name).is_some());
        // what was chosen counts as it was shown: a list that tells of it otherwise is not taken
        if !picked
            .iter()
            .all(|p| all.iter().any(|a| a.name == p.name && a.size == p.size))
        {
            all = picked.clone();
        }
        if let Some(x) = self.have_item(n, &source, &dir, &all) {
            let (h, _) = x;
            let i = self.numbers(&h, &picked).ok_or(unknown)?;
            return Ok((h, i));
        }
        let parts = self.slots[n].driver.parts(&dir);
        let list = all
            .into_iter()
            .map(|r| {
                let l = Listed {
                    name: r.name,
                    size: r.size,
                    raw: r.raw,
                };
                (l, r.check)
            })
            .collect();
        let mut k = [0u8; 16];
        rand::RngCore::fill_bytes(&mut rand::rng(), &mut k);
        let made = Item::make(self.facts(n), (&source, &dir, &parts), k, list, unix());
        let (h, item) = made.map_err(|b| match b {
            Bad::TooLarge => No::new(409, "too-large"),
            b => No::new(400, b.word()),
        })?;
        self.put(&h, item)?;
        let i = self.numbers(&h, &picked).ok_or(unknown)?;
        Ok((h, i))
    }

    /// The numbers of these files in an item, if it has all of them as they are.
    fn numbers(&self, h: &str, files: &[Remote]) -> Option<Vec<usize>> {
        let st = self.st();
        let i = st.items.get(h)?;
        let of = |r: &Remote| {
            let same = |f: &item::File| f.name == r.name && f.length == r.size && f.raw == r.raw;
            i.files.iter().position(same)
        };
        files.iter().map(of).collect()
    }

    /// An item of this very folder that holds these files.
    fn have_item(
        &self,
        n: usize,
        source: &str,
        folder: &str,
        files: &[Remote],
    ) -> Option<(String, Vec<usize>)> {
        let id = self.facts(n).id;
        let all: Vec<String> = {
            let st = self.st();
            let same = |i: &Item| i.net == id && i.source == source && i.folder == folder;
            st.items
                .iter()
                .filter(|x| same(x.1))
                .map(|x| x.0.clone())
                .collect()
        };
        all.into_iter()
            .find_map(|h| self.numbers(&h, files).map(|i| (h, i)))
    }

    fn put(&self, h: &str, item: Item) -> Result<(), No> {
        if self.st().items.get(h).is_some() {
            return Ok(());
        }
        // before anything is fetched: an item whose record cannot be written would be lost at the next start
        if item.save(&self.places.cache.join(h)).is_err() {
            return Err(No::new(507, "disk"));
        }
        self.st().items.insert(h.into(), item);
        Ok(())
    }

    fn save(&self, h: &str) {
        let Some(i) = self.st().items.get(h).cloned() else {
            return;
        };
        if let Err(e) = i.save(&self.places.cache.join(h)) {
            log::line(
                log::Level::Error,
                &format!("networks: an item's record: {}", e.kind()),
            );
        }
    }

    fn part(&self, h: &str, i: usize) -> PathBuf {
        self.places.cache.join(h).join(format!("{i}.part"))
    }

    fn display(&self, item: &Item, i: usize) -> String {
        let name = self.item_name(item);
        match name.is_empty() {
            true => item.files[i].name.clone(),
            false => format!("{name}/{}", item.files[i].name),
        }
    }

    fn item_name(&self, item: &Item) -> String {
        let parts = self
            .slot_of(&item.net)
            .map(|n| self.slots[n].driver.parts(&item.folder));
        let plain = || {
            item.folder
                .rsplit(['/', '\\'])
                .next()
                .unwrap_or("")
                .to_string()
        };
        parts.and_then(|mut p| p.pop()).unwrap_or_else(plain)
    }

    /// As one of `torrents` in `/state`. Whose it is stays here.
    pub fn item_json(&self, h: &str) -> Option<Value> {
        let st = self.st();
        let i = st.items.get(h)?;
        let live = |n: usize| st.live.get(&(h.to_string(), n));
        let files: Vec<Value> = i
            .files
            .iter()
            .enumerate()
            .map(|(n, f)| {
                let at = f.kept.as_ref().and_then(|k| crate::paths::join_inside(&self.places.keep, k));
                json!({
                    "index": n, "path": self.display(i, n), "length": f.length, "mode": f.mode, "have": f.here(),
                    // not while it is still looked at: its check value may be wrong
                    "complete": f.whole() && live(n).is_none_or(|l| l.jobs.is_empty()), "held": f.held, "localPath": at.map(|p| p.display().to_string()),
                    "copying": live(n).is_some_and(|l| l.busy),
                })
            })
            .collect();
        let running = st.live.iter().any(|(k, l)| k.0 == h && !l.jobs.is_empty());
        Some(json!({
            "infoHash": h, "net": i.net, "name": self.item_name(i), "magnet": "", "original": "", "fallback": false,
            "publicTrackers": false, "private": false, "fromMotes": null, "lastUsed": i.used, "added": i.added,
            "cached": i.files.iter().any(|f| f.mode == Mode::Warm), "state": if running { "live" } else { "paused" },
            "files": files,
        }))
    }

    /// Every item for `/state`, and what they take in the cache.
    pub fn state(&self) -> (Vec<Value>, u64) {
        let all: Vec<String> = self.st().items.iter().map(|x| x.0.clone()).collect();
        let used = self.sizes().iter().map(|s| s.1).sum();
        (all.iter().filter_map(|h| self.item_json(h)).collect(), used)
    }

    /// Per item: its id, its bytes in the cache, when it was last used, and whether it must stay.
    pub fn sizes(&self) -> Vec<(String, u64, u64, bool)> {
        let st = self.st();
        let one = |(h, i): (&String, &Item)| {
            let live = |n: usize| st.live.get(&(h.clone(), n));
            let pin = i.files.iter().enumerate().any(|(n, f)| {
                let l = live(n);
                let used = l.is_some_and(|l| !l.reads.is_empty() || !l.jobs.is_empty() || l.busy);
                let owed =
                    f.mode != Mode::Stream && !f.whole() && l.is_none_or(|l| l.failed.is_none());
                used || owed || (f.mode == Mode::Keep && f.kept.is_none())
            });
            let bytes = i.files.iter().map(|f| f.have.sum()).sum();
            (h.clone(), bytes, i.used, pin)
        };
        st.items.iter().map(one).collect()
    }

    fn known(&self, h: &str, i: Option<usize>) -> Result<Vec<usize>, No> {
        let st = self.st();
        let n = st.items.get(h).ok_or(No::new(404, "unknown"))?.files.len();
        match i {
            None => Ok((0..n).collect()),
            Some(i) if i < n => Ok(vec![i]),
            Some(_) => Err(No::new(404, "no such file")),
        }
    }

    pub fn set_mode(&self, h: &str, i: Option<usize>, mode: Mode, limit: u64) -> Result<Value, No> {
        let which = self.known(h, i)?;
        if mode != Mode::Stream && self.places.data.is_none() {
            return Err(No::new(409, "the cache is off (--no-cache)"));
        }
        {
            let mut st = self.st();
            let State { items, live, .. } = &mut *st;
            let Some(item) = items.get_mut(h) else {
                return Err(No::new(404, "unknown"));
            };
            let size: u64 = which.iter().map(|&i| item.files[i].length).sum();
            if mode == Mode::Warm && size > limit {
                return Err(No::new(409, "larger than the cache limit"));
            }
            for &i in &which {
                let f = &mut item.files[i];
                let l = live.entry((h.to_string(), i)).or_default();
                (f.mode, f.held) = (mode, false);
                (l.tries, l.try_at, l.failed, l.wrong) = (0, 0, None, 0);
                if mode == Mode::Stream {
                    // whoever turned it off does not want the rest of it either
                    l.finish = false;
                    if l.reads.is_empty() {
                        l.left = 0;
                        l.stop();
                    }
                }
            }
        }
        self.save(h);
        self.poke.notify_one();
        self.item_json(h).ok_or(No::new(404, "unknown"))
    }

    /// The user's pause of what is fetched now, or its end.
    pub fn hold(&self, h: &str, i: Option<usize>, held: bool) -> Result<(), No> {
        let which = self.known(h, i)?;
        {
            let mut st = self.st();
            let State { items, live, .. } = &mut *st;
            for i in which {
                let Some(f) = items.get_mut(h).and_then(|x| x.files.get_mut(i)) else {
                    continue;
                };
                let l = live.entry((h.to_string(), i)).or_default();
                let fetched = f.mode != Mode::Stream || !l.jobs.is_empty() || !l.reads.is_empty();
                if f.whole() || (held && !fetched) {
                    continue;
                }
                f.held = held;
                l.stopped = held && !l.reads.is_empty();
                if held {
                    l.stop();
                } else {
                    (l.tries, l.try_at, l.failed) = (0, 0, None);
                }
            }
        }
        self.save(h);
        self.poke.notify_one();
        Ok(())
    }

    pub fn hold_all(&self, held: bool) {
        let all: Vec<String> = self.st().items.iter().map(|x| x.0.clone()).collect();
        for h in all {
            let _ = self.hold(&h, None, held);
        }
    }

    /// Everything but what somebody reads.
    pub fn hold_unread(&self) {
        let unread: Vec<(String, usize)> = {
            let st = self.st();
            let read = |k: &(String, usize)| st.live.get(k).is_some_and(|l| !l.reads.is_empty());
            let all = st.items.iter();
            all.flat_map(|(h, i)| (0..i.files.len()).map(|n| (h.clone(), n)))
                .filter(|k| !read(k))
                .collect()
        };
        for (h, i) in unread {
            let _ = self.hold(&h, Some(i), true);
        }
    }

    /// The cached data goes; kept files stay.
    pub fn drop_cache(&self, h: &str) -> Result<(), No> {
        let which = self.known(h, None)?;
        {
            let mut st = self.st();
            let State { items, live, .. } = &mut *st;
            for i in which {
                if let Some(l) = live.get_mut(&(h.to_string(), i)) {
                    l.stop();
                    (l.finish, l.failed, l.left) = (false, None, 0);
                    l.tell();
                }
                let Some(f) = items.get_mut(h).and_then(|x| x.files.get_mut(i)) else {
                    continue;
                };
                if f.kept.is_none() {
                    (f.mode, f.held, f.have) = (Mode::Stream, false, Default::default());
                    let _ = std::fs::remove_file(self.part(h, i));
                }
            }
        }
        self.save(h);
        Ok(())
    }

    /// `kept`: whether kept files are deleted; must be said when there are any.
    pub fn forget(&self, h: &str, kept: Option<bool>) -> Result<(), No> {
        self.known(h, None)?;
        let files: Vec<PathBuf> = {
            let st = self.st();
            let all = st.items.get(h).map_or(&[][..], |i| &i.files);
            all.iter().filter_map(|f| f.kept.clone()).collect()
        };
        if !files.is_empty() && kept.is_none() {
            return Err(No::new(
                409,
                "it has kept files: add kept=delete or kept=leave",
            ));
        }
        self.drop_cache(h)?;
        if kept == Some(true) {
            for p in &files {
                self.unkeep(p);
            }
        }
        let mut st = self.st();
        st.items.remove(h);
        st.live.retain(|k, _| k.0 != h);
        let _ = std::fs::remove_dir_all(self.places.cache.join(h));
        Ok(())
    }

    /// The page is gone and there is no cache to keep them in.
    pub fn forget_all(&self) {
        let all: Vec<String> = self.st().items.iter().map(|x| x.0.clone()).collect();
        for h in all {
            let _ = self.forget(&h, Some(false));
        }
    }

    /// A file's name in its folder, its length, and whether all of it is here.
    pub fn file(&self, h: &str, i: usize) -> Option<(String, u64, bool)> {
        let st = self.st();
        let f = st.items.get(h)?.files.get(i)?;
        Some((f.name.clone(), f.length, f.whole()))
    }

    pub fn is_here(&self, h: &str, i: usize, at: u64) -> bool {
        let st = self.st();
        let f = st.items.get(h).and_then(|x| x.files.get(i));
        f.is_some_and(|f| f.whole() || f.have.until(at) > at)
    }

    /// Paused, and nobody plays it.
    pub fn held(&self, h: &str, i: usize) -> bool {
        let st = self.st();
        let l = st.live.get(&(h.to_string(), i));
        let quiet = l.is_none_or(|l| l.stopped || l.reads.is_empty());
        quiet && st.items.get(h).is_some_and(|x| x.files[i].held)
    }

    fn unkeep(&self, rel: &std::path::Path) {
        if let Some(p) = crate::paths::join_inside(&self.places.keep, rel) {
            let _ = std::fs::remove_file(&p);
            // its folder too, when nothing else is in it
            if let Some(d) = p.parent().filter(|d| *d != self.places.keep) {
                let _ = std::fs::remove_dir(d);
            }
        }
    }

    pub fn delete_kept(&self, h: &str, i: usize) -> Result<(), No> {
        self.known(h, Some(i))?;
        let rel = {
            let mut st = self.st();
            let f = st.items.get_mut(h).and_then(|x| x.files.get_mut(i));
            let f = f.ok_or(No::new(404, "unknown"))?;
            let rel = f.kept.take().ok_or(No::new(409, "the file is not kept"))?;
            (f.mode, f.have) = (Mode::Stream, Default::default());
            rel
        };
        self.unkeep(&rel);
        self.save(h);
        Ok(())
    }

    pub fn have(&self, h: &str, i: usize) -> Result<Value, No> {
        self.known(h, Some(i))?;
        let st = self.st();
        let f = &st.items.get(h).ok_or(No::new(404, "unknown"))?.files[i];
        let ranges = match f.kept {
            Some(_) => vec![(0, f.length)],
            None => f.have.list().to_vec(),
        };
        Ok(
            json!({ "length": f.length, "have": f.here(), "complete": f.whole(), "checking": false, "ranges": ranges }),
        )
    }

    // ---- fetching ----

    fn status(
        &self,
        st: &State,
        h: &str,
        i: usize,
        open: bool,
    ) -> Option<(&'static str, Option<u32>)> {
        let f = &st.items.get(h)?.files[i];
        let l = st.live.get(&(h.to_string(), i));
        let reads = l.is_some_and(|l| !l.reads.is_empty() || !l.jobs.is_empty());
        let looked_at = l.is_none_or(|l| l.jobs.is_empty());
        if (f.whole() && looked_at) || (f.mode == Mode::Stream && !reads && !f.held) {
            return None;
        }
        if f.held && l.is_none_or(|l| l.stopped || l.reads.is_empty()) {
            return Some(("paused", None));
        }
        if !open {
            return Some(("stopped", None));
        }
        let Some(l) = l else {
            return Some(("waiting", None));
        };
        if l.failed.is_some() {
            return Some(("failed", None));
        }
        // the best of its transfers
        for word in ["fetching", "queued", "asking"] {
            if let Some(j) = l.jobs.iter().find(|j| j.status == word) {
                return Some((word, j.place));
            }
        }
        Some(("waiting", None))
    }

    /// Rows for "fetching now", as `downloads::snapshot` makes them for torrents, and the bytes a second of all.
    pub fn downloads(&self) -> (Vec<Value>, u64) {
        let (open, _) = self.gate.streams(Purpose::Net);
        let mut st = self.st();
        for l in st.live.values_mut() {
            if l.jobs.is_empty() {
                l.rate = (0, 0, 0);
            }
        }
        let (mut out, mut down) = (Vec::new(), 0);
        for (h, item) in st.items.iter() {
            let mut files = Vec::new();
            let (mut have, mut length, mut rate, mut peers) = (0, 0, 0, 0);
            for (i, f) in item.files.iter().enumerate() {
                let Some((status, place)) = self.status(&st, h, i, open) else {
                    continue;
                };
                let l = st.live.get(&(h.clone(), i));
                let d = if status == "fetching" {
                    l.map_or(0, |l| l.rate.0)
                } else {
                    0
                };
                let reads = l.is_some_and(|l| !l.reads.is_empty());
                let why = match (status, l.and_then(|l| l.failed)) {
                    ("failed", Some(w)) => w,
                    _ if reads || f.mode == Mode::Stream => "watching",
                    _ if f.mode == Mode::Keep => "keep",
                    _ => "warm",
                };
                (have, length, rate) = (have + f.here(), length + f.length, rate + d);
                peers |= u64::from(status == "fetching");
                files.push(json!({
                    "index": i, "path": self.display(item, i), "length": f.length, "have": f.here(), "why": why,
                    "mode": f.mode, "status": status, "place": place, "down": d,
                    "eta": crate::downloads::eta(f.length.saturating_sub(f.here()), d),
                }));
            }
            if files.is_empty() {
                continue;
            }
            down += rate;
            let more = files
                .len()
                .saturating_sub(crate::downloads::MAX_FILES_LISTED);
            files.truncate(crate::downloads::MAX_FILES_LISTED);
            out.push(json!({
                "infoHash": h, "net": item.net, "name": self.item_name(item), "state": "live", "peers": peers,
                "down": rate, "up": 0, "have": have, "length": length, "more": more, "files": files,
                "eta": crate::downloads::eta(length.saturating_sub(have), rate),
            }));
        }
        (out, down)
    }

    /// Begins and ends transfers, by what is wanted now.
    fn fetch(self: &Arc<Self>, st: &mut State, open: bool, around: &Around) {
        let now = self.ms();
        let ready: Vec<bool> = (0..self.count())
            .map(|n| self.state_word(n, &st.nets[n], open).0 == "ready")
            .collect();
        let mut of: HashMap<(usize, String), usize> = HashMap::new();
        for (k, l) in &st.live {
            if let Some(i) = st.items.get(&k.0).filter(|_| !l.jobs.is_empty()) {
                if let Some(n) = self.slot_of(&i.net) {
                    *of.entry((n, i.source.clone())).or_default() += l.jobs.len();
                }
            }
        }
        // what somebody reads comes first
        let (mut all, mut rest): (Vec<(String, usize)>, Vec<_>) = Default::default();
        for (h, item) in st.items.iter() {
            for (i, f) in item.files.iter().enumerate() {
                let l = st.live.get(&(h.clone(), i));
                if f.mode != Mode::Stream
                    || l.is_some_and(|l| !l.jobs.is_empty() || !l.reads.is_empty() || l.finish)
                {
                    let read = l.is_some_and(|l| !l.reads.is_empty());
                    let to = if read { &mut all } else { &mut rest };
                    to.push((h.clone(), i));
                }
            }
        }
        all.append(&mut rest);
        for (h, i) in all {
            let State { items, live, .. } = &mut *st;
            let Some(item) = items.get_mut(&h) else {
                continue;
            };
            let Some(n) = self.slot_of(&item.net) else {
                continue;
            };
            let ordered = self.facts(n).ordered;
            let source = item.source.clone();
            let f = &item.files[i];
            let l = live.entry((h.clone(), i)).or_default();
            if f.whole() {
                l.finish = false;
                if f.mode == Mode::Keep
                    && f.kept.is_none()
                    && !l.busy
                    && l.jobs.is_empty()
                    && l.try_at <= now
                {
                    l.busy = true;
                    self.clone().keep(h, i);
                }
                continue;
            }
            let reads = !l.reads.is_empty() || (around.watched)(&h, i);
            let lingers = l.left > 0 && now - l.left < LINGER;
            let small = l.finish && ordered && f.length <= FINISH && f.have.sum() > 0;
            let background = f.mode != Mode::Stream && !around.starved;
            if (f.held && (l.stopped || !reads))
                || !ready[n]
                || l.failed.is_some()
                || !(reads || background || small || lingers)
            {
                if !l.jobs.is_empty() {
                    l.stop();
                }
                if !reads && !lingers && !small {
                    l.finish = false;
                }
                continue;
            }
            if l.busy || l.try_at > now {
                continue;
            }
            // where bytes are wanted: at reads that wait, then the first gap
            let near = |at: u64, p: u64| at <= p && p - at <= NEAR;
            let mut waits: Vec<u64> = l.reads.values().filter(|r| r.1).map(|r| r.0).collect();
            waits.sort_unstable();
            let mut want: Vec<u64> = match ordered {
                true => Vec::new(),
                false => waits,
            };
            want.push(0);
            for p in want {
                let Some((from, end)) = f.have.gap(p, f.length) else {
                    continue;
                };
                let served = if ordered {
                    !l.jobs.is_empty()
                } else {
                    l.jobs.iter().any(|j| near(j.at, from))
                };
                if served || (p == 0 && !l.jobs.is_empty()) {
                    continue;
                }
                let room = of.entry((n, source.clone())).or_default();
                if l.jobs.len() >= 2 {
                    // a read went elsewhere: the transfer nobody waits for gives way
                    l.jobs.remove(0).run.abort();
                    *room = room.saturating_sub(1);
                }
                if *room >= OF_ONE && !(reads && l.jobs.is_empty() && *room < OF_ONE + 1) {
                    break;
                }
                *room += 1;
                l.next += 1;
                let (me, h2, job) = (self.clone(), h.clone(), l.next);
                l.jobs.push(Job {
                    n: job,
                    at: from,
                    status: "asking",
                    place: None,
                    run: tokio::spawn(async move {
                        let r = me.transfer(n, &h2, i, job, (from, end)).await;
                        me.ended(&h2, i, job, r);
                    }),
                });
            }
        }
    }

    fn turned(&self, h: &str, i: usize, job: u64, status: &'static str, place: Option<u32>) {
        let mut st = self.st();
        if let Some(l) = st.live.get_mut(&(h.to_string(), i)) {
            if let Some(j) = l.jobs.iter_mut().find(|j| j.n == job) {
                (j.status, j.place) = (status, place);
            }
        }
    }

    async fn transfer(
        self: &Arc<Self>,
        n: usize,
        h: &str,
        i: usize,
        job: u64,
        (from, end): (u64, u64),
    ) -> Result<(), &'static str> {
        let word = |e: NetErr| e.word();
        let remote = self
            .st()
            .items
            .get(h)
            .and_then(|x| x.remote(i))
            .ok_or("gone")?;
        let (me, key) = (Arc::downgrade(self), h.to_string());
        let ev = Events(Box::new(move |t| {
            if let Some(me) = me.upgrade() {
                match t {
                    Turn::Queued(p) => me.turned(&key, i, job, "queued", p),
                    Turn::Started => me.turned(&key, i, job, "fetching", None),
                }
            }
        }));
        let driver = self.slots[n].driver.clone();
        let mut got = driver.open(&remote, from, ev).await.map_err(word)?;
        if got.size != remote.size {
            return Err("changed");
        }
        self.turned(h, i, job, "fetching", None);
        let disk = |_| "disk";
        let path = self.part(h, i);
        tokio::fs::create_dir_all(self.places.cache.join(h))
            .await
            .map_err(disk)?;
        let mut open = tokio::fs::OpenOptions::new();
        let mut w = open
            .write(true)
            .create(true)
            .truncate(false)
            .open(&path)
            .await
            .map_err(disk)?;
        w.seek(std::io::SeekFrom::Start(from)).await.map_err(disk)?;
        let mut buf = vec![0u8; 64 * 1024];
        let (mut at, mut unsaved, mut saved_at) = (from, 0u64, Instant::now());
        while at < end {
            let r = tokio::time::timeout(SILENT, got.body.read(&mut buf)).await;
            let len = r.map_err(|_| "slow")?.map_err(|e| word(e.into()))? as u64;
            if len == 0 {
                return Err("cut");
            }
            // more than the list said is not the file that was listed
            if at + len > remote.size {
                return Err("changed");
            }
            let take = len.min(end - at);
            w.write_all(&buf[..take as usize]).await.map_err(disk)?;
            // so that a read of the file sees it
            w.flush().await.map_err(disk)?;
            at += take;
            unsaved += take;
            let whole = {
                let mut st = self.st();
                let State { items, live, .. } = &mut *st;
                let f = items
                    .get_mut(h)
                    .and_then(|x| x.files.get_mut(i))
                    .ok_or("gone")?;
                let l = live.get_mut(&(h.to_string(), i)).ok_or("gone")?;
                let j = l.jobs.iter_mut().find(|j| j.n == job).ok_or("gone")?;
                j.at = at;
                f.have.add(at - take, at);
                let now = self.ms();
                if l.rate.1 == 0 {
                    l.rate = (0, now, 0);
                }
                l.rate.2 += take;
                if now - l.rate.1 >= 1000 {
                    l.rate = (l.rate.2 * 1000 / (now - l.rate.1), now, 0);
                }
                l.tell();
                f.whole()
            };
            // a whole one is written down once it has been looked at
            if !whole && (unsaved >= 4 << 20 || saved_at.elapsed() >= Duration::from_secs(5)) {
                w.sync_data().await.map_err(disk)?;
                self.save(h);
                (unsaved, saved_at) = (0, Instant::now());
            }
        }
        w.sync_data().await.map_err(disk)?;
        drop(w);
        let whole = self.st().items.get(h).is_some_and(|x| x.files[i].whole());
        if whole && !Self::right(path, &remote).await.map_err(disk)? {
            let mut st = self.st();
            let State { items, live, .. } = &mut *st;
            if let Some(f) = items.get_mut(h).and_then(|x| x.files.get_mut(i)) {
                f.have = Default::default();
            }
            if let Some(l) = live.get_mut(&(h.to_string(), i)) {
                l.wrong += 1;
                // once more, then it is what it is
                if l.wrong < 2 {
                    return Err("again");
                }
            }
            return Err("changed");
        }
        Ok(())
    }

    /// Is a whole file what its name and its check value say?
    async fn right(path: PathBuf, r: &Remote) -> std::io::Result<bool> {
        let (name, check) = (r.name.clone(), r.check);
        let look = move || {
            use std::io::Read;
            let mut f = std::fs::File::open(path)?;
            let mut c = aws_lc_rs::digest::Context::new(&aws_lc_rs::digest::SHA256);
            let mut buf = vec![0u8; 1 << 20];
            let mut first = true;
            loop {
                let n = f.read(&mut buf)?;
                if std::mem::take(&mut first) && !item::begins_right(&name, &buf[..n.min(4096)]) {
                    return Ok(false);
                }
                let Some(want) = check else { return Ok(true) };
                if n == 0 {
                    return Ok(c.finish().as_ref() == want);
                }
                c.update(&buf[..n]);
            }
        };
        tokio::task::spawn_blocking(look)
            .await
            .unwrap_or_else(|_| Err(std::io::ErrorKind::Other.into()))
    }

    fn ended(self: &Arc<Self>, h: &str, i: usize, job: u64, r: Result<(), &'static str>) {
        let now = self.ms();
        {
            let mut st = self.st();
            let Some(l) = st.live.get_mut(&(h.to_string(), i)) else {
                return;
            };
            // taken away by somebody meanwhile: its end says nothing any more
            let Some(at) = l.jobs.iter().position(|j| j.n == job) else {
                return;
            };
            l.jobs.remove(at);
            match r {
                Ok(()) => (l.tries, l.try_at) = (0, 0),
                // the gate wakes it, not a timer
                Err("gate") | Err("again") => {}
                Err(why) => {
                    l.tries += 1;
                    let minutes = RETRY_MINUTES
                        .get(l.tries as usize - 1)
                        .copied()
                        .unwrap_or(60);
                    l.try_at = now + minutes * 60_000;
                    if matches!(why, "refused" | "gone" | "changed") || l.tries > RETRIES {
                        l.failed = Some(why);
                    }
                }
            }
            l.tell();
        }
        self.save(h);
        self.poke.notify_one();
    }

    /// Moves a whole file into the keep directory, on a thread of its own.
    fn keep(self: Arc<Self>, h: String, i: usize) {
        tokio::spawn(async move {
            let at = {
                let st = self.st();
                st.items
                    .get(&h)
                    .map(|x| (self.item_name(x), x.files[i].name.clone()))
            };
            let Some((folder, name)) = at else { return };
            let (part, dir) = (self.part(&h, i), self.places.keep.clone());
            let r =
                tokio::task::spawn_blocking(move || item::keep(&part, &dir, &folder, &name)).await;
            let r = r.unwrap_or_else(|_| Err(std::io::ErrorKind::Other.into()));
            let mut gone = None;
            {
                let mut st = self.st();
                let State { items, live, .. } = &mut *st;
                let l = live.entry((h.clone(), i)).or_default();
                l.busy = false;
                match (r, items.get_mut(&h).and_then(|x| x.files.get_mut(i))) {
                    (Ok(rel), Some(f)) => {
                        f.have = Default::default();
                        f.kept = Some(rel);
                    }
                    // it was forgotten meanwhile
                    (Ok(rel), None) => gone = Some(rel),
                    (Err(e), _) => {
                        log::line(
                            log::Level::Error,
                            &format!("networks: keeping a file: {}", e.kind()),
                        );
                        l.try_at = self.ms() + 60_000;
                    }
                }
                l.tell();
            }
            if let Some(rel) = gone {
                self.unkeep(&rel);
            }
            self.save(&h);
        });
    }

    /// Before the program ends: transfers and sign-ins stop, every record is on the disk.
    pub fn stop(&self) {
        {
            let mut st = self.st();
            for n in 0..self.count() {
                self.end(&mut st, n);
            }
        }
        let all: Vec<String> = self.st().items.iter().map(|x| x.0.clone()).collect();
        for h in all {
            self.save(&h);
        }
    }
}

// ---- reading ----

/// What a read of a file that is not whole may be answered with at once.
#[derive(Debug, PartialEq, Eq)]
pub enum May {
    Read,
    /// In line, at this place when it is known.
    Queued(Option<u32>),
    Stopped,
    Failed(&'static str),
}

/// A read over a file that may still arrive: past what is here it waits, and never begins the transfer elsewhere by itself.
pub struct Reader {
    net: Arc<Net>,
    key: (String, usize),
    n: u64,
    file: Option<tokio::fs::File>,
    opening: Option<BoxFut<'static, std::io::Result<tokio::fs::File>>>,
    at: u64,
    len: u64,
    wait: Option<BoxFut<'static, ()>>,
}

impl Net {
    pub fn can_read(&self, h: &str, i: usize, at: u64) -> May {
        let (open, _) = self.gate.streams(Purpose::Net);
        let st = self.st();
        let Some(f) = st.items.get(h).and_then(|x| x.files.get(i)) else {
            return May::Failed("gone");
        };
        if f.kept.is_some() || f.have.until(at) > at {
            return May::Read;
        }
        if !open {
            return May::Stopped;
        }
        let Some(l) = st.live.get(&(h.to_string(), i)) else {
            return May::Read;
        };
        match (l.failed, l.jobs.first()) {
            (Some(w), _) => May::Failed(w),
            (_, Some(j)) if j.status == "queued" => May::Queued(j.place),
            _ => May::Read,
        }
    }

    /// `press`: a play, not a peek: what failed is tried again.
    pub fn read(self: &Arc<Self>, h: &str, i: usize, at: u64, press: bool) -> Result<Reader, No> {
        self.known(h, Some(i))?;
        let n = {
            let mut st = self.st();
            let State { items, live, .. } = &mut *st;
            let item = items.get_mut(h).ok_or(No::new(404, "unknown"))?;
            let l = live.entry((h.to_string(), i)).or_default();
            l.next += 1;
            let waits = !item.files[i].whole() && item.files[i].have.until(at) <= at;
            l.reads.insert(l.next, (at, waits));
            l.finish = true;
            if press {
                item.used = unix();
                if l.failed.take().is_some() {
                    (l.tries, l.try_at, l.wrong) = (0, 0, 0);
                }
            }
            l.next
        };
        self.poke.notify_one();
        let len = self.st().items.get(h).map_or(0, |x| x.files[i].length);
        Ok(Reader {
            net: self.clone(),
            key: (h.into(), i),
            n,
            file: None,
            opening: None,
            at,
            len,
            wait: None,
        })
    }
}

impl Drop for Reader {
    fn drop(&mut self) {
        let now = self.net.ms();
        if let Some(l) = self.net.st().live.get_mut(&self.key) {
            l.reads.remove(&self.n);
            if l.reads.is_empty() {
                l.stopped = false;
                l.left = now.max(1);
            }
        }
    }
}

impl tokio::io::AsyncRead for Reader {
    fn poll_read(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        use std::io::{Error, ErrorKind};
        use std::task::Poll;
        let this = &mut *self;
        if this.at >= this.len || buf.remaining() == 0 {
            return Poll::Ready(Ok(()));
        }
        loop {
            if let Some(w) = &mut this.wait {
                std::task::ready!(w.as_mut().poll(cx));
                this.wait = None;
            }
            // how far one may read now, and from which file
            let (until, path) = {
                let mut st = this.net.st();
                let State { items, live, .. } = &mut *st;
                let f = items.get(&this.key.0).and_then(|x| x.files.get(this.key.1));
                let Some(f) = f else {
                    return Poll::Ready(Err(Error::new(ErrorKind::NotFound, "it was removed")));
                };
                let l = live.entry(this.key.clone()).or_default();
                let until = match f.kept {
                    Some(_) => this.len,
                    None => f.have.until(this.at),
                };
                l.reads.insert(this.n, (this.at, until <= this.at));
                if until <= this.at {
                    if let Some(why) = l.failed {
                        return Poll::Ready(Err(Error::other(why)));
                    }
                    let mut says = l.says.subscribe();
                    drop(st);
                    this.net.poke.notify_one();
                    this.wait = Some(Box::pin(async move {
                        let _ = says.changed().await;
                    }));
                    continue;
                }
                let path = match &f.kept {
                    Some(k) => crate::paths::join_inside(&this.net.places.keep, k),
                    None => Some(this.net.part(&this.key.0, this.key.1)),
                };
                (until, path)
            };
            if this.file.is_none() {
                let at = this.at;
                let open = this.opening.get_or_insert_with(|| {
                    Box::pin(async move {
                        let p = path.ok_or(ErrorKind::NotFound)?;
                        let mut f = tokio::fs::File::open(p).await?;
                        f.seek(std::io::SeekFrom::Start(at)).await?;
                        Ok(f)
                    })
                });
                let r = std::task::ready!(open.as_mut().poll(cx));
                this.opening = None;
                this.file = Some(r?);
            }
            let Some(file) = &mut this.file else { continue };
            let n = ((until - this.at) as usize).min(buf.remaining());
            let mut part = tokio::io::ReadBuf::new(buf.initialize_unfilled_to(n));
            std::task::ready!(std::pin::Pin::new(file).poll_read(cx, &mut part))?;
            let n = part.filled().len();
            if n == 0 {
                return Poll::Ready(Err(ErrorKind::UnexpectedEof.into()));
            }
            buf.advance(n);
            this.at += n as u64;
            return Poll::Ready(Ok(()));
        }
    }
}
