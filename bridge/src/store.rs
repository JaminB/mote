//! The cache at run time: glues the librqbit session, the index and the two directories
//! together. Decisions live in `cache.rs` and `paths.rs`; this file only carries them out.

use crate::{
    api::now,
    cache::{
        build_magnet, clear_file_pieces, file_ranges, load_index, pick_evictions, pinned, plan,
        save_index, torrent_bytes, CacheItem, FileEntry, FileView, Index, Mode, TorrentEntry,
        PAGE_TIMEOUT_SECS, READ_GRACE_SECS,
    },
    downloads::{self, Facts, Hold},
    paths::{join_inside, keep_rel_path, torrent_names_ok, Dirs},
    App,
};
use librqbit::{
    api::TorrentIdOrHash, dht::Id20, torrent_from_bytes, AddTorrent, AddTorrentOptions,
    AddTorrentResponse, ManagedTorrent, ManagedTorrentState,
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    net::SocketAddr,
    path::{Path, PathBuf},
    pin::Pin,
    str::FromStr,
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    task::{Context, Poll},
};
use tokio::io::{AsyncRead, ReadBuf};

pub type Handle = Arc<ManagedTorrent>;

/// An error the HTTP layer turns into a status code.
#[derive(Debug)]
pub enum Fail {
    BadRequest(String),
    NotFound(String),
    Conflict(String),
    Upstream(String),
    Internal(String),
    /// Background work that waits (a stream plays, or everything is stopped): 503.
    Busy(String),
}

/// A magnet whose metadata is being fetched from peers, for "fetching now".
pub struct Resolving {
    id: u64,
    pub hash: String,
    pub name: String,
    pub since: u64,
    pub background: bool,
}

/// Takes a resolve off the list however its future ends (done, failed, timed out, dropped).
struct ResolvingGuard<'a> {
    store: &'a Store,
    id: u64,
}

impl Drop for ResolvingGuard<'_> {
    fn drop(&mut self) {
        self.store
            .resolving
            .lock()
            .unwrap()
            .retain(|r| r.id != self.id);
    }
}

pub struct Store {
    pub dirs: Dirs,
    /// False with `--no-cache` (or when another bridge holds the directories): a temp dir
    /// wiped on exit, only `stream` mode, everything dropped when no page is connected.
    pub persistent: bool,
    /// The cache limit in bytes (the page may change it: settings `cacheLimit`).
    limit: AtomicU64,
    index_path: PathBuf,
    pub index: Mutex<Index>,
    dirty: AtomicBool,
    /// Serialises structural changes (add, mode, move, evict, delete). A request takes it only
    /// through `ops_owned` + `to_end` (`with_ops`); the tick, start-up and tracker upkeep, which are
    /// tasks of their own, lock it directly.
    pub ops: Arc<tokio::sync::Mutex<()>>,
    activity: Mutex<HashMap<(Id20, usize), Arc<Activity>>>,
    /// Bytes fetched from peers in earlier live periods of this run (librqbit resets on pause).
    fetched_base: Mutex<HashMap<Id20, u64>>,
    /// Held files that were watched when paused (`Hold::Stopped`); the index's `held` alone means
    /// `Parked`. Memory only: after a restart every surviving hold is parked.
    stopped: Mutex<HashSet<(String, usize)>>,
    pub resolving: Mutex<Vec<Resolving>>,
    next_resolve: AtomicU64,
    rates: Mutex<downloads::Rates>,
    /// What this run learned about tracker URLs: which librqbit may use, which to ask again.
    seen: Mutex<crate::trackers::Seen>,
    /// Torrents loaded in this run with the public fallback trackers (none of their own usable),
    /// and which they were given.
    fallback: Mutex<HashMap<String, Vec<String>>>,
    /// Trackers a load could not decide on (not checked yet in this run): checked by
    /// `tracker_upkeep`, never under `ops`, which wakes on `upkeep`.
    to_ask: Mutex<Vec<String>>,
    pub upkeep: tokio::sync::Notify,
    /// When each torrent librqbit stopped with an error may be started again.
    retry: Mutex<ErrorRetry>,
    /// Torrents taken out of the session and not loaded again: their load failed (their pieces wait
    /// on disk), or their pieces could not be put back (kept here). `tick` tries again
    /// (`load_unloaded`), and any load of one puts its pieces back first (`ensure_loaded`).
    unloaded: Mutex<HashMap<String, Removed>>,
}

/// The first wait after a restart from an error, doubled after each one up to `RETRY_MAX`, and
/// forgotten once a torrent went `RETRY_FORGET` without a restart.
const RETRY_FIRST: std::time::Duration = std::time::Duration::from_secs(30);
const RETRY_MAX: std::time::Duration = std::time::Duration::from_secs(600);
const RETRY_FORGET: std::time::Duration = std::time::Duration::from_secs(1200);

/// Why librqbit stopped a torrent, as far as a restart cares.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Why {
    /// The disk (or the user's quota) is full: nothing changes until the user frees space.
    DiskFull,
    Other,
}

/// librqbit's error text (`torrent_error`: its error chain, `{e:?}`) read for a full disk. By the
/// words, and by the OS's own error number for this OS only (`windows`: `cfg!(windows)`): Windows'
/// 112 is a full disk, Linux's 112 is "host is down". Windows says `(os error 112)` after a localised
/// message; Linux, macOS and Android write through `pwritev` and say `ENOSPC: No space left on
/// device`, or `No space left on device (os error 28)` past 2 GiB on a 32-bit system.
pub fn classify_error(text: &str, windows: bool) -> Why {
    let t = text.to_ascii_lowercase();
    let words = [
        "enospc",
        "edquot",
        "no space left",
        "not enough space",
        "quota exceeded",
    ];
    let nums: &[&str] = if windows {
        // ERROR_DISK_FULL, ERROR_HANDLE_DISK_FULL, ERROR_DISK_QUOTA_EXCEEDED
        &["(os error 112)", "(os error 39)", "(os error 1295)"]
    } else {
        &["(os error 28)"]
    };
    if words.iter().chain(nums).any(|w| t.contains(w)) {
        Why::DiskFull
    } else {
        Why::Other
    }
}

/// Who wants an errored torrent started again: the bridge itself (a lease, warm, keep: every tick),
/// or the user (a play, a resume, resume all).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Asked {
    Auto,
    User,
}

/// What `ErrorRetry::take` decides for a torrent in librqbit's error state.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Retry {
    /// Start it again now (counted).
    Now,
    /// Its backoff has not run out yet.
    Wait,
    /// Not by itself: a disk still full, or a start that would check every piece. A play or a
    /// resume starts it. Decided afresh each time, never stored.
    GiveUp,
}

/// Restarts of torrents in librqbit's error state, per torrent: the first at once, then no sooner
/// than 30 s after the last, doubling up to 10 min, so an error that stays does not spin. The bridge
/// restarts one by itself only when that is cheap (its verified pieces are on disk) and the disk was
/// not full; the user's play or resume always may, once the backoff allows. Also the backoff of a
/// kept file that could not be moved (keyed `<hash>/<file>`). Memory only.
#[derive(Default)]
pub struct ErrorRetry {
    /// key -> (the last try, the wait before the next)
    last: HashMap<String, (std::time::Instant, std::time::Duration)>,
    /// Torrents whose "not by itself" was already said, until they are started again.
    said: HashSet<String>,
    /// Torrents a user's play or resume found within their backoff, and until when that ask
    /// stands: a start once the backoff ran out counts as the user's, whoever asks (the bridge's own
    /// tick, two seconds later, if the torrent is still wanted), within one more backoff period.
    /// Later, or once it was seen running, the ask is old and the bridge's own rules apply again.
    user_waits: HashMap<String, std::time::Instant>,
}

impl ErrorRetry {
    /// May `key` be tried again now (its backoff ran out, or it has none)?
    fn ready(&self, key: &str, now: std::time::Instant) -> bool {
        self.last
            .get(key)
            .is_none_or(|&(at, wait)| now.saturating_duration_since(at) >= wait)
    }

    /// How long until `key` may be tried again (zero when it may now).
    pub fn left(&self, key: &str, now: std::time::Instant) -> std::time::Duration {
        self.last
            .get(key)
            .map_or(std::time::Duration::ZERO, |&(at, wait)| {
                wait.saturating_sub(now.saturating_duration_since(at))
            })
    }

    /// Did a user ask for `hx` while it waited (`take`), and does that ask still stand at `now`?
    fn user_waits(&self, hx: &str, now: std::time::Instant) -> bool {
        self.user_waits.get(hx).is_some_and(|&until| now <= until)
    }

    /// Count a try of `key` now: the next waits 30 s, then twice as long each time.
    fn record(&mut self, key: &str, now: std::time::Instant) {
        let wait = match self.last.get(key) {
            Some(&(at, wait)) if now.saturating_duration_since(at) < RETRY_FORGET => {
                (wait * 2).min(RETRY_MAX)
            }
            _ => RETRY_FIRST,
        };
        self.last.insert(key.to_string(), (now, wait));
    }

    /// May `hx` (in librqbit's error state with `why`) be started again now? `cheap`: a resume
    /// file of the right length is on disk, so a start checks a sample of pieces, not all of them.
    /// `Now` is counted.
    pub fn take(
        &mut self,
        hx: &str,
        now: std::time::Instant,
        why: Why,
        cheap: bool,
        asked: Asked,
    ) -> Retry {
        if !self.ready(hx, now) {
            if let (Asked::User, Some(&(at, wait))) = (asked, self.last.get(hx)) {
                // honoured by a start within one backoff period after the backoff ends
                self.user_waits.insert(hx.to_string(), at + wait + wait);
            }
            return Retry::Wait;
        }
        let stands = self.user_waits(hx, now);
        self.user_waits.remove(hx);
        let asked = if stands { Asked::User } else { asked };
        if asked == Asked::Auto && (why == Why::DiskFull || !cheap) {
            return Retry::GiveUp;
        }
        self.record(hx, now);
        self.said.remove(hx);
        Retry::Now
    }

    /// Whether "not by itself" is still to be said for `hx` (true once per error).
    pub fn say_once(&mut self, hx: &str) -> bool {
        self.said.insert(hx.to_string())
    }

    /// `record`, unless `key` is within its backoff already: a try the caller counted itself
    /// (`load_unloaded`) is not counted twice.
    fn record_once(&mut self, key: &str, now: std::time::Instant) {
        if self.ready(key, now) {
            self.record(key, now);
        }
    }

    /// `hx` is seen running (not in error): a later error is said again (`say_once`), and an ask
    /// made while it waited is used up.
    fn running(&mut self, hx: &str) {
        self.said.remove(hx);
        self.user_waits.remove(hx);
    }

    /// One key's count goes (a kept file that moved after all).
    fn forget_one(&mut self, key: &str) {
        self.last.remove(key);
    }

    /// A torrent forgotten or its data dropped: its count, and its kept files' counts, go.
    pub fn forget(&mut self, hx: &str) {
        let files = format!("{hx}/");
        self.last.retain(|k, _| k != hx && !k.starts_with(&files));
        self.said.remove(hx);
        self.user_waits.remove(hx);
    }
}

/// Parsed torrent metadata from a stored info dict.
pub struct Meta {
    pub hash: Id20,
    pub name: String,
    /// (path components, length)
    pub files: Vec<(Vec<String>, u64)>,
    /// `private=1`: the torrent may be announced only to its own trackers (BEP 27).
    pub private: bool,
}

pub fn parse_info(info: &[u8]) -> Result<Meta, String> {
    let tb = torrent_bytes(info, &[]);
    let t = torrent_from_bytes(&tb).map_err(|e| format!("bad torrent: {e}"))?;
    let hash = t.info_hash;
    let private = t.info.data.private;
    let v = t
        .info
        .data
        .validate()
        .map_err(|e| format!("bad torrent: {e}"))?;
    let name = v.name().map(|n| n.into_owned()).unwrap_or_default();
    let files = v
        .iter_file_details()
        .map(|d| (d.filename.to_vec(), d.len))
        .collect();
    Ok(Meta {
        hash,
        name,
        files,
        private,
    })
}

/// Raw info dict and announce URLs of a .torrent file.
fn split_torrent(bytes: &[u8]) -> Result<(Vec<u8>, Vec<String>), String> {
    let t = torrent_from_bytes(bytes).map_err(|e| format!("bad torrent: {e}"))?;
    let trackers = t
        .iter_announce()
        .filter_map(|b| std::str::from_utf8(b.as_ref()).ok().map(str::to_string))
        .collect();
    Ok((t.info.raw_bytes.as_ref().to_vec(), trackers))
}

fn display_paths(meta: &Meta) -> Vec<String> {
    let multi = meta.files.len() > 1;
    meta.files
        .iter()
        .map(|(parts, _)| {
            let mut p = parts.clone();
            if multi {
                p.insert(0, meta.name.clone()); // match WebTorrent: multi-file paths start with the torrent name
            }
            p.join("/")
        })
        .collect()
}

fn rel_of(parts: &[String]) -> PathBuf {
    parts.iter().collect()
}

/// Rename, or copy then delete when the directories are on different volumes; into the cache
/// (a kept file moved back): straight to its place, librqbit's empty file there replaced, and the
/// torrent checked in full after.
fn move_file(src: &Path, dst: &Path) -> std::io::Result<()> {
    move_file_by(src, dst, |a, b| std::fs::rename(a, b), copy_file)
}

fn copy_file(a: &Path, b: &Path) -> std::io::Result<()> {
    std::fs::copy(a, b).map(|_| ())
}

/// A copy to a file made by this copy only (`create_new`): a file already at `b` (the user's,
/// named like a part) is never written over, and the error says `AlreadyExists`.
fn copy_new(a: &Path, b: &Path) -> std::io::Result<()> {
    let mut from = std::fs::File::open(a)?;
    let mut to = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(b)?;
    std::io::copy(&mut from, &mut to)?;
    to.sync_all()
}

/// Moves one file into the keep directory, only if its place is still free: two names that
/// differ only in case are one file on most keep volumes, and the second must not replace the first
/// (it is tried again later, under another name). The bridge runs its two steps apart
/// (`keep_first`, `keep_copy`), to record a part file only when one is made.
#[cfg(test)]
fn move_to_free(src: &Path, dst: &Path) -> std::io::Result<()> {
    keep_move_by(
        src,
        dst,
        |a, b| std::fs::rename(a, b),
        copy_new,
        |a, b| std::fs::hard_link(a, b),
    )
}

/// The keep move's two steps as one, the rename, the copy and the hard link given (a test makes
/// them fail); no part is recorded.
#[cfg(test)]
fn keep_move_by(
    src: &Path,
    dst: &Path,
    rename: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
    copy: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
    link: impl Fn(&Path, &Path) -> std::io::Result<()>,
) -> std::io::Result<()> {
    if keep_first(src, dst, rename, &link)? {
        return Ok(());
    }
    keep_copy_over(src, dst, &keep_part_path(dst), false, copy, link).result
}

fn taken() -> std::io::Error {
    std::io::Error::new(
        std::io::ErrorKind::AlreadyExists,
        "its place in the keep directory was taken",
    )
}

/// The last step of a copy into the keep directory, by what a hard link of the part to its place
/// answered: a link never replaces a file that appeared there during a long copy (a rename does,
/// on Windows and Unix alike).
#[derive(Debug, PartialEq, Eq)]
enum Final {
    /// Linked: the part goes, the file stays.
    Placed,
    /// Something is there now: the name is taken (tried again later under another).
    Taken,
    /// This volume has no hard links (FAT, exFAT, some network shares): renamed if still free.
    NoLinks,
}

fn final_step(linked: &std::io::Result<()>) -> Final {
    match linked {
        Ok(()) => Final::Placed,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Final::Taken,
        Err(_) => Final::NoLinks,
    }
}

/// Puts `from` at `dst` without replacing anything there (`final_step`): a hard link, then `from`
/// goes (if it cannot, the link goes again and `from` stays); on a volume without hard links a
/// rename, only into a place still free (a writer racing in between the look and the rename is
/// not caught there). `Ok(false)`: neither worked (another volume): nothing changed.
fn put_without_replacing(
    from: &Path,
    dst: &Path,
    link: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
    rename: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
) -> std::io::Result<bool> {
    match final_step(&link(from, dst)) {
        Final::Placed => {
            std::fs::remove_file(from).inspect_err(|_| {
                let _ = std::fs::remove_file(dst);
            })?;
            Ok(true)
        }
        Final::Taken => Err(taken()),
        Final::NoLinks if dst.exists() => Err(taken()),
        Final::NoLinks => Ok(rename(from, dst).is_ok()),
    }
}

/// Puts a whole part file in its place without replacing anything there; the part is gone
/// afterwards either way.
fn place_part(
    part: &Path,
    dst: &Path,
    link: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
) -> std::io::Result<()> {
    let r = put_without_replacing(part, dst, link, |a, b| std::fs::rename(a, b)).and_then(|ok| {
        ok.then_some(())
            .ok_or_else(|| std::io::Error::other("the copy could not be put in its place"))
    });
    let _ = std::fs::remove_file(part);
    r
}

/// `move_file`, the rename and the copy given (a test makes them fail): a rename, else a copy to
/// its place (librqbit's empty file there replaced). A copy that fails (a full disk), or whose
/// source cannot be deleted after it, takes its copy away again: the file stays whole where it was.
/// Into the keep directory nothing is ever replaced: `keep_first`, then `keep_copy_over`.
fn move_file_by(
    src: &Path,
    dst: &Path,
    rename: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
    copy: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
) -> std::io::Result<()> {
    if let Some(p) = dst.parent() {
        std::fs::create_dir_all(p)?;
    }
    if dst.exists() {
        std::fs::remove_file(dst)?;
    }
    if rename(src, dst).is_ok() {
        return Ok(());
    }
    copy(src, dst).inspect_err(|_| {
        let _ = std::fs::remove_file(dst);
    })?;
    std::fs::remove_file(src).inspect_err(|_| {
        let _ = std::fs::remove_file(dst);
    })
}

/// A keep move's first step: into a free place, on one volume (`put_without_replacing`).
/// `Ok(false)`: another volume, a copy is needed (`keep_copy`); no part file is made before then.
fn keep_first(
    src: &Path,
    dst: &Path,
    rename: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
    link: impl Fn(&Path, &Path) -> std::io::Result<()>,
) -> std::io::Result<bool> {
    if let Some(p) = dst.parent() {
        std::fs::create_dir_all(p)?;
    }
    if dst.exists() {
        return Err(taken());
    }
    put_without_replacing(src, dst, &link, rename)
}

/// What a keep copy came to, and whether its copy step found a file at the part's name that it did
/// not make (`copy_new` refused it): that file is someone else's, and must not stay recorded. Only
/// the copy step sets `refused`; a place taken meanwhile (`place_part`) says `AlreadyExists` too,
/// but the part there is the bridge's own.
#[derive(Debug)]
struct Copied {
    result: std::io::Result<()>,
    refused: bool,
}

/// A keep move across volumes: a copy to the part file (`keep_part_path`), linked into place when
/// whole (`place_part`), then the cache's copy goes.
fn keep_copy(
    src: &Path,
    dst: &Path,
    copy: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
    link: impl Fn(&Path, &Path) -> std::io::Result<()>,
) -> Copied {
    let to = keep_part_path(dst);
    if let Err(e) = copy(src, &to) {
        // a part name already there is someone else's file: left alone
        let refused = e.kind() == std::io::ErrorKind::AlreadyExists;
        if !refused {
            let _ = std::fs::remove_file(&to);
        }
        return Copied {
            result: Err(e),
            refused,
        };
    }
    let result = place_part(&to, dst, &link).and_then(|()| {
        std::fs::remove_file(src).inspect_err(|_| {
            let _ = std::fs::remove_file(dst);
        })
    });
    Copied {
        result,
        refused: false,
    }
}

/// `keep_copy`, a part file at `part` removed first when the record holds it (`leftover`): the
/// bridge's own, from a crash or a removal that failed. One the record does not hold is not
/// touched (`copy_new` refuses it).
fn keep_copy_over(
    src: &Path,
    dst: &Path,
    part: &Path,
    leftover: bool,
    copy: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
    link: impl Fn(&Path, &Path) -> std::io::Result<()>,
) -> Copied {
    if leftover {
        match remove_part_file(part) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                return Copied {
                    result: Err(e),
                    refused: false,
                };
            }
            _ => {}
        }
    }
    keep_copy(src, dst, copy, link)
}

/// The end of the names the bridge copies to (`keep_part_path`).
const KEEP_PART: &str = ".mote-part";

/// Where a copy to `dst` is written until it is whole: `.<name>.mote-part` beside it.
fn keep_part_path(dst: &Path) -> PathBuf {
    let name = dst
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    dst.with_file_name(format!(".{name}{KEEP_PART}"))
}

/// Is this a name `keep_part_path` makes? Only those are the bridge's own in the keep directory;
/// every other file there is the user's.
fn is_keep_part(name: &std::ffi::OsStr) -> bool {
    name.to_str().is_some_and(|n| {
        n.len() > 1 + KEEP_PART.len() && n.starts_with('.') && n.ends_with(KEEP_PART)
    })
}

/// A part file is about to be created at `p` (a copy across volumes): it is recorded, once.
/// Whether it was recorded already: a file there is then the bridge's own leftover (a crash, or a
/// removal that failed), to be removed before the copy.
fn record_part(record: &mut Vec<PathBuf>, p: &Path) -> bool {
    let had = record.iter().any(|x| x == p);
    if !had {
        record.push(p.to_path_buf());
    }
    had
}

/// After a copy: its entry leaves the record only once its file is known gone (or not ours: `Copied::refused`).
fn settle_part(record: &mut Vec<PathBuf>, p: &Path, gone: bool) {
    if gone {
        record.retain(|x| x != p);
    }
}

/// The places of kept files: never a part to remove, whatever their name.
fn kept_places(keep: &Path, index: &Index) -> HashSet<PathBuf> {
    index
        .torrents
        .values()
        .flat_map(|e| e.files.iter())
        .filter_map(|f| join_inside(keep, f.kept.as_ref()?))
        .collect()
}

/// The start sweep over the record (`Index::parts`): what is left of it. A recorded part inside
/// the keep directory, named as the bridge names them and no kept file's place, is removed
/// (`remove`); its entry goes once it is gone (removed, or not there), and stays when the removal
/// failed. One outside the keep directory (`--keep-dir` changed) is not touched and stays. One that
/// is not a part (a kept file's place, another name) is not touched and leaves the record.
fn sweep_record(
    keep: &Path,
    record: &[PathBuf],
    kept: &HashSet<PathBuf>,
    mut remove: impl FnMut(&Path) -> std::io::Result<()>,
) -> Vec<PathBuf> {
    let mut left = Vec::new();
    for p in record {
        if !p.starts_with(keep) {
            left.push(p.clone());
            continue;
        }
        if kept.contains(p) || !p.file_name().is_some_and(is_keep_part) {
            continue;
        }
        match remove(p) {
            Ok(()) => logln!("cache: removed a copy into the keep directory cut off part way"),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => {
                elogln!("cache: removing a copy cut off part way: {e}");
                left.push(p.clone());
            }
        }
    }
    left
}

/// `sweep_record`'s removal on disk: a regular file only, never a link or a folder.
fn remove_part_file(p: &Path) -> std::io::Result<()> {
    let m = std::fs::symlink_metadata(p)?;
    if !m.file_type().is_file() {
        return Err(std::io::Error::other("not a regular file"));
    }
    std::fs::remove_file(p)
}

/// At start, after the listener is bound and before `housekeeping` (whose first tick may move a
/// keep file): part files a quit or a crash left, by the record (`sweep_record`). No folder is
/// listed.
pub async fn sweep_parts_at_start(app: Arc<App>) {
    // nothing records a part before the tick starts: an empty record needs no lock
    if !app.store.persistent || app.store.index.lock().unwrap().parts.is_empty() {
        return;
    }
    let _g = app.store.ops.lock().await;
    let (record, kept) = {
        let idx = app.store.index.lock().unwrap();
        (idx.parts.clone(), kept_places(&app.store.dirs.keep, &idx))
    };
    if record.is_empty() {
        return;
    }
    let keep = app.store.dirs.keep.clone();
    let left =
        tokio::task::spawn_blocking(move || sweep_record(&keep, &record, &kept, remove_part_file))
            .await;
    if let Ok(left) = left {
        app.store.index.lock().unwrap().parts = left;
        app.store.mark_dirty();
        app.store.save();
    }
}

/// Reading activity of one file, for "is it being played" and "cache versus peers".
#[derive(Default)]
pub struct Activity {
    pub readers: AtomicUsize,
    /// Requests that have the torrent's handle but have not registered their reader yet
    /// (`Opening`): a handle they hold must not be taken away meanwhile.
    pub opening: AtomicUsize,
    /// Open peek reads (`?peek=1`): reading inside a file for tags and covers. They keep the
    /// torrent connected while open but never make the file count as looked at.
    pub peekers: AtomicUsize,
    pub last: AtomicU64,
    /// Bytes served that were already verified on disk when asked for.
    pub from_disk: AtomicU64,
    /// Bytes served only after waiting for peers to deliver them.
    pub from_peers: AtomicU64,
    pub waiting: AtomicBool,
    pub last_from_peers: AtomicBool,
}

/// Counts a request in `Activity::opening` from before it asks for the handle until it is
/// dropped (its reader registered, or the request failed or was cancelled).
pub struct Opening(Arc<Activity>);

impl Opening {
    pub fn new(act: &Arc<Activity>) -> Self {
        act.opening.fetch_add(1, Ordering::SeqCst);
        Opening(act.clone())
    }
}

impl Drop for Opening {
    fn drop(&mut self) {
        self.0.opening.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Activity {
    /// An open read, an open peek, or a request between taking the handle and registering its
    /// reader. `opening` is read first: a request registers its reader before it drops
    /// `Opening` (SeqCst), so a check that finds `opening` at zero sees the reader that request
    /// registered.
    pub fn in_use(&self) -> bool {
        self.in_use_then(|| {})
    }

    /// `in_use`, with `between` run after `opening` is read and before the counts are: where a
    /// request may hand over from `Opening` to its reader (the test runs it there).
    fn in_use_then(&self, between: impl FnOnce()) -> bool {
        let opening = self.opening.load(Ordering::SeqCst) > 0;
        between();
        opening
            || self.readers.load(Ordering::SeqCst) > 0
            || self.peekers.load(Ordering::SeqCst) > 0
    }

    pub fn reading(&self, t: u64) -> bool {
        self.readers.load(Ordering::Relaxed) > 0
            || t.saturating_sub(self.last.load(Ordering::Relaxed)) < READ_GRACE_SECS
    }
}

/// Counts bytes as "from disk" unless the read had to wait (librqbit's stream only waits
/// when the piece is not on disk yet).
pub struct Tracked<R> {
    inner: R,
    act: Arc<Activity>,
    waited: bool,
    always_disk: bool,
    peek: bool,
}

impl<R> Tracked<R> {
    pub fn new(inner: R, act: Arc<Activity>, always_disk: bool) -> Self {
        act.readers.fetch_add(1, Ordering::SeqCst);
        act.last.store(now(), Ordering::Relaxed);
        Tracked {
            inner,
            act,
            waited: false,
            always_disk,
            peek: false,
        }
    }

    /// A peek read: counted apart, and it never moves `last` (the read grace is for players).
    pub fn new_peek(inner: R, act: Arc<Activity>, always_disk: bool) -> Self {
        act.peekers.fetch_add(1, Ordering::SeqCst);
        Tracked {
            inner,
            act,
            waited: false,
            always_disk,
            peek: true,
        }
    }
}

impl<R: AsyncRead + Unpin> AsyncRead for Tracked<R> {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        let before = buf.filled().len();
        let this = &mut *self;
        match Pin::new(&mut this.inner).poll_read(cx, buf) {
            Poll::Pending => {
                if !this.always_disk {
                    this.waited = true;
                    this.act.waiting.store(true, Ordering::Relaxed);
                }
                Poll::Pending
            }
            Poll::Ready(r) => {
                let n = (buf.filled().len() - before) as u64;
                if n > 0 {
                    let peers = this.waited && !this.always_disk;
                    let c = if peers {
                        &this.act.from_peers
                    } else {
                        &this.act.from_disk
                    };
                    c.fetch_add(n, Ordering::Relaxed);
                    this.act.last_from_peers.store(peers, Ordering::Relaxed);
                }
                this.waited = false;
                this.act.waiting.store(false, Ordering::Relaxed);
                if !this.peek {
                    this.act.last.store(now(), Ordering::Relaxed);
                }
                Poll::Ready(r)
            }
        }
    }
}

impl<R> Drop for Tracked<R> {
    fn drop(&mut self) {
        if self.peek {
            self.act.peekers.fetch_sub(1, Ordering::Relaxed);
        } else {
            self.act.readers.fetch_sub(1, Ordering::Relaxed);
            self.act.last.store(now(), Ordering::Relaxed);
        }
        self.act.waiting.store(false, Ordering::Relaxed);
    }
}

fn hex(id: Id20) -> String {
    id.as_string()
}

/// A loaded torrent's state, as the bridge decides on it. librqbit checks a torrent's data first
/// (`Checking`) and then starts it unless it was added or restored paused (`will_run`: the paused
/// flag, set before the check starts). `Errored` is librqbit's error state, and the empty state it
/// passes through between two others (never seen from outside; counted as an error, as before).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Run {
    Checking { will_run: bool },
    Paused,
    Live,
    Errored,
}

impl Run {
    /// From librqbit's state and its paused flag (`ManagedTorrent::is_paused`).
    fn from_parts(s: &ManagedTorrentState, paused: bool) -> Run {
        match s {
            ManagedTorrentState::Initializing(_) => Run::Checking { will_run: !paused },
            ManagedTorrentState::Paused(_) => Run::Paused,
            ManagedTorrentState::Live(_) => Run::Live,
            ManagedTorrentState::Error(_) | ManagedTorrentState::None => Run::Errored,
        }
    }

    /// The name the page sees (`/t/{hash}`, `/events`, the download list).
    pub fn name(self) -> &'static str {
        match self {
            Run::Checking { .. } => "checking",
            Run::Paused => "paused",
            Run::Live => "live",
            Run::Errored => "error",
        }
    }

    /// Does it run, or will it once its check ends? (A handle librqbit restored after a hard kill
    /// checks its data first.)
    pub fn runs(self) -> bool {
        matches!(self, Run::Live | Run::Checking { will_run: true })
    }

    /// Paused or live: `apply` brings it in line, and eviction may drop it. One checking its data
    /// or in error is left alone (an errored one is restarted by `apply`, never evicted).
    pub fn settled(self) -> bool {
        matches!(self, Run::Paused | Run::Live)
    }
}

impl From<&librqbit::TorrentStatsState> for Run {
    fn from(s: &librqbit::TorrentStatsState) -> Run {
        use librqbit::TorrentStatsState as S;
        match s {
            S::Initializing { paused } => Run::Checking { will_run: !paused },
            S::Paused => Run::Paused,
            S::Live => Run::Live,
            S::Error => Run::Errored,
        }
    }
}

/// A loaded torrent's state. The paused flag is read first, on its own: the two are behind the
/// same lock, and reading it while holding it for the state can deadlock once a writer waits.
pub fn run_of(h: &ManagedTorrent) -> Run {
    let paused = h.is_paused();
    h.with_state(|s| Run::from_parts(s, paused))
}

impl Store {
    pub fn limit(&self) -> u64 {
        self.limit.load(Ordering::Relaxed)
    }

    pub fn set_limit(&self, n: u64) {
        self.limit.store(n, Ordering::Relaxed)
    }

    pub fn new(dirs: Dirs, persistent: bool, limit: u64) -> Store {
        let index_path = dirs.data.join("index.json");
        let (index, note) = load_index(&index_path, now());
        if let Some(n) = note {
            elogln!("cache: {n}; starting with an empty index");
        }
        Store {
            dirs,
            persistent,
            limit: AtomicU64::new(limit),
            index_path,
            index: Mutex::new(index),
            dirty: AtomicBool::new(false),
            ops: Default::default(),
            activity: Default::default(),
            fetched_base: Default::default(),
            stopped: Default::default(),
            resolving: Default::default(),
            next_resolve: AtomicU64::new(0),
            rates: Default::default(),
            seen: Default::default(),
            fallback: Default::default(),
            to_ask: Default::default(),
            upkeep: tokio::sync::Notify::new(),
            retry: Default::default(),
            unloaded: Default::default(),
        }
    }

    fn hold(&self, hx: &str, i: usize, held: bool) -> Hold {
        if !held {
            Hold::None
        } else if self.stopped.lock().unwrap().contains(&(hx.to_string(), i)) {
            Hold::Stopped
        } else {
            Hold::Parked
        }
    }

    /// Record a hold in the index (`held`) and, for `Stopped`, in memory.
    fn set_hold(&self, hx: &str, i: usize, h: Hold) {
        let key = (hx.to_string(), i);
        if h == Hold::Stopped {
            self.stopped.lock().unwrap().insert(key);
        } else {
            self.stopped.lock().unwrap().remove(&key);
        }
        if let Some(e) = self.index.lock().unwrap().torrents.get_mut(hx) {
            if let Some(f) = e.files.get_mut(i) {
                if f.held != (h != Hold::None) {
                    f.held = h != Hold::None;
                    self.mark_dirty();
                }
            }
        }
    }

    /// Mode changes, dropped data and deleted kept files end the user's hold on those files.
    fn clear_holds(&self, hx: &str, files: &[usize]) {
        for &i in files {
            self.set_hold(hx, i, Hold::None);
        }
    }

    fn info_path(&self, hex: &str) -> PathBuf {
        self.dirs.data.join("torrents").join(format!("{hex}.info"))
    }

    pub fn torrent_dir(&self, hex: &str) -> PathBuf {
        self.dirs.cache.join(hex)
    }

    /// A part file about to be copied (`Index::parts`), recorded on disk before the copy starts.
    /// Whether it was recorded already (`record_part`): a file there is the bridge's own leftover.
    /// An error when the index could not be written (also for a part recorded in memory by an
    /// earlier try whose save failed): then no copy may start, or a crash part way would leave a
    /// part no record names, whose name `copy_new` refuses for ever.
    fn note_part(&self, p: &Path) -> std::io::Result<bool> {
        let had = record_part(&mut self.index.lock().unwrap().parts, p);
        if !had || self.dirty.load(Ordering::Relaxed) {
            self.mark_dirty();
            self.save_now()?;
        }
        Ok(had)
    }

    /// That copy ended: its entry goes once its part is gone, or when the copy step found a file
    /// there it did not make (`refused`, `settle_part`). That one is saved at once, as `note_part`
    /// is: a crash must not leave someone else's file recorded.
    fn part_done(&self, p: &Path, refused: bool) {
        let gone =
            std::fs::symlink_metadata(p).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound);
        settle_part(&mut self.index.lock().unwrap().parts, p, gone || refused);
        self.mark_dirty();
        if refused {
            self.save();
        }
    }

    /// A torrent taken out whose load failed, or whose pieces could not be put back: left for the
    /// tick (`load_unloaded`), not before its backoff, which starts at this first failure.
    fn unload_again(&self, out: Removed) {
        let now = std::time::Instant::now();
        self.retry
            .lock()
            .unwrap()
            .record_once(&load_key(&out.hx), now);
        self.unloaded.lock().unwrap().insert(out.hx.clone(), out);
    }

    pub fn mark_dirty(&self) {
        self.dirty.store(true, Ordering::Relaxed);
    }

    pub fn save(&self) {
        if let Err(e) = self.save_now() {
            elogln!("cache: could not write the index: {e}");
        }
    }

    /// `save`, its error given back (still dirty then, to be tried again).
    fn save_now(&self) -> std::io::Result<()> {
        if !self.dirty.swap(false, Ordering::Relaxed) {
            return Ok(());
        }
        let snapshot = self.index.lock().unwrap().clone();
        save_index(&self.index_path, &snapshot).inspect_err(|_| self.mark_dirty())
    }

    pub fn touch(&self, hex: &str) {
        if let Some(e) = self.index.lock().unwrap().torrents.get_mut(hex) {
            e.last_used = now();
            self.mark_dirty();
        }
    }

    pub fn activity(&self, id: Id20, idx: usize) -> Arc<Activity> {
        self.activity
            .lock()
            .unwrap()
            .entry((id, idx))
            .or_default()
            .clone()
    }

    /// Any open read of the torrent, peeks included: its files are in use.
    pub fn any_readers(&self, id: Id20) -> bool {
        self.activity
            .lock()
            .unwrap()
            .iter()
            .any(|((h, _), a)| *h == id && a.in_use())
    }

    /// `any_readers`, but not counting one request of file `own` that holds an `Opening` (the
    /// caller itself, under `ops`): may the handle be replaced for that request?
    pub fn readers_besides(&self, id: Id20, own: Option<usize>) -> bool {
        self.activity.lock().unwrap().iter().any(|((h, i), a)| {
            if *h != id {
                return false;
            }
            if Some(*i) != own {
                return a.in_use();
            }
            a.opening.load(Ordering::SeqCst) > 1
                || a.readers.load(Ordering::SeqCst) > 0
                || a.peekers.load(Ordering::SeqCst) > 0
        })
    }

    /// Any player reading anything (peeks are not players): what an update waits for.
    pub fn any_players(&self) -> bool {
        self.activity
            .lock()
            .unwrap()
            .values()
            .any(|a| a.readers.load(Ordering::Relaxed) > 0)
    }

    /// Per-file serving stats for the SSE stream.
    pub fn serving(&self, id: Id20) -> serde_json::Map<String, Value> {
        let t = now();
        let mut m = serde_json::Map::new();
        for ((h, i), a) in self.activity.lock().unwrap().iter() {
            if *h != id || !a.reading(t) {
                continue;
            }
            m.insert(
                i.to_string(),
                json!({
                    "readers": a.readers.load(Ordering::Relaxed),
                    "fromDisk": a.from_disk.load(Ordering::Relaxed),
                    "fromPeers": a.from_peers.load(Ordering::Relaxed),
                    "waiting": a.waiting.load(Ordering::Relaxed),
                    "source": if a.last_from_peers.load(Ordering::Relaxed) { "peers" } else { "disk" },
                }),
            );
        }
        m
    }

    pub fn fetched(&self, h: &ManagedTorrent) -> u64 {
        let base = self
            .fetched_base
            .lock()
            .unwrap()
            .get(&h.info_hash())
            .copied()
            .unwrap_or(0);
        base + h.live().map_or(0, |l| l.stats_snapshot().fetched_bytes)
    }

    /// Kept file on disk, if it is still there.
    pub fn kept_path(&self, f: &FileEntry) -> Option<PathBuf> {
        let p = join_inside(&self.dirs.keep, f.kept.as_ref()?)?;
        p.is_file().then_some(p)
    }

    /// File `idx` of `hx`, kept and on disk, as the index says now (a play that waited for `ops`
    /// asks again: a keep move may have ended meanwhile).
    pub fn kept_path_of(&self, hx: &str, idx: usize) -> Option<PathBuf> {
        let f = self.entry(hx)?.files.get(idx)?.clone();
        self.kept_path(&f)
    }

    pub fn entry(&self, hex: &str) -> Option<TorrentEntry> {
        self.index.lock().unwrap().torrents.get(hex).cloned()
    }
}

fn fail_internal(e: impl ToString) -> Fail {
    Fail::Internal(e.to_string())
}

async fn pause(app: &App, h: &Handle) {
    let f = app.store.fetched(h);
    if app.session.pause(h).await.is_ok() {
        app.store
            .fetched_base
            .lock()
            .unwrap()
            .insert(h.info_hash(), f);
        // librqbit cannot change a loaded torrent's trackers: one whose trackers changed while it
        // ran gets them now that it stopped (`tracker_upkeep` loads it again).
        let hx = hex(h.info_hash());
        if let Some(e) = app.store.entry(&hx) {
            if reload_of(app, &hx, h, &e.trackers) != crate::trackers::Reload::Keep {
                app.store.upkeep.notify_one();
            }
        }
    }
}

/// Takes a torrent out of the session and deletes its data (evicted, deleted, or dropped with
/// `--no-cache`). One whose data stays is taken out by `take_out`.
async fn drop_from_session(app: &App, id: Id20) {
    app.store.fallback.lock().unwrap().remove(&hex(id));
    if let Some(h) = app.session.get(TorrentIdOrHash::Hash(id)) {
        let f = app.store.fetched(&h);
        app.store.fetched_base.lock().unwrap().insert(id, f);
        if let Err(e) = app.session.delete(TorrentIdOrHash::Hash(id), true).await {
            elogln!("cache: removing {}: {e:#}", hex(id));
        }
    }
}

/// What a torrent taken out of the session (`take_out`) keeps of its verified pieces.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Resume {
    /// What librqbit holds of them (`resume_data`), else its resume file on disk, read before the
    /// delete takes it (`resume_source`): while it still checks, or after an error.
    Keep,
    /// None: its next load checks every piece (its data moved, or it is not loaded again).
    Discard,
}

/// A torrent taken out of the session with its data left in place, and the verified pieces it
/// kept (`Resume`). librqbit 9.1 deleted its resume file (`<hash>.bitv`) with the handle, and
/// without one every byte is hashed again on its next load (tens of GB, when the trackers of
/// many torrents changed): `load` or `park` puts them back, `discard` says none are wanted.
#[must_use = "a torrent taken out loses its verified pieces unless loaded, parked or discarded"]
#[derive(Debug)]
struct Removed {
    hx: String,
    resume: Option<Vec<u8>>,
}

/// Takes a torrent out of the session, its data left where it is: the only caller of
/// `session.delete(_, false)` (a test keeps it so). With `Resume::Keep` its verified pieces are
/// taken first, for the `Removed` finisher to put back. The caller holds `ops`.
async fn take_out(
    session: &Arc<librqbit::Session>,
    store: &Store,
    id: Id20,
    resume: Resume,
) -> Removed {
    let resume = match resume {
        Resume::Keep => {
            let dump = resume_data(session, id);
            // Only when librqbit has none in memory (checking, or in error): the file it last
            // wrote, which the delete below removes. A paused or live one's memory is newer.
            let on_disk = || {
                let len = session
                    .get(TorrentIdOrHash::Hash(id))?
                    .with_metadata(|m| m.lengths().piece_bitfield_bytes())
                    .ok()?;
                let file = std::fs::read(resume_path(&store.dirs.cache, &hex(id))).ok();
                Some((file, len))
            };
            match dump {
                Some(d) => Some(d),
                None => on_disk().and_then(|(file, len)| resume_source(None, file, len)),
            }
        }
        Resume::Discard => None,
    };
    store.fallback.lock().unwrap().remove(&hex(id));
    if let Some(h) = session.get(TorrentIdOrHash::Hash(id)) {
        let f = store.fetched(&h);
        store.fetched_base.lock().unwrap().insert(id, f);
        if let Err(e) = session.delete(TorrentIdOrHash::Hash(id), false).await {
            elogln!("cache: removing {}: {e:#}", hex(id));
        }
    }
    Removed {
        hx: hex(id),
        resume,
    }
}

impl Removed {
    /// Its resume file back, if it kept any pieces: whether it was put.
    async fn put(&self, cache: &Path) -> std::io::Result<bool> {
        match &self.resume {
            Some(d) => put_resume_off(cache, &self.hx, d).await.map(|()| true),
            None => Ok(false),
        }
    }

    /// Left out of the session, loaded again when next asked for; its verified pieces wait for
    /// it on disk. Ones that could not be written stay in memory, in `unloaded` (`Store::unloaded`),
    /// where the next load, or the tick, puts them.
    async fn park(self, cache: &Path, unloaded: &Mutex<HashMap<String, Removed>>) {
        if let Err(err) = self.put(cache).await {
            elogln!("cache: resume data of {}: {err}", self.hx);
            unloaded.lock().unwrap().insert(self.hx.clone(), self);
        }
    }

    /// Loaded again at once (paused), its verified pieces put back first; librqbit still checks
    /// a sample of them. Not loaded at all while its pieces cannot be put back (the load would hash
    /// every byte). Either failure leaves it in `Store::unloaded`, for `tick` to try again; a load
    /// that failed leaves its pieces parked on disk for that.
    async fn load(self, app: &App) -> Result<Handle, Fail> {
        let hx = self.hx.clone();
        let load = ensure_loaded(app, &hx, true, vec![]);
        match self.load_by(&app.store.dirs.cache, load).await {
            Ok(h) => Ok(h),
            Err(Unloaded::NotPut(out, e)) => {
                elogln!("cache: resume data of {hx}: {e}; loading it later");
                app.store.unload_again(out);
                Err(Fail::Internal(format!("resume data not written: {e}")))
            }
            Err(Unloaded::Failed(out, e)) => {
                app.store.unload_again(out);
                Err(e)
            }
        }
    }

    /// `load`, with the load itself given (a test loads into a bare session): what is left to load
    /// again when it fails.
    async fn load_by<T, E>(
        self,
        cache: &Path,
        load: impl std::future::Future<Output = Result<T, E>>,
    ) -> Result<T, Unloaded<E>> {
        if let Err(e) = self.put(cache).await {
            return Err(Unloaded::NotPut(self, e));
        }
        let hx = self.hx;
        load.await
            .map_err(|e| Unloaded::Failed(Removed { hx, resume: None }, e))
    }

    /// No pieces are wanted back: it is not loaded again, or its data must be checked in full.
    fn discard(self) {}
}

/// A `Removed::load_by` that did not load: what is left of the torrent to load again.
#[derive(Debug)]
enum Unloaded<E> {
    /// Its pieces could not be put back (still in memory, here); nothing was loaded.
    NotPut(Removed, std::io::Error),
    /// The load failed; its pieces wait on disk.
    Failed(Removed, E),
}

/// The pieces a torrent taken out keeps (`Resume::Keep`): what librqbit holds in memory, else its
/// resume file as read from disk, if it is as long as this torrent's bitfield (`expected_len`
/// bytes; another length is librqbit's own "full check" anyway). A file on disk is never newer than
/// memory: librqbit sets a piece only after hashing it, writes the file every 16 MiB of pieces and
/// when it stops, and never clears a piece while it runs, so a stale file only lacks pieces. One
/// that claims a piece of a file now missing or short (moved away) fails librqbit's sample check (a
/// claimed piece in every file, up to 64 more, read at the torrent's own lengths) and is checked in
/// full. librqbit 9.1 counts only a piece it cannot read as broken there: one whose bytes changed in
/// place (a crash mid-write) passes with a warning, so a file is never used for data that moved
/// (`Resume::Discard` then).
fn resume_source(
    dump: Option<Vec<u8>>,
    on_disk: Option<Vec<u8>>,
    expected_len: usize,
) -> Option<Vec<u8>> {
    dump.or_else(|| on_disk.filter(|d| d.len() == expected_len))
}

/// The pieces librqbit has verified of a loaded torrent, as its resume file (`<hash>.bitv`) holds
/// them. `None` while it is still checking, or after an error (`take_out` then reads the file).
fn resume_data(session: &Arc<librqbit::Session>, id: Id20) -> Option<Vec<u8>> {
    librqbit::Api::new(session.clone(), None)
        .api_dump_haves(TorrentIdOrHash::Hash(id))
        .ok()
        .map(|(have, _)| have.as_raw_slice().to_vec())
}

fn resume_path(cache: &Path, hx: &str) -> PathBuf {
    cache.join(crate::SESSION_DIR).join(format!("{hx}.bitv"))
}

/// librqbit's files for one torrent in `<cache>/.session` (`<hash>.bitv`, `<hash>.torrent`), for a
/// torrent whose data is deleted. Missing ones are fine.
fn remove_resume_files(cache: &Path, hx: &str) {
    for ext in ["bitv", "torrent"] {
        let _ = std::fs::remove_file(cache.join(crate::SESSION_DIR).join(format!("{hx}.{ext}")));
    }
}

/// `put_resume` off the async threads (its retries wait).
async fn put_resume_off(cache: &Path, hx: &str, data: &[u8]) -> std::io::Result<()> {
    let (c, hx, d) = (cache.to_path_buf(), hx.to_string(), data.to_vec());
    tokio::task::spawn_blocking(move || put_resume(&c, &hx, &d))
        .await
        .map_err(std::io::Error::other)?
}

/// Give a torrent that is not loaded its resume file back, whole or not at all. Tried 3 times,
/// 50 ms apart: on Windows the file librqbit just deleted with the handle can stay "delete
/// pending" for a moment (its flusher still has it open), and a rename onto it fails meanwhile.
fn put_resume(cache: &Path, hx: &str, data: &[u8]) -> std::io::Result<()> {
    put_resume_by(
        cache,
        hx,
        data,
        std::time::Duration::from_millis(50),
        |tmp, to, data| std::fs::write(tmp, data).and_then(|()| std::fs::rename(tmp, to)),
    )
}

/// `put_resume`, the write given (a test makes it fail).
fn put_resume_by(
    cache: &Path,
    hx: &str,
    data: &[u8],
    pause: std::time::Duration,
    mut write: impl FnMut(&Path, &Path, &[u8]) -> std::io::Result<()>,
) -> std::io::Result<()> {
    let to = resume_path(cache, hx);
    let tmp = to.with_extension("bitv.new");
    let mut last = Ok(());
    for n in 0..3 {
        if n > 0 {
            std::thread::sleep(pause);
        }
        last = write(&tmp, &to, data).inspect_err(|_| {
            let _ = std::fs::remove_file(&tmp);
        });
        if last.is_ok() {
            break;
        }
    }
    last
}

/// `ops` for a request: waiting for it ends with the request (a client that left piles nothing up
/// behind the lock), and the guard is owned, for `to_end`.
async fn ops_owned(app: &App) -> tokio::sync::OwnedMutexGuard<()> {
    app.store.ops.clone().lock_owned().await
}

/// Runs `section` under `guard` to its end, in a task of its own: axum drops a request's future
/// when its client leaves, and a section dropped between a `take_out` and its load would leave
/// the torrent out of the session and of `Store::unloaded`, its pieces lost. Only what runs under
/// `ops` is kept from the client's abort; everything before it (a resolve, a tracker check, the
/// wait for the lock) still ends with the request.
pub async fn to_end<T: Ended + Send + 'static>(
    guard: tokio::sync::OwnedMutexGuard<()>,
    section: impl std::future::Future<Output = T> + Send + 'static,
) -> T {
    joined(
        tokio::spawn(async move {
            let _g = guard;
            section.await
        })
        .await,
    )
}

/// A section's task joined: its panic goes on up; a task cancelled (the runtime shutting down)
/// answers `Ended::ended`.
fn joined<T: Ended>(r: Result<T, tokio::task::JoinError>) -> T {
    match r {
        Ok(t) => t,
        Err(e) if e.is_panic() => std::panic::resume_unwind(e.into_panic()),
        Err(_) => T::ended(),
    }
}

/// What a section under `ops` answers when its task was cancelled before it ended.
pub trait Ended {
    fn ended() -> Self;
}

impl Ended for () {
    fn ended() -> Self {}
}

impl Ended for Value {
    fn ended() -> Self {
        json!({ "error": "the bridge is stopping" })
    }
}

impl<T> Ended for Result<T, Fail> {
    fn ended() -> Self {
        Err(Fail::Busy("the bridge is stopping".into()))
    }
}

/// `ops_owned`, then `section` (given the app) `to_end` (`under`).
pub async fn with_ops<T: Ended + Send + 'static, F>(
    app: &Arc<App>,
    section: impl FnOnce(Arc<App>) -> F,
) -> T
where
    F: std::future::Future<Output = T> + Send + 'static,
{
    under(&app.store.ops, section(app.clone())).await
}

/// `lock` taken in the caller's own future (dropped while it waits: nothing runs), then `section`
/// `to_end`.
async fn under<T: Ended + Send + 'static>(
    lock: &Arc<tokio::sync::Mutex<()>>,
    section: impl std::future::Future<Output = T> + Send + 'static,
) -> T {
    let g = lock.clone().lock_owned().await;
    to_end(g, section).await
}

/// The torrent's handle, adding it back from the stored info dict if it is not loaded.
/// librqbit re-checks whatever is on disk before it serves or fetches anything.
pub async fn ensure_loaded(
    app: &App,
    hex: &str,
    paused: bool,
    peers: Vec<SocketAddr>,
) -> Result<Handle, Fail> {
    let id = Id20::from_str(hex).map_err(|_| Fail::BadRequest("bad info-hash".into()))?;
    if let Some(h) = app.session.get(TorrentIdOrHash::Hash(id)) {
        return Ok(h);
    }
    let entry = app
        .store
        .entry(hex)
        .ok_or_else(|| Fail::NotFound("unknown torrent".into()))?;
    let info = std::fs::read(app.store.info_path(hex))
        .map_err(|_| Fail::NotFound("torrent metadata missing; add the magnet again".into()))?;
    // Checked before librqbit sees it: a torn or foreign one would add the wrong torrent.
    let private = info_usable(&info, id)
        .ok_or_else(|| Fail::NotFound("torrent metadata damaged; add the magnet again".into()))?;
    let load = add_stored(app, hex, id, &entry, &info, private, paused, peers);
    load_waiting(
        &app.store.unloaded,
        &app.store.dirs.cache,
        hex,
        load,
        |out| app.store.unload_again(out),
    )
    .await
}

/// A load of `hx`, which may be one taken out and not loaded again since (`unloaded`): its pieces
/// back first, if they were only in memory. A load asked for now goes on even if they cannot be
/// put (a full check). A load that fails gives it to `again` (for the tick, `load_unloaded`): its
/// pieces on disk, or still in memory when they could not be put. Without this a failed load
/// left it in neither the session nor `unloaded`, and nothing loaded it again.
async fn load_waiting<T, E>(
    unloaded: &Mutex<HashMap<String, Removed>>,
    cache: &Path,
    hx: &str,
    load: impl std::future::Future<Output = Result<T, E>>,
    again: impl FnOnce(Removed),
) -> Result<T, E> {
    let waiting = unloaded.lock().unwrap().remove(hx);
    let left = match waiting {
        Some(out) => Some(match out.put(cache).await {
            Ok(_) => Removed {
                hx: out.hx,
                resume: None,
            },
            Err(err) => {
                elogln!("cache: resume data of {}: {err}", out.hx);
                out
            }
        }),
        None => None,
    };
    let loaded = load.await;
    if let (Err(_), Some(out)) = (&loaded, left) {
        again(out);
    }
    loaded
}

/// `ensure_loaded`'s add, from a stored info dict already checked.
#[allow(clippy::too_many_arguments)]
async fn add_stored(
    app: &App,
    hex: &str,
    id: Id20,
    entry: &TorrentEntry,
    info: &[u8],
    private: bool,
    paused: bool,
    peers: Vec<SocketAddr>,
) -> Result<Handle, Fail> {
    let dir = app.store.torrent_dir(hex);
    let opts = AddTorrentOptions {
        paused,
        only_files: Some(vec![]),
        overwrite: true,
        output_folder: Some(
            dir.to_str()
                .ok_or("cache path is not UTF-8")
                .map_err(fail_internal)?
                .to_string(),
        ),
        initial_peers: (!peers.is_empty()).then_some(peers),
        ..Default::default()
    };
    let trackers = session_trackers(app, hex, &entry.trackers, private);
    let bytes = torrent_bytes(info, &trackers);
    let res = app
        .session
        .add_torrent(AddTorrent::TorrentFileBytes(bytes.into()), Some(opts))
        .await
        .map_err(|e| Fail::Internal(format!("{e:#}")))?;
    let (h, added) = match res {
        AddTorrentResponse::Added(_, h) => (h, true),
        AddTorrentResponse::AlreadyManaged(_, h) => (h, false),
        _ => return Err(Fail::Internal("unexpected response".into())),
    };
    if h.info_hash() != id {
        if take_out_wrong(id, h.info_hash(), added) {
            take_out(&app.session, &app.store, h.info_hash(), Resume::Discard)
                .await
                .discard();
        }
        return Err(Fail::Internal(
            "stored metadata does not match its hash".into(),
        ));
    }
    if let Some(e) = app.store.index.lock().unwrap().torrents.get_mut(hex) {
        e.cached = true;
    }
    app.store.mark_dirty();
    Ok(h)
}

/// `ensure_loaded` got a handle for another torrent than it asked for (`got`): is it to be taken out?
/// Only one this call added: an `AlreadyManaged` answer is another torrent the user has loaded.
fn take_out_wrong(want: Id20, got: Id20, added: bool) -> bool {
    added && got != want
}

/// Is this stored info dict whole, and the one of `id`? (A torn `.info` from a cut-off write.) If
/// so, whether it is a private torrent. `ensure_loaded` asks it before librqbit sees the dict.
fn info_usable(info: &[u8], id: Id20) -> Option<bool> {
    parse_info(info)
        .ok()
        .filter(|m| m.hash == id)
        .map(|m| m.private)
}

/// Record a torrent (verified info dict + trackers) in the index and load it.
async fn register(
    app: &App,
    info: Vec<u8>,
    trackers: Vec<String>,
    peers: Vec<SocketAddr>,
) -> Result<String, Fail> {
    let meta = parse_info(&info).map_err(Fail::BadRequest)?;
    let parts: Vec<Vec<String>> = meta.files.iter().map(|(p, _)| p.clone()).collect();
    if !torrent_names_ok(&parts, cfg!(windows)) {
        return Err(Fail::BadRequest(
            "the torrent has a file name this system cannot store safely".into(),
        ));
    }
    let h = hex(meta.hash);
    let ip = app.store.info_path(&h);
    // Written when missing, or when the stored one is torn (a write cut off) or not this torrent's.
    if std::fs::read(&ip).map_or(true, |old| info_usable(&old, meta.hash).is_none()) {
        std::fs::create_dir_all(ip.parent().unwrap()).map_err(fail_internal)?;
        let tmp = ip.with_extension("info.tmp");
        std::fs::write(&tmp, &info).map_err(fail_internal)?;
        std::fs::rename(&tmp, &ip).map_err(fail_internal)?;
    }
    {
        let mut idx = app.store.index.lock().unwrap();
        let t = now();
        let paths = display_paths(&meta);
        let e = idx
            .torrents
            .entry(h.clone())
            .or_insert_with(|| TorrentEntry {
                name: meta.name.clone(),
                magnet: String::new(),
                trackers: vec![],
                files: paths
                    .iter()
                    .zip(&meta.files)
                    .map(|(p, (_, len))| FileEntry {
                        path: p.clone(),
                        length: *len,
                        mode: Mode::Stream,
                        kept: None,
                        held: false,
                    })
                    .collect(),
                last_used: t,
                added: t,
                cached: false,
            });
        e.trackers = crate::trackers::merge(&e.trackers, &trackers);
        e.magnet = e.public_magnet(&h);
        e.last_used = t;
    }
    app.store.mark_dirty();
    ensure_loaded(app, &h, false, peers).await?;
    Ok(h)
}

/// POST /t: magnet, http(s) .torrent URL, or .torrent bytes. Metadata from peers is fetched
/// without creating any file; names are checked before librqbit ever sees an output folder.
pub async fn add(app: &Arc<App>, body: &[u8], background: bool) -> Result<Value, Fail> {
    let text = std::str::from_utf8(body).ok().map(str::trim);
    // Made before anything is checked: a stop all from here on is noticed, however far this got.
    let stop = app.stop_resolves.notified();
    tokio::pin!(stop);
    let mut resolved = false;
    let (info, trackers, peers) = match text {
        Some(t) if t.starts_with("magnet:") => {
            let m = librqbit::Magnet::parse(t).map_err(|e| Fail::BadRequest(format!("{e:#}")))?;
            let id = m
                .as_id20()
                .ok_or_else(|| Fail::BadRequest("magnet has no v1 info-hash".into()))?;
            let h = hex(id);
            // Checked before librqbit sees any of them: it announces to a magnet's trackers
            // while it fetches metadata.
            let checked = checked_trackers(app, &h, &m.trackers).await;
            let trackers = checked.keep;
            // A stored info dict that is torn is fetched from peers again (`register` rewrites it).
            let stored = app
                .store
                .entry(&h)
                .and_then(|_| std::fs::read(app.store.info_path(&h)).ok())
                .filter(|info| info_usable(info, id).is_some());
            if let Some(info) = stored {
                (info, trackers, vec![])
            } else {
                // A background resolve (the page's peek queue) waits while a stream plays or
                // everything is stopped; one the user asked for never does.
                if background {
                    if let Some(why) = blocked(app) {
                        return Err(Fail::Busy(why.into()));
                    }
                }
                let name = m.name.clone().unwrap_or_default();
                // A magnet with no trackers at all (a plugin's): the metadata is asked of the public
                // fallback too. One whose own are all refused or silent may be a private torrent
                // (its info dict is not here yet), so it gets none.
                let mut given = checked.usable.clone();
                if trackers.is_empty() {
                    ask_trackers(app, &crate::trackers::fallback_list()).await;
                    given = app.store.seen.lock().unwrap().session(&[], false).0;
                }
                let safe = build_magnet(&h, &name, &given);
                let id = app.store.next_resolve.fetch_add(1, Ordering::Relaxed);
                {
                    let mut r = app.store.resolving.lock().unwrap();
                    r.push(Resolving {
                        id,
                        hash: h.clone(),
                        name,
                        since: now(),
                        background,
                    });
                }
                let _guard = ResolvingGuard {
                    store: &app.store,
                    id,
                };
                let mut level = app.level.subscribe();
                let stream_starts = async {
                    if background {
                        let _ = level.wait_for(|l| l.stream_first).await;
                    } else {
                        std::future::pending::<()>().await;
                    }
                };
                let lr = tokio::select! {
                    r = list_only(app, AddTorrent::Url(safe.into())) => r?,
                    _ = stream_starts => return Err(Fail::Busy("a stream is playing".into())),
                    _ = &mut stop => return Err(stopped(background)),
                };
                resolved = true;
                let (info, _) = split_torrent(&lr.torrent_bytes).map_err(Fail::Upstream)?;
                (info, trackers, lr.seen_peers)
            }
        }
        Some(t) if t.starts_with("http://") || t.starts_with("https://") => {
            // Downloaded under the same rules as POST /fetch (public addresses only), not by
            // librqbit's own client, then handled like uploaded bytes.
            let bytes = download_torrent(t).await?;
            let (info, tr) = split_torrent(&bytes).map_err(Fail::BadRequest)?;
            let h = parse_info(&info).map(|m| hex(m.hash)).unwrap_or_default();
            (info, checked_trackers(app, &h, &tr).await.keep, vec![])
        }
        _ => {
            let (info, tr) = split_torrent(body).map_err(Fail::BadRequest)?;
            let h = parse_info(&info).map(|m| hex(m.hash)).unwrap_or_default();
            (info, checked_trackers(app, &h, &tr).await.keep, vec![])
        }
    };
    // None of its own usable: the fallback is checked now, before `ops`, so the load below can
    // give it at once (it resolves nothing itself).
    if app.store.seen.lock().unwrap().usable(&trackers).is_empty() {
        ask_trackers(app, &crate::trackers::fallback_list()).await;
    }
    // Up to here (the resolve, the tracker checks, the wait for `ops`) a client that leaves ends
    // this request, and nothing is registered.
    let g = ops_owned(app).await;
    // Stop all sets `quiet`, then sweeps the loaded torrents under this lock: a resolve that ended
    // just before must not register behind it.
    if resolved {
        may_register(
            background,
            app.quiet.load(Ordering::SeqCst),
            stop.as_mut().enable(),
        )?;
    }
    let a = app.clone();
    to_end(g, async move {
        let h = register(&a, info, trackers, peers).await?;
        let e = a
            .store
            .entry(&h)
            .ok_or_else(|| fail_internal("lost entry"))?;
        Ok(added_json(&h, &e))
    })
    .await
}

/// What `POST /t` answers about a torrent in the index (to the owner's page): `magnet` with the
/// shareable trackers only, `original` and `announce` with every tracker as given.
fn added_json(h: &str, e: &TorrentEntry) -> Value {
    let length: u64 = e.files.iter().map(|f| f.length).sum();
    let files: Vec<Value> = e
        .files
        .iter()
        .map(|f| json!({ "path": f.path, "length": f.length }))
        .collect();
    json!({ "infoHash": h, "name": e.name, "length": length, "announce": e.trackers, "files": files,
            "magnet": e.public_magnet(h), "original": e.original_magnet(h) })
}

/// POST /t?trackers=1: a magnet's trackers added to a torrent the index already holds, after the
/// stored ones (`trackers::merge`). Nothing is loaded, started or fetched from peers, so the page
/// can bring back trackers the bridge lost without starting every torrent. 404 when unknown.
pub async fn add_trackers(app: &Arc<App>, body: &[u8]) -> Result<Value, Fail> {
    let text = std::str::from_utf8(body)
        .ok()
        .map(str::trim)
        .filter(|t| t.starts_with("magnet:"))
        .ok_or_else(|| Fail::BadRequest("a magnet link only".into()))?;
    let m = librqbit::Magnet::parse(text).map_err(|e| Fail::BadRequest(format!("{e:#}")))?;
    let id = m
        .as_id20()
        .ok_or_else(|| Fail::BadRequest("magnet has no v1 info-hash".into()))?;
    let h = hex(id);
    if app.store.entry(&h).is_none() {
        return Err(Fail::NotFound("unknown torrent".into()));
    }
    let checked = checked_trackers(app, &h, &m.trackers).await;
    with_ops(app, move |a| async move {
        let app = &*a;
        let e = {
            let mut idx = app.store.index.lock().unwrap();
            let e = idx
                .torrents
                .get_mut(&h)
                .ok_or_else(|| Fail::NotFound("unknown torrent".into()))?;
            e.trackers = crate::trackers::merge(&e.trackers, &checked.keep);
            e.magnet = e.public_magnet(&h);
            e.clone()
        };
        app.store.mark_dirty();
        Ok(added_json(&h, &e))
    })
    .await
}

/// A background resolve is asked again later (503); one the user asked for ends.
fn stopped(background: bool) -> Fail {
    if background {
        Fail::Busy("stopped".into())
    } else {
        Fail::Conflict("stopped".into())
    }
}

/// May a finished resolve register its torrent? Not one a stop all came for meanwhile (`notified`),
/// and no background one while everything is stopped.
fn may_register(background: bool, quiet: bool, notified: bool) -> Result<(), Fail> {
    if notified || (background && quiet) {
        return Err(stopped(background));
    }
    Ok(())
}

/// A tracker list checked now (`trackers::filter`), and what it taught this run remembered.
/// Every one is kept (`keep`); only the usable ones go to librqbit (a log line for the rest).
async fn checked_trackers(app: &App, h: &str, list: &[String]) -> crate::trackers::TrackerDecision {
    let d = crate::trackers::filter(list).await;
    app.store
        .seen
        .lock()
        .unwrap()
        .record(list, &d, std::time::Instant::now());
    log_check(h, list.len(), &d);
    d
}

fn log_check(h: &str, of: usize, d: &crate::trackers::TrackerDecision) {
    if d.refused > 0 {
        logln!(
            "Trackers: {} of {of} for {h} not used (not public); kept, checked again later",
            d.refused
        );
    }
    if d.skipped > 0 {
        logln!(
            "Trackers: {} of {of} for {h} did not resolve; kept, not used until they do",
            d.skipped
        );
    }
    if d.over > 0 {
        logln!(
            "Trackers: {} of {of} for {h} not kept (over the limit, or too long)",
            d.over
        );
    }
}

/// The stored trackers of a torrent that librqbit may use in this run. Those this run has not
/// checked yet (or found not usable a while ago) are checked first, within the deadline. The
/// stored list never changes here.
/// With none of them usable, the public fallback (`trackers::FALLBACK`), checked the same way, is
/// given instead (never to a private torrent); it is never stored. Nothing is resolved here (a
/// load runs under `ops`, which every route waits on): what this run has not checked yet is
/// handed to `tracker_upkeep`, which checks it and loads a paused torrent again if that changes
/// what it gets.
fn session_trackers(app: &App, h: &str, stored: &[String], private: bool) -> Vec<String> {
    let load = app
        .store
        .seen
        .lock()
        .unwrap()
        .plan(stored, private, std::time::Instant::now());
    {
        let mut map = app.store.fallback.lock().unwrap();
        if load.fallback {
            map.insert(h.to_string(), load.given.clone());
        } else {
            map.remove(h);
        }
    }
    if !load.ask.is_empty() {
        app.store.to_ask.lock().unwrap().extend(load.ask);
        app.store.upkeep.notify_one();
    }
    load.given
}

/// Check those of `list` this run has not checked yet (or not lately), within the deadline.
/// Never called under `ops`.
async fn ask_trackers(app: &App, list: &[String]) {
    let ask = app
        .store
        .seen
        .lock()
        .unwrap()
        .split(list, std::time::Instant::now())
        .1;
    crate::trackers::learn(&app.store.seen, ask, |l| async move {
        crate::trackers::filter(&l).await
    })
    .await;
}

/// Before a load that a request waits for (play, mode, resume), and before `ops` is taken: check
/// now, within the one 3 s deadline, what the load would otherwise leave for later (after a start
/// with no network, its trackers until the next pass). A torrent already loaded needs nothing.
pub async fn prepare_load(app: &App, hx: &str) {
    let Ok(id) = Id20::from_str(hx) else {
        return;
    };
    if app.session.get(TorrentIdOrHash::Hash(id)).is_some() {
        return;
    }
    let Some(e) = app.store.entry(hx) else {
        return;
    };
    let private = stored_private(app, hx);
    crate::trackers::learn_for_load(
        &app.store.seen,
        &e.trackers,
        private,
        std::time::Instant::now(),
        |l| async move { crate::trackers::filter(&l).await },
    )
    .await;
}

/// `prepare_load` for several torrents a request will load (resume all), before `ops`: one check
/// of everything they lack, within the one 3 s deadline in all.
async fn prepare_loads(app: &App, hxs: &[String]) {
    let loads: Vec<(Vec<String>, bool)> = hxs
        .iter()
        .filter(|hx| {
            Id20::from_str(hx).is_ok_and(|id| app.session.get(TorrentIdOrHash::Hash(id)).is_none())
        })
        .filter_map(|hx| Some((app.store.entry(hx)?.trackers, stored_private(app, hx))))
        .collect();
    if loads.is_empty() {
        return;
    }
    let checked = crate::trackers::learn_for_loads(
        &app.store.seen,
        &loads,
        std::time::Instant::now(),
        |lists| async move { crate::trackers::filter_many(&lists).await.0 },
    )
    .await;
    if checked {
        // A torrent already loaded (paused) may share a tracker this check found usable: upkeep
        // reloads it, as it would have after a load that left the tracker to ask.
        app.store.upkeep.notify_one();
    }
}

/// Is this stored torrent private (`private=1`)? Unreadable counts as private: no fallback.
fn stored_private(app: &App, hx: &str) -> bool {
    std::fs::read(app.store.info_path(hx))
        .ok()
        .and_then(|i| parse_info(&i).ok())
        .is_none_or(|m| m.private)
}

/// Should this loaded handle be loaded again for its trackers (`trackers::reload_need`), from what
/// this run knows (no lookup)?
fn reload_of(app: &App, hx: &str, h: &Handle, stored: &[String]) -> crate::trackers::Reload {
    let private = stored_private(app, hx);
    let seen = app.store.seen.lock().unwrap();
    let (want, fallback) = seen.session(stored, private);
    crate::trackers::reload_need(&seen, &handle_trackers(h), &want, fallback)
}

/// At most this many handles are loaded again for their trackers in one upkeep pass: each one
/// takes it out of the session and checks a sample of its pieces (`Removed::load`).
const RELOADS_PER_PASS: usize = 4;
/// A pass that left handles to load again comes back for them after this long.
const RELOAD_AGAIN: std::time::Duration = std::time::Duration::from_secs(120);

/// At start-up, is a restored handle loaded again for its trackers? Only one that runs (librqbit
/// restored it live, after a hard kill) with a tracker this run refused: a paused one announces
/// nothing, and gets its trackers at its next load (`reload_refused`) or from `tracker_upkeep`.
/// Before 0.7.4 every handle whose list differed was, so a start-up lookup that was slow for one
/// name checked every piece of every torrent again.
fn reload_at_start(r: crate::trackers::Reload, paused: bool) -> bool {
    r == crate::trackers::Reload::Refused && !paused
}

/// Which handles one `tracker_upkeep` pass loads again: those paused and unread (`cands`: index,
/// what `reload_need` said, paused and nobody reads it) with a refused tracker first, then those
/// with a gain, at most `limit` in all; the rest wait for a later pass.
fn pick_reloads(cands: &[(usize, crate::trackers::Reload, bool)], limit: usize) -> Vec<usize> {
    use crate::trackers::Reload;
    let of = |want: Reload| {
        cands
            .iter()
            .filter(move |(_, r, idle)| *r == want && *idle)
            .map(|(i, _, _)| *i)
    };
    of(Reload::Refused)
        .chain(of(Reload::Gain))
        .take(limit)
        .collect()
}

/// A .torrent from an http(s) URL, through the `/fetch` guard: at most 8 MiB, 30 s.
async fn download_torrent(url: &str) -> Result<Vec<u8>, Fail> {
    use crate::{fetch::FetchErr, netguard};
    let body = serde_json::json!({ "url": url, "maxBytes": netguard::HARD_MAX_BYTES,
                                   "timeoutMs": netguard::HARD_TIMEOUT_MS });
    let req = netguard::parse_request(body.to_string().as_bytes())
        .map_err(|(_, m)| Fail::BadRequest(m))?;
    match crate::fetch::run(req, netguard::Scope::Public).await {
        Ok(o) if o.status == 200 && !o.truncated => Ok(o.body),
        Ok(o) if o.truncated => Err(Fail::BadRequest(".torrent larger than 8 MiB".into())),
        Ok(o) => Err(Fail::BadRequest(format!(
            ".torrent URL answered {}",
            o.status
        ))),
        Err(FetchErr::Blocked(b)) => Err(Fail::BadRequest(b.message().into())),
        Err(FetchErr::Timeout(_)) => {
            Err(Fail::Upstream("the .torrent did not arrive in time".into()))
        }
        Err(FetchErr::Upstream(m)) => Err(Fail::Upstream(m)),
        Err(FetchErr::Busy) => Err(Fail::Conflict("too many downloads at once; retry".into())),
    }
}

async fn list_only(app: &App, add: AddTorrent<'_>) -> Result<librqbit::ListOnlyResponse, Fail> {
    let opts = AddTorrentOptions {
        list_only: true,
        ..Default::default()
    };
    let res = tokio::time::timeout(
        std::time::Duration::from_secs(60),
        app.session.add_torrent(add, Some(opts)),
    )
    .await;
    match res {
        Err(_) => Err(Fail::Upstream("no metadata from peers within 60s".into())),
        Ok(Err(e)) => Err(Fail::BadRequest(format!("{e:#}"))),
        Ok(Ok(AddTorrentResponse::ListOnly(lr))) => Ok(lr),
        Ok(Ok(_)) => Err(fail_internal("unexpected response")),
    }
}

/// What the cache knows about each file of a loaded torrent right now.
fn facts(app: &App, id: Id20, fp: &[u64], e: &TorrentEntry, page_alive: bool) -> Vec<Facts> {
    let t = now();
    let hx = hex(id);
    let viewers = app.viewers.lock().unwrap();
    let act = app.store.activity.lock().unwrap();
    e.files
        .iter()
        .enumerate()
        .map(|(i, f)| {
            let kept = app.store.kept_path(f).is_some();
            let a = act.get(&(id, i));
            let readers = a.is_some_and(|a| a.readers.load(Ordering::Relaxed) > 0);
            Facts {
                mode: f.mode,
                complete: kept || fp.get(i).is_some_and(|&b| b >= f.length),
                kept,
                active: crate::viewers::file_active(
                    readers,
                    a.is_some_and(|a| a.reading(t)),
                    page_alive,
                    viewers.view(t, &hx, i),
                ),
                hold: app.store.hold(&hx, i, f.held),
                peeking: a.is_some_and(|a| a.peekers.load(Ordering::Relaxed) > 0),
                reader_waiting: readers && a.is_some_and(|a| a.waiting.load(Ordering::Relaxed)),
            }
        })
        .collect()
}

fn views(app: &App, h: &ManagedTorrent, e: &TorrentEntry, page_alive: bool) -> Vec<FileView> {
    facts(app, h.info_hash(), &h.stats().file_progress, e, page_alive)
        .iter()
        .map(view_of)
        .collect()
}

fn view_of(f: &Facts) -> FileView {
    FileView {
        mode: f.mode,
        complete: f.complete,
        kept: f.kept,
        active: f.active,
        hold: f.hold,
    }
}

/// Why background work waits right now, if it does.
pub fn blocked(app: &App) -> Option<&'static str> {
    downloads::background_blocked(*app.level.borrow(), app.quiet.load(Ordering::SeqCst))
}

/// Why a peek of this file is refused, if it is. Data on disk is always readable; missing data waits
/// while background work does (503), and is not fetched past the user's pause (409: asking again soon
/// is no better).
pub fn peek_refused(app: &App, id: Id20, e: &TorrentEntry, idx: usize) -> Option<Fail> {
    let f = facts(app, id, &loaded_progress(app, id), e, page_alive(app));
    peek_refusal(f.get(idx)?, blocked(app))
}

fn peek_refusal(f: &Facts, blocked: Option<&str>) -> Option<Fail> {
    if f.complete || f.kept {
        return None;
    }
    if !downloads::peek_ok(f.active, f.hold) {
        return Some(Fail::Conflict("paused".into()));
    }
    blocked.map(|why| Fail::Busy(why.into()))
}

/// Facts of every loaded torrent, for the stream-first level.
fn all_facts(app: &App) -> Vec<Facts> {
    let alive = page_alive(app);
    let handles: Vec<Handle> = app
        .session
        .with_torrents(|it| it.map(|(_, h)| h.clone()).collect());
    let mut out = Vec::new();
    for h in handles {
        if let Some(e) = app.store.entry(&hex(h.info_hash())) {
            out.extend(facts(
                app,
                h.info_hash(),
                &h.stats().file_progress,
                &e,
                alive,
            ));
        }
    }
    out
}

/// A lease or a player's read arrived: raise stream-first at once if a watched file is
/// incomplete (the starve count moves only on ticks).
pub fn observe(app: &App) {
    let incomplete = downloads::stream_incomplete(&all_facts(app));
    let l = app.pressure.lock().unwrap().observe(now(), incomplete);
    app.level
        .send_if_modified(|cur| std::mem::replace(cur, l) != l);
}

pub fn page_alive(app: &App) -> bool {
    now().saturating_sub(app.seen.load(Ordering::Relaxed)) < PAGE_TIMEOUT_SECS
}

/// The error librqbit stopped this torrent with, if it is in its error state.
pub fn torrent_error(h: &ManagedTorrent) -> Option<String> {
    (run_of(h) == Run::Errored).then(|| h.stats().error.unwrap_or_else(|| "unknown error".into()))
}

/// What `restart_errored` did.
#[derive(Debug)]
pub enum Restart {
    NotErrored,
    /// Taken out and loaded again (paused, checking): the next tick starts it.
    Started,
    /// Its backoff has not run out: this long is left. A user's ask is remembered, so the start
    /// that follows by itself then counts as the user's (`ErrorRetry::take`).
    Wait(std::time::Duration),
    /// Not by the bridge itself (`Retry::GiveUp`).
    GaveUp,
    /// Taken out, and its load failed: `tick` tries again (`Store::unloaded`).
    Failed(Fail),
}

/// Start a torrent in librqbit's error state again, if `ErrorRetry` allows: something wants it to
/// run (`asked`: the bridge itself for a lease, warm or keep; the user for a play or a resume). The
/// caller holds `ops`.
///
/// Never by librqbit's own restart (`unpause`): that deletes the resume file and checks every piece
/// (55 GB, for one torrent of 2026-12-23). It is taken out keeping its pieces (from disk: librqbit
/// keeps none in memory after an error) and loaded again, paused; the next tick starts it. That
/// load also gives it this run's trackers, so one holding a refused tracker needs nothing more. A
/// read still open on the old handle fails at its next poll, as it would have anyway.
pub async fn restart_errored(app: &App, h: &Handle, asked: Asked) -> Restart {
    let id = h.info_hash();
    let hx = hex(id);
    let Some(text) = torrent_error(h) else {
        return Restart::NotErrored;
    };
    let why = classify_error(&text, cfg!(windows));
    let now = std::time::Instant::now();
    // Within the backoff nothing is read (this runs every tick): only the user's ask is noted.
    let user = {
        let mut retry = app.store.retry.lock().unwrap();
        if !retry.ready(&hx, now) {
            retry.take(&hx, now, why, false, asked);
            return Restart::Wait(retry.left(&hx, now));
        }
        asked == Asked::User || retry.user_waits(&hx, now)
    };
    // The resume file as it is now, if its length is right: whether the start is a sample check
    // (read only when that can change the answer, or for the log line). An errored handle has no
    // live bitfield, so nothing writes it before the take-out; these bytes stand in if
    // `take_out`'s own read of it fails, rather than a check of every piece.
    let disk = (user || why != Why::DiskFull)
        .then(|| h.with_metadata(|m| m.lengths().piece_bitfield_bytes()).ok())
        .flatten()
        .and_then(|len| {
            let file = std::fs::read(resume_path(&app.store.dirs.cache, &hx)).ok();
            resume_source(None, file, len)
        });
    let cheap = disk.is_some();
    let decided = app
        .store
        .retry
        .lock()
        .unwrap()
        .take(&hx, now, why, cheap, asked);
    match decided {
        Retry::Wait => Restart::Wait(app.store.retry.lock().unwrap().left(&hx, now)),
        Retry::GiveUp => {
            if app.store.retry.lock().unwrap().say_once(&hx) {
                let until = match why {
                    Why::DiskFull => "space is freed and it is played or resumed",
                    Why::Other => "it is played or resumed (its data is checked in full then)",
                };
                logln!(
                    "cache: {hx} stopped with an error ({text}); not started again until {until}"
                );
            }
            Restart::GaveUp
        }
        Retry::Now => {
            let how = if cheap {
                "from its verified pieces"
            } else {
                "checking all its data"
            };
            logln!("cache: {hx} stopped with an error ({text}); loading it again, {how}");
            let mut out = take_out(&app.session, &app.store, id, Resume::Keep).await;
            if out.resume.is_none() {
                out.resume = disk;
            }
            match out.load(app).await {
                Ok(_) => Restart::Started,
                Err(err) => {
                    // left in `Store::unloaded`: the tick loads it again after a backoff
                    elogln!("cache: reloading {hx}: {err:?}");
                    Restart::Failed(err)
                }
            }
        }
    }
}

/// Bring one torrent in line with the plan: which files librqbit fetches, whether it runs,
/// and which finished keep files move out of the cache. Caller holds `ops`.
pub async fn apply(app: &App, id: Id20) {
    apply_as(app, id, Asked::Auto).await
}

/// `apply`, for a press of the user's (`Asked::User`: a resume) or the bridge's own pass: who
/// wants an errored torrent started again (`restart_errored`).
async fn apply_as(app: &App, id: Id20, asked: Asked) {
    let Some(h) = app.session.get(TorrentIdOrHash::Hash(id)) else {
        return;
    };
    // One look at its state, used throughout: under `ops` it changes meanwhile only through
    // librqbit itself or `pause_all` at exit, which does not take `ops`.
    let run = run_of(&h);
    let errored = run == Run::Errored;
    if !errored && !run.settled() {
        return;
    }
    let hx = hex(id);
    if !errored {
        // an error that cleared some other way: a later one is said again
        app.store.retry.lock().unwrap().running(&hx);
    }
    let Some(e) = app.store.entry(&hx) else {
        return;
    };
    let alive = page_alive(app);
    let mut f = facts(app, id, &h.stats().file_progress, &e, alive);
    for (i, x) in f.iter_mut().enumerate() {
        let n = downloads::next_hold(x);
        if n != x.hold {
            app.store.set_hold(&hx, i, n);
            x.hold = n;
        }
    }
    let v: Vec<FileView> = f.iter().map(view_of).collect();
    let touched = now().saturating_sub(e.last_used) < READ_GRACE_SECS;
    let any_hold = f.iter().any(|x| x.hold != Hold::None);
    let level = *app.level.borrow();
    // A peek keeps the torrent connected only while background work may run.
    let probing = downloads::peek_waiting(&f) && blocked(app).is_none();
    let p = plan(&v, alive, touched && !any_hold, probing, level.starved);
    if errored {
        // librqbit stopped it (a write that failed, a disk that was full): started again only while
        // something wants it to run, and no sooner than its backoff allows (`ErrorRetry`).
        if p.run {
            restart_errored(app, &h, asked).await;
        }
        return;
    }
    if p.run && run == Run::Paused {
        let r = reload_refused(app, h.clone(), None).await;
        if !start_after_reload(&h, &r, Arc::ptr_eq) {
            // checking its data again (or not loaded: said already); the next tick goes on
            return;
        }
    }
    let want: HashSet<usize> = p.fetch.iter().copied().collect();
    let cur: Option<HashSet<usize>> = h.only_files().map(|v| v.into_iter().collect());
    if cur.as_ref() != Some(&want) {
        if let Err(e) = app.session.update_only_files(&h, &want).await {
            elogln!("cache: selecting files of {hx}: {e:#}");
        }
    }
    if p.run && run == Run::Paused {
        if let Err(e) = app.session.unpause(&h).await {
            elogln!("cache: resuming {hx}: {e:#}");
        }
    } else if !p.run && run == Run::Live {
        pause(app, &h).await;
    }
    if app.store.persistent && !p.move_to_keep.is_empty() && !app.store.any_readers(id) {
        if let Err(e) = move_to_keep(app, &hx, &p.move_to_keep).await {
            elogln!("cache: keeping files of {hx}: {e:?}");
        }
    }
}

/// Why a finished keep file is not moved in this batch (`plan_keep`).
#[derive(Debug, PartialEq, Eq)]
enum KeepSkip {
    /// It failed lately: tried again after its backoff.
    Backoff,
    /// Its place in the cache is not inside the torrent's folder (a hostile name).
    Unsafe,
    /// Every name it may have in the keep directory is taken.
    NoName,
}

/// How many names a kept file is offered (`keep_rel_path`'s `n`: the name, then "(1)" …).
const KEEP_NAMES: usize = 1000;

/// One move of a keep batch: file `i` from `src` to `rel` in the keep directory.
#[derive(Debug, PartialEq, Eq)]
struct KeepMove {
    i: usize,
    src: PathBuf,
    rel: PathBuf,
}

/// Which finished keep files move in this batch, and under which names. `files`: each file and its
/// place in the cache (`None`: not inside the torrent's folder); `waiting`: whether one is within
/// its backoff now; `name(i, n)`: its `n`th name; `taken`: a name used in the keep directory. A
/// name is never given twice in one batch, also not two that differ only in case (one file on most
/// keep volumes). A file with no free name is skipped and the others go on.
fn plan_keep(
    files: Vec<(usize, Option<PathBuf>)>,
    waiting: impl Fn(usize) -> bool,
    name: impl Fn(usize, usize) -> PathBuf,
    taken: impl Fn(&Path) -> bool,
) -> (Vec<KeepMove>, Vec<(usize, KeepSkip)>) {
    let mut moves: Vec<KeepMove> = Vec::new();
    let mut skips = Vec::new();
    let fold = |p: &Path| p.to_string_lossy().to_lowercase();
    for (i, src) in files {
        if waiting(i) {
            skips.push((i, KeepSkip::Backoff));
            continue;
        }
        let Some(src) = src else {
            skips.push((i, KeepSkip::Unsafe));
            continue;
        };
        let rel = (0..KEEP_NAMES)
            .map(|n| name(i, n))
            .find(|r| !taken(r) && !moves.iter().any(|m| fold(&m.rel) == fold(r)));
        match rel {
            Some(rel) => moves.push(KeepMove { i, src, rel }),
            None => skips.push((i, KeepSkip::NoName)),
        }
    }
    (moves, skips)
}

/// Whether a file moved, from what its move task answered (`None`: the task itself died) and, then,
/// which side of the move is on disk: a task that died after the rename or the copy's last step
/// moved it.
fn moved_file(r: Option<&std::io::Result<()>>, src_there: bool, dst_there: bool) -> bool {
    match r {
        Some(r) => r.is_ok(),
        None => dst_there && !src_there,
    }
}

/// Complete keep-mode files leave the cache for the keep directory, all of a torrent's in one take
/// out. librqbit cannot relocate a file it has open, so: 1. the torrent is taken out keeping its
/// verified pieces (paused or live here: from memory); 2. the files move one by one, each in its own
/// blocking task, `ops` still held, and as each one lands its pieces are cleared (`clear_file_pieces`:
/// librqbit re-creates it empty, and a claimed piece there would fail its sample check and cost a
/// check of every piece), it is marked kept, the index is saved and the pieces left are written to
/// its resume file, so a quit or an update part way loses no kept file and no piece; 3. the torrent
/// is loaded again from the pieces left, so only a sample is checked. A file that could not be moved
/// stays in the cache and is tried again after a backoff (`ErrorRetry`, keyed `<hash>/<file>`), not
/// under the next free name 2 s later.
async fn move_to_keep(app: &App, hx: &str, files: &[usize]) -> Result<(), Fail> {
    let id = Id20::from_str(hx).map_err(fail_internal)?;
    let h = app
        .session
        .get(TorrentIdOrHash::Hash(id))
        .ok_or_else(|| fail_internal("not loaded"))?;
    let (piece, total, offsets) = h
        .with_metadata(|m| {
            (
                m.lengths().default_piece_length() as u64,
                m.lengths().total_length(),
                m.file_infos
                    .iter()
                    .map(|f| (f.offset_in_torrent, f.len))
                    .collect::<Vec<_>>(),
            )
        })
        .map_err(fail_internal)?;
    let info = std::fs::read(app.store.info_path(hx)).map_err(fail_internal)?;
    let meta = parse_info(&info).map_err(fail_internal)?;
    let multi = meta.files.len() > 1;
    let name = app.store.entry(hx).map(|e| e.name).unwrap_or_default();
    let now = std::time::Instant::now();
    let key = |i: usize| format!("{hx}/{i}");
    let cands: Vec<(usize, Option<PathBuf>)> = files
        .iter()
        .filter_map(|&i| {
            let (parts, _) = meta.files.get(i)?;
            Some((i, join_inside(&app.store.torrent_dir(hx), &rel_of(parts))))
        })
        .collect();
    let (moves, skips) = {
        let retry = app.store.retry.lock().unwrap();
        plan_keep(
            cands,
            |i| !retry.ready(&key(i), now),
            |i, n| keep_rel_path(&name, &meta.files[i].0, multi, n as u32),
            |r| app.store.dirs.keep.join(r).exists(),
        )
    };
    for (i, why) in skips {
        let say = match why {
            KeepSkip::Backoff => continue,
            KeepSkip::Unsafe => "its place in the cache is not inside the torrent's folder",
            KeepSkip::NoName => "no free name in the keep directory",
        };
        app.store.retry.lock().unwrap().record(&key(i), now);
        elogln!("cache: keeping file {i} of {hx}: {say}");
    }
    let moves: Vec<(KeepMove, PathBuf)> = moves
        .into_iter()
        .filter_map(|m| match join_inside(&app.store.dirs.keep, &m.rel) {
            Some(dst) => Some((m, dst)),
            None => {
                app.store.retry.lock().unwrap().record(&key(m.i), now);
                elogln!(
                    "cache: keeping file {} of {hx}: no safe name in the keep directory",
                    m.i
                );
                None
            }
        })
        .collect();
    if moves.is_empty() {
        return Ok(());
    }
    drop(h);
    let mut out = take_out(&app.session, &app.store, id, Resume::Keep).await;
    // on disk at once: a crash before the first file lands costs no check of every piece
    if let Some(have) = &out.resume {
        if let Err(e) = put_resume_off(&app.store.dirs.cache, hx, have).await {
            elogln!("cache: resume data of {hx}: {e}");
        }
    }
    for (KeepMove { i, src, rel }, dst) in moves {
        let (s, d) = (src.clone(), dst.clone());
        let first = tokio::task::spawn_blocking(move || {
            keep_first(
                &s,
                &d,
                |a, b| std::fs::rename(a, b),
                |a, b| std::fs::hard_link(a, b),
            )
        })
        .await;
        let r = match first {
            Ok(Ok(false)) => {
                // another volume: a part file is made, recorded first (`Index::parts`)
                let part = keep_part_path(&dst);
                match app.store.note_part(&part) {
                    // not recorded on disk: no copy now; a failed move, tried after its backoff
                    Err(e) => Ok(Err(e)),
                    Ok(leftover) => {
                        let (s, d, p) = (src.clone(), dst.clone(), part.clone());
                        let r = tokio::task::spawn_blocking(move || {
                            keep_copy_over(&s, &d, &p, leftover, copy_new, |a, b| {
                                std::fs::hard_link(a, b)
                            })
                        })
                        .await;
                        // a copy task that died leaves its part recorded
                        if let Ok(c) = &r {
                            app.store.part_done(&part, c.refused);
                        }
                        r.map(|c| c.result)
                    }
                }
            }
            Ok(Ok(true)) => Ok(Ok(())),
            other => other.map(|r| r.map(|_| ())),
        };
        let moved = moved_file(r.as_ref().ok(), src.exists(), dst.exists());
        if moved {
            if let (Some(have), Some(&(off, len))) = (out.resume.as_mut(), offsets.get(i)) {
                clear_file_pieces(have, piece, total, off, len);
            }
            if let Some(e) = app.store.index.lock().unwrap().torrents.get_mut(hx) {
                e.files[i].kept = Some(rel);
            }
            app.store.retry.lock().unwrap().forget_one(&key(i));
            app.store.mark_dirty();
            app.store.save();
            if let Some(have) = &out.resume {
                if let Err(e) = put_resume_off(&app.store.dirs.cache, hx, have).await {
                    elogln!("cache: resume data of {hx}: {e}");
                }
            }
            logln!("Kept {}", dst.display());
        } else {
            app.store.retry.lock().unwrap().record(&key(i), now);
            match r {
                Ok(Err(e)) => elogln!("cache: keeping file {i} of {hx}: {e}"),
                Ok(Ok(())) => {}
                Err(e) => elogln!("cache: keeping file {i} of {hx}: {e}"),
            }
        }
    }
    out.load(app).await.map(|_| ())
}

/// A kept file goes back under the cache rules: drop the torrent, move the file to its
/// place in the cache, add the torrent back so librqbit re-verifies every piece. A torrent not in
/// the session may have pieces waiting for its next load (parked on disk, or in `unloaded`), the
/// file's among them cleared when it was kept: they go too (`forget_pieces`), or the load would
/// resume from them and fetch the file again rather than find it.
async fn move_from_keep(app: &App, hx: &str, i: usize) -> Result<(), Fail> {
    let id = Id20::from_str(hx).map_err(fail_internal)?;
    let e = app
        .store
        .entry(hx)
        .ok_or_else(|| Fail::NotFound("unknown torrent".into()))?;
    let Some(src) = app.store.kept_path(&e.files[i]) else {
        return Ok(()); // already gone from the keep directory
    };
    if app.store.any_readers(id) {
        return Err(Fail::Conflict("the torrent is being read".into()));
    }
    let info = std::fs::read(app.store.info_path(hx)).map_err(fail_internal)?;
    let meta = parse_info(&info).map_err(fail_internal)?;
    let dst = join_inside(&app.store.torrent_dir(hx), &rel_of(&meta.files[i].0))
        .ok_or_else(|| fail_internal("unsafe path"))?;
    take_out(&app.session, &app.store, id, Resume::Discard)
        .await
        .discard();
    forget_pieces(&app.store.unloaded, &app.store.dirs.cache, hx);
    let moved = move_file(&src, &dst);
    if moved.is_ok() {
        prune_keep_dirs(app, &src);
    }
    Removed {
        hx: hx.to_string(),
        resume: None,
    }
    .load(app)
    .await?;
    moved.map_err(fail_internal)
}

/// A torrent's pieces kept for its next load, gone: its resume files and its place in `unloaded`.
/// Its next load checks every piece.
fn forget_pieces(unloaded: &Mutex<HashMap<String, Removed>>, cache: &Path, hx: &str) {
    if let Some(out) = unloaded.lock().unwrap().remove(hx) {
        out.discard();
    }
    remove_resume_files(cache, hx);
}

/// PUT …/mode for some files of a torrent.
pub async fn set_mode(
    app: &Arc<App>,
    hx: &str,
    files: Option<usize>,
    mode: Mode,
) -> Result<Value, Fail> {
    if !app.store.persistent && mode != Mode::Stream {
        return Err(Fail::Conflict("the cache is off (--no-cache)".into()));
    }
    prepare_load(app, hx).await;
    let hx = hx.to_string();
    with_ops(app, move |a| async move {
        let (app, hx) = (&*a, hx.as_str());
        let e = app
            .store
            .entry(hx)
            .ok_or_else(|| Fail::NotFound("unknown torrent".into()))?;
        let idxs: Vec<usize> = match files {
            Some(i) if i < e.files.len() => vec![i],
            Some(_) => return Err(Fail::NotFound("no such file".into())),
            None => (0..e.files.len()).collect(),
        };
        if mode == Mode::Warm {
            let total: u64 = idxs.iter().map(|&i| e.files[i].length).sum();
            if total > app.store.limit() {
                return Err(Fail::Conflict("larger than the cache limit".into()));
            }
        }
        for &i in &idxs {
            if mode != Mode::Keep && e.files[i].kept.is_some() {
                move_from_keep(app, hx, i).await?;
                if let Some(t) = app.store.index.lock().unwrap().torrents.get_mut(hx) {
                    t.files[i].kept = None;
                }
            }
            if let Some(t) = app.store.index.lock().unwrap().torrents.get_mut(hx) {
                t.files[i].mode = mode;
                t.last_used = now();
            }
        }
        app.store.clear_holds(hx, &idxs);
        app.store.mark_dirty();
        let id = Id20::from_str(hx).map_err(fail_internal)?;
        if mode != Mode::Stream {
            ensure_loaded(app, hx, true, vec![]).await?;
        }
        apply(app, id).await;
        app.store.save();
        Ok(torrent_json(app, hx).unwrap_or(Value::Null))
    })
    .await
}

/// Delete the cached data of a torrent; the index entry, magnet and kept files stay.
async fn drop_cache_locked(app: &App, hx: &str) -> Result<(), Fail> {
    let id = Id20::from_str(hx).map_err(fail_internal)?;
    if app.store.any_readers(id) {
        return Err(Fail::Conflict("the torrent is being read".into()));
    }
    drop_from_session(app, id).await;
    // librqbit removes these only for a torrent it has loaded; after a session list was set aside
    // one the index has not added again still has them.
    remove_resume_files(&app.store.dirs.cache, &hex(id));
    app.store.retry.lock().unwrap().forget(hx);
    app.store.unloaded.lock().unwrap().remove(hx);
    if let Some(d) = join_inside(&app.store.dirs.cache, Path::new(hx)) {
        let _ = std::fs::remove_dir_all(d);
    }
    let n = {
        let mut idx = app.store.index.lock().unwrap();
        let Some(e) = idx.torrents.get_mut(hx) else {
            return Ok(());
        };
        e.cached = false;
        for f in e.files.iter_mut() {
            // The data is gone; warm or unfinished keep would fetch it straight back.
            if f.kept.is_none() {
                f.mode = Mode::Stream;
            }
        }
        e.files.len()
    };
    app.store.clear_holds(hx, &(0..n).collect::<Vec<_>>());
    app.store.mark_dirty();
    Ok(())
}

pub async fn drop_cache(app: &Arc<App>, hx: &str) -> Result<(), Fail> {
    let hx = hx.to_string();
    with_ops(app, move |a| async move {
        let (app, hx) = (&*a, hx.as_str());
        if app.store.entry(hx).is_none() {
            return Err(Fail::NotFound("unknown torrent".into()));
        }
        drop_cache_locked(app, hx).await?;
        app.store.save();
        Ok(())
    })
    .await
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeptAction {
    Delete,
    Leave,
}

fn delete_kept_file(app: &App, f: &FileEntry) {
    let Some(p) = app.store.kept_path(f) else {
        return;
    };
    let _ = std::fs::remove_file(&p);
    prune_keep_dirs(app, &p);
}

/// Remove now-empty folders we created for a kept file, never the keep directory itself.
fn prune_keep_dirs(app: &App, p: &Path) {
    let mut d = p.parent();
    while let Some(dir) = d {
        if dir == app.store.dirs.keep || !dir.starts_with(&app.store.dirs.keep) {
            break;
        }
        if std::fs::remove_dir(dir).is_err() {
            break;
        }
        d = dir.parent();
    }
}

/// Forget a torrent entirely: cached data, metadata and index entry. Kept files need an
/// explicit choice.
pub async fn forget(app: &Arc<App>, hx: &str, kept: Option<KeptAction>) -> Result<(), Fail> {
    let hx = hx.to_string();
    with_ops(app, move |a| async move {
        let (app, hx) = (&*a, hx.as_str());
        let Some(e) = app.store.entry(hx) else {
            // Not in the index (e.g. never registered): still drop it from the session.
            let id = Id20::from_str(hx).map_err(fail_internal)?;
            return match app.session.get(TorrentIdOrHash::Hash(id)) {
                Some(_) => {
                    drop_from_session(app, id).await;
                    app.store.retry.lock().unwrap().forget(hx);
                    app.store.unloaded.lock().unwrap().remove(hx);
                    Ok(())
                }
                None => Err(Fail::NotFound("unknown torrent".into())),
            };
        };
        let has_kept = e.files.iter().any(|f| app.store.kept_path(f).is_some());
        if has_kept && kept.is_none() {
            return Err(Fail::Conflict(
                "the torrent has kept files: add kept=delete or kept=leave".into(),
            ));
        }
        drop_cache_locked(app, hx).await?;
        if kept == Some(KeptAction::Delete) {
            for f in &e.files {
                delete_kept_file(app, f);
            }
        }
        app.store.index.lock().unwrap().torrents.remove(hx);
        let _ = std::fs::remove_file(app.store.info_path(hx));
        let id = Id20::from_str(hx).map_err(fail_internal)?;
        app.store
            .activity
            .lock()
            .unwrap()
            .retain(|(h, _), _| *h != id);
        app.store.mark_dirty();
        app.store.save();
        Ok(())
    })
    .await
}

/// DELETE …/{idx}/kept: delete one kept file from the keep directory.
pub async fn delete_kept(app: &Arc<App>, hx: &str, i: usize) -> Result<(), Fail> {
    let hx = hx.to_string();
    with_ops(app, move |a| async move {
        let (app, hx) = (&*a, hx.as_str());
        let e = app
            .store
            .entry(hx)
            .ok_or_else(|| Fail::NotFound("unknown torrent".into()))?;
        let f = e
            .files
            .get(i)
            .ok_or_else(|| Fail::NotFound("no such file".into()))?;
        if f.kept.is_none() {
            return Err(Fail::NotFound("file is not kept".into()));
        }
        delete_kept_file(app, f);
        if let Some(t) = app.store.index.lock().unwrap().torrents.get_mut(hx) {
            t.files[i].kept = None;
            t.files[i].mode = Mode::Stream;
        }
        app.store.clear_holds(hx, &[i]);
        app.store.mark_dirty();
        app.store.save();
        Ok(())
    })
    .await
}

/// Bytes of verified data per file of a loaded torrent (empty when not loaded/checking).
fn progress(app: &App, id: Id20) -> (Vec<u64>, &'static str) {
    match app.session.get(TorrentIdOrHash::Hash(id)) {
        Some(h) => (h.stats().file_progress, run_of(&h).name()),
        None => (vec![], "unloaded"),
    }
}

fn torrent_json(app: &App, hx: &str) -> Option<Value> {
    let e = app.store.entry(hx)?;
    let id = Id20::from_str(hx).ok()?;
    let (fp, state) = progress(app, id);
    let files: Vec<Value> = e
        .files
        .iter()
        .enumerate()
        .map(|(i, f)| {
            let kp = app.store.kept_path(f);
            let have = if kp.is_some() {
                f.length
            } else {
                fp.get(i).copied().unwrap_or(0)
            };
            json!({
                "path": f.path,
                "length": f.length,
                "mode": f.mode,
                "have": have,
                "complete": have >= f.length,
                "held": f.held,
                "localPath": kp.map(|p| p.display().to_string()),
            })
        })
        .collect();
    Some(json!({
        "infoHash": hx,
        "name": e.name,
        "magnet": e.public_magnet(hx),
        "original": e.original_magnet(hx),
        "fallback": app.store.fallback.lock().unwrap().contains_key(hx),
        "lastUsed": e.last_used,
        "added": e.added,
        "cached": e.cached,
        "state": state,
        "files": files,
    }))
}

/// Bytes of verified data in the cache directory per loaded torrent (kept files excluded:
/// they are no longer part of the loaded torrent's data).
fn cached_bytes(app: &App, id: Id20, e: &TorrentEntry) -> u64 {
    let (fp, _) = progress(app, id);
    fp.iter()
        .enumerate()
        .filter(|(i, _)| e.files.get(*i).is_none_or(|f| f.kept.is_none()))
        .map(|(_, b)| b)
        .sum()
}

pub fn state_json(app: &App) -> Value {
    let hashes: Vec<String> = app
        .store
        .index
        .lock()
        .unwrap()
        .torrents
        .keys()
        .cloned()
        .collect();
    let mut used = 0;
    let mut torrents = Vec::new();
    for hx in hashes {
        if let (Ok(id), Some(e)) = (Id20::from_str(&hx), app.store.entry(&hx)) {
            used += cached_bytes(app, id, &e);
        }
        if let Some(t) = torrent_json(app, &hx) {
            torrents.push(t);
        }
    }
    json!({
        "cache": {
            "dir": app.store.dirs.cache.display().to_string(),
            "used": used,
            "limit": if app.store.persistent { Some(app.store.limit()) } else { None },
            "persistent": app.store.persistent,
        },
        "keepDir": if app.store.persistent { Some(app.store.dirs.keep.display().to_string()) } else { None },
        "torrents": torrents,
        "library": library_json(app),
        "plugins": {
            "available": app.plugins.is_some(),
            "count": app.plugins.as_ref().map_or(0, |p| p.count()),
        },
        "fetch": app.fetch_on.load(Ordering::Relaxed),
        "lan": { "discover": app.discover_on.load(Ordering::Relaxed), "tickets": app.lan },
        "share": match &app.shares {
            Some(s) => s.lock().unwrap().state_json(true, crate::api::share_port(app)),
            None => crate::share::Shares::default().state_json(false, None),
        },
        "remotes": {
            "available": app.remotes.is_some(),
            "count": app.remotes.as_ref().map_or(0, |r| r.lock().unwrap().list.len())
                + app.nearby.as_ref().map_or(0, |n| n.lock().unwrap().data.hosts.len()),
        },
        "nearby": {
            "available": app.nearby.is_some(),
            "asking": crate::api::asking(app).unwrap_or(0),
        },
    })
}

fn library_json(app: &App) -> Value {
    match &app.library {
        Some(l) => {
            let c = l.counts();
            json!({ "available": true, "rev": c.rev, "items": c.items, "attachments": c.attachments,
                    "tombstones": c.tombstones, "bytes": l.file_bytes() })
        }
        None => {
            json!({ "available": false, "rev": 0, "items": 0, "attachments": 0, "tombstones": 0, "bytes": 0 })
        }
    }
}

/// GET …/have: merged byte ranges of the file that are verified on disk.
pub fn have_ranges(app: &App, hx: &str, i: usize) -> Result<Value, Fail> {
    let e = app
        .store
        .entry(hx)
        .ok_or_else(|| Fail::NotFound("unknown torrent".into()))?;
    let f = e
        .files
        .get(i)
        .ok_or_else(|| Fail::NotFound("no such file".into()))?;
    let range = |r: Vec<(u64, u64)>, checking: bool| {
        let have: u64 = r.iter().map(|(s, e)| e - s).sum();
        json!({ "length": f.length, "have": have, "complete": have >= f.length, "checking": checking,
                "ranges": r.iter().map(|(s, e)| json!([s, e])).collect::<Vec<_>>() })
    };
    if app.store.kept_path(f).is_some() {
        return Ok(range(
            if f.length > 0 {
                vec![(0, f.length)]
            } else {
                vec![]
            },
            false,
        ));
    }
    let id = Id20::from_str(hx).map_err(fail_internal)?;
    let Some(h) = app.session.get(TorrentIdOrHash::Hash(id)) else {
        return Ok(range(vec![], false));
    };
    let geo = h.with_metadata(|m| {
        (
            m.lengths().default_piece_length() as u64,
            m.lengths().total_length(),
            m.file_infos.get(i).map(|fi| fi.offset_in_torrent),
        )
    });
    let (piece, total, Some(off)) = geo.map_err(fail_internal)? else {
        return Err(Fail::NotFound("no such file".into()));
    };
    let api = librqbit::Api::new(app.session.clone(), None);
    match api.api_dump_haves(TorrentIdOrHash::Hash(id)) {
        Ok((bf, _)) => Ok(range(
            file_ranges(bf.as_raw_slice(), piece, total, off, f.length),
            false,
        )),
        Err(_) => Ok(range(vec![], true)),
    }
}

/// Once a second's worth of housekeeping, every 2 s: apply plans, evict, save.
pub async fn housekeeping(app: Arc<App>) {
    let mut t = tokio::time::interval(std::time::Duration::from_secs(2));
    // A pass that took long (waiting on `ops`) is followed by one 2 s later, not by a burst.
    t.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        t.tick().await;
        tick(&app).await;
        if let Some(l) = &app.library {
            l.save();
        }
    }
}

pub async fn tick(app: &App) {
    let _g = app.store.ops.lock().await;
    app.viewers.lock().unwrap().sweep(now());
    {
        let f = all_facts(app);
        let l = app.pressure.lock().unwrap().tick(
            now(),
            downloads::stream_incomplete(&f),
            downloads::reader_waiting(&f),
        );
        app.level
            .send_if_modified(|cur| std::mem::replace(cur, l) != l);
    }
    let ids: Vec<Id20> = app
        .session
        .with_torrents(|it| it.map(|(_, h)| h.info_hash()).collect());
    if !app.store.persistent && !page_alive(app) {
        // --no-cache keeps the old dead-man switch: no page for 90 s, drop everything.
        for id in ids {
            drop_from_session(app, id).await;
            app.store.index.lock().unwrap().torrents.remove(&hex(id));
        }
        app.store.activity.lock().unwrap().clear();
        return;
    }
    for &id in &ids {
        apply(app, id).await;
    }
    load_unloaded(app).await;
    if app.store.persistent {
        let alive = page_alive(app);
        let mut rows: Vec<(String, u64, u64, bool)> = Vec::new();
        for &id in &ids {
            let hx = hex(id);
            let (Some(h), Some(e)) = (
                app.session.get(TorrentIdOrHash::Hash(id)),
                app.store.entry(&hx),
            ) else {
                continue;
            };
            let checking = !run_of(&h).settled();
            let pin = checking || pinned(&views(app, &h, &e, alive)) || app.store.any_readers(id);
            rows.push((hx, cached_bytes(app, id, &e), e.last_used, pin));
        }
        let items: Vec<CacheItem> = rows
            .iter()
            .map(|(h, b, l, p)| CacheItem {
                hash: h,
                bytes: *b,
                last_used: *l,
                pinned: *p,
            })
            .collect();
        let evict: Vec<String> = pick_evictions(&items, app.store.limit())
            .into_iter()
            .map(str::to_string)
            .collect();
        for hx in evict {
            logln!("Cache over its limit: evicting {hx}");
            if let Err(e) = drop_cache_locked(app, &hx).await {
                elogln!("cache: evicting {hx}: {e:?}");
            }
        }
    }
    app.store.save();
    refresh_downloads(app);
}

/// `ErrorRetry`'s key for loading again a torrent in `Store::unloaded`.
fn load_key(hx: &str) -> String {
    format!("{hx}/load")
}

/// Loads again the torrents taken out whose load failed, or whose pieces could not be put back
/// (`Store::unloaded`), once their backoff allows (30 s, doubling to 10 min): a passing failure
/// (the stored metadata unreadable for a moment, a resume file still delete-pending) must not stop a
/// warm or keep download for the rest of the run. One loaded again meanwhile (a play) or forgotten
/// is dropped; one that wants no data has its pieces parked and is loaded when next asked for.
/// Caller holds `ops`.
async fn load_unloaded(app: &App) {
    let now = std::time::Instant::now();
    let key = load_key;
    let due: Vec<String> = {
        let retry = app.store.retry.lock().unwrap();
        app.store
            .unloaded
            .lock()
            .unwrap()
            .keys()
            .filter(|hx| retry.ready(&key(hx), now))
            .cloned()
            .collect()
    };
    for hx in due {
        let Some(out) = app.store.unloaded.lock().unwrap().remove(&hx) else {
            continue;
        };
        let loaded = Id20::from_str(&hx)
            .ok()
            .and_then(|id| app.session.get(TorrentIdOrHash::Hash(id)))
            .is_some();
        match app.store.entry(&hx) {
            Some(e) if !loaded && wants_data(&e) => {}
            Some(_) if !loaded => {
                if out.resume.is_some() && out.put(&app.store.dirs.cache).await.is_err() {
                    app.store.retry.lock().unwrap().record(&key(&hx), now);
                    app.store.unloaded.lock().unwrap().insert(hx, out);
                } else {
                    app.store.retry.lock().unwrap().forget_one(&key(&hx));
                }
                continue;
            }
            _ => {
                out.discard();
                app.store.retry.lock().unwrap().forget_one(&key(&hx));
                continue;
            }
        }
        app.store.retry.lock().unwrap().record(&key(&hx), now);
        match out.load(app).await {
            Ok(_) => {
                logln!("cache: {hx} loaded again");
                app.store.retry.lock().unwrap().forget_one(&key(&hx));
            }
            Err(e) => elogln!("cache: loading {hx} again: {e:?}"),
        }
    }
}

// ---- "fetching now": the user's pauses, stop all, and the list. ----

/// The files a pause or resume names: one, or the whole torrent.
fn scope(app: &App, hx: &str, idx: Option<usize>) -> Result<(TorrentEntry, Vec<usize>), Fail> {
    let e = app
        .store
        .entry(hx)
        .ok_or_else(|| Fail::NotFound("unknown torrent".into()))?;
    let files = match idx {
        Some(i) if i < e.files.len() => vec![i],
        Some(_) => return Err(Fail::NotFound("no such file".into())),
        None => (0..e.files.len()).collect(),
    };
    Ok((e, files))
}

fn loaded_progress(app: &App, id: Id20) -> Vec<u64> {
    app.session
        .get(TorrentIdOrHash::Hash(id))
        .map(|h| h.stats().file_progress)
        .unwrap_or_default()
}

/// Hold what is being fetched of these files now (files that would start later are not held).
fn hold_files(app: &App, id: Id20, e: &TorrentEntry, files: &[usize]) {
    let hx = hex(id);
    let f = facts(app, id, &loaded_progress(app, id), e, page_alive(app));
    for &i in files {
        if let Some(h) = f.get(i).and_then(downloads::hold_for_pause) {
            app.store.set_hold(&hx, i, h);
        }
    }
}

async fn settle(app: &App, ids: &[Id20]) -> Value {
    settle_as(app, ids, Asked::Auto).await
}

/// `settle` for the user's resume: an errored torrent among them that is wanted again is started
/// again even when that checks all its data (a full disk the user has freed, say).
async fn settle_as(app: &App, ids: &[Id20], asked: Asked) -> Value {
    for &id in ids {
        apply_as(app, id, asked).await;
    }
    app.store.save();
    refresh_downloads(app)
}

/// POST …/pause: hold a torrent's (or one file's) fetching files.
pub async fn pause_files(app: &Arc<App>, hx: &str, idx: Option<usize>) -> Result<Value, Fail> {
    let hx = hx.to_string();
    with_ops(app, move |a| async move {
        let (app, hx) = (&*a, hx.as_str());
        let (e, files) = scope(app, hx, idx)?;
        let id = Id20::from_str(hx).map_err(fail_internal)?;
        hold_files(app, id, &e, &files);
        Ok(settle(app, &[id]).await)
    })
    .await
}

/// POST …/resume: end the user's hold on a torrent (or one file).
pub async fn resume_files(app: &Arc<App>, hx: &str, idx: Option<usize>) -> Result<Value, Fail> {
    prepare_load(app, hx).await;
    let hx = hx.to_string();
    with_ops(app, move |a| async move {
        let (app, hx) = (&*a, hx.as_str());
        let (e, files) = scope(app, hx, idx)?;
        let id = Id20::from_str(hx).map_err(fail_internal)?;
        let loaded = load_for_resume(app, hx, &e, &files).await;
        end_holds(&app.store, hx, &files, loaded)?;
        Ok(settle_as(app, &[id], Asked::User).await)
    })
    .await
}

/// Does resuming these files need the torrent loaded? A warm or keep file is fetched with no page, so
/// yes; a streamed one is loaded when it is played.
fn load_needed(e: &TorrentEntry, files: &[usize]) -> bool {
    files.iter().any(|&i| {
        e.files
            .get(i)
            .is_some_and(|f| f.mode != Mode::Stream && f.kept.is_none())
    })
}

/// Loads a torrent whose resumed files need it; one librqbit stopped with an error is started
/// again first (the user asks: even when that checks all its data), so its holds end only once
/// that worked. Within its backoff the holds end now: the user's ask is noted, and the bridge starts
/// it by itself once the backoff runs out (`ErrorRetry::take`).
async fn load_for_resume(
    app: &App,
    hx: &str,
    e: &TorrentEntry,
    files: &[usize],
) -> Result<(), Fail> {
    if load_needed(e, files) {
        let h = ensure_loaded(app, hx, true, vec![]).await?;
        resumed(restart_errored(app, &h, Asked::User).await)?;
    }
    Ok(())
}

/// What a resume makes of the restart of its torrent: only a failed load keeps the holds.
fn resumed(r: Restart) -> Result<(), Fail> {
    match r {
        Restart::Failed(f) => Err(f),
        Restart::NotErrored | Restart::Started | Restart::GaveUp | Restart::Wait(_) => Ok(()),
    }
}

/// The hold ends only when the torrent it is on could be loaded; else it stays, to be tried again.
fn end_holds(
    store: &Store,
    hx: &str,
    files: &[usize],
    loaded: Result<(), Fail>,
) -> Result<(), Fail> {
    loaded?;
    store.clear_holds(hx, files);
    Ok(())
}

/// POST /downloads/stop: hold everything fetching, cancel every resolve, and make background
/// work wait until `resume all`.
pub async fn stop_all(app: &Arc<App>) -> Value {
    app.stops.fetch_add(1, Ordering::SeqCst);
    app.quiet.store(true, Ordering::SeqCst);
    app.stop_resolves.notify_waiters();
    with_ops(app, move |a| async move {
        let app = &*a;
        let ids: Vec<Id20> = app
            .session
            .with_torrents(|it| it.map(|(_, h)| h.info_hash()).collect());
        for &id in &ids {
            if let Some(e) = app.store.entry(&hex(id)) {
                hold_files(app, id, &e, &(0..e.files.len()).collect::<Vec<_>>());
            }
        }
        settle(app, &ids).await
    })
    .await
}

/// May a resume all go on once it holds `ops`? Not when a stop all started after it did (it
/// waited outside `ops` for the tracker check): that stop is the newer press and stays.
fn resume_still_wanted(stops_at_start: u64, stops_now: u64) -> bool {
    stops_at_start == stops_now
}

/// Every torrent with a held file: its entry and the held files.
fn held_files(app: &App) -> Vec<(String, TorrentEntry, Vec<usize>)> {
    app.store
        .index
        .lock()
        .unwrap()
        .torrents
        .iter()
        .map(|(h, e)| {
            let f: Vec<usize> = (0..e.files.len()).filter(|&i| e.files[i].held).collect();
            (h.clone(), e.clone(), f)
        })
        .filter(|(_, _, f)| !f.is_empty())
        .collect()
}

/// POST /downloads/resume: every hold ends, and background work may run again. A torrent that cannot
/// be loaded keeps its hold; the rest resume, and the answer is the error.
pub async fn resume_all(app: &Arc<App>) -> Result<Value, Fail> {
    let stops = app.stops.load(Ordering::SeqCst);
    // The torrents this will load (warm and keep files) get their trackers checked first, all
    // together and outside `ops`, as `resume_files` does for one.
    let to_load: Vec<String> = held_files(app)
        .into_iter()
        .filter(|(_, e, f)| load_needed(e, f))
        .map(|(h, _, _)| h)
        .collect();
    prepare_loads(app, &to_load).await;
    with_ops(app, move |a| async move {
        let app = &*a;
        if !resume_still_wanted(stops, app.stops.load(Ordering::SeqCst)) {
            // A stop all came while this waited for the check: the newer press wins.
            let ids: Vec<Id20> = app
                .session
                .with_torrents(|it| it.map(|(_, h)| h.info_hash()).collect());
            return Ok(settle(app, &ids).await);
        }
        app.quiet.store(false, Ordering::SeqCst);
        let held = held_files(app);
        let mut failed = None;
        for (hx, e, files) in &held {
            let loaded = load_for_resume(app, hx, e, files).await;
            if let Err(f) = end_holds(&app.store, hx, files, loaded) {
                elogln!("cache: resuming {hx}: {f:?}");
                failed = Some(f);
            }
        }
        let ids: Vec<Id20> = app
            .session
            .with_torrents(|it| it.map(|(_, h)| h.info_hash()).collect());
        let v = settle_as(app, &ids, Asked::User).await;
        match failed {
            None => Ok(v),
            Some(f) => Err(f),
        }
    })
    .await
}

/// Rebuild the "fetching now" list (every tick and after every pause): `GET /downloads` and
/// `_dl` on the events stream serve it as built.
pub fn refresh_downloads(app: &App) -> Value {
    let alive = page_alive(app);
    let t = now();
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64);
    let handles: Vec<Handle> = app
        .session
        .with_torrents(|it| it.map(|(_, h)| h.clone()).collect());
    let mut torrents = Vec::new();
    let mut sampled_keys: HashSet<(String, usize)> = HashSet::new();
    for h in handles {
        let id = h.info_hash();
        let hx = hex(id);
        let Some(e) = app.store.entry(&hx) else {
            continue;
        };
        let s = h.stats();
        let f = facts(app, id, &s.file_progress, &e, alive);
        let (peers, down, up) = s.live.as_ref().map_or((0, 0, 0), |l| {
            (
                l.snapshot.peer_stats.live as u64,
                l.download_speed.as_bytes(),
                l.upload_speed.as_bytes(),
            )
        });
        let mut files = Vec::new();
        for (i, x) in f.iter().enumerate() {
            let candidate = !x.complete
                && !x.kept
                && (x.active || x.mode != Mode::Stream || x.peeking || x.hold != Hold::None);
            if !candidate {
                continue;
            }
            let have = s.file_progress.get(i).copied().unwrap_or(0);
            let sampled = app
                .store
                .rates
                .lock()
                .unwrap()
                .sample((&hx, i), have, now_ms);
            sampled_keys.insert((hx.clone(), i));
            files.push(downloads::FileIn {
                index: i,
                path: e.files[i].path.clone(),
                length: e.files[i].length,
                have,
                facts: *x,
                sampled,
            });
        }
        torrents.push(downloads::TorrentIn {
            hash: hx,
            name: e.name.clone(),
            state: run_of(&h).name(),
            peers,
            down,
            up,
            files,
        });
    }
    app.store
        .rates
        .lock()
        .unwrap()
        .retain(|h, i| sampled_keys.contains(&(h.to_string(), i)));
    let resolving: Vec<downloads::ResolvingIn> = app
        .store
        .resolving
        .lock()
        .unwrap()
        .iter()
        .map(|r| downloads::ResolvingIn {
            hash: r.hash.clone(),
            name: r.name.clone(),
            since: r.since,
            background: r.background,
        })
        .collect();
    let v = downloads::snapshot(&downloads::Input {
        at: t,
        level: *app.level.borrow(),
        quiet: app.quiet.load(Ordering::SeqCst),
        torrents,
        resolving,
    });
    *app.downloads.lock().unwrap() = Arc::from(v.to_string());
    v
}

/// How a check of every stored tracker went.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Recheck {
    /// Not one name answered: the network is not up yet. Nothing was changed.
    Offline,
    /// Checked; this many trackers did not resolve and are kept, skipped for now.
    Done { skipped: usize },
}

/// The first wait after a start-up pass that found no network, doubled each time it still finds
/// none, up to `OFFLINE_MAX`.
const OFFLINE_FIRST: std::time::Duration = std::time::Duration::from_secs(15);
const OFFLINE_MAX: std::time::Duration = std::time::Duration::from_secs(300);
/// While stored trackers do not resolve, they are all checked again this often.
const SKIPPED_AGAIN: std::time::Duration = std::time::Duration::from_secs(30 * 60);

/// How long to wait after `r` before the next look. `backoff` is the next wait while offline,
/// reset once the network answers. After a pass that answered, the next look comes after
/// `SKIPPED_AGAIN`, and checks again only if some answer may have changed by then
/// (`Seen::recheck_due`: a name that did not answer, or one refused for a private answer).
fn next_recheck(r: Recheck, backoff: &mut std::time::Duration) -> std::time::Duration {
    match r {
        Recheck::Offline => {
            let w = *backoff;
            *backoff = (w * 2).min(OFFLINE_MAX);
            w
        }
        Recheck::Done { .. } => {
            *backoff = OFFLINE_FIRST;
            SKIPPED_AGAIN
        }
    }
}

/// Check every stored torrent's trackers again (one bounded resolution pass over the distinct
/// names) and remember which librqbit may use in this run. Nothing stored changes: a tracker
/// refused now (a private answer) or silent (no network yet) is asked again later. A pass in
/// which no name answers at all says so (`Recheck::Offline`): a start at login may come before
/// the network.
async fn recheck_trackers(app: &App) -> Recheck {
    let lists: Vec<Vec<String>> = app
        .store
        .index
        .lock()
        .unwrap()
        .torrents
        .values()
        .filter(|e| !e.trackers.is_empty())
        .map(|e| e.trackers.clone())
        .collect();
    let any = !app.store.index.lock().unwrap().torrents.is_empty();
    if !any {
        return Recheck::Done { skipped: 0 };
    }
    let own = lists.len();
    // The fallback is checked in the same pass, for the torrents with no usable tracker of their own.
    let mut lists = lists;
    lists.push(crate::trackers::fallback_list());
    let t = std::time::Instant::now();
    let (verdicts, answered) = crate::trackers::filter_many(&lists).await;
    let mut seen = app.store.seen.lock().unwrap();
    let (mut refused, mut skipped) = (0, 0);
    for (i, (list, d)) in lists.iter().zip(&verdicts).enumerate() {
        // Offline, every name is only silent: remembered as such, so the loads that follow do
        // not each wait for the deadline.
        seen.record(list, d, t);
        if i < own {
            refused += d.refused;
            skipped += d.skipped;
        }
    }
    drop(seen);
    if !answered {
        logln!("Trackers: no tracker name resolved (no network yet?); checking again later");
        return Recheck::Offline;
    }
    if refused > 0 {
        logln!("Trackers: {refused} stored tracker(s) not used (not public); kept");
    }
    if skipped > 0 {
        logln!("Trackers: {skipped} stored tracker(s) did not resolve; kept, checked again later");
    }
    Recheck::Done { skipped }
}

/// Of the trackers a handle was loaded with, the torrent's own (an index rebuilt from the handle
/// alone): all but fallback trackers. librqbit's `.session` keeps what a handle was given, so one
/// restored from an earlier run may hold that run's fallback, which this run never gave; every
/// fallback URL is left out then (a torrent whose own were spelt like them gets them as its
/// fallback anyway). `gave`: what this run gave it, for a fallback list that may change.
fn own_trackers(given: Vec<String>, gave: &[String]) -> Vec<String> {
    given
        .into_iter()
        .filter(|t| {
            !crate::trackers::is_fallback(t)
                && !gave.iter().any(|f| {
                    crate::trackers::same_set(std::slice::from_ref(f), std::slice::from_ref(t))
                })
        })
        .collect()
}

/// The trackers a loaded torrent was given, as strings.
fn handle_trackers(h: &Handle) -> Vec<String> {
    h.shared().trackers.iter().map(|u| u.to_string()).collect()
}

/// After a later check: a torrent loaded with trackers this run refused, or lacking a usable one
/// (loaded while the network was down), is loaded again with the right ones, if it is paused and
/// nobody reads it (`trackers::reload_need`); at most `RELOADS_PER_PASS` at a time, since each one
/// checks some of its data. A running one keeps its list until it is next paused. Whether some were
/// left for a later pass.
async fn refresh_trackers(app: &App) -> bool {
    let _g = app.store.ops.lock().await;
    let handles: Vec<(Handle, TorrentEntry)> = app
        .session
        .with_torrents(|it| it.map(|(_, h)| h.clone()).collect::<Vec<_>>())
        .into_iter()
        .filter_map(|h| {
            let e = app.store.entry(&hex(h.info_hash()))?;
            Some((h, e))
        })
        .collect();
    let cands: Vec<(usize, crate::trackers::Reload, bool)> = handles
        .iter()
        .enumerate()
        .map(|(i, (h, e))| {
            let idle = run_of(h) == Run::Paused && !app.store.any_readers(h.info_hash());
            (i, reload_of(app, &hex(h.info_hash()), h, &e.trackers), idle)
        })
        .collect();
    let picked = pick_reloads(&cands, RELOADS_PER_PASS);
    let wanted = pick_reloads(&cands, usize::MAX).len();
    for i in picked.iter().copied() {
        let (h, e) = &handles[i];
        let id = h.info_hash();
        let hx = hex(id);
        logln!("Trackers: loading {hx} again with this run's trackers");
        let out = take_out(&app.session, &app.store, id, Resume::Keep).await;
        if !wants_data(e) {
            // loaded again when next asked for; its verified pieces wait for it on disk
            out.park(&app.store.dirs.cache, &app.store.unloaded).await;
        } else if let Err(err) = out.load(app).await {
            elogln!("cache: reloading {hx}: {err:?}");
        }
    }
    wanted > picked.len()
}

/// Before a paused handle starts (a play, a lease, warm or keep): one holding a tracker this run
/// refused is loaded again first, so it never announces there. Only when nobody reads it (an open
/// stream holds the old handle); `own`: the file of a stream request asking, whose own `Opening`
/// does not count. The caller holds `ops`.
pub async fn reload_refused(app: &App, h: Handle, own: Option<usize>) -> Result<Handle, Fail> {
    let id = h.info_hash();
    let hx = hex(id);
    let need =
        app.store.entry(&hx).is_some_and(|e| {
            reload_of(app, &hx, &h, &e.trackers) == crate::trackers::Reload::Refused
        }) && !app.store.readers_besides(id, own);
    reload_when(h, need, async {
        logln!("Trackers: {hx} holds a tracker refused in this run; loading it again first");
        // librqbit 9.1 deletes the piece bitfield with the handle; it is taken before and put
        // back before the load, so only a torrent still checking is hashed in full.
        let out = take_out(&app.session, &app.store, id, Resume::Keep).await;
        out.load(app)
            .await
            .inspect_err(|err| elogln!("cache: reloading {hx}: {err:?}"))
    })
    .await
}

/// What a caller of `reload_refused` goes on with: the handle it had when nothing is reloaded
/// (`need` false: `reload` never runs), else the new one, or nothing when the load failed. The
/// old handle is out of the session by then: streaming from it, selecting its files or unpausing
/// it would act on a deleted torrent, so it is never handed back.
async fn reload_when<H>(
    old: H,
    need: bool,
    reload: impl std::future::Future<Output = Result<H, Fail>>,
) -> Result<H, Fail> {
    if !need {
        return Ok(old);
    }
    drop(old);
    reload.await
}

/// Does `apply` go on to start the paused handle `old` after `reload_refused` answered `r`? Only
/// when nothing was reloaded: a new handle is checking its data (the next tick goes on with it),
/// and a failed reload left none (`old` is deleted; unpausing it would restart nothing real).
fn start_after_reload<H>(old: &H, r: &Result<H, Fail>, same: impl Fn(&H, &H) -> bool) -> bool {
    matches!(r, Ok(n) if same(n, old))
}

/// Checks the stored trackers again while the start-up pass found no network (backing off), and
/// every `SKIPPED_AGAIN` while any answer may change (`Seen::recheck_due`: a name silent, or
/// refused for a private answer, which a captive portal gives), and reloads paused torrents whose
/// trackers changed. Woken early (`Store::upkeep`) by a load that left trackers to check, and by a
/// pause, so a torrent that was read while its trackers changed gets them once it stops. Runs for
/// the whole run; resolves only here and in the add path, never under `ops`.
pub async fn tracker_upkeep(app: Arc<App>, first: Recheck) {
    let mut backoff = OFFLINE_FIRST;
    let mut r = first;
    let mut wait = next_recheck(r, &mut backoff);
    loop {
        let start = tokio::time::Instant::now();
        let woken = tokio::select! {
            _ = tokio::time::sleep(wait) => false,
            _ = app.store.upkeep.notified() => true,
        };
        if woken {
            let mut ask: Vec<String> = std::mem::take(&mut *app.store.to_ask.lock().unwrap());
            ask.sort();
            ask.dedup();
            ask_trackers(&app, &ask).await;
            let more = refresh_trackers(&app).await;
            wait = wait.saturating_sub(start.elapsed());
            if more {
                wait = wait.min(RELOAD_AGAIN);
            }
            continue;
        }
        if r == Recheck::Offline || app.store.seen.lock().unwrap().recheck_due() {
            r = recheck_trackers(&app).await;
        }
        let more = r != Recheck::Offline && refresh_trackers(&app).await;
        wait = next_recheck(r, &mut backoff);
        if more {
            wait = wait.min(RELOAD_AGAIN);
        }
    }
}

/// Does this torrent fetch or keep data without a page asking (loaded at start-up)?
fn wants_data(e: &TorrentEntry) -> bool {
    e.cached
        || e.files
            .iter()
            .any(|f| f.mode != Mode::Stream && f.kept.is_none())
}

/// On start: make librqbit's restored session and the index agree.
/// Returns how the check of the stored trackers went, for `tracker_upkeep`.
pub async fn reconcile(app: &App) -> Recheck {
    let _g = app.store.ops.lock().await;
    let checked = recheck_trackers(app).await;
    let handles: Vec<Handle> = app
        .session
        .with_torrents(|it| it.map(|(_, h)| h.clone()).collect());
    // Taken out below, finished in the second pass: loaded again if they want data, else discarded.
    let mut taken: HashMap<String, Removed> = HashMap::new();
    for h in handles {
        let id = h.info_hash();
        let hx = hex(id);
        if h.output_folder() != app.store.torrent_dir(&hx) {
            // The cache directory changed since last run: reload from the new place, checked in
            // full. Its bitfield describes the old place; a copy cut off part way can still pass
            // librqbit's sample check (one piece per file, a few more by chance), and a piece
            // marked had is then served unchecked. A moved cache is rare; a wrong byte is not worth it.
            let out = take_out(&app.session, &app.store, id, Resume::Discard).await;
            taken.insert(hx, out);
            continue;
        }
        if let Some(e) = app.store.entry(&hx) {
            // librqbit restored this torrent with the trackers it was given last time. Loading
            // it again deletes its piece bitfield, which `Removed::load` puts back: done here
            // only for one that runs with a tracker this run refused. A paused one with a
            // refused tracker is loaded again before it next starts (`reload_refused`); one that
            // lacks a usable tracker, by `tracker_upkeep` (a few at a time) or when next paused.
            // A tracker that was only silent in the start-up pass is no reason at all.
            let r = reload_of(app, &hx, &h, &e.trackers);
            if reload_at_start(r, !run_of(&h).runs()) {
                logln!("Trackers: {hx} runs with a tracker refused in this run; loading it again");
                let out = take_out(&app.session, &app.store, id, Resume::Keep).await;
                taken.insert(hx, out);
                continue;
            }
            // `/state`'s `fallback` for a handle restored with the fallback (a load in this run
            // records it in `session_trackers`).
            let given = handle_trackers(&h);
            let mut map = app.store.fallback.lock().unwrap();
            if crate::trackers::restored_fallback(&given, &e.trackers) {
                map.insert(hx.clone(), given);
            } else {
                map.remove(&hx);
            }
            continue;
        }
        // In librqbit's session but not in the index (index lost or set aside): rebuild
        // the entry from the verified metadata instead of losing track of the data.
        let info = h.metadata.load().as_ref().map(|m| m.info_bytes.to_vec());
        let gave = app
            .store
            .fallback
            .lock()
            .unwrap()
            .get(&hx)
            .cloned()
            .unwrap_or_default();
        let trackers = checked_trackers(app, &hx, &own_trackers(handle_trackers(&h), &gave))
            .await
            .keep;
        match info {
            Some(info) => {
                if let Err(e) = register(app, info, trackers, vec![]).await {
                    elogln!("cache: recovering {hx}: {e:?}");
                }
            }
            None => {
                take_out(&app.session, &app.store, id, Resume::Discard)
                    .await
                    .discard();
            }
        }
    }
    let entries: Vec<(String, TorrentEntry)> = app
        .store
        .index
        .lock()
        .unwrap()
        .torrents
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    for (hx, e) in entries {
        // A kept file the user deleted or moved: stop tracking it as kept, never re-fetch it behind their back.
        let gone: Vec<usize> = e
            .files
            .iter()
            .enumerate()
            .filter(|(_, f)| f.kept.is_some() && app.store.kept_path(f).is_none())
            .map(|(i, _)| i)
            .collect();
        if !gone.is_empty() {
            if let Some(t) = app.store.index.lock().unwrap().torrents.get_mut(&hx) {
                for i in gone {
                    t.files[i].kept = None;
                    t.files[i].mode = Mode::Stream;
                }
            }
            app.store.mark_dirty();
        }
        if wants_data(&e) {
            let r = match taken.remove(&hx) {
                Some(out) => out.load(app).await,
                None => ensure_loaded(app, &hx, true, vec![]).await,
            };
            if let Err(err) = r {
                elogln!("cache: reloading {hx}: {err:?}");
            }
        }
    }
    finish_unloaded(taken, &app.store.dirs.cache, &app.store.unloaded).await;
    app.store.save();
    checked
}

/// The torrents `reconcile` took out and did not load again (they want no data): loaded again
/// when next asked for. One that kept its pieces (a refused tracker) parks them for that load; one
/// whose cache moved kept none and is checked in full then.
async fn finish_unloaded(
    taken: HashMap<String, Removed>,
    cache: &Path,
    unloaded: &Mutex<HashMap<String, Removed>>,
) {
    for (_, out) in taken {
        out.park(cache, unloaded).await;
    }
}

/// On exit: pause everything so librqbit's session records it paused.
pub async fn pause_all(app: &App) {
    let handles: Vec<Handle> = app
        .session
        .with_torrents(|it| it.map(|(_, h)| h.clone()).collect());
    for h in handles {
        if run_of(&h) == Run::Live {
            pause(app, &h).await;
        }
    }
    app.store.mark_dirty();
    app.store.save();
}

#[cfg(test)]
mod tests {
    use super::*;

    const H: &str = "08ada5a7a6183aae1e09d831df6748d566095a10";

    fn file(mode: Mode, held: bool, kept: bool) -> FileEntry {
        FileEntry {
            path: "a.mkv".into(),
            length: 10,
            mode,
            kept: kept.then(|| "a.mkv".into()),
            held,
        }
    }

    fn entry(files: Vec<FileEntry>) -> TorrentEntry {
        TorrentEntry {
            name: "t".into(),
            magnet: String::new(),
            trackers: vec![],
            files,
            last_used: 0,
            added: 0,
            cached: false,
        }
    }

    #[test]
    fn a_torrent_in_error_is_started_again_with_a_backoff() {
        use std::time::{Duration, Instant};
        let mut r = ErrorRetry::default();
        let t0 = Instant::now();
        let s = Duration::from_secs;
        let mut take = |at| r.take(H, at, Why::Other, true, Asked::Auto) == Retry::Now;
        // the first at once, then 30 s, 60 s, ... up to 10 min between restarts
        assert!(take(t0));
        assert!(!take(t0 + s(29)));
        assert!(take(t0 + s(30)));
        assert!(!take(t0 + s(30 + 59)));
        assert!(take(t0 + s(90)));
        let mut at = t0 + s(90);
        let mut wait = s(120);
        for _ in 0..8 {
            assert!(!take(at + wait - s(1)));
            at += wait;
            assert!(take(at));
            wait = (wait * 2).min(RETRY_MAX);
        }
        assert_eq!(wait, s(600), "capped at 10 min");
        // 20 min without a restart: forgotten, the next wait is 30 s again
        let later = at + s(1200);
        assert!(take(later));
        assert!(!take(later + s(29)));
        assert!(take(later + s(30)));
        // another torrent has its own count
        assert_eq!(
            r.take("ab", later, Why::Other, true, Asked::Auto),
            Retry::Now
        );
    }

    /// The whole rule: (why, cheap, asked) once the backoff allows, and every one of them while it
    /// does not. The bridge by itself restarts only a cheap one whose disk was not full; the user
    /// always may. A give-up is not counted: it is decided again next time.
    #[test]
    fn who_may_restart_an_errored_torrent_and_when() {
        use std::time::{Duration, Instant};
        let t0 = Instant::now();
        let s = Duration::from_secs;
        for why in [Why::DiskFull, Why::Other] {
            for cheap in [false, true] {
                for asked in [Asked::Auto, Asked::User] {
                    let want = if asked == Asked::User || (why == Why::Other && cheap) {
                        Retry::Now
                    } else {
                        Retry::GiveUp
                    };
                    let case = format!("{why:?} cheap={cheap} {asked:?}");
                    let mut r = ErrorRetry::default();
                    assert_eq!(r.take(H, t0, why, cheap, asked), want, "{case}");
                    // a give-up counts nothing: the same answer at once
                    if want == Retry::GiveUp {
                        assert_eq!(r.take(H, t0, why, cheap, asked), Retry::GiveUp, "{case}");
                        assert_eq!(
                            r.take(H, t0, why, cheap, Asked::User),
                            Retry::Now,
                            "{case}: the user still may"
                        );
                    }
                    // within the backoff every caller waits, the user too
                    for w in [Why::DiskFull, Why::Other] {
                        for c in [false, true] {
                            for a in [Asked::Auto, Asked::User] {
                                assert_eq!(r.take(H, t0 + s(29), w, c, a), Retry::Wait, "{case}");
                            }
                        }
                    }
                    // the user asked within it (above): the next start is the user's
                    assert_eq!(
                        r.take(H, t0 + s(30), why, cheap, asked),
                        Retry::Now,
                        "{case}"
                    );
                }
            }
        }
    }

    /// A user's play or resume within the backoff is not lost: the start once it runs out counts
    /// as the user's, whoever asks then (the tick's own pass), a full disk or no resume file too.
    /// The flag is used once, and forget clears it; the bridge's own ask within the backoff sets
    /// nothing.
    #[test]
    fn a_users_ask_within_the_backoff_is_kept_for_the_next_start() {
        use std::time::{Duration, Instant};
        let t0 = Instant::now();
        let s = Duration::from_secs;
        let auto = |why, cheap| {
            if why == Why::Other && cheap {
                Retry::Now
            } else {
                Retry::GiveUp
            }
        };
        for why in [Why::DiskFull, Why::Other] {
            for cheap in [false, true] {
                let case = format!("{why:?} cheap={cheap}");
                // the bridge's own ask within the backoff: nothing kept
                let mut r = ErrorRetry::default();
                assert_eq!(r.take(H, t0, why, cheap, Asked::User), Retry::Now);
                assert_eq!(r.left(H, t0 + s(10)), s(20), "{case}");
                assert_eq!(r.take(H, t0 + s(10), why, cheap, Asked::Auto), Retry::Wait);
                assert_eq!(
                    r.take(H, t0 + s(30), why, cheap, Asked::Auto),
                    auto(why, cheap),
                    "{case}"
                );
                // the user's: the tick's start once it ran out is the user's
                let mut r = ErrorRetry::default();
                assert_eq!(r.take(H, t0, why, cheap, Asked::User), Retry::Now);
                assert_eq!(r.take(H, t0 + s(10), why, cheap, Asked::User), Retry::Wait);
                assert!(r.user_waits(H, t0 + s(10)));
                assert_eq!(
                    r.take(H, t0 + s(20), why, cheap, Asked::Auto),
                    Retry::Wait,
                    "{case}: still waits"
                );
                assert_eq!(
                    r.take(H, t0 + s(30), why, cheap, Asked::Auto),
                    Retry::Now,
                    "{case}"
                );
                assert!(!r.user_waits(H, t0 + s(30)), "{case}: used once");
                assert_eq!(
                    r.take(H, t0 + s(90), why, cheap, Asked::Auto),
                    auto(why, cheap),
                    "{case}"
                );
                // forget clears it
                let mut r = ErrorRetry::default();
                assert_eq!(r.take(H, t0, why, cheap, Asked::User), Retry::Now);
                assert_eq!(r.take(H, t0 + s(10), why, cheap, Asked::User), Retry::Wait);
                r.forget(H);
                assert!(!r.user_waits(H, t0 + s(10)));
                assert_eq!(r.left(H, t0 + s(10)), Duration::ZERO);
                assert_eq!(
                    r.take(H, t0 + s(10), why, cheap, Asked::Auto),
                    auto(why, cheap),
                    "{case}"
                );
            }
        }
    }

    /// A user's ask within the backoff goes stale: once the torrent was seen running, and one
    /// backoff period after the backoff ended. Then the bridge's own rules apply again.
    #[test]
    fn a_users_ask_within_the_backoff_goes_stale() {
        use std::time::{Duration, Instant};
        let t0 = Instant::now();
        let s = Duration::from_secs;
        let day = s(86_400);
        // the reviewer's case: asked, seen running, a full disk a day later
        let mut r = ErrorRetry::default();
        assert_eq!(r.take(H, t0, Why::DiskFull, false, Asked::User), Retry::Now);
        assert_eq!(
            r.take(H, t0 + s(5), Why::DiskFull, false, Asked::User),
            Retry::Wait
        );
        r.running(H);
        let later = t0 + day;
        assert_eq!(
            r.take(H, later, Why::DiskFull, false, Asked::Auto),
            Retry::GiveUp
        );
        // seen running inside the window: used up even then
        let mut r = ErrorRetry::default();
        assert_eq!(r.take(H, t0, Why::DiskFull, false, Asked::User), Retry::Now);
        assert_eq!(
            r.take(H, t0 + s(5), Why::DiskFull, false, Asked::User),
            Retry::Wait
        );
        r.running(H);
        assert_eq!(
            r.take(H, t0 + s(31), Why::DiskFull, false, Asked::Auto),
            Retry::GiveUp
        );
        // never seen running: honoured until one backoff period (30 s) after the backoff (30 s)
        for (at, want) in [
            (s(59), Retry::Now),
            (s(60), Retry::Now),
            (s(61), Retry::GiveUp),
        ] {
            let mut r = ErrorRetry::default();
            assert_eq!(r.take(H, t0, Why::DiskFull, false, Asked::User), Retry::Now);
            assert_eq!(
                r.take(H, t0 + s(5), Why::DiskFull, false, Asked::User),
                Retry::Wait
            );
            assert_eq!(r.user_waits(H, t0 + at), want == Retry::Now, "{at:?}");
            assert_eq!(
                r.take(H, t0 + at, Why::DiskFull, false, Asked::Auto),
                want,
                "{at:?}"
            );
            assert!(!r.user_waits(H, t0 + at), "gone either way");
        }
        // a day later without anything in between
        let mut r = ErrorRetry::default();
        assert_eq!(r.take(H, t0, Why::DiskFull, false, Asked::User), Retry::Now);
        assert_eq!(
            r.take(H, t0 + s(5), Why::DiskFull, false, Asked::User),
            Retry::Wait
        );
        assert_eq!(
            r.take(H, t0 + day, Why::DiskFull, false, Asked::Auto),
            Retry::GiveUp
        );
    }

    /// A load that failed starts its backoff at once (the tick does not try it again in the same
    /// pass), and one the tick counted itself is not counted twice.
    #[test]
    fn a_failed_load_waits_its_backoff_counted_once() {
        use std::time::{Duration, Instant};
        let t0 = Instant::now();
        let k = load_key(H);
        let mut r = ErrorRetry::default();
        r.record_once(&k, t0);
        assert!(!r.ready(&k, t0), "not again in the same tick");
        assert_eq!(r.left(&k, t0), RETRY_FIRST);
        r.record_once(&k, t0 + Duration::from_secs(1));
        assert_eq!(r.left(&k, t0), RETRY_FIRST, "counted once");
        r.record_once(&k, t0 + RETRY_FIRST);
        assert_eq!(
            r.left(&k, t0 + RETRY_FIRST),
            RETRY_FIRST * 2,
            "the next failure doubles"
        );
    }

    #[test]
    fn a_give_up_is_said_once_until_the_torrent_starts_again() {
        let t0 = std::time::Instant::now();
        let mut r = ErrorRetry::default();
        assert!(r.say_once(H));
        assert!(!r.say_once(H));
        assert!(r.say_once("ab"), "per torrent");
        assert_eq!(r.take(H, t0, Why::DiskFull, false, Asked::User), Retry::Now);
        assert!(r.say_once(H), "said again after a restart");
        // an error that cleared some other way (seen running): a later one is said again
        assert!(!r.say_once(H));
        r.running(H);
        assert!(r.say_once(H), "said again once seen running");
    }

    #[test]
    fn forgetting_a_torrent_forgets_its_restarts_and_its_kept_files() {
        let t0 = std::time::Instant::now();
        let mut r = ErrorRetry::default();
        r.record(H, t0);
        r.record(&format!("{H}/0"), t0);
        r.record(&format!("{H}/12"), t0);
        r.record("ab/0", t0);
        assert!(r.say_once(H));
        assert!(!r.ready(H, t0));
        r.forget(H);
        assert!(r.ready(H, t0));
        assert!(r.ready(&format!("{H}/0"), t0));
        assert!(r.ready(&format!("{H}/12"), t0));
        assert!(!r.ready("ab/0", t0), "another torrent's stays");
        assert!(r.say_once(H), "said again");
    }

    #[test]
    fn a_full_disk_is_known_by_its_words_and_this_oss_number() {
        // Windows, through librqbit's chain (`{e:?}`): its context, then the OS's localised words
        let win = "error writing to file 0 (\"a.mkv\")\n\nCaused by:\n    There is not enough space on the disk. (os error 112)";
        assert_eq!(classify_error(win, true), Why::DiskFull);
        // another language: the number alone
        let de = "error writing to file 0 (\"a.mkv\")\n\nCaused by:\n    Auf dem Datenträger ist nicht genügend Speicherplatz vorhanden. (os error 112)";
        assert_eq!(classify_error(de, true), Why::DiskFull);
        assert_eq!(classify_error("x (os error 39)", true), Why::DiskFull);
        assert_eq!(classify_error("x (os error 1295)", true), Why::DiskFull);
        // Linux, macOS, Android: pwritev through nix
        let nix = "error writing to file 1 (\"b.mkv\")\n\nCaused by:\n    0: error calling pwritev\n    1: ENOSPC: No space left on device";
        assert_eq!(classify_error(nix, false), Why::DiskFull);
        // past 2 GiB on a 32-bit system: std's write
        let std = "error writing to file 0 (\"a\")\n\nCaused by:\n    No space left on device (os error 28)";
        assert_eq!(classify_error(std, false), Why::DiskFull);
        assert_eq!(
            classify_error("EDQUOT: Disk quota exceeded", false),
            Why::DiskFull
        );
        // another OS's number means another thing: Linux's 112 is "host is down"
        assert_eq!(classify_error("x (os error 112)", false), Why::Other);
        assert_eq!(classify_error("x (os error 28)", true), Why::Other);
        // not a full disk
        let denied =
            "error writing to file 0 (\"a\")\n\nCaused by:\n    Access is denied. (os error 5)";
        assert_eq!(classify_error(denied, true), Why::Other);
        assert_eq!(
            classify_error("EACCES: Permission denied", false),
            Why::Other
        );
        assert_eq!(classify_error("", false), Why::Other);
    }

    #[test]
    fn a_torrent_taken_out_keeps_memory_first_then_a_right_length_file() {
        let mem = Some(vec![0xf0]);
        let disk = Some(vec![0xe0]);
        assert_eq!(
            resume_source(mem.clone(), disk.clone(), 1),
            mem,
            "memory wins"
        );
        assert_eq!(resume_source(mem.clone(), None, 1), mem);
        assert_eq!(
            resume_source(None, disk.clone(), 1),
            disk,
            "checking or errored"
        );
        assert_eq!(resume_source(None, disk.clone(), 2), None, "wrong length");
        assert_eq!(resume_source(None, Some(vec![]), 1), None, "empty");
        assert_eq!(resume_source(None, None, 1), None, "none on disk");
    }

    /// Every decision the bridge takes from a loaded torrent's state, as it stood before `Run`
    /// (pinned against the string checks it replaced): (state name, `ManagedTorrent::is_paused`,
    /// then what each site decides). Only the pairs librqbit 9.1 can show: paused is always
    /// flagged paused, live never.
    struct Decides {
        name: &'static str,
        paused: bool,
        /// `Run::runs` (was `restored_runs`): a start-up counts it as running
        runs: bool,
        /// `apply` goes on (else it returns, or restarts an errored one); `tick` does not pin it
        settled: bool,
        /// `torrent_error`, `apply`'s restart branch
        errored: bool,
        /// `apply` and `pause_all` pause it; `/bridge` counts it live
        live: bool,
        /// `refresh_trackers` may load it again (when unread)
        idle: bool,
        /// `ManagedTorrent::is_paused`, which the play path reads itself (a play asks
        /// `reload_refused` first); `apply` unpauses it
        flagged_paused: bool,
    }

    const DECIDES: &[Decides] = &[
        Decides {
            name: "checking",
            paused: false,
            runs: true,
            settled: false,
            errored: false,
            live: false,
            idle: false,
            flagged_paused: false,
        },
        Decides {
            name: "checking",
            paused: true,
            runs: false,
            settled: false,
            errored: false,
            live: false,
            idle: false,
            flagged_paused: true,
        },
        Decides {
            name: "paused",
            paused: true,
            runs: false,
            settled: true,
            errored: false,
            live: false,
            idle: true,
            flagged_paused: true,
        },
        Decides {
            name: "live",
            paused: false,
            runs: true,
            settled: true,
            errored: false,
            live: true,
            idle: false,
            flagged_paused: false,
        },
        Decides {
            name: "error",
            paused: false,
            runs: false,
            settled: false,
            errored: true,
            live: false,
            idle: false,
            flagged_paused: false,
        },
        Decides {
            name: "error",
            paused: true,
            runs: false,
            settled: false,
            errored: true,
            live: false,
            idle: false,
            flagged_paused: true,
        },
    ];

    /// The `Run` librqbit's stats give for a row of `DECIDES`.
    fn run_of_row(name: &str, paused: bool) -> Run {
        use librqbit::TorrentStatsState as S;
        Run::from(&match name {
            "checking" => S::Initializing { paused },
            "paused" => S::Paused,
            "live" => S::Live,
            _ => S::Error,
        })
    }

    #[test]
    fn each_state_decides_as_before() {
        for d in DECIDES {
            let (s, paused) = (d.name, d.paused);
            let at = format!("{s} paused={paused}");
            let run = run_of_row(s, paused);
            assert_eq!(run.name(), s, "name: {at}");
            assert_eq!(run.runs(), d.runs, "runs: {at}");
            // apply's gate and tick's pin
            assert_eq!(run.settled(), d.settled, "settled: {at}");
            assert_eq!(run == Run::Errored, d.errored, "errored: {at}");
            assert_eq!(run == Run::Live, d.live, "live: {at}");
            assert_eq!(run == Run::Paused, d.idle, "idle: {at}");
            // the play path reads the flag itself, as before (`Run` drops it for an errored one)
            assert_eq!(paused, d.flagged_paused, "flagged paused: {at}");
            // apply read `is_paused` past its gate, where only paused and live remain
            if d.settled {
                assert_eq!(run == Run::Paused, paused, "apply: {at}");
            }
        }
    }

    #[test]
    fn state_names_as_before() {
        use librqbit::TorrentStatsState as S;
        let name = |s: S| Run::from(&s).name();
        assert_eq!(name(S::Initializing { paused: false }), "checking");
        assert_eq!(name(S::Initializing { paused: true }), "checking");
        assert_eq!(name(S::Paused), "paused");
        assert_eq!(name(S::Live), "live");
        assert_eq!(name(S::Error), "error");
        assert_eq!(
            Run::from(&S::Initializing { paused: true }),
            Run::Checking { will_run: false }
        );
        assert_eq!(
            Run::from(&S::Initializing { paused: false }),
            Run::Checking { will_run: true }
        );
        // an `anyhow::Error` without the crate: what a bad info-hash gives
        let e = ManagedTorrentState::Error(Id20::from_str("no hash").unwrap_err());
        for paused in [false, true] {
            assert_eq!(Run::from_parts(&e, paused), Run::Errored);
            let none = ManagedTorrentState::None;
            assert_eq!(Run::from_parts(&none, paused), Run::Errored);
        }
        assert_eq!(Run::Errored.name(), "error");
    }

    /// Source without comment lines or whitespace, as `kept_data_deletes` reads it.
    fn squeeze(src: &str) -> String {
        src.lines()
            .filter(|l| !l.trim_start().starts_with("//"))
            .flat_map(|l| l.chars())
            .filter(|c| !c.is_whitespace())
            .collect()
    }

    /// Where squeezed source calls `delete` with a literal `false` last (a method call or the
    /// `Type::delete(..)` form, one line or wrapped by rustfmt with a trailing comma).
    fn kept_data_deletes(code: &str) -> Vec<usize> {
        let mut found = vec![];
        for call in [concat!(".del", "ete("), concat!("::del", "ete(")] {
            let mut at = 0;
            while let Some(i) = code[at..].find(call) {
                let start = at + i + call.len();
                let mut depth = 1;
                let mut end = code.len();
                for (j, c) in code[start..].char_indices() {
                    match c {
                        '(' => depth += 1,
                        ')' => depth -= 1,
                        _ => {}
                    }
                    if depth == 0 {
                        end = start + j;
                        break;
                    }
                }
                let args = &code[start..end];
                if args.strip_suffix(',').unwrap_or(args).ends_with(",false") {
                    found.push(at + i);
                }
                at = end;
            }
        }
        found
    }

    /// `take_out` is the one place a torrent leaves the session with its data kept: anywhere
    /// else, its verified pieces would be lost and its next load would hash every byte again.
    /// Reads the sources, so that a new such call cannot be added unnoticed. Only a literal
    /// `false` is seen: one passed as a variable, or through a helper, gets past it.
    #[test]
    fn only_take_out_takes_a_torrent_out_with_its_data() {
        // the scanner itself: one line, wrapped by rustfmt, `Type::delete`; not `true`
        let one = "s.del\x65te(TorrentIdOrHash::Hash(id), false).await";
        let wrapped = "s\n    .del\x65te(\n        TorrentIdOrHash::Hash(id),\n        false,\n    )\n    .await";
        let ufcs = "Session::del\x65te(&s, TorrentIdOrHash::Hash(id), false).await";
        for f in [one, wrapped, ufcs] {
            assert_eq!(kept_data_deletes(&squeeze(f)).len(), 1, "{f}");
        }
        let gone = "s.del\x65te(TorrentIdOrHash::Hash(id), true).await";
        assert!(kept_data_deletes(&squeeze(gone)).is_empty());

        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        for f in std::fs::read_dir(&src).unwrap() {
            let p = f.unwrap().path();
            if p.extension() != Some(std::ffi::OsStr::new("rs")) {
                continue;
            }
            let code = squeeze(&std::fs::read_to_string(&p).unwrap());
            let found = kept_data_deletes(&code);
            if p.file_name() != Some(std::ffi::OsStr::new("store.rs")) {
                assert!(found.is_empty(), "{}", p.display());
                continue;
            }
            // inside `take_out`: after its start, before the next item (`impl Removed`)
            let from = code.find("asyncfntake_out(").unwrap();
            let to = from + code[from..].find("implRemoved{").unwrap();
            assert_eq!(found.len(), 1, "only in take_out");
            assert!((from..to).contains(&found[0]), "only in take_out");
        }
    }

    /// Every `.rs` file of `bridge/src`, squeezed: (file name, whole, without its tests).
    fn sources() -> Vec<(String, String, String)> {
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut out = Vec::new();
        for f in std::fs::read_dir(&src).unwrap() {
            let p = f.unwrap().path();
            if p.extension() != Some(std::ffi::OsStr::new("rs")) {
                continue;
            }
            let whole = squeeze(&std::fs::read_to_string(&p).unwrap());
            let mut code = whole.clone();
            if let Some(t) = code.find("#[cfg(test)]modtests{") {
                code.truncate(t);
            }
            let name = p.file_name().unwrap().to_string_lossy().into_owned();
            out.push((name, whole, code));
        }
        assert!(out.iter().any(|(n, ..)| n == "store.rs"));
        out
    }

    /// The squeezed item that starts at `sig`, to its matching closing brace.
    fn body_of<'a>(code: &'a str, sig: &str) -> &'a str {
        let from = code.find(sig).unwrap_or_else(|| panic!("{sig} not found"));
        let open = from + code[from..].find('{').unwrap();
        let mut depth = 0;
        for (i, c) in code[open..].char_indices() {
            match c {
                '{' => depth += 1,
                '}' => {
                    depth -= 1;
                    if depth == 0 {
                        return &code[from..open + i + 1];
                    }
                }
                _ => {}
            }
        }
        panic!("{sig} has no end")
    }

    fn store_code() -> String {
        sources()
            .into_iter()
            .find(|(n, ..)| n == "store.rs")
            .unwrap()
            .2
    }

    #[test]
    fn a_body_is_found_to_its_end() {
        let code = squeeze("fn a(x: u8) -> u8 {\n if x { b(\"{x}\") } else { 0 }\n}\nfn c() {}");
        assert_eq!(
            body_of(&code, "fna("),
            "fna(x:u8)->u8{ifx{b(\"{x}\")}else{0}}"
        );
        assert_eq!(body_of(&code, "fnc("), "fnc(){}");
    }

    /// librqbit's own restart (`unpause`) of a torrent in error deletes its resume file and checks
    /// every piece: the bridge calls it in one place only, `apply_as`'s start of a paused handle
    /// (`Run::Paused`, never an errored one), and never names it otherwise (a function pointer) nor
    /// calls the API's own start, which unpauses too. Reads the sources, like the test above.
    #[test]
    fn only_a_paused_handle_is_unpaused() {
        let name = "unp\x61use";
        let api_start = "api_torrent_action_st\x61rt";
        for (file, whole, code) in sources() {
            assert!(!whole.contains(api_start), "{file}");
            let found: Vec<usize> = code.match_indices(name).map(|(i, _)| i).collect();
            if file != "store.rs" {
                assert!(found.is_empty(), "{file}");
                continue;
            }
            assert_eq!(found.len(), 1, "named once, in apply_as");
            let at = found[0];
            assert!(
                code[at..].starts_with("unp\x61use(&h)"),
                "called, on the handle"
            );
            let body = body_of(&code, "asyncfnapply_as(");
            let from = code.find("asyncfnapply_as(").unwrap();
            assert!((from..from + body.len()).contains(&at), "in apply_as");
            let arm = "ifp.run&&run==Run::Paused{ifletErr(e)=app.session.";
            assert!(code[..at].ends_with(arm), "only in its Run::Paused arm");
            assert!(!body_of(&code, "pubasyncfnrestart_errored(").contains(name));
        }
    }

    /// S1 (a): a request dropped while it waits for `ops` never runs its section: the wait is the
    /// request's own (no task piles up behind the lock).
    #[tokio::test]
    async fn a_request_dropped_before_the_lock_runs_nothing() {
        let lock = Arc::new(tokio::sync::Mutex::new(()));
        let ran = Arc::new(AtomicBool::new(false));
        let held = lock.clone().lock_owned().await;
        let r = ran.clone();
        let req = under(&lock, async move { r.store(true, Ordering::SeqCst) });
        let ms = std::time::Duration::from_millis;
        assert!(tokio::time::timeout(ms(20), req).await.is_err());
        drop(held);
        tokio::time::sleep(ms(30)).await;
        assert!(!ran.load(Ordering::SeqCst));
        assert!(lock.try_lock().is_ok(), "and holds nothing");
    }

    /// S1 (b): one dropped once its section began runs it to its end, still holding `ops`.
    #[tokio::test]
    async fn a_request_dropped_in_its_section_runs_it_to_its_end() {
        let lock = Arc::new(tokio::sync::Mutex::new(()));
        let ran = Arc::new(AtomicBool::new(false));
        let (go, rx) = tokio::sync::oneshot::channel::<()>();
        let r = ran.clone();
        let req = under(&lock, async move {
            let _ = rx.await;
            r.store(true, Ordering::SeqCst)
        });
        let ms = std::time::Duration::from_millis;
        assert!(tokio::time::timeout(ms(20), req).await.is_err());
        assert!(lock.try_lock().is_err(), "the section still holds ops");
        go.send(()).unwrap();
        let _ = tokio::time::timeout(ms(500), lock.lock()).await.unwrap();
        assert!(ran.load(Ordering::SeqCst), "ran to its end");
    }

    /// S1, by the sources: `ops` is locked plainly only by the tasks of their own (the tick,
    /// start-up, the start sweep, tracker upkeep); everything a request reaches takes it through
    /// `ops_owned` and runs it `to_end`.
    #[test]
    fn requests_take_ops_only_through_the_helper() {
        let allowed = [
            "pubasyncfntick(",
            "asyncfnrefresh_trackers(",
            "pubasyncfnreconcile(",
            "pubasyncfnsweep_parts_at_start(",
        ];
        for (file, _, code) in sources() {
            if file == "main.rs" {
                // the start sweep ends before the first tick can begin a keep move
                let sweep = code.find("store::sweep_parts_at_start(app.clone()).await;");
                let tick = code.find("tokio::spawn(store::housekeeping(");
                assert!(sweep.unwrap() < tick.unwrap());
            }
            let plain: Vec<usize> = code.match_indices("ops.lock()").map(|(i, _)| i).collect();
            let owned: Vec<usize> = code.match_indices("lock_owned()").map(|(i, _)| i).collect();
            if file != "store.rs" {
                assert!(plain.is_empty() && owned.is_empty(), "{file}");
                continue;
            }
            let within = |sig: &str, at: usize| {
                let from = code.find(sig).unwrap();
                (from..from + body_of(&code, sig).len()).contains(&at)
            };
            for at in plain {
                assert!(
                    allowed.iter().any(|s| within(s, at)),
                    "a plain ops lock at {at}"
                );
            }
            assert_eq!(owned.len(), 2);
            assert!(within("asyncfnops_owned(", owned[0]));
            assert!(within("asyncfnunder<", owned[1]));
            assert!(body_of(&code, "pubasyncfnto_end").contains("tokio::spawn("));
        }
    }

    /// A3, by the sources: the use sites of the bug 4 and 5 fixes go through the decisions the
    /// tests above pin by behaviour (`info_usable`, `reload_when`, `start_after_reload`).
    #[test]
    fn the_fixed_decisions_are_the_ones_used() {
        let code = store_code();
        let ensure = body_of(&code, "pubasyncfnensure_loaded(");
        assert!(
            ensure.contains("info_usable(&info,id)"),
            "ensure_loaded asks info_usable"
        );
        assert!(!ensure.contains("parse_info("), "and parses nothing itself");
        let reload = body_of(&code, "pubasyncfnreload_refused(");
        assert!(
            reload.contains("reload_when(h,need,async{"),
            "reload_refused: reload_when"
        );
        for no in [".or(", "unwrap_or", "Ok(h)", "Err(_)"] {
            assert!(
                !reload.contains(no),
                "reload_refused falls back to nothing: {no}"
            );
        }
        assert!(
            reload.ends_with(".await}"),
            "reload_when's answer is its answer"
        );
        let apply = body_of(&code, "asyncfnapply_as(");
        let start = "letr=reload_refused(app,h.clone(),None).await;\
                     if!start_after_reload(&h,&r,Arc::ptr_eq){return;}";
        assert!(
            apply.contains(start),
            "apply goes on only by start_after_reload"
        );
        assert_eq!(apply.matches("reload_refused(").count(), 1);
    }

    #[test]
    fn a_start_up_loads_again_only_a_running_handle_with_a_refused_tracker() {
        use crate::trackers::Reload;
        // a handle still checking its data after a hard kill runs once that ends: it counts
        assert!(Run::Live.runs());
        assert!(Run::Checking { will_run: true }.runs());
        assert!(!Run::Checking { will_run: false }.runs());
        assert!(!Run::Paused.runs());
        assert!(!Run::Errored.runs());
        assert!(reload_at_start(
            Reload::Refused,
            !Run::Checking { will_run: true }.runs()
        ));
        assert!(!reload_at_start(
            Reload::Refused,
            !Run::Checking { will_run: false }.runs()
        ));
        assert!(reload_at_start(Reload::Refused, false));
        assert!(!reload_at_start(Reload::Refused, true));
        assert!(!reload_at_start(Reload::Gain, false));
        assert!(!reload_at_start(Reload::Gain, true));
        assert!(!reload_at_start(Reload::Keep, false));
    }

    #[test]
    fn an_upkeep_pass_loads_again_a_few_idle_handles_refusals_first() {
        use crate::trackers::Reload::*;
        let c = vec![
            (0, Gain, true),
            (1, Keep, true),
            (2, Refused, true),
            (3, Gain, false), // read or running: waits for its pause
            (4, Gain, true),
            (5, Refused, false),
            (6, Gain, true),
        ];
        assert_eq!(pick_reloads(&c, usize::MAX), vec![2, 0, 4, 6]);
        assert_eq!(pick_reloads(&c, 2), vec![2, 0]);
        assert!(pick_reloads(&c, 0).is_empty());
        assert!(pick_reloads(&[(0, Keep, true)], 4).is_empty());
    }

    #[test]
    fn the_fallback_is_never_taken_for_a_torrents_own_trackers() {
        // An index rebuilt from a handle: no fallback tracker is stored, given this run or not
        // (librqbit's `.session` keeps a handle's trackers from an earlier run).
        let fb = crate::trackers::fallback_list();
        assert!(own_trackers(fb.clone(), &fb).is_empty());
        assert!(own_trackers(fb.clone(), &[]).is_empty());
        assert!(own_trackers(vec![], &[]).is_empty());
        let mine = "udp://tracker.example.org:1337/announce".to_string();
        assert_eq!(
            own_trackers(vec![mine.clone(), fb[0].clone()], &[]),
            std::slice::from_ref(&mine)
        );
        // an earlier run's fallback, names since left out of it included
        let old: Vec<String> = crate::trackers::FALLBACK_SKIPPED
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert!(own_trackers(old, &[]).is_empty());
        let mut e = crate::cache::leak::entry();
        e.trackers = own_trackers(fb.clone(), &[]);
        let m = e.public_magnet("08ada5a7a6183aae1e09d831df6748d566095a10");
        assert!(!m.contains("opentrackr"), "{m}");
        // What a torrent with no trackers stores and shares holds no fallback tracker.
        let mut e = crate::cache::leak::entry();
        e.trackers = vec![];
        for m in [
            e.public_magnet("08ada5a7a6183aae1e09d831df6748d566095a10"),
            e.original_magnet("08ada5a7a6183aae1e09d831df6748d566095a10"),
        ] {
            assert!(!m.contains("tr="), "{m}");
        }
        let v = added_json("08ada5a7a6183aae1e09d831df6748d566095a10", &e);
        assert_eq!(v["announce"].as_array().unwrap().len(), 0);
        assert!(!v.to_string().contains("opentrackr"));
    }

    #[test]
    fn a_private_torrent_is_known_from_its_info_dict() {
        let public = b"d6:lengthi1e4:name1:x12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaae";
        let private =
            b"d6:lengthi1e4:name1:x12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaa7:privatei1ee";
        assert!(!parse_info(public).unwrap().private);
        assert!(parse_info(private).unwrap().private);
    }

    #[test]
    fn the_owners_answers_keep_the_original_apart_from_the_magnet() {
        // POST /t and POST /t?trackers=1 answer `added_json`; GET /state (and the mode routes,
        // which answer a torrent as in /state) build `magnet` and `original` the same way.
        use crate::cache::leak;
        let e = leak::entry();
        let v = added_json(leak::HASH, &e);
        leak::assert_public(v["magnet"].as_str().unwrap());
        assert_eq!(v["magnet"], e.public_magnet(leak::HASH));
        assert_eq!(v["original"], e.original_magnet(leak::HASH));
        assert_eq!(v["announce"].as_array().unwrap().len(), e.trackers.len());
    }

    #[test]
    fn a_request_counts_as_in_use_from_taking_the_handle_to_its_reader() {
        let act = Arc::new(Activity::default());
        assert!(!act.in_use());
        let opening = Opening::new(&act);
        assert!(act.in_use(), "has the handle, no reader yet");
        // The order the stream route follows: the reader is registered, then Opening dropped.
        act.readers.fetch_add(1, Ordering::SeqCst);
        assert!(act.in_use());
        drop(opening);
        assert_eq!(act.opening.load(Ordering::SeqCst), 0);
        assert!(act.in_use(), "the reader holds it now");
        act.readers.fetch_sub(1, Ordering::SeqCst);
        assert!(!act.in_use());
        // The check runs while a request hands over: it read `opening` before the request
        // registered its reader and dropped `Opening`. Read the other way round (the counts first,
        // then `opening`) it would see neither and call the handle unused.
        let opening = Opening::new(&act);
        let handed = std::cell::Cell::new(Some(opening));
        assert!(act.in_use_then(|| {
            act.readers.fetch_add(1, Ordering::SeqCst);
            drop(handed.take());
        }));
        assert_eq!(act.opening.load(Ordering::SeqCst), 0);
        // ... and one started after it read `opening`: its reader is seen by the counts.
        act.readers.fetch_sub(1, Ordering::SeqCst);
        assert!(act.in_use_then(|| {
            act.readers.fetch_add(1, Ordering::SeqCst);
        }));
        act.readers.fetch_sub(1, Ordering::SeqCst);
        // A request that fails or is cancelled releases it too.
        {
            let _o = Opening::new(&act);
        }
        assert!(!act.in_use());
    }

    #[test]
    fn rechecks_back_off_while_offline_then_look_again_every_half_hour() {
        let mut b = OFFLINE_FIRST;
        let waits: Vec<_> = (0..6)
            .map(|_| next_recheck(Recheck::Offline, &mut b).as_secs())
            .collect();
        assert_eq!(waits, [15, 30, 60, 120, 240, 300]);
        assert_eq!(
            next_recheck(Recheck::Done { skipped: 2 }, &mut b),
            SKIPPED_AGAIN
        );
        assert_eq!(b, OFFLINE_FIRST, "the network answered: back off afresh");
        // Nothing skipped now still looks again later: an add may leave one skipped meanwhile.
        assert_eq!(
            next_recheck(Recheck::Done { skipped: 0 }, &mut b),
            SKIPPED_AGAIN
        );
    }

    #[test]
    fn resuming_loads_only_what_is_fetched_without_a_page() {
        let e = entry(vec![
            file(Mode::Stream, true, false),
            file(Mode::Warm, true, false),
            file(Mode::Keep, false, true),
        ]);
        assert!(load_needed(&e, &[0, 1]) && load_needed(&e, &[1]));
        assert!(!load_needed(&e, &[0]));
        assert!(!load_needed(&e, &[2]), "already kept");
        assert!(!load_needed(&e, &[9]));
    }

    #[test]
    fn a_stop_all_during_resume_alls_tracker_check_wins() {
        assert!(resume_still_wanted(3, 3));
        assert!(!resume_still_wanted(3, 4));
    }

    #[test]
    fn a_requests_own_opening_does_not_keep_its_handle_from_a_reload() {
        let d = std::env::temp_dir().join(format!("mote-store-besides-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let dirs = Dirs {
            data: d.clone(),
            cache: d.join("cache"),
            keep: d.join("keep"),
        };
        let store = Store::new(dirs, false, 1000);
        let id = Id20::from_str(H).unwrap();
        assert!(!store.readers_besides(id, Some(0)));
        let a0 = store.activity(id, 0);
        let me = Opening::new(&a0);
        assert!(
            !store.readers_besides(id, Some(0)),
            "only the asking request"
        );
        assert!(store.readers_besides(id, None), "someone else asks");
        assert!(store.readers_besides(id, Some(1)));
        let other = Opening::new(&a0);
        assert!(
            store.readers_besides(id, Some(0)),
            "a second request of the same file"
        );
        drop(other);
        a0.readers.fetch_add(1, Ordering::SeqCst);
        assert!(store.readers_besides(id, Some(0)), "an open read of it");
        a0.readers.fetch_sub(1, Ordering::SeqCst);
        let a1 = store.activity(id, 1);
        a1.peekers.fetch_add(1, Ordering::SeqCst);
        assert!(store.readers_besides(id, Some(0)), "a peek of another file");
        a1.peekers.fetch_sub(1, Ordering::SeqCst);
        drop(me);
        assert!(!store.readers_besides(id, None));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_hold_outlives_a_failed_load() {
        let d = std::env::temp_dir().join(format!("mote-store-holds-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let dirs = Dirs {
            data: d.clone(),
            cache: d.join("cache"),
            keep: d.join("keep"),
        };
        let store = Store::new(dirs, true, 1000);
        let e = entry(vec![
            file(Mode::Warm, false, false),
            file(Mode::Stream, false, false),
        ]);
        store.index.lock().unwrap().torrents.insert(H.into(), e);
        store.set_hold(H, 0, Hold::Parked);
        store.set_hold(H, 1, Hold::Stopped);
        let hold = |i: usize| store.hold(H, i, store.entry(H).unwrap().files[i].held);
        let gone = Err(Fail::NotFound("torrent metadata missing".into()));
        assert!(end_holds(&store, H, &[0, 1], gone).is_err());
        assert_eq!((hold(0), hold(1)), (Hold::Parked, Hold::Stopped));
        end_holds(&store, H, &[0], Ok(())).unwrap();
        assert_eq!((hold(0), hold(1)), (Hold::None, Hold::Stopped));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_resolve_does_not_register_behind_a_stop_all() {
        assert!(may_register(true, false, false).is_ok());
        assert!(may_register(false, false, false).is_ok());
        // asked for by the user after the stop: allowed
        assert!(may_register(false, true, false).is_ok());
        // background work waits: the page asks again later
        assert!(matches!(
            may_register(true, true, false),
            Err(Fail::Busy(_))
        ));
        assert!(matches!(may_register(true, true, true), Err(Fail::Busy(_))));
        // stopped while in flight, whoever asked; also when resumed again since
        assert!(matches!(
            may_register(false, true, true),
            Err(Fail::Conflict(_))
        ));
        assert!(may_register(true, false, true).is_err());
    }

    /// `add` relies on this tokio rule: a waiter made before a stop all hears it, polled or not.
    #[tokio::test]
    async fn a_stop_is_heard_from_the_moment_the_waiter_is_made() {
        let n = tokio::sync::Notify::new();
        n.notify_waiters();
        let w = n.notified();
        tokio::pin!(w);
        assert!(!w.as_mut().enable(), "an earlier stop does not count");
        let early = n.notified();
        tokio::pin!(early);
        n.notify_waiters();
        assert!(early.as_mut().enable());
        assert!(w.as_mut().enable());
    }

    #[test]
    fn peeks_of_missing_data_wait_or_are_refused() {
        let f = Facts {
            mode: Mode::Warm,
            complete: false,
            kept: false,
            active: false,
            hold: Hold::None,
            peeking: false,
            reader_waiting: false,
        };
        assert!(peek_refusal(&f, None).is_none());
        assert!(matches!(
            peek_refusal(&f, Some("a stream is playing")),
            Some(Fail::Busy(_))
        ));
        let held = Facts {
            hold: Hold::Parked,
            ..f
        };
        for b in [None, Some("a stream is playing")] {
            assert!(matches!(peek_refusal(&held, b), Some(Fail::Conflict(_))));
        }
        // on disk: always readable
        let done = Facts {
            complete: true,
            ..held
        };
        assert!(peek_refusal(&done, Some("stopped")).is_none());
    }

    #[test]
    fn a_move_that_fails_leaves_no_partial_copy() {
        let d = std::env::temp_dir().join(format!("mote-move-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let src = d.join("cache").join("a.mkv");
        let dst = d.join("keep").join("t").join("a.mkv");
        std::fs::create_dir_all(src.parent().unwrap()).unwrap();
        std::fs::write(&src, b"whole file").unwrap();
        let cross = |_: &Path, _: &Path| Err(std::io::Error::other("another volume"));
        // the cache is on another volume: no link from there, links within the keep volume work
        let link = |a: &Path, b: &Path| {
            if a.starts_with(d.join("cache")) {
                Err(std::io::Error::other("another volume"))
            } else {
                std::fs::hard_link(a, b)
            }
        };
        let keep = |s: &Path, d: &Path, copy: &dyn Fn(&Path, &Path) -> std::io::Result<()>| {
            keep_move_by(s, d, cross, copy, link)
        };
        // a copy cut off by a full disk: half written, then the error. It writes to the bridge's
        // own name, never the real one (a quit part way leaves that, which a start removes).
        let part = keep_part_path(&dst);
        assert_eq!(part, d.join("keep").join("t").join(".a.mkv.mote-part"));
        let half = |_: &Path, to: &Path| {
            assert_eq!(to, part, "copied under the bridge's own name");
            std::fs::write(to, b"whole").unwrap();
            Err(std::io::Error::other("disk full"))
        };
        assert!(keep(&src, &dst, &half).is_err());
        assert!(!dst.exists(), "no half copy left");
        assert!(!part.exists(), "nor its part");
        assert_eq!(std::fs::read(&src).unwrap(), b"whole file", "source intact");
        // a copy that worked across volumes: the source goes
        let copy = |a: &Path, b: &Path| std::fs::copy(a, b).map(|_| ());
        keep(&src, &dst, &copy).unwrap();
        assert_eq!(std::fs::read(&dst).unwrap(), b"whole file");
        assert!(!src.exists());
        assert!(!part.exists(), "linked into place, the part gone");
        // a source that cannot be deleted after the copy (a directory here): the copy goes again
        std::fs::remove_file(&dst).unwrap();
        std::fs::create_dir_all(&src).unwrap();
        let made = |_: &Path, b: &Path| std::fs::write(b, b"copy");
        assert!(keep(&src, &dst, &made).is_err());
        assert!(!dst.exists(), "no second copy");
        assert!(!part.exists());
        assert!(src.is_dir());
        // a file that appeared in its place during the copy is never replaced
        std::fs::remove_dir(&src).unwrap();
        std::fs::write(&src, b"mine").unwrap();
        let racing = |_: &Path, to: &Path| {
            std::fs::write(&dst, b"the user's").unwrap();
            std::fs::write(to, b"mine")
        };
        let e = keep(&src, &dst, &racing).unwrap_err();
        assert_eq!(e.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read(&dst).unwrap(), b"the user's", "not replaced");
        assert_eq!(std::fs::read(&src).unwrap(), b"mine", "left in the cache");
        assert!(!part.exists());
        // a part name already in use (a user's file named like one): never written over or
        // removed, and the move waits
        std::fs::remove_file(&dst).unwrap();
        std::fs::write(&part, b"the user's part").unwrap();
        let e = keep(&src, &dst, &|a, b| copy_new(a, b)).unwrap_err();
        assert_eq!(e.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read(&part).unwrap(), b"the user's part");
        assert!(!dst.exists());
        assert_eq!(std::fs::read(&src).unwrap(), b"mine");
        std::fs::remove_file(&part).unwrap();
        // the real copy, across volumes
        keep(&src, &dst, &|a, b| copy_new(a, b)).unwrap();
        assert_eq!(std::fs::read(&dst).unwrap(), b"mine");
        assert!(!part.exists() && !src.exists());
        // one volume: a link, never replacing a file already there
        std::fs::write(&src, b"again").unwrap();
        let e = move_to_free(&src, &dst).unwrap_err();
        assert_eq!(e.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read(&dst).unwrap(), b"mine");
        let racing_link = |a: &Path, b: &Path| {
            std::fs::write(b, b"raced").unwrap();
            std::fs::hard_link(a, b)
        };
        std::fs::remove_file(&dst).unwrap();
        let e = keep_move_by(&src, &dst, cross, copy_new, racing_link).unwrap_err();
        assert_eq!(e.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read(&dst).unwrap(), b"raced", "not replaced");
        assert_eq!(std::fs::read(&src).unwrap(), b"again");
        std::fs::remove_file(&dst).unwrap();
        move_to_free(&src, &dst).unwrap();
        assert_eq!(std::fs::read(&dst).unwrap(), b"again");
        assert!(!src.exists());
        // into the cache: a plain rename
        let back = d.join("cache").join("b.mkv");
        move_file(&dst, &back).unwrap();
        assert_eq!(std::fs::read(&back).unwrap(), b"again");
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Item 5: a copy into the cache (a kept file moved back) is a plain copy to its place, which
    /// replaces librqbit's empty file there; only one into the keep directory uses a part file.
    #[test]
    fn a_copy_into_the_cache_uses_no_part_file() {
        let dst = Path::new("c").join("t").join("a.mkv");
        assert_eq!(
            keep_part_path(&dst),
            Path::new("c").join("t").join(".a.mkv.mote-part")
        );
        let d = std::env::temp_dir().join(format!("mote-moveback-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let src = d.join("keep").join("a.mkv");
        let dst = d.join("cache").join("t").join("a.mkv");
        std::fs::create_dir_all(src.parent().unwrap()).unwrap();
        std::fs::create_dir_all(dst.parent().unwrap()).unwrap();
        std::fs::write(&src, b"kept").unwrap();
        std::fs::write(&dst, b"").unwrap(); // librqbit's empty file
        let cross = |_: &Path, _: &Path| Err(std::io::Error::other("another volume"));
        let copy = |a: &Path, b: &Path| {
            assert_eq!(b, dst, "straight to its place");
            std::fs::copy(a, b).map(|_| ())
        };
        move_file_by(&src, &dst, cross, copy).unwrap();
        assert_eq!(std::fs::read(&dst).unwrap(), b"kept");
        assert!(!src.exists());
        assert!(!keep_part_path(&dst).exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Item 6: the last step of a copy into the keep directory never replaces a file; without
    /// hard links (FAT, exFAT, some shares) it renames only into a free place.
    #[test]
    fn a_part_is_put_in_place_without_replacing_anything() {
        use std::io::{Error, ErrorKind};
        assert_eq!(final_step(&Ok(())), Final::Placed);
        assert_eq!(
            final_step(&Err(Error::from(ErrorKind::AlreadyExists))),
            Final::Taken
        );
        for k in [
            ErrorKind::Unsupported,
            ErrorKind::PermissionDenied,
            ErrorKind::Other,
            ErrorKind::InvalidInput,
        ] {
            assert_eq!(final_step(&Err(Error::from(k))), Final::NoLinks, "{k:?}");
        }
        let d = std::env::temp_dir().join(format!("mote-place-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let (part, dst) = (d.join(".a.mote-part"), d.join("a"));
        let unsupported = |_: &Path, _: &Path| Err(Error::from(ErrorKind::Unsupported));
        // no links, free: renamed
        std::fs::write(&part, b"new").unwrap();
        place_part(&part, &dst, unsupported).unwrap();
        assert_eq!(std::fs::read(&dst).unwrap(), b"new");
        assert!(!part.exists());
        // no links, taken: left alone, the part goes
        std::fs::write(&part, b"newer").unwrap();
        let e = place_part(&part, &dst, unsupported).unwrap_err();
        assert_eq!(e.kind(), ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read(&dst).unwrap(), b"new");
        assert!(!part.exists());
        // a real link onto a taken place
        std::fs::write(&part, b"newer").unwrap();
        let e = place_part(&part, &dst, |a, b| std::fs::hard_link(a, b)).unwrap_err();
        assert_eq!(e.kind(), ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read(&dst).unwrap(), b"new");
        assert!(!part.exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Bug 1: a torrent `reconcile` took out keeping its pieces (running with a refused tracker)
    /// that wants no data is not loaded at start-up; its pieces must wait on disk for its next
    /// load, or that load hashes every byte.
    #[tokio::test]
    async fn a_torrent_taken_out_at_start_up_and_not_loaded_keeps_its_pieces() {
        let d = std::env::temp_dir().join(format!("mote-unloaded-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join(crate::SESSION_DIR)).unwrap();
        let other = "0000000000000000000000000000000000000001";
        let mut taken = HashMap::new();
        let kept = Removed {
            hx: H.into(),
            resume: Some(vec![0xe0]),
        };
        let moved = Removed {
            hx: other.into(),
            resume: None,
        };
        taken.insert(H.to_string(), kept);
        taken.insert(other.to_string(), moved);
        let unloaded = Mutex::new(HashMap::new());
        finish_unloaded(taken, &d, &unloaded).await;
        assert_eq!(std::fs::read(resume_path(&d, H)).unwrap(), [0xe0], "parked");
        assert!(!resume_path(&d, other).exists(), "a discarded one has none");
        assert!(unloaded.lock().unwrap().is_empty(), "both parked");
        // pieces that cannot be written (no session directory) stay in memory, in `unloaded`
        let gone = d.join("nowhere");
        let mut taken = HashMap::new();
        taken.insert(
            H.to_string(),
            Removed {
                hx: H.into(),
                resume: Some(vec![0xc0]),
            },
        );
        finish_unloaded(taken, &gone, &unloaded).await;
        let held = unloaded
            .lock()
            .unwrap()
            .remove(H)
            .expect("kept in unloaded");
        assert_eq!(held.resume, Some(vec![0xc0]), "with its pieces");
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Bug 2: a load that fails after its pieces were put back leaves them there, so a passing
    /// failure (the stored metadata unreadable for a moment, librqbit busy) costs no full check later.
    #[tokio::test]
    async fn a_failed_load_leaves_the_pieces_for_the_next() {
        let d = std::env::temp_dir().join(format!("mote-failload-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join(crate::SESSION_DIR)).unwrap();
        let out = Removed {
            hx: H.into(),
            resume: Some(vec![0xe0]),
        };
        let failed = out.load_by(&d, async { Err::<(), _>("refused") }).await;
        assert!(
            matches!(failed, Err(Unloaded::Failed(ref r, "refused")) if r.resume.is_none()),
            "{failed:?}"
        );
        assert_eq!(std::fs::read(resume_path(&d, H)).unwrap(), [0xe0]);
        // pieces that cannot be put back (no session directory): nothing is loaded, and they
        // are given back to be put and loaded later
        let none = d.join("none");
        let out = Removed {
            hx: H.into(),
            resume: Some(vec![0xe0]),
        };
        let mut asked = false;
        let failed = out
            .load_by(&none, async {
                asked = true;
                Ok::<(), &str>(())
            })
            .await;
        assert!(!asked, "not loaded");
        assert!(
            matches!(failed, Err(Unloaded::NotPut(ref r, _)) if r.resume == Some(vec![0xe0])),
            "{failed:?}"
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    /// B3: a play that waited for `ops` while a keep move ran reads the index again and finds the
    /// file in the keep directory.
    #[test]
    fn a_file_kept_meanwhile_is_found_where_it_went() {
        let d = std::env::temp_dir().join(format!("mote-keptnow-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let store = test_store(&d);
        let hx = crate::cache::leak::HASH;
        store
            .index
            .lock()
            .unwrap()
            .torrents
            .insert(hx.into(), crate::cache::leak::entry());
        assert_eq!(store.kept_path_of(hx, 0), None, "in the cache");
        std::fs::create_dir_all(d.join("keep")).unwrap();
        std::fs::write(d.join("keep").join("f.mkv"), b"x").unwrap();
        store
            .index
            .lock()
            .unwrap()
            .torrents
            .get_mut(hx)
            .unwrap()
            .files[0]
            .kept = Some("f.mkv".into());
        assert_eq!(
            store.kept_path_of(hx, 0),
            Some(d.join("keep").join("f.mkv"))
        );
        assert_eq!(store.kept_path_of(hx, 1), None, "no such file");
        assert_eq!(
            store.kept_path_of("0000000000000000000000000000000000000001", 0),
            None,
            "no such torrent"
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A2: a resume ends its holds unless the restart's load failed; within the backoff too (the
    /// bridge starts it by itself once that runs out, as the user asked).
    #[test]
    fn a_resume_within_the_backoff_ends_its_holds() {
        let w = std::time::Duration::from_secs(9);
        assert!(resumed(Restart::Wait(w)).is_ok());
        assert!(resumed(Restart::Started).is_ok());
        assert!(resumed(Restart::NotErrored).is_ok());
        assert!(resumed(Restart::GaveUp).is_ok());
        assert!(resumed(Restart::Failed(Fail::Internal("x".into()))).is_err());
    }

    /// A1: a torrent waiting in `unloaded` whose load (a play, reconcile) fails is left for the
    /// tick again, its pieces on disk, or in memory when they could not be put; one that loads
    /// leaves nothing behind.
    #[tokio::test]
    async fn a_waiting_torrent_whose_load_fails_is_left_for_the_tick() {
        let d = std::env::temp_dir().join(format!("mote-waiting-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join(crate::SESSION_DIR)).unwrap();
        let unloaded = Mutex::new(HashMap::new());
        let wait = |resume| {
            unloaded.lock().unwrap().insert(
                H.to_string(),
                Removed {
                    hx: H.into(),
                    resume,
                },
            );
        };
        let back = |out: Removed| {
            unloaded.lock().unwrap().insert(out.hx.clone(), out);
        };
        let fail = async { Err::<(), _>("no") };
        // a failed load: back in `unloaded`, its pieces on disk
        wait(Some(vec![0xe0]));
        assert!(load_waiting(&unloaded, &d, H, fail, back).await.is_err());
        let left = unloaded
            .lock()
            .unwrap()
            .remove(H)
            .expect("left for the tick");
        assert_eq!(left.resume, None, "its pieces are on disk");
        assert_eq!(std::fs::read(resume_path(&d, H)).unwrap(), [0xe0]);
        // pieces that could not be put stay in memory with it
        wait(Some(vec![0xc0]));
        let gone = d.join("nowhere");
        let fail = async { Err::<(), _>("no") };
        assert!(load_waiting(&unloaded, &gone, H, fail, back).await.is_err());
        let left = unloaded
            .lock()
            .unwrap()
            .remove(H)
            .expect("left for the tick");
        assert_eq!(left.resume, Some(vec![0xc0]), "still in memory");
        // a load that worked: nothing left behind
        wait(Some(vec![0xe0]));
        assert!(
            load_waiting(&unloaded, &d, H, async { Ok::<(), &str>(()) }, back)
                .await
                .is_ok()
        );
        assert!(unloaded.lock().unwrap().is_empty());
        // none waiting: a failed load adds none
        let fail = async { Err::<(), _>("no") };
        assert!(load_waiting(&unloaded, &d, H, fail, back).await.is_err());
        assert!(unloaded.lock().unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Bug 4: once a reload took the old handle out, a failed load leaves the caller nothing to go
    /// on with (streaming from, selecting files of or unpausing a deleted torrent).
    /// `reload_refused` is `reload_when` around the take-out and load, and `apply` starts the
    /// handle only by `start_after_reload`.
    #[tokio::test]
    async fn a_failed_reload_gives_no_handle_back() {
        let fail = || async { Err::<i32, _>(Fail::Internal("x".into())) };
        let ran = std::sync::atomic::AtomicBool::new(false);
        let r = reload_when(1, false, async {
            ran.store(true, Ordering::Relaxed);
            Ok(2)
        })
        .await;
        assert_eq!(r.unwrap(), 1, "nothing reloaded");
        assert!(!ran.load(Ordering::Relaxed), "and nothing taken out");
        assert_eq!(reload_when(1, true, async { Ok(2) }).await.unwrap(), 2);
        assert!(
            reload_when(1, true, fail()).await.is_err(),
            "not the old one"
        );

        let same = |a: &i32, b: &i32| a == b;
        assert!(
            start_after_reload(&1, &Ok(1), same),
            "nothing reloaded: start it"
        );
        assert!(
            !start_after_reload(&1, &Ok(2), same),
            "a new one checks first"
        );
        assert!(
            !start_after_reload(&1, &Err(Fail::Internal("x".into())), same),
            "a failed reload: never the deleted one"
        );
    }

    /// Bug 5: a stored info dict that is torn or another torrent's is refused before librqbit sees
    /// it, and a handle `add_torrent` answered for another torrent already loaded is never taken
    /// out: only one this call added.
    #[test]
    fn a_wrong_or_torn_info_dict_never_costs_another_torrent() {
        let info = b"d6:lengthi4e4:name1:a12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaae";
        let id = parse_info(info).unwrap().hash;
        assert_eq!(info_usable(info, id), Some(false), "usable, not private");
        let private = b"d6:lengthi4e4:name1:a12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaa7:privatei1ee";
        let pid = parse_info(private).unwrap().hash;
        assert_eq!(info_usable(private, pid), Some(true), "private");
        let other = Id20::from_str(H).unwrap();
        assert_eq!(info_usable(info, other), None, "another torrent's");
        assert_eq!(info_usable(&info[..info.len() - 5], id), None, "torn");
        assert_eq!(info_usable(b"", id), None, "empty");
        assert!(!take_out_wrong(id, id, true));
        assert!(take_out_wrong(id, other, true), "this call added it");
        assert!(
            !take_out_wrong(id, other, false),
            "already loaded: someone else's"
        );
    }

    /// B1: only the names the bridge copies to are its own in the keep directory; a start removes
    /// those a quit left, and nothing else (the user's files, folders, links).
    #[test]
    fn a_copy_cut_off_part_way_is_removed_at_start_and_nothing_else() {
        use std::ffi::OsStr;
        for ok in [".a.mkv.mote-part", ".x.mote-part", "..mote-part.mote-part"] {
            assert!(is_keep_part(OsStr::new(ok)), "{ok}");
        }
        for no in [
            ".mote-part",
            "a.mkv.mote-part",
            ".a.mkv.mote-part.mkv",
            ".a.mkv.Mote-Part",
            ".a.mkv.mote-par",
            ".a.mkv",
            "a.mkv",
            "",
        ] {
            assert!(!is_keep_part(OsStr::new(no)), "{no}");
        }
        let d = std::env::temp_dir().join(format!("mote-sweep-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let deep = d.join("Show").join("Season 1");
        std::fs::create_dir_all(&deep).unwrap();
        std::fs::create_dir_all(d.join(".b.mkv.mote-part")).unwrap();
        for f in [".a.mkv.mote-part", "a.mkv"] {
            std::fs::write(d.join(f), b"x").unwrap();
            std::fs::write(deep.join(f), b"x").unwrap();
        }
        // only the paths given, only regular files
        remove_part_file(&d.join(".a.mkv.mote-part")).unwrap();
        assert!(remove_part_file(&d.join(".b.mkv.mote-part")).is_err());
        let gone = remove_part_file(&d.join(".gone.mote-part")).unwrap_err();
        assert_eq!(gone.kind(), std::io::ErrorKind::NotFound);
        assert!(!d.join(".a.mkv.mote-part").exists(), "removed");
        assert!(d.join(".b.mkv.mote-part").is_dir(), "a folder stays");
        assert!(d.join("a.mkv").exists());
        assert!(
            deep.join(".a.mkv.mote-part").exists(),
            "not given: not touched"
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    /// The start sweep over the record (`Index::parts`), as a table: what is removed, and what
    /// the record keeps. Removed only: recorded, inside the keep directory, named as a part, not a
    /// kept file's place (a torrent's own file may be called `.film.mkv.mote-part`). An entry
    /// leaves only once its file is gone; one outside the keep directory stays, untouched.
    #[test]
    fn only_parts_the_bridge_recorded_are_swept() {
        use std::io::{Error, ErrorKind};
        let keep = Path::new("K");
        let mut e = crate::cache::leak::entry();
        e.files[0].kept = Some(Path::new("Show").join(".film.mkv.mote-part"));
        let mut index = Index::default();
        index.torrents.insert("a".into(), e);
        let kept = kept_places(keep, &index);
        let removed = keep.join("Show").join(".ep1.mkv.mote-part");
        let not_there = keep.join(".ep2.mkv.mote-part");
        let refused = keep.join(".ep3.mkv.mote-part");
        let a_kept = keep.join("Show").join(".film.mkv.mote-part");
        let not_a_part = keep.join("Show").join("ep1.mkv");
        let outside = Path::new("elsewhere").join(".x.mote-part");
        let record = vec![
            removed.clone(),
            not_there.clone(),
            refused.clone(),
            a_kept.clone(),
            not_a_part.clone(),
            outside.clone(),
        ];
        let mut asked = Vec::new();
        let left = sweep_record(keep, &record, &kept, |p| {
            asked.push(p.to_path_buf());
            match p {
                p if p == not_there => Err(Error::from(ErrorKind::NotFound)),
                p if p == refused => Err(Error::from(ErrorKind::PermissionDenied)),
                _ => Ok(()),
            }
        });
        assert_eq!(
            asked,
            [removed, not_there, refused.clone()],
            "removed only these"
        );
        assert_eq!(
            left,
            [refused, outside],
            "a failed removal and one outside stay"
        );
        let none = sweep_record(keep, &[], &kept, |_| panic!("none recorded: none touched"));
        assert!(none.is_empty());
    }

    /// The record's other transitions: a part is recorded once, and leaves it only once its file
    /// is known gone.
    #[test]
    fn a_part_is_recorded_once_and_leaves_only_when_gone() {
        let (a, b) = (
            PathBuf::from("K/.a.mote-part"),
            PathBuf::from("K/.b.mote-part"),
        );
        let mut r = Vec::new();
        assert!(!record_part(&mut r, &a), "new");
        assert!(!record_part(&mut r, &b));
        assert!(
            record_part(&mut r, &a),
            "already recorded: the bridge's own leftover"
        );
        assert_eq!(r, [a.clone(), b.clone()], "no duplicate");
        settle_part(&mut r, &a, false);
        assert_eq!(r, [a.clone(), b.clone()], "still there: kept");
        settle_part(&mut r, &a, true);
        assert_eq!(r, [b], "gone: leaves");
    }

    /// A part file the record holds is the bridge's own leftover: removed before the copy. One it
    /// does not hold is the user's: the copy refuses it, and it is not touched.
    #[test]
    fn a_recorded_leftover_part_is_replaced_and_no_other() {
        let d = std::env::temp_dir().join(format!("mote-leftover-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let (src, dst) = (d.join("cache.mkv"), d.join("a.mkv"));
        let part = keep_part_path(&dst);
        let link = |a: &Path, b: &Path| std::fs::hard_link(a, b);
        std::fs::write(&src, b"whole").unwrap();
        std::fs::write(&part, b"user").unwrap();
        let c = keep_copy_over(&src, &dst, &part, false, copy_new, link);
        assert!(c.refused);
        let e = c.result.unwrap_err();
        assert_eq!(e.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(
            std::fs::read(&part).unwrap(),
            b"user",
            "not recorded: not touched"
        );
        assert!(src.exists() && !dst.exists());
        std::fs::write(&part, b"hal").unwrap();
        keep_copy_over(&src, &dst, &part, true, copy_new, link)
            .result
            .unwrap();
        assert_eq!(std::fs::read(&dst).unwrap(), b"whole");
        assert!(!part.exists() && !src.exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Round 4: a place taken during the copy (`place_part` says `AlreadyExists`) is no refusal of
    /// the part's name: the part is the bridge's own, and while it cannot be removed (held open)
    /// it stays recorded.
    #[test]
    fn a_place_taken_meanwhile_keeps_the_part_recorded() {
        let d = std::env::temp_dir().join(format!("mote-taken-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let (src, dst) = (d.join("cache.mkv"), d.join("a.mkv"));
        let part = keep_part_path(&dst);
        std::fs::write(&src, b"whole").unwrap();
        let held = std::sync::Mutex::new(None::<std::fs::File>);
        let racing = |a: &Path, b: &Path| {
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                // share read only: the part cannot be removed while this is open
                let f = std::fs::OpenOptions::new()
                    .read(true)
                    .share_mode(1)
                    .open(a)
                    .unwrap();
                *held.lock().unwrap() = Some(f);
            }
            std::fs::write(b, b"raced").unwrap();
            std::fs::hard_link(a, b)
        };
        let c = keep_copy_over(&src, &dst, &part, false, copy_new, racing);
        assert_eq!(
            c.result.unwrap_err().kind(),
            std::io::ErrorKind::AlreadyExists
        );
        assert!(!c.refused, "the part's name was not refused");
        let mut r = vec![part.clone()];
        settle_part(&mut r, &part, !part.exists() || c.refused);
        if cfg!(windows) {
            assert!(part.exists(), "held open");
            assert_eq!(
                r,
                std::slice::from_ref(&part),
                "still there: still recorded"
            );
        }
        assert_eq!(std::fs::read(&dst).unwrap(), b"raced");
        drop(held.lock().unwrap().take());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Round 4: a section's task cancelled (the runtime shutting down) answers `Ended`; a panic
    /// goes on up.
    #[tokio::test]
    async fn a_cancelled_section_answers_and_a_panic_goes_on() {
        let t = tokio::spawn(std::future::pending::<Result<(), Fail>>());
        t.abort();
        let r = t.await;
        assert!(r.as_ref().is_err_and(|e| e.is_cancelled()));
        assert!(matches!(joined(r), Err(Fail::Busy(_))));
        let t = tokio::spawn(async { panic!("boom") });
        let r: Result<(), _> = t.await;
        let p = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| joined(r)));
        assert!(p.is_err(), "the panic goes on");
    }

    /// CodeRabbit 5045681057: a part is noted only once the index holding it is on disk. A save
    /// that fails is an error (no copy starts); the next try saves again even though the part is
    /// already in memory, and only then says it may go on.
    #[test]
    fn a_part_is_noted_only_once_the_index_is_written() {
        let d = std::env::temp_dir().join(format!("mote-note-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let store = test_store(&d);
        // the index's folder is a file: nothing can be written there
        std::fs::write(d.join("index"), b"in the way").unwrap();
        let part = d.join("keep").join(".a.mkv.mote-part");
        assert!(store.note_part(&part).is_err(), "not on disk: no copy");
        assert!(store.note_part(&part).is_err(), "still not on disk");
        std::fs::remove_file(d.join("index")).unwrap();
        std::fs::create_dir_all(d.join("index")).unwrap();
        assert!(
            store.note_part(&part).unwrap(),
            "saved now; recorded before"
        );
        let (on_disk, _) = load_index(&d.join("index").join("index.json"), now());
        assert_eq!(on_disk.parts, [part]);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// The record survives a save and a load; an older index has none.
    #[test]
    fn the_part_record_round_trips() {
        let keep = Path::new("K");
        let i = Index {
            parts: vec![keep.join(".p.mote-part")],
            ..Default::default()
        };
        let json = serde_json::to_string(&i).unwrap();
        assert_eq!(serde_json::from_str::<Index>(&json).unwrap(), i);
        let bare = serde_json::to_string(&Index::default()).unwrap();
        assert!(!bare.contains("parts"), "{bare}");
    }

    /// B4: which files a keep batch moves, under which names, and why the others wait.
    #[test]
    fn a_keep_batch_picks_its_files_and_names() {
        let p = |s: &str| PathBuf::from(s);
        let src = |i: usize| Some(p(&format!("cache/{i}")));
        // file i's names: "f<i>", then "f<i> (n)"; files 1 and 2 share theirs but for case
        let name = |i: usize, n: usize| {
            let base = match i {
                1 => "Show/A.mkv".to_string(),
                2 => "Show/a.mkv".to_string(),
                _ => format!("f{i}"),
            };
            if n == 0 {
                p(&base)
            } else {
                p(&format!("{base} ({n})"))
            }
        };
        let none = |_: &Path| false;
        let rel = |m: &[KeepMove]| m.iter().map(|m| (m.i, m.rel.clone())).collect::<Vec<_>>();

        // all free: each its own first name
        let (m, sk) = plan_keep(vec![(0, src(0)), (3, src(3))], |_| false, name, none);
        assert_eq!(rel(&m), [(0, p("f0")), (3, p("f3"))]);
        assert_eq!(m[0].src, p("cache/0"));
        assert!(sk.is_empty());

        // one in its backoff is skipped, the others go on
        let (m, sk) = plan_keep(vec![(0, src(0)), (3, src(3))], |i| i == 0, name, none);
        assert_eq!(rel(&m), [(3, p("f3"))]);
        assert_eq!(sk, [(0, KeepSkip::Backoff)]);

        // an unsafe place is its own reason, never "no free name"
        let (m, sk) = plan_keep(vec![(0, None), (3, src(3))], |_| false, name, none);
        assert_eq!(rel(&m), [(3, p("f3"))]);
        assert_eq!(sk, [(0, KeepSkip::Unsafe)]);

        // no free name for one: it waits, and does not stop the next
        let full = |r: &Path| r.to_string_lossy().starts_with("f0");
        let (m, sk) = plan_keep(vec![(0, src(0)), (3, src(3))], |_| false, name, full);
        assert_eq!(rel(&m), [(3, p("f3"))]);
        assert_eq!(sk, [(0, KeepSkip::NoName)]);

        // taken on disk: the next name
        let first = |r: &Path| r == Path::new("f3");
        let (m, _) = plan_keep(vec![(3, src(3))], |_| false, name, first);
        assert_eq!(rel(&m), [(3, p("f3 (1)"))]);

        // two in one batch whose names differ only in case: one place on most volumes
        let (m, sk) = plan_keep(vec![(1, src(1)), (2, src(2))], |_| false, name, none);
        assert_eq!(rel(&m), [(1, p("Show/A.mkv")), (2, p("Show/a.mkv (1)"))]);
        assert!(sk.is_empty());
        // and the same name twice
        let same = |_: usize, n: usize| p(&format!("x{n}"));
        let (m, _) = plan_keep(vec![(0, src(0)), (3, src(3))], |_| false, same, none);
        assert_eq!(rel(&m), [(0, p("x0")), (3, p("x1"))]);
    }

    /// A move task that died (a panic): the file moved only if it is at its place and gone from
    /// the cache; else it is tried again, and nothing is marked kept or cleared.
    #[test]
    fn a_move_task_that_died_counts_by_what_is_on_disk() {
        let ok: std::io::Result<()> = Ok(());
        let no: std::io::Result<()> = Err(std::io::Error::other("x"));
        assert!(moved_file(Some(&ok), true, true), "the task's own answer");
        assert!(!moved_file(Some(&no), false, true));
        assert!(moved_file(None, false, true), "moved before it died");
        assert!(
            !moved_file(None, true, true),
            "copied, not moved: the cache's stays"
        );
        assert!(!moved_file(None, true, false), "not yet moved");
        assert!(!moved_file(None, false, false), "neither: not counted kept");
    }

    /// B2: moving a kept file back drops the pieces a torrent not in the session kept for its next
    /// load (the file's among them were cleared when it was kept), so that load checks in full.
    #[test]
    fn moving_a_kept_file_back_forgets_the_pieces_kept_for_the_next_load() {
        let d = std::env::temp_dir().join(format!("mote-forgetp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join(crate::SESSION_DIR)).unwrap();
        put_resume(&d, H, &[0x1c]).unwrap();
        let unloaded = Mutex::new(HashMap::new());
        unloaded.lock().unwrap().insert(
            H.to_string(),
            Removed {
                hx: H.into(),
                resume: Some(vec![0x1c]),
            },
        );
        forget_pieces(&unloaded, &d, H);
        assert!(!resume_path(&d, H).exists(), "no resume file");
        assert!(unloaded.lock().unwrap().is_empty(), "nothing waiting");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn two_kept_files_never_take_one_place() {
        let d = std::env::temp_dir().join(format!("mote-moveall-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("cache")).unwrap();
        std::fs::write(d.join("cache").join("A.mkv"), b"first").unwrap();
        std::fs::write(d.join("cache").join("b.mkv"), b"second").unwrap();
        // the same place twice (what two names differing in case are on a case-blind volume)
        let to = d.join("keep").join("t").join("a.mkv");
        let r = [
            move_to_free(&d.join("cache").join("A.mkv"), &to),
            move_to_free(&d.join("cache").join("b.mkv"), &to),
        ];
        assert!(r[0].is_ok());
        assert_eq!(
            r[1].as_ref().unwrap_err().kind(),
            std::io::ErrorKind::AlreadyExists
        );
        assert_eq!(std::fs::read(&to).unwrap(), b"first", "not replaced");
        assert_eq!(
            std::fs::read(d.join("cache").join("b.mkv")).unwrap(),
            b"second",
            "left in the cache"
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_resume_file_is_put_back_whole() {
        let d = std::env::temp_dir().join(format!("mote-bitv-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        assert!(put_resume(&d, H, &[1]).is_err(), "no session directory");
        std::fs::create_dir_all(d.join(crate::SESSION_DIR)).unwrap();
        put_resume(&d, H, &[0xff, 0x80]).unwrap();
        put_resume(&d, H, &[0xf0, 0x00]).unwrap();
        assert_eq!(std::fs::read(resume_path(&d, H)).unwrap(), [0xf0, 0x00]);
        let n = std::fs::read_dir(d.join(crate::SESSION_DIR)).unwrap();
        assert_eq!(n.count(), 1, "no temporary file left");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_resume_file_is_tried_three_times() {
        let d = std::env::temp_dir().join(format!("mote-bitv3-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join(crate::SESSION_DIR)).unwrap();
        let pause = std::time::Duration::from_millis(1);
        let mut calls = 0;
        let ok = put_resume_by(&d, H, &[0xe0], pause, |tmp, to, data| {
            calls += 1;
            std::fs::write(tmp, data)?;
            if calls < 3 {
                return Err(std::io::Error::other("delete pending"));
            }
            std::fs::rename(tmp, to)
        });
        assert!(ok.is_ok(), "the third try");
        assert_eq!(calls, 3);
        assert_eq!(std::fs::read(resume_path(&d, H)).unwrap(), [0xe0]);
        let mut calls = 0;
        let failed = put_resume_by(&d, "ab", &[1], pause, |tmp, _, data| {
            calls += 1;
            std::fs::write(tmp, data)?;
            Err(std::io::Error::other("delete pending"))
        });
        assert!(failed.is_err());
        assert_eq!(calls, 3, "no more than 3");
        let n = std::fs::read_dir(d.join(crate::SESSION_DIR))
            .unwrap()
            .count();
        assert_eq!(n, 1, "no temporary file left");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_dropped_torrent_leaves_no_resume_files_and_touches_nothing_else() {
        let d = std::env::temp_dir().join(format!("mote-rmres-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let s = d.join(crate::SESSION_DIR);
        std::fs::create_dir_all(&s).unwrap();
        let other = "0000000000000000000000000000000000000001";
        let keep = [
            "session.json".to_string(),
            format!("{other}.bitv"),
            format!("{other}.torrent"),
            format!("{H}.bitv.new"),
        ];
        for n in keep
            .iter()
            .chain([&format!("{H}.bitv"), &format!("{H}.torrent")])
        {
            std::fs::write(s.join(n), b"x").unwrap();
        }
        remove_resume_files(&d, H);
        let mut left: Vec<String> = std::fs::read_dir(&s)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        left.sort();
        let mut want = keep.to_vec();
        want.sort();
        assert_eq!(left, want);
        // Already gone, or no session directory at all: nothing to do, no panic.
        remove_resume_files(&d, H);
        remove_resume_files(&d.join("none"), H);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A torn `session.json` (a power cut) fails librqbit's start; the bridge sets aside only that
    /// file, and a torrent added again afterwards resumes from its bitfield instead of a full check.
    /// Not on Windows, for the reason below.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_torn_session_list_costs_no_bitfield() {
        use aws_lc_rs::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};
        use librqbit::{Session, SessionOptions, SessionPersistenceConfig};
        const PIECE: usize = 16384;
        let d = std::env::temp_dir().join(format!("mote-torn-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let out = d.join("data");
        std::fs::create_dir_all(&out).unwrap();
        let data: Vec<u8> = (0..PIECE * 4).map(|i| (i / PIECE) as u8 + 1).collect();
        std::fs::write(out.join("a"), &data).unwrap();
        let mut info = format!(
            "d6:lengthi{}e4:name1:a12:piece lengthi{PIECE}e6:pieces80:",
            data.len()
        )
        .into_bytes();
        for p in data.chunks(PIECE) {
            info.extend(digest(&SHA1_FOR_LEGACY_USE_ONLY, p).as_ref());
        }
        info.push(b'e');
        let open = || {
            Session::new_with_opts(
                d.clone(),
                SessionOptions {
                    dht: None,
                    disable_local_service_discovery: true,
                    persistence: Some(SessionPersistenceConfig::Json {
                        folder: Some(d.join(crate::SESSION_DIR)),
                    }),
                    fastresume: true,
                    ..Default::default()
                },
            )
        };
        let load = |session: Arc<Session>| {
            let out = out.clone();
            let info = info.clone();
            async move {
                let opts = AddTorrentOptions {
                    paused: true,
                    only_files: Some(vec![]),
                    overwrite: true,
                    output_folder: Some(out.to_str().unwrap().into()),
                    ..Default::default()
                };
                let add = AddTorrent::TorrentFileBytes(torrent_bytes(&info, &[]).into());
                let h = session.add_torrent(add, Some(opts)).await.unwrap();
                let h = h.into_handle().unwrap();
                h.wait_until_initialized().await.unwrap();
                h.info_hash()
            }
        };
        let session = open().await.unwrap();
        let id = load(session.clone()).await;
        session.stop().await;
        drop(session);
        // One piece fewer than there is, to tell a resume from a full check.
        put_resume(&d, &hex(id), &[0xe0]).unwrap();
        let list = d.join(crate::SESSION_DIR).join("session.json");
        let whole = std::fs::read(&list).unwrap();
        std::fs::write(&list, &whole[..whole.len() / 2]).unwrap();
        assert!(open().await.is_err(), "librqbit refuses a torn list");

        crate::set_aside_session(&d, 5).unwrap();
        let session = open().await.unwrap();
        assert!(
            session.get(TorrentIdOrHash::Hash(id)).is_none(),
            "list gone"
        );
        load(session.clone()).await;
        assert_eq!(resume_data(&session, id), Some(vec![0xe0]), "resumed");
        session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Against a real librqbit session, without DHT, peers or trackers. Not on Windows: a session
    /// opens a UDP socket, and the firewall there asks the user about every new test program.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_torrent_loaded_again_keeps_its_verified_pieces() {
        use aws_lc_rs::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};
        use librqbit::{Session, SessionOptions, SessionPersistenceConfig};
        const PIECE: usize = 16384;
        let d = std::env::temp_dir().join(format!("mote-again-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let out = d.join("data");
        std::fs::create_dir_all(&out).unwrap();
        let data: Vec<u8> = (0..PIECE * 4).map(|i| (i / PIECE) as u8 + 1).collect();
        std::fs::write(out.join("a"), &data).unwrap();
        let mut info = format!(
            "d6:lengthi{}e4:name1:a12:piece lengthi{PIECE}e6:pieces80:",
            data.len()
        )
        .into_bytes();
        for p in data.chunks(PIECE) {
            info.extend(digest(&SHA1_FOR_LEGACY_USE_ONLY, p).as_ref());
        }
        info.push(b'e');
        let session = Session::new_with_opts(
            d.clone(),
            SessionOptions {
                dht: None,
                disable_local_service_discovery: true,
                persistence: Some(SessionPersistenceConfig::Json {
                    folder: Some(d.join(crate::SESSION_DIR)),
                }),
                fastresume: true,
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let load = || async {
            let opts = AddTorrentOptions {
                paused: true,
                only_files: Some(vec![]),
                overwrite: true,
                output_folder: Some(out.to_str().unwrap().into()),
                ..Default::default()
            };
            let add = AddTorrent::TorrentFileBytes(torrent_bytes(&info, &[]).into());
            let h = session.add_torrent(add, Some(opts)).await.unwrap();
            let h = h.into_handle().unwrap();
            h.wait_until_initialized().await.unwrap();
            h.info_hash()
        };
        let id = load().await;
        assert_eq!(resume_data(&session, id), Some(vec![0xf0]), "hashed: all 4");
        let hash = TorrentIdOrHash::Hash(id);
        assert_eq!(run_of(&session.get(hash).unwrap()), Run::Paused);
        let store = Store::new(
            Dirs {
                data: d.join("index"),
                cache: d.clone(),
                keep: d.join("keep"),
            },
            false,
            1000,
        );
        let bitv = resume_path(&d, &hex(id));
        let loaded = || async { Ok::<_, ()>(load().await) };

        // What `remove_from_session` did, every take-out does: the fallback entry goes, and the
        // bytes fetched so far are carried over (a paused handle adds none; never counted twice).
        store.fetched_base.lock().unwrap().insert(id, 7);
        store.fallback.lock().unwrap().insert(hex(id), vec![]);
        let base = |store: &Store| store.fetched_base.lock().unwrap().get(&id).copied();

        // Discard, discarded: out of the session, and nothing left to resume from
        let out = take_out(&session, &store, id, Resume::Discard).await;
        assert_eq!(base(&store), Some(7), "fetched bytes kept");
        assert!(!store.fallback.lock().unwrap().contains_key(&hex(id)));
        assert!(!bitv.exists(), "librqbit deletes it with the handle");
        assert_eq!(resume_data(&session, id), None, "not loaded");
        out.discard();
        assert!(!bitv.exists(), "discarded");
        // taking out one that is not loaded keeps nothing
        let out = take_out(&session, &store, id, Resume::Keep).await;
        assert!(out.resume.is_none());
        out.discard();

        // One piece fewer than there is, to tell a resume from a full check.
        put_resume(&d, &hex(id), &[0xe0]).unwrap();
        load().await;
        assert_eq!(resume_data(&session, id), Some(vec![0xe0]), "resumed");

        // Keep, loaded: resumes from the pieces it had
        let out = take_out(&session, &store, id, Resume::Keep).await;
        assert_eq!(out.resume, Some(vec![0xe0]));
        assert!(!bitv.exists());
        out.load_by(&d, loaded()).await.unwrap();
        assert_eq!(resume_data(&session, id), Some(vec![0xe0]), "load resumed");

        // Keep, parked: on disk until a later load, which resumes from it
        let out = take_out(&session, &store, id, Resume::Keep).await;
        out.park(&d, &Default::default()).await;
        assert_eq!(resume_data(&session, id), None, "parked: not loaded");
        assert_eq!(std::fs::read(&bitv).unwrap(), [0xe0], "parked on disk");
        load().await;
        assert_eq!(resume_data(&session, id), Some(vec![0xe0]), "park resumed");

        // Keep, a load that fails: the resume file stays for the next load
        let out = take_out(&session, &store, id, Resume::Keep).await;
        let failed = out.load_by(&d, async { Err::<(), _>("refused") }).await;
        assert!(matches!(failed, Err(Unloaded::Failed(_, "refused"))));
        assert_eq!(
            std::fs::read(&bitv).unwrap(),
            [0xe0],
            "left after a failed load"
        );
        load().await;
        assert_eq!(
            resume_data(&session, id),
            Some(vec![0xe0]),
            "the next resumed"
        );

        // Discard, loaded: checked in full
        let out = take_out(&session, &store, id, Resume::Discard).await;
        out.discard();
        load().await;
        assert_eq!(resume_data(&session, id), Some(vec![0xf0]), "hashed again");
        let out = take_out(&session, &store, id, Resume::Discard).await;
        out.load_by(&d, loaded()).await.unwrap();
        assert_eq!(resume_data(&session, id), Some(vec![0xf0]), "hashed again");
        assert_eq!(
            store.fetched(&session.get(hash).unwrap()),
            7,
            "loaded again"
        );
        take_out(&session, &store, id, Resume::Discard)
            .await
            .discard();
        assert_eq!(base(&store), Some(7), "not counted twice");
        // the count is written at the take-out (with no base, what the handle reports: here 0;
        // a test has no peer to fetch live bytes from)
        load().await;
        store.fetched_base.lock().unwrap().remove(&id);
        take_out(&session, &store, id, Resume::Discard)
            .await
            .discard();
        assert_eq!(base(&store), Some(0), "recorded at the take-out");
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A real librqbit session for the tests below: no DHT, no discovery, its list and resume files
    /// in `<d>/.session`, as the bridge keeps them. `init`: how many torrents may check at once
    /// (librqbit's default is 3; 0 keeps every one checking).
    #[cfg(not(windows))]
    async fn test_session(d: &Path, init: Option<usize>) -> Arc<librqbit::Session> {
        use librqbit::{Session, SessionOptions, SessionPersistenceConfig};
        Session::new_with_opts(
            d.to_path_buf(),
            SessionOptions {
                dht: None,
                disable_local_service_discovery: true,
                persistence: Some(SessionPersistenceConfig::Json {
                    folder: Some(d.join(crate::SESSION_DIR)),
                }),
                fastresume: true,
                concurrent_init_limit: init,
                ..Default::default()
            },
        )
        .await
        .unwrap()
    }

    /// Writes the files into `out` and makes their info dict (16 KiB pieces; several are torrent
    /// `t`, whose files librqbit keeps straight in the output folder, as the bridge's own).
    #[cfg(not(windows))]
    fn test_torrent(out: &Path, files: &[(&str, Vec<u8>)]) -> Vec<u8> {
        use aws_lc_rs::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};
        const PIECE: usize = 16384;
        let all: Vec<u8> = files.iter().flat_map(|(_, b)| b.clone()).collect();
        let mut info = if files.len() == 1 {
            std::fs::write(out.join(files[0].0), &files[0].1).unwrap();
            format!(
                "d6:lengthi{}e4:name{}:{}",
                all.len(),
                files[0].0.len(),
                files[0].0
            )
        } else {
            let mut l = String::from("d5:filesl");
            for (n, b) in files {
                std::fs::write(out.join(n), b).unwrap();
                l += &format!("d6:lengthi{}e4:pathl{}:{n}ee", b.len(), n.len());
            }
            l + "e4:name1:t"
        }
        .into_bytes();
        let pieces = all.len().div_ceil(PIECE);
        info.extend(format!("12:piece lengthi{PIECE}e6:pieces{}:", pieces * 20).bytes());
        for p in all.chunks(PIECE) {
            info.extend(digest(&SHA1_FOR_LEGACY_USE_ONLY, p).as_ref());
        }
        info.push(b'e');
        info
    }

    /// Adds the torrent paused, as `ensure_loaded` does, into `out`.
    #[cfg(not(windows))]
    async fn test_add(session: &Arc<librqbit::Session>, out: &Path, info: &[u8]) -> Handle {
        let opts = AddTorrentOptions {
            paused: true,
            only_files: Some(vec![]),
            overwrite: true,
            output_folder: Some(out.to_str().unwrap().into()),
            ..Default::default()
        };
        let add = AddTorrent::TorrentFileBytes(torrent_bytes(info, &[]).into());
        let h = session.add_torrent(add, Some(opts)).await.unwrap();
        h.into_handle().unwrap()
    }

    fn test_store(d: &Path) -> Store {
        Store::new(
            Dirs {
                data: d.join("index"),
                cache: d.to_path_buf(),
                keep: d.join("keep"),
            },
            false,
            1000,
        )
    }

    /// R1: a torrent in librqbit's error state keeps its verified pieces through a restart. Its
    /// check is made to fail (its resume file is a directory), then the file is put right: taking
    /// it out with `Keep` reads the file from disk (librqbit has nothing in memory after an error),
    /// and a park then a load resumes from it instead of hashing every piece.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn an_errored_torrent_taken_out_keeps_the_pieces_on_disk() {
        let d = std::env::temp_dir().join(format!("mote-errkeep-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let out = d.join("data");
        std::fs::create_dir_all(&out).unwrap();
        let data: Vec<u8> = (0..16384 * 4).map(|i| (i / 16384) as u8 + 1).collect();
        let info = test_torrent(&out, &[("a", data)]);
        let id = parse_info(&info).unwrap().hash;
        let bitv = resume_path(&d, &hex(id));
        let session = test_session(&d, None).await;
        let store = test_store(&d);
        std::fs::create_dir_all(&bitv).unwrap();
        let h = test_add(&session, &out, &info).await;
        assert!(h.wait_until_initialized().await.is_err(), "its check fails");
        assert_eq!(run_of(&h), Run::Errored);
        assert!(torrent_error(&h).is_some());
        assert_eq!(resume_data(&session, id), None, "nothing in memory");
        // One piece fewer than there is, to tell a resume from a full check.
        std::fs::remove_dir(&bitv).unwrap();
        std::fs::write(&bitv, [0xe0]).unwrap();
        let taken = take_out(&session, &store, id, Resume::Keep).await;
        assert_eq!(taken.resume, Some(vec![0xe0]), "read from disk");
        assert!(!bitv.exists(), "librqbit deleted it with the handle");
        taken.park(&d, &Default::default()).await;
        assert_eq!(std::fs::read(&bitv).unwrap(), [0xe0], "parked");
        let h = test_add(&session, &out, &info).await;
        h.wait_until_initialized().await.unwrap();
        assert_eq!(resume_data(&session, id), Some(vec![0xe0]), "resumed");

        // A file of the wrong length is not taken: its next load is checked in full.
        let taken = take_out(&session, &store, id, Resume::Keep).await;
        taken.discard();
        std::fs::create_dir_all(&bitv).unwrap();
        let h = test_add(&session, &out, &info).await;
        assert!(h.wait_until_initialized().await.is_err());
        std::fs::remove_dir(&bitv).unwrap();
        std::fs::write(&bitv, [0xe0, 0x00]).unwrap();
        let taken = take_out(&session, &store, id, Resume::Keep).await;
        assert_eq!(taken.resume, None, "two bytes for four pieces");
        session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Why `restart_errored` never uses librqbit's own restart: `unpause` of a torrent in error
    /// deletes its resume file and checks every piece.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn librqbits_own_restart_of_an_errored_torrent_hashes_everything() {
        let d = std::env::temp_dir().join(format!("mote-unpause-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let out = d.join("data");
        std::fs::create_dir_all(&out).unwrap();
        let data: Vec<u8> = (0..16384 * 4).map(|i| (i / 16384) as u8 + 1).collect();
        let info = test_torrent(&out, &[("a", data)]);
        let id = parse_info(&info).unwrap().hash;
        let bitv = resume_path(&d, &hex(id));
        let session = test_session(&d, None).await;
        std::fs::create_dir_all(&bitv).unwrap();
        let h = test_add(&session, &out, &info).await;
        assert!(h.wait_until_initialized().await.is_err());
        std::fs::remove_dir(&bitv).unwrap();
        std::fs::write(&bitv, [0xe0]).unwrap();
        session.unpause(&h).await.unwrap();
        h.wait_until_initialized().await.unwrap();
        assert_eq!(
            resume_data(&session, id),
            Some(vec![0xf0]),
            "the file put back was deleted: all 4 hashed"
        );
        session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Quirk A: a play reloads a paused handle with a refused tracker even while it still checks
    /// its data (librqbit's paused flag is set). Its resume file is then the only record of its
    /// pieces, and `Keep` reads it before the delete takes it. Kept checking by allowing no check
    /// at all (`concurrent_init_limit` 0); parked, then loaded into a second session.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_torrent_taken_out_while_checking_keeps_its_resume_file() {
        let d = std::env::temp_dir().join(format!("mote-checking-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let out = d.join("data");
        std::fs::create_dir_all(&out).unwrap();
        let data: Vec<u8> = (0..16384 * 4).map(|i| (i / 16384) as u8 + 1).collect();
        let info = test_torrent(&out, &[("a", data)]);
        let id = parse_info(&info).unwrap().hash;
        let bitv = resume_path(&d, &hex(id));
        let session = test_session(&d, Some(0)).await;
        let store = test_store(&d);
        put_resume(&d, &hex(id), &[0xe0]).unwrap();
        let h = test_add(&session, &out, &info).await;
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert_eq!(run_of(&h), Run::Checking { will_run: false });
        assert!(h.is_paused(), "what the play path asks");
        let taken = take_out(&session, &store, id, Resume::Keep).await;
        assert_eq!(taken.resume, Some(vec![0xe0]));
        assert!(!bitv.exists());
        taken.park(&d, &Default::default()).await;
        session.stop().await;
        drop(session);
        let session = test_session(&d, None).await;
        let h = test_add(&session, &out, &info).await;
        h.wait_until_initialized().await.unwrap();
        assert_eq!(resume_data(&session, id), Some(vec![0xe0]), "resumed");
        session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }

    /// The two files of the keep tests: `a` ends inside piece 2, which `b` shares; 6 pieces of
    /// 16 KiB in all, every one verified (0xfc).
    #[cfg(not(windows))]
    fn keep_files() -> Vec<(&'static str, Vec<u8>)> {
        const PIECE: usize = 16384;
        let all: Vec<u8> = (0..PIECE * 6).map(|i| (i / 1000) as u8).collect();
        let cut = PIECE * 2 + PIECE / 2;
        vec![("a", all[..cut].to_vec()), ("b", all[cut..].to_vec())]
    }

    /// R4: a kept file moved out of the torrent's folder costs no full check. File `a` (pieces 0-2)
    /// moves away; its pieces are cleared, the one it shares with `b` too, and the load resumes from
    /// what is left: piece 4 is cleared as well, and still missing after the load, so no piece was
    /// hashed beyond librqbit's sample.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_kept_file_moved_away_costs_no_full_check() {
        let d = std::env::temp_dir().join(format!("mote-keepmove-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let out = d.join("data");
        std::fs::create_dir_all(&out).unwrap();
        let info = test_torrent(&out, &keep_files());
        let session = test_session(&d, None).await;
        let store = test_store(&d);
        let h = test_add(&session, &out, &info).await;
        h.wait_until_initialized().await.unwrap();
        let id = h.info_hash();
        let (piece, total, files) = h
            .with_metadata(|m| {
                let f: Vec<(u64, u64)> = m
                    .file_infos
                    .iter()
                    .map(|f| (f.offset_in_torrent, f.len))
                    .collect();
                (
                    m.lengths().default_piece_length() as u64,
                    m.lengths().total_length(),
                    f,
                )
            })
            .unwrap();
        drop(h);
        assert_eq!(resume_data(&session, id), Some(vec![0xfc]), "all 6");
        let mut taken = take_out(&session, &store, id, Resume::Keep).await;
        std::fs::create_dir_all(d.join("keep")).unwrap();
        std::fs::rename(out.join("a"), d.join("keep").join("a")).unwrap();
        let have = taken.resume.as_mut().unwrap();
        clear_file_pieces(have, piece, total, files[0].0, files[0].1);
        assert_eq!(have, &[0x1c], "pieces 0-2 cleared, 2 shared with b");
        have[0] &= !(0x80 >> 4);
        let put = have.clone();
        let load = async {
            let h = test_add(&session, &out, &info).await;
            h.wait_until_initialized().await.map(|()| h.info_hash())
        };
        taken.load_by(&d, load).await.unwrap();
        assert_eq!(resume_data(&session, id), Some(put), "resumed, not hashed");
        session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }

    /// B2 against a real session: a torrent parked with a kept file's pieces cleared, the file
    /// moved back, `forget_pieces`, then a load: the file's pieces are found again (a full check),
    /// not fetched.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_kept_file_moved_back_is_found_by_a_full_check() {
        let d = std::env::temp_dir().join(format!("mote-keepback-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let out = d.join("data");
        std::fs::create_dir_all(&out).unwrap();
        let info = test_torrent(&out, &keep_files());
        let session = test_session(&d, None).await;
        let store = test_store(&d);
        let h = test_add(&session, &out, &info).await;
        h.wait_until_initialized().await.unwrap();
        let id = h.info_hash();
        let (piece, total, f0) = h
            .with_metadata(|m| {
                (
                    m.lengths().default_piece_length() as u64,
                    m.lengths().total_length(),
                    (m.file_infos[0].offset_in_torrent, m.file_infos[0].len),
                )
            })
            .unwrap();
        drop(h);
        // kept earlier: its pieces cleared and parked (the file is back in place below)
        let mut taken = take_out(&session, &store, id, Resume::Keep).await;
        clear_file_pieces(taken.resume.as_mut().unwrap(), piece, total, f0.0, f0.1);
        assert_eq!(taken.resume.as_deref(), Some(&[0x1c][..]));
        taken.park(&d, &store.unloaded).await;
        forget_pieces(&store.unloaded, &d, &hex(id));
        let h = test_add(&session, &out, &info).await;
        h.wait_until_initialized().await.unwrap();
        drop(h);
        assert_eq!(
            resume_data(&session, id),
            Some(vec![0xfc]),
            "every piece found, a's too"
        );
        session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }

    /// The other side of the test above: with the moved file's pieces left set, librqbit's sample
    /// check reads a claimed piece of the now empty file, fails, and hashes everything, so the
    /// cleared piece 4 comes back.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_kept_file_moved_away_with_its_pieces_left_is_checked_in_full() {
        let d = std::env::temp_dir().join(format!("mote-keepfull-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let out = d.join("data");
        std::fs::create_dir_all(&out).unwrap();
        let info = test_torrent(&out, &keep_files());
        let session = test_session(&d, None).await;
        let store = test_store(&d);
        let h = test_add(&session, &out, &info).await;
        h.wait_until_initialized().await.unwrap();
        let id = h.info_hash();
        drop(h);
        let mut taken = take_out(&session, &store, id, Resume::Keep).await;
        std::fs::create_dir_all(d.join("keep")).unwrap();
        std::fs::rename(out.join("a"), d.join("keep").join("a")).unwrap();
        taken.resume.as_mut().unwrap()[0] &= !(0x80 >> 4);
        let load = async {
            let h = test_add(&session, &out, &info).await;
            h.wait_until_initialized().await.map(|()| h.info_hash())
        };
        taken.load_by(&d, load).await.unwrap();
        assert_eq!(
            resume_data(&session, id),
            Some(vec![0x1c]),
            "hashed in full: piece 4 is back, a's are gone"
        );
        session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }
}
