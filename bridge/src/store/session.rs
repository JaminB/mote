use super::*;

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

/// Pauses a running torrent (under `ops`, from `apply`); the pieces librqbit has not written yet go
/// to its resume file from a task of its own (`save_later`): making their data durable can take a
/// busy disk many seconds, and nothing holds `ops` for that.
pub(super) async fn pause(app: &App, h: &Handle) {
    if pause_only(app, h).await {
        save_later(&app.session, &app.store, h, sync_file);
    }
}

/// `pause` without the write: at exit (`pause_all`, without `ops`), where `flush_at_exit` writes
/// them all once the session stopped.
async fn pause_only(app: &App, h: &Handle) -> bool {
    let f = app.store.fetched(h);
    let paused = app.session.pause(h).await.is_ok();
    if paused {
        app.store.set_fetched_base(h.info_hash(), f);
        app.store.keep_seen(h.info_hash());
        // librqbit cannot change a loaded torrent's trackers: one whose trackers changed while it
        // ran gets them now that it stopped (`tracker_upkeep` loads it again).
        if let Some(e) = app.store.entry(&hex(h.info_hash())) {
            let need = reload_of(app, h, &e.trackers);
            let readers = app.store.any_readers(h.info_hash());
            let at = crate::trackers::At::Upkeep;
            if crate::trackers::action(need, Run::Paused, readers, at)
                != crate::trackers::Act::Leave
            {
                app.store.upkeep.notify_one();
            }
        }
        // After the wake decision, so the first pause wakes nothing for public trackers alone (a
        // later one, `ran` already set, may): the next pass loads it again once if it holds none of
        // them (`Held::public_due`).
        app.store.note_ran(h.info_hash());
    }
    paused
}

/// Takes a torrent out of the session and deletes its data (evicted, deleted, or dropped with
/// `--no-cache`). One whose data stays is taken out by `take_out`.
pub(super) async fn drop_from_session(app: &App, id: Id20) {
    app.store.drop_prerolls(id);
    app.pull.let_go(&id.0);
    if let Some(h) = app.session.get(TorrentIdOrHash::Hash(id)) {
        let f = app.store.fetched(&h);
        app.store.set_fetched_base(id, f);
        if let Err(e) = app.session.delete(TorrentIdOrHash::Hash(id), true).await {
            elogln!(
                "cache: removing {}: {}",
                hex(id),
                crate::log::no_paths(&format!("{e:#}"))
            );
        }
    }
}

/// What a torrent taken out of the session (`take_out`) keeps of its verified pieces.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Resume {
    /// What librqbit holds of them (`resume_data`), of a paused one only those whose data is known to
    /// be on disk (`Saves::durable`: all of them once its save ended); else its resume file on disk,
    /// read before the delete takes it (`resume_source`): while it still checks, or after an error.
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
pub(super) struct Removed {
    pub(super) hx: String,
    pub(super) resume: Option<Vec<u8>>,
}

/// Takes a torrent out of the session, its data left where it is: the only caller of
/// `session.delete(_, false)` (a test keeps it so). With `Resume::Keep` its verified pieces are
/// taken first, for the `Removed` finisher to put back. The caller holds `ops`.
pub(super) async fn take_out(
    session: &Arc<librqbit::Session>,
    store: &Store,
    id: Id20,
    resume: Resume,
) -> Removed {
    // a pre-roll's stream holds the old handle: let go before it leaves the session
    store.drop_prerolls(id);
    let resume = match resume {
        Resume::Keep => {
            let dump = resume_data(session, id);
            let h = session.get(TorrentIdOrHash::Hash(id));
            let file = || read_resume(&resume_path(&store.dirs.engine, &hex(id)));
            match (dump, h) {
                (Some(d), Some(h)) if run_of(&h) == Run::Paused => {
                    // a file that cannot be read says nothing of the pieces it claims: what was
                    // synced alone would drop them all, so the next load checks every piece
                    file().ok().and_then(|f| store.saves.durable(&h, f, d))
                }
                // A running one's memory is newer than its file, and its last pieces may not be on
                // disk yet: kept as librqbit's own writes keep them, or each reload while it
                // fetches would fetch up to 16 MiB again.
                (Some(d), _) => Some(d),
                // None in memory (checking, or in error): the file librqbit last wrote, which the
                // delete below removes.
                (None, h) => h
                    .and_then(|h| h.with_metadata(|m| m.lengths().piece_bitfield_bytes()).ok())
                    .and_then(|len| resume_source(None, file().ok().flatten(), len)),
            }
        }
        Resume::Discard => None,
    };
    if let Some(h) = session.get(TorrentIdOrHash::Hash(id)) {
        let f = store.fetched(&h);
        store.set_fetched_base(id, f);
        if let Err(e) = session.delete(TorrentIdOrHash::Hash(id), false).await {
            elogln!(
                "cache: removing {}: {}",
                hex(id),
                crate::log::no_paths(&format!("{e:#}"))
            );
        } else {
            let held = session.get(TorrentIdOrHash::Hash(id)).is_some();
            drop_shadows(store, &h, resume.as_deref(), held);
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
    pub(super) async fn park(self, cache: &Path, unloaded: &Mutex<HashMap<String, Removed>>) {
        if let Err(err) = self.put(cache).await {
            elogln!("cache: resume data of {}: {err}", self.hx);
            unloaded.lock().unwrap().insert(self.hx.clone(), self);
        }
    }

    /// Loaded again at once (paused), its verified pieces put back first; librqbit still checks
    /// a sample of them. Not loaded at all while its pieces cannot be put back (the load would hash
    /// every byte). Either failure leaves it in `Store::unloaded`, for `tick` to try again; a load
    /// that failed leaves its pieces parked on disk for that.
    pub(super) async fn load(self, app: &App) -> Result<Handle, Fail> {
        let hx = self.hx.clone();
        let load = ensure_loaded(app, &hx, true, vec![]);
        match self.load_by(&app.store.dirs.engine, load).await {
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
    pub(super) async fn load_by<T, E>(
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
    pub(super) fn discard(self) {}
}

/// A `Removed::load_by` that did not load: what is left of the torrent to load again.
#[derive(Debug)]
pub(super) enum Unloaded<E> {
    /// Its pieces could not be put back (still in memory, here); nothing was loaded.
    NotPut(Removed, std::io::Error),
    /// The load failed; its pieces wait on disk.
    Failed(Removed, E),
}

/// The pieces a torrent taken out keeps (`Resume::Keep`): what librqbit holds in memory, else its
/// resume file as read from disk, if it is as long as this torrent's bitfield (`expected_len`
/// bytes; another length is librqbit's own "full check" anyway). A file on disk is never newer than
/// memory: librqbit sets a piece only after hashing it, writes the file every 16 MiB of pieces and
/// when a selection finishes (the bridge after a pause, `save_later`, and at exit, `flush_all`), and
/// never clears a piece while it runs, so a stale file only lacks pieces. One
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
pub(super) fn resume_data(session: &Arc<librqbit::Session>, id: Id20) -> Option<Vec<u8>> {
    librqbit::Api::new(session.clone(), None)
        .api_dump_haves(TorrentIdOrHash::Hash(id))
        .ok()
        .map(|(have, _)| have.as_raw_slice().to_vec())
}

/// Bytes of verified data per file of a loaded torrent, from its piece bitfield
/// (`cache::file_have`), never librqbit's `file_progress`, which can count a piece twice and call a
/// file complete with a piece of it missing. Empty while it is checking or not resolved, as
/// `file_progress` is.
pub fn file_bytes(session: &Arc<librqbit::Session>, h: &ManagedTorrent) -> Vec<u64> {
    let Some(have) = resume_data(session, h.info_hash()) else {
        return Vec::new();
    };
    h.with_metadata(|m| {
        let files: Vec<(u64, u64)> = m
            .file_infos
            .iter()
            .map(|fi| (fi.offset_in_torrent, fi.len))
            .collect();
        let l = m.lengths();
        crate::cache::file_have(
            &have,
            l.default_piece_length() as u64,
            l.total_length(),
            &files,
        )
    })
    .unwrap_or_default()
}

pub(super) fn resume_path(engine: &Path, hx: &str) -> PathBuf {
    engine.join(crate::SESSION_DIR).join(format!("{hx}.bitv"))
}

/// librqbit's files for one torrent in `<engine>/.session` (`<hash>.bitv`, `<hash>.torrent`), for a
/// torrent whose data is deleted. Missing ones are fine.
pub(super) fn remove_resume_files(engine: &Path, hx: &str) {
    for ext in ["bitv", "torrent"] {
        let _ = std::fs::remove_file(engine.join(crate::SESSION_DIR).join(format!("{hx}.{ext}")));
    }
}

/// `put_resume` off the async threads (its retries wait).
pub(super) async fn put_resume_off(cache: &Path, hx: &str, data: &[u8]) -> std::io::Result<()> {
    let (c, hx, d) = (cache.to_path_buf(), hx.to_string(), data.to_vec());
    tokio::task::spawn_blocking(move || put_resume(&c, &hx, &d))
        .await
        .map_err(std::io::Error::other)?
}

/// The waits before each try after the first of a resume file's write (`put_resume`): 750 ms in
/// all, 5 tries.
pub(super) const RESUME_RETRY_MS: [u64; 4] = [50, 100, 200, 400];

/// Give a torrent that is not loaded its resume file back, whole or not at all. Tried again after
/// each of `RESUME_RETRY_MS` while the error may pass (`may_pass`): on Windows the file librqbit
/// just deleted with the handle can stay "delete pending" for a moment (its flusher still has it
/// open), and a rename onto it fails meanwhile.
pub(super) fn put_resume(cache: &Path, hx: &str, data: &[u8]) -> std::io::Result<()> {
    put_resume_by(
        cache,
        hx,
        data,
        cfg!(windows),
        std::thread::sleep,
        |tmp, to, data| std::fs::write(tmp, data).and_then(|()| std::fs::rename(tmp, to)),
    )
}

/// Can a resume file's write that failed with `e` pass a moment later? On Windows (`windows`) only
/// access denied (5: a file deleted but still open, "delete pending"), a sharing violation (32) and
/// a lock violation (33). Never a missing path, a full disk or a read-only volume; and nothing
/// elsewhere, where a rename replaces a file that is open or deleted at once.
pub(super) fn may_pass(e: &std::io::Error, windows: bool) -> bool {
    windows
        && match e.raw_os_error() {
            Some(n) => matches!(n, 5 | 32 | 33),
            None => e.kind() == std::io::ErrorKind::PermissionDenied,
        }
}

/// `put_resume`, the platform, the wait and the write given (a test records one and makes the
/// other fail).
fn put_resume_by(
    cache: &Path,
    hx: &str,
    data: &[u8],
    windows: bool,
    mut wait: impl FnMut(std::time::Duration),
    mut write: impl FnMut(&Path, &Path, &[u8]) -> std::io::Result<()>,
) -> std::io::Result<()> {
    let to = resume_path(cache, hx);
    let tmp = to.with_extension("bitv.new");
    let mut last = Ok(());
    for n in 0..=RESUME_RETRY_MS.len() {
        if n > 0 {
            wait(std::time::Duration::from_millis(RESUME_RETRY_MS[n - 1]));
        }
        last = write(&tmp, &to, data).inspect_err(|_| {
            let _ = std::fs::remove_file(&tmp);
        });
        if last.as_ref().err().is_none_or(|e| !may_pass(e, windows)) {
            break;
        }
    }
    last
}

/// What a paused torrent's resume file needs (`flush_plan`).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Flush {
    /// Nothing: the file already holds these pieces, or memory holds none.
    Skip,
    /// Written over the file that is there, the same file: librqbit holds it open and writes its
    /// own flushes into it once the torrent runs again (`unpause` keeps the paused bitfield), so
    /// a new file renamed over it would take its later flushes away.
    InPlace,
    /// No file: made whole through `<hash>.bitv.new` (`put_resume`).
    Create,
}

/// librqbit writes a torrent's resume file (`<hash>.bitv`) every 16 MiB of verified pieces and when
/// the torrent finishes, never at a pause, and its last write when the handle is dropped at exit
/// fails ("flusher task is dead"): up to 16 MiB a torrent fetched since was forgotten at every
/// quit, restart and update, and after a pause then a crash. `disk`: the file (`None`: missing),
/// `mem`: what librqbit holds (`resume_data`). An empty memory is never written: librqbit only adds
/// pieces to it, so one with none while a file claims some is no record of what is on disk, and
/// a missing or unusable file makes the next load check every piece, which can only find more.
pub(super) fn flush_plan(disk: Option<&[u8]>, mem: &[u8]) -> Flush {
    if mem.iter().all(|&b| b == 0) {
        return Flush::Skip;
    }
    match disk {
        Some(d) if d == mem => Flush::Skip,
        Some(_) => Flush::InPlace,
        None => Flush::Create,
    }
}

/// Is piece `i` set in `b` (a resume file's bitfield, the first piece in the high bit)?
fn bit(b: &[u8], i: u64) -> bool {
    b.get((i / 8) as usize)
        .is_some_and(|x| x & (0x80 >> (i % 8)) != 0)
}

/// Of a torrent just taken out, the files whose copy in its cache directory is only librqbit's
/// shadow of a kept file (`drop_shadows`): kept, its copy in the keep directory whole
/// (`kept[i]`, `kept_copy_ok`), not a padding file, none of its pieces among the verified pieces
/// taken (`have`), and no file that is not kept with the same name once case is folded (on a
/// volume that folds case that is the same file, holding that file's data). A piece it shares with
/// a neighbour holds part of that neighbour's verified bytes, and librqbit's sample check of a
/// claimed piece that cannot be read checks every piece. `have`: `None` when none were kept (the
/// next load checks every piece, the shadow's part of a shared one with them). `files`: offset in
/// the torrent, length, padding; `rels`: their names in the torrent.
pub(super) fn shadows(
    kept: &[bool],
    have: Option<&[u8]>,
    piece: u64,
    files: &[(u64, u64, bool)],
    rels: &[PathBuf],
) -> Vec<usize> {
    let Some(have) = have.filter(|_| piece > 0) else {
        return Vec::new();
    };
    let fold = |i: usize| rels.get(i).map(|r| r.to_string_lossy().to_lowercase());
    let clash = |i: usize| {
        (0..files.len()).any(|j| j != i && kept.get(j) != Some(&true) && fold(j) == fold(i))
    };
    files
        .iter()
        .enumerate()
        .filter(|&(i, &(off, len, pad))| {
            kept.get(i) == Some(&true)
                && !pad
                && (len == 0 || !(off / piece..=(off + len - 1) / piece).any(|p| bit(have, p)))
                && !clash(i)
        })
        .map(|(i, _)| i)
        .collect()
}

/// What `shadow_paths` is told of a torrent just taken out.
pub(super) struct ShadowFacts<'a> {
    /// librqbit still holds it (its `delete` failed in part): nothing is touched.
    pub in_session: bool,
    /// Where librqbit kept its files, and `<cache>/<hash>`, the bridge's place for them.
    pub output: &'a Path,
    pub dir: &'a Path,
    /// Per index file: kept, with a whole copy (`kept_copy_ok`); `None`: not in the index.
    pub kept: Option<&'a [bool]>,
    pub have: Option<&'a [u8]>,
    pub piece: u64,
    pub files: &'a [(u64, u64, bool)],
    pub rels: &'a [PathBuf],
}

/// The shadows to remove (`shadows`), each inside `dir` (`join_inside`): none while librqbit
/// still holds the torrent, for one outside the bridge's own place, or when the index and the
/// torrent do not list the same files.
pub(super) fn shadow_paths(f: &ShadowFacts) -> Vec<PathBuf> {
    let n = f.files.len();
    let Some(kept) = f
        .kept
        .filter(|k| !f.in_session && f.output == f.dir && k.len() == n && f.rels.len() == n)
    else {
        return Vec::new();
    };
    shadows(kept, f.have, f.piece, f.files, f.rels)
        .into_iter()
        .filter_map(|i| crate::paths::join_inside(f.dir, &f.rels[i]))
        .collect()
}

/// A kept file's copy in the keep directory `keep` is what it should be: a regular file (not
/// followed through a link) of exactly its length. Only then is the cache's copy a shadow.
pub(super) fn kept_copy_ok(keep: &Path, f: &FileEntry) -> bool {
    f.kept
        .as_ref()
        .and_then(|k| crate::paths::join_inside(keep, k))
        .and_then(|p| std::fs::symlink_metadata(p).ok())
        .is_some_and(|m| m.is_file() && m.len() == f.length)
}

/// Removes `p` only if it is a regular file (never a directory or a link): whether it did.
pub(super) fn remove_if_file(p: &Path) -> bool {
    std::fs::symlink_metadata(p).is_ok_and(|m| m.is_file()) && std::fs::remove_file(p).is_ok()
}

/// librqbit's shadows of a torrent's kept files (`shadow_paths`) removed, once it left the session
/// (`delete` drops its files before it returns): named by the torrent's own file list, never by
/// listing a directory, and only a regular file (`remove_if_file`). Its next load makes them
/// again, empty. One that cannot be removed stays, as before 0.8.1.
fn drop_shadows(store: &Store, h: &ManagedTorrent, have: Option<&[u8]>, in_session: bool) {
    let hx = hex(h.info_hash());
    let dir = store.torrent_dir(&hx);
    let kept: Option<Vec<bool>> = store.entry(&hx).map(|e| {
        e.files
            .iter()
            .map(|f| kept_copy_ok(&store.dirs.keep, f))
            .collect()
    });
    let Ok((piece, files, rels)) = h.with_metadata(|m| {
        let files: Vec<(u64, u64, bool)> = m
            .file_infos
            .iter()
            .map(|fi| (fi.offset_in_torrent, fi.len, fi.attrs.padding))
            .collect();
        let rels: Vec<PathBuf> = m
            .file_infos
            .iter()
            .map(|fi| fi.relative_filename.clone())
            .collect();
        (m.lengths().default_piece_length() as u64, files, rels)
    }) else {
        return;
    };
    let facts = ShadowFacts {
        in_session,
        output: h.output_folder(),
        dir: &dir,
        kept: kept.as_deref(),
        have,
        piece,
        files: &files,
        rels: &rels,
    };
    for p in shadow_paths(&facts) {
        remove_if_file(&p);
    }
}

/// The files whose data must be on disk before `mem` is written over `disk`: every file (not a
/// padding file, not empty) overlapping a piece set in `mem` and not in `disk`. A missing file, or
/// one of another length, counts as none set. `files`: offset in the torrent, length, padding.
pub(super) fn files_to_sync(
    disk: Option<&[u8]>,
    mem: &[u8],
    piece: u64,
    files: &[(u64, u64, bool)],
) -> Vec<usize> {
    let disk = disk.filter(|d| d.len() == mem.len());
    let gained = |i: u64| bit(mem, i) && !disk.is_some_and(|d| bit(d, i));
    if piece == 0 {
        return Vec::new();
    }
    files
        .iter()
        .enumerate()
        .filter(|(_, &(off, len, pad))| {
            !pad && len > 0 && (off / piece..=(off + len - 1) / piece).any(gained)
        })
        .map(|(i, _)| i)
        .collect()
}

/// One of `files_to_sync`'s files made durable (`sync_data`): opened as it is, inside the torrent's
/// own cache directory only, never created (write access, which Windows' flush needs; shared for
/// reading, writing and deleting, as librqbit opens its own, so it can be renamed or deleted
/// meanwhile). A missing file is an error, so the bitfield is not written.
pub(super) fn sync_file(dir: &Path, rel: &Path) -> std::io::Result<()> {
    let p = crate::paths::join_inside(dir, rel)
        .ok_or_else(|| std::io::Error::other("a file outside the cache"))?;
    std::fs::OpenOptions::new().write(true).open(p)?.sync_data()
}

/// A resume file written as `flush_plan` said: over the one there, or made whole (`put_resume`),
/// each tried as often as `put_resume` is. One written over is given back open and not yet
/// durable: the caller syncs it, without `ops`.
fn write_resume(
    cache: &Path,
    hx: &str,
    how: Flush,
    data: &[u8],
) -> std::io::Result<Option<std::fs::File>> {
    let mut written = None;
    match how {
        Flush::Skip => {}
        Flush::Create => put_resume(cache, hx, data)?,
        Flush::InPlace => put_resume_by(
            cache,
            hx,
            data,
            cfg!(windows),
            std::thread::sleep,
            |_, to, data| write_in_place(to, data).map(|f| written = Some(f)),
        )?,
    }
    Ok(written)
}

/// Over the file that is there, never making one, at the length given.
fn write_in_place(to: &Path, data: &[u8]) -> std::io::Result<std::fs::File> {
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new().write(true).open(to)?;
    f.write_all(data)?;
    f.set_len(data.len() as u64)?;
    Ok(f)
}

/// A paused torrent's verified pieces as librqbit held them at one moment, to be written to its
/// resume file: first `sync`, then `write`, of these pieces only. A bitfield that reached the disk
/// before its pieces' data would, after a power cut, claim pieces whose bytes are zeros, and
/// librqbit's sample check passes a piece whose hash does not match (it counts only one it cannot
/// read): a failed sync writes nothing, and the stale file is safe.
pub(super) struct Snapshot {
    pub(super) hx: String,
    pub(super) mem: Vec<u8>,
    pub(super) piece: u64,
    /// Offset in the torrent, length, padding (`files_to_sync`).
    pub(super) files: Vec<(u64, u64, bool)>,
    pub(super) rels: Vec<PathBuf>,
}

impl Snapshot {
    /// Only while it is paused: librqbit's own writer (`DiskBackedBitV`'s flusher) is sent a write
    /// only as a running torrent verifies a piece, and when the handle is dropped (the same pieces:
    /// a paused torrent gains none). Whichever lands last, every write is a copy of librqbit's
    /// memory, which only gains pieces, so the file never claims a piece that was not verified.
    pub(super) fn take(session: &Arc<librqbit::Session>, h: &Handle) -> Option<Snapshot> {
        if run_of(h) != Run::Paused {
            return None;
        }
        let mem = resume_data(session, h.info_hash())?;
        h.with_metadata(|m| Snapshot {
            hx: hex(h.info_hash()),
            mem: mem.clone(),
            piece: m.lengths().default_piece_length() as u64,
            files: m
                .file_infos
                .iter()
                .map(|fi| (fi.offset_in_torrent, fi.len, fi.attrs.padding))
                .collect(),
            rels: m
                .file_infos
                .iter()
                .map(|fi| fi.relative_filename.clone())
                .collect(),
        })
        .ok()
    }

    /// Its pieces that lie only in files of `synced`: durable once those are.
    pub(super) fn covered(&self, synced: &HashSet<PathBuf>) -> Vec<u8> {
        let mut b = self.mem.clone();
        for (&(off, len, pad), rel) in self.files.iter().zip(&self.rels) {
            if pad || len == 0 || self.piece == 0 || synced.contains(rel) {
                continue;
            }
            for p in off / self.piece..=(off + len - 1) / self.piece {
                if let Some(x) = b.get_mut((p / 8) as usize) {
                    *x &= !(0x80 >> (p % 8));
                }
            }
        }
        b
    }

    /// The data of the pieces it adds to the resume file on disk made durable, file by file
    /// (`sync`: `sync_file`), as long as `wanted`: the files synced, for `write`. `None`: nothing
    /// to write, or given up.
    pub(super) fn sync(
        &self,
        engine: &Path,
        cache: &Path,
        sync: impl Fn(&Path, &Path) -> std::io::Result<()>,
        wanted: impl Fn() -> bool,
    ) -> std::io::Result<Option<Vec<usize>>> {
        let disk = read_resume(&resume_path(engine, &self.hx))?;
        if flush_plan(disk.as_deref(), &self.mem) == Flush::Skip {
            return Ok(None);
        }
        let want = files_to_sync(disk.as_deref(), &self.mem, self.piece, &self.files);
        for &i in &want {
            if !wanted() {
                return Ok(None);
            }
            sync(&cache.join(&self.hx), &self.rels[i])?;
        }
        Ok(Some(want))
    }

    /// Its pieces to the resume file as it is on disk now, `synced` (`sync`) done before. Nothing
    /// when the file lost pieces since (librqbit removes one it cannot write), so that this would
    /// claim some whose data was not synced. A file written over is given back to be synced.
    pub(super) fn write(
        &self,
        engine: &Path,
        synced: &[usize],
    ) -> std::io::Result<(Flush, Option<std::fs::File>)> {
        let disk = read_resume(&resume_path(engine, &self.hx))?;
        let need = files_to_sync(disk.as_deref(), &self.mem, self.piece, &self.files);
        if !need.iter().all(|i| synced.contains(i)) {
            return Ok((Flush::Skip, None));
        }
        let how = flush_plan(disk.as_deref(), &self.mem);
        Ok((how, write_resume(engine, &self.hx, how, &self.mem)?))
    }
}

/// A paused torrent's verified pieces to its resume file in one go, when the file says otherwise
/// (`flush_plan`), off the async threads: at exit, `ops` held (`flush_all`). `one`: the lock a
/// background sync of this torrent holds (`Saves::sync_lock`), waited for in the blocking task, so
/// that also an exit that stops waiting leaves it to go on until the runtime's shutdown ends.
/// Answers what was done, or the OS's error number if any.
async fn flush_resume(
    session: Arc<librqbit::Session>,
    dirs: Dirs,
    h: Handle,
    one: Arc<Mutex<()>>,
    sync: impl Fn(&Path, &Path) -> std::io::Result<()> + Send + 'static,
) -> Result<Flush, Option<i32>> {
    let Some(snap) = Snapshot::take(&session, &h) else {
        return Ok(Flush::Skip);
    };
    tokio::task::spawn_blocking(move || {
        let _one = one.lock().unwrap_or_else(|e| e.into_inner());
        let Some(synced) = snap.sync(&dirs.engine, &dirs.cache, sync, || true)? else {
            return Ok(Flush::Skip);
        };
        let (how, file) = snap.write(&dirs.engine, &synced)?;
        file.map_or(Ok(()), |f| f.sync_all())?;
        Ok(how)
    })
    .await
    .map_err(|_| None)?
    .map_err(|e: std::io::Error| e.raw_os_error())
}

/// A resume file as it is on disk; `None` only when there is none. Any other failure to read it
/// writes nothing (`Create` would rename a new file over the one librqbit holds open).
fn read_resume(path: &Path) -> std::io::Result<Option<Vec<u8>>> {
    match std::fs::read(path) {
        Ok(b) => Ok(Some(b)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// The log line for resume files that could not be written: counts and the OS's error number only
/// (an error's text can name a path).
pub(super) fn flush_failed_line(failed: usize, os: Option<i32>) -> String {
    let os = os.map_or(String::new(), |n| format!(" (os error {n})"));
    format!("cache: the pieces of {failed} paused torrent(s) were not saved{os}; they are fetched or checked again")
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
    to_end_then(guard, section, |_| async {}).await
}

/// `to_end`, then what `after` makes of the section's answer (still under `guard`), run in the same
/// task with `guard` let go, before that answer is given.
async fn to_end_then<T: Ended + Send + 'static, A>(
    guard: tokio::sync::OwnedMutexGuard<()>,
    section: impl std::future::Future<Output = T> + Send + 'static,
    after: impl FnOnce(&T) -> A + Send + 'static,
) -> T
where
    A: std::future::Future<Output = ()> + Send + 'static,
{
    joined(
        tokio::spawn(async move {
            let r = section.await;
            let after = after(&r);
            drop(guard);
            after.await;
            r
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

    /// Is it a failure (its request is answered without waiting for the index)?
    fn failed(&self) -> bool {
        false
    }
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

    fn failed(&self) -> bool {
        self.is_err()
    }
}

/// `with_ops` for a section that may take out, load or delete a torrent: it waits first, without
/// `ops`, for the save of one `blocked` names (`ops_clear`, `SAVE_WAIT` at most).
pub async fn with_ops_clear<T: Ended + Send + 'static, F>(
    app: &Arc<App>,
    blocked: impl Fn(&App) -> bool,
    section: impl FnOnce(Arc<App>) -> F,
) -> T
where
    F: std::future::Future<Output = T> + Send + 'static,
{
    let g = ops_clear(&app.store, SAVE_WAIT, || blocked(app)).await;
    to_end(g, section(app.clone())).await
}

/// `ops` for a request, then `section` (given the app) `to_end` (`under`): waiting for it ends with
/// the request (a client that left piles nothing up behind the lock).
pub async fn with_ops<T: Ended + Send + 'static, F>(
    app: &Arc<App>,
    section: impl FnOnce(Arc<App>) -> F,
) -> T
where
    F: std::future::Future<Output = T> + Send + 'static,
{
    under(&app.store.ops, section(app.clone()), |_| async {}).await
}

/// `with_ops_clear` for a section that changes the index: the answer waits until the change is on
/// disk (`Store::saved`), with `ops` let go already. One that failed or changed nothing is answered
/// at once, whatever an earlier save still waits for.
pub async fn with_ops_saved<T: Ended + Send + 'static, F>(
    app: &Arc<App>,
    blocked: impl Fn(&App) -> bool,
    section: impl FnOnce(Arc<App>) -> F,
) -> T
where
    F: std::future::Future<Output = T> + Send + 'static,
{
    let g = ops_clear(&app.store, SAVE_WAIT, || blocked(app)).await;
    let (a, before) = (app.clone(), app.store.file.marked());
    let save = move |r: &T| {
        let changed = a.store.file.marked() != before;
        let wait = changed && !r.failed();
        async move {
            if wait {
                a.store.saved().await;
            } else if changed {
                a.store.save_soon();
            }
        }
    };
    to_end_then(g, section(app.clone()), save).await
}

/// `lock` taken in the caller's own future (dropped while it waits: nothing runs), then `section`
/// and `after` as `to_end_then` runs them.
pub(super) async fn under<T: Ended + Send + 'static, A>(
    lock: &Arc<tokio::sync::Mutex<()>>,
    section: impl std::future::Future<Output = T> + Send + 'static,
    after: impl FnOnce(&T) -> A + Send + 'static,
) -> T
where
    A: std::future::Future<Output = ()> + Send + 'static,
{
    let g = lock.clone().lock_owned().await;
    to_end_then(g, section, after).await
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
    app.store.note_private(id, private);
    let load = add_stored(app, hex, id, &entry, &info, private, paused, peers);
    load_waiting(
        &app.store.unloaded,
        &app.store.dirs.engine,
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
    let trackers = session_trackers(app, &entry.trackers, private);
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
    // the paired bridges that hold pieces of it, when known already (else `follow_lenders`)
    app.pull.give(&app.session, &h, || private);
    Ok(h)
}

/// `ensure_loaded` got a handle for another torrent than it asked for (`got`): is it to be taken out?
/// Only one this call added: an `AlreadyManaged` answer is another torrent the user has loaded.
fn take_out_wrong(want: Id20, got: Id20, added: bool) -> bool {
    added && got != want
}

/// Is this stored info dict whole, and the one of `id`? (A torn `.info` from a cut-off write.) If
/// so, whether it is a private torrent. `ensure_loaded` asks it before librqbit sees the dict.
pub(super) fn info_usable(info: &[u8], id: Id20) -> Option<bool> {
    parse_info(info)
        .ok()
        .filter(|m| m.hash == id)
        .map(|m| m.private)
}

/// Is a loaded torrent private (`private=1`)? From its handle, as librqbit itself asks before it
/// starts peers; never from disk. Counted as private when the handle has no metadata (no fallback).
pub(super) fn handle_private(h: &ManagedTorrent) -> bool {
    h.with_metadata(|m| m.info.info().private).unwrap_or(true)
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
            let file = std::fs::read(resume_path(&app.store.dirs.engine, &hx)).ok();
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
                    "cache: {hx} stopped with an error ({}); not started again until {until}",
                    crate::log::no_paths(&text)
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
            logln!(
                "cache: {hx} stopped with an error ({}); loading it again, {how}",
                crate::log::no_paths(&text)
            );
            let mut out = take_out(&app.session, &app.store, id, Resume::Keep).await;
            if out.resume.is_none() {
                out.resume = disk;
            }
            match out.load(app).await {
                Ok(_) => Restart::Started,
                Err(err) => {
                    // left in `Store::unloaded`: the tick loads it again after a backoff
                    elogln!("cache: reloading {hx}: {}", err.logged());
                    Restart::Failed(err)
                }
            }
        }
    }
}

/// `ErrorRetry`'s key for loading again a torrent in `Store::unloaded`.
pub(super) fn load_key(hx: &str) -> String {
    format!("{hx}/load")
}

/// Loads again the torrents taken out whose load failed, or whose pieces could not be put back
/// (`Store::unloaded`), once their backoff allows (30 s, doubling to 10 min): a passing failure
/// (the stored metadata unreadable for a moment, a resume file still delete-pending) must not stop a
/// warm or keep download for the rest of the run. One loaded again meanwhile (a play) or forgotten
/// is dropped; one that wants no data has its pieces parked and is loaded when next asked for.
/// Caller holds `ops`.
pub(super) async fn load_unloaded(app: &App) {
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
            // its files are still being synced: opening them would wait for that, under `ops`
            .filter(|hx| Id20::from_str(hx).map_or(true, |id| !app.store.saves.begun(id)))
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
                if out.resume.is_some() && out.put(&app.store.dirs.engine).await.is_err() {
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
            Err(e) => elogln!("cache: loading {hx} again: {}", e.logged()),
        }
    }
}

/// The torrents `reconcile` took out and did not load again (they want no data): loaded again
/// when next asked for. One that kept its pieces (a refused tracker) parks them for that load; one
/// whose cache moved kept none and is checked in full then.
pub(super) async fn finish_unloaded(
    taken: HashMap<String, Removed>,
    cache: &Path,
    unloaded: &Mutex<HashMap<String, Removed>>,
) {
    for (_, out) in taken {
        out.park(cache, unloaded).await;
    }
}

/// On exit: pause everything so librqbit's session records it paused (its pieces are written by
/// `flush_at_exit`, after the session stopped).
pub async fn pause_all(app: &App) {
    app.store.exiting.store(true, Ordering::SeqCst);
    let handles: Vec<Handle> = app
        .session
        .with_torrents(|it| it.map(|(_, h)| h.clone()).collect());
    for h in handles {
        if run_of(&h) == Run::Live {
            pause_only(app, &h).await;
        }
    }
    app.store.mark_dirty();
    // waited for at the end of the exit (`save_at_exit`)
    app.store.save_soon();
}

/// How long the exit waits for `ops` before it writes the resume files (`flush_all`), and then
/// at most for the writes (the runtime's own shutdown waits 10 s more).
pub(super) const EXIT_FLUSH_WAIT: std::time::Duration = std::time::Duration::from_secs(3);

/// At exit, once the session stopped (every torrent paused; librqbit's flushers get no more
/// writes but the one when a handle is dropped, which fails by then and would write the same
/// pieces): each torrent's pieces to its resume file (`flush_all`).
pub async fn flush_at_exit(app: &App) {
    if !app.store.persistent {
        // a temporary run: its cache directory is deleted a moment later
        return;
    }
    if let Some(l) = flush_all(&app.session, &app.store, sync_file, EXIT_FLUSH_WAIT).await {
        elogln!("{l}");
    }
}

/// `flush_at_exit`'s work, under `ops`, so no take-out, load or start of the tick or a request
/// writes the same file or runs the torrent meanwhile. A section that holds `ops` longer than
/// `EXIT_FLUSH_WAIT` (a tracker upkeep pass; the sync after a pause and a keep copy across volumes
/// run outside it) leaves the files as they are. The syncs after a pause write nothing from here on
/// (`Saves::close`): a torrent whose sync is under way is written by this one as soon as that sync
/// ends, beside the others (`SAVES_AT_ONCE` at most), so a slow one holds up no other. Answers the
/// line to log, if anything was left. `limit`: `EXIT_FLUSH_WAIT` (a test that a slow disk must not
/// fail gives more).
pub(super) async fn flush_all(
    session: &Arc<librqbit::Session>,
    store: &Store,
    sync: impl Fn(&Path, &Path) -> std::io::Result<()> + Send + Clone + 'static,
    limit: std::time::Duration,
) -> Option<String> {
    let Ok(_g) = tokio::time::timeout(limit, store.ops.lock()).await else {
        return Some("cache: the pieces of paused torrents were not saved at exit: busy".into());
    };
    store.saves.close();
    let handles: Vec<Handle> = session.with_torrents(|it| it.map(|(_, h)| h.clone()).collect());
    // One a plan under way at `pause_all` started again: a running torrent's pieces are not written
    // (`Snapshot::take`), and nothing starts one from here on.
    let mut running = 0;
    for h in handles.iter().filter(|h| run_of(h) == Run::Live) {
        running += usize::from(session.pause(h).await.is_err());
    }
    let total = handles.len();
    let flush = |h: Handle| {
        let one = store.saves.sync_lock(h.info_hash());
        let dirs = store.dirs.clone();
        flush_resume(session.clone(), dirs, h, one, sync.clone())
    };
    let (syncing, rest): (Vec<Handle>, Vec<Handle>) = handles
        .into_iter()
        .partition(|h| store.saves.syncing(h.info_hash()));
    let syncing: Vec<_> = syncing
        .into_iter()
        .map(|h| tokio::spawn(flush(h)))
        .collect();
    let (mut reached, mut failed, mut first) = (0, running, None);
    let mut count = |r: Result<Flush, Option<i32>>| {
        if let Err(os) = r {
            failed += 1;
            first = first.or(os);
        }
        reached += 1;
    };
    let pass = async {
        for h in rest {
            count(flush(h).await);
        }
        for t in syncing {
            count(t.await.unwrap_or(Err(None)));
        }
    };
    let _ = tokio::time::timeout(limit, pass).await;
    exit_flush_line(total, reached, failed, first)
}

/// The exit flush's line, if it left anything unsaved: of `total` torrents, those it did not reach
/// within `EXIT_FLUSH_WAIT` and the writes that failed (`flush_failed_line` when it reached all).
/// Numbers only.
pub(super) fn exit_flush_line(
    total: usize,
    reached: usize,
    failed: usize,
    os: Option<i32>,
) -> Option<String> {
    if reached >= total {
        return (failed > 0).then(|| flush_failed_line(failed, os));
    }
    let os = os.map_or(String::new(), |n| format!(" (os error {n})"));
    Some(format!(
        "cache: at exit {} of {total} paused torrent(s) were not reached in {} s and {failed} write(s) failed{os}; they are fetched or checked again",
        total - reached,
        EXIT_FLUSH_WAIT.as_secs()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::test_support::*;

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
        /// `ManagedTorrent::is_paused`: `apply` unpauses it. The play path read it itself
        /// before 0.8.0 to ask `reload_refused`; `trackers::action`'s `At::BeforeStart` now
        /// covers the same states (paused, or checking with the flag set)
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
            // `Run` drops the flag for an errored one (the play path answers it before)
            assert_eq!(paused, d.flagged_paused, "flagged paused: {at}");
            if !d.errored {
                let before_start = matches!(run, Run::Paused | Run::Checking { will_run: false });
                assert_eq!(before_start, d.flagged_paused, "before a start: {at}");
            }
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

    /// S1 (a): a request dropped while it waits for `ops` never runs its section: the wait is the
    /// request's own (no task piles up behind the lock).
    #[tokio::test]
    async fn a_request_dropped_before_the_lock_runs_nothing() {
        let lock = Arc::new(tokio::sync::Mutex::new(()));
        let ran = Arc::new(AtomicBool::new(false));
        let held = lock.clone().lock_owned().await;
        let r = ran.clone();
        let req = under(
            &lock,
            async move { r.store(true, Ordering::SeqCst) },
            |_| async {},
        );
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
        let req = under(
            &lock,
            async move {
                let _ = rx.await;
                r.store(true, Ordering::SeqCst)
            },
            |_| async {},
        );
        let ms = std::time::Duration::from_millis;
        assert!(tokio::time::timeout(ms(20), req).await.is_err());
        assert!(lock.try_lock().is_err(), "the section still holds ops");
        go.send(()).unwrap();
        let _ = tokio::time::timeout(ms(500), lock.lock()).await.unwrap();
        assert!(ran.load(Ordering::SeqCst), "ran to its end");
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

    /// A paused torrent's pieces against its resume file: (on disk, in memory, what is done).
    #[test]
    fn a_paused_torrents_pieces_are_written_only_when_the_file_says_otherwise() {
        use Flush::*;
        type Row = (Option<&'static [u8]>, &'static [u8], Flush, &'static str);
        let rows: &[Row] = &[
            (Some(&[0xf0, 0x80]), &[0xf0, 0x80], Skip, "the same bytes"),
            (None, &[0xf0, 0x80], Create, "no file"),
            (
                Some(&[0xc0, 0x00]),
                &[0xf0, 0x80],
                InPlace,
                "pieces not flushed yet",
            ),
            (Some(&[0xf0]), &[0xf0, 0x80], InPlace, "shorter"),
            (Some(&[0xf0, 0x80, 0x00]), &[0xf0, 0x80], InPlace, "longer"),
            (Some(&[]), &[0xf0, 0x80], InPlace, "an empty file"),
            (
                Some(&[0xff, 0x80]),
                &[0xf0, 0x80],
                InPlace,
                "claims memory lacks",
            ),
            (
                Some(&[0xf0, 0x80]),
                &[0x00, 0x00],
                Skip,
                "an empty memory over pieces",
            ),
            (None, &[0x00, 0x00], Skip, "an empty memory, no file"),
            (
                Some(&[0xf0]),
                &[0x00, 0x00],
                Skip,
                "an empty memory, wrong length",
            ),
            (Some(&[0x00, 0x00]), &[0x00, 0x00], Skip, "both empty"),
            (None, &[], Skip, "no pieces at all"),
            (None, &[0x00, 0x01], Create, "only the last piece"),
        ];
        for (disk, mem, want, why) in rows {
            assert_eq!(flush_plan(*disk, mem), *want, "{why}");
        }
    }

    /// A torrent of two files of 2 pieces each (10 bytes a piece), `mem` its verified pieces.
    fn snap(mem: u8) -> Snapshot {
        Snapshot {
            hx: H.into(),
            mem: vec![mem],
            piece: 10,
            files: vec![(0, 20, false), (20, 20, false)],
            rels: vec!["a".into(), "b".into()],
        }
    }

    #[test]
    fn a_flush_syncs_first_and_writes_only_what_was_synced() {
        let d = std::env::temp_dir().join(format!("mote-snapshot-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join(crate::SESSION_DIR)).unwrap();
        let to = resume_path(&d, H);
        let put = |b: u8| std::fs::write(&to, [b]).unwrap();
        let on_disk = || std::fs::read(&to).unwrap();
        let synced = std::cell::RefCell::new(vec![]);
        let sync = |dir: &Path, rel: &Path| {
            assert_eq!(dir, d.join(H));
            assert_eq!(on_disk(), [0x80], "nothing written before the data");
            synced.borrow_mut().push(rel.to_path_buf());
            Ok(())
        };
        put(0x80);
        let done = snap(0xe0).sync(&d, &d, sync, || true).unwrap().unwrap();
        assert_eq!(done, [0, 1]);
        assert_eq!(*synced.borrow(), [Path::new("a"), Path::new("b")]);
        let (how, file) = snap(0xe0).write(&d, &done).unwrap();
        assert_eq!((how, file.is_some()), (Flush::InPlace, true));
        assert_eq!(on_disk(), [0xe0]);

        // nothing to add: nothing synced, nothing written
        let never = |_: &Path, _: &Path| panic!("nothing to sync");
        assert_eq!(snap(0xe0).sync(&d, &d, never, || true).unwrap(), None);
        assert_eq!(snap(0xe0).write(&d, &[]).unwrap().0, Flush::Skip);

        // the data could not be made durable: the error, no files to write for
        put(0x80);
        let full = |_: &Path, _: &Path| Err(std::io::Error::from_raw_os_error(28));
        let r = snap(0xe0).sync(&d, &d, full, || true);
        assert_eq!(r.unwrap_err().raw_os_error(), Some(28));

        // no longer wanted after the first file: the second is not synced
        let n = std::cell::Cell::new(0);
        let one = |_: &Path, _: &Path| {
            n.set(n.get() + 1);
            Ok(())
        };
        assert_eq!(snap(0xe0).sync(&d, &d, one, || n.get() == 0).unwrap(), None);
        assert_eq!(n.get(), 1);

        // the file claims fewer pieces than when the data was synced: a's was not, so nothing
        put(0x00);
        assert_eq!(snap(0xe0).write(&d, &[1]).unwrap().0, Flush::Skip);
        assert_eq!(on_disk(), [0x00]);
        std::fs::remove_file(&to).unwrap();
        assert_eq!(snap(0xe0).write(&d, &[1]).unwrap().0, Flush::Skip);
        assert!(!to.exists());
        assert_eq!(snap(0xe0).write(&d, &[0, 1]).unwrap().0, Flush::Create);
        assert_eq!(on_disk(), [0xe0]);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A sync under way blocks no rename, no hard link and no removal of its file or of the
    /// torrent's directory (a keep move, an eviction): it opens the file as `sync_file` does.
    #[test]
    fn a_file_being_synced_can_be_moved_and_deleted() {
        let d = std::env::temp_dir().join(format!("mote-syncopen-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let t = d.join("t");
        std::fs::create_dir_all(&t).unwrap();
        for n in ["a", "b", "c"] {
            std::fs::write(t.join(n), b"x").unwrap();
        }
        let open = |n: &str| {
            let mut o = std::fs::OpenOptions::new();
            o.write(true).open(t.join(n)).unwrap()
        };
        let held = [open("a"), open("b"), open("c")];
        std::fs::rename(t.join("a"), d.join("kept")).unwrap();
        std::fs::hard_link(t.join("b"), d.join("linked")).unwrap();
        std::fs::remove_file(t.join("b")).unwrap();
        std::fs::remove_dir_all(&t).unwrap();
        assert!(!t.exists());
        for f in &held {
            f.sync_data().unwrap();
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Which files' data must reach the disk first: 8 pieces of 10 bytes; files a (0..25, pieces
    /// 0-2), a padding file (25..30, in piece 2), b (30..55, pieces 3-5), c (55..80, pieces 5-7,
    /// piece 5 shared with b), and an empty file.
    #[test]
    fn the_data_of_the_pieces_gained_is_synced_first() {
        let files = [
            (0, 25, false),
            (25, 5, true),
            (30, 25, false),
            (55, 25, false),
            (80, 0, false),
        ];
        type Row = (Option<&'static [u8]>, u8, &'static [usize], &'static str);
        let rows: &[Row] = &[
            (Some(&[0xe0]), 0xe0, &[], "none gained"),
            (Some(&[0x00]), 0x40, &[0], "piece 1: a only"),
            (
                Some(&[0x00]),
                0x20,
                &[0],
                "piece 2: a, the padding file skipped",
            ),
            (Some(&[0x00]), 0x04, &[2, 3], "piece 5 spans b and c"),
            (Some(&[0x04]), 0x05, &[3], "piece 7 gained, 5 was had"),
            (
                Some(&[0x80]),
                0x00,
                &[],
                "memory lacks what disk has: nothing gained",
            ),
            (None, 0x84, &[0, 2, 3], "no file: every file with a piece"),
            (Some(&[0xff, 0xff]), 0x80, &[0], "another length: as none"),
            (Some(&[]), 0x01, &[3], "an empty file: as none"),
        ];
        for (disk, mem, want, why) in rows {
            assert_eq!(files_to_sync(*disk, &[*mem], 10, &files), *want, "{why}");
        }
        assert!(
            files_to_sync(None, &[0xff], 0, &files).is_empty(),
            "no piece length"
        );
        let edge = [(0, 0, false), (0, 10, false), (10, 10, false)];
        let at = |mem: u8| files_to_sync(None, &[mem], 10, &edge);
        assert_eq!(at(0x40), [2], "a file ending at a piece's end");
        assert_eq!(at(0x80), [1], "an empty file at 0");
    }

    #[test]
    fn a_shadow_goes_only_for_a_kept_file_none_of_whose_pieces_are_kept() {
        // pieces of 10: a 0-24 (pieces 0-2), padding 25-29, b 30-54 (3-5), c 55-79 (5-7), d empty
        let files = [
            (0, 25, false),
            (25, 5, true),
            (30, 25, false),
            (55, 25, false),
            (80, 0, false),
        ];
        const ALL: [bool; 5] = [true; 5];
        let rels: Vec<PathBuf> = ["t/a", "t/.pad/5", "t/b", "t/c", "t/d"]
            .iter()
            .map(PathBuf::from)
            .collect();
        type Row = (
            &'static [bool],
            Option<&'static [u8]>,
            &'static [usize],
            &'static str,
        );
        let rows: &[Row] = &[
            (
                &ALL,
                Some(&[0x00]),
                &[0, 2, 3, 4],
                "no piece kept: every kept file, no padding",
            ),
            (&[false; 5], Some(&[0x00]), &[], "none kept"),
            (
                &[true, false, false, false, false],
                Some(&[0x00]),
                &[0],
                "a alone kept",
            ),
            (
                &ALL,
                Some(&[0x20]),
                &[2, 3, 4],
                "piece 2 kept: a holds some of it",
            ),
            (
                &ALL,
                Some(&[0x04]),
                &[0, 4],
                "piece 5 kept: shared by b and c",
            ),
            (&ALL, Some(&[0x01]), &[0, 2, 4], "piece 7 kept: c's own"),
            (&ALL, Some(&[0xff]), &[4], "all kept: only the empty file"),
            (
                &ALL,
                None,
                &[],
                "nothing kept: the next load checks every piece",
            ),
            (
                &[true],
                Some(&[0x00]),
                &[0],
                "a list shorter than the files: not kept",
            ),
        ];
        for (kept, have, want, why) in rows {
            assert_eq!(shadows(kept, *have, 10, &files, &rels), *want, "{why}");
        }
        assert!(
            shadows(&ALL, Some(&[0]), 0, &files, &rels).is_empty(),
            "no piece length"
        );
        // a bitfield shorter than the torrent: the pieces past it are not kept
        assert_eq!(shadows(&ALL, Some(&[]), 10, &files, &rels), [0, 2, 3, 4]);
        // an empty file at 0 has no piece: its shadow goes whatever is kept
        let first = [(0, 0, false), (0, 10, false)];
        let two = [PathBuf::from("t/e"), PathBuf::from("t/f")];
        assert_eq!(shadows(&[true, true], Some(&[0x80]), 10, &first, &two), [0]);
        // a name that, case folded, is another file's that is not kept: that file's data may be
        // there on a volume that folds case, so it stays; a kept one of that name does not count
        let folded = [PathBuf::from("t/A.mkv"), PathBuf::from("t/a.MKV")];
        let pair = [(0, 10, false), (10, 10, false)];
        assert!(shadows(&[true, false], Some(&[0]), 10, &pair, &folded).is_empty());
        assert!(shadows(&[false, true], Some(&[0]), 10, &pair, &folded).is_empty());
        assert_eq!(
            shadows(&[true, true], Some(&[0]), 10, &pair, &folded),
            [0, 1]
        );
        let apart = [PathBuf::from("t/A.mkv"), PathBuf::from("t/b.mkv")];
        assert_eq!(shadows(&[true, false], Some(&[0]), 10, &pair, &apart), [0]);
    }

    /// Where a torrent taken out has shadows to remove (`shadow_paths`): none while librqbit still
    /// holds it, none for a torrent outside its own `<cache>/<hash>`, none when the index does not
    /// list the same files; else `shadows`, each inside the directory.
    #[test]
    fn shadows_are_looked_for_only_where_the_bridge_put_the_torrent() {
        let dir = Path::new("c").join(H);
        let files = [(0, 10, false), (10, 10, false)];
        let rels = [PathBuf::from("a"), PathBuf::from("b")];
        let kept = [true, false];
        let facts = || ShadowFacts {
            in_session: false,
            output: &dir,
            dir: &dir,
            kept: Some(&kept),
            have: Some(&[0x40]),
            piece: 10,
            files: &files,
            rels: &rels,
        };
        assert_eq!(shadow_paths(&facts()), [dir.join("a")]);
        let other = Path::new("elsewhere");
        let three = [true, false, false];
        let up = [PathBuf::from("../a"), PathBuf::from("b")];
        let rows: Vec<(&str, ShadowFacts)> = vec![
            (
                "still in the session",
                ShadowFacts {
                    in_session: true,
                    ..facts()
                },
            ),
            (
                "another output folder",
                ShadowFacts {
                    output: other,
                    ..facts()
                },
            ),
            (
                "no index entry",
                ShadowFacts {
                    kept: None,
                    ..facts()
                },
            ),
            (
                "the index lists other files",
                ShadowFacts {
                    kept: Some(&three),
                    ..facts()
                },
            ),
            (
                "a name outside the directory",
                ShadowFacts {
                    rels: &up,
                    ..facts()
                },
            ),
            (
                "a list of names too short",
                ShadowFacts {
                    rels: &rels[..1],
                    ..facts()
                },
            ),
        ];
        for (why, f) in rows {
            assert!(shadow_paths(&f).is_empty(), "{why}");
        }
    }

    /// A shadow goes only while the kept copy it stands for is a regular file of the file's length
    /// in the keep directory: not a link, a directory, a short copy or nothing.
    #[test]
    fn a_kept_copy_counts_only_as_a_whole_regular_file() {
        let d = std::env::temp_dir().join(format!("mote-keptcopy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("dir")).unwrap();
        std::fs::write(d.join("a"), [1, 2, 3]).unwrap();
        let f = |kept: Option<&str>, length: u64| FileEntry {
            path: "t/a".into(),
            length,
            mode: Mode::Keep,
            kept: kept.map(PathBuf::from),
            held: false,
            watched: None,
        };
        assert!(kept_copy_ok(&d, &f(Some("a"), 3)));
        assert!(!kept_copy_ok(&d, &f(Some("a"), 4)), "another length");
        assert!(!kept_copy_ok(&d, &f(Some("a"), 2)), "another length");
        assert!(!kept_copy_ok(&d, &f(Some("dir"), 0)), "a directory");
        assert!(!kept_copy_ok(&d, &f(Some("gone"), 0)), "missing");
        assert!(!kept_copy_ok(&d, &f(None, 3)), "not kept");
        assert!(!kept_copy_ok(&d, &f(Some("../a"), 3)), "outside");
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(d.join("a"), d.join("link")).unwrap();
            assert!(!kept_copy_ok(&d, &f(Some("link"), 3)), "a link");
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Only a regular file is removed at a shadow's name: a directory there stays, and so does a
    /// link (and what it points to).
    #[test]
    fn only_a_regular_file_is_removed_as_a_shadow() {
        let d = std::env::temp_dir().join(format!("mote-rmshadow-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("dir")).unwrap();
        std::fs::write(d.join("f"), b"").unwrap();
        assert!(remove_if_file(&d.join("f")));
        assert!(!d.join("f").exists());
        assert!(!remove_if_file(&d.join("dir")), "a directory");
        assert!(d.join("dir").is_dir());
        assert!(!remove_if_file(&d.join("none")), "nothing there");
        #[cfg(unix)]
        {
            std::fs::write(d.join("target"), b"x").unwrap();
            std::os::unix::fs::symlink(d.join("target"), d.join("link")).unwrap();
            assert!(!remove_if_file(&d.join("link")), "a link");
            assert!(d.join("link").symlink_metadata().is_ok() && d.join("target").exists());
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    /// librqbit makes a file of every file of a torrent at its load, a kept one's too: taken out
    /// keeping its pieces, a kept file's shadow goes when none of its pieces are kept, and the load
    /// after resumes from them (no full check) and makes it again. A shadow holding part of a kept
    /// piece stays, and so does one whose kept copy is gone.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_kept_files_shadow_goes_when_it_holds_no_kept_piece() {
        const PIECE: usize = 16384;
        let d = std::env::temp_dir().join(format!("mote-shadow-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("src")).unwrap();
        // a: pieces 0-2, b: 2-3 (piece 2 shared), c: 4, its data there but never claimed, so a
        // full check would find it (0x18) where a resume from the pieces kept does not (0x10)
        let all: Vec<u8> = (0..PIECE * 5).map(|i| (i / 1000) as u8).collect();
        let cut = PIECE * 2 + PIECE / 2;
        let end = PIECE * 4;
        let files = [
            ("a", all[..cut].to_vec()),
            ("b", all[cut..end].to_vec()),
            ("c", all[end..].to_vec()),
        ];
        let info = test_torrent(&d.join("src"), &files);
        let id = parse_info(&info).unwrap().hash;
        let hx = hex(id);
        let out = d.join(&hx);
        std::fs::rename(d.join("src"), &out).unwrap();
        let session = test_session(&d, None).await;
        let store = test_store(&d);
        std::fs::create_dir_all(d.join("keep")).unwrap();
        std::fs::write(d.join("keep").join("a"), &files[0].1).unwrap();
        let kept = |kept: bool| FileEntry {
            path: "t/a".into(),
            length: cut as u64,
            mode: Mode::Keep,
            kept: kept.then(|| "a".into()),
            held: false,
            watched: None,
        };
        let other = |name: &str, length: usize| FileEntry {
            path: format!("t/{name}"),
            length: length as u64,
            mode: Mode::Stream,
            kept: None,
            held: false,
            watched: None,
        };
        let (b, c) = (other("b", end - cut), other("c", all.len() - end));
        let index = |a: FileEntry| {
            store
                .index
                .lock()
                .unwrap()
                .torrents
                .insert(hx.clone(), entry(vec![a, b.clone(), c.clone()]));
        };
        let loaded = |have: u8| {
            put_resume(&d, &hx, &[have]).unwrap();
            let (session, out, info) = (session.clone(), out.clone(), info.clone());
            async move {
                let h = test_add(&session, &out, &info).await;
                h.wait_until_initialized().await.unwrap();
                assert_eq!(resume_data(&session, id), Some(vec![have]), "resumed");
            }
        };
        index(kept(true));

        // piece 3 kept (b's own): a's shadow goes; b and the keep copy stay
        loaded(0x10).await;
        let taken = take_out(&session, &store, id, Resume::Keep).await;
        assert_eq!(taken.resume, Some(vec![0x10]));
        assert!(!out.join("a").exists(), "the shadow is gone");
        assert_eq!(std::fs::read(out.join("b")).unwrap(), files[1].1);
        assert_eq!(std::fs::read(d.join("keep").join("a")).unwrap(), files[0].1);
        // the load after: no full check, and librqbit makes the file again
        let load = async {
            let h = test_add(&session, &out, &info).await;
            h.wait_until_initialized().await
        };
        taken.load_by(&d, load).await.unwrap();
        assert_eq!(
            resume_data(&session, id),
            Some(vec![0x10]),
            "not hashed: a full check would have found c's piece too"
        );
        assert_eq!(
            std::fs::read(out.join("c")).unwrap(),
            files[2].1,
            "c's data is there"
        );
        assert!(out.join("a").is_file(), "made again at the load");
        take_out(&session, &store, id, Resume::Discard)
            .await
            .discard();

        // piece 2 kept: the shadow holds part of it and stays
        std::fs::write(out.join("a"), &files[0].1).unwrap();
        loaded(0x30).await;
        take_out(&session, &store, id, Resume::Keep).await.discard();
        assert_eq!(
            std::fs::read(out.join("a")).unwrap(),
            files[0].1,
            "kept piece"
        );

        // a kept copy of another length, or a link to the right one: the shadow stays
        std::fs::write(out.join("a"), b"").unwrap();
        std::fs::write(d.join("keep").join("a"), &files[0].1[1..]).unwrap();
        loaded(0x10).await;
        take_out(&session, &store, id, Resume::Keep).await.discard();
        assert!(out.join("a").exists(), "a short kept copy");
        std::fs::remove_file(d.join("keep").join("a")).unwrap();
        #[cfg(unix)]
        {
            std::fs::write(d.join("whole"), &files[0].1).unwrap();
            std::os::unix::fs::symlink(d.join("whole"), d.join("keep").join("a")).unwrap();
            loaded(0x10).await;
            take_out(&session, &store, id, Resume::Keep).await.discard();
            assert!(out.join("a").exists(), "a link as the kept copy");
            std::fs::remove_file(d.join("keep").join("a")).unwrap();
        }
        std::fs::write(out.join("a"), &files[0].1).unwrap();
        std::fs::write(d.join("keep").join("a"), &files[0].1).unwrap();

        // the keep copy gone: not a shadow the bridge can prove
        std::fs::remove_file(d.join("keep").join("a")).unwrap();
        loaded(0x10).await;
        take_out(&session, &store, id, Resume::Keep).await.discard();
        assert!(out.join("a").exists(), "no kept copy");

        // not kept at all, and a discard: nothing goes
        std::fs::write(d.join("keep").join("a"), &files[0].1).unwrap();
        index(kept(false));
        loaded(0x10).await;
        take_out(&session, &store, id, Resume::Keep).await.discard();
        assert!(out.join("a").exists(), "not kept");
        index(kept(true));
        loaded(0x10).await;
        take_out(&session, &store, id, Resume::Discard)
            .await
            .discard();
        assert!(out.join("a").exists(), "no pieces kept");
        session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn only_pieces_whose_every_file_is_synced_are_covered() {
        let (a, b, pad, c) = ("a", "b", "p", "c");
        // pieces of 10: a 0-1 and part of 2, b the rest of 2, padding in 3 with c, piece 4 not had
        let s = Snapshot {
            hx: String::new(),
            mem: vec![0xf0],
            piece: 10,
            files: vec![
                (0, 25, false),
                (25, 5, false),
                (30, 5, true),
                (35, 15, false),
            ],
            rels: [a, b, pad, c].map(PathBuf::from).to_vec(),
        };
        let of = |n: &[&str]| s.covered(&n.iter().map(PathBuf::from).collect());
        assert_eq!(of(&[]), [0x00]);
        assert_eq!(of(&[a]), [0xc0], "piece 2 is b's too");
        assert_eq!(of(&[b]), [0x00]);
        assert_eq!(of(&[a, b]), [0xe0]);
        assert_eq!(of(&[c]), [0x10], "padding is on no disk; no piece it lacks");
        assert_eq!(of(&[a, b, c]), [0xf0]);
    }

    #[test]
    fn a_file_to_sync_is_opened_as_it_is_inside_its_directory() {
        let d = std::env::temp_dir().join(format!("mote-flushsync-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("sub")).unwrap();
        std::fs::write(d.join("sub").join("a"), [1, 2, 3]).unwrap();
        sync_file(&d, Path::new("sub/a")).unwrap();
        assert_eq!(
            std::fs::read(d.join("sub").join("a")).unwrap(),
            [1, 2, 3],
            "unchanged"
        );
        let missing = sync_file(&d, Path::new("b"));
        assert_eq!(missing.unwrap_err().kind(), std::io::ErrorKind::NotFound);
        assert!(!d.join("b").exists(), "never created");
        assert!(sync_file(&d, Path::new("../x")).is_err(), "outside");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_failed_flush_is_logged_in_numbers_only() {
        assert_eq!(
            flush_failed_line(1, Some(28)),
            "cache: the pieces of 1 paused torrent(s) were not saved (os error 28); they are fetched or checked again"
        );
        assert_eq!(
            flush_failed_line(3, None),
            "cache: the pieces of 3 paused torrent(s) were not saved; they are fetched or checked again"
        );
    }

    #[test]
    fn a_resume_file_that_cannot_be_read_is_not_taken_for_missing() {
        let d = std::env::temp_dir().join(format!("mote-flushread-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let to = d.join("a.bitv");
        assert_eq!(read_resume(&to).unwrap(), None, "missing");
        std::fs::write(&to, [0xf0]).unwrap();
        assert_eq!(read_resume(&to).unwrap(), Some(vec![0xf0]));
        std::fs::remove_file(&to).unwrap();
        std::fs::create_dir(&to).unwrap();
        assert!(
            read_resume(&to).is_err(),
            "a directory: an error, not missing"
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    /// The writes themselves: over the file that is there (the same file, shortened when it was
    /// longer), never making one; a missing one is made whole.
    #[test]
    fn a_resume_file_is_written_in_place_or_made() {
        let d = std::env::temp_dir().join(format!("mote-flush-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join(crate::SESSION_DIR)).unwrap();
        let to = resume_path(&d, H);
        assert!(
            write_resume(&d, H, Flush::InPlace, &[0xf0]).is_err(),
            "no file"
        );
        assert!(!to.exists(), "none made");
        write_resume(&d, H, Flush::Create, &[0xf0, 0x80, 0x00]).unwrap();
        assert_eq!(std::fs::read(&to).unwrap(), [0xf0, 0x80, 0x00]);
        #[cfg(unix)]
        let ino = || std::os::unix::fs::MetadataExt::ino(&std::fs::metadata(&to).unwrap());
        #[cfg(unix)]
        let before = ino();
        write_resume(&d, H, Flush::InPlace, &[0xf8, 0x80]).unwrap();
        assert_eq!(std::fs::read(&to).unwrap(), [0xf8, 0x80], "shortened");
        #[cfg(unix)]
        assert_eq!(ino(), before, "the same file");
        write_resume(&d, H, Flush::Skip, &[0x00]).unwrap();
        assert_eq!(std::fs::read(&to).unwrap(), [0xf8, 0x80]);
        let n = std::fs::read_dir(d.join(crate::SESSION_DIR)).unwrap();
        assert_eq!(n.count(), 1, "no temporary file left");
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
    fn a_resume_file_is_tried_again_after_50_100_200_and_400_ms() {
        assert_eq!(RESUME_RETRY_MS, [50, 100, 200, 400]);
        let d = std::env::temp_dir().join(format!("mote-bitv3-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join(crate::SESSION_DIR)).unwrap();
        let ms = std::time::Duration::from_millis;
        let pending = || std::io::Error::from_raw_os_error(32);
        let (mut calls, mut waits) = (0, vec![]);
        let ok = put_resume_by(
            &d,
            H,
            &[0xe0],
            true,
            |t| waits.push(t),
            |tmp, to, data| {
                calls += 1;
                std::fs::write(tmp, data)?;
                if calls < 3 {
                    return Err(pending());
                }
                std::fs::rename(tmp, to)
            },
        );
        assert!(ok.is_ok(), "the third try");
        assert_eq!((calls, waits), (3, vec![ms(50), ms(100)]));
        assert_eq!(std::fs::read(resume_path(&d, H)).unwrap(), [0xe0]);
        let (mut calls, mut waits) = (0, vec![]);
        let failed = put_resume_by(
            &d,
            "ab",
            &[1],
            true,
            |t| waits.push(t),
            |tmp, _, data| {
                calls += 1;
                std::fs::write(tmp, data)?;
                Err(pending())
            },
        );
        assert!(failed.is_err());
        assert_eq!(calls, 5, "no more than 5");
        assert_eq!(waits, [ms(50), ms(100), ms(200), ms(400)], "750 ms in all");
        let n = std::fs::read_dir(d.join(crate::SESSION_DIR))
            .unwrap()
            .count();
        assert_eq!(n, 1, "no temporary file left");
        // an error that cannot pass, or anywhere but Windows: one try, no wait
        for (e, windows) in [
            (std::io::Error::from(std::io::ErrorKind::NotFound), true),
            (std::io::Error::from_raw_os_error(112), true),
            (pending(), false),
        ] {
            let (mut calls, mut waits) = (0, vec![]);
            let kind = e.kind();
            let mut e = Some(e);
            let r = put_resume_by(
                &d,
                "ab",
                &[1],
                windows,
                |t| waits.push(t),
                |_, _, _| {
                    calls += 1;
                    Err(e.take().unwrap_or_else(|| std::io::Error::other("again")))
                },
            );
            assert_eq!(r.unwrap_err().kind(), kind);
            assert_eq!((calls, waits.len()), (1, 0), "{kind:?} {windows}");
        }
        // the first try at once, and none after a success
        let mut waits = vec![];
        put_resume_by(
            &d,
            H,
            &[0xc0],
            true,
            |t| waits.push(t),
            |tmp, to, data| {
                std::fs::write(tmp, data)?;
                std::fs::rename(tmp, to)
            },
        )
        .unwrap();
        assert!(waits.is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Only an error that a moment can clear is tried again: Windows' access denied (a file
    /// librqbit just deleted, still open: "delete pending"), sharing and lock violations. A missing
    /// directory, a full disk, a read-only volume never pass by waiting; and elsewhere a rename
    /// replaces a file that is open or deleted at once, so nothing is.
    #[test]
    fn only_a_write_that_can_pass_is_tried_again() {
        use std::io::{Error, ErrorKind};
        let rows: Vec<(Error, bool, bool)> = vec![
            (Error::from_raw_os_error(5), true, true),
            (Error::from_raw_os_error(32), true, true),
            (Error::from_raw_os_error(33), true, true),
            (Error::from(ErrorKind::PermissionDenied), true, true),
            (Error::from_raw_os_error(2), true, false),
            (Error::from_raw_os_error(3), true, false),
            (Error::from_raw_os_error(19), true, false),
            (Error::from_raw_os_error(39), true, false),
            (Error::from_raw_os_error(112), true, false),
            (Error::from(ErrorKind::NotFound), true, false),
            (Error::other("x"), true, false),
            (Error::from_raw_os_error(5), false, false),
            (Error::from_raw_os_error(13), false, false),
            (Error::from(ErrorKind::PermissionDenied), false, false),
        ];
        for (e, windows, want) in rows {
            assert_eq!(may_pass(&e, windows), want, "{e:?} {windows}");
        }
    }

    #[test]
    fn the_exit_flush_says_what_it_did_not_save_in_numbers() {
        assert_eq!(exit_flush_line(3, 3, 0, None), None);
        assert_eq!(
            exit_flush_line(3, 3, 2, Some(5)),
            Some(flush_failed_line(2, Some(5)))
        );
        assert_eq!(
            exit_flush_line(5, 2, 1, Some(5)).unwrap(),
            "cache: at exit 3 of 5 paused torrent(s) were not reached in 3 s and 1 write(s) failed (os error 5); they are fetched or checked again"
        );
        assert_eq!(
            exit_flush_line(5, 2, 0, None).unwrap(),
            "cache: at exit 3 of 5 paused torrent(s) were not reached in 3 s and 0 write(s) failed; they are fetched or checked again"
        );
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
                engine: d.clone(),
            },
            false,
            1000,
        );
        let bitv = resume_path(&d, &hex(id));
        let loaded = || async { Ok::<_, ()>(load().await) };

        // What `remove_from_session` did, every take-out does: the bytes fetched so far are
        // carried over (a paused handle adds none; never counted twice).
        store.set_fetched_base(id, 7);
        let base = |store: &Store| {
            store
                .runtime
                .lock()
                .unwrap()
                .get(&id)
                .map(|r| r.fetched_base)
        };

        // Discard, discarded: out of the session, and nothing left to resume from
        let out = take_out(&session, &store, id, Resume::Discard).await;
        assert_eq!(base(&store), Some(7), "fetched bytes kept");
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
        store.runtime.lock().unwrap().remove(&id);
        take_out(&session, &store, id, Resume::Discard)
            .await
            .discard();
        assert_eq!(base(&store), Some(0), "recorded at the take-out");
        let _ = std::fs::remove_dir_all(&d);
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

    /// The defect and its fix against two real librqbit sessions on 127.0.0.1 (one seeds, one
    /// fetches, as in `preroll.rs`): 4 MiB fetched through a stream on a torrent that selects
    /// nothing (so librqbit's flush when a selection finishes never comes, nor its flush every
    /// 16 MiB) leave its resume file as the start's check wrote it while it runs; nothing is
    /// written while it runs; once paused, the file is the bitfield in memory, written over the
    /// same file librqbit holds open. Not on Windows: the seed listens (the firewall).
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_pause_writes_the_pieces_librqbit_had_not_written() {
        use librqbit::{ListenerMode, ListenerOptions, Session, SessionOptions};
        use std::time::Duration;
        const PIECE: usize = 16384;
        let d = std::env::temp_dir().join(format!("mote-flushpause-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let (seed_dir, get_dir) = (d.join("seed"), d.join("get"));
        std::fs::create_dir_all(&seed_dir).unwrap();
        std::fs::create_dir_all(&get_dir).unwrap();
        let len = 4 * 1024 * 1024;
        let data: Vec<u8> = (0..len).map(|i| (i / PIECE % 251) as u8).collect();
        let info = test_torrent(&seed_dir, &[("a.mkv", data)]);
        let seed = Session::new_with_opts(
            seed_dir.clone(),
            SessionOptions {
                dht: None,
                disable_local_service_discovery: true,
                listen: Some(ListenerOptions {
                    mode: ListenerMode::TcpOnly,
                    listen_addr: (std::net::Ipv4Addr::LOCALHOST, 0).into(),
                    ipv4_only: true,
                    ..Default::default()
                }),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let opts = AddTorrentOptions {
            overwrite: true,
            output_folder: Some(seed_dir.to_str().unwrap().into()),
            ..Default::default()
        };
        let add = AddTorrent::TorrentFileBytes(torrent_bytes(&info, &[]).into());
        let s = seed.add_torrent(add, Some(opts)).await.unwrap();
        s.into_handle()
            .unwrap()
            .wait_until_initialized()
            .await
            .unwrap();
        let at = seed.listen_addr().unwrap();

        let get = test_session(&get_dir, None).await;
        // the bridge's own layout: the session's folder is the cache, each torrent in `<hash>`
        let out = get_dir.join(hex(parse_info(&info).unwrap().hash));
        let opts = AddTorrentOptions {
            paused: true,
            only_files: Some(vec![]),
            overwrite: true,
            output_folder: Some(out.to_str().unwrap().into()),
            initial_peers: Some(vec![at]),
            ..Default::default()
        };
        let add = AddTorrent::TorrentFileBytes(torrent_bytes(&info, &[]).into());
        let h = get.add_torrent(add, Some(opts)).await.unwrap();
        let h = h.into_handle().unwrap();
        h.wait_until_initialized().await.unwrap();
        let id = h.info_hash();
        let bitv = resume_path(&get_dir, &hex(id));
        let pieces = len / PIECE / 8;
        assert_eq!(
            std::fs::read(&bitv).unwrap(),
            vec![0; pieces],
            "checked: none"
        );
        #[cfg(unix)]
        let ino = || std::os::unix::fs::MetadataExt::ino(&std::fs::metadata(&bitv).unwrap());
        #[cfg(unix)]
        let before = ino();

        let flush = || {
            let dirs = Dirs {
                data: get_dir.clone(),
                cache: get_dir.clone(),
                keep: get_dir.join("keep"),
                engine: get_dir.clone(),
            };
            flush_resume(get.clone(), dirs, h.clone(), Default::default(), sync_file)
        };
        get.unpause(&h).await.unwrap();
        let stream = crate::store::preroll::open_stream(h.clone(), 0)
            .await
            .unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(60);
        while resume_data(&get, id) != Some(vec![0xff; pieces]) {
            assert!(
                std::time::Instant::now() < deadline,
                "the whole file fetched"
            );
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        drop(stream);
        assert_eq!(run_of(&h), Run::Live);
        assert_eq!(flush().await, Ok(Flush::Skip), "running");
        assert_eq!(
            std::fs::read(&bitv).unwrap(),
            vec![0; pieces],
            "librqbit wrote none of them"
        );

        get.pause(&h).await.unwrap();
        // the data file must be there to be made durable first: without it nothing is written
        let file = out.join("a.mkv");
        let aside = out.join("a.aside");
        std::fs::rename(&file, &aside).unwrap();
        assert_eq!(flush().await, Err(Some(2)), "missing");
        assert_eq!(
            std::fs::read(&bitv).unwrap(),
            vec![0; pieces],
            "not written"
        );
        std::fs::rename(&aside, &file).unwrap();
        assert_eq!(flush().await, Ok(Flush::InPlace));
        assert_eq!(std::fs::read(&bitv).unwrap(), vec![0xff; pieces], "written");
        #[cfg(unix)]
        assert_eq!(ino(), before, "the same file");
        assert_eq!(flush().await, Ok(Flush::Skip), "once");
        get.stop().await;
        seed.stop().await;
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
    /// What `/state`'s `fallback` and `reload_of` read off a loaded handle: its private flag is
    /// its info dict's (`handle_private`, never the disk), and its trackers are the ones its load
    /// gave it, as parsed URLs (`handle_trackers`). Added paused: nothing is announced.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_handle_says_what_its_info_dict_and_its_load_gave() {
        let d = std::env::temp_dir().join(format!("mote-handle-says-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let out = d.join("data");
        std::fs::create_dir_all(&out).unwrap();
        let session = test_session(&d, None).await;
        let given: Vec<String> = [
            "udp://tracker.example.org:1337/announce",
            "http://other.example.org:80/announce",
            "UDP://third.example.org:6969/announce",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        for (name, private) in [("pub", false), ("priv", true)] {
            let data: Vec<u8> = (0..16384 * 2)
                .map(|i| (i % 251) as u8 + private as u8)
                .collect();
            let mut info = test_torrent(&out, &[(name, data)]);
            if private {
                info.pop();
                info.extend(b"7:privatei1ee");
            }
            assert_eq!(parse_info(&info).unwrap().private, private, "{name}");
            let opts = AddTorrentOptions {
                paused: true,
                only_files: Some(vec![]),
                overwrite: true,
                output_folder: Some(out.to_str().unwrap().into()),
                ..Default::default()
            };
            let add = AddTorrent::TorrentFileBytes(torrent_bytes(&info, &given).into());
            let h = session.add_torrent(add, Some(opts)).await.unwrap();
            let h = h.into_handle().unwrap();
            assert_eq!(handle_private(&h), private, "{name}");
            let held = handle_trackers(&h);
            assert!(crate::trackers::same_set(&held, &given), "{name}: {held:?}");
            assert!(!crate::trackers::fallback_in_use(&held, &[]), "{name}");
        }
        // 0.8.0, the union at its largest: 32 of its own and 12 public, all reported back (`held`
        // compares what a handle holds with what a load gives).
        let own: Vec<String> = (0..crate::netguard::MAX_TRACKERS)
            .map(|i| format!("udp://t{i}.example.org:6969/announce"))
            .collect();
        let union: Vec<String> = own
            .iter()
            .cloned()
            .chain(crate::trackers::public_list()[..crate::trackers::PUBLIC_PER_TORRENT].to_vec())
            .collect();
        assert_eq!(union.len(), 44);
        let data: Vec<u8> = (0..16384 * 2).map(|i| (i % 251) as u8 + 2).collect();
        let info = test_torrent(&out, &[("union", data)]);
        let opts = AddTorrentOptions {
            paused: true,
            only_files: Some(vec![]),
            overwrite: true,
            output_folder: Some(out.to_str().unwrap().into()),
            ..Default::default()
        };
        let add = AddTorrent::TorrentFileBytes(torrent_bytes(&info, &union).into());
        let h = session.add_torrent(add, Some(opts)).await.unwrap();
        let h = h.into_handle().unwrap();
        let held = handle_trackers(&h);
        assert!(crate::trackers::same_set(&held, &union), "{held:?}");
        assert!(crate::trackers::public_in_use(&held, &own));
        assert!(!crate::trackers::fallback_in_use(&held, &own));
        session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }
}
