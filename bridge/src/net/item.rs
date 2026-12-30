// An item: a folder at a source as it was listed once, and what is here of its files. One small file beside the parts,
// `<cache>/<id>/item.json`, not in the cache's index: a bridge from before drops keys it does not know there.

use super::again::Want;
use super::facts::{ending, largest, Facts};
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

/// Another copy that a file comes from now. The item, its id and the file's number stay.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Copy {
    pub net: String,
    pub at: Remote,
    /// The length of the file as it was listed first, which is part of the id. `File::length` is the copy's.
    pub listed: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct File {
    /// As it was listed first; `called` for what it is now.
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
    /// We cut its ask ourselves: a refusal of the next one is asked once more (`Net::ended`). Written down, so that a restart knows.
    pub cut: bool,
    pub copy: Option<Copy>,
    /// What song it is, for finding it again. Only the owner's press puts it there, never a document.
    pub want: Option<Want>,
}

impl File {
    /// Its own name, with the ending of the copy it comes from.
    pub fn called(&self) -> String {
        let new = self.copy.as_ref().map(|c| ending(&c.at.name));
        match new.filter(|e| *e != ending(&self.name)) {
            Some(e) => format!(
                "{}.{e}",
                self.name.rsplit_once('.').map_or(&*self.name, |x| x.0)
            ),
            None => self.name.clone(),
        }
    }
    pub fn listed(&self) -> u64 {
        self.copy.as_ref().map_or(self.length, |c| c.listed)
    }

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

fn bytes_of(v: &Value, k: &str) -> Option<Option<Vec<u8>>> {
    match v.get(k)? {
        Value::Null => Some(None),
        x => hex_of(x.as_str()?).map(Some),
    }
}

fn check_of(v: &Value) -> Option<Option<[u8; 32]>> {
    match bytes_of(v, "check")? {
        None => Some(None),
        Some(c) => Some(Some(c.try_into().ok()?)),
    }
}

/// The id says nothing about it, so its names pass the rules of a row again.
fn copy_of(v: &Value, listed: u64) -> Option<Copy> {
    let text = |k: &str| v.get(k)?.as_str().map(str::to_string);
    let at = Remote {
        source: text("source")?,
        folder: text("folder")?,
        name: text("name")?,
        size: v.get("size")?.as_u64()?,
        raw: bytes_of(v, "raw")?,
        check: check_of(v)?,
    };
    let ok = source_ok(&at.source, None)
        && folder_ok(&at.folder, &[])
        && name_ok(&at.name)
        && size_ok(at.size, None)
        && at.raw.as_ref().is_none_or(|r| r.len() <= RAW_BYTES);
    let net = text("net")?;
    ok.then_some(Copy { net, at, listed })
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
                    cut: false,
                    copy: None,
                    want: None,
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
            size: f.listed(),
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
        match &f.copy {
            Some(c) => Some(c.at.clone()),
            None => self.first(i),
        }
    }

    /// As it was listed first.
    fn first(&self, i: usize) -> Option<Remote> {
        let f = self.files.get(i)?;
        Some(Remote {
            source: self.source.clone(),
            folder: self.folder.clone(),
            name: f.name.clone(),
            size: f.listed(),
            raw: f.raw.clone(),
            check: f.check,
        })
    }

    /// From now on a file comes from there. Its bytes are the caller's to throw away.
    pub fn bind(&mut self, i: usize, net: &str, at: Remote) {
        let back = self.net == net && self.first(i).as_ref() == Some(&at);
        let again = self.net_of(i) == net && self.remote(i).as_ref() == Some(&at);
        if let Some(f) = self.files.get_mut(i) {
            let (listed, net) = (f.listed(), net.to_string());
            // somebody else was not asked yet; the very copy it was may still have what we cut
            (f.length, f.cut) = (at.size, f.cut && again);
            f.copy = (!back).then_some(Copy { net, at, listed });
        }
    }

    /// The network a file comes from.
    pub fn net_of(&self, i: usize) -> &str {
        let copy = self.files.get(i).and_then(|f| f.copy.as_ref());
        copy.map_or(&self.net, |c| &c.net)
    }

    pub fn to_json(&self) -> Value {
        let hex = crate::nearby::hex;
        let files: Vec<Value> = self
            .files
            .iter()
            .map(|f| {
                let mut v = json!({
                    "name": f.name, "raw": f.raw.as_deref().map(hex), "check": f.check.as_ref().map(|c| hex(c)),
                    "length": f.listed(), "mode": f.mode, "held": f.held, "have": f.safe,
                    // over bytes that may be lost again it says nothing
                    "checked": f.checked && f.safe.sum() >= f.length,
                    "kept": path_json(&f.kept), "half": path_json(&f.half),
                });
                if let Some(Copy { net, at, .. }) = &f.copy {
                    v["copy"] = json!({
                        "net": net, "source": at.source, "folder": at.folder, "name": at.name, "size": at.size,
                        "raw": at.raw.as_deref().map(hex), "check": at.check.as_ref().map(|c| hex(c)),
                    });
                }
                if let Some(w) = &f.want {
                    v["want"] = w.to_json();
                }
                if f.cut {
                    v["cut"] = json!(true);
                }
                v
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
            let listed = f.get("length")?.as_u64()?;
            let copy = match f.get("copy") {
                None => None,
                Some(c) => Some(copy_of(c, listed)?),
            };
            let length = copy.as_ref().map_or(listed, |c| c.at.size);
            let bytes = |k| bytes_of(f, k);
            let have = Ranges::parse(f.get("have")?, length)?;
            files.push(File {
                name: f.get("name")?.as_str()?.into(),
                raw: bytes("raw")?,
                check: check_of(f)?,
                length,
                mode: Mode::parse(f.get("mode")?.as_str()?)?,
                kept: path_of(f.get("kept")?)?,
                half: path_of(f.get("half")?)?,
                held: f.get("held")?.as_bool()?,
                safe: have.clone(),
                have,
                checked: f.get("checked")?.as_bool()?,
                cut: match f.get("cut") {
                    None => false,
                    Some(c) => c.as_bool()?,
                },
                copy,
                want: match f.get("want") {
                    None => None,
                    Some(w) => Some(Want::parse(w)?),
                },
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
                    // Bytes that nothing is noted of may be another copy's, and longer than this one: they never stand behind its own.
                    if f.have.sum() == 0 && f.kept.is_none() {
                        let part = d.path().join(format!("{n}.part"));
                        if std::fs::remove_file(&part).is_err() && part.exists() {
                            let _ = std::fs::OpenOptions::new()
                                .write(true)
                                .open(&part)
                                .and_then(|p| p.set_len(0));
                        }
                    }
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
