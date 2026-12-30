// What of the music here others may see, by which names, and what the owner left out. Only decided and listed here: nothing is sent.
// The page says what is music; a torrent's name, a path in it and a source's folder are never one of these names.

use super::facts::{ending, music, sound};
use super::item::begins_right;
use super::rules::{hidden, NAME_BYTES};
use crate::nearby::{hex, mac, random, unhex};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::ErrorKind::NotFound;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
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
pub const STALE: Duration = Duration::from_secs(5);
/// What could not be read or written is tried again.
const TRY_AGAIN: Duration = Duration::from_secs(30);

/// What is known of one file.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Is {
    /// Of a private torrent, or nobody can tell.
    pub private: bool,
    /// Its torrent has a tracker that is not on Mote's public list.
    pub tracker: bool,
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
    /// Nobody can tell whether its torrent has such a tracker, or who asked for it. The owner may vouch for it.
    pub untold: bool,
}

/// Why a file is not shared.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    Private,
    Tracker,
    Other,
    Part,
    Asked,
    Left,
    Unsure,
    Untold,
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

/// The one place that says whether others may have a file. `untold` is last: it is said only of what the owner's word alone would share.
pub fn shareable(f: &Is) -> Result<(), Why> {
    let no = [
        (f.private, Why::Private),
        (f.tracker, Why::Tracker),
        (!f.music, Why::Other),
        (!f.whole, Why::Part),
        (!f.fits, Why::Other),
        (f.asked, Why::Asked),
        (f.left, Why::Left),
        (f.unsure, Why::Unsure),
        (f.untold, Why::Untold),
    ];
    match no.iter().find(|n| n.0) {
        Some((_, why)) => Err(*why),
        None => Ok(()),
    }
}

impl Is {
    /// What is known without its first bytes. -> and whether the file or its item is left out by itself, and for which artists
    fn of(
        t: &Holding,
        i: u32,
        f: &Its,
        n: Option<&Named>,
        left: Option<&Left>,
    ) -> (Is, bool, BTreeSet<String>) {
        let n = n.filter(|_| !t.private);
        let itself = left.is_some_and(|l| l.has(t, None) || l.has(t, Some(i)));
        let artists = n.into_iter().flat_map(|n| n.artists(i));
        let by = left.map(|l| l.of(artists)).unwrap_or_default();
        let is = Is {
            private: t.private,
            tracker: t.tracker,
            untold: f.untold,
            music: music(&f.called) && n.is_some_and(|n| n.files.contains_key(&i)),
            whole: f.at.is_some(),
            fits: true,
            asked: f.asked,
            left: itself || !by.is_empty(),
            unsure: left.is_none(),
        };
        (is, itself, by)
    }
}

// ---- names ----

/// Whose it is, and where it belongs.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Of {
    artist: Option<String>,
    /// The page knows the artist only from where nothing may go out, as a torrent's name. The owner is told, and leaves out by it.
    hidden: bool,
    album: Option<String>,
    year: Option<u16>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Song {
    /// Without its ending.
    title: String,
    /// Where it differs from its item, as in a discography.
    of: Of,
}

/// What the page says of one item of music.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Named {
    of: Of,
    /// By the file's number.
    files: BTreeMap<u32, Song>,
}

impl Named {
    /// Whose one file is: its own artist, then its item's. Others see the first, and it is left out with either: a song with a guest on
    /// the album of somebody who was left out must not go out for its other name.
    fn artists(&self, i: u32) -> impl Iterator<Item = &str> {
        let own = self.files.get(&i).and_then(|s| s.of.artist.as_deref());
        own.into_iter().chain(self.of.artist.as_deref())
    }

    /// Whom others are not told of one file: its own artist, and its item's, also when the file has another one.
    fn hidden(&self, i: u32) -> Vec<&str> {
        let its = self.files.get(&i).is_some_and(|s| s.of.hidden);
        let its = self.artists(i).next().filter(|_| its);
        let item = self.of.artist.as_deref().filter(|_| self.of.hidden);
        its.into_iter().chain(item).collect()
    }

    /// Is somebody hidden here who was not before?
    fn hides_more(&self, was: Option<&Named>) -> bool {
        self.files.keys().any(|i| {
            let of = |n: &Named| -> BTreeSet<String> {
                n.hidden(*i).into_iter().map(same_form).collect()
            };
            !of(self).is_subset(&was.map(of).unwrap_or_default())
        })
    }
}

/// Does this say the artist, in whole words?
fn says(text: &str, artist: &str) -> bool {
    let (text, artist) = (same_form(text), same_form(artist));
    let words = |s: &str| -> Vec<String> {
        let all = s.split(|c: char| !c.is_alphanumeric());
        all.filter(|w| !w.is_empty()).map(str::to_string).collect()
    };
    let (all, of) = (words(&text), words(&artist));
    match of.is_empty() {
        true => text.contains(&artist),
        false => all.windows(of.len()).any(|w| w == of),
    }
}

type Names = BTreeMap<String, Named>;

/// Is there an id in it, as 40 digits or 32 letters, also with signs between them?
fn has_id(s: &str) -> bool {
    let run = |s: &str, most: usize, of: fn(&char) -> bool| {
        let mut n = 0;
        s.chars().filter(|c| c.is_alphanumeric()).any(|c| {
            n = if of(&c) { n + 1 } else { 0 };
            n >= most
        })
    };
    // letters alone are in every sentence, so these must be one word
    let letters = |c: &char| matches!(c, 'a'..='z' | 'A'..='Z' | '2'..='7');
    run(s, 40, char::is_ascii_hexdigit) || s.split_whitespace().any(|w| run(w, 32, letters))
}

/// Names that Windows keeps for devices, also before an ending: nobody there could store such a file.
fn is_device(s: &str) -> bool {
    let s = s.trim().to_ascii_uppercase();
    let port = |p| {
        let n = s.strip_prefix(p).map(|n| n.chars().collect::<Vec<_>>());
        n.is_some_and(|n| matches!(n[..], ['1'..='9' | '\u{b9}' | '\u{b2}' | '\u{b3}']))
    };
    ["CON", "PRN", "AUX", "NUL"].contains(&&s[..]) || port("COM") || port("LPT")
}

/// One part of a name that others see: it cannot add a level, hides nothing, holds no id, and everybody can store it. `None`: nothing
/// is left of it.
fn part(s: &str, most: usize) -> Option<String> {
    let one = |c: char| match c {
        '\\' | '/' | ':' | '<' | '>' | '|' | '?' | '*' | '"' => Some('-'),
        c if c.is_control() => Some('-'),
        c if hidden(c) => None,
        c => Some(c),
    };
    let s: String = s.chars().filter_map(one).collect();
    if has_id(&s) {
        return None;
    }
    let s = s.trim();
    let mut end = s.len().min(most);
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    let s = s[..end].trim_end_matches(|c: char| c == '.' || c.is_whitespace());
    let stem = s.split('.').next().unwrap_or("");
    let s = match is_device(stem) {
        true => part(&format!("{}-{}", stem.trim(), &s[stem.len()..]), most)?,
        false => s.to_string(),
    };
    (!s.is_empty()).then_some(s)
}

/// As names are compared: one form of each letter, no capitals, single spaces.
fn same_form(s: &str) -> String {
    let nfc = icu_normalizer::ComposingNormalizerBorrowed::new_nfc();
    let s = nfc.normalize(&nfc.normalize(s).to_lowercase()).into_owned();
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

const NO_ARTIST: &str = "Unknown Artist";

/// What a torrent or a folder is called where it came from (`says`): the whole name, a whole path in it, a file with its ending. The
/// page may not hand one of these on as an album or a title.
pub struct Own(BTreeSet<String>);

impl Own {
    pub fn of<'a>(says: impl IntoIterator<Item = &'a str>) -> Own {
        let mut all = BTreeSet::new();
        for s in says {
            let clean = |s: &str| part(s, NAME_BYTES).map(|s| same_form(&s));
            all.extend(clean(s));
            let level = |c| c == '/' || c == '\\';
            if let Some((stem, _)) = s.rsplit_once('.').filter(|s| s.0.contains(level)) {
                all.extend(clean(stem));
            }
            all.extend(s.rsplit(level).next().and_then(clean));
        }
        Own(all)
    }
}

impl Named {
    /// `false`: that is no name for others, and it is dropped.
    fn without(mut self, own: &Own) -> Named {
        let is = |s: &str| own.0.contains(&same_form(s));
        let album = |of: &mut Of| of.album = of.album.take().filter(|a| !is(a));
        album(&mut self.of);
        for s in self.files.values_mut() {
            album(&mut s.of);
            if is(&s.title) {
                s.title.clear();
            }
        }
        self
    }
}

/// A name as the page gives it, cleaned. `None`: it gave none, or nothing is left of it.
fn text(v: Option<&Value>, key: &'static str) -> Result<Option<String>, &'static str> {
    match v {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if s.len() <= GIVEN_BYTES => Ok(part(s, NAME_BYTES)),
        Some(_) => Err(key),
    }
}

/// The same three for an item and for one file of it.
fn fields(v: &Map<String, Value>) -> Result<Of, &'static str> {
    let year = match v.get("year") {
        None | Some(Value::Null) => None,
        Some(y) => {
            let y = y.as_u64().filter(|y| (1000..=9999).contains(y));
            Some(y.ok_or("year")? as u16)
        }
    };
    // that is the name of none
    let none = |a: &String| same_form(a) == same_form(NO_ARTIST);
    let shown = match v.get("artistShown") {
        None => true,
        Some(b) => b.as_bool().ok_or("artistShown")?,
    };
    Ok(Of {
        hidden: !shown,
        artist: text(v.get("artist"), "artist")?.filter(|a| !none(a)),
        album: text(v.get("album"), "album")?,
        year,
    })
}

fn song(v: &Map<String, Value>) -> Result<Song, &'static str> {
    let keys = ["title", "artist", "artistShown", "album", "year"];
    if !v.keys().all(|k| keys.contains(&k.as_str())) {
        return Err("key");
    }
    Ok(Song {
        title: text(v.get("title"), "title")?.unwrap_or_default(),
        of: fields(v)?,
    })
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
        let keys = ["kind", "artist", "artistShown", "album", "year", "files"];
        if !v.keys().all(|k| keys.contains(&k.as_str())) {
            return Err("key");
        }
        let of_all = fields(v)?;
        let of = v.get("files").and_then(Value::as_object);
        let of = of.filter(|f| f.len() <= FILES_MOST).ok_or("files")?;
        let mut files = BTreeMap::new();
        for (i, name) in of {
            let i = i.parse::<u32>().ok().filter(|n| n.to_string() == *i);
            let song = match name {
                Value::Object(o) => song(o)?,
                Value::String(_) => Song {
                    title: text(Some(name), "files")?.unwrap_or_default(),
                    ..Song::default()
                },
                _ => return Err("files"),
            };
            files.insert(i.ok_or("files")?, song);
        }
        let named = Named { of: of_all, files };
        Ok((h.clone(), Some(named)))
    };
    o.iter().map(one).collect()
}

fn names_json(all: &Names) -> Value {
    let song = |s: &Song| {
        if s.of == Of::default() {
            return json!(s.title);
        }
        let Of {
            artist,
            hidden,
            album,
            year,
        } = &s.of;
        let mut o = Map::from_iter([("title".to_string(), json!(s.title))]);
        o.extend(artist.iter().map(|a| ("artist".into(), json!(a))));
        o.extend(hidden.then(|| ("artistShown".into(), json!(false))));
        o.extend(album.iter().map(|a| ("album".into(), json!(a))));
        o.extend(year.map(|y| ("year".into(), json!(y))));
        Value::Object(o)
    };
    let one = |(h, n): (&String, &Named)| {
        let files: Map<String, Value> =
            (n.files.iter().map(|(i, s)| (i.to_string(), song(s)))).collect();
        let Of {
            artist,
            hidden,
            album,
            year,
        } = &n.of;
        let mut v = json!({ "kind": "music", "artist": artist, "album": album, "year": year, "files": files });
        if *hidden {
            v["artistShown"] = json!(false);
        }
        (h.clone(), v)
    };
    let all: Map<String, Value> = all.iter().map(one).collect();
    json!({ "v": 1, "items": all })
}

fn names_of_file(b: &[u8]) -> Option<Arc<Names>> {
    names_of(b).map(Arc::new)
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

impl Left {
    /// The entry for an item, or for its file `i` with this name of its own. `None`: a mark, and no key yet.
    fn entry(&self, t: &Holding, file: Option<u32>) -> Option<Entry> {
        match (&t.from, file) {
            (From::Torrent, None) => Some(Entry::Item(t.h.clone())),
            (From::Torrent, Some(i)) => Some(Entry::File(t.h.clone(), i)),
            (from, None) => self.mark(from, None),
            (from, Some(i)) => self.mark(from, Some(&t.files.get(i as usize)?.name)),
        }
    }

    fn mark(&self, from: &From, name: Option<&str>) -> Option<Entry> {
        let From::Net(net, source, folder) = from else {
            return None;
        };
        let mut msg = Vec::new();
        for p in [&net[..], source, folder].into_iter().chain(name) {
            msg.extend((p.len() as u64).to_be_bytes());
            msg.extend(p.as_bytes());
        }
        Some(Entry::Mark(mac(self.key.as_ref()?, &msg)))
    }

    /// A file's own entry, and after it the one for the place it comes from now, when that is another.
    fn entries(&self, t: &Holding, i: u32) -> Option<Vec<Entry>> {
        let mut all = vec![self.entry(t, Some(i))?];
        if let Some((from, name)) = &t.files.get(i as usize)?.now {
            all.push(self.mark(from, Some(name))?);
        }
        Some(all)
    }

    fn has(&self, t: &Holding, file: Option<u32>) -> bool {
        self.entry(t, file).is_some_and(|e| self.all.contains(&e))
    }

    /// Is one of these artists left out?
    fn artist<'a>(&self, artists: impl IntoIterator<Item = &'a str>) -> bool {
        !self.of(artists).is_empty()
    }

    /// Which of these artists are left out?
    fn of<'a>(&self, artists: impl IntoIterator<Item = &'a str>) -> BTreeSet<String> {
        let all = artists.into_iter().map(same_form);
        all.filter(|a| self.all.contains(&Entry::Artist(a.clone())))
            .collect()
    }

    /// Leaves an item or its file out, or puts it back.
    fn change(&mut self, t: &Holding, file: Option<u32>, share: bool) -> Result<(), &'static str> {
        if self.key.is_none() && t.from != From::Torrent {
            self.key = Some(random().map_err(|_| "no-random")?);
        }
        let of = |l: &Left, i: u32| l.entries(t, i).ok_or("i");
        let (whole, all) = (self.entry(t, None).ok_or("h")?, t.files.len() as u32);
        match (file, share) {
            (None, _) => {
                for i in 0..all {
                    for (n, e) in of(self, i)?.into_iter().enumerate() {
                        // the item's entry stands for its own files, and not for another place
                        match share || n == 0 {
                            true => self.all.remove(&e),
                            false => self.all.insert(e),
                        };
                    }
                }
                match share {
                    true => self.all.remove(&whole),
                    false => self.all.insert(whole),
                };
            }
            (Some(i), false) => {
                let own = usize::from(self.all.contains(&whole));
                self.all.extend(of(self, i)?.into_iter().skip(own));
            }
            (Some(i), true) => {
                // one song of an album that is left out: all the others stay out, also one that another copy makes music of
                if self.all.remove(&whole) {
                    for o in (0..all).filter(|o| sound(&t.files[*o as usize].name)) {
                        self.all.extend(of(self, o)?);
                    }
                }
                for e in of(self, i)? {
                    self.all.remove(&e);
                }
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
    /// Its name as it was listed first: what was left out goes by it.
    pub name: String,
    /// The same with the ending of the copy it comes from now, of which only that is ever seen: it says what the bytes are.
    pub called: String,
    /// Where it comes from now and its name there, when that is another copy.
    pub now: Option<(From, String)>,
    pub length: u64,
    /// Where all of it is, when it is whole.
    pub at: Option<PathBuf>,
    pub asked: bool,
    pub untold: bool,
}

/// An item of this bridge that holds music by its endings.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Holding {
    pub h: String,
    pub from: From,
    pub private: bool,
    pub tracker: bool,
    pub files: Vec<Its>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Row {
    h: String,
    i: u32,
    /// The name others see, or would see.
    name: Option<String>,
    /// For the owner alone: whose it is, and whether the name says so.
    artist: Option<String>,
    shown: bool,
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
    /// Of these, by each artist on the list: those that nothing else leaves out.
    alone: HashMap<String, usize>,
    untold: Untold,
    /// For those who search: each name in one form, and the song.
    offers: std::sync::OnceLock<Vec<(String, Offered)>>,
}

/// A song as others see it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Offered {
    pub name: String,
    pub size: u64,
}

/// What would be shared too if the owner vouched for it.
#[derive(Debug, Default)]
struct Untold {
    items: BTreeMap<String, Vec<u32>>,
    /// As their mark is made: which, and the names they would have.
    said: String,
    songs: usize,
    folders: usize,
    bytes: u64,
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
        let mut untold = BTreeSet::new();
        for t in things {
            let n = named.get(&t.h).filter(|_| !t.private);
            for (i, f) in t.files.iter().enumerate().filter(|f| music(&f.1.called)) {
                let i = i as u32;
                let song = n.and_then(|n| n.files.get(&i));
                let artists = || n.into_iter().flat_map(|n| n.artists(i));
                let (mut is, itself, by) = Is::of(t, i, f, n, left);
                // only of a file that is shared but for these the disk is asked
                let read = Is {
                    untold: false,
                    left: false,
                    unsure: false,
                    ..is
                };
                if shareable(&read).is_ok() {
                    is.fits = f.at.as_ref().is_some_and(|p| fits(p, &f.called, f.length));
                }
                let state = shareable(&is);
                let artist = artists().next();
                let secret = n.map(|n| n.hidden(i)).unwrap_or_default();
                // no part of a name says whom others are not told
                let told = |s: &&str| !secret.iter().any(|a| says(s, a));
                let shown = artist.is_none_or(|a| told(&a));
                let name = n.zip(song).map(|(n, Song { title, of })| {
                    let album = of.album.as_deref().or(n.of.album.as_deref());
                    let album = album.filter(told);
                    let mut album = album.unwrap_or("Unknown Album").to_string();
                    if let Some(y) = of.year.or(n.of.year) {
                        album = format!("{} ({y})", cut(&album, NAME_BYTES - 7));
                    }
                    let artist = artist.filter(|_| shown);
                    let folder = format!("Music\\{}\\{album}", artist.unwrap_or(NO_ARTIST));
                    let e = ending(&f.called);
                    let title = match Some(&title[..]).filter(told).unwrap_or("") {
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
                if let (Err(Why::Untold), Some((folder, name))) = (state, &name) {
                    untold.insert(folder.clone());
                    l.untold.items.entry(t.h.clone()).or_default().push(i);
                    // the owner sees whose it is, also where the name does not say it
                    let whose = artist.filter(|_| !shown).unwrap_or("");
                    l.untold.said += &format!("{}:{i}:{name}:{whose}\n", t.h);
                    l.untold.songs += 1;
                    l.untold.bytes += f.length;
                }
                if state == Err(Why::Left) {
                    l.left += 1;
                    if let (false, 1, Some(a)) = (itself, by.len(), by.into_iter().next()) {
                        *l.alone.entry(a).or_default() += 1;
                    }
                }
                l.rows.push(Row {
                    h: t.h.clone(),
                    i,
                    name: name.map(|n| n.1),
                    artist: artist.map(str::to_string),
                    shown,
                    length: f.length,
                    state,
                });
            }
        }
        l.folders = folders.len();
        l.untold.folders = untold.len();
        l
    }

    /// What the owner can vouch for, and what stands for exactly these songs: with one more, one less or another name, it is
    /// another.
    pub fn untold(&self) -> (&BTreeMap<String, Vec<u32>>, String) {
        let said = self.untold.said.as_bytes();
        (&self.untold.items, hex(&mac(&[0; 32], said)))
    }

    /// Songs that would be shared, or could be vouched for, had the owner not left out this artist.
    pub fn left_by(&self, artist: &str) -> usize {
        let a = part(artist, NAME_BYTES).map(|a| same_form(&a));
        a.and_then(|a| self.alone.get(&a).copied()).unwrap_or(0)
    }

    /// The file behind a name, compared as a whole. It gives no leave: `shareable` is asked again for whoever wants it.
    pub fn find(&self, name: &str) -> Option<&(String, u32)> {
        self.names.get(name)
    }

    pub fn same_names(&self, other: &List) -> bool {
        self.names == other.names
    }

    /// Songs and folders.
    pub fn counts(&self) -> (u32, u32) {
        let small = |n: usize| n.try_into().unwrap_or(u32::MAX);
        (small(self.names.len()), small(self.folders))
    }

    fn offers(&self) -> &[(String, Offered)] {
        self.offers.get_or_init(|| {
            let of = |r: &Row| {
                let name = r.name.clone().filter(|_| r.state.is_ok())?;
                Some((
                    same_form(&name),
                    Offered {
                        name,
                        size: r.length,
                    },
                ))
            };
            let mut all: Vec<_> = self.rows.iter().filter_map(of).collect();
            all.sort_by(|a, b| a.1.name.cmp(&b.1.name));
            all
        })
    }

    /// All of it, or what is in this folder. A folder is compared as a whole name too.
    pub fn offered(&self, folder: Option<&str>) -> Vec<Offered> {
        let all = self.offers().iter().map(|o| &o.1);
        let of =
            |o: &&Offered| folder.is_none_or(|f| o.name.rsplit_once('\\').map(|n| n.0) == Some(f));
        all.filter(of).cloned().collect()
    }

    /// Songs with all of these words in their name; one with `-` before it must not be there.
    pub fn with_words(&self, words: &str, max: usize) -> Vec<Offered> {
        let words = same_form(words);
        let words: Vec<&str> = words.split(' ').filter(|w| !w.is_empty()).collect();
        let fits = |name: &str| {
            words.iter().all(|w| match w.strip_prefix('-') {
                Some(not) => not.is_empty() || !name.contains(not),
                None => name.contains(w),
            })
        };
        if words.iter().all(|w| w.starts_with('-')) {
            return Vec::new();
        }
        let all = self.offers().iter().filter(|o| fits(&o.0));
        all.take(max).map(|o| o.1.clone()).collect()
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
            json!({ "h": r.h, "i": r.i, "as": r.name, "artist": r.artist, "artistShown": r.shown, "length": r.length, "state": state })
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
    /// Shared, so that nobody copies or writes it under the lock.
    names: Kept<Arc<Names>>,
    left: Kept<Left>,
    tried: Instant,
}

/// What was last listed: when, and after how many changes.
type Last = Option<(u64, Instant, Arc<List>)>;
/// Whether a file's first bytes went with its ending: by its place, and how long and how old it was then.
type Began = HashMap<PathBuf, (u64, Option<SystemTime>, bool, String)>;

pub struct Sharing {
    /// `None`: nothing is kept over a restart.
    data: Option<PathBuf>,
    files: Mutex<Files>,
    /// One writes at a time, and nobody who only asks waits for it.
    saving: Mutex<()>,
    /// One changes the names at a time.
    naming: Mutex<()>,
    changes: AtomicU64,
    hides: AtomicBool,
    last: Mutex<Last>,
    began: Mutex<Began>,
    /// One list is made at a time.
    pub making: tokio::sync::Mutex<()>,
}

/// What a change came to: is it on the disk?
pub type Saved = Result<bool, &'static str>;

impl Sharing {
    pub fn load(data: Option<&Path>) -> Sharing {
        let known = || Kept::Known(Arc::default(), Disk::Same);
        let files = Files {
            names: data.map_or_else(known, |d| read(&d.join(NAMES), names_of_file)),
            left: data.map_or(Kept::Known(Left::default(), Disk::Same), |d| {
                read(&d.join(LEFT), Left::parse)
            }),
            tried: Instant::now(),
        };
        Sharing {
            data: data.map(Path::to_path_buf),
            files: Mutex::new(files),
            saving: Mutex::default(),
            naming: Mutex::default(),
            changes: AtomicU64::new(0),
            hides: AtomicBool::new(false),
            last: Mutex::default(),
            began: Mutex::default(),
            making: Default::default(),
        }
    }

    /// The files, read again where that did not work before.
    fn files(&self) -> MutexGuard<'_, Files> {
        let f = self.files.lock().unwrap();
        let (names, left) = (
            matches!(f.names, Kept::Unread),
            matches!(f.left, Kept::Unread),
        );
        let Some(d) = self.data.as_ref().filter(|_| names || left) else {
            return f;
        };
        // not under the lock: a screen that only asks would wait for the disk
        drop(f);
        let names = names.then(|| read(&d.join(NAMES), names_of_file));
        let left = left.then(|| read(&d.join(LEFT), Left::parse));
        let mut f = self.files.lock().unwrap();
        if let (Kept::Unread, Some(n)) = (&f.names, names) {
            f.names = n;
        }
        if let (Kept::Unread, Some(l)) = (&f.left, left) {
            f.left = l;
            self.changed();
        }
        f
    }

    pub fn changed(&self) {
        self.changes.fetch_add(1, Ordering::Relaxed);
    }

    fn write(&self, file: &str, v: &Value) -> bool {
        let Some(d) = &self.data else {
            return true;
        };
        crate::pairing::save_private(d, file, v.to_string().as_bytes()).is_ok()
    }

    fn save(&self) {
        fn take<T: Clone>(k: &mut Kept<T>) -> Option<T> {
            match k {
                Kept::Known(t, on @ Disk::Behind) => {
                    *on = Disk::Writing;
                    Some(t.clone())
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
            (take(&mut f.names), take(&mut f.left))
        };
        // first what the owner does not want seen, and without it no name: a new one may be why an item was put on that list
        let left = left.map(|l| self.write(LEFT, &l.json()));
        let names = names.map(|n| left != Some(false) && self.write(NAMES, &names_json(&n)));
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

    /// The page says what is music. `may`: may this item be named, and what is it (`None`: it is not here, or not for others)?
    /// `here`: the ids of all that is here. -> how many were taken
    pub fn name(
        &self,
        all: Vec<(String, Option<Named>)>,
        may: impl Fn(&str) -> Option<(Holding, Own)>,
        here: impl Fn(&str) -> bool,
    ) -> Result<(usize, bool), &'static str> {
        let _one = self.naming.lock().unwrap();
        let (was, unread) = {
            let f = self.files();
            let was = match &f.names {
                Kept::Known(n, _) => n.clone(),
                // the page tells all of it again
                Kept::Broken => Arc::default(),
                Kept::Unread => return Err("not-saved"),
            };
            (was, matches!(f.left, Kept::Unread))
        };
        // who was left out under his old name could not be written down
        if unread {
            return Err("not-saved");
        }
        let mut now = (*was).clone();
        // it may read a torrent's own data, so only what the page names now is asked
        let mut things = HashMap::new();
        let mut n = 0;
        for (h, named) in all {
            let t = may(&h);
            match (named, &t) {
                (Some(x), Some((_, own))) => {
                    now.insert(h.clone(), x.without(own));
                    n += 1;
                }
                _ => {
                    now.remove(&h);
                }
            }
            things.insert(h, t.map(|t| t.0));
        }
        now.retain(|h, _| things.contains_key(h) || here(h));
        let hides = things.keys().any(|h| {
            let x = now.get(h);
            x.is_some_and(|x| x.hides_more(was.get(h)))
        });
        self.renamed(&was, now, |h| things.get(h).cloned().flatten())?;
        if hides {
            self.hides.store(true, Ordering::Relaxed);
        }
        let f = self.files.lock().unwrap();
        Ok((n, matches!(f.names, Kept::Known(_, Disk::Same))))
    }

    /// Was an artist hidden since this was last asked? Then the names that others had before are not to be understood any more.
    pub fn hid_somebody(&self) -> bool {
        self.hides.swap(false, Ordering::Relaxed)
    }

    /// Takes the names of what is gone out of the file.
    pub fn tidy(&self, here: impl Fn(&str) -> bool) {
        let _one = self.naming.lock().unwrap();
        let was = match &self.files.lock().unwrap().names {
            Kept::Known(n, _) => n.clone(),
            _ => return,
        };
        if was.keys().all(|h| here(h)) {
            return;
        }
        let mut now = (*was).clone();
        now.retain(|h, _| here(h));
        // cannot be done now: later
        let _ = self.renamed(&was, now, |_| None);
    }

    /// Under `naming`. The names are `now` from here on. A file whose artist was left out stays left out by itself when it loses that
    /// artist, also when another one of it is left out too: a corrected name must not share what the owner took out. `of`: the item, where it is here.
    fn renamed(
        &self,
        was: &Arc<Names>,
        now: Names,
        of: impl Fn(&str) -> Option<Holding>,
    ) -> Result<(), &'static str> {
        let full =
            |now: &Names| now.len() > NAMED_MOST || names_json(now).to_string().len() > NAMES_BYTES;
        if **was == now && matches!(self.files.lock().unwrap().names, Kept::Known(..)) {
            return Ok(());
        }
        if full(&now) {
            return Err("names-full");
        }
        let moved: Vec<(&String, &Named, Option<&Named>)> = was
            .iter()
            .map(|(h, x)| (h, x, now.get(h)))
            .filter(|(_, x, y)| *y != Some(*x))
            .collect();
        let mut f = self.files.lock().unwrap();
        if let Kept::Known(l, on) = &mut f.left {
            let mut next = l.clone();
            let artists = l.all.iter().any(|e| matches!(e, Entry::Artist(_)));
            for (h, x, y) in moved.into_iter().filter(|_| artists) {
                let lost = |i: u32| {
                    let to = l.of(y.into_iter().flat_map(|y| y.artists(i)));
                    !l.of(x.artists(i)).is_subset(&to)
                };
                let Some(t) = of(h) else {
                    // gone: for when it comes back
                    let out: Vec<u32> = x.files.keys().copied().filter(|i| lost(*i)).collect();
                    match out.len() == x.files.len() {
                        true if out.is_empty() => {}
                        true => drop(next.all.insert(Entry::Item(h.clone()))),
                        false => next
                            .all
                            .extend(out.iter().map(|i| Entry::File(h.clone(), *i))),
                    }
                    continue;
                };
                let songs = || (0..).zip(&t.files).filter(|(_, f)| music(&f.called));
                let (out, stay): (Vec<u32>, Vec<u32>) =
                    songs().map(|(i, _)| i).partition(|i| lost(*i));
                // all its songs: one entry for it
                if !out.is_empty() && stay.iter().all(|i| next.has(&t, Some(*i))) {
                    next.change(&t, None, false)?;
                    continue;
                }
                for i in out {
                    next.change(&t, Some(i), false)?;
                }
            }
            if next != *l {
                if next.all.len() > LEFT_MOST {
                    return Err("left-full");
                }
                (*l, *on) = (next, Disk::Behind);
            }
        }
        f.names = Kept::Known(Arc::new(now), Disk::Behind);
        self.changed();
        drop(f);
        self.save();
        Ok(())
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

    /// Puts back an item that is not here any more, or a file of it. `None`: it is not left out. By its id, so nothing of a network.
    pub fn back(&self, h: &str, file: Option<u32>) -> Option<Result<bool, &'static str>> {
        let mut any = false;
        let r = self.leave(|l| {
            let was = l.all.len();
            l.all.retain(|e| match (e, file) {
                (Entry::Item(x), None) => x != h,
                (Entry::File(x, i), f) => x != h || f.is_some_and(|f| f != *i),
                _ => true,
            });
            any = l.all.len() < was;
            Ok(())
        });
        (any || r.is_err()).then_some(r)
    }

    /// Takes off the list what is not here any more, or it would be full one day for good. Artists stay. `net`: the items of networks.
    /// -> how many
    pub fn drop_gone(
        &self,
        here: impl Fn(&str) -> bool,
        net: &[Holding],
    ) -> Result<(usize, bool), &'static str> {
        let mut n = 0;
        let saved = self.leave(|l| {
            let all = net.iter().flat_map(|t| {
                let files = (0..t.files.len() as u32).filter_map(|i| l.entries(t, i));
                files.flatten().chain(l.entry(t, None)).collect::<Vec<_>>()
            });
            let marks: BTreeSet<Entry> = all.collect();
            let was = l.all.len();
            l.all.retain(|e| match e {
                Entry::Item(h) | Entry::File(h, _) => here(h),
                Entry::Mark(_) => marks.contains(e),
                Entry::Artist(_) => true,
            });
            n = was - l.all.len();
            Ok(())
        })?;
        Ok((n, saved))
    }

    /// Leaves an item or one file of it out of every network's sharing, or puts it back.
    pub fn set(&self, t: &Holding, file: Option<u32>, share: bool) -> Saved {
        let named = {
            let f = self.files();
            match &f.names {
                Kept::Known(n, _) => n.get(&t.h).cloned(),
                _ => None,
            }
        };
        self.leave(|l| {
            let artist = |i: u32| l.artist(named.iter().flat_map(|n| n.artists(i)));
            let mut songs = (0..).zip(&t.files).filter(|(_, f)| music(&f.called));
            // an item goes back but for the songs of such an artist, when it has others
            let out = match file {
                Some(i) => artist(i),
                None => {
                    let mut songs = songs.by_ref().peekable();
                    songs.peek().is_some() && songs.all(|(i, _)| artist(i))
                }
            };
            if share && out {
                return Err("artist-left");
            }
            l.change(t, file, share)
        })
    }

    /// Which artists that were left out keep this item, or one file of it, out: as the page named them, each once.
    pub fn kept_out_by(&self, t: &Holding, file: Option<u32>) -> Vec<String> {
        let f = self.files();
        let (Kept::Known(names, _), Kept::Known(left, _)) = (&f.names, &f.left) else {
            return Vec::new();
        };
        let songs = (0..).zip(&t.files).filter(|(i, f)| match file {
            Some(one) => *i == one,
            None => music(&f.called),
        });
        let named = names.get(&t.h);
        let mut all = BTreeMap::new();
        for a in songs.flat_map(|(i, _)| named.into_iter().flat_map(move |n| n.artists(i))) {
            if left.artist([a]) {
                all.entry(same_form(a)).or_insert_with(|| a.to_string());
            }
        }
        all.into_values().collect()
    }

    /// A file goes on from another place: when the owner left it out, that place is out too, as an item of its own.
    pub fn leave_along(&self, mut t: Holding, i: u32, now: (From, String)) -> Saved {
        self.leave(|l| {
            if l.has(&t, None) || l.has(&t, Some(i)) {
                t.files.get_mut(i as usize).ok_or("i")?.now = Some(now);
                l.change(&t, Some(i), false)?;
            }
            Ok(())
        })
    }

    /// A song that is looked for came from somewhere, and nobody can tell by its mark whether it is one the owner left out. While
    /// there is any such, or an album, this one stays out until the owner shares it.
    pub fn leave_new(&self, t: &Holding, i: u32) -> Saved {
        self.leave(
            |l| match l.all.iter().all(|e| matches!(e, Entry::Artist(_))) {
                true => Ok(()),
                false => l.change(t, Some(i), false),
            },
        )
    }

    /// The same with everything by an artist, now and later. -> is it on the disk, and was it another way before?
    pub fn set_artist(&self, artist: &str, share: bool) -> Result<(bool, bool), &'static str> {
        let artist = part(artist, NAME_BYTES).ok_or("artist")?;
        // what has no artist is shown under this name, and is no one's
        if same_form(&artist) == same_form(NO_ARTIST) {
            return Err("no-artist");
        }
        let mut new = false;
        let saved = self.leave(|l| {
            let e = Entry::Artist(same_form(&artist));
            new = match share {
                true => l.all.remove(&e),
                false => l.all.insert(e),
            };
            Ok(())
        })?;
        Ok((saved, new))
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
    pub fn within(&self, old: Duration) -> Option<Arc<List>> {
        let last = self.last.lock().unwrap();
        let (n, at, l) = last.as_ref()?;
        (*n == self.changes.load(Ordering::Relaxed) && at.elapsed() < old).then(|| l.clone())
    }

    /// Opens a file for others, when they may have it at this moment: everything is asked anew, and its length and first bytes are those of
    /// what was opened. On a thread that may wait for the disk.
    pub fn open(&self, t: &Holding, i: u32) -> Result<std::fs::File, Why> {
        use std::io::{Read, Seek};
        let f = t.files.get(i as usize).ok_or(Why::Other)?;
        let mut is = {
            let files = self.files();
            let named = match &files.names {
                Kept::Known(n, _) => n.get(&t.h),
                _ => None,
            };
            let left = match &files.left {
                Kept::Known(l, _) => Some(l),
                _ => None,
            };
            Is::of(t, i, f, named, left).0
        };
        shareable(&is)?;
        let gone = |_| Why::Part;
        let mut file = std::fs::File::open(f.at.as_ref().ok_or(Why::Part)?).map_err(gone)?;
        let m = file.metadata().map_err(gone)?;
        is.whole = m.is_file() && m.len() == f.length;
        shareable(&is)?;
        let mut b = Vec::new();
        (&mut file).take(4096).read_to_end(&mut b).map_err(gone)?;
        is.fits = begins_right(&f.called, &b);
        shareable(&is)?;
        file.rewind().map_err(gone)?;
        Ok(file)
    }

    /// Lists what is here. What changes from the moment on when this begins to collect it makes an old list of it. On a thread that may
    /// wait for the disk.
    pub fn list(&self, collect: impl FnOnce() -> Vec<Holding>) -> Arc<List> {
        let as_of = self.changes.load(Ordering::Relaxed);
        let mut things = collect();
        things.sort_by(|a, b| a.h.cmp(&b.h));
        let (names, left) = {
            let f = self.files();
            let names = match &f.names {
                Kept::Known(n, _) => n.clone(),
                _ => Arc::default(),
            };
            let left = match &f.left {
                Kept::Known(l, _) => Some(l.clone()),
                _ => None,
            };
            (names, left)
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
            // the same bytes may go by another copy's ending now
            let same = |w: &&(u64, _, bool, String)| w.0 == length && w.3 == ending(name);
            let as_was = was.get(p).filter(same).filter(|w| w.1.is_some());
            let ok = match as_was.filter(|w| w.1 == m.modified().ok()) {
                Some(w) => w.2,
                None => begins(p).is_ok_and(|b| begins_right(name, &b)),
            };
            now.insert(
                p.to_path_buf(),
                (length, m.modified().ok(), ok, ending(name)),
            );
            ok
        });
        *self.began.lock().unwrap() = now;
        let l = Arc::new(l);
        *self.last.lock().unwrap() = Some((as_of, Instant::now(), l.clone()));
        l
    }

    /// For `GET /net`, by the last list.
    pub fn shown(&self) -> Shown {
        let last = self.last.lock().unwrap().as_ref().map(|l| l.2.clone());
        let why = self.why();
        // nothing is shared then, whatever the last list says
        let none = why.is_some_and(|w| w != "unnamed");
        Shown {
            why,
            saved: self.saved(),
            list: last.filter(|_| !none).unwrap_or_default(),
        }
    }

    pub fn summary(&self, l: &List) -> Value {
        let (u, (items, all)) = (&l.untold, l.untold());
        let untold = json!({ "items": items.len(), "albums": u.folders, "songs": u.songs, "bytes": u.bytes, "all": all });
        json!({ "albums": l.folders, "songs": l.names.len(), "bytes": l.bytes, "left": l.left, "untold": untold, "why": self.why() })
    }
}

/// What `GET /net` says of sharing, the same for all networks but for whether it is on.
pub struct Shown {
    why: Option<&'static str>,
    /// Is the list of what was left out on the disk?
    saved: bool,
    list: Arc<List>,
}

impl Shown {
    pub fn json(&self, on: bool, saved: bool) -> Value {
        let l = &self.list;
        json!({ "on": on, "why": self.why.filter(|_| on), "saved": saved, "leftSaved": self.saved, "files": l.names.len(),
                "folders": l.folders, "bytes": l.bytes, "left": l.left })
    }
}

fn begins(p: &Path) -> std::io::Result<Vec<u8>> {
    use std::io::Read;
    let mut b = Vec::new();
    std::fs::File::open(p)?.take(4096).read_to_end(&mut b)?;
    Ok(b)
}
