//! Plugin packages mirrored from the page (`/plugins`): opaque zips the bridge validates and
//! stores, so installed plugins survive a cleared browser profile and reach other browsers.
//!
//! The bridge never unpacks a package to disk, never executes anything in one and serves it
//! back only as an opaque download. Packages live in one fixed directory, `<data>/plugins`,
//! under names built from the validated id only (`<id>.zip`).
//!
//! The zip check trusts the central directory for the list of entries (that is what an unzip
//! program uses) and bounds everything it declares; the one entry it reads, `plugin.json`, is
//! located through its local header, which must agree with the central entry, and is inflated
//! with a hard output limit, then checked against the declared size and CRC. A central
//! directory that lies about `plugin.json` is caught by that check; one that lies about any other
//! entry only misleads the page, which has to apply its own limits when it unpacks.

use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::Mutex,
};

pub const MAX_ZIP: usize = 2 * 1024 * 1024;
pub const MAX_ENTRIES: usize = 200;
pub const MAX_UNCOMPRESSED: u64 = 8 * 1024 * 1024;
pub const MAX_MANIFEST: usize = 64 * 1024;
pub const MAX_PACKAGES: usize = 64;
const MAX_ID: usize = 64;
const MAX_NAME: usize = 255;
const MAX_VERSION: usize = 64;

/// `^[a-z0-9]+(\.[a-z0-9-]+)+$`, at most 64 characters (reverse DNS, lowercase), and not
/// starting with a DOS device name (`con.x.zip` can open the console on Windows).
pub fn id_ok(id: &str) -> bool {
    if id.is_empty() || id.len() > MAX_ID || crate::paths::windows_reserved(id) {
        return false;
    }
    let mut parts = id.split('.');
    let first = parts.next().unwrap_or("");
    if first.is_empty()
        || !first
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
    {
        return false;
    }
    let mut rest = 0;
    for p in parts {
        rest += 1;
        if p.is_empty()
            || !p
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        {
            return false;
        }
    }
    rest >= 1
}

/// An entry name the page could unpack without escaping its folder on any OS. `:` covers
/// drive letters and NTFS alternate streams.
pub fn entry_name_ok(n: &str) -> bool {
    !n.is_empty()
        && n.len() <= MAX_NAME
        && !n.starts_with('/')
        && !n.contains("..")
        && !n.contains('\\')
        && !n.contains(':')
        && !n.chars().any(char::is_control)
}

/// Names compared the way case-insensitive file systems do, folders without their `/`.
fn name_key(n: &str) -> String {
    n.trim_end_matches('/').to_lowercase()
}

/// The local header of `e` must repeat the central directory's name, flags and method; returns
/// (header start, end of its data). The data must end before the central directory.
fn local_range(z: &[u8], e: &Central, cd_off: usize) -> Result<(usize, usize), String> {
    let l = e.local as usize;
    let g16 = |o| u16_at(z, l + o).unwrap_or(0);
    if u32_at(z, l) != Some(LOC_SIG) {
        return Err(format!("entry {:?}: no local header", e.name));
    }
    let (nlen, xlen) = (g16(26) as usize, g16(28) as usize);
    if z.get(l + 30..l + 30 + nlen) != Some(e.name.as_bytes())
        || g16(8) != e.method
        || g16(6) != e.flags
    {
        return Err(format!(
            "entry {:?}: local header disagrees with the central directory",
            e.name
        ));
    }
    let start = l + 30 + nlen + xlen;
    let end = start
        .checked_add(e.csize as usize)
        .filter(|&end| end <= cd_off)
        .ok_or_else(|| format!("entry {:?}: data outside the zip", e.name))?;
    Ok((start, end))
}

fn u16_at(b: &[u8], i: usize) -> Option<u16> {
    Some(u16::from_le_bytes(b.get(i..i + 2)?.try_into().ok()?))
}
fn u32_at(b: &[u8], i: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(i..i + 4)?.try_into().ok()?))
}

const EOCD_SIG: u32 = 0x0605_4b50;
const CEN_SIG: u32 = 0x0201_4b50;
const LOC_SIG: u32 = 0x0403_4b50;

struct Central {
    name: String,
    flags: u16,
    method: u16,
    crc: u32,
    csize: u32,
    usize: u32,
    local: u32,
}

/// The end-of-central-directory record: (entries, cd offset, cd size). It must end the file
/// exactly (its comment reaches the last byte), so nothing can hide after it.
fn eocd(z: &[u8]) -> Result<(usize, usize, usize), String> {
    if z.len() < 22 {
        return Err("not a zip (too short)".into());
    }
    let lowest = z.len().saturating_sub(22 + 0xffff);
    let mut i = z.len() - 22;
    loop {
        if u32_at(z, i) == Some(EOCD_SIG)
            && i + 22 + u16_at(z, i + 20).unwrap_or(0) as usize == z.len()
        {
            break;
        }
        if i == lowest {
            return Err("not a zip (no end of central directory)".into());
        }
        i -= 1;
    }
    let f = |o| u16_at(z, i + o).unwrap_or(0);
    let (disk, cd_disk, here, total) = (f(4), f(6), f(8), f(10));
    let size = u32_at(z, i + 12).unwrap_or(0);
    let off = u32_at(z, i + 16).unwrap_or(0);
    if here == 0xffff || total == 0xffff || size == u32::MAX || off == u32::MAX {
        return Err("zip64 is not supported".into());
    }
    if disk != 0 || cd_disk != 0 || here != total {
        return Err("multi-part zips are not supported".into());
    }
    if total as usize > MAX_ENTRIES {
        return Err(format!("more than {MAX_ENTRIES} entries"));
    }
    let (size, off) = (size as usize, off as usize);
    if off.checked_add(size) != Some(i) {
        return Err("central directory is not where the zip says".into());
    }
    Ok((total as usize, off, size))
}

fn central(z: &[u8], count: usize, off: usize, size: usize) -> Result<Vec<Central>, String> {
    let end = off + size;
    let mut p = off;
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        if p + 46 > end || u32_at(z, p) != Some(CEN_SIG) {
            return Err("corrupt central directory".into());
        }
        let g16 = |o| u16_at(z, p + o).unwrap_or(0);
        let g32 = |o| u32_at(z, p + o).unwrap_or(0);
        let (nlen, xlen, clen) = (g16(28) as usize, g16(30) as usize, g16(32) as usize);
        let next = p + 46 + nlen + xlen + clen;
        if next > end {
            return Err("corrupt central directory".into());
        }
        let name = std::str::from_utf8(&z[p + 46..p + 46 + nlen])
            .map_err(|_| "entry name is not UTF-8".to_string())?
            .to_string();
        out.push(Central {
            name,
            flags: g16(8),
            method: g16(10),
            crc: g32(16),
            csize: g32(20),
            usize: g32(24),
            local: g32(42),
        });
        p = next;
    }
    if p != end {
        return Err("central directory has more entries than the zip says".into());
    }
    Ok(out)
}

/// Check every rule on a package and return the version from its `plugin.json`.
pub fn validate(id: &str, z: &[u8]) -> Result<String, String> {
    if !id_ok(id) {
        return Err(
            "bad plugin id: lowercase reverse-DNS, e.g. org.example.search, at most 64 characters"
                .into(),
        );
    }
    if z.len() > MAX_ZIP {
        return Err("package larger than 2 MiB".into());
    }
    let (count, off, size) = eocd(z)?;
    let entries = central(z, count, off, size)?;
    let mut names = HashSet::new();
    let mut parents = HashSet::new();
    let mut total: u64 = 0;
    let mut prev_end = 0usize;
    for e in &entries {
        if !entry_name_ok(&e.name) {
            return Err(format!("unsafe entry name {:?}", e.name));
        }
        let key = name_key(&e.name);
        for (i, _) in key.match_indices('/') {
            parents.insert(key[..i].to_string());
        }
        if !names.insert(key) {
            return Err(format!(
                "duplicate entry {:?} (names that differ only in case or a trailing / count as one)",
                e.name
            ));
        }
        if e.flags & 0x0001 != 0 || e.flags & 0x0040 != 0 || e.flags & 0x2000 != 0 {
            return Err(format!("entry {:?} is encrypted", e.name));
        }
        if e.method != 0 && e.method != 8 {
            return Err(format!("entry {:?}: only stored or deflate", e.name));
        }
        if e.csize == u32::MAX || e.usize == u32::MAX || e.local == u32::MAX {
            return Err("zip64 is not supported".into());
        }
        if e.method == 0 && e.csize != e.usize {
            return Err(format!("entry {:?}: stored sizes disagree", e.name));
        }
        if (e.local as usize) < prev_end || (e.local as usize).saturating_add(30) > off {
            return Err(format!(
                "entry {:?}: data overlaps another entry, is out of order or outside the zip",
                e.name
            ));
        }
        prev_end = local_range(z, e, off)?.1;
        total += e.usize as u64;
        if total > MAX_UNCOMPRESSED {
            return Err("more than 8 MiB uncompressed".into());
        }
    }
    if let Some(e) = entries
        .iter()
        .find(|e| !e.name.ends_with('/') && parents.contains(&name_key(&e.name)))
    {
        return Err(format!("entry {:?} is both a file and a folder", e.name));
    }
    let m = entries
        .iter()
        .find(|e| e.name == "plugin.json")
        .ok_or("no plugin.json at the root")?;
    let manifest = read_entry(z, m, off)?;
    let v: Value =
        serde_json::from_slice(&manifest).map_err(|_| "plugin.json is not JSON".to_string())?;
    let Value::Object(o) = v else {
        return Err("plugin.json is not a JSON object".into());
    };
    if o.get("id").and_then(Value::as_str) != Some(id) {
        return Err("plugin.json id does not match the URL".into());
    }
    match o.get("version").and_then(Value::as_str) {
        Some(ver) if !ver.is_empty() && ver.len() <= MAX_VERSION => Ok(ver.to_string()),
        _ => Err("plugin.json version must be a string (1-64 characters)".into()),
    }
}

/// One entry's bytes, through its local header, inflated to at most `MAX_MANIFEST`.
fn read_entry(z: &[u8], e: &Central, cd_off: usize) -> Result<Vec<u8>, String> {
    if e.usize as usize > MAX_MANIFEST {
        return Err("plugin.json larger than 64 KiB".into());
    }
    let (start, end) = local_range(z, e, cd_off)?;
    let data = &z[start..end];
    let out = if e.method == 0 {
        data.to_vec()
    } else {
        miniz_oxide::inflate::decompress_to_vec_with_limit(data, MAX_MANIFEST)
            .map_err(|_| "plugin.json: inflates past 64 KiB or is corrupt".to_string())?
    };
    if out.len() != e.usize as usize || crc32fast::hash(&out) != e.crc {
        return Err("plugin.json: size or CRC does not match the central directory".into());
    }
    Ok(out)
}

pub fn sha256_hex(b: &[u8]) -> String {
    aws_lc_rs::digest::digest(&aws_lc_rs::digest::SHA256, b)
        .as_ref()
        .iter()
        .map(|x| format!("{x:02x}"))
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Meta {
    pub version: String,
    pub sha256: String,
    pub bytes: u64,
    /// ms since the epoch
    pub updated: u64,
}

#[derive(Debug, PartialEq, Eq)]
pub enum PutErr {
    Bad(String),
    Full,
    Io(String),
}

/// The packages on disk plus an in-memory index of them. `put`, `get` and `delete` touch the
/// disk: call them from a blocking thread (`spawn_blocking`). `index` is only ever held briefly;
/// `write` serialises writers for the whole write.
pub struct Plugins {
    dir: PathBuf,
    index: Mutex<HashMap<String, Meta>>,
    write: Mutex<()>,
}

/// A regular file (not a link, device or folder) of at most `MAX_ZIP` bytes, read with a hard
/// limit even if it grows after the check.
fn read_bounded(p: &Path) -> Option<Vec<u8>> {
    use std::io::Read;
    let m = std::fs::symlink_metadata(p).ok()?;
    if !m.is_file() || m.len() > MAX_ZIP as u64 {
        return None;
    }
    let mut b = Vec::new();
    std::fs::File::open(p)
        .ok()?
        .take(MAX_ZIP as u64 + 1)
        .read_to_end(&mut b)
        .ok()?;
    (b.len() <= MAX_ZIP).then_some(b)
}

fn mtime_ms(p: &Path) -> u64 {
    std::fs::metadata(p)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64)
}

impl Plugins {
    /// `<data>/plugins`; existing packages are validated again, and a file that fails is left
    /// alone (never deleted) and not listed.
    pub fn open(data: &Path) -> Result<Plugins, String> {
        let dir = data.join("plugins");
        std::fs::create_dir_all(&dir).map_err(|e| format!("its directory: {e}"))?;
        let mut index = HashMap::new();
        if let Ok(rd) = std::fs::read_dir(&dir) {
            for e in rd.flatten() {
                let name = e.file_name().to_string_lossy().into_owned();
                let Some(id) = name.strip_suffix(".zip").filter(|i| id_ok(i)) else {
                    continue;
                };
                let Some(bytes) = read_bounded(&e.path()) else {
                    elogln!("plugins: ignoring {name}: not a regular file of at most 2 MiB");
                    continue;
                };
                match validate(id, &bytes) {
                    Ok(version) => {
                        index.insert(
                            id.to_string(),
                            Meta {
                                version,
                                sha256: sha256_hex(&bytes),
                                bytes: bytes.len() as u64,
                                updated: mtime_ms(&e.path()),
                            },
                        );
                    }
                    Err(m) => elogln!("plugins: ignoring {name}: {m}"),
                }
                if index.len() >= MAX_PACKAGES {
                    break;
                }
            }
        }
        Ok(Plugins {
            dir,
            index: Mutex::new(index),
            write: Mutex::new(()),
        })
    }

    /// An index without packages on disk, for tests that only list.
    #[cfg(all(test, not(windows)))]
    pub fn listed(dir: &Path, all: &[(&str, Meta)]) -> Plugins {
        Plugins {
            dir: dir.to_path_buf(),
            index: Mutex::new(
                all.iter()
                    .map(|(id, m)| (id.to_string(), m.clone()))
                    .collect(),
            ),
            write: Mutex::new(()),
        }
    }

    fn path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.zip"))
    }

    pub fn count(&self) -> usize {
        self.index.lock().unwrap().len()
    }

    pub fn list(&self) -> Value {
        let idx = self.index.lock().unwrap();
        let mut ids: Vec<&String> = idx.keys().collect();
        ids.sort();
        let list: Vec<Value> = ids
            .into_iter()
            .map(|id| {
                let m = &idx[id];
                json!({ "id": id, "version": m.version, "sha256": m.sha256, "bytes": m.bytes, "updated": m.updated })
            })
            .collect();
        json!({ "plugins": list })
    }

    /// Validate, then write `<id>.zip` atomically (temp file + rename).
    pub fn put(&self, id: &str, z: &[u8], now_ms: u64) -> Result<Value, PutErr> {
        let version = validate(id, z).map_err(PutErr::Bad)?;
        let _w = self.write.lock().unwrap();
        {
            let idx = self.index.lock().unwrap();
            if !idx.contains_key(id) && idx.len() >= MAX_PACKAGES {
                return Err(PutErr::Full);
            }
        }
        let path = self.path(id);
        let tmp = self.dir.join(format!("{id}.zip.tmp"));
        let write = || -> std::io::Result<()> {
            use std::io::Write;
            // A stale temp file of ours (or anything planted under its name, a link included:
            // removing a link removes the link) goes first; create_new then refuses to follow or
            // reuse whatever might appear there.
            match std::fs::remove_file(&tmp) {
                Ok(()) => {}
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => return Err(e),
            }
            let mut f = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&tmp)?;
            f.write_all(z)?;
            f.sync_all()?;
            drop(f);
            std::fs::rename(&tmp, &path)
        };
        if let Err(e) = write() {
            let _ = std::fs::remove_file(&tmp);
            return Err(PutErr::Io(e.to_string()));
        }
        let meta = Meta {
            version,
            sha256: sha256_hex(z),
            bytes: z.len() as u64,
            updated: now_ms,
        };
        let out = json!({ "id": id, "version": meta.version, "sha256": meta.sha256, "bytes": meta.bytes });
        self.index.lock().unwrap().insert(id.to_string(), meta);
        Ok(out)
    }

    pub fn get(&self, id: &str) -> Option<Vec<u8>> {
        if !id_ok(id) || !self.index.lock().unwrap().contains_key(id) {
            return None;
        }
        read_bounded(&self.path(id))
    }

    /// Removes only a package the bridge stored or validated (in the index); anything else in
    /// the directory is never touched.
    pub fn delete(&self, id: &str) -> Result<(), String> {
        let _w = self.write.lock().unwrap();
        if !id_ok(id) || !self.index.lock().unwrap().contains_key(id) {
            return Ok(());
        }
        match std::fs::remove_file(self.path(id)) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.to_string()),
        }
        self.index.lock().unwrap().remove(id);
        Ok(())
    }
}

#[cfg(test)]
pub mod testzip {
    //! A minimal zip writer for building fixtures (and hostile variants) in tests.

    pub struct Entry {
        pub name: String,
        pub data: Vec<u8>,
        pub deflate: bool,
        pub flags: u16,
        pub method: Option<u16>,
        /// Override the uncompressed size declared in the central directory.
        pub declared: Option<u32>,
    }

    pub fn entry(name: &str, data: &[u8]) -> Entry {
        Entry {
            name: name.into(),
            data: data.to_vec(),
            deflate: true,
            flags: 0,
            method: None,
            declared: None,
        }
    }

    pub fn build(entries: &[Entry]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut cen = Vec::new();
        for e in entries {
            let comp = if e.deflate {
                miniz_oxide::deflate::compress_to_vec(&e.data, 6)
            } else {
                e.data.clone()
            };
            let method = e.method.unwrap_or(if e.deflate { 8 } else { 0 });
            let crc = crc32fast::hash(&e.data);
            let usize = e.declared.unwrap_or(e.data.len() as u32);
            let off = out.len() as u32;
            let n = e.name.as_bytes();
            out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
            out.extend_from_slice(&20u16.to_le_bytes());
            out.extend_from_slice(&e.flags.to_le_bytes());
            out.extend_from_slice(&method.to_le_bytes());
            out.extend_from_slice(&[0; 4]);
            out.extend_from_slice(&crc.to_le_bytes());
            out.extend_from_slice(&(comp.len() as u32).to_le_bytes());
            out.extend_from_slice(&(e.data.len() as u32).to_le_bytes());
            out.extend_from_slice(&(n.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(n);
            out.extend_from_slice(&comp);
            cen.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
            cen.extend_from_slice(&20u16.to_le_bytes());
            cen.extend_from_slice(&20u16.to_le_bytes());
            cen.extend_from_slice(&e.flags.to_le_bytes());
            cen.extend_from_slice(&method.to_le_bytes());
            cen.extend_from_slice(&[0; 4]);
            cen.extend_from_slice(&crc.to_le_bytes());
            cen.extend_from_slice(&(comp.len() as u32).to_le_bytes());
            cen.extend_from_slice(&usize.to_le_bytes());
            cen.extend_from_slice(&(n.len() as u16).to_le_bytes());
            cen.extend_from_slice(&[0; 12]);
            cen.extend_from_slice(&off.to_le_bytes());
            cen.extend_from_slice(n);
        }
        let cd_off = out.len() as u32;
        out.extend_from_slice(&cen);
        out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
        out.extend_from_slice(&[0; 4]);
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&(cen.len() as u32).to_le_bytes());
        out.extend_from_slice(&cd_off.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }
}

#[cfg(test)]
mod tests {
    use super::testzip::{build, entry};
    use super::*;

    const ID: &str = "org.example.search";

    fn manifest() -> Vec<u8> {
        format!(r#"{{"id":"{ID}","version":"1.2.0","name":"Search"}}"#).into_bytes()
    }
    fn good() -> Vec<u8> {
        build(&[
            entry("plugin.json", &manifest()),
            entry("main.js", b"export default {}"),
            entry("assets/", b""),
            entry("assets/icon.svg", b"<svg/>"),
        ])
    }

    #[test]
    fn ids() {
        for ok in [ID, "a.b", "com.x-y.z-1", "a1.b2"] {
            assert!(id_ok(ok), "{ok}");
        }
        for no in [
            "",
            "plugin",
            "Org.example",
            "org..x",
            ".org.x",
            "org.x.",
            "org.x_y",
            "-org.x",
            "org/x",
            "org.x\\y",
            "..",
            "org.ex ample",
            &format!("a.{}", "b".repeat(63)),
        ] {
            assert!(!id_ok(no), "{no}");
        }
    }

    #[test]
    fn ids_never_start_with_a_dos_device_name() {
        for no in [
            "con.x",
            "prn.example",
            "aux.a",
            "nul.b",
            "com1.x",
            "com0.x",
            "lpt9.y",
            "lpt0.z",
            "conin$.x",
        ] {
            assert!(!id_ok(no), "{no}");
        }
        for ok in ["com.example", "console.x", "com10.x", "lpt.x", "nulls.x"] {
            assert!(id_ok(ok), "{ok}");
        }
    }

    #[test]
    fn entry_names_refuse_controls_and_colons() {
        for no in [
            "a\u{1}b",
            "a\tb",
            "x\u{7f}",
            "a:b",
            "file.txt:stream",
            "dir/x:y",
        ] {
            assert!(!entry_name_ok(no), "{no:?}");
        }
    }

    #[test]
    fn names_differing_only_in_case_or_slash_are_duplicates() {
        let z = build(&[
            entry("plugin.json", &manifest()),
            entry("Main.js", b"1"),
            entry("main.JS", b"2"),
        ]);
        assert!(err(ID, &z).starts_with("duplicate entry"));
        let z = build(&[
            entry("plugin.json", &manifest()),
            entry("lib", b"1"),
            entry("lib/", b""),
        ]);
        assert!(err(ID, &z).starts_with("duplicate entry"));
    }

    #[test]
    fn a_name_cannot_be_both_file_and_folder() {
        let z = build(&[
            entry("plugin.json", &manifest()),
            entry("lib", b"1"),
            entry("lib/x.js", b"2"),
        ]);
        assert_eq!(err(ID, &z), "entry \"lib\" is both a file and a folder");
        let z = build(&[
            entry("plugin.json", &manifest()),
            entry("a/b/c.js", b"2"),
            entry("A/B", b"1"),
        ]);
        assert!(
            err(ID, &z).contains("both a file and a folder"),
            "case-insensitive"
        );
        let z = build(&[
            entry("plugin.json", &manifest()),
            entry("lib/", b""),
            entry("lib/x.js", b"2"),
        ]);
        assert!(
            validate(ID, &z).is_ok(),
            "a folder entry and its contents are fine"
        );
    }

    /// Offset of the n-th (0-based) central directory record.
    fn central_at(z: &[u8], n: usize) -> usize {
        (0..z.len() - 4)
            .filter(|&i| u32_at(z, i) == Some(CEN_SIG))
            .nth(n)
            .unwrap()
    }

    #[test]
    fn every_local_header_must_match_the_central_directory() {
        let fresh = || {
            build(&[
                entry("plugin.json", &manifest()),
                entry("main.js", b"export default 1"),
            ])
        };
        let second = |z: &[u8]| u32_at(z, central_at(z, 1) + 42).unwrap() as usize;
        let mut z = fresh();
        let l = second(&z);
        z[l + 30] = b'M'; // local name of main.js
        assert!(err(ID, &z).contains("\"main.js\": local header disagrees"));
        let mut z = fresh();
        let l = second(&z);
        z[l + 8] = 0; // local method stored, central deflate
        assert!(err(ID, &z).contains("local header disagrees"));
        let mut z = fresh();
        let l = second(&z);
        z[l + 6] = 0x08; // local flags differ (data descriptor bit)
        assert!(err(ID, &z).contains("local header disagrees"));
        let mut z = fresh();
        let l = second(&z);
        z[l..l + 4].copy_from_slice(b"XXXX");
        assert!(err(ID, &z).contains("no local header"));
    }

    #[test]
    fn data_ranges_must_be_ordered_disjoint_and_inside() {
        // Two central entries sharing one local record.
        let mut z = build(&[entry("plugin.json", &manifest()), entry("main.js", b"x")]);
        let c = central_at(&z, 1);
        z[c + 42..c + 46].copy_from_slice(&0u32.to_le_bytes());
        assert!(err(ID, &z).contains("overlaps another entry"));
        // Central order differs from the order of the data.
        let mut z = build(&[entry("plugin.json", &manifest()), entry("main.js", b"x")]);
        let (c0, c1) = (central_at(&z, 0), central_at(&z, 1));
        let l1 = z[c1 + 42..c1 + 46].to_vec();
        z.copy_within(c0 + 42..c0 + 46, c1 + 42);
        z[c0 + 42..c0 + 46].copy_from_slice(&l1);
        assert!(validate(ID, &z).is_err());
        // Compressed size that runs into the central directory.
        let mut z = build(&[entry("plugin.json", &manifest()), entry("main.js", b"x")]);
        let c = central_at(&z, 1);
        z[c + 20..c + 24].copy_from_slice(&1000u32.to_le_bytes());
        assert!(err(ID, &z).contains("data outside the zip"));
    }

    #[test]
    fn entry_names() {
        for ok in ["plugin.json", "a/b/c.js", "dir/", "x.y.z"] {
            assert!(entry_name_ok(ok), "{ok}");
        }
        for no in [
            "",
            "/etc/passwd",
            "../x",
            "a/../../x",
            "a\\b",
            "a\0b",
            "C:/x",
            "c:x",
            "a..b",
        ] {
            assert!(!entry_name_ok(no), "{no:?}");
        }
    }

    #[test]
    fn valid_package() {
        assert_eq!(validate(ID, &good()), Ok("1.2.0".into()));
        let mut stored = entry("plugin.json", &manifest());
        stored.deflate = false;
        assert_eq!(validate(ID, &build(&[stored])), Ok("1.2.0".into()));
    }

    fn err(id: &str, z: &[u8]) -> String {
        validate(id, z).unwrap_err()
    }

    #[test]
    fn invalid_packages_name_the_rule() {
        assert!(err("Bad", &good()).starts_with("bad plugin id"));
        assert!(err(ID, b"PK nope").starts_with("not a zip"));
        assert!(err(ID, &[0u8; 10]).starts_with("not a zip"));
        assert_eq!(
            err(ID, &build(&[entry("main.js", b"x")])),
            "no plugin.json at the root"
        );
        assert_eq!(
            err(ID, &build(&[entry("sub/plugin.json", &manifest())])),
            "no plugin.json at the root"
        );
        assert!(err(
            ID,
            &build(&[entry("plugin.json", &manifest()), entry("../evil", b"x")])
        )
        .starts_with("unsafe entry name"));
        assert!(err(
            ID,
            &build(&[entry("plugin.json", &manifest()), entry("/abs", b"x")])
        )
        .starts_with("unsafe entry name"));
        assert!(err(
            ID,
            &build(&[entry("plugin.json", &manifest()), entry("C:/win", b"x")])
        )
        .starts_with("unsafe entry name"));
        assert!(err(
            ID,
            &build(&[entry("plugin.json", &manifest()), entry("a\\b", b"x")])
        )
        .starts_with("unsafe entry name"));
        assert!(err(
            ID,
            &build(&[entry("plugin.json", &manifest()), entry("a\0b", b"x")])
        )
        .starts_with("unsafe entry name"));
        assert!(err(
            ID,
            &build(&[
                entry("plugin.json", &manifest()),
                entry("x", b"1"),
                entry("x", b"2")
            ])
        )
        .starts_with("duplicate entry"));
        let mut enc = entry("plugin.json", &manifest());
        enc.flags = 1;
        assert!(err(ID, &build(&[enc])).contains("encrypted"));
        let mut bz = entry("plugin.json", &manifest());
        bz.method = Some(12);
        assert!(err(ID, &build(&[bz])).contains("only stored or deflate"));
        let many: Vec<_> = std::iter::once(entry("plugin.json", &manifest()))
            .chain((0..MAX_ENTRIES).map(|i| entry(&format!("f{i}"), b"")))
            .collect();
        assert!(err(ID, &build(&many)).starts_with("more than 200 entries"));
        let other = build(&[entry(
            "plugin.json",
            br#"{"id":"org.other.x","version":"1"}"#,
        )]);
        assert_eq!(err(ID, &other), "plugin.json id does not match the URL");
        let nover = build(&[entry(
            "plugin.json",
            format!(r#"{{"id":"{ID}","version":3}}"#).as_bytes(),
        )]);
        assert!(err(ID, &nover).starts_with("plugin.json version"));
        assert_eq!(
            err(ID, &build(&[entry("plugin.json", b"[1]")])),
            "plugin.json is not a JSON object"
        );
        assert_eq!(
            err(ID, &build(&[entry("plugin.json", b"{nope")])),
            "plugin.json is not JSON"
        );
        let mut big = vec![b' '; MAX_MANIFEST + 1];
        big[..manifest().len()].copy_from_slice(&manifest());
        assert_eq!(
            err(ID, &build(&[entry("plugin.json", &big)])),
            "plugin.json larger than 64 KiB"
        );
        assert_eq!(
            err(ID, &vec![0u8; MAX_ZIP + 1]),
            "package larger than 2 MiB"
        );
    }

    #[test]
    fn trailing_bytes_and_truncation_are_refused() {
        let mut z = good();
        z.extend_from_slice(b"junk");
        assert!(err(ID, &z).starts_with("not a zip"));
        let z = good();
        assert!(validate(ID, &z[..z.len() - 1]).is_err());
        assert!(validate(ID, &z[1..]).is_err());
    }

    #[test]
    fn zip_bomb_by_declared_size_is_refused_without_inflating() {
        let mut bomb = entry("payload.bin", &[0u8; 1000]);
        bomb.declared = Some(9 * 1024 * 1024);
        let z = build(&[entry("plugin.json", &manifest()), bomb]);
        assert_eq!(err(ID, &z), "more than 8 MiB uncompressed");
        let parts: Vec<_> = std::iter::once(entry("plugin.json", &manifest()))
            .chain((0..3).map(|i| {
                let mut e = entry(&format!("p{i}"), b"x");
                e.declared = Some(3 * 1024 * 1024);
                e
            }))
            .collect();
        assert_eq!(
            err(ID, &build(&parts)),
            "more than 8 MiB uncompressed",
            "the sum counts"
        );
    }

    #[test]
    fn lying_central_directory_about_plugin_json() {
        // Declares 100 bytes but inflates to 1 MiB: the inflate stops at 64 KiB.
        let mut real = manifest();
        real.resize(1024 * 1024, b' ');
        let mut liar = entry("plugin.json", &real);
        liar.declared = Some(100);
        assert_eq!(
            err(ID, &build(&[liar])),
            "plugin.json: inflates past 64 KiB or is corrupt"
        );
        // Declares fewer bytes than it holds, within the limit: size check.
        let mut liar = entry("plugin.json", &manifest());
        liar.declared = Some(5);
        assert!(err(ID, &build(&[liar])).contains("size or CRC"));
        // Local header names another file than the central directory.
        let mut z = build(&[entry("plugin.json", &manifest())]);
        z[30] = b'P';
        assert!(err(ID, &z).contains("local header disagrees"));
        // Flipped data byte: CRC.
        let mut s = entry("plugin.json", &manifest());
        s.deflate = false;
        let mut z = build(&[s]);
        z[30 + "plugin.json".len() + 10] ^= 0x20;
        assert!(validate(ID, &z).is_err());
    }

    fn tmpdir(tag: &str) -> PathBuf {
        let d =
            std::env::temp_dir().join(format!("mote-plugins-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn store_put_list_get_delete_and_reopen() {
        let d = tmpdir("store");
        let p = Plugins::open(&d).unwrap();
        let z = good();
        let r = p.put(ID, &z, 1234).unwrap();
        assert_eq!(r["version"], "1.2.0");
        assert_eq!(r["bytes"], z.len() as u64);
        assert_eq!(r["sha256"].as_str().unwrap().len(), 64);
        assert!(d.join("plugins").join(format!("{ID}.zip")).is_file());
        assert!(!d.join("plugins").join(format!("{ID}.zip.tmp")).exists());
        assert_eq!(p.list()["plugins"][0]["id"], ID);
        assert_eq!(p.list()["plugins"][0]["updated"], 1234);
        assert_eq!(p.get(ID), Some(z.clone()));
        assert_eq!(p.get("org.example.none"), None);
        assert_eq!(p.get("../../x"), None);
        assert!(matches!(p.put(ID, b"nope", 1), Err(PutErr::Bad(_))));
        assert_eq!(
            p.get(ID),
            Some(z.clone()),
            "a refused upload leaves the stored one"
        );
        // A file someone dropped in by hand that fails validation is not listed.
        std::fs::write(d.join("plugins").join("org.bad.one.zip"), b"junk").unwrap();
        let p2 = Plugins::open(&d).unwrap();
        assert_eq!(p2.count(), 1);
        assert_eq!(p2.list()["plugins"][0]["sha256"], r["sha256"]);
        p2.delete(ID).unwrap();
        p2.delete(ID).unwrap();
        assert_eq!(p2.count(), 0);
        assert!(!d.join("plugins").join(format!("{ID}.zip")).exists());
        assert!(
            d.join("plugins").join("org.bad.one.zip").exists(),
            "never deletes what it did not store"
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn store_never_deletes_or_reads_what_it_did_not_validate() {
        let d = tmpdir("foreign");
        let p = Plugins::open(&d).unwrap();
        let foreign = d.join("plugins").join("org.hand.made.zip");
        std::fs::write(&foreign, b"not a zip").unwrap();
        p.delete("org.hand.made").unwrap();
        assert!(foreign.exists(), "not in the index: left alone");
        assert_eq!(p.get("org.hand.made"), None);
        // A folder or an oversize file under a package name is skipped at startup.
        std::fs::create_dir_all(d.join("plugins").join("org.a.dir.zip")).unwrap();
        std::fs::write(
            d.join("plugins").join("org.big.one.zip"),
            vec![0u8; MAX_ZIP + 1],
        )
        .unwrap();
        assert_eq!(Plugins::open(&d).unwrap().count(), 0);
        assert_eq!(read_bounded(&d.join("plugins").join("org.a.dir.zip")), None);
        assert_eq!(
            read_bounded(&d.join("plugins").join("org.big.one.zip")),
            None
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_stale_temp_file_does_not_block_or_leak_into_a_put() {
        let d = tmpdir("stale");
        let p = Plugins::open(&d).unwrap();
        let tmp = d.join("plugins").join(format!("{ID}.zip.tmp"));
        std::fs::write(&tmp, b"left over from a crash, longer than the new package will be ................................................................................................................................................................................................................................................................................................................................................................").unwrap();
        p.put(ID, &good(), 1).unwrap();
        assert!(!tmp.exists());
        assert_eq!(p.get(ID), Some(good()), "nothing of the stale file remains");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn store_is_bounded() {
        let d = tmpdir("full");
        let p = Plugins::open(&d).unwrap();
        for i in 0..MAX_PACKAGES {
            let id = format!("org.p{i}.x");
            let z = build(&[entry(
                "plugin.json",
                format!(r#"{{"id":"{id}","version":"1"}}"#).as_bytes(),
            )]);
            p.put(&id, &z, 0).unwrap();
        }
        let z = build(&[entry(
            "plugin.json",
            br#"{"id":"org.one.more","version":"1"}"#,
        )]);
        assert_eq!(p.put("org.one.more", &z, 0), Err(PutErr::Full));
        let z = build(&[entry("plugin.json", br#"{"id":"org.p0.x","version":"2"}"#)]);
        assert!(
            p.put("org.p0.x", &z, 0).is_ok(),
            "replacing one is fine when full"
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn sha256_known_value() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
