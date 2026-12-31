// The layer at work: which networks are on, what was searched and listed, the items, and the one place that fetches their files.
// One lock over all of it, never held over an await.

use super::account::{Account, After, Past, Presses, Who};
use super::again::Want;
use super::copies::{For, Seeks};
use super::driver::*;
use super::facts::{ending, largest, sound, Can, Facts};
use super::handles::{random, Asker, Handles, Thing, What};
use super::id::Listed;
use super::item::{self, Bad, Item};
use super::notes::{clean, Notes, ABOUT_CHARS};
use super::registry::ANY;
use super::rules::{folder_ok, name_ok, query_ok, size_ok, source_ok, FOLDER_FILES, RAW_BYTES};
use super::send::{Deny, Sends, Shelf};
use super::settings::Loaded;
use super::share::{From, Holding, Its, Sharing};
use super::Remote;
use crate::cache::Mode;
use crate::egress::clock;
use crate::egress::{Gate, Never, Purpose};
use crate::log;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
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
/// For what somebody wrote about himself, and how often the owner may press for it.
const ABOUT: Duration = Duration::from_secs(20);
const ABOUTS: [(usize, u64); 1] = [(20, 60_000)];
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
/// So long a play waits for the first word of a source before its answer begins.
const ANSWER: Duration = Duration::from_secs(5);
/// A source that sends nothing for so long is given up.
const SILENT: u64 = 120_000;
/// One that takes the connection and says nothing about the file is given up sooner. In its line a file may wait.
const UNHEARD: u64 = 60_000;
/// Before that: a place among the sources and the connection, as long as `NetGate::source` allows for both.
const UNASKED: u64 = 50_000;
/// A sign-in that is not answered for so long is given up, and after so many nobody tries it again by himself.
const NO_ANSWER: u64 = 30_000;
const SILENCES: u32 = 3;
/// So long the owner who signs in is kept waiting for a look at the proxy: less than a page waits for the answer (60 s).
const LOOK_FIRST: u64 = 45_000;
/// Between two sign-ins that nobody pressed for, in milliseconds: a way that comes and goes is no reason for one each time.
const PACE: [u64; 3] = [15_000, 60_000, 300_000];
/// After so long without one the first pause counts again.
const PACE_OVER: u64 = 600_000;
/// Until "off" that could not be saved is tried again.
const OWED: u64 = 10_000;
const RETRY_MINUTES: [u64; 4] = [1, 5, 15, 60];
/// Then hourly, for a day.
const RETRIES: u32 = 4 + 24;
/// Before what was refused right after we cut its ask is asked once more, in ms (`File::cut`).
const AGAIN: u64 = 45_000;
/// Files asked of one source at once.
const OF_ONE: usize = 2;
/// So many files are looked over at once.
const LOOKS: usize = 2;
/// A read this far behind a transfer waits for it; one farther on gets its own.
const NEAR: u64 = 8 * 1024 * 1024;

const HAS_KEPT: &str = "it has kept files: add kept=delete or kept=leave";

/// What the layer refuses, as its routes answer it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct No(pub u16, pub &'static str, pub Option<u64>);

impl No {
    pub(super) fn new(code: u16, word: &'static str) -> No {
        No(code, word, None)
    }
}

pub struct Net {
    pub(super) slots: Vec<Slot>,
    pub(super) gate: Gate,
    pub(super) places: Places,
    /// Taken before `now` when both are held, never after it.
    saves: [Mutex<()>; 16],
    now: Mutex<State>,
    /// Of what strangers sent: searches and lists, also one that still arrives.
    memory: Arc<AtomicUsize>,
    /// How many files are looked over now, each on a thread that cannot be stopped.
    pub(super) looks: Arc<AtomicUsize>,
    /// `forget_all` is at work.
    forgets: std::sync::atomic::AtomicBool,
    pub(super) one: Vec<One>,
    /// What of the music here others may see.
    pub share: Sharing,
    /// What others fetch from here.
    pub sends: Sends,
    pub(super) poke: tokio::sync::Notify,
    clock: Instant,
    /// The same moment on the clock that goes on in a sleep.
    began: Option<clock::Moment>,
    /// Time that a test let pass.
    #[cfg(test)]
    pub ahead: AtomicU64,
    /// Less memory than `MEMORY`, for a test.
    #[cfg(test)]
    pub most: AtomicUsize,
    /// No sync works, for a test.
    #[cfg(test)]
    pub no_sync: std::sync::atomic::AtomicBool,
    /// How many looks have begun.
    #[cfg(test)]
    pub looked: AtomicUsize,
    /// How many records could not be written.
    #[cfg(test)]
    pub unwritten: AtomicUsize,
}

/// What a network does one at a time.
#[derive(Default)]
pub(super) struct One {
    list: tokio::sync::Mutex<()>,
    /// A sign-in begins only once nothing of the one before runs any more.
    sign_in: tokio::sync::Mutex<()>,
    /// Somebody's words about himself are asked for one at a time.
    about: tokio::sync::Mutex<()>,
    settings: Mutex<()>,
    /// One change of its account at a time.
    pub(super) account: tokio::sync::Mutex<()>,
    /// One is put on the list of what is looked for at a time: until it is written nobody else counts on it.
    pub(super) looking: tokio::sync::Mutex<()>,
}

/// Bytes that are counted for as long as this is there.
pub struct Counted {
    all: Arc<AtomicUsize>,
    n: usize,
}

impl Counted {
    fn add(&mut self, n: usize) {
        self.n += n;
        self.all.fetch_add(n, Ordering::Relaxed);
    }
}

impl Drop for Counted {
    fn drop(&mut self) {
        self.all.fetch_sub(self.n, Ordering::Relaxed);
    }
}

/// Work on the disk: a sync takes half a minute while the disk is busy, and the requests of others do not wait for it.
pub(crate) fn on_disk<T>(f: impl FnOnce() -> T) -> T {
    use tokio::runtime::{Handle, RuntimeFlavor};
    let many = |h: Handle| h.runtime_flavor() == RuntimeFlavor::MultiThread;
    match Handle::try_current().is_ok_and(many) {
        true => tokio::task::block_in_place(f),
        false => f(),
    }
}

/// A number nothing had before in this run.
pub(super) fn fresh() -> u64 {
    static N: AtomicU64 = AtomicU64::new(1);
    N.fetch_add(1, Ordering::Relaxed)
}

pub struct Places {
    pub cache: PathBuf,
    pub keep: PathBuf,
    /// `None`: nothing is kept over a restart (`--no-cache`).
    pub data: Option<PathBuf>,
}

pub struct Slot {
    pub driver: Arc<dyn Driver>,
    /// The account when none is stored, for a test.
    #[cfg(test)]
    pub login: Option<Login>,
}

#[derive(Default)]
pub(super) struct State {
    pub(super) nets: Vec<Now>,
    pub(super) handles: Handles,
    pub(super) searches: HashMap<String, Search>,
    lists: HashMap<String, (Arc<List>, usize, u64)>,
    pub(super) items: BTreeMap<String, Item>,
    pub(super) live: HashMap<(String, usize), Live>,
    pub(super) seeks: Seeks,
    /// The number of the way at the last look.
    pub(super) way: u64,
}

#[derive(Default)]
pub(super) struct Now {
    pub(super) on: bool,
    saved: bool,
    signed: Signed,
    pub(super) since: u64,
    pub(super) retry_at: Option<Due>,
    pub(super) tries: u32,
    me: Option<String>,
    pub(super) run: Option<JoinHandle<()>>,
    gate: Option<NetGate>,
    pub(super) who: Who,
    /// Its file could not be read (`settings::Loaded::unread`).
    unread: bool,
    /// "Off", of the network or of its sharing, is not in the file yet, and is written at this time of this run.
    owed: Option<u64>,
    /// The account is being written down: no sign-in begins before.
    hold: bool,
    /// So many sign-ins in a row were not answered.
    pub(super) silent: u32,
    /// It had no room, and until it lets somebody in no way there is tried before this.
    full: Option<Due>,
    /// The address the network said we come from, in this sign-in.
    seen: Option<IpAddr>,
    /// The owner wants it now: the next sign-in waits for nothing.
    pub(super) wanted: bool,
    /// Under `One::account` a sign-in waits until its login may go out, or what it changed is not taken back yet: no other one begins.
    asks: bool,
    /// The record was read after the start and not written since, so it may say something else than what holds.
    late: bool,
    /// When the last sign-in began that nobody pressed for, and which pause follows it.
    unasked: Option<(u64, usize)>,
    /// When the owner signed in, looked at the password, asked for a name, and another device pressed "sign in".
    presses: [Presses; 4],
    /// When it searched.
    asked: VecDeque<u64>,
    /// What people wrote to the account there, in this run.
    notes: Notes,
    /// When the owner asked for somebody's words.
    abouts: Presses,
}

/// When something is tried again: in Unix seconds for the page, and in the time that no clock setting moves (`Net::past`).
#[derive(Clone, Copy)]
pub(super) struct Due {
    at: u64,
    past: u64,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
enum Signed {
    #[default]
    Out,
    Connecting,
    /// It does not answer, or has no room; tried again.
    Server(&'static str),
    Ready,
    /// With the word for why.
    Refused(&'static str),
}

pub(super) struct Search {
    net: usize,
    pub(super) what: For,
    rows: Vec<Value>,
    bytes: Counted,
    from: HashMap<String, usize>,
    cut: usize,
    begun: u64,
    last: u64,
    pub(super) ended: Option<u64>,
    pub(super) says: watch::Sender<u64>,
    run: Option<JoinHandle<()>>,
}

/// A folder's list as it came, whole or cut.
pub struct List {
    pub net: usize,
    pub at: Place,
    pub files: Vec<Found>,
    pub folders: Vec<(String, String, Option<u32>)>,
    pub cut: bool,
    pub bytes: Counted,
}

/// What this run knows of one file beside its record.
pub(super) struct Live {
    says: watch::Sender<u64>,
    /// Reads that are open: where, whether they wait, and whether it is a play and not a peek.
    reads: HashMap<u64, (u64, bool, bool)>,
    left: u64,
    /// A read began it, so a small one is fetched to its end.
    finish: bool,
    /// Paused while somebody read it: it waits with him. One paused before is fetched when it is played.
    stopped: bool,
    pub(super) jobs: Vec<Job>,
    /// Another one when its bytes went: who reads the part opens it again.
    pub(super) part: u64,
    pub(super) tries: u32,
    pub(super) try_at: u64,
    pub(super) failed: Option<&'static str>,
    /// What went wrong last.
    pub(super) why: &'static str,
    /// Another one when it is bound to another copy with other bytes: who reads the old one ends.
    pub(super) copy: u64,
    /// The copies that were given up for another one, by network and source.
    pub(super) tried: Vec<(usize, String)>,
    /// When another copy was searched for last.
    pub(super) sought: Option<u64>,
    /// Its check value or its first bytes were wrong, so often.
    pub(super) wrong: u32,
    /// The number of the move into the keep directory that is under way, or 0.
    pub(super) busy: u64,
    /// Its part is being deleted: nothing is written there yet.
    pub(super) clearing: u32,
    /// Its bytes went, and the record may still name them. Nothing is fetched until it was written: a new part that is long
    /// enough would make the next start believe them. 0: it was; else when `fetch` has it written, `u64::MAX` while that goes on.
    pub(super) unsaid: u64,
    rate: (u64, u64, u64), // bytes a second, since when, bytes at that time
}

pub(super) struct Job {
    n: u64,
    at: u64,
    status: &'static str,
    place: Option<u32>,
    /// Looks over a file that is here: it needs no network, and does not end with one.
    look: bool,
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
            part: fresh(),
            tries: 0,
            try_at: 0,
            failed: None,
            why: "",
            copy: 0,
            tried: Vec::new(),
            sought: None,
            wrong: 0,
            busy: 0,
            clearing: 0,
            unsaid: 0,
            rate: (0, 0, 0),
        }
    }
}

impl Live {
    pub(super) fn played(&self) -> bool {
        self.reads.values().any(|r| r.2)
    }
    pub(super) fn tell(&self) {
        self.says.send_modify(|n| *n += 1);
    }
    /// Its transfers. -> was one of them asking somebody, in their line or arriving? Then it is for `File::cut`.
    pub(super) fn stop(&mut self) -> bool {
        let all = self.jobs.len();
        self.jobs.retain(|j| {
            if !j.look {
                j.run.abort();
            }
            j.look
        });
        self.rate = (0, 0, 0);
        self.jobs.len() < all
    }
    /// All of it: its bytes go.
    pub(super) fn end(&mut self) {
        self.stop();
        for j in self.jobs.drain(..) {
            j.run.abort();
        }
    }
    pub(super) fn fail(&mut self, why: &'static str, now: u64) {
        (self.tries, self.why) = (self.tries + 1, why);
        let minutes = RETRY_MINUTES.get(self.tries as usize - 1);
        self.try_at = now + minutes.copied().unwrap_or(60) * 60_000;
        if matches!(why, "refused" | "gone" | "changed") || self.tries > RETRIES {
            self.failed = Some(why);
        }
    }
}

/// Does a viewing lease name this file?
pub type Watched<'a> = &'a dyn Fn(&str, usize) -> bool;

/// What the rest of the bridge knows at a tick.
pub struct Around<'a> {
    pub starved: bool,
    /// "Stop all": nothing for later begins.
    pub quiet: bool,
    /// The cache's.
    pub limit: u64,
    pub watched: Watched<'a>,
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

pub(super) fn unix() -> u64 {
    #[cfg(test)]
    return crate::api::now() - SET_BACK.with(|s| s.get());
    #[cfg(not(test))]
    crate::api::now()
}

#[cfg(test)]
thread_local! {
    /// The system's clock was set back by so many seconds.
    pub static SET_BACK: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

impl Net {
    pub fn new(slots: Vec<Slot>, gate: Gate, places: Places) -> Arc<Net> {
        let some = ANY && !slots.is_empty();
        let share = Sharing::load(places.data.as_deref().filter(|_| some));
        let mut st = State {
            way: gate.now().n,
            ..State::default()
        };
        let mut ups = Vec::new();
        for s in slots.iter().filter(|_| ANY) {
            let Loaded {
                on,
                who,
                up,
                unread,
                note,
            } = match &places.data {
                Some(d) => super::settings::load(d, s.driver.facts()),
                None => Loaded::default(),
            };
            #[cfg(test)]
            let who = {
                let mut who = who;
                if let Some(l) = &s.login {
                    who.give(l.clone());
                }
                who
            };
            if let Some(n) = note {
                log::line(log::Level::Error, &n);
            }
            let mut who = who;
            let on = super::first::waits(s.driver.facts(), on, &mut who);
            ups.push(up);
            st.nets.push(Now {
                on,
                saved: !unread,
                unread,
                who,
                since: unix(),
                ..Now::default()
            });
        }
        if places.data.is_some() {
            // one by one: to collect them would bring a sort of its own into the program
            for (h, item) in item::load_all(&places.cache, &places.keep) {
                // what is not here now may still be in the record: a part was found too short, or a kept file gone
                for (i, f) in item.files.iter().enumerate() {
                    if f.kept.is_none() && f.have.sum() == 0 {
                        st.live.entry((h.clone(), i)).or_default().unsaid = 1;
                    }
                }
                st.items.insert(h, item);
            }
        }
        let net = Arc::new(Net {
            one: slots.iter().map(|_| One::default()).collect(),
            slots,
            gate,
            places,
            saves: Default::default(),
            now: Mutex::new(st),
            memory: Default::default(),
            looks: Default::default(),
            share,
            sends: Sends::new(ups),
            forgets: Default::default(),
            poke: Default::default(),
            clock: Instant::now(),
            began: clock::now(),
            #[cfg(test)]
            ahead: Default::default(),
            #[cfg(test)]
            most: AtomicUsize::new(MEMORY),
            #[cfg(test)]
            no_sync: Default::default(),
            #[cfg(test)]
            looked: Default::default(),
            #[cfg(test)]
            unwritten: Default::default(),
        });
        for n in (0..net.count()).filter(|n| net.facts(*n).can(Can::Share)) {
            net.slots[n].driver.share(Shelf::new(&net, n));
        }
        net
    }

    pub(super) fn st(&self) -> MutexGuard<'_, State> {
        self.now.lock().unwrap()
    }
    pub fn ms(&self) -> u64 {
        let ms = self.clock.elapsed().as_millis() as u64;
        #[cfg(test)]
        let ms = ms + self.ahead.load(Ordering::Relaxed);
        ms
    }
    /// Milliseconds of this run, those too in which the computer slept.
    fn past(&self) -> u64 {
        let ms = clock::gone(self.began).as_millis() as u64;
        #[cfg(test)]
        let ms = ms + self.ahead.load(Ordering::Relaxed);
        ms.max(self.ms())
    }
    fn due(&self, at: u64) -> Due {
        let past = self.past() + at.saturating_sub(unix()) * 1000;
        Due { at, past }
    }
    /// For the page: another time than was said first only when the clock was set meanwhile.
    fn due_at(&self, d: Due) -> u64 {
        let at = unix() + d.past.saturating_sub(self.past()).div_ceil(1000);
        match at.abs_diff(d.at) <= 5 {
            true => d.at,
            false => at,
        }
    }
    /// How many networks. When none is built in, the compiler knows that and leaves out what only a network's work needs.
    pub fn count(&self) -> usize {
        match ANY {
            true => self.slots.len(),
            false => 0,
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
    /// Neither a driver nor anything one left behind.
    pub fn nothing_to_do(&self) -> bool {
        self.count() == 0 && self.st().items.is_empty()
    }
    /// Something outside changed: who watches what.
    pub fn look_again(&self) {
        self.poke.notify_one();
    }
    /// Until something may have to begin or end.
    pub async fn poked(&self) {
        self.poke.notified().await;
    }

    // ---- the networks ----

    pub(super) fn state_word(
        &self,
        n: usize,
        x: &Now,
        open: bool,
    ) -> (&'static str, Option<&'static str>) {
        let f = self.facts(n);
        if !x.on {
            let kept = !f.makes() || self.places.data.is_some();
            let why = match (kept, x.who.first.waits) {
                (false, _) => Some("not-kept"),
                (true, true) => Some("first-use"),
                (true, false) => None,
            };
            return ("off", why);
        }
        if f.account != super::facts::AccountKind::None && x.who.current().is_none() {
            return match x.signed {
                Signed::Refused(why) => ("refused", Some(why)),
                _ if x.who.first.past == Past::Denied => ("refused", Some("denied")),
                _ => ("signed-out", None),
            };
        }
        if !open {
            return ("stopped", Some("gate"));
        }
        match x.signed {
            Signed::Ready => ("ready", None),
            Signed::Refused(why) => ("refused", Some(why)),
            Signed::Server(why) => ("connecting", Some(why)),
            Signed::Out | Signed::Connecting => ("connecting", None),
        }
    }

    pub fn json(&self) -> Value {
        let (open, via) = self.gate.streams(Purpose::Net);
        // before the lock that all the work here needs
        let shown = self.share.shown();
        let st = self.st();
        let nets: Vec<Value> = (0..self.count())
            .map(|n| {
                let x = &st.nets[n];
                let (state, why) = match self.state_word(n, x, open) {
                    // the gate is open and still not for a network
                    ("stopped", _) if via == "proxy" => ("stopped", Some("plugin-proxy")),
                    s => s,
                };
                let of = x.who.denied().filter(|_| state == "refused");
                json!({
                    "id": self.facts(n).id, "on": x.on, "state": state, "why": why, "whyUser": of, "since": x.since,
                    "retryAt": x.retry_at.map(|d| self.due_at(d)), "account": x.who.json(), "via": via,
                    "first": x.who.first(), "search": x.who.search,
                    "share": shown.json(x.who.shares(), x.saved),
                    "uploads": self.sends.json(n),
                    // another number when something came: not what, and not from whom
                    "wrote": x.notes.serial(),
                    "listen": { "on": false, "port": null, "open": false },
                })
            })
            .collect();
        json!({ "networks": nets })
    }

    /// `json` for a page on this computer: with the address that each network says we come from, which is the owner's own or his VPN's.
    pub fn json_here(&self) -> Value {
        let mut v = self.json();
        for (n, x) in self.st().nets.iter().enumerate().take(self.count()) {
            v["networks"][n]["seenAt"] = x.seen.map_or(
                Value::Null,
                |ip| json!({ "ip": ip.to_string(), "public": crate::netguard::ip_public(ip) }),
            );
        }
        v
    }

    /// Is there a network that sends, or would if the gate were open? The watch over the proxy goes on for it.
    pub fn wants_out(&self) -> bool {
        let (open, via) = self.gate.streams(Purpose::Net);
        // a way that is open and still not for a network
        if !open && via != "closed" {
            return false;
        }
        let st = self.st();
        let word = |(n, x)| self.state_word(n, x, open).0;
        let wants = |w| matches!(w, "ready" | "connecting" | "stopped");
        st.nets.iter().enumerate().map(word).any(wants)
    }

    pub(super) fn word(&self, st: &State, n: usize) -> &'static str {
        let (open, _) = self.gate.streams(Purpose::Net);
        self.state_word(n, &st.nets[n], open).0
    }

    /// May others have something of the owner's here at this moment? Only while he is signed in, wants to share there, and the gate is
    /// open.
    pub fn shares(&self, n: usize) -> bool {
        let (open, _) = self.gate.streams(Purpose::Net);
        self.shares_in(&self.st(), n, open)
    }

    fn shares_in(&self, st: &State, n: usize, open: bool) -> bool {
        let x = &st.nets[n];
        let over = x.gate.as_ref().is_none_or(NetGate::is_over);
        self.facts(n).can(Can::Share)
            && self.state_word(n, x, open).0 == "ready"
            && !over
            && x.who.shares()
    }

    /// The gate of the sign-in that is ready. What was begun with it counts only while it is not over.
    fn ready(&self, n: usize) -> Result<NetGate, No> {
        let st = self.st();
        match (self.word(&st, n), &st.nets[n].gate) {
            ("ready", Some(g)) => Ok(g.clone()),
            (word, _) => Err(No::new(409, word)),
        }
    }

    /// Asked again under the lock before something of it is stored.
    fn still(&self, st: &State, n: usize, g: &NetGate) -> Result<(), No> {
        match g.is_over() {
            true => Err(self.stopped(st, n)),
            false => Ok(()),
        }
    }

    fn stopped(&self, st: &State, n: usize) -> No {
        match self.word(st, n) {
            // signed in anew already: what was asked before is gone all the same
            "ready" => No::new(409, "stopped"),
            word => No::new(409, word),
        }
    }

    /// Takes effect first and is saved after.
    pub fn turn(self: &Arc<Self>, n: usize, on: bool) {
        if !on {
            self.st().nets[n].who.first.waits = false;
            return self.turn_off(n);
        }
        self.set_on(n, true);
    }

    pub(super) fn turn_off(self: &Arc<Self>, n: usize) {
        self.set_on(n, false);
    }

    fn set_on(self: &Arc<Self>, n: usize, on: bool) {
        // whether it waits for a first press goes by what is in there
        if on && self.facts(n).makes() {
            on_disk(|| self.read_late(n));
        }
        {
            let mut st = self.st();
            let x = &mut st.nets[n];
            // one that asks nobody to sign in waits for a press again, unless it has a login that was taken
            let on = on
                && (x.on || self.places.data.is_none() || {
                    x.who.first.waits = false;
                    super::first::waits(self.facts(n), true, &mut x.who)
                });
            if x.on != on {
                x.on = on;
                (x.since, x.tries, x.retry_at) = (unix(), 0, None);
                x.wanted = on;
            }
            if !on {
                self.end(&mut st, n);
                st.nets[n].who.signed_out();
            }
        }
        self.save_or_owe(n, !on);
        self.poke.notify_one();
    }

    /// The page's word that a plugin which is on names this network, or that the last one left. Nothing is connected or disconnected by
    /// it. Without it nobody is asked there for a song, and what was being asked ends.
    pub fn set_search(self: &Arc<Self>, n: usize, yes: bool) {
        // what stands in the file is older than this
        on_disk(|| self.read_late(n));
        {
            let mut st = self.st();
            let was = std::mem::replace(&mut st.nets[n].who.search, yes);
            let x = &st.nets[n];
            // the file may say something else than this run
            if was == yes && !x.unread && !x.late {
                return;
            }
            if !yes {
                self.end_searches(&mut st, n);
            }
        }
        self.save_or_owe(n, !yes);
        self.poke.notify_one();
    }

    /// May it be searched there now, whatever its state?
    fn searched(&self, st: &State, n: usize) -> Result<(), No> {
        match st.nets[n].who.search {
            true => Ok(()),
            false => Err(No::new(409, "no-search")),
        }
    }

    pub fn may_search(&self, n: usize) -> Result<(), No> {
        self.searched(&self.st(), n)
    }

    /// As with a plugin that names each network, in the memory only.
    #[cfg(test)]
    pub fn searchable(self: Arc<Self>) -> Arc<Self> {
        self.st().nets.iter_mut().for_each(|x| x.who.search = true);
        self
    }

    /// `less`: what is turned off here would be on again after the next start, so it is tried until it is written.
    pub(super) fn save_or_owe(&self, n: usize, less: bool) {
        if !on_disk(|| self.save_settings(n)) && less && self.places.data.is_some() {
            let again = self.ms() + OWED;
            self.st().nets[n].owed = Some(again);
        }
    }

    /// May the owner's music be seen there? Takes effect first and is saved after. No sign-in begins or is taken back meanwhile.
    pub async fn set_share(self: &Arc<Self>, n: usize, on: bool) -> Result<(), No> {
        let _one = match on {
            true => self.one[n].account.lock().await,
            false => self.account_now(n).await,
        };
        let known = on_disk(|| {
            let _one = self.one[n].settings.lock().unwrap();
            self.have_read(n)
        });
        if !known {
            return Err(No::new(500, "not-saved"));
        }
        if !self.st().nets[n].who.set_share(on) {
            // without an account nothing is shared
            return match on {
                true => Err(No::new(409, "signed-out")),
                false => Ok(()),
            };
        }
        // nothing of it goes out any more when this returns
        if !on {
            self.sends.end(n, Deny::NotShared, self.ms());
        }
        self.sends.tell();
        self.save_or_owe(n, !on);
        self.poke.notify_one();
        Ok(())
    }

    /// Would this let more out than now?
    pub fn is_more(&self, n: usize, slots: Option<usize>, limit: Option<u64>) -> bool {
        let (up, all) = (self.sends.up(n), |l: u64| if l == 0 { u64::MAX } else { l });
        slots.is_some_and(|s| s > up.slots) || limit.is_some_and(|l| all(l) > all(up.limit))
    }

    /// How many may fetch from here at once there, and how fast. In effect before it is saved.
    pub fn set_up(&self, n: usize, slots: Option<usize>, limit: Option<u64>) {
        self.sends.set_up(n, slots, limit, self.ms());
        self.save_or_owe(n, true);
    }

    /// What of sharing could not be read or written is tried again now and then.
    /// `tidy`: is an item here? Asked now and then, to forget the names of what is gone.
    pub fn tend_share(&self, tidy: Option<&dyn Fn(&str) -> bool>) {
        on_disk(|| {
            if let Some(here) = tidy {
                self.share.tidy(here);
            }
            self.share.tend();
        });
    }

    fn holding_of(&self, h: &str, i: &Item) -> Option<Holding> {
        let one = |(n, f): (usize, &item::File)| Its {
            name: f.name.clone(),
            called: f.called(),
            now: f.copy.as_ref().map(|c| {
                let at = (c.net.clone(), c.at.source.clone(), c.at.folder.clone());
                (From::Net(at.0, at.1, at.2), c.at.name.clone())
            }),
            length: f.length,
            at: match &f.kept {
                Some(k) => crate::paths::join_inside(&self.places.keep, k),
                None => f.whole().then(|| self.part(h, n)),
            },
            asked: false,
            untold: false,
        };
        // another copy may make music of an audiobook's ending, and what is left out before is out then
        let any = i.files.iter().any(|f| sound(&f.name));
        any.then(|| Holding {
            h: h.into(),
            from: From::Net(i.net.clone(), i.source.clone(), i.folder.clone()),
            private: false,
            tracker: false,
            files: i.files.iter().enumerate().map(one).collect(),
        })
    }

    /// What the sources of an item and of its other copies are called, their folders and the files there: no names for others.
    pub fn named_there(&self, h: &str) -> BTreeSet<String> {
        let st = self.st();
        let item = st.items.get(h);
        let one = |x: &Item| {
            let first = [x.source.clone(), x.folder.clone()];
            let now = (0..x.files.len()).filter_map(|i| x.remote(i));
            let now = now.flat_map(|r| [r.source, r.folder, r.name]);
            let names = x.files.iter().map(|f| f.name.clone());
            first.into_iter().chain(names).chain(now).collect()
        };
        item.map(one).unwrap_or_default()
    }

    /// An item with songs, as sharing sees it.
    pub fn holding(&self, h: &str) -> Option<Holding> {
        self.holding_of(h, self.st().items.get(h)?)
    }

    pub fn holdings(&self) -> Vec<Holding> {
        let st = self.st();
        let all = st.items.iter();
        all.filter_map(|(h, i)| self.holding_of(h, i)).collect()
    }

    /// Writes down what holds now: of two changes at once the later one may be here first.
    pub(super) fn save_settings(&self, n: usize) -> bool {
        let _one = self.one[n].settings.lock().unwrap();
        if !self.have_read(n) {
            return false;
        }
        let what = {
            let st = self.st();
            self.record(n, &st.nets[n].who, st.nets[n].on)
        };
        let (id, to) = (self.facts(n).id, self.places.data.as_ref());
        let saved = to.is_some_and(|d| super::settings::save(d, id, &what).is_ok());
        let x = &mut self.st().nets[n];
        x.saved = saved;
        x.late &= !saved;
        x.owed = x.owed.filter(|_| !saved);
        self.sends.saved(n, saved);
        saved
    }

    /// Is the file read, now at the latest?
    pub(super) fn read_late(&self, n: usize) -> bool {
        let _one = self.one[n].settings.lock().unwrap();
        self.have_read(n)
    }

    /// What stands in the network's file.
    fn record(&self, n: usize, who: &Who, on: bool) -> Value {
        super::settings::with(who.file(on), &self.sends.up(n))
    }

    /// Under `One::settings`. Reads the file again that could not be read before, and puts it under what came since. `false`: still
    /// not, so nothing may be written over it.
    fn have_read(&self, n: usize) -> bool {
        let Some(d) = self
            .places
            .data
            .as_ref()
            .filter(|_| self.st().nets[n].unread)
        else {
            return true;
        };
        // with a look at the mark: what was forgotten is not read back
        let was = super::settings::load(d, self.facts(n));
        if !was.unread {
            let x = &mut self.st().nets[n];
            (x.unread, x.late) = (false, true);
            x.who.join(was.who);
            self.sends.join(n, was.up);
            // as at a start: that it was set aside, never what is in it
            if let Some(n) = was.note {
                log::line(log::Level::Error, &n);
            }
        }
        !was.unread
    }

    // ---- the account ----

    /// Counts a press of the owner of this kind, unless there were too many.
    fn press(&self, st: &mut State, n: usize, kind: usize) -> Result<(), No> {
        const LIMITS: [&[(usize, u64)]; 4] = [
            &[(5, 600_000), (20, 86_400_000)],
            &[(5, 60_000)],
            &[(10, 60_000)],
            &[(5, 600_000), (20, 86_400_000)],
        ];
        let r = st.nets[n].presses[kind].press(LIMITS[kind], self.ms());
        r.map_err(|ms| No(429, "limit", Some(ms.div_ceil(1000))))
    }

    /// Signs in with an account the owner chose just now. `made`: its password was made here. The one before stays stored until the
    /// network takes this one. With the gate closed nothing goes out, nothing is written, and nothing of it stays in the memory.
    pub async fn sign_in_as(
        self: &Arc<Self>,
        n: usize,
        a: Account,
        made: bool,
        own: impl Fn() -> Never,
    ) -> Result<(), No> {
        let _one = self.one[n].account.lock().await;
        self.choose_and_go(n, a, made, own).await
    }

    /// `One::account` for what does not wait for a look at the proxy: a sign-in that does is ended first, and nothing of its login was
    /// sent.
    async fn account_now(&self, n: usize) -> tokio::sync::MutexGuard<'_, ()> {
        let mut one = std::pin::pin!(self.one[n].account.lock());
        loop {
            {
                let mut st = self.st();
                if st.nets[n].asks && !self.gate.proxy_checked() {
                    self.end(&mut st, n);
                }
            }
            let soon = Duration::from_millis(100);
            if let Ok(one) = tokio::time::timeout(soon, one.as_mut()).await {
                return one;
            }
        }
    }

    /// Under `One::account`.
    pub(super) async fn choose_and_go(
        self: &Arc<Self>,
        n: usize,
        a: Account,
        made: bool,
        own: impl Fn() -> Never,
    ) -> Result<(), No> {
        let open = || self.gate.streams(Purpose::Net).0;
        let closed = No::new(409, "stopped");
        if made && self.places.data.is_none() {
            return Err(No::new(409, "cache-off"));
        }
        // the login that is there counts here, and nothing is written over a file that was not read
        if open() && self.st().nets[n].unread {
            let me = self.clone();
            let read = tokio::task::spawn_blocking(move || {
                let _one = me.one[n].settings.lock().unwrap();
                me.have_read(n)
            });
            if !read.await.unwrap_or(false) {
                return Err(No::new(500, "not-saved"));
            }
        }
        let (was_on, waited, before) = {
            let mut st = self.st();
            if !open() {
                return Err(closed);
            }
            // what the bridge makes by itself has the limit of names, and leaves the owner his presses
            if !a.auto {
                self.press(&mut st, n, 0)?;
            }
            let before = st.nets[n].who.choose(a, made);
            let before = before.ok_or(No::new(409, "too-many-waiting"))?;
            self.end(&mut st, n);
            let x = &mut st.nets[n];
            (x.tries, x.retry_at, x.silent, x.since) = (0, None, 0, unix());
            (x.hold, x.unasked, x.wanted) = (true, None, false);
            let waited = std::mem::take(&mut x.who.first.waits);
            (std::mem::replace(&mut x.on, true), waited, before)
        };
        let me = self.clone();
        let back = |made: bool| async move {
            {
                let mut st = me.st();
                me.end(&mut st, n);
                let x = &mut st.nets[n];
                x.who.unchoose(before);
                // "off" meanwhile was the later press
                x.who.first.waits |= waited && x.on;
                (x.hold, x.asks, x.on) = (false, false, x.on && was_on);
                if !x.on {
                    x.who.signed_out();
                }
            }
            if !made {
                return true;
            }
            let me = me.clone();
            let gone = tokio::task::spawn_blocking(move || me.save_settings(n)).await;
            gone.unwrap_or(false)
        };
        if made {
            let me = self.clone();
            let saved = tokio::task::spawn_blocking(move || me.save_settings(n)).await;
            if !saved.unwrap_or(false) {
                back(true).await;
                return Err(No::new(500, "not-saved"));
            }
        }
        let (says, begun) = tokio::sync::oneshot::channel();
        let never = own();
        let goes = {
            let mut st = self.st();
            (st.nets[n].hold, st.nets[n].asks) = (false, true);
            // turned off meanwhile: that was the later press
            let goes = open() && st.nets[n].on;
            if goes {
                self.sign_in(&mut st, n, never, Some(says));
            }
            goes
        };
        // the gate may close at any moment until the login is used for the first time
        if goes && begun.await == Ok(true) {
            self.st().nets[n].asks = false;
            return Ok(());
        }
        let unchecked = open() && !self.gate.proxy_checked();
        match back(made).await {
            true if unchecked => Err(No::new(409, "unchecked")),
            true => Err(closed),
            // the password that was made is still in the file
            false => Err(No::new(500, "not-saved")),
        }
    }

    /// Nothing is written until `go` has something.
    #[cfg(test)]
    pub fn hold_saves(self: &Arc<Self>, n: usize) -> std::sync::mpsc::Sender<()> {
        let (go, wait) = std::sync::mpsc::channel();
        let (held, is_held) = std::sync::mpsc::channel();
        let me = self.clone();
        std::thread::spawn(move || {
            let _one = me.one[n].settings.lock().unwrap();
            let _ = held.send(());
            let _ = wait.recv();
        });
        is_held.recv().unwrap();
        go
    }

    /// While it is held no login is used.
    #[cfg(test)]
    pub async fn no_sign_in(&self, n: usize) -> tokio::sync::MutexGuard<'_, ()> {
        self.one[n].sign_in.lock().await
    }

    /// The time of the next try has come.
    #[cfg(test)]
    pub fn at_once(&self, n: usize) {
        let mut st = self.st();
        (st.nets[n].retry_at, st.nets[n].unasked) = (None, None);
        drop(st);
        self.poke.notify_one();
    }

    /// Tries the account again that is there; nothing to do while it is signed in. `own`: pressed on this computer. What other devices
    /// press is counted apart, so that they cannot use up the owner's presses.
    pub async fn sign_in_again(&self, n: usize, own: bool) -> Result<(), No> {
        let _one = self.one[n].account.lock().await;
        let mut st = self.st();
        match self.word(&st, n) {
            w @ ("off" | "stopped" | "signed-out") => return Err(No::new(409, w)),
            "ready" => return Ok(()),
            _ if st.nets[n].who.current().is_none() => return Err(No::new(409, "signed-out")),
            // the next name comes by itself
            _ if st.nets[n].who.auto_waits() && st.nets[n].who.login().is_none() => return Ok(()),
            _ => {}
        }
        self.try_again(&mut st, n, own)?;
        drop(st);
        self.poke.notify_one();
        Ok(())
    }

    fn try_again(&self, st: &mut State, n: usize, own: bool) -> Result<(), No> {
        self.press(st, n, if own { 0 } else { 3 })?;
        self.end(st, n);
        let x = &mut st.nets[n];
        x.who.pressed();
        x.wanted = true;
        (x.tries, x.retry_at, x.silent, x.since) = (0, None, 0, unix());
        Ok(())
    }

    /// Nobody answered three times, and nothing tries that login again by itself: the owner's next first press does, as one on "sign in" would.
    pub(super) fn after_silence(&self, st: &mut State, n: usize, own: bool) -> Result<(), No> {
        match st.nets[n].signed == Signed::Refused("silent") {
            true => self.try_again(st, n, own),
            false => Ok(()),
        }
    }

    /// Signs out and forgets the account: at once in the memory, then on the disk. `Err`: it is still there, and not used again.
    pub async fn forget_account(self: &Arc<Self>, n: usize) -> Result<(), No> {
        let _one = self.account_now(n).await;
        {
            let mut st = self.st();
            st.nets[n].on = false;
            self.end(&mut st, n);
            let x = &mut st.nets[n];
            x.who.forget(self.facts(n));
            (x.tries, x.retry_at, x.silent, x.since) = (0, None, 0, unix());
        }
        let me = self.clone();
        let gone = tokio::task::spawn_blocking(move || {
            let Some(d) = &me.places.data else {
                return true;
            };
            let _one = me.one[n].settings.lock().unwrap();
            // of a file that could not be read only the times and the settings are wanted, and it goes in any case
            let unread = std::mem::take(&mut me.st().nets[n].unread);
            let (mut was, up) = match unread {
                true => {
                    let was = super::settings::read(d, me.facts(n));
                    (was.who, was.up)
                }
                false => Default::default(),
            };
            was.forget(me.facts(n));
            me.sends.join(n, up);
            me.sends.forget(n);
            let what = {
                let mut st = me.st();
                let who = &mut st.nets[n].who;
                // while this waited for the lock the file may have been read, and its login joined
                who.forget(me.facts(n));
                who.join(was);
                me.record(n, who, false)
            };
            let gone = super::settings::forget(d, me.facts(n).id, &what);
            let x = &mut me.st().nets[n];
            (x.saved, x.owed) = (gone, None);
            gone
        });
        match gone.await.unwrap_or(false) {
            true => Ok(()),
            false => Err(No::new(500, "not-saved")),
        }
    }

    /// The password of the name that is kept, for the owner's eyes.
    pub fn show_password(&self, n: usize) -> Result<String, No> {
        let mut st = self.st();
        let pass = st.nets[n].who.shown().ok_or(No::new(404, "no-account"))?;
        self.press(&mut st, n, 1)?;
        log::line(log::Level::Info, "networks: the password was shown");
        Ok(pass)
    }

    /// A name to begin with. Nothing is sent anywhere, and it counts nowhere.
    pub fn propose_name(&self, n: usize) -> Result<String, No> {
        let f = self.facts(n);
        let form = f.name_form.as_ref();
        let form = form.filter(|_| super::account::Kind::Kept.fits(f));
        let form = form.ok_or(No::new(400, "kind"))?;
        self.press(&mut self.st(), n, 2)?;
        Ok(super::account::name(form, &mut rand::rng()))
    }

    /// The login to use now. A name for this run of the bridge is made here, once its time is on the disk: a bridge that starts again
    /// and again makes a few and waits. `Err`: the word for why there is none, and when there may be one.
    async fn login(
        self: &Arc<Self>,
        n: usize,
    ) -> Result<Option<Login>, (&'static str, Option<u64>)> {
        let f = self.facts(n);
        if f.account == super::facts::AccountKind::None {
            return Ok(None);
        }
        let (now, at, auto) = {
            let mut st = self.st();
            let who = &mut st.nets[n].who;
            if let Some(l) = who.login() {
                return Ok(Some(l));
            }
            let (now, at) = (unix(), who.next_name(unix()));
            let auto = who.auto_waits();
            if at <= now {
                who.count_name(now);
                if auto {
                    // written down with its time, before it is used
                    who.put_auto(self.made_login(n));
                }
            }
            (now, at, auto)
        };
        // also when there may be none: times that a clock set back has moved must not move again at the next start
        let me = self.clone();
        let saved = tokio::task::spawn_blocking(move || me.save_settings(n)).await;
        if auto {
            // no timer makes one: the owner's next press may
            let who = &mut self.st().nets[n].who;
            let saved = saved.unwrap_or(false);
            let made = who.login().filter(|_| at <= now && saved);
            if made.is_none() {
                who.drop_auto();
                if at <= now && !saved {
                    who.uncount_name(now);
                }
            }
            return made.map(Some).ok_or(("no-name", None));
        }
        if at > now {
            return Err(("too-many-names", Some(at)));
        }
        let no = ("no-name", None);
        let form = f.name_form.as_ref().filter(|_| saved.unwrap_or(false));
        let pass = super::account::password().ok_or(no)?;
        let user = super::account::name(form.ok_or(no)?, &mut rand::rng());
        Ok(Some(Login::new(&user, &pass)))
    }

    fn end_searches(&self, st: &mut State, n: usize) {
        for s in st.searches.values_mut().filter(|s| s.net == n) {
            if let Some(r) = s.run.take() {
                r.abort();
            }
            s.ended.get_or_insert(self.ms());
            s.says.send_modify(|x| *x += 1);
        }
    }

    /// The sign-in, its searches and its transfers end. What was fetched stays.
    fn end(&self, st: &mut State, n: usize) {
        let id = self.facts(n).id;
        let x = &mut st.nets[n];
        if let Some(r) = x.run.take() {
            r.abort();
        }
        if let Some(g) = x.gate.take() {
            g.end();
            self.slots[n].driver.stop();
        }
        (x.signed, x.me, x.seen) = (Signed::Out, None, None);
        self.sends.end(n, Deny::Closed, self.ms());
        self.end_searches(st, n);
        st.lists.retain(|_, l| l.0.net != n);
        if !st.nets[n].on {
            st.handles.forget(n);
            st.nets[n].notes.clear();
        }
        let State { items, live, .. } = st;
        for ((h, i), l) in live.iter_mut() {
            let Some(item) = items.get_mut(h).filter(|x| x.net_of(*i) == id) else {
                continue;
            };
            let asked = l.stop();
            if let Some(f) = item.files.get_mut(*i) {
                f.cut |= asked;
            }
            l.tell();
        }
    }

    /// `begun` hears whether the gate was still open when the login was about to be used.
    fn sign_in(
        self: &Arc<Self>,
        st: &mut State,
        n: usize,
        never: Never,
        begun: Option<tokio::sync::oneshot::Sender<bool>>,
    ) {
        let gate = NetGate::new(self.gate.clone(), never);
        let x = &mut st.nets[n];
        if x.tries == 0 {
            x.signed = Signed::Connecting;
        }
        x.gate = Some(gate.clone());
        let me = self.clone();
        let (net, g, mine) = (Arc::downgrade(self), gate.clone(), gate.clone());
        let up = Up(Box::new(move |s| {
            let Some(net) = net.upgrade() else { return };
            let mut st = net.st();
            // the one after it may be there already
            if g.is_over() {
                return;
            }
            let x = &mut st.nets[n];
            match s {
                Said::Ready => {
                    (x.signed, x.tries, x.retry_at, x.since) = (Signed::Ready, 0, None, unix());
                    (x.silent, x.full) = (0, None);
                    let new = x.who.accepted();
                    drop(st);
                    net.poke.notify_one();
                    if new {
                        let net = net.clone();
                        tokio::task::spawn_blocking(move || net.save_settings(n));
                    }
                }
                Said::Connecting => x.signed = Signed::Connecting,
                Said::Me(m) => {
                    x.notes.owner(&m);
                    x.me = Some(m);
                }
                Said::SeenAt(ip) => {
                    x.seen = Some(ip);
                    g.never_dial(ip);
                }
                Said::Wrote { source, text, at } => {
                    let f = net.facts(n);
                    let theirs = source_ok(&source, f.name_form.as_ref());
                    if f.messages && theirs && !net.mine(x, n, &source) {
                        x.notes.add(&source, &text, at, unix());
                    }
                }
            }
        }));
        x.run = Some(tokio::spawn(async move {
            let _one = me.one[n].sign_in.lock().await;
            let slot = &me.slots[n];
            // whatever the one before still wrote while it was ended
            slot.driver.stop();
            // the proxy is greeted and checked first, and only then is the owner told that it goes on. When the way is gone
            // instead, the tick ends this
            let from = me.ms();
            let late = || begun.is_some() && me.ms() - from >= LOOK_FIRST;
            while !me.gate.proxy_checked() && !late() {
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            let open = || me.gate.streams(Purpose::Net).0;
            let mut login = match open() && me.gate.proxy_checked() {
                true => Some(me.login(n).await),
                false => None,
            };
            // a name for this run was written down meanwhile, which takes a moment
            if matches!(login, Some(Ok(_))) && !open() {
                login = None;
            }
            if let Some(b) = begun {
                let _ = b.send(login.is_some());
            }
            let e = match login {
                None => Ok(NetErr::Closed),
                Some(Ok(l)) => {
                    {
                        let mut st = me.st();
                        if mine.is_over() {
                            return;
                        }
                        if let Some(l) = &l {
                            st.nets[n].who.use_name(l);
                        }
                    }
                    Ok(tokio::select! {
                        e = slot.driver.start(l, gate, up) => e,
                        _ = me.silence(n) => NetErr::Silent,
                    })
                }
                Some(Err(why)) => Err(why),
            };
            let mut st = me.st();
            if mine.is_over() {
                return;
            }
            let other = !me.gate.streams(Purpose::Net).0 || mine.is_before(me.gate.now().n);
            // its own task is this one: only forgotten, not cut
            st.nets[n].run = None;
            me.end(&mut st, n);
            let x = &mut st.nets[n];
            x.since = unix();
            // three times in a row: any other end came of an answer, or of no connection. Through a proxy it may be the
            // proxy that says nothing
            x.silent = match e {
                Ok(NetErr::Silent) if !mine.is_proxied() => x.silent + 1,
                Ok(NetErr::Silent | NetErr::Closed) | Err(_) => x.silent,
                Ok(_) => 0,
            };
            let refused = match e {
                Err((why, at)) => {
                    (x.signed, x.retry_at) = (Signed::Refused(why), at.map(|at| me.due(at)));
                    return;
                }
                // whoever says so of a gate that did not change waits as for a server
                Ok(NetErr::Closed) if other => return,
                Ok(NetErr::Home) => {
                    (x.signed, x.retry_at) = (Signed::Refused("home"), None);
                    return;
                }
                Ok(e @ (NetErr::Refused | NetErr::Taken | NetErr::BadName | NetErr::Elsewhere)) => {
                    e
                }
                Ok(NetErr::Silent) if x.silent >= SILENCES => NetErr::Silent,
                Ok(e) => {
                    // no room can also mean too many of one address, behind a VPN those of strangers: never a quick try, nor when
                    // it says nothing at all after that
                    let full = e == NetErr::Full;
                    let long = full || e == NetErr::Silent && x.full.is_some();
                    let waits = if long {
                        [300, 900, 1800]
                    } else {
                        [15, 60, 300]
                    };
                    let due = me.due(unix() + waits[(x.tries as usize).min(2)]);
                    x.tries += 1;
                    if long {
                        x.full = Some(due);
                    }
                    let why = if full { "full" } else { "server" };
                    (x.signed, x.retry_at) = (Signed::Server(why), Some(due));
                    return;
                }
            };
            let (after, new) = x.who.refused(refused, unix());
            match after {
                After::Again(at) => x.retry_at = Some(me.due(at)),
                After::Stop(why) => (x.signed, x.retry_at) = (Signed::Refused(why), None),
            }
            drop(st);
            me.poke.notify_one();
            if new {
                let me = me.clone();
                tokio::task::spawn_blocking(move || me.save_settings(n));
            }
        }));
    }

    /// Ends when a sign-in had no answer for too long, and never once it had one.
    async fn silence(&self, n: usize) {
        let from = self.ms();
        while self.ms() - from < NO_ANSWER {
            tokio::time::sleep(Duration::from_millis(500)).await;
            if self.st().nets[n].signed == Signed::Ready {
                std::future::pending::<()>().await;
            }
        }
    }

    /// Everything that begins or ends by itself: sign-ins, transfers, keep moves. Called each second and when poked.
    pub fn tick(self: &Arc<Self>, around: &Around) {
        let way = self.gate.now().n;
        let (open, _) = self.gate.streams(Purpose::Net);
        let mut st = self.st();
        let other = std::mem::replace(&mut st.way, way) != way;
        // under the lock: nothing in there is younger than this
        let (now, past, t) = (self.ms(), self.past(), unix());
        for n in 0..self.count() {
            if st.nets[n].owed.is_some_and(|at| at <= now) {
                st.nets[n].owed = Some(now + OWED);
                let me = self.clone();
                tokio::task::spawn_blocking(move || me.save_settings(n));
            }
            // A name that the bridge made by itself and nobody took yet: once its way is over, also when another is there already, only the
            // owner's next press goes on with it, or makes another. After a start it is the same, so nothing is written.
            let x = &st.nets[n];
            let over = match (&x.signed, &x.gate) {
                (Signed::Refused("silent" | "home"), _) if x.run.is_none() => other,
                (Signed::Refused(_), _) => false,
                (_, Some(g)) => !open || g.is_before(way),
                // one that was pressed for since goes by the way there is now
                (_, None) => !open || other && !x.wanted,
            };
            if x.on && x.who.auto_waits() && !x.hold && over {
                st.nets[n].on = false;
                self.end(&mut st, n);
                let x = &mut st.nets[n];
                x.who.signed_out();
                x.who.first.waits = true;
                (x.tries, x.retry_at, x.since) = (0, None, t);
                continue;
            }
            if other {
                let x = &mut st.nets[n];
                x.silent = 0;
                // by another way somebody may answer, and a server at home may be reached
                if matches!(x.signed, Signed::Refused("silent" | "home")) && x.run.is_none() {
                    (x.signed, x.tries, x.retry_at) = (Signed::Out, 0, x.full);
                }
            }
            let x = &st.nets[n];
            // no sign-in outlives its way, also when the next one is there already. One that waits for its next try tries now,
            // unless there was no room
            let left = match &x.gate {
                Some(g) => g.is_before(way),
                None => other,
            };
            // one that was refused is not tried again because the gate opens
            let refused = matches!(x.signed, Signed::Refused(_)) && x.run.is_none();
            if (!open || left) && !refused && (x.run.is_some() || x.signed != Signed::Out) {
                self.end(&mut st, n);
                let x = &mut st.nets[n];
                (x.tries, x.retry_at, x.since) = (0, x.full, t);
                if !open {
                    continue;
                }
            }
            let x = &st.nets[n];
            let (word, _) = self.state_word(n, x, open);
            // of what was refused only this ends by itself
            let names = x.signed == Signed::Refused("too-many-names");
            let due =
                x.retry_at.is_none_or(|r| r.past <= past) && x.run.is_none() && !x.hold && !x.asks;
            if due && open && (word == "connecting" || word == "refused" && names) {
                let x = &mut st.nets[n];
                let last = x.unasked.filter(|_| !x.wanted);
                let from = last.map_or(0, |(at, pause)| at + PACE[pause]);
                if past < from {
                    x.retry_at = Some(self.due(unix() + (from - past).div_ceil(1000)));
                    continue;
                }
                x.unasked = match last {
                    _ if std::mem::take(&mut x.wanted) => None,
                    Some((at, pause)) if past - at < PACE_OVER => Some((past, (pause + 1).min(2))),
                    _ => Some((past, 0)),
                };
                self.sign_in(&mut st, n, (around.own)(), None);
            }
        }
        st.handles.sweep(now);
        st.searches
            .retain(|_, s| s.ended.is_none_or(|e| now.saturating_sub(e) < SEARCH_KEPT));
        st.lists.retain(|_, l| now < l.2);
        self.fetch(&mut st, open, around);
        self.seek(&mut st, open, around);
        // a play that waits for bytes, of a torrent or of an item
        let waits = around.starved
            || st
                .live
                .values()
                .any(|l| l.reads.values().any(|r| r.1 && r.2));
        let ready = (0..self.count()).any(|n| self.shares_in(&st, n, open));
        drop(st);
        self.tend_sends(waits, ready);
    }

    // ---- searches ----

    fn is_full(&self) -> bool {
        #[cfg(test)]
        let most = self.most.load(Ordering::Relaxed);
        #[cfg(not(test))]
        let most = MEMORY;
        self.memory.load(Ordering::Relaxed) >= most
    }
    fn counted(&self) -> Counted {
        let all = self.memory.clone();
        Counted { all, n: 0 }
    }

    /// Room for what arrives: the oldest list that is kept for its next page goes first. `false`: there is none.
    fn lists_give_way(&self, st: &mut State) -> bool {
        while self.is_full() {
            let old = st.lists.iter().min_by_key(|l| l.1 .2);
            let Some(k) = old.map(|l| l.0.clone()) else {
                return false;
            };
            st.lists.remove(&k);
        }
        true
    }

    /// Room for one more: lists go first, then the oldest search that has ended.
    fn room(&self, st: &mut State, searches: usize) -> Result<(), No> {
        while !self.lists_give_way(st) || st.searches.len() >= searches {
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

    /// Is it a question that can be asked there?
    pub fn may_ask(&self, n: usize, text: &str) -> Result<(), No> {
        if !self.facts(n).can(Can::Search) {
            return Err(No::new(400, "no-search"));
        }
        self.may_search(n)?;
        if !query_ok(text) {
            return Err(No::new(400, "query"));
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
        self.search_for(n, who, text, audio, For::Page)
    }

    pub(super) fn search_for(
        self: &Arc<Self>,
        n: usize,
        who: Asker,
        text: String,
        audio: bool,
        what: For,
    ) -> Result<String, No> {
        let f = self.facts(n);
        self.may_ask(n, &text)?;
        let gate = self.ready(n)?;
        let mut st = self.st();
        self.still(&st, n, &gate)?;
        self.searched(&st, n)?;
        let now = self.ms();
        let most = f
            .limits
            .searches_a_minute
            .unwrap_or(SEARCHES_A_MINUTE)
            .min(SEARCHES_A_MINUTE);
        let asked = &mut st.nets[n].asked;
        while asked
            .front()
            .is_some_and(|t| now.saturating_sub(*t) >= 60_000)
        {
            asked.pop_front();
        }
        if asked.len() >= most as usize {
            let wait = asked
                .front()
                .map_or(60, |t| (60_000 - now.saturating_sub(*t)).div_ceil(1000));
            return Err(No(429, "limit", Some(wait)));
        }
        self.room(&mut st, SEARCHES)?;
        st.nets[n].asked.push_back(now);
        let itself = matches!(what, For::Bridge(_));
        let sid = format!("ns_{}", random());
        let (net, key) = (Arc::downgrade(self), sid.clone());
        let rows = Rows(Box::new(move |f: Found| match net.upgrade() {
            Some(net) => net.found(&key, &who, f, audio),
            None => Push::Closed,
        }));
        let (me, key) = (self.clone(), sid.clone());
        let run = tokio::spawn(async move {
            let q = Query {
                text,
                audio,
                itself,
            };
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
                    let now = me.ms();
                    let age = now.saturating_sub(s.begun);
                    let quiet = now.saturating_sub(s.last);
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
                what,
                rows: Vec::new(),
                bytes: self.counted(),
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

    /// Is it the name of a login here, one the network took or any other in the record? While the record cannot be read nobody can tell.
    pub(super) fn is_account(&self, n: usize, source: &str) -> Result<bool, No> {
        let st = self.st();
        let x = &st.nets[n];
        if x.unread {
            return Err(No::new(500, "not-saved"));
        }
        let same = |u: &str| self.slots[n].driver.same_source(u, source);
        Ok(self.mine(x, n, source) || x.who.users().any(same))
    }

    fn found(&self, sid: &str, who: &Asker, mut f: Found, audio: bool) -> Push {
        let now = self.ms();
        let mut st = self.st();
        let Some((n, full)) = st
            .searches
            .get(sid)
            .filter(|s| s.ended.is_none())
            .map(|s| match &s.what {
                For::Bridge(rows) => (s.net, rows.len() >= ROWS),
                _ => (s.net, s.rows.len() >= ROWS),
            })
        else {
            return Push::Closed;
        };
        if full || !self.lists_give_way(&mut st) {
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
        if let For::Bridge(rows) = &mut s.what {
            let r = &f.file;
            s.bytes
                .add(r.name.len() + r.folder.len() + r.source.len() + 200);
            s.last = now;
            rows.push(f);
            return Push::Taken;
        }
        let fit = match &s.what {
            For::Find(of) => Some(self.fits(n, &of.0, &f, of.1.as_ref()).word()),
            _ => None,
        };
        let mut row = self.row(&mut st.handles, n, who, &f, now);
        if let Some(fit) = fit {
            row["fit"] = fit.into();
        }
        let Some(s) = st.searches.get_mut(sid) else {
            return Push::Closed;
        };
        s.bytes.add(row.to_string().len() * 2);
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

    /// One at a time for a network. It ends with the sign-in of `gate`.
    async fn list(
        self: &Arc<Self>,
        n: usize,
        gate: &NetGate,
        at: Place,
        most: Duration,
    ) -> Result<Arc<List>, No> {
        let over = |_| self.stopped(&self.st(), n);
        let turn = tokio::time::timeout(most, self.one[n].list.lock());
        let turn = gate.within(turn).await.map_err(over)?;
        let _turn = turn.map_err(|_| No::new(503, "busy"))?;
        let got = Arc::new(Mutex::new(Some(List {
            net: n,
            at: at.clone(),
            files: Vec::new(),
            folders: Vec::new(),
            cut: false,
            bytes: self.counted(),
        })));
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
            let Some(l) = l.as_mut() else {
                return Push::Closed;
            };
            if me.is_full() && !me.lists_give_way(&mut me.st()) {
                l.cut = true;
                return Push::Full;
            }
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
                    let r = &f.file;
                    let names = r.name.len() + r.folder.len() + r.source.len();
                    l.bytes
                        .add(names + r.raw.as_ref().map_or(0, Vec::len) + 200);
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
                    l.bytes.add(source.len() + folder.len() + 80);
                    l.folders.push((source, folder, files));
                }
            }
            Push::Taken
        }));
        let driver = self.slots[n].driver.clone();
        let asked = tokio::time::timeout(most, driver.browse(&at, out));
        match gate.within(asked).await.map_err(over)? {
            Err(_) => return Err(No::new(504, "no-answer")),
            Ok(Err(e @ NetErr::Closed)) => return Err(over(e)),
            Ok(Err(NetErr::Gone)) => return Err(No::new(404, "gone")),
            Ok(Err(NetErr::Timeout)) => return Err(No::new(504, "no-answer")),
            Ok(Err(_)) => return Err(No::new(502, "unreachable")),
            Ok(Ok(())) => {}
        }
        let mut l = got.lock().unwrap().take().ok_or(No::new(404, "gone"))?;
        // a name twice in one folder: there is no telling which is meant
        let mut seen = HashSet::new();
        l.files
            .retain(|f| seen.insert((f.file.folder.clone(), f.file.name.clone())));
        Ok(Arc::new(l))
    }

    pub async fn browse(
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
        self.browse_at(who, n, place, after, None).await
    }

    /// `linked`: a link leads there, and to the file of this name if it says one.
    pub(super) async fn browse_at(
        self: &Arc<Self>,
        who: Asker,
        n: usize,
        place: Place,
        after: Option<&str>,
        linked: Option<Option<String>>,
    ) -> Result<Value, No> {
        let unknown = No::new(404, "unknown");
        let gate = self.ready(n)?;
        let (list, from) = match after {
            Some(c) => {
                let x = self.st().lists.get(c).cloned().ok_or(unknown)?;
                if x.0.net != n || x.0.at != place {
                    return Err(unknown);
                }
                (x.0, x.1)
            }
            None => {
                self.room(&mut self.st(), usize::MAX)?;
                (self.list(n, &gate, place.clone(), LISTING).await?, 0)
            }
        };
        let mut st = self.st();
        self.still(&st, n, &gate)?;
        let now = self.ms();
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
        let mut v = json!({
            "folder": give(What::Folder { source: of.clone(), folder: folder.cloned().unwrap_or_default() }),
            "from": give(What::Source(of.clone())), "fromName": of, "name": name, "path": parts,
            "files": files, "folders": folders, "next": next, "cut": list.cut,
        });
        if let Some(name) = linked {
            // it may stand on a later page
            let its =
                |f: &&Found| Some(&f.file.name) == name.as_ref() && Some(&f.file.folder) == folder;
            let f = list.files.iter().find(its);
            v["linked"] = f.map_or(Value::Null, |f| self.row(&mut st.handles, n, &who, f, now));
        }
        Ok(v)
    }

    // ---- what a source wrote ----

    /// Who wrote, with the name, and who is hidden, by the handles that the rows of the owner's own screen have.
    pub fn wrote(&self, n: usize) -> Value {
        let now = self.ms();
        let st = &mut *self.st();
        let State { nets, handles, .. } = st;
        let notes = &nets[n].notes;
        let mut give = |s: &str| {
            let what = What::Source(s.into());
            handles.give(&Asker::default(), Thing { net: n, what }, now)
        };
        // a name is kept only when it passed the rules for names, as one in a search result does
        let from: Vec<Value> = notes
            .writers()
            .map(|s| json!({ "at": give(s), "name": s }))
            .collect();
        let hidden: Vec<String> = notes.hidden().map(&mut give).collect();
        json!({ "from": from, "hidden": hidden })
    }

    /// The source behind a handle of the owner's own screen.
    fn source_of(&self, st: &mut State, n: usize, at: &str) -> Result<String, No> {
        let thing = st.handles.get(&Asker::default(), at, self.ms());
        match thing.as_deref() {
            Some(Thing {
                net,
                what: What::Source(s),
            }) if *net == n => Ok(s.clone()),
            _ => Err(No::new(404, "unknown")),
        }
    }

    /// What somebody wrote to the owner. Nobody is asked.
    pub fn messages(&self, n: usize, at: &str) -> Result<Value, No> {
        let st = &mut *self.st();
        let source = self.source_of(st, n, at)?;
        let notes = &st.nets[n].notes;
        Ok(json!({ "messages": notes.of(&source), "hidden": notes.is_hidden(&source) }))
    }

    /// Nothing of him is shown until the bridge ends.
    pub fn hide(&self, n: usize, at: &str) -> Result<(), No> {
        let st = &mut *self.st();
        let source = self.source_of(st, n, at)?;
        match st.nets[n].notes.hide(&source) {
            true => Ok(()),
            false => Err(No::new(409, "full")),
        }
    }

    /// What somebody wrote about himself, asked of him now, at the owner's press.
    pub async fn about(self: &Arc<Self>, n: usize, at: &str) -> Result<Value, No> {
        if !self.facts(n).profile {
            return Err(No::new(400, "no-about"));
        }
        let gate = self.ready(n)?;
        let over = |_| self.stopped(&self.st(), n);
        let turn = self.one[n].about.try_lock();
        let _turn = turn.map_err(|_| No::new(503, "busy"))?;
        let source = {
            let st = &mut *self.st();
            let source = self.source_of(st, n, at)?;
            if st.nets[n].notes.is_hidden(&source) {
                return Err(No::new(404, "hidden"));
            }
            let now = self.ms();
            let wait = |ms: u64| No(429, "limit", Some(ms.div_ceil(1000)));
            st.nets[n].abouts.press(&ABOUTS, now).map_err(wait)?;
            source
        };
        let asked = tokio::time::timeout(ABOUT, self.slots[n].driver.about(&source));
        let words = match gate.within(asked).await.map_err(over)? {
            Err(_) | Ok(Err(NetErr::Timeout)) => return Err(No::new(504, "no-answer")),
            Ok(Err(e @ NetErr::Closed)) => return Err(over(e)),
            Ok(Err(NetErr::Gone | NetErr::Offline)) => return Err(No::new(404, "gone")),
            Ok(Err(_)) => return Err(No::new(502, "unreachable")),
            Ok(Ok(words)) => words,
        };
        self.still(&self.st(), n, &gate)?;
        let (about, cut) = clean(&words, ABOUT_CHARS);
        Ok(json!({ "about": about, "cut": cut }))
    }

    // ---- items ----

    pub fn is_item(&self, h: &str) -> bool {
        self.st().items.contains_key(h)
    }

    /// `limit`: the cache's; a list to keep there that is larger is refused.
    pub async fn make(self: &Arc<Self>, ask: Ask, mode: Mode, limit: u64) -> Result<Value, No> {
        self.make_with(ask, mode, limit, Vec::new()).await
    }

    /// `wants`: what song each of the handles' files is, in their order.
    pub async fn make_with(
        self: &Arc<Self>,
        ask: Ask,
        mode: Mode,
        limit: u64,
        wants: Vec<Option<Want>>,
    ) -> Result<Value, No> {
        let fits = |bytes: u64| match mode == Mode::Warm && bytes > limit {
            true => Err(No::new(409, "too-large")),
            false => Ok(()),
        };
        if mode != Mode::Stream && self.places.data.is_none() {
            return Err(No::new(409, "cache-off"));
        }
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
                let gate = self.ready(n)?;
                self.put(&id, item, (n, &gate))?;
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
                {
                    let of = self.of_handles(&who, folder, files, (count, size));
                    let (h, i, _) = of.await?;
                    (h, i)
                }
            }
        };
        {
            let mut st = self.st();
            // another copy may be larger than what was listed
            if let Some(x) = st.items.get(&h) {
                fits(select.iter().map(|i| x.files[*i].length).sum())?;
            }
            for (at, &i) in select.iter().enumerate() {
                let l = st.live.entry((h.clone(), i)).or_default();
                l.again();
                if let Some(f) = st.items.get_mut(&h).and_then(|x| x.files.get_mut(i)) {
                    if let Some(Some(w)) = wants.get(at).filter(|_| sound(&f.name)) {
                        f.want = Some(w.clone());
                    }
                    f.held = false;
                    if mode != Mode::Stream {
                        f.mode = mode;
                    }
                }
            }
        }
        self.save(&h, false);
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

    /// `true`: this call made the item.
    pub(super) async fn of_handles(
        self: &Arc<Self>,
        who: &Asker,
        folder: Option<String>,
        files: Vec<String>,
        shown: (usize, u64),
    ) -> Result<(String, Vec<usize>, bool), No> {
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
        let gate = self.ready(n)?;
        // one that is here already needs no question to its source
        if folder.is_none() {
            let here = self.have_item(n, &source, &dir, &picked);
            if let Some((h, i)) = here.filter(|x| self.used(&mut self.st(), &x.0)) {
                return Ok((h, i, false));
            }
        }
        let place = Place::Folder {
            source: source.clone(),
            folder: dir.clone(),
        };
        let whole = folder.is_some();
        let listed = if whole || self.facts(n).can(Can::Browse) {
            let most = if whole { LISTING } else { LISTING_ITEM };
            self.list(n, &gate, place, most).await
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
        if !picked.iter().all(|p| {
            all.iter()
                .any(|a| (&a.name, a.size, &a.raw) == (&p.name, p.size, &p.raw))
        }) {
            all = picked.clone();
        }
        let here = self.have_item(n, &source, &dir, &all);
        if let Some((h, _)) = here.filter(|x| self.used(&mut self.st(), &x.0)) {
            let i = self.numbers(&h, &picked).ok_or(unknown)?;
            return Ok((h, i, false));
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
        let new = self.put(&h, item, (n, &gate))?;
        let i = self.numbers(&h, &picked).ok_or(unknown)?;
        Ok((h, i, new))
    }

    /// The numbers of these files in an item, if it has all of them as they are.
    pub(super) fn numbers(&self, h: &str, files: &[Remote]) -> Option<Vec<usize>> {
        let st = self.st();
        let i = st.items.get(h)?;
        let of = |r: &Remote| {
            let same = |f: &item::File| f.name == r.name && f.listed() == r.size && f.raw == r.raw;
            i.files.iter().position(same)
        };
        files.iter().map(of).collect()
    }

    /// An item of this very folder that holds these files.
    pub(super) fn have_item(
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

    /// Somebody asks for an item that is here: from now on it is not one that only the bridge has touched. `false`: it is not here.
    fn used(&self, st: &mut State, h: &str) -> bool {
        let here = st.items.contains_key(h);
        if here {
            st.live.entry((h.into(), 0)).or_default();
        }
        here
    }

    /// `of`: the network, and the sign-in it was asked under. After that nothing new is stored.
    /// -> was it put there now?
    fn put(&self, h: &str, item: Item, of: (usize, &NetGate)) -> Result<bool, No> {
        on_disk(|| self.put_now(h, item, of))
    }

    fn put_now(&self, h: &str, item: Item, (n, gate): (usize, &NetGate)) -> Result<bool, No> {
        let _one = self.save_lock(h);
        {
            let mut st = self.st();
            if self.used(&mut st, h) {
                return Ok(false);
            }
            self.still(&st, n, gate)?;
        }
        let dir = self.places.cache.join(h);
        // before anything is fetched: an item whose record cannot be written would be lost at the next start
        if item.save(&dir).is_err() {
            return Err(No::new(507, "disk"));
        }
        let over = {
            let mut st = self.st();
            let over = self.still(&st, n, gate);
            if over.is_ok() {
                st.items.insert(h.into(), item);
            }
            over
        };
        if over.is_err() {
            let _ = std::fs::remove_dir_all(dir);
        }
        over.map(|()| true)
    }

    /// Who writes or deletes an item's record holds this from before he looks at the item, so that the last one to write knows
    /// the most. A few items share one.
    pub(super) fn save_lock(&self, h: &str) -> MutexGuard<'_, ()> {
        let n = h
            .bytes()
            .fold(0, |n: usize, b| n * 31 % 65_521 + b as usize);
        let of = &self.saves[n % self.saves.len()];
        of.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The item's record. `sync`: what arrived since is first put on the disk for certain, and only then counts there; it can
    /// take seconds, so on a thread of its own (`written`).
    pub(super) fn save(&self, h: &str, sync: bool) {
        on_disk(|| self.save_now(h, sync));
    }

    /// The same for these, on a thread of its own: a stop and an eviction wait for no disk. What is not written at the exit is
    /// written there.
    fn note_later(self: &Arc<Self>, all: Vec<String>) {
        if all.is_empty() {
            return;
        }
        let me = self.clone();
        std::thread::spawn(move || {
            for h in all {
                me.save_now(&h, false);
            }
        });
    }

    fn save_now(&self, h: &str, sync: bool) {
        let _one = self.save_lock(h);
        self.write(h, sync);
    }

    fn sync(&self, part: PathBuf) -> std::io::Result<()> {
        #[cfg(test)]
        if self.no_sync.load(Ordering::Relaxed) {
            return Err(std::io::Error::other("no sync"));
        }
        let part = std::fs::OpenOptions::new().write(true).open(part)?;
        part.sync_data()
    }

    /// Under the item's save lock. -> was the record written?
    pub(super) fn write(&self, h: &str, sync: bool) -> bool {
        let (mut item, parts) = {
            let st = self.st();
            // forgotten meanwhile: nothing brings it back
            let Some(item) = st.items.get(h).cloned() else {
                return false;
            };
            let part = |i| st.live.get(&(h.to_string(), i)).map(|l| l.part);
            let parts: Vec<_> = (0..item.files.len()).map(part).collect();
            (item, parts)
        };
        let (mut synced, mut lost) = (Vec::new(), Vec::new());
        for (i, f) in item.files.iter_mut().enumerate() {
            if !sync || f.kept.is_some() || f.safe == f.have {
                continue;
            }
            match self.sync(self.part(h, i)) {
                Ok(()) => {
                    f.safe = f.have.clone();
                    synced.push((i, f.safe.clone()));
                }
                // The next one may work although these bytes never reached the disk: a system says it once. So they are fetched again.
                Err(e) => {
                    log::line(
                        log::Level::Error,
                        &format!("networks: a file's bytes: {}", e.kind()),
                    );
                    let gone = e.kind() == std::io::ErrorKind::NotFound;
                    f.lose(gone);
                    lost.push((i, gone));
                }
            }
        }
        let saved = item.save(&self.places.cache.join(h));
        if let Err(e) = &saved {
            #[cfg(test)]
            self.unwritten.fetch_add(1, Ordering::Relaxed);
            log::line(
                log::Level::Error,
                &format!("networks: an item's record: {}", e.kind()),
            );
        }
        let mut st = self.st();
        let State { items, live, .. } = &mut *st;
        for (i, safe) in synced {
            let now = live.get(&(h.to_string(), i)).map(|l| l.part);
            let f = items.get_mut(h).and_then(|x| x.files.get_mut(i));
            if let Some(f) = f.filter(|_| now == parts[i]) {
                f.safe = safe;
            }
        }
        // bytes that went after the copy above was made have another part, and are not in it
        for (i, part) in parts.iter().enumerate() {
            let l = live.get_mut(&(h.to_string(), i));
            if let Some(l) = l.filter(|l| l.unsaid != 0 && Some(l.part) == *part) {
                l.unsaid = match &saved {
                    Ok(()) => 0,
                    Err(_) => self.ms() + 30_000,
                };
                self.poke.notify_one();
            }
        }
        for (i, gone) in lost {
            let l = live.get_mut(&(h.to_string(), i));
            let f = items.get_mut(h).and_then(|x| x.files.get_mut(i));
            if let Some((f, l)) = f.zip(l).filter(|x| Some(x.1.part) == parts[i]) {
                f.lose(gone);
                (l.part, l.unsaid) = (fresh(), u64::from(saved.is_err()));
                l.end();
                l.fail("disk", self.ms());
                l.tell();
            }
        }
        saved.is_ok()
    }

    /// Every save waits for as long as this is held.
    #[cfg(test)]
    pub fn no_saves(&self) -> Vec<MutexGuard<'_, ()>> {
        self.saves.iter().map(|s| s.lock().unwrap()).collect()
    }

    /// The item is forgotten and made anew, and nothing on the disk is touched.
    #[cfg(test)]
    pub fn anew(&self, h: &str) {
        let mut st = self.st();
        st.live.retain(|k, _| k.0 != h);
        for f in &mut st.items.get_mut(h).unwrap().files {
            f.clear();
            (f.mode, f.kept) = (Mode::Stream, None);
        }
    }

    async fn written(self: &Arc<Self>, h: &str) {
        let (me, h) = (self.clone(), h.to_string());
        let _ = tokio::task::spawn_blocking(move || me.save(&h, true)).await;
    }

    pub(super) fn part(&self, h: &str, i: usize) -> PathBuf {
        self.places.cache.join(h).join(format!("{i}.part"))
    }

    fn display(&self, item: &Item, i: usize) -> String {
        let name = self.item_name(item);
        match name.is_empty() {
            true => item.files[i].called(),
            false => format!("{name}/{}", item.files[i].called()),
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
                    // not before it was looked at: its check value may be wrong
                    "complete": f.whole(), "held": f.held, "localPath": at.map(|p| p.display().to_string()),
                    "copying": live(n).is_some_and(|l| l.busy != 0), "moved": f.copy.is_some(),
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
        let all: Vec<String> = self.st().items.keys().cloned().collect();
        let used = self.st().items.values().map(Item::bytes).sum();
        (all.iter().filter_map(|h| self.item_json(h)).collect(), used)
    }

    /// Per item: its id, its bytes in the cache, when it was last used, and whether it must stay.
    /// What is still to be fetched of what the owner wants: warm, to be kept, and watched. Nothing comes from a network that is
    /// not built in any more.
    pub fn coming(&self, watched: Watched) -> u64 {
        let st = self.st();
        let of = |(h, x): (&String, &Item)| {
            let all = x.files.iter().enumerate();
            let all = all.filter(|(i, _)| self.slot_of(x.net_of(*i)).is_some());
            let wanted = all.filter(|(i, f)| f.mode != Mode::Stream || watched(h, *i));
            wanted
                .map(|(_, f)| f.length.saturating_sub(f.here()))
                .sum::<u64>()
        };
        st.items.iter().map(of).sum()
    }
    pub fn sizes(&self, watched: Watched) -> Vec<(String, u64, u64, bool)> {
        let st = self.st();
        let one = |(h, i): (&String, &Item)| {
            let pin = self.pinned(&st, h, i, watched);
            (h.clone(), i.bytes(), i.used, pin)
        };
        st.items.iter().map(one).collect()
    }

    /// Somebody uses it, or it is still on its way: what can go on, not what waits for the owner.
    fn pinned(&self, st: &State, h: &str, item: &Item, watched: Watched) -> bool {
        // a closed gate opens again by itself, and what is here then is still wanted
        let on = |n: usize| self.state_word(n, &st.nets[n], true).0;
        if self.sends.going(h) {
            return true;
        }
        let goes = |i| {
            let word = self.slot_of(item.net_of(i)).map(on);
            matches!(word, Some("ready" | "connecting"))
        };
        item.files.iter().enumerate().any(|(i, f)| {
            let l = st.live.get(&(h.to_string(), i));
            let used = l.is_some_and(|l| {
                !l.reads.is_empty() || !l.jobs.is_empty() || l.busy != 0 || l.clearing > 0
            });
            let failed = l.is_some_and(|l| l.failed.is_some());
            let owed = f.mode != Mode::Stream && !f.whole() && !f.held && !failed && goes(i);
            let moves = f.mode == Mode::Keep && f.kept.is_none() && f.full();
            used || owed || moves || watched(h, i)
        })
    }

    pub(super) fn known(&self, h: &str, i: Option<usize>) -> Result<Vec<usize>, No> {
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
                l.again();
                if mode == Mode::Stream {
                    // whoever turned it off does not want the rest of it either
                    l.finish = false;
                    if l.reads.is_empty() {
                        l.left = 0;
                        f.cut |= l.stop();
                    }
                }
            }
        }
        self.save(h, false);
        self.poke.notify_one();
        self.item_json(h).ok_or(No::new(404, "unknown"))
    }

    /// The user's pause of what is fetched now, or its end.
    pub fn hold(self: &Arc<Self>, h: &str, i: Option<usize>, held: bool) -> Result<(), No> {
        let changed = self.hold_now(h, i, held)?;
        self.note_later(changed.then(|| h.to_string()).into_iter().collect());
        self.poke.notify_one();
        Ok(())
    }

    /// In memory. -> is there something to write down?
    fn hold_now(&self, h: &str, i: Option<usize>, held: bool) -> Result<bool, No> {
        let which = self.known(h, i)?;
        let mut changed = false;
        {
            let mut st = self.st();
            let State { items, live, .. } = &mut *st;
            for i in which {
                let Some(f) = items.get_mut(h).and_then(|x| x.files.get_mut(i)) else {
                    continue;
                };
                let key = (h.to_string(), i);
                if held && f.mode == Mode::Stream && !live.contains_key(&key) {
                    continue;
                }
                let l = live.entry(key).or_default();
                let fetched = f.mode != Mode::Stream || !l.jobs.is_empty() || !l.reads.is_empty();
                if f.full() || (held && !fetched) {
                    continue;
                }
                changed |= f.held != held;
                f.held = held;
                l.stopped = held && l.played();
                if held {
                    f.cut |= l.stop();
                    l.tell();
                } else {
                    (l.tries, l.try_at, l.failed) = (0, 0, None);
                }
            }
        }
        Ok(changed)
    }

    pub fn hold_all(self: &Arc<Self>, held: bool) {
        if held {
            self.st().seeks.stops += 1;
        }
        let mut all: Vec<String> = self.st().items.keys().cloned().collect();
        all.retain(|h| self.hold_now(h, None, held).unwrap_or(false));
        self.note_later(all);
        self.poke.notify_one();
    }

    /// Pauses every background fetch. A file somebody watches goes on until nobody does. -> how many are paused, and how many
    /// will be then.
    pub fn hold_unwatched(self: &Arc<Self>, watched: Watched) -> (u64, u64) {
        let (mut changed, mut paused, mut later) = (Vec::new(), 0, 0);
        {
            let mut st = self.st();
            let State { items, live, .. } = &mut *st;
            for (h, item) in items {
                let before = paused + later;
                for (i, f) in item.files.iter_mut().enumerate() {
                    let key = (h.clone(), i);
                    let background = f.mode != Mode::Stream;
                    let runs = || live.get(&key).is_some_and(|l| !l.jobs.is_empty());
                    if f.full() || f.held || !(background || runs()) {
                        continue;
                    }
                    let l = live.entry(key).or_default();
                    if !l.reads.is_empty() || watched(h, i) {
                        // one that is only played has nothing to go on with afterwards
                        if background {
                            (f.held, l.stopped) = (true, false);
                            later += 1;
                        }
                    } else {
                        f.held = true;
                        f.cut |= l.stop();
                        paused += 1;
                    }
                }
                if paused + later > before {
                    changed.push(h.clone());
                }
            }
        }
        self.note_later(changed);
        self.poke.notify_one();
        (paused, later)
    }

    /// The cached data goes; kept files stay.
    pub fn drop_cache(self: &Arc<Self>, h: &str) -> Result<(), No> {
        self.clear(h, None).map(drop)
    }

    /// The same, unless somebody began to use it since it was chosen. -> did it go? Every torrent waits while this runs, so it
    /// waits for no save: until the record is written the part is missing, and nothing of it is believed.
    pub fn evict(self: &Arc<Self>, h: &str, watched: Watched) -> bool {
        self.clear(h, Some(watched)).unwrap_or(false)
    }

    fn clear(self: &Arc<Self>, h: &str, unless: Option<Watched>) -> Result<bool, No> {
        let mut gone = Vec::new();
        if let Some(w) = unless {
            let st = self.st();
            let item = st.items.get(h).ok_or(No::new(404, "unknown"))?;
            if self.pinned(&st, h, item, w) {
                return Ok(false);
            }
        }
        // it leaves the list before its bytes go
        let _shut = self.shut(h);
        {
            let mut st = self.st();
            let item = st.items.get(h).ok_or(No::new(404, "unknown"))?;
            if unless.is_some_and(|w| self.pinned(&st, h, item, w)) {
                return Ok(false);
            }
            let State { items, live, .. } = &mut *st;
            let files = items.get_mut(h).map_or(&mut [][..], |x| &mut x.files);
            for (i, f) in files.iter_mut().enumerate() {
                let l = live.entry((h.to_string(), i)).or_default();
                l.end();
                (l.finish, l.failed, l.left) = (false, None, 0);
                if f.kept.is_none() {
                    (f.mode, f.held) = (Mode::Stream, false);
                    f.clear();
                    (l.part, l.unsaid) = (fresh(), 1);
                    l.clearing += 1;
                    gone.push(i);
                }
                l.tell();
            }
        }
        // a large one takes its time, and every request asks for the lock
        on_disk(|| {
            for i in &gone {
                let _ = std::fs::remove_file(self.part(h, *i));
            }
        });
        {
            let mut st = self.st();
            for i in gone {
                if let Some(l) = st.live.get_mut(&(h.to_string(), i)) {
                    l.clearing = l.clearing.saturating_sub(1);
                }
            }
        }
        match unless {
            Some(_) => self.note_later(vec![h.into()]),
            None => self.save(h, false),
        }
        self.poke.notify_one();
        Ok(true)
    }

    /// `kept`: whether kept files are deleted; must be said when there are any.
    pub fn forget(&self, h: &str, kept: Option<bool>) -> Result<(), No> {
        on_disk(|| self.forget_now(h, kept, |_| true))
    }

    /// `may`: does it go? Asked under the lock under which it goes.
    pub(super) fn forget_now(
        &self,
        h: &str,
        kept: Option<bool>,
        may: impl FnOnce(&State) -> bool,
    ) -> Result<(), No> {
        // held to the end: the same item made anew waits until the old one's folder is gone
        let _one = self.save_lock(h);
        if kept.is_none() && self.has_kept(h) {
            return Err(No::new(409, HAS_KEPT));
        }
        let _shut = self.shut(h);
        let files: Vec<PathBuf> = {
            let mut st = self.st();
            let item = st.items.get(h).ok_or(No::new(404, "unknown"))?;
            if !may(&st) {
                return Err(No::new(409, "changed"));
            }
            let files: Vec<_> = item.files.iter().filter_map(|f| f.kept.clone()).collect();
            if !files.is_empty() && kept.is_none() {
                return Err(No::new(409, HAS_KEPT));
            }
            st.items.remove(h);
            st.live.retain(|k, l| {
                if k.0 == h {
                    l.end();
                    l.tell();
                }
                k.0 != h
            });
            files
        };
        if kept == Some(true) {
            for p in &files {
                self.unkeep(p);
            }
        }
        let _ = std::fs::remove_dir_all(self.places.cache.join(h));
        Ok(())
    }

    /// The page is gone and there is no cache to keep them in.
    pub fn forget_all(self: &Arc<Self>) {
        let all: Vec<String> = self.st().items.keys().cloned().collect();
        if all.is_empty() || self.forgets.swap(true, Ordering::AcqRel) {
            return;
        }
        // the torrents wait while this is asked
        let me = self.clone();
        std::thread::spawn(move || {
            for h in all {
                let _ = me.forget(&h, Some(false));
            }
            me.forgets.store(false, Ordering::Release);
        });
    }

    /// A file's name in its folder, its length, and whether all of it is here.
    pub fn file(&self, h: &str, i: usize) -> Option<(String, u64, bool)> {
        let st = self.st();
        let f = st.items.get(h)?.files.get(i)?;
        Some((f.called(), f.length, f.whole()))
    }

    pub fn is_here(&self, h: &str, i: usize, at: u64) -> bool {
        let st = self.st();
        let f = st.items.get(h).and_then(|x| x.files.get(i));
        f.is_some_and(|f| f.full() || f.have.until(at) > at)
    }

    /// Paused, and nobody plays it.
    pub fn held(&self, h: &str, i: usize) -> bool {
        let st = self.st();
        let l = st.live.get(&(h.to_string(), i));
        let quiet = l.is_none_or(|l| l.stopped || (!l.played() && l.jobs.is_empty()));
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

    fn has_kept(&self, h: &str) -> bool {
        let st = self.st();
        let i = st.items.get(h);
        i.is_some_and(|i| i.files.iter().any(|f| f.kept.is_some()))
    }

    pub fn delete_kept(&self, h: &str, i: usize) -> Result<(), No> {
        self.known(h, Some(i))?;
        let _shut = self.shut(h);
        let rel = {
            let mut st = self.st();
            let State { items, live, .. } = &mut *st;
            let f = items.get_mut(h).and_then(|x| x.files.get_mut(i));
            let f = f.ok_or(No::new(404, "unknown"))?;
            let rel = f.kept.take().ok_or(No::new(409, "the file is not kept"))?;
            f.mode = Mode::Stream;
            f.clear();
            let l = live.entry((h.to_string(), i)).or_default();
            (l.part, l.unsaid) = (fresh(), 1);
            rel
        };
        self.unkeep(&rel);
        self.save(h, false);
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
            json!({ "length": f.length, "have": f.here(), "complete": f.whole(), "checking": f.full() && !f.whole(), "ranges": ranges }),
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
        if f.whole() || (f.mode == Mode::Stream && !reads && !f.held) {
            return None;
        }
        let failed = l.is_some_and(|l| l.failed.is_some());
        if f.full() && !failed {
            // it is being looked at: nothing holds that up
            return Some(("fetching", None));
        }
        let quiet = |l: &Live| l.stopped || (!l.played() && l.jobs.is_empty());
        if f.held && l.is_none_or(quiet) {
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

    /// Rows for "fetching now", as `downloads::snapshot` makes them for torrents, the bytes a second of all, and how many
    /// files are paused, also those that have no row.
    pub fn downloads(&self) -> (Vec<Value>, u64, u64) {
        let (open, _) = self.gate.streams(Purpose::Net);
        let mut st = self.st();
        for l in st.live.values_mut() {
            if l.jobs.is_empty() {
                l.rate = (0, 0, 0);
            }
        }
        let (mut out, mut down) = (Vec::new(), 0);
        for (h, item) in &st.items {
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
        let files = st.items.values().flat_map(|x| &x.files);
        let held = files.filter(|f| f.held && !f.whole()).count() as u64;
        (out, down, held)
    }

    /// Begins and ends transfers, by what is wanted now.
    fn fetch(self: &Arc<Self>, st: &mut State, open: bool, around: &Around) {
        let now = self.ms();
        let ready: Vec<bool> = (0..self.count())
            .map(|n| self.state_word(n, &st.nets[n], open).0 == "ready")
            .collect();
        let mut of: HashMap<(usize, String), usize> = HashMap::new();
        for (k, l) in &st.live {
            let jobs = l.jobs.iter().filter(|j| !j.look).count();
            if let Some(x) = st.items.get(&k.0).filter(|_| jobs > 0) {
                if let Some((n, r)) = self.slot_of(x.net_of(k.1)).zip(x.remote(k.1)) {
                    *of.entry((n, r.source)).or_default() += jobs;
                }
            }
        }
        // what somebody reads comes first
        let (mut all, mut rest): (Vec<(String, usize)>, Vec<_>) = Default::default();
        for (h, item) in &st.items {
            for (i, f) in item.files.iter().enumerate() {
                let l = st.live.get(&(h.clone(), i));
                if f.mode != Mode::Stream
                    || (f.full() && !f.whole())
                    || l.is_some_and(|l| !l.jobs.is_empty() || !l.reads.is_empty() || l.finish)
                {
                    let read = l.is_some_and(|l| !l.reads.is_empty());
                    let to = if read { &mut all } else { &mut rest };
                    to.push((h.clone(), i));
                }
            }
        }
        all.append(&mut rest);
        let mut unsaid = Vec::new();
        for (h, i) in all {
            let State { items, live, .. } = &mut *st;
            let Some(item) = items.get_mut(&h) else {
                continue;
            };
            let (at, copy) = (self.slot_of(item.net_of(i)), item.files[i].copy.as_ref());
            let source = copy.map_or(&item.source, |c| &c.at.source).clone();
            let f = &item.files[i];
            let l = live.entry((h.clone(), i)).or_default();
            // what is here needs no network to be looked at and moved
            if f.full() {
                let idle = l.jobs.is_empty() && l.busy == 0 && l.clearing == 0 && l.try_at <= now;
                if !f.whole() && idle && l.failed.is_none() {
                    if self.looks.load(Ordering::Relaxed) >= LOOKS {
                        continue;
                    }
                    let mut one = Counted {
                        all: self.looks.clone(),
                        n: 0,
                    };
                    one.add(1);
                    let job = fresh();
                    let me = self.clone();
                    l.jobs.push(Job {
                        n: job,
                        at: f.length,
                        status: "fetching",
                        place: None,
                        look: true,
                        run: tokio::spawn(async move {
                            let r = me.look(&h, i, job, one).await;
                            me.ended(&h, i, job, r).await;
                        }),
                    });
                } else if f.whole() {
                    l.finish = false;
                    // the move waits for whoever fetches it from here
                    let moves = idle && f.mode == Mode::Keep && f.kept.is_none();
                    if moves && !self.sends.move_waits(&h, now) {
                        l.busy = fresh();
                        self.clone().keep(h, i, (l.busy, l.part));
                    }
                }
                continue;
            }
            let Some(n) = at else {
                continue;
            };
            let ordered = self.facts(n).ordered;
            // a look inside begins nothing that the owner paused, or that gives way to a stream
            let peeks = !f.held && !around.starved && !l.reads.is_empty();
            let reads = l.played() || peeks || (around.watched)(&h, i);
            let lingers = l.left > 0 && now.saturating_sub(l.left) < LINGER;
            let small = l.finish && ordered && f.length <= FINISH && f.have.sum() > 0;
            let background = f.mode != Mode::Stream && !around.starved;
            if (f.held && (l.stopped || !reads))
                || !ready[n]
                || l.failed.is_some()
                || !(reads || background || small || lingers)
            {
                if !l.jobs.is_empty() {
                    item.files[i].cut |= l.stop();
                }
                if !reads && !lingers && !small {
                    l.finish = false;
                }
                continue;
            }
            if l.busy != 0 || l.clearing > 0 || l.try_at > now {
                continue;
            }
            if l.unsaid != 0 {
                if l.unsaid <= now.max(1) {
                    l.unsaid = u64::MAX;
                    // one save is for all files of an item
                    if !unsaid.contains(&h) {
                        unsaid.push(h);
                    }
                }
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
            let gaps = l.reads.values().filter_map(|r| f.have.gap(r.0, f.length));
            let read: Vec<u64> = gaps.map(|g| g.0).collect();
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
                    // a read went elsewhere: the transfer nobody reads behind gives way. With a reader behind each the next one
                    // waits, or they would push each other out for ever
                    let mut all = l.jobs.iter();
                    let Some(x) = all.position(|j| !read.iter().any(|p| near(j.at, *p))) else {
                        continue;
                    };
                    l.jobs.remove(x).run.abort();
                    *room = room.saturating_sub(1);
                }
                if *room >= OF_ONE && !(reads && l.jobs.is_empty() && *room < OF_ONE + 1) {
                    break;
                }
                *room += 1;
                let (me, h2, job) = (self.clone(), h.clone(), fresh());
                l.jobs.push(Job {
                    n: job,
                    at: from,
                    status: "asking",
                    place: None,
                    look: false,
                    run: tokio::spawn(async move {
                        let r = me.transfer(n, &h2, i, job, (from, end)).await;
                        me.ended(&h2, i, job, r).await;
                    }),
                });
            }
        }
        self.note_later(unsaid);
    }

    fn turned(&self, h: &str, i: usize, job: u64, status: &'static str, place: Option<u32>) {
        let mut st = self.st();
        if let Some(l) = st.live.get_mut(&(h.to_string(), i)) {
            if let Some(j) = l.jobs.iter_mut().find(|j| j.n == job) {
                (j.status, j.place) = (status, place);
            }
            l.tell();
        }
    }

    /// `f`, unless nothing was heard for `most` ms after the time in `since`.
    pub(super) async fn patient<T>(
        &self,
        most: u64,
        since: &AtomicU64,
        f: impl std::future::Future<Output = T>,
    ) -> Result<T, NetErr> {
        tokio::pin!(f);
        loop {
            if let Ok(r) = tokio::time::timeout(Duration::from_millis(500), &mut f).await {
                return Ok(r);
            }
            if self.ms().saturating_sub(since.load(Ordering::Relaxed)) >= most {
                return Err(NetErr::Timeout);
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
        let heard = Arc::new(AtomicU64::new(self.ms() + UNASKED));
        let (said, line) = (heard.clone(), self.facts(n).line);
        let ev = Events(Box::new(move |t| {
            if let Some(me) = me.upgrade() {
                let waits = line && matches!(t, Turn::Queued(_));
                said.store(if waits { u64::MAX } else { me.ms() }, Ordering::Relaxed);
                match t {
                    Turn::Asked => {}
                    Turn::Queued(p) => me.turned(&key, i, job, "queued", p),
                    Turn::Started => me.turned(&key, i, job, "fetching", None),
                }
            }
        }));
        let driver = self.slots[n].driver.clone();
        let open = self.patient(UNHEARD, &heard, driver.open(&remote, from, ev));
        let mut got = open.await.map_err(word)?.map_err(word)?;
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
            let since = AtomicU64::new(self.ms());
            let r = self.patient(SILENT, &since, got.body.read(&mut buf)).await;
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
            let full = {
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
                f.full()
            };
            // the last of it is written down at the end (`ended`)
            if !full && (unsaved >= 4 << 20 || saved_at.elapsed() >= Duration::from_secs(5)) {
                self.written(h).await;
                (unsaved, saved_at) = (0, Instant::now());
            }
        }
        Ok(())
    }

    /// Looks a file over that is here to its last byte. Until then it is not whole, whoever stopped it before.
    async fn look(
        self: &Arc<Self>,
        h: &str,
        i: usize,
        job: u64,
        one: Counted,
    ) -> Result<(), &'static str> {
        #[cfg(test)]
        self.looked.fetch_add(1, Ordering::Relaxed);
        let remote = self.st().items.get(h).and_then(|x| x.remote(i));
        let remote = remote.ok_or("gone")?;
        let r = Self::right(self.part(h, i), &remote, one).await;
        let mut st = self.st();
        let State { items, live, .. } = &mut *st;
        let f = items.get_mut(h).and_then(|x| x.files.get_mut(i));
        let (f, l) = f.zip(live.get_mut(&(h.to_string(), i))).ok_or("gone")?;
        if !l.jobs.iter().any(|j| j.n == job) {
            return Err("gone");
        }
        match r {
            Ok(true) => {
                (f.checked, f.held, l.wrong) = (true, false, 0);
                let net = items.get(h).map(|x| x.net.clone());
                self.song(&mut st, &net.unwrap_or_default(), &remote.name);
                Ok(())
            }
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err("disk"),
            // wrong, or somebody took it away: once more, then it is what it is
            _ => {
                f.clear();
                (l.part, l.unsaid) = (fresh(), 1);
                l.wrong += 1;
                Err(if l.wrong < 2 { "again" } else { "changed" })
            }
        }
    }

    /// Is a whole file what its name and its check value say?
    async fn right(path: PathBuf, r: &Remote, one: Counted) -> std::io::Result<bool> {
        let (name, check) = (r.name.clone(), r.check);
        let look = move || {
            // for as long as the thread runs, also when nobody waits for it any more
            let _one = one;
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

    async fn ended(self: &Arc<Self>, h: &str, i: usize, job: u64, r: Result<(), &'static str>) {
        // the end of a job is that its bytes are on the disk: when they are not, `write` took the job away
        let well = r.is_ok();
        if well {
            self.written(h).await;
        }
        {
            let mut st = self.st();
            let now = self.ms();
            // a gate that closed or changed its way, before the tick ends what goes by it: that is our cut too
            let cut = st.way != self.gate.now().n || !self.gate.streams(Purpose::Net).0;
            let State { items, live, .. } = &mut *st;
            let Some(l) = live.get_mut(&(h.to_string(), i)) else {
                return;
            };
            // taken away by somebody meanwhile: its end says nothing any more
            let Some(at) = l.jobs.iter().position(|j| j.n == job) else {
                return;
            };
            let asked = !l.jobs.remove(at).look;
            // Somebody may refuse what they still have of an ask that we cut: the first one after it is then asked once more.
            // A refusal uses the mark up, so the next one stays.
            let mut once_more = false;
            if let Some(f) = items.get_mut(h).and_then(|x| x.files.get_mut(i)) {
                let ours = r == Err("gate") || (r.is_err() && r != Err("refused") && cut);
                if asked && ours {
                    f.cut = true;
                } else if asked {
                    once_more = std::mem::take(&mut f.cut) && r == Err("refused");
                }
            }
            match r {
                Ok(()) => (l.tries, l.try_at) = (0, 0),
                // the gate wakes it, not a timer
                Err("gate") | Err("again") => {}
                Err(_) if once_more => l.try_at = now + AGAIN,
                Err(why) => l.fail(why, now),
            }
            l.tell();
        }
        self.poke.notify_one();
        if !well {
            self.written(h).await;
        }
    }

    /// Moves a whole file into the keep directory, on a thread of its own.
    fn keep(self: Arc<Self>, h: String, i: usize, (move_no, of): (u64, u64)) {
        tokio::spawn(async move {
            let at = {
                let st = self.st();
                st.items
                    .get(&h)
                    .map(|x| (self.item_name(x), x.files[i].called()))
            };
            let Some((folder, name)) = at else { return };
            let (part, dir) = (self.part(&h, i), self.places.keep.clone());
            let (me, h2) = (self.clone(), h.clone());
            let copies = move |half: &std::path::Path| {
                let mut st = me.st();
                let f = st.items.get_mut(&h2).and_then(|x| x.files.get_mut(i));
                if let Some(f) = f {
                    f.half = Some(half.into());
                }
                drop(st);
                me.save(&h2, false);
            };
            let (me, h2) = (self.clone(), h.clone());
            let r = move || {
                // a link is as safe as what it links to
                if let Err(e) = me.sync(part.clone()) {
                    let mut st = me.st();
                    let State { items, live, .. } = &mut *st;
                    let f = items.get_mut(&h2).and_then(|x| x.files.get_mut(i));
                    if let Some((f, l)) = f.zip(live.get_mut(&(h2, i))).filter(|x| x.1.part == of) {
                        f.lose(e.kind() == std::io::ErrorKind::NotFound);
                        (l.part, l.unsaid) = (fresh(), 1);
                        l.fail("disk", me.ms());
                    }
                    return Err(e);
                }
                let rel = item::keep(&part, &dir, &folder, &name, copies)?;
                // The item may be forgotten and made anew meanwhile, and then this is the new one's part. `forget` waits for
                // the lock, and nothing is fetched while the move is under way.
                let _one = me.save_lock(&h2);
                let ours = {
                    let mut st = me.st();
                    let State { items, live, .. } = &mut *st;
                    let l = live.get(&(h2.clone(), i));
                    let ours = l.is_some_and(|l| l.busy == move_no && l.part == of);
                    let f = items.get_mut(&h2).and_then(|x| x.files.get_mut(i));
                    let f = f.filter(|_| ours);
                    f.map(|f| {
                        f.clear();
                        f.kept = Some(rel.clone());
                    })
                };
                if ours.is_none() {
                    // the owner dropped or forgot it meanwhile
                    me.unkeep(&rel);
                } else if me.write(&h2, false) {
                    // not before the record says where it is: else a crash here would fetch it again
                    let _ = std::fs::remove_file(&part);
                }
                Ok::<_, std::io::Error>(())
            };
            let r = tokio::task::spawn_blocking(r).await;
            let r = r.unwrap_or_else(|_| Err(std::io::ErrorKind::Other.into()));
            let half = {
                let st = self.st();
                let f = st.items.get(&h).and_then(|x| x.files.get(i));
                f.and_then(|f| f.half.clone())
            };
            let half = half.and_then(|p| crate::paths::join_inside(&self.places.keep, &p));
            let left = half.is_some_and(|p| p.exists());
            {
                let mut st = self.st();
                let State { items, live, .. } = &mut *st;
                let l = live.get_mut(&(h.clone(), i));
                // of an item made anew it says nothing
                let mut l = l.filter(|l| l.busy == move_no);
                if let Some(l) = &mut l {
                    l.busy = 0;
                    l.tell();
                }
                let mut f = items.get_mut(&h).and_then(|x| x.files.get_mut(i));
                if let Some(f) = f.as_mut().filter(|_| !left) {
                    f.half = None;
                }
                if let Err(e) = r {
                    log::line(
                        log::Level::Error,
                        &format!("networks: keeping a file: {}", e.kind()),
                    );
                    if let Some(l) = l {
                        l.try_at = l.try_at.max(self.ms() + 60_000);
                    }
                }
            }
            self.written(&h).await;
            self.poke.notify_one();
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
        for n in self.sends.owed(self.ms(), true) {
            self.save_settings(n);
        }
        let all: Vec<String> = self.st().items.keys().cloned().collect();
        for h in all {
            self.save(&h, true);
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
    /// Its network cannot fetch now: the word of its state.
    Not(&'static str),
    Failed(&'static str),
}

/// A read over a file that may still arrive: past what is here it waits, and never begins the transfer elsewhere by itself.
pub struct Reader {
    net: Arc<Net>,
    key: (String, usize),
    n: u64,
    play: bool,
    /// Which part `file` is, as `Live::part` numbers them.
    part: u64,
    /// The copy it reads, as `Live::copy` numbers them.
    copy: u64,
    file: Option<tokio::fs::File>,
    opening: Option<BoxFut<'static, std::io::Result<tokio::fs::File>>>,
    at: u64,
    len: u64,
    wait: Option<BoxFut<'static, ()>>,
}

impl Net {
    pub fn can_read(&self, h: &str, i: usize, at: u64) -> May {
        let st = self.st();
        let item = st.items.get(h);
        let Some((item, f)) = item.and_then(|x| Some((x, x.files.get(i)?))) else {
            return May::Failed("gone");
        };
        if f.kept.is_some() || f.have.until(at) > at {
            return May::Read;
        }
        let Some(n) = self.slot_of(item.net_of(i)) else {
            return May::Not("no-driver");
        };
        match self.word(&st, n) {
            "ready" => {}
            // a moment, unless its server did not answer: then it is minutes
            "connecting" if !matches!(st.nets[n].signed, Signed::Server(_)) => {}
            word => return May::Not(word),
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

    /// As `can_read`, a moment later: a source says at once whether it lets one wait or refuses, and the client can still be told.
    pub async fn answer(&self, h: &str, i: usize, at: u64) -> May {
        let end = tokio::time::Instant::now() + ANSWER;
        loop {
            let says = {
                let mut st = self.st();
                let l = st.live.get_mut(&(h.to_string(), i));
                l.map(|l| {
                    let begun = l.jobs.iter().any(|j| j.status == "fetching");
                    (l.says.subscribe(), begun)
                })
            };
            let may = self.can_read(h, i, at);
            let Some((mut says, begun)) = says else {
                return may;
            };
            if begun || may != May::Read || self.is_here(h, i, at) {
                return may;
            }
            if tokio::time::timeout_at(end, says.changed()).await.is_err() {
                return May::Read;
            }
        }
    }

    /// Why nothing more comes for a read that waits, or None while something may. A closed gate opens again, and what was
    /// played goes on then.
    fn no_more(&self, st: &State, (h, i): &(String, usize), play: bool) -> Option<&'static str> {
        let item = st.items.get(h)?;
        let Some(n) = self.slot_of(item.net_of(*i)) else {
            return Some("no-driver");
        };
        match self.word(st, n) {
            "ready" | "connecting" | "stopped" => {}
            word => return Some(word),
        }
        let l = st.live.get(&(h.clone(), *i))?;
        let paused = item.files[*i].held && (l.stopped || !l.played());
        (paused && !play).then_some("paused")
    }

    /// `press`: a play, not a peek: what failed, or waits for its next try, is tried again at once.
    pub fn read(self: &Arc<Self>, h: &str, i: usize, at: u64, press: bool) -> Result<Reader, No> {
        self.known(h, Some(i))?;
        let (n, copy, len) = {
            let mut st = self.st();
            let State { items, live, .. } = &mut *st;
            let item = items.get_mut(h).ok_or(No::new(404, "unknown"))?;
            let l = live.entry((h.to_string(), i)).or_default();
            let n = fresh();
            let waits = !item.files[i].full() && item.files[i].have.until(at) <= at;
            l.reads.insert(n, (at, waits, press));
            l.finish = true;
            if press {
                item.used = unix();
                if l.failed.take().is_some() {
                    l.wrong = 0;
                }
                (l.tries, l.try_at) = (0, 0);
            }
            (n, l.copy, item.files[i].length)
        };
        self.poke.notify_one();
        Ok(Reader {
            net: self.clone(),
            key: (h.into(), i),
            n,
            play: press,
            part: 0,
            copy,
            file: None,
            opening: None,
            at,
            len,
            wait: None,
        })
    }
}

impl Net {
    /// Says which bytes a file has, for a player that asks for a part of what it began to read (`If-Range`).
    pub fn tag(&self, h: &str, i: usize) -> Option<String> {
        let st = self.st();
        let x = st.items.get(h)?;
        let f = x.files.get(i)?;
        let r = x.remote(i)?;
        let tag = match (&f.copy, r.check) {
            (_, Some(c)) => format!("{}-{}", crate::nearby::hex(&c), r.size),
            (None, _) => format!("{h}-{i}"),
            (Some(c), _) => {
                let one = Listed {
                    name: r.name,
                    size: r.size,
                    raw: r.raw,
                };
                super::id::id(&x.k, &c.net, &r.source, &r.folder, &[one])
            }
        };
        Some(format!("\"{tag}\""))
    }
}

impl Reader {
    /// It was bound to another copy since, or this one is not as long as `len`.
    pub fn is_old(&self, len: u64) -> bool {
        let st = self.net.st();
        let now = st.live.get(&self.key).map_or(0, |l| l.copy);
        now != self.copy || self.len != len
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
            let (until, path, part) = {
                let mut st = this.net.st();
                let State { items, live, .. } = &mut *st;
                let f = items.get(&this.key.0).and_then(|x| x.files.get(this.key.1));
                let Some(f) = f else {
                    return Poll::Ready(Err(Error::new(ErrorKind::NotFound, "it was removed")));
                };
                let l = live.entry(this.key.clone()).or_default();
                if l.copy != this.copy {
                    // what comes now is another file, and never follows the bytes that were given
                    return Poll::Ready(Err(Error::other("another copy")));
                }
                let until = match f.kept {
                    Some(_) => this.len,
                    None => f.have.until(this.at),
                };
                l.reads
                    .insert(this.n, (this.at, until <= this.at, this.play));
                if until <= this.at {
                    if let Some(why) = l.failed {
                        return Poll::Ready(Err(Error::other(why)));
                    }
                    let mut says = l.says.subscribe();
                    if let Some(why) = this.net.no_more(&st, &this.key, this.play) {
                        return Poll::Ready(Err(Error::other(why)));
                    }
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
                (until, path, l.part)
            };
            if this.part != part {
                // what it was read from is gone
                (this.file, this.opening, this.part) = (None, None, part);
            }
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
