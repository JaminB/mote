//! The cache at run time: glues the librqbit session, the index and the two directories
//! together. Decisions live in `cache.rs` and `paths.rs`; this module only carries them out.

use crate::{
    api::now,
    cache::{
        build_magnet, clear_file_pieces, file_ranges, load_index, magnet_told, pick_evictions,
        pinned, plan, save_index, torrent_bytes, CacheItem, FileEntry, FileView, Index, Mode,
        Origin, Plan, TorrentEntry, PAGE_TIMEOUT_SECS, READ_GRACE_SECS,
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

pub mod asked;
mod holds;
mod hole;
mod index_file;
mod keep;
pub mod preroll;
mod retry;
mod saves;
mod session;
#[cfg(feature = "networks")]
pub mod shared;
#[cfg(test)]
pub(crate) mod test_support;
mod tracking;
pub mod watched;

pub use self::preroll::preroll_holders;
use self::preroll::{hold_prerolls, picked_prerolls, with_preroll};
use self::saves::*;
pub use self::{holds::*, index_file::*, keep::*, retry::*, session::*, tracking::*};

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

impl Fail {
    /// For the log: `Variant: reason`, the reason without paths (`log::no_paths`). Not its `Debug`,
    /// which quotes the reason, so `no_paths` would take all of it.
    pub fn logged(&self) -> String {
        let (kind, why) = match self {
            Fail::BadRequest(w) => ("BadRequest", w),
            Fail::NotFound(w) => ("NotFound", w),
            Fail::Conflict(w) => ("Conflict", w),
            Fail::Upstream(w) => ("Upstream", w),
            Fail::Internal(w) => ("Internal", w),
            Fail::Busy(w) => ("Busy", w),
        };
        format!("{kind}: {}", crate::log::no_paths(why))
    }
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
    pub index: Arc<Mutex<Index>>,
    /// Its file on disk and the one writer of it (`index_file.rs`).
    pub(crate) file: Arc<IndexFile>,
    /// Serialises structural changes (add, mode, move, evict, delete). A request takes it only
    /// through `with_ops` / `with_ops_clear` / `with_ops_saved`, or `ops_clear` + `to_end`; the tick, start-up and tracker upkeep, which are
    /// tasks of their own, lock it directly.
    pub ops: Arc<tokio::sync::Mutex<()>>,
    activity: Mutex<HashMap<(Id20, usize), Arc<Activity>>>,
    /// What this run knows of each torrent beside the index (`Runtime`). A leaf lock: nothing else
    /// is locked while it is held, and it is never held across an await.
    runtime: Mutex<HashMap<Id20, Runtime>>,
    /// Held files that were watched when paused (`Hold::Stopped`); the index's `held` alone means
    /// `Parked`. Memory only: after a restart every surviving hold is parked.
    stopped: Mutex<HashSet<(String, usize)>>,
    pub resolving: Mutex<Vec<Resolving>>,
    next_resolve: AtomicU64,
    rates: Mutex<downloads::Rates>,
    /// What this run learned about tracker URLs: which librqbit may use, which to ask again.
    seen: Mutex<crate::trackers::Seen>,
    /// Trackers a load could not decide on (not checked yet in this run): checked by
    /// `tracker_upkeep`, never under `ops`, which wakes on `upkeep`.
    to_ask: Mutex<Vec<String>>,
    pub upkeep: Arc<tokio::sync::Notify>,
    /// When each torrent librqbit stopped with an error may be started again.
    retry: Mutex<ErrorRetry>,
    /// Torrents taken out of the session and not loaded again: their load failed (their pieces wait
    /// on disk), or their pieces could not be put back (kept here). `tick` tries again
    /// (`load_unloaded`), and any load of one puts its pieces back first (`ensure_loaded`).
    unloaded: Mutex<HashMap<String, Removed>>,
    /// Files being pre-rolled (`preroll.rs`): a stream of the bridge's own, never read. Memory only.
    prerolls: Mutex<HashMap<(Id20, usize), preroll::Held>>,
    /// What `tick` picked to pre-roll, while it brings every torrent in line (`picked_all`).
    tick_pick: Mutex<Option<Vec<(String, usize)>>>,
    /// The bridge is on its way out (`pause_all`): no plan is applied any more, so the tick starts
    /// nothing it paused before its pieces are written (`flush_all`).
    exiting: AtomicBool,
    /// Keep copies across volumes under way or waiting for their commit (`keep.rs`, `start_copy`,
    /// `settle_copies`). Memory only: a part a quit left is swept at the next start.
    copies: Mutex<Vec<KeepCopy>>,
    /// How many of them copy at once (`COPIES_AT_ONCE`): the rest wait their turn.
    copy_slots: Arc<tokio::sync::Semaphore>,
    /// The pieces of torrents just paused on their way to their resume files (`saves.rs`).
    saves: Arc<Saves>,
    /// Files marked as watched while a player had them open, and has them open since (`watched.rs`).
    ending: Mutex<HashSet<(Id20, usize)>>,
}

/// What this run knows of one torrent beside the index. Memory only.
#[derive(Default, Clone, Copy, Debug, PartialEq, Eq)]
struct Runtime {
    /// From its info dict, once read in this run. Part of the info-hash, so it never goes stale.
    private: Option<bool>,
    /// Bytes fetched from peers in earlier live periods of this run (librqbit resets on pause).
    fetched_base: u64,
    /// "Its metadata is missing; not started" was said (`refused_without_info`).
    said_no_info: bool,
    /// Its handle ran in this run and was then paused (`pause`): a handle that holds none of the
    /// public-list trackers a load would give gains them once, when idle (`Held::public_due`). Never
    /// set at start-up, so a start reloads nothing for them. Set after the first pause's wake
    /// decision, so that pause wakes nothing for them alone; a later pause in this run may.
    ran: bool,
    /// When `recount` last loaded it again (ms on `app.clock`), for `cache::counter_reload_due`.
    recounted: Option<u64>,
    /// When its last `Held:` line was written (ms on `app.clock`), for `stuck::say_due`.
    held_said: Option<u64>,
    /// Stream health: what the tick measured while it ran in this run (`observe`); kept in the
    /// index as `seen` when it pauses (`keep_seen`).
    obs: crate::health::Observed,
    /// Bytes other Motes lent it in this run, taken out of what `obs` measures.
    motes: crate::health::MoteBytes,
}

/// How much of a torrent is gone, for `Store::forget_runtime`.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Gone {
    /// Its data (dropped, evicted): the index entry and the info dict stay.
    Data,
    /// The torrent itself (forgotten, or dropped with `--no-cache`).
    Torrent,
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
/// -> (info dict, its trackers, how many of them were not read)
fn split_torrent(bytes: &[u8]) -> Result<(Vec<u8>, Vec<String>, usize), String> {
    let t = torrent_from_bytes(bytes).map_err(|e| format!("bad torrent: {e}"))?;
    let text = |b: &[u8]| std::str::from_utf8(b).ok().map(str::to_string);
    let all = t.iter_announce().count();
    let trackers: Vec<String> = t.iter_announce().filter_map(|b| text(b.as_ref())).collect();
    // beside a list this one is not read
    let beside = t.announce.as_ref().filter(|a| !a.as_ref().is_empty());
    let unread = beside.is_some_and(|a| !t.iter_announce().any(|b| b.as_ref() == a.as_ref()));
    let lost = all - trackers.len() + usize::from(unread);
    Ok((t.info.raw_bytes.as_ref().to_vec(), trackers, lost))
}

/// Are the stored trackers all of them? `over`: so many were not stored. `told`: what whoever gave them says.
fn all_stored(over: usize, told: Option<bool>) -> Option<bool> {
    match over {
        0 => told,
        _ => Some(false),
    }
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

/// Reading activity of one file, for "is it being played" and "cache versus peers".
#[derive(Default)]
pub struct Activity {
    pub readers: AtomicUsize,
    /// Requests that have the torrent's handle but have not registered their reader yet
    /// (`Opening`): a handle they hold must not be taken away meanwhile.
    pub opening: AtomicUsize,
    /// Of the reads in flight, a TV's (`RendererRead`).
    pub renderers: AtomicUsize,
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
    /// The players' reads of this file waiting right now: read -> (the byte waited for, since when,
    /// `now()`). One entry a read at most, taken out by its bytes or its end; the oldest counts
    /// (`stuck::oldest`). Several, because librqbit wakes a waiting stream only when its own piece completes:
    /// a read is not polled again while it waits, so another read's bytes must not take its place.
    /// Never a peek's (not a player), a kept file's (read from disk) or a pre-roll's (never read).
    waits: Mutex<HashMap<u64, (u64, u64)>>,
}

/// Each read's own key in `Activity::waits`.
static NEXT_READ: AtomicU64 = AtomicU64::new(0);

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

/// Counts a TV's request in `Activity::renderers` until its answer has ended.
pub struct RendererRead(Arc<Activity>);

impl RendererRead {
    pub fn new(act: &Arc<Activity>) -> Self {
        act.renderers.fetch_add(1, Ordering::SeqCst);
        RendererRead(act.clone())
    }
}

impl Drop for RendererRead {
    fn drop(&mut self) {
        self.0.renderers.fetch_sub(1, Ordering::SeqCst);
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

    fn waits(&self) -> std::sync::MutexGuard<'_, HashMap<u64, (u64, u64)>> {
        self.waits.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Read `read` waits for byte `at` since `since`.
    fn wait_begin(&self, read: u64, at: u64, since: u64) {
        self.waits().insert(read, (at, since));
    }

    /// Read `read` waits no more (its bytes came, or it ended).
    fn wait_end(&self, read: u64) {
        self.waits().remove(&read);
    }

    /// The longest wait of a player's read here: (the byte, since when) (`stuck::oldest`).
    pub fn oldest_wait(&self) -> Option<(u64, u64)> {
        crate::stuck::oldest(self.waits().values().copied())
    }

    /// Whole seconds a player's read has waited at one place by `t`, 0 when none waits.
    pub fn waited(&self, t: u64) -> u64 {
        self.oldest_wait()
            .map_or(0, |(_, since)| t.saturating_sub(since))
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
    /// Where in the file the next byte comes from.
    at: u64,
    /// Its key in `Activity::waits`, and whether it has an entry there now.
    read: u64,
    parked: bool,
}

impl<R> Tracked<R> {
    /// A player's read starting `at` bytes into the file.
    pub fn new(inner: R, act: Arc<Activity>, always_disk: bool, at: u64) -> Self {
        act.readers.fetch_add(1, Ordering::SeqCst);
        act.last.store(now(), Ordering::Relaxed);
        Tracked {
            inner,
            act,
            waited: false,
            always_disk,
            peek: false,
            at,
            read: NEXT_READ.fetch_add(1, Ordering::Relaxed),
            parked: false,
        }
    }

    /// Takes its own wait out (another read's stays).
    fn unpark(&mut self) {
        if std::mem::take(&mut self.parked) {
            self.act.wait_end(self.read);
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
            at: 0,
            read: NEXT_READ.fetch_add(1, Ordering::Relaxed),
            parked: false,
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
                    // its own wait, from its first Pending here (bytes unpark it before `at`
                    // moves, so an entry is always for this place)
                    if !this.peek && !this.parked {
                        this.act.wait_begin(this.read, this.at, now());
                        this.parked = true;
                    }
                }
                Poll::Pending
            }
            Poll::Ready(r) => {
                let n = (buf.filled().len() - before) as u64;
                this.unpark();
                this.at += n;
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
        self.unpark();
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

impl Store {
    /// Has `pause_all` begun the exit?
    pub fn exiting(&self) -> bool {
        self.exiting.load(Ordering::SeqCst)
    }

    pub fn limit(&self) -> u64 {
        self.limit.load(Ordering::Relaxed)
    }

    pub fn set_limit(&self, n: u64) {
        self.limit.store(n, Ordering::Relaxed)
    }

    pub fn new(dirs: Dirs, persistent: bool, limit: u64) -> Store {
        let path = dirs.data.join("index.json");
        let (index, note) = load_index(&path, now());
        let index = Arc::new(Mutex::new(index));
        if let Some(n) = note {
            elogln!("cache: {n}; starting with an empty index");
        }
        Store {
            dirs,
            persistent,
            limit: AtomicU64::new(limit),
            file: Arc::new(IndexFile::new(path, index.clone())),
            index,
            ops: Default::default(),
            activity: Default::default(),
            runtime: Default::default(),
            stopped: Default::default(),
            resolving: Default::default(),
            next_resolve: AtomicU64::new(0),
            rates: Default::default(),
            seen: Default::default(),
            to_ask: Default::default(),
            upkeep: Default::default(),
            retry: Default::default(),
            unloaded: Default::default(),
            prerolls: Default::default(),
            tick_pick: Default::default(),
            exiting: Default::default(),
            copies: Default::default(),
            copy_slots: Arc::new(tokio::sync::Semaphore::new(COPIES_AT_ONCE)),
            saves: Default::default(),
            ending: Default::default(),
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

    fn less_path(&self, hex: &str) -> PathBuf {
        self.info_path(hex).with_extension("less")
    }

    /// This torrent has, or may have, a tracker that is not on the public list (`TorrentEntry::own_tracker`). Kept beside its info dict
    /// too, so that it is still known when the index is lost.
    fn less(&self, hex: &str) {
        if self.is_less(hex) {
            return;
        }
        if let Err(e) = std::fs::write(self.less_path(hex), b"") {
            elogln!("cache: {hex}: {}", crate::log::no_paths(&e.to_string()));
        }
    }

    /// In doubt it is so.
    fn is_less(&self, hex: &str) -> bool {
        !matches!(self.less_path(hex).symlink_metadata(), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
    }

    /// Is the torrent's info dict on disk (one metadata call, nothing read)? A torn one is.
    fn has_info(&self, hex: &str) -> bool {
        std::fs::metadata(self.info_path(hex)).is_ok()
    }

    /// Is `id`'s info dict on disk and whole (`info_usable`: it parses and is this torrent's)? Read
    /// whole: asked only for a reload upkeep is about to make (`refresh_trackers`).
    fn info_ok(&self, id: Id20) -> bool {
        std::fs::read(self.info_path(&hex(id)))
            .ok()
            .and_then(|info| info_usable(&info, id))
            .is_some()
    }

    pub fn torrent_dir(&self, hex: &str) -> PathBuf {
        self.dirs.cache.join(hex)
    }

    /// A part file about to be copied (`Index::parts`), recorded on disk before the copy starts.
    /// Whether it was recorded already (`record_part`): a file there is the bridge's own leftover.
    /// An error when the index could not be written (also for a part recorded in memory by an
    /// earlier try whose save failed): then no copy may start, or a crash part way would leave a
    /// part no record names, whose name `copy_new` refuses for ever.
    #[cfg(test)]
    fn note_part(&self, p: &Path) -> std::io::Result<bool> {
        let had = record_part(&mut self.index.lock().unwrap().parts, p);
        if !had {
            self.mark_dirty();
        }
        self.file.write()?;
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
            self.save_soon();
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
                    "waited": a.waited(t),
                }),
            );
        }
        m
    }

    pub fn fetched(&self, h: &ManagedTorrent) -> u64 {
        let base = self
            .runtime
            .lock()
            .unwrap()
            .get(&h.info_hash())
            .map_or(0, |r| r.fetched_base);
        base + h.live().map_or(0, |l| l.stats_snapshot().fetched_bytes)
    }

    /// The bytes fetched so far, carried over a pause or a take-out (librqbit starts again at 0).
    fn set_fetched_base(&self, id: Id20, bytes: u64) {
        self.runtime
            .lock()
            .unwrap()
            .entry(id)
            .or_default()
            .fetched_base = bytes;
    }

    /// The torrent's `private` flag, from its info dict read in this run.
    /// Its info dict was read (an add wrote it): a missing one is said again.
    pub(crate) fn note_private(&self, id: Id20, private: bool) {
        let mut rt = self.runtime.lock().unwrap();
        let r = rt.entry(id).or_default();
        r.private = Some(private);
        r.said_no_info = false;
    }

    /// A torrent paused: what this run measured of it goes into the index as `seen` (when it
    /// fetched at all; else the earlier one stays), saved by the next tick.
    pub(super) fn keep_seen(&self, id: Id20) {
        let Some(seen) = self
            .runtime
            .lock()
            .unwrap()
            .get(&id)
            .and_then(|r| r.obs.seen())
        else {
            return;
        };
        if let Some(e) = self.index.lock().unwrap().torrents.get_mut(&hex(id)) {
            if e.seen == Some(seen) {
                return;
            }
            e.seen = Some(seen);
        }
        self.mark_dirty();
    }

    /// Stream health: whether a torrent the index holds is private (its info dict, as every
    /// announce decides it: `private_of`), and its own trackers this run found usable. `None`:
    /// not in the index.
    pub fn health_ask(&self, session: &librqbit::Session, id: Id20) -> Option<(bool, Vec<String>)> {
        let loaded = session
            .get(TorrentIdOrHash::Hash(id))
            .map(|h| handle_private(&h));
        self.health_ask_from(loaded, id)
    }

    /// `health_ask`, with what a loaded handle says given (`None`: not loaded), as `private_from`.
    fn health_ask_from(&self, loaded: Option<bool>, id: Id20) -> Option<(bool, Vec<String>)> {
        let e = self.entry(&hex(id))?;
        let private = self.private_from(loaded, id);
        let own = if private {
            Vec::new()
        } else {
            self.seen.lock().unwrap().usable(&e.trackers)
        };
        Some((private, own))
    }

    /// The public-list trackers usable in this run.
    pub fn usable_public(&self) -> Vec<String> {
        self.seen
            .lock()
            .unwrap()
            .usable(&crate::trackers::public_list())
    }

    /// Stream health: what the bridge measured of a torrent, this run's (while it ran) else the
    /// index's, with its age in seconds.
    pub fn health_own(&self, id: Id20, unix: u64) -> Option<(crate::health::Seen, u64)> {
        let live = self
            .runtime
            .lock()
            .unwrap()
            .get(&id)
            .and_then(|r| r.obs.seen());
        let s = live.or_else(|| self.entry(&hex(id)).and_then(|e| e.seen))?;
        Some((s, unix.saturating_sub(s.at)))
    }

    /// The bridge's highest measured rate (`Index.line`).
    pub fn line_peak(&self) -> Option<u64> {
        self.index.lock().unwrap().line.map(|l| l.peak)
    }

    /// The handle of `id` ran in this run and was paused (`pause`, after its own wake decision).
    fn note_ran(&self, id: Id20) {
        self.runtime.lock().unwrap().entry(id).or_default().ran = true;
    }

    /// Did the handle of `id` run in this run (`note_ran`)? False at start-up.
    fn ran(&self, id: Id20) -> bool {
        self.runtime.lock().unwrap().get(&id).is_some_and(|r| r.ran)
    }

    /// Whether "its metadata is missing" is still to be said for `id` (true once).
    fn say_no_info_once(&self, id: Id20) -> bool {
        let mut rt = self.runtime.lock().unwrap();
        let r = rt.entry(id).or_default();
        !std::mem::replace(&mut r.said_no_info, true)
    }

    /// Is the torrent private (`private=1`)? Loaded: what its handle says, never the disk.
    pub(crate) fn private_of(&self, session: &librqbit::Session, id: Id20) -> bool {
        let loaded = session
            .get(TorrentIdOrHash::Hash(id))
            .map(|h| handle_private(&h));
        self.private_from(loaded, id)
    }

    /// `private_of`, with what a loaded handle says given (`None`: not loaded). Else what this run
    /// noted, else its info dict, read once and remembered; unreadable counts as private (no
    /// fallback) and is not remembered, so a later add that writes it is read.
    fn private_from(&self, loaded: Option<bool>, id: Id20) -> bool {
        if let Some(p) = loaded {
            return p;
        }
        if let Some(p) = self
            .runtime
            .lock()
            .unwrap()
            .get(&id)
            .and_then(|r| r.private)
        {
            return p;
        }
        let read = std::fs::read(self.info_path(&hex(id)))
            .ok()
            .and_then(|info| info_usable(&info, id));
        match read {
            Some(p) => {
                self.note_private(id, p);
                p
            }
            None => true,
        }
    }

    /// Everything this run holds about a torrent beside the index and the session, by how much of
    /// it is gone. Its data: its restarts' backoff (and its kept files') and its pieces waiting to
    /// be loaded again. The torrent: also its record (`Runtime`), its stopped holds and its idle
    /// files' read counts (one being read keeps its count until the read ends).
    fn forget_runtime(&self, id: Id20, gone: Gone) {
        let hx = hex(id);
        self.retry.lock().unwrap().forget(&hx);
        self.unloaded.lock().unwrap().remove(&hx);
        self.drop_prerolls(id);
        if gone == Gone::Data {
            if let Some(r) = self.runtime.lock().unwrap().get_mut(&id) {
                r.said_no_info = false;
                // the handle that ran is gone; the next one is loaded with this run's trackers
                r.ran = false;
            }
            return;
        }
        self.runtime.lock().unwrap().remove(&id);
        self.stopped.lock().unwrap().retain(|(h, _)| *h != hx);
        self.activity
            .lock()
            .unwrap()
            .retain(|(h, _), a| *h != id || a.in_use());
    }

    /// What this run knows of `id`, nothing if it is new.
    fn record(&self, id: Id20) -> Runtime {
        let runtime = self.runtime.lock().unwrap();
        runtime.get(&id).copied().unwrap_or_default()
    }

    /// The `Held:` line of `id` to write at `t` (ms on `app.clock`; `secs` is `now()`), if one is
    /// due, which is then marked as said. `span` and `flying` are librqbit's answers
    /// (`stuck::to_say`), asked with no lock held.
    fn held_to_say(
        &self,
        id: Id20,
        t: u64,
        secs: u64,
        span: impl Fn(usize) -> Option<crate::stuck::Span>,
        flying: impl Fn(u32) -> Option<(u64, usize)>,
    ) -> Option<crate::stuck::Held> {
        let said = self.record(id).held_said;
        let x = crate::stuck::to_say(said, t, || self.waits_of(id, secs), span, flying)?;
        let mut runtime = self.runtime.lock().unwrap();
        runtime.entry(id).or_default().held_said = Some(t);
        Some(x)
    }

    /// Where the players' reads of `id` wait at `t` (`now()`), each of them: two reads of one file
    /// may wait at two places, only one of them on a piece some peer has.
    fn waits_of(&self, id: Id20, t: u64) -> Vec<crate::stuck::Read> {
        let activity = self.activity.lock().unwrap();
        let mut reads = Vec::new();
        for ((_, file), a) in activity.iter().filter(|((x, _), _)| *x == id) {
            reads.extend(a.waits().values().map(|&(at, since)| crate::stuck::Read {
                file: *file,
                at,
                waited: t.saturating_sub(since),
            }));
        }
        reads
    }

    /// Kept file on disk, if it is still there: a file of its length (another is not it).
    pub fn kept_path(&self, f: &FileEntry) -> Option<PathBuf> {
        let p = join_inside(&self.dirs.keep, f.kept.as_ref()?)?;
        let m = std::fs::metadata(&p).ok()?;
        (m.is_file() && m.len() == f.length).then_some(p)
    }

    /// File `idx` of `hx`, kept and on disk, as the index says now (a play that waited for `ops`
    /// asks again: a keep move may have ended meanwhile).
    pub fn kept_path_of(&self, hx: &str, idx: usize) -> Option<PathBuf> {
        let f = self.entry(hx)?.files.get(idx)?.clone();
        self.kept_path(&f)
    }

    #[cfg(feature = "networks")]
    pub fn entries(&self) -> Vec<(String, TorrentEntry)> {
        let i = self.index.lock().unwrap();
        (i.torrents.iter().map(|(h, e)| (h.clone(), e.clone()))).collect()
    }

    #[cfg(feature = "networks")]
    pub fn has(&self, hex: &str) -> bool {
        self.index.lock().unwrap().torrents.contains_key(hex)
    }

    pub fn entry(&self, hex: &str) -> Option<TorrentEntry> {
        self.index.lock().unwrap().torrents.get(hex).cloned()
    }
}

fn fail_internal(e: impl ToString) -> Fail {
    Fail::Internal(e.to_string())
}

/// The info dict on disk: written when missing, or when the stored one is torn (a write cut off) or not this torrent's.
fn store_info(store: &Store, h: &str, info: &[u8], id: Id20) -> Result<(), Fail> {
    let ip = store.info_path(h);
    if std::fs::read(&ip).map_or(true, |old| info_usable(&old, id).is_none()) {
        std::fs::create_dir_all(ip.parent().unwrap()).map_err(fail_internal)?;
        let tmp = ip.with_extension("info.tmp");
        std::fs::write(&tmp, info).map_err(fail_internal)?;
        std::fs::rename(&tmp, &ip).map_err(fail_internal)?;
    }
    Ok(())
}

/// Record a torrent (verified info dict + trackers) in the index and load it. `told`: are these all its trackers (`Origin::all`)?
/// `again`: it was here, and its entry is lost, so nobody can tell who asked for its files.
async fn register(
    app: &App,
    info: Vec<u8>,
    trackers: Vec<String>,
    told: Option<bool>,
    again: bool,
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
    app.store.note_private(meta.hash, meta.private);
    store_info(&app.store, &h, &info, meta.hash)?;
    let less = app.store.is_less(&h);
    let own = {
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
                        watched: None,
                    })
                    .collect(),
                last_used: t,
                added: t,
                cached: false,
                seen: None,
                origin: (!again).then(Origin::default),
            });
        e.trackers = crate::trackers::merge(&e.trackers, &trackers);
        // where the index knows of such a tracker by itself, the mark says no more
        e.tell(if less && !e.own_tracker() {
            Some(false)
        } else {
            told
        });
        e.magnet = e.public_magnet(&h);
        e.last_used = t;
        e.own_tracker()
    };
    if own {
        app.store.less(&h);
        not_shared(app, &h);
    }
    app.store.mark_dirty();
    ensure_loaded(app, &h, false, peers).await?;
    Ok(h)
}

/// Is this the id of something from a network beside BitTorrent? By the index, or by the library's mirror when no torrent of that
/// id is known here. Asked in every build: a library may come from a Mote that has networks.
pub fn not_a_torrent(app: &App, h: &str) -> bool {
    #[cfg(feature = "networks")]
    if app.net.is_item(h) {
        return true;
    }
    let known = app.store.entry(h).is_some();
    !known && app.library.as_ref().is_some_and(|l| l.net_item(h))
}

/// The trackers for file details of a torrent that has none of its own: the usable ones of the public list, checked
/// first only while none of them is known usable.
async fn public_trackers(app: &App) -> Vec<String> {
    let public = crate::trackers::public_list();
    let seen = || app.store.seen.lock().unwrap();
    let wait = seen().must_wait_for_public(&[], false, &public);
    if wait {
        ask_trackers(app, &public).await;
    }
    let given = seen().session(&[], false, &crate::trackers::public_list());
    given.0
}

/// On the list of what waits for file details, until the guard is dropped.
fn resolving<'a>(store: &'a Store, h: &str, name: String, background: bool) -> ResolvingGuard<'a> {
    let id = store.next_resolve.fetch_add(1, Ordering::Relaxed);
    store.resolving.lock().unwrap().push(Resolving {
        id,
        hash: h.to_string(),
        name,
        since: now(),
        background,
    });
    ResolvingGuard { store, id }
}

/// POST /t: magnet, http(s) .torrent URL, or .torrent bytes. Metadata from peers is fetched
/// without creating any file; names are checked before librqbit ever sees an output folder.
pub async fn add(app: &Arc<App>, body: &[u8], background: bool) -> Result<Value, Fail> {
    let text = std::str::from_utf8(body).ok().map(str::trim);
    // Made before anything is checked: a stop all from here on is noticed, however far this got.
    let stop = app.stop_resolves.notified();
    tokio::pin!(stop);
    let mut resolved = false;
    // (info dict, trackers to store, whether these are all of them, peers, the info dict parsed when an arm needed it)
    let (info, trackers, told, peers, parsed) = match text {
        Some(t) if t.starts_with("magnet:") => {
            let m = librqbit::Magnet::parse(t).map_err(|e| Fail::BadRequest(format!("{e:#}")))?;
            let id = m
                .as_id20()
                .ok_or_else(|| Fail::BadRequest("magnet has no v1 info-hash".into()))?;
            let h = hex(id);
            #[cfg(feature = "networks")]
            if let Some(answer) = crate::net::api::instead(app, &h) {
                return answer;
            }
            #[cfg(not(feature = "networks"))]
            if not_a_torrent(app, &h) {
                return Err(Fail::Conflict("net-item".into()));
            }
            // Checked before librqbit sees any of them: it announces to a magnet's trackers
            // while it fetches metadata.
            let checked = checked_trackers(app, &h, &m.trackers).await;
            let told = all_stored(checked.over, magnet_told(t));
            let trackers = checked.keep;
            // A stored info dict that is torn is fetched from peers again (`register` rewrites it).
            let stored = app
                .store
                .entry(&h)
                .and_then(|_| std::fs::read(app.store.info_path(&h)).ok())
                .filter(|info| info_usable(info, id).is_some());
            if let Some(info) = stored {
                (info, trackers, told, vec![], None)
            } else {
                // A background resolve (the page's peek queue) waits while a stream plays or
                // everything is stopped; one the user asked for never does.
                if background {
                    if let Some(why) = blocked(app) {
                        return Err(Fail::Busy(why.into()));
                    }
                }
                // the engine would only wait for its way out
                if app.gate.closed() {
                    return Err(stopped(background));
                }
                let name = m.name.clone().unwrap_or_default();
                // A magnet with no trackers at all (a plugin's): the metadata is asked of the public
                // list too, waiting for it only while none of it is known usable. One with
                // trackers of its own (even all refused or silent) may be a private torrent (its
                // info dict is not here yet), so it gets none.
                let mut given = checked.usable.clone();
                if trackers.is_empty() {
                    given = public_trackers(app).await;
                }
                let safe = build_magnet(&h, &name, &given);
                let _guard = resolving(&app.store, &h, name, background);
                let mut level = app.level.subscribe();
                let stream_starts = async {
                    if background {
                        let _ = level.wait_for(|l| l.stream_first).await;
                    } else {
                        std::future::pending::<()>().await;
                    }
                };
                let lr = tokio::select! {
                    r = list_magnet(app, safe) => r?,
                    _ = stream_starts => return Err(Fail::Busy("a stream is playing".into())),
                    _ = &mut stop => return Err(stopped(background)),
                };
                resolved = true;
                let (info, ..) = split_torrent(&lr.torrent_bytes).map_err(Fail::Upstream)?;
                (info, trackers, told, lr.seen_peers, None)
            }
        }
        Some(t) if t.starts_with("http://") || t.starts_with("https://") => {
            // Downloaded under the same rules as POST /fetch (public addresses only), not by
            // librqbit's own client, then handled like uploaded bytes.
            let bytes = download_torrent(t, &app.gate).await?;
            let (info, tr, lost) = split_torrent(&bytes).map_err(Fail::BadRequest)?;
            let m = parse_info(&info);
            let h = m.as_ref().map(|m| hex(m.hash)).unwrap_or_default();
            let checked = checked_trackers(app, &h, &tr).await;
            let told = all_stored(checked.over + lost, Some(true));
            (info, checked.keep, told, vec![], Some(m))
        }
        _ => {
            let (info, tr, lost) = split_torrent(body).map_err(Fail::BadRequest)?;
            let m = parse_info(&info);
            let h = m.as_ref().map(|m| hex(m.hash)).unwrap_or_default();
            let checked = checked_trackers(app, &h, &tr).await;
            let told = all_stored(checked.over + lost, Some(true));
            (info, checked.keep, told, vec![], Some(m))
        }
    };
    // A load that would otherwise get nothing waits for the public list
    // (`Seen::must_wait_for_public`: not private, none of its own usable, the ones already stored
    // included, and none of the public list known usable yet): checked now, before `ops`, so the
    // load below can give it at once (it resolves nothing itself). Any other public name the load
    // leaves goes to the background. An info dict that does not parse counts as private
    // (`register` refuses it anyway).
    let meta = parsed.unwrap_or_else(|| parse_info(&info)).ok();
    let stored = meta
        .as_ref()
        .and_then(|m| app.store.entry(&hex(m.hash)))
        .map(|e| e.trackers)
        .unwrap_or_default();
    let private = meta.as_ref().is_none_or(|m| m.private);
    let ask = add_asks_public(&app.store.seen.lock().unwrap(), &stored, &trackers, private);
    if ask {
        ask_trackers(app, &crate::trackers::public_list()).await;
    }
    // Up to here (the resolve, the tracker checks, the wait for `ops`) a client that leaves ends
    // this request, and nothing is registered.
    // One taken out whose files are still being synced is loaded again only after that.
    let blocked = |id| app.store.saves.begun(id) && !in_session(app, id);
    let id = meta.as_ref().map(|m| m.hash);
    let g = ops_clear(&app.store, SAVE_WAIT, || id.is_some_and(blocked)).await;
    // Stop all sets `quiet`, then sweeps the loaded torrents under this lock: a resolve that ended
    // just before must not register behind it.
    if resolved {
        may_register(background, app.stopped(), stop.as_mut().enable())?;
    }
    let a = app.clone();
    to_end(g, async move {
        let h = register(&a, info, trackers, told, false, peers).await?;
        asked::taken_over(&a, &h, None);
        let e = a
            .store
            .entry(&h)
            .ok_or_else(|| fail_internal("lost entry"))?;
        Ok(added_json(&h, &e))
    })
    .await
}

/// Does an add check the public list before its load? As a request waiting on a load decides
/// (`Seen::must_wait_for_public`): not for a private torrent, nor when a tracker of its own is
/// usable, the ones stored before this add (`stored`) included, nor when a public one is already
/// known usable.
fn add_asks_public(
    seen: &crate::trackers::Seen,
    stored: &[String],
    given: &[String],
    private: bool,
) -> bool {
    seen.must_wait_for_public(
        &crate::trackers::merge(stored, given),
        private,
        &crate::trackers::public_list(),
    )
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
    // more of them says nothing of the rest
    let less = all_stored(checked.over, magnet_told(text)) == Some(false);
    with_ops(app, move |a| async move {
        let app = &*a;
        let e = {
            let mut idx = app.store.index.lock().unwrap();
            let e = idx
                .torrents
                .get_mut(&h)
                .ok_or_else(|| Fail::NotFound("unknown torrent".into()))?;
            e.trackers = crate::trackers::merge(&e.trackers, &checked.keep);
            if less {
                e.tell(Some(false));
            }
            e.magnet = e.public_magnet(&h);
            e.clone()
        };
        if e.own_tracker() {
            app.store.less(&h);
            not_shared(app, &h);
        }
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

/// A .torrent from an http(s) URL, through the `/fetch` guard: at most 8 MiB, 30 s.
async fn download_torrent(url: &str, gate: &crate::egress::Gate) -> Result<Vec<u8>, Fail> {
    use crate::{fetch::FetchErr, netguard};
    let body = serde_json::json!({ "url": url, "maxBytes": netguard::HARD_MAX_BYTES,
                                   "timeoutMs": netguard::HARD_TIMEOUT_MS });
    let req = netguard::parse_request(body.to_string().as_bytes())
        .map_err(|(_, m)| Fail::BadRequest(m))?;
    match crate::fetch::run(req, netguard::Scope::Public, gate).await {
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

#[cfg(test)]
#[tokio::test]
async fn closed_torrent_by_address_opens_nothing() {
    let gate = crate::egress::Gate::direct(&Default::default());
    gate.stop(true);
    // a name of the documentation: refused before it is asked for
    let got = download_torrent("http://a.example/x.torrent", &gate).await;
    assert!(matches!(got, Err(Fail::Upstream(m)) if m == crate::fetch::STOPPED));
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

/// The file details of a magnet link's torrent, from its peers.
async fn list_magnet(app: &App, magnet: String) -> Result<librqbit::ListOnlyResponse, Fail> {
    list_only(app, AddTorrent::Url(magnet.into())).await
}

fn in_session(app: &App, id: Id20) -> bool {
    app.session.get(TorrentIdOrHash::Hash(id)).is_some()
}

/// Would starting this torrent (a play of its file `own`, a resume, a lease) wait for the disk under
/// `ops`: its save is under way, and it must be loaded (again) first? One that only goes on from its
/// pause never does. Its save then goes before the queued ones.
pub fn start_blocked(app: &App, id: Id20, own: Option<usize>) -> bool {
    match app.session.get(TorrentIdOrHash::Hash(id)) {
        None => app.store.saves.begun(id),
        Some(h) => {
            app.store.saves.busy(id)
                && (run_of(&h) == Run::Errored || refused_reload_due(app, &h, own))
                && app.store.saves.hurry(id)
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
    if app.store.exiting() {
        return;
    }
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
    let mut f = facts(app, id, &file_bytes(&app.session, &h), &e, alive);
    for (i, x) in f.iter_mut().enumerate() {
        let n = downloads::next_hold(x);
        if n != x.hold {
            app.store.set_hold(&hx, i, n);
            x.hold = n;
        }
    }
    let mut v: Vec<FileView> = f.iter().map(view_of).collect();
    for i in picked_prerolls(app, id) {
        if let Some(x) = v.get_mut(i) {
            x.next = true;
        }
    }
    let level = *app.level.borrow();
    if level.asked_waits() {
        // what other Motes asked for waits while something is watched, not only while that starves, and while a
        // download of the owner's own gets something
        v = crate::cache::unasked(&v, &asked::warm_files(app, &id));
    }
    let touched = now().saturating_sub(e.last_used) < READ_GRACE_SECS;
    let any_hold = f.iter().any(|x| x.hold != Hold::None);
    // A peek keeps the torrent connected only while background work may run.
    let probing = downloads::peek_waiting(&f) && blocked(app).is_none();
    let p = plan(&v, alive, touched && !any_hold, probing, level.starved);
    if errored {
        // librqbit stopped it (a write that failed, a disk that was full): started again only while
        // something wants it to run, and no sooner than its backoff allows (`ErrorRetry`). A
        // pre-roll is no such reason (`Plan::run` leaves it out).
        app.store.drop_prerolls(id);
        if p.run && !start_blocked(app, id, None) {
            restart_errored(app, &h, asked).await;
        }
        return;
    }
    let p = with_preroll(app, &h, run, p);
    if p.run && run == Run::Paused && start_blocked(app, id, None) {
        // the tick after its save goes on (a play waited for it already, `with_ops_clear`)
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
            elogln!(
                "cache: selecting files of {hx}: {}",
                crate::log::no_paths(&format!("{e:#}"))
            );
        }
    }
    if p.run && run == Run::Paused {
        if let Err(e) = app.session.unpause(&h).await {
            elogln!(
                "cache: resuming {hx}: {}",
                crate::log::no_paths(&format!("{e:#}"))
            );
        }
    } else if !p.run && run == Run::Live {
        pause(app, &h).await;
    }
    hold_prerolls(app, &h, if p.run { &p.preroll } else { &[] }).await;
    let moves = app.store.persistent && !p.move_to_keep.is_empty();
    if moves && !app.store.any_readers(id) && !move_waits(app, &hx) {
        if let Err(e) = move_to_keep(app, &hx, &p.move_to_keep).await {
            elogln!("cache: keeping files of {hx}: {}", e.logged());
        }
    }
}

/// The cache is over its limit, nothing else can go, and the disk is short of room: that comes before whoever fetches something from
/// here. What was sent goes at the next tick.
#[cfg(feature = "networks")]
fn end_sending(app: &App, rows: &[Row], evict: &[crate::cache::Go]) {
    let sent = |r: &&Row| app.net.sends.going(&r.hx);
    let goes = |r: &&Row| evict.iter().any(|g| g.hash == r.hx);
    let stays: u64 = rows.iter().filter(|r| !goes(r)).map(|r| r.bytes).sum();
    let Some(s) = app.space.as_ref().filter(|_| stays > app.store.limit()) else {
        return;
    };
    let sent: Vec<&Row> = rows.iter().filter(sent).collect();
    if sent.is_empty() {
        return;
    }
    let now = std::time::Instant::now();
    s.refresh(now);
    let free = s.cache_free(None, now).flatten();
    if free.is_some_and(|f| f < crate::cache::DISK_MARGIN) {
        for r in sent {
            app.net.sends.give_up(&r.hx, app.net.ms());
        }
    }
}

/// Is a file of this torrent on its way to somebody on a network? Then its bytes stay where they are for now.
#[cfg(feature = "networks")]
pub(super) fn sending(app: &App, hx: &str) -> bool {
    app.net.sends.going(hx)
}
#[cfg(not(feature = "networks"))]
pub(super) fn sending(_: &App, _: &str) -> bool {
    false
}

/// The same for a move to the keep directory, which waits only so long.
#[cfg(feature = "networks")]
fn move_waits(app: &App, hx: &str) -> bool {
    app.net.sends.move_waits(hx, app.net.ms())
}
#[cfg(not(feature = "networks"))]
fn move_waits(_: &App, _: &str) -> bool {
    false
}

/// Files of it are moved or deleted: until this is dropped nobody on a network gets them, and what goes out is cut first.
#[cfg(feature = "networks")]
pub(super) fn not_sent<'a>(app: &'a App, hx: &str) -> crate::net::send::Shut<'a> {
    app.net.shut(hx)
}
#[cfg(not(feature = "networks"))]
pub(super) struct Nobody;
#[cfg(not(feature = "networks"))]
pub(super) fn not_sent(_: &App, _: &str) -> Nobody {
    Nobody
}

/// It is known now that a file may not be shared, before whoever said so is answered.
#[cfg(feature = "networks")]
fn not_shared(app: &App, hx: &str) {
    app.net.share.changed();
    if app.net.sends.wanted(hx) {
        let look = || app.net.recheck(Some(hx));
        crate::net::on_disk(look);
    }
}
#[cfg(not(feature = "networks"))]
fn not_shared(_: &App, _: &str) {}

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
    let id = Id20::from_str(&hx).map_err(fail_internal)?;
    let h2 = hx.clone();
    let blocked = move |app: &App| {
        app.store.saves.begun(id)
            && match mode {
                Mode::Keep => !in_session(app, id),
                Mode::Warm if !in_session(app, id) => true,
                // a kept file goes back to the cache (`move_from_keep`)
                _ => app.store.entry(&h2).is_some_and(|e| {
                    let of = |i: usize| files.is_none_or(|f| f == i);
                    e.files
                        .iter()
                        .enumerate()
                        .any(|(i, f)| of(i) && f.kept.is_some())
                }),
            }
    };
    with_ops_saved(app, blocked, move |a| async move {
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
        if mode != Mode::Stream {
            app.store.unwatch(hx, &idxs); // wanted again
        }
        // the owner's word on these files
        match mode {
            Mode::Stream => asked::stopped(app, hx, &idxs),
            _ => asked::taken_over(app, hx, Some(&idxs)),
        }
        if mode == Mode::Keep {
            asked::his(app, hx, &idxs);
        }
        app.store.mark_dirty();
        if mode != Mode::Keep {
            app.store.cancel_copies(hx, Some(&idxs));
        }
        let id = Id20::from_str(hx).map_err(fail_internal)?;
        if mode != Mode::Stream {
            ensure_loaded(app, hx, true, vec![]).await?;
        }
        apply(app, id).await;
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
    let _shut = not_sent(app, hx);
    app.store.cancel_copies(hx, None);
    drop_from_session(app, id).await;
    // librqbit removes these only for a torrent it has loaded; after a session list was set aside
    // one the index has not added again still has them.
    remove_resume_files(&app.store.dirs.engine, &hex(id));
    app.store.forget_runtime(id, Gone::Data);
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
    let all: Vec<usize> = (0..n).collect();
    app.store.unwatch(hx, &all);
    app.store.clear_holds(hx, &all);
    app.store.mark_dirty();
    asked::cleared(app, id);
    Ok(())
}

pub async fn drop_cache(app: &Arc<App>, hx: &str) -> Result<(), Fail> {
    let hx = hx.to_string();
    let id = Id20::from_str(&hx).map_err(fail_internal)?;
    let blocked = move |app: &App| app.store.saves.begun(id);
    with_ops_saved(app, blocked, move |a| async move {
        let (app, hx) = (&*a, hx.as_str());
        if app.store.entry(hx).is_none() {
            return Err(Fail::NotFound("unknown torrent".into()));
        }
        drop_cache_locked(app, hx).await?;
        Ok(())
    })
    .await
}

/// Forget a torrent entirely: cached data, metadata and index entry. Kept files need an
/// explicit choice.
pub async fn forget(app: &Arc<App>, hx: &str, kept: Option<KeptAction>) -> Result<(), Fail> {
    let hx = hx.to_string();
    let id = Id20::from_str(&hx).map_err(fail_internal)?;
    let blocked = move |app: &App| app.store.saves.begun(id);
    with_ops_saved(app, blocked, move |a| async move {
        let (app, hx) = (&*a, hx.as_str());
        let Some(e) = app.store.entry(hx) else {
            // Not in the index (e.g. never registered): still drop it from the session.
            let id = Id20::from_str(hx).map_err(fail_internal)?;
            return match app.session.get(TorrentIdOrHash::Hash(id)) {
                Some(_) => {
                    drop_from_session(app, id).await;
                    app.store.forget_runtime(id, Gone::Torrent);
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
        let _shut = not_sent(app, hx);
        if kept == Some(KeptAction::Delete) {
            for f in &e.files {
                delete_kept_file(app, f);
            }
        }
        forget_entry(app, hx)
    })
    .await
}

/// The torrent's place in the index and its info dict go, once its data did.
fn forget_entry(app: &App, hx: &str) -> Result<(), Fail> {
    app.store.index.lock().unwrap().torrents.remove(hx);
    let _ = std::fs::remove_file(app.store.info_path(hx));
    let _ = std::fs::remove_file(app.store.less_path(hx));
    let id = Id20::from_str(hx).map_err(fail_internal)?;
    app.store.forget_runtime(id, Gone::Torrent);
    app.store.mark_dirty();
    Ok(())
}

/// Bytes of verified data per file of a loaded torrent (empty when not loaded/checking).
fn progress(app: &App, id: Id20) -> (Vec<u64>, &'static str) {
    progress_of(app, app.session.get(TorrentIdOrHash::Hash(id)).as_ref())
}

fn progress_of(app: &App, h: Option<&Handle>) -> (Vec<u64>, &'static str) {
    match h {
        Some(h) => (file_bytes(&app.session, h), run_of(h).name()),
        None => (vec![], "unloaded"),
    }
}

fn torrent_json(app: &App, hx: &str) -> Option<Value> {
    let e = app.store.entry(hx)?;
    let id = Id20::from_str(hx).ok()?;
    let h = app.session.get(TorrentIdOrHash::Hash(id));
    Some(torrent_json_of(
        app,
        hx,
        &e,
        h.as_ref(),
        progress_of(app, h.as_ref()),
    ))
}

/// `torrent_json` of the entry `e`, its handle `h` and its `progress_of`, read by the caller.
fn torrent_json_of(
    app: &App,
    hx: &str,
    e: &TorrentEntry,
    h: Option<&Handle>,
    (fp, state): (Vec<u64>, &'static str),
) -> Value {
    // What the loaded handle announces to; nothing when it is not loaded. `fallback`: public-list
    // trackers only; `publicTrackers`: any (0.8.0).
    let fallback =
        h.is_some_and(|h| crate::trackers::fallback_in_use(&handle_trackers(h), &e.trackers));
    let public_trackers =
        h.is_some_and(|h| crate::trackers::public_in_use(&handle_trackers(h), &e.trackers));
    let (warmed, asked) = asked::asked_view(app, hx).unzip();
    let warmed: Vec<u32> = warmed.unwrap_or_default();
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
                "copying": app.store.copying(hx, Some(i)),
                // warm for another Mote only: the cache may clear it before it is whole
                "asked": warmed.contains(&(i as u32)),
            })
        })
        .collect();
    json!({
        "infoHash": hx,
        "name": e.name,
        "magnet": e.public_magnet(hx),
        "original": e.original_magnet(hx),
        "fallback": fallback,
        "publicTrackers": public_trackers,
        "fromMotes": Id20::from_str(hx).map_or(Value::Null, |id| {
            // unknown before its info dict is here
            let private = || {
                app.store.has_info(hx)
                    && app.store.private_from(h.map(|h| handle_private(h)), id)
            };
            let used = || {
                let all = h?.live()?.stats_snapshot().accepted_bytes;
                Some((crate::peers::lender_bytes(h?).map(|b| b.1), all))
            };
            app.pull.torrent_json(&id.0, private, used)
        }),
        "lastUsed": e.last_used,
        "added": e.added,
        "cached": e.cached,
        "state": state,
        // the devices that something here was fetched for; null: nothing
        "asked": asked,
        "files": files,
    })
}

/// Bytes of verified data in the cache directory per loaded torrent (kept files excluded:
/// they are no longer part of the loaded torrent's data).
/// Bytes of torrent data in the cache now, as eviction counts them.
pub(super) fn cache_used(app: &App) -> u64 {
    let hashes: Vec<String> = app
        .store
        .index
        .lock()
        .unwrap()
        .torrents
        .keys()
        .cloned()
        .collect();
    hashes
        .iter()
        .filter_map(|hx| Some((Id20::from_str(hx).ok()?, app.store.entry(hx)?)))
        .map(|(id, e)| cached_bytes(app, id, &e))
        .sum()
}

fn cached_bytes(app: &App, id: Id20, e: &TorrentEntry) -> u64 {
    cached_of(&progress(app, id).0, e)
}

/// Bytes the cache holds of the entry `e`, from its files' verified bytes `fp` (`progress_of`):
/// a kept file's none.
fn cached_of(fp: &[u64], e: &TorrentEntry) -> u64 {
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
        // one read of its bitfield for both
        let (Ok(id), Some(e)) = (Id20::from_str(&hx), app.store.entry(&hx)) else {
            continue;
        };
        let h = app.session.get(TorrentIdOrHash::Hash(id));
        let p = progress_of(app, h.as_ref());
        used += cached_of(&p.0, &e);
        torrents.push(torrent_json_of(app, &hx, &e, h.as_ref(), p));
    }
    #[cfg(feature = "networks")]
    {
        let (items, bytes) = app.net.state();
        torrents.extend(items);
        used += bytes;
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
        "gate": app.gate.short(),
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
            "asks": true,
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
    let mut peers = crate::peers::PeersLog::default();
    loop {
        t.tick().await;
        tick(&app).await;
        // Outside `ops`: counters only. Timed by the monotonic clock: a wall clock set back would
        // hold a line owed in 15 s for as long.
        let p = crate::peers::sample(
            &app.session,
            app.incoming_reached
                .load(std::sync::atomic::Ordering::Relaxed),
        );
        if p.incoming_seen > 0 {
            app.incoming_reached
                .store(true, std::sync::atomic::Ordering::Relaxed);
        }
        let secs = app.clock.elapsed().as_secs();
        if let Some(l) = crate::peers::peers_line(&mut peers, &p, secs) {
            crate::log::line(crate::log::Level::Info, &l);
        }
        if let Some(l) = &app.library {
            l.save();
        }
    }
}

pub async fn tick(app: &App) {
    let _g = app.store.ops.lock().await;
    if app.store.exiting() {
        return;
    }
    app.viewers.lock().unwrap().sweep(now());
    app.store
        .sweep_ending(|id, i| watched::open_now(app, id, i));
    {
        let f = all_facts(app);
        let his = asked::his_downloads(app);
        let mut p = app.pressure.lock().unwrap();
        p.his(app.clock.elapsed().as_secs(), &his);
        let l = p.tick(
            now(),
            downloads::stream_incomplete(&f),
            downloads::reader_waiting(&f),
        );
        drop(p);
        app.level
            .send_if_modified(|cur| std::mem::replace(cur, l) != l);
    }
    let ids: Vec<Id20> = app
        .session
        .with_torrents(|it| it.map(|(_, h)| h.info_hash()).collect());
    if !app.store.persistent && !page_alive(app) {
        // --no-cache keeps the old dead-man switch: no page for 90 s, drop everything.
        for id in ids {
            // one whose data is still being synced goes at the tick after that
            if app.store.saves.begun(id) {
                continue;
            }
            let _shut = not_sent(app, &hex(id));
            drop_from_session(app, id).await;
            app.store.index.lock().unwrap().torrents.remove(&hex(id));
            app.store.forget_runtime(id, Gone::Torrent);
        }
        app.store.activity.lock().unwrap().clear();
        #[cfg(feature = "networks")]
        app.net.forget_all();
        return;
    }
    app.pull
        .let_go_unloaded(|h| ids.iter().any(|id| id.0 == *h));
    *app.store.tick_pick.lock().unwrap() = Some(preroll::pick_now(app));
    for &id in &ids {
        apply(app, id).await;
    }
    *app.store.tick_pick.lock().unwrap() = None;
    app.store.sweep_prerolls(&app.session);
    note_held(app, &ids);
    recount(app, &ids).await;
    observe_health(app, &ids);
    load_unloaded(app).await;
    settle_copies(app).await;
    if app.store.persistent {
        crate::api::limit_from_disk(app);
        let rows = cache_rows(app);
        let evict = pick_evictions(&items_of(&rows), app.store.limit());
        #[cfg(feature = "networks")]
        end_sending(app, &rows, &evict);
        for go in evict {
            let hx = go.hash;
            if go.asked_only {
                logln!("Cache over its limit: clearing what other Motes asked for in {hx}");
                asked::clear_part(app, &hx).await;
                continue;
            }
            #[cfg(feature = "networks")]
            if app.net.is_item(&hx) {
                if app
                    .net
                    .evict(&hx, &|h, i| crate::net::api::watched(app, h, i))
                {
                    logln!("Cache over its limit: evicting {hx}");
                }
                continue;
            }
            logln!("Cache over its limit: evicting {hx}");
            if let Err(e) = drop_cache_locked(app, &hx).await {
                elogln!("cache: evicting {hx}: {}", e.logged());
            }
        }
    }
    app.store.save_soon();
    refresh_downloads(app);
}

/// One loaded torrent, as the cache's order sees it.
pub(super) struct Row {
    pub id: Id20,
    pub hx: String,
    pub bytes: u64,
    pub last_used: u64,
    pub pinned: bool,
    pub saving: bool,
    pub asked: crate::cache::Asked,
    /// `watched::watched_now`, where the caller asked it.
    pub watched: bool,
}

/// Every loaded torrent, and every item of a network. What a request made warm pins nothing (`cache::unasked`).
pub(super) fn cache_rows(app: &App) -> Vec<Row> {
    let alive = page_alive(app);
    let asked = asked::now_asked(app);
    let all: Vec<Handle> = app
        .session
        .with_torrents(|it| it.map(|(_, h)| h.clone()).collect());
    let row = |h: Handle| {
        let id = h.info_hash();
        let hx = hex(id);
        let e = app.store.entry(&hx)?;
        let files = views(app, &h, &e, alive);
        let files = match asked.contains_key(&id) {
            true => crate::cache::unasked(&files, &asked::warm_files(app, &id)),
            false => files,
        };
        let pin = crate::cache::evict_pinned(
            !run_of(&h).settled(),
            pinned(&files),
            app.store.any_readers(id),
            app.store.holds_preroll(id),
            app.store.copying(&hx, None),
        ) || sending(app, &hx);
        Some(Row {
            id,
            bytes: cached_bytes(app, id, &e),
            last_used: e.last_used,
            pinned: pin,
            saving: app.store.saves.begun(id),
            asked: asked.get(&id).copied().unwrap_or(crate::cache::Asked::No),
            watched: false,
            hx,
        })
    };
    #[allow(unused_mut)]
    let mut rows: Vec<Row> = all.into_iter().filter_map(row).collect();
    // The owner's, all of them: no request is for one, and the bridge keeps no mark of what was watched of it. So it counts,
    // and never goes for what another Mote asked for.
    #[cfg(feature = "networks")]
    {
        let sizes = app.net.sizes(&|h, i| crate::net::api::watched(app, h, i));
        rows.extend(
            sizes
                .into_iter()
                .filter_map(|(hx, bytes, last_used, pinned)| {
                    Some(Row {
                        id: Id20::from_str(&hx).ok()?,
                        bytes,
                        last_used,
                        pinned,
                        saving: false,
                        asked: crate::cache::Asked::No,
                        watched: false,
                        hx,
                    })
                }),
        );
    }
    rows
}

pub(super) fn items_of(rows: &[Row]) -> Vec<CacheItem<'_>> {
    let item = |r| {
        let r: &Row = r;
        CacheItem {
            hash: &r.hx,
            bytes: r.bytes,
            last_used: r.last_used,
            pinned: r.pinned,
            saving: r.saving,
            asked: r.asked,
            watched: r.watched,
        }
    };
    rows.iter().map(item).collect()
}

/// Stream health's own observations (`health::Observed::fold`), from the tick: each live
/// torrent's bytes fetched and live peers, and the bridge's highest rate, the sum of theirs
/// (`Index.line`, written with the next save that happens anyway). Numbers only.
fn observe_health(app: &App, ids: &[Id20]) {
    let t = u64::try_from(app.clock.elapsed().as_millis()).unwrap_or(u64::MAX);
    let unix = now();
    let mut line: Option<u64> = None;
    for &id in ids {
        let Some(h) = app.session.get(TorrentIdOrHash::Hash(id)) else {
            continue;
        };
        if run_of(&h) != Run::Live {
            continue;
        }
        // what other Motes brought is never the swarm's (librqbit counts them in no number of peers)
        let lent = (app.pull.had_lender(&id.0))
            .then(|| crate::peers::lender_bytes(&h))
            .flatten()
            .map(|b| b.0);
        let fetched = app.store.fetched(&h);
        let peers = h.live().map_or(0, |l| l.stats_snapshot().peer_stats.live);
        let mut rt = app.store.runtime.lock().unwrap();
        let r = rt.entry(id).or_default();
        let bytes = r.motes.swarm(fetched, lent);
        if let Some(r) = r.obs.fold(t, bytes, peers, unix) {
            line = Some(line.unwrap_or(0) + r);
        }
    }
    if let Some(r) = line {
        let mut idx = app.store.index.lock().unwrap();
        if idx.line.is_none_or(|l| r > l.peak) {
            idx.line = Some(crate::health::Line { peak: r, at: unix });
        }
    }
}

/// Says which piece holds a player's read up: one `Held:` line a torrent a minute at most, while a
/// read has waited `stuck::HOLD_SECS` on a piece some peer is fetching. Only said: helping with the
/// piece is the patched librqbit's own work (`Cargo.toml`, `[patch.crates-io]`). Run by `tick`.
fn note_held(app: &App, ids: &[Id20]) {
    let t = u64::try_from(app.clock.elapsed().as_millis()).unwrap_or(u64::MAX);
    let secs = now();
    for &id in ids {
        let Some(h) = app.session.get(TorrentIdOrHash::Hash(id)) else {
            continue;
        };
        let say = app
            .store
            .held_to_say(id, t, secs, |f| span_of(&h, f), |p| in_flight(&h, p));
        if let Some(x) = say {
            logln!("{}", crate::stuck::line(&x));
        }
    }
}

/// Where a file lies in its torrent. None before the info dict is here.
fn span_of(h: &ManagedTorrent, file: usize) -> Option<crate::stuck::Span> {
    h.with_metadata(|m| {
        let fi = m.file_infos.get(file)?;
        Some(crate::stuck::Span {
            piece_len: u64::from(m.lengths().default_piece_length()),
            offset: fi.offset_in_torrent,
            len: fi.len,
        })
    })
    .ok()
    .flatten()
}

/// How long a piece has been in flight (s), whoever had it since, and how many other peers are asked
/// for chunks it still misses. The one place that
/// reads what librqbit says about a piece's peers, their addresses among it: only these two numbers
/// leave it. None when no peer has the piece: it is here, being hashed or not asked for yet, or the
/// torrent is not live.
fn in_flight(h: &ManagedTorrent, piece: u32) -> Option<(u64, usize)> {
    let i = h.inflight_holder(piece)?;
    Some((i.in_flight.as_secs(), i.helping))
}

/// librqbit's own per-file counter (`TorrentStats::file_progress`): the one place the bridge reads
/// it, and only to see whether it ran ahead of the bitfield (`recount`). It can count a piece
/// twice, so nothing else may take it for a file's bytes (`file_bytes` does that).
fn file_counter(h: &ManagedTorrent) -> Vec<u64> {
    h.stats().file_progress
}

/// A live torrent nobody reads whose librqbit counter ran ahead of its bitfield for a file it
/// fetches (`cache::counter_reload_due`): librqbit hands out none of that file's missing pieces
/// again, and only a load counts its files afresh, so it is loaded again with its pieces kept, at
/// most once in `COUNTER_RELOAD_MS`. A guard: the patched librqbit closed the one way a piece was
/// read to complete twice. Run by `tick` under `ops`.
async fn recount(app: &App, ids: &[Id20]) {
    use crate::cache::{counter_reload_due, Counted};
    let t = u64::try_from(app.clock.elapsed().as_millis()).unwrap_or(u64::MAX);
    for &id in ids {
        let Some(h) = app.session.get(TorrentIdOrHash::Hash(id)) else {
            continue;
        };
        if run_of(&h) != Run::Live {
            continue;
        }
        let (counter, have) = (file_counter(&h), file_bytes(&app.session, &h));
        let Ok(lens) =
            h.with_metadata(|m| m.file_infos.iter().map(|fi| fi.len).collect::<Vec<_>>())
        else {
            continue;
        };
        let only = h.only_files();
        let e = app.store.entry(&hex(id));
        let held = |f: usize| e.as_ref().and_then(|e| e.files.get(f)).map(|x| x.held);
        let files: Vec<Counted> = lens
            .iter()
            .enumerate()
            .filter_map(|(f, &len)| {
                Some(Counted {
                    counter: *counter.get(f)?,
                    have: *have.get(f)?,
                    len,
                    selected: crate::stuck::selected(only.as_deref(), held(f), f),
                })
            })
            .collect();
        let last = app
            .store
            .runtime
            .lock()
            .unwrap()
            .get(&id)
            .and_then(|r| r.recounted);
        if !counter_reload_due(&files, app.store.any_readers(id), last, t)
            || app.store.saves.busy(id)
            || !app.store.info_ok(id)
        {
            continue;
        }
        app.store
            .runtime
            .lock()
            .unwrap()
            .entry(id)
            .or_default()
            .recounted = Some(t);
        let ahead: Vec<&Counted> = files
            .iter()
            .filter(|f| f.selected && crate::cache::counter_ran_ahead(f.counter, f.have, f.len))
            .collect();
        let (c, v, l) = ahead.iter().fold((0, 0, 0), |(c, v, l), f| {
            (c + f.counter, v + f.have, l + f.len)
        });
        logln!(
            "Counter: {} file(s) counted {c} bytes of {l} with {v} verified; loading the torrent again",
            ahead.len()
        );
        drop(h);
        let out = take_out(&app.session, &app.store, id, Resume::Keep).await;
        if let Err(err) = out.load(app).await {
            elogln!("cache: loading again after the counter: {}", err.logged());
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
            let r = reload_of(app, &h, &e.trackers);
            let act = crate::trackers::action(r, run_of(&h), false, crate::trackers::At::Start);
            if act == crate::trackers::Act::Reload {
                logln!("Trackers: {hx} runs with a tracker refused in this run; loading it again");
                let out = take_out(&app.session, &app.store, id, Resume::Keep).await;
                taken.insert(hx, out);
            }
            continue;
        }
        // In librqbit's session but not in the index (index lost or set aside): rebuild
        // the entry from the verified metadata instead of losing track of the data.
        let info = h.metadata.load().as_ref().map(|m| m.info_bytes.to_vec());
        let trackers = checked_trackers(
            app,
            &hx,
            &own_trackers(handle_trackers(&h), handle_private(&h)),
        )
        .await
        .keep;
        match info {
            Some(info) => {
                if let Err(e) = register(app, info, trackers, None, true, vec![]).await {
                    elogln!("cache: recovering {hx}: {}", e.logged());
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
        if e.own_tracker() {
            app.store.less(&hx);
        }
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
                    t.files[i].watched = None;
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
                elogln!("cache: reloading {hx}: {}", err.logged());
            }
        }
    }
    finish_unloaded(taken, &app.store.dirs.engine, &app.store.unloaded).await;
    app.store.save_soon();
    checked
}

/// What lending reads of a torrent (`relay_host.rs`), from memory only: its index entry and, when
/// librqbit holds it, librqbit's own bitfield. No `ops`, no file read: nothing is loaded, started,
/// selected or touched.
///
/// `1`: the pair it is lent to. What another Mote asked for is lent to that one only (`Wants::hidden_from`).
pub struct Lending(pub Arc<App>, pub Option<String>);

/// What lending needs of torrent `id` from the index, with what `loaded` says of it in the session
/// (`session_bits`). `None`: not in the index.
pub fn held_in(
    store: &Store,
    id: Id20,
    loaded: impl FnOnce(Id20) -> Option<Option<Vec<u8>>>,
) -> Option<crate::relay_host::Held> {
    let hx = hex(id);
    let e = store.entry(&hx)?;
    let keep = &store.dirs.keep;
    Some(crate::relay_host::Held {
        info: store.info_path(&hx),
        cache: store.torrent_dir(&hx),
        bitv: resume_path(&store.dirs.engine, &hx),
        cached: e.cached,
        kept: e
            .files
            .iter()
            .map(|f| join_inside(keep, f.kept.as_ref()?))
            .collect(),
        loaded: loaded(id),
    })
}

/// Loaded in librqbit's session: its verified pieces (`None` while it checks). Not loaded: `None`.
pub fn session_bits(session: &Arc<librqbit::Session>, id: Id20) -> Option<Option<Vec<u8>>> {
    session
        .get(TorrentIdOrHash::Hash(id))
        .map(|_| resume_data(session, id))
}

impl crate::relay_host::Holder for Lending {
    fn held(&self, id: Id20) -> Option<crate::relay_host::Held> {
        if crate::want_host::hidden(&self.0, self.1.as_deref()).contains(&id) {
            return None;
        }
        held_in(&self.0.store, id, |id| session_bits(&self.0.session, id))
    }

    fn hashes(&self) -> Vec<Id20> {
        let idx = self.0.store.index.lock().unwrap();
        idx.torrents
            .keys()
            .filter_map(|h| Id20::from_str(h).ok())
            .collect()
    }

    /// In the index only, and written once: a file without the mark changes nothing.
    fn lent(&self, id: Id20, files: &[usize]) {
        self.0.store.unwatch(&hex(id), files);
    }
}

#[cfg(test)]
mod trackers_lost {
    #[test]
    fn a_tracker_that_is_not_read_is_counted() {
        let of = |head: &str| {
            let info =
                "4:infod6:lengthi1e4:name1:a12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaae";
            let (_, t, lost) = super::split_torrent(format!("d{head}{info}e").as_bytes()).unwrap();
            (t.len(), lost)
        };
        assert_eq!(of(""), (0, 0));
        assert_eq!(of("8:announce3:a:1"), (1, 0));
        assert_eq!(
            of("8:announce3:a:113:announce-listll3:a:1el3:b:1ee"),
            (2, 0)
        );
        assert_eq!(
            of("8:announce3:c:113:announce-listll3:a:1ee"),
            (1, 1),
            "beside the list"
        );
        assert_eq!(super::all_stored(1, Some(true)), Some(false));
        assert_eq!(super::all_stored(0, None), None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::test_support::*;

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

        for (file, code, _) in sources() {
            let found = kept_data_deletes(&code);
            if file != "store" {
                assert!(found.is_empty(), "{file}");
                continue;
            }
            // inside `take_out`: after its start, before the next item (`impl Removed`)
            let from = code.find("asyncfntake_out(").unwrap();
            let to = from + code[from..].find("implRemoved{").unwrap();
            assert_eq!(found.len(), 1, "only in take_out");
            assert!((from..to).contains(&found[0]), "only in take_out");
        }
    }

    /// A `Fail` in the log keeps its reason and loses only paths: its `Debug` quotes the reason, which
    /// `no_paths` would take whole.
    #[test]
    fn a_fail_in_the_log_keeps_its_reason() {
        assert_eq!(
            Fail::NotFound("torrent metadata missing; add the magnet again".into()).logged(),
            "NotFound: torrent metadata missing; add the magnet again"
        );
        let full = Fail::Internal(
            "error writing to file 0 (\"a.mkv\")\n\nCaused by:\n    There is not enough space on the disk. (os error 112)"
                .into(),
        );
        assert_eq!(
            full.logged(),
            "Internal: error writing to file 0 ([path])\n\nCaused by:\n    There is not enough space on the disk. (os error 112)"
        );
        assert_eq!(
            Fail::Busy(r"C:\Users\someone\x: busy".into()).logged(),
            "Busy: [path]: busy"
        );
        for f in [
            Fail::BadRequest("b".into()),
            Fail::Conflict("c".into()),
            Fail::Upstream("u".into()),
        ] {
            assert!(
                f.logged().ends_with(": b")
                    || f.logged().ends_with(": c")
                    || f.logged().ends_with(": u")
            );
        }
    }

    /// The log is a file people send: no line of the bridge's formats a path (`.display()`), a
    /// line naming a place on this machine goes through `logln_at!` / `elogln_at!` whose log text
    /// (the first argument) names none, a kept file is named by hash and index, and librqbit's
    /// error text reaches it only through `log::no_paths`.
    #[test]
    fn no_log_line_formats_a_path() {
        // each call's arguments, up to its closing parenthesis
        fn calls<'a>(code: &'a str, mac: &str) -> Vec<&'a str> {
            let mut out = Vec::new();
            for (i, _) in code.match_indices(mac) {
                if i > 0 && code.as_bytes()[i - 1].is_ascii_alphanumeric() {
                    continue; // `elogln!(` holds `logln!(`
                }
                let rest = &code[i + mac.len()..];
                let mut depth = 1;
                let end = rest
                    .char_indices()
                    .find(|&(_, c)| {
                        depth += i32::from(c == '(') - i32::from(c == ')');
                        depth == 0
                    })
                    .map_or(rest.len(), |(j, _)| j);
                out.push(&rest[..end]);
            }
            out
        }
        // the scanner itself
        assert_eq!(
            calls("logln!(\"a{}\",p.display());", "logln!("),
            ["\"a{}\",p.display()"]
        );
        assert!(calls("elogln!(\"a\");", "logln!(").is_empty());
        let mut seen = 0;
        let mut at = 0;
        for (file, _, code) in sources() {
            for mac in ["logln!(", "elogln!("] {
                for args in calls(&code, mac) {
                    seen += 1;
                    assert!(!args.contains(".display()"), "{file}: {args}");
                }
            }
            for mac in ["logln_at!(", "elogln_at!("] {
                // the macros' own forwarding to their `@to` arm is not a line
                for args in calls(&code, mac)
                    .into_iter()
                    .filter(|a| !a.starts_with("@to"))
                {
                    at += 1;
                    // the log's text is a literal or a format! of one, before the console's
                    let console = args.find(",\"").unwrap_or(args.len());
                    let log = &args[..console];
                    assert!(!log.contains(".display()"), "{file}: {args}");
                    assert!(
                        !log.contains("dirs.") && !log.contains("Path"),
                        "{file}: {args}"
                    );
                }
            }
        }
        assert!(seen > 80, "{seen}");
        assert_eq!(at, 8);
        let all: String = sources().into_iter().map(|(_, _, c)| c).collect();
        assert!(all.contains("logln!(\"Keptfile{i}of{hx}\")"));
        for line in [
            "stoppedwithanerror({});notstartedagainuntil{until}\",crate::log::no_paths(&text)",
            "stoppedwithanerror({});loadingitagain,{how}\",crate::log::no_paths(&text)",
        ] {
            assert_eq!(all.matches(line).count(), 1, "{line}");
        }
        // every librqbit error a line of the store's or lib.rs carries goes through no_paths
        let all_src = sources();
        let code_of = |n: &str| &all_src.iter().find(|(f, ..)| f == n).unwrap().2;
        let (store, main, api) = (code_of("store"), code_of("lib.rs"), code_of("api.rs"));
        for args in [store, main]
            .into_iter()
            .flat_map(|c| calls(c, "logln!(").into_iter().chain(calls(c, "elogln!(")))
        {
            for raw in ["{e:#}", "{e:?}", "{err:?}", "{f:?}", "{text}"] {
                if args.contains(raw) {
                    assert!(
                        args.contains(&format!("no_paths(&format!(\"{raw}\"))")),
                        "{args}"
                    );
                }
            }
        }
        // librqbit's start errors, whose text names the session file's absolute path
        for want in [
            "elogln!(\"DHT:couldnotstartwithitskeptstate({});startedwithoutit\",log::no_paths(&e));",
            "elogln!(\"cache:librqbit'ssessionlistunreadable({});settingitaside,piecebitfieldskept\",log::no_paths(&e));",
        ] {
            assert_eq!(main.matches(want).count(), 1, "{want}");
        }
        // the page's words (`playError`, `bridgeReason`) read librqbit's own text: `/events`'
        // `err` and the 503 of an errored read carry it unchanged; only the log's copy is cleaned
        assert_eq!(
            body_of(store, "pubfntorrent_error(h:&ManagedTorrent)->Option<String>"),
            "pubfntorrent_error(h:&ManagedTorrent)->Option<String>{(run_of(h)==Run::Errored).then(||h.stats().error.unwrap_or_else(||\"unknownerror\".into()))}"
        );
        assert!(api.contains("\"err\":s.error,"));
        assert!(api.contains("returnErr(errored(&why,retry_after(asked,&r)));"));
        assert!(body_of(api, "fnerrored(why:&str,").contains("format!(\"torrenterror:{why}\")"));
        assert!(!api.contains("no_paths") && !api.contains("logged()"));
    }

    /// Every `.rs` file of `bridge/src`, squeezed: (file name, whole, without its tests). The files
    /// of `src/store/` come as one, named `store`: a scan of it covers every file of the module.
    fn sources() -> Vec<(String, String, String)> {
        sources_in(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src"))
    }

    /// Incoming connections (0.8.0): librqbit's listener is made in one place, `listen_opts`, TCP
    /// only, without UPnP or uTP, and reaches the session only through `session_options`.
    #[test]
    fn the_listener_is_made_only_by_listen_opts() {
        let all = sources();
        let mut made = 0;
        for (name, _, code) in &all {
            made += code.matches("ListenerOptions{").count();
            for bad in [
                "UtpOnly",
                "TcpAndUtp",
                "enable_upnp_port_forwarding:true",
                "utp_opts:Some",
                ".listen=",
                "listen:Some(",
                "ListenerOptions::default",
                "..Default::default()}),listen",
            ] {
                assert!(!code.contains(bad), "{bad} in {name}");
            }
        }
        assert_eq!(made, 1, "one ListenerOptions, in listen_opts");
        let main = &all.iter().find(|(n, ..)| n == "lib.rs").unwrap().2;
        let opts = body_of(main, "fnlisten_opts(");
        for want in [
            "if!s.incoming{returnNone;}",
            "ListenerOptions{mode:ListenerMode::TcpOnly,",
            "enable_upnp_port_forwarding:false,",
            "utp_opts:None,",
            "max_pending_incoming_handshake_checks:INCOMING_PENDING,",
        ] {
            assert!(opts.contains(want), "{want} in {opts}");
        }
        // the session's listener is the one given, and only run() makes one, on every interface
        assert!(body_of(main, "fnsession_options(").contains("listen,"));
        assert_eq!(
            main.matches("listen_opts(").count(),
            2,
            "defined, called once"
        );
        assert!(main.contains("listen_opts(&s,IpAddr::V6(Ipv6Addr::UNSPECIFIED))"));
        // the bridge's session is started in one place (test_support.rs starts its own)
        assert_eq!(main.matches("Session::new_with_opts(").count(), 1);
        assert!(body_of(main, "asyncfnstart_session(").contains("Session::new_with_opts("));
    }

    /// The incoming listener's wiring that no unit test reaches: the start-time clash check and
    /// probe (5 tries after a restart, while the old process lets go of the port), `/bridge`'s
    /// `incoming.on` from the running value, and the scan of every peer state only until reached.
    #[test]
    fn the_listener_is_wired_as_tested() {
        let all = sources();
        let code = |n: &str| &all.iter().find(|(f, ..)| f == n).unwrap().2;
        let run = body_of(code("lib.rs"), "asyncfnrun(");
        for want in [
            "letwhy=matchsettings::port_clash(port,api_port,share_port){",
            "None=>probe_port(port,ifresume.is_some(){5}else{1}).await,",
        ] {
            assert!(run.contains(want), "{want} in run()");
        }
        // the probe never listens: the gate may be closed
        let probe = body_of(code("lib.rs"), "fnport_free(");
        assert!(!probe.contains("TcpListener") && !probe.contains(".listen("));
        let info = body_of(code("api.rs"), "fninfo_json(");
        assert!(info.contains("incoming_json(running.incoming,app.session.listen_addr(),"));
        let reached = "peers::sample(&app.session,app.incoming_reached";
        assert!(info.contains(reached));
        assert!(code("store").contains(reached));
        let n: usize = all
            .iter()
            .map(|(_, _, c)| c.matches("peers::sample(").count())
            .sum();
        assert_eq!(n, 2, "info_json and housekeeping only");
    }

    /// The source directories but `store/`: each module's, and one for each network driver.
    fn source_dirs(src: &Path) -> Vec<PathBuf> {
        let drivers = src.join("net").join("drivers");
        let of_driver = std::fs::read_dir(&drivers).into_iter().flatten().flatten();
        let mut out = vec![src.into(), src.join("egress"), src.join("net")];
        out.extend(of_driver.map(|f| f.path()).filter(|p| p.is_dir()));
        out.push(drivers);
        out.retain(|d| d.is_dir());
        out
    }

    /// `sources`, of the source directory `src`.
    fn sources_in(src: &Path) -> Vec<(String, String, String)> {
        let mut out = Vec::new();
        let dirs = source_dirs(src);
        for f in dirs.iter().flat_map(|d| std::fs::read_dir(d).unwrap()) {
            let p = f.unwrap().path();
            if p.is_dir() {
                // a module directory would be skipped: `store/` is read below, those of `source_dirs` here, nothing else is
                let known = p == src.join("store") || dirs.contains(&p);
                assert!(known, "{}", p.display());
                continue;
            }
            // the networks' tests stand in files of their own
            let name = p.file_name().unwrap().to_str().unwrap();
            let tests = p.starts_with(src.join("net")) && name.ends_with("tests.rs");
            if tests || p.extension() != Some(std::ffi::OsStr::new("rs")) {
                continue;
            }
            let whole = squeeze(&std::fs::read_to_string(&p).unwrap());
            let mut code = whole.clone();
            if let Some(t) = code.find("#[cfg(test)]modtests{") {
                code.truncate(t);
            }
            let name = p.strip_prefix(src).unwrap().to_str().unwrap();
            out.push((name.replace('\\', "/"), whole, code));
        }
        let mut files: Vec<PathBuf> = std::fs::read_dir(src.join("store"))
            .unwrap()
            .map(|f| f.unwrap().path())
            .collect();
        files.sort();
        let (mut code, mut tests) = (String::new(), String::new());
        for p in files {
            let mut part = squeeze(&std::fs::read_to_string(&p).unwrap());
            if let Some(t) = part.find("#[cfg(test)]modtests{") {
                tests += &part.split_off(t);
            }
            code += &part;
        }
        // as one file was: all the code, then all the tests
        assert!(code.contains("asyncfntake_out("), "store/ read");
        out.push((String::from("store"), code.clone() + &tests, code));
        out
    }

    /// The squeezed item that starts at `sig`, to its matching closing brace.
    fn body_of<'a>(code: &'a str, sig: &str) -> &'a str {
        let from = code.find(sig).unwrap_or_else(|| panic!("{sig} not found"));
        assert_eq!(code.matches(sig).count(), 1, "{sig} more than once");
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
            .find(|(n, ..)| n == "store")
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
        // a second item of the same name (another file of `store/`) is not passed over
        let twice = squeeze("fn a() {}\nfn a() { b() }");
        assert!(std::panic::catch_unwind(|| body_of(&twice, "fna(")).is_err());
    }

    /// `sources_in` covers every file: a directory other than `store/` beside the files fails it,
    /// and so does a `store/` without its code.
    #[test]
    fn the_sources_skip_nothing() {
        let d = std::env::temp_dir().join(format!("mote-sources-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("store")).unwrap();
        std::fs::write(d.join("a.rs"), "fn a() {}").unwrap();
        std::fs::write(d.join("store").join("mod.rs"), "async fn take_out() {}").unwrap();
        assert_eq!(sources_in(&d).len(), 2);
        std::fs::create_dir_all(d.join("egress")).unwrap();
        std::fs::write(d.join("egress").join("a.rs"), "fn b() {}").unwrap();
        let names: Vec<_> = sources_in(&d).into_iter().map(|s| s.0).collect();
        assert_eq!(names, ["a.rs", "egress/a.rs", "store"]);
        let driver = d.join("net").join("drivers").join("x");
        std::fs::create_dir_all(&driver).unwrap();
        std::fs::write(driver.join("mod.rs"), "fn c() {}").unwrap();
        std::fs::write(d.join("net").join("some_tests.rs"), "fn t() {}").unwrap();
        let names: Vec<_> = sources_in(&d).into_iter().map(|s| s.0).collect();
        let all = ["a.rs", "egress/a.rs", "net/drivers/x/mod.rs", "store"];
        assert_eq!(names, all);
        std::fs::write(d.join("store").join("mod.rs"), "fn other() {}").unwrap();
        assert!(
            std::panic::catch_unwind(|| sources_in(&d)).is_err(),
            "no take_out"
        );
        std::fs::write(d.join("store").join("mod.rs"), "async fn take_out() {}").unwrap();
        for other in ["other", "net/other", "net/drivers/x/other"] {
            std::fs::create_dir_all(d.join(other)).unwrap();
            assert!(
                std::panic::catch_unwind(|| sources_in(&d)).is_err(),
                "{other}/ skipped"
            );
            std::fs::remove_dir(d.join(other)).unwrap();
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Items after a file's test module that are not `#[cfg(test)]` (their first lines). rustfmt
    /// indents everything inside an item, so its first line that is a bare `}` closes the module,
    /// and an item after it starts at column 0, its attributes and doc comment above it.
    fn after_tests(src: &str) -> Vec<String> {
        let lines: Vec<&str> = src.lines().collect();
        let Some(m) = lines.iter().position(|l| *l == "mod tests {") else {
            return vec![];
        };
        let end = m + lines[m..].iter().position(|l| *l == "}").expect("closed");
        let mut test_only = false;
        let mut found = vec![];
        for l in &lines[end + 1..] {
            if l.is_empty() || l.starts_with(char::is_whitespace) || l.starts_with("//") {
                continue;
            }
            if l.starts_with('#') {
                test_only |= *l == "#[cfg(test)]";
                continue;
            }
            if l.starts_with(['}', ')', ']']) {
                continue;
            }
            if !test_only {
                found.push(l.to_string());
            }
            test_only = false;
        }
        found
    }

    /// The code-only scans cut each file at its test module: code after it would escape them.
    /// Only `#[cfg(test)]` items may follow it (cache.rs's `leak`).
    #[test]
    fn no_code_follows_a_test_module() {
        let one = "fn a() {}\n#[cfg(test)]\nmod tests {\n    fn t() {\n    }\n}\n// end\n";
        assert!(after_tests(one).is_empty());
        assert!(after_tests("fn a() {}\n").is_empty());
        let hidden = "#[cfg(test)]\nmod tests {\n    fn t() {}\n}\nfn hidden() {}\n";
        assert_eq!(after_tests(hidden), ["fn hidden() {}"]);
        let helper = "#[cfg(test)]\nmod tests {\n}\n/// for tests\n#[cfg(test)]\n#[allow(x)]\npub mod leak {\n    fn f() {}\n}\n";
        assert!(
            after_tests(helper).is_empty(),
            "a test-only item may follow"
        );
        let then = format!("{helper}const X: u8 = 1;\n");
        assert_eq!(after_tests(&then), ["const X: u8 = 1;"], "not one after it");
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut files = 0;
        for dir in source_dirs(&src).into_iter().chain([src.join("store")]) {
            for f in std::fs::read_dir(dir).unwrap() {
                let p = f.unwrap().path();
                if p.extension() != Some(std::ffi::OsStr::new("rs")) {
                    continue;
                }
                let code = std::fs::read_to_string(&p).unwrap();
                assert!(after_tests(&code).is_empty(), "{}", p.display());
                files += 1;
            }
        }
        assert!(files > 20, "every file of bridge/src read");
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
            if file != "store" {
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

    /// 0.8.1, by the sources: a keep copy across volumes runs without `ops`. Only `start_copy`
    /// copies into the keep directory, in a task it does not wait for (no async fn: it holds no
    /// guard, and the tick's `ops` ends while the copy goes on), after its part was recorded and only
    /// when no other copy writes there; only `place_into` puts a part in place, durable before the
    /// cache's copy goes; `move_to_keep` copies nothing, and no batch of a torrent with a copy runs.
    /// The tick settles them under its `ops` after `load_unloaded`, taking only a torrent's whole
    /// set of ended copies; a torrent with one is not evicted; a torrent's data goes and a file
    /// leaves keep mode only after their copies were told to stop (nothing waits); and the exit
    /// stops every copy before it pauses and flushes.
    #[test]
    fn a_keep_copy_runs_outside_ops_and_is_settled_under_it() {
        let code = store_code();
        let spawn = body_of(&code, "fnspawn_copy(");
        assert!(spawn.contains("copy_checked(a,b,&halt,check,step,sync_part)"));
        assert!(!code.contains("asyncfnspawn_copy(") && !code.contains("asyncfnstart_copies"));
        let at = |s: &str| spawn.find(s).unwrap();
        // no part is made before the index that names it is on disk, waited for by the copy's task
        assert!(at("file.on_disk()") < at("if!saved{returnfailed("));
        assert!(at("if!saved{returnfailed(") < at("acquire_owned()"));
        // a stopped queued copy ends before a slot; the stop is asked again with the slot
        assert!(at("ifwatch.load(Ordering::Relaxed){returnstopped();}") < at("acquire_owned()"));
        assert!(
            spawn
                .matches("ifwatch.load(Ordering::Relaxed){returnstopped();}")
                .count()
                == 3
        );
        assert!(at("acquire_owned()") < at("spawn_blocking(move||{letstep="));
        let prep = body_of(&code, "fnprepare_copy(");
        assert!(prep.find("letbusy=").unwrap() < prep.find("record_part(").unwrap());
        let batch = body_of(&code, "fnstart_copies_by(");
        let at = |s: &str| batch.find(s).unwrap();
        assert!(at("prepare_copy(store,c,&ready)") < at("store.mark_dirty();"));
        assert!(at("store.mark_dirty();") < at("spawn_copy(store,hx,p,between.clone())"));
        // the part is made before the source is opened, and removed only when made here
        let part = body_of(&code, "fncopy_part(");
        assert!(part.find(".create_new(true)").unwrap() < part.find("copy(src,part)").unwrap());
        let checked = body_of(&code, "fncopy_checked(");
        assert!(!checked.contains("create_new"));
        assert!(body_of(&code, "fndrop_copy(")
            .contains("ife.created&&store.index.lock().unwrap().parts.contains(&c.part)"));
        assert!(code.contains("\"copying\":app.store.copying(hx,Some(i)),"));
        let within = |sig: &str, at: usize| {
            let from = code.find(sig).unwrap();
            (from..from + body_of(&code, sig).len()).contains(&at)
        };
        for (call, sites) in [
            (
                "copy_checked(",
                &["fncopy_checked(", "fncopy_new(", "fnspawn_copy("][..],
            ),
            (
                "copy_part(",
                &["fncopy_part(", "fnspawn_copy(", "fnkeep_copy_over("][..],
            ),
            ("spawn_copy(", &["fnspawn_copy(", "fnstart_copies_by("][..]),
            (
                "finish_copy(",
                &["fnfinish_copy(", "asyncfnplace_into(", "fnkeep_copy_over("][..],
            ),
            (
                "finish_copy_by(",
                &["fnfinish_copy_by(", "fnfinish_copy("][..],
            ),
            (
                "place_into(",
                &["asyncfnplace_into(", "asyncfnplace_copies("][..],
            ),
            (
                "take_copies(",
                &["fntake_copies(", "asyncfntake_ended("][..],
            ),
            (
                "settle_copies(",
                &["pub(super)asyncfnsettle_copies(", "pubasyncfntick("][..],
            ),
            (
                "cancel_copies(",
                &[
                    "pub(super)fncancel_copies(",
                    "asyncfndrop_cache_locked(",
                    "pubasyncfnset_mode(",
                ][..],
            ),
        ] {
            let found: Vec<usize> = code.match_indices(call).map(|(i, _)| i).collect();
            assert_eq!(found.len(), sites.len(), "{call}");
            for at in found {
                assert!(sites.iter().any(|s| within(s, at)), "{call} at {at}");
            }
        }
        assert!(body_of(&code, "fnfinish_copy(").contains(
            "finish_copy_by(src,dst,part,link,sync_placed,|p|{std::fs::remove_file(p)})"
        ));
        assert!(body_of(&code, "fnsync_part(").contains("f.sync_all()"));
        assert!(body_of(&code, "asyncfntake_ended(").contains("store.take_copies(|c|c.hx==hx)"));
        assert!(!body_of(&code, "pub(super)fncancel_copies(").contains(".await"));
        let batch = body_of(&code, "asyncfnkeep_batch(");
        assert!(batch.contains("ifstore.copying(hx,None)||store.saves.busy(id){returnOk(None);}"));
        assert!(batch.contains("p.exists()||places.contains(&folded(&p))"));
        let mv = body_of(&code, "pub(super)asyncfnmove_to_keep(");
        assert!(!mv.contains("copy_checked") && !mv.contains("note_part"));
        let tick = body_of(&code, "pubasyncfntick(");
        assert!(tick.contains("load_unloaded(app).await;settle_copies(app).await;"));
        assert!(tick.contains("letrows=cache_rows(app);letevict=pick_evictions(&items_of(&rows),"));
        assert!(body_of(&code, "pub(super)fncache_rows(")
            .contains("app.store.holds_preroll(id),app.store.copying(&hx,None),"));
        assert!(body_of(&code, "asyncfndrop_cache_locked(")
            .contains("app.store.cancel_copies(hx,None);drop_from_session(app,id).await;"));
        assert!(body_of(&code, "pubasyncfnset_mode(")
            .contains("ifmode!=Mode::Keep{app.store.cancel_copies(hx,Some(&idxs));}"));
        let main = sources()
            .into_iter()
            .find(|(n, ..)| n == "lib.rs")
            .unwrap()
            .2;
        let run = body_of(&main, "asyncfnrun(");
        let stop = run.find("app.store.stop_copies();").unwrap();
        assert!(stop < run.find("store::pause_all(&app).await;").unwrap());
    }

    /// S1, by the sources: `ops` is locked plainly only by the tasks of their own (the tick,
    /// start-up, the start sweep, tracker upkeep); everything a request reaches takes it through
    /// `ops_clear` or `under` and runs it `to_end`.
    #[test]
    fn requests_take_ops_only_through_the_helper() {
        let allowed = [
            "pubasyncfntick(",
            "pub(super)asyncfnrefresh_trackers(",
            "pubasyncfnreconcile(",
            "pubasyncfnsweep_parts_at_start(",
            "pub(super)asyncfnflush_all(",
            "pub(super)asyncfnstep(", // the runner of what other Motes asked for
        ];
        for (file, _, code) in sources() {
            if file == "lib.rs" {
                // the start sweep ends before the first tick can begin a keep move
                let sweep = code.find("store::sweep_parts_at_start(app.clone()).await;");
                let tick = code.find("tokio::spawn(store::housekeeping(");
                assert!(sweep.unwrap() < tick.unwrap());
            }
            let plain: Vec<usize> = code.match_indices("ops.lock()").map(|(i, _)| i).collect();
            let owned: Vec<usize> = code.match_indices("lock_owned()").map(|(i, _)| i).collect();
            if file != "store" {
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
            // a save after a pause is a task of its own too, and gives the lock to its write
            assert_eq!(owned.len(), 3);
            // what waits for a save waits without the lock, and looks again under it
            let clear = body_of(&code, "pub(super)asyncfnops_clear(");
            assert!(clear.contains(
                "if!blocked()||tokio::time::Instant::now()>=end{returng;}drop(g);\
                 let_=tokio::time::timeout_at(end,ended).await;"
            ));
            // a torrent whose save is under way is left alone by what can wait, and each request
            // that would take it out, load it or delete it waits first
            for (sig, want) in [
                (
                    "pub(super)asyncfnrefresh_trackers(",
                    "letleft=act==Act::Reload&&app.store.saves.leave(h.info_hash());letdue=act==Act::Reload&&!left;",
                ),
                ("asyncfnrecount(", "||app.store.saves.busy(id)"),
                (
                    "asyncfnkeep_batch(",
                    "store.saves.busy(id){returnOk(None);}",
                ),
                ("asyncfnsettle_all(", "store.saves.busy(id)){continue;}"),
                (
                    "pub(super)asyncfnload_unloaded(",
                    "!app.store.saves.begun(id)",
                ),
                (
                    "pubasyncfntick(",
                    "ifapp.store.saves.begun(id){continue;}let_shut=not_sent(app,&hex(id));drop_from_session(app,id).await;",
                ),
                (
                    "pub(super)fncache_rows(",
                    "saving:app.store.saves.begun(id),",
                ),
                (
                    "asyncfnapply_as(",
                    "ifp.run&&!start_blocked(app,id,None){restart_errored(",
                ),
                (
                    "asyncfnapply_as(",
                    "ifp.run&&run==Run::Paused&&start_blocked(app,id,None){return;}",
                ),
                ("pubasyncfnset_mode(", "with_ops_saved(app,blocked,"),
                ("pubasyncfndrop_cache(", "with_ops_saved(app,blocked,"),
                ("pubasyncfnforget(", "with_ops_saved(app,blocked,"),
                ("pubasyncfnresume_files(", "with_ops_saved(app,blocked,"),
                ("pubasyncfnresume_all(", "with_ops_saved(app,blocked,"),
                (
                    "pubasyncfnwith_ops_saved<",
                    "ops_clear(&app.store,SAVE_WAIT,||blocked(app)).await;",
                ),
                (
                    "pubasyncfnwith_ops_clear<",
                    "ops_clear(&app.store,SAVE_WAIT,||blocked(app)).await;",
                ),
            ] {
                assert!(body_of(&code, sig).contains(want), "{want} in {sig}");
            }
            assert!(within("asyncfnsave(", owned[1]));
            assert!(within("pub(super)asyncfnops_clear(", owned[0]));
            assert!(within("asyncfnunder<", owned[2]));
            assert!(body_of(&code, "asyncfnto_end_then<").contains("tokio::spawn("));
        }
    }

    /// index.json is written in one place, on a blocking thread, and nothing waits for it under `ops`:
    /// the tick, a file landed in the keep directory, start-up and the exit's pause start a save and go on; a request's section
    /// (`with_ops_saved`) saves nothing itself, its answer waits once `ops` is let go; a copy's task
    /// and the start sweep wait without `ops`.
    #[test]
    fn the_index_is_saved_without_ops() {
        for (file, _, code) in sources() {
            let within = |sig: &str, at: usize| {
                let from = code.find(sig).unwrap();
                (from..from + body_of(&code, sig).len()).contains(&at)
            };
            // where each call may be, and how often in all
            for (call, sites) in [
                ("save_index(", &["pub(super)fnwrite(&self)->"][..]),
                ("file.write()", &["fnnote_part("][..]),
                (
                    "file.on_disk()",
                    &["fnspawn_copy(", "asyncfnsaved_within("][..],
                ),
                (
                    "store.saved().await",
                    &[
                        "pubasyncfnsweep_parts_at_start(",
                        "pubasyncfnwith_ops_saved<",
                    ][..],
                ),
                (
                    "save_soon();",
                    &[
                        "fnpart_done(",
                        "asyncfnland(",
                        "pubasyncfnwith_ops_saved<",
                        "pubasyncfntick(",
                        "pubasyncfnreconcile(",
                        "pubasyncfnpause_all(",
                    ][..],
                ),
                (
                    "with_ops_saved(app,",
                    &[
                        "pubasyncfnset_mode(",
                        "pubasyncfndrop_cache(",
                        "pubasyncfnforget(",
                        "pubasyncfndelete_kept(",
                        "pubasyncfnpause_files(",
                        "pubasyncfnresume_files(",
                        "pubasyncfnstop_all(",
                        "pubasyncfnstop_unwatched(",
                        "pubasyncfnresume_all(",
                    ][..],
                ),
            ] {
                let found: Vec<usize> = code.match_indices(call).map(|(i, _)| i).collect();
                if file != "store" {
                    assert!(found.is_empty(), "{call} in {file}");
                    continue;
                }
                assert_eq!(found.len(), sites.len(), "{call}");
                for s in sites {
                    assert!(found.iter().any(|&at| within(s, at)), "{call} in {s}");
                }
            }
            if file == "store" {
                let sweep = body_of(&code, "pubasyncfnsweep_parts_at_start(");
                assert!(sweep.contains("drop(g);app.store.saved().await;"));
                let then = body_of(&code, "asyncfnto_end_then<");
                assert!(
                    then.contains("letr=section.await;letafter=after(&r);drop(guard);after.await;")
                );
                let write = body_of(&code, "pub(super)fnwrite(&self)->");
                assert!(
                    write.find("writing.lock()").unwrap()
                        < write.find("letmarked=self.marked();").unwrap()
                );
                assert!(
                    write.find("letmarked=self.marked();").unwrap()
                        < write.find("index.lock()").unwrap()
                );
            }
            if file == "lib.rs" {
                assert!(code.contains(
                    "store::flush_at_exit(&app).await;store::save_at_exit(&app.store).await;"
                ));
                assert!(code.contains("rt.shutdown_timeout(Duration::from_secs(10));"));
                assert!(code.contains("held.free();ifletErr(e)=relaunch("));
                assert!(code.contains("{i.stop();}self.lock=None;"));
            }
        }
    }

    /// A paused torrent's pieces are written to its resume file only where nothing can start it
    /// meanwhile, under `ops`, and only after their data was synced: after `pause`, by `save`, whose
    /// sync holds no `ops`; at exit by `flush_all`, after the session stopped. `pause_all` (no
    /// `ops`) writes nothing.
    #[test]
    fn pieces_are_written_only_after_a_pause_or_the_stop() {
        let all = sources();
        for (file, _, code) in &all {
            let within = |sig: &str, at: usize| {
                let from = code.find(sig).unwrap();
                (from..from + body_of(code, sig).len()).contains(&at)
            };
            // every place that can sync or write, the definition included
            for (call, sites) in [
                (
                    "save_later(",
                    &["pub(super)fnsave_later(", "pub(super)asyncfnpause("][..],
                ),
                (
                    "flush_resume(",
                    &["asyncfnflush_resume(", "pub(super)asyncfnflush_all("][..],
                ),
                (
                    "flush_all(",
                    &["pubasyncfnflush_at_exit(", "pub(super)asyncfnflush_all("][..],
                ),
                (
                    "Snapshot::take(",
                    &["asyncfnsave(", "asyncfnflush_resume("][..],
                ),
                ("snap.sync(", &["asyncfnsave(", "asyncfnflush_resume("][..]),
                ("snap.write(", &["asyncfnsave(", "asyncfnflush_resume("][..]),
                (
                    "write_resume(",
                    &["fnwrite_resume(", "pub(super)fnwrite(&self,"][..],
                ),
            ] {
                let found: Vec<usize> = code.match_indices(call).map(|(i, _)| i).collect();
                if file != "store" {
                    assert!(found.is_empty(), "{call} in {file}");
                    continue;
                }
                assert_eq!(found.len(), sites.len(), "{call} {found:?}");
                for s in sites {
                    assert!(found.iter().any(|&at| within(s, at)), "{call} in {s}");
                }
            }
            if file != "store" {
                continue;
            }
            let inner = |sig: &str| {
                let b = body_of(code, sig);
                &b[b.find('{').unwrap()..]
            };
            let in_order = |body: &str, steps: &[&str]| {
                let mut at = 0;
                for s in steps {
                    let i = body[at..].find(s);
                    at += i.unwrap_or_else(|| panic!("{s} not there, or out of order")) + s.len();
                }
            };
            assert_eq!(
                inner("pub(super)asyncfnpause("),
                "{ifpause_only(app,h).await{save_later(&app.session,&app.store,h,sync_file);}}"
            );
            let all_ = inner("pubasyncfnpause_all(");
            assert!(all_.contains("pause_only(app,&h).await;"));
            assert!(!all_.contains("flush") && !all_.contains("save_later"));

            // the save: a slot, the pieces, their data, and only then `ops`, the look again, the
            // write; `ops` is let go before the file's own sync
            let save = inner("asyncfnsave(");
            in_order(
                save,
                &[
                    "saves.slot(h.info_hash()).await;",
                    "if!saves.wanted(session,h){returnOk(Flush::Skip);}",
                    "Snapshot::take(session,h)",
                    "one.lock()",
                    "snap.sync(&d.engine,&d.cache,noting,||all.wanted(&s,&of))?",
                    "letguard=ops.clone().lock_owned().await;\
                     if!saves.wanted(session,h){returnOk(Flush::Skip);}",
                    "snap.write(&engine,&synced)?;drop(guard);",
                    "f.sync_all()",
                ],
            );
            assert_eq!(save.matches("ops").count(), 1, "ops once");
            let wanted = inner("fnwanted(");
            for w in [
                "!self.closed.load(",
                "s.again.is_none()",
                "Arc::ptr_eq(&now,h)",
                "run_of(h)==Run::Paused",
            ] {
                assert!(wanted.contains(w), "{w}");
            }
            assert!(!wanted.contains("||!") && !wanted.contains(")||"));

            // the exit: bounded for `ops` and for the pass, the saves closed once it has `ops`
            assert!(
                inner("pubasyncfnflush_at_exit(").starts_with("{if!app.store.persistent{return;}")
            );
            assert!(inner("pubasyncfnflush_at_exit(")
                .contains("flush_all(&app.session,&app.store,sync_file,EXIT_FLUSH_WAIT).await"));
            let exit = inner("pub(super)asyncfnflush_all(");
            assert!(exit
                .starts_with("{letOk(_g)=tokio::time::timeout(limit,store.ops.lock()).awaitelse{"));
            in_order(
                exit,
                &[
                    "store.saves.close();",
                    "session.with_torrents(",
                    "store.saves.sync_lock(h.info_hash())",
                    "store.saves.syncing(h.info_hash())",
                    "tokio::spawn(flush(h))",
                    // each failure is counted for the one line
                    "{failed+=1;first=first.or(os);}reached+=1;",
                    "forhinrest{count(flush(h).await);}",
                    "fortinsyncing{count(t.await.unwrap_or(Err(None)));}",
                    "tokio::time::timeout(limit,pass).await;",
                    "exit_flush_line(total,reached,failed,first)",
                ],
            );
            assert!(!exit.contains("slow"), "a failure is not slowness");
            in_order(
                inner("asyncfnflush_resume("),
                &[
                    "Snapshot::take(&session,&h)",
                    "spawn_blocking(",
                    "one.lock()",
                    "snap.sync(&dirs.engine,&dirs.cache,sync,||true)?",
                    "snap.write(&dirs.engine,&synced)?",
                    "f.sync_all()",
                ],
            );
            assert!(inner("pub(super)fntake(session")
                .starts_with("{ifrun_of(h)!=Run::Paused{returnNone;}"));
            // it writes only what was synced
            in_order(
                inner("pub(super)fnwrite(&self,"),
                &[
                    "read_resume(",
                    "if!need.iter().all(|i|synced.contains(i)){returnOk((Flush::Skip,None));}",
                    "write_resume(engine,&self.hx,how,&self.mem)?",
                ],
            );
            // both writes of a resume file are tried again as `put_resume` is
            let write = inner("fnwrite_resume(");
            assert!(write.contains("Flush::Create=>put_resume(cache,hx,data)?,"));
            assert!(write.contains(
                "Flush::InPlace=>put_resume_by(cache,hx,data,cfg!(windows),std::thread::sleep,"
            ));
            assert!(inner("pub(super)fnput_resume(")
                .starts_with("{put_resume_by(cache,hx,data,cfg!(windows),std::thread::sleep,"));
            assert!(inner("pub(super)fnsync_file(").ends_with(".write(true).open(p)?.sync_data()}"));
            assert!(inner("fnwrite_in_place(")
                .ends_with("f.write_all(data)?;f.set_len(data.len()asu64)?;Ok(f)}"));
        }
        let main = &all.iter().find(|(n, ..)| n == "lib.rs").unwrap().2;
        assert!(main.contains(
            "store::pause_all(&app).await;session.stop().await;store::flush_at_exit(&app).await;"
        ));
    }

    /// A pre-roll is the last in line and leaves no trace: nothing in `preroll.rs` touches the index
    /// (no `lastUsed`, so a title merely opened is evicted as before; no mode, no hold, no kept), a
    /// read's bookkeeping (it is never a player, so never watching nor stream first), the user's
    /// errored-torrent restart, or a reload; and `apply_as` restarts an errored torrent only for the
    /// plan's own `run`, before a pre-roll is folded into it.
    #[test]
    fn a_pre_roll_writes_nothing_and_restarts_nothing() {
        let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/store/preroll.rs");
        let mut code = squeeze(&std::fs::read_to_string(src).unwrap());
        code.truncate(code.find("#[cfg(test)]modtests{").unwrap());
        for no in [
            "touch(",
            "last_used",
            "set_mode",
            "set_hold",
            "mark_dirty",
            "index.lock",
            "activity(",
            "Opening",
            "restart_errored",
            "Asked::",
            "reload_refused(",
            "take_out(",
            "ensure_loaded(",
        ] {
            assert!(!code.contains(no), "{no}");
        }
        let all = store_code();
        let apply = body_of(&all, "asyncfnapply_as(");
        let errored = apply.find("iferrored{").unwrap();
        let folded = apply.find("letp=with_preroll(app,&h,run,p);").unwrap();
        assert!(
            errored < folded,
            "the errored arm sees the plan without the pre-roll"
        );
    }

    /// Every way a torrent leaves the session, loses its data or errors lets go of its pre-roll
    /// streams (each holds the old handle and a librqbit permit), the tick sweeps the rest, and a lease
    /// change brings every torrent holding one in line (a displaced one pauses at once).
    #[test]
    fn pre_rolls_are_let_go_on_every_way_out() {
        let code = store_code();
        for (sig, call) in [
            ("pub(super)asyncfntake_out(", "store.drop_prerolls(id);"),
            (
                "pub(super)asyncfndrop_from_session(",
                "app.store.drop_prerolls(id);",
            ),
            ("fnforget_runtime(&self,", "self.drop_prerolls(id);"),
            ("pubasyncfntick(", "app.store.sweep_prerolls(&app.session);"),
        ] {
            assert!(body_of(&code, sig).contains(call), "{sig}: {call}");
        }
        let apply = body_of(&code, "asyncfnapply_as(");
        let arm = &apply[apply.find("iferrored{").unwrap()..];
        let arm = &arm[..arm.find("return;").unwrap()];
        assert!(
            arm.contains("app.store.drop_prerolls(id);"),
            "the errored arm"
        );
        let api = sources()
            .into_iter()
            .find(|(n, ..)| n == "api.rs")
            .unwrap()
            .2;
        assert!(body_of(&api, "asyncfnviewing(State(app):S,")
            .contains("hashes.extend(store::preroll_holders(&app));"));
    }

    /// A file's progress comes from librqbit's piece bitfield only (`file_bytes`): its own
    /// `file_progress` counted a piece twice in a real swarm, the file passed for complete with the
    /// piece a player waited on missing, and `apply_as` deselected it and paused the torrent, so the
    /// read waited for ever. No code of the bridge takes it for a file's bytes, the page's `/events`
    /// included: the name appears once, in `file_counter`, whose only caller is `recount`, which
    /// compares it with the bitfield and loads the torrent again when it ran ahead.
    #[test]
    fn progress_is_read_from_the_bitfield_only() {
        let all = sources();
        for (name, _, code) in &all {
            let n = code.matches("file_progress").count();
            assert_eq!(
                n,
                usize::from(name == "store"),
                "{name} names file_progress"
            );
        }
        let store = &all.iter().find(|(n, ..)| n == "store").unwrap().2;
        let fc = body_of(store, "fnfile_counter(");
        assert!(fc.contains("h.stats().file_progress"), "{fc}");
        assert_eq!(
            store.matches("file_counter(").count(),
            2,
            "defined, called once"
        );
        let rc = body_of(store, "asyncfnrecount(");
        for want in [
            "file_counter(&h)",
            "file_bytes(&app.session,&h)",
            "run_of(&h)!=Run::Live",
            "crate::stuck::selected(only.as_deref(),held(f),f)",
            "counter_reload_due(&files,app.store.any_readers(id),last,t)",
            "app.store.info_ok(id)",
            ".recounted=Some(t);",
            "take_out(&app.session,&app.store,id,Resume::Keep).await;",
            "out.load(app).await",
        ] {
            assert!(rc.contains(want), "{want}");
        }
        let tick = body_of(store, "pubasyncfntick(");
        assert!(tick.contains("note_held(app,&ids);recount(app,&ids).await;"));
        let fb = body_of(store, "pubfnfile_bytes(");
        assert!(fb.contains("resume_data(session,h.info_hash())"), "{fb}");
        assert!(fb.contains("crate::cache::file_have("), "{fb}");
        for (sig, want) in [
            (
                "asyncfnapply_as(",
                "facts(app,id,&file_bytes(&app.session,&h),&e,alive)",
            ),
            ("fnprogress_of(", "file_bytes(&app.session,h)"),
        ] {
            assert!(body_of(store, sig).contains(want), "{sig}");
        }
        let api = &all.iter().find(|(n, ..)| n == "api.rs").unwrap().2;
        assert!(body_of(api, "asyncfnevents(").contains("store::file_bytes(&app.session,&h)"));
    }

    /// A file's selection changes only where the plan is applied (`apply_as`): the bridge no longer
    /// deselects and reselects a file for a piece slow to come (the kick of 0.8.0 to 0.9.1), which threw away the
    /// other in-flight pieces' chunks.
    #[test]
    fn the_selection_changes_only_where_the_plan_is_applied() {
        for (file, _, code) in sources() {
            let n = code.matches("update_only_files(").count();
            assert_eq!(n, usize::from(file == "store"), "{file}");
            if file == "store" {
                assert!(body_of(&code, "asyncfnapply_as(").contains("update_only_files("));
            }
        }
    }

    /// The `Held:` line, by the sources: what librqbit says about a piece's peers is turned into two
    /// numbers in one place, whose whole body is pinned (as is every other place that has the
    /// torrent's handle), so no address can reach the log; and one place writes the line.
    #[test]
    fn a_held_piece_is_said_without_an_address() {
        for (file, _, code) in sources() {
            assert!(!code.contains("InflightHolder"), "{file}");
            if file != "store" {
                assert!(!code.contains("inflight_holder("), "{file}");
                continue;
            }
            assert_eq!(code.matches("inflight_holder(").count(), 1);
            assert_eq!(
                body_of(&code, "fnin_flight("),
                "fnin_flight(h:&ManagedTorrent,piece:u32)->Option<(u64,usize)>{\
                 leti=h.inflight_holder(piece)?;Some((i.in_flight.as_secs(),i.helping))}"
            );
            assert_eq!(
                body_of(&code, "fnspan_of("),
                "fnspan_of(h:&ManagedTorrent,file:usize)->Option<crate::stuck::Span>{\
                 h.with_metadata(|m|{letfi=m.file_infos.get(file)?;Some(crate::stuck::Span{\
                 piece_len:u64::from(m.lengths().default_piece_length()),\
                 offset:fi.offset_in_torrent,len:fi.len,})}).ok().flatten()}"
            );
            // `now()` is the clock `Tracked` marks a wait by
            assert_eq!(
                body_of(&code, "fnnote_held("),
                "fnnote_held(app:&App,ids:&[Id20]){\
                 lett=u64::try_from(app.clock.elapsed().as_millis()).unwrap_or(u64::MAX);\
                 letsecs=now();for&idinids{\
                 letSome(h)=app.session.get(TorrentIdOrHash::Hash(id))else{continue;};\
                 letsay=app.store.held_to_say(id,t,secs,|f|span_of(&h,f),|p|in_flight(&h,p));\
                 ifletSome(x)=say{logln!(\"{}\",crate::stuck::line(&x));}}}"
            );
            let say = body_of(&code, "fnheld_to_say(");
            for bad in ["ln!(", "log::", "format!"] {
                assert!(!say.contains(bad), "{bad}");
            }
            for (call, n) in [("note_held(", 2), ("in_flight(", 2), ("span_of(", 2)] {
                assert_eq!(code.matches(call).count(), n, "{call} defined, used once");
            }
            assert!(body_of(&code, "pubasyncfntick(").contains("note_held(app,&ids);"));
        }
    }

    /// The `Held:` line of a store's torrent, librqbit's two answers passed in: once a minute by its
    /// own mark (not the reload's, `recounted`), the mark set only when a line is written, and the
    /// read's own wait and piece in it, of a file that does not start at 0.
    #[test]
    fn a_held_line_is_said_once_a_minute_a_torrent() {
        let d = std::env::temp_dir().join(format!("mote-heldsay-{}", std::process::id()));
        let store = test_store(&d);
        let id = Id20::from_str(H).unwrap();
        store.activity(id, 1).wait_begin(1, 700, 80);
        let span = |file| {
            assert_eq!(file, 1);
            Some(crate::stuck::Span {
                piece_len: 100,
                offset: 250,
                len: 1000,
            })
        };
        let say = |t, secs| store.held_to_say(id, t, secs, span, |p| (p == 9).then_some((31, 2)));
        let line = |waited| {
            Some(crate::stuck::Held {
                piece: 9,
                waited,
                held: 31,
                helpers: 2,
            })
        };
        assert_eq!(say(5_000, 91), None, "11 s");
        assert_eq!(store.held_to_say(id, 5_000, 95, span, |_| None), None);
        assert_eq!(store.record(id).held_said, None, "nothing said, no mark");
        assert_eq!(say(5_000, 95), line(15));
        assert_eq!(store.record(id).held_said, Some(5_000));
        assert_eq!(say(64_999, 154), None, "said within the minute");
        store
            .runtime
            .lock()
            .unwrap()
            .get_mut(&id)
            .unwrap()
            .recounted = Some(64_999);
        assert_eq!(say(65_000, 155), line(75), "the reload's mark is another");
        assert_eq!(store.record(id).held_said, Some(65_000));
    }

    /// Where a torrent's reads wait, for the `Held:` line: its own files only, every read of a file
    /// (the older may wait on a piece nobody has while the other's is held), a file nobody waits in
    /// left out.
    #[test]
    fn the_waits_of_a_torrent_are_its_own() {
        let d = std::env::temp_dir().join(format!("mote-waits-{}", std::process::id()));
        let store = test_store(&d);
        let id = Id20::from_str(H).unwrap();
        let other = Id20::from_str("0000000000000000000000000000000000000001").unwrap();
        store.activity(id, 0);
        store.activity(id, 1).wait_begin(1, 700, 80);
        store.activity(id, 1).wait_begin(2, 900, 85);
        store.activity(other, 2).wait_begin(3, 5, 10);
        let r = |at, waited| crate::stuck::Read {
            file: 1,
            at,
            waited,
        };
        assert_eq!(
            crate::stuck::waiting(store.waits_of(id, 100)),
            vec![r(700, 20), r(900, 15)]
        );
        assert!(
            store.waits_of(id, 70).iter().all(|r| r.waited == 0),
            "a clock set back"
        );
    }

    /// Against a real librqbit session (Linux in CI only, as the others): `file_bytes` (the
    /// bitfield) agrees with librqbit's own counter where it counts right, with files that share
    /// their boundary pieces.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn the_bitfield_agrees_with_librqbits_counter() {
        let d = std::env::temp_dir().join(format!("mote-counter-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        const PIECE: usize = 16384;
        // 9 pieces: a ends 100 bytes into piece 2 short of its end, c starts 100 bytes before
        // piece 7, so each shares a boundary piece with b
        let a: Vec<u8> = (0..3 * PIECE - 100).map(|i| (i % 251) as u8).collect();
        let b: Vec<u8> = (0..4 * PIECE).map(|i| (i % 241) as u8).collect();
        let c: Vec<u8> = (0..2 * PIECE + 100).map(|i| (i % 239) as u8).collect();
        let info = test_torrent(&d, &[("a.mkv", a), ("b.mkv", b), ("c.mkv", c)]);
        // the second file was never fetched: its pieces are missing
        std::fs::remove_file(d.join("b.mkv")).unwrap();
        let session = test_session(&d, None).await;
        let h = test_add(&session, &d, &info).await;
        h.wait_until_initialized().await.unwrap();
        let both: HashSet<usize> = [0, 1].into();
        session.update_only_files(&h, &both).await.unwrap();
        session.unpause(&h).await.unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        while run_of(&h) != Run::Live {
            assert!(std::time::Instant::now() < deadline, "{:?}", run_of(&h));
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        let before = h.stats().file_progress;
        // the shared pieces 2 and 6 hold bytes of b, which is missing: neither is verified
        assert_eq!(before, vec![2 * PIECE as u64, 0, 2 * PIECE as u64]);
        assert_eq!(file_bytes(&session, &h), before);
        session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }

    /// The patched librqbit (`Cargo.toml`, `[patch.crates-io]`) against real sessions on 127.0.0.1
    /// (Linux in CI only: the seeds listen): a slow seed holds the one piece a player's read waits
    /// on, a fast one joins, and the read has its bytes soon after. Stock librqbit 9.1 leaves the
    /// piece with the slow seed (about 30 s here; with one piece the fast one has no mean piece time
    /// to take it over by), so this fails when the patch is lost. And what the `Held:` line reads:
    /// the piece's numbers while it is held, nothing once it is here.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_fast_peer_helps_with_the_piece_a_read_waits_on() {
        use librqbit::limits::LimitsConfig;
        use librqbit::{ListenerMode, ListenerOptions, Session, SessionOptions};
        use std::net::{Ipv4Addr, SocketAddr};
        use std::time::{Duration, Instant};
        use tokio::io::AsyncReadExt;
        const PIECE: usize = 1024 * 1024; // 64 chunks
        const SLOW: u32 = 32 * 1024; // two chunks a second
        let d = std::env::temp_dir().join(format!("mote-helped-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let (seed_dir, get_dir) = (d.join("seed"), d.join("get"));
        std::fs::create_dir_all(&seed_dir).unwrap();
        std::fs::create_dir_all(&get_dir).unwrap();
        // the file read starts at piece 1, behind another nobody fetches
        let data: Vec<u8> = (0..PIECE).map(|i| (i % 251) as u8).collect();
        let files = [("a.mkv", vec![7; PIECE]), ("b.mkv", data.clone())];
        let info = test_torrent_of(&seed_dir, &files, PIECE);
        let session = |dir: &Path, upload: Option<u32>| {
            let o = SessionOptions {
                dht: None,
                disable_local_service_discovery: true,
                listen: Some(ListenerOptions {
                    mode: ListenerMode::TcpOnly,
                    listen_addr: (Ipv4Addr::LOCALHOST, 0).into(),
                    ipv4_only: true,
                    ..Default::default()
                }),
                connect: Some(librqbit::ConnectionOptions {
                    peer_opts: Some(librqbit::PeerConnectionOptions {
                        max_request_window: Some(crate::REQUEST_WINDOW),
                        ..Default::default()
                    }),
                    ..Default::default()
                }),
                ratelimits: LimitsConfig {
                    upload_bps: upload.and_then(std::num::NonZeroU32::new),
                    download_bps: None,
                },
                ..Default::default()
            };
            Session::new_with_opts(dir.to_path_buf(), o)
        };
        let add =
            |s: Arc<Session>, dir: &Path, only: Option<Vec<usize>>, peers: Vec<SocketAddr>| {
                let opts = AddTorrentOptions {
                    overwrite: true,
                    only_files: only,
                    output_folder: Some(dir.to_str().unwrap().into()),
                    initial_peers: Some(peers),
                    ..Default::default()
                };
                let add = AddTorrent::TorrentFileBytes(torrent_bytes(&info, &[]).into());
                async move {
                    let h = s.add_torrent(add, Some(opts)).await.unwrap();
                    let h = h.into_handle().unwrap();
                    h.wait_until_initialized().await.unwrap();
                    h
                }
            };
        let slow = session(&seed_dir, Some(SLOW)).await.unwrap();
        add(slow.clone(), &seed_dir, None, vec![]).await;
        let get = session(&get_dir, None).await.unwrap();
        let h = add(
            get.clone(),
            &get_dir,
            Some(vec![1]),
            vec![slow.listen_addr().unwrap()],
        )
        .await;
        let mut stream = h.clone().stream(1).await.unwrap();
        let read = tokio::spawn(async move {
            let mut b = vec![0u8; PIECE];
            stream.read_exact(&mut b).await.map(|_| b)
        });
        // the slow seed has the piece and sends it
        let said = || {
            let r = crate::stuck::Read {
                file: 1,
                at: 0,
                waited: 12,
            };
            let (span, flying) = (|f| span_of(&h, f), |p| in_flight(&h, p));
            crate::stuck::to_say(None, 0, || vec![r], span, flying)
        };
        let deadline = Instant::now() + Duration::from_secs(20);
        while h.live().map_or(0, |l| l.stats_snapshot().fetched_bytes) == 0 {
            assert!(Instant::now() < deadline, "the slow seed never sent");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let held = said().expect("in flight");
        assert_eq!((held.piece, held.waited, held.helpers), (1, 12, 0));
        assert!(!read.is_finished());

        // the fast one joins: it dials the bridge's side
        let fast = session(&seed_dir, None).await.unwrap();
        let t0 = Instant::now();
        add(
            fast.clone(),
            &seed_dir,
            None,
            vec![get.listen_addr().unwrap()],
        )
        .await;
        let got = tokio::time::timeout(Duration::from_secs(10), read).await;
        let got = got.expect("the piece stayed with the slow seed");
        assert!(got.unwrap().unwrap() == data, "its bytes");
        println!("the read had its piece {:?} after the join", t0.elapsed());
        assert_eq!(said(), None, "here");
        for s in [get, slow, fast] {
            s.stop().await;
        }
        let _ = std::fs::remove_dir_all(&d);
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
        // no info dict: not taken out, and not started either (it holds a refused tracker)
        assert!(
            reload.contains(
                "letneed=matchreload_made(due,||app.store.has_info(&hx)){Made::Reload=>true,\
                 Made::Leave=>false,Made::Refuse=>returnErr(refused_without_info(&app.store,id)),};"
            ),
            "reload_refused refuses without an info dict"
        );
        let upkeep = body_of(&code, "asyncfnrefresh_trackers(");
        assert!(
            upkeep.contains("reload_made(due,||app.store.info_ok(h.info_hash()))==Made::Reload;")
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

    /// Before 0.8.0 an add checked the public list whenever this request brought no usable
    /// tracker (`seen.usable(&trackers).is_empty()`): also for a private `.torrent`, and for a
    /// bare-hash add of a torrent whose stored trackers work. It follows a load's rule now.
    #[test]
    fn a_private_add_asks_no_public_tracker() {
        let u = "udp://tracker.example.org:1337/announce".to_string();
        let silent = "udp://silent.example.org:6969/announce".to_string();
        let seen = crate::trackers::Seen::knowing(&[&u]);
        let none: Vec<String> = vec![];
        // (stored, this add's trackers, private, asks)
        let rows = [
            (&none, &none, false, true),
            (&none, &vec![u.clone()], false, false),
            (&none, &vec![silent.clone()], false, true),
            (&vec![silent.clone()], &none, false, true),
            (&vec![u.clone()], &none, false, false), // asked before
            (&none, &none, true, false),             // asked before
            (&vec![u.clone()], &none, true, false),  // asked before
            (&none, &vec![silent.clone()], true, false), // asked before
        ];
        for (stored, given, private, asks) in rows {
            let row = format!("{stored:?} {given:?} private={private}");
            assert_eq!(
                add_asks_public(&seen, stored, given, private),
                asks,
                "{row}"
            );
        }
    }

    /// One learn path: what a check decided is remembered only in `trackers.rs` (`record_all`,
    /// with the time taken before the check), never by the bridge's other files.
    #[test]
    fn a_check_is_remembered_only_by_trackers() {
        for (file, _, code) in sources() {
            if file == "trackers.rs" {
                let record = body_of(&code, "fnrecord(&mutself,");
                assert!(record.starts_with("fnrecord("));
                for vis in ["pubfnrecord(", "pub(crate)fnrecord(", "pub(super)fnrecord("] {
                    assert!(!code.contains(vis), "{vis}");
                }
                continue;
            }
            assert!(!code.contains("Seen::record"), "{file}");
            assert!(!code.contains("seen.lock().unwrap().record("), "{file}");
            assert!(!code.contains(".unwrap().record(list"), "{file}");
        }
    }

    /// The process-wide public list is set only by `tracklist.rs` (0.8.0), and no test sets it (a
    /// test's own list is `with_public`, its thread only). The one fixed address and its host are
    /// named only there, and the ETag never reaches the log.
    #[test]
    fn the_public_list_is_set_only_by_the_tracker_list() {
        let mut named = 0;
        for (file, whole, code) in sources() {
            match file.as_str() {
                // the bare name, so an import under another name is caught too
                "trackers.rs" => {
                    assert_eq!(whole.matches("set_public").count(), 1, "defined only");
                    assert!(code.contains("pubfnset_public(p:Public){"));
                }
                "tracklist.rs" => {
                    assert_eq!(code.matches("set_public").count(), 1, "{file}");
                    assert_eq!(whole.matches("set_public").count(), 1, "not in its tests");
                    // a new list's names go to the check before any load, and a change of the
                    // setting sets the list at once
                    assert!(body_of(&code, "pubfnapply(app:&App){").contains(
                        "letnew=new_names(&crate::trackers::public_list(),p.list());\
                         crate::trackers::set_public(p);crate::store::ask_later(app,new);"
                    ));
                    assert!(body_of(&code, "pubfnset_on(app:&App,on:bool){").contains(
                        "ifl.on.swap(on,Ordering::Relaxed)!=on{apply(app);l.wake.notify_one();}"
                    ));
                    assert_eq!(code.matches("\"raw.githubusercontent.com\"").count(), 1);
                    assert_eq!(code.matches("ngosang/trackerslist").count(), 1);
                    for line in code.split("logln!(").skip(1) {
                        let args = &line[..line.find(");").unwrap_or(line.len())];
                        assert!(!args.contains("etag"), "{args}");
                    }
                    named += 1;
                }
                _ => {
                    // this scan names them itself: the store's own tests are left out
                    let whole = if file == "store" { &code } else { &whole };
                    assert!(!whole.contains("set_public"), "{file}");
                    assert!(!code.contains("raw.githubusercontent.com"), "{file}");
                    assert!(!code.contains("trackerslist"), "{file}");
                }
            }
        }
        assert_eq!(named, 1);
    }

    /// The tracker reload policy is `trackers::action` (its table test), and every site asks it:
    /// none writes out a rule of its own. The stream path no longer reads the paused flag itself
    /// (`At::BeforeStart` covers the states it did).
    #[test]
    fn every_tracker_reload_asks_the_policy() {
        let code = store_code();
        // each site asks with its own `At`, and no other
        for (sig, at) in [
            ("pub(super)fnrefused_reload_due(", "At::BeforeStart"),
            ("pubasyncfnreconcile(", "At::Start"),
            ("asyncfnpause_only(", "At::Upkeep"),
        ] {
            let body = body_of(&code, sig);
            assert!(body.contains("action("), "{sig}");
            assert!(body.contains(at), "{sig}: {at}");
            assert_eq!(
                body.matches("At::").count(),
                body.matches(at).count(),
                "{sig}: only {at}"
            );
        }
        // a pause wakes upkeep for anything but `Leave` (a `Later` included)
        let pause = body_of(&code, "asyncfnpause_only(");
        assert!(pause.contains("action(need,Run::Paused,readers,at)!=crate::trackers::Act::Leave"));
        assert!(body_of(&code, "asyncfnrefresh_trackers(")
            .contains("letrun=run_of(h);letact=crate::trackers::action(r,run,readers,at);"));
        // the reloads of a woken pass wait for the last round of asks
        let upkeep = body_of(&code, "pubasyncfntracker_upkeep(");
        assert!(upkeep.contains(
            "letleft=ask_trackers(&app,&ask).await;\
                                 letmore=refresh_after(left)&&refresh_trackers(&app,At::Upkeep).await;"
        ));
        let reload = body_of(&code, "pubasyncfnreload_refused(");
        assert!(reload.contains("letdue=refused_reload_due(app,&h,own);"));
        assert!(!reload.contains("At::"));
        let due = body_of(&code, "pub(super)fnrefused_reload_due(");
        assert!(!due.contains("==crate::trackers::Reload::Refused)"));
        // the pre-roll asks the same question, and reloads nothing itself
        let pre = body_of(&code, "fnwith_preroll(");
        assert!(pre.contains("refused_reload_due(app,h,None)"));
        assert!(!pre.contains("reload_refused(") && !pre.contains("take_out("));
        let api = sources()
            .into_iter()
            .find(|(n, ..)| n == "api.rs")
            .unwrap()
            .2;
        let stream = body_of(&api, "asyncfnstream_handle(");
        assert!(stream.contains("store::reload_refused(app,h,Some(idx))"));
        assert!(!stream.contains("is_paused"));
    }

    /// Stream health: what a run measured goes into the index at a pause (only once it fetched),
    /// the live record wins over the stored one, and `pause` is where it is kept.
    #[test]
    fn a_pause_keeps_what_the_run_measured() {
        let d = std::env::temp_dir().join(format!("mote-seen-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let store = test_store(&d);
        let id = Id20::from_str(H).unwrap();
        store
            .index
            .lock()
            .unwrap()
            .torrents
            .insert(H.into(), entry(vec![file(Mode::Stream, false, false)]));
        store.keep_seen(id);
        assert_eq!(store.entry(H).unwrap().seen, None, "nothing measured");
        assert_eq!(store.health_own(id, 50), None);
        {
            let mut rt = store.runtime.lock().unwrap();
            let r = rt.entry(id).or_default();
            for k in 0..=5u64 {
                r.obs.fold(k * 2000, k * 2_000_000, 9, 40);
            }
        }
        let live = store.health_own(id, 50).unwrap();
        assert_eq!(
            live,
            (
                crate::health::Seen {
                    at: 40,
                    peak: 1_000_000,
                    peers: 9,
                    secs: 10
                },
                10
            )
        );
        store.keep_seen(id);
        assert_eq!(store.entry(H).unwrap().seen, Some(live.0));
        store.forget_runtime(id, Gone::Torrent);
        assert_eq!(
            store.health_own(id, 100),
            Some((live.0, 60)),
            "then from the index"
        );
        let _ = std::fs::remove_dir_all(&d);
        let code = store_code();
        // `pause` and the exit's `pause_all` both go through `pause_only`
        let pause = body_of(&code, "pub(super)asyncfnpause(");
        assert!(pause.contains("pause_only(app,h).await"));
        let only = body_of(&code, "asyncfnpause_only(");
        assert!(only.contains("app.store.keep_seen(h.info_hash());"));
        let tick = body_of(&code, "pubasyncfntick(");
        assert!(tick.contains("observe_health(app,&ids);"));
        // what other Motes brought is never the swarm's
        let obs = body_of(&code, "fnobserve_health(");
        assert!(
            obs.contains(".then(||crate::peers::lender_bytes(&h)).flatten().map(|b|b.0);"),
            "{obs}"
        );
        assert!(obs.contains(".motes.swarm(fetched,lent)"), "{obs}");
    }

    /// Option B (3.5): a handle ran in this run once `pause` saw it stop; memory only, so no handle
    /// counts as having run at start-up. `pause` notes it after its own wake decision, which
    /// therefore never wakes upkeep for public trackers alone.
    #[test]
    fn a_pause_notes_that_the_handle_ran() {
        let d = std::env::temp_dir().join(format!("mote-ran-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let store = test_store(&d);
        let id = Id20::from_str(H).unwrap();
        assert!(!store.ran(id), "nothing ran at start-up");
        store.note_ran(id);
        assert!(store.ran(id));
        store.note_private(id, false);
        assert!(store.ran(id), "the rest of the record leaves it");
        let _ = std::fs::remove_dir_all(&d);
        let code = store_code();
        let pause = body_of(&code, "asyncfnpause_only(");
        let wake = pause
            .find("action(need,Run::Paused,readers,at)!=crate::trackers::Act::Leave")
            .unwrap();
        let ran = pause.find("app.store.note_ran(h.info_hash());").unwrap();
        assert!(wake < ran, "noted after the wake decision");
        assert_eq!(
            code.matches(".note_ran(").count(),
            1,
            "only a pause notes it"
        );
        // every reload decision reads it: `reload_of` and the upkeep pass
        assert!(body_of(&code, "pub(super)fnreload_of(").contains("app.store.ran(h.info_hash())"));
        assert!(body_of(&code, "asyncfnrefresh_trackers(").contains("app.store.ran(h.info_hash())"));
    }

    /// The union's glue (0.8.0), by the sources: `held` splits a load at its own part, a request
    /// waiting on a load asks `ask_first`, only `Seen::session` makes the union, and the check of
    /// every stored list asks the public list first.
    #[test]
    fn the_union_is_made_in_one_place() {
        let all = sources();
        let trackers = &all.iter().find(|(n, ..)| n == "trackers.rs").unwrap().2;
        let held = body_of(trackers, "fnheld(k:&Known,");
        assert!(held.contains("split_at(load.own"));
        assert!(body_of(trackers, "pubfnview_with(").contains("held(k,h,stored,&load,ran)"));
        assert!(body_of(trackers, "pubasyncfnlearn_for_load<").contains(".ask_first("));
        assert!(body_of(trackers, "pubasyncfnlearn_for_loads<").contains(".ask_first("));
        let session = body_of(trackers, "pubfnsession(");
        assert!(session.contains("ifprivate{return(own,false);}"));
        assert!(session.contains("with_fallback(own,self.usable(public))"));
        assert_eq!(
            trackers.matches("with_fallback(").count(),
            2,
            "its definition and session"
        );
        for (file, _, code) in &all {
            if file != "trackers.rs" {
                assert!(!code.contains("with_fallback("), "{file}");
            }
        }
        let code = store_code();
        let recheck = body_of(&code, "pub(super)asyncfnrecheck_trackers(");
        assert!(recheck.contains("std::iter::once(crate::trackers::public_list()).chain(lists)"));
        assert!(recheck.contains("verdicts.iter().skip(1)"));
        assert!(body_of(&code, "fnadd_asks_public(").contains(".must_wait_for_public("));
        let public = body_of(&code, "asyncfnpublic_trackers(");
        assert!(public.contains(".must_wait_for_public(&[],false,&public);ifwait{"));
        assert!(body_of(&code, "pubasyncfnadd(").contains("given=public_trackers(app).await;"));
    }

    /// S4: what this run holds about a torrent goes with it. Before 0.8.0 the bytes fetched
    /// earlier stayed (a torrent forgotten and added again showed its old `fromPeers`), and the
    /// branches for a torrent not in the index and `--no-cache` left some of the rest.
    #[test]
    fn forgetting_a_torrent_forgets_everything_this_run_knew() {
        let d = std::env::temp_dir().join(format!("mote-forget-rt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let store = test_store(&d);
        let id = Id20::from_str(H).unwrap();
        let other = Id20::from_str("0000000000000000000000000000000000000001").unwrap();
        let t0 = std::time::Instant::now();
        let fill = |store: &Store| {
            store.note_private(id, true);
            store.set_fetched_base(id, 7);
            store.set_fetched_base(other, 3);
            store.note_ran(id);
            store.note_ran(other);
            store
                .runtime
                .lock()
                .unwrap()
                .get_mut(&id)
                .unwrap()
                .recounted = Some(5);
            store
                .runtime
                .lock()
                .unwrap()
                .get_mut(&id)
                .unwrap()
                .held_said = Some(6);
            let mut r = store.retry.lock().unwrap();
            for k in [H.to_string(), format!("{H}/0"), load_key(H)] {
                r.record(&k, t0);
            }
            drop(r);
            store.unloaded.lock().unwrap().insert(
                H.into(),
                Removed {
                    hx: H.into(),
                    resume: None,
                },
            );
            store.stopped.lock().unwrap().insert((H.into(), 0));
            store.stopped.lock().unwrap().insert((hex(other), 0));
            store.activity(id, 0);
        };
        let retried = |store: &Store| {
            let r = store.retry.lock().unwrap();
            [H.to_string(), format!("{H}/0"), load_key(H)]
                .iter()
                .any(|k| !r.ready(k, t0))
        };
        let record = |store: &Store| store.runtime.lock().unwrap().get(&id).copied();

        fill(&store);
        store.forget_runtime(id, Gone::Data);
        assert!(!retried(&store), "its data: the backoffs go");
        assert!(store.unloaded.lock().unwrap().is_empty());
        assert_eq!(
            record(&store),
            Some(Runtime {
                private: Some(true),
                fetched_base: 7,
                said_no_info: false,
                ran: false,
                recounted: Some(5),
                held_said: Some(6),
                obs: Default::default(),
                motes: Default::default(),
            }),
            "the info dict and the entry stay: so does the record (not that its handle ran)"
        );
        assert!(!store.ran(id));
        assert!(store.stopped.lock().unwrap().contains(&(H.into(), 0)));

        fill(&store);
        store.forget_runtime(id, Gone::Torrent);
        assert!(!retried(&store));
        assert!(store.unloaded.lock().unwrap().is_empty());
        assert_eq!(record(&store), None, "fromPeers starts again at 0");
        assert!(!store.ran(id));
        assert!(store.ran(other), "another torrent's handle still ran");
        assert!(!store.stopped.lock().unwrap().contains(&(H.into(), 0)));
        assert!(!store.activity.lock().unwrap().contains_key(&(id, 0)));
        // another torrent keeps everything
        assert!(store.runtime.lock().unwrap().contains_key(&other));
        assert!(store.stopped.lock().unwrap().contains(&(hex(other), 0)));

        // a file still being read keeps its count until the read ends
        fill(&store);
        let reading = store.activity(id, 1);
        reading.readers.fetch_add(1, Ordering::SeqCst);
        store.forget_runtime(id, Gone::Torrent);
        assert!(store.activity.lock().unwrap().contains_key(&(id, 1)));
        assert!(!store.activity.lock().unwrap().contains_key(&(id, 0)));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Whoever adds a field to `Store` decides here whether `forget_runtime` clears it: the
    /// pattern names every field, so a new one does not compile until it is listed.
    #[test]
    fn every_store_field_is_looked_at_on_forget() {
        let d = std::env::temp_dir().join(format!("mote-fields-{}", std::process::id()));
        let store = test_store(&d);
        let Store {
            // per torrent, cleared by `forget_runtime`
            runtime: _,
            retry: _,
            unloaded: _,
            prerolls: _,
            stopped: _,
            activity: _,
            // the index and its entry: `forget` removes the entry itself
            index: _,
            file: _,
            // per tracker URL, not per torrent: stays for the run
            seen: _,
            to_ask: _,
            upkeep: _,
            // per resolve, ended by its guard
            resolving: _,
            next_resolve: _,
            // per file, swept every tick (`refresh_downloads`)
            rates: _,
            // not per torrent: set and cleared within one tick
            tick_pick: _,
            // per file, settled by `cancel_copies` before the data goes, or by the tick
            copies: _,
            // bridge-wide, nothing of one torrent
            copy_slots: _,
            // per file, swept every tick once no player has it open
            ending: _,
            // per torrent, ended by its own task, which writes nothing for one that left
            saves: _,
            // not per torrent
            exiting: _,
            dirs: _,
            persistent: _,
            limit: _,
            ops: _,
        } = &store;
    }

    /// A loaded torrent's `private` comes from its handle; one not loaded, from what this run
    /// noted, else from its info dict, read once.
    #[test]
    fn a_loaded_torrents_privacy_is_not_read_from_disk() {
        let d = std::env::temp_dir().join(format!("mote-private-of-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let store = test_store(&d);
        let id = Id20::from_str(H).unwrap();
        // no info dict, nothing noted: private (no fallback), and nothing remembered
        assert!(store.private_from(None, id));
        assert_eq!(store.runtime.lock().unwrap().get(&id), None);
        // loaded: the handle says, whatever is on disk or noted
        assert!(!store.private_from(Some(false), id));
        store.note_private(id, true);
        assert!(!store.private_from(Some(false), id));
        // noted, no info dict: what was noted
        assert!(store.private_from(None, id));
        store.note_private(id, false);
        assert!(!store.private_from(None, id));

        // read once from the info dict, then remembered
        let public = b"d6:lengthi1e4:name1:x12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaae";
        let pid = parse_info(public).unwrap().hash;
        assert!(store.private_from(None, pid), "nothing on disk yet");
        std::fs::create_dir_all(store.info_path(&hex(pid)).parent().unwrap()).unwrap();
        std::fs::write(store.info_path(&hex(pid)), public).unwrap();
        assert!(!store.private_from(None, pid));
        std::fs::remove_file(store.info_path(&hex(pid))).unwrap();
        assert!(!store.private_from(None, pid), "remembered");
        // another torrent's info dict under this name counts as unreadable
        let other = Id20::from_str("0000000000000000000000000000000000000001").unwrap();
        std::fs::write(store.info_path(&hex(other)), public).unwrap();
        assert!(store.private_from(None, other));
        assert_eq!(store.runtime.lock().unwrap().get(&other), None);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// `GET /state` reads each torrent's bitfield once (`file_bytes`, through `progress_of`) for
    /// both what the cache holds and the torrent's own answer. By the sources.
    #[test]
    fn the_state_reads_each_torrents_pieces_once() {
        let code = store_code();
        let state = body_of(&code, "pubfnstate_json(");
        assert_eq!(state.matches("progress_of(").count(), 1, "{state}");
        for no in ["progress(", "file_bytes(", "cached_bytes(", "torrent_json("] {
            assert!(!state.contains(no), "{no}");
        }
        assert_eq!(state.matches(".entry(").count(), 1, "its entry once too");
        assert!(state.contains("used+=cached_of(&p.0,&e);"));
        assert!(state.contains("torrents.push(torrent_json_of(app,&hx,&e,h.as_ref(),p));"));
        let json = body_of(&code, "fntorrent_json(");
        assert!(json
            .contains("Some(torrent_json_of(app,hx,&e,h.as_ref(),progress_of(app,h.as_ref()),))"));
        let cached = body_of(&code, "fncached_bytes(");
        assert!(cached.contains("cached_of(&progress(app,id).0,e)"));
    }

    /// What the cache holds of a torrent: its files' verified bytes, a kept file's none (it is
    /// read from the keep directory; its cache copy is only librqbit's shadow).
    #[test]
    fn a_kept_file_holds_nothing_in_the_cache() {
        let e = entry(vec![
            file(Mode::Stream, false, false),
            file(Mode::Keep, false, true),
            file(Mode::Keep, false, false),
        ]);
        assert_eq!(cached_of(&[3, 10, 5], &e), 8);
        assert_eq!(cached_of(&[], &e), 0, "not loaded");
        assert_eq!(
            cached_of(&[3, 10, 5, 7], &e),
            15,
            "a file the index lacks counts"
        );
    }

    /// The source scans for the per-torrent record: the disk read for `private` and the fallback
    /// map are gone.
    #[test]
    fn privacy_and_the_fallback_flag_are_read_off_the_handle() {
        let gone = [
            concat!("stored_", "private"),
            concat!(".fallback", ".lock()"),
        ];
        for (file, _, code) in sources() {
            for g in gone {
                assert!(!code.contains(g), "{g} in {file}");
            }
        }
        let code = store_code();
        let json = body_of(&code, "fntorrent_json_of(");
        assert!(json.contains("fallback_in_use(&handle_trackers(h),&e.trackers)"));
        assert!(json.contains("public_in_use(&handle_trackers(h),&e.trackers)"));
        assert!(json.contains("\"publicTrackers\":public_trackers,"));
        let reload_of = body_of(&code, "pub(super)fnreload_of(");
        assert!(reload_of.contains("letprivate=handle_private(h);"));
    }

    /// Stream health decides privacy here for every hash of `POST /health`: a torrent in the index
    /// with `private=1` in its info dict, or with no readable info dict, is private and offers no
    /// trackers of its own; a public one offers its usable ones; one not in the index is unknown.
    /// The route takes `private` from it, and the DHT sample skips a private one.
    #[test]
    fn stream_health_knows_a_private_torrent_from_its_info_dict() {
        let d = std::env::temp_dir().join(format!("mote-health-ask-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let store = test_store(&d);
        let private =
            b"d6:lengthi1e4:name1:x12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaa7:privatei1ee";
        let public = b"d6:lengthi1e4:name1:y12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaae";
        let own = "udp://own.example.org:1337/announce".to_string();
        let mut ids = Vec::new();
        for info in [&private[..], &public[..]] {
            let id = parse_info(info).unwrap().hash;
            std::fs::create_dir_all(store.info_path(&hex(id)).parent().unwrap()).unwrap();
            std::fs::write(store.info_path(&hex(id)), info).unwrap();
            let mut e = entry(vec![file(Mode::Stream, false, false)]);
            e.trackers = vec![own.clone()];
            store.index.lock().unwrap().torrents.insert(hex(id), e);
            ids.push(id);
        }
        store.seen.lock().unwrap().mark_usable(&own);
        assert_eq!(store.health_ask_from(None, ids[0]), Some((true, vec![])));
        assert_eq!(
            store.health_ask_from(None, ids[1]),
            Some((false, vec![own.clone()]))
        );
        // in the index, its info dict unreadable: private
        let blind = Id20::from_str("0000000000000000000000000000000000000002").unwrap();
        let mut e = entry(vec![file(Mode::Stream, false, false)]);
        e.trackers = vec![own.clone()];
        store.index.lock().unwrap().torrents.insert(hex(blind), e);
        assert_eq!(store.health_ask_from(None, blind), Some((true, vec![])));
        // a loaded handle says private: so it is
        assert_eq!(
            store.health_ask_from(Some(true), ids[1]).map(|x| x.0),
            Some(true)
        );
        // not in the index: unknown
        let stranger = Id20::from_str("0000000000000000000000000000000000000003").unwrap();
        assert_eq!(store.health_ask_from(None, stranger), None);
        let _ = std::fs::remove_dir_all(&d);
        // the route takes privacy from here, and passes it to the round and the DHT sample
        let api = sources()
            .into_iter()
            .find(|(n, ..)| n == "api.rs")
            .unwrap()
            .2;
        let route = body_of(&api, "asyncfnhealth(State(app):S,body:Bytes)");
        assert!(
            route.contains("health_ask_of(*x,app.store.health_ask(&app.session,Id20::new(*x)))")
        );
        assert!(route.contains("health_dht_wanted(req.deep,dht_on,&asks)"));
        assert!(route.contains("app.health.check(&asks,&public)"));
        assert!(route.contains("app.health.admit(&body,started)"));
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

    /// A reader that answers from a script: `None` is not ready yet, `Some` bytes are read.
    struct Script(std::collections::VecDeque<Option<Vec<u8>>>);

    impl AsyncRead for Script {
        fn poll_read(
            mut self: Pin<&mut Self>,
            _cx: &mut Context<'_>,
            buf: &mut ReadBuf<'_>,
        ) -> Poll<std::io::Result<()>> {
            match self.0.pop_front() {
                Some(None) => Poll::Pending,
                Some(Some(b)) => {
                    buf.put_slice(&b);
                    Poll::Ready(Ok(()))
                }
                None => Poll::Ready(Ok(())),
            }
        }
    }

    fn script(steps: &[Option<&[u8]>]) -> Script {
        Script(steps.iter().map(|x| x.map(<[u8]>::to_vec)).collect())
    }

    /// One poll of `r`: pending, or how many bytes it read.
    fn poll_once(r: &mut (impl AsyncRead + Unpin)) -> Poll<usize> {
        let mut b = [0u8; 64];
        let mut rb = ReadBuf::new(&mut b);
        let mut cx = Context::from_waker(std::task::Waker::noop());
        match Pin::new(r).poll_read(&mut cx, &mut rb) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(x) => {
                x.unwrap();
                Poll::Ready(rb.filled().len())
            }
        }
    }

    /// Where a player's read waits (the page's words, the `Held:` line): set while it waits, taken out when its
    /// bytes come or it ends, and only its own (another read may wait elsewhere in the file).
    #[test]
    fn a_players_read_says_where_it_waits() {
        let act = Arc::new(Activity::default());
        let w = || act.oldest_wait();
        let mut a = Tracked::new(
            script(&[None, None, Some(b"abcd"), None, Some(b"ef")]),
            act.clone(),
            false,
            100,
        );
        assert_eq!(w(), None, "not before it waits");
        assert!(poll_once(&mut a).is_pending());
        assert!(w().is_some_and(|(at, since)| at == 100 && since > 0));
        act.wait_begin(a.read, 100, 1); // as if it had begun waiting at 1
        assert!(poll_once(&mut a).is_pending());
        assert_eq!(w(), Some((100, 1)), "the same place: the same wait");
        assert_eq!(poll_once(&mut a), Poll::Ready(4));
        assert_eq!(w(), None, "its bytes came");
        assert!(poll_once(&mut a).is_pending());
        assert!(
            w().is_some_and(|(at, since)| at == 104 && since > 1),
            "four bytes on, a new wait"
        );
        // another read waits elsewhere: this one's bytes leave it
        act.wait_begin(u64::MAX, 500, 2);
        assert_eq!(poll_once(&mut a), Poll::Ready(2));
        assert_eq!(w(), Some((500, 2)));
        // a read that ends while it waits takes out its own, not another's
        let mut b = Tracked::new(script(&[None]), act.clone(), false, 7);
        assert!(poll_once(&mut b).is_pending());
        assert_eq!(w(), Some((500, 2)), "the older wait");
        drop(b);
        act.wait_end(u64::MAX);
        assert_eq!(w(), None);
        let mut c = Tracked::new(script(&[None]), act.clone(), false, 9);
        assert!(poll_once(&mut c).is_pending());
        drop(c);
        assert_eq!(w(), None, "its end took it out");
        // a peek and a kept file never wait on a piece
        let mut p = Tracked::new_peek(script(&[None]), act.clone(), false);
        assert!(poll_once(&mut p).is_pending());
        assert_eq!(w(), None, "a peek");
        let mut k = Tracked::new(script(&[None]), act.clone(), true, 3);
        assert!(poll_once(&mut k).is_pending());
        assert_eq!(w(), None, "a kept file");
        drop(a);
    }

    /// Two players of one file. librqbit wakes a waiting stream only when its own piece completes, so
    /// the first read is never polled again while it waits: the second one's bytes and its end must
    /// leave the first one's wait, from when it began, where the tick looks.
    #[test]
    fn a_second_read_does_not_hide_the_first_ones_wait() {
        let act = Arc::new(Activity::default());
        let mut a = Tracked::new(script(&[None]), act.clone(), false, 100);
        assert!(poll_once(&mut a).is_pending());
        act.wait_begin(a.read, 100, 5); // as if it had begun waiting at 5
        let mut b = Tracked::new(script(&[None, Some(b"xy")]), act.clone(), false, 900);
        assert!(poll_once(&mut b).is_pending());
        assert_eq!(act.oldest_wait(), Some((100, 5)), "a waited longer");
        assert_eq!(poll_once(&mut b), Poll::Ready(2));
        drop(b);
        assert_eq!(
            act.oldest_wait(),
            Some((100, 5)),
            "a's wait, never polled again"
        );
        drop(a);
        assert_eq!(act.oldest_wait(), None);
    }

    /// A read that got bytes and waits again further on waits from then, not from its first wait.
    #[test]
    fn a_read_that_moved_on_waits_from_its_new_place() {
        let act = Arc::new(Activity::default());
        let mut a = Tracked::new(script(&[None, Some(b"xy"), None]), act.clone(), false, 100);
        assert!(poll_once(&mut a).is_pending());
        act.wait_begin(a.read, 100, 5); // as if it had begun waiting at 5
        assert_eq!(poll_once(&mut a), Poll::Ready(2));
        assert!(poll_once(&mut a).is_pending());
        assert!(act
            .oldest_wait()
            .is_some_and(|(at, since)| at == 102 && since > 5));
        assert_eq!(act.waits().len(), 1, "one entry a read");
    }

    /// The page's "waiting for one piece": whole seconds the longest wait of a player's read lasted,
    /// 0 when none waits.
    #[test]
    fn serving_says_how_long_a_read_waits() {
        let d = std::env::temp_dir().join(format!("mote-serving-{}", std::process::id()));
        let store = test_store(&d);
        let id = Id20::from_str(H).unwrap();
        let a = store.activity(id, 0);
        a.readers.fetch_add(1, Ordering::SeqCst);
        let waited = |s: &Store| s.serving(id)["0"]["waited"].clone();
        assert_eq!(waited(&store), json!(0));
        a.wait_begin(1, 5, now() - 7);
        a.wait_begin(2, 9, now() - 3);
        assert_eq!(waited(&store), json!(7));
        a.wait_end(1);
        assert_eq!(waited(&store), json!(3));
        a.wait_end(2);
        assert_eq!(waited(&store), json!(0));
    }

    #[test]
    fn a_requests_own_opening_does_not_keep_its_handle_from_a_reload() {
        let d = std::env::temp_dir().join(format!("mote-store-besides-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let dirs = Dirs {
            data: d.clone(),
            cache: d.join("cache"),
            keep: d.join("keep"),
            engine: d.join("cache"),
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

    /// A torrent of three 16 KiB pieces in `store`'s cache, its info dict stored, its pieces in
    /// the `.bitv` as `bitv` says, and in the index with `cached`. -> its hash, info dict
    fn lent_torrent(store: &Store, d: &Path, bitv: u8, cached: bool) -> (Id20, Vec<u8>) {
        let a: Vec<u8> = (0..40_000).map(|i| (i % 253) as u8).collect();
        let probe = test_torrent(d, &[("a.bin", a.clone())]);
        let id = librqbit::torrent_from_bytes(&torrent_bytes(&probe, &[]))
            .unwrap()
            .info_hash;
        let hx = hex(id);
        let out = store.torrent_dir(&hx);
        std::fs::create_dir_all(&out).unwrap();
        let info = test_torrent(&out, &[("a.bin", a)]);
        let at = store.info_path(&hx);
        std::fs::create_dir_all(at.parent().unwrap()).unwrap();
        std::fs::write(&at, &info).unwrap();
        std::fs::create_dir_all(store.dirs.cache.join(crate::SESSION_DIR)).unwrap();
        put_resume(&store.dirs.cache, &hx, &[bitv]).unwrap();
        let mut e = entry(vec![FileEntry {
            path: "a.bin".into(),
            length: 40_000,
            mode: Mode::Stream,
            kept: None,
            held: false,
            watched: None,
        }]);
        e.cached = cached;
        store.index.lock().unwrap().torrents.insert(hx, e);
        (id, info)
    }

    /// `Lending` against a real `Store`: what the index says decides, `cached` false lends nothing
    /// from the cache, and what the session says (`loaded`) is passed on as it is.
    #[test]
    fn lending_reads_the_index_and_lends_nothing_from_a_cache_it_says_is_empty() {
        use crate::relay_host::{layout, read_have, read_piece};
        let d = std::env::temp_dir().join(format!("mote-lend-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let store = test_store(&d);
        let (id, info) = lent_torrent(&store, &d, 0xe0, true);
        let l = layout(&info, id).unwrap();
        let h = held_in(&store, id, |_| None).unwrap();
        assert!(h.cached);
        for i in 0..3 {
            assert!(read_piece(&h, &l, i).is_some(), "{i}");
        }
        assert!(
            held_in(&store, Id20::new([1; 20]), |_| None).is_none(),
            "not in the index"
        );
        let checking = held_in(&store, id, |_| Some(None)).unwrap();
        assert_eq!(checking.loaded, Some(None));
        assert_eq!(
            read_piece(&checking, &l, 0),
            None,
            "while librqbit checks it"
        );
        store
            .index
            .lock()
            .unwrap()
            .torrents
            .get_mut(&hex(id))
            .unwrap()
            .cached = false;
        let h = held_in(&store, id, |_| None).unwrap();
        assert!(!h.cached);
        assert_eq!(
            read_piece(&h, &l, 0),
            None,
            "the index says the cache holds none"
        );
        let have = crate::relay::have_ok(&read_have(&h, &l, &[0; 8]).unwrap(), &l.g).unwrap();
        assert_eq!(have.bits, vec![0]);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Against a real librqbit session (Linux in CI only): a loaded torrent is lent by librqbit's
    /// own bitfield (`session_bits`), not by a stale `.bitv` that says it holds nothing.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_loaded_torrent_is_lent_by_librqbits_bitfield() {
        use crate::relay_host::{layout, read_piece};
        let d = std::env::temp_dir().join(format!("mote-lend-live-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let store = test_store(&d);
        let (id, info) = lent_torrent(&store, &d, 0, true);
        let l = layout(&info, id).unwrap();
        assert_eq!(
            read_piece(&held_in(&store, id, |_| None).unwrap(), &l, 0),
            None,
            "the stale file"
        );
        // librqbit would resume from that file: without it, it checks the data and finds it whole
        std::fs::remove_file(resume_path(&d, &hex(id))).unwrap();
        let session = test_session(&d, None).await;
        let h = test_add(&session, &store.torrent_dir(&hex(id)), &info).await;
        h.wait_until_initialized().await.unwrap();
        let bits = session_bits(&session, id);
        assert_eq!(bits, Some(Some(vec![0xe0])), "checked whole");
        put_resume(&d, &hex(id), &[0]).unwrap();
        let held = held_in(&store, id, |id| session_bits(&session, id)).unwrap();
        for i in 0..3 {
            assert!(read_piece(&held, &l, i).is_some(), "{i}");
        }
        assert_eq!(
            session_bits(&session, Id20::new([1; 20])),
            None,
            "not loaded"
        );
        session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }
}
