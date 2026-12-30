//! The cache's decisions, kept pure: the on-disk index, what to evict, what to fetch,
//! which byte ranges of a file are on disk, and how a magnet is rebuilt.

use crate::downloads::Hold;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
};

/// 20 GB of cached torrent data before the least recently used torrents are evicted.
pub const DEFAULT_CACHE_LIMIT: u64 = 20_000_000_000;
/// A file read this recently still counts as being played (players re-request ranges).
pub const READ_GRACE_SECS: u64 = 30;
/// With no page in touch for this long, only warm/keep downloads continue.
pub const PAGE_TIMEOUT_SECS: u64 = 90;
pub const INDEX_VERSION: u32 = 1;

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    /// Keep what playback fetched; fetch nothing more.
    #[default]
    Stream,
    /// Fetch the whole file into the cache; evictable once complete.
    Warm,
    /// Fetch the whole file and move it to the keep directory; never evicted.
    Keep,
}

impl Mode {
    pub fn parse(s: &str) -> Option<Mode> {
        match s {
            "stream" => Some(Mode::Stream),
            "warm" => Some(Mode::Warm),
            "keep" => Some(Mode::Keep),
            _ => None,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    /// Display path, `/`-separated (multi-file paths start with the torrent name).
    pub path: String,
    pub length: u64,
    #[serde(default)]
    pub mode: Mode,
    /// Kept files: where they are, relative to the keep directory.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kept: Option<PathBuf>,
    /// Paused by the user ("fetching now"): its background fetch stays off across restarts.
    #[serde(default, skip_serializing_if = "is_false")]
    pub held: bool,
    /// When it was watched to its end (unix seconds), as far as the bridge knows for certain (`store/watched.rs`).
    /// An older bridge does not know it and drops it on its next save: then nothing counts as watched.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "lenient"
    )]
    pub watched: Option<u64>,
}

fn is_false(b: &bool) -> bool {
    !*b
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TorrentEntry {
    pub name: String,
    /// Always kept, so anything can be shared again after its data is gone. Only the shareable
    /// trackers (`public_magnet`); answers build it afresh rather than read this field.
    pub magnet: String,
    /// The trackers as given (`original_magnet`): for the owner only, never in a list others read.
    #[serde(default)]
    pub trackers: Vec<String>,
    pub files: Vec<FileEntry>,
    /// Unix seconds.
    pub last_used: u64,
    pub added: u64,
    /// True while the cache directory may hold data for this torrent.
    #[serde(default)]
    pub cached: bool,
    /// What the bridge measured while it last fetched this torrent (stream health, `health.rs`):
    /// numbers only. A 0.8.0 bridge does not know it and drops it on its next save.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "lenient"
    )]
    pub seen: Option<crate::health::Seen>,
    /// What only sharing over a network asks (`net/shared.rs`). `None`: a bridge before 0.11 made or saved this entry, so nobody can
    /// tell, and nothing of it is shared.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "lenient"
    )]
    pub origin: Option<Origin>,
}

/// Where a torrent came from, as far as it decides whether strangers may have its music.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Origin {
    /// Are the stored trackers all that it has? `None`: nobody can tell, as when another Mote gave it, or its id alone. `false`: some
    /// are held back or were not stored, and that stays, whatever is said later. Never which.
    pub all: Option<bool>,
    /// The files another Mote asked for and the owner has neither played nor kept since. The book of requests (`wants.rs`) forgets
    /// them earlier: when he makes them warm, and when it is lost.
    pub asked: std::collections::BTreeSet<u32>,
    /// The files of which nobody can tell who asked for them: they were here before this was kept.
    #[serde(default)]
    pub before: std::collections::BTreeSet<u32>,
    /// The files of which the owner said that others may have them though nobody can tell (`vouch`): those they saw, and no other. Not
    /// knowledge: no magnet says it on.
    #[serde(default)]
    pub vouched: std::collections::BTreeSet<u32>,
}

/// What a magnet says about its own trackers, beside them: `all`, none is missing, or `part`, one is held back or nobody can tell. A
/// Mote before 0.11 says nothing.
const TOLD: &str = "&x.mote=";

/// `None`: it says nothing, as an id alone does.
pub fn magnet_told(magnet: &str) -> Option<bool> {
    let said = |w: &str| magnet.split('&').any(|p| p == format!("{}{w}", &TOLD[1..]));
    match (said("part"), said("all")) {
        (true, _) => Some(false),
        (false, true) => Some(true),
        _ => None,
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Index {
    pub v: u32,
    /// Keyed by lowercase hex info-hash.
    pub torrents: BTreeMap<String, TorrentEntry>,
    /// Part files the bridge is copying into the keep directory (0.8.0, `keep_part_path`), recorded
    /// before the copy starts: what a start may remove after a quit or a crash part way. The
    /// bridge's own record of which such files it made; a file of the same name it did not list is
    /// never touched.
    /// A 0.7.5 bridge does not know it and drops it on its next save.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub parts: Vec<PathBuf>,
    /// The highest download rate this bridge measured, and when (stream health, `health.rs`).
    /// A 0.8.0 bridge does not know it and drops it on its next save.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "lenient"
    )]
    pub line: Option<crate::health::Line>,
    /// Since when the bridge keeps its own marks of what was watched: those the library held before were taken
    /// over then, once (`Store::take_old_marks`).
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "lenient"
    )]
    pub marks: Option<u64>,
    /// Names those marks (`/bridge` `watched`), so that a page's "not watched" goes to the bridge it was meant for.
    /// It is lost with them: with this file, and at a save by a bridge before 0.11.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "lenient"
    )]
    pub marks_id: Option<String>,
}

/// An optional field of numbers the bridge measured (`seen`, `line`): one it cannot read (of a
/// later version, or damaged) is no value, never a reason to set the whole index aside.
fn lenient<'de, D, T>(d: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::de::DeserializeOwned,
{
    let v = serde_json::Value::deserialize(d)?;
    Ok(serde_json::from_value(v).ok())
}

impl Default for Index {
    fn default() -> Self {
        Index {
            v: INDEX_VERSION,
            torrents: BTreeMap::new(),
            parts: Vec::new(),
            line: None,
            marks: None,
            marks_id: None,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Loaded {
    Fresh(Index),
    Ok(Index),
    /// Unreadable or from a newer bridge: start empty, the caller sets the file aside.
    Unusable(String),
}

/// Parse an index file's bytes (`None` = no file).
pub fn parse_index(bytes: Option<&[u8]>) -> Loaded {
    let Some(b) = bytes else {
        return Loaded::Fresh(Index::default());
    };
    let v: serde_json::Value = match serde_json::from_slice(b) {
        Ok(v) => v,
        Err(e) => return Loaded::Unusable(format!("unreadable: {e}")),
    };
    match v.get("v").and_then(|x| x.as_u64()) {
        Some(n) if n == INDEX_VERSION as u64 => {}
        Some(n) => {
            return Loaded::Unusable(format!("version {n}, this bridge reads {INDEX_VERSION}"))
        }
        None => return Loaded::Unusable("no version".into()),
    }
    match serde_json::from_value::<Index>(v) {
        Ok(i) if i.torrents.keys().all(|k| is_hex_hash(k)) => Loaded::Ok(i),
        Ok(_) => Loaded::Unusable("bad info-hash key".into()),
        Err(e) => Loaded::Unusable(format!("bad shape: {e}")),
    }
}

pub fn is_hex_hash(s: &str) -> bool {
    s.len() == 40
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Read the index; an unusable file is renamed aside (never deleted) and we start empty.
pub fn load_index(path: &Path, now: u64) -> (Index, Option<String>) {
    let bytes = std::fs::read(path).ok();
    match parse_index(bytes.as_deref()) {
        Loaded::Fresh(i) | Loaded::Ok(i) => (i, None),
        Loaded::Unusable(why) => {
            let aside = path.with_extension(format!("json.unusable-{now}"));
            let _ = std::fs::rename(path, &aside);
            (
                Index::default(),
                Some(format!("index {why}; moved to index.json.unusable-{now}")),
            )
        }
    }
}

/// Write atomically: temp file in the same directory, flushed (`sync`), then renamed over the old
/// one, unless `place` says no by then (an error); what it gives is held through the rename.
pub fn save_index<G>(
    path: &Path,
    index: &Index,
    sync: impl FnOnce(&std::fs::File) -> std::io::Result<()>,
    place: impl FnOnce() -> Option<G>,
) -> std::io::Result<()> {
    use std::io::Write;
    let tmp = path.with_extension("json.tmp");
    let mut f = std::fs::File::create(&tmp)?;
    f.write_all(&serde_json::to_vec_pretty(index).map_err(std::io::Error::other)?)?;
    sync(&f)?;
    drop(f);
    let _held = place().ok_or_else(|| std::io::Error::other("the bridge is stopping"))?;
    std::fs::rename(&tmp, path)
}

/// One cached torrent as eviction sees it.
#[derive(Clone, Copy, Debug)]
pub struct CacheItem<'a> {
    pub hash: &'a str,
    pub bytes: u64,
    pub last_used: u64,
    /// Being read, being warmed, or holding an unfinished keep: never evicted.
    pub pinned: bool,
    /// Its data is being synced after its pause: a delete would wait for the disk under `ops`.
    pub saving: bool,
    /// Whether another Mote asked for it (`wants.rs`).
    pub asked: Asked,
    /// The bridge knows for certain that its owner has watched all of it that is cached (`watched_out`).
    /// Only `asked_room` reads it, and only `begin` in `store/asked.rs` asks it (`watched_now`), when nothing else
    /// makes room; false everywhere else.
    pub watched: bool,
}

/// What of a cached torrent is there only because another Mote asked for it, and its owner has not
/// taken it over.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Asked {
    /// Nothing: it is the owner's.
    No,
    /// All of it, and nothing of it is being fetched.
    Done,
    /// All of it, still being fetched. `at`: when it was asked for.
    Running { at: u64 },
    /// So many `bytes` of a torrent of the owner's; so many of them `alone`, in files that hold nothing of the
    /// owner's and can go by themselves. `run`: when it was asked for, while something of it is being fetched.
    Part {
        bytes: u64,
        alone: u64,
        run: Option<u64>,
    },
}

/// What is to leave the cache.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Go {
    pub hash: String,
    /// Only the files that another Mote asked for, and of them only the pieces that lie wholly in them
    /// (`clear_lone_pieces`); the owner's in the torrent stay whole.
    pub asked_only: bool,
}

impl CacheItem<'_> {
    /// Nothing in it is the owner's.
    fn all_asked(&self) -> bool {
        matches!(self.asked, Asked::Done | Asked::Running { .. })
    }

    /// The owner's bytes.
    fn own(&self) -> u64 {
        match self.asked {
            Asked::No => self.bytes,
            Asked::Part { bytes, .. } => self.bytes.saturating_sub(bytes),
            Asked::Done | Asked::Running { .. } => 0,
        }
    }

    /// What goes when only what was asked for goes. 0: nothing can.
    fn frees(&self) -> u64 {
        match self.asked {
            Asked::No => 0,
            Asked::Part { alone, .. } => alone.min(self.bytes),
            Asked::Done | Asked::Running { .. } => self.bytes,
        }
    }

    /// When it was asked for, while it is being fetched.
    fn runs(&self) -> Option<u64> {
        match self.asked {
            Asked::Running { at } => Some(at),
            Asked::Part { run, .. } => run,
            Asked::No | Asked::Done => None,
        }
    }

    fn go(&self) -> Go {
        Go {
            hash: self.hash.to_string(),
            asked_only: !self.all_asked(),
        }
    }
}

/// What goes so that the cache fits its limit. The owner's torrents go exactly as if nobody had asked for
/// anything (`pick_owners`, by the owner's own bytes). What was asked for goes until the whole fits: first
/// what is finished, least recently used first, then what is still being fetched, newest first. Of a torrent that is
/// partly the owner's, only the asked files go (`Go::asked_only`), as far as they hold nothing of the owner's.
/// The caller makes `pinned` from `unasked` files, or a request would pin a torrent and a newer one of the
/// owner's would go in its place; for the same reason a request never changes `last_used`.
/// What an asked download may clear of the owner's is decided once, before it starts: `asked_room`.
pub fn pick_evictions(items: &[CacheItem], limit: u64) -> Vec<Go> {
    let own: Vec<CacheItem> = items
        .iter()
        .filter(|i| !i.all_asked())
        .map(|i| CacheItem {
            bytes: i.own(),
            ..*i
        })
        .collect();
    let (out, turn) = pick_owners(&own, limit);
    let all = |h: &str| Go {
        hash: h.to_string(),
        asked_only: false,
    };
    let mut out: Vec<Go> = out.into_iter().map(all).collect();
    let mut asked: Vec<&CacheItem> = items
        .iter()
        .filter(|i| i.frees() > 0 && !i.pinned && !turn.contains(&i.hash))
        .collect();
    let mut total = items
        .iter()
        .filter(|i| !turn.contains(&i.hash))
        .map(|i| u128::from(i.bytes))
        .sum::<u128>();
    asked.sort_by_key(|i| match i.runs() {
        Some(at) => (1, u64::MAX - at, i.hash),
        None => (0, i.last_used, i.hash),
    });
    for i in asked {
        if total <= u128::from(limit) {
            break;
        }
        total -= u128::from(i.frees());
        if !i.saving {
            out.push(i.go());
        }
    }
    out
}

/// The disk of the cache is under `DISK_MARGIN` by `short` bytes: what was asked for goes, in the order of
/// `pick_evictions`, until that is made up; if all of it does not make it up, nothing goes on being fetched either.
/// Nothing of the owner's.
pub fn pick_for_disk(items: &[CacheItem], short: u64) -> Vec<Go> {
    let own = |i: &&CacheItem| i.asked != Asked::No;
    let asked: Vec<CacheItem> = items.iter().filter(own).copied().collect();
    // none of the owner's is over a limit that holds all of his
    let all: u128 = asked.iter().map(|i| u128::from(i.bytes)).sum();
    let his: u128 = asked.iter().map(|i| u128::from(i.own())).sum();
    let limit = all.saturating_sub(u128::from(short)).max(his);
    let mut out = pick_evictions(&asked, u64::try_from(limit).unwrap_or(u64::MAX));
    let gone = |i: &&CacheItem, out: &[Go]| out.iter().any(|g| g.hash == i.hash);
    let freed: u128 = asked
        .iter()
        .filter(|i| gone(i, &out))
        .map(|i| u128::from(i.frees()))
        .sum();
    if freed < u128::from(short) {
        let runs = asked
            .iter()
            .filter(|i| i.runs().is_some() && !i.pinned && !i.saving && !gone(i, &out))
            .map(|i| i.go())
            .collect::<Vec<_>>();
        out.extend(runs);
    }
    out
}

/// The files of a torrent as they would be without the requests of other Motes: what those made warm
/// (`made_warm`) was `stream` before. So being fetched for another Mote pins nothing; being watched, kept,
/// read, checked or copied still does.
pub fn unasked(files: &[FileView], made_warm: &[u32]) -> Vec<FileView> {
    let mut out = files.to_vec();
    for i in made_warm {
        if let Some(f) = out.get_mut(*i as usize).filter(|f| f.mode == Mode::Warm) {
            f.mode = Mode::Stream;
        }
    }
    out
}

/// May an asked download clear this torrent of the owner's? Only when everything cached of it is known to be
/// watched to its end (`whole`, per file), and nothing in it is held, watched, shown next or to be kept.
/// `have`: the cached bytes per file. Whatever is not known, a missing entry too, means no.
pub fn watched_out(files: &[FileView], have: &[u64], whole: &[bool]) -> bool {
    let mut any = false;
    for (i, f) in files.iter().enumerate() {
        if f.active || f.next || f.hold != Hold::None {
            return false;
        }
        if f.kept || have.get(i) == Some(&0) {
            continue;
        }
        if f.mode == Mode::Keep || have.get(i).is_none() || whole.get(i) != Some(&true) {
            return false;
        }
        any = true;
    }
    any
}

/// What stays free on the cache's disk beside everything asked for.
pub const DISK_MARGIN: u64 = 2 << 30;

/// What one asked download needs, beside what is there and what is on its way.
#[derive(Clone, Copy, Debug)]
pub struct Need<'a> {
    /// Its own torrent: never cleared for itself.
    pub hash: &'a str,
    /// What it adds to the cache, and what it still has to write to the disk.
    pub adds: u64,
    pub writes: u64,
    /// The asked bytes that cannot be cleared now: those of torrents still being fetched, at their full size, and
    /// those in files that the owner had a part of.
    pub asked_fixed: u64,
    /// What the owner's own downloads still have to fetch, and the asked ones.
    pub own_coming: u64,
    pub asked_coming: u64,
    pub limit: u64,
    /// `None`: not known, which refuses nothing.
    pub disk_free: Option<u64>,
}

/// Is there room for an asked download? -> what must be cleared before it starts (often nothing); `None`: no
/// room, and nothing is cleared. Finished asked downloads go first (in a torrent of the owner's only the asked files),
/// then the owner's torrents that are known to be watched, both least recently used first, and no more than needed.
/// Nothing else of the owner's ever goes for it. One whose data is still being synced is counted, but not named: a
/// delete would wait for the disk under `ops`.
pub fn asked_room(items: &[CacheItem], n: &Need) -> Option<Vec<Go>> {
    let done = |i: &CacheItem| i.runs().is_none() && i.frees() > 0;
    // wide enough that no sum is cut: something would be cleared from a sum that is too small
    let sum = |v: &[u64]| v.iter().map(|b| u128::from(*b)).sum::<u128>();
    let mut total = items
        .iter()
        // the asked rest is in `asked_fixed`
        .map(|i| u128::from(i.own()) + if done(i) { u128::from(i.frees()) } else { 0 })
        .sum::<u128>()
        + sum(&[n.asked_fixed, n.own_coming, n.adds]);
    let mut free = n.disk_free.map(u128::from);
    let coming = sum(&[n.own_coming, n.asked_coming, n.writes, DISK_MARGIN]);
    let fits = |total: u128, free: Option<u128>| {
        total <= u128::from(n.limit) && free.is_none_or(|d| n.writes == 0 || d >= coming)
    };
    let mut may: Vec<&CacheItem> = items
        .iter()
        .filter(|i| i.hash != n.hash && i.bytes > 0 && !i.pinned && !i.saving)
        .filter(|i| done(i) || (i.asked == Asked::No && i.watched))
        .collect();
    may.sort_by_key(|i| (i.asked == Asked::No, i.last_used, i.hash));
    let mut may = may.into_iter();
    let mut out = Vec::new();
    while !fits(total, free) {
        let i = may.next()?;
        let bytes = u128::from(if i.asked == Asked::No {
            i.bytes
        } else {
            i.frees()
        });
        total -= bytes;
        free = free.map(|d| d + bytes);
        out.push(Go {
            asked_only: i.asked != Asked::No && !i.all_asked(),
            ..i.go()
        });
    }
    Some(out)
}

/// Least recently used first, skipping pinned items, until the total fits the limit.
/// Ties break by hash so the choice is stable. One that is `saving` keeps its turn, and its bytes
/// count as freed, but it is not in the answer: it goes in a later tick, once its save ended, and no
/// newer one goes in its place.
/// -> what goes now, and all whose turn it is, the `saving` ones too
fn pick_owners<'a>(items: &[CacheItem<'a>], limit: u64) -> (Vec<&'a str>, Vec<&'a str>) {
    let mut total: u64 = items.iter().map(|i| i.bytes).sum();
    let mut c: Vec<&CacheItem> = items.iter().filter(|i| !i.pinned).collect();
    c.sort_by(|a, b| a.last_used.cmp(&b.last_used).then(a.hash.cmp(b.hash)));
    let (mut out, mut turn) = (Vec::new(), Vec::new());
    for i in c {
        if total <= limit {
            break;
        }
        total -= i.bytes;
        turn.push(i.hash);
        if !i.saving {
            out.push(i.hash);
        }
    }
    (out, turn)
}

/// Byte ranges `[start, end)` of a file whose pieces are verified on disk, merged.
/// `have` is the torrent's piece bitfield, most significant bit first (BitTorrent order).
pub fn file_ranges(
    have: &[u8],
    piece_len: u64,
    total_len: u64,
    file_offset: u64,
    file_len: u64,
) -> Vec<(u64, u64)> {
    let mut out: Vec<(u64, u64)> = Vec::new();
    if piece_len == 0 || file_len == 0 {
        return out;
    }
    let fend = (file_offset + file_len).min(total_len);
    if file_offset >= fend {
        return out;
    }
    let first = file_offset / piece_len;
    let last = (fend - 1) / piece_len;
    for p in first..=last {
        let bit = have
            .get((p / 8) as usize)
            .is_some_and(|b| b & (0x80 >> (p % 8)) != 0);
        if !bit {
            continue;
        }
        let s = (p * piece_len).max(file_offset) - file_offset;
        let e = ((p + 1) * piece_len).min(fend) - file_offset;
        match out.last_mut() {
            Some(l) if l.1 == s => l.1 = e,
            _ => out.push((s, e)),
        }
    }
    out
}

/// Bytes of each file whose pieces are verified on disk (`file_ranges`, summed); `files` are each
/// file's (offset in the torrent, length). The bridge's one measure of a file's progress, so a file
/// is complete only once every piece of it is in the bitfield. librqbit's own per-file counter
/// (`TorrentStats::file_progress`) adds a piece's bytes each time a piece completes, never checking
/// whether it was had already: in a real swarm it counted one piece twice and reached the file's
/// length with that piece still missing, and the bridge, taking the file for complete, deselected it
/// and paused the torrent while a player waited on that piece.
pub fn file_have(have: &[u8], piece_len: u64, total_len: u64, files: &[(u64, u64)]) -> Vec<u64> {
    files
        .iter()
        .map(|&(off, len)| {
            file_ranges(have, piece_len, total_len, off, len)
                .iter()
                .map(|(s, e)| e - s)
                .sum()
        })
        .collect()
}

/// The cached bytes of each file that stand for themselves. A file that is `loose` (nobody asked for it) has none
/// when all its pieces that are here also hold a part of a watched file (`whole`): they came with that one.
pub fn own_bytes(
    have: &[u8],
    piece_len: u64,
    total_len: u64,
    files: &[(u64, u64)],
    whole: &[bool],
    loose: &[bool],
) -> Vec<u64> {
    let mut out = file_have(have, piece_len, total_len, files);
    let pieces = |(off, len): (u64, u64)| {
        let end = off.saturating_add(len).min(total_len);
        let none = piece_len == 0 || off >= end;
        (!none).then(|| off / piece_len..=(end - 1) / piece_len)
    };
    let mut with: std::collections::HashSet<u64> = Default::default();
    for (f, _) in files.iter().zip(whole).filter(|(_, w)| **w) {
        // only its first and its last piece can hold a part of another file
        with.extend(pieces(*f).iter().flat_map(|p| [*p.start(), *p.end()]));
    }
    for (i, b) in out.iter_mut().enumerate() {
        if whole.get(i) == Some(&true) || loose.get(i) != Some(&true) {
            continue;
        }
        let bit = |p: u64| {
            have.get((p / 8) as usize)
                .is_some_and(|b| b & (0x80 >> (p % 8)) != 0)
        };
        if pieces(files[i]).is_some_and(|mut r| r.all(|p| !bit(p) || with.contains(&p))) {
            *b = 0;
        }
    }
    out
}

/// What a file is that nobody plays by itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Beside {
    /// Of no use without its film.
    Subtitles,
    /// Pictures and notes: of no use without what they lie beside, unless they are the content.
    Extra,
}

/// A small file that may be there only for the films or songs beside it.
pub fn comes_beside(path: &str, len: u64) -> Option<Beside> {
    const SUBTITLES: [&str; 8] = ["srt", "vtt", "ass", "ssa", "sub", "idx", "sup", "smi"];
    const EXTRA: [&str; 12] = [
        "nfo", "txt", "jpg", "jpeg", "png", "gif", "webp", "sfv", "md5", "cue", "m3u", "log",
    ];
    let name = path.rsplit('/').next().unwrap_or("");
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase());
    let ext = ext.filter(|_| len <= 20 << 20)?;
    let is = |of: &[&str]| of.contains(&ext.as_str());
    match (is(&SUBTITLES), is(&EXTRA)) {
        (true, _) => Some(Beside::Subtitles),
        (_, true) => Some(Beside::Extra),
        _ => None,
    }
}

/// Has librqbit's per-file counter (`file_progress`) run ahead of the bitfield: at or past the
/// file's length while some of its pieces are missing? librqbit then never hands out the file's
/// queued pieces again (`iter_queued_pieces` skips a file whose counter equals its length), so what
/// is missing comes only to a stream reading over it; a pause does not reset the counter, a load does.
pub fn counter_ran_ahead(counter: u64, have: u64, len: u64) -> bool {
    counter >= len && have < len
}

/// At most one reload for a counter that ran ahead per torrent in this long.
pub const COUNTER_RELOAD_MS: u64 = 600_000;

/// One file of a live torrent, as `counter_reload_due` reads it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Counted {
    /// librqbit's own per-file counter.
    pub counter: u64,
    /// Its bytes in the bitfield (`file_have`).
    pub have: u64,
    pub len: u64,
    /// librqbit fetches it (in `only_files`).
    pub selected: bool,
}

/// Load a live torrent again so librqbit counts its files afresh: a file it fetches has a counter
/// that ran ahead (`counter_ran_ahead`), nobody reads the torrent (a read holds the old handle, and
/// its own stream asks for the piece it waits on anyway), and no such reload of it in the last
/// `COUNTER_RELOAD_MS` (`last`, ms on the monotonic clock, `now` the same).
pub fn counter_reload_due(files: &[Counted], readers: bool, last: Option<u64>, now: u64) -> bool {
    !readers
        && last.is_none_or(|t| now.saturating_sub(t) >= COUNTER_RELOAD_MS)
        && files
            .iter()
            .any(|f| f.selected && counter_ran_ahead(f.counter, f.have, f.len))
}

/// Clears in `have` (as `file_ranges` reads it) every piece that overlaps the file's bytes
/// `[file_offset, file_offset + file_len)`, the pieces it shares with its neighbours too: for a file
/// moved out of the torrent's folder (kept). librqbit re-creates it empty, so any piece with a byte
/// of it no longer hashes, and its sample check of a claimed piece in every file would otherwise
/// fail and check every piece. A neighbour lacks its shared pieces (at most 2) until fetched again.
pub fn clear_file_pieces(
    have: &mut [u8],
    piece_len: u64,
    total_len: u64,
    file_offset: u64,
    file_len: u64,
) {
    if piece_len == 0 || file_len == 0 {
        return;
    }
    let fend = (file_offset + file_len).min(total_len);
    if file_offset >= fend {
        return;
    }
    for p in file_offset / piece_len..=(fend - 1) / piece_len {
        if let Some(b) = have.get_mut((p / 8) as usize) {
            *b &= !(0x80u8 >> (p % 8));
        }
    }
}

/// The pieces that hold bytes of `[start, end)` and of nothing else in the torrent.
fn lone_pieces(piece_len: u64, total_len: u64, start: u64, end: u64) -> std::ops::Range<u64> {
    let end = end.min(total_len);
    if piece_len == 0 || start >= end {
        return 0..0;
    }
    let last = if end == total_len {
        end.div_ceil(piece_len) // the torrent's last piece is a short one
    } else {
        end / piece_len
    };
    let first = start.div_ceil(piece_len);
    first..last.max(first)
}

/// How much of each file is here in pieces that hold nothing of another file (`wants::Details::alone`).
pub fn alone_have(have: &[u8], piece_len: u64, total_len: u64, files: &[(u64, u64)]) -> Vec<u64> {
    let of = |&(off, len): &(u64, u64)| {
        let p = lone_pieces(piece_len, total_len, off, off.saturating_add(len));
        let at = p.start.saturating_mul(piece_len);
        let end = p.end.saturating_mul(piece_len).min(total_len);
        let ranges = file_ranges(have, piece_len, total_len, at, end.saturating_sub(at));
        ranges.iter().map(|(s, e)| e - s).sum()
    };
    files.iter().map(of).collect()
}

/// How much of each file lies in pieces that another file has a part of (`wants::Details::shared`).
pub fn shared_bytes(piece_len: u64, total_len: u64, files: &[(u64, u64)]) -> Vec<u64> {
    let of = |&(off, len): &(u64, u64)| {
        let p = lone_pieces(piece_len, total_len, off, off.saturating_add(len));
        let end = p.end.saturating_mul(piece_len).min(total_len);
        len.saturating_sub(end.saturating_sub(p.start.saturating_mul(piece_len)))
    };
    files.iter().map(of).collect()
}

/// Clears in `have` the pieces that lie wholly in the files `clear` (`wants::Undo::clear`), taken together: one that
/// any other file has a part of stays, on the disk too, so what was whole beside them is whole after it. The
/// opposite of `clear_file_pieces`. `files`: every file's (offset in the torrent, length), in its order.
/// -> the byte ranges of the torrent that went
pub fn clear_lone_pieces(
    have: &mut [u8],
    piece_len: u64,
    total_len: u64,
    files: &[(u64, u64)],
    clear: &[u32],
) -> Vec<(u64, u64)> {
    let go: std::collections::BTreeSet<u32> = clear.iter().copied().collect();
    // files that lie next to each other share their pieces with nobody else
    let mut runs: Vec<(u64, u64)> = Vec::new();
    for &(off, len) in go.iter().filter_map(|i| files.get(*i as usize)) {
        let end = off.saturating_add(len);
        match runs.last_mut().filter(|r| r.1 == off) {
            Some(r) => r.1 = end,
            None => runs.push((off, end)),
        }
    }
    let mut out = Vec::new();
    for (start, end) in runs {
        let pieces = lone_pieces(piece_len, total_len, start, end);
        if pieces.is_empty() {
            continue;
        }
        out.push((
            pieces.start * piece_len,
            (pieces.end * piece_len).min(total_len),
        ));
        for p in pieces {
            if let Some(b) = have.get_mut((p / 8) as usize) {
                *b &= !(0x80u8 >> (p % 8));
            }
        }
    }
    out
}

/// What the cache knows about one file when deciding what to fetch.
#[derive(Clone, Copy, Debug)]
pub struct FileView {
    pub mode: Mode,
    /// All of the file is verified on disk (or it is already in the keep directory).
    pub complete: bool,
    /// Already moved to the keep directory.
    pub kept: bool,
    /// Someone is looking at it: `viewers::file_active` (a watching lease, or open readers / a read
    /// less than `READ_GRACE_SECS` ago while a page is in touch and no lease holds it idle).
    pub active: bool,
    /// The user's hold on it (`downloads::Hold`).
    pub hold: Hold,
    /// A page shows the item this file plays (`viewers` `next`), and the bridge picked it for a
    /// pre-roll (`viewers::pick_prerolls`: capped, and only while nothing plays, nothing is stopped
    /// and the disk is not full).
    pub next: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Plan {
    /// Files librqbit should fetch.
    pub fetch: Vec<usize>,
    /// Keep the torrent connected to peers, for something other than a pre-roll. Only this starts an
    /// errored torrent again.
    pub run: bool,
    /// Complete keep-mode files still in the cache: move them to the keep directory.
    pub move_to_keep: Vec<usize>,
    /// Files whose head a stream of the bridge's own holds (`store::hold_prerolls`): the torrent runs
    /// for them too, but nothing is selected, so only what that stream asks for arrives.
    pub preroll: Vec<usize>,
}

impl Plan {
    /// Does the torrent run: for `run`, or for a pre-roll.
    pub fn runs(&self) -> bool {
        self.run || !self.preroll.is_empty()
    }
}

/// May file `i` be pre-rolled, whatever pages name: data of it is missing, nobody plays it, nothing
/// else fetches it (its mode, a watch), and the user holds no file of the torrent (a pause, a
/// stop all). The last in line: it never makes a file wanted, kept or watched.
pub fn may_preroll(files: &[FileView], i: usize, starved: bool) -> bool {
    let Some(f) = files.get(i) else {
        return false;
    };
    !f.complete
        && !f.kept
        && !f.active
        && !crate::downloads::wanted(f.mode, f.active, f.hold, starved)
        && files.iter().all(|x| x.hold == Hold::None)
}

/// librqbit fetches the pieces from an open stream's position up to this far ahead (its fixed
/// `PER_STREAM_BUF_DEFAULT`, 9.1 `torrent_state/streaming.rs`): the head a pre-roll brings.
pub const PREROLL_HEAD: u64 = 32 * 1024 * 1024;
/// The end of a file a pre-roll brings once the head is there: where an MP4 may keep its index,
/// which a player asks for right after the first bytes.
pub const PREROLL_TAIL: u64 = 2 * 1024 * 1024;

/// Where a pre-roll holds its stream in a file (`have` as `file_ranges` reads it): at its start while
/// any of its first `PREROLL_HEAD` bytes is missing, then at its last `PREROLL_TAIL` bytes. librqbit
/// then fetches the pieces covering from there to at most `PREROLL_HEAD` further, never past the
/// file's end. `None` once the head and the tail are both on disk: nothing is left to bring, so the
/// stream is let go and the torrent pauses (no peers held for nothing).
pub fn preroll_at(
    have: &[u8],
    piece_len: u64,
    total_len: u64,
    file_offset: u64,
    file_len: u64,
) -> Option<u64> {
    let head = file_len.min(PREROLL_HEAD);
    let tail = file_len.saturating_sub(PREROLL_TAIL);
    let ranges = file_ranges(have, piece_len, total_len, file_offset, file_len);
    let head_in = matches!(ranges.first(), Some(&(0, end)) if end >= head);
    let tail_in = matches!(ranges.last(), Some(&(start, end)) if start <= tail && end >= file_len);
    match (head_in, tail_in) {
        (false, _) => Some(0),
        (true, false) => Some(tail),
        (true, true) => None,
    }
}

/// The most a pre-roll of a file brings: the pieces covering its head and its tail, so up to two
/// pieces more at each end (one 16 MiB piece each side of a 32 MiB head is 64 MiB).
pub fn preroll_window(piece_len: u64, file_len: u64) -> u64 {
    (PREROLL_HEAD + PREROLL_TAIL).min(file_len) + 4 * piece_len
}

/// May a pre-roll start: the cache (`used`), the pre-rolls already admitted in this pick
/// (`reserved`) and this one's `window` stay within the limit, so a pre-roll never makes the bridge
/// evict anything.
pub fn preroll_fits(used: u64, reserved: u64, window: u64, limit: u64) -> bool {
    used.saturating_add(reserved).saturating_add(window) <= limit
}

/// A cached torrent eviction must not take: still checking, a file `pinned` says so of, an open
/// read, a pre-roll held on it (the head it is fetching would go with it), or a keep copy under
/// way or waiting for its commit (its source would go).
pub fn evict_pinned(
    checking: bool,
    files_pinned: bool,
    reading: bool,
    prerolling: bool,
    copying: bool,
) -> bool {
    checking || files_pinned || reading || prerolling || copying
}

/// The whole download policy. Warm and keep run to completion with or without a page, except
/// while a watched stream starves (`starved`) or the user holds them; a stream-mode file is
/// fetched only while it is looked at (`active`); a torrent with nothing to fetch is paused (so
/// the bridge never sits seeding), except while a peek read is open (`probing`: librqbit fetches
/// the pieces an open stream asks for, and only a running torrent has peers) and briefly after
/// the page added or opened it. Last in line, a file a page shows next (`FileView::next`) that
/// `may_preroll` is pre-rolled: the torrent runs, nothing is selected for it.
pub fn plan(
    files: &[FileView],
    page_alive: bool,
    recently_touched: bool,
    probing: bool,
    starved: bool,
) -> Plan {
    let mut fetch = Vec::new();
    let mut move_to_keep = Vec::new();
    for (i, f) in files.iter().enumerate() {
        if f.kept {
            continue;
        }
        let wanted = crate::downloads::wanted(f.mode, f.active, f.hold, starved);
        if wanted && !f.complete {
            fetch.push(i);
        }
        if f.mode == Mode::Keep && f.complete {
            move_to_keep.push(i);
        }
    }
    // Just added or touched: stay connected so playback starts fast, unless all is on disk.
    let missing = files.iter().any(|f| !f.complete && !f.kept);
    let run = !fetch.is_empty() || (missing && (probing || (page_alive && recently_touched)));
    let preroll = (0..files.len())
        .filter(|&i| files[i].next && may_preroll(files, i, starved))
        .collect();
    Plan {
        fetch,
        run,
        move_to_keep,
        preroll,
    }
}

/// Is this torrent's cached data off limits to eviction?
pub fn pinned(files: &[FileView]) -> bool {
    files.iter().any(|f| {
        f.active || (f.mode == Mode::Warm && !f.complete) || (f.mode == Mode::Keep && !f.kept)
    })
}

fn pct(s: &str) -> String {
    s.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

impl TorrentEntry {
    /// The magnet anyone may see: the shareable trackers only (`netguard::tracker_shareable`).
    pub fn public_magnet(&self, hash: &str) -> String {
        let open = crate::netguard::shareable_trackers(&self.trackers);
        let mut m = build_magnet(hash, &self.name, &open);
        m += TOLD;
        m += match open.len() == self.trackers.len() && self.has_all_trackers() {
            true => "all",
            false => "part",
        };
        m
    }

    /// Is it certain that no tracker is missing here? A list as long as the bridge stores may have been cut.
    pub fn has_all_trackers(&self) -> bool {
        let all = self.origin.as_ref().and_then(|o| o.all) == Some(true);
        all && self.trackers.len() < crate::netguard::MAX_TRACKERS
    }

    /// Has it, or had it, a tracker that is not on Mote's public list? Such a tracker may be a closed group's, also without the mark of
    /// a private torrent. One that is not stored, or that another Mote held back, counts too, and so does a list as long as the bridge
    /// stores, which may have lost some.
    pub fn own_tracker(&self) -> bool {
        self.trackers.len() >= crate::netguard::MAX_TRACKERS
            || !self
                .trackers
                .iter()
                .all(|t| crate::trackers::is_fallback(t))
            || self.origin.as_ref().and_then(|o| o.all) == Some(false)
    }

    /// It was added (again), and `all` was said of its trackers. "Not all" takes back what the owner vouched for. An entry without a
    /// record gets one in which nobody can tell who brought its files, but for those the owner keeps.
    pub fn tell(&mut self, all: Option<bool>) {
        let files = self.files.iter().enumerate();
        let not_his = files.filter(|(_, f)| f.kept.is_none() && f.mode != Mode::Keep);
        let before = not_his.map(|(i, _)| i as u32).collect();
        let o = self.origin.get_or_insert(Origin {
            before,
            ..Origin::default()
        });
        if all == Some(false) {
            o.vouched.clear();
        }
        if o.all != Some(false) {
            o.all = all.or(o.all);
        }
    }

    /// The owner says that others may have these files, where nobody can tell. What another Mote is known to have asked for stays so.
    #[cfg(feature = "networks")]
    pub fn vouch(&mut self, files: &[u32]) {
        self.tell(None);
        if let Some(o) = &mut self.origin {
            o.vouched.extend(files);
        }
    }

    /// The magnet with every tracker as given: for the owner's own page only.
    pub fn original_magnet(&self, hash: &str) -> String {
        build_magnet(hash, &self.name, &self.trackers)
    }
}

/// `magnet:?xt=urn:btih:<hash>&dn=<name>&tr=<tracker>…`
pub fn build_magnet(hash: &str, name: &str, trackers: &[String]) -> String {
    let mut m = format!("magnet:?xt=urn:btih:{hash}");
    if !name.is_empty() {
        m.push_str("&dn=");
        m.push_str(&pct(name));
    }
    for t in trackers {
        m.push_str("&tr=");
        m.push_str(&pct(t));
    }
    m
}

fn bstr(out: &mut Vec<u8>, s: &[u8]) {
    out.extend_from_slice(s.len().to_string().as_bytes());
    out.push(b':');
    out.extend_from_slice(s);
}

/// A minimal .torrent: the verified info dict plus trackers. This, not whatever the page
/// uploaded, is what gets stored, so nothing written is outside the info-hash's guarantee
/// except tracker URLs.
pub fn torrent_bytes(info: &[u8], trackers: &[String]) -> Vec<u8> {
    let mut o = b"d".to_vec();
    if let Some(first) = trackers.first() {
        bstr(&mut o, b"announce");
        bstr(&mut o, first.as_bytes());
        bstr(&mut o, b"announce-list");
        o.push(b'l');
        for t in trackers {
            o.push(b'l');
            bstr(&mut o, t.as_bytes());
            o.push(b'e');
        }
        o.push(b'e');
    }
    bstr(&mut o, b"info");
    o.extend_from_slice(info);
    o.push(b'e');
    o
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_public_magnet_holds_only_shareable_trackers_and_the_original_all() {
        let e = leak::entry();
        leak::assert_public(&e.public_magnet(leak::HASH));
        let all = e.original_magnet(leak::HASH);
        for t in leak::PRIVATE.iter().chain(leak::PUBLIC.iter()) {
            assert!(all.contains(&pct(t)), "{t}");
        }
    }

    #[test]
    fn what_is_not_known_of_the_trackers_is_said_and_stays_so() {
        let mut e = leak::entry();
        let said = |e: &TorrentEntry| {
            let m = e.public_magnet(leak::HASH);
            if !e.trackers.is_empty() {
                leak::assert_public(&m);
            }
            assert_eq!(m.matches("x.mote=").count(), 1);
            magnet_told(&m)
        };
        assert_eq!(said(&e), Some(false), "no record");
        e.tell(Some(true));
        assert_eq!(said(&e), Some(false), "some are held back");
        e.trackers = leak::PUBLIC.map(String::from).to_vec();
        assert_eq!(said(&e), Some(true));
        let was = std::mem::take(&mut e.trackers);
        assert_eq!(said(&e), Some(true), "it is known to have none");
        e.trackers = was;
        e.tell(None);
        assert!(e.has_all_trackers(), "an id alone takes nothing back");
        e.tell(Some(false));
        e.tell(Some(true));
        assert!(!e.has_all_trackers());
        assert_eq!(said(&e), Some(false));
        #[cfg(feature = "networks")]
        {
            e.origin = None;
            e.vouch(&[0]);
            assert_eq!(said(&e), Some(false), "the owner's word is not knowledge");
        }
        assert!(!e.original_magnet(leak::HASH).contains("x.mote"));

        let m = |w: &str| format!("magnet:?xt=urn:btih:{}&tr=x{w}", leak::HASH);
        assert_eq!(magnet_told(&m("")), None);
        assert_eq!(magnet_told(&m("&x.mote=all")), Some(true));
        assert_eq!(magnet_told(&m("&x.mote=all&x.mote=part")), Some(false));
        assert_eq!(magnet_told(&m("%26x.mote=all")), None);
        let m = librqbit::Magnet::parse(&m("&x.mote=part")).unwrap();
        assert_eq!(m.trackers, ["x"]);
    }

    #[test]
    fn of_an_entry_without_a_record_nobody_can_tell_who_asked_but_for_what_is_kept() {
        let mut e = entry();
        e.files.push(FileEntry {
            mode: Mode::Stream,
            kept: None,
            ..e.files[0].clone()
        });
        let text = serde_json::to_string(&e).unwrap();
        assert!(!text.contains("origin"));
        e.tell(Some(true));
        let o = e.origin.as_mut().unwrap();
        assert_eq!((&o.asked, &o.before), (&[].into(), &[1].into()));
        o.asked.insert(1);
        o.vouched.insert(1);
        e.tell(None);
        assert_eq!(e.origin.as_ref().unwrap().vouched, [1].into());
        e.tell(Some(false));
        assert!(e.origin.as_ref().unwrap().vouched.is_empty(), "taken back");
        let text = serde_json::to_string(&e).unwrap();
        assert_eq!(serde_json::from_str::<TorrentEntry>(&text).unwrap(), e);
        // one that makes no sense, or a newer one, is none
        let text = text.replace("\"all\":false", "\"all\":false,\"new\":1");
        assert_eq!(
            serde_json::from_str::<TorrentEntry>(&text).unwrap().origin,
            None
        );
    }

    fn entry() -> TorrentEntry {
        TorrentEntry {
            name: "Sintel".into(),
            magnet: "magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10".into(),
            trackers: vec![],
            files: vec![FileEntry {
                path: "Sintel/Sintel.mp4".into(),
                length: 10,
                mode: Mode::Keep,
                kept: Some(PathBuf::from("Sintel").join("Sintel.mp4")),
                held: false,
                watched: None,
            }],
            last_used: 5,
            added: 1,
            cached: true,
            seen: None,
            origin: None,
        }
    }

    /// Stream health's numbers (`seen`, `line`) round-trip, and an index a 0.8.0 bridge wrote
    /// (without them) still loads, with none.
    #[test]
    fn health_fields_round_trip_and_an_older_index_loads() {
        let old = br#"{"v":1,"torrents":{"08ada5a7a6183aae1e09d831df6748d566095a10":
            {"name":"Sintel","magnet":"magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10",
             "trackers":[],"files":[{"path":"Sintel/Sintel.mp4","length":10,"mode":"stream"}],
             "lastUsed":5,"added":1,"cached":true}}}"#;
        let Loaded::Ok(i) = parse_index(Some(old)) else {
            panic!("a 0.8.0 index must load")
        };
        assert_eq!(i.line, None);
        assert!(i.torrents.values().all(|e| e.seen.is_none()));
        let bare = serde_json::to_string(&i).unwrap();
        assert!(!bare.contains("seen") && !bare.contains("line"), "{bare}");
        let mut i = i;
        i.line = Some(crate::health::Line {
            peak: 11_744_051,
            at: 7,
        });
        for e in i.torrents.values_mut() {
            e.seen = Some(crate::health::Seen {
                at: 9,
                peak: 1_992_294,
                peers: 31,
                secs: 412,
            });
        }
        let json = serde_json::to_vec(&i).unwrap();
        assert_eq!(parse_index(Some(&json)), Loaded::Ok(i));
    }

    /// A `seen` or `line` this bridge cannot read (a count over u32 from a later version, a
    /// negative number, a string) is dropped alone: the index and every torrent still load.
    #[test]
    fn an_unreadable_health_field_is_dropped_not_the_index() {
        for (seen, line) in [
            (
                r#"{"at":9,"peak":1,"peers":99999999999,"secs":4}"#,
                r#"{"peak":-1,"at":7}"#,
            ),
            (r#""fast""#, r#""slow""#),
            (r#"{"at":9}"#, r#"null"#),
        ] {
            let text = format!(
                r#"{{"v":1,"line":{line},"torrents":{{"08ada5a7a6183aae1e09d831df6748d566095a10":
                {{"name":"Sintel","magnet":"magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10",
                 "trackers":[],"files":[{{"path":"Sintel/Sintel.mp4","length":10,"mode":"stream"}}],
                 "lastUsed":5,"added":1,"cached":true,"seen":{seen}}}}}}}"#
            );
            let Loaded::Ok(i) = parse_index(Some(text.as_bytes())) else {
                panic!("the index must load: {text}")
            };
            assert_eq!(i.line, None);
            assert_eq!(i.torrents.len(), 1);
            assert!(i.torrents.values().all(|e| e.seen.is_none()));
        }
    }

    #[test]
    fn index_roundtrip_and_atomic_save() {
        let dir = std::env::temp_dir().join(format!("mote-test-index-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("index.json");
        let (i, note) = load_index(&path, 1);
        assert_eq!(i, Index::default());
        assert!(note.is_none(), "missing file is a fresh start");
        let mut i = Index::default();
        i.torrents
            .insert("08ada5a7a6183aae1e09d831df6748d566095a10".into(), entry());
        save_index(&path, &i, |f| f.sync_all(), || Some(())).unwrap();
        assert!(!path.with_extension("json.tmp").exists());
        assert_eq!(load_index(&path, 2).0, i);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn index_unusable_is_set_aside_not_deleted() {
        let dir = std::env::temp_dir().join(format!("mote-test-index-bad-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("index.json");
        std::fs::write(&path, b"{ not json").unwrap();
        let (i, note) = load_index(&path, 42);
        assert_eq!(i, Index::default());
        let note = note.unwrap();
        assert!(note.contains("unreadable"));
        // the note goes to the log: the file's name, never the data directory
        assert!(
            note.ends_with("; moved to index.json.unusable-42"),
            "{note}"
        );
        assert!(!path.exists());
        assert_eq!(
            std::fs::read(dir.join("index.json.unusable-42")).unwrap(),
            b"{ not json"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn index_versions_and_shapes() {
        assert!(matches!(parse_index(None), Loaded::Fresh(_)));
        assert!(matches!(
            parse_index(Some(br#"{"v":1,"torrents":{}}"#)),
            Loaded::Ok(_)
        ));
        assert!(matches!(
            parse_index(Some(br#"{"v":2,"torrents":{},"future":1}"#)),
            Loaded::Unusable(w) if w.contains("version 2")
        ));
        assert!(matches!(
            parse_index(Some(br#"{"torrents":{}}"#)),
            Loaded::Unusable(_)
        ));
        assert!(matches!(
            parse_index(Some(br#"{"v":1,"torrents":[]}"#)),
            Loaded::Unusable(_)
        ));
        assert!(
            matches!(
                parse_index(Some(br#"{"v":1,"torrents":{"../x":{"name":"","magnet":"","files":[],"lastUsed":0,"added":0}}}"#)),
                Loaded::Unusable(_)
            ),
            "keys become directory names, so they must be hashes"
        );
        let old = br#"{"v":1,"torrents":{"08ada5a7a6183aae1e09d831df6748d566095a10":{"name":"n","magnet":"m","files":[{"path":"p","length":3}],"lastUsed":0,"added":0}}}"#;
        let Loaded::Ok(i) = parse_index(Some(old)) else {
            panic!()
        };
        let e = &i.torrents["08ada5a7a6183aae1e09d831df6748d566095a10"];
        assert_eq!(e.files[0].mode, Mode::Stream, "mode defaults to stream");
        assert!(!e.cached);
    }

    #[test]
    fn eviction_lru_skips_pinned() {
        let it = |hash, bytes, last_used, pinned| CacheItem {
            hash,
            bytes,
            last_used,
            pinned,
            saving: false,
            asked: Asked::No,
            watched: false,
        };
        let items = [
            it("a", 10, 100, false),
            it("b", 10, 50, true),
            it("c", 10, 70, false),
            it("d", 10, 200, false),
        ];
        assert!(names(&items, 40).is_empty(), "fits");
        assert_eq!(names(&items, 30), vec!["c"], "oldest unpinned");
        assert_eq!(names(&items, 15), vec!["c", "a", "d"]);
        assert_eq!(
            names(&items, 0),
            vec!["c", "a", "d"],
            "pinned survives even over the limit"
        );
        let tie = [it("z", 5, 1, false), it("y", 5, 1, false)];
        assert_eq!(names(&tie, 5), vec!["y"]);
        assert!(names(&[], 0).is_empty());
        // the oldest is being synced: it waits, and no newer one goes for it
        let mut items = [
            it("a", 10, 100, false),
            it("b", 10, 50, false),
            it("c", 10, 70, false),
        ];
        items[1].saving = true;
        assert!(names(&items, 20).is_empty());
        assert_eq!(names(&items, 10), vec!["c"], "still too much");
    }

    // ---- what other Motes asked for ----

    /// A season of three episodes of 25 bytes in pieces of 10: 0-24, 25-49, 50-74, so the third piece is shared by
    /// the first two, and the last one is short.
    #[test]
    fn only_pieces_that_lie_wholly_in_the_cleared_files_go() {
        const EP: [(u64, u64); 3] = [(0, 25), (25, 25), (50, 25)];
        let after = |files: &[(u64, u64)], total, clear: &[u32]| {
            let mut have = vec![0xff];
            let went = clear_lone_pieces(&mut have, 10, total, files, clear);
            let mut gone: Vec<u64> = went
                .iter()
                .flat_map(|(s, e)| s / 10..e.div_ceil(10))
                .collect();
            gone.retain(|p| p * 10 < total);
            let bits = (0..total.div_ceil(10)).filter(|p| have[0] & (0x80 >> p) == 0);
            assert_eq!(gone, bits.collect::<Vec<_>>(), "the ranges are the pieces");
            (gone, file_have(&have, 10, total, files))
        };
        assert_eq!(
            after(&EP, 75, &[1]),
            (vec![3, 4], vec![25, 5, 25]),
            "the middle"
        );
        assert_eq!(
            after(&EP, 75, &[0]),
            (vec![0, 1], vec![5, 25, 25]),
            "the first"
        );
        let last = (vec![5, 6, 7], vec![25, 25, 0]);
        assert_eq!(after(&EP, 75, &[2]), last, "the last, with the short piece");
        // two that lie together have the piece between them for themselves, in any order, named twice
        let two = (vec![0, 1, 2, 3, 4], vec![0, 0, 25]);
        assert_eq!(after(&EP, 75, &[1, 0, 1]), two);
        assert_eq!(
            after(&EP, 75, &[0, 2]).0,
            [0, 1, 5, 6, 7],
            "not the second's"
        );
        assert_eq!(after(&EP, 75, &[0, 1, 2]).1, [0, 0, 0]);
        // shared at both ends; files inside one piece; exactly one piece; an empty file between
        let odd = [
            (0, 14),
            (14, 22),
            (36, 2),
            (38, 2),
            (40, 10),
            (50, 0),
            (50, 10),
        ];
        assert_eq!(after(&odd, 60, &[1]).0, [2]);
        assert_eq!(after(&odd, 60, &[2]).0, [0; 0], "no piece of its own");
        assert_eq!(after(&odd, 60, &[2, 3]).0, [0; 0]);
        assert_eq!(after(&odd, 60, &[1, 2, 3]).0, [2, 3]);
        assert_eq!(after(&odd, 60, &[4]).0, [4]);
        assert_eq!(after(&odd, 60, &[4, 6]).0, [4, 5]);
        assert_eq!(after(&odd, 60, &[5, 9]).0, [0; 0], "empty, and none");
        // whatever is cleared, no other file loses a byte
        for mix in 0..1u32 << odd.len() {
            let clear: Vec<u32> = (0..odd.len() as u32)
                .filter(|i| mix >> i & 1 == 1)
                .collect();
            let (_, left) = after(&odd, 60, &clear);
            for (i, (_, len)) in odd.iter().enumerate() {
                assert!(clear.contains(&(i as u32)) || left[i] == *len);
            }
        }
        assert!(clear_lone_pieces(&mut [0xff], 0, 75, &EP, &[1]).is_empty());
        clear_lone_pieces(&mut [], 10, 75, &EP, &[1]);
    }

    #[test]
    fn what_came_with_a_neighbour_is_not_a_files_own() {
        const EP: [(u64, u64); 3] = [(0, 25), (25, 25), (50, 25)];
        let alone = |have: u8| alone_have(&[have], 10, 75, &EP);
        assert_eq!(alone(0xff), [20, 20, 25]);
        // only the first episode was fetched: the second "has" 5 bytes of its last piece
        assert_eq!(file_have(&[0b1110_0000], 10, 75, &EP), [25, 5, 0]);
        assert_eq!(alone(0b1110_0000), [20, 0, 0]);
        assert_eq!(alone(0b0001_0001), [0, 10, 5]);
        assert_eq!(alone_have(&[0xff], 10, 10, &[(0, 4), (4, 6)]), [0, 0]);
        assert_eq!(alone_have(&[0xff], 0, 75, &EP), [0, 0, 0]);
    }

    fn item(hash: &'static str, bytes: u64, last_used: u64, asked: Asked) -> CacheItem<'static> {
        CacheItem {
            hash,
            bytes,
            last_used,
            pinned: false,
            saving: false,
            asked,
            watched: false,
        }
    }

    /// The pick, where only whole torrents go.
    fn names(items: &[CacheItem], limit: u64) -> Vec<String> {
        let go = pick_evictions(items, limit).into_iter();
        go.inspect(|g| assert!(!g.asked_only))
            .map(|g| g.hash)
            .collect()
    }

    fn go(hash: &str, asked_only: bool) -> Go {
        Go {
            hash: hash.into(),
            asked_only,
        }
    }

    /// The same for `asked_room`.
    fn room_names(items: &[CacheItem], n: &Need) -> Option<Vec<String>> {
        let go = asked_room(items, n)?.into_iter();
        Some(
            go.inspect(|g| assert!(!g.asked_only))
                .map(|g| g.hash)
                .collect(),
        )
    }

    /// `pick_evictions` as it was before anything could be asked for.
    fn before<'a>(items: &[CacheItem<'a>], limit: u64) -> Vec<&'a str> {
        let mut total: u64 = items.iter().map(|i| i.bytes).sum();
        let mut c: Vec<&CacheItem> = items.iter().filter(|i| !i.pinned).collect();
        c.sort_by(|a, b| a.last_used.cmp(&b.last_used).then(a.hash.cmp(b.hash)));
        let mut out = Vec::new();
        for i in c {
            if total <= limit {
                break;
            }
            total -= i.bytes;
            if !i.saving {
                out.push(i.hash);
            }
        }
        out
    }

    /// Every mix of up to six torrents, each one of nine kinds, at several limits.
    fn every_mix(mut look: impl FnMut(&[CacheItem<'static>], u64)) {
        const HASH: [&str; 6] = ["d", "a", "f", "b", "e", "c"];
        const BYTES: [u64; 6] = [7, 20, 3, 11, 5, 16];
        const USED: [u64; 6] = [3, 1, 4, 1, 5, 2];
        for n in 0..=6u32 {
            for mix in 0..9usize.pow(n) {
                let mut items = [item("", 0, 0, Asked::No); 6];
                for (k, i) in items.iter_mut().enumerate().take(n as usize) {
                    let kind = mix / 9usize.pow(k as u32) % 9;
                    let asked = match kind {
                        0..=3 => Asked::No,
                        4 => Asked::Part {
                            bytes: BYTES[k] - 2,
                            alone: BYTES[k] - 2 - k as u64 % 2,
                            run: (k == 2 || k == 3).then_some(USED[k]),
                        },
                        5 | 6 => Asked::Done,
                        _ => Asked::Running { at: USED[k] },
                    };
                    *i = CacheItem {
                        pinned: matches!(kind, 1 | 6 | 8),
                        saving: kind == 2,
                        watched: matches!(kind, 1 | 3 | 4),
                        ..item(HASH[k], BYTES[k], USED[k], asked)
                    };
                }
                for limit in [0, 9, 25] {
                    look(&items[..n as usize], limit);
                }
            }
        }
    }

    #[test]
    fn an_asked_item_never_makes_an_owners_item_go() {
        every_mix(|items, limit| {
            let own: Vec<CacheItem> = items
                .iter()
                .filter_map(|i| match i.asked {
                    Asked::No => Some(*i),
                    Asked::Part { bytes, .. } => Some(CacheItem {
                        bytes: i.bytes - bytes,
                        asked: Asked::No,
                        ..*i
                    }),
                    _ => None,
                })
                .collect();
            let got = pick_evictions(items, limit);
            let whole = |i: &CacheItem| got.contains(&go(i.hash, false));
            let part = |i: &CacheItem| got.contains(&go(i.hash, true));
            let of_own: Vec<&str> = got
                .iter()
                .filter(|g| !g.asked_only && own.iter().any(|o| o.hash == g.hash))
                .map(|g| g.hash.as_str())
                .collect();
            assert_eq!(of_own, before(&own, limit));
            // and what was asked for goes until the whole fits, as far as it can
            let left: u64 = items
                .iter()
                .filter(|i| !whole(i) && !i.saving)
                .map(|i| i.bytes - if part(i) { i.frees() } else { 0 })
                .sum();
            let more = items
                .iter()
                .any(|i| i.frees() > 0 && !i.pinned && !whole(i) && !part(i));
            for i in items.iter().filter(|i| part(i)) {
                assert!(!i.pinned && !whole(i) && !i.all_asked() && i.frees() > 0);
            }
            assert!(left <= limit || !more, "over the limit beside an asked one");
        });
    }

    #[test]
    fn without_asked_items_the_pick_is_todays() {
        every_mix(|items, limit| {
            if items.iter().all(|i| i.asked == Asked::No) {
                assert_eq!(names(items, limit), before(items, limit));
            }
        });
    }

    #[test]
    fn finished_asked_goes_before_running_asked() {
        let items = [
            item("run", 10, 1, Asked::Running { at: 1 }),
            item("new", 10, 9, Asked::Done),
            item("old", 10, 5, Asked::Done),
            item("own", 10, 0, Asked::No),
        ];
        assert!(names(&items, 40).is_empty());
        assert_eq!(names(&items, 39), ["old"], "least recently used");
        assert_eq!(names(&items, 10), ["old", "new", "run"]);
        assert_eq!(names(&items, 9), ["own", "old", "new", "run"]);
    }

    #[test]
    fn running_asked_goes_newest_first() {
        let items = [
            item("first", 10, 9, Asked::Running { at: 1 }),
            item("third", 10, 1, Asked::Running { at: 3 }),
            item("second", 10, 5, Asked::Running { at: 2 }),
        ];
        assert_eq!(names(&items, 20), ["third"]);
        assert_eq!(names(&items, 0), ["third", "second", "first"]);
    }

    #[test]
    fn a_nearly_full_disk_takes_only_what_was_asked_for_and_stops_the_rest() {
        let items = [
            item("own", 90, 1, Asked::No),
            item("done", 10, 5, Asked::Done),
            item("run", 10, 9, Asked::Running { at: 1 }),
            item("begun", 0, 9, Asked::Running { at: 2 }),
        ];
        let pick = |short| {
            let all = pick_for_disk(&items, short).into_iter();
            all.map(|g| g.hash).collect::<Vec<_>>()
        };
        assert!(pick(0).is_empty());
        assert_eq!(pick(1), ["done"]);
        assert_eq!(pick(20), ["done", "run"]);
        assert_eq!(pick(21), ["done", "run", "begun"], "it would only grow");
        assert_eq!(pick(u64::MAX).len(), 3);
        // his own part of a torrent stays
        let part = Asked::Part {
            bytes: 40,
            alone: 30,
            run: None,
        };
        let mixed = [item("mixed", 100, 1, part)];
        assert_eq!(pick_for_disk(&mixed, 60), [go("mixed", true)]);
    }

    #[test]
    fn the_asked_files_of_an_owners_torrent_go_first_and_alone() {
        let part = |bytes, alone, run| Asked::Part { bytes, alone, run };
        // 20 of his and 80 asked for in one torrent, then 80 more of his
        let items = [
            item("mixed", 100, 1, part(80, 80, None)),
            item("own", 80, 2, Asked::No),
        ];
        assert_eq!(pick_evictions(&items, 100), [go("mixed", true)]);
        assert!(pick_evictions(&items, 180).is_empty());
        let his = [go("mixed", false)];
        assert_eq!(
            pick_evictions(&items, 99),
            his,
            "then his own, oldest first"
        );
        // in the order of what was asked for, and one that runs last
        let items = [
            item("mixed", 44, 5, part(40, 40, None)),
            item("run", 14, 1, part(10, 10, Some(1))),
            item("asked", 10, 3, Asked::Done),
        ];
        let all = [go("asked", false), go("mixed", true), go("run", true)];
        assert_eq!(pick_evictions(&items, 67), all[..1]);
        assert_eq!(pick_evictions(&items, 57), all[..2]);
        assert_eq!(pick_evictions(&items, 8), all);
        // files with something of the owner's in them do not go alone
        let held = [item("mixed", 44, 1, part(40, 0, None))];
        assert!(pick_evictions(&held, 4).is_empty());
        // nor one that is in use or still being written
        let mut one = [item("mixed", 44, 1, part(40, 40, None))];
        one[0].saving = true;
        assert!(pick_evictions(&one, 4).is_empty());
        (one[0].saving, one[0].pinned) = (false, true);
        assert!(pick_evictions(&one, 4).is_empty());
        // a wrong count never wraps
        let odd = [item("mixed", 4, 1, part(u64::MAX, u64::MAX, None))];
        assert_eq!(pick_evictions(&odd, 0), [go("mixed", true)]);
    }

    #[test]
    fn being_warmed_does_not_pin_an_asked_item() {
        let files = [
            fv(Mode::Warm, false, false, false),
            fv(Mode::Stream, false, false, false),
        ];
        assert!(pinned(&files));
        assert!(!pinned(&unasked(&files, &[0, 7])));
        assert!(pinned(&unasked(&files, &[1])), "the owner warms it");
    }

    #[test]
    fn a_read_a_check_and_a_keep_copy_still_pin_it() {
        let watched = [fv(Mode::Warm, false, false, true)];
        assert!(pinned(&unasked(&watched, &[0])), "being watched");
        let keep = [fv(Mode::Keep, false, false, false)];
        assert!(pinned(&unasked(&keep, &[0])), "being kept");
        for k in 0..4 {
            assert!(evict_pinned(k == 0, false, k == 1, k == 2, k == 3));
        }
        let mut items = [item("a", 10, 1, Asked::Done)];
        items[0].pinned = true;
        assert!(pick_evictions(&items, 0).is_empty());
    }

    fn need(adds: u64, limit: u64) -> Need<'static> {
        Need {
            hash: "this",
            adds,
            writes: adds,
            asked_fixed: 0,
            own_coming: 0,
            asked_coming: 0,
            limit,
            disk_free: None,
        }
    }

    #[test]
    fn asked_room_never_counts_on_what_the_owner_may_still_want() {
        every_mix(|items, limit| {
            let Some(go) = asked_room(items, &need(4, limit)) else {
                return;
            };
            let of = |i: &CacheItem| go.iter().find(|g| g.hash == i.hash).map(|g| g.asked_only);
            for i in items.iter().filter(|i| of(i).is_some()) {
                assert!(!i.pinned && !i.saving, "in use");
                assert!(i.runs().is_none());
                assert!(of(i) == Some(!i.all_asked()) || (i.asked == Asked::No && i.watched));
            }
            let left: u64 = items
                .iter()
                .map(|i| match of(i) {
                    Some(false) => 0,
                    None if i.runs().is_none() => i.own() + i.frees(),
                    _ => i.own(),
                })
                .sum();
            assert!(left + 4 <= limit, "and then it fits");
        });
    }

    #[test]
    fn a_cache_full_of_what_was_not_watched_has_no_room() {
        let mut items = [item("old", 50, 1, Asked::No), item("new", 50, 2, Asked::No)];
        assert_eq!(room_names(&items, &need(1, 100)), None);
        items[1].watched = true;
        assert_eq!(room_names(&items, &need(1, 100)), Some(vec!["new".into()]));
        assert_eq!(
            room_names(&items, &need(51, 100)),
            None,
            "not enough: nothing is cleared for nothing"
        );
        items[1].pinned = true;
        assert_eq!(room_names(&items, &need(1, 100)), None, "watched again now");
    }

    #[test]
    fn asked_room_clears_finished_asked_first_then_the_oldest_watched_and_no_more_than_needed() {
        let mut items = [
            item("late", 10, 7, Asked::No),
            item("early", 10, 3, Asked::No),
            item("asked", 10, 9, Asked::Done),
            item(
                "mixed",
                10,
                10,
                Asked::Part {
                    bytes: 5,
                    alone: 3,
                    run: None,
                },
            ),
            item("this", 10, 1, Asked::No),
        ];
        for i in &mut items {
            i.watched = true;
        }
        let own = 48; // 2 of `mixed` are asked for but cannot go alone: they come with `asked_fixed`
        let all = [
            go("asked", false),
            go("mixed", true),
            go("early", false),
            go("late", false),
        ];
        let first = |n: usize| Some(all[..n].to_vec());
        let room = |limit| asked_room(&items, &need(5, limit));
        assert_eq!(room(own + 5), first(0));
        assert_eq!(room(own + 4), first(1));
        assert_eq!(room(own - 6), first(2));
        assert_eq!(room(own - 9), first(3));
        assert_eq!(room(own - 28), first(4));
        assert_eq!(room(own - 29), None, "never what is his, never itself");
        // one still being synced counts, but a delete of it would wait for the disk
        let mut one = [item("asked", 10, 9, Asked::Done)];
        one[0].saving = true;
        assert_eq!(asked_room(&one, &need(5, 15)), Some(vec![]));
        assert_eq!(asked_room(&one, &need(5, 14)), None);
    }

    #[test]
    fn two_asked_cannot_together_overrun() {
        let items = [item("runs", 1, 1, Asked::Running { at: 1 })];
        let n = Need {
            asked_fixed: 60, // `runs`, whole
            asked_coming: 59,
            ..need(40, 100)
        };
        assert_eq!(room_names(&items, &n), Some(vec![]));
        assert_eq!(room_names(&items, &Need { adds: 41, ..n }), None);
        assert_eq!(room_names(&items, &Need { own_coming: 1, ..n }), None);
    }

    #[test]
    fn asked_room_keeps_the_disks_margin() {
        let n = |free| Need {
            own_coming: 3,
            asked_coming: 2,
            disk_free: Some(free),
            ..need(10, 100)
        };
        assert_eq!(room_names(&[], &n(DISK_MARGIN + 15)), Some(vec![]));
        assert_eq!(room_names(&[], &n(DISK_MARGIN + 14)), None);
        let done = [item("asked", 1, 1, Asked::Done)];
        assert_eq!(
            room_names(&done, &n(DISK_MARGIN + 14)),
            Some(vec!["asked".into()]),
            "a finished asked one makes room on the disk too"
        );
        let all_there = Need { writes: 0, ..n(0) };
        assert_eq!(room_names(&[], &all_there), Some(vec![]), "writes nothing");
    }

    #[test]
    fn an_unknown_disk_refuses_nothing() {
        assert_eq!(room_names(&[], &need(100, 100)), Some(vec![]));
    }

    #[test]
    fn asked_room_never_wraps() {
        let m = u64::MAX;
        let items = [item("a", m, 1, Asked::No), item("b", m, 1, Asked::Done)];
        let n = Need {
            asked_fixed: m,
            own_coming: m,
            asked_coming: m,
            disk_free: Some(m - 1),
            ..need(m, m - 1)
        };
        assert_eq!(asked_room(&items, &n), None);
    }

    #[test]
    fn only_what_is_known_to_be_watched_may_go() {
        let done = fv(Mode::Warm, true, false, false);
        let two = [done, done];
        assert!(watched_out(&two, &[5, 5], &[true, true]));
        assert!(!watched_out(&two, &[5, 5], &[true, false]), "one was not");
        assert!(!watched_out(&two, &[5, 5], &[true]), "not known");
        assert!(!watched_out(&two, &[5], &[true, true]), "bytes not known");
        assert!(watched_out(&two, &[5, 0], &[true, false]), "not there");
        assert!(!watched_out(&two, &[0, 0], &[true, true]), "nothing there");
        assert!(!watched_out(&[], &[], &[]));
        let not = |f: FileView| assert!(!watched_out(&[done, f], &[5, 5], &[true, true]));
        not(FileView {
            active: true,
            ..done
        });
        not(FileView { next: true, ..done });
        not(FileView {
            hold: Hold::Stopped,
            ..done
        });
        not(fv(Mode::Keep, true, false, false));
        let kept = fv(Mode::Keep, true, true, false);
        assert!(
            watched_out(&[done, kept], &[5, 5], &[true, false]),
            "a kept file is not in the cache"
        );
    }

    #[test]
    fn ranges_from_pieces() {
        // 4 pieces of 10 bytes, total 35 (last piece 5).
        let have = [0b1011_0000u8];
        assert_eq!(
            file_ranges(&have, 10, 35, 0, 35),
            vec![(0, 10), (20, 35)],
            "adjacent pieces merge"
        );
        // File starting mid-piece 0 and ending mid-piece 2.
        assert_eq!(file_ranges(&have, 10, 35, 5, 20), vec![(0, 5), (15, 20)]);
        // File entirely inside a missing piece.
        assert!(file_ranges(&have, 10, 35, 11, 5).is_empty());
        // File entirely inside a present piece.
        assert_eq!(file_ranges(&have, 10, 35, 21, 3), vec![(0, 3)]);
        // Empty file, zero piece length, offset past end, short bitfield.
        assert!(file_ranges(&have, 10, 35, 0, 0).is_empty());
        assert!(file_ranges(&have, 0, 35, 0, 35).is_empty());
        assert!(file_ranges(&have, 10, 35, 40, 5).is_empty());
        assert_eq!(file_ranges(&[], 10, 35, 0, 35), vec![]);
        // Bit order across bytes: piece 8 is the top bit of the second byte.
        let have = [0u8, 0b1000_0000];
        assert_eq!(file_ranges(&have, 4, 40, 30, 10), vec![(2, 6)]);
        // All present.
        assert_eq!(file_ranges(&[0xff, 0xff], 4, 40, 3, 30), vec![(0, 30)]);
    }

    /// A file is complete only with every piece of it in the bitfield, whatever librqbit's own
    /// per-file counter says (it counted one piece twice in a real swarm and reached the length).
    #[test]
    fn a_file_has_only_the_bytes_of_its_verified_pieces() {
        // 4 pieces of 10 bytes, total 35; files: 0..12, 12..30, 30..35
        let files = [(0, 12), (12, 18), (30, 5)];
        assert_eq!(file_have(&[0xf0], 10, 35, &files), vec![12, 18, 5]);
        // piece 1 (bytes 10..20) missing: both files it touches lack exactly their part of it
        assert_eq!(file_have(&[0b1011_0000], 10, 35, &files), vec![10, 10, 5]);
        // one interior piece missing keeps a whole file one piece short of its length
        let big = [(0, 40)];
        assert_eq!(file_have(&[0b1110_0000], 10, 40, &big), vec![30]);
        assert_eq!(file_have(&[0xf0], 10, 40, &big), vec![40]);
        // nothing known (checking, not loaded): no bytes; an empty file and no files
        assert_eq!(file_have(&[], 10, 35, &files), vec![0, 0, 0]);
        assert_eq!(file_have(&[0xff], 10, 35, &[(5, 0)]), vec![0]);
        assert!(file_have(&[0xff], 10, 35, &[]).is_empty());
    }

    #[test]
    fn a_counter_that_ran_ahead_is_loaded_again_once_nobody_reads() {
        let ahead = Counted {
            counter: 100,
            have: 90,
            len: 100,
            selected: true,
        };
        let w = COUNTER_RELOAD_MS;
        // (name, files, readers, last, now, due)
        type Row = (&'static str, Vec<Counted>, bool, Option<u64>, u64, bool);
        let rows: Vec<Row> = vec![
            ("fires", vec![ahead], false, None, 5, true),
            (
                "past the window again",
                vec![ahead],
                false,
                Some(1),
                1 + w,
                true,
            ),
            (
                "counter past the length",
                vec![Counted {
                    counter: 110,
                    ..ahead
                }],
                false,
                None,
                5,
                true,
            ),
            ("not with a reader", vec![ahead], true, None, 5, false),
            (
                "not twice within the window",
                vec![ahead],
                false,
                Some(1),
                w,
                false,
            ),
            (
                "not when complete",
                vec![Counted { have: 100, ..ahead }],
                false,
                None,
                5,
                false,
            ),
            (
                "not when the counter is short",
                vec![Counted {
                    counter: 99,
                    ..ahead
                }],
                false,
                None,
                5,
                false,
            ),
            (
                "not a file librqbit does not fetch",
                vec![Counted {
                    selected: false,
                    ..ahead
                }],
                false,
                None,
                5,
                false,
            ),
            (
                "one such file of several",
                vec![Counted { have: 100, ..ahead }, ahead],
                false,
                None,
                5,
                true,
            ),
            ("no files", vec![], false, None, 5, false),
        ];
        for (name, files, readers, last, now, due) in rows {
            assert_eq!(
                counter_reload_due(&files, readers, last, now),
                due,
                "{name}"
            );
        }
        assert!(counter_ran_ahead(100, 0, 100));
        assert!(!counter_ran_ahead(0, 0, 0), "an empty file is complete");
    }

    #[test]
    fn a_kept_files_pieces_are_cleared_with_the_ones_it_shares() {
        // 4 pieces of 10 bytes, total 35 (the last piece 5), all verified.
        let clear = |off, len| {
            let mut have = [0b1111_0000u8];
            clear_file_pieces(&mut have, 10, 35, off, len);
            have[0]
        };
        // inside: piece 1 alone
        assert_eq!(clear(10, 10), 0b1011_0000);
        // starting and ending mid-piece: both boundary pieces go
        assert_eq!(clear(5, 20), 0b0001_0000);
        // the last, short piece
        assert_eq!(clear(30, 5), 0b1110_0000);
        assert_eq!(clear(28, 7), 0b1100_0000);
        // within one piece
        assert_eq!(clear(21, 3), 0b1101_0000);
        // empty, past the end, no pieces at all: nothing
        assert_eq!(clear(12, 0), 0b1111_0000);
        assert_eq!(clear(40, 5), 0b1111_0000);
        let mut have = [0xffu8];
        clear_file_pieces(&mut have, 0, 35, 0, 35);
        assert_eq!(have, [0xff]);
        // a short bitfield: what it has
        clear_file_pieces(&mut [], 10, 35, 0, 35);
        // across bytes: piece 8 is the top bit of the second byte
        let mut have = [0xff, 0xff];
        clear_file_pieces(&mut have, 4, 40, 30, 4);
        assert_eq!(have, [0xfe, 0x7f], "pieces 7 and 8");
        // and the cleared file then has nothing verified
        let mut have = [0b1111_0000u8];
        clear_file_pieces(&mut have, 10, 35, 5, 20);
        assert!(file_ranges(&have, 10, 35, 5, 20).is_empty());
        assert_eq!(file_ranges(&have, 10, 35, 25, 10), vec![(5, 10)]);
    }

    fn fv(mode: Mode, complete: bool, kept: bool, active: bool) -> FileView {
        FileView {
            mode,
            complete,
            kept,
            active,
            hold: Hold::None,
            next: false,
        }
    }

    #[test]
    fn plan_stream_only_while_watched() {
        let files = [
            fv(Mode::Stream, false, false, true),
            fv(Mode::Stream, false, false, false),
        ];
        let p = plan(&files, true, false, false, false);
        assert_eq!(p.fetch, vec![0]);
        assert!(p.run);
        // `active` already folds in the page and the lease (viewers::file_active): a watched file
        // is fetched even when the page's other signs of life are late
        let p = plan(&files, false, false, false, false);
        assert_eq!(p.fetch, vec![0]);
        let idle = [fv(Mode::Stream, false, false, false)];
        let p = plan(&idle, false, true, false, false);
        assert!(p.fetch.is_empty() && !p.run, "nobody looking: paused");
        let p = plan(
            &[fv(Mode::Stream, true, false, true)],
            true,
            false,
            false,
            false,
        );
        assert!(
            p.fetch.is_empty() && !p.run,
            "complete and watched: nothing to fetch, nothing to upload"
        );
        let p = plan(&idle, true, true, false, false);
        assert!(p.fetch.is_empty() && p.run, "just opened: stay connected");
        let p = plan(
            &[fv(Mode::Stream, true, false, false)],
            true,
            true,
            false,
            false,
        );
        assert!(!p.run, "everything on disk: no peers needed");
    }

    #[test]
    fn plan_a_peek_runs_without_selecting_anything() {
        let p = plan(
            &[fv(Mode::Stream, false, false, false)],
            true,
            false,
            true,
            false,
        );
        assert!(p.fetch.is_empty(), "a peek never selects a file");
        assert!(p.run, "its stream needs peers");
        let p = plan(
            &[fv(Mode::Stream, true, false, false)],
            true,
            false,
            true,
            false,
        );
        assert!(!p.run, "all on disk: a peek reads from disk");
        let p = plan(
            &[fv(Mode::Stream, false, false, false)],
            false,
            false,
            false,
            false,
        );
        assert!(!p.run && p.fetch.is_empty(), "nothing wanted: paused");
    }

    #[test]
    fn plan_warm_and_keep_run_without_page_then_stop() {
        let files = [
            fv(Mode::Warm, false, false, false),
            fv(Mode::Keep, false, false, false),
            fv(Mode::Stream, false, false, false),
        ];
        let p = plan(&files, false, false, false, false);
        assert_eq!(p.fetch, vec![0, 1]);
        assert!(p.run);
        let done = [
            fv(Mode::Warm, true, false, false),
            fv(Mode::Keep, true, false, false),
        ];
        let p = plan(&done, false, false, false, false);
        assert!(
            p.fetch.is_empty() && !p.run,
            "paused when done: never a seeder"
        );
        assert_eq!(p.move_to_keep, vec![1]);
        let p = plan(
            &[fv(Mode::Keep, true, true, true)],
            true,
            true,
            false,
            false,
        );
        assert!(p.fetch.is_empty() && p.move_to_keep.is_empty());
    }

    #[test]
    fn plan_holds_and_a_starved_stream() {
        let held = |mode, active, hold| FileView {
            hold,
            ..fv(mode, false, false, active)
        };
        let files = [
            fv(Mode::Stream, false, false, true),
            fv(Mode::Warm, false, false, false),
            held(Mode::Keep, false, Hold::Parked),
        ];
        let p = plan(&files, true, false, false, false);
        assert_eq!(p.fetch, vec![0, 1], "parked keep waits");
        let p = plan(&files, true, false, false, true);
        assert_eq!(p.fetch, vec![0], "starved: only the watched file");
        let p = plan(
            &[held(Mode::Keep, true, Hold::Parked)],
            true,
            false,
            false,
            true,
        );
        assert_eq!(p.fetch, vec![0], "a parked file plays");
        let p = plan(
            &[held(Mode::Stream, true, Hold::Stopped)],
            true,
            false,
            false,
            false,
        );
        assert!(p.fetch.is_empty() && !p.run, "stopped: nothing fetched");
        let p = plan(
            &[held(Mode::Warm, false, Hold::None)],
            false,
            false,
            false,
            true,
        );
        assert!(
            !p.run,
            "a warm torrent alone pauses for a starved stream elsewhere"
        );
    }

    fn next(mode: Mode, complete: bool) -> FileView {
        FileView {
            next: true,
            ..fv(mode, complete, false, false)
        }
    }

    #[test]
    fn plan_pre_rolls_last() {
        let stream = fv(Mode::Stream, false, false, false);
        // no page shows anything next: as before
        let p = plan(&[stream], true, false, false, false);
        assert!(p.preroll.is_empty() && !p.runs());
        // a paused torrent a page shows next: it runs, nothing is selected (only the held
        // stream's head arrives), and it is no reason to start it after an error
        let p = plan(
            &[next(Mode::Stream, false), stream],
            true,
            false,
            false,
            false,
        );
        assert_eq!(p.preroll, vec![0]);
        assert!(p.fetch.is_empty(), "never a whole file");
        assert!(!p.run && p.runs(), "runs for the pre-roll only");
        // without a page in touch too: the lease is the page
        let p = plan(&[next(Mode::Stream, false)], false, false, false, false);
        assert_eq!(p.preroll, vec![0]);
        // complete or kept: nothing to do
        let p = plan(&[next(Mode::Stream, true)], true, false, false, false);
        assert!(p.preroll.is_empty() && !p.runs());
        let kept = FileView {
            kept: true,
            ..next(Mode::Keep, true)
        };
        let p = plan(&[kept], true, false, false, false);
        assert!(p.preroll.is_empty() && !p.runs());
        // fetched in full by its mode: warm/keep keep their own rules, no pre-roll beside them
        let p = plan(&[next(Mode::Warm, false)], false, false, false, false);
        assert_eq!((p.fetch, p.preroll), (vec![0], vec![]));
        // watched: the player reads it (and stream first stops every pre-roll: `preroll_allowed`)
        let watched = FileView {
            active: true,
            ..next(Mode::Stream, false)
        };
        let p = plan(&[watched], true, false, false, false);
        assert_eq!((p.fetch, p.preroll), (vec![0], vec![]));
        // the user's hold on any file of the torrent: never started for a pre-roll
        for hold in [Hold::Stopped, Hold::Parked] {
            let held = FileView {
                hold,
                ..fv(Mode::Warm, false, false, false)
            };
            let p = plan(
                &[next(Mode::Stream, false), held],
                true,
                false,
                false,
                false,
            );
            assert!(p.preroll.is_empty() && !p.runs(), "{hold:?}");
            let own = FileView {
                hold,
                ..next(Mode::Stream, false)
            };
            let p = plan(&[own], true, false, false, false);
            assert!(p.preroll.is_empty() && !p.runs(), "{hold:?}");
        }
        // a pre-roll beside a real reason to run changes nothing of that reason
        let p = plan(
            &[
                next(Mode::Stream, false),
                fv(Mode::Warm, false, false, false),
            ],
            false,
            false,
            false,
            false,
        );
        assert_eq!((p.fetch, p.preroll, p.run), (vec![1], vec![0], true));
        // and it is no reason to pin the cache, or to call it watched
        assert!(!pinned(&[next(Mode::Stream, false)]));
        // a file the plan does not hold
        assert!(!may_preroll(&[stream], 1, false));
    }

    /// A bitfield of `n` pieces with `has(piece)` set.
    fn bits(n: u64, has: impl Fn(u64) -> bool) -> Vec<u8> {
        let mut b = vec![0u8; n.div_ceil(8) as usize];
        for p in (0..n).filter(|&p| has(p)) {
            b[(p / 8) as usize] |= 0x80 >> (p % 8);
        }
        b
    }

    #[test]
    fn a_pre_roll_holds_the_head_then_the_tail() {
        const MIB: u64 = 1024 * 1024;
        let pl = 4 * MIB;
        // one 100 MiB file in 4 MiB pieces: the head is pieces 0..8
        let total = 100 * MIB;
        let n = total.div_ceil(pl);
        assert_eq!(
            preroll_at(&bits(n, |_| false), pl, total, 0, total),
            Some(0)
        );
        let head = bits(n, |p| p < 8);
        assert_eq!(
            preroll_at(&head, pl, total, 0, total),
            Some(total - PREROLL_TAIL)
        );
        // one piece of the head missing: still at the start
        let gap = bits(n, |p| p < 8 && p != 7);
        assert_eq!(preroll_at(&gap, pl, total, 0, total), Some(0));
        // pieces past the head alone do not count
        assert_eq!(
            preroll_at(&bits(n, |p| p >= 1), pl, total, 0, total),
            Some(0)
        );
        // a file starting part way into a piece: its head ends in piece 8
        let (off, len) = (3 * MIB, 90 * MIB);
        let t2 = off + len + 5 * MIB;
        let n2 = t2.div_ceil(pl);
        assert_eq!(preroll_at(&bits(n2, |p| p < 8), pl, t2, off, len), Some(0));
        assert_eq!(
            preroll_at(&bits(n2, |p| p < 9), pl, t2, off, len),
            Some(len - PREROLL_TAIL)
        );
        // a file smaller than the head: its head is all of it, so it is held at the start until
        // complete (and a complete file is never pre-rolled)
        let small = 10 * MIB;
        let n3 = small.div_ceil(pl);
        assert_eq!(
            preroll_at(&bits(n3, |p| p < 2), pl, small, 0, small),
            Some(0)
        );
        assert_eq!(preroll_at(&bits(n3, |_| true), pl, small, 0, small), None);
        // the last file, ending in a short last piece: the tail window ends at the file's end
        let (off4, len4) = (50 * MIB, 41 * MIB + 7);
        let t4 = off4 + len4;
        let n4 = t4.div_ceil(pl);
        let head4 = bits(n4, |p| (12..=20).contains(&p));
        assert_eq!(
            preroll_at(&head4, pl, t4, off4, len4),
            Some(len4 - PREROLL_TAIL)
        );
        // a file between the head and the head plus the tail: the tail starts inside the head
        let mid = PREROLL_HEAD + MIB;
        let n5 = mid.div_ceil(pl);
        assert_eq!(
            preroll_at(&bits(n5, |p| p < 8), pl, mid, 0, mid),
            Some(mid - PREROLL_TAIL)
        );
        // head and tail both on disk: nothing left, the stream is let go
        let both = bits(n, |p| p < 8 || p >= (total - PREROLL_TAIL) / pl);
        assert_eq!(preroll_at(&both, pl, total, 0, total), None);
        // the tail alone is no head
        let tail_only = bits(n, |p| p >= (total - PREROLL_TAIL) / pl);
        assert_eq!(preroll_at(&tail_only, pl, total, 0, total), Some(0));
        // the tail's first piece missing: held at the tail
        let gap = bits(n, |p| p < 8 || p > (total - PREROLL_TAIL) / pl);
        assert_eq!(
            preroll_at(&gap, pl, total, 0, total),
            Some(total - PREROLL_TAIL)
        );
        // the short last piece of the last file counts for its tail
        let all4 = bits(n4, |p| (12..=20).contains(&p) || p == n4 - 1);
        assert_eq!(preroll_at(&all4, pl, t4, off4, len4), None);
        // nothing known (no pieces, an empty file)
        assert_eq!(preroll_at(&[], 0, 0, 0, 0), Some(0));
    }

    #[test]
    fn a_pre_roll_fits_the_cache_or_does_not_start() {
        const MIB: u64 = 1024 * 1024;
        // the window: head and tail, the pieces around them at worst; a small file at most itself
        assert_eq!(preroll_window(16 * 1024, 1 << 40), 34 * MIB + 64 * 1024);
        assert_eq!(preroll_window(16 * MIB, 1 << 40), 34 * MIB + 64 * MIB);
        assert_eq!(preroll_window(MIB, 10 * MIB), 14 * MIB);
        let w = preroll_window(4 * MIB, 1 << 40);
        let limit = 1000 * MIB;
        assert!(preroll_fits(0, 0, w, limit));
        assert!(preroll_fits(limit - w, 0, w, limit), "exactly at the limit");
        assert!(!preroll_fits(limit - w + 1, 0, w, limit), "one byte over");
        // the ones admitted before it in the same pick count
        assert!(preroll_fits(limit - 2 * w, w, w, limit));
        assert!(!preroll_fits(limit - 2 * w, w + 1, w, limit));
        // a cache already over its limit starts none
        assert!(!preroll_fits(limit + 1, 0, 0, limit));
        assert!(
            !preroll_fits(u64::MAX, u64::MAX, u64::MAX, limit),
            "never wraps"
        );
    }

    #[test]
    fn a_torrent_holding_a_pre_roll_is_never_evicted() {
        assert!(!evict_pinned(false, false, false, false, false));
        assert!(
            evict_pinned(false, false, false, true, false),
            "its head would go"
        );
        for (c, f, r) in [
            (true, false, false),
            (false, true, false),
            (false, false, true),
        ] {
            assert!(evict_pinned(c, f, r, false, false));
            assert!(evict_pinned(c, f, r, true, false));
        }
    }

    /// 0.8.1: a torrent with a keep copy under way (or waiting for its commit) is not evicted,
    /// whatever else holds: its cache file is the copy's source.
    #[test]
    fn a_torrent_with_a_keep_copy_in_flight_is_never_evicted() {
        assert!(evict_pinned(false, false, false, false, true));
        for (c, f, r, p) in [
            (true, false, false, false),
            (false, true, false, false),
            (false, false, true, true),
        ] {
            assert!(evict_pinned(c, f, r, p, true));
        }
    }

    #[test]
    fn held_is_written_only_when_true() {
        let mut e = entry();
        let s = serde_json::to_string(&e).unwrap();
        assert!(!s.contains("held"));
        e.files[0].held = true;
        let s = serde_json::to_string(&e).unwrap();
        assert!(s.contains(r#""held":true"#));
        let back: TorrentEntry = serde_json::from_str(&s).unwrap();
        assert!(back.files[0].held);
        let Loaded::Ok(i) = parse_index(Some(br#"{"v":1,"torrents":{"08ada5a7a6183aae1e09d831df6748d566095a10":{"name":"n","magnet":"m","files":[{"path":"p","length":3}],"lastUsed":0,"added":0}}}"#)) else {
            panic!()
        };
        assert!(!i.torrents["08ada5a7a6183aae1e09d831df6748d566095a10"].files[0].held);
    }

    #[test]
    fn pinning() {
        assert!(!pinned(&[fv(Mode::Stream, false, false, false)]));
        assert!(
            pinned(&[fv(Mode::Stream, false, false, true)]),
            "being watched"
        );
        assert!(
            pinned(&[fv(Mode::Warm, false, false, false)]),
            "being warmed"
        );
        assert!(
            !pinned(&[fv(Mode::Warm, true, false, false)]),
            "warm and done"
        );
        assert!(
            pinned(&[fv(Mode::Keep, true, false, false)]),
            "keep not moved yet"
        );
        assert!(
            !pinned(&[fv(Mode::Keep, true, true, false)]),
            "kept: not in cache"
        );
    }

    #[test]
    fn magnets() {
        let m = build_magnet(
            "08ada5a7a6183aae1e09d831df6748d566095a10",
            "Sintel & co",
            &["udp://tracker.opentrackr.org:1337".into()],
        );
        assert_eq!(m, "magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel%20%26%20co&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337");
        assert_eq!(build_magnet("ab", "", &[]), "magnet:?xt=urn:btih:ab");
    }

    #[test]
    fn torrent_bytes_shape() {
        let info = b"d4:name1:xe";
        assert_eq!(torrent_bytes(info, &[]), b"d4:infod4:name1:xee".to_vec());
        assert_eq!(
            torrent_bytes(info, &["u1".into(), "u2".into()]),
            b"d8:announce2:u113:announce-listll2:u1el2:u2ee4:infod4:name1:xee".to_vec()
        );
    }

    #[test]
    fn modes_parse() {
        assert_eq!(Mode::parse("warm"), Some(Mode::Warm));
        assert_eq!(Mode::parse("keep"), Some(Mode::Keep));
        assert_eq!(Mode::parse("stream"), Some(Mode::Stream));
        assert_eq!(Mode::parse("Keep"), None);
        assert!(is_hex_hash("08ada5a7a6183aae1e09d831df6748d566095a10"));
        assert!(!is_hex_hash("08ADA5A7A6183AAE1E09D831DF6748D566095A10"));
    }
}

/// A torrent whose trackers hold every kind that must never leave the owner, for the tests of
/// every route that answers with an index entry.
#[cfg(test)]
pub(crate) mod leak {
    use super::*;
    pub const PUBLIC: [&str; 3] = [
        "udp://tracker.example.org:1337/announce",
        "http://open.example.net/announce.php",
        "udp://93.184.216.34:6969",
    ];
    /// Each carries the marker `SECRET` or a private address: none may be seen by others.
    pub const PRIVATE: [&str; 7] = [
        "https://user:SECRET@tracker.example.org/announce",
        "https://tracker.example.org/SECRET/announce",
        "https://tracker.example.org/announce?passkey=SECRET",
        "udp://192.168.1.20:6969",
        "http://10.0.0.5/announce",
        "udp://nas:6969",
        "http://localhost:8080/announce",
    ];
    pub const HASH: &str = "08ada5a7a6183aae1e09d831df6748d566095a10";
    pub fn entry() -> TorrentEntry {
        TorrentEntry {
            name: "Public Domain Film".into(),
            magnet: String::new(),
            trackers: PRIVATE
                .iter()
                .zip(PUBLIC.iter().chain(PUBLIC.iter()).chain(PUBLIC.iter()))
                .flat_map(|(a, b)| [a.to_string(), b.to_string()])
                .collect(),
            files: vec![FileEntry {
                path: "f.mkv".into(),
                length: 1,
                mode: Mode::Stream,
                kept: None,
                held: false,
                watched: None,
            }],
            last_used: 0,
            added: 1,
            cached: false,
            seen: None,
            origin: None,
        }
    }
    /// Nothing private in `text`, and every public tracker there.
    pub fn assert_public(text: &str) {
        assert!(!text.contains("SECRET"), "{text}");
        for p in ["192.168.1.20", "10.0.0.5", "nas%3A", "localhost"] {
            assert!(!text.contains(p), "{p} in {text}");
        }
        for t in PUBLIC {
            assert!(text.contains(&pct(t)), "{t} missing from {text}");
        }
    }
}
