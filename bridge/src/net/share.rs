// What of the music here others may see, by which names, and what the owner left out. Only decided and listed here: nothing is sent.
// The page says what is music; a torrent's name, a path in it and a source's folder are never one of these names.

use super::facts::{ending, music};
use super::item::begins_right;
use super::rules::{hidden, NAME_BYTES};
use crate::nearby::{hex, mac, random, unhex};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::ErrorKind::NotFound;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime};

const NAMES: &str = "net-names.json";
const LEFT: &str = "net-left.json";
/// Things left out, over all networks.
const LEFT_MOST: usize = 10_000;
/// Items with names, and the bytes of their file.
const NAMED_MOST: usize = 20_000;
const NAMES_BYTES: usize = 16 << 20;
/// Files with a name in one item, and the bytes of one name as the page gives it.
const FILES_MOST: usize = 2_000;
const GIVEN_BYTES: usize = 1_024;
/// Room for the ` (2)` of a name that is there already.
const AGAIN: usize = 8;
/// A list is made anew at most so often while nothing was changed by hand.
const STALE: Duration = Duration::from_secs(5);
/// What could not be read or written is tried again.
const TRY_AGAIN: Duration = Duration::from_secs(30);

/// What is known of one file.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Is {
    /// Of a private torrent, or nobody can tell.
    pub private: bool,
    /// Its torrent has a tracker that is not on Mote's public list.
    pub tracker: bool,
    /// Nobody can tell whether it has one.
    pub untold: bool,
    /// The page named it as music, and its ending is one of music.
    pub music: bool,
    /// All of it is here and was checked.
    pub whole: bool,
    /// Its first bytes fit its ending.
    pub fits: bool,
    /// Here for another Mote, and the owner has neither played nor kept it.
    pub asked: bool,
    pub left: bool,
    /// The list of what was left out could not be read.
    pub unsure: bool,
}

/// Why a file is not shared.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    Private,
    Tracker,
    Untold,
    Other,
    Part,
    Asked,
    Left,
    Unsure,
}

impl Why {
    pub fn word(self) -> &'static str {
        match self {
            Why::Private => "private",
            Why::Tracker => "tracker",
            Why::Untold => "untold",
            Why::Other => "other",
            Why::Part => "part",
            Why::Asked => "asked",
            Why::Left => "left",
            Why::Unsure => "unsure",
        }
    }
}

/// The one place that says whether others may have a file.
pub fn shareable(f: &Is) -> Result<(), Why> {
    let no = [
        (f.private, Why::Private),
        (f.tracker, Why::Tracker),
        (f.untold, Why::Untold),
        (!f.music, Why::Other),
        (!f.whole, Why::Part),
        (!f.fits, Why::Other),
        (f.asked, Why::Asked),
        (f.left, Why::Left),
        (f.unsure, Why::Unsure),
    ];
    match no.iter().find(|n| n.0) {
        Some((_, why)) => Err(*why),
        None => Ok(()),
    }
}

// ---- names ----

/// What the page says of one item of music.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Named {
    artist: Option<String>,
    album: Option<String>,
    year: Option<u16>,
    /// By the file's number, without its ending.
    files: BTreeMap<u32, String>,
}

type Names = BTreeMap<String, Named>;

/// One part of a name that others see: it cannot add a level, hides nothing, and holds no id. `None`: nothing is left of it.
fn part(s: &str, most: usize) -> Option<String> {
    let one = |c: char| match c {
        '\\' | '/' | ':' => Some('-'),
        c if c.is_control() => Some('-'),
        c if hidden(c) => None,
        c => Some(c),
    };
    let s: String = s.chars().filter_map(one).collect();
    let mut run = 0;
    for b in s.bytes() {
        run = if b.is_ascii_hexdigit() { run + 1 } else { 0 };
        if run >= 40 {
            return None;
        }
    }
    let s = s.trim();
    let mut end = s.len().min(most);
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    let s = s[..end].trim_end_matches(|c: char| c == '.' || c.is_whitespace());
    (!s.is_empty()).then(|| s.to_string())
}

/// The body of `PUT /net/shared/names`. `None` for an item: it is no music (any more).
pub fn parse_names(o: &Map<String, Value>) -> Result<Vec<(String, Option<Named>)>, &'static str> {
    let one = |(h, v): (&String, &Value)| {
        if !crate::cache::is_hex_hash(h) {
            return Err("h");
        }
        let v = v.as_object().ok_or("item")?;
        match v.get("kind") {
            Some(Value::String(k)) if k == "music" => {}
            Some(Value::Null | Value::String(_)) if v.len() == 1 => return Ok((h.clone(), None)),
            _ => return Err("kind"),
        }
        let keys = ["kind", "artist", "album", "year", "files"];
        if !v.keys().all(|k| keys.contains(&k.as_str())) {
            return Err("key");
        }
        let text = |k: &'static str| match v.get(k) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(s)) if s.len() <= GIVEN_BYTES => Ok(part(s, NAME_BYTES)),
            Some(_) => Err(k),
        };
        let year = match v.get("year") {
            None | Some(Value::Null) => None,
            Some(y) => {
                let y = y.as_u64().filter(|y| (1000..=9999).contains(y));
                Some(y.ok_or("year")? as u16)
            }
        };
        let of = v.get("files").and_then(Value::as_object);
        let of = of.filter(|f| f.len() <= FILES_MOST).ok_or("files")?;
        let mut files = BTreeMap::new();
        for (i, name) in of {
            let i = i.parse::<u32>().ok().filter(|n| n.to_string() == *i);
            let name = name.as_str().filter(|n| n.len() <= GIVEN_BYTES);
            let (Some(i), Some(name)) = (i, name) else {
                return Err("files");
            };
            files.insert(i, part(name, NAME_BYTES).unwrap_or_default());
        }
        let (artist, album) = (text("artist")?, text("album")?);
        let named = Named {
            artist,
            album,
            year,
            files,
        };
        Ok((h.clone(), Some(named)))
    };
    o.iter().map(one).collect()
}

fn names_json(all: &Names) -> Value {
    let one = |(h, n): (&String, &Named)| {
        let files: Map<String, Value> =
            (n.files.iter().map(|(i, f)| (i.to_string(), json!(f)))).collect();
        let v = json!({ "kind": "music", "artist": n.artist, "album": n.album, "year": n.year, "files": files });
        (h.clone(), v)
    };
    let all: Map<String, Value> = all.iter().map(one).collect();
    json!({ "v": 1, "items": all })
}

fn names_of(b: &[u8]) -> Option<Names> {
    let v: Value = serde_json::from_slice(b).ok()?;
    let v = v.as_object().filter(|o| o.get("v") == Some(&json!(1)))?;
    let all = parse_names(v.get("items")?.as_object()?).ok()?;
    all.into_iter().map(|(h, n)| Some((h, n?))).collect()
}

// ---- left out ----

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum Entry {
    /// A torrent, or one file of it.
    Item(String),
    File(String, u32),
    /// A folder of a network, or one file of it, by a mark that says nothing without the key: its id is another one when it is
    /// fetched again.
    Mark([u8; 32]),
    /// Everything by this artist, also what comes later.
    Artist(String),
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Left {
    /// Only this bridge has it, made with the first mark.
    key: Option<[u8; 32]>,
    all: BTreeSet<Entry>,
}

/// Where an item is from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum From {
    Torrent,
    /// The network, the source and the folder.
    Net(String, String, String),
}

fn artist_key(a: &str) -> String {
    a.to_lowercase()
}

impl Left {
    /// The entry for an item, or for its file `i` with this name of its own. `None`: a mark, and no key yet.
    fn entry(&self, t: &Holding, file: Option<u32>) -> Option<Entry> {
        match (&t.from, file) {
            (From::Torrent, None) => Some(Entry::Item(t.h.clone())),
            (From::Torrent, Some(i)) => Some(Entry::File(t.h.clone(), i)),
            (From::Net(net, source, folder), i) => {
                let name = match i {
                    Some(i) => Some(&t.files.get(i as usize)?.name),
                    None => None,
                };
                let mut msg = Vec::new();
                let parts = [&net[..], source, folder].into_iter();
                for p in parts.chain(name.map(String::as_str)) {
                    msg.extend((p.len() as u64).to_be_bytes());
                    msg.extend(p.as_bytes());
                }
                Some(Entry::Mark(mac(self.key.as_ref()?, &msg)))
            }
        }
    }

    fn has(&self, t: &Holding, file: Option<u32>) -> bool {
        self.entry(t, file).is_some_and(|e| self.all.contains(&e))
    }

    fn artist(&self, artist: Option<&str>) -> bool {
        artist.is_some_and(|a| self.all.contains(&Entry::Artist(artist_key(a))))
    }

    /// Leaves an item or its file out, or puts it back.
    fn change(&mut self, t: &Holding, file: Option<u32>, share: bool) -> Result<(), &'static str> {
        if self.key.is_none() && t.from != From::Torrent {
            self.key = Some(random().map_err(|_| "no-random")?);
        }
        let of = |l: &Left, i: u32| l.entry(t, Some(i)).ok_or("i");
        let (whole, all) = (self.entry(t, None).ok_or("h")?, t.files.len() as u32);
        match (file, share) {
            (None, _) => {
                for i in 0..all {
                    self.all.remove(&of(self, i)?);
                }
                match share {
                    true => self.all.remove(&whole),
                    false => self.all.insert(whole),
                };
            }
            (Some(i), false) => {
                if !self.all.contains(&whole) {
                    self.all.insert(of(self, i)?);
                }
            }
            (Some(i), true) => {
                // one song of an album that is left out: all the others stay out
                if self.all.remove(&whole) {
                    for o in (0..all).filter(|o| music(&t.files[*o as usize].name)) {
                        self.all.insert(of(self, o)?);
                    }
                }
                self.all.remove(&of(self, i)?);
            }
        }
        Ok(())
    }

    fn json(&self) -> Value {
        let one = |e: &Entry| match e {
            Entry::Item(h) => json!(h),
            Entry::File(h, i) => json!(format!("{h}:{i}")),
            Entry::Mark(m) => json!({ "m": hex(m) }),
            Entry::Artist(a) => json!({ "a": a }),
        };
        let all: Vec<Value> = self.all.iter().map(one).collect();
        json!({ "v": 1, "key": self.key.map(|k| hex(&k)), "left": all })
    }

    /// Exactly what `json` writes, or `None`.
    fn parse(b: &[u8]) -> Option<Left> {
        let v: Value = serde_json::from_slice(b).ok()?;
        let v = v.as_object().filter(|o| o.len() == 3)?;
        if v.get("v") != Some(&json!(1)) {
            return None;
        }
        let one = |e: &Value| match e {
            Value::String(s) => {
                let (h, i) = match s.split_once(':') {
                    Some((h, i)) => (h, Some(i)),
                    None => (&s[..], None),
                };
                crate::cache::is_hex_hash(h).then_some(())?;
                let Some(i) = i else {
                    return Some(Entry::Item(h.into()));
                };
                let n = i.parse::<u32>().ok().filter(|n| n.to_string() == i)?;
                Some(Entry::File(h.into(), n))
            }
            Value::Object(o) if o.len() == 1 => match (o.get("m"), o.get("a")) {
                (Some(m), None) => Some(Entry::Mark(unhex(m.as_str()?)?)),
                (None, Some(a)) => Some(Entry::Artist(a.as_str()?.into())),
                _ => None,
            },
            _ => None,
        };
        let left = v.get("left")?.as_array().filter(|l| l.len() <= LEFT_MOST)?;
        let key = match v.get("key")? {
            Value::Null => None,
            k => Some(unhex(k.as_str()?)?),
        };
        let all: BTreeSet<Entry> = left.iter().map(one).collect::<Option<_>>()?;
        let marks = all.iter().any(|e| matches!(e, Entry::Mark(_)));
        (left.len() == all.len() && (key.is_some() || !marks)).then_some(Left { key, all })
    }
}

// ---- the list ----

/// One file as it lies here.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Its {
    /// Its own name, of which only the ending is ever seen.
    pub name: String,
    pub length: u64,
    /// Where all of it is, when it is whole.
    pub at: Option<PathBuf>,
    pub asked: bool,
}

/// An item of this bridge that holds music by its endings.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Holding {
    pub h: String,
    pub from: From,
    pub private: bool,
    pub tracker: bool,
    pub untold: bool,
    pub files: Vec<Its>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Row {
    h: String,
    i: u32,
    /// The name others see, or would see.
    name: Option<String>,
    length: u64,
    state: Result<(), Why>,
}

/// What others would see now, and what they would not.
#[derive(Debug, Default)]
pub struct List {
    rows: Vec<Row>,
    /// From each whole name to its file. A name that somebody asks for is looked up here as it is, and never read as a path.
    names: HashMap<String, (String, u32)>,
    folders: usize,
    bytes: u64,
    /// Files that are only left out by the owner.
    left: usize,
}

impl List {
    /// `fits`: do the first bytes of this file go with its ending?
    fn make(
        things: &[Holding],
        named: &Names,
        left: Option<&Left>,
        fits: &mut dyn FnMut(&Path, &str, u64) -> bool,
    ) -> List {
        let mut l = List::default();
        let (mut taken, mut folders) = (HashMap::new(), BTreeSet::new());
        for t in things {
            let n = named.get(&t.h).filter(|_| !t.private);
            let out = left
                .is_some_and(|l| l.has(t, None) || l.artist(n.and_then(|n| n.artist.as_deref())));
            for (i, f) in t.files.iter().enumerate().filter(|f| music(&f.1.name)) {
                let i = i as u32;
                let title = n.and_then(|n| n.files.get(&i));
                let mut is = Is {
                    private: t.private,
                    tracker: t.tracker,
                    untold: t.untold,
                    music: title.is_some(),
                    whole: f.at.is_some(),
                    fits: true,
                    asked: f.asked,
                    left: out || left.is_some_and(|l| l.has(t, Some(i))),
                    unsure: left.is_none(),
                };
                // only of a file that is shared but for this the disk is asked
                let read = Is {
                    left: false,
                    unsure: false,
                    ..is
                };
                if shareable(&read).is_ok() {
                    is.fits = f.at.as_ref().is_some_and(|p| fits(p, &f.name, f.length));
                }
                let state = shareable(&is);
                let name = n.zip(title).map(|(n, title)| {
                    let or = |s: &Option<String>, or: &str| s.clone().unwrap_or(or.into());
                    let mut album = or(&n.album, "Unknown Album");
                    if let Some(y) = n.year {
                        album = format!("{} ({y})", cut(&album, NAME_BYTES - 7));
                    }
                    let folder = format!("Music\\{}\\{album}", or(&n.artist, "Unknown Artist"));
                    let e = ending(&f.name);
                    let title = match &title[..] {
                        "" => format!("Track {}", i + 1),
                        t => cut(t, NAME_BYTES - AGAIN - e.len() - 1).to_string(),
                    };
                    let mut name = format!("{folder}\\{title}.{e}");
                    // where the next of this name begins to count: thousands may have one
                    let mut again = *taken.get(&name.to_lowercase()).unwrap_or(&2);
                    let first = name.to_lowercase();
                    // two that differ in case only are one name for some
                    while taken.contains_key(&name.to_lowercase()) {
                        name = format!("{folder}\\{title} ({again}).{e}");
                        again += 1;
                    }
                    taken.insert(name.to_lowercase(), 2);
                    taken.insert(first, again);
                    (folder, name)
                });
                if let (Ok(()), Some((folder, name))) = (state, &name) {
                    l.names.insert(name.clone(), (t.h.clone(), i));
                    folders.insert(folder.clone());
                    l.bytes += f.length;
                }
                l.left += usize::from(state == Err(Why::Left));
                l.rows.push(Row {
                    h: t.h.clone(),
                    i,
                    name: name.map(|n| n.1),
                    length: f.length,
                    state,
                });
            }
        }
        l.folders = folders.len();
        l
    }

    /// The file behind a name, compared as a whole. It gives no leave: `shareable` is asked again for whoever wants it.
    pub fn find(&self, name: &str) -> Option<&(String, u32)> {
        self.names.get(name)
    }

    /// `after`: the `next` of the page before.
    pub fn page(&self, after: Option<&str>, limit: usize) -> Option<Value> {
        let from = match after {
            None => 0,
            Some(a) => {
                let (h, i) = a.split_once(':')?;
                let i: u32 = i.parse().ok()?;
                self.rows.partition_point(|r| (&r.h[..], r.i) <= (h, i))
            }
        };
        let some = &self.rows[from..self.rows.len().min(from + limit)];
        let next = some.last().filter(|_| from + limit < self.rows.len());
        let one = |r: &Row| {
            let state = r.state.map_or_else(Why::word, |_| "shared");
            json!({ "h": r.h, "i": r.i, "as": r.name, "length": r.length, "state": state })
        };
        let items: Vec<Value> = some.iter().map(one).collect();
        Some(json!({ "items": items, "next": next.map(|r| format!("{}:{}", r.h, r.i)) }))
    }
}

fn cut(s: &str, most: usize) -> &str {
    let mut end = s.len().min(most);
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    s[..end].trim_end()
}

// ---- over the restarts ----

/// Does the disk have it as it is in the memory?
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Disk {
    Behind,
    /// Being written, unless it is changed meanwhile.
    Writing,
    Same,
}

/// A file of the bridge's own, as this run knows it.
#[derive(Debug)]
enum Kept<T> {
    Known(T, Disk),
    /// It is there and could not be read for now: it is read again before anything is written.
    Unread,
    /// It makes no sense, or a newer bridge wrote it. It stays as it is until the owner has looked.
    Broken,
}

fn read<T: Default>(at: &Path, parse: impl Fn(&[u8]) -> Option<T>) -> Kept<T> {
    match std::fs::read(at) {
        Ok(b) => parse(&b).map_or(Kept::Broken, |t| Kept::Known(t, Disk::Same)),
        Err(e) if e.kind() == NotFound => Kept::Known(T::default(), Disk::Same),
        Err(_) => Kept::Unread,
    }
}

struct Files {
    names: Kept<Names>,
    left: Kept<Left>,
    tried: Instant,
}

/// What was last listed: when, and after how many changes.
type Last = Option<(u64, Instant, Arc<List>)>;
/// Whether a file's first bytes went with its ending: by its place, and how long and how old it was then.
type Began = HashMap<PathBuf, (u64, Option<SystemTime>, bool)>;

pub struct Sharing {
    /// `None`: nothing is kept over a restart.
    data: Option<PathBuf>,
    files: Mutex<Files>,
    /// One writes at a time, and nobody who only asks waits for it.
    saving: Mutex<()>,
    changes: AtomicU64,
    last: Mutex<Last>,
    began: Mutex<Began>,
    /// One list is made at a time.
    pub making: tokio::sync::Mutex<()>,
}

/// What a change came to: is it on the disk?
pub type Saved = Result<bool, &'static str>;

impl Sharing {
    pub fn load(data: Option<&Path>) -> Sharing {
        let known = || Kept::Known(Names::new(), Disk::Same);
        let files = Files {
            names: data.map_or_else(known, |d| read(&d.join(NAMES), names_of)),
            left: data.map_or(Kept::Known(Left::default(), Disk::Same), |d| {
                read(&d.join(LEFT), Left::parse)
            }),
            tried: Instant::now(),
        };
        Sharing {
            data: data.map(Path::to_path_buf),
            files: Mutex::new(files),
            saving: Mutex::default(),
            changes: AtomicU64::new(0),
            last: Mutex::default(),
            began: Mutex::default(),
            making: Default::default(),
        }
    }

    /// The files, read again where that did not work before.
    fn files(&self) -> MutexGuard<'_, Files> {
        let mut f = self.files.lock().unwrap();
        if let Some(d) = &self.data {
            if matches!(f.names, Kept::Unread) {
                f.names = read(&d.join(NAMES), names_of);
            }
            if matches!(f.left, Kept::Unread) {
                f.left = read(&d.join(LEFT), Left::parse);
                self.changed();
            }
        }
        f
    }

    fn changed(&self) {
        self.changes.fetch_add(1, Ordering::Relaxed);
    }

    fn write(&self, file: &str, v: &Value) -> bool {
        let Some(d) = &self.data else {
            return true;
        };
        crate::pairing::save_private(d, file, v.to_string().as_bytes()).is_ok()
    }

    fn save(&self) {
        fn take<T>(k: &mut Kept<T>, json: impl Fn(&T) -> Value) -> Option<Value> {
            match k {
                Kept::Known(t, on @ Disk::Behind) => {
                    *on = Disk::Writing;
                    Some(json(t))
                }
                _ => None,
            }
        }
        fn done<T>(k: &mut Kept<T>, well: bool) {
            if let Kept::Known(_, on @ Disk::Writing) = k {
                *on = if well { Disk::Same } else { Disk::Behind };
            }
        }
        let _one = self.saving.lock().unwrap();
        let (names, left) = {
            let mut f = self.files.lock().unwrap();
            (
                take(&mut f.names, names_json),
                take(&mut f.left, Left::json),
            )
        };
        // first what the owner does not want seen
        let left = left.map(|v| self.write(LEFT, &v));
        let names = names.map(|v| self.write(NAMES, &v));
        let mut f = self.files.lock().unwrap();
        if let Some(well) = left {
            done(&mut f.left, well);
        }
        if let Some(well) = names {
            done(&mut f.names, well);
        }
    }

    /// Now and then: what could not be read or written is tried again.
    pub fn tend(&self) {
        {
            let mut f = self.files.lock().unwrap();
            let bad = matches!(f.names, Kept::Unread | Kept::Known(_, Disk::Behind))
                || matches!(f.left, Kept::Unread | Kept::Known(_, Disk::Behind));
            if !bad || f.tried.elapsed() < TRY_AGAIN {
                return;
            }
            f.tried = Instant::now();
        }
        self.tend_now();
    }

    pub fn tend_now(&self) {
        drop(self.files());
        self.save();
    }

    /// Why nothing is shared though it is turned on.
    pub fn why(&self) -> Option<&'static str> {
        let f = self.files.lock().unwrap();
        match (&f.left, &f.names) {
            (Kept::Unread, _) => Some("left-unread"),
            (Kept::Broken, _) => Some("left-unreadable"),
            (_, Kept::Known(n, _)) if !n.is_empty() => None,
            _ => Some("unnamed"),
        }
    }

    pub fn saved(&self) -> bool {
        let f = self.files.lock().unwrap();
        matches!(f.left, Kept::Known(_, Disk::Same))
    }

    /// The page says what is music. `may`: is this item here, and may it be named? -> how many were taken
    pub fn name(
        &self,
        all: Vec<(String, Option<Named>)>,
        may: impl Fn(&str) -> bool,
    ) -> Result<(usize, bool), &'static str> {
        // asked before the lock: it may read a torrent's own data
        let mut here: BTreeSet<String> = self.named();
        here.extend(all.iter().map(|(h, _)| h.clone()));
        here.retain(|h| may(h));
        let mut f = self.files();
        let mut now = match &f.names {
            Kept::Known(n, _) => n.clone(),
            // the page tells all of it again
            Kept::Broken => Names::new(),
            Kept::Unread => return Err("not-saved"),
        };
        let mut n = 0;
        for (h, named) in all {
            match named.filter(|_| here.contains(&h)) {
                Some(x) => {
                    now.insert(h, x);
                    n += 1;
                }
                None => {
                    now.remove(&h);
                }
            }
        }
        now.retain(|h, _| here.contains(h));
        if !matches!(&f.names, Kept::Known(was, _) if *was == now) {
            if now.len() > NAMED_MOST || names_json(&now).to_string().len() > NAMES_BYTES {
                return Err("names-full");
            }
            f.names = Kept::Known(now, Disk::Behind);
            self.changed();
        }
        drop(f);
        self.save();
        let f = self.files.lock().unwrap();
        Ok((n, matches!(f.names, Kept::Known(_, Disk::Same))))
    }

    fn leave(&self, with: impl FnOnce(&mut Left) -> Result<(), &'static str>) -> Saved {
        let mut f = self.files();
        let mut now = match &f.left {
            Kept::Known(l, _) => l.clone(),
            Kept::Unread => return Err("not-saved"),
            Kept::Broken => return Err("left-unreadable"),
        };
        with(&mut now)?;
        let Kept::Known(was, on) = &mut f.left else {
            return Err("not-saved");
        };
        if now.all.len() > LEFT_MOST && now.all.len() > was.all.len() {
            return Err("left-full");
        }
        // it holds from here on, whatever the disk says
        if now != *was {
            (*was, *on) = (now, Disk::Behind);
            self.changed();
        }
        drop(f);
        self.save();
        let f = self.files.lock().unwrap();
        Ok(matches!(f.left, Kept::Known(_, Disk::Same)))
    }

    /// Leaves an item or one file of it out of every network's sharing, or puts it back.
    pub fn set(&self, t: &Holding, file: Option<u32>, share: bool) -> Saved {
        let artist = {
            let f = self.files();
            match &f.names {
                Kept::Known(n, _) => n.get(&t.h).and_then(|n| n.artist.clone()),
                _ => None,
            }
        };
        self.leave(|l| {
            if share && l.artist(artist.as_deref()) {
                return Err("artist-left");
            }
            l.change(t, file, share)
        })
    }

    /// The same with everything by an artist, now and later.
    pub fn set_artist(&self, artist: &str, share: bool) -> Saved {
        let artist = part(artist, NAME_BYTES).ok_or("artist")?;
        self.leave(|l| {
            let e = Entry::Artist(artist_key(&artist));
            match share {
                true => l.all.remove(&e),
                false => l.all.insert(e),
            };
            Ok(())
        })
    }

    /// The owner has seen that what was left out could not be read. Only now that file is set aside.
    pub fn looked(&self) -> Result<(), &'static str> {
        let mut f = self.files();
        match &f.left {
            Kept::Known(..) => return Ok(()),
            Kept::Unread => return Err("not-saved"),
            Kept::Broken => {}
        }
        if let Some(d) = &self.data {
            let aside = d.join(format!("{LEFT}.unusable-{}", crate::api::now()));
            match std::fs::rename(d.join(LEFT), &aside) {
                Err(e) if e.kind() != NotFound => return Err("not-saved"),
                _ => {}
            }
        }
        f.left = Kept::Known(Left::default(), Disk::Behind);
        self.changed();
        drop(f);
        self.save();
        Ok(())
    }

    /// Which items have a name, so that only of these more has to be found out.
    pub fn named(&self) -> BTreeSet<String> {
        match &self.files().names {
            Kept::Known(n, _) => n.keys().cloned().collect(),
            _ => BTreeSet::new(),
        }
    }

    /// The list as it was made lately, when nothing was changed since.
    pub fn recent(&self) -> Option<Arc<List>> {
        let last = self.last.lock().unwrap();
        let (n, at, l) = last.as_ref()?;
        (*n == self.changes.load(Ordering::Relaxed) && at.elapsed() < STALE).then(|| l.clone())
    }

    /// Lists these. On a thread that may wait for the disk.
    pub fn list(&self, mut things: Vec<Holding>) -> Arc<List> {
        things.sort_by(|a, b| a.h.cmp(&b.h));
        let (changes, names, left) = {
            let f = self.files();
            let names = match &f.names {
                Kept::Known(n, _) => n.clone(),
                _ => Names::new(),
            };
            let left = match &f.left {
                Kept::Known(l, _) => Some(l.clone()),
                _ => None,
            };
            (self.changes.load(Ordering::Relaxed), names, left)
        };
        let was = std::mem::take(&mut *self.began.lock().unwrap());
        let mut now = Began::new();
        let l = List::make(&things, &names, left.as_ref(), &mut |p, name, length| {
            let Ok(m) = std::fs::metadata(p) else {
                return false;
            };
            if !m.is_file() || m.len() != length {
                return false;
            }
            let as_was = was.get(p).filter(|w| w.0 == length && w.1.is_some());
            let ok = match as_was.filter(|w| w.1 == m.modified().ok()) {
                Some(w) => w.2,
                None => begins(p).is_ok_and(|b| begins_right(name, &b)),
            };
            now.insert(p.to_path_buf(), (length, m.modified().ok(), ok));
            ok
        });
        *self.began.lock().unwrap() = now;
        let l = Arc::new(l);
        *self.last.lock().unwrap() = Some((changes, Instant::now(), l.clone()));
        l
    }

    /// For `GET /net`, by the last list.
    pub fn json(&self, on: bool, saved: bool) -> Value {
        let last = self.last.lock().unwrap().as_ref().map(|l| l.2.clone());
        let l = last.unwrap_or_default();
        json!({ "on": on, "why": self.why().filter(|_| on), "saved": saved && self.saved(), "files": l.names.len(),
                "folders": l.folders, "bytes": l.bytes, "left": l.left })
    }

    pub fn summary(&self, l: &List) -> Value {
        json!({ "albums": l.folders, "songs": l.names.len(), "bytes": l.bytes, "left": l.left, "why": self.why() })
    }
}

fn begins(p: &Path) -> std::io::Result<Vec<u8>> {
    use std::io::Read;
    let mut b = Vec::new();
    std::fs::File::open(p)?.take(4096).read_to_end(&mut b)?;
    Ok(b)
}
