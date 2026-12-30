// What others fetch from here: who is in line, whose turn it is, and the bytes that go out. A driver asks a `Shelf` and gets names, places
// and a file it can only pass on: never a path, an id of an item or an open file.
// Whether somebody may have a file is asked at the moment it is opened (`Sharing::open`), and again of all that is on its way when the
// owner changes something (`Net::recheck`): a list only says which file a name stands for.
// Names go out like files: a driver asks for them (`Names::now`) when the link is there, and writes them at once.

use super::driver::{BoxFut, Cutter, Link, NetErr};
use super::layer::Net;
use super::share::{Holding, List, Offered, Sharing};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs::File;
use std::hash::{BuildHasher, RandomState};
use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, Weak};
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::sync::{watch, OwnedSemaphorePermit, Semaphore};

/// Waiting in one network's line, and of one person in it.
const LINE: usize = 100;
const OF_ONE: usize = 20;
/// A wish that nobody repeats leaves the line, and so does one whose turn came and who does not take the file.
const WAITS: u64 = 30 * 60_000;
const TURN: u64 = 90_000;
/// Somebody who takes less than `CRUMB` in this time, spent on waiting for him alone, is given up.
const STALL: u64 = 120_000;
const CRUMB: u64 = 64 * 1024;
/// The same while somebody else waits for his place.
const CRUMB_WAITED: u64 = 512 * 1024;
/// A move to the keep directory waits so long for those who fetch the file, then they are cut.
const MOVE_WAITS: u64 = 30 * 60_000;
/// So long the list before the last one still says what a name stood for.
const OLD_NAMES: u64 = 600_000;
/// What a driver is told may be so old, when the owner changed nothing.
const FRESH: Duration = Duration::from_secs(60);
/// All that is on its way is asked about again so often.
const AGAIN: u64 = 5_000;
const FOUND: usize = 100;
const ANSWERS_A_SECOND: usize = 5;
const SEARCHES_A_SECOND: usize = 50;
const LISTS_A_SECOND: usize = 5;
/// Of one person. His wishes are counted before anything is looked up, so that this answer says nothing of a name.
const ASKS_A_MINUTE: usize = 120;
const LISTS_A_MINUTE: usize = 20;
/// People remembered for a minute.
const PEOPLE: usize = 10_000;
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
    /// He goes before those who are not, as the network has it for some people.
    pub first: bool,
}

impl Taker {
    fn named(&self) -> String {
        self.name.to_lowercase()
    }
    /// What he is counted under: his name, and his address.
    fn keys(&self) -> impl Iterator<Item = String> {
        let ip = self.ip.map(|ip| format!("at {ip}"));
        [format!("as {}", self.named())].into_iter().chain(ip)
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
    fn new(says: Stage, now: u64) -> Arc<Its> {
        Arc::new(Its {
            says: watch::Sender::new(says),
            file: Mutex::default(),
            link: Mutex::default(),
            at: AtomicU64::new(0),
            rate: Mutex::new((0, now, 0)),
        })
    }

    /// Nothing of it goes out after this. `shut`: the file is closed too, whoever reads it now.
    fn cut(&self, why: Deny, shut: bool) {
        // first of all: whoever sends hears of `Over`, and would drop the link in a way that still sends what waits
        if let Some(l) = self.link.lock().unwrap().take() {
            l.cut();
        }
        self.says.send_replace(Stage::Over(why));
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
    fn looks(&self) -> bool {
        *self.its.says.borrow() == Stage::Looks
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
    lists: VecDeque<u64>,
    /// When the next bytes may go out within its own limit.
    next: Option<Instant>,
}

impl Of {
    /// Another day may have begun, and then everybody is counted anew.
    fn roll(&mut self, unix: u64) {
        let new = self.up.roll(unix);
        for (seen, new) in self.seen.iter_mut().zip([new.0, new.1]) {
            if new {
                seen.clear();
            }
        }
    }
}

/// What somebody did in the last minute.
struct Person {
    asks: VecDeque<u64>,
    lists: VecDeque<u64>,
    /// One file is looked at for him at a time.
    look: Arc<Semaphore>,
}

impl Default for Person {
    fn default() -> Person {
        Person {
            asks: VecDeque::new(),
            lists: VecDeque::new(),
            look: Arc::new(Semaphore::new(1)),
        }
    }
}

/// How somebody takes what he is sent: how long he let us wait, and what he took in that time.
#[derive(Default)]
pub(super) struct Patience {
    waited: u64,
    took: u64,
}

impl Patience {
    /// So long it waits for his next bytes. 0: he is given up.
    pub(super) fn left(&self) -> u64 {
        STALL.saturating_sub(self.waited)
    }

    /// `others`: somebody else waits for his place.
    pub(super) fn took(&mut self, bytes: u64, waited: u64, others: bool) {
        (self.took, self.waited) = (self.took + bytes, self.waited + waited);
        if self.took >= if others { CRUMB_WAITED } else { CRUMB } {
            *self = Patience::default();
        }
    }
}

#[derive(Default)]
struct Line {
    last: u64,
    all: Vec<Entry>,
    of: Vec<Of>,
    /// Items whose files are being changed or taken away.
    shut: HashMap<String, usize>,
    checked: u64,
    /// Since when a move to the keep directory waits for who fetches this item, and when it asked last.
    moves: HashMap<String, (u64, u64)>,
}

impl Line {
    /// Those who wait at one network, the next one first: whoever goes `first` there, then each person's first wish by its time, then
    /// each one's second. Who gets something now is behind all of them.
    fn order(&self, n: usize) -> Vec<usize> {
        let mut all: Vec<(bool, usize, u64, usize)> = Vec::new();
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
            all.push((!e.who.first, round, e.since, at));
        }
        all.sort_unstable();
        all.into_iter().map(|x| x.3).collect()
    }

    /// Gives the free places to those who are next, and tells the others where they are.
    fn advance(&mut self, now: u64) {
        for n in 0..self.of.len() {
            loop {
                let served: Vec<&Entry> =
                    self.all.iter().filter(|e| e.n == n && !e.waits()).collect();
                let free = served.len() < self.of[n].up.slots;
                let next = self.order(n).into_iter().find(|at| {
                    let e = &self.all[*at];
                    !e.looks() && !served.iter().any(|s| s.who.same(&e.who))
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
    lately(of, now, 1000);
    let ok = of.len() < most;
    if ok {
        of.push_back(now);
    }
    ok
}

fn lately(of: &mut VecDeque<u64>, now: u64, ms: u64) {
    of.retain(|t| now.saturating_sub(*t) < ms);
}

/// The names as others know them.
#[derive(Default)]
struct Lists {
    now: Option<Arc<List>>,
    before: Option<(Arc<List>, u64)>,
    /// Of the last list, also while there is none.
    counts: (u32, u32),
}

pub struct Sends {
    line: Mutex<Line>,
    names: Mutex<Lists>,
    here: OnceLock<Arc<dyn Here>>,
    /// Something of what others see changed.
    changed: watch::Sender<u64>,
    paused: watch::Sender<bool>,
    looks: Arc<Semaphore>,
    people: Mutex<HashMap<String, Person>>,
    listing: AtomicBool,
    checking: AtomicBool,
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
            looks: Arc::new(Semaphore::new(LOOKS)),
            people: Mutex::default(),
            listing: AtomicBool::new(false),
            checking: AtomicBool::new(false),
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
        l.of[n].roll(unix);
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

    /// Is a move of this item to wait for those who fetch it? After a while they are cut, or steady fetching would put it off for good.
    pub fn move_waits(&self, h: &str, now: u64) -> bool {
        let going = self.going(h);
        let since = {
            let moves = &mut self.line().moves;
            // one that asks no more does not wait any more
            moves.retain(|_, (_, asked)| now.saturating_sub(*asked) < MOVE_WAITS);
            if !going {
                moves.remove(h);
                return false;
            }
            let m = moves.entry(h.into()).or_insert((now, now));
            m.1 = now;
            m.0
        };
        if now.saturating_sub(since) < MOVE_WAITS {
            return true;
        }
        self.line().moves.remove(h);
        self.cut(now, Deny::Late, true, |e| e.h == h && !e.waits());
        false
    }

    /// Does somebody else wait who could have this one's place?
    pub(super) fn others_wait(&self, n: usize, uid: u64) -> bool {
        let l = self.line();
        let Some(his) = l.all.iter().find(|e| e.uid == uid) else {
            return false;
        };
        let mut all = l.all.iter().filter(|e| e.n == n && e.waits());
        all.any(|e| !e.looks() && !e.who.same(&his.who))
    }

    /// May he do that once more in this minute? It counts under his name and under his address.
    fn may(
        &self,
        who: &Taker,
        now: u64,
        most: usize,
        of: fn(&mut Person) -> &mut VecDeque<u64>,
    ) -> bool {
        let mut people = self.people.lock().unwrap();
        let new = who.keys().filter(|k| !people.contains_key(k)).count();
        if people.len() + new > PEOPLE {
            return false;
        }
        let ok = who.keys().all(|k| {
            let did = of(people.entry(k).or_default());
            lately(did, now, 60_000);
            did.len() < most
        });
        for k in who.keys().filter(|_| ok) {
            of(people.entry(k).or_default()).push_back(now);
        }
        ok
    }

    /// Before the name is looked up at all: whatever this says, it says of any name.
    fn may_ask(&self, n: usize, who: &Taker, now: u64) -> Result<(), Deny> {
        if !self.may(who, now, ASKS_A_MINUTE, |p| &mut p.asks) {
            return Err(Deny::TooMany);
        }
        let l = self.line();
        let looks = || l.all.iter().filter(|e| e.n == n && e.looks());
        if looks().count() >= LINE {
            return Err(Deny::Full);
        }
        match looks().filter(|e| e.who.same(who)).count() >= OF_ONE {
            true => Err(Deny::TooMany),
            false => Ok(()),
        }
    }

    /// One look for a person at a time, and few for all of them.
    async fn may_look(&self, who: &Taker) -> Vec<OwnedSemaphorePermit> {
        let mut all: Vec<Arc<Semaphore>> = {
            let mut people = self.people.lock().unwrap();
            let one = |k| people.entry(k).or_default().look.clone();
            who.keys().map(one).collect()
        };
        all.push(self.looks.clone());
        let mut out = Vec::new();
        for s in all {
            out.extend(s.acquire_owned().await);
        }
        out
    }

    /// Nobody is remembered for longer than a minute.
    fn forget_people(&self, now: u64) {
        let mut people = self.people.lock().unwrap();
        people.retain(|_, p| {
            lately(&mut p.asks, now, 60_000);
            lately(&mut p.lists, now, 60_000);
            !p.asks.is_empty() || !p.lists.is_empty() || Arc::strong_count(&p.look) > 1
        });
    }

    /// An artist is hidden now: a name that says him is understood no more, also when it was given out a moment ago.
    pub fn forget_names(&self) {
        let mut names = self.names.lock().unwrap();
        (names.now, names.before) = (None, None);
    }

    /// `false`: something changed since it was made, so it is not to be used.
    fn note(&self, share: &Sharing, l: &Arc<List>, now: u64) -> bool {
        let mut names = self.names.lock().unwrap();
        if !share.within(FRESH).is_some_and(|x| Arc::ptr_eq(&x, l)) {
            return false;
        }
        names.counts = l.counts();
        let was = names.now.replace(l.clone());
        if let Some(was) = was.filter(|w| !Arc::ptr_eq(w, l)) {
            if was.same_names(l) {
                return true;
            }
            names.before = Some((was, now + OLD_NAMES));
        } else if l.counts().0 == 0 {
            return true;
        }
        drop(names);
        self.tell();
        true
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

/// The regular look is over.
struct Checked(Arc<Net>);

impl Drop for Checked {
    fn drop(&mut self) {
        self.0.sends.checking.store(false, Ordering::Release);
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

    /// One file is not whole here any more: what goes out of it is cut and closed. The others of its item go on.
    pub(super) fn shut_file(&self, h: &str, i: u32) {
        self.share.changed();
        self.sends
            .cut(self.ms(), Deny::NotShared, true, |e| e.h == h && e.i == i);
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
        s.forget_people(now);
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
        // on a slow disk the last one may still be at it
        if look && !s.checking.swap(true, Ordering::AcqRel) {
            let me = Checked(self.clone());
            tokio::task::spawn_blocking(move || me.0.recheck(None));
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

    /// What others may see at this moment. `None`: it changed each time while it was listed, so nothing is said.
    async fn names(&self) -> Option<Arc<List>> {
        let here = self.sends.here.get()?;
        for _ in 0..3 {
            let l = here.list(FRESH).await;
            if self.sends.note(&self.share, &l, self.ms()) {
                return Some(l);
            }
        }
        None
    }

    /// Within the limit of all uploads, and the network's own.
    async fn pace(&self, n: usize, bytes: usize) {
        if let Some(h) = self.sends.here.get() {
            h.room(bytes).await;
        }
        let limit = self.sends.up(n).limit;
        if limit == 0 {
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
        let net = self.net();
        net.map_or((0, 0), |net| net.sends.names.lock().unwrap().counts)
    }

    /// Everything others see, or one folder of it, by its whole name. `Err`: he asked too often, or all did.
    pub async fn list(&self, who: &Taker, folder: Option<&[u8]>) -> Result<Names, Deny> {
        let none = || Ok(Names::none(self));
        let Some(net) = self.net() else {
            return none();
        };
        let now = net.ms();
        let he = net.sends.may(who, now, LISTS_A_MINUTE, |p| &mut p.lists);
        if !he || !within(&mut net.sends.line().of[self.n].lists, LISTS_A_SECOND, now) {
            return Err(Deny::TooMany);
        }
        let folder = folder.map(|f| std::str::from_utf8(f).map(str::to_string));
        let Ok(folder) = folder.transpose() else {
            return none();
        };
        Ok(self.names(What::Folder(folder)).await)
    }

    async fn names(&self, what: What) -> Names {
        let l = match self.net() {
            Some(net) => net.names().await,
            None => None,
        };
        let rows = l.as_ref().map(|l| what.of(l)).unwrap_or_default();
        Names {
            shelf: self.clone(),
            what,
            of: l,
            rows,
        }
    }

    /// For somebody's search, or nothing. `never`: words the network does not want answered.
    pub async fn find(&self, words: &str, never: &[String]) -> Names {
        let none = || Names::none(self);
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
        let found = self.names(What::Words(words.into())).await;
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
        net.sends.may_ask(self.n, &who, net.ms())?;
        let name = std::str::from_utf8(name).map_err(|_| Deny::NotShared)?;
        if net.sends.names.lock().unwrap().now.is_none() {
            net.names().await;
        }
        let of = net.sends.find(name, net.ms());
        let (h, i) = of.ok_or(Deny::NotShared)?;
        let place = loop {
            let mut says = match self.stand(&net, &who, name, &h, i)? {
                Stand::New(place) => break place,
                Stand::Again(ticket) => return Ok(ticket),
                Stand::Looks(says) => says,
            };
            // the same wish is being looked at: once is enough for both
            let s = says.wait_for(|s| *s != Stage::Looks).await.map(|s| *s);
            match s {
                Ok(Stage::Over(why)) if why != Deny::Late => return Err(why),
                _ => {}
            }
        };
        let f = place.look(h, i, Some(&who)).await;
        let size = f.and_then(|f| f.metadata().map_err(|_| Deny::NotShared));
        let mut l = net.sends.line();
        // whether there is room for it is said only of what he may have
        let room = || {
            let here = |e: &&Entry| e.n == self.n && e.waits() && !e.looks();
            let waiting = || l.all.iter().filter(here);
            if waiting().count() >= LINE {
                return Err(Deny::Full);
            }
            match waiting().filter(|e| e.who.same(&who)).count() >= OF_ONE {
                true => Err(Deny::TooMany),
                false => Ok(()),
            }
        };
        let size = match size.and_then(|m| room().map(|_| m.len())) {
            Ok(size) => size,
            Err(why) => {
                drop(l);
                let it = |e: &Entry| e.uid == place.uid;
                net.sends.cut(net.ms(), why, false, it);
                return Err(why);
            }
        };
        let e = l.all.iter_mut().find(|e| e.uid == place.uid);
        e.ok_or_else(|| place.over())?.size = size;
        place.its.says.send_replace(Stage::Line(0));
        l.advance(net.ms());
        drop(l);
        Ok(Ticket(place))
    }

    /// Puts a wish into the line before it is looked at: what changes from here on is asked of it too. One that stands there already is
    /// handed on, and the ticket before is over. So is one whose turn it is, until its file is open.
    fn stand(
        &self,
        net: &Arc<Net>,
        who: &Taker,
        name: &str,
        h: &str,
        i: u32,
    ) -> Result<Stand, Deny> {
        let now = net.ms();
        let mut l = net.sends.line();
        if l.shut.contains_key(h) {
            return Err(Deny::NotShared);
        }
        l.last += 1;
        let uid = l.last;
        let place = |its: &Arc<Its>| Place {
            net: net.clone(),
            n: self.n,
            uid,
            its: its.clone(),
        };
        let again = |e: &&mut Entry| {
            let same = (e.n, e.i) == (self.n, i) && e.h == h;
            same && !e.open && e.who.named() == who.named()
        };
        if let Some(e) = l.all.iter_mut().find(again) {
            let at = *e.its.says.borrow();
            if at == Stage::Looks {
                return Ok(Stand::Looks(e.its.says.subscribe()));
            }
            let its = Its::new(at, now);
            let old = std::mem::replace(&mut e.its, its.clone());
            (e.uid, e.asked, e.who.first) = (uid, now, who.first);
            old.cut(Deny::Late, false);
            l.advance(now);
            return Ok(Stand::Again(Ticket(place(&its))));
        }
        let its = Its::new(Stage::Looks, now);
        l.all.push(Entry {
            uid,
            n: self.n,
            who: who.clone(),
            h: h.into(),
            i,
            name: name.into(),
            size: 0,
            asked: now,
            since: uid,
            turn: None,
            open: false,
            its: its.clone(),
        });
        Ok(Stand::New(place(&its)))
    }
}

enum Stand {
    New(Place),
    Again(Ticket),
    /// The same wish is being looked at.
    Looks(watch::Receiver<Stage>),
}

/// What somebody asked to see.
#[derive(Clone)]
enum What {
    Folder(Option<String>),
    Words(String),
}

impl What {
    fn of(&self, l: &List) -> Vec<Offered> {
        match self {
            What::Folder(f) => l.offered(f.as_deref()),
            What::Words(w) => l.with_words(w, FOUND),
        }
    }
}

/// Names for somebody. Whoever sends them first makes the link, then asks `now`, and writes that at once: the owner may have taken
/// something back meanwhile, and what they took back is not named after they were answered.
pub struct Names {
    shelf: Shelf,
    what: What,
    of: Option<Arc<List>>,
    rows: Vec<Offered>,
}

impl Names {
    fn none(shelf: &Shelf) -> Names {
        Names {
            shelf: shelf.clone(),
            what: What::Folder(None),
            of: None,
            rows: Vec::new(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    /// What of it others may see at this moment.
    pub async fn now(self) -> Vec<Offered> {
        let (Some(of), Some(net)) = (self.of, self.shelf.net()) else {
            return Vec::new();
        };
        let same = |l: Arc<List>| Arc::ptr_eq(&l, &of);
        if net.share.within(FRESH).is_some_and(same) {
            return self.rows;
        }
        let l = net.names().await.filter(|_| net.shares(self.shelf.n));
        l.map(|l| self.what.of(&l)).unwrap_or_default()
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

    /// Opens it, if others may have it now. `who`: he only gets into the line, so he waits until the others were looked at. Those whose turn
    /// it is are few.
    async fn look(&self, h: String, i: u32, who: Option<&Taker>) -> Result<File, Deny> {
        let one = match who {
            Some(who) => self.net.sends.may_look(who).await,
            None => Vec::new(),
        };
        // turned off meanwhile
        if !self.net.shares(self.n) {
            return Err(Deny::NotShared);
        }
        let net = self.net.clone();
        let look = move || {
            // held to its end, also when nobody waits for it any more
            let _one = one;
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

    /// Of the whole file, as it was when he asked. `Outgoing::size` is what goes out.
    pub fn size(&self) -> u64 {
        let l = self.0.net.sends.line();
        let e = l.all.iter().find(|e| e.uid == self.0.uid);
        e.map_or(0, |e| e.size)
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
        let f = place.look(h, i, None).await?;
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
        let r = tokio::select! {
            biased;
            _ = cut => Err(NetErr::Closed),
            r = self.copy(&mut link) => r,
        };
        if r.is_err() {
            link.cutter().cut();
        }
        r?;
        its.link.lock().unwrap().take();
        self.place.sent();
        Ok(link)
    }

    async fn copy(&self, link: &mut Link) -> Result<(), NetErr> {
        let (net, its) = (&self.place.net, &self.place.its);
        let (mut at, mut he) = (self.from, Patience::default());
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
                    let n = net.patient(he.left(), &since, link.write(rest)).await??;
                    if n == 0 {
                        return Err(NetErr::Protocol);
                    }
                    let now = net.ms();
                    at += n as u64;
                    let others = net.sends.others_wait(self.place.n, self.place.uid);
                    he.took(n as u64, now - from, others);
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
        let who = {
            let l = s.line();
            let e = l.all.iter().find(|e| e.uid == self.uid);
            e.map(|e| e.who.clone())
        };
        if let Some(who) = who {
            s.count(self.n, &who, now, super::layer::unix());
        }
    }
}

impl Sends {
    /// He got a whole song.
    pub(super) fn count(&self, n: usize, who: &Taker, now: u64, unix: u64) {
        let mark = self.marks.hash_one(who.named());
        let of = &mut self.line().of[n];
        of.roll(unix);
        for i in 0..2 {
            of.up.songs[i] += 1;
            of.up.people[i] += u64::from(of.seen[i].insert(mark));
        }
        of.unsaved.get_or_insert(now);
    }
}
