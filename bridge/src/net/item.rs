// An item: a folder at a source as it was listed once, and what is here of its files. One small file beside the parts,
// `<cache>/<id>/item.json`, not in the cache's index: a bridge from before drops keys it does not know there.

use super::facts::{largest, Facts};
use super::id::{self, Listed};
use super::ranges::Ranges;
use super::rules::{folder_ok, name_ok, size_ok, source_ok, FOLDER_FILES, RAW_BYTES};
use super::Remote;
use crate::cache::Mode;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// The list as JSON: more than this fits in no library document.
pub const LIST_BYTES: usize = 128 * 1024;
pub const FILE: &str = "item.json";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct File {
    pub name: String,
    pub raw: Option<Vec<u8>>,
    pub check: Option<[u8; 32]>,
    pub length: u64,
    pub mode: Mode,
    /// Below the keep directory.
    pub kept: Option<PathBuf>,
    /// A copy into the keep directory that is not whole yet, below it: removed at the next start.
    pub half: Option<PathBuf>,
    /// Paused by the user.
    pub held: bool,
    pub have: Ranges,
    /// Of `have`, what is on the disk for certain. Only this is written down.
    pub safe: Ranges,
    /// Its first bytes and its check value were looked at, over all of it.
    pub checked: bool,
}

impl File {
    /// Every byte is here. Nothing says yet that they are the right ones.
    pub fn full(&self) -> bool {
        self.kept.is_some() || self.have.sum() >= self.length
    }
    /// All of it is here and was looked at.
    pub fn whole(&self) -> bool {
        self.kept.is_some() || (self.checked && self.full())
    }
    /// Nothing of its part is here any more.
    pub fn clear(&mut self) {
        (self.have, self.safe, self.checked) = Default::default();
    }
    /// A sync failed: only what an earlier one took is still believed, and nothing when the part is `gone`.
    pub fn lose(&mut self, gone: bool) {
        if gone {
            return self.clear();
        }
        (self.have, self.checked) = (self.safe.clone(), false);
    }
    pub fn here(&self) -> u64 {
        if self.kept.is_some() {
            self.length
        } else {
            self.have.sum()
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Item {
    pub net: String,
    pub source: String,
    pub folder: String,
    pub k: [u8; 16],
    /// Unix seconds.
    pub added: u64,
    pub used: u64,
    pub files: Vec<File>,
}

pub fn hex_of(s: &str) -> Option<Vec<u8>> {
    let ok = s.len().is_multiple_of(2)
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    let two = |i| u8::from_str_radix(&s[i..i + 2], 16).ok();
    ok.then(|| (0..s.len()).step_by(2).map(two).collect())?
}

fn path_json(p: &Option<PathBuf>) -> Value {
    let of = |p: &PathBuf| p.iter().map(|c| json!(c.to_string_lossy())).collect();
    p.as_ref().map_or(Value::Null, of)
}

/// `path_json` back, and only a path that stays inside.
fn path_of(v: &Value) -> Option<Option<PathBuf>> {
    if v.is_null() {
        return Some(None);
    }
    let parts: Option<PathBuf> = v.as_array()?.iter().map(Value::as_str).collect();
    parts.filter(|p| crate::paths::rel_inside(p)).map(Some)
}

/// What is wrong with a list, in the words of the route.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Bad {
    Source,
    Folder,
    Name,
    Size,
    Kind,
    /// A name twice, or none at all.
    List,
    TooLarge,
}

impl Bad {
    pub fn word(self) -> &'static str {
        match self {
            Bad::Source => "source",
            Bad::Folder => "folder",
            Bad::Name => "name",
            Bad::Size => "size",
            Bad::Kind => "kind",
            Bad::List => "list",
            Bad::TooLarge => "too-large",
        }
    }
}

impl Item {
    /// Every part passes the layer's rules before anything is worked out over it. `files`: in any order.
    pub fn make(
        facts: &Facts,
        (source, folder, parts): (&str, &str, &[String]),
        k: [u8; 16],
        files: Vec<(Listed, Option<[u8; 32]>)>,
        now: u64,
    ) -> Result<(String, Item), Bad> {
        if !source_ok(source, facts.name_form.as_ref()) {
            return Err(Bad::Source);
        }
        if !folder_ok(folder, parts) {
            return Err(Bad::Folder);
        }
        if files.len() > FOLDER_FILES {
            return Err(Bad::TooLarge);
        }
        for (f, _) in &files {
            if !name_ok(&f.name) || f.raw.as_ref().is_some_and(|r| r.len() > RAW_BYTES) {
                return Err(Bad::Name);
            }
            let most = largest(facts.kinds, &f.name).ok_or(Bad::Kind)?;
            if !size_ok(f.size, Some(most)) {
                return Err(Bad::Size);
            }
        }
        let check = |n: &str| files.iter().find(|f| f.0.name == n).and_then(|f| f.1);
        let list = files.iter().map(|f| f.0.clone()).collect::<Vec<_>>();
        let list = id::sorted(list)
            .filter(|l| !l.is_empty())
            .ok_or(Bad::List)?;
        let h = id::id(&k, facts.id, source, folder, &list);
        let item = Item {
            net: facts.id.into(),
            source: source.into(),
            folder: folder.into(),
            k,
            added: now,
            used: now,
            files: list
                .iter()
                .map(|l| File {
                    name: l.name.clone(),
                    raw: l.raw.clone(),
                    check: check(&l.name),
                    length: l.size,
                    mode: Mode::Stream,
                    kept: None,
                    half: None,
                    held: false,
                    have: Ranges::default(),
                    safe: Ranges::default(),
                    checked: false,
                })
                .collect(),
        };
        if item.list_json().to_string().len() > LIST_BYTES {
            return Err(Bad::TooLarge);
        }
        Ok((h, item))
    }

    /// What it takes in the cache.
    pub fn bytes(&self) -> u64 {
        self.files.iter().map(|f| f.have.sum()).sum()
    }

    pub fn listed(&self) -> Vec<Listed> {
        let of = |f: &File| Listed {
            name: f.name.clone(),
            size: f.length,
            raw: f.raw.clone(),
        };
        self.files.iter().map(of).collect()
    }

    fn list_json(&self) -> Value {
        let row = |f: &File| match &f.raw {
            None => json!([f.name, f.length]),
            Some(r) => json!([f.name, f.length, crate::nearby::hex(r)]),
        };
        self.files.iter().map(row).collect()
    }

    pub fn remote(&self, i: usize) -> Option<Remote> {
        let f = self.files.get(i)?;
        Some(Remote {
            source: self.source.clone(),
            folder: self.folder.clone(),
            name: f.name.clone(),
            size: f.length,
            raw: f.raw.clone(),
            check: f.check,
        })
    }

    pub fn to_json(&self) -> Value {
        let hex = crate::nearby::hex;
        let files: Vec<Value> = self
            .files
            .iter()
            .map(|f| {
                json!({
                    "name": f.name, "raw": f.raw.as_deref().map(hex), "check": f.check.as_ref().map(|c| hex(c)),
                    "length": f.length, "mode": f.mode, "held": f.held, "have": f.safe,
                    // over bytes that may be lost again it says nothing
                    "checked": f.checked && f.safe.sum() >= f.length,
                    "kept": path_json(&f.kept), "half": path_json(&f.half),
                })
            })
            .collect();
        json!({ "v": 1, "net": self.net, "source": self.source, "folder": self.folder, "k": id::text(&self.k),
                "added": self.added, "used": self.used, "files": files })
    }

    /// Exactly what `to_json` writes, or `None`. The id is the caller's to compare.
    pub fn parse(bytes: &[u8]) -> Option<Item> {
        let v: Value = serde_json::from_slice(bytes).ok()?;
        let v = v.as_object().filter(|o| o.get("v") == Some(&json!(1)))?;
        let text = |k: &str| v.get(k)?.as_str().map(str::to_string);
        let mut files = Vec::new();
        for f in v.get("files")?.as_array()? {
            let length = f.get("length")?.as_u64()?;
            let bytes = |k: &str| match f.get(k)? {
                Value::Null => Some(None),
                x => hex_of(x.as_str()?).map(Some),
            };
            let have = Ranges::parse(f.get("have")?, length)?;
            files.push(File {
                name: f.get("name")?.as_str()?.into(),
                raw: bytes("raw")?,
                check: match bytes("check")? {
                    None => None,
                    Some(c) => Some(c.try_into().ok()?),
                },
                length,
                mode: Mode::parse(f.get("mode")?.as_str()?)?,
                kept: path_of(f.get("kept")?)?,
                half: path_of(f.get("half")?)?,
                held: f.get("held")?.as_bool()?,
                safe: have.clone(),
                have,
                checked: f.get("checked")?.as_bool()?,
            });
        }
        Some(Item {
            net: text("net")?,
            source: text("source")?,
            folder: text("folder")?,
            k: id::bytes(&text("k")?)?,
            added: v.get("added")?.as_u64()?,
            used: v.get("used")?.as_u64()?,
            files,
        })
    }

    pub fn id(&self) -> String {
        id::id(
            &self.k,
            &self.net,
            &self.source,
            &self.folder,
            &self.listed(),
        )
    }

    /// One at a time for an item: `Net::save_lock`.
    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        use std::io::Write;
        std::fs::create_dir_all(dir)?;
        let new = self.to_json().to_string();
        // nothing changed: it is on the disk already
        if std::fs::read(dir.join(FILE)).is_ok_and(|b| b == new.as_bytes()) {
            return Ok(());
        }
        let tmp = dir.join("item.tmp");
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(new.as_bytes())?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, dir.join(FILE))
    }
}

/// Is a kept file where it was put, and as long as it was?
fn still_kept(keep: &Path, rel: &Path, length: u64) -> bool {
    let at = crate::paths::join_inside(keep, rel);
    let m = at.and_then(|p| std::fs::metadata(p).ok());
    m.is_some_and(|m| m.is_file() && m.len() == length)
}

/// A copy that the last run did not finish goes. -> whether it is gone; what is no such copy is left alone and forgotten.
fn sweep(keep: &Path, half: &Path) -> bool {
    use crate::store::{is_keep_part, remove_part_file};
    let at = crate::paths::join_inside(keep, half);
    let Some(at) = at.filter(|p| p.file_name().is_some_and(is_keep_part)) else {
        return true;
    };
    // The name it was to get, taken by `rename_new` and still empty. Only while the half is there: it goes with the rename
    let to = at.file_name().and_then(|n| n.to_str()).and_then(|n| {
        let n = n.strip_prefix('.')?.strip_suffix(crate::store::KEEP_PART)?;
        Some(at.with_file_name(n))
    });
    let empty = |p: &PathBuf| {
        std::fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_file() && m.len() == 0)
    };
    if let Some(p) = to.filter(|p| at.exists() && empty(p)) {
        let _ = std::fs::remove_file(p);
    }
    match remove_part_file(&at) {
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
        Ok(()) => true,
    }
}

/// Every item by its id, in the order of the ids. A list and not a tree: there are few, and a tree's code is large.
#[derive(Default)]
pub struct Items(Vec<(String, Item)>);

impl Items {
    fn at(&self, h: &str) -> Result<usize, usize> {
        self.0.binary_search_by(|x| x.0.as_str().cmp(h))
    }
    pub fn get(&self, h: &str) -> Option<&Item> {
        self.at(h).ok().map(|i| &self.0[i].1)
    }
    pub fn get_mut(&mut self, h: &str) -> Option<&mut Item> {
        self.at(h).ok().map(|i| &mut self.0[i].1)
    }
    pub fn insert(&mut self, h: String, item: Item) {
        match self.at(&h) {
            Ok(i) => self.0[i].1 = item,
            Err(i) => self.0.insert(i, (h, item)),
        }
    }
    pub fn remove(&mut self, h: &str) {
        if let Ok(i) = self.at(h) {
            self.0.remove(i);
        }
    }
    pub fn iter(&self) -> impl Iterator<Item = (&String, &Item)> {
        self.0.iter().map(|x| (&x.0, &x.1))
    }
    pub fn iter_mut(&mut self) -> impl Iterator<Item = (&String, &mut Item)> {
        self.0.iter_mut().map(|x| (&x.0, &mut x.1))
    }
    pub fn ids(&self) -> Vec<String> {
        self.0.iter().map(|x| x.0.clone()).collect()
    }
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

/// The items under the cache folder. One that cannot be read, or whose id is not that of its folder, is set aside.
pub fn load_all(cache: &Path, keep: &Path) -> Vec<(String, Item)> {
    // a disk that is not there today says nothing about what is on it
    let keep_there = keep.is_dir();
    let mut out = Vec::new();
    for d in std::fs::read_dir(cache).into_iter().flatten().flatten() {
        let at = d.path().join(FILE);
        let Ok(bytes) = std::fs::read(&at) else {
            continue;
        };
        let h = d.file_name().to_string_lossy().into_owned();
        match Item::parse(&bytes).filter(|i| i.id() == h) {
            Some(mut i) => {
                let kept: Vec<PathBuf> = i.files.iter().filter_map(|f| f.kept.clone()).collect();
                for (n, f) in i.files.iter_mut().enumerate() {
                    if keep_there {
                        let half = f.half.as_ref();
                        if half.is_some_and(|p| kept.contains(p) || sweep(keep, p)) {
                            f.half = None;
                        }
                        let kept = f.kept.as_ref();
                        if kept.is_some_and(|k| !still_kept(keep, k, f.length)) {
                            // the owner moved or deleted it
                            (f.kept, f.mode) = (None, Mode::Stream);
                            f.clear();
                        }
                    }
                    // its record was written, and then the bridge ended
                    if f.kept.is_some() {
                        let _ = std::fs::remove_file(d.path().join(format!("{n}.part")));
                    }
                    // a part that is shorter than what was noted: nothing of it is believed
                    let long = std::fs::metadata(d.path().join(format!("{n}.part")))
                        .map_or(0, |m| m.len());
                    if f.have.list().last().is_some_and(|r| r.1 > long) {
                        f.clear();
                    }
                    f.checked &= f.full();
                }
                out.push((h, i));
            }
            None => {
                let aside = format!("{FILE}.unusable-{}", crate::api::now());
                let _ = std::fs::rename(&at, d.path().join(aside));
                crate::log::line(
                    crate::log::Level::Warn,
                    "networks: an item's record could not be read and is set aside",
                );
            }
        }
    }
    out
}

/// Do a sound file's first bytes fit its ending? Any other ending: not known, so yes.
pub fn begins_right(name: &str, b: &[u8]) -> bool {
    let at = |i: usize, s: &[u8]| b.get(i..i + s.len()) == Some(s);
    // a frame's first eleven bits, somewhere in what may stand before it
    let frame = || b.windows(2).any(|w| w[0] == 0xff && w[1] & 0xe0 == 0xe0);
    match super::facts::ending(name).as_str() {
        "flac" => at(0, b"fLaC") || at(0, b"ID3"),
        "ogg" | "opus" => at(0, b"OggS"),
        "m4a" | "m4b" | "alac" => at(4, b"ftyp"),
        "wav" => at(0, b"RIFF") || at(0, b"RF64"),
        "aif" | "aiff" => at(0, b"FORM"),
        "ape" => at(0, b"MAC ") || at(0, b"ID3"),
        "wv" => at(0, b"wvpk"),
        "wma" => at(0, &[0x30, 0x26, 0xb2, 0x75]),
        "mpc" => at(0, b"MPCK") || at(0, b"MP+") || at(0, b"ID3"),
        "aac" => at(0, b"ID3") || at(0, b"ADIF") || frame(),
        "mp3" => at(0, b"ID3") || frame(),
        _ => true,
    }
}

/// Puts a whole file into the keep directory under a name that is still free. -> where, below it. `part` stays, and is the
/// caller's to sync before and to delete after. Nothing there is ever replaced; a copy to another disk that breaks off leaves nothing. `copies` hears of such a copy, below `keep`, before it begins.
pub fn keep(
    part: &Path,
    keep: &Path,
    folder: &str,
    name: &str,
    copies: impl Fn(&Path),
) -> std::io::Result<PathBuf> {
    let taken = |e: &std::io::Error| e.kind() == std::io::ErrorKind::AlreadyExists;
    for n in 0..1000 {
        let rel = crate::paths::keep_rel_path(folder, &[name.to_string()], true, n);
        let dst = crate::paths::join_inside(keep, &rel)
            .ok_or_else(|| std::io::Error::other("not a place in the keep directory"))?;
        if dst.exists() {
            continue;
        }
        if let Some(d) = dst.parent() {
            std::fs::create_dir_all(d)?;
        }
        match std::fs::hard_link(part, &dst) {
            Ok(()) => {}
            Err(e) if taken(&e) => continue,
            // another disk, or one without links
            Err(_) => {
                let half = crate::store::keep_part_path(&dst);
                if half.exists() {
                    continue;
                }
                copies(half.strip_prefix(keep).unwrap_or(&half));
                match copy_new(part, &half, &dst) {
                    Err(e) if taken(&e) => continue,
                    r => r?,
                }
            }
        }
        return Ok(rel);
    }
    Err(std::io::Error::other("every name is taken"))
}

fn copy_new(from: &Path, half: &Path, to: &Path) -> std::io::Result<()> {
    let mut w = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(half)?;
    let done = std::fs::File::open(from)
        .and_then(|mut r| std::io::copy(&mut r, &mut w))
        .and_then(|_| w.sync_all());
    drop(w);
    let done = done.and_then(|()| {
        std::fs::hard_link(half, to).or_else(|e| match e.kind() {
            std::io::ErrorKind::AlreadyExists => Err(e),
            _ if to.exists() => Err(std::io::ErrorKind::AlreadyExists.into()),
            _ => rename_new(half, to),
        })
    });
    let _ = std::fs::remove_file(half);
    done
}

/// Where the disk knows no links: a rename would replace a file that came meanwhile, so the name is taken first.
fn rename_new(half: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(to)?;
    std::fs::rename(half, to).inspect_err(|_| {
        let _ = std::fs::remove_file(to);
    })
}

#[test]
fn a_rename_replaces_nothing() {
    let d = std::env::temp_dir().join(format!("mote-net-rename-{}", std::process::id()));
    std::fs::create_dir_all(&d).unwrap();
    let (half, to) = (d.join("half"), d.join("to"));
    std::fs::write(&half, "new").unwrap();
    std::fs::write(&to, "mine").unwrap();
    let e = rename_new(&half, &to).unwrap_err();
    assert_eq!(e.kind(), std::io::ErrorKind::AlreadyExists);
    assert_eq!(std::fs::read(&to).unwrap(), b"mine");
    std::fs::remove_file(&to).unwrap();
    rename_new(&half, &to).unwrap();
    assert_eq!(std::fs::read(&to).unwrap(), b"new");
    assert!(!half.exists());
    let _ = std::fs::remove_dir_all(&d);
}
