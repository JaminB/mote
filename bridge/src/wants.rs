//! What other Motes asked this one to download (#280): the wire of a request, and the book of what was asked,
//! with its states and `<data>/wants.json`. Decisions only: time, sizes and what the cache holds are passed in,
//! and nothing here starts, fetches or deletes anything. `want_host.rs` keeps it and answers the pairs,
//! `store/asked.rs` carries out what it says.
//!
//! A line of the book is one request of one pair (`nearby::Pair`, its `fetch`). Whose the bytes are stands apart
//! from the lines, once for each torrent and file (`Mark`): what was asked for stays marked until the owner takes it
//! over (`taken_over`) or it is gone, whatever becomes of the request. It counts as asked in the cache's order
//! (`asked_now`), and only a pair that asked sees the torrent in a list (`hidden_from`). Without the mark, a request
//! that is taken back would turn its bytes into the owner's, and they would push out what is really his. Every sum is
//! worked out from the marks.
//!
//! What has to be undone is in the marks too. Whoever changes the book saves it, then does what `pending` says, then
//! calls `undone`: over a restart too, but only after `settle`.

use crate::{
    cache::{asked_room, Asked, CacheItem, Go, Need},
    nearby::{hex, mac, mac_ok, open_for, random, seal_for, unhex, SEAL_EXTRA},
    relay::{number, Pid},
    share::clean_text,
};
use aws_lc_rs::digest::{digest, SHA256};
use librqbit::dht::Id20;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque},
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
/// Torrents one pair brought here that no line stands for any more. The oldest beyond it goes, with its data.
const KEPT: usize = 1024;
/// How long a request waits for the owner, where the owner wants to be asked.
pub const ANSWER_WITHIN_S: u64 = 7 * 86_400;
/// How long it may run without file details. Time during which nothing may run does not count.
pub const DETAILS_WITHIN_S: u64 = 1_800;
/// How long a download may stand still before it gives its place to one that waits for it, and comes back later.
const STILL_S: u64 = 300;
/// The most that counts between two ticks: the computer slept, or its clock was set.
const TICK_MAX_S: u64 = 60;
/// How long the owner still sees a request that its asker took back, and at most how many of one device.
pub const WITHDRAWN_S: u64 = 86_400;
/// The disk did not get freer when something was cleared: for this long nothing more is cleared for it, or until so much
/// more is free (`Stuck`).
pub const STUCK_S: u64 = 86_400;
pub const CLEARLY_MORE: u64 = 1 << 30;
pub const WITHDRAWN: usize = LINES;
const NAME_MAX: usize = 120;
const FILES_MAX: usize = 64;
/// Far above any torrent, and exact in JavaScript.
const LEN_MAX: u64 = 1 << 50;

// ---- the wire ----

/// Which sealed door of the share listener a request is for: its path, its keys and its sizes hang on it, so nothing made
/// for one opens at the other.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Door {
    /// Downloads (`want_host.rs`).
    Want,
    /// Keeping in step (`instep_run.rs`).
    Sync,
    /// "Ask me now" (`nudge.rs`): it has no body.
    Nudge,
}

impl Door {
    /// Its last word in the path, and in every message that is signed.
    pub fn word(self) -> &'static str {
        match self {
            Door::Want => "want",
            Door::Sync => "sync",
            Door::Nudge => "nudge",
        }
    }
    /// The most one request may hold, opened.
    pub fn body_max(self) -> usize {
        match self {
            Door::Want => BODY_MAX,
            Door::Sync => crate::instep::MESSAGE_MAX,
            Door::Nudge => 0,
        }
    }
    /// The most one answer may hold, opened.
    pub fn answer_max(self) -> usize {
        match self {
            Door::Want => ANSWER_MAX,
            Door::Sync => crate::instep::MESSAGE_MAX,
            Door::Nudge => 256,
        }
    }
}

/// One request as both sides spell it for the MAC and the sealing. Every field has one fixed spelling with no
/// newline in it, so no two requests share a message.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Request {
    pub door: Door,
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
    /// its MAC as text, which `Nearby::check_want` (`check_sync`) checks before anything is opened.
    pub fn parse(
        door: Door,
        pid: &str,
        query: Option<&str>,
        body: &[u8],
    ) -> Option<(Request, String)> {
        let fits = match door {
            Door::Nudge => body.is_empty(),
            _ => body.len() > SEAL_EXTRA && body.len() <= door.body_max() + SEAL_EXTRA,
        };
        if !fits {
            return None;
        }
        let [e, c, n, m] = crate::relay_host::query(query)?;
        let r = Request {
            door,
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
            "{}\n{}\n{}\n{}\n{}",
            self.door.word(),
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
        mac(&mac(secret, self.door.word().as_bytes()), &self.msg())
    }

    pub fn tag_ok(&self, secret: &[u8; 32], tag: &[u8]) -> bool {
        mac_ok(&mac(secret, self.door.word().as_bytes()), &self.msg(), tag)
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
        if sealed.len() > self.door.answer_max() + SEAL_EXTRA {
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
    door: Door,
    secret: &[u8; 32],
    pid: Pid,
    epoch: [u8; 8],
    counter: u64,
    plain: &[u8],
) -> Option<(Request, Vec<u8>)> {
    if plain.is_empty() || plain.len() > door.body_max() {
        return None;
    }
    let mut r = Request {
        door,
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

pub fn files_ok(f: &[u32]) -> bool {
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
    /// The asker took it back. Only the owner sees such a line (`Wants::withdrawn`).
    Withdrawn,
}

/// Every reason its asker can read beside `no`.
pub const NOS: [&str; 10] = [
    "refused",
    "private",
    "room",
    "full",
    "nofiles",
    "nodetails",
    "expired",
    "removed",
    "cleared",
    "off",
];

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
            Why::Withdrawn => "withdrawn",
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
    /// Seconds it ran without file details.
    ran: u64,
    /// Let past the question because all of it was here. Is it not any more, the owner is asked after all.
    free: bool,
    /// It started, and the owner has not looked at the list since.
    fresh: bool,
    /// In this run: how often it gave its place away, and for how long nothing came since it had `came` bytes.
    turns: u32,
    still: u64,
    came: u64,
}

impl Line {
    /// Started and not ended.
    fn live(&self) -> bool {
        matches!(
            self.state,
            State::Details(_) | State::Fetching(_) | State::There
        )
    }
    /// Not ended, as `OPEN` counts.
    fn open(&self) -> bool {
        !matches!(self.state, State::There | State::No(_))
    }
    fn wants_file(&self, i: u32) -> bool {
        self.files.as_ref().is_none_or(|f| f.contains(&i))
    }
}

/// Whose the bytes of one torrent are. The one place that says so: requests come, end, are trimmed and asked again
/// without touching it. A mark goes only when the bytes are gone or the owner takes them over.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Mark {
    name: String,
    /// When it was first asked for.
    at: u64,
    /// The torrent is here only because it was asked for, and nothing in it is the owner's.
    brought: bool,
    /// It is to go, with its data and its place in the index.
    remove: bool,
    /// The torrent's last use as the index had it when the book was saved; `settle` compares it.
    used: Option<u64>,
    /// The pairs that asked for something of it.
    who: BTreeSet<String>,
    /// The files that were asked for. One that is missing here is the owner's.
    files: BTreeMap<u32, Asks>,
}

/// One file that was asked for.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Asks {
    len: u64,
    /// Bytes of it that the owner already had, in pieces of this file alone (`Details::alone`). They cannot be told
    /// from the others any more, so such a file is never cleared alone.
    had: u64,
    /// Bytes of it in pieces that another file has a part of (`Details::shared`): clearing it alone leaves them.
    shared: u64,
    who: BTreeSet<String>,
    /// A request turned it from `stream` to `warm`.
    warm: bool,
    /// It is to go back to `stream`, or its data is to go.
    back: bool,
    goes: bool,
    /// How much of it is here, as last measured in this run. Not measured yet counts as all of it: too much asked
    /// for costs the owner nothing, too little would push out his things.
    #[serde(skip)]
    here: Option<u64>,
}

impl Asks {
    /// The asked bytes: those that are here, or all that are coming.
    fn bytes(&self, coming: bool) -> u64 {
        let here = self.here.filter(|_| !coming).unwrap_or(self.len);
        here.min(self.len).saturating_sub(self.had)
    }

    /// What clearing this file alone frees at least: a shared piece counts as here first.
    fn frees(&self) -> u64 {
        match self.had {
            0 => self.bytes(false).saturating_sub(self.shared),
            _ => 0,
        }
    }
}

impl Mark {
    fn undoing(&self) -> bool {
        self.remove || self.files.values().any(|f| f.back || f.goes)
    }
}

/// What the runner has to undo in one torrent. Only what requests did is ever in it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Undo {
    pub hash: Id20,
    /// These go back from `warm` to `stream`.
    pub back: Vec<u32>,
    /// The data of these goes, but only the pieces that lie wholly in them (`cache::clear_lone_pieces`): a piece
    /// that another file has a part of stays, or the owner's file beside it would not be whole any more.
    pub clear: Vec<u32>,
    /// The torrent goes, with its data and its place in the index: it was not here before anybody asked.
    pub remove: bool,
}

/// What the index says of a torrent, for `Wants::settle`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Indexed {
    pub last_used: u64,
    /// The files that are to be kept, or are. No request keeps anything.
    pub kept: Vec<u32>,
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
#[derive(Clone, Debug, Default)]
pub struct Details {
    pub name: String,
    pub private: bool,
    /// Per file: its length, and how much of it is here.
    pub files: Vec<(u64, u64)>,
    /// Per file: how much of it is here in pieces that hold nothing of another file (`cache::alone_have`). The rest
    /// came with a neighbour, and stays with it. Missing: all that is here.
    pub alone: Vec<u64>,
    /// Per file: how much of its length lies in pieces that another file has a part of (`cache::shared_bytes`).
    /// Missing: nothing.
    pub shared: Vec<u64>,
    /// The files that are `warm` or `keep` now and that no request made so: the owner fetches them himself.
    pub owners: Vec<u32>,
}

/// What the cache and the disk hold when a request may start.
#[derive(Clone, Copy, Debug)]
pub struct Room<'a> {
    /// The pair's `fetch_room`.
    pub own_limit: Option<u64>,
    pub limit: u64,
    /// As the cache's pick sees them. What `asked` says is not read: `details` may learn that something is the
    /// owner's, and sums up what holds after that.
    pub items: &'a [CacheItem<'a>],
    /// What the owner's own downloads still have to fetch.
    pub own_coming: u64,
    /// `None`: not known.
    pub disk_free: Option<u64>,
}

/// What the runner does next for one line. After each, `pending` says what is to be undone.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Next {
    /// Nothing: no such line, or not in that state.
    Nothing,
    /// It waits for its turn.
    InLine,
    /// First clear these (they are looked at again right before), then fetch these files.
    Fetch {
        clear: Vec<Go>,
        files: Vec<u32>,
    },
    There,
    Ended,
}

/// Something was cleared for the disk, and it did not get freer. It holds for every request, of every Mote.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
struct Stuck {
    /// What was free then, and how much more there must be.
    free: u64,
    more: u64,
    at: u64,
}

#[derive(Clone, Debug, Default)]
pub struct Wants {
    /// Oldest first.
    lines: Vec<Line>,
    marks: BTreeMap<[u8; 20], Mark>,
    /// What askers took back, and when, for the owner to see. It counts in nothing, and no asker hears of it.
    withdrawn: Vec<(u64, Line)>,
    stuck: Option<Stuck>,
    asks: HashMap<String, VecDeque<u64>>,
    ticked: Option<u64>,
    /// Read from the file, until `settle`: till then nothing starts and nothing is undone, for an older bridge may
    /// have run since.
    unsettled: bool,
}

/// Does another line than `not` want this file of the torrent, and is not ended?
fn wanted(lines: &[Line], hash: &[u8; 20], f: u32, not: Option<usize>) -> bool {
    let mut on = lines.iter().enumerate();
    on.any(|(j, l)| Some(j) != not && l.hash.0 == *hash && l.live() && l.wants_file(f))
}

/// Is this file being fetched for a request?
fn coming(lines: &[Line], hash: &[u8; 20], f: u32) -> bool {
    let on = |l: &&Line| l.hash.0 == *hash && matches!(l.state, State::Fetching(_));
    lines.iter().filter(on).any(|l| l.wants_file(f))
}

impl Wants {
    /// One that cannot be read is set aside and reads as empty: nothing is fetched for anybody. `None`: it could
    /// not even be set aside, so nothing may be written over it.
    pub fn load(dir: &Path, now: u64) -> Option<Wants> {
        crate::share::load_file(dir, FILE, now, Wants::parse_file)
    }

    /// `last_used`: what the index says of a torrent now, `None` when it is not there. -> how large the file is
    pub fn save(
        &mut self,
        dir: &Path,
        last_used: impl Fn(&Id20) -> Option<u64>,
    ) -> std::io::Result<u64> {
        self.note(last_used);
        let b = self.file_bytes();
        crate::pairing::save_private(dir, FILE, &b)?;
        Ok(b.len() as u64)
    }

    /// A book that was not settled keeps what it had noted.
    fn note(&mut self, last_used: impl Fn(&Id20) -> Option<u64>) {
        if !self.unsettled {
            for (h, m) in &mut self.marks {
                m.used = last_used(&Id20::new(*h));
            }
        }
    }

    fn at(&self, rid: &Rid) -> Option<usize> {
        self.lines.iter().position(|l| l.rid == *rid)
    }

    /// Nothing was asked, and nothing is left of what was.
    pub fn is_empty(&self) -> bool {
        self.lines.is_empty() && self.marks.is_empty() && self.withdrawn.is_empty()
    }

    pub fn line(&self, rid: &Rid) -> Option<&Line> {
        self.at(rid).map(|i| &self.lines[i])
    }

    /// Does it name a file that is here only because another pair asked for it? Then it goes the whole way, though all
    /// is here: from now on the file counts against this pair's own limit too, and `details` looks at that.
    fn others_asked(&self, pid: &str, w: &Want) -> bool {
        let on = |f: &u32| w.files.as_ref().is_none_or(|w| w.contains(f));
        let m = self.marks.get(&w.hash.0);
        m.is_some_and(|m| m.files.iter().any(|(f, a)| on(f) && !a.who.contains(pid)))
    }

    fn undoing(&self, hash: &Id20) -> bool {
        self.marks.get(&hash.0).is_some_and(Mark::undoing)
    }

    /// One `ask` of a pair that may ask. `wait`: the owner wants to be asked each time (the pair's `fetch_ask`).
    /// The same request again gives the line it has, and is not counted among its 30 a minute.
    pub fn ask(&mut self, pid: &str, w: Want, known: &Known, wait: bool, now: u64) -> Taken {
        let visible = !self.undoing(&w.hash) && !self.hidden_from(Some(pid)).contains(&w.hash);
        // what the pair does not see in its list, the missing question must not tell it either
        let here = known.whole && !known.private && visible;
        let there = here && !self.others_asked(pid, &w);
        let same = |l: &Line| l.pid == pid && l.hash == w.hash && l.files == w.files;
        for l in self.lines.iter().filter(|l| same(l)) {
            if l.open() {
                return Taken::Listed(l.rid);
            }
            if l.state == State::There && there {
                return Taken::There(l.rid);
            }
        }
        let asks = self.asks.entry(pid.to_string()).or_default();
        // a clock that was set back must not lock a device out
        asks.retain(|at| *at <= now && now - *at < BURST_S);
        if asks.len() >= BURST {
            return Taken::Busy(Busy::Burst);
        }
        asks.push_back(now);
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
        self.lines.retain(|l| !same(l)); // asked again: a new line in its place
        let total = known.total.filter(|_| there);
        let state = match (known.private, there, wait) {
            (true, ..) => State::No(Why::Private),
            (_, true, _) => State::There,
            // nothing is downloaded for it: only the pair's own limit counts (`details`)
            (_, _, true) if !here => State::Wait,
            _ => State::Line(Wait2::Turn),
        };
        if let Some(m) = self.marks.get_mut(&w.hash.0).filter(|_| there) {
            m.who.insert(pid.to_string());
        }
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
            ran: 0,
            free: wait && here && !there,
            fresh: false,
            turns: 0,
            still: 0,
            came: 0,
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
        while self.lines.iter().filter(|l| l.pid == pid).count() >= LINES {
            let old = self.lines.iter().position(|l| l.pid == pid && !l.open());
            let Some(i) = old else {
                return;
            };
            self.lines.remove(i);
        }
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
                Next::Ended
            }
            _ => Next::Nothing,
        }
    }

    /// Which lines may start now, oldest first. `held`: nothing may run here.
    pub fn next_to_start(&self, held: bool) -> Vec<Rid> {
        if held || self.unsettled {
            return vec![];
        }
        let mut run: HashSet<Id20> = self.placed();
        let mut out = vec![];
        for l in self.in_line() {
            if run.contains(&l.hash) || run.len() < RUNNING {
                run.insert(l.hash);
                out.push(l.rid);
            }
        }
        out
    }

    /// Does this line fetch, or look for the details of, something that is not the owner's by now?
    fn runs(&self, l: &Line) -> bool {
        match l.state {
            State::Details(_) => true,
            State::Fetching(_) => self.any_marked(l),
            _ => false,
        }
    }

    fn any_marked(&self, l: &Line) -> bool {
        let m = self.marks.get(&l.hash.0);
        m.is_some_and(|m| m.files.keys().any(|f| l.wants_file(*f)))
    }

    fn running(&self) -> HashSet<Id20> {
        let on = self.lines.iter().filter(|l| self.runs(l));
        on.map(|l| l.hash).collect()
    }

    /// The torrents that take one of the `RUNNING` places: not one that the owner paused by hand.
    fn placed(&self) -> HashSet<Id20> {
        let held = |l: &Line| matches!(l.state, State::Details(true) | State::Fetching(true));
        let on = self.lines.iter().filter(|l| self.runs(l) && !held(l));
        on.map(|l| l.hash).collect()
    }

    /// The lines that wait for a place: those that gave one away after the others, each oldest first.
    fn in_line(&self) -> Vec<&Line> {
        let on = |l: &&Line| matches!(l.state, State::Line(_)) && !self.undoing(&l.hash);
        let mut all: Vec<&Line> = self.lines.iter().filter(on).collect();
        all.sort_by_key(|l| l.turns);
        all
    }

    /// Where others wait for a place: a torrent of which nothing came for `STILL_S`, or whose file details nobody
    /// had, goes back in line, behind them. What it fetched stays. Nobody waits: it goes on as it is.
    pub fn give_way(&mut self) {
        let placed = self.placed();
        let wait: HashSet<Id20> = self.in_line().iter().map(|l| l.hash).collect();
        let wait = wait.difference(&placed).count();
        let short = wait.saturating_sub(RUNNING.saturating_sub(placed.len()));
        let still = |h: &Id20| {
            let on = self.lines.iter().filter(|l| l.hash == *h && self.runs(l));
            on.map(|l| l.still).min().unwrap_or(0)
        };
        let mut out: Vec<(u64, Id20)> = placed.iter().map(|h| (still(h), *h)).collect();
        out.retain(|(s, _)| *s >= STILL_S);
        out.sort_by_key(|(s, h)| (std::cmp::Reverse(*s), h.0));
        for (_, hash) in out.into_iter().take(short) {
            for l in self.lines.iter_mut().filter(|l| l.hash == hash) {
                if matches!(l.state, State::Details(_) | State::Fetching(_)) {
                    l.state = State::Line(Wait2::Turn);
                    (l.turns, l.still) = (l.turns.saturating_add(1), 0);
                }
            }
            let lines = &self.lines;
            if let Some(m) = self.marks.get_mut(&hash.0) {
                for (f, a) in &mut m.files {
                    a.back |= a.warm && !wanted(lines, &hash.0, *f, None);
                }
            }
            self.tidy(&hash);
        }
    }

    /// Nobody had the file details of this one, this time.
    pub fn no_peers(&mut self, rid: &Rid) {
        let l = self.lines.iter_mut().find(|l| l.rid == *rid);
        if let Some(l) = l.filter(|l| matches!(l.state, State::Details(_))) {
            l.still = STILL_S;
        }
    }

    /// The lines whose file details are to be found now.
    pub fn looking(&self) -> Vec<Line> {
        let on = |l: &&Line| l.state == State::Details(false);
        self.lines.iter().filter(on).cloned().collect()
    }

    /// Its file details are of no use here (a name this system cannot store).
    pub fn fail(&mut self, rid: &Rid, why: Why) {
        if let Some(i) = self.at(rid) {
            if matches!(self.lines[i].state, State::Details(_) | State::Fetching(_)) {
                self.refuse(i, why);
            }
        }
    }

    /// The files that are being fetched for requests and are to be `warm` for it.
    pub fn to_warm(&self) -> Vec<(Id20, Vec<u32>)> {
        let of = |(h, m): (&[u8; 20], &Mark)| {
            let on = |f: &u32, a: &Asks| !a.back && !a.goes && coming(&self.lines, h, *f);
            let files = m.files.iter().filter(|(f, a)| on(f, a)).map(|(f, _)| *f);
            (Id20::new(*h), files.collect::<Vec<_>>())
        };
        let all = self.marks.iter().filter(|(_, m)| !m.remove).map(of);
        all.filter(|(_, f)| !f.is_empty()).collect()
    }

    /// Every torrent a request is about that has started, and every one with a mark: `measured` is told of them.
    pub fn hashes(&self) -> BTreeSet<[u8; 20]> {
        let live = self.lines.iter().filter(|l| l.live()).map(|l| l.hash.0);
        live.chain(self.marks.keys().copied()).collect()
    }

    /// Is this file of the torrent, or without one any of it, marked as asked for?
    pub fn marked(&self, hash: &Id20, file: Option<u32>) -> bool {
        let m = self.marks.get(&hash.0);
        m.is_some_and(|m| file.is_none_or(|f| m.brought || m.files.contains_key(&f)))
    }

    /// The pairs that asked for what is marked in a torrent, and whether nothing in it is the owner's.
    pub fn asked_by(&self, hash: &Id20) -> Option<(Vec<String>, bool)> {
        let m = self.marks.get(&hash.0)?;
        Some((m.who.iter().cloned().collect(), m.brought))
    }

    /// How many wait for the owner's answer, and how many started since he last looked.
    pub fn counts(&self) -> (usize, usize) {
        let n = |on: fn(&&Line) -> bool| self.lines.iter().filter(on).count();
        (n(|l| l.state == State::Wait), n(|l| l.fresh))
    }

    /// The owner looked at the list.
    pub fn seen(&mut self) {
        self.lines.iter_mut().for_each(|l| l.fresh = false);
    }

    /// Does the index say another last use of a marked torrent than was noted at the last save?
    pub fn stale(&self, last_used: impl Fn(&Id20) -> Option<u64>) -> bool {
        let moved = |(h, m): (&[u8; 20], &Mark)| m.used != last_used(&Id20::new(*h));
        !self.unsettled && self.marks.iter().any(moved)
    }

    /// Changes when something changed that the file must not lose: not with every byte that came.
    pub fn outline(&self) -> u64 {
        use std::hash::{Hash, Hasher};
        let mut o = std::collections::hash_map::DefaultHasher::new();
        for l in &self.lines {
            let s = words(l.state);
            (l.rid, s.0, s.1.filter(|w| *w != "held" && *w != "turn")).hash(&mut o);
            (l.fresh, l.answered, l.free, l.total).hash(&mut o);
        }
        for (at, l) in &self.withdrawn {
            (at, l.rid).hash(&mut o);
        }
        for (h, m) in &self.marks {
            (h, m.brought, m.remove, &m.who).hash(&mut o);
            for (f, a) in &m.files {
                (f, a.warm, a.back, a.goes, a.had, a.who.len()).hash(&mut o);
            }
        }
        self.stuck.hash(&mut o);
        o.finish()
    }

    /// The runner is about to add the torrent, or to use the one that is there. `indexed`: it is in the index
    /// already. Saved before anything is added. -> its hash; `None`: it is not its turn
    pub fn start(&mut self, rid: &Rid, indexed: bool) -> Option<Id20> {
        let i = self.at(rid)?;
        let l = &mut self.lines[i];
        let hash = l.hash;
        let waits = matches!(l.state, State::Line(_)) && !self.unsettled;
        if !waits || self.marks.get(&hash.0).is_some_and(Mark::undoing) {
            return None;
        }
        if l.free && !indexed {
            (l.free, l.state) = (false, State::Wait); // gone since: it would be downloaded
            return None;
        }
        l.state = State::Details(false);
        l.still = 0;
        if !indexed {
            let new = Mark {
                name: l.said.clone(),
                at: l.at,
                brought: true,
                remove: false,
                used: None,
                who: BTreeSet::new(),
                files: BTreeMap::new(),
            };
            self.marks.insert(hash.0, new);
        }
        if let Some(m) = self.marks.get_mut(&hash.0) {
            m.who.insert(l.pid.clone());
        }
        Some(hash)
    }

    /// The file details arrived: may it be fetched, and what goes for it?
    pub fn details(&mut self, rid: &Rid, d: &Details, r: &Room) -> Next {
        let Some(i) = self.at(rid) else {
            return Next::Nothing;
        };
        if self.unsettled || !matches!(self.lines[i].state, State::Details(_)) {
            return Next::Nothing;
        }
        if d.private {
            self.end(i, Why::Private, true);
            return Next::Ended;
        }
        let have: Vec<u64> = d.files.iter().map(|(_, have)| *have).collect();
        let hash = self.lines[i].hash;
        if !d.owners.is_empty() {
            self.taken_over(&hash, Some(&d.owners));
        }
        self.measured(&hash, &have);
        let l = &self.lines[i];
        let pid = l.pid.clone();
        let picked: Vec<u32> = match &l.files {
            Some(f) => f.clone(),
            None => (0..d.files.len() as u32).collect(),
        };
        if picked.is_empty() || picked.iter().any(|f| *f as usize >= d.files.len()) {
            self.refuse(i, Why::NoFiles);
            return Next::Ended;
        }
        let of = |f: &u32| {
            let (len, have) = d.files[*f as usize];
            (len, have.min(len))
        };
        // each file once: what it counts now, and what it will
        let old = self.marks.get(&hash.0);
        let brought = old.is_some_and(|m| m.brought);
        let mut new: BTreeMap<u32, Asks> = BTreeMap::new();
        let (mut total, mut there) = (0u64, 0u64);
        let (mut adds, mut writes, mut own_adds) = (0u64, 0u64, 0u64);
        for f in &picked {
            let (len, have) = of(f);
            total = total.saturating_add(len);
            there = there.saturating_add(have);
            let was = old.and_then(|m| m.files.get(f));
            let owners = d.owners.contains(f) || (!brought && have == len);
            if was.is_none() && owners {
                continue; // it is the owner's, whole or on its way
            }
            let own = d.alone.get(*f as usize).map_or(have, |a| have.min(*a));
            let had = was.map_or(if brought { 0 } else { own }, |a| a.had);
            let on = coming(&self.lines, &hash.0, *f);
            let all = len.saturating_sub(had);
            adds = adds.saturating_add(all - was.map_or(0, |a| a.bytes(on)).min(all));
            if !on {
                writes = writes.saturating_add(len - have);
            }
            let mine = was.filter(|a| a.who.contains(&pid));
            let counted = mine.map_or(0, |a| a.bytes(on));
            own_adds = own_adds.saturating_add(all - counted.min(all));
            let mut a = was.cloned().unwrap_or(Asks {
                len,
                had,
                shared: d.shared.get(*f as usize).map_or(0, |s| len.min(*s)),
                who: BTreeSet::new(),
                warm: false,
                back: false,
                goes: false,
                here: Some(have),
            });
            a.who.insert(pid.clone());
            new.insert(*f, a);
        }
        let l = &self.lines[i];
        // the owner said yes to a size; with no question there is nothing it could break
        let over = l.answered && l.len.is_some_and(|len| total > len);
        let used = self.used(&pid).saturating_add(own_adds);
        let id = hex(&hash.0);
        let need = Need {
            hash: &id,
            adds,
            writes,
            asked_fixed: self.asked_fixed(),
            own_coming: r.own_coming,
            asked_coming: self.asked_coming(),
            limit: r.limit,
            disk_free: r.disk_free,
        };
        let asked = self.asked_now();
        let now = |h: &str| Some(*asked.get(&Id20::new(unhex(h)?))?);
        let mut items = r.items.to_vec();
        for it in &mut items {
            it.asked = now(it.hash).unwrap_or(Asked::No);
        }
        // more of it than the cache's limit asks for would go for a disk that does not get freer by it
        let disk = Need {
            limit: u64::MAX,
            ..need
        };
        let for_disk = || asked_room(&items, &disk).is_none_or(|c| !c.is_empty());
        let clear = asked_room(&items, &need)
            .filter(|c| c.is_empty() || self.stuck.is_none() || !for_disk());
        self.lines[i].real = real_name(&d.name);
        self.lines[i].total = Some(total);
        let clear = match clear {
            Some(c) if !over && r.own_limit.is_none_or(|m| used <= m) => c,
            Some(_) if !over => {
                self.refuse(i, Why::Room);
                return Next::Ended;
            }
            _ => {
                self.refuse(i, Why::Full);
                return Next::Ended;
            }
        };
        let fetch: Vec<u32> = picked
            .iter()
            .copied()
            .filter(|f| of(f).0 > of(f).1)
            .collect();
        let l = &mut self.lines[i];
        l.done = there;
        if l.free && !fetch.is_empty() {
            (l.free, l.state) = (false, State::Wait); // not all of it is here any more
            return Next::Ended;
        }
        l.state = match fetch.is_empty() {
            true => State::There,
            false => State::Fetching(false),
        };
        (l.ran, l.still, l.came) = (0, 0, there);
        l.fresh |= !fetch.is_empty();
        if brought || !new.is_empty() {
            let m = self.marks.entry(hash.0).or_insert_with(|| Mark {
                name: String::new(),
                at: l.at,
                brought: false,
                remove: false,
                used: None,
                who: BTreeSet::new(),
                files: BTreeMap::new(),
            });
            m.name = l.real.clone().unwrap_or_else(|| l.said.clone());
            m.who.insert(pid);
            m.files.extend(new);
        }
        match fetch.is_empty() {
            true => Next::There,
            false => Next::Fetch {
                clear,
                files: fetch,
            },
        }
    }

    /// So much was cleared, and the disk, which says `free` now, did not get freer.
    pub fn not_freer(&mut self, free: u64, went: u64, now: u64) {
        let more = went.div_ceil(2).max(CLEARLY_MORE);
        self.stuck = Some(Stuck {
            free,
            more,
            at: now,
        });
    }

    /// Does a reading, or the time, end that?
    pub fn freer_now(&self, free: u64, now: u64) -> bool {
        let over =
            |s: Stuck| now.abs_diff(s.at) >= STUCK_S || free >= s.free.saturating_add(s.more);
        self.stuck.is_some_and(over)
    }

    pub fn freer(&mut self) {
        self.stuck = None;
    }

    /// It ends before anything was fetched for it. What earlier requests left here stays.
    fn refuse(&mut self, i: usize, why: Why) {
        let m = self.marks.get(&self.lines[i].hash.0);
        let fresh = m.is_some_and(|m| m.files.is_empty());
        self.end(i, why, fresh);
    }

    /// The files the runner is about to turn from `stream` to `warm`. Saved before it does.
    pub fn made_warm(&mut self, hash: &Id20, files: &[u32]) {
        if let Some(m) = self.marks.get_mut(&hash.0) {
            for f in files {
                if let Some(a) = m.files.get_mut(f) {
                    a.warm = true;
                }
            }
        }
    }

    /// All files of a torrent that requests made warm (for `cache::unasked`).
    pub fn warm_files(&self, hash: &Id20) -> Vec<u32> {
        let m = self.marks.get(&hash.0);
        let on = m.into_iter().flat_map(|m| &m.files).filter(|(_, a)| a.warm);
        on.map(|(f, _)| *f).collect()
    }

    /// How much of each file of a torrent is here now, a kept one whole. Told for every torrent that is in
    /// `asked_now` or fetched for a line, and only while the engine knows (never for one that is being checked).
    pub fn measured(&mut self, hash: &Id20, have: &[u64]) {
        if have.is_empty() {
            return;
        }
        if let Some(m) = self.marks.get_mut(&hash.0) {
            for (f, a) in &mut m.files {
                a.here = have.get(*f as usize).copied().or(a.here);
            }
        }
        for l in self.lines.iter_mut().filter(|l| l.hash == *hash) {
            let (State::Fetching(_), Some(total)) = (l.state, l.total) else {
                continue;
            };
            let of = have.iter().enumerate();
            let mine = of.filter(|(f, _)| l.wants_file(*f as u32));
            let done = mine.fold(0u64, |s, (_, b)| s.saturating_add(*b));
            l.done = done.min(total);
            if l.done == total {
                l.state = State::There;
            }
        }
        self.tidy(hash);
    }

    /// Marks of files of which nothing is here and nobody wants anything.
    fn tidy(&mut self, hash: &Id20) {
        let Some(m) = self.marks.get_mut(&hash.0) else {
            return;
        };
        let lines = &self.lines;
        m.files.retain(|f, a| {
            a.back || a.goes || a.bytes(false) > 0 || wanted(lines, &hash.0, *f, None)
        });
        if m.files.is_empty() && !m.remove {
            if !m.brought {
                self.marks.remove(&hash.0);
            } else if !lines.iter().any(|l| l.hash == *hash && l.live()) {
                m.remove = true; // an empty place in the index, that nobody asked for any more
            }
        }
    }

    /// Line `i` ends. What another request still wants stays for that one. `data`: of the rest, the data goes;
    /// without it, it stays, with its mark. A file the owner had a part of is only given back.
    fn end(&mut self, i: usize, why: Why, data: bool) {
        self.lines[i].state = State::No(why);
        let hash = self.lines[i].hash;
        let alone = !self.lines.iter().any(|l| l.hash == hash && l.live());
        let Some(m) = self.marks.get_mut(&hash.0) else {
            return;
        };
        if data && m.brought && alone {
            m.remove = true;
        } else {
            for (f, a) in &mut m.files {
                if self.lines[i].wants_file(*f) && !wanted(&self.lines, &hash.0, *f, Some(i)) {
                    a.back |= a.warm;
                    a.goes |= data && a.had == 0;
                }
            }
        }
        self.tidy(&hash);
    }

    /// The asker takes a request of its own back. Nothing for another pair's line, or for none. The owner still sees
    /// it for `WITHDRAWN_S`: a device that asks and takes back can tell what is here.
    pub fn drop_own(&mut self, pid: &str, rid: &Rid, now: u64) -> bool {
        let Some(i) = self.at(rid).filter(|i| self.lines[*i].pid == pid) else {
            return false;
        };
        self.stop(i, Why::Removed);
        let mut l = self.lines.remove(i);
        l.state = State::No(Why::Withdrawn);
        l.fresh = false;
        // the same one again: once, as it was last
        let same = |o: &Line| o.pid == l.pid && o.hash == l.hash && o.files == l.files;
        self.withdrawn.retain(|(_, o)| !same(o));
        let mine = self.withdrawn.iter().filter(|(_, o)| o.pid == pid).count();
        if mine >= WITHDRAWN {
            let old = self.withdrawn.iter().position(|(_, o)| o.pid == pid);
            old.map(|i| self.withdrawn.remove(i));
        }
        self.withdrawn.push((now, l));
        true
    }

    /// End what has not ended; what is whole stays as it is.
    fn stop(&mut self, i: usize, why: Why) {
        match self.lines[i].state {
            State::There | State::No(_) => {}
            State::Wait | State::Line(_) => self.lines[i].state = State::No(why),
            State::Details(_) => self.refuse(i, why),
            State::Fetching(_) => self.end(i, why, false),
        }
    }

    /// The owner removes a request. `data`: what was fetched for it goes too; else its files go back to `stream`
    /// and what is there stays in the cache, as asked for.
    pub fn remove(&mut self, rid: &Rid, data: bool) {
        let Some(i) = self.at(rid) else {
            return;
        };
        match self.lines[i].state {
            State::Wait | State::Line(_) | State::Details(_) => self.stop(i, Why::Removed),
            State::Fetching(_) | State::There => self.end(i, Why::Removed, data),
            State::No(w) if data => self.end(i, w, true),
            State::No(_) => {}
        }
    }

    /// The owner removes what requests that are in no book any more left of a torrent.
    pub fn remove_left(&mut self, hash: &Id20) {
        let Some(m) = self.marks.get_mut(&hash.0) else {
            return;
        };
        let live = self.lines.iter().any(|l| l.hash == *hash && l.live());
        m.remove |= m.brought && !live;
        if !m.remove {
            for (f, a) in &mut m.files {
                if a.had == 0 && !wanted(&self.lines, &hash.0, *f, None) {
                    (a.goes, a.back) = (true, a.back || a.warm);
                }
            }
        }
    }

    /// The cache cleared a torrent, or its data was deleted, and its files are `stream` again. One that was brought
    /// here leaves the index too.
    pub fn cleared(&mut self, hash: &Id20) {
        let of = |l: &&mut Line| l.hash == *hash && l.live();
        for l in self.lines.iter_mut().filter(of) {
            l.state = State::No(Why::Cleared);
        }
        if let Some(m) = self.marks.get_mut(&hash.0) {
            m.files.clear();
            self.tidy(hash);
        }
    }

    /// The cache wants room and the pick named only the asked files of a torrent (`Go::asked_only`): they go, and
    /// the owner's stay.
    pub fn clear_asked(&mut self, hash: &Id20) {
        let Some(m) = self.marks.get(&hash.0) else {
            return;
        };
        let alone: Vec<u32> = m
            .files
            .iter()
            .filter(|(_, a)| a.had == 0)
            .map(|(f, _)| *f)
            .collect();
        for i in 0..self.lines.len() {
            let l = &self.lines[i];
            if l.hash == *hash && l.live() && alone.iter().any(|f| l.wants_file(*f)) {
                self.end(i, Why::Cleared, true);
            }
        }
        self.remove_left(hash);
    }

    /// The owner made these files his own: he kept, warmed or played them (also where nothing changes in the index,
    /// as when he warms what a request had made warm), or changed them. `None`: all of the torrent, as when he adds
    /// it to the library. From now on the torrent is his; other files of it that were asked for stay marked.
    pub fn taken_over(&mut self, hash: &Id20, files: Option<&[u32]>) {
        if let Some(m) = self.marks.get_mut(&hash.0) {
            (m.brought, m.remove) = (false, false);
            m.files.retain(|f, _| files.is_some_and(|t| !t.contains(f)));
            if m.files.is_empty() {
                self.marks.remove(&hash.0);
            }
        }
    }

    /// The owner set these files back to `stream`: what was being fetched of them for a request stops, and is not
    /// taken up again.
    pub fn owner_stopped(&mut self, hash: &Id20, files: &[u32]) {
        for i in 0..self.lines.len() {
            let l = &self.lines[i];
            let on = l.hash == *hash && matches!(l.state, State::Fetching(_));
            if on && files.iter().any(|f| l.wants_file(*f)) {
                self.stop(i, Why::Removed);
            }
        }
        self.taken_over(hash, Some(files));
    }

    /// The pair may not ask any more. `removed`: there is no such pair any more either. Nothing of it waits or runs
    /// from now on; what is whole stays in the cache, with its mark.
    pub fn forget_pair(&mut self, pid: &str, removed: bool) {
        self.asks.remove(pid);
        for i in 0..self.lines.len() {
            if self.lines[i].pid == pid {
                self.stop(i, Why::Off);
            }
        }
        if removed {
            self.lines.retain(|l| l.pid != pid);
            self.withdrawn.retain(|(_, l)| l.pid != pid);
            for m in self.marks.values_mut() {
                m.who.remove(pid);
                for a in m.files.values_mut() {
                    a.who.remove(pid);
                }
            }
        }
    }

    /// Once at a start, before anything else. An older bridge, which knows nothing of this book, may have run since
    /// it was saved: a torrent whose last use is not the one noted then is the owner's, and so are the files he
    /// keeps. In doubt it is his. So whoever adds a torrent for a request, or moves the last use of one that is in
    /// `asked_now`, saves the book after it, or the next start takes that for an older bridge's doing.
    /// `index`: what the index says of a torrent, `None` when it is not there. `may`: the pairs that may ask
    /// (`Nearby::fetching`), `all`: every pair there is; a crash may lie between a change to those and to this book.
    pub fn settle(
        &mut self,
        may: &[String],
        all: &[String],
        index: impl Fn(&Id20) -> Option<Indexed>,
    ) {
        if std::mem::take(&mut self.unsettled) {
            let mut lost = HashSet::new();
            for h in self.marks.keys().copied().collect::<Vec<_>>() {
                let hash = Id20::new(h);
                let used = self.marks[&h].used;
                match index(&hash) {
                    Some(i) if used == Some(i.last_used) => {
                        if !i.kept.is_empty() {
                            self.taken_over(&hash, Some(&i.kept));
                        }
                    }
                    Some(_) => {
                        self.taken_over(&hash, None);
                        lost.insert(hash);
                    }
                    None => {
                        self.marks.remove(&h);
                    }
                }
            }
            for l in &mut self.lines {
                let gone = index(&l.hash).is_none();
                match l.state {
                    // looked at from the beginning, beside what is the owner's by now
                    State::Details(_) | State::Fetching(_) if gone || lost.contains(&l.hash) => {
                        l.state = State::Line(Wait2::Turn);
                    }
                    State::There if gone => l.state = State::No(Why::Cleared),
                    _ => {}
                }
            }
        }
        let who = |m: &Mark| m.who.iter().cloned().collect::<Vec<_>>();
        let mut pids: BTreeSet<String> = self.marks.values().flat_map(who).collect();
        pids.extend(self.lines.iter().map(|l| l.pid.clone()));
        pids.extend(self.withdrawn.iter().map(|(_, l)| l.pid.clone()));
        for pid in pids.iter().filter(|p| !may.contains(p)) {
            self.forget_pair(pid, !all.contains(pid));
        }
    }

    /// Time passes: held or not, questions nobody answered, torrents without file details, and what is beyond
    /// `KEPT`. `paused`: torrents in which the owner holds a file that is being fetched for a request.
    pub fn tick(&mut self, now: u64, held: bool, paused: &HashSet<Id20>) {
        let past = now.saturating_sub(self.ticked.replace(now).unwrap_or(now));
        let past = past.min(TICK_MAX_S);
        self.withdrawn.retain_mut(|(at, _)| {
            *at = (*at).min(now); // the clock was ahead
            now - *at < WITHDRAWN_S
        });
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
                State::Fetching(h) => {
                    let was = std::mem::replace(h, held || paused.contains(&l.hash));
                    if l.done > l.came {
                        (l.came, l.still) = (l.done, 0);
                    } else if !*h {
                        // after a pause that was not its fault it has the whole time again
                        l.still = if was { 0 } else { l.still + past };
                    }
                }
                State::Details(h) => {
                    let was = std::mem::replace(h, held);
                    if !held && !was {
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
            self.refuse(i, Why::NoDetails);
        }
        self.trim(KEPT);
    }

    /// Torrents that were brought here and that no line stands for any more: at most `kept` of the same devices.
    /// The oldest go, with their data. A mark is never forgotten while its bytes are here.
    fn trim(&mut self, kept: usize) {
        let live: HashSet<[u8; 20]> = self
            .lines
            .iter()
            .filter(|l| l.live())
            .map(|l| l.hash.0)
            .collect();
        let mut left: Vec<_> = self
            .marks
            .iter_mut()
            .filter(|(h, m)| m.brought && !m.remove && !live.contains(*h))
            .collect();
        left.sort_by_key(|(h, m)| (std::cmp::Reverse(m.at), **h));
        let mut n: HashMap<Option<String>, usize> = HashMap::new();
        for (_, m) in left {
            let n = n.entry(m.who.first().cloned()).or_default();
            *n += 1;
            m.remove = *n > kept;
        }
    }

    /// Everything that is still to be undone, one for each torrent.
    pub fn pending(&self) -> Vec<Undo> {
        let all = self.marks.keys();
        all.filter_map(|h| self.pending_of(&Id20::new(*h)))
            .collect()
    }

    /// What is to be undone in this torrent now.
    pub fn pending_of(&self, hash: &Id20) -> Option<Undo> {
        let m = self.marks.get(&hash.0);
        let m = m.filter(|m| !self.unsettled && m.undoing())?;
        let of = |is: fn(&Asks) -> bool| {
            let f = m.files.iter().filter(|(_, a)| !m.remove && is(a));
            f.map(|(f, _)| *f).collect()
        };
        Some(Undo {
            hash: *hash,
            back: of(|a| a.back),
            clear: of(|a| a.goes),
            remove: m.remove,
        })
    }

    /// The data of these files cannot go alone on this disk. It stays, still as asked for, and nobody counts on it as
    /// room any more.
    pub fn stays(&mut self, hash: &Id20, files: &[u32]) {
        if let Some(m) = self.marks.get_mut(&hash.0) {
            for (_, a) in m.files.iter_mut().filter(|(f, _)| files.contains(f)) {
                (a.goes, a.shared) = (false, a.len);
            }
        }
    }

    /// An `Undo` was carried out.
    pub fn undone(&mut self, u: &Undo) {
        let Some(m) = self.marks.get_mut(&u.hash.0) else {
            return;
        };
        if u.remove {
            self.marks.remove(&u.hash.0);
            return;
        }
        for f in &u.back {
            if let Some(a) = m.files.get_mut(f) {
                (a.back, a.warm) = (false, false);
            }
        }
        // but for what stays (`stays`)
        m.files.retain(|f, a| !(a.goes && u.clear.contains(f)));
        self.tidy(&u.hash);
    }

    /// The bytes that count against a pair's own limit: each file it asked for once.
    pub fn used(&self, pid: &str) -> u64 {
        self.sum(|_, _, a| a.who.contains(pid))
    }

    /// The asked bytes of the files `which` picks, those on their way at their full size.
    fn sum(&self, which: impl Fn(&[u8; 20], &Mark, &Asks) -> bool) -> u64 {
        let mut s = 0u64;
        for (h, m) in &self.marks {
            for (f, a) in m.files.iter().filter(|(_, a)| which(h, m, a)) {
                s = s.saturating_add(a.bytes(coming(&self.lines, h, *f)));
            }
        }
        s
    }

    /// The asked bytes that cannot be cleared now (`Need::asked_fixed`): of torrents that run, and of files that the
    /// owner had a part of.
    pub fn asked_fixed(&self) -> u64 {
        let run = self.running();
        self.sum(|h, m, a| run.contains(&Id20::new(*h)) || (!m.brought && a.had > 0))
    }

    /// What asked downloads still have to fetch.
    pub fn asked_coming(&self) -> u64 {
        let mut s = 0u64;
        for (h, m) in &self.marks {
            for (f, a) in &m.files {
                if coming(&self.lines, h, *f) {
                    s = s.saturating_add(a.len.saturating_sub(a.here.unwrap_or(0)));
                }
            }
        }
        s
    }

    /// What `CacheItem::asked` says of each torrent; one that is missing here is the owner's.
    pub fn asked_now(&self) -> HashMap<Id20, Asked> {
        let mut run: HashMap<Id20, u64> = HashMap::new();
        for l in self.lines.iter().filter(|l| self.runs(l)) {
            // the oldest request for it that still runs decides
            let at = run.entry(l.hash).or_insert(l.at);
            *at = l.at.min(*at);
        }
        let of = |(h, m): (&[u8; 20], &Mark)| {
            let hash = Id20::new(*h);
            let run = run.get(&hash).copied();
            let sum = |of: fn(&Asks) -> u64| {
                let f = m.files.values();
                f.fold(0u64, |s, a| s.saturating_add(of(a)))
            };
            let asked = match (m.brought, run) {
                (true, Some(at)) => Asked::Running { at },
                (true, None) => Asked::Done,
                (false, run) => Asked::Part {
                    bytes: sum(|a| a.bytes(false)),
                    alone: sum(Asks::frees),
                    run,
                },
            };
            (hash, asked)
        };
        self.marks.iter().map(of).collect()
    }

    /// The torrents a list leaves out. `pid`: the pair that reads it; `None`: anybody else, a link's guest too.
    pub fn hidden_from(&self, pid: Option<&str>) -> HashSet<Id20> {
        let sees = |m: &Mark| pid.is_some_and(|p| m.who.contains(p));
        let on = self.marks.iter().filter(|(_, m)| m.brought && !sees(m));
        on.map(|(h, _)| Id20::new(*h)).collect()
    }

    /// A pair's own book, as it is sealed for it. Nothing in it is about another pair, the owner's things, or why
    /// nothing runs here.
    pub fn book(&self, pid: &str, ask: bool, own_limit: Option<u64>) -> Value {
        let mine = self.lines.iter().filter(|l| l.pid == pid);
        let wants: Vec<Value> = mine
            .map(|l| {
                let (state, why) = words(l.state);
                json!({ "rid": hex(&l.rid), "h": hex(&l.hash.0), "n": shown(l), "f": l.files, "at": l.at,
                        "state": state, "why": why, "done": l.done, "total": l.total })
            })
            .collect();
        let room =
            own_limit.map(|of| json!({ "of": of, "left": of.saturating_sub(self.used(pid)) }));
        json!({ "v": 1, "ask": ask, "room": room, "wants": wants })
    }

    /// Everything asked of this bridge, for its owner, and in `left` the torrents with something in them that was
    /// asked for by a request that is in no book any more. `names`: a pair's name, if there is such a pair.
    pub fn owners_view(&self, names: &dyn Fn(&str) -> Option<String>) -> Value {
        let wants: Vec<Value> = self
            .lines
            .iter()
            .chain(self.withdrawn.iter().map(|(_, l)| l))
            .map(|l| {
                let (state, why) = words(l.state);
                // what is left of one that was taken back is in `left`
                let here = l.state != State::No(Why::Withdrawn) && self.any_marked(l);
                let run = matches!(l.state, State::Fetching(_) | State::There);
                json!({ "rid": hex(&l.rid), "pid": l.pid, "who": names(&l.pid), "h": hex(&l.hash.0),
                        "said": l.said, "real": l.real, "len": l.len, "at": l.at, "state": state,
                        "why": why, "done": l.done, "total": l.total, "taken": run && !here,
                        "here": here, "new": l.fresh })
            })
            .collect();
        let left = |(h, m): (&[u8; 20], &Mark)| {
            let hash = Id20::new(*h);
            let mut on = self.lines.iter().filter(|l| l.hash == hash);
            let own = m
                .files
                .keys()
                .any(|f| !on.clone().any(|l| l.wants_file(*f)));
            let bytes = m
                .files
                .values()
                .fold(0u64, |s, a| s.saturating_add(a.bytes(false)));
            let show = own || (m.files.is_empty() && on.next().is_none());
            show.then(|| json!({ "h": hex(h), "n": m.name, "bytes": bytes }))
        };
        let left: Vec<Value> = self.marks.iter().filter_map(left).collect();
        let (wait, new) = self.counts();
        json!({ "wait": wait, "new": new, "wants": wants, "left": left })
    }

    // ---- <data>/wants.json ----

    pub fn file_bytes(&self) -> Vec<u8> {
        let lines: Vec<Stored> = self.lines.iter().map(Stored::of).collect();
        let marks: BTreeMap<String, &Mark> = self.marks.iter().map(|(h, m)| (hex(h), m)).collect();
        let gone = self.withdrawn.iter().map(|(at, l)| (*at, Stored::of(l)));
        let gone: Vec<(u64, Stored)> = gone.collect();
        let v = json!({ "v": VERSION, "lines": lines, "withdrawn": gone, "marks": marks, "stuck": self.stuck });
        serde_json::to_vec(&v).unwrap_or_default()
    }

    /// Read back a file this module wrote; everything in it is checked again.
    pub fn parse_file(b: &[u8]) -> Result<Wants, String> {
        #[derive(Deserialize)]
        struct File {
            v: u64,
            lines: Vec<Stored>,
            withdrawn: Vec<(u64, Stored)>,
            marks: BTreeMap<String, Mark>,
            stuck: Option<Stuck>,
        }
        let f: File = serde_json::from_slice(b).map_err(|_| "not a book of requests")?;
        if f.v != VERSION {
            return Err("written by another version".into());
        }
        let lines: Option<Vec<Line>> = f.lines.into_iter().map(Stored::line).collect();
        let lines = lines.ok_or("bad line")?;
        let gone = f.withdrawn.into_iter();
        let gone: Option<Vec<(u64, Line)>> = gone.map(|(at, l)| Some((at, l.line()?))).collect();
        let withdrawn = gone.ok_or("bad line")?;
        let back = |l: &Line| l.state == State::No(Why::Withdrawn);
        if lines.iter().any(back) || !withdrawn.iter().all(|(_, l)| back(l)) {
            return Err("a line in the wrong place".into());
        }
        let mut rids = HashSet::new();
        if !lines.iter().all(|l| rids.insert(l.rid)) {
            return Err("one line twice".into());
        }
        let mark = |(h, m): (String, Mark)| {
            let pids = |who: &BTreeSet<String>| who.iter().all(|p| crate::nearby::pid_ok(p));
            let file = |a: &Asks| pids(&a.who) && a.had <= a.len && a.shared <= a.len;
            let ok = name_ok(&m.name) && pids(&m.who) && m.files.values().all(file);
            ok.then_some((unhex(&h)?, m))
        };
        let marks: Option<BTreeMap<[u8; 20], Mark>> = f.marks.into_iter().map(mark).collect();
        Ok(Wants {
            lines,
            withdrawn,
            marks: marks.ok_or("bad mark")?,
            stuck: f.stuck,
            unsettled: true,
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
    ran: u64,
    free: bool,
    fresh: bool,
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
            ran: l.ran,
            free: l.free,
            fresh: l.fresh,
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
            ran: self.ran,
            free: self.free,
            fresh: self.fresh,
            turns: 0,
            still: 0,
            came: self.done,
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

    fn none() -> HashSet<Id20> {
        HashSet::new()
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
            alone: vec![],
            shared: vec![],
            owners: vec![],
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
        let now = 1_000_000 + 86_400 * (w.lines.len() + w.marks.len()) as u64;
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
        w.made_warm(&id(n), &[0]);
        r
    }

    fn there(w: &mut Wants, pid: &str, n: u32, len: u64) -> Rid {
        let r = fetching(w, pid, n, len);
        w.measured(&id(n), &[len]);
        assert_eq!(state(w, &r), State::There);
        r
    }

    fn state(w: &Wants, r: &Rid) -> State {
        w.line(r).unwrap().state
    }

    fn undo(n: u32, back: &[u32], clear: &[u32], remove: bool) -> Undo {
        Undo {
            hash: id(n),
            back: back.to_vec(),
            clear: clear.to_vec(),
            remove,
        }
    }

    /// The runner does all that is to be undone.
    fn do_it(w: &mut Wants) {
        for _ in 0..2 {
            // a torrent of which nothing is left goes after its files
            for u in w.pending() {
                w.undone(&u);
            }
        }
        assert!(w.pending().is_empty());
    }

    fn some(n: u32, f: &[u32]) -> Want {
        Want {
            files: Some(f.to_vec()),
            ..want(n)
        }
    }

    /// Asked for these files of a torrent of the owner's, of which `d` is here. -> its line, being fetched
    fn beside(w: &mut Wants, pid: &str, n: u32, f: &[u32], d: &[(u64, u64)]) -> Rid {
        let now = 1_000_000 + 86_400 * (w.lines.len() + w.marks.len()) as u64;
        let r = listed(w.ask(pid, some(n, f), &Known::default(), false, now));
        w.start(&r, true).unwrap();
        let Next::Fetch { files, .. } = w.details(&r, &files(d), &room(u64::MAX)) else {
            panic!()
        };
        w.made_warm(&id(n), &files);
        r
    }

    /// `bytes` in files with nothing of the owner's in them, none of them being fetched.
    fn part(bytes: u64) -> Asked {
        Asked::Part {
            bytes,
            alone: bytes,
            run: None,
        }
    }

    /// The last use the index has for everything, until something moves it.
    const USED: u64 = 100;

    fn untouched(_: &Id20) -> Option<Indexed> {
        Some(Indexed {
            last_used: USED,
            kept: vec![],
        })
    }

    /// What a save writes.
    fn saved(w: &Wants) -> Vec<u8> {
        let mut w = w.clone();
        w.note(|h| untouched(h).map(|i| i.last_used));
        w.file_bytes()
    }

    /// The book as a restart reads it, with nothing used since and every pair as it was.
    fn again(w: &Wants) -> Wants {
        let bytes = saved(w);
        let mut back = Wants::parse_file(&bytes).unwrap();
        assert!(back.pending().is_empty() && back.next_to_start(false).is_empty());
        back.note(|_| Some(USED + 1));
        assert_eq!(
            back.file_bytes(),
            bytes,
            "not settled: it keeps what it noted"
        );
        let pids: Vec<String> = ["a", "b", "c"].map(|p| format!("p000000{p}")).into();
        back.settle(&pids, &pids, untouched);
        assert_eq!(saved(&back), bytes);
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

    const LOOK: &[u8] = br#"{"v":1,"op":"look"}"#;

    /// The same request at the two doors: neither its MAC, its body nor its answer passes at the other.
    #[test]
    fn nothing_made_for_one_door_opens_at_the_other() {
        let (s, r, body) = sent();
        let other = Request {
            door: Door::Sync,
            ..r
        };
        assert!(!other.tag_ok(&s, &r.tag(&s)));
        assert_eq!(other.open_body(&s, &body), None);
        let a = r.seal_answer(&s, 200, &json!({ "v": 1 })).unwrap();
        assert_eq!(other.open_answer(&s, 200, &a), None);
        // each has its own size
        let big = vec![0; SEAL_EXTRA + BODY_MAX + 1];
        let q = query(&r, "00");
        assert!(Request::parse(Door::Want, A, Some(&q), &big).is_none());
        assert!(Request::parse(Door::Sync, A, Some(&q), &big).is_some());
        let big = vec![0; SEAL_EXTRA + Door::Sync.body_max() + 1];
        assert!(Request::parse(Door::Sync, A, Some(&q), &big).is_none());
    }

    fn sent() -> ([u8; 32], Request, Vec<u8>) {
        let s = [9; 32];
        let pid = Pid::parse(A).unwrap();
        let (r, body) = seal_request(Door::Want, &s, pid, [1; 8], 5, LOOK).unwrap();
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
        let (got, tag) = Request::parse(Door::Want, A, Some(&query(&r, &m)), &body).unwrap();
        assert_eq!((got, &tag), (r, &m));
        assert!(got.tag_ok(&s, &unhex::<32>(&tag).unwrap()));
        let plain = got.open_body(&s, &body).unwrap();
        assert_eq!(parse_op(&plain), Some(Op::Look));
    }

    #[test]
    fn a_request_out_of_its_form_is_refused() {
        let (_, r, body) = sent();
        let q = query(&r, "00");
        let parse =
            |pid: &str, q: &str, b: &[u8]| Request::parse(Door::Want, pid, Some(q), b).is_some();
        assert!(parse(A, &q, &body));
        assert!(!parse("p00", &q, &body));
        assert!(Request::parse(Door::Want, A, None, &body).is_none());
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
        assert!(
            seal_request(Door::Want, &[9; 32], pid, [1; 8], 5, &[b' '; BODY_MAX + 1]).is_none()
        );
    }

    #[test]
    fn the_mac_covers_the_body() {
        let (s, r, mut body) = sent();
        let m = hex(&r.tag(&s));
        for i in [0, 12, body.len() - 1] {
            body[i] ^= 1;
            let (got, _) = Request::parse(Door::Want, A, Some(&query(&r, &m)), &body).unwrap();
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
            door: Door::Want,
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
        assert_eq!(w.answer(&no, false), Next::Ended);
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
            w.measured(&id(n), &[50 * GB]);
        }
        assert_eq!(w.used(A), 200 * 50 * GB);
        assert_eq!(w.lines.len(), LINES);
        assert!(w.lines.iter().all(|l| l.state == State::There));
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
        w.drop_own(A, &r[0], 5);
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
        let mut go = |pid, n, now| w.ask(pid, want(n), &Known::default(), false, now);
        for n in 0..30 {
            listed(go(A, n, 100));
        }
        assert_eq!(go(A, 30, 159), Taken::Busy(Busy::Burst));
        // what is listed already is no new one, at the limit and before it
        for n in 0..30 {
            listed(go(A, n, 159));
        }
        listed(go(B, 30, 159));
        for n in 30..60 {
            listed(go(A, n, 160));
            listed(go(A, 30, 160));
        }
        assert_eq!(go(A, 60, 160), Taken::Busy(Busy::Burst));
        listed(go(A, 60, 50)); // the clock was set back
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
        w.measured(&id(0), &[1]);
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
        assert!(w.drop_own(A, &a, 5) && w.pending().is_empty());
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
        assert_eq!(w.details(&r, &d, &room(9)), Next::Ended);
        assert_eq!(w.pending(), [undo(1, &[], &[], true)]);
        let l = w.line(&r).unwrap();
        assert_eq!(l.state, State::No(Why::Private));
        assert!(l.real.is_none(), "nothing of it is kept");
        do_it(&mut w);
        assert!(w.asked_now().is_empty());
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
            let next = w.details(&r, &files(d), &room(9));
            assert_eq!(next, Next::Ended);
            assert_eq!(w.pending(), [undo(1, &[], &[], true)]);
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
        assert_eq!(other.details(&r, &d, &own(99)), Next::Ended);
        assert_eq!(other.pending(), [undo(3, &[], &[], true)]);
        assert_eq!(state(&other, &r), State::No(Why::Room));
        assert_eq!(other.used(A), 60);
        let left = &other.book(A, true, Some(100))["room"];
        assert_eq!(left, &json!({ "of": 100, "left": 40 }));
    }

    #[test]
    fn a_disk_that_did_not_get_freer_holds_for_every_request() {
        let film = CacheItem {
            hash: "0a",
            bytes: 40,
            last_used: 1,
            pinned: false,
            watched: true,
            asked: Asked::No,
            saving: false,
        };
        let items = [film];
        let free = |disk: u64, limit| Room {
            items: &items,
            disk_free: Some(disk),
            ..room(limit)
        };
        let next = |w: &Wants, pid: &str, r: &Room| {
            let mut w = w.clone();
            let rid = ask(&mut w, pid, 1);
            w.start(&rid, false);
            let n = w.details(&rid, &files(&[(30, 0)]), r);
            (matches!(n, Next::Fetch { .. }), state(&w, &rid))
        };
        const FULL: (bool, State) = (false, State::No(Why::Full));
        const GOES: (bool, State) = (true, State::Fetching(false));
        let short = free(crate::cache::DISK_MARGIN, u64::MAX);
        let mut w = Wants::default();
        assert_eq!(next(&w, A, &short), GOES, "the film goes for it");
        let was = w.outline();
        w.not_freer(1000, 40, 5000);
        assert_ne!(w.outline(), was, "so it is saved");
        let w = again(&w);
        for pid in [A, B] {
            assert_eq!(next(&w, pid, &short), FULL);
        }
        // the cache's own limit needs no freer disk, and what fits needs nothing at all
        let wide = crate::cache::DISK_MARGIN + 30;
        assert_eq!(next(&w, A, &free(wide, 50)), GOES);
        assert_eq!(next(&w, A, &free(wide - 1, 50)), FULL, "both");
        assert_eq!(next(&w, A, &free(wide, u64::MAX)), GOES);
        // it ends with clearly more room, or after a day
        let more = 1000 + CLEARLY_MORE;
        assert!(!w.freer_now(more - 1, 5000 + STUCK_S - 1));
        assert!(w.freer_now(more, 5000) && w.freer_now(0, 5000 + STUCK_S));
        assert!(w.freer_now(0, 5000 + 9 * STUCK_S));
        let mut large = w.clone();
        large.not_freer(1000, 4 * CLEARLY_MORE, 5000);
        assert!(!large.freer_now(more, 5000) && large.freer_now(more + CLEARLY_MORE, 5000));
        let mut w = w;
        w.freer();
        assert_eq!(next(&w, A, &short), GOES);
        assert!(!w.freer_now(u64::MAX, u64::MAX));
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
                let clear = vec![Go {
                    hash: "0a".into(),
                    asked_only: false,
                }];
                assert_eq!(
                    next,
                    Next::Fetch {
                        clear,
                        files: vec![0]
                    }
                );
            } else {
                assert!(matches!(next, Next::Ended));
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
        assert!(matches!(next, Next::Ended));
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
        assert_eq!((l.done, l.total), (7, Some(15)));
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
        w.tick(1, true, &none());
        assert!(w.next_to_start(true).is_empty());
        assert_eq!(state(&w, &r), State::Line(Wait2::Held));
        assert_eq!(state(&w, &det), State::Details(true));
        assert_eq!(state(&w, &run), State::Fetching(true));
        let b = w.book(A, false, None);
        for l in b["wants"].as_array().unwrap() {
            assert_eq!(l["why"], "held", "one word, whatever the reason");
        }
        w.tick(2, false, &none());
        assert_eq!(state(&w, &r), State::Line(Wait2::Turn));
        assert_eq!(state(&w, &run), State::Fetching(false));
        assert_eq!(w.next_to_start(false), [r]);
    }

    #[test]
    fn an_unanswered_question_expires() {
        let mut w = Wants::default();
        let r = listed(w.ask(A, want(1), &Known::default(), true, 100));
        w.tick(100 + ANSWER_WITHIN_S - 1, false, &none());
        assert_eq!(state(&w, &r), State::Wait);
        w.tick(100 + ANSWER_WITHIN_S, false, &none());
        assert_eq!(state(&w, &r), State::No(Why::Expired));
        // asked while the clock was a year ahead: a week from now on
        let r = listed(w.ask(A, want(2), &Known::default(), true, 40_000_000));
        w.tick(200, true, &none());
        w.tick(200 + ANSWER_WITHIN_S, true, &none());
        assert_eq!(state(&w, &r), State::No(Why::Expired));
    }

    #[test]
    fn no_details_in_30_minutes_ends_it() {
        let mut w = Wants::default();
        let r = ask(&mut w, A, 1);
        w.start(&r, false);
        w.tick(0, false, &none());
        for t in 1..=100 {
            w.tick(t * 60, true, &none()); // held: it does not count
        }
        w.tick(1_000_000, false, &none()); // held until now
        w.tick(1_500_000, false, &none()); // the computer slept: a minute at most
        for t in 1..29 {
            w.tick(1_500_000 + t * 60, false, &none());
            assert!(w.pending().is_empty());
        }
        w = again(&w);
        w.tick(2_000_000, false, &none());
        assert_eq!(state(&w, &r), State::Details(false), "29 minutes");
        w.tick(2_000_060, false, &none());
        assert_eq!(state(&w, &r), State::No(Why::NoDetails));
        w.tick(2_000_061, false, &none());
        assert_eq!(w.pending(), [undo(1, &[], &[], true)], "until it is done");
    }

    // ---- ending ----

    #[test]
    fn drop_only_ones_own() {
        let mut w = Wants::default();
        let r = fetching(&mut w, A, 1, 5);
        let before = w.lines.clone();
        assert!(!w.drop_own(B, &r, 5) && !w.drop_own(A, &[0; 8], 5));
        assert_eq!(w.lines, before);
        assert!(w.drop_own(A, &r, 5) && w.lines.is_empty());
    }

    #[test]
    fn the_owner_sees_what_was_taken_back_for_a_day_and_the_asker_never() {
        let mut w = Wants::default();
        let r = there(&mut w, A, 1, 5);
        assert!(w.drop_own(A, &r, 100) && !w.drop_own(A, &r, 100));
        w = again(&w);
        let names = |p: &str| Some(p.to_string());
        let sees = |w: &Wants| {
            let v = w.owners_view(&names);
            let all = v["wants"].as_array().unwrap().iter();
            let one = |l: &Value| (l["who"].clone(), l["said"].clone(), l["why"].clone());
            all.map(one).collect::<Vec<_>>()
        };
        let was = [(json!(A), json!("Film 1"), json!("withdrawn"))];
        assert_eq!(sees(&w), was);
        assert_eq!(w.owners_view(&names)["wants"][0]["here"], false);
        assert_eq!(w.owners_view(&names)["left"][0]["bytes"], 5);
        assert_eq!(w.book(A, false, None)["wants"], json!([]));
        assert!(w.line(&r).is_none() && !w.is_empty());
        w.tick(100 + WITHDRAWN_S - 1, false, &none());
        assert_eq!(sees(&w), was);
        w.tick(100 + WITHDRAWN_S, false, &none());
        assert!(sees(&w).is_empty());
        // the same one over and over is one, and no asker fills the book with them, nor is held up by them
        let mut w = Wants::default();
        for n in 0..WITHDRAWN as u32 + 5 {
            for _ in 0..2 {
                let now = 1_000_000 + 60 * u64::from(n);
                let r = listed(w.ask(A, want(n), &Known::default(), true, now));
                w.drop_own(A, &r, now);
            }
        }
        assert_eq!(w.withdrawn.len(), WITHDRAWN);
        assert_eq!(w.withdrawn[0].1.hash, id(5), "the oldest went");
        assert!(w.lines.is_empty());
        w.forget_pair(A, false);
        assert!(!w.is_empty(), "the switch off hides nothing");
        w.forget_pair(A, true);
        assert!(w.is_empty());
        // one that was taken back has no place among the others
        let mut w = Wants::default();
        let r = ask(&mut w, A, 1);
        w.drop_own(A, &r, 5);
        let bytes = String::from_utf8(saved(&w)).unwrap();
        assert!(Wants::parse_file(bytes.as_bytes()).is_ok());
        for (a, b) in [
            (r#""why":"withdrawn""#, r#""why":"removed""#),
            (r#""withdrawn":["#, r#""withdraw":["#),
        ] {
            assert!(bytes.contains(a), "{a}");
            assert!(Wants::parse_file(bytes.replace(a, b).as_bytes()).is_err());
        }
    }

    #[test]
    fn a_drop_undoes_what_the_request_did_and_no_more() {
        // not started: nothing was done
        let mut w = Wants::default();
        let r = ask(&mut w, A, 1);
        assert!(w.drop_own(A, &r, 5) && w.pending().is_empty());
        // no details yet: the torrent goes again
        let r = ask(&mut w, A, 1);
        w.start(&r, false);
        w.drop_own(A, &r, 5);
        assert_eq!(w.pending(), [undo(1, &[], &[], true)]);
        assert!(w.hidden_from(None).contains(&id(1)), "until it is done");
        do_it(&mut w);
        assert!(w.lines.is_empty() && w.marks.is_empty());
        // a torrent of the owner's: only the files it made warm, never the torrent
        let r = ask(&mut w, A, 2);
        w.start(&r, true);
        let d = Details {
            owners: vec![0], // warm already
            ..files(&[(5, 1), (5, 0)])
        };
        w.details(&r, &d, &room(99));
        w.made_warm(&id(2), &[0, 1]);
        assert_eq!(w.warm_files(&id(2)), [1], "never one of the owner's");
        w.measured(&id(2), &[1, 3]);
        w.drop_own(A, &r, 5);
        assert_eq!(w.pending(), [undo(2, &[1], &[], false)]);
        assert_eq!(w.warm_files(&id(2)), [1], "until it is done");
        do_it(&mut w);
        assert!(w.warm_files(&id(2)).is_empty());
        assert_eq!(w.asked_now()[&id(2)], part(3));
    }

    /// Without this, a device could turn its bytes into the owner's by taking its request back, and the owner's
    /// things would go for them.
    #[test]
    fn what_a_request_leaves_stays_asked_for() {
        let mut w = Wants::default();
        let r = fetching(&mut w, A, 1, 50);
        w.measured(&id(1), &[40]);
        w.drop_own(A, &r, 5);
        assert_eq!(w.pending(), [undo(1, &[0], &[], false)]);
        do_it(&mut w);
        w = again(&w);
        assert!(w.book(A, false, None)["wants"] == json!([]));
        assert_eq!(w.asked_now()[&id(1)], Asked::Done);
        assert_eq!(w.used(A), 50, "not measured yet: all of it");
        w.measured(&id(1), &[40]);
        assert_eq!(w.used(A), 40, "and it counts against its limit");
        assert_eq!(w.asked_fixed(), 0, "but it can be cleared");
        // the same in a file the owner had a part of: that one cannot go alone
        let left = |bytes| Asked::Part {
            bytes,
            alone: 0,
            run: None,
        };
        let r = beside(&mut w, A, 2, &[0], &[(100, 10)]);
        w.measured(&id(2), &[70]);
        assert!(matches!(
            w.asked_now()[&id(2)],
            Asked::Part {
                bytes: 60,
                alone: 0,
                run: Some(_)
            }
        ));
        w.drop_own(A, &r, 5);
        do_it(&mut w);
        assert_eq!(w.asked_now()[&id(2)], left(60));
        assert_eq!(w.asked_fixed(), 60, "it goes only with the owner's");
        w.remove_left(&id(2));
        assert!(w.pending().is_empty(), "his part would go along");
        // asked again, it goes on from there
        beside(&mut w, A, 2, &[0], &[(100, 70)]);
        w.measured(&id(2), &[100]);
        assert_eq!(w.asked_now()[&id(2)], left(90));
        assert_eq!(w.used(A), 40 + 90);
    }

    #[test]
    fn asked_again_it_counts_once() {
        let mut w = Wants::default();
        let r = fetching(&mut w, A, 1, 50);
        w.measured(&id(1), &[40]);
        w.drop_own(A, &r, 5);
        do_it(&mut w);
        let r = ask(&mut w, A, 1);
        w.start(&r, true);
        assert!(w.marks[&id(1).0].brought, "still not the owner's");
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
        let a = listed(w.ask(A, some(1, &[0, 1]), &Known::default(), false, 5));
        let b = listed(w.ask(B, some(1, &[1, 2]), &Known::default(), false, 5));
        w.start(&a, false);
        w.start(&b, true);
        let d = files(&[(5, 0), (5, 0), (5, 0)]);
        w.details(&a, &d, &room(99));
        w.made_warm(&id(1), &[0, 1]);
        w.details(&b, &d, &room(99));
        w.made_warm(&id(1), &[2]);
        w.measured(&id(1), &[1, 1, 1]);
        w.drop_own(A, &a, 5);
        assert_eq!(w.pending(), [undo(1, &[0], &[], false)], "file 1 goes on");
        do_it(&mut w);
        assert_eq!(w.warm_files(&id(1)), [1, 2]);
        w.remove(&b, true);
        let all = [undo(1, &[], &[], true)];
        assert_eq!(w.pending(), all, "the last one takes all along");
        do_it(&mut w);
        assert!(w.asked_now().is_empty());
    }

    #[test]
    fn nothing_starts_on_a_torrent_that_is_being_undone() {
        let mut w = Wants::default();
        let a = fetching(&mut w, A, 1, 5);
        w.remove(&a, true);
        let known = Known {
            whole: true,
            ..Known::default()
        };
        let b = listed(w.ask(A, want(1), &known, false, 9e9 as u64));
        assert!(w.next_to_start(false).is_empty());
        assert_eq!(w.start(&b, true), None);
        do_it(&mut w);
        assert_eq!(w.next_to_start(false), [b]);
    }

    #[test]
    fn the_owner_removes_one_with_or_without_its_data() {
        for whole in [false, true] {
            let mut w = Wants::default();
            let r = fetching(&mut w, A, 1, 5);
            w.measured(&id(1), &[if whole { 5 } else { 3 }]);
            w.remove(&r, false);
            assert_eq!(w.pending(), [undo(1, &[0], &[], false)]);
            assert_eq!(state(&w, &r), State::No(Why::Removed));
            do_it(&mut w);
            assert_eq!(w.asked_now()[&id(1)], Asked::Done, "still in the cache");
            w.remove(&r, true);
            assert_eq!(w.pending(), [undo(1, &[], &[], true)], "then the data");
            do_it(&mut w);
            assert!(w.asked_now().is_empty());
            assert_eq!(state(&w, &r), State::No(Why::Removed), "it is told so");
        }
        let mut w = Wants::default();
        let r = listed(w.ask(A, want(1), &Known::default(), true, 5));
        w.remove(&r, true);
        assert_eq!(state(&w, &r), State::No(Why::Removed));
        w.remove(&[0; 8], true);
        assert!(w.pending().is_empty());
    }

    #[test]
    fn removed_with_its_data_from_an_owners_torrent_it_stays_marked_until_it_is_gone() {
        for here in [30, 40] {
            let mut w = Wants::default();
            let r = beside(&mut w, A, 1, &[1], &[(4, 4), (40, 0)]);
            w.measured(&id(1), &[4, here]);
            w.remove(&r, true);
            assert_eq!(w.pending(), [undo(1, &[1], &[1], false)]);
            assert_eq!(w.asked_now()[&id(1)], part(here), "not done yet");
            do_it(&mut w);
            assert!(w.asked_now().is_empty(), "and nothing of the owner's went");
        }
    }

    #[test]
    fn dropping_and_many_small_requests_do_not_wash_a_mark_away() {
        let mut w = Wants::default();
        let r = beside(&mut w, A, 1, &[1], &[(4, 4), (40, 0)]);
        w.measured(&id(1), &[4, 40]);
        w.drop_own(A, &r, 5);
        for n in 2..(KEPT + 4) as u32 {
            let r = there(&mut w, A, n, 1);
            w.drop_own(A, &r, 5);
        }
        w.tick(1, false, &none());
        assert_eq!(w.pending().iter().filter(|u| u.remove).count(), 2);
        do_it(&mut w);
        assert_eq!(w.asked_now()[&id(1)], part(40));
        assert_eq!(w.asked_now().len(), KEPT + 1);
    }

    #[test]
    fn the_same_request_again_has_one_line() {
        let mut w = Wants::default();
        let r = beside(&mut w, A, 1, &[1], &[(4, 4), (40, 0)]);
        w.measured(&id(1), &[4, 10]);
        w.drop_own(A, &r, 5);
        do_it(&mut w);
        let mut again = |now| listed(w.ask(A, some(1, &[1]), &Known::default(), true, now));
        let first = again(1);
        assert_eq!([again(2), again(3), again(4)], [first; 3]);
        assert_eq!(w.lines.len(), 1);
    }

    #[test]
    fn dropped_and_asked_again_a_torrent_counts_once() {
        let mut w = Wants::default();
        let mut r = there(&mut w, A, 1, 10);
        let known = Known {
            whole: true,
            total: Some(10),
            ..Known::default()
        };
        for now in 1..5 {
            assert_eq!(w.used(A), 10);
            w.drop_own(A, &r, 5);
            assert_eq!(w.used(A), 10);
            let Taken::There(again) = w.ask(A, want(1), &known, false, now) else {
                panic!()
            };
            r = again;
        }
    }

    #[test]
    fn two_that_want_one_file_of_an_owners_torrent_count_it_once() {
        let mut w = Wants::default();
        let a = beside(&mut w, A, 1, &[1], &[(4, 4), (40, 0)]);
        beside(&mut w, B, 1, &[1], &[(4, 4), (40, 0)]);
        assert_eq!((w.asked_fixed(), w.asked_coming()), (40, 40));
        w.measured(&id(1), &[4, 20]);
        w.drop_own(A, &a, 5);
        assert!(w.pending().is_empty(), "the other one wants it");
        w.measured(&id(1), &[4, 40]);
        assert_eq!(w.asked_now()[&id(1)], part(40));
        assert_eq!((w.used(A), w.used(B)), (40, 40));
    }

    #[test]
    fn a_book_behind_the_disk_marks_what_is_there() {
        let mut w = Wants::default();
        beside(&mut w, A, 1, &[1], &[(4, 4), (40, 0)]);
        // saved with nothing fetched yet; 30 came, then a crash, and the pair is gone
        let mut w = Wants::parse_file(&saved(&w)).unwrap();
        w.settle(&[], &[], untouched);
        w.measured(&id(1), &[4, 30]);
        assert!(w.lines.is_empty());
        assert_eq!(w.asked_now()[&id(1)], part(30));
    }

    #[test]
    fn what_is_whole_needs_no_room() {
        let mut w = Wants::default();
        there(&mut w, A, 1, 15);
        let hash = hex(&id(1).0);
        let r = listed(w.ask(B, some(1, &[0]), &Known::default(), false, 5));
        w.start(&r, true);
        let items = [CacheItem {
            hash: &hash,
            bytes: 15,
            last_used: 1,
            pinned: false,
            saving: false,
            asked: w.asked_now()[&id(1)],
            watched: false,
        }];
        let r20 = Room {
            items: &items,
            ..room(20)
        };
        assert_eq!(w.details(&r, &files(&[(15, 15)]), &r20), Next::There);
        assert!(w.pending().is_empty());
    }

    /// A file so small that others have a part of all its pieces: clearing it frees nothing, and nothing counts on it.
    #[test]
    fn a_file_within_shared_pieces_frees_nothing() {
        use crate::cache::{clear_lone_pieces, shared_bytes};
        let at = [(0, 3), (3, 4), (7, 33)];
        let shared = shared_bytes(10, 40, &at);
        assert_eq!(shared, [3, 4, 3]);
        for (f, len, frees) in [(1, 4, 0), (2, 33, 30)] {
            let mut w = Wants::default();
            let r = listed(w.ask(A, some(1, &[f]), &Known::default(), false, 5));
            w.start(&r, true);
            let mut here = [(3, 3), (4, 0), (33, 0)];
            let d = Details {
                shared: shared.clone(),
                ..files(&here)
            };
            w.details(&r, &d, &room(999));
            here[f as usize].1 = len;
            w.measured(&id(1), &here.map(|(_, have)| have));
            let asked = Asked::Part {
                bytes: len,
                alone: frees,
                run: None,
            };
            assert_eq!(w.asked_now()[&id(1)], asked);
            let gone = clear_lone_pieces(&mut [0xf0], 10, 40, &at, &[f]);
            assert_eq!(gone.iter().map(|(s, e)| e - s).sum::<u64>(), frees);
        }
    }

    #[test]
    fn a_file_another_pair_brought_counts_against_the_own_limit_first() {
        let mut w = Wants::default();
        let r = beside(&mut w, A, 1, &[1], &[(4, 4), (10, 0)]);
        w.measured(&id(1), &[4, 10]);
        assert_eq!(state(&w, &r), State::There);
        let whole = Known {
            whole: true,
            ..Known::default()
        };
        let d = files(&[(4, 4), (10, 10)]);
        // the owner's file: it is there, and counts for nobody
        let own = w.ask(B, some(1, &[0]), &whole, false, 9);
        assert!(matches!(own, Taken::There(_)) && w.used(B) == 0);
        for (limit, then) in [(9, Next::Ended), (10, Next::There)] {
            let r = listed(w.ask(B, some(1, &[1]), &whole, false, 9));
            assert_eq!(w.used(B), 0);
            w.start(&r, true);
            let of = Room {
                own_limit: Some(limit),
                ..room(999)
            };
            assert_eq!(w.details(&r, &d, &of), then, "{limit}");
        }
        assert_eq!((w.used(A), w.used(B)), (10, 10));
        // counted already: there at once
        let again = w.ask(B, some(1, &[1]), &whole, false, 9);
        assert!(matches!(again, Taken::There(_)));
    }

    /// With a question each time: what is here already is not downloaded, so nobody is asked, except where the
    /// pair does not see it. And if it went meanwhile, the owner is asked after all.
    #[test]
    fn what_is_here_already_needs_no_question() {
        let whole = Known {
            whole: true,
            ..Known::default()
        };
        // A brought file 1 beside the owner's file 0
        let mut w = Wants::default();
        beside(&mut w, A, 1, &[1], &[(4, 4), (10, 0)]);
        w.measured(&id(1), &[4, 10]);
        let ask = |w: &mut Wants, pid: &str, known: &Known| {
            listed(w.ask(pid, some(1, &[1]), known, true, 9))
        };
        let r = ask(&mut w, B, &whole);
        assert_eq!(state(&w, &r), State::Line(Wait2::Turn));
        w = again(&w);
        for (d, indexed) in [
            (Some([(4, 4), (10, 9)]), true), // a piece went
            (None, false),                   // all of it did
        ] {
            let mut w = w.clone();
            let started = w.start(&r, indexed);
            assert_eq!(started.is_some(), indexed);
            if let Some(d) = d {
                assert_eq!(w.details(&r, &files(&d), &room(999)), Next::Ended);
            }
            assert_eq!(state(&w, &r), State::Wait);
            assert_eq!(w.used(B), 0);
            w.answer(&r, true);
            assert!(w.start(&r, indexed).is_some());
        }
        w.start(&r, true);
        let d = files(&[(4, 4), (10, 10)]);
        assert_eq!(w.details(&r, &d, &room(999)), Next::There);
        // a torrent only A brought: B does not see it, so "there" with no question would say that it is here
        let mut w = Wants::default();
        there(&mut w, A, 1, 10);
        let r = ask(&mut w, B, &whole);
        assert_eq!(state(&w, &r), State::Wait);
        // and what is not here is asked about
        let r = ask(&mut w, A, &Known::default());
        assert_eq!(state(&w, &r), State::Wait);
    }

    #[test]
    fn one_that_stands_still_gives_way_and_comes_back() {
        let mut w = Wants::default();
        let run: Vec<Rid> = (0..RUNNING as u32)
            .map(|n| fetching(&mut w, A, n, 10))
            .collect();
        let pass = |w: &mut Wants, from: u64, secs: u64| {
            for t in (from..=from + secs).step_by(30) {
                w.tick(t, false, &none());
                for n in 1..RUNNING as u32 {
                    let more = 1 + (t / 30) % 9; // all but the first get something
                    w.measured(&id(n), &[more]);
                }
                w.give_way();
            }
        };
        pass(&mut w, 0, 600);
        assert_eq!(
            state(&w, &run[0]),
            State::Fetching(false),
            "nobody waits for it"
        );
        let late = ask(&mut w, B, 90);
        assert!(w.next_to_start(false).is_empty());
        w.give_way();
        assert_eq!(state(&w, &run[0]), State::Line(Wait2::Turn));
        assert_eq!(w.pending(), [undo(0, &[0], &[], false)]);
        assert_eq!(w.next_to_start(false), [late], "it first, though younger");
        do_it(&mut w);
        w.start(&late, false);
        assert!(w.next_to_start(false).is_empty());
        w.no_peers(&late); // nor has the other one any peers
        w.give_way();
        do_it(&mut w);
        assert_eq!(w.next_to_start(false), [run[0]], "in turn");
        // what the owner paused takes no place
        let mut paused = none();
        paused.insert(id(3));
        w.tick(700, false, &paused);
        assert_eq!(w.next_to_start(false).len(), 2);
        assert_eq!(state(&w, &run[3]), State::Fetching(true));
    }

    #[test]
    fn after_a_pause_that_was_not_its_fault_it_has_the_whole_time_again() {
        let mut w = Wants::default();
        let run: Vec<Rid> = (0..RUNNING as u32)
            .map(|n| fetching(&mut w, A, n, 10))
            .collect();
        ask(&mut w, B, 90);
        let still = |w: &mut Wants, from: u64, to: u64| {
            for t in (from..=to).step_by(10) {
                w.tick(t, false, &none());
            }
            w.give_way();
        };
        still(&mut w, 0, STILL_S - 10);
        // the owner watches something, or his own downloads go first
        w.tick(STILL_S, true, &none());
        still(&mut w, STILL_S + 10, 2 * STILL_S);
        let runs = |w: &Wants| run.iter().all(|r| state(w, r) == State::Fetching(false));
        assert!(runs(&w));
        still(&mut w, 2 * STILL_S + 10, 2 * STILL_S + 30);
        assert!(!runs(&w));
    }

    #[test]
    fn what_cannot_be_cleared_alone_stays_asked_for_and_is_no_room() {
        let mut w = Wants::default();
        let r = beside(&mut w, A, 1, &[1, 2], &[(5, 5), (7, 0), (9, 0)]);
        w.measured(&id(1), &[5, 7, 9]);
        w.remove(&r, true);
        let u = w.pending_of(&id(1)).unwrap();
        assert_eq!((w.pending(), &u.clear), (vec![u.clone()], &vec![1, 2]));
        w.stays(&id(1), &[1]);
        w.undone(&u);
        w = again(&w);
        w.tick(1, false, &none());
        assert!(w.pending().is_empty() && w.pending_of(&id(1)).is_none());
        assert!(w.marked(&id(1), Some(1)) && !w.marked(&id(1), Some(2)));
        let left = Asked::Part {
            bytes: 7,
            alone: 0,
            run: None,
        };
        assert_eq!(w.asked_now()[&id(1)], left);
    }

    #[test]
    fn what_started_is_new_until_it_was_looked_at() {
        let mut w = Wants::default();
        let r = ask(&mut w, A, 1);
        assert_eq!(w.counts(), (0, 0));
        w.start(&r, false);
        w.details(&r, &files(&[(9, 0)]), &room(99));
        w = again(&w);
        assert_eq!(w.counts(), (0, 1));
        let new = |w: &Wants| w.owners_view(&|_| None)["wants"][0]["new"].clone();
        assert_eq!(new(&w), true);
        w.seen();
        assert_eq!(new(&w), false);
        assert_eq!(w.counts(), (0, 0));
    }

    #[test]
    fn the_outline_changes_with_what_the_file_must_have() {
        let mut w = Wants::default();
        let r = fetching(&mut w, A, 1, 10);
        let was = w.outline();
        w.measured(&id(1), &[5]);
        w.tick(1, true, &none());
        assert_eq!(w.outline(), was, "bytes and holds");
        w.measured(&id(1), &[10]);
        assert_ne!(w.outline(), was);
        let was = w.outline();
        w.remove(&r, true);
        assert_ne!(w.outline(), was);
        assert!(w.stale(|_| Some(3)) && !w.stale(|_| None));
    }

    #[test]
    fn nothing_starts_from_details_before_the_book_is_settled() {
        let mut w = Wants::default();
        let r = ask(&mut w, A, 1);
        w.start(&r, false);
        let mut w = Wants::parse_file(&saved(&w)).unwrap();
        let d = files(&[(5, 0)]);
        assert_eq!(w.details(&r, &d, &room(99)), Next::Nothing);
        assert_eq!(state(&w, &r), State::Details(false));
        let pids = [A.to_string()];
        w.settle(&pids, &pids, untouched);
        assert!(matches!(w.details(&r, &d, &room(99)), Next::Fetch { .. }));
    }

    /// The owner warmed a file of a torrent that only requests had brought, and nobody told the book: its bytes are
    /// his in the same moment, whatever the list of the cache said before.
    #[test]
    fn the_room_is_summed_up_after_what_turned_out_to_be_his() {
        for (limit, fits) in [(19, false), (20, true)] {
            let mut w = Wants::default();
            there(&mut w, A, 1, 10);
            let r = listed(w.ask(B, some(1, &[1]), &Known::default(), false, 9));
            w.start(&r, true);
            let hash = hex(&id(1).0);
            let items = [CacheItem {
                hash: &hash,
                bytes: 10,
                last_used: 1,
                pinned: false,
                saving: false,
                asked: w.asked_now()[&id(1)],
                watched: false,
            }];
            let d = Details {
                owners: vec![0],
                ..files(&[(10, 10), (10, 0)])
            };
            let of = Room {
                items: &items,
                ..room(limit)
            };
            let got = w.details(&r, &d, &of);
            assert_eq!(matches!(got, Next::Fetch { .. }), fits, "{limit}: {got:?}");
        }
    }

    /// The last piece of his episode reaches into the next one, so that one "has" a little before anybody asks.
    #[test]
    fn a_piece_shared_with_his_file_does_not_make_the_next_one_his() {
        for (alone, frees) in [(0, 40), (1, 0)] {
            let mut w = Wants::default();
            let r = listed(w.ask(A, some(1, &[1]), &Known::default(), false, 5));
            w.start(&r, true);
            let d = Details {
                alone: vec![54, alone],
                ..files(&[(55, 55), (40, 1)])
            };
            w.details(&r, &d, &room(999));
            w.measured(&id(1), &[55, 40]);
            let bytes = 40 - alone;
            let asked = Asked::Part {
                bytes,
                alone: frees,
                run: None,
            };
            assert_eq!(w.asked_now()[&id(1)], asked);
            w.remove(&r, true);
            assert_eq!(w.pending().len(), usize::from(alone == 0));
            // cleared, the shared piece stays, and nothing is marked in it
            if alone == 0 {
                do_it(&mut w);
                w.measured(&id(1), &[55, 1]);
                assert!(w.asked_now().is_empty());
            }
        }
    }

    #[test]
    fn only_the_asked_files_go_and_their_requests_are_told() {
        let mut w = Wants::default();
        let r = beside(&mut w, A, 1, &[1], &[(4, 4), (40, 0), (9, 2)]);
        let other = beside(&mut w, B, 1, &[2], &[(4, 4), (40, 0), (9, 2)]);
        w.measured(&id(1), &[4, 40, 5]);
        w.clear_asked(&id(1));
        assert_eq!(state(&w, &r), State::No(Why::Cleared));
        assert_eq!(
            state(&w, &other),
            State::Fetching(false),
            "holds the owner's"
        );
        assert_eq!(w.pending(), [undo(1, &[1], &[1], false)]);
        do_it(&mut w);
        w.drop_own(B, &other, 5);
        do_it(&mut w);
        let left = Asked::Part {
            bytes: 3,
            alone: 0,
            run: None,
        };
        assert_eq!(w.asked_now()[&id(1)], left);
    }

    #[test]
    fn taken_over_it_is_no_longer_asked() {
        let mut w = Wants::default();
        let r = there(&mut w, A, 1, 5);
        assert!(w.hidden_from(None).contains(&id(1)));
        w.taken_over(&id(1), None);
        assert!(w.asked_now().is_empty() && w.hidden_from(None).is_empty());
        assert_eq!((w.used(A), w.asked_fixed()), (0, 0));
        assert_eq!(state(&w, &r), State::There);
        w.remove(&r, true);
        assert!(w.pending().is_empty(), "nor removed by its line");
        // one that still runs goes on as the owner's
        let r = fetching(&mut w, A, 2, 5);
        w.taken_over(&id(2), None);
        assert_eq!(state(&w, &r), State::Fetching(false));
        w.drop_own(A, &r, 5);
        assert!(w.pending().is_empty(), "nothing of the owner's is undone");
        // and one without details yet is a request for a torrent of the owner's
        let r = ask(&mut w, A, 3);
        w.start(&r, false);
        w.taken_over(&id(3), None);
        w.details(&r, &files(&[(5, 2)]), &room(99));
        w.measured(&id(3), &[4]);
        assert!(matches!(
            w.asked_now()[&id(3)],
            Asked::Part { bytes: 2, .. }
        ));
        w.drop_own(A, &r, 5);
        assert!(w.pending().is_empty(), "nothing was made warm");
        // one that was removed, and he plays it before that is done
        let r = there(&mut w, A, 4, 5);
        w.remove(&r, true);
        w.taken_over(&id(4), Some(&[0]));
        assert!(w.pending().is_empty() && !w.asked_now().contains_key(&id(4)));
    }

    #[test]
    fn he_takes_over_what_he_touches_and_no_more() {
        let mut w = Wants::default();
        beside(&mut w, A, 1, &[1, 2], &[(4, 4), (40, 0), (3, 0)]);
        w.measured(&id(1), &[4, 40, 3]);
        w.taken_over(&id(1), Some(&[0]));
        assert_eq!(
            w.asked_now()[&id(1)],
            part(43),
            "his own file: nothing changes"
        );
        w.taken_over(&id(1), Some(&[2]));
        assert_eq!(w.asked_now()[&id(1)], part(40));
        // of one that was brought here he plays one file: the torrent is his, the rest is still asked for
        let r = listed(w.ask(A, some(2, &[0, 1]), &Known::default(), false, 5));
        w.start(&r, false);
        w.details(&r, &files(&[(5, 0), (7, 0)]), &room(99));
        w.measured(&id(2), &[5, 7]);
        w.taken_over(&id(2), Some(&[0]));
        assert_eq!(w.asked_now()[&id(2)], part(7));
        assert!(w.hidden_from(None).is_empty());
        w.remove(&r, true);
        assert_eq!(w.pending(), [undo(2, &[], &[1], false)]);
    }

    /// He warms a file that a request had made warm: nothing changes in the index, but the request must not set it
    /// back to `stream` any more.
    #[test]
    fn a_press_on_warm_that_changes_nothing_takes_it_over() {
        let mut w = Wants::default();
        let r = beside(&mut w, A, 1, &[1], &[(4, 4), (40, 0)]);
        w.taken_over(&id(1), Some(&[1]));
        w.drop_own(A, &r, 5);
        assert!(w.pending().is_empty() && w.asked_now().is_empty());
    }

    /// Files that are the owner's by what the index says make the torrent his, whoever forgot to say so.
    #[test]
    fn the_details_tell_what_he_fetches_himself() {
        let mut w = Wants::default();
        let r = ask(&mut w, A, 1);
        w.start(&r, false);
        let d = Details {
            owners: vec![0],
            ..files(&[(5, 1), (7, 0)])
        };
        w.details(&r, &d, &room(99));
        w.measured(&id(1), &[5, 7]);
        assert_eq!(w.asked_now()[&id(1)], part(7));
        w.remove(&r, true);
        assert_eq!(w.pending(), [undo(1, &[], &[1], false)]);
    }

    #[test]
    fn cleared_ends_the_line_and_says_why() {
        let mut w = Wants::default();
        let a = there(&mut w, A, 1, 5);
        let b = listed(w.ask(B, some(1, &[0]), &Known::default(), false, 5));
        w.start(&b, true);
        w.details(&b, &files(&[(5, 5)]), &room(99));
        let waits = ask(&mut w, "p000000c", 1);
        w.cleared(&id(1));
        assert_eq!(w.pending(), [undo(1, &[], &[], true)], "out of the index");
        assert_eq!(state(&w, &a), State::No(Why::Cleared));
        assert_eq!(state(&w, &b), State::No(Why::Cleared));
        assert_eq!(state(&w, &waits), State::Line(Wait2::Turn));
        do_it(&mut w);
        assert!(w.asked_now().is_empty());
        // in a torrent of the owner's: it is not fetched again
        let r = beside(&mut w, A, 2, &[0], &[(5, 1)]);
        w.measured(&id(2), &[3]);
        w.cleared(&id(2));
        assert_eq!(state(&w, &r), State::No(Why::Cleared));
        assert!(w.pending().is_empty() && w.asked_now().is_empty());
        // what an ended request left
        let r = fetching(&mut w, A, 3, 5);
        w.measured(&id(3), &[3]);
        w.drop_own(A, &r, 5);
        do_it(&mut w);
        w.cleared(&id(3));
        assert_eq!(w.pending(), [undo(3, &[], &[], true)]);
        do_it(&mut w);
        assert!(w.marks.is_empty());
        w.cleared(&id(99));
        assert!(w.marks.is_empty());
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
            w.forget_pair(A, removed);
            let u = w.pending();
            assert_eq!(u, [undo(3, &[], &[], true), undo(4, &[0], &[], false)]);
            assert_eq!(w.line(&run).is_none(), removed);
            assert!(w.next_to_start(false).is_empty());
            assert_eq!(state(&w, &other), State::Fetching(false));
            let l = w.line(&done).map(|l| l.state);
            assert_eq!(l, (!removed).then_some(State::There));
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
        let both = [A.to_string(), B.to_string()];
        w.settle(&both[..1], &both, untouched);
        assert_eq!(state(&w, &a), State::Fetching(false));
        assert_eq!(state(&w, &b), State::No(Why::Off));
        assert!(w.line(&c).is_none());
        assert_eq!(w.pending().len(), 1);
    }

    /// The owner went back to an older bridge, which shows everything as his, and then came here again.
    #[test]
    fn what_he_used_under_an_older_bridge_is_his() {
        let index = |last_used, kept: &[u32]| {
            let i = Indexed {
                last_used,
                kept: kept.to_vec(),
            };
            move |_: &Id20| Some(i.clone())
        };
        let mut w = Wants::default();
        let det = ask(&mut w, A, 1);
        w.start(&det, false);
        let gone = there(&mut w, A, 2, 5);
        w.remove(&gone, true); // not done yet
        there(&mut w, A, 3, 5);
        let run = fetching(&mut w, A, 4, 5);
        let file = saved(&w);
        let read = || Wants::parse_file(&file).unwrap();
        // used since, and the pair may ask no more: nothing is deleted, nothing is marked
        let mut w = read();
        assert!(w.pending().is_empty(), "never before `settle`");
        w.settle(&[], &[], index(USED + 1, &[]));
        assert!(w.pending().is_empty() && w.asked_now().is_empty());
        assert!(w.hidden_from(None).is_empty());
        // the same with a clock that was behind meanwhile
        let mut w = read();
        w.settle(&[], &[], index(USED - 1, &[]));
        assert!(w.pending().is_empty() && w.asked_now().is_empty());
        // it still may: what ran is looked at again, beside what is his now
        let a = [A.to_string()];
        let mut w = read();
        w.settle(&a, &a, index(USED + 1, &[]));
        assert!(w.pending().is_empty() && w.asked_now().is_empty());
        assert_eq!(state(&w, &run), State::Line(Wait2::Turn));
        // not used: all as it was
        let mut w = read();
        w.settle(&a, &a, index(USED, &[]));
        assert_eq!(w.pending(), [undo(2, &[], &[], true)]);
        assert_eq!(w.asked_now().len(), 4);
        // what he keeps is his, whenever that was
        let mut w = read();
        w.settle(&a, &a, index(USED, &[0]));
        assert!(w.pending().is_empty() && w.asked_now().is_empty());
        // saved before the torrent was added: in doubt it is his
        let mut early = w.clone();
        there(&mut early, A, 9, 5);
        early.note(|_| None);
        let mut w = Wants::parse_file(&early.file_bytes()).unwrap();
        w.settle(&a, &a, index(USED, &[]));
        assert!(w.pending().is_empty() && w.asked_now().is_empty());
        // he deleted them all
        let mut w = read();
        w.settle(&a, &a, |_| None);
        assert!(w.pending().is_empty() && w.asked_now().is_empty());
        assert_eq!(state(&w, &det), State::Line(Wait2::Turn));
    }

    #[test]
    fn a_file_he_keeps_does_not_take_the_others_over() {
        let mut w = Wants::default();
        beside(&mut w, A, 1, &[1, 2], &[(4, 4), (40, 0), (3, 0)]);
        w.measured(&id(1), &[4, 40, 3]);
        let mut w = Wants::parse_file(&saved(&w)).unwrap();
        let a = [A.to_string()];
        w.settle(&a, &a, |_| {
            Some(Indexed {
                last_used: USED,
                kept: vec![0, 2],
            })
        });
        assert_eq!(w.asked_now()[&id(1)], part(40));
    }

    /// One file as the random test's own account has it.
    #[derive(Clone, Copy, Default)]
    struct OnDisk {
        have: u64,
        /// So many of them in a piece that a neighbour has a part of.
        shared: u64,
        /// Bytes of a request are in it, beside `had` of the owner's.
        asked: bool,
        had: u64,
        /// The owner fetches it himself.
        his: bool,
    }

    /// Long random runs beside a stand-in for the runner, the cache and the owner, which keeps its own account of
    /// whose every byte is. After each step the marks say the same: a torrent that is here only because somebody
    /// asked for it is marked, so many bytes of the owner's others are, and nothing of the owner's is ever undone.
    #[test]
    fn whatever_happens_the_marks_say_whose_the_bytes_are() {
        const LEN: u64 = 9;
        let mut seen = [0u32; 6];
        for seed in 1..=300u64 {
            let mut x = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15);
            let mut roll = move |n: usize| {
                x ^= x << 13;
                x ^= x >> 7;
                x ^= x << 17;
                (x >> 20) as usize % n
            };
            let mut w = Wants::default();
            // per torrent in the index: is it the owner's, and its files. The first is his from the start.
            let mut own = [OnDisk::default(); 3];
            own[0].have = LEN;
            (own[1].have, own[1].shared) = (2, 1);
            (own[2].have, own[2].shared) = (1, 1);
            let mut disk: [Option<(bool, [OnDisk; 3])>; 3] = [Some((true, own)), None, None];
            let of = |h: &Id20| h.0[3] as usize;
            for step in 0..200u64 {
                let ctx = format!("seed {seed}, step {step}");
                let n = roll(3);
                let hash = id(n as u32);
                let f = roll(3);
                let pid = [A, B][roll(2)];
                let lines: Vec<Rid> = w.lines.iter().map(|l| l.rid).collect();
                let any = lines.get(roll(lines.len().max(1))).copied();
                match (roll(17), any) {
                    (0 | 1, _) => {
                        let files = [None, Some(vec![0]), Some(vec![1, 2]), Some(vec![2])];
                        let one = Want {
                            files: files[roll(4)].clone(),
                            ..want(n as u32)
                        };
                        let whole = disk[n].is_some_and(|(_, d)| {
                            let mut all = d.iter().enumerate();
                            let wants = |f| one.files.as_ref().is_none_or(|w| w.contains(&f));
                            all.all(|(f, d)| !wants(f as u32) || d.have == LEN)
                        });
                        let known = Known {
                            whole,
                            ..Known::default()
                        };
                        w.ask(pid, one, &known, roll(4) == 0, step * 100);
                    }
                    (2 | 3, Some(r)) => {
                        let k = of(&w.line(&r).unwrap().hash);
                        if w.start(&r, disk[k].is_some()).is_some() && disk[k].is_none() {
                            disk[k] = Some((false, Default::default()));
                        }
                    }
                    (4 | 5, Some(r)) => {
                        let h = w.line(&r).unwrap().hash;
                        if let Some((his, d)) = &mut disk[of(&h)] {
                            let told = Details {
                                private: roll(9) == 0,
                                owners: (0..3).filter(|f| d[*f as usize].his).collect(),
                                alone: d.map(|d| d.have - d.shared).into(),
                                ..files(&d.map(|d| (LEN, d.have)))
                            };
                            let limit = [u64::MAX, 20][roll(2)];
                            if let Next::Fetch { files, .. } = w.details(&r, &told, &room(limit)) {
                                w.made_warm(&h, &files);
                                for f in &files {
                                    let d = &mut d[*f as usize];
                                    if !d.his && !d.asked {
                                        let own = d.have - d.shared;
                                        (d.asked, d.had) = (true, if *his { own } else { 0 });
                                    }
                                }
                            }
                        }
                    }
                    (6 | 7, _) => {
                        // bytes arrive where somebody wants them
                        if let Some((_, d)) = &mut disk[n] {
                            for (f, d) in d.iter_mut().enumerate() {
                                if d.his || coming(&w.lines, &hash.0, f as u32) {
                                    d.have = LEN.min(d.have + roll(6) as u64);
                                }
                            }
                        }
                    }
                    (8, Some(r)) => {
                        w.drop_own(pid, &r, 5);
                    }
                    (9, Some(r)) => w.remove(&r, roll(2) == 0),
                    (10, _) => {
                        // he plays or warms one file, or adds the torrent
                        if let Some((his, d)) = disk[n].as_mut().filter(|_| roll(3) == 0) {
                            let all = roll(3) == 0;
                            w.taken_over(&hash, (!all).then_some(&[f as u32]));
                            *his = true;
                            d[f].his = roll(2) == 0;
                            for (k, d) in d.iter_mut().enumerate() {
                                d.asked &= !all && k != f;
                            }
                            seen[0] += 1;
                        }
                    }
                    (11, _) if roll(3) == 0 => {
                        if let Some((his, d)) = &mut disk[n] {
                            if *his && roll(2) == 0 {
                                w.clear_asked(&hash);
                            } else {
                                w.cleared(&hash);
                                *d = Default::default();
                            }
                        }
                    }
                    (12, _) if roll(3) == 0 => w.forget_pair(pid, roll(2) == 0),
                    (13, _) => w.trim(roll(3)),
                    (14, _) => w.remove_left(&hash),
                    (15, _) if roll(5) == 0 => {
                        // an older bridge ran: he used one torrent, or deleted it, and the pairs may be off
                        let mut back = Wants::parse_file(&saved(&w)).unwrap();
                        if roll(3) == 0 {
                            disk[n] = None;
                        }
                        if let Some((his, d)) = &mut disk[n] {
                            *his = true;
                            for d in d {
                                d.asked = false;
                                d.have = LEN.min(d.have + roll(3) as u64);
                            }
                        }
                        let pids = [A.to_string(), B.to_string()];
                        let may = &pids[..roll(3)];
                        let moved = [USED - 1, USED + 1][roll(2)];
                        back.settle(may, &pids[..may.len().max(roll(3))], |h| {
                            disk[of(h)]?;
                            Some(Indexed {
                                last_used: if *h == hash { moved } else { USED },
                                kept: vec![],
                            })
                        });
                        w = back;
                        seen[1] += 1;
                    }
                    _ => w = again(&w),
                }
                if roll(3) > 0 {
                    for u in w.pending() {
                        let k = of(&u.hash);
                        let (his, d) = disk[k].as_mut().unwrap();
                        for f in &u.back {
                            assert!(!d[*f as usize].his, "{ctx}: he fetches it");
                            seen[2] += 1;
                        }
                        for f in &u.clear {
                            let d = &mut d[*f as usize];
                            let none = d.have == d.shared;
                            assert!(none || (d.asked && d.had == 0), "{ctx}: his bytes");
                            *d = OnDisk {
                                have: d.shared,
                                shared: d.shared,
                                ..Default::default()
                            };
                            seen[3] += 1;
                        }
                        if u.remove {
                            assert!(!*his, "{ctx}: his torrent");
                            disk[k] = None;
                            seen[4] += 1;
                        }
                        w.undone(&u);
                    }
                }
                for (k, t) in disk.iter_mut().enumerate() {
                    let hash = id(k as u32);
                    let Some((_, d)) = t else { continue };
                    w.measured(&hash, &d.map(|d| d.have));
                    for (f, d) in d.iter_mut().enumerate() {
                        // nothing came and nobody waits for it: whatever comes later is not of that request
                        let none = d.have == d.had && !wanted(&w.lines, &hash.0, f as u32, None);
                        d.asked &= !none;
                    }
                }
                let (now, hidden) = (w.asked_now(), w.hidden_from(None));
                let mut asked = 0;
                for (k, t) in disk.iter().enumerate() {
                    let k = id(k as u32);
                    let brought = t.is_some_and(|(his, _)| !his);
                    let all = matches!(now.get(&k), Some(Asked::Done | Asked::Running { .. }));
                    assert_eq!(all, brought, "{ctx}");
                    assert_eq!(hidden.contains(&k), brought, "{ctx}");
                    let on = |d: &&OnDisk| d.asked;
                    let d = t.map(|(_, d)| d).unwrap_or_default();
                    asked += d.iter().filter(on).map(|d| LEN - d.had).sum::<u64>();
                    if t.is_some_and(|(his, _)| his) {
                        let sum = |alone: bool| {
                            let on = d.iter().filter(on).filter(|d| !alone || d.had == 0);
                            on.map(|d| d.have - d.had).sum::<u64>()
                        };
                        let part = match now.get(&k) {
                            Some(Asked::Part { bytes, alone, .. }) => (*bytes, *alone),
                            _ => (0, 0),
                        };
                        assert_eq!(part, (sum(false), sum(true)), "{ctx}");
                        seen[5] += u32::from(part.0 > 0);
                    }
                }
                for p in [A, B] {
                    assert!(w.used(p) <= asked, "{ctx}: counted twice");
                }
            }
        }
        assert!(seen.iter().all(|n| *n > 40), "{seen:?}");
    }

    #[test]
    fn marks_without_a_line_are_bounded() {
        let mut w = Wants::default();
        for n in 0..(KEPT + LINES + 1) as u32 {
            there(&mut w, A, n, 5);
        }
        assert_eq!((w.lines.len(), w.marks.len()), (LINES, KEPT + LINES + 1));
        w.tick(1, false, &none());
        assert_eq!(w.pending(), [undo(0, &[], &[], true)], "the oldest");
        do_it(&mut w);
        w.tick(2, false, &none());
        assert!(w.pending().is_empty());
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
        let all = ["at", "done", "f", "h", "n", "rid", "state", "total", "why"];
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
            w.lines[i].files = Some((u32::MAX - FILES_MAX as u32..u32::MAX).collect());
        }
        let b = serde_json::to_vec(&w.book(A, true, Some(u64::MAX))).unwrap();
        assert!(b.len() < ANSWER_MAX * 3 / 4, "{}", b.len());
    }

    // ---- the file ----

    #[test]
    fn the_file_round_trips_and_refuses_anything_else() {
        let mut w = Wants::default();
        assert!(again(&w).lines.is_empty());
        listed(w.ask(A, want(1), &Known::default(), true, 5));
        ask(&mut w, A, 2);
        let r = fetching(&mut w, A, 3, 5);
        w.measured(&id(3), &[2]);
        w.remove(&r, false);
        there(&mut w, B, 4, 5);
        again(&w);
        let ok = String::from_utf8(saved(&w)).unwrap();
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
            (&format!("\"{}\":", hex(&id(4).0)), "\"00\":"),
            (r#""had":0"#, r#""had":6"#),
            (r#""brought""#, r#""bought""#),
            (r#""used":100"#, r#""used":-1"#),
        ] {
            let bad = ok.replacen(a, b, 1);
            assert_ne!(bad, ok, "{a}");
            assert!(Wants::parse_file(bad.as_bytes()).is_err(), "{a} -> {b}");
        }
        let mut twice = w.clone();
        twice.lines.push(w.lines[0].clone());
        assert!(Wants::parse_file(&saved(&twice)).is_err());
        assert!(Wants::parse_file(b"garbage").is_err());
    }

    #[test]
    fn an_unreadable_file_is_set_aside_and_empty() {
        let dir = std::env::temp_dir().join(format!("mote-wants-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(Wants::load(&dir, 1).unwrap().lines.is_empty());
        let mut w = Wants::default();
        ask(&mut w, A, 1);
        w.save(&dir, |_| None).unwrap();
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
        let v: Value = serde_json::from_slice(&saved(&w)).unwrap();
        let keys = |v: &Value| {
            v.as_object()
                .unwrap()
                .keys()
                .cloned()
                .collect::<BTreeSet<_>>()
        };
        let is = |v: &Value, all: &str| {
            let all = all.split(' ').map(String::from).collect::<BTreeSet<_>>();
            assert_eq!(keys(v), all);
        };
        is(&v, "v lines withdrawn marks stuck");
        let l = "answered at done files free fresh h len pid ran real rid said state total why";
        is(&v["lines"][0], l);
        let m = &v["marks"][hex(&id(1).0)];
        is(m, "name at brought remove used who files");
        is(&m["files"]["0"], "len had shared who warm back goes");
    }
}
