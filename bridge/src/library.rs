//! The page's library, mirrored in the bridge's data directory so every browser that pairs
//! with this bridge converges on one library. This module does not interpret the documents
//! (`store/watched.rs` looks into one for `w` and `pos`, never to believe it alone):
//! it reads only `h` (id), `u` (last change, ms since the epoch) and `x` (tombstone), and
//! keeps every item's JSON text as the page sent it (whitespace outside strings removed).
//! Merge rule: last writer wins per item, by `u`; ties keep the stored copy.
//! Attachment documents (`<hash>.<name>`, heavy data such as thumbnails) follow the same
//! rule and also die with their torrent's main document.

use serde::{Deserialize, Serialize};
use serde_json::{value::RawValue, Value};
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};

pub const LIBRARY_VERSION: u32 = 1;
/// Largest request body for `POST /library`; larger is 413.
pub const MAX_BODY: usize = 16 * 1024 * 1024;
/// Largest single item, as stored (compact JSON text).
pub const MAX_ITEM: usize = 256 * 1024;
/// Most items (tombstones and attachments included) the library holds.
pub const MAX_ITEMS: usize = 50_000;
/// Most bytes of item text the library holds, so memory and the file stay bounded.
pub const MAX_TOTAL: usize = 256 * 1024 * 1024;
/// Tombstones older than this are dropped on save.
pub const TOMBSTONE_TTL_MS: u64 = 180 * 24 * 3600 * 1000;

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// One stored document.
#[derive(Clone, Debug)]
pub struct Item {
    pub doc: Box<RawValue>,
    pub u: u64,
    pub tomb: bool,
    /// `rev` of the merge that last changed this item.
    pub rev: u64,
}

#[derive(Clone, Debug, Default)]
pub struct Lib {
    /// Bumped by one on every merge that changed anything; never decreases for one file.
    pub rev: u64,
    pub items: BTreeMap<String, Item>,
    /// Sum of the stored documents' lengths.
    pub bytes: usize,
}

/// What `/state` reports.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Counts {
    pub rev: u64,
    /// Live main documents (info-hash and singleton ids).
    pub items: usize,
    /// Live attachment documents.
    pub attachments: usize,
    /// Tombstones of either kind.
    pub tombstones: usize,
}

impl Lib {
    pub fn counts(&self) -> Counts {
        let mut c = Counts {
            rev: self.rev,
            ..Default::default()
        };
        for (k, i) in &self.items {
            if i.tomb {
                c.tombstones += 1;
            } else if att_parent(k).is_some() {
                c.attachments += 1;
            } else {
                c.items += 1;
            }
        }
        c
    }
}

/// An item refused on its own; the rest of the batch still applies.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Reject {
    /// The item's `h` when it is a string, else `null`.
    pub h: Option<String>,
    pub why: String,
}

/// Ids: an info-hash (40 lowercase hex), a singleton (`_` + 1-16 a-z, e.g. `_cols`), or an
/// attachment of a torrent (`<info-hash>.` + 1-8 a-z, e.g. `<hash>.th`).
pub fn id_ok(h: &str) -> bool {
    if let Some(rest) = h.strip_prefix('_') {
        return (1..=16).contains(&rest.len()) && rest.bytes().all(|b| b.is_ascii_lowercase());
    }
    crate::cache::is_hex_hash(h) || att_parent(h).is_some()
}

/// The info-hash an attachment id belongs to (`None` for other ids).
pub fn att_parent(h: &str) -> Option<&str> {
    let (main, name) = h.split_once('.')?;
    (crate::cache::is_hex_hash(main)
        && (1..=8).contains(&name.len())
        && name.bytes().all(|b| b.is_ascii_lowercase()))
    .then_some(main)
}

/// JavaScript truthiness, for `x`.
fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// Drop whitespace outside strings. Input must already be valid JSON.
pub fn compact(json: &str) -> String {
    let mut out = String::with_capacity(json.len());
    let (mut in_str, mut esc) = (false, false);
    for c in json.chars() {
        if in_str {
            out.push(c);
            if esc {
                esc = false;
            } else if c == '\\' {
                esc = true;
            } else if c == '"' {
                in_str = false;
            }
        } else if !matches!(c, ' ' | '\t' | '\n' | '\r') {
            if c == '"' {
                in_str = true;
            }
            out.push(c);
        }
    }
    out
}

#[derive(Deserialize)]
struct Probe {
    h: Option<Value>,
    u: Option<Value>,
    x: Option<Value>,
}

/// A valid incoming or stored item.
#[derive(Debug)]
pub struct Parsed {
    pub h: String,
    pub u: u64,
    pub tomb: bool,
    pub doc: Box<RawValue>,
    /// `u` was in the future and was rewritten to `now`.
    pub clamped: bool,
}

/// The tombstone the bridge writes itself (attachments of a deleted torrent).
fn tombstone(h: &str, u: u64) -> Parsed {
    let doc = RawValue::from_string(format!(r#"{{"h":"{h}","u":{u},"x":1}}"#))
        .expect("ids are plain ASCII");
    Parsed {
        h: h.to_string(),
        u,
        tomb: true,
        doc,
        clamped: false,
    }
}

/// Validate one item's (compact) JSON text. `u` past `now` is clamped to `now` (in the
/// document too), so a wrong clock cannot win forever.
pub fn parse_item(text: &str, now: u64) -> Result<Parsed, Reject> {
    let rej = |h: Option<String>, why: &str| Reject {
        h,
        why: why.to_string(),
    };
    if !text.starts_with('{') {
        return Err(rej(None, "not an object"));
    }
    let p: Probe = serde_json::from_str(text).map_err(|_| rej(None, "not an object"))?;
    let h = match p.h {
        Some(Value::String(s)) => s,
        _ => return Err(rej(None, "h must be a string")),
    };
    if !id_ok(&h) {
        return Err(rej(Some(h), "bad id"));
    }
    let Some(u) = p.u.as_ref().and_then(Value::as_u64) else {
        return Err(rej(Some(h), "u must be a non-negative integer (ms)"));
    };
    let tomb = p.x.as_ref().is_some_and(truthy);
    let (text, u, clamped) = if u > now {
        let mut v: Value = serde_json::from_str(text).map_err(|_| rej(None, "not an object"))?;
        v["u"] = Value::from(now);
        (v.to_string(), now, true)
    } else {
        (text.to_string(), u, false)
    };
    if text.len() > MAX_ITEM {
        return Err(rej(Some(h), "item larger than 256 KiB"));
    }
    let doc = RawValue::from_string(text).map_err(|_| rej(Some(h.clone()), "not JSON"))?;
    Ok(Parsed {
        h,
        u,
        tomb,
        doc,
        clamped,
    })
}

/// Same content? Equal text is the common case; otherwise compare parsed values.
fn same_doc(a: &str, b: &str) -> bool {
    a == b
        || matches!(
            (serde_json::from_str::<Value>(a), serde_json::from_str::<Value>(b)),
            (Ok(x), Ok(y)) if x == y
        )
}

#[derive(Debug, Default)]
pub struct Outcome {
    /// Incoming items that created or replaced a stored item.
    pub accepted: usize,
    pub rejected: Vec<Reject>,
    /// Ids whose stored document the page should adopt.
    pub echo: BTreeSet<String>,
    pub changed: bool,
}

/// Store `p` with `rev`, keeping `bytes` right.
fn put(lib: &mut Lib, p: Parsed, rev: u64) {
    let len = p.doc.get().len();
    let item = Item {
        doc: p.doc,
        u: p.u,
        tomb: p.tomb,
        rev,
    };
    if let Some(old) = lib.items.insert(p.h, item) {
        lib.bytes -= old.doc.get().len();
    }
    lib.bytes += len;
}

/// A torrent's main document became a tombstone at `u`: tombstone its live attachments too
/// (at `max(u, their u)`, so no stale copy of them can come back by `u`).
fn cascade(lib: &mut Lib, main: &str, u: u64, rev: u64) -> bool {
    let prefix = format!("{main}.");
    let live: Vec<(String, u64)> = lib
        .items
        .range(prefix.clone()..)
        .take_while(|(k, _)| k.starts_with(&prefix))
        .filter(|(_, i)| !i.tomb)
        .map(|(k, i)| (k.clone(), i.u))
        .collect();
    for (k, au) in &live {
        put(lib, tombstone(k, u.max(*au)), rev);
    }
    !live.is_empty()
}

/// The whole merge. Deterministic, no I/O: `lib` in, `lib` out plus what changed.
/// `full`: the page sent everything it has, so it also gets every stored main document it
/// lacks (never attachments: those are fetched one at a time).
pub fn merge(lib: &mut Lib, items: &[&RawValue], full: bool, now: u64) -> Outcome {
    let next = lib.rev + 1;
    let mut out = Outcome::default();
    let mut seen: HashSet<String> = HashSet::new();
    for raw in items {
        let mut p = match parse_item(&compact(raw.get()), now) {
            Ok(p) => p,
            Err(r) => {
                // The page holds its own copy of a refused id: do not overwrite it with ours.
                if let Some(h) = r.h.as_ref().filter(|h| id_ok(h)) {
                    seen.insert(h.clone());
                }
                out.rejected.push(r);
                continue;
            }
        };
        seen.insert(p.h.clone());
        // A live attachment no newer than its torrent's tombstone is dead too.
        let mut dominated = false;
        if !p.tomb {
            let dead = att_parent(&p.h)
                .and_then(|m| lib.items.get(m))
                .filter(|m| m.tomb && m.u >= p.u)
                .map(|m| m.u);
            if let Some(mu) = dead {
                p = tombstone(&p.h, mu);
                dominated = true;
            }
        }
        let stored = lib.items.get(&p.h);
        match stored {
            Some(s) if p.u < s.u => {
                out.echo.insert(p.h);
            }
            Some(s) if p.u == s.u => {
                if dominated || !same_doc(s.doc.get(), p.doc.get()) {
                    out.echo.insert(p.h);
                }
            }
            _ => {
                let old = stored.map_or(0, |s| s.doc.get().len());
                if stored.is_none() && lib.items.len() >= MAX_ITEMS {
                    out.rejected.push(Reject {
                        h: Some(p.h),
                        why: format!("library full ({MAX_ITEMS} items)"),
                    });
                    continue;
                }
                if lib.bytes - old + p.doc.get().len() > MAX_TOTAL {
                    out.rejected.push(Reject {
                        h: Some(p.h),
                        why: "library full (256 MiB)".into(),
                    });
                    continue;
                }
                if p.clamped || dominated {
                    out.echo.insert(p.h.clone());
                } else {
                    out.echo.remove(&p.h);
                }
                let main_tomb = (p.tomb && crate::cache::is_hex_hash(&p.h)).then(|| p.h.clone());
                let u = p.u;
                put(lib, p, next);
                if let Some(m) = main_tomb {
                    cascade(lib, &m, u, next);
                }
                out.accepted += 1;
                out.changed = true;
            }
        }
    }
    if full {
        for k in lib.items.keys() {
            if !seen.contains(k) && att_parent(k).is_none() {
                out.echo.insert(k.clone());
            }
        }
    }
    if out.changed {
        lib.rev = next;
    }
    out
}

/// Drop tombstones older than `TOMBSTONE_TTL_MS`. Does not bump `rev`. Returns how many.
pub fn prune(lib: &mut Lib, now: u64) -> usize {
    let cutoff = now.saturating_sub(TOMBSTONE_TTL_MS);
    let old: Vec<String> = lib
        .items
        .iter()
        .filter(|(_, i)| i.tomb && i.u < cutoff)
        .map(|(k, _)| k.clone())
        .collect();
    for k in &old {
        if let Some(i) = lib.items.remove(k) {
            lib.bytes -= i.doc.get().len();
        }
    }
    old.len()
}

/// The documents a page works with itself: every one but the attachments.
pub fn main_doc(id: &str) -> bool {
    att_parent(id).is_none()
}

/// The bridge's own write (`instep.rs`), past whatever is stored: `doc` under `id`, its `u` set here. `None`: too large,
/// or the library is full, and nothing changed. -> the `rev` it has now
pub fn write(
    lib: &mut Lib,
    id: &str,
    mut doc: serde_json::Map<String, Value>,
    now: u64,
) -> Option<u64> {
    let old = lib.items.get(id);
    let u = old.map_or(now, |o| now.max(o.u.saturating_add(1)));
    doc.insert("h".into(), id.into());
    doc.insert("u".into(), u.into());
    let text = Value::Object(doc).to_string();
    let had = old.map_or(0, |o| o.doc.get().len());
    if !id_ok(id)
        || text.len() > MAX_ITEM
        || (old.is_none() && lib.items.len() >= MAX_ITEMS)
        || lib.bytes - had + text.len() > MAX_TOTAL
    {
        return None;
    }
    let p = Parsed {
        h: id.to_string(),
        u,
        tomb: false,
        doc: RawValue::from_string(text).ok()?,
        clamped: false,
    };
    lib.rev += 1;
    let rev = lib.rev;
    put(lib, p, rev);
    Some(rev)
}

/// The same for a removal: a tombstone, with those of its attachments. Only of a document that is there.
pub fn bury(lib: &mut Lib, id: &str, now: u64) -> Option<u64> {
    let u = now.max(lib.items.get(id)?.u.saturating_add(1));
    lib.rev += 1;
    let rev = lib.rev;
    put(lib, tombstone(id, u), rev);
    cascade(lib, id, u, rev);
    Some(rev)
}

#[derive(Deserialize)]
struct Push<'a> {
    full: bool,
    #[serde(borrow)]
    items: Vec<&'a RawValue>,
}

#[derive(Serialize)]
struct PushReply<'a> {
    rev: u64,
    accepted: usize,
    rejected: &'a [Reject],
    items: Vec<&'a RawValue>,
}

#[derive(Serialize)]
struct Changes<'a> {
    rev: u64,
    items: Vec<&'a RawValue>,
}

pub const PUSH_SHAPE: &str =
    r#"body must be {"full": true|false, "items": [ {"h": …, "u": …}, … ]}"#;

/// `POST /library`: body bytes in, response JSON out. `Err` is a 400 message.
pub fn push(lib: &mut Lib, body: &[u8], now: u64) -> Result<(Outcome, Vec<u8>), String> {
    let req: Push = serde_json::from_slice(body).map_err(|_| PUSH_SHAPE.to_string())?;
    let out = merge(lib, &req.items, req.full, now);
    let reply = PushReply {
        rev: lib.rev,
        accepted: out.accepted,
        rejected: &out.rejected,
        items: out
            .echo
            .iter()
            .filter_map(|h| lib.items.get(h).map(|i| i.doc.as_ref()))
            .collect(),
    };
    let bytes = serde_json::to_vec(&reply).map_err(|e| e.to_string())?;
    Ok((out, bytes))
}

/// `GET /library?since=n&att=0|1`: every item changed after `since` (0: everything);
/// attachments only when `att`.
pub fn changes(lib: &Lib, since: u64, att: bool) -> Vec<u8> {
    let c = Changes {
        rev: lib.rev,
        items: lib
            .items
            .iter()
            .filter(|(k, i)| i.rev > since && (att || att_parent(k).is_none()))
            .map(|(_, i)| i.doc.as_ref())
            .collect(),
    };
    serde_json::to_vec(&c).unwrap_or_default()
}

/// `GET /library/{id}`: the stored document (tombstones too).
pub fn one(lib: &Lib, id: &str) -> Option<String> {
    lib.items.get(id).map(|i| i.doc.get().to_string())
}

/// Query of `GET /library`: (since, attachments included).
pub fn parse_query(since: Option<&str>, att: Option<&str>) -> Result<(u64, bool), &'static str> {
    let since = match since {
        None | Some("") => 0,
        Some(s) => s.parse().map_err(|_| "since must be a rev number")?,
    };
    let att = match att {
        None | Some("1") => true,
        Some("0") => false,
        Some(_) => return Err("att must be 0 or 1"),
    };
    Ok((since, att))
}

#[derive(Serialize, Deserialize)]
struct FileItem<D> {
    /// rev at which the item last changed
    r: u64,
    d: D,
}

#[derive(Serialize, Deserialize)]
struct FileShape<D> {
    v: u32,
    rev: u64,
    items: Vec<FileItem<D>>,
}

pub fn to_file(lib: &Lib) -> Vec<u8> {
    let f = FileShape {
        v: LIBRARY_VERSION,
        rev: lib.rev,
        items: lib
            .items
            .values()
            .map(|i| FileItem {
                r: i.rev,
                d: i.doc.as_ref(),
            })
            .collect(),
    };
    serde_json::to_vec(&f).unwrap_or_default()
}

#[derive(Debug)]
pub enum Loaded {
    Fresh(Lib),
    Ok(Lib),
    /// Unreadable or from a newer bridge: start empty, set the file aside.
    Unusable(String),
}

/// Parse `library.json` (`None` = no file). Stored items are never clamped here.
pub fn parse_file(bytes: Option<&[u8]>) -> Loaded {
    let Some(b) = bytes else {
        return Loaded::Fresh(Lib::default());
    };
    let v: Value = match serde_json::from_slice(b) {
        Ok(v) => v,
        Err(e) => return Loaded::Unusable(format!("unreadable: {e}")),
    };
    match v.get("v").and_then(Value::as_u64) {
        Some(n) if n == LIBRARY_VERSION as u64 => {}
        Some(n) => {
            return Loaded::Unusable(format!("version {n}, this bridge reads {LIBRARY_VERSION}"))
        }
        None => return Loaded::Unusable("no version".into()),
    }
    let f: FileShape<Box<RawValue>> = match serde_json::from_slice(b) {
        Ok(f) => f,
        Err(e) => return Loaded::Unusable(format!("bad shape: {e}")),
    };
    let mut lib = Lib {
        rev: f.rev,
        ..Default::default()
    };
    for it in f.items {
        let p = match parse_item(it.d.get(), u64::MAX) {
            Ok(p) => p,
            Err(r) => return Loaded::Unusable(format!("bad item: {}", r.why)),
        };
        if it.r > f.rev {
            return Loaded::Unusable("item newer than the library".into());
        }
        if lib.items.contains_key(&p.h) {
            return Loaded::Unusable("duplicate id".into());
        }
        put(&mut lib, p, it.r);
    }
    Loaded::Ok(lib)
}

/// Temp file in the same directory, flushed, then renamed over the old one.
fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let tmp = path.with_extension("json.tmp");
    let mut f = std::fs::File::create(&tmp)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    drop(f);
    std::fs::rename(&tmp, path)
}

/// The library at run time: `<data>/library.json`, loaded once, saved when changed.
pub struct Library {
    path: PathBuf,
    lib: Mutex<Lib>,
    dirty: AtomicBool,
    /// One writer at a time (housekeeping and the exit path can both save).
    saving: Mutex<()>,
}

impl Library {
    /// `Err` only when an unusable file could not be set aside: then the library stays off
    /// rather than overwrite it.
    pub fn open(data: &Path, now_secs: u64) -> Result<Library, String> {
        let path = data.join("library.json");
        let bytes = match std::fs::read(&path) {
            Ok(b) => Some(b),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(format!("library.json: {e}")),
        };
        let mut lib = match parse_file(bytes.as_deref()) {
            Loaded::Fresh(l) | Loaded::Ok(l) => l,
            Loaded::Unusable(why) => {
                let aside = path.with_extension(format!("json.unusable-{now_secs}"));
                std::fs::rename(&path, &aside).map_err(|e| {
                    format!("library {why}; could not move it aside ({e}), library sync is off")
                })?;
                elogln!(
                    "library: {why}; moved to library.json.unusable-{now_secs}; starting with an empty library"
                );
                Lib::default()
            }
        };
        let pruned = prune(&mut lib, now_ms());
        Ok(Library {
            path,
            lib: Mutex::new(lib),
            dirty: AtomicBool::new(pruned > 0),
            saving: Mutex::new(()),
        })
    }

    pub fn push(&self, body: &[u8]) -> Result<Vec<u8>, String> {
        self.with(|lib| push(lib, body, now_ms()).map(|(_, b)| b))
    }

    /// The whole library in one hand, for a change that must not have another between its reading and its writing.
    pub fn with<R>(&self, f: impl FnOnce(&mut Lib) -> R) -> R {
        let mut lib = self.lib.lock().unwrap();
        let before = lib.rev;
        let out = f(&mut lib);
        if lib.rev != before {
            self.dirty.store(true, Ordering::Relaxed);
        }
        out
    }

    pub fn changes(&self, since: u64, att: bool) -> Vec<u8> {
        changes(&self.lib.lock().unwrap(), since, att)
    }

    pub fn one(&self, id: &str) -> Option<String> {
        one(&self.lib.lock().unwrap(), id)
    }

    /// Is it something from a network beside BitTorrent (`nw`)? No tracker may hear of its id, whatever this build can fetch.
    pub fn net_item(&self, id: &str) -> bool {
        let doc = self.one(id);
        let doc = doc.and_then(|d| serde_json::from_str::<serde_json::Value>(&d).ok());
        doc.is_some_and(|d| d["nw"].is_object())
    }

    pub fn rev(&self) -> u64 {
        self.lib.lock().unwrap().rev
    }

    pub fn counts(&self) -> Counts {
        self.lib.lock().unwrap().counts()
    }

    /// Size of `library.json` on disk (0 before the first save).
    pub fn file_bytes(&self) -> u64 {
        std::fs::metadata(&self.path).map_or(0, |m| m.len())
    }

    /// Write the file if anything changed since the last save (pruning old tombstones first). -> is all of it on the disk?
    pub fn save(&self) -> bool {
        let _w = self.saving.lock().unwrap();
        if !self.dirty.swap(false, Ordering::Relaxed) {
            return true;
        }
        let bytes = {
            let mut lib = self.lib.lock().unwrap();
            prune(&mut lib, now_ms());
            to_file(&lib)
        };
        if let Err(e) = write_atomic(&self.path, &bytes) {
            elogln!("library: could not write library.json: {e}");
            self.dirty.store(true, Ordering::Relaxed);
            return false;
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "08ada5a7a6183aae1e09d831df6748d566095a10";
    const B: &str = "dd8255ecdc7ca55fb0bbf81323d87062db1f6d1c";
    const NOW: u64 = 1_800_000_000_000;

    fn raw(s: &str) -> Box<RawValue> {
        RawValue::from_string(s.to_string()).unwrap()
    }

    fn run(lib: &mut Lib, items: &[&str], full: bool) -> Outcome {
        let owned: Vec<Box<RawValue>> = items.iter().map(|s| raw(s)).collect();
        let refs: Vec<&RawValue> = owned.iter().map(|b| b.as_ref()).collect();
        merge(lib, &refs, full, NOW)
    }

    fn doc(lib: &Lib, h: &str) -> String {
        lib.items[h].doc.get().to_string()
    }

    fn docs(lib: &Lib) -> BTreeMap<String, String> {
        lib.items
            .iter()
            .map(|(k, v)| (k.clone(), v.doc.get().to_string()))
            .collect()
    }

    fn item(h: &str, u: u64, extra: &str) -> String {
        format!(r#"{{"h":"{h}","u":{u}{extra}}}"#)
    }

    fn att(h: &str) -> String {
        format!("{h}.th")
    }

    #[test]
    fn the_bridges_own_write_wins_and_keeps_the_bounds() {
        let mut lib = Lib::default();
        run(
            &mut lib,
            &[&item(A, NOW, r#","n":"a""#), &item(&att(A), 5, "")],
            true,
        );
        let map = |v: Value| v.as_object().unwrap().clone();
        let rev = write(&mut lib, A, map(serde_json::json!({ "n": "b" })), NOW - 9);
        assert_eq!((rev, lib.rev), (Some(2), 2));
        let i = &lib.items[A];
        assert_eq!(
            (i.u, i.rev, i.tomb),
            (NOW + 1, 2, false),
            "past what was stored"
        );
        assert_eq!(
            lib.bytes,
            lib.items.values().map(|i| i.doc.get().len()).sum::<usize>()
        );
        let big = map(serde_json::json!({ "n": "x".repeat(MAX_ITEM) }));
        assert_eq!(write(&mut lib, B, big, NOW), None);
        assert_eq!(
            write(&mut lib, "../x", map(serde_json::json!({})), NOW),
            None
        );
        assert_eq!((lib.rev, lib.items.len()), (2, 2), "nothing changed");
        assert_eq!(bury(&mut lib, B, NOW), None);
        assert_eq!(bury(&mut lib, A, NOW), Some(3));
        assert!(lib.items[A].tomb && lib.items[&att(A)].tomb);
        assert!(lib.items[A].u > NOW + 1);
    }

    #[test]
    fn ids() {
        assert!(id_ok(A));
        assert!(id_ok("_cols"));
        assert!(id_ok("_abcdefghijklmnop"), "16 letters");
        assert!(!id_ok("_abcdefghijklmnopq"), "17 letters");
        assert!(!id_ok("_"));
        assert!(!id_ok("_Cols"));
        assert!(!id_ok("_co1s"));
        assert!(!id_ok(&A.to_uppercase()));
        assert!(!id_ok("../library"));
        assert!(!id_ok(""));
        assert!(id_ok(&att(A)));
        assert!(id_ok(&format!("{A}.abcdefgh")), "8 letters");
        assert!(!id_ok(&format!("{A}.abcdefghi")), "9 letters");
        assert!(!id_ok(&format!("{A}.")));
        assert!(!id_ok(&format!("{A}.Th")));
        assert!(!id_ok(&format!("{A}.t1")));
        assert!(!id_ok(&format!("{A}.th.x")));
        assert!(!id_ok("_cols.th"));
        assert!(!id_ok(&format!("{}.th", &A[1..])));
        assert_eq!(att_parent(&att(A)), Some(A));
        assert_eq!(att_parent(A), None);
        assert_eq!(att_parent("_cols"), None);
    }

    #[test]
    fn compact_keeps_strings() {
        assert_eq!(
            compact("{ \"a b\" : [1, 2],\n\t\"c\":\"x \\\" y\" }"),
            r#"{"a b":[1,2],"c":"x \" y"}"#
        );
        assert_eq!(compact(r#"{"s":"\\"," t":1}"#), r#"{"s":"\\"," t":1}"#);
    }

    #[test]
    fn newer_wins_older_loses_opaque_fields_kept() {
        let mut lib = Lib::default();
        let first = item(A, 10, r#","n":"Sintel","f":[{"p":"a","l":1.5e3}],"z":null"#);
        let o = run(&mut lib, &[&first], false);
        assert_eq!((o.accepted, lib.rev, o.echo.len()), (1, 1, 0));
        assert_eq!(doc(&lib, A), first, "opaque fields byte for byte");
        let o = run(&mut lib, &[&item(A, 20, r#","n":"New""#)], false);
        assert_eq!((o.accepted, lib.rev), (1, 2));
        assert_eq!(lib.items[A].rev, 2);
        let o = run(&mut lib, &[&item(A, 15, r#","n":"Old""#)], false);
        assert_eq!(o.accepted, 0);
        assert_eq!(lib.rev, 2, "nothing changed");
        assert!(o.echo.contains(A), "the loser gets the stored copy back");
        assert_eq!(doc(&lib, A), item(A, 20, r#","n":"New""#));
    }

    #[test]
    fn ties_keep_stored() {
        let mut lib = Lib::default();
        run(&mut lib, &[&item(A, 10, r#","n":"one""#)], false);
        let o = run(&mut lib, &[&item(A, 10, r#","n":"two""#)], false);
        assert_eq!((o.accepted, lib.rev), (0, 1));
        assert!(
            o.echo.contains(A),
            "different content at the same u: adopt ours"
        );
        assert_eq!(doc(&lib, A), item(A, 10, r#","n":"one""#));
        let o = run(
            &mut lib,
            &[r#"{"n":"one", "u":10,"h":"08ada5a7a6183aae1e09d831df6748d566095a10"}"#],
            false,
        );
        assert!(
            o.echo.is_empty(),
            "same content in another key order is not a conflict"
        );
    }

    #[test]
    fn tombstones() {
        let mut lib = Lib::default();
        run(&mut lib, &[&item(A, 10, r#","n":"x""#)], false);
        let o = run(&mut lib, &[&item(A, 20, r#","x":1"#)], false);
        assert_eq!(o.accepted, 1);
        assert!(lib.items[A].tomb, "tombstone over live");
        let o = run(&mut lib, &[&item(A, 15, r#","n":"stale""#)], false);
        assert_eq!(o.accepted, 0, "a stale copy cannot resurrect");
        assert!(o.echo.contains(A) && lib.items[A].tomb);
        let o = run(&mut lib, &[&item(A, 30, r#","n":"back""#)], false);
        assert_eq!(o.accepted, 1, "live newer than the tombstone wins");
        assert!(!lib.items[A].tomb);
        for (x, t) in [
            ("true", true),
            ("\"y\"", true),
            ("{}", true),
            ("[]", true),
            ("2", true),
            ("0", false),
            ("false", false),
            ("\"\"", false),
            ("null", false),
        ] {
            let u = 100 + lib.rev;
            run(&mut lib, &[&item(B, u, &format!(r#","x":{x}"#))], false);
            assert_eq!(lib.items[B].tomb, t, "x = {x}");
        }
    }

    #[test]
    fn attachments_die_with_their_torrent() {
        let mut lib = Lib::default();
        let c = format!("{A}.cv");
        run(
            &mut lib,
            &[
                &item(A, 10, ""),
                &item(&att(A), 12, r#","d":"img""#),
                &item(&c, 50, ""),
                &item(&att(B), 12, ""),
            ],
            false,
        );
        let o = run(&mut lib, &[&item(A, 20, r#","x":1"#)], false);
        assert_eq!(
            o.accepted, 1,
            "cascaded tombstones are not counted as accepted"
        );
        assert!(o.echo.is_empty(), "nor echoed: the page deletes its own");
        assert_eq!(lib.rev, 2);
        assert!(lib.items[&att(A)].tomb && lib.items[&att(A)].rev == 2);
        assert_eq!(doc(&lib, &att(A)), item(&att(A), 20, r#","x":1"#));
        assert_eq!(lib.items[&c].u, 50, "tombstoned at max(u, its own u)");
        assert!(lib.items[&c].tomb);
        assert!(!lib.items[&att(B)].tomb, "other torrents untouched");
        assert_eq!(
            lib.bytes,
            lib.items.values().map(|i| i.doc.get().len()).sum::<usize>()
        );
        // A stale copy of the old attachment cannot come back, even after a re-add.
        run(&mut lib, &[&item(A, 30, r#","n":"again""#)], false);
        let o = run(&mut lib, &[&item(&att(A), 12, r#","d":"img""#)], false);
        assert_eq!(o.accepted, 0);
        assert!(o.echo.contains(&att(A)) && lib.items[&att(A)].tomb);
        // A fresh one after the re-add does.
        let o = run(&mut lib, &[&item(&att(A), 31, r#","d":"new""#)], false);
        assert_eq!(o.accepted, 1);
        assert!(!lib.items[&att(A)].tomb);
    }

    #[test]
    fn attachment_arriving_after_its_torrent_was_deleted() {
        let mut lib = Lib::default();
        run(&mut lib, &[&item(A, 20, r#","x":1"#)], false);
        let o = run(&mut lib, &[&item(&att(A), 15, r#","d":"img""#)], false);
        assert_eq!(o.accepted, 1, "stored as a tombstone");
        assert!(lib.items[&att(A)].tomb);
        assert!(o.echo.contains(&att(A)), "and the page is told");
        assert_eq!(doc(&lib, &att(A)), item(&att(A), 20, r#","x":1"#));
        let o = run(&mut lib, &[&item(&att(A), 15, r#","d":"img""#)], false);
        assert_eq!((o.accepted, o.changed), (0, false));
        assert!(
            o.echo.contains(&att(A)),
            "a tie with the tombstone still echoes"
        );
        // Either order of the two batches ends the same.
        let mut l2 = Lib::default();
        run(&mut l2, &[&item(&att(A), 15, r#","d":"img""#)], false);
        run(&mut l2, &[&item(A, 20, r#","x":1"#)], false);
        assert_eq!(docs(&l2), docs(&lib));
    }

    #[test]
    fn future_u_is_clamped_and_echoed() {
        let mut lib = Lib::default();
        let o = run(&mut lib, &[&item(A, NOW + 1_000_000, r#","n":"f""#)], false);
        assert_eq!(o.accepted, 1);
        assert_eq!(lib.items[A].u, NOW);
        assert!(o.echo.contains(A), "the page adopts the clamped u");
        let v: Value = serde_json::from_str(&doc(&lib, A)).unwrap();
        assert_eq!(v["u"], NOW);
        assert_eq!(v["n"], "f");
        let o = run(&mut lib, &[&item(A, NOW - 1, "")], false);
        assert_eq!(o.accepted, 0);
    }

    #[test]
    fn invalid_items_rejected_alone() {
        let mut lib = Lib::default();
        let big = item(A, 1, &format!(r#","p":"{}""#, "a".repeat(MAX_ITEM)));
        let o = run(
            &mut lib,
            &[
                "[1,2]",
                "\"s\"",
                r#"{"u":1}"#,
                r#"{"h":5,"u":1}"#,
                r#"{"h":"../x","u":1}"#,
                &item(B, 1, "").replace("\"u\":1", "\"u\":-1"),
                &item(B, 1, "").replace("\"u\":1", "\"u\":1.5"),
                &item(B, 1, "").replace("\"u\":1", "\"u\":\"1\""),
                r#"{"h":"_cols","u":1,"h":"_rows"}"#,
                &big,
                &item("_cols", 5, r#","w":[1,2]"#),
            ],
            false,
        );
        assert_eq!(o.accepted, 1, "the one good item still lands");
        assert_eq!(o.rejected.len(), 10);
        assert_eq!(o.rejected[4].h.as_deref(), Some("../x"));
        assert_eq!(o.rejected[9].h.as_deref(), Some(A));
        assert!(o.rejected[9].why.contains("256 KiB"));
        assert!(lib.items.contains_key("_cols") && !lib.items.contains_key(A));
        // Exactly at the limit is fine.
        let pad = MAX_ITEM - item(A, 1, r#","p":"""#).len();
        let fits = item(A, 1, &format!(r#","p":"{}""#, "a".repeat(pad)));
        assert_eq!(fits.len(), MAX_ITEM);
        assert_eq!(run(&mut lib, &[&fits], false).accepted, 1);
    }

    #[test]
    fn whitespace_is_dropped_before_measuring() {
        let mut lib = Lib::default();
        let spaced = format!("{{ \"h\" : \"{A}\" ,\n \"u\" : 1 , \"s\" : \"a  b\" }}");
        run(&mut lib, &[&spaced], false);
        assert_eq!(doc(&lib, A), format!(r#"{{"h":"{A}","u":1,"s":"a  b"}}"#));
    }

    #[test]
    fn idempotent() {
        let mut lib = Lib::default();
        let batch = [
            item(A, 5, r#","n":"a""#),
            item(B, 6, r#","x":true"#),
            item(&att(B), 3, ""),
        ];
        let b: Vec<&str> = batch.iter().map(String::as_str).collect();
        let o = run(&mut lib, &b, false);
        assert_eq!((o.accepted, lib.rev), (3, 1));
        let before = docs(&lib);
        let o = run(&mut lib, &b, false);
        assert_eq!((o.accepted, lib.rev, o.changed), (0, 1, false));
        assert_eq!(o.echo.len(), 1, "only the dominated attachment");
        assert_eq!(docs(&lib), before);
    }

    #[test]
    fn commutative() {
        let x = [
            item(A, 5, r#","n":"x""#),
            item(B, 9, r#","x":1"#),
            item("_cols", 3, ""),
            item(&att(B), 4, ""),
        ];
        let y = [
            item(A, 7, r#","n":"y""#),
            item(B, 8, r#","n":"y""#),
            item("_cols", 4, ""),
            item(&att(A), 2, ""),
        ];
        let xs: Vec<&str> = x.iter().map(String::as_str).collect();
        let ys: Vec<&str> = y.iter().map(String::as_str).collect();
        let (mut l1, mut l2) = (Lib::default(), Lib::default());
        run(&mut l1, &xs, false);
        run(&mut l1, &ys, false);
        run(&mut l2, &ys, false);
        run(&mut l2, &xs, false);
        assert_eq!(docs(&l1), docs(&l2));
        assert_eq!(doc(&l1, A), y[0]);
        assert!(l1.items[B].tomb && l1.items[&att(B)].tomb);
        assert_eq!(l1.bytes, l2.bytes);
    }

    #[test]
    fn full_push_returns_what_the_page_lacks() {
        let mut lib = Lib::default();
        run(
            &mut lib,
            &[
                &item(A, 5, ""),
                &item(B, 5, r#","x":1"#),
                &item(&att(A), 5, ""),
            ],
            false,
        );
        // Second browser: knows only _cols, and an old copy of A.
        let o = run(&mut lib, &[&item("_cols", 1, ""), &item(A, 3, "")], true);
        assert_eq!(o.accepted, 1);
        let echo: Vec<&str> = o.echo.iter().map(String::as_str).collect();
        assert_eq!(
            echo,
            vec![A, B],
            "A lost; B (a tombstone) was missing; attachments are never pushed down"
        );
        // A sent attachment that loses still comes back.
        let o = run(&mut lib, &[&item(&att(A), 1, "")], true);
        assert!(o.echo.contains(&att(A)));
        // Incremental pushes never return items the page did not send.
        let o = run(&mut lib, &[&item("_cols", 2, "")], false);
        assert!(o.echo.is_empty());
        // A refused item is not overwritten by our copy.
        let big = item(A, 9, &format!(r#","p":"{}""#, "a".repeat(MAX_ITEM)));
        let o = run(
            &mut lib,
            &[&big, &item(B, 5, r#","x":1"#), &item("_cols", 2, "")],
            true,
        );
        assert!(o.echo.is_empty(), "{:?}", o.echo);
    }

    /// Playlists (js/playlists.js) are documents `_pl` + 12 letters: the page counts on a bridge that
    /// never heard of them to take, merge and give back one, up to a full list of 1,000 songs.
    #[test]
    fn a_playlist_is_a_document_like_any_other() {
        const ID: &str = "_plabcdefghijkl";
        assert!(id_ok(ID));
        assert_eq!(att_parent(ID), None);
        let list = |u: u64, n: &str| {
            item(
                ID,
                u,
                &format!(
                    r#","n":"{n}","c":1,"r":["{A}","{B}"],"e":[[0,3,"One","Band"],[1,0,"Two",""]]"#
                ),
            )
        };
        let mut lib = Lib::default();
        assert_eq!(run(&mut lib, &[&list(5, "a")], false).accepted, 1);
        let o = run(&mut lib, &[&list(4, "older")], false);
        assert!(o.accepted == 0 && o.echo.contains(ID));
        assert_eq!(run(&mut lib, &[&list(6, "b")], false).accepted, 1);
        assert_eq!(doc(&lib, ID), list(6, "b"));
        // a browser that lacks it gets it with a full push; its torrent's removal does not touch it
        let o = run(&mut lib, &[&item(A, 7, r#","x":1"#)], true);
        assert!(o.echo.contains(ID) && !lib.items[ID].tomb);
        // the most the page makes of one (240 KiB)
        let long = list(8, &"n".repeat(240 * 1024 - list(8, "").len()));
        assert_eq!(run(&mut lib, &[&long], false).accepted, 1);
        // deleted: an older copy does not bring it back, and the tombstone goes after its time
        run(&mut lib, &[&item(ID, 9, r#","x":1"#)], false);
        assert_eq!(run(&mut lib, &[&list(8, "back")], false).accepted, 0);
        assert!(lib.items[ID].tomb);
        prune(&mut lib, 10 + TOMBSTONE_TTL_MS);
        assert!(!lib.items.contains_key(ID));
    }

    #[test]
    fn duplicates_in_one_batch() {
        let mut lib = Lib::default();
        let o = run(
            &mut lib,
            &[&item(A, 5, ""), &item(A, 3, ""), &item(A, 7, "")],
            false,
        );
        assert_eq!(lib.items[A].u, 7);
        assert!(
            o.echo.is_empty(),
            "the final stored copy is what the page sent last"
        );
        assert_eq!(lib.rev, 1, "one merge, one rev");
    }

    #[test]
    fn limits_on_count_and_total() {
        let mut lib = Lib::default();
        for i in 0..MAX_ITEMS {
            put(&mut lib, tombstone(&format!("{i:040x}"), 1), 0);
        }
        let o = run(&mut lib, &[&item(A, 1, "")], false);
        assert_eq!(o.accepted, 0);
        assert!(o.rejected[0].why.contains("full"));
        let existing = format!("{:040x}", 7);
        let o = run(&mut lib, &[&item(&existing, 2, "")], false);
        assert_eq!(o.accepted, 1, "updating an existing item is fine when full");
        let mut lib = Lib {
            bytes: MAX_TOTAL - 10,
            ..Default::default()
        };
        let o = run(&mut lib, &[&item(A, 1, "")], false);
        assert!(o.rejected[0].why.contains("256 MiB"));
    }

    #[test]
    fn pruning_old_tombstones() {
        let mut lib = Lib::default();
        let old = NOW - TOMBSTONE_TTL_MS - 1;
        run(
            &mut lib,
            &[
                &item(A, old, r#","x":1"#),
                &item(B, old, ""),
                &item("_t", NOW - 5, r#","x":1"#),
            ],
            false,
        );
        let rev = lib.rev;
        assert_eq!(prune(&mut lib, NOW), 1);
        assert!(!lib.items.contains_key(A), "old tombstone gone");
        assert!(lib.items.contains_key(B), "old live item stays");
        assert!(lib.items.contains_key("_t"), "recent tombstone stays");
        assert_eq!(lib.rev, rev);
        assert_eq!(
            lib.bytes,
            lib.items.values().map(|i| i.doc.get().len()).sum::<usize>()
        );
    }

    #[test]
    fn push_changes_one_and_counts() {
        let mut lib = Lib::default();
        let body = format!(
            r#"{{"full":true,"items":[{},{}]}}"#,
            item(A, 5, ""),
            r#"{"h":1}"#
        );
        let (_, reply) = push(&mut lib, body.as_bytes(), NOW).unwrap();
        let v: Value = serde_json::from_slice(&reply).unwrap();
        assert_eq!(v["rev"], 1);
        assert_eq!(v["accepted"], 1);
        assert_eq!(v["rejected"][0]["h"], Value::Null);
        assert_eq!(v["items"], serde_json::json!([]));
        let more = format!(
            r#"{{"full":false,"items":[{},{},{}]}}"#,
            item(B, 6, ""),
            item(&att(B), 6, ""),
            item("_x", 6, r#","x":1"#)
        );
        push(&mut lib, more.as_bytes(), NOW).unwrap();
        let all: Value = serde_json::from_slice(&changes(&lib, 0, true)).unwrap();
        assert_eq!(all["rev"], 2);
        assert_eq!(all["items"].as_array().unwrap().len(), 4);
        let main: Value = serde_json::from_slice(&changes(&lib, 0, false)).unwrap();
        assert_eq!(main["items"].as_array().unwrap().len(), 3, "att=0");
        let since: Value = serde_json::from_slice(&changes(&lib, 1, false)).unwrap();
        assert_eq!(since["items"].as_array().unwrap().len(), 2);
        let none: Value = serde_json::from_slice(&changes(&lib, 2, true)).unwrap();
        assert_eq!(none["items"], serde_json::json!([]));
        assert_eq!(one(&lib, &att(B)), Some(item(&att(B), 6, "")));
        assert_eq!(
            one(&lib, "_x"),
            Some(item("_x", 6, r#","x":1"#)),
            "tombstones too"
        );
        assert_eq!(one(&lib, "_y"), None);
        assert_eq!(
            lib.counts(),
            Counts {
                rev: 2,
                items: 2,
                attachments: 1,
                tombstones: 1
            }
        );
        for bad in [
            &b"nope"[..],
            b"{}",
            br#"{"full":1,"items":[]}"#,
            br#"{"full":true,"items":{}}"#,
            br#"{"items":[]}"#,
            b"[]",
        ] {
            assert!(push(&mut lib, bad, NOW).is_err());
        }
        assert_eq!(lib.rev, 2);
    }

    #[test]
    fn queries() {
        assert_eq!(parse_query(None, None), Ok((0, true)));
        assert_eq!(parse_query(Some("12"), Some("0")), Ok((12, false)));
        assert_eq!(parse_query(Some(""), Some("1")), Ok((0, true)));
        assert!(parse_query(Some("-1"), None).is_err());
        assert!(parse_query(Some("x"), None).is_err());
        assert!(parse_query(None, Some("yes")).is_err());
    }

    #[test]
    fn file_roundtrip() {
        let mut lib = Lib::default();
        run(
            &mut lib,
            &[
                &item(A, 5, r#","n":"é \u00e9","f":1.25e-7"#),
                &item(B, 6, r#","x":1"#),
            ],
            false,
        );
        run(&mut lib, &[&item("_cols", 7, "")], false);
        let Loaded::Ok(back) = parse_file(Some(&to_file(&lib))) else {
            panic!()
        };
        assert_eq!(docs(&back), docs(&lib));
        assert_eq!(back.rev, 2);
        assert_eq!(back.items["_cols"].rev, 2);
        assert_eq!(back.items[A].rev, 1);
        assert!(back.items[B].tomb);
        assert_eq!(back.bytes, lib.bytes);
        assert!(matches!(parse_file(None), Loaded::Fresh(_)));
    }

    #[test]
    fn file_unusable_cases() {
        for (bytes, why) in [
            (&b"{ not json"[..], "unreadable"),
            (br#"{"v":2,"rev":0,"items":[]}"#, "version 2"),
            (br#"{"rev":0,"items":[]}"#, "no version"),
            (br#"{"v":1,"rev":0,"items":{}}"#, "bad shape"),
            (
                br#"{"v":1,"rev":1,"items":[{"r":1,"d":{"h":"../x","u":1}}]}"#,
                "bad item",
            ),
            (
                br#"{"v":1,"rev":0,"items":[{"r":1,"d":{"h":"_a","u":1}}]}"#,
                "newer",
            ),
            (
                br#"{"v":1,"rev":1,"items":[{"r":1,"d":{"h":"_a","u":1}},{"r":1,"d":{"h":"_a","u":2}}]}"#,
                "duplicate",
            ),
        ] {
            match parse_file(Some(bytes)) {
                Loaded::Unusable(w) => assert!(w.contains(why), "{w} / {why}"),
                other => panic!("{other:?}"),
            }
        }
    }

    #[test]
    fn open_sets_a_bad_file_aside_and_saves_atomically() {
        let dir = std::env::temp_dir().join(format!("mote-test-library-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("library.json");
        std::fs::write(&path, b"{ broken").unwrap();
        let l = Library::open(&dir, 77).unwrap();
        assert_eq!(l.counts(), Counts::default());
        assert_eq!(
            std::fs::read(dir.join("library.json.unusable-77")).unwrap(),
            b"{ broken",
            "set aside, not overwritten"
        );
        assert_eq!(l.file_bytes(), 0);
        let body = format!(
            r#"{{"full":false,"items":[{}]}}"#,
            item(A, 5, r#","n":"k""#)
        );
        l.push(body.as_bytes()).unwrap();
        l.save();
        assert!(!path.with_extension("json.tmp").exists());
        assert!(l.file_bytes() > 0);
        let again = Library::open(&dir, 78).unwrap();
        assert_eq!(again.counts().items, 1);
        assert_eq!(again.rev(), 1);
        assert_eq!(again.one(A), Some(item(A, 5, r#","n":"k""#)));
        assert!(!again.net_item(A));
        // also in a build that has no networks
        let body = format!(
            r#"{{"full":false,"items":[{}]}}"#,
            item(A, 6, r#","nw":{"n":"example"}"#)
        );
        again.push(body.as_bytes()).unwrap();
        assert!(again.net_item(A));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
