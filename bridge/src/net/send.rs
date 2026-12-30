// What others fetch from here: who is in line, whose turn it is, and the bytes that go out. A driver asks a `Shelf` and gets names, places
// and a file it can only pass on: never a path, an id of an item or an open file.
// Whether somebody may have a file is asked at the moment it is opened (`Sharing::open`), and again of all that is on its way when the
// owner changes something (`Net::recheck`): a list only says which file a name stands for.

use super::driver::{BoxFut, Cutter, Link, NetErr};
use super::layer::Net;
use super::share::{Holding, List, Offered};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::File;
use std::hash::{BuildHasher, RandomState};
use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, Weak};
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::sync::{watch, Semaphore};

/// Waiting in one network's line, and of one person in it.
const LINE: usize = 100;
const OF_ONE: usize = 20;
/// A wish that nobody repeats leaves the line, and so does one whose turn came and who does not take the file.
const WAITS: u64 = 30 * 60_000;
const TURN: u64 = 90_000;
/// Somebody who takes less than `CRUMB` in this time, spent on waiting for him alone, is given up.
const STALL: u64 = 120_000;
const CRUMB: u64 = 64 * 1024;
/// So long the list before the last one still says what a name stood for.
const OLD_NAMES: u64 = 600_000;
/// What a driver is told may be so old, when the owner changed nothing.
const FRESH: Duration = Duration::from_secs(60);
/// All that is on its way is asked about again so often.
const AGAIN: u64 = 5_000;
const FOUND: usize = 100;
const ANSWERS_A_SECOND: usize = 5;
const SEARCHES_A_SECOND: usize = 50;
/// Files looked at at once for those who ask.
const LOOKS: usize = 2;
const PIECE: usize = 16 * 1024;
const READ: usize = 256 * 1024;
const SAVE: u64 = 60_000;
pub const SLOTS: usize = 2;

/// Who wants something: the name he signed in with there, and the address he comes from. Never written down or shown.
#[derive(Clone, PartialEq, Eq)]
pub struct Taker {
    pub name: String,
    pub ip: Option<IpAddr>,
}

impl Taker {
    fn named(&self) -> String {
        self.name.to_lowercase()
    }
    /// One person, also under another name from the same address.
    fn same(&self, other: &Taker) -> bool {
        self.named() == other.named() || (self.ip.is_some() && self.ip == other.ip)
    }
}

/// Why somebody does not get a file. Whatever is wrong with the file itself has one word.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Deny {
    NotShared,
    /// The line is full.
    Full,
    /// He waits for too many already.
    TooMany,
    /// It begins after the file's end.
    Range,
    /// He did not come for it, or asked again.
    Late,
    /// The sign-in ended.
    Closed,
}

/// What the rest of the bridge tells about its music.
pub trait Here: Send + Sync {
    /// On a thread that may wait for the disk.
    fn holding(&self, h: &str) -> Option<Holding>;
    /// Not older than this.
    fn list(&self, old: Duration) -> BoxFut<'_, Arc<List>>;
    /// Returns when so many bytes may go out within the limit the owner set for all uploads, if there is one.
    fn room(&self, bytes: usize) -> BoxFut<'_, ()>;
}

/// The owner's settings for one network, and how much went out: numbers only.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Up {
    pub slots: usize,
    /// Bytes a second. 0: none of its own.
    pub limit: u64,
    /// The day of the numbers since 1970, in UTC; a week begins on Monday.
    day: u64,
    /// Today and this week.
    songs: [u64; 2],
    people: [u64; 2],
}

impl Default for Up {
    fn default() -> Up {
        Up {
            slots: SLOTS,
            limit: 0,
            day: 0,
            songs: [0; 2],
            people: [0; 2],
        }
    }
}

impl Up {
    pub const LIMIT: std::ops::Range<u64> = 16_384..1 << 40;

    pub fn slots_ok(n: u64) -> bool {
        (1..=8).contains(&n)
    }
    pub fn limit_ok(n: u64) -> bool {
        n == 0 || Up::LIMIT.contains(&n)
    }

    /// For the network's file.
    pub fn file(&self) -> Option<Value> {
        (*self != Up::default()).then(|| {
            json!({ "slots": self.slots, "limit": self.limit, "day": self.day, "songs": self.songs, "people": self.people })
        })
    }

    /// Anything else than `file` writes: as if nothing were there.
    pub fn parse(v: &Value) -> Up {
        let num = |v: &Value| v.as_u64();
        let two = |v: &Value| match v.as_array().map(|a| &a[..]) {
            Some([a, b]) => Some([num(a)?, num(b)?]),
            _ => None,
        };
        let one = || {
            let slots = num(&v["slots"]).filter(|n| Up::slots_ok(*n))?;
            Some(Up {
                slots: slots as usize,
                limit: num(&v["limit"]).filter(|n| Up::limit_ok(*n))?,
                day: num(&v["day"])?,
                songs: two(&v["songs"])?,
                people: two(&v["people"])?,
            })
        };
        one().unwrap_or_default()
    }

    /// Without what went out: only what the owner set.
    pub fn without_numbers(self) -> Up {
        Up {
            slots: self.slots,
            limit: self.limit,
            ..Up::default()
        }
    }

    /// Another day may have begun. -> did one, and did a week?
    fn roll(&mut self, unix: u64) -> (bool, bool) {
        let (day, week) = (unix / 86_400, |d: u64| (d + 3) / 7);
        let new = (day != self.day, week(day) != week(self.day));
        for (i, new) in [new.0, new.1].into_iter().enumerate() {
            if new {
                (self.songs[i], self.people[i]) = (0, 0);
            }
        }
        self.day = day;
        new
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Stage {
    /// Whether he may have it is being found out.
    Looks,
    /// Waiting, with so many before him.
    Line(u32),
    Turn,
    Over(Deny),
}

/// What the line and whoever holds a place in it share.
struct Its {
    says: watch::Sender<Stage>,
    file: Mutex<Option<File>>,
    link: Mutex<Option<Cutter>>,
    /// How far in the file it is, and the bytes a second: of the last whole second, since when, and bytes since.
    at: AtomicU64,
    rate: Mutex<(u64, u64, u64)>,
}

impl Its {
    /// Nothing of it goes out after this. `shut`: the file is closed too, whoever reads it now.
    fn cut(&self, why: Deny, shut: bool) {
        self.says.send_replace(Stage::Over(why));
        if let Some(l) = self.link.lock().unwrap().take() {
            l.cut();
        }
        if shut {
            self.file.lock().unwrap().take();
        }
    }

    fn read(&self, at: u64, len: usize) -> Option<Vec<u8>> {
        use std::io::{Read, Seek, SeekFrom};
        let mut f = self.file.lock().unwrap();
        let f = f.as_mut()?;
        f.seek(SeekFrom::Start(at)).ok()?;
        let mut b = vec![0; len];
        f.read_exact(&mut b).ok()?;
        Some(b)
    }

    fn went(&self, at: u64, n: u64, now: u64) {
        self.at.store(at, Ordering::Relaxed);
        let mut r = self.rate.lock().unwrap();
        r.2 += n;
        if now - r.1 >= 1000 {
            *r = (r.2 * 1000 / (now - r.1), now, 0);
        }
    }
}

struct Entry {
    uid: u64,
    n: usize,
    who: Taker,
    h: String,
    i: u32,
    name: String,
    size: u64,
    /// When he asked, and where he stands in the order, a number of the line's own: a later one once he got another file.
    asked: u64,
    since: u64,
    turn: Option<u64>,
    /// Its file is open.
    open: bool,
    its: Arc<Its>,
}

impl Entry {
    fn waits(&self) -> bool {
        self.turn.is_none()
    }
}

/// What of one network lasts longer than its line.
#[derive(Default)]
struct Of {
    up: Up,
    /// Marks of who got something today and this week, to count each once. Not over a restart.
    seen: [HashSet<u64>; 2],
    /// Since when the numbers are not in its file.
    unsaved: Option<u64>,
    answers: VecDeque<u64>,
    searches: VecDeque<u64>,
    /// When the next bytes may go out within its own limit.
    next: Option<Instant>,
}

#[derive(Default)]
struct Line {
    last: u64,
    all: Vec<Entry>,
    of: Vec<Of>,
    /// Items whose files are being changed or taken away.
    shut: HashMap<String, usize>,
    checked: u64,
}

impl Line {
    /// Those who wait at one network, the next one first: each person's first wish by its time, then each one's second. Who gets
    /// something now is behind all of them.
    fn order(&self, n: usize) -> Vec<usize> {
        let mut all: Vec<(usize, u64, usize)> = Vec::new();
        let here = |e: &&Entry| e.n == n;
        for (at, e) in self
            .all
            .iter()
            .enumerate()
            .filter(|e| here(&e.1) && e.1.waits())
        {
            let before = self.all[..at].iter().filter(here);
            let served = self.all[at..].iter().filter(here).filter(|x| !x.waits());
            let round = before.chain(served).filter(|x| x.who.same(&e.who)).count();
            all.push((round, e.since, at));
        }
        all.sort_unstable();
        all.into_iter().map(|x| x.2).collect()
    }

    /// Gives the free places to those who are next, and tells the others where they are.
    fn advance(&mut self, now: u64) {
        for n in 0..self.of.len() {
            loop {
                let served: Vec<&Entry> =
                    self.all.iter().filter(|e| e.n == n && !e.waits()).collect();
                let free = served.len() < self.of[n].up.slots;
                let looks = |e: &Entry| *e.its.says.borrow() == Stage::Looks;
                let next = self.order(n).into_iter().find(|at| {
                    let e = &self.all[*at];
                    !looks(e) && !served.iter().any(|s| s.who.same(&e.who))
                });
                let Some(at) = next.filter(|_| free) else {
                    break;
                };
                self.all[at].turn = Some(now);
                self.all[at].its.says.send_replace(Stage::Turn);
            }
            for (place, at) in self.order(n).into_iter().enumerate() {
                let place = Stage::Line(place as u32 + 1);
                let says = &self.all[at].its.says;
                says.send_if_modified(|s| {
                    let new = *s != Stage::Looks && *s != place;
                    if new {
                        *s = place;
                    }
                    new
                });
            }
        }
    }

    /// Takes these out. What becomes of them is the caller's.
    fn take(&mut self, now: u64, which: impl Fn(&Entry) -> bool) -> Vec<Arc<Its>> {
        let (gone, stay): (Vec<Entry>, _) =
            std::mem::take(&mut self.all).into_iter().partition(which);
        self.all = stay;
        for g in gone.iter().filter(|g| !g.waits()) {
            // he had his turn: now others are first
            self.last += 1;
            for e in &mut self.all {
                if e.n == g.n && e.waits() && e.who.same(&g.who) {
                    e.since = self.last;
                }
            }
        }
        if !gone.is_empty() {
            self.advance(now);
        }
        gone.into_iter().map(|g| g.its).collect()
    }
}

/// So many in the last second, this one with them?
fn within(of: &mut VecDeque<u64>, most: usize, now: u64) -> bool {
    of.retain(|t| now.saturating_sub(*t) < 1000);
    let ok = of.len() < most;
    if ok {
        of.push_back(now);
    }
    ok
}

/// The names as others know them.
#[derive(Default)]
struct Names {
    now: Option<Arc<List>>,
    before: Option<(Arc<List>, u64)>,
}

pub struct Sends {
    line: Mutex<Line>,
    names: Mutex<Names>,
    here: OnceLock<Arc<dyn Here>>,
    /// Something of what others see changed.
    changed: watch::Sender<u64>,
    paused: watch::Sender<bool>,
    looks: Semaphore,
    listing: AtomicBool,
    marks: RandomState,
}

impl Sends {
    pub fn new(ups: Vec<Up>) -> Sends {
        let of = ups.into_iter().map(|up| Of {
            up,
            ..Of::default()
        });
        let line = Line {
            of: of.collect(),
            ..Line::default()
        };
        Sends {
            line: Mutex::new(line),
            names: Mutex::default(),
            here: OnceLock::new(),
            changed: watch::Sender::new(0),
            paused: watch::Sender::new(false),
            looks: Semaphore::new(LOOKS),
            listing: AtomicBool::new(false),
            marks: RandomState::new(),
        }
    }

    /// Until this is said nothing is shared.
    pub fn open(&self, here: Arc<dyn Here>) {
        let _ = self.here.set(here);
        self.tell();
    }

    fn line(&self) -> MutexGuard<'_, Line> {
        self.line.lock().unwrap()
    }

    pub fn tell(&self) {
        self.changed.send_modify(|n| *n += 1);
    }

    pub fn up(&self, n: usize) -> Up {
        self.line().of[n].up
    }

    pub fn set_up(&self, n: usize, slots: Option<usize>, limit: Option<u64>, now: u64) {
        let mut l = self.line();
        let of = &mut l.of[n];
        of.up.slots = slots.unwrap_or(of.up.slots);
        of.up.limit = limit.unwrap_or(of.up.limit);
        of.next = None;
        l.advance(now);
    }

    /// What stood in the file, which could not be read before.
    pub fn join(&self, n: usize, was: Up) {
        let up = &mut self.line().of[n].up;
        if *up == Up::default() {
            *up = was;
        }
    }

    /// With the login the numbers go too.
    pub fn forget(&self, n: usize) {
        let of = &mut self.line().of[n];
        of.up = of.up.without_numbers();
        of.seen = Default::default();
        of.unsaved = None;
    }

    /// `ok`: the numbers are in the file now.
    pub fn saved(&self, n: usize, ok: bool) {
        let of = &mut self.line().of[n];
        of.unsaved = of.unsaved.filter(|_| !ok);
    }

    /// Numbers that were not written for a while. `all`: also those of just now.
    pub fn owed(&self, now: u64, all: bool) -> Vec<usize> {
        let mut l = self.line();
        let mut out = Vec::new();
        for (n, of) in l.of.iter_mut().enumerate() {
            if of
                .unsaved
                .is_some_and(|at| all || now.saturating_sub(at) >= SAVE)
            {
                of.unsaved = Some(now);
                out.push(n);
            }
        }
        out
    }

    /// For `GET /net`.
    pub fn json(&self, n: usize) -> Value {
        let l = self.line();
        let here = || l.all.iter().filter(|e| e.n == n);
        let up = &l.of[n].up;
        json!({ "now": here().filter(|e| e.open).count(), "waiting": here().filter(|e| e.waits()).count(), "slots": up.slots, "limit": up.limit })
    }

    /// For `GET /net/{id}/uploads`. Never who.
    pub fn uploads(&self, n: usize, now: u64, unix: u64) -> Value {
        let mut l = self.line();
        l.of[n].up.roll(unix);
        let one = |e: &Entry| {
            let r = *e.its.rate.lock().unwrap();
            // nothing went lately
            let speed = if now.saturating_sub(r.1) < 3000 {
                r.0
            } else {
                0
            };
            json!({ "id": e.uid.to_string(), "as": e.name, "sent": e.its.at.load(Ordering::Relaxed), "length": e.size, "speed": speed })
        };
        let all = || l.all.iter().filter(|e| e.n == n);
        let going: Vec<Value> = all().filter(|e| e.open).map(one).collect();
        let up = &l.of[n].up;
        let of = |i: usize| json!({ "songs": up.songs[i], "people": up.people[i] });
        json!({ "now": going, "waiting": all().filter(|e| e.waits()).count(), "today": of(0), "week": of(1) })
    }

    fn cut(&self, now: u64, why: Deny, shut: bool, which: impl Fn(&Entry) -> bool) -> usize {
        let gone = self.line().take(now, which);
        gone.iter().for_each(|i| i.cut(why, shut));
        gone.len()
    }

    /// By the owner. `false`: there is none.
    pub fn cut_one(&self, n: usize, uid: &str, now: u64) -> bool {
        let is = |e: &Entry| e.n == n && e.open && e.uid.to_string() == uid;
        self.cut(now, Deny::Late, false, is) > 0
    }

    /// The line of one network is forgotten.
    pub fn end(&self, n: usize, why: Deny, now: u64) {
        self.cut(now, why, false, |e| e.n == n);
        self.tell();
    }

    /// Is a file of this item on its way out? Then its bytes stay, unless the owner or a full disk wants them gone.
    pub fn going(&self, h: &str) -> bool {
        self.line().all.iter().any(|e| !e.waits() && e.h == h)
    }

    /// Does anybody wait for a file of this item, or get one?
    pub fn wanted(&self, h: &str) -> bool {
        self.line().all.iter().any(|e| e.h == h)
    }

    /// A disk without room comes before whoever fetches something.
    pub fn give_up(&self, h: &str, now: u64) {
        self.cut(now, Deny::NotShared, true, |e| e.h == h);
    }

    fn note(&self, l: &Arc<List>, now: u64) {
        let mut names = self.names.lock().unwrap();
        let was = names.now.replace(l.clone());
        if let Some(was) = was.filter(|w| !Arc::ptr_eq(w, l)) {
            if was.same_names(l) {
                return;
            }
            names.before = Some((was, now + OLD_NAMES));
        } else if l.counts().0 == 0 {
            return;
        }
        drop(names);
        self.tell();
    }

    /// Which file a name stands for: one whole string, compared as it is with those of the last two lists.
    fn find(&self, name: &str, now: u64) -> Option<(String, u32)> {
        let names = self.names.lock().unwrap();
        let old = names.before.as_ref().filter(|b| now < b.1);
        let both = names.now.iter().chain(old.map(|b| &b.0));
        let mut all = both.filter_map(|l| l.find(name));
        all.next().cloned()
    }

    async fn goes(&self) {
        let _ = self.paused.subscribe().wait_for(|p| !p).await;
    }
}

/// While this is there nobody gets or asks for a file of the item, and none of it is open.
pub struct Shut<'a> {
    net: &'a Net,
    h: String,
}

impl Drop for Shut<'_> {
    fn drop(&mut self) {
        let mut l = self.net.sends.line();
        if let Some(n) = l.shut.get_mut(&self.h) {
            *n -= 1;
            if *n == 0 {
                l.shut.remove(&self.h);
            }
        }
        drop(l);
        self.net.share.changed();
    }
}

impl Net {
    /// Before files of this item are moved or deleted: it leaves the list, those who wait for it are refused, and what goes out is cut.
    pub fn shut(&self, h: &str) -> Shut<'_> {
        *self.sends.line().shut.entry(h.into()).or_default() += 1;
        self.share.changed();
        self.sends
            .cut(self.ms(), Deny::NotShared, true, |e| e.h == h);
        Shut {
            net: self,
            h: h.into(),
        }
    }

    /// Asks again of every file that somebody waits for or gets, or only of this item's: whoever may not have it any more is cut or
    /// refused before this returns. On a thread that may wait for the disk.
    pub fn recheck(&self, only: Option<&str>) {
        let mut all: Vec<(String, u32)> = {
            let l = self.sends.line();
            let some = l.all.iter().filter(|e| only.is_none_or(|h| h == e.h));
            some.map(|e| (e.h.clone(), e.i)).collect()
        };
        all.sort_unstable();
        all.dedup();
        let mut item: Option<(String, Option<Holding>)> = None;
        for (h, i) in all {
            if item.as_ref().is_none_or(|x| x.0 != h) {
                let is = self.sends.here.get().and_then(|x| x.holding(&h));
                item = Some((h.clone(), is));
            }
            let t = item.as_ref().and_then(|x| x.1.as_ref());
            if t.is_none_or(|t| self.share.open(t, i).is_err()) {
                self.sends
                    .cut(self.ms(), Deny::NotShared, false, |e| e.h == h && e.i == i);
            }
        }
        self.sends.tell();
    }

    pub fn uploads(&self, n: usize) -> Value {
        self.sends.uploads(n, self.ms(), super::layer::unix())
    }

    pub fn cut_upload(&self, n: usize, uid: &str) -> bool {
        self.sends.cut_one(n, uid, self.ms())
    }

    /// Each second. `waits`: somebody here waits for what he plays.
    pub(super) fn tend_sends(self: &Arc<Self>, waits: bool, ready: bool) {
        let (s, now) = (&self.sends, self.ms());
        s.paused
            .send_if_modified(|p| std::mem::replace(p, waits) != waits);
        let late = |e: &Entry| match e.turn {
            None => now.saturating_sub(e.asked) >= WAITS,
            Some(t) => !e.open && now.saturating_sub(t) >= TURN,
        };
        s.cut(now, Deny::Late, false, late);
        for n in s.owed(now, false) {
            let me = self.clone();
            tokio::task::spawn_blocking(move || me.save_settings(n));
        }
        let look = {
            let mut l = s.line();
            let look = !l.all.is_empty() && now.saturating_sub(l.checked) >= AGAIN;
            if look {
                l.checked = now;
            }
            look
        };
        if look {
            let me = self.clone();
            tokio::task::spawn_blocking(move || me.recheck(None));
        }
        // what others see is made anew also when nobody asks, for networks that are told how much there is
        let old = ready && s.here.get().is_some() && self.share.within(FRESH).is_none();
        if old && !s.listing.swap(true, Ordering::AcqRel) {
            let me = self.clone();
            tokio::spawn(async move {
                me.names().await;
                me.sends.listing.store(false, Ordering::Release);
            });
        }
    }

    async fn names(&self) -> Arc<List> {
        let Some(here) = self.sends.here.get() else {
            return Arc::default();
        };
        let l = here.list(FRESH).await;
        self.sends.note(&l, self.ms());
        l
    }

    /// Within the network's own limit, or else the one of all uploads.
    async fn pace(&self, n: usize, bytes: usize) {
        let limit = self.sends.up(n).limit;
        if limit == 0 {
            if let Some(h) = self.sends.here.get() {
                h.room(bytes).await;
            }
            return;
        }
        let wait = {
            let mut l = self.sends.line();
            let now = Instant::now();
            let at = l.of[n].next.map_or(now, |t| t.max(now));
            l.of[n].next = Some(at + Duration::from_secs_f64(bytes as f64 / limit as f64));
            at - now
        };
        tokio::time::sleep(wait).await;
    }
}

/// What a driver has of the music here: only what others may have, and only while its network shares.
#[derive(Clone)]
pub struct Shelf {
    net: Weak<Net>,
    n: usize,
}

impl Shelf {
    pub(super) fn new(net: &Arc<Net>, n: usize) -> Shelf {
        Shelf {
            net: Arc::downgrade(net),
            n,
        }
    }

    fn net(&self) -> Option<Arc<Net>> {
        self.net.upgrade().filter(|net| net.shares(self.n))
    }

    /// Changes with the numbers, the names and the owner's switch.
    pub fn changed(&self) -> watch::Receiver<u64> {
        match self.net.upgrade() {
            Some(net) => net.sends.changed.subscribe(),
            None => watch::Sender::new(0).subscribe(),
        }
    }

    /// Files and folders, for what a network says of us.
    pub fn counts(&self) -> (u32, u32) {
        let l = self
            .net()
            .and_then(|net| net.sends.names.lock().unwrap().now.clone());
        l.map_or((0, 0), |l| l.counts())
    }

    /// Everything others see, or one folder of it, by its whole name.
    pub async fn list(&self, folder: Option<&[u8]>) -> Vec<Offered> {
        let Some(net) = self.net() else {
            return Vec::new();
        };
        let folder = folder.map(std::str::from_utf8);
        let Ok(folder) = folder.transpose() else {
            return Vec::new();
        };
        let l = net.names().await;
        match net.shares(self.n) {
            true => l.offered(folder),
            false => Vec::new(),
        }
    }

    /// For somebody's search, or nothing. `never`: words the network does not want answered.
    pub async fn find(&self, words: &str, never: &[String]) -> Vec<Offered> {
        let none = Vec::new;
        let Some(net) = self.net() else {
            return none();
        };
        let low = words.to_lowercase();
        if words.trim().chars().count() < 3 || never.iter().any(|w| low.contains(&w.to_lowercase()))
        {
            return none();
        }
        let ok = |of: fn(&mut Of) -> &mut VecDeque<u64>, most| {
            within(of(&mut net.sends.line().of[self.n]), most, net.ms())
        };
        if !ok(|o| &mut o.searches, SEARCHES_A_SECOND) {
            return none();
        }
        let found = net.names().await.with_words(words, FOUND);
        let some = !found.is_empty() && net.shares(self.n);
        match some && ok(|o| &mut o.answers, ANSWERS_A_SECOND) {
            true => found,
            false => none(),
        }
    }

    /// Somebody wants a file by the name that a list gave. The same wish of the same person again keeps its place, and the ticket before
    /// it is over.
    pub async fn ask(&self, who: Taker, name: &[u8]) -> Result<Ticket, Deny> {
        let net = self.net().ok_or(Deny::NotShared)?;
        let name = std::str::from_utf8(name).map_err(|_| Deny::NotShared)?;
        if net.sends.names.lock().unwrap().now.is_none() {
            net.names().await;
        }
        let of = net.sends.find(name, net.ms());
        let (h, i) = of.ok_or(Deny::NotShared)?;
        let its = Arc::new(Its {
            says: watch::Sender::new(Stage::Looks),
            file: Mutex::default(),
            link: Mutex::default(),
            at: AtomicU64::new(0),
            rate: Mutex::new((0, net.ms(), 0)),
        });
        // it stands in the line before it is looked at: what changes from here on is asked of it too
        let place = {
            let now = net.ms();
            let mut l = net.sends.line();
            if l.shut.contains_key(&h) {
                return Err(Deny::NotShared);
            }
            let again = |e: &Entry| {
                let same = (e.n, e.i) == (self.n, i) && e.h == h;
                same && e.waits() && e.who.named() == who.named()
            };
            let at = l.all.iter().position(again);
            let since = at.map(|at| l.all[at].since);
            for old in l.take(now, again) {
                old.cut(Deny::Late, false);
            }
            let waiting = || l.all.iter().filter(|e| e.n == self.n && e.waits());
            if waiting().count() >= LINE {
                return Err(Deny::Full);
            }
            if waiting().filter(|e| e.who.same(&who)).count() >= OF_ONE {
                return Err(Deny::TooMany);
            }
            l.last += 1;
            let uid = l.last;
            let at = at.unwrap_or(l.all.len());
            let wish = Entry {
                uid,
                n: self.n,
                who,
                h: h.clone(),
                i,
                name: name.into(),
                size: 0,
                asked: now,
                since: since.unwrap_or(uid),
                turn: None,
                open: false,
                its: its.clone(),
            };
            l.all.insert(at, wish);
            Place {
                net: net.clone(),
                n: self.n,
                uid,
                its,
            }
        };
        let f = place.look(h, i).await?;
        let size = f.metadata().map_err(|_| Deny::NotShared)?.len();
        let mut l = net.sends.line();
        let e = l.all.iter_mut().find(|e| e.uid == place.uid);
        e.ok_or_else(|| place.over())?.size = size;
        place.its.says.send_replace(Stage::Line(0));
        l.advance(net.ms());
        drop(l);
        Ok(Ticket(place))
    }
}

/// A place in the line, given back when it is dropped.
struct Place {
    net: Arc<Net>,
    n: usize,
    uid: u64,
    its: Arc<Its>,
}

impl Drop for Place {
    fn drop(&mut self) {
        self.net
            .sends
            .cut(self.net.ms(), Deny::Late, false, |e| e.uid == self.uid);
    }
}

impl Place {
    fn over(&self) -> Deny {
        match *self.its.says.borrow() {
            Stage::Over(why) => why,
            _ => Deny::NotShared,
        }
    }

    /// Opens it, if others may have it now.
    async fn look(&self, h: String, i: u32) -> Result<File, Deny> {
        let _one = self.net.sends.looks.acquire().await;
        // turned off meanwhile
        if !self.net.shares(self.n) {
            return Err(Deny::NotShared);
        }
        let net = self.net.clone();
        let look = move || {
            let t = net.sends.here.get()?.holding(&h)?;
            net.share.open(&t, i).ok()
        };
        let f = tokio::task::spawn_blocking(look).await.ok().flatten();
        f.ok_or(Deny::NotShared)
    }
}

/// Somebody's wish in the line. Dropping it takes it back.
pub struct Ticket(Place);

impl Ticket {
    /// How many turns until it is his: 0 now.
    pub fn place(&self) -> u32 {
        match *self.0.its.says.borrow() {
            Stage::Line(n) => n,
            _ => 0,
        }
    }

    /// Until his turn comes. He has 90 seconds then to take it (`send`).
    pub async fn turn(&self) -> Result<(), Deny> {
        let mut says = self.0.its.says.subscribe();
        let s = says.wait_for(|s| matches!(s, Stage::Turn | Stage::Over(_)));
        match s.await.map(|s| *s) {
            Ok(Stage::Turn) => Ok(()),
            Ok(Stage::Over(why)) => Err(why),
            _ => Err(Deny::Closed),
        }
    }

    /// The file from `offset` on, once it is his turn. Whether he may have it is asked again.
    pub async fn send(self, offset: u64) -> Result<Outgoing, Deny> {
        self.turn().await?;
        let place = self.0;
        let of = {
            let l = place.net.sends.line();
            let e = l.all.iter().find(|e| e.uid == place.uid);
            e.map(|e| (e.h.clone(), e.i))
        };
        let (h, i) = of.ok_or_else(|| place.over())?;
        let f = place.look(h, i).await?;
        let size = f.metadata().map_err(|_| Deny::NotShared)?.len();
        if offset > size {
            return Err(Deny::Range);
        }
        {
            let mut l = place.net.sends.line();
            let e = l.all.iter_mut().find(|e| e.uid == place.uid);
            // whatever changed while it was looked at took it out of the line
            let e = e.ok_or_else(|| place.over())?;
            (e.open, e.size) = (true, size);
            place.its.at.store(offset, Ordering::Relaxed);
            *place.its.rate.lock().unwrap() = (0, place.net.ms(), 0);
            // under the lock: who takes it out closes the file after
            *place.its.file.lock().unwrap() = Some(f);
        }
        Ok(Outgoing {
            place,
            size,
            from: offset,
        })
    }
}

/// A file on its way out. It holds one of the places until it is dropped.
pub struct Outgoing {
    place: Place,
    /// Of the whole file.
    pub size: u64,
    from: u64,
}

impl Outgoing {
    /// Sends it, and gives the link back when all of it went. Otherwise the link is gone: cut by the owner, by the end of the sign-in, or
    /// given up.
    pub async fn over(self, mut link: Link) -> Result<Link, NetErr> {
        let its = self.place.its.clone();
        *its.link.lock().unwrap() = Some(link.cutter());
        // cut before the link was known: asked only now
        let mut says = its.says.subscribe();
        let cut = says.wait_for(|s| matches!(s, Stage::Over(_)));
        tokio::select! {
            biased;
            _ = cut => return Err(NetErr::Closed),
            r = self.copy(&mut link) => r?,
        }
        its.link.lock().unwrap().take();
        self.place.sent();
        Ok(link)
    }

    async fn copy(&self, link: &mut Link) -> Result<(), NetErr> {
        let (net, its) = (&self.place.net, &self.place.its);
        // how long he let us wait since he took the last `CRUMB`, and where that was
        let (mut at, mut waited, mut mark) = (self.from, 0, self.from);
        while at < self.size {
            let (len, me) = ((self.size - at).min(READ as u64) as usize, its.clone());
            let read = tokio::task::spawn_blocking(move || me.read(at, len));
            let b = read.await.ok().flatten().ok_or(NetErr::Changed)?;
            for piece in b.chunks(PIECE) {
                net.sends.goes().await;
                net.pace(self.place.n, piece.len()).await;
                let mut rest = piece;
                while !rest.is_empty() {
                    let from = net.ms();
                    let since = AtomicU64::new(from);
                    let most = STALL.saturating_sub(waited);
                    let n = net.patient(most, &since, link.write(rest)).await??;
                    if n == 0 {
                        return Err(NetErr::Protocol);
                    }
                    let now = net.ms();
                    (at, waited) = (at + n as u64, waited + (now - from));
                    if at - mark >= CRUMB {
                        (mark, waited) = (at, 0);
                    }
                    its.went(at, n as u64, now);
                    rest = &rest[n..];
                }
            }
        }
        let since = AtomicU64::new(net.ms());
        net.patient(STALL, &since, link.flush()).await??;
        Ok(())
    }
}

impl Place {
    /// All of a file went out.
    fn sent(&self) {
        let (s, now) = (&self.net.sends, self.net.ms());
        let mut l = s.line();
        let who = l.all.iter().find(|e| e.uid == self.uid);
        let Some(mark) = who.map(|e| s.marks.hash_one(e.who.named())) else {
            return;
        };
        let of = &mut l.of[self.n];
        let new = of.up.roll(super::layer::unix());
        for (i, new) in [new.0, new.1].into_iter().enumerate() {
            if new {
                of.seen[i].clear();
            }
            of.up.songs[i] += 1;
            of.up.people[i] += u64::from(of.seen[i].insert(mark));
        }
        of.unsaved.get_or_insert(now);
    }
}
