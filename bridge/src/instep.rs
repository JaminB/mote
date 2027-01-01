//! Linked Motes keep in step (#446): the ledger, the records and the merge. Decisions only: the library, the time and what
//! may be told are passed in, and nothing here opens a connection or a file. `instep_run.rs` keeps it, asks and answers.
//!
//! The library (`library.rs`) holds whole documents, and the newer one wins. That is not enough between two computers: a
//! document from a browser that had not heard of a change would take the change away. So the ledger notes per torrent whether
//! it is there and what is known of each file, every value with a time of its own, by comparing with the library (`note`),
//! and writes what the other one knows better back into the library, from where every browser gets it (`take`).
//!
//! * What is missing from the library was never removed: only its tombstone says so.
//! * Everything from the other Mote is a stranger's: `read` bounds it, and no name in it reaches a path.
//! * Neither is one that a fault made: a library that went back to an earlier state (`note`), or a tombstone from before what
//!   is known of the thing (`gone_here`). What another Mote removed goes here without a question, and can be put back
//!   (`instep_back.rs`).
//! * Records say what changed and nothing of the way they travel.

use crate::{
    cache::is_hex_hash,
    instep_back::Back,
    library::{bury, main_doc, write, Lib, MAX_ITEMS, TOMBSTONE_TTL_MS},
    nearby::{hex, random},
    share::clean_text,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};

pub const FILE: &str = "sync.json";
const VERSION: u64 = 1;
/// One message, opened.
pub const MESSAGE_MAX: usize = 300 << 10;
/// Records go until a message is so large. One that is larger goes alone.
const BATCH: usize = 64 << 10;
/// File names beyond this stay out of a record: the torrent brings them when it is opened.
const NAMES_MAX: usize = 48 << 10;
const RECORDS_MAX: usize = 5000;
/// Values known of one torrent's files.
const MARKS: usize = 4000;
const FILES: u64 = 100_000;
/// Other Motes add no value of another file beyond so many in all. Cleared ones count: they are in no document.
const ALL_MARKS: usize = 200_000;
/// Nor a thing beyond so many in the library, removed ones included: the other half is for the owner's own.
const ROWS: usize = MAX_ITEMS / 2;
/// Nothing is added by another Mote beyond so many torrents, or so many bytes of library.
pub const ITEMS: usize = 5000;
const LIBRARY_BYTES: usize = 8 << 20;
const LISTS: usize = 200;
const SONGS: usize = 1000;
const NAME: usize = 300;
/// Clocks that differ by less count as the same.
const APART_MS: u64 = 120_000;
/// Clocks that differ by more: nothing is exchanged until they are set.
const CLOCK_MS: u64 = 86_400_000;
/// The last whole number that JavaScript keeps exact.
const NUMBER_MAX: u64 = (1 << 53) - 1;
/// What is known of one file, two values with a time each: slot `2 * file` is when it was watched to its end (seconds,
/// 0), slot `2 * file + 1` the place to go on from (at, of so many seconds). `NONE`: not, or not any more.
type Val = (u64, u64);
const NONE: Val = (0, 0);

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Mark {
    v: Val,
    /// When (ms).
    t: u64,
    /// The number of the change.
    r: u64,
    /// The Mote that said so; `None`: this one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    by: Option<String>,
}

/// A torrent or a list.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Thing {
    on: bool,
    /// Since when it is there, or not (ms). Of a list: its last change.
    t: u64,
    /// The number of that change; 0: never told.
    r: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    by: Option<String>,
    /// The Mote that brought it here; `None`: it is the owner's own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    src: Option<String>,
    /// The Motes that know of it: they said it, or were told.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    knows: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    marks: BTreeMap<u32, Mark>,
    /// The library's `rev` when this was last written there from here.
    #[serde(default)]
    wrote: u64,
    /// Of a list: what it holds.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    sum: String,
}

/// Which changes a Mote is told.
#[derive(Clone, Copy)]
struct Due<'a> {
    to: &'a str,
    after: u64,
    /// `Peer::all`.
    all: u64,
}

impl Due<'_> {
    /// Is the change `r`, made by `by`, one of them? Not what it said itself, unless it lost that.
    fn is(&self, by: &Option<String>, r: u64) -> bool {
        r > self.after && (r <= self.all || by.as_deref() != Some(self.to))
    }
}

impl Thing {
    /// The number of its first change that is due. Things are told in this order: a message that ends at a number has left
    /// out nothing up to it, also of a thing that changed again later.
    fn first(&self, due: &Due) -> Option<u64> {
        let marks = self.marks.values().map(|m| (&m.by, m.r));
        let all = marks.chain([(&self.by, self.r)]);
        all.filter(|(by, r)| due.is(by, *r)).map(|(_, r)| r).min()
    }
}

/// How far this Mote is with another.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Peer {
    /// Since when it is turned on here (ms). What was removed before does not count.
    since: u64,
    /// Its ledger, and up to which change of it all was taken here.
    id: String,
    have: u64,
    /// Up to which change of this ledger it has all, by its own word.
    given: u64,
    /// Up to which change it is told what it said itself too: it had less than before, or is another than before.
    #[serde(default)]
    all: u64,
    /// When both had said all (ms).
    last: u64,
    /// What it was not told, since it may be private: torrents of the library, and songs left out of a list.
    #[serde(default)]
    untold: BTreeSet<String>,
    /// What it named and this library has no room for.
    #[serde(default)]
    full: u64,
}

impl Peer {
    /// The same Mote under two names: of each number the lower one, or a change that one of them lacks would be passed over.
    fn with(mut self, mut b: Peer) -> Peer {
        if b.last > self.last || self.id.is_empty() {
            std::mem::swap(&mut self, &mut b);
        }
        if self.id == b.id {
            self.have = self.have.min(b.have);
        }
        self.given = self.given.min(b.given);
        self.all = self.all.max(b.all);
        self.since = self.since.min(b.since);
        self.full = self.full.max(b.full);
        self.untold.append(&mut b.untold);
        self
    }

    /// What it does not have by its own word.
    fn due<'a>(&self, to: &'a str) -> Due<'a> {
        Due {
            to,
            after: self.given,
            all: self.all,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Ledger {
    v: u64,
    id: String,
    /// The number of the last change.
    rev: u64,
    /// The library's `rev` up to which all is noted.
    lib: u64,
    things: BTreeMap<String, Thing>,
    peers: BTreeMap<String, Peer>,
    /// What other Motes removed since it was last asked for (`removed`).
    #[serde(skip)]
    out: Vec<Gone>,
}

/// What another Mote removed: thing, document, and whether that Mote had brought it here itself.
pub type Gone = (String, Value, bool);

// ---- records ----

#[derive(Clone, Debug, PartialEq, Eq)]
struct Song {
    h: String,
    i: u64,
    title: String,
    artist: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct List {
    name: String,
    made: u64,
    songs: Vec<Song>,
}

type Files = (u64, Vec<(u64, String, u64)>);

#[derive(Clone, Debug, PartialEq, Eq)]
struct Info {
    name: String,
    size: u64,
    files: Option<Files>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum What {
    Gone(u64),
    Item {
        there: Option<(u64, Info)>,
        /// By slot, ascending.
        marks: Vec<(u32, u64, Val)>,
    },
    List(u64, List),
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Rec {
    id: String,
    what: What,
}

pub fn is_list(id: &str) -> bool {
    let rest = id.strip_prefix("_pl");
    rest.is_some_and(|r| r.len() == 12 && r.bytes().all(|b| b.is_ascii_lowercase()))
}

/// A number of a page's document or another Mote's: whole, not negative, exact in JavaScript.
fn number(v: &Value) -> Option<u64> {
    let n = v.as_u64();
    let n = n.or_else(|| v.as_f64().filter(|f| *f >= 0.0).map(|f| f as u64));
    n.filter(|n| *n <= NUMBER_MAX)
}

fn num(v: &Value, k: &str) -> Option<u64> {
    v.get(k).and_then(number)
}

/// A list out of a document or a record, cleaned as the page does it (`js/playlists.js`).
fn list_of(v: &Value) -> Option<List> {
    let name = clean_text(v.get("n")?.as_str()?, 80);
    let from: Vec<&str> = v
        .get("r")?
        .as_array()?
        .iter()
        .map(|h| h.as_str().unwrap_or(""))
        .collect();
    let song = |row: &Value| {
        let h = *from.get(number(row.get(0)?)? as usize)?;
        let text =
            |i: usize, max| clean_text(row.get(i).and_then(Value::as_str).unwrap_or(""), max);
        is_hex_hash(h).then_some(())?;
        Some(Song {
            h: h.into(),
            i: number(row.get(1)?).filter(|i| *i < FILES * 10)?,
            title: text(2, 80),
            artist: text(3, 60),
        })
    };
    let rows = v.get("e")?.as_array()?;
    (!name.is_empty()).then(|| List {
        name,
        made: num(v, "c").unwrap_or(0),
        songs: rows.iter().filter_map(song).take(SONGS).collect(),
    })
}

impl List {
    /// The fields of its document.
    fn put(&self, d: &mut Map<String, Value>) {
        let mut from: Vec<&str> = Vec::new();
        let mut rows = Vec::new();
        for s in &self.songs {
            let at = from.iter().position(|h| *h == s.h).unwrap_or_else(|| {
                from.push(&s.h);
                from.len() - 1
            });
            rows.push(json!([at, s.i, s.title, s.artist]));
        }
        d.insert("n".into(), self.name.as_str().into());
        d.insert("c".into(), self.made.into());
        d.insert("r".into(), json!(from));
        d.insert("e".into(), rows.into());
    }

    fn sum(&self) -> String {
        let mut text = self.name.clone();
        for s in &self.songs {
            text += &format!("\n{}\t{}\t{}\t{}", s.h, s.i, s.title, s.artist);
        }
        hex(&crate::wants::sha256(text.as_bytes())[..8])
    }

    /// This list as another Mote has it, with the songs of `mine` that it was not told put back where they were.
    fn with_untold(mut self, mine: Option<&List>, told: impl Fn(&str) -> bool) -> List {
        for (at, s) in mine.iter().flat_map(|l| l.songs.iter().enumerate()) {
            if !told(&s.h) {
                self.songs.insert(at.min(self.songs.len()), s.clone());
            }
        }
        self
    }
}

/// The name, size and media files out of an item's document.
fn info_of(d: &Value) -> Info {
    let rows = d.get("mf").and_then(Value::as_array);
    let row = |r: &Value| {
        Some((
            number(r.get(0)?)?,
            r.get(1)?.as_str()?.to_string(),
            number(r.get(2)?)?,
        ))
    };
    let rows: Vec<_> = rows.into_iter().flatten().filter_map(row).collect();
    let long: usize = rows.iter().map(|r| r.1.len() + 24).sum();
    let count = num(d, "fc").filter(|n| *n <= FILES && !rows.is_empty() && long <= NAMES_MAX);
    Info {
        name: clean_text(d.get("n").and_then(Value::as_str).unwrap_or(""), NAME),
        size: num(d, "size").unwrap_or(0),
        files: count.map(|n| (n, rows)),
    }
}

impl Rec {
    fn to_json(&self) -> Value {
        let mut v = json!({ "h": self.id });
        match &self.what {
            What::Gone(t) => v["x"] = (*t).into(),
            What::Item { there, marks } => {
                if let Some((t, i)) = there {
                    v["a"] = (*t).into();
                    v["n"] = i.name.as_str().into();
                    v["s"] = i.size.into();
                    if let Some((n, rows)) = &i.files {
                        v["fc"] = (*n).into();
                        v["f"] = json!(rows);
                    }
                }
                if !marks.is_empty() {
                    let row = |(s, t, (a, b)): &(u32, u64, Val)| match s & 1 {
                        0 => json!([s / 2, t, a]),
                        _ => json!([s / 2, t, a, b]),
                    };
                    v["m"] = marks.iter().map(row).collect();
                }
            }
            What::List(t, l) => {
                if let Some(d) = v.as_object_mut() {
                    l.put(d);
                }
                v["u"] = (*t).into();
            }
        }
        v
    }

    /// One record of another Mote's, or `None` for one that says nothing this version can use. Fields it does not know
    /// are passed over: a later version may have more.
    fn parse(v: &Value) -> Option<Rec> {
        let id = v.get("h")?.as_str()?.to_string();
        let what = if !is_hex_hash(&id) && !is_list(&id) {
            return None;
        } else if let Some(x) = v.get("x") {
            What::Gone(number(x)?)
        } else if is_list(&id) {
            What::List(num(v, "u")?, list_of(v)?)
        } else {
            let there = match v.get("a") {
                Some(a) => Some((number(a)?, Rec::info(v)?)),
                None => None,
            };
            let marks = match v.get("m") {
                Some(m) => m
                    .as_array()?
                    .iter()
                    .map(Rec::mark)
                    .collect::<Option<Vec<_>>>()?,
                None => vec![],
            };
            let mut marks = marks;
            marks.sort_unstable();
            let once = marks.windows(2).all(|w| w[0].0 < w[1].0);
            let some = there.is_some() || !marks.is_empty();
            (some && marks.len() <= MARKS && once).then_some(())?;
            What::Item { there, marks }
        };
        Some(Rec { id, what })
    }

    fn mark(row: &Value) -> Option<(u32, u64, Val)> {
        let n: Vec<u64> = row.as_array()?.iter().map(number).collect::<Option<_>>()?;
        let (i, slot, t, v) = match n[..] {
            [i, t, w] => (i, 0, t, (w, 0)),
            [i, t, at, of] => (i, 1, t, (at, of)),
            _ => return None,
        };
        (i < FILES).then_some((i as u32 * 2 + slot, t, v))
    }

    fn info(v: &Value) -> Option<Info> {
        let name = clean_text(v.get("n")?.as_str()?, NAME);
        let files = match (num(v, "fc"), v.get("f").and_then(Value::as_array)) {
            (Some(n), Some(rows)) if n <= FILES => {
                let row = |r: &Value| {
                    let path = r.get(1)?.as_str()?;
                    let clean = clean_text(path, 1024) == path && !path.is_empty();
                    let i = number(r.get(0)?).filter(|i| *i < n && clean)?;
                    Some((i, path.to_string(), number(r.get(2)?)?))
                };
                let rows: Option<Vec<_>> = rows.iter().map(row).collect();
                // ascending, as the page writes them, so each once
                let rows = rows.filter(|r| r.windows(2).all(|w| w[0].0 < w[1].0));
                rows.map(|r| (n, r))
            }
            _ => None,
        };
        Some(Info {
            name,
            size: num(v, "s").unwrap_or(0),
            files,
        })
    }
}

/// A message, either way: how far its sender is with the other's ledger, and changes of its own.
#[derive(Debug)]
pub struct Message {
    now: u64,
    id: String,
    have: Option<(String, u64)>,
    after: u64,
    upto: u64,
    pub more: bool,
    recs: Vec<Rec>,
}

impl Message {
    /// Does it hold a change?
    pub fn says(&self) -> bool {
        !self.recs.is_empty()
    }
}

/// A message, opened. A record that makes no sense is left out; a message that makes none is `None`.
pub fn read(plain: &[u8]) -> Option<Message> {
    if plain.len() > MESSAGE_MAX {
        return None;
    }
    let v: Value = serde_json::from_slice(plain).ok()?;
    let id = |v: &Value| {
        let s = v.as_str()?;
        crate::nearby::bid_ok(s).then(|| s.to_string())
    };
    let have = match v.get("have")? {
        Value::Null => None,
        h => Some((id(h.get(0)?)?, number(h.get(1)?)?)),
    };
    let recs = v.get("recs")?.as_array()?;
    let (after, upto) = (num(&v, "after")?, num(&v, "upto")?);
    let ok = v.get("v")? == VERSION && after <= upto && recs.len() <= RECORDS_MAX;
    ok.then_some(())?;
    let recs: Vec<Rec> = recs.iter().filter_map(Rec::parse).collect();
    let ids = recs.iter().map(|r| r.id.clone()).collect::<BTreeSet<_>>();
    (ids.len() == recs.len()).then_some(())?;
    Some(Message {
        now: num(&v, "now")?,
        id: id(v.get("id")?)?,
        have,
        after,
        upto,
        more: v.get("more")?.as_bool()?,
        recs,
    })
}

// ---- the library's documents ----

fn item_marks(d: &Value, now: u64) -> BTreeMap<u32, (Val, u64)> {
    let mut out: BTreeMap<u32, (Val, u64)> = BTreeMap::new();
    let of = |k: &str| {
        let m = d.get(k).and_then(Value::as_object);
        let rows = m.into_iter().flatten();
        rows.filter_map(|(k, v)| {
            Some((k.parse::<u32>().ok().filter(|i| u64::from(*i) < FILES)?, v))
        })
    };
    for (i, v) in of("w") {
        if let Some(w) = number(v).filter(|w| *w > 0) {
            out.insert(i * 2, ((w, 0), w.saturating_mul(1000).min(now)));
        }
    }
    for (i, v) in of("pos") {
        let n = |at: usize| v.get(at).and_then(number);
        let v = (n(0).unwrap_or(0), n(1).unwrap_or(0));
        if v != NONE {
            let s = n(2).unwrap_or(0);
            out.insert(i * 2 + 1, (v, s.saturating_mul(1000).min(now)));
        }
    }
    while out.len() > MARKS {
        out.pop_last();
    }
    out
}

fn set_mark(d: &mut Map<String, Value>, slot: u32, v: Val, t: u64) {
    let (k, new) = match slot & 1 {
        0 => ("w", json!(v.0)),
        _ => ("pos", json!([v.0, v.1, t / 1000])),
    };
    let mut m = map(d.remove(k));
    let file = (slot / 2).to_string();
    match v == NONE {
        true => m.remove(&file),
        false => m.insert(file, new),
    };
    if !m.is_empty() {
        d.insert(k.into(), m.into());
    }
}

fn doc(lib: &Lib, id: &str) -> Option<Value> {
    let i = lib.items.get(id).filter(|i| !i.tomb)?;
    let v: Value = serde_json::from_str(i.doc.get()).ok()?;
    v.is_object().then_some(v)
}

/// The torrents of a list's songs.
fn songs(lib: &Lib, id: &str) -> BTreeSet<String> {
    let l = doc(lib, id).as_ref().and_then(list_of);
    let l = l.into_iter().flat_map(|l| l.songs);
    l.map(|s| s.h).collect()
}

fn map(v: Option<Value>) -> Map<String, Value> {
    match v {
        Some(Value::Object(m)) => m,
        _ => Map::new(),
    }
}

/// An item of a network beside BitTorrent: it names a person, and stays here.
fn of_network(d: &Value) -> bool {
    d.get("nw").is_some_and(|n| !n.is_null())
}

// ---- the merge ----

/// How records of one message are applied.
struct How<'a> {
    from: &'a str,
    since: u64,
    now: u64,
    /// Their clock less this one, where they are apart.
    skew: i64,
    room: Room,
    back: &'a Back,
}

/// How much is here, so that another Mote cannot fill the library.
struct Room {
    items: usize,
    lists: usize,
    bytes: usize,
    /// Everything in the library, removed or not.
    rows: usize,
    marks: usize,
}

impl Room {
    fn of(l: &Ledger, lib: &Lib) -> Room {
        let live = || l.things.iter().filter(|(_, t)| t.on);
        let lists = live().filter(|(id, _)| is_list(id)).count();
        // not the pictures
        let main = lib.items.iter().filter(|(id, _)| main_doc(id));
        Room {
            items: live().count() - lists,
            lists,
            bytes: main.map(|(_, i)| i.doc.get().len()).sum(),
            rows: lib.items.len(),
            marks: l.things.values().map(|t| t.marks.len()).sum(),
        }
    }

    /// Is there a place for one more? Then it is taken. `new`: the library has not even its tombstone.
    fn take(&mut self, list: bool, new: bool) -> bool {
        let (n, most) = match list {
            true => (&mut self.lists, LISTS),
            false => (&mut self.items, ITEMS),
        };
        let ok = *n < most && (!new || self.rows < ROWS);
        *n += usize::from(ok);
        self.rows += usize::from(ok && new);
        ok
    }

    /// May a document of `old` bytes become `new` ones? What is there already may grow beyond what would still be added,
    /// so that its marks go on in a large library, but not without end.
    fn grow(&mut self, old: usize, new: usize, there: bool) -> bool {
        let most = LIBRARY_BYTES * (1 + usize::from(there));
        let ok = new <= old || self.bytes + (new - old) <= most;
        if ok {
            self.bytes = (self.bytes + new).saturating_sub(old);
        }
        ok
    }
}

impl How<'_> {
    /// One of their times by this clock, and never later than now: a clock that is ahead wins once, not for ever.
    fn time(&self, t: u64) -> u64 {
        let t = (t as i64).saturating_sub(self.skew).max(1) as u64;
        match self.skew {
            0 if t <= self.now + APART_MS => t,
            _ => t.min(self.now),
        }
    }

    /// Is `at` later than what is known of the same value, so that others are to hear of it? Between clocks that are apart
    /// a time shifts a little on each way: that alone must not go round for ever.
    fn later(&self, old: u64, at: u64) -> bool {
        at > old && (self.skew == 0 || at > old + APART_MS)
    }
}

/// What came of a message.
#[derive(Debug, PartialEq, Eq)]
pub enum Taken {
    /// Not in step with that one (any more).
    Off,
    /// The clocks are more than a day apart.
    Clock,
    Yes,
}

/// For the owner's page.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Shown {
    /// When both had said all (ms); 0: never.
    pub last: u64,
    pub waits: usize,
    pub untold: usize,
    pub full: u64,
}

impl Ledger {
    pub fn new() -> Result<Ledger, String> {
        Ok(Ledger {
            v: VERSION,
            id: hex(&random::<8>()?),
            ..Ledger::default()
        })
    }

    pub fn parse_file(b: &[u8]) -> Result<Ledger, String> {
        let l: Ledger = serde_json::from_slice(b).map_err(|e| format!("bad shape: {e}"))?;
        if l.v != VERSION {
            return Err("written by another version".into());
        }
        let ids = l.things.keys().all(|k| is_hex_hash(k) || is_list(k));
        let told = |t: &Thing| t.r <= l.rev && t.marks.values().all(|m| m.r <= l.rev);
        let numbers = l.things.values().all(told);
        if !crate::nearby::bid_ok(&l.id) || !ids || !numbers {
            return Err("bad entry".into());
        }
        Ok(l)
    }

    /// After a start. What the last run told others and did not write down has a number they may have noted: it is never
    /// given to something else.
    pub fn started(&mut self) {
        self.rev += 1 << 20;
    }

    /// Changes whenever something is to be written down soon.
    pub fn outline(&self) -> [u64; 5] {
        let p = || self.peers.values();
        let untold: usize = p().map(|p| p.untold.len()).sum();
        [
            self.rev,
            p().map(|p| p.have).sum(),
            p().map(|p| p.given).sum(),
            untold as u64,
            p().count() as u64,
        ]
    }

    pub fn file_bytes(&self) -> Vec<u8> {
        serde_json::to_vec(self).unwrap_or_default()
    }

    /// With whom it is turned on now. Who is not named is forgotten.
    pub fn only(&mut self, on: &BTreeSet<String>, now: u64) {
        self.peers.retain(|k, _| on.contains(k));
        for t in self.things.values_mut() {
            t.knows.retain(|k| on.contains(k));
        }
        for k in on {
            self.peers.entry(k.clone()).or_insert_with(|| Peer {
                since: now,
                ..Peer::default()
            });
        }
    }

    /// `from` and `to` were two names of one Mote, each with an exchange of its own: `to` from now on. What only one of
    /// them had heard is told again. -> was there anything of `from`?
    pub fn join(&mut self, from: &str, to: &str) -> bool {
        let mut any = false;
        let mut name = |x: &mut Option<String>| {
            if x.as_deref() == Some(from) {
                (*x, any) = (Some(to.into()), true);
            }
        };
        for t in self.things.values_mut() {
            name(&mut t.by);
            name(&mut t.src);
            t.marks.values_mut().for_each(|m| name(&mut m.by));
            if t.knows.remove(from) {
                t.knows.insert(to.into());
            }
        }
        let Some(a) = self.peers.remove(from) else {
            return any;
        };
        let p = match self.peers.remove(to) {
            Some(b) => {
                let apart = a.given != b.given;
                let mut p = a.with(b);
                if apart {
                    p.all = self.rev; // the lower one may be that of a Mote that lost what it had said
                }
                p
            }
            None => a,
        };
        self.peers.insert(to.into(), p);
        true
    }

    pub fn is_on(&self, key: &str) -> bool {
        self.peers.contains_key(key)
    }

    /// Has it never said that it is turned on there too?
    pub fn is_new(&self, key: &str) -> bool {
        self.peers.get(key).is_none_or(|p| p.id.is_empty())
    }

    pub fn on(&self) -> bool {
        !self.peers.is_empty()
    }

    pub fn rev(&self) -> u64 {
        self.rev
    }

    fn next(&mut self) -> u64 {
        self.rev += 1;
        self.rev
    }

    /// Everything the library changed since the last time. `seen`: up to which `rev` the browser that changed it had read
    /// the library; what was written there later, it did not take away on purpose.
    pub fn note(&mut self, lib: &mut Lib, seen: Option<u64>, now: u64) {
        // another file than before: an older copy, or a new one after the old could not be read
        let older = lib.rev < self.lib;
        let from = if older { 0 } else { self.lib };
        if older {
            // what is missing now was not removed: it is not known here any more. And whoever had read the other file is behind
            self.things
                .retain(|id, t| !t.on || lib.items.get(id).is_some_and(|i| !i.tomb));
            let next = lib.rev + 1;
            for (id, t) in self.things.iter_mut() {
                t.wrote = next;
                // an earlier state of a list is not what was noted: the later one comes back from whoever has it
                let same = |l: List| l.sum() == t.sum;
                if t.on && is_list(id) && !doc(lib, id).as_ref().and_then(list_of).is_some_and(same)
                {
                    t.t = 0;
                }
            }
            // all of them tell again what they have
            self.peers.values_mut().for_each(|p| p.have = 0);
        }
        let new = |(k, i): &(&String, &crate::library::Item)| {
            i.rev > from && main_doc(k) && (is_hex_hash(k) || is_list(k))
        };
        let changed: Vec<(String, u64, bool)> = lib
            .items
            .iter()
            .filter(new)
            .map(|(k, i)| (k.clone(), i.u.min(now), i.tomb))
            .collect();
        for (id, u, tomb) in changed {
            let wrote = self.things.get(&id).map_or(0, |t| t.wrote);
            let stale = older || (wrote > 0 && seen.is_none_or(|s| wrote > s));
            if tomb {
                self.gone_here(&id, u);
            } else if let Some(d) = doc(lib, &id) {
                match is_list(&id) {
                    true => self.list_here(lib, &id, &d, u, stale, now),
                    false => self.item_here(lib, &id, d, u, stale, now),
                }
            }
        }
        self.lib = lib.rev;
    }

    fn gone_here(&mut self, id: &str, u: u64) {
        let known = self.things.get(id).map(|t| {
            let last = t.marks.values().map(|m| m.t).fold(t.t, u64::max);
            (t.on, t.t, last)
        });
        match known {
            // older than what is known of it: a browser's old copy, taken by a library that had lost the newer one. It is
            // gone here, and nobody is told
            Some((true, _, last)) if u + APART_MS >= last => {
                let r = self.next();
                let t = self.things.get_mut(id).unwrap();
                (t.on, t.t, t.r, t.by) = (false, u.max(t.t + 1), r, None);
                t.marks.clear();
            }
            Some((false, ..)) => {}
            _ => {
                let t = Thing {
                    t: u,
                    ..Thing::default()
                };
                self.things.insert(id.into(), t);
            }
        }
    }

    /// Removed by another Mote, and a browser that had not heard of it sent it again.
    fn bury_again(&mut self, lib: &mut Lib, id: &str, now: u64) {
        if let (Some(rev), Some(t)) = (bury(lib, id, now), self.things.get_mut(id)) {
            t.wrote = rev;
        }
    }

    fn item_here(&mut self, lib: &mut Lib, id: &str, d: Value, u: u64, stale: bool, now: u64) {
        if of_network(&d) {
            self.things.remove(id);
            return;
        }
        let added = num(&d, "added").filter(|a| *a > 0).unwrap_or(u).min(now);
        let was = self.things.get(id).map(|t| (t.on, t.t));
        match was {
            Some((true, _)) => {}
            Some((false, t)) if added <= t && stale => return self.bury_again(lib, id, now),
            _ => {
                let r = self.next();
                let t = self.things.entry(id.into()).or_default();
                let at = match was {
                    Some((_, gone)) if added <= gone => u.max(gone + 1),
                    _ => added,
                };
                (t.on, t.t, t.r, t.by) = (true, at, r, None);
                t.src = None;
                t.marks.clear();
            }
        }
        let theirs = item_marks(&d, now);
        let r = self.rev + 1;
        let t = self.things.get_mut(id).unwrap();
        let mut back = Vec::new();
        let mut changed = false;
        let files: BTreeSet<u32> = theirs.keys().chain(t.marks.keys()).copied().collect();
        for i in files {
            let (v, at) = theirs.get(&i).copied().unwrap_or_default();
            let (old, old_t) = t
                .marks
                .get(&i)
                .map_or_else(Default::default, |m| (m.v, m.t));
            if v == old {
                continue;
            }
            // a place goes when its file was watched to the end
            let seen = |w: &(Val, u64)| w.1 >= old_t;
            let ended = i & 1 == 1 && theirs.get(&(i - 1)).is_some_and(seen);
            if stale && at <= old_t && !ended {
                back.push((i, old, old_t));
                continue;
            }
            if t.marks.len() >= MARKS && !t.marks.contains_key(&i) {
                continue;
            }
            let at = if at > old_t { at } else { u.max(old_t + 1) };
            let m = Mark {
                v,
                t: at,
                r,
                by: None,
            };
            t.marks.insert(i, m);
            changed = true;
        }
        if changed {
            self.rev = r;
        }
        if !back.is_empty() {
            let mut d = map(Some(d));
            back.iter()
                .for_each(|(i, v, at)| set_mark(&mut d, *i, *v, *at));
            if let Some(rev) = write(lib, id, d, now) {
                self.things.get_mut(id).unwrap().wrote = rev;
            }
        }
    }

    fn list_here(&mut self, lib: &mut Lib, id: &str, d: &Value, u: u64, stale: bool, now: u64) {
        let Some(l) = list_of(d) else { return };
        let sum = l.sum();
        let was = self.things.get(id).map(|t| (t.on, t.t, t.sum == sum));
        let at = match was {
            Some((true, _, true)) => return,
            // an old copy, as with a removal
            Some((true, t, _)) if u + APART_MS < t => return,
            Some((false, _, _)) if stale => return self.bury_again(lib, id, now),
            Some((_, t, _)) => u.max(t + 1),
            None => u,
        };
        let r = self.next();
        let t = self.things.entry(id.into()).or_default();
        (t.on, t.t, t.r, t.by, t.sum) = (true, at, r, None, sum);
    }

    /// What `key` does not have yet, as a message. `tell`: may it know of this torrent? `hello`: ask whether it is turned on
    /// there, and say nothing yet. -> the message, and up to which change of this ledger it goes
    pub fn message(
        &mut self,
        lib: &Lib,
        key: &str,
        tell: &dyn Fn(&str) -> bool,
        hello: bool,
        now: u64,
    ) -> Option<(Value, bool)> {
        let p = self.peers.get(key)?;
        let have = (!p.id.is_empty()).then(|| json!([p.id, p.have]));
        let mut due = p.due(key);
        due.after = if hello { 0 } else { p.given.min(self.rev) };
        let after = due.after;
        let (mut upto, mut more, mut size) = (after, false, 0);
        let mut recs = Vec::new();
        if !hello {
            // told now what could not be told before: a change like any other, for whoever counts from here
            let may: BTreeSet<String> = p.untold.iter().filter(|h| tell(h)).cloned().collect();
            if !may.is_empty() {
                // a number of its own for each: a message may end between two
                let mut r = self.rev;
                for (id, t) in self.things.iter_mut().filter(|(_, t)| t.on) {
                    let list = is_list(id) && songs(lib, id).iter().any(|h| may.contains(h));
                    if list || may.contains(id) {
                        r += 1;
                        (t.r, t.by) = (r, None);
                        t.t += u64::from(list); // or its older one would stand there
                        t.marks.values_mut().for_each(|m| m.r = r);
                    }
                }
                self.rev = r;
                self.peers.get_mut(key)?.untold.retain(|h| !may.contains(h));
            }
            let first = |(id, t): (&String, &Thing)| Some((t.first(&due)?, id.clone()));
            let mut new: Vec<(u64, String)> = self.things.iter().filter_map(first).collect();
            new.sort_unstable();
            for (r, id) in new {
                let t = &self.things[&id];
                let knows = t.knows.contains(key);
                if !is_list(&id) && !knows && !tell(&id) {
                    if t.on {
                        self.peers.get_mut(key)?.untold.insert(id);
                    }
                    upto = r;
                    continue;
                }
                if is_list(&id) && t.on {
                    let of = songs(lib, &id).into_iter();
                    let not: Vec<String> = of.filter(|h| !self.told(key, h, tell)).collect();
                    self.peers.get_mut(key)?.untold.extend(not);
                }
                // what it never heard of need not be taken away there
                let t = &self.things[&id];
                let rec = (t.on || knows)
                    .then(|| self.record(lib, &due, &id, tell, now))
                    .flatten();
                let Some(rec) = rec.map(|r| r.to_json()) else {
                    upto = r;
                    continue;
                };
                let len = rec.to_string().len();
                if !recs.is_empty() && size + len > BATCH {
                    more = true;
                    break;
                }
                size += len;
                recs.push(rec);
                upto = r;
                self.things.get_mut(&id)?.knows.insert(key.into());
            }
            if !more {
                upto = self.rev;
            }
        }
        let v = json!({ "v": VERSION, "now": now, "id": self.id, "have": have, "after": after,
                        "upto": upto, "more": more, "recs": recs });
        Some((v, more))
    }

    /// Was `key` told of this torrent, or may it be?
    fn told(&self, key: &str, h: &str, tell: &dyn Fn(&str) -> bool) -> bool {
        let held = self.peers.get(key).is_some_and(|p| p.untold.contains(h));
        self.things.get(h).is_some_and(|t| t.knows.contains(key)) || (!held && tell(h))
    }

    /// The torrents of which `message` and `take` will want to know whether `key` may be told.
    pub fn asks(&self, lib: &Lib, key: &str, m: Option<&Message>) -> BTreeSet<String> {
        let Some(p) = self.peers.get(key) else {
            return BTreeSet::new();
        };
        let mut out = p.untold.clone();
        for (id, t) in self.things.iter().filter(|(_, t)| t.on) {
            if !is_list(id) {
                if !t.knows.contains(key) {
                    out.insert(id.clone());
                }
            } else if t.first(&p.due(key)).is_some()
                || m.is_some_and(|m| m.recs.iter().any(|r| r.id == *id))
            {
                out.extend(songs(lib, id));
            }
        }
        out
    }

    /// What other Motes removed here since the last time, as it was.
    pub fn removed(&mut self) -> Vec<Gone> {
        std::mem::take(&mut self.out)
    }

    fn record(
        &self,
        lib: &Lib,
        due: &Due,
        id: &str,
        tell: &dyn Fn(&str) -> bool,
        now: u64,
    ) -> Option<Rec> {
        let t = &self.things[id];
        // a change soon after another one has a time just after it, and the other Mote would take it for the earlier one
        let now = now + APART_MS;
        let what = if !t.on {
            What::Gone(t.t.min(now))
        } else if is_list(id) {
            let mut l = list_of(&doc(lib, id)?)?;
            l.songs.retain(|s| self.told(due.to, &s.h, tell));
            What::List(t.t.min(now), l)
        } else {
            let d = doc(lib, id).filter(|d| !of_network(d))?;
            let marks = t.marks.iter().filter(|(_, m)| due.is(&m.by, m.r));
            What::Item {
                there: due.is(&t.by, t.r).then(|| (t.t.min(now), info_of(&d))),
                marks: marks.map(|(i, m)| (*i, m.t.min(now), m.v)).collect(),
            }
        };
        Some(Rec {
            id: id.into(),
            what,
        })
    }

    /// A message of `key`: its word on what it has, and its changes, into the library.
    pub fn take(
        &mut self,
        lib: &mut Lib,
        back: &Back,
        key: &str,
        m: &Message,
        tell: &dyn Fn(&str) -> bool,
        now: u64,
    ) -> Taken {
        self.note(lib, None, now);
        let rev = self.rev;
        let id = self.id.clone();
        let Some(p) = self.peers.get_mut(key) else {
            return Taken::Off;
        };
        let apart = m.now.abs_diff(now);
        if apart > CLOCK_MS {
            return Taken::Clock;
        }
        let given = match &m.have {
            Some((i, r)) if *i == id && *r <= rev => *r,
            _ => 0,
        };
        // it had more before: its library or its ledger was lost
        if given < p.given {
            p.all = rev;
        }
        p.given = given;
        // a copy of this very data directory has the same ledger: whatever it says is about itself
        if m.id == id {
            return Taken::Off;
        }
        if p.id != m.id {
            if m.after > 0 {
                return Taken::Yes; // it hears from the answer that all of it is wanted
            }
            (p.id, p.have) = (m.id.clone(), 0);
        }
        if m.after > p.have {
            return Taken::Yes;
        }
        if apart <= APART_MS {
            self.set_right(now);
        }
        let mut how = How {
            from: key,
            since: self.peers.get(key).map_or(now, |p| p.since),
            now,
            skew: match apart > APART_MS {
                true => m.now as i64 - now as i64,
                false => 0,
            },
            room: Room::of(self, lib),
            back,
        };
        for r in &m.recs {
            self.apply(lib, r, &mut how, tell);
        }
        self.lib = lib.rev;
        if let Some(p) = self.peers.get_mut(key) {
            p.have = p.have.max(m.upto);
        }
        Taken::Yes
    }

    /// The other clock says the same as this one: a time later than now is from when this one was wrong.
    fn set_right(&mut self, now: u64) {
        let right = |t: &mut u64| {
            if *t > now + APART_MS {
                *t = now;
            }
        };
        for t in self.things.values_mut() {
            right(&mut t.t);
            t.marks.values_mut().for_each(|m| right(&mut m.t));
        }
        self.peers.values_mut().for_each(|p| right(&mut p.since));
    }

    /// Both have said all.
    pub fn done(&mut self, key: &str, now: u64) {
        if let Some(p) = self.peers.get_mut(key) {
            p.last = now;
        }
    }

    fn apply(&mut self, lib: &mut Lib, rec: &Rec, how: &mut How, tell: &dyn Fn(&str) -> bool) {
        let id = rec.id.as_str();
        match &rec.what {
            What::Gone(x) => {
                let at = how.time(*x);
                // of before it was turned on, or never here
                let Some(t) = self.things.get(id).filter(|_| at + APART_MS >= how.since) else {
                    return;
                };
                if !t.on || at < t.t {
                    return;
                }
                if let Some(d) = doc(lib, id) {
                    let own = t.src.as_deref() == Some(how.from);
                    self.out.push((id.into(), d, own));
                }
                let r = self.next();
                let t = self.things.get_mut(id).unwrap();
                (t.on, t.t, t.r, t.by) = (false, at, r, Some(how.from.into()));
                t.marks.clear();
                self.bury_again(lib, id, how.now);
            }
            What::Item { there, marks } => self.apply_item(lib, id, there.as_ref(), marks, how),
            What::List(at, l) => self.apply_list(lib, id, *at, l, how, tell),
        }
    }

    fn fits(&mut self, how: &How, ok: bool) -> bool {
        if let (false, Some(p)) = (ok, self.peers.get_mut(how.from)) {
            p.full += 1;
        }
        ok
    }

    /// `write`, as far as there is room. `there`: it is in the library already.
    fn put(
        &mut self,
        lib: &mut Lib,
        how: &mut How,
        id: &str,
        mut d: Map<String, Value>,
        there: bool,
    ) -> Option<u64> {
        // `write` sets both: they count too
        d.insert("h".into(), id.into());
        d.insert("u".into(), how.now.into());
        let old = lib.items.get(id).map_or(0, |i| i.doc.get().len());
        let new = serde_json::to_string(&d).map_or(usize::MAX, |s| s.len());
        let ok = how.room.grow(old, new, there);
        self.fits(how, ok)
            .then(|| write(lib, id, d, how.now))
            .flatten()
    }

    fn apply_item(
        &mut self,
        lib: &mut Lib,
        id: &str,
        there: Option<&(u64, Info)>,
        marks: &[(u32, u64, Val)],
        how: &mut How,
    ) {
        let mut d = map(doc(lib, id));
        // something of a network has this id here
        if of_network(&Value::Object(d.clone())) {
            return;
        }
        let before = self.things.get(id).cloned();
        let was = before.as_ref().map(|t| (t.on, t.t));
        let mut wrote = false;
        if was.is_none_or(|w| !w.0) {
            let Some((at, i)) = there.map(|(a, i)| (how.time(*a), i)) else {
                return;
            };
            if was.is_some_and(|(_, gone)| at <= gone) {
                return; // removed here since
            }
            if i.name.is_empty() {
                return;
            }
            let ok = how.room.take(false, !lib.items.contains_key(id));
            if !self.fits(how, ok) {
                return;
            }
            // removed here by another Mote: it is what it was, with the marks, which are news there
            let kept = how.back.get(id, how.now);
            d = map(kept.map(|w| w.doc.clone()));
            let r = self.next();
            let as_it_was = |(i, (v, t))| {
                let by = None;
                (i, Mark { v, t, r, by })
            };
            let marks = item_marks(&Value::Object(d.clone()), how.now);
            how.room.marks += marks.len();
            d.insert("n".into(), i.name.as_str().into());
            d.insert("size".into(), i.size.into());
            d.insert("added".into(), at.into());
            if kept.is_none() {
                d.insert("tr".into(), json!([]));
                d.insert("tp".into(), 1.into()); // which trackers it has was not said
                d.insert("opened".into(), at.into());
            }
            let t = self.things.entry(id.into()).or_default();
            (t.on, t.t, t.r, t.by) = (true, at, r, Some(how.from.into()));
            t.src = kept.is_none_or(|w| w.own).then(|| how.from.into());
            t.marks = marks.into_iter().map(as_it_was).collect();
            wrote = true;
        } else if d.is_empty() {
            return; // its document is lost: marks alone make none
        } else if let Some((at, _)) = there {
            let at = how.time(*at);
            let new = was.is_some_and(|w| how.later(w.1, at));
            let r = if new { self.next() } else { 0 };
            let t = self.things.get_mut(id).unwrap();
            t.t = t.t.max(at);
            if new {
                (t.r, t.by) = (r, Some(how.from.into()));
            }
        }
        if let (Some((_, i)), false) = (there, d.contains_key("fc")) {
            if let Some((n, rows)) = &i.files {
                d.insert("fc".into(), (*n).into());
                d.insert("mf".into(), json!(rows));
                wrote = true;
            }
        }
        let mut set: BTreeMap<u32, Mark> = BTreeMap::new();
        let mut again = false;
        let r = self.rev + 1;
        let t = self.things.get_mut(id).unwrap();
        let from = how.from;
        let mark = |v: Val, t: u64| Mark {
            v,
            t,
            r,
            by: Some(from.to_string()),
        };
        for (slot, at, v) in marks {
            let at = how.time(*at);
            let now = |slot: u32| {
                let m = set.get(&slot).or_else(|| t.marks.get(&slot));
                m.map_or((NONE, 0), |m| (m.v, m.t))
            };
            let (old, old_t) = now(*slot);
            let (seen, seen_t) = now(slot & !1);
            let (place, place_t) = now(slot | 1);
            let is_place = slot & 1 == 1;
            if (at, *v) <= (old_t, old)
                || (old_t == 0 && (t.marks.len() + set.len() >= MARKS || how.room.marks >= ALL_MARKS))
                // watched to its end since
                || (is_place && *v != NONE && seen != NONE && seen_t >= at)
            {
                continue;
            }
            if *v == old {
                if let Some(m) = t.marks.get_mut(slot) {
                    if how.later(m.t, at) {
                        (m.r, m.by) = (r, Some(from.to_string()));
                        again = true;
                    }
                    m.t = at;
                }
                continue;
            }
            how.room.marks += usize::from(old_t == 0);
            set.insert(*slot, mark(*v, at));
            if !is_place && *v != NONE && place != NONE && place_t <= at {
                set.insert(slot | 1, mark(NONE, at));
            }
        }
        set.iter()
            .for_each(|(slot, m)| set_mark(&mut d, *slot, m.v, m.t));
        t.knows.insert(how.from.into());
        if wrote || !set.is_empty() {
            // one that does not fit into the library any more is as it was
            match self.put(lib, how, id, d, was.is_some_and(|w| w.0)) {
                Some(rev) => {
                    again |= !set.is_empty();
                    let t = self.things.get_mut(id).unwrap();
                    t.wrote = rev;
                    t.marks.extend(set);
                }
                None => {
                    again = false;
                    match before {
                        Some(b) => self.things.insert(id.into(), b),
                        None => self.things.remove(id),
                    };
                }
            }
        }
        if again {
            self.rev = r;
        }
    }

    fn apply_list(
        &mut self,
        lib: &mut Lib,
        id: &str,
        at: u64,
        l: &List,
        how: &mut How,
        tell: &dyn Fn(&str) -> bool,
    ) {
        let at = how.time(at);
        // one that was removed by another Mote and returns: with the songs that were not told
        let kept = how.back.get(id, how.now);
        let d = doc(lib, id).or_else(|| kept.map(|w| w.doc.clone()));
        let mine = d.as_ref().and_then(list_of);
        let new = l
            .clone()
            .with_untold(mine.as_ref(), |h| self.told(how.from, h, tell));
        let sum = new.sum();
        let was = self.things.get(id).map(|t| (t.on, t.t, t.sum.clone()));
        match &was {
            Some((false, t, _)) if at <= *t => return,
            Some((true, t, s)) if (at, &sum) <= (*t, s) => return,
            Some((true, _, s)) if *s == sum => {
                let new = was.as_ref().is_some_and(|w| how.later(w.1, at));
                let r = if new { self.next() } else { 0 };
                let t = self.things.get_mut(id).unwrap();
                t.t = at;
                if new {
                    (t.r, t.by) = (r, Some(how.from.into()));
                }
                t.knows.insert(how.from.into());
                return;
            }
            Some((true, ..)) => {}
            _ => {
                let ok = how.room.take(true, !lib.items.contains_key(id));
                if !self.fits(how, ok) {
                    return;
                }
            }
        }
        let mut d = map(d);
        new.put(&mut d);
        let there = was.is_some_and(|w| w.0);
        let Some(rev) = self.put(lib, how, id, d, there) else {
            return;
        };
        let r = self.next();
        let t = self.things.entry(id.into()).or_default();
        (t.on, t.t, t.r, t.by) = (true, at, r, Some(how.from.into()));
        if !there {
            t.src = kept.is_none_or(|w| w.own).then(|| how.from.into());
        }
        (t.sum, t.wrote) = (sum, rev);
        t.knows.insert(how.from.into());
    }

    /// Removals and cleared marks that everybody has heard of are forgotten after the library's own time for them.
    pub fn prune(&mut self, now: u64) {
        let heard = self.peers.values().map(|p| p.given).min().unwrap_or(0);
        let old = |t: u64, r: u64| t < now.saturating_sub(TOMBSTONE_TTL_MS) && r <= heard;
        self.things.retain(|_, t| {
            t.marks.retain(|_, m| !(m.v == NONE && old(m.t, m.r)));
            t.on || !old(t.t, t.r)
        });
    }

    pub fn shown(&self, key: &str) -> Shown {
        let Some(p) = self.peers.get(key) else {
            return Shown::default();
        };
        let due = p.due(key);
        let waits = |(id, t): &(&String, &Thing)| {
            t.first(&due).is_some() && !p.untold.contains(*id) && (t.on || t.knows.contains(key))
        };
        let there = |id: &&String| self.things.get(*id).is_some_and(|t| t.on);
        Shown {
            last: p.last,
            waits: self.things.iter().filter(waits).count(),
            untold: p.untold.iter().filter(there).count(),
            full: p.full,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A day in 2027, in ms.
    const T: u64 = 1_800_000_000_000;
    const MIN: u64 = 60_000;
    const DAY_MS: u64 = 86_400_000;
    const L: &str = "_plabcdefghijkl";
    type Tell<'a> = &'a dyn Fn(&str) -> bool;
    const ANY: Tell<'static> = &|_| true;

    fn id(n: usize) -> String {
        format!("{n:040x}")
    }

    /// One Mote, in step with one other.
    struct Mote {
        l: Ledger,
        lib: Lib,
        back: Back,
        with: &'static str,
    }

    fn mote(with: &'static str, docs: &[Value]) -> Mote {
        let mut m = Mote {
            l: Ledger::new().unwrap(),
            lib: Lib::default(),
            back: Back::default(),
            with,
        };
        m.page(docs, None, T);
        m.l.only(&[with.to_string()].into(), T);
        m
    }

    fn two(a: &[Value], b: &[Value]) -> (Mote, Mote) {
        (mote("b", a), mote("a", b))
    }

    impl Mote {
        /// A browser that had read all of it up to `seen` sends documents.
        fn page(&mut self, docs: &[Value], seen: Option<u64>, now: u64) {
            let body = json!({ "full": false, "items": docs }).to_string();
            let (out, _) = crate::library::push(&mut self.lib, body.as_bytes(), now).unwrap();
            assert!(out.rejected.is_empty(), "{:?}", out.rejected);
            self.l.note(&mut self.lib, seen, now);
        }
        /// One that knows everything.
        fn fresh(&mut self, docs: &[Value], now: u64) {
            self.page(docs, Some(self.lib.rev), now);
        }
        fn doc(&self, id: &str) -> Value {
            doc(&self.lib, id).unwrap_or(Value::Null)
        }
        fn live(&self) -> usize {
            self.lib.items.values().filter(|i| !i.tomb).count()
        }
        fn says(&mut self, hello: bool, tell: Tell, now: u64) -> Message {
            let (v, _) = self
                .l
                .message(&self.lib, self.with, tell, hello, now)
                .unwrap();
            let text = v.to_string();
            assert!(text.len() < BATCH + (8 << 10), "{}", text.len());
            read(text.as_bytes()).unwrap()
        }
        fn hears(&mut self, m: &Message, tell: Tell, now: u64) {
            let (with, l) = (self.with, &mut self.l);
            let taken = l.take(&mut self.lib, &self.back, with, m, tell, now);
            assert_eq!(taken, Taken::Yes);
            self.back.keep(with, l.removed(), now);
            self.back.prune(&self.lib, now);
        }
        /// Whatever a Mote may say: these records, as the next ones of `from`.
        fn told(&mut self, from: &mut Mote, recs: Vec<Rec>, now: u64) {
            let mut m = from.says(false, ANY, now);
            m.recs = recs;
            self.hears(&m, ANY, now);
        }
        fn puts_back(&mut self, now: u64) {
            let all = self.back.put(&mut self.lib, self.with, now);
            assert!(all);
            let read = self.lib.rev;
            self.l.note(&mut self.lib, Some(read), now);
        }
    }

    /// All that `a` and `b` have to say, each by its own clock. -> the records that went
    fn talk_with(a: &mut Mote, b: &mut Mote, tell: Tell, now: (u64, u64)) -> usize {
        let mut said = 0;
        for _ in 0..500 {
            let hello = a.l.is_new(a.with);
            let m = a.says(hello, tell, now.0);
            b.hears(&m, ANY, now.1);
            let r = b.says(false, ANY, now.1);
            a.hears(&r, tell, now.0);
            said += m.recs.len() + r.recs.len();
            if !hello && !m.says() && !r.says() && !m.more && !r.more {
                return said;
            }
        }
        panic!("it never ends");
    }

    fn talk(a: &mut Mote, b: &mut Mote, now: u64) -> usize {
        talk_with(a, b, ANY, (now, now))
    }

    fn item(n: usize, u: u64) -> Value {
        json!({ "h": id(n), "u": u, "n": format!("Film {n}"), "size": 5, "added": u })
    }
    fn gone(n: usize, u: u64) -> Value {
        json!({ "h": id(n), "u": u, "x": 1 })
    }
    fn with(mut v: Value, k: &str, x: Value) -> Value {
        v[k] = x;
        v
    }
    fn list(u: u64, songs: &[usize]) -> Value {
        let r: Vec<String> = songs.iter().map(|n| id(*n)).collect();
        let e: Vec<Value> = (0..songs.len())
            .map(|i| json!([i, 0, format!("Song {i}"), "A band"]))
            .collect();
        json!({ "h": L, "u": u, "n": "Evening", "c": 1, "r": r, "e": e })
    }

    #[test]
    fn each_gets_what_the_other_has_and_nothing_that_is_its_own() {
        let mut a1 = with(item(1, T), "tr", json!(["http://t.example/secret"]));
        a1["mf"] = json!([[0, "a/film.mkv", 5]]);
        a1["fc"] = 2.into();
        a1["w"] = json!({ "0": T / 1000 });
        a1["pos"] = json!({ "1": [20, 90, T / 1000] });
        a1["pa"] = json!({ "plugin": 1 });
        let net = with(item(3, T), "nw", json!({ "net": "x", "user": "somebody" }));
        let art = json!({ "h": format!("{}.th", id(1)), "u": T, "d": "x" });
        let tags = json!({ "h": "_cols", "u": T, "c": [] });
        let (mut a, mut b) = two(&[a1, item(2, T), net, art, tags], &[item(4, T)]);
        let private = id(2);
        let tell = |h: &str| h != private;
        talk_with(&mut a, &mut b, &tell, (T + MIN, T + MIN));

        let d = b.doc(&id(1));
        assert_eq!(
            (&d["n"], &d["size"], &d["fc"]),
            (&json!("Film 1"), &json!(5), &json!(2))
        );
        assert_eq!(d["mf"], json!([[0, "a/film.mkv", 5]]));
        assert_eq!(d["w"], json!({ "0": T / 1000 }));
        assert_eq!(d["pos"], json!({ "1": [20, 90, T / 1000] }));
        assert_eq!(
            (&d["tr"], &d["tp"], &d["pa"]),
            (&json!([]), &json!(1), &Value::Null)
        );
        assert_eq!((b.live(), a.live()), (2, 6), "one there, one here");
        assert!(!a.doc(&id(4)).is_null());
        let shown = Shown {
            untold: 1,
            ..Shown::default()
        };
        assert_eq!(a.l.shown("b"), shown);
        assert_eq!(b.l.shown("a"), Shown::default());
        // the other's own is told to it, whatever is known here
        assert_eq!(talk_with(&mut a, &mut b, &|_| false, (T, T)), 0);
        // it was found not to be private, and is told without a change of its own
        talk(&mut a, &mut b, T + MIN);
        assert_eq!(b.doc(&id(2))["n"], "Film 2");
        assert_eq!(a.l.shown("b"), Shown::default());
    }

    #[test]
    fn both_changed_the_same_and_the_later_one_stays() {
        let watched = |s: u64| json!({ "0": T / 1000 + s });
        let place = |at: u64, s: u64| json!({ "0": [at, 90, T / 1000 + s] });
        let (mut a, mut b) = two(&[item(1, T)], &[item(1, T)]);
        talk(&mut a, &mut b, T);
        a.fresh(&[with(item(1, T + MIN), "pos", place(10, 60))], T + MIN);
        b.fresh(
            &[with(item(1, T + 2 * MIN), "pos", place(30, 120))],
            T + 2 * MIN,
        );
        talk(&mut a, &mut b, T + 3 * MIN);
        for m in [&a, &b] {
            assert_eq!(m.doc(&id(1))["pos"], place(30, 120));
        }
        // the place there is older than its end here
        a.fresh(
            &[with(item(1, T + 5 * MIN), "w", watched(300))],
            T + 5 * MIN,
        );
        b.fresh(
            &[with(item(1, T + 4 * MIN), "pos", place(50, 240))],
            T + 4 * MIN,
        );
        talk(&mut b, &mut a, T + 6 * MIN);
        for m in [&a, &b] {
            let d = m.doc(&id(1));
            assert_eq!((&d["w"], &d["pos"]), (&watched(300), &Value::Null));
        }
        // seen again there: both stand. Taken back by hand here: gone there too
        let again = with(item(1, T + 7 * MIN), "w", watched(300));
        b.fresh(&[with(again, "pos", place(5, 420))], T + 7 * MIN);
        talk(&mut a, &mut b, T + 8 * MIN);
        assert_eq!(a.doc(&id(1))["w"], watched(300));
        assert_eq!(a.doc(&id(1))["pos"], place(5, 420));
        a.fresh(&[item(1, T + 9 * MIN)], T + 9 * MIN);
        talk(&mut a, &mut b, T + 10 * MIN);
        assert!(b.doc(&id(1))["w"].is_null() && b.doc(&id(1))["pos"].is_null());
        assert_eq!(b.l.shown("a").waits + a.l.shown("b").waits, 0);
    }

    #[test]
    fn turned_on_it_brings_together_and_takes_nothing_away() {
        // removed here long before, watched there, and the other way round
        let w = with(item(2, T - MIN), "w", json!({ "0": 1000 }));
        let p = with(item(2, T - MIN), "pos", json!({ "0": [5, 9, 2000] }));
        let (mut a, mut b) = two(&[gone(1, T - 5), w], &[item(1, T - MIN), p]);
        a.page(&[item(3, T - 3)], None, T);
        talk(&mut a, &mut b, T);
        assert!(!b.doc(&id(1)).is_null(), "it stays there");
        assert!(a.doc(&id(1)).is_null(), "and stays removed here");
        for m in [&a, &b] {
            assert_eq!(m.doc(&id(2))["w"], json!({ "0": 1000 }));
            assert_eq!(m.doc(&id(2))["pos"], json!({ "0": [5, 9, 2000] }));
        }
        // a removal that a Mote says was before that counts for nothing
        let old = Rec {
            id: id(3),
            what: What::Gone(T - 9 * MIN),
        };
        let mut m = b.says(false, ANY, T);
        m.recs = vec![old];
        a.hears(&m, ANY, T);
        assert!(!a.doc(&id(3)).is_null());
    }

    #[test]
    fn removed_stays_removed_until_it_is_added_again() {
        let all: Vec<Value> = (1..=5).map(|n| item(n, T)).collect();
        let (mut a, mut b) = two(&all, &[]);
        talk(&mut a, &mut b, T);
        let seen = b.lib.rev;
        a.fresh(&[gone(1, T + MIN)], T + MIN);
        talk(&mut a, &mut b, T + MIN);
        assert!(b.lib.items[&id(1)].tomb);
        // a browser there that slept sends all it has
        b.page(
            &[with(item(1, T + 2 * MIN), "added", T.into())],
            Some(seen),
            T + 2 * MIN,
        );
        assert!(b.doc(&id(1)).is_null(), "and it goes there too");
        talk(&mut a, &mut b, T + 3 * MIN);
        assert!(a.doc(&id(1)).is_null());
        b.fresh(&[item(1, T + 4 * MIN)], T + 4 * MIN);
        talk(&mut a, &mut b, T + 4 * MIN);
        assert!(!a.doc(&id(1)).is_null(), "added again");
        // what is only missing was not removed: another library file, or none
        a.lib = Lib::default();
        a.l.note(&mut a.lib, None, T + 5 * MIN);
        talk(&mut a, &mut b, T + 5 * MIN);
        assert_eq!((a.live(), b.live()), (5, 5), "and it comes back");
    }

    #[test]
    fn a_browser_that_was_behind_takes_nothing_away() {
        let (mut a, mut b) = two(&[item(1, T)], &[item(1, T)]);
        talk(&mut a, &mut b, T);
        let seen = b.lib.rev;
        let w = json!({ "0": T / 1000 + 60 });
        a.fresh(&[with(item(1, T + MIN), "w", w.clone())], T + MIN);
        talk(&mut a, &mut b, T + MIN);
        // its document is newer and knows nothing of that
        let p = json!({ "1": [7, 9, T / 1000 + 120] });
        b.page(
            &[with(item(1, T + 2 * MIN), "pos", p.clone())],
            Some(seen),
            T + 2 * MIN,
        );
        assert_eq!((&b.doc(&id(1))["w"], &b.doc(&id(1))["pos"]), (&w, &p));
        // one that has read it means it
        b.fresh(&[with(item(1, T + 3 * MIN), "pos", p.clone())], T + 3 * MIN);
        talk(&mut a, &mut b, T + 3 * MIN);
        assert_eq!(
            (&a.doc(&id(1))["w"], &a.doc(&id(1))["pos"]),
            (&Value::Null, &p)
        );
    }

    #[test]
    fn a_wrong_clock_does_not_win_for_ever() {
        let (mut a, mut b) = two(&[item(1, T)], &[item(1, T)]);
        talk(&mut a, &mut b, T);
        // an hour ahead: what it says is moved by that hour, and a later change here wins
        let hour = 60 * MIN;
        let ahead = |at: u64, now: u64| {
            let p = json!({ "0": [at, 90, (now + hour) / 1000] });
            with(item(1, now + hour), "pos", p)
        };
        b.fresh(&[ahead(10, T + MIN)], T + MIN + hour);
        let now = T + 2 * MIN;
        talk_with(&mut a, &mut b, ANY, (now, now + hour));
        assert_eq!(a.doc(&id(1))["pos"]["0"], json!([10, 90, (T + MIN) / 1000]));
        let p = json!({ "0": [40, 90, T / 1000 + 180] });
        a.fresh(&[with(item(1, T + 3 * MIN), "pos", p)], T + 3 * MIN);
        let now = T + 4 * MIN;
        talk_with(&mut a, &mut b, ANY, (now, now + hour));
        assert_eq!(b.doc(&id(1))["pos"]["0"][0], 40);
        // its clock is set right: what it wrote before is not from the future any more
        b.fresh(&[ahead(50, T + 5 * MIN)], T + 5 * MIN + hour);
        let now = T + 6 * MIN;
        talk(&mut a, &mut b, now);
        assert_eq!(a.doc(&id(1))["pos"]["0"][0], 50, "once");
        let p = json!({ "0": [60, 90, now / 1000 + 60] });
        a.fresh(&[with(item(1, now + MIN), "pos", p)], now + MIN);
        talk(&mut a, &mut b, now + MIN);
        assert_eq!(b.doc(&id(1))["pos"]["0"][0], 60);
        // more than a day: nothing at all
        let m = b.says(false, ANY, now + 25 * hour);
        assert_eq!(
            a.l.take(&mut a.lib, &a.back, "b", &m, ANY, now),
            Taken::Clock
        );
        let mut far = b.says(false, ANY, now);
        far.recs = vec![Rec {
            id: id(1),
            what: What::Item {
                there: None,
                marks: vec![(1, NUMBER_MAX, (80, 90))],
            },
        }];
        a.hears(&far, ANY, now + 2 * MIN);
        assert_eq!(a.l.things[&id(1)].marks[&1].t, now + 2 * MIN);
    }

    #[test]
    fn away_for_a_month_it_goes_on_where_it_was() {
        let all: Vec<Value> = (1..=40).map(|n| item(n, T)).collect();
        let (mut a, mut b) = two(&all, &[]);
        assert_eq!(talk(&mut a, &mut b, T), 40);
        assert_eq!(talk(&mut a, &mut b, T), 0, "only changes");
        let later = T + 30 * DAY_MS;
        a.fresh(&[gone(1, later), item(41, later)], later);
        let p = json!({ "0": [5, 9, later / 1000] });
        b.fresh(
            &[with(with(item(2, later), "added", T.into()), "pos", p)],
            later,
        );
        assert_eq!((a.l.shown("b").waits, b.l.shown("a").waits), (2, 1));
        // both were started again meanwhile
        for m in [&mut a, &mut b] {
            m.l = Ledger::parse_file(&m.l.file_bytes()).unwrap();
            m.l.started();
            m.l.prune(later);
        }
        assert_eq!(talk(&mut a, &mut b, later), 3);
        assert_eq!((a.live(), b.live()), (40, 40));
        assert_eq!(a.doc(&id(2))["pos"]["0"][0], 5);
        // half a year after everybody heard of it the removal is forgotten
        assert!(a.l.things.contains_key(&id(1)));
        a.l.prune(later + TOMBSTONE_TTL_MS + 1);
        assert!(!a.l.things.contains_key(&id(1)));
    }

    #[test]
    fn a_ledger_that_was_lost_is_told_all_again() {
        let (mut a, mut b) = two(&[item(1, T)], &[item(2, T)]);
        talk(&mut a, &mut b, T);
        b.l = Ledger::new().unwrap();
        b.l.only(&["a".to_string()].into(), T);
        b.l.note(&mut b.lib, None, T);
        a.fresh(&[item(3, T + MIN)], T + MIN);
        talk(&mut a, &mut b, T + MIN);
        talk(&mut b, &mut a, T + MIN);
        assert_eq!((a.live(), b.live()), (3, 3));
        // one that says where it is in another ledger, or beyond this one, begins at the start
        let mut m = a.says(false, ANY, T + MIN);
        m.have = Some((b.l.id.clone(), b.l.rev + 5));
        b.hears(&m, ANY, T + MIN);
        assert_eq!(b.l.peers["a"].given, 0);
        // a message that leaves something out is not taken, and is asked for again
        let mut m = a.says(false, ANY, T + MIN);
        let have = b.l.peers["a"].have;
        (m.after, m.upto) = (have + 3, have + 4);
        b.hears(&m, ANY, T + MIN);
        assert_eq!(b.l.peers["a"].have, have);
    }

    #[test]
    fn removals_follow_all_of_them_and_can_be_put_back() {
        let pos = json!({ "0": [30, 90, T / 1000] });
        let mut all: Vec<Value> = (1..=60).map(|n| item(n, T)).collect();
        all[0] = with(with(item(1, T), "pos", pos.clone()), "mine", 7.into());
        all.push(list(T, &[1, 2]));
        let (mut a, mut b) = two(&[], &all);
        talk(&mut a, &mut b, T);
        let mut none: Vec<Value> = (1..=60).map(|n| gone(n, T + MIN)).collect();
        none.push(json!({ "h": L, "u": T + MIN, "x": 1 }));
        a.fresh(&none, T + MIN);
        talk(&mut a, &mut b, T + MIN);
        assert_eq!((a.live(), b.live()), (0, 0), "also the last one");
        assert!(b.back.count("a") == 61 && b.l.removed().is_empty());
        let now = T + 2 * MIN;
        b.puts_back(now);
        talk(&mut a, &mut b, now);
        assert_eq!((a.live(), b.live()), (61, 61), "there too");
        for m in [&a, &b] {
            assert_eq!(m.doc(&id(1))["pos"], pos);
            assert_eq!(m.doc(L)["e"].as_array().unwrap().len(), 2);
        }
        assert_eq!(b.doc(&id(1))["mine"], 7);
        assert_eq!(talk(&mut a, &mut b, now + MIN), 0, "and it stays so");
    }

    /// Two that have the same, with marks and a list; what `a` does then is a fault, and `b` is to lose nothing.
    fn same() -> (Mote, Mote) {
        let w = |n| with(item(n, T), "w", json!({ "0": T / 1000 }));
        let (mut a, mut b) = two(&[w(1), w(2), list(T, &[1, 2])], &[w(3)]);
        talk(&mut a, &mut b, T);
        // later than the copies above
        let p = json!({ "1": [7, 9, T / 1000 + 600] });
        let two = with(w(2), "u", (T + 10 * MIN).into());
        let l = list(T + 10 * MIN, &[1, 2, 3]);
        a.fresh(&[with(two, "pos", p), l], T + 10 * MIN);
        talk(&mut a, &mut b, T + 10 * MIN);
        assert_eq!((a.live(), b.live()), (4, 4));
        (a, b)
    }

    fn lost_nothing(a: &mut Mote, b: &mut Mote, now: u64) {
        talk(a, b, now);
        talk(b, a, now + MIN);
        assert_eq!(b.live(), 4);
        for n in 1..=3 {
            assert_eq!(b.doc(&id(n))["w"]["0"], T / 1000, "{n}");
        }
        assert_eq!(b.doc(&id(2))["pos"]["1"][0], 7);
        assert_eq!(b.doc(L)["e"].as_array().unwrap().len(), 3);
        assert_eq!(b.back.count("a"), 0);
    }

    #[test]
    fn a_library_that_is_empty_or_was_set_aside_removes_nothing_there() {
        let now = T + 20 * MIN;
        // empty; or a browser that was away fills the new one: old removals, copies without the marks, a shorter list
        let none: [Value; 0] = [];
        let bare = [item(1, T), item(2, T), list(T, &[1])];
        let old = [gone(1, T - MIN), gone(2, T + MIN), gone(3, T + MIN)];
        for (docs, anew, first) in [
            (&none[..], false, false),
            (&none[..], true, false),
            (&bare[..], false, false),
            (&old[..], false, false),
            (&bare[..], false, true),
            (&old[..], false, true),
            (&bare[..], true, true),
            (&old[..], true, true),
        ] {
            let (mut a, mut b) = same();
            a.lib = Lib::default();
            if anew {
                a.l = Ledger::new().unwrap(); // the ledger is lost too
                a.l.only(&["b".to_string()].into(), now);
            } else {
                a.l = Ledger::parse_file(&a.l.file_bytes()).unwrap();
                a.l.started();
            }
            a.l.note(&mut a.lib, None, now);
            if !first {
                // all of it comes back, whichever of the two had it first
                lost_nothing(&mut a, &mut b, now);
                lost_nothing(&mut b, &mut a, now);
            }
            a.page(docs, None, now);
            lost_nothing(&mut a, &mut b, now + 2 * MIN);
        }
    }

    #[test]
    fn a_library_put_back_from_a_backup_removes_nothing_there() {
        let (mut a, mut b) = same();
        // of a time when one was removed that was added again since, and before another one came
        let mut early = Lib::default();
        let docs = json!({ "full": false, "items": [item(1, T), gone(2, T), list(T, &[1])] });
        crate::library::push(&mut early, docs.to_string().as_bytes(), T).unwrap();
        a.lib = early;
        let now = T + 20 * MIN;
        a.l.note(&mut a.lib, None, now);
        lost_nothing(&mut a, &mut b, now);
        // what the backup did not have yet is here again
        assert_eq!(a.doc(&id(1))["w"]["0"], T / 1000);
        assert!(!a.doc(&id(3)).is_null());
        assert_eq!(a.doc(L)["e"].as_array().unwrap().len(), 3);
        // and what the owner removes from then on goes there
        a.fresh(&[gone(1, now + 3 * MIN)], now + 3 * MIN);
        talk(&mut a, &mut b, now + 3 * MIN);
        assert_eq!(b.live(), 3);
        // removed after the backup was made, it stays removed
        let (mut a, mut b) = same();
        let mut early = a.lib.clone();
        early.rev = 1;
        a.fresh(&[gone(1, now)], now);
        talk(&mut a, &mut b, now);
        a.lib = early;
        a.l.note(&mut a.lib, None, now + MIN);
        talk(&mut a, &mut b, now + MIN);
        assert_eq!((a.live(), b.live()), (3, 3));
    }

    #[test]
    fn an_older_version_in_between_removes_nothing_there() {
        let now = T + 20 * MIN;
        let (mut a, mut b) = same();
        // it keeps the library alone, notes nothing, and its pages say nothing of what they had read
        let old = |a: &mut Mote, docs: Value| {
            let body = json!({ "full": true, "items": docs }).to_string();
            crate::library::push(&mut a.lib, body.as_bytes(), now).unwrap();
        };
        old(&mut a, json!([item(4, now)]));
        a.lib.items.remove(&id(3)); // and lost one
        a.l = Ledger::parse_file(&a.l.file_bytes()).unwrap();
        a.l.started();
        a.l.note(&mut a.lib, None, now);
        talk(&mut a, &mut b, now);
        assert_eq!(b.live(), 5);
        // a mark for the lost one makes no thing without a name
        let w = json!({ "0": T / 1000, "1": now / 1000 });
        b.fresh(&[with(item(3, now + MIN), "w", w)], now + MIN);
        talk(&mut a, &mut b, now + MIN);
        assert_eq!(a.doc(&id(3)), Value::Null);
        // what the owner removed there meanwhile is his own word
        old(&mut a, json!([gone(1, now)]));
        a.l.note(&mut a.lib, None, now + 2 * MIN);
        talk(&mut a, &mut b, now + 2 * MIN);
        assert_eq!(b.live(), 4);
    }

    #[test]
    fn a_later_time_of_the_same_value_reaches_the_third() {
        let at = |place: u64, s: u64| {
            let pos = json!({ "0": [place, 90, T / 1000 + s] });
            with(item(1, T + s * 1000), "pos", pos)
        };
        let (mut a, mut b) = two(&[at(10, 60)], &[item(1, T)]);
        let mut c = mote("b", &[item(1, T)]);
        let both = ["a".to_string(), "c".to_string()];
        b.l.only(&both.into(), T);
        let mut all = |a: &mut Mote, c: &mut Mote, now: u64| {
            b.with = "a";
            talk(a, &mut b, now);
            b.with = "c";
            talk(c, &mut b, now);
        };
        all(&mut a, &mut c, T + 2 * MIN);
        assert_eq!(c.doc(&id(1))["pos"]["0"][0], 10);
        // there and back again at one, something between at the third
        a.fresh(&[at(20, 180)], T + 180_000);
        a.fresh(&[at(10, 300)], T + 300_000);
        c.fresh(&[at(30, 240)], T + 240_000);
        all(&mut a, &mut c, T + 6 * MIN);
        for m in [&a, &c] {
            assert_eq!(m.doc(&id(1))["pos"]["0"][0], 10);
        }
    }

    #[test]
    fn a_place_as_old_as_the_end_goes_on_both() {
        let end = with(item(1, T + MIN), "w", json!({ "0": T / 1000 + 60 }));
        let pos = json!({ "0": [20, 90, T / 1000 + 60] });
        let place = with(item(1, T + MIN), "pos", pos);
        let (mut a, mut b) = two(&[item(1, T)], &[item(1, T)]);
        talk(&mut a, &mut b, T);
        a.fresh(&[place], T + MIN);
        b.fresh(&[end], T + MIN);
        talk(&mut a, &mut b, T + 2 * MIN);
        for m in [&a, &b] {
            let d = m.doc(&id(1));
            assert!(d["pos"].is_null() && !d["w"].is_null());
        }
    }

    #[test]
    fn lists_go_with_the_last_change_and_keep_what_was_not_told() {
        let (mut a, mut b) = two(&[item(1, T), item(2, T), list(T, &[1, 2])], &[]);
        let private = id(2);
        let tell = |h: &str| h != private;
        talk_with(&mut a, &mut b, &tell, (T, T));
        assert_eq!(b.doc(L)["r"], json!([id(1)]));
        assert_eq!(b.doc(L)["e"], json!([[0, 0, "Song 0", "A band"]]));
        // changed there: the song that was not told stays here, where it was
        let mut l = list(T + MIN, &[1, 3]);
        l["n"] = "Late".into();
        b.fresh(&[l], T + MIN);
        talk_with(&mut a, &mut b, &tell, (T + MIN, T + MIN));
        assert_eq!(a.doc(L)["n"], "Late");
        assert_eq!(a.doc(L)["r"], json!([id(1), id(2), id(3)]));
        assert_eq!(talk_with(&mut a, &mut b, &tell, (T + MIN, T + MIN)), 0);
        // now it may be told
        talk(&mut a, &mut b, T + 2 * MIN);
        assert_eq!(b.doc(L)["r"], json!([id(1), id(2), id(3)]));
        // removed there, removed here
        b.fresh(&[json!({ "h": L, "u": T + 3 * MIN, "x": 1 })], T + 3 * MIN);
        talk(&mut a, &mut b, T + 3 * MIN);
        assert!(a.doc(L).is_null());
    }

    #[test]
    fn nonsense_changes_nothing() {
        let good = json!({ "v": 1, "now": T, "id": "aaaaaaaaaaaaaaaa", "have": null, "after": 0, "upto": 9,
                           "more": false, "recs": [] });
        assert!(read(good.to_string().as_bytes()).is_some());
        for (k, v) in [
            ("v", json!(2)),
            ("now", json!(-1)),
            ("now", json!("x")),
            ("id", json!("../sync.json")),
            ("have", json!(["aaaaaaaaaaaaaaaa"])),
            ("have", json!(5)),
            ("after", json!(10)),
            ("upto", json!(1u64 << 60)),
            ("more", json!(1)),
            ("recs", json!({})),
            ("recs", json!(vec![1; RECORDS_MAX + 1])),
            (
                "recs",
                json!([{ "h": id(1), "x": 1 }, { "h": id(1), "x": 2 }]),
            ),
        ] {
            let bad = with(good.clone(), k, v.clone());
            assert!(read(bad.to_string().as_bytes()).is_none(), "{k} {v}");
        }
        assert!(read(b"").is_none() && read(b"[1]").is_none());
        let long = with(good.clone(), "z", "x".repeat(MESSAGE_MAX).into());
        assert!(read(long.to_string().as_bytes()).is_none());
        // records that say nothing usable are passed over
        let there = json!({ "h": id(1), "a": T, "n": "Film", "s": 5 });
        for (k, v) in [
            ("h", json!("../../x")),
            ("h", json!("_cols")),
            ("h", json!(format!("{}.th", id(1)))),
            ("h", json!(5)),
            ("a", json!("now")),
            ("n", Value::Null),
            ("x", json!("yes")),
            ("m", json!([[0, T]])),
            ("m", json!([[0, T, 1], [0, T, 2]])),
            ("m", json!([[FILES, T, 1]])),
            ("m", json!([[0, T, -1]])),
        ] {
            assert_eq!(
                Rec::parse(&with(there.clone(), k, v.clone())),
                None,
                "{k} {v}"
            );
        }
        // names are cut, and a list of files that is not right is left out whole
        let long = with(there.clone(), "n", "\u{202e}x\n".repeat(400).into());
        let long = with(with(long, "fc", 1.into()), "f", json!([[5, "a", 1]]));
        let Some(What::Item { there, .. }) = Rec::parse(&long).map(|r| r.what) else {
            panic!("it is one");
        };
        let info = there.unwrap().1;
        assert!(info.name.chars().count() <= NAME && !info.name.contains('\n'));
        assert_eq!(info.files, None);
    }

    #[test]
    fn another_mote_cannot_fill_the_library() {
        let all: Vec<Value> = (1..=LISTS + 5)
            .map(|n| {
                let c = |i: usize| (b'a' + (n / 26usize.pow(i as u32) % 26) as u8) as char;
                let name: String = (0..12).map(c).collect();
                with(list(T, &[1]), "h", format!("_pl{name}").into())
            })
            .collect();
        let (mut a, mut b) = two(&all, &[]);
        talk(&mut a, &mut b, T);
        assert_eq!((b.live(), b.l.shown("a").full), (LISTS, 5));
        let mut r = Room::of(&b.l, &b.lib);
        assert!(!r.take(true, false) && r.take(false, true));
        r.rows = ROWS;
        assert!(!r.take(false, true) && r.take(false, false));
        r.items = ITEMS;
        assert!(!r.take(false, false));
        r.bytes = LIBRARY_BYTES - 10;
        assert!(r.grow(5, 15, false) && !r.grow(5, 6, false));
        assert!(r.grow(5, 5, false) && r.grow(5, 6, true));
        r.bytes = 2 * LIBRARY_BYTES;
        assert!(!r.grow(5, 6, true) && r.grow(6, 5, true));
    }

    /// As the page keeps it, with what never travels.
    fn own_things(u: u64) -> Value {
        let mut d = with(item(1, u), "tr", json!(["http://t.example/mine"]));
        d["ov"] = json!({ "t": "My name" });
        d["pa"] = json!({ "plugin": 1 });
        d["w"] = json!({ "0": T / 1000 });
        d["pos"] = json!({ "1": [20, 90, T / 1000] });
        d
    }

    fn has_own_things(m: &Mote) {
        let (d, was) = (m.doc(&id(1)), own_things(T));
        for k in ["n", "tr", "ov", "pa", "w", "pos"] {
            assert_eq!(d[k], was[k], "{k}");
        }
    }

    #[test]
    fn removed_and_added_again_there_it_is_here_as_it_was() {
        let (mut a, mut b) = two(&[], &[own_things(T)]);
        talk(&mut a, &mut b, T);
        for n in [1, 4] {
            a.fresh(&[gone(1, T + n * MIN)], T + n * MIN);
            talk(&mut a, &mut b, T + n * MIN);
            assert_eq!((b.live(), b.back.count("a")), (0, 1));
            let now = T + (n + 1) * MIN;
            a.fresh(&[item(1, now)], now);
            talk(&mut a, &mut b, now);
            has_own_things(&b);
            assert_eq!(a.doc(&id(1))["w"], json!({ "0": T / 1000 }));
            assert_eq!((b.back.count("a"), b.l.shown("a").waits), (0, 0));
        }
        // the copy that is kept at the next removal is the whole one
        a.fresh(&[gone(1, T + 7 * MIN)], T + 7 * MIN);
        talk(&mut a, &mut b, T + 7 * MIN);
        b.puts_back(T + 8 * MIN);
        has_own_things(&b);
        talk(&mut a, &mut b, T + 8 * MIN);
        // after a month there is nothing left of it
        a.fresh(&[gone(1, T + 9 * MIN)], T + 9 * MIN);
        talk(&mut a, &mut b, T + 9 * MIN);
        let late = T + 40 * DAY_MS;
        a.fresh(&[item(1, late)], late);
        talk(&mut a, &mut b, late);
        assert!(b.doc(&id(1))["ov"].is_null() && b.live() == 1);
    }

    #[test]
    fn added_again_at_a_third_it_is_as_it_was_too() {
        let (mut a, mut b) = two(&[], &[own_things(T)]);
        let mut c = mote("b", &[]);
        let both = ["a".to_string(), "c".to_string()];
        b.l.only(&both.into(), T);
        let mut all = |a: &mut Mote, c: &mut Mote, now: u64| {
            b.with = "a";
            talk(a, &mut b, now);
            b.with = "c";
            talk(c, &mut b, now);
            b.with = "a";
            talk(a, &mut b, now);
            b.live()
        };
        all(&mut a, &mut c, T);
        a.fresh(&[gone(1, T + MIN)], T + MIN);
        assert_eq!(all(&mut a, &mut c, T + MIN), 0);
        assert_eq!(c.live(), 0);
        c.fresh(&[item(1, T + 2 * MIN)], T + 2 * MIN);
        assert_eq!(all(&mut a, &mut c, T + 2 * MIN), 1);
        assert_eq!(a.live(), 1);
        has_own_things(&b);
    }

    #[test]
    fn a_list_that_returns_has_its_untold_songs_again() {
        let (mut a, mut b) = two(&[], &[item(1, T), item(2, T), list(T, &[1, 2])]);
        let private = id(2);
        let tell = |h: &str| h != private;
        talk_with(&mut b, &mut a, &tell, (T, T));
        assert_eq!(a.doc(L)["r"], json!([id(1)]));
        let x = json!({ "h": L, "u": T + MIN, "x": 1 });
        a.fresh(&[x], T + MIN);
        talk_with(&mut b, &mut a, &tell, (T + MIN, T + MIN));
        assert!(b.doc(L).is_null());
        a.fresh(&[list(T + 2 * MIN, &[1])], T + 2 * MIN);
        talk_with(&mut b, &mut a, &tell, (T + 2 * MIN, T + 2 * MIN));
        assert_eq!(b.doc(L)["r"], json!([id(1), id(2)]));
    }

    #[test]
    fn what_changed_again_while_it_was_told_is_told_whole() {
        // more than one message, and the first thing has the last change of all
        let all: Vec<Value> = (1..=1500).map(|n| item(n, T)).collect();
        let (mut a, mut b) = two(&all, &[]);
        let w = json!({ "0": T / 1000 });
        a.fresh(&[with(item(1, T + MIN), "w", w.clone())], T + MIN);
        talk(&mut a, &mut b, T + MIN);
        assert_eq!(b.live(), 1500);
        assert_eq!(b.doc(&id(1))["w"], w);
    }

    #[test]
    fn cleared_marks_of_another_mote_are_bounded_too() {
        let (mut a, mut b) = two(&[], &[]);
        talk(&mut a, &mut b, T);
        for n in 1..=60 {
            for (at, v) in [(T + MIN, (5, 9)), (T + 2 * MIN, NONE)] {
                let marks = (0..MARKS as u32).map(|i| (i * 2 + 1, at, v)).collect();
                let info = Info {
                    name: "Film".into(),
                    size: 5,
                    files: None,
                };
                let there = Some((T, info));
                let what = What::Item { there, marks };
                b.told(&mut a, vec![Rec { id: id(n), what }], T + 3 * MIN);
            }
        }
        let marks: usize = b.l.things.values().map(|t| t.marks.len()).sum();
        assert_eq!(marks, ALL_MARKS);
        // the owner's own are noted all the same
        let w = with(item(99, T + 4 * MIN), "w", json!({ "0": T / 1000 }));
        b.fresh(&[w], T + 4 * MIN);
        assert_eq!(b.l.things[&id(99)].marks.len(), 1);
    }

    fn film(n: usize, at: u64) -> Rec {
        let info = Info {
            name: format!("Film {n}"),
            size: 5,
            files: None,
        };
        let what = What::Item {
            there: Some((at, info)),
            marks: vec![],
        };
        Rec { id: id(n), what }
    }

    #[test]
    fn what_was_removed_takes_room_too_but_the_owner_has_his() {
        let (mut a, mut b) = two(&[], &[]);
        talk(&mut a, &mut b, T);
        let old: Vec<Value> = (1..=ROWS).map(|n| gone(n, T)).collect();
        b.fresh(&old, T);
        b.told(&mut a, vec![film(30_000, T)], T + MIN);
        assert_eq!((b.live(), b.l.shown("a").full), (0, 1));
        // one that is known already takes no new place
        b.told(&mut a, vec![film(1, T + 2 * MIN)], T + 2 * MIN);
        assert_eq!(b.live(), 1);
        b.fresh(&[item(30_001, T + 3 * MIN)], T + 3 * MIN);
        assert_eq!(b.live(), 2);
    }

    #[test]
    fn rounds_of_its_own_things_do_not_push_out_what_is_kept() {
        let own: Vec<Value> = (1..=10).map(|n| item(n, T)).collect();
        let (mut a, mut b) = two(&[], &own);
        talk(&mut a, &mut b, T);
        let none = |n: std::ops::Range<usize>, t: u64| -> Vec<Rec> {
            let what = What::Gone(t);
            n.map(|n| Rec {
                id: id(n),
                what: what.clone(),
            })
            .collect()
        };
        b.told(&mut a, none(1..11, T + MIN), T + MIN);
        for round in 1..=2 {
            let (n, at) = (round * 10_000, T + 3 * round as u64 * MIN);
            let add = (n..n + 4000).map(|n| film(n, at)).collect();
            b.told(&mut a, add, at);
            b.told(&mut a, none(n..n + 4000, at + MIN), at + MIN);
            assert_eq!(b.live(), 0);
        }
        b.puts_back(T + 10 * MIN);
        for n in 1..=10 {
            assert!(!b.doc(&id(n)).is_null(), "{n}");
        }
    }

    #[test]
    fn put_back_at_once_it_counts_there() {
        let (mut a, mut b) = two(&[], &[item(1, T)]);
        talk(&mut a, &mut b, T);
        let now = T + MIN;
        a.fresh(&[gone(1, now)], now);
        talk(&mut a, &mut b, now);
        b.puts_back(now);
        talk(&mut a, &mut b, now);
        assert_eq!((a.live(), b.live()), (1, 1));
    }

    #[test]
    fn turned_on_by_a_wrong_clock_removals_count_once_it_is_right() {
        let (mut a, mut b) = two(&[item(1, T)], &[]);
        b.l.peers.get_mut("a").unwrap().since = T + 20 * DAY_MS;
        talk(&mut a, &mut b, T);
        a.fresh(&[gone(1, T + 5 * MIN)], T + 5 * MIN);
        talk(&mut a, &mut b, T + 5 * MIN);
        assert_eq!(b.live(), 0);
    }

    #[test]
    fn off_nothing_is_told_or_taken_and_both_libraries_stay() {
        let (mut a, mut b) = two(&[item(1, T)], &[item(2, T)]);
        talk(&mut a, &mut b, T);
        let m = a.says(false, ANY, T);
        b.l.only(&BTreeSet::new(), T);
        assert!(!b.l.on());
        assert_eq!(b.l.take(&mut b.lib, &b.back, "a", &m, ANY, T), Taken::Off);
        assert!(b.l.message(&b.lib, "a", ANY, false, T).is_none());
        assert_eq!(b.l.shown("a"), Shown::default());
        assert!(b.l.asks(&b.lib, "a", None).is_empty());
        assert_eq!((a.live(), b.live()), (2, 2));
        // on again it is as the first time: what went meanwhile is not told
        b.fresh(&[gone(2, T + MIN)], T + MIN);
        b.l.only(&["a".to_string()].into(), T + 2 * MIN);
        talk(&mut a, &mut b, T + 2 * MIN);
        assert_eq!(a.live(), 2);
        // its own ledger, copied with its directory: that is this very Mote
        let own = b.says(false, ANY, T);
        assert_eq!(b.l.take(&mut b.lib, &b.back, "a", &own, ANY, T), Taken::Off);
    }

    #[test]
    fn two_names_of_one_mote_become_one_and_nothing_is_lost() {
        // `a` knows `b` as "b" and as "h", and only "b" heard of the last changes
        let (mut a, mut b) = two(&[item(1, T), list(T, &[1])], &[item(2, T)]);
        a.l.only(&["b".to_string(), "h".to_string()].into(), T);
        talk(&mut a, &mut b, T);
        a.with = "h";
        b.l.only(&["a".to_string(), "k".to_string()].into(), T);
        b.with = "k";
        talk(&mut a, &mut b, T);
        let w = with(item(1, T + MIN), "w", json!({ "0": T / 1000 }));
        a.fresh(&[w, item(3, T + MIN)], T + MIN);
        b.fresh(&[gone(2, T + MIN), item(4, T + MIN)], T + MIN);
        (a.with, b.with) = ("b", "a");
        let m = b.says(false, ANY, T + MIN);
        a.hears(&m, ANY, T + MIN);
        assert!(a.l.join("h", "b") && !a.l.join("h", "b"));
        assert_eq!(a.l.peers.len(), 1);
        let said = a.l.file_bytes();
        assert!(!String::from_utf8(said).unwrap().contains("\"h\""));
        assert!(a.l.shown("b").waits > 0);
        // the other one does it later, or never: its second name hears nothing more
        talk(&mut a, &mut b, T + 2 * MIN);
        b.l.join("k", "a");
        // the first one tells the lower number, the second brings what follows from it
        talk(&mut a, &mut b, T + 2 * MIN);
        talk(&mut a, &mut b, T + 2 * MIN);
        for m in [&a, &b] {
            assert_eq!(m.live(), 4, "1, 3, 4 and the list");
            assert!(m.doc(&id(2)).is_null());
            assert_eq!(m.doc(&id(1))["w"], json!({ "0": T / 1000 }));
        }
        assert_eq!(talk(&mut a, &mut b, T + 3 * MIN), 0);
        // it lost all, is here under a new name too, and is joined before it was told anything
        let (mut a, mut b) = two(&[], &[item(1, T)]);
        talk(&mut a, &mut b, T);
        b = mote("a", &[]);
        a.l.only(&["b".to_string(), "h".to_string()].into(), T);
        assert!(a.l.join("h", "b"));
        talk(&mut a, &mut b, T + MIN);
        assert_eq!((a.live(), b.live()), (1, 1));
        // one that was never asked under its first name
        let mut c = mote("b", &[item(1, T)]);
        c.l.only(&["h".to_string()].into(), T);
        assert!(c.l.join("h", "b") && c.l.is_on("b") && !c.l.is_on("h"));
    }

    #[test]
    fn the_file_is_read_back_or_refused() {
        let (mut a, mut b) = two(&[item(1, T), list(T, &[1])], &[]);
        talk(&mut a, &mut b, T);
        let back = Ledger::parse_file(&b.l.file_bytes()).unwrap();
        assert_eq!(back.file_bytes(), b.l.file_bytes());
        assert_eq!(back.outline(), b.l.outline());
        let good: Value = serde_json::from_slice(&b.l.file_bytes()).unwrap();
        for (k, v) in [
            ("v", json!(2)),
            ("id", json!("x")),
            ("rev", json!(0)),
            ("things", json!({ "../x": { "on": true, "t": 1, "r": 0 } })),
        ] {
            let bad = with(good.clone(), k, v);
            assert!(
                Ledger::parse_file(bad.to_string().as_bytes()).is_err(),
                "{k}"
            );
        }
        assert!(Ledger::parse_file(b"{").is_err());
    }
}
