//! What other Motes asked this one to download (#280): the wire of a request, and the book of what was asked,
//! with its states and `<data>/wants.json`. Decisions only: time, sizes and what the cache holds are passed in,
//! and nothing here starts, fetches or deletes anything. No route reaches it yet.
//!
//! A line of the book is one request of one pair (`nearby::Pair`, its `fetch`). What a request brought here is
//! marked until the owner takes it over (`taken_over`) or its data is gone (`undone`), also when the request
//! itself has ended: it counts as asked in the cache's order (`asked_now`), and only the pair that asked sees it
//! in a list (`hidden_from`). Without the mark, a request that is taken back would turn its bytes into the
//! owner's, and they would push out what is really his.
//!
//! Whoever acts on an `Undo` saves the book first and calls `undone` when it is done; until then it is
//! `pending`, over a restart too.

use crate::{
    cache::{asked_room, Asked, CacheItem, Need},
    nearby::{hex, mac, mac_ok, open_for, random, seal_for, unhex, SEAL_EXTRA},
    relay::{number, Pid},
    share::clean_text,
};
use aws_lc_rs::digest::{digest, SHA256};
use librqbit::dht::Id20;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    path::Path,
};

pub const FILE: &str = "wants.json";
const VERSION: u64 = 1;

// Bounds against a broken or hostile device, so high that use does not meet them. They are no settings.

/// One request, opened.
pub const BODY_MAX: usize = 1024;
/// One answer, opened: `LINES` lines of the longest names fit.
pub const ANSWER_MAX: usize = 256 << 10;
/// Lines of one pair in its book. The oldest that has ended makes room.
pub const LINES: usize = 128;
/// Of them not ended: waiting, in line or running.
pub const OPEN: usize = 64;
/// The same of all pairs.
pub const ALL_OPEN: usize = 256;
/// Asked torrents that run at once, of all pairs. The others wait in line.
pub const RUNNING: usize = 16;
/// Asks of one pair in `BURST_S`.
pub const BURST: usize = 30;
const BURST_S: u64 = 60;
/// Torrents of one pair that are marked but in its book no more. The oldest beyond it is taken away.
const KEPT: usize = 1024;
/// How long a request waits for the owner, where the owner wants to be asked.
pub const ANSWER_WITHIN_S: u64 = 7 * 86_400;
/// How long it may run without file details. Time during which nothing may run does not count.
pub const DETAILS_WITHIN_S: u64 = 1_800;
/// The most that counts between two ticks: the computer slept, or its clock was set.
const TICK_MAX_S: u64 = 60;
const NAME_MAX: usize = 120;
const FILES_MAX: usize = 64;
/// Far above any torrent, and exact in JavaScript.
const LEN_MAX: u64 = 1 << 50;

// ---- the wire ----

/// One request as both sides spell it for the MAC and the sealing. Every field has one fixed spelling with no
/// newline in it, so no two requests share a message.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Request {
    pub pid: Pid,
    pub epoch: [u8; 8],
    pub counter: u64,
    pub nonce: [u8; 12],
    /// Of the body as sent, sealed.
    pub body_sha: [u8; 32],
}

pub fn sha256(b: &[u8]) -> [u8; 32] {
    let mut out = [0; 32];
    out.copy_from_slice(digest(&SHA256, b).as_ref());
    out
}

impl Request {
    /// From a path's pair, its query (`e`, `c`, `n` and `m`, each once) and the body as it came. -> the request and
    /// its MAC as text, which `Nearby::check_want` checks before anything is opened.
    pub fn parse(pid: &str, query: Option<&str>, body: &[u8]) -> Option<(Request, String)> {
        if body.len() <= SEAL_EXTRA || body.len() > BODY_MAX + SEAL_EXTRA {
            return None;
        }
        let [e, c, n, m] = crate::relay_host::query(query)?;
        let r = Request {
            pid: Pid::parse(pid)?,
            epoch: unhex(e)?,
            counter: number(c)?,
            nonce: unhex(n)?,
            body_sha: sha256(body),
        };
        Some((r, m.to_string()))
    }

    /// What the body is sealed to: the request without the body's own hash.
    pub fn aad(&self) -> Vec<u8> {
        format!(
            "want\n{}\n{}\n{}\n{}",
            self.pid.as_str(),
            hex(&self.epoch),
            self.counter,
            hex(&self.nonce),
        )
        .into_bytes()
    }

    pub fn msg(&self) -> Vec<u8> {
        let mut m = self.aad();
        m.push(b'\n');
        m.extend(hex(&self.body_sha).into_bytes());
        m
    }

    /// Under a key of its own, never the list's or lending's.
    pub fn tag(&self, secret: &[u8; 32]) -> [u8; 32] {
        mac(&mac(secret, b"want"), &self.msg())
    }

    pub fn tag_ok(&self, secret: &[u8; 32], tag: &[u8]) -> bool {
        mac_ok(&mac(secret, b"want"), &self.msg(), tag)
    }

    /// An answer is sealed to its status and to the whole request.
    fn answer_aad(&self, status: u16) -> Vec<u8> {
        let mut a = format!("{status}\n").into_bytes();
        a.extend(self.msg());
        a
    }

    pub fn seal_answer(&self, secret: &[u8; 32], status: u16, v: &Value) -> Option<Vec<u8>> {
        let plain = serde_json::to_vec(v).ok()?;
        seal_for(secret, &self.answer_aad(status), plain)
    }

    pub fn open_answer(&self, secret: &[u8; 32], status: u16, sealed: &[u8]) -> Option<Vec<u8>> {
        if sealed.len() > ANSWER_MAX + SEAL_EXTRA {
            return None;
        }
        open_for(secret, &self.answer_aad(status), sealed)
    }

    /// The body as sent, opened. Only after `check_want`.
    pub fn open_body(&self, secret: &[u8; 32], sealed: &[u8]) -> Option<Vec<u8>> {
        open_for(secret, &self.aad(), sealed)
    }
}

/// The asking side: a sealed body and the request that goes with it.
pub fn seal_request(
    secret: &[u8; 32],
    pid: Pid,
    epoch: [u8; 8],
    counter: u64,
    plain: &[u8],
) -> Option<(Request, Vec<u8>)> {
    if plain.is_empty() || plain.len() > BODY_MAX {
        return None;
    }
    let mut r = Request {
        pid,
        epoch,
        counter,
        nonce: random().ok()?,
        body_sha: [0; 32],
    };
    let body = seal_for(secret, &r.aad(), plain.to_vec())?;
    r.body_sha = sha256(&body);
    Some((r, body))
}

/// A line's id: 8 random bytes this bridge made.
pub type Rid = [u8; 8];

/// What one `ask` names, and all it can name: no tracker, address, path or mode.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Want {
    pub hash: Id20,
    /// What the asker calls it.
    pub name: String,
    /// How many bytes the asker expects.
    pub len: Option<u64>,
    /// File numbers, ascending; `None`: all of them.
    pub files: Option<Vec<u32>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Op {
    Ask(Want),
    /// The asker takes a request of its own back.
    Drop(Rid),
    Look,
}

/// A field that may be missing, but not `null`.
fn given<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

/// Every field any body has; one more, or one twice, is an error.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Body {
    v: u64,
    op: String,
    #[serde(default, deserialize_with = "given")]
    h: Option<String>,
    #[serde(default, deserialize_with = "given")]
    n: Option<String>,
    #[serde(default, deserialize_with = "given")]
    len: Option<u64>,
    #[serde(default, deserialize_with = "given")]
    f: Option<Vec<u32>>,
    #[serde(default, deserialize_with = "given")]
    rid: Option<String>,
}

fn name_ok(n: &str) -> bool {
    !n.is_empty() && clean_text(n, NAME_MAX) == n
}

fn files_ok(f: &[u32]) -> bool {
    !f.is_empty() && f.len() <= FILES_MAX && f.windows(2).all(|w| w[0] < w[1])
}

/// A body, opened: exactly the fields its `op` has. Anything more, less or else is `None`.
pub fn parse_op(plain: &[u8]) -> Option<Op> {
    // serde would also read the fields out of a list, by their order
    if plain.len() > BODY_MAX || plain.first() != Some(&b'{') {
        return None;
    }
    let b: Body = serde_json::from_slice(plain).ok()?;
    if b.v != 1 {
        return None;
    }
    match (b.op.as_str(), b.h, b.n, b.len, b.f, b.rid) {
        ("ask", Some(h), Some(name), len, files, None) => {
            let ok = name_ok(&name)
                && len.is_none_or(|l| (1..=LEN_MAX).contains(&l))
                && files.as_deref().is_none_or(files_ok);
            ok.then_some(Op::Ask(Want {
                hash: Id20::new(unhex(&h)?),
                name,
                len,
                files,
            }))
        }
        ("drop", None, None, None, None, Some(rid)) => Some(Op::Drop(unhex(&rid)?)),
        ("look", None, None, None, None, None) => Some(Op::Look),
        _ => None,
    }
}

// ---- the book ----

/// Why a line in line does not run.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wait2 {
    /// `RUNNING` others do.
    Turn,
    /// Nothing may run here now: whatever the reason, the asker hears this one word.
    Held,
}

/// How a request ended without what it asked for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Why {
    /// The owner said no.
    Refused,
    Private,
    /// More than the owner lets this device hold.
    Room,
    /// No room in the cache or on the disk, or larger than the owner said yes to.
    Full,
    /// A file number that is not there.
    NoFiles,
    NoDetails,
    /// Nobody answered.
    Expired,
    /// The owner removed it.
    Removed,
    /// The cache made room.
    Cleared,
    /// The pair may not ask any more.
    Off,
}

impl Why {
    pub fn word(self) -> &'static str {
        match self {
            Why::Refused => "refused",
            Why::Private => "private",
            Why::Room => "room",
            Why::Full => "full",
            Why::NoFiles => "nofiles",
            Why::NoDetails => "nodetails",
            Why::Expired => "expired",
            Why::Removed => "removed",
            Why::Cleared => "cleared",
            Why::Off => "off",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    /// Waits for the owner's answer. Nothing was done for it.
    Wait,
    /// Taken, not started.
    Line(Wait2),
    /// Started, no file details yet. `true`: held, like `Wait2::Held`.
    Details(bool),
    Fetching(bool),
    There,
    No(Why),
}

/// What a line has to have undone, once it ended.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Todo {
    files: Vec<u32>,
    remove: bool,
}

/// One request.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Line {
    pub rid: Rid,
    pub pid: String,
    pub hash: Id20,
    /// What the asker called it, and what the torrent calls itself.
    pub said: String,
    pub real: Option<String>,
    pub len: Option<u64>,
    pub files: Option<Vec<u32>>,
    pub state: State,
    /// When it was asked, in seconds.
    pub at: u64,
    pub done: u64,
    /// The size of what was asked for, once known.
    pub total: Option<u64>,
    /// The owner said yes to this one, seeing `said` and `len`.
    pub answered: bool,
    /// The files that were `stream` before this request made them warm.
    pub warmed: Vec<u32>,
    /// The torrent is here only because it was asked for.
    pub brought: bool,
    /// Bytes of it that the owner already had. 0 for one that was `brought`.
    had: u64,
    /// The owner took it over: nothing of it is asked for any more.
    pub taken: bool,
    /// Not in the pair's book any more, only here for its mark or its `Todo`.
    gone: bool,
    /// Bytes that an ended request left in the cache.
    stays: u64,
    todo: Option<Todo>,
    /// Seconds it ran without file details.
    ran: u64,
}

impl Line {
    /// Started and not ended.
    fn live(&self) -> bool {
        matches!(
            self.state,
            State::Details(_) | State::Fetching(_) | State::There
        )
    }
    fn running(&self) -> bool {
        !self.taken && matches!(self.state, State::Details(_) | State::Fetching(_))
    }
    /// Not ended, as `OPEN` counts.
    fn open(&self) -> bool {
        !matches!(self.state, State::There | State::No(_))
    }
    /// Something of it is in the cache, or may be, and is not the owner's.
    fn marked(&self) -> bool {
        !self.taken && (self.live() || self.brought || self.stays > 0)
    }
    fn forgettable(&self) -> bool {
        self.todo.is_none() && !self.marked()
    }
    /// The bytes that count as asked for, at their full size.
    fn full_size(&self) -> u64 {
        match self.live() {
            _ if self.taken => 0,
            true => self.total.unwrap_or(0).saturating_sub(self.had),
            false => self.stays,
        }
    }
    /// Those that are there now.
    fn there(&self) -> u64 {
        match self.live() {
            _ if self.taken => 0,
            true => self.done.saturating_sub(self.had),
            false => self.stays,
        }
    }
    fn wants_file(&self, i: u32) -> bool {
        self.files.as_ref().is_none_or(|f| f.contains(&i))
    }
    fn undo(&self) -> Option<Undo> {
        self.todo.as_ref().map(|t| Undo {
            rid: self.rid,
            hash: self.hash,
            files: t.files.clone(),
            remove: t.remove,
        })
    }
}

/// What the runner has to undo for a request that ended. Only what the request itself did is ever in it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Undo {
    pub rid: Rid,
    pub hash: Id20,
    /// These go back from `warm` to `stream`; one that is not `warm` now was changed since and stays.
    pub files: Vec<u32>,
    /// The torrent goes, with its data and its place in the index: it was not here before anybody asked.
    pub remove: bool,
}

/// What this bridge knows of a torrent somebody asks for.
#[derive(Clone, Debug, Default)]
pub struct Known {
    pub private: bool,
    /// Every file asked for is whole here.
    pub whole: bool,
    pub name: Option<String>,
    /// The size of what is asked for.
    pub total: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Busy {
    /// Too many of its requests, or of everybody's, have not ended.
    Open,
    /// Too many asks in a minute.
    Burst,
}

impl Busy {
    pub fn word(self) -> &'static str {
        match self {
            Busy::Open => "open",
            Busy::Burst => "burst",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Taken {
    Listed(Rid),
    /// Whole here already.
    There(Rid),
    /// Nothing was listed.
    Busy(Busy),
}

/// A torrent's file details, as this bridge read them itself.
#[derive(Clone, Debug)]
pub struct Details {
    pub name: String,
    pub private: bool,
    /// Per file: its length, and how much of it is here.
    pub files: Vec<(u64, u64)>,
}

/// What the cache and the disk hold when a request may start.
#[derive(Clone, Copy, Debug)]
pub struct Room<'a> {
    /// The pair's `fetch_room`.
    pub own_limit: Option<u64>,
    pub limit: u64,
    /// As the cache's pick sees them, with `asked` from `asked_now`.
    pub items: &'a [CacheItem<'a>],
    /// What the owner's own downloads still have to fetch.
    pub own_coming: u64,
    /// `None`: not known.
    pub disk_free: Option<u64>,
}

/// What the runner does next for one line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Next {
    /// Nothing: no such line, or not in that state.
    Nothing,
    /// It waits for its turn.
    InLine,
    /// First clear these torrents (hashes; they are looked at again right before), then fetch these files.
    Fetch {
        clear: Vec<String>,
        files: Vec<u32>,
    },
    There,
    /// It ended, and this is to be undone, if anything.
    Ended(Option<Undo>),
}

#[derive(Clone, Debug, Default)]
pub struct Wants {
    /// Oldest first.
    lines: Vec<Line>,
    asks: HashMap<String, VecDeque<u64>>,
    ticked: Option<u64>,
}

impl Wants {
    /// One that cannot be read is set aside and reads as empty: nothing is fetched for anybody. `None`: it could
    /// not even be set aside, so nothing may be written over it.
    pub fn load(dir: &Path, now: u64) -> Option<Wants> {
        crate::share::load_file(dir, FILE, now, Wants::parse_file)
    }

    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        crate::pairing::save_private(dir, FILE, &self.file_bytes())
    }

    fn at(&self, rid: &Rid) -> Option<usize> {
        self.lines.iter().position(|l| l.rid == *rid)
    }

    pub fn line(&self, rid: &Rid) -> Option<&Line> {
        self.at(rid).map(|i| &self.lines[i])
    }

    /// Is the torrent here only because it was asked for?
    fn is_brought(&self, hash: &Id20) -> bool {
        self.of(hash).any(|l| l.brought && !l.taken)
    }

    fn of<'a>(&'a self, hash: &Id20) -> impl Iterator<Item = &'a Line> {
        let hash = *hash;
        self.lines.iter().filter(move |l| l.hash == hash)
    }

    fn undoing(&self, hash: &Id20) -> bool {
        self.of(hash).any(|l| l.todo.is_some())
    }

    /// One `ask` of a pair that may ask. `wait`: the owner wants to be asked each time (the pair's `fetch_ask`).
    /// The same request again gives the line it has.
    pub fn ask(&mut self, pid: &str, w: Want, known: &Known, wait: bool, now: u64) -> Taken {
        let asks = self.asks.entry(pid.to_string()).or_default();
        // a clock that was set back must not lock a device out
        asks.retain(|at| *at <= now && now - *at < BURST_S);
        if asks.len() >= BURST {
            return Taken::Busy(Busy::Burst);
        }
        asks.push_back(now);
        let visible = !self.undoing(&w.hash) && !self.hidden_from(Some(pid)).contains(&w.hash);
        let there = known.whole && !known.private && visible;
        let same = self.lines.iter().position(|l| {
            l.pid == pid && l.hash == w.hash && l.files == w.files && l.todo.is_none()
        });
        if let Some(i) = same {
            let l = &self.lines[i];
            if l.open() {
                return Taken::Listed(l.rid);
            }
            if l.state == State::There && there && !l.gone {
                return Taken::There(l.rid);
            }
        }
        let open = |l: &&Line| l.open();
        let mine = |l: &&Line| l.open() && l.pid == pid;
        let full = self.lines.iter().filter(open).count() >= ALL_OPEN
            || self.lines.iter().filter(mine).count() >= OPEN;
        if full && !there && !known.private {
            return Taken::Busy(Busy::Open);
        }
        let Some(rid) = self.new_rid() else {
            return Taken::Busy(Busy::Open); // no random numbers from the system
        };
        if let Some(i) = same {
            // asked again: it takes a new line, and the old one stays only for its mark
            self.lines[i].gone = true;
            self.sweep();
        }
        let brought = there && self.is_brought(&w.hash);
        let total = known.total.filter(|_| there);
        let state = match (known.private, there, wait) {
            (true, ..) => State::No(Why::Private),
            (_, true, _) => State::There,
            (_, _, true) => State::Wait,
            _ => State::Line(Wait2::Turn),
        };
        self.room_in_book(pid);
        self.lines.push(Line {
            rid,
            pid: pid.to_string(),
            hash: w.hash,
            said: w.name,
            real: known.name.as_deref().filter(|_| there).and_then(real_name),
            len: w.len,
            files: w.files,
            state,
            at: now,
            done: total.unwrap_or(0),
            total,
            answered: false,
            warmed: vec![],
            brought,
            had: 0,
            taken: there && !brought, // the owner's own
            gone: false,
            stays: 0,
            todo: None,
            ran: 0,
        });
        match there {
            true => Taken::There(rid),
            false => Taken::Listed(rid),
        }
    }

    fn new_rid(&self) -> Option<Rid> {
        loop {
            let r = random().ok()?;
            if self.at(&r).is_none() {
                return Some(r);
            }
        }
    }

    /// Room for one more line in a pair's book: the oldest that ended goes. There is one, as `OPEN` < `LINES`.
    fn room_in_book(&mut self, pid: &str) {
        let mine = |l: &&mut Line| l.pid == pid && !l.gone;
        while self.lines.iter_mut().filter(mine).count() >= LINES {
            let Some(l) = self.lines.iter_mut().filter(mine).find(|l| !l.open()) else {
                return;
            };
            l.gone = true;
            self.sweep();
        }
    }

    /// Forget lines that are in no book and of which nothing is left here.
    fn sweep(&mut self) {
        self.lines.retain(|l| !l.gone || !l.forgettable());
    }

    /// The owner's answer to a request that waits for it.
    pub fn answer(&mut self, rid: &Rid, allow: bool) -> Next {
        let Some(l) = self.lines.iter_mut().find(|l| l.rid == *rid) else {
            return Next::Nothing;
        };
        match (l.state, allow) {
            (State::Wait, true) => {
                l.answered = true;
                l.state = State::Line(Wait2::Turn);
                Next::InLine
            }
            (State::Wait, false) => {
                l.state = State::No(Why::Refused);
                Next::Ended(None)
            }
            _ => Next::Nothing,
        }
    }

    /// Which lines may start now, oldest first. `held`: nothing may run here.
    pub fn next_to_start(&self, held: bool) -> Vec<Rid> {
        if held {
            return vec![];
        }
        let mut run: HashSet<Id20> = self.running();
        let mut out = vec![];
        for l in self.lines.iter() {
            if !matches!(l.state, State::Line(_)) || self.undoing(&l.hash) {
                continue;
            }
            if run.contains(&l.hash) || run.len() < RUNNING {
                run.insert(l.hash);
                out.push(l.rid);
            }
        }
        out
    }

    fn running(&self) -> HashSet<Id20> {
        let on = self.lines.iter().filter(|l| l.running());
        on.map(|l| l.hash).collect()
    }

    /// The runner is about to add the torrent, or to use the one that is there. `indexed`: it is in the index
    /// already. Saved before anything is added. -> its hash; `None`: it is not its turn
    pub fn start(&mut self, rid: &Rid, indexed: bool) -> Option<Id20> {
        let i = self.at(rid)?;
        let hash = self.lines[i].hash;
        if !matches!(self.lines[i].state, State::Line(_)) || self.undoing(&hash) {
            return None;
        }
        let brought = !indexed || self.is_brought(&hash);
        let l = &mut self.lines[i];
        l.state = State::Details(false);
        l.brought = brought;
        l.ran = 0;
        if brought {
            // what an earlier request of the same left here is this one's now, or it would count twice
            let new = l.clone();
            let old =
                |o: &Line| o.gone && o.pid == new.pid && o.hash == hash && o.files == new.files;
            let warmed: Vec<u32> = self
                .lines
                .iter()
                .filter(|o| old(o))
                .flat_map(|o| o.warmed.clone())
                .collect();
            self.lines[i].warmed = warmed;
            self.lines.retain(|o| !old(o));
        }
        Some(hash)
    }

    /// The file details arrived: may it be fetched, and what goes for it?
    pub fn details(&mut self, rid: &Rid, d: &Details, r: &Room) -> Next {
        let Some(i) = self.at(rid) else {
            return Next::Nothing;
        };
        let l = &self.lines[i];
        if !matches!(l.state, State::Details(_)) {
            return Next::Nothing;
        }
        if d.private {
            return Next::Ended(self.end(i, Why::Private, true));
        }
        let picked: Vec<u32> = match &l.files {
            Some(f) => f.clone(),
            None => (0..d.files.len() as u32).collect(),
        };
        let mut sum = (0u64, 0u64);
        for f in &picked {
            let Some((len, have)) = d.files.get(*f as usize) else {
                return Next::Ended(self.end(i, Why::NoFiles, true));
            };
            sum.0 = sum.0.saturating_add(*len);
            sum.1 = sum.1.saturating_add(*(have.min(len)));
        }
        if picked.is_empty() {
            return Next::Ended(self.end(i, Why::NoFiles, true));
        }
        let (total, have) = sum;
        let had = if l.brought { 0 } else { have };
        let adds = total - had;
        // the owner said yes to a size; with no question there is nothing it could break
        let over = l.answered && l.len.is_some_and(|len| total > len);
        let used = self.used(&l.pid);
        let own_over = r.own_limit.is_some_and(|m| used.saturating_add(adds) > m);
        let id = hex(&l.hash.0);
        // the very same files for another device: fetched and counted once
        let twin = self.has_twin(i);
        let need = Need {
            hash: &id,
            adds: if twin { 0 } else { adds },
            writes: if twin { 0 } else { total - have },
            asked_fixed: self.asked_fixed(),
            own_coming: r.own_coming,
            asked_coming: self.asked_coming(),
            limit: r.limit,
            disk_free: r.disk_free,
        };
        let clear = asked_room(r.items, &need)
            .map(|c| c.into_iter().map(str::to_string).collect::<Vec<_>>());
        self.lines[i].real = real_name(&d.name);
        self.lines[i].total = Some(total);
        let clear = match clear {
            _ if over => return Next::Ended(self.end(i, Why::Full, true)),
            _ if own_over => return Next::Ended(self.end(i, Why::Room, true)),
            None => return Next::Ended(self.end(i, Why::Full, true)),
            Some(c) => c,
        };
        let l = &mut self.lines[i];
        (l.had, l.done) = (had, have);
        if have == total {
            l.state = State::There;
            return Next::There;
        }
        l.state = State::Fetching(false);
        let part = |f: &u32| d.files[*f as usize].1 < d.files[*f as usize].0;
        Next::Fetch {
            clear,
            files: picked.into_iter().filter(part).collect(),
        }
    }

    /// Does another line that is fetching or there want exactly the files of line `i`?
    fn has_twin(&self, i: usize) -> bool {
        let l = &self.lines[i];
        self.of(&l.hash).any(|o| {
            o.rid != l.rid && !o.taken && o.live() && o.total.is_some() && o.files == l.files
        })
    }

    /// The files the runner is about to turn from `stream` to `warm`. Saved before it does.
    pub fn made_warm(&mut self, rid: &Rid, files: Vec<u32>) {
        if let Some(i) = self.at(rid) {
            let w = &mut self.lines[i].warmed;
            w.extend(files);
            w.sort_unstable();
            w.dedup();
        }
    }

    /// All files of a torrent that requests made warm (for `cache::unasked`).
    pub fn warm_files(&self, hash: &Id20) -> Vec<u32> {
        let mut out: Vec<u32> = self
            .of(hash)
            .filter(|l| !l.taken)
            .flat_map(|l| l.warmed.iter().chain(l.todo.iter().flat_map(|t| &t.files)))
            .copied()
            .collect();
        out.sort_unstable();
        out.dedup();
        out
    }

    /// How many bytes of what a line asked for are here now. -> it is whole now
    pub fn progress(&mut self, rid: &Rid, done: u64) -> bool {
        let Some(i) = self.at(rid) else {
            return false;
        };
        let l = &mut self.lines[i];
        let (State::Fetching(_), Some(total)) = (l.state, l.total) else {
            return false;
        };
        l.done = done.min(total);
        if l.done == total {
            l.state = State::There;
        }
        l.done == total
    }

    /// Line `i` ends. `remove`: nothing of it shall stay here. What another request still wants stays for that one,
    /// and what is not removed stays marked.
    fn end(&mut self, i: usize, why: Why, remove: bool) -> Option<Undo> {
        let hash = self.lines[i].hash;
        let others: Vec<usize> = (0..self.lines.len())
            .filter(|j| *j != i && self.lines[*j].hash == hash)
            .filter(|j| self.lines[*j].live() && !self.lines[*j].taken)
            .collect();
        let l = &mut self.lines[i];
        l.stays = match remove {
            true => 0,
            false => l.there(),
        };
        l.state = State::No(why);
        let warmed = std::mem::take(&mut l.warmed);
        if l.taken {
            return None;
        }
        let (mut files, mut heirs) = (vec![], vec![]);
        for f in warmed {
            match others.iter().find(|j| self.lines[**j].wants_file(f)) {
                Some(j) => heirs.push((*j, f)),
                None => files.push(f),
            }
        }
        for (j, f) in heirs {
            if !self.lines[j].warmed.contains(&f) {
                self.lines[j].warmed.push(f);
            }
        }
        let l = &mut self.lines[i];
        let all = remove && l.brought && others.is_empty();
        if remove && !all {
            l.brought = false; // the others carry the mark
        }
        if all {
            files.clear(); // they go with it
        }
        if all || !files.is_empty() {
            l.todo = Some(Todo { files, remove: all });
        }
        l.undo()
    }

    /// The asker takes a request of its own back. Nothing for another pair's line, or for none.
    pub fn drop_own(&mut self, pid: &str, rid: &Rid) -> Option<Undo> {
        let i = self.at(rid)?;
        if self.lines[i].pid != pid || self.lines[i].gone {
            return None;
        }
        self.lines[i].gone = true;
        let undo = self.stop(i, Why::Removed);
        self.sweep();
        undo
    }

    /// End what has not ended; what is whole stays as it is, with its mark.
    fn stop(&mut self, i: usize, why: Why) -> Option<Undo> {
        match self.lines[i].state {
            State::There | State::No(_) => None,
            State::Wait | State::Line(_) => {
                self.lines[i].state = State::No(why);
                None
            }
            State::Details(_) => self.end(i, why, true),
            State::Fetching(_) => self.end(i, why, false),
        }
    }

    /// The owner removes a request. `data`: what it brought goes too; else its files go back to `stream` and what
    /// is there stays in the cache, as asked for.
    pub fn remove(&mut self, rid: &Rid, data: bool) -> Option<Undo> {
        let i = self.at(rid)?;
        match self.lines[i].state {
            State::There => self.end(i, Why::Removed, data),
            State::No(_) if data => self.take_away(i),
            State::Fetching(_) => self.end(i, Why::Removed, data),
            _ => self.stop(i, Why::Removed),
        }
    }

    /// What an ended line left here goes, unless another request has it too.
    fn take_away(&mut self, i: usize) -> Option<Undo> {
        let hash = self.lines[i].hash;
        let alone = !self.of(&hash).any(|l| l.live() && !l.taken);
        let l = &mut self.lines[i];
        if l.brought && !l.taken && alone {
            let files = vec![];
            l.todo = Some(Todo {
                files,
                remove: true,
            });
        }
        l.undo()
    }

    /// The cache cleared a torrent, or its data was deleted. A torrent that was brought here leaves the index too.
    pub fn cleared(&mut self, hash: &Id20) -> Vec<Undo> {
        let all: Vec<usize> = (0..self.lines.len())
            .filter(|i| self.lines[*i].hash == *hash)
            .collect();
        for i in &all {
            if self.lines[*i].live() {
                self.end(*i, Why::Cleared, true);
            }
            self.lines[*i].stays = 0;
        }
        let removed = |l: &Line| l.todo.as_ref().is_some_and(|t| t.remove);
        if !all.iter().any(|i| removed(&self.lines[*i])) {
            if let Some(i) = all.iter().find(|i| self.lines[**i].brought) {
                self.take_away(*i);
            }
        }
        self.sweep();
        self.pending_of(|l| l.hash == *hash)
    }

    /// The owner kept it, added it to the library or played it: it is the owner's from now on.
    pub fn taken_over(&mut self, hash: &Id20) {
        for l in self.lines.iter_mut().filter(|l| l.hash == *hash) {
            l.taken |= matches!(l.state, State::Fetching(_) | State::There);
            (l.brought, l.stays, l.todo) = (false, 0, None);
            l.warmed.clear();
        }
        self.sweep();
    }

    /// The pair may not ask any more. `removed`: there is no such pair any more either. Nothing of it waits or runs
    /// from now on; what is whole stays in the cache, with its mark.
    pub fn forget_pair(&mut self, pid: &str, removed: bool) -> Vec<Undo> {
        self.asks.remove(pid);
        for i in 0..self.lines.len() {
            if self.lines[i].pid == pid {
                self.stop(i, Why::Off);
                self.lines[i].gone |= removed;
            }
        }
        self.sweep();
        self.pending_of(|l| l.pid == pid)
    }

    /// At a start: a crash may lie between the change to a pair and the change to this book. `may`: the pairs that
    /// may ask (`Nearby::fetching`), `all`: every pair there is.
    pub fn settle(&mut self, may: &[String], all: &[String]) {
        let pids: HashSet<String> = self.lines.iter().map(|l| l.pid.clone()).collect();
        for pid in pids.iter().filter(|p| !may.contains(p)) {
            self.forget_pair(pid, !all.contains(pid));
        }
    }

    /// Time passes: held or not, questions nobody answered, torrents without file details, and marks beyond `KEPT`.
    /// -> all that is to be undone now
    pub fn tick(&mut self, now: u64, held: bool) -> Vec<Undo> {
        let past = now.saturating_sub(self.ticked.replace(now).unwrap_or(now));
        let past = past.min(TICK_MAX_S);
        let mut late = vec![];
        for (i, l) in self.lines.iter_mut().enumerate() {
            match &mut l.state {
                State::Wait => {
                    l.at = l.at.min(now); // asked while the clock was ahead
                    if now - l.at >= ANSWER_WITHIN_S {
                        l.state = State::No(Why::Expired);
                    }
                }
                State::Line(w) => *w = if held { Wait2::Held } else { Wait2::Turn },
                State::Fetching(h) => *h = held,
                State::Details(h) => {
                    *h = held;
                    if !held {
                        l.ran += past;
                    }
                    if l.ran >= DETAILS_WITHIN_S {
                        late.push(i);
                    }
                }
                State::There | State::No(_) => {}
            }
        }
        for i in late {
            self.end(i, Why::NoDetails, true);
        }
        self.trim();
        self.pending()
    }

    fn trim(&mut self) {
        let mut n: HashMap<&str, usize> = HashMap::new();
        let mut over = vec![];
        for (i, l) in self.lines.iter().enumerate().rev() {
            if l.gone && l.todo.is_none() {
                let n = n.entry(&l.pid).or_default();
                *n += 1;
                if *n > KEPT {
                    over.push(i);
                }
            }
        }
        for i in over {
            if self.lines[i].live() {
                self.end(i, Why::Cleared, true);
            } else if self.take_away(i).is_none() {
                (self.lines[i].brought, self.lines[i].stays) = (false, 0);
            }
        }
        self.sweep();
    }

    fn pending_of(&self, which: impl Fn(&Line) -> bool) -> Vec<Undo> {
        let l = self.lines.iter().filter(|l| which(l));
        l.filter_map(Line::undo).collect()
    }

    /// Everything that is still to be undone.
    pub fn pending(&self) -> Vec<Undo> {
        self.pending_of(|_| true)
    }

    /// An `Undo` was carried out.
    pub fn undone(&mut self, rid: &Rid) {
        let Some(i) = self.at(rid) else {
            return;
        };
        let hash = self.lines[i].hash;
        if self.lines[i].todo.take().is_some_and(|t| t.remove) {
            for l in self.lines.iter_mut().filter(|l| l.hash == hash) {
                (l.brought, l.stays) = (false, 0);
            }
        }
        self.sweep();
    }

    /// The bytes that count against a pair's own limit.
    pub fn used(&self, pid: &str) -> u64 {
        let mine = self.lines.iter().filter(|l| l.pid == pid);
        mine.fold(0, |s, l| s.saturating_add(l.full_size()))
    }

    /// Per torrent, one line for each choice of files: what two devices asked for alike is there once. In a
    /// torrent of the owner's, what an ended request left counts beside a newer one, which took it for `had`.
    fn by_torrent(&self) -> BTreeMap<[u8; 20], Vec<&Line>> {
        let mut out: BTreeMap<[u8; 20], Vec<&Line>> = BTreeMap::new();
        for l in self.lines.iter().filter(|l| l.marked()) {
            let v = out.entry(l.hash.0).or_default();
            let alike =
                |o: &&mut &Line| o.files == l.files && (l.brought || (l.live() && o.live()));
            match v.iter_mut().find(alike) {
                Some(o) if o.full_size() < l.full_size() => *o = l,
                Some(_) => {}
                None => v.push(l),
            }
        }
        out
    }

    /// The asked bytes that cannot be cleared now (`Need::asked_fixed`).
    pub fn asked_fixed(&self) -> u64 {
        let run = self.running();
        let fixed = |v: &[&Line]| run.contains(&v[0].hash) || !self.is_brought(&v[0].hash);
        let by = self.by_torrent();
        let on = by.values().filter(|v| fixed(v)).flatten();
        on.fold(0, |s, l| s.saturating_add(l.full_size()))
    }

    /// What asked downloads still have to fetch.
    pub fn asked_coming(&self) -> u64 {
        let by = self.by_torrent();
        let on = by.values().flatten().filter(|l| l.running());
        on.fold(0, |s, l| {
            s.saturating_add(l.total.unwrap_or(0).saturating_sub(l.done))
        })
    }

    /// What `CacheItem::asked` says of each torrent; one that is missing here is the owner's.
    pub fn asked_now(&self) -> HashMap<Id20, Asked> {
        let mut out = HashMap::new();
        for l in self.lines.iter().filter(|l| l.marked()) {
            let new = match (self.is_brought(&l.hash), l.running()) {
                (true, true) => Asked::Running { at: l.at },
                (true, false) => Asked::Done,
                (false, _) => Asked::Part(0),
            };
            let a = out.entry(l.hash).or_insert(new);
            // the oldest request for it that still runs decides
            match (*a, new) {
                (Asked::Running { at }, Asked::Running { at: n }) => {
                    *a = Asked::Running { at: at.min(n) }
                }
                (Asked::Done, _) => *a = new,
                _ => {}
            }
        }
        for v in self.by_torrent().values() {
            if let Some(Asked::Part(b)) = out.get_mut(&v[0].hash) {
                *b = v.iter().fold(0, |s, l| s.saturating_add(l.there()));
            }
        }
        out
    }

    /// The torrents a list leaves out. `pid`: the pair that reads it; `None`: anybody else, a link's guest too.
    pub fn hidden_from(&self, pid: Option<&str>) -> HashSet<Id20> {
        let on = |l: &&Line| l.brought && !l.taken;
        let mut out: HashSet<Id20> = self.lines.iter().filter(on).map(|l| l.hash).collect();
        for l in self.lines.iter().filter(on) {
            if Some(l.pid.as_str()) == pid {
                out.remove(&l.hash);
            }
        }
        out
    }

    /// A pair's own book, as it is sealed for it. Nothing in it is about another pair, the owner's things, or why
    /// nothing runs here.
    pub fn book(&self, pid: &str, ask: bool, own_limit: Option<u64>) -> Value {
        let mine = self.lines.iter().filter(|l| l.pid == pid && !l.gone);
        let wants: Vec<Value> = mine
            .map(|l| {
                let (state, why) = words(l.state);
                json!({ "rid": hex(&l.rid), "h": hex(&l.hash.0), "n": shown(l), "at": l.at,
                        "state": state, "why": why, "done": l.done, "total": l.total })
            })
            .collect();
        let room =
            own_limit.map(|of| json!({ "of": of, "left": of.saturating_sub(self.used(pid)) }));
        json!({ "v": 1, "ask": ask, "room": room, "wants": wants })
    }

    /// Everything asked of this bridge, for its owner. `names`: a pair's name, if there is such a pair.
    pub fn owners_view(&self, names: &dyn Fn(&str) -> Option<String>) -> Value {
        let on = |l: &&Line| !l.gone || l.marked();
        let lines = self.lines.iter().filter(on);
        let wants: Vec<Value> = lines
            .map(|l| {
                let (state, why) = words(l.state);
                json!({ "rid": hex(&l.rid), "pid": l.pid, "who": names(&l.pid), "h": hex(&l.hash.0),
                        "said": l.said, "real": l.real, "len": l.len, "at": l.at, "state": state,
                        "why": why, "done": l.done, "total": l.total, "taken": l.taken,
                        "here": l.marked() })
            })
            .collect();
        let wait = self.lines.iter().filter(|l| l.state == State::Wait);
        json!({ "wait": wait.count(), "wants": wants })
    }

    // ---- <data>/wants.json ----

    pub fn file_bytes(&self) -> Vec<u8> {
        let lines: Vec<Stored> = self.lines.iter().map(Stored::of).collect();
        let v = json!({ "v": VERSION, "lines": lines });
        serde_json::to_vec(&v).unwrap_or_default()
    }

    /// Read back a file this module wrote; every line is checked again.
    pub fn parse_file(b: &[u8]) -> Result<Wants, String> {
        #[derive(Deserialize)]
        struct File {
            v: u64,
            lines: Vec<Stored>,
        }
        let f: File = serde_json::from_slice(b).map_err(|_| "not a book of requests")?;
        if f.v != VERSION {
            return Err("written by another version".into());
        }
        let lines: Option<Vec<Line>> = f.lines.into_iter().map(Stored::line).collect();
        let lines = lines.ok_or("bad line")?;
        let mut rids = HashSet::new();
        if !lines.iter().all(|l| rids.insert(l.rid)) {
            return Err("one line twice".into());
        }
        Ok(Wants {
            lines,
            ..Wants::default()
        })
    }
}

fn real_name(n: &str) -> Option<String> {
    Some(clean_text(n, NAME_MAX)).filter(|n| !n.is_empty())
}

fn shown(l: &Line) -> &str {
    l.real.as_deref().unwrap_or(&l.said)
}

/// A state and its reason in the words of the wire.
fn words(s: State) -> (&'static str, Option<&'static str>) {
    let held = |h: bool| h.then_some("held");
    match s {
        State::Wait => ("wait", None),
        State::Line(Wait2::Turn) => ("line", Some("turn")),
        State::Line(Wait2::Held) => ("line", Some("held")),
        State::Details(h) => ("details", held(h)),
        State::Fetching(h) => ("fetching", held(h)),
        State::There => ("there", None),
        State::No(w) => ("no", Some(w.word())),
    }
}

/// A line as the file has it. Whether it was held is not kept: the next tick says.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Stored {
    rid: String,
    pid: String,
    h: String,
    said: String,
    real: Option<String>,
    len: Option<u64>,
    files: Option<Vec<u32>>,
    state: String,
    why: Option<Why>,
    at: u64,
    done: u64,
    total: Option<u64>,
    answered: bool,
    warmed: Vec<u32>,
    brought: bool,
    had: u64,
    taken: bool,
    gone: bool,
    stays: u64,
    todo: Option<Todo>,
    ran: u64,
}

impl Stored {
    fn of(l: &Line) -> Stored {
        let why = match l.state {
            State::No(w) => Some(w),
            _ => None,
        };
        Stored {
            rid: hex(&l.rid),
            pid: l.pid.clone(),
            h: hex(&l.hash.0),
            said: l.said.clone(),
            real: l.real.clone(),
            len: l.len,
            files: l.files.clone(),
            state: words(l.state).0.to_string(),
            why,
            at: l.at,
            done: l.done,
            total: l.total,
            answered: l.answered,
            warmed: l.warmed.clone(),
            brought: l.brought,
            had: l.had,
            taken: l.taken,
            gone: l.gone,
            stays: l.stays,
            todo: l.todo.clone(),
            ran: l.ran,
        }
    }

    fn line(self) -> Option<Line> {
        let state = match (self.state.as_str(), self.why) {
            ("wait", None) => State::Wait,
            ("line", None) => State::Line(Wait2::Turn),
            ("details", None) => State::Details(false),
            ("fetching", None) if self.total.is_some() => State::Fetching(false),
            ("there", None) => State::There,
            ("no", Some(w)) => State::No(w),
            _ => return None,
        };
        let ok = crate::nearby::pid_ok(&self.pid)
            && name_ok(&self.said)
            && self.real.as_deref().is_none_or(name_ok)
            && self.files.as_deref().is_none_or(files_ok);
        ok.then_some(Line {
            rid: unhex(&self.rid)?,
            pid: self.pid,
            hash: Id20::new(unhex(&self.h)?),
            said: self.said,
            real: self.real,
            len: self.len,
            files: self.files,
            state,
            at: self.at,
            done: self.done,
            total: self.total,
            answered: self.answered,
            warmed: self.warmed,
            brought: self.brought,
            had: self.had,
            taken: self.taken,
            gone: self.gone,
            stays: self.stays,
            todo: self.todo,
            ran: self.ran,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "p000000a";
    const B: &str = "p000000b";
    const GB: u64 = 1_000_000_000;

    fn id(n: u32) -> Id20 {
        let mut b = [7; 20];
        b[..4].copy_from_slice(&n.to_be_bytes());
        Id20::new(b)
    }

    fn want(n: u32) -> Want {
        Want {
            hash: id(n),
            name: format!("Film {n}"),
            len: None,
            files: None,
        }
    }

    fn room(limit: u64) -> Room<'static> {
        Room {
            own_limit: None,
            limit,
            items: &[],
            own_coming: 0,
            disk_free: None,
        }
    }

    fn files(f: &[(u64, u64)]) -> Details {
        Details {
            name: "Real name".into(),
            private: false,
            files: f.to_vec(),
        }
    }

    fn listed(t: Taken) -> Rid {
        match t {
            Taken::Listed(r) => r,
            t => panic!("{t:?}"),
        }
    }

    /// Asked with no question, a day apart from everything else.
    fn ask(w: &mut Wants, pid: &str, n: u32) -> Rid {
        let now = 1_000_000 + 86_400 * w.lines.len() as u64;
        listed(w.ask(pid, want(n), &Known::default(), false, now))
    }

    /// Asked, started as a torrent that was not here, and its details known: one file of `len` bytes.
    fn fetching(w: &mut Wants, pid: &str, n: u32, len: u64) -> Rid {
        let r = ask(w, pid, n);
        assert_eq!(w.start(&r, false), Some(id(n)));
        let next = w.details(&r, &files(&[(len, 0)]), &room(u64::MAX));
        assert_eq!(
            next,
            Next::Fetch {
                clear: vec![],
                files: vec![0]
            }
        );
        w.made_warm(&r, vec![0]);
        r
    }

    fn there(w: &mut Wants, pid: &str, n: u32, len: u64) -> Rid {
        let r = fetching(w, pid, n, len);
        assert!(w.progress(&r, len));
        r
    }

    fn state(w: &Wants, r: &Rid) -> State {
        w.line(r).unwrap().state
    }

    fn undo(w: &Wants, r: &Rid, files: &[u32], remove: bool) -> Undo {
        Undo {
            rid: *r,
            hash: w.line(r).unwrap().hash,
            files: files.to_vec(),
            remove,
        }
    }

    /// The book as a restart reads it.
    fn again(w: &Wants) -> Wants {
        let back = Wants::parse_file(&w.file_bytes()).unwrap();
        assert_eq!(back.lines, w.lines);
        back
    }

    // ---- the wire ----

    const H: &str = "08ada5a7a6183aae1e09d831df6748d566095a10";

    #[test]
    fn parse_op_takes_the_three() {
        let p = |s: &str| parse_op(s.as_bytes());
        let full = format!(r#"{{"v":1,"op":"ask","h":"{H}","n":"Sintel","len":5,"f":[0,3]}}"#);
        assert_eq!(
            p(&full),
            Some(Op::Ask(Want {
                hash: Id20::new(unhex(H).unwrap()),
                name: "Sintel".into(),
                len: Some(5),
                files: Some(vec![0, 3]),
            }))
        );
        let Some(Op::Ask(w)) = p(&format!(r#"{{"v":1,"op":"ask","h":"{H}","n":"S"}}"#)) else {
            panic!()
        };
        assert_eq!((w.len, w.files), (None, None));
        assert_eq!(
            p(r#"{"v":1,"op":"drop","rid":"0102030405060708"}"#),
            Some(Op::Drop([1, 2, 3, 4, 5, 6, 7, 8]))
        );
        assert_eq!(p(r#"{"v":1,"op":"look"}"#), Some(Op::Look));
    }

    #[test]
    fn parse_op_refuses_every_other_field() {
        for more in [
            r#""tr":"udp://t.example:1""#,
            r#""ws":["https://x.example"]"#,
            r#""path":"C:/x""#,
            r#""mode":"keep""#,
            r#""magnet":"magnet:?xt=urn:btih:0""#,
            r#""rid":"0102030405060708""#,
            r#""x":null"#,
            r#""rid":null"#,
            r#""n":"twice""#,
            r#""op":"ask""#,
        ] {
            let b = format!(r#"{{"v":1,"op":"ask","h":"{H}","n":"S",{more}}}"#);
            assert_eq!(parse_op(b.as_bytes()), None, "{more}");
        }
        for b in [
            r#"{"v":1,"op":"look","h":"x"}"#,
            r#"{"v":1,"op":"look","len":1}"#,
            r#"{"v":1,"op":"drop"}"#,
            r#"{"v":1,"op":"drop","rid":"0102030405060708","n":"x"}"#,
            r#"{"v":1,"op":"drop","rid":"010203040506070"}"#,
            r#"{"v":1,"op":"keep"}"#,
            r#"{"v":2,"op":"look"}"#,
            r#"{"v":1.0,"op":"look"}"#,
            r#"{"v":"1","op":"look"}"#,
            r#"{"op":"look"}"#,
            r#"[1,"look"]"#,
            r#"{"v":1,"op":"look"} {}"#,
            "",
            "look",
        ] {
            assert_eq!(parse_op(b.as_bytes()), None, "{b}");
        }
    }

    #[test]
    fn parse_op_refuses_values_out_of_bounds() {
        let ask = |h: &str, n: &str, more: &str| {
            let n = serde_json::to_string(n).unwrap();
            parse_op(format!(r#"{{"v":1,"op":"ask","h":"{h}","n":{n}{more}}}"#).as_bytes())
        };
        assert!(ask(H, &"é".repeat(120), "").is_some());
        for n in [
            &"x".repeat(121) as &str,
            "",
            " x",
            "a\nb",
            "a\u{0}b",
            "a\u{202e}b",
            "a\u{200b}b",
        ] {
            assert_eq!(ask(H, n, ""), None, "{n:?}");
        }
        for h in [&H[1..], &format!("{H}0"), &H.to_uppercase(), ""] {
            assert_eq!(ask(h, "S", ""), None, "{h}");
        }
        let many = |n: u32| format!(",\"f\":{:?}", (0..n).collect::<Vec<_>>());
        assert!(ask(H, "S", &many(64)).is_some());
        for f in [
            &many(65) as &str,
            r#","f":[]"#,
            r#","f":[1,1]"#,
            r#","f":[2,1]"#,
            r#","f":[-1]"#,
            r#","f":[4294967296]"#,
            r#","f":["1"]"#,
            r#","f":null"#,
            r#","len":0"#,
            r#","len":-1"#,
            r#","len":null"#,
            r#","len":1125899906842625"#,
        ] {
            assert_eq!(ask(H, "S", f), None, "{f}");
        }
        let long = format!(r#"{{"v":1,"op":"look"{}}}"#, " ".repeat(BODY_MAX));
        assert_eq!(parse_op(long.as_bytes()), None);
        let fits = format!(r#"{{"v":1,"op":"look"{}}}"#, " ".repeat(BODY_MAX - 19));
        assert_eq!(fits.len(), BODY_MAX);
        assert_eq!(parse_op(fits.as_bytes()), Some(Op::Look));
    }

    fn sent() -> ([u8; 32], Request, Vec<u8>) {
        let s = [9; 32];
        let pid = Pid::parse(A).unwrap();
        let (r, body) = seal_request(&s, pid, [1; 8], 5, br#"{"v":1,"op":"look"}"#).unwrap();
        (s, r, body)
    }

    fn query(r: &Request, m: &str) -> String {
        format!(
            "e={}&c={}&n={}&m={m}",
            hex(&r.epoch),
            r.counter,
            hex(&r.nonce)
        )
    }

    #[test]
    fn a_request_is_read_as_it_was_sent() {
        let (s, r, body) = sent();
        let m = hex(&r.tag(&s));
        let (got, tag) = Request::parse(A, Some(&query(&r, &m)), &body).unwrap();
        assert_eq!((got, &tag), (r, &m));
        assert!(got.tag_ok(&s, &unhex::<32>(&tag).unwrap()));
        let plain = got.open_body(&s, &body).unwrap();
        assert_eq!(parse_op(&plain), Some(Op::Look));
    }

    #[test]
    fn a_request_out_of_its_form_is_refused() {
        let (_, r, body) = sent();
        let q = query(&r, "00");
        let parse = |pid: &str, q: &str, b: &[u8]| Request::parse(pid, Some(q), b).is_some();
        assert!(parse(A, &q, &body));
        assert!(!parse("p00", &q, &body));
        assert!(Request::parse(A, None, &body).is_none());
        for (a, b) in [
            ("c=5", "c=05"),
            ("c=5", "c=+5"),
            ("c=5", "c="),
            ("e=01", "e=0"),
            ("&m=00", ""),
            ("&m=00", "&m=00&m=00"),
            ("&m=00", "&m=00&x=1"),
        ] {
            assert!(!parse(A, &q.replacen(a, b, 1), &body), "{a} -> {b}");
        }
        assert!(!parse(A, &q, &[0; SEAL_EXTRA]));
        assert!(parse(A, &q, &[0; SEAL_EXTRA + 1]));
        assert!(parse(A, &q, &[0; SEAL_EXTRA + BODY_MAX]));
        assert!(!parse(A, &q, &[0; SEAL_EXTRA + BODY_MAX + 1]));
        let pid = Pid::parse(A).unwrap();
        assert!(seal_request(&[9; 32], pid, [1; 8], 5, &[b' '; BODY_MAX + 1]).is_none());
    }

    #[test]
    fn the_mac_covers_the_body() {
        let (s, r, mut body) = sent();
        let m = hex(&r.tag(&s));
        for i in [0, 12, body.len() - 1] {
            body[i] ^= 1;
            let (got, _) = Request::parse(A, Some(&query(&r, &m)), &body).unwrap();
            assert!(!got.tag_ok(&s, &unhex::<32>(&m).unwrap()), "byte {i}");
            assert!(got.open_body(&s, &body).is_none());
            body[i] ^= 1;
        }
        let other = Request { counter: 6, ..r };
        assert!(!other.tag_ok(&s, &r.tag(&s)));
        assert!(
            other.open_body(&s, &body).is_none(),
            "sealed to its request"
        );
    }

    #[test]
    fn a_request_opens_only_its_own_answer() {
        let (s, r, body) = sent();
        let v = json!({ "v": 1 });
        let a = r.seal_answer(&s, 200, &v).unwrap();
        assert_eq!(r.open_answer(&s, 200, &a), serde_json::to_vec(&v).ok());
        assert_eq!(r.open_answer(&s, 409, &a), None, "another status");
        assert_eq!(r.open_answer(&[8; 32], 200, &a), None, "another pair");
        for other in [
            Request { counter: 6, ..r },
            Request {
                nonce: [0; 12],
                ..r
            },
            Request {
                body_sha: [0; 32],
                ..r
            },
        ] {
            assert_eq!(other.open_answer(&s, 200, &a), None);
        }
        assert_eq!(r.open_answer(&s, 200, &body), None, "a body is no answer");
        assert_eq!(r.open_body(&s, &a), None, "nor an answer a body");
        let long = vec![0; ANSWER_MAX + SEAL_EXTRA + 1];
        assert_eq!(r.open_answer(&s, 200, &long), None);
    }

    #[test]
    fn the_message_has_one_spelling() {
        let r = Request {
            pid: Pid::parse(A).unwrap(),
            epoch: [1; 8],
            counter: 5,
            nonce: [2; 12],
            body_sha: sha256(b"abc"),
        };
        assert_eq!(
            String::from_utf8(r.msg()).unwrap(),
            "want\np000000a\n0101010101010101\n5\n020202020202020202020202\n\
             ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert!(r.msg().starts_with(&r.aad()));
    }

    // ---- asking ----

    #[test]
    fn allowed_once_it_starts_without_a_question() {
        let mut w = Wants::default();
        let r = listed(w.ask(A, want(1), &Known::default(), false, 5));
        assert_eq!(state(&w, &r), State::Line(Wait2::Turn));
        assert_eq!(w.next_to_start(false), [r]);
        assert_eq!(w.start(&r, false), Some(id(1)));
        assert_eq!(state(&w, &r), State::Details(false));
        assert_eq!(w.start(&r, false), None, "once");
        assert_eq!(w.start(&[0; 8], false), None);
    }

    #[test]
    fn with_ask_each_time_it_waits_and_starts_nothing() {
        let mut w = Wants::default();
        let r = listed(w.ask(A, want(1), &Known::default(), true, 5));
        let no = listed(w.ask(A, want(2), &Known::default(), true, 5));
        assert_eq!(state(&w, &r), State::Wait);
        assert!(w.next_to_start(false).is_empty());
        assert_eq!(w.start(&r, false), None);
        let d = files(&[(1, 0)]);
        assert_eq!(w.details(&r, &d, &room(9)), Next::Nothing);
        assert!(w.asked_now().is_empty() && w.pending().is_empty());
        assert_eq!(w.answer(&no, false), Next::Ended(None));
        assert_eq!(state(&w, &no), State::No(Why::Refused));
        assert_eq!(w.answer(&no, true), Next::Nothing, "a no stays a no");
        assert_eq!(w.answer(&r, true), Next::InLine);
        assert_eq!(w.answer(&r, false), Next::Nothing, "answered once");
        assert_eq!(w.next_to_start(false), [r]);
        assert_eq!(w.answer(&[0; 8], true), Next::Nothing);
    }

    #[test]
    fn no_limit_by_default() {
        let mut w = Wants::default();
        let mut all = vec![];
        for n in 0..200 {
            let mut one = want(n);
            one.len = Some(50 * GB);
            let now = u64::from(n) * 400; // over a day
            let r = listed(w.ask(A, one, &Known::default(), false, now));
            w.start(&r, false).unwrap();
            let d = files(&[(50 * GB, 0)]);
            assert!(matches!(
                w.details(&r, &d, &room(u64::MAX)),
                Next::Fetch { .. }
            ));
            assert!(w.progress(&r, 50 * GB));
            all.push(r);
        }
        assert_eq!(w.used(A), 200 * 50 * GB);
        assert!(all.iter().all(|r| state(&w, r) == State::There));
        let book = w.book(A, false, None);
        assert_eq!(book["wants"].as_array().unwrap().len(), LINES);
        assert_eq!(w.asked_now().len(), 200, "also those the book left out");
    }

    #[test]
    fn the_65th_open_line_is_busy_and_says_open() {
        let mut w = Wants::default();
        let r: Vec<Rid> = (0..64).map(|n| ask(&mut w, A, n)).collect();
        let more =
            |w: &mut Wants, pid, n| w.ask(pid, want(n), &Known::default(), false, 9e9 as u64);
        assert_eq!(more(&mut w, A, 64), Taken::Busy(Busy::Open));
        assert_eq!(w.lines.len(), 64, "nothing was listed");
        assert_eq!(more(&mut w, A, 3), Taken::Listed(r[3]), "asked already");
        listed(more(&mut w, B, 64));
        w.drop_own(A, &r[0]);
        listed(more(&mut w, A, 64));
    }

    #[test]
    fn the_257th_of_all_is_busy() {
        let mut w = Wants::default();
        for p in 0..4 {
            for n in 0..64 {
                ask(&mut w, &format!("p000000{p}"), n);
            }
        }
        let t = w.ask(A, want(1), &Known::default(), false, 9_000_000_000);
        assert_eq!(t, Taken::Busy(Busy::Open));
    }

    #[test]
    fn the_31st_ask_in_a_minute_is_busy_and_says_burst() {
        let mut w = Wants::default();
        let mut go = |pid, now| w.ask(pid, want(1), &Known::default(), false, now);
        for _ in 0..30 {
            listed(go(A, 100));
        }
        assert_eq!(go(A, 159), Taken::Busy(Busy::Burst));
        listed(go(B, 159));
        listed(go(A, 160));
        for _ in 0..29 {
            listed(go(A, 160));
        }
        assert_eq!(go(A, 160), Taken::Busy(Busy::Burst));
        listed(go(A, 50)); // the clock was set back
    }

    #[test]
    fn the_17th_waits_its_turn() {
        let mut w = Wants::default();
        let r: Vec<Rid> = (0..18).map(|n| ask(&mut w, A, n)).collect();
        assert_eq!(w.next_to_start(false), r[..16], "the oldest first");
        for x in &r[..16] {
            w.start(x, false).unwrap();
        }
        assert!(w.next_to_start(false).is_empty());
        let same = ask(&mut w, B, 3);
        assert_eq!(
            w.next_to_start(false),
            [same],
            "a torrent that runs already"
        );
        let d = files(&[(1, 0)]);
        w.details(&r[0], &d, &room(u64::MAX));
        assert!(w.next_to_start(false).iter().all(|x| *x == same));
        w.progress(&r[0], 1);
        assert_eq!(w.next_to_start(false), [r[16], same]);
    }

    #[test]
    fn line_129_pushes_out_the_oldest_finished_one_never_an_open_one() {
        let mut w = Wants::default();
        let open = ask(&mut w, A, 0);
        let first = there(&mut w, A, 1, 5);
        for n in 2..LINES as u32 {
            there(&mut w, A, n, 5);
        }
        let has = |w: &Wants, r: &Rid| {
            let b = w.book(A, false, None);
            let mut l = b["wants"].as_array().unwrap().iter();
            l.any(|l| l["rid"] == json!(hex(r)))
        };
        assert!(has(&w, &first));
        ask(&mut w, A, 999);
        assert!(!has(&w, &first) && has(&w, &open));
        let len = w.book(A, false, None)["wants"].as_array().unwrap().len();
        assert_eq!(len, LINES);
        // it is still here, still asked for, and still nobody else's to see
        assert_eq!(w.asked_now()[&id(1)], Asked::Done);
        assert!(w.hidden_from(Some(B)).contains(&id(1)));
        assert!(!w.hidden_from(Some(A)).contains(&id(1)));
        again(&w);
    }

    #[test]
    fn whole_and_visible_is_there() {
        let mut w = Wants::default();
        let known = Known {
            whole: true,
            name: Some("Real".into()),
            total: Some(7),
            ..Known::default()
        };
        let Taken::There(r) = w.ask(A, want(1), &known, true, 5) else {
            panic!()
        };
        let l = w.line(&r).unwrap();
        assert_eq!((l.state, l.done, l.total), (State::There, 7, Some(7)));
        assert_eq!(w.used(A), 0, "the owner's: nothing is counted");
        assert!(w.asked_now().is_empty() && w.hidden_from(None).is_empty());
        assert_eq!(w.ask(A, want(1), &known, true, 6), Taken::There(r));
        // gone since: the same request is a new one
        let n = listed(w.ask(A, want(1), &Known::default(), true, 7));
        assert_eq!(w.lines.len(), 1);
        assert_eq!(state(&w, &n), State::Wait);
    }

    #[test]
    fn a_hidden_torrent_is_not_there_for_another_pair() {
        let mut w = Wants::default();
        let a = there(&mut w, A, 1, 5);
        let known = Known {
            whole: true,
            name: Some("Real".into()),
            total: Some(5),
            ..Known::default()
        };
        assert_eq!(w.ask(A, want(1), &known, false, 9), Taken::There(a));
        let b = listed(w.ask(B, want(1), &known, false, 9));
        let l = w.line(&b).unwrap();
        assert!(l.real.is_none() && l.total.is_none(), "it is told nothing");
        assert_eq!(state(&w, &b), State::Line(Wait2::Turn));
        assert!(w.hidden_from(Some(B)).contains(&id(1)), "not started yet");
        w.start(&b, true).unwrap();
        let next = w.details(&b, &files(&[(5, 5)]), &room(5));
        assert_eq!(next, Next::There, "it takes no more room");
        assert_eq!((w.used(A), w.used(B)), (5, 5), "it counts for each");
        // one takes it back: it stays for the other
        assert_eq!(w.drop_own(A, &a), None);
        assert_eq!(w.asked_now()[&id(1)], Asked::Done);
    }

    #[test]
    fn known_to_be_private_is_refused_at_once() {
        let mut w = Wants::default();
        let known = Known {
            private: true,
            whole: true,
            name: Some("Real".into()),
            total: Some(5),
        };
        let r = listed(w.ask(A, want(1), &known, false, 5));
        let l = w.line(&r).unwrap();
        assert_eq!(l.state, State::No(Why::Private));
        assert!(l.real.is_none() && l.total.is_none());
        assert!(w.next_to_start(false).is_empty());
    }

    // ---- the details ----

    #[test]
    fn details_private_is_refused() {
        let mut w = Wants::default();
        let r = ask(&mut w, A, 1);
        w.start(&r, false);
        let d = Details {
            private: true,
            ..files(&[(5, 0)])
        };
        let u = undo(&w, &r, &[], true);
        assert_eq!(w.details(&r, &d, &room(9)), Next::Ended(Some(u)));
        let l = w.line(&r).unwrap();
        assert_eq!(l.state, State::No(Why::Private));
        assert!(l.real.is_none(), "nothing of it is kept");
        w.undone(&r);
        assert!(w.pending().is_empty() && w.asked_now().is_empty());
        assert_eq!(state(&w, &r), State::No(Why::Private), "the line stays");
    }

    #[test]
    fn details_a_file_number_that_is_not_there() {
        for (f, d) in [(Some(vec![0, 2]), &[(1, 0), (1, 0)][..]), (None, &[])] {
            let mut w = Wants::default();
            let one = Want {
                files: f,
                ..want(1)
            };
            let r = listed(w.ask(A, one, &Known::default(), false, 5));
            w.start(&r, false);
            let u = undo(&w, &r, &[], true);
            let next = w.details(&r, &files(d), &room(9));
            assert_eq!(next, Next::Ended(Some(u)));
            assert_eq!(state(&w, &r), State::No(Why::NoFiles));
        }
    }

    #[test]
    fn a_devices_own_limit_refuses_with_room() {
        let mut w = Wants::default();
        there(&mut w, A, 1, 60);
        fetching(&mut w, B, 2, 500);
        let r = ask(&mut w, A, 3);
        w.start(&r, false);
        let own = |m| Room {
            own_limit: Some(m),
            ..room(u64::MAX)
        };
        let mut other = w.clone();
        let d = files(&[(40, 0)]);
        assert!(matches!(w.details(&r, &d, &own(100)), Next::Fetch { .. }));
        let u = undo(&other, &r, &[], true);
        assert_eq!(other.details(&r, &d, &own(99)), Next::Ended(Some(u)));
        assert_eq!(state(&other, &r), State::No(Why::Room));
        assert_eq!(other.used(A), 60);
        let left = &other.book(A, true, Some(100))["room"];
        assert_eq!(left, &json!({ "of": 100, "left": 40 }));
    }

    #[test]
    fn no_own_limit_never_says_room() {
        let mut w = Wants::default();
        there(&mut w, A, 1, u64::MAX / 2);
        let r = ask(&mut w, A, 2);
        w.start(&r, false);
        let next = w.details(&r, &files(&[(u64::MAX / 2, 0)]), &room(u64::MAX));
        assert!(matches!(next, Next::Fetch { .. }));
        assert_eq!(w.book(A, false, None)["room"], Value::Null);
    }

    #[test]
    fn what_does_not_fit_beside_the_owners_things_is_full() {
        let mut owners = CacheItem {
            hash: "0a",
            bytes: 90,
            last_used: 1,
            pinned: false,
            saving: false,
            asked: Asked::No,
            watched: false,
        };
        for watched in [false, true] {
            owners.watched = watched;
            let mut w = Wants::default();
            let r = ask(&mut w, A, 1);
            w.start(&r, false);
            let items = [owners];
            let full = Room {
                items: &items,
                ..room(100)
            };
            let next = w.details(&r, &files(&[(11, 0)]), &full);
            if watched {
                let clear = vec!["0a".to_string()];
                assert_eq!(
                    next,
                    Next::Fetch {
                        clear,
                        files: vec![0]
                    }
                );
            } else {
                assert!(matches!(next, Next::Ended(Some(_))));
                assert_eq!(state(&w, &r), State::No(Why::Full));
            }
        }
    }

    #[test]
    fn two_that_run_are_counted_whole() {
        let mut w = Wants::default();
        fetching(&mut w, A, 1, 60);
        assert_eq!((w.asked_fixed(), w.asked_coming()), (60, 60));
        let r = ask(&mut w, B, 2);
        w.start(&r, false);
        let next = w.details(&r, &files(&[(41, 0)]), &room(100));
        assert!(matches!(next, Next::Ended(_)));
        assert_eq!(state(&w, &r), State::No(Why::Full));
        // the same torrent for another device takes no room of its own
        let r = ask(&mut w, B, 1);
        w.start(&r, true);
        let next = w.details(&r, &files(&[(60, 9)]), &room(60));
        assert!(matches!(next, Next::Fetch { .. }));
        assert_eq!(w.asked_fixed(), 60);
    }

    #[test]
    fn the_said_size_stops_nothing_without_a_question() {
        let mut w = Wants::default();
        let one = Want {
            len: Some(5),
            ..want(1)
        };
        let r = listed(w.ask(A, one, &Known::default(), false, 5));
        w.start(&r, false);
        let next = w.details(&r, &files(&[(6, 0)]), &room(9));
        assert!(matches!(next, Next::Fetch { .. }));
        let l = &w.book(A, false, None)["wants"][0];
        assert_eq!((&l["n"], &l["total"]), (&json!("Real name"), &json!(6)));
    }

    #[test]
    fn after_a_yes_a_larger_real_size_is_refused() {
        for (real, ok) in [(5, true), (6, false)] {
            let mut w = Wants::default();
            let one = Want {
                len: Some(5),
                ..want(1)
            };
            let r = listed(w.ask(A, one, &Known::default(), true, 5));
            w.answer(&r, true);
            w.start(&r, false);
            let next = w.details(&r, &files(&[(real, 0)]), &room(9));
            assert_eq!(matches!(next, Next::Fetch { .. }), ok);
            assert_eq!(state(&w, &r) == State::No(Why::Full), !ok);
        }
    }

    #[test]
    fn only_files_that_are_not_whole_are_fetched() {
        let mut w = Wants::default();
        let one = Want {
            files: Some(vec![0, 1, 3]),
            ..want(1)
        };
        let r = listed(w.ask(A, one, &Known::default(), false, 5));
        w.start(&r, true);
        let d = files(&[(5, 5), (5, 2), (100, 0), (5, 0)]);
        let next = w.details(&r, &d, &room(100));
        let fetch = Next::Fetch {
            clear: vec![],
            files: vec![1, 3],
        };
        assert_eq!(next, fetch);
        let l = w.line(&r).unwrap();
        assert_eq!((l.done, l.total, l.had), (7, Some(15), 7));
        assert_eq!(w.used(A), 8, "what the owner had is not counted");
    }

    // ---- time ----

    #[test]
    fn held_starts_nothing() {
        let mut w = Wants::default();
        let run = fetching(&mut w, A, 1, 5);
        let det = ask(&mut w, A, 2);
        w.start(&det, false);
        let r = ask(&mut w, A, 3);
        w.tick(1, true);
        assert!(w.next_to_start(true).is_empty());
        assert_eq!(state(&w, &r), State::Line(Wait2::Held));
        assert_eq!(state(&w, &det), State::Details(true));
        assert_eq!(state(&w, &run), State::Fetching(true));
        let b = w.book(A, false, None);
        for l in b["wants"].as_array().unwrap() {
            assert_eq!(l["why"], "held", "one word, whatever the reason");
        }
        w.tick(2, false);
        assert_eq!(state(&w, &r), State::Line(Wait2::Turn));
        assert_eq!(state(&w, &run), State::Fetching(false));
        assert_eq!(w.next_to_start(false), [r]);
    }

    #[test]
    fn an_unanswered_question_expires() {
        let mut w = Wants::default();
        let r = listed(w.ask(A, want(1), &Known::default(), true, 100));
        w.tick(100 + ANSWER_WITHIN_S - 1, false);
        assert_eq!(state(&w, &r), State::Wait);
        w.tick(100 + ANSWER_WITHIN_S, false);
        assert_eq!(state(&w, &r), State::No(Why::Expired));
        // asked while the clock was a year ahead: a week from now on
        let r = listed(w.ask(A, want(2), &Known::default(), true, 40_000_000));
        w.tick(200, true);
        w.tick(200 + ANSWER_WITHIN_S, true);
        assert_eq!(state(&w, &r), State::No(Why::Expired));
    }

    #[test]
    fn no_details_in_30_minutes_ends_it() {
        let mut w = Wants::default();
        let r = ask(&mut w, A, 1);
        w.start(&r, false);
        w.tick(0, false);
        for t in 1..=100 {
            w.tick(t * 60, true); // held: it does not count
        }
        w.tick(1_000_000, false); // the computer slept: a minute at most
        for t in 1..29 {
            assert!(w.tick(1_000_000 + t * 60, false).is_empty());
        }
        w = again(&w);
        w.tick(2_000_000, false);
        assert_eq!(state(&w, &r), State::Details(false), "29 minutes");
        let u = undo(&w, &r, &[], true);
        assert_eq!(w.tick(2_000_060, false), std::slice::from_ref(&u));
        assert_eq!(state(&w, &r), State::No(Why::NoDetails));
        assert_eq!(w.tick(2_000_061, false), [u], "until it is done");
    }

    // ---- ending ----

    #[test]
    fn drop_only_ones_own() {
        let mut w = Wants::default();
        let r = fetching(&mut w, A, 1, 5);
        let before = w.lines.clone();
        assert_eq!(w.drop_own(B, &r), None);
        assert_eq!(w.drop_own(A, &[0; 8]), None);
        assert_eq!(w.lines, before);
        assert!(w.drop_own(A, &r).is_some());
    }

    #[test]
    fn a_drop_undoes_what_the_request_did_and_no_more() {
        // not started: nothing was done
        let mut w = Wants::default();
        let r = ask(&mut w, A, 1);
        assert_eq!(w.drop_own(A, &r), None);
        assert!(w.lines.is_empty());
        // no details yet: the torrent goes again
        let r = ask(&mut w, A, 1);
        w.start(&r, false);
        let u = undo(&w, &r, &[], true);
        assert_eq!(w.drop_own(A, &r), Some(u));
        assert!(w.hidden_from(None).contains(&id(1)), "until it is done");
        w.undone(&r);
        assert!(w.lines.is_empty());
        // a torrent of the owner's: only the files it made warm, never the torrent
        let r = ask(&mut w, A, 2);
        w.start(&r, true);
        w.details(&r, &files(&[(5, 1), (5, 0)]), &room(99));
        w.made_warm(&r, vec![1]); // file 0 was warm already
        assert_eq!(w.warm_files(&id(2)), [1]);
        w.progress(&r, 4);
        let u = undo(&w, &r, &[1], false);
        assert_eq!(w.drop_own(A, &r), Some(u));
        assert_eq!(w.warm_files(&id(2)), [1], "until it is done");
        w.undone(&r);
        assert!(w.warm_files(&id(2)).is_empty());
    }

    /// Without this, a device could turn its bytes into the owner's by taking its request back, and the owner's
    /// things would go for them.
    #[test]
    fn what_a_request_leaves_stays_asked_for() {
        let mut w = Wants::default();
        let r = fetching(&mut w, A, 1, 50);
        w.progress(&r, 40);
        assert!(w.drop_own(A, &r).is_some_and(|u| !u.remove));
        w.undone(&r);
        w = again(&w);
        assert!(w.book(A, false, None)["wants"] == json!([]));
        assert_eq!(w.asked_now()[&id(1)], Asked::Done);
        assert_eq!(w.used(A), 40, "and it counts against its limit");
        assert_eq!(w.asked_fixed(), 0, "but it can be cleared");
        // the same in a torrent of the owner's
        let r = ask(&mut w, A, 2);
        w.start(&r, true);
        w.details(&r, &files(&[(100, 10)]), &room(999));
        assert_eq!(w.asked_now()[&id(2)], Asked::Part(0));
        w.progress(&r, 70);
        assert_eq!(w.asked_now()[&id(2)], Asked::Part(60));
        w.drop_own(A, &r);
        assert_eq!(w.asked_now()[&id(2)], Asked::Part(60));
        assert_eq!(w.asked_fixed(), 60, "it goes only with the owner's");
        // asked again, it goes on from there
        let r = ask(&mut w, A, 2);
        w.start(&r, true);
        w.details(&r, &files(&[(100, 70)]), &room(999));
        w.progress(&r, 100);
        assert_eq!(w.asked_now()[&id(2)], Asked::Part(90));
        assert_eq!(w.used(A), 40 + 90);
    }

    #[test]
    fn asked_again_it_counts_once() {
        let mut w = Wants::default();
        let r = fetching(&mut w, A, 1, 50);
        w.progress(&r, 40);
        w.drop_own(A, &r);
        w.undone(&r);
        let r = ask(&mut w, A, 1);
        w.start(&r, true);
        assert!(w.line(&r).unwrap().brought, "still not the owner's");
        let own = Room {
            own_limit: Some(50),
            ..room(50)
        };
        let next = w.details(&r, &files(&[(50, 40)]), &own);
        assert!(matches!(next, Next::Fetch { .. }));
        assert_eq!((w.used(A), w.asked_fixed(), w.lines.len()), (50, 50, 1));
    }

    #[test]
    fn what_another_request_wants_stays_for_it() {
        let mut w = Wants::default();
        let some = |f: &[u32]| Want {
            files: Some(f.to_vec()),
            ..want(1)
        };
        let a = listed(w.ask(A, some(&[0, 1]), &Known::default(), false, 5));
        let b = listed(w.ask(B, some(&[1, 2]), &Known::default(), false, 5));
        w.start(&a, false);
        w.start(&b, true);
        let d = files(&[(5, 0), (5, 0), (5, 0)]);
        w.details(&a, &d, &room(99));
        w.made_warm(&a, vec![0, 1]);
        w.details(&b, &d, &room(99));
        w.made_warm(&b, vec![2]);
        let u = undo(&w, &a, &[0], false);
        assert_eq!(w.drop_own(A, &a), Some(u), "file 1 goes on");
        w.undone(&a);
        assert_eq!(w.line(&b).unwrap().warmed, [2, 1]);
        let u = undo(&w, &b, &[], true);
        assert_eq!(w.remove(&b, true), Some(u), "the last one takes all along");
        assert!(w.hidden_from(Some(A)).is_empty() || w.undoing(&id(1)));
        w.undone(&b);
        assert!(w.asked_now().is_empty());
    }

    #[test]
    fn nothing_starts_on_a_torrent_that_is_being_undone() {
        let mut w = Wants::default();
        let a = fetching(&mut w, A, 1, 5);
        w.remove(&a, true).unwrap();
        let known = Known {
            whole: true,
            ..Known::default()
        };
        let b = listed(w.ask(A, want(1), &known, false, 9e9 as u64));
        assert!(w.next_to_start(false).is_empty());
        assert_eq!(w.start(&b, true), None);
        w.undone(&a);
        assert_eq!(w.next_to_start(false), [b]);
    }

    #[test]
    fn the_owner_removes_one_with_or_without_its_data() {
        for whole in [false, true] {
            let mut w = Wants::default();
            let r = fetching(&mut w, A, 1, 5);
            w.progress(&r, if whole { 5 } else { 3 });
            let u = undo(&w, &r, &[0], false);
            assert_eq!(w.remove(&r, false), Some(u));
            assert_eq!(state(&w, &r), State::No(Why::Removed));
            w.undone(&r);
            assert_eq!(w.asked_now()[&id(1)], Asked::Done, "still in the cache");
            let u = undo(&w, &r, &[], true);
            assert_eq!(w.remove(&r, true), Some(u), "and then the data");
            w.undone(&r);
            assert!(w.asked_now().is_empty());
            assert_eq!(state(&w, &r), State::No(Why::Removed), "it is told so");
        }
        let mut w = Wants::default();
        let r = listed(w.ask(A, want(1), &Known::default(), true, 5));
        assert_eq!(w.remove(&r, true), None);
        assert_eq!(state(&w, &r), State::No(Why::Removed));
        assert_eq!(w.remove(&[0; 8], true), None);
    }

    #[test]
    fn taken_over_it_is_no_longer_asked() {
        let mut w = Wants::default();
        let r = there(&mut w, A, 1, 5);
        let left = fetching(&mut w, B, 1, 5);
        w.drop_own(B, &left);
        assert!(w.hidden_from(None).contains(&id(1)));
        w.taken_over(&id(1));
        assert!(w.asked_now().is_empty() && w.hidden_from(None).is_empty());
        assert!(w.pending().is_empty(), "nothing of the owner's is undone");
        assert_eq!((w.used(A), w.asked_fixed()), (0, 0));
        assert_eq!(state(&w, &r), State::There);
        assert_eq!(w.remove(&r, true), None, "nor removed by its line");
        // one that still runs goes on as the owner's
        let r = fetching(&mut w, A, 2, 5);
        w.taken_over(&id(2));
        assert_eq!(state(&w, &r), State::Fetching(false));
        assert_eq!(w.drop_own(A, &r), None);
        assert!(w.pending().is_empty());
        // and one without details yet is a request for a torrent of the owner's
        let r = ask(&mut w, A, 3);
        w.start(&r, false);
        w.taken_over(&id(3));
        w.details(&r, &files(&[(5, 2)]), &room(99));
        assert_eq!(w.asked_now()[&id(3)], Asked::Part(0));
        assert_eq!(w.drop_own(A, &r), None, "nothing was made warm");
        // one that waits is not touched
        let r = ask(&mut w, A, 4);
        w.taken_over(&id(4));
        assert!(!w.line(&r).unwrap().taken);
    }

    #[test]
    fn cleared_ends_the_line_and_says_why() {
        let mut w = Wants::default();
        let a = there(&mut w, A, 1, 5);
        let b = fetching(&mut w, B, 1, 5);
        let waits = ask(&mut w, "p000000c", 1);
        let u = w.cleared(&id(1));
        assert_eq!(u.len(), 1, "one of them takes it out of the index");
        assert!(u[0].remove);
        assert_eq!(state(&w, &a), State::No(Why::Cleared));
        assert_eq!(state(&w, &b), State::No(Why::Cleared));
        assert_eq!(state(&w, &waits), State::Line(Wait2::Turn));
        w.undone(&u[0].rid);
        assert!(w.asked_now().is_empty() && w.pending().is_empty());
        // in a torrent of the owner's: it is not fetched again
        let r = ask(&mut w, A, 2);
        w.start(&r, true);
        w.details(&r, &files(&[(5, 1)]), &room(99));
        w.made_warm(&r, vec![0]);
        w.progress(&r, 3);
        assert_eq!(w.cleared(&id(2)), [undo(&w, &r, &[0], false)]);
        w.undone(&r);
        assert!(w.asked_now().is_empty());
        // what an ended request left
        let r = fetching(&mut w, A, 3, 5);
        w.progress(&r, 3);
        w.drop_own(A, &r);
        w.undone(&r);
        let u = w.cleared(&id(3));
        assert!(u.len() == 1 && u[0].remove);
        w.undone(&u[0].rid);
        assert!(w.of(&id(3)).next().is_none());
        assert!(w.cleared(&id(99)).is_empty());
    }

    #[test]
    fn forget_pair_ends_every_line() {
        for removed in [false, true] {
            let mut w = Wants::default();
            let other = fetching(&mut w, B, 9, 5);
            let wait = listed(w.ask(A, want(1), &Known::default(), true, 5));
            let line = ask(&mut w, A, 2);
            let det = ask(&mut w, A, 3);
            w.start(&det, false);
            let run = fetching(&mut w, A, 4, 5);
            let done = there(&mut w, A, 5, 5);
            let u = w.forget_pair(A, removed);
            let of: Vec<(Rid, bool)> = u.iter().map(|u| (u.rid, u.remove)).collect();
            assert_eq!(of, [(det, true), (run, false)]);
            assert!(w.next_to_start(false).is_empty());
            assert_eq!(state(&w, &other), State::Fetching(false));
            assert_eq!(state(&w, &done), State::There);
            assert_eq!(w.asked_now()[&id(5)], Asked::Done);
            assert!(w.hidden_from(None).contains(&id(5)));
            for r in [wait, line] {
                let l = w.line(&r).map(|l| l.state);
                assert_eq!(l, (!removed).then_some(State::No(Why::Off)));
            }
            // over a restart too, what is to be undone is
            assert_eq!(again(&w).pending(), u);
            if removed {
                assert_eq!(w.book(A, false, None)["wants"], json!([]));
            }
        }
    }

    #[test]
    fn a_crash_between_the_two_files_leaves_less() {
        let mut w = Wants::default();
        let a = fetching(&mut w, A, 1, 5);
        let b = fetching(&mut w, B, 2, 5);
        let c = ask(&mut w, "p000000c", 3);
        w.settle(&[A.to_string()], &[A.to_string(), B.to_string()]);
        assert_eq!(state(&w, &a), State::Fetching(false));
        assert_eq!(state(&w, &b), State::No(Why::Off));
        assert!(w.line(&c).is_none());
        assert_eq!(w.pending().len(), 1);
    }

    /// Long random runs beside a runner that does as it is told: a torrent that is here only because somebody
    /// asked for it is always marked, and one of the owner's never is, nor is it ever removed.
    #[test]
    fn whatever_happens_the_mark_says_whose_a_torrent_is() {
        const LEN: u64 = 9;
        for seed in 1..=100u64 {
            let mut x = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15);
            let mut roll = move |n: usize| {
                x ^= x << 13;
                x ^= x >> 7;
                x ^= x << 17;
                (x >> 20) as usize % n
            };
            let mut w = Wants::default();
            // per torrent: is it in the index, and is it the owner's? The first is the owner's from the start.
            let mut here: Vec<Option<bool>> = vec![Some(true), None, None];
            for step in 0..200u64 {
                let n = roll(3);
                let hash = id(n as u32);
                let pid = [A, B][roll(2)];
                let lines: Vec<Rid> = w.lines.iter().map(|l| l.rid).collect();
                let any = lines.get(roll(lines.len().max(1))).copied();
                match (roll(11), any) {
                    (0 | 1, _) => {
                        let files = [None, Some(vec![0]), Some(vec![1])][roll(3)].clone();
                        let one = Want {
                            files,
                            ..want(n as u32)
                        };
                        w.ask(pid, one, &Known::default(), roll(4) == 0, step * 100);
                    }
                    (2 | 3, Some(r)) => {
                        let i = w.at(&r).unwrap();
                        let k = (w.lines[i].hash.0[3]) as usize;
                        if w.start(&r, here[k].is_some()).is_some() {
                            here[k] = here[k].or(Some(false));
                        }
                    }
                    (4, Some(r)) => {
                        let d = Details {
                            private: roll(5) == 0,
                            ..files(&[(LEN, 0), (LEN, roll(10) as u64)])
                        };
                        if let Next::Fetch { files, .. } = w.details(&r, &d, &room(u64::MAX)) {
                            w.made_warm(&r, files);
                        }
                    }
                    (5, Some(r)) => {
                        w.progress(&r, roll(20) as u64);
                    }
                    (6, Some(r)) => {
                        w.drop_own(pid, &r);
                    }
                    (7, Some(r)) => {
                        w.remove(&r, roll(2) == 0);
                    }
                    (8, _) if here[n] == Some(false) => {
                        w.taken_over(&hash);
                        here[n] = Some(true);
                    }
                    (9, _) if here[n].is_some() => {
                        w.cleared(&hash);
                    }
                    (10, _) => {
                        w.forget_pair(pid, roll(2) == 0);
                    }
                    _ => {}
                }
                w = again(&w);
                if roll(3) > 0 {
                    for u in w.pending() {
                        if u.remove {
                            let k = u.hash.0[3] as usize;
                            assert_eq!(here[k], Some(false), "seed {seed}: the owner's");
                            here[k] = None;
                        }
                        w.undone(&u.rid);
                    }
                }
                let (now, hidden) = (w.asked_now(), w.hidden_from(None));
                for (k, h) in here.iter().enumerate() {
                    let k = id(k as u32);
                    let asked = matches!(now.get(&k), Some(Asked::Done | Asked::Running { .. }));
                    assert_eq!(asked, *h == Some(false), "seed {seed}, step {step}");
                    assert_eq!(hidden.contains(&k), asked, "seed {seed}, step {step}");
                }
            }
        }
    }

    #[test]
    fn marks_without_a_line_are_bounded() {
        let mut w = Wants::default();
        for n in 0..(KEPT + LINES + 1) as u32 {
            there(&mut w, A, n, 5);
        }
        assert_eq!(w.lines.len(), KEPT + LINES + 1);
        let u = w.tick(1, false);
        assert_eq!(u.len(), 1);
        assert!(u[0].remove && u[0].hash == id(0), "the oldest");
        w.undone(&u[0].rid);
        assert_eq!(w.lines.len(), KEPT + LINES);
        assert!(w.tick(2, false).is_empty());
    }

    // ---- what is told ----

    #[test]
    fn the_book_never_names_another_pair() {
        let mut w = Wants::default();
        fetching(&mut w, A, 1, 5);
        fetching(&mut w, B, 2, 5);
        let b = w.book(A, true, None).to_string();
        assert!(b.contains(&hex(&id(1).0)));
        assert!(!b.contains(&hex(&id(2).0)) && !b.contains(B) && !b.contains(A));
        let mut keys: Vec<String> = w.book(A, true, None)["wants"][0]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        keys.sort();
        let all = ["at", "done", "h", "n", "rid", "state", "total", "why"];
        assert_eq!(keys, all);
        assert_eq!(w.book("p0000000", false, None)["wants"], json!([]));
        let own = w.owners_view(&|p| (p == A).then(|| "Den".into()));
        assert_eq!(own["wants"][0]["who"], "Den");
        assert_eq!(own["wants"][1]["who"], Value::Null, "a pair that is gone");
    }

    #[test]
    fn the_book_fits_its_bound() {
        let mut w = Wants::default();
        for n in 0..LINES as u32 {
            let r = there(&mut w, A, n, LEN_MAX);
            let i = w.at(&r).unwrap();
            // four bytes each, or two for one that JSON escapes
            w.lines[i].real = Some("\u{10348}".repeat(NAME_MAX));
        }
        let b = serde_json::to_vec(&w.book(A, true, Some(u64::MAX))).unwrap();
        assert!(b.len() < ANSWER_MAX / 2, "{}", b.len());
    }

    // ---- the file ----

    #[test]
    fn the_file_round_trips_and_refuses_anything_else() {
        let mut w = Wants::default();
        assert!(again(&w).lines.is_empty());
        listed(w.ask(A, want(1), &Known::default(), true, 5));
        ask(&mut w, A, 2);
        let r = fetching(&mut w, A, 3, 5);
        w.progress(&r, 2);
        w.remove(&r, false);
        there(&mut w, B, 4, 5);
        again(&w);
        let ok = String::from_utf8(w.file_bytes()).unwrap();
        for (a, b) in [
            (r#""v":1"#, r#""v":2"#),
            ("p000000a", "../../xx"),
            ("Film 1", ""),
            ("Film 1", "Film\u{202e}1"),
            (r#""state":"wait""#, r#""state":"no""#),
            (r#""state":"wait""#, r#""state":"yes""#),
            (r#""said""#, r#""sad""#),
            (r#""ran":0"#, r#""ran":-1"#),
            (r#""files":null"#, r#""files":[2,1]"#),
            (&hex(&id(1).0), "00"),
        ] {
            let bad = ok.replacen(a, b, 1);
            assert_ne!(bad, ok, "{a}");
            assert!(Wants::parse_file(bad.as_bytes()).is_err(), "{a} -> {b}");
        }
        let mut twice = w.clone();
        twice.lines.push(w.lines[0].clone());
        assert!(Wants::parse_file(&twice.file_bytes()).is_err());
        assert!(Wants::parse_file(b"garbage").is_err());
    }

    #[test]
    fn an_unreadable_file_is_set_aside_and_empty() {
        let dir = std::env::temp_dir().join(format!("mote-wants-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(Wants::load(&dir, 1).unwrap().lines.is_empty());
        let mut w = Wants::default();
        ask(&mut w, A, 1);
        w.save(&dir).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let m = std::fs::metadata(dir.join(FILE)).unwrap().permissions();
            assert_eq!(m.mode() & 0o777, 0o600);
        }
        assert_eq!(Wants::load(&dir, 2).unwrap().lines, w.lines);
        std::fs::write(dir.join(FILE), b"garbage").unwrap();
        assert!(Wants::load(&dir, 3).unwrap().lines.is_empty());
        assert!(dir.join(format!("{FILE}.unusable-3")).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The file and the owner's view hold what was asked, never a pair's secret, address or path.
    #[test]
    fn wants_json_holds_no_secret() {
        let mut w = Wants::default();
        fetching(&mut w, A, 1, 5);
        let v: Value = serde_json::from_slice(&w.file_bytes()).unwrap();
        let mut keys: Vec<&String> = v["lines"][0].as_object().unwrap().keys().collect();
        keys.sort();
        let all = [
            "answered", "at", "brought", "done", "files", "gone", "h", "had", "len", "pid", "ran",
            "real", "rid", "said", "state", "stays", "taken", "todo", "total", "warmed", "why",
        ];
        assert_eq!(keys, all);
    }
}
