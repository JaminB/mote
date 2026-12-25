use super::*;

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
#[cfg(test)]
fn copy_new(a: &Path, b: &Path) -> std::io::Result<()> {
    copy_new_until(a, b, &AtomicBool::new(false))
}

/// How much a keep copy writes between two looks at its stop flag.
const COPY_BLOCK: usize = 1 << 20;

/// `copy_new`, given up between two blocks once `stop` is set (a forget, a drop, a mode change,
/// the exit): a keep copy runs without `ops` for minutes, and stops within a block.
fn copy_new_until(a: &Path, b: &Path, stop: &AtomicBool) -> std::io::Result<()> {
    use std::io::{Read, Write};
    let mut from = std::fs::File::open(a)?;
    let mut to = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(b)?;
    let mut buf = vec![0u8; COPY_BLOCK];
    loop {
        if stop.load(Ordering::Relaxed) {
            return Err(std::io::Error::other("the copy was stopped"));
        }
        let n = match from.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        to.write_all(&buf[..n])?;
    }
    to.sync_all()
}

/// Moves one file into the keep directory, only if its place is still free: two names that
/// differ only in case are one file on most keep volumes, and the second must not replace the first
/// (it is tried again later, under another name). The bridge runs its two steps apart
/// (`keep_first`, `copy_part`, `finish_copy`), to record a part file only when one is made.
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
/// `Ok(false)`: another volume, a copy is needed (`start_copy`); no part file is made before then.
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

/// A keep move across volumes, its first step (`start_copy`, run without `ops`): the cache file
/// copied to its part file (`keep_part_path`), a part at `part` removed first when the record holds
/// it (`leftover`: the bridge's own, from a crash or a removal that failed; one the record does not
/// hold is not touched, `copy_new` refuses it). A copy that fails takes its part away again.
fn copy_part(
    src: &Path,
    part: &Path,
    leftover: bool,
    copy: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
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
    if let Err(e) = copy(src, part) {
        // a part name already there is someone else's file: left alone
        let refused = e.kind() == std::io::ErrorKind::AlreadyExists;
        if !refused {
            let _ = std::fs::remove_file(part);
        }
        return Copied {
            result: Err(e),
            refused,
        };
    }
    Copied {
        result: Ok(()),
        refused: false,
    }
}

/// Its last step (`place_copy`, under `ops`, the torrent taken out): the whole part linked into
/// place (`place_part`), then the cache's copy goes; if it cannot, the placed copy goes again.
fn finish_copy(
    src: &Path,
    dst: &Path,
    part: &Path,
    link: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
) -> std::io::Result<()> {
    place_part(part, dst, link).and_then(|()| {
        std::fs::remove_file(src).inspect_err(|_| {
            let _ = std::fs::remove_file(dst);
        })
    })
}

/// Both steps at once, as the tests drive them.
#[cfg(test)]
fn keep_copy_over(
    src: &Path,
    dst: &Path,
    part: &Path,
    leftover: bool,
    copy: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
    link: impl Fn(&Path, &Path) -> std::io::Result<()>,
) -> Copied {
    let c = copy_part(src, part, leftover, copy);
    if c.result.is_err() {
        return c;
    }
    Copied {
        result: finish_copy(src, dst, part, link),
        refused: false,
    }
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
pub(super) fn record_part(record: &mut Vec<PathBuf>, p: &Path) -> bool {
    let had = record.iter().any(|x| x == p);
    if !had {
        record.push(p.to_path_buf());
    }
    had
}

/// After a copy: its entry leaves the record only once its file is known gone (or not ours: `Copied::refused`).
pub(super) fn settle_part(record: &mut Vec<PathBuf>, p: &Path, gone: bool) {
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

/// A torrent's piece length, total length and each file's (offset, length): what `land` needs to
/// clear a kept file's pieces.
struct Geo {
    piece: u64,
    total: u64,
    offsets: Vec<(u64, u64)>,
}

fn geo_of(h: &ManagedTorrent) -> Result<Geo, Fail> {
    h.with_metadata(|m| Geo {
        piece: m.lengths().default_piece_length() as u64,
        total: m.lengths().total_length(),
        offsets: m
            .file_infos
            .iter()
            .map(|f| (f.offset_in_torrent, f.len))
            .collect(),
    })
    .map_err(fail_internal)
}

/// File `i` of the torrent taken out (`out`) landed in the keep directory at `rel`: its pieces
/// cleared in what the take-out kept (`clear_file_pieces`: librqbit re-creates it empty, and a
/// claimed piece there would fail its sample check and cost a check of every piece), marked kept,
/// the index saved and the pieces left written to its resume file, so a quit or an update part
/// way loses no kept file and no piece.
async fn land(store: &Store, out: &mut Removed, i: usize, rel: PathBuf, geo: &Geo) {
    let hx = out.hx.clone();
    if let (Some(have), Some(&(off, len))) = (out.resume.as_mut(), geo.offsets.get(i)) {
        clear_file_pieces(have, geo.piece, geo.total, off, len);
    }
    if let Some(e) = store.index.lock().unwrap().torrents.get_mut(&hx) {
        e.files[i].kept = Some(rel);
    }
    store.retry.lock().unwrap().forget_one(&format!("{hx}/{i}"));
    store.mark_dirty();
    store.save();
    if let Some(have) = &out.resume {
        if let Err(e) = put_resume_off(&store.dirs.cache, &hx, have).await {
            elogln!("cache: resume data of {hx}: {e}");
        }
    }
    logln!("Kept file {i} of {hx}");
}

/// Complete keep-mode files leave the cache for the keep directory, all of a torrent's in one take
/// out. librqbit cannot relocate a file it has open, so: 1. the torrent is taken out keeping its
/// verified pieces (paused or live here: from memory); 2. the files move one by one, each in its own
/// blocking task, `ops` still held, each one on the same volume linked into place (`keep_first`)
/// and, as it lands, kept (`land`); 3. the torrent is loaded again from the pieces left, so only a
/// sample is checked; 4. a file on another volume is copied from then on (`start_copy`), without
/// `ops` and with the torrent loaded, and kept by a later tick (`settle_copies`). A file that could
/// not be moved stays in the cache and is tried again after a backoff (`ErrorRetry`, keyed
/// `<hash>/<file>`), not under the next free name 2 s later; one whose copy is under way waits for it.
pub(super) async fn move_to_keep(app: &App, hx: &str, files: &[usize]) -> Result<(), Fail> {
    let id = Id20::from_str(hx).map_err(fail_internal)?;
    let h = app
        .session
        .get(TorrentIdOrHash::Hash(id))
        .ok_or_else(|| fail_internal("not loaded"))?;
    let geo = geo_of(&h)?;
    let info = std::fs::read(app.store.info_path(hx)).map_err(fail_internal)?;
    let meta = parse_info(&info).map_err(fail_internal)?;
    let multi = meta.files.len() > 1;
    let name = app.store.entry(hx).map(|e| e.name).unwrap_or_default();
    let now = std::time::Instant::now();
    let key = |i: usize| format!("{hx}/{i}");
    let cands: Vec<(usize, Option<PathBuf>)> = files
        .iter()
        .filter(|&&i| !app.store.copying(hx, Some(i)))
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
    let mut to_copy = Vec::new();
    for (m, dst) in moves {
        let (s, d) = (m.src.clone(), dst.clone());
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
            // another volume: copied once the torrent is loaded again, without `ops`
            Ok(Ok(false)) => {
                to_copy.push((m, dst));
                continue;
            }
            Ok(Ok(true)) => Ok(Ok(())),
            other => other.map(|r| r.map(|_| ())),
        };
        let KeepMove { i, src, rel } = m;
        if moved_file(r.as_ref().ok(), src.exists(), dst.exists()) {
            land(&app.store, &mut out, i, rel, &geo).await;
        } else {
            app.store.retry.lock().unwrap().record(&key(i), now);
            match r {
                Ok(Err(e)) => elogln!("cache: keeping file {i} of {hx}: {e}"),
                Ok(Ok(())) => {}
                Err(e) => elogln!("cache: keeping file {i} of {hx}: {e}"),
            }
        }
    }
    let loaded = out.load(app).await.map(|_| ());
    for (KeepMove { i, src, rel }, dst) in to_copy {
        if let Err(e) = start_copy(&app.store, hx, i, src, dst, rel) {
            // its part not recorded on disk: no copy now; a failed move, tried after its backoff
            app.store.retry.lock().unwrap().record(&key(i), now);
            elogln!("cache: keeping file {i} of {hx}: {e}");
        }
    }
    loaded
}

/// A keep copy across volumes (`start_copy`) not settled yet (`settle_copies`): file `i` of `hx`,
/// from `src` in the cache to `part`, then to `dst` (`rel` in the keep directory).
pub(super) struct KeepCopy {
    hx: String,
    i: usize,
    src: PathBuf,
    dst: PathBuf,
    rel: PathBuf,
    part: PathBuf,
    /// The cache file's length and change time when the copy began (`Ready::source_same`).
    was: (u64, Option<std::time::SystemTime>),
    /// Set by a forget, a drop, a mode change or the exit: the copy stops within a block.
    stop: Arc<AtomicBool>,
    job: Job,
}

enum Job {
    /// The copy runs, in a blocking task of its own; nothing holds `ops` for it.
    Running(tokio::task::JoinHandle<Copied>),
    /// Copied whole: its commit waits (a reader, a load).
    Copied,
}

impl KeepCopy {
    fn finished(&self) -> bool {
        match &self.job {
            Job::Running(t) => t.is_finished(),
            Job::Copied => true,
        }
    }
}

impl Store {
    /// Is a keep copy of `hx` (of file `i`, or of any) under way or waiting for its commit? Such a
    /// torrent is not evicted, and the file is not moved again meanwhile.
    pub(super) fn copying(&self, hx: &str, i: Option<usize>) -> bool {
        self.copies
            .lock()
            .unwrap()
            .iter()
            .any(|c| c.hx == hx && i.is_none_or(|i| c.i == i))
    }

    /// At exit: every keep copy stops within a block and takes its part away; a part left (a copy
    /// already whole, a hard kill) stays recorded and is swept at the next start.
    pub fn stop_copies(&self) {
        for c in self.copies.lock().unwrap().iter() {
            c.stop.store(true, Ordering::Relaxed);
        }
    }

    fn take_copies(&self, which: impl Fn(&KeepCopy) -> bool) -> Vec<KeepCopy> {
        let mut all = self.copies.lock().unwrap();
        let (out, keep): (Vec<_>, Vec<_>) = all.drain(..).partition(|c| which(c));
        *all = keep;
        out
    }
}

/// A file's length and change time, as `Ready::source_same` compares them.
fn stamp(p: &Path) -> std::io::Result<(u64, Option<std::time::SystemTime>)> {
    let m = std::fs::metadata(p)?;
    Ok((m.len(), m.modified().ok()))
}

/// Starts file `i`'s copy across volumes (`copy_part`), its part recorded on disk first
/// (`note_part`; an error: no copy), in a blocking task of its own: nothing holds `ops` for it,
/// and the torrent stays loaded, so a play reads the cache copy meanwhile. `settle_copies` ends it.
fn start_copy(
    store: &Store,
    hx: &str,
    i: usize,
    src: PathBuf,
    dst: PathBuf,
    rel: PathBuf,
) -> std::io::Result<()> {
    let part = keep_part_path(&dst);
    let was = stamp(&src)?;
    let leftover = store.note_part(&part)?;
    let stop = Arc::new(AtomicBool::new(false));
    let (s, p, halt) = (src.clone(), part.clone(), stop.clone());
    let task = tokio::task::spawn_blocking(move || {
        copy_part(&s, &p, leftover, |a, b| copy_new_until(a, b, &halt))
    });
    store.copies.lock().unwrap().push(KeepCopy {
        hx: hx.to_string(),
        i,
        src,
        dst,
        rel,
        part,
        was,
        stop,
        job: Job::Running(task),
    });
    Ok(())
}

/// What the tick sees of a finished keep copy, under `ops` (`ready_facts`), for `commit_ready`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Ready {
    /// The copy answered that the part is whole.
    copied: bool,
    /// Stopped: a forget, a drop, a mode change or the exit.
    stopped: bool,
    /// The file is still in the index, in keep mode and not kept.
    wanted: bool,
    /// Its torrent is in the session and not checking.
    loaded: bool,
    /// Every piece of the file is in its bitfield.
    verified: bool,
    /// The cache file has the file's length and the length and change time it had at the start.
    source_same: bool,
    /// The part is in the record and a regular file of that length.
    part_ours: bool,
    /// Nothing is at its place in the keep directory.
    place_free: bool,
    /// The torrent is being read (a play, a peek).
    read: bool,
}

/// What becomes of a finished keep copy.
#[derive(Debug, PartialEq, Eq)]
enum Commit {
    /// Put in its place now (`place_copy`).
    Place,
    /// Left for a later tick: the torrent is read, or not loaded to be checked.
    Wait,
    /// The part goes; tried again after the backoff when `retry`.
    Drop { retry: bool },
}

/// The commit of a keep copy, decided again under `ops` since nothing held it during the copy: the
/// file still wanted kept, the torrent loaded with the file's pieces verified, the cache file as it
/// was, the part the bridge's own, its place still free, nobody reading; else the part goes. A read
/// only delays it: the cache copy stays whole and verified until the commit.
fn commit_ready(r: Ready) -> Commit {
    if r.stopped || !r.wanted {
        return Commit::Drop { retry: false };
    }
    if !r.copied {
        return Commit::Drop { retry: true };
    }
    if !r.loaded {
        return Commit::Wait;
    }
    if !r.verified || !r.source_same || !r.part_ours || !r.place_free {
        return Commit::Drop { retry: true };
    }
    if r.read {
        return Commit::Wait;
    }
    Commit::Place
}

fn ready_facts(
    session: &Arc<librqbit::Session>,
    store: &Store,
    c: &KeepCopy,
    copied: bool,
) -> Ready {
    let id = Id20::from_str(&c.hx).ok();
    let h = id.and_then(|id| session.get(TorrentIdOrHash::Hash(id)));
    let f = store.entry(&c.hx).and_then(|e| e.files.get(c.i).cloned());
    let len = f.as_ref().map(|f| f.length);
    let part_len = std::fs::symlink_metadata(&c.part)
        .ok()
        .filter(|m| m.file_type().is_file())
        .map(|m| m.len());
    Ready {
        copied,
        stopped: c.stop.load(Ordering::Relaxed),
        wanted: f
            .as_ref()
            .is_some_and(|f| f.mode == Mode::Keep && f.kept.is_none()),
        loaded: h.as_ref().is_some_and(|h| run_of(h).settled()),
        verified: h
            .as_ref()
            .is_some_and(|h| len.is_some() && file_bytes(session, h).get(c.i).copied() == len),
        source_same: Some(c.was.0) == len && stamp(&c.src).ok() == Some(c.was),
        part_ours: store.index.lock().unwrap().parts.contains(&c.part) && part_len == len,
        place_free: std::fs::symlink_metadata(&c.dst)
            .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound),
        read: id.is_some_and(|id| store.any_readers(id)),
    }
}

/// Settles one keep copy that ended (or was stopped, then awaited): `commit_ready` on what is seen
/// now. A torrent taken out to put it in place is given back, for the caller to load again.
async fn settle(
    session: &Arc<librqbit::Session>,
    store: &Store,
    mut c: KeepCopy,
) -> Option<Removed> {
    let key = format!("{}/{}", c.hx, c.i);
    let (copied, refused, why) = match std::mem::replace(&mut c.job, Job::Copied) {
        Job::Copied => (true, false, None),
        Job::Running(t) => match t.await {
            Ok(Copied { result: Ok(()), .. }) => (true, false, None),
            Ok(Copied {
                result: Err(e),
                refused,
            }) => (false, refused, Some(e.to_string())),
            // a copy task that died leaves its part recorded while it is there
            Err(e) => (false, false, Some(e.to_string())),
        },
    };
    match commit_ready(ready_facts(session, store, &c, copied)) {
        Commit::Wait => {
            store.copies.lock().unwrap().push(c);
            None
        }
        Commit::Drop { retry } => {
            if copied {
                let _ = remove_part_file(&c.part);
            }
            store.part_done(&c.part, refused);
            if retry {
                store
                    .retry
                    .lock()
                    .unwrap()
                    .record(&key, std::time::Instant::now());
                let why = why.unwrap_or_else(|| "it changed during its copy".into());
                elogln!("cache: keeping file {} of {}: {why}", c.i, c.hx);
            }
            None
        }
        Commit::Place => place_copy(session, store, &c).await,
    }
}

/// A whole copy put in its place, under `ops`: the torrent taken out keeping its pieces, the part
/// linked into place and the cache's copy removed (`finish_copy`), the file kept as it lands
/// (`land`); else tried again after the backoff. The torrent taken out goes back to the caller.
async fn place_copy(
    session: &Arc<librqbit::Session>,
    store: &Store,
    c: &KeepCopy,
) -> Option<Removed> {
    let id = Id20::from_str(&c.hx).ok()?;
    let geo = session
        .get(TorrentIdOrHash::Hash(id))
        .and_then(|h| geo_of(&h).ok());
    let Some(geo) = geo else {
        // seen loaded a moment ago, under the same `ops`: never; the part goes
        let _ = remove_part_file(&c.part);
        store.part_done(&c.part, false);
        return None;
    };
    let mut out = take_out(session, store, id, Resume::Keep).await;
    let (s, d, p) = (c.src.clone(), c.dst.clone(), c.part.clone());
    let r = tokio::task::spawn_blocking(move || {
        finish_copy(&s, &d, &p, |a, b| std::fs::hard_link(a, b))
    })
    .await;
    store.part_done(&c.part, false);
    if moved_file(r.as_ref().ok(), c.src.exists(), c.dst.exists()) {
        land(store, &mut out, c.i, c.rel.clone(), &geo).await;
    } else {
        let key = format!("{}/{}", c.hx, c.i);
        store
            .retry
            .lock()
            .unwrap()
            .record(&key, std::time::Instant::now());
        let why = match r {
            Ok(Err(e)) => e.to_string(),
            Ok(Ok(())) => String::new(),
            Err(e) => e.to_string(),
        };
        elogln!("cache: keeping file {} of {}: {why}", c.i, c.hx);
    }
    Some(out)
}

/// Run by `tick` under `ops`: every keep copy that ended is settled (`settle`), and a torrent taken
/// out to put one in place is loaded again. A copy still running is left alone.
pub(super) async fn settle_copies(app: &App) {
    for c in app.store.take_copies(KeepCopy::finished) {
        if let Some(out) = settle(&app.session, &app.store, c).await {
            if let Err(e) = out.load(app).await {
                elogln!("cache: keeping files: {}", e.logged());
            }
        }
    }
}

/// Under `ops`, before a torrent's data goes (forget, drop, eviction) or its files leave keep mode:
/// their copies are stopped, awaited (a block at most) and settled, their parts removed.
pub(super) async fn cancel_copies(app: &App, hx: &str, files: Option<&[usize]>) {
    let which = |c: &KeepCopy| c.hx == hx && files.is_none_or(|f| f.contains(&c.i));
    for c in app.store.take_copies(which) {
        c.stop.store(true, Ordering::Relaxed);
        if let Some(out) = settle(&app.session, &app.store, c).await {
            // never: a stopped copy is not placed
            out.discard();
        }
    }
}

/// A kept file goes back under the cache rules: drop the torrent, move the file to its
/// place in the cache, add the torrent back so librqbit re-verifies every piece. A torrent not in
/// the session may have pieces waiting for its next load (parked on disk, or in `unloaded`), the
/// file's among them cleared when it was kept: they go too (`forget_pieces`), or the load would
/// resume from them and fetch the file again rather than find it.
pub(super) async fn move_from_keep(app: &App, hx: &str, i: usize) -> Result<(), Fail> {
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum KeptAction {
    Delete,
    Leave,
}

pub(super) fn delete_kept_file(app: &App, f: &FileEntry) {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::test_support::*;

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

    /// 0.8.1: the commit of a keep copy that ran without `ops`, decided again under it. Every fact
    /// alone, from a copy that may be placed: a stop or a file no longer wanted drops the part and
    /// waits for nothing; a copy that failed, a file not verified, a source changed, a part not the
    /// bridge's own or a place taken drop it and try again later; a torrent not loaded or being
    /// read waits, the cache copy left whole.
    #[test]
    fn a_keep_copy_is_put_in_place_only_when_nothing_changed() {
        let ok = Ready {
            copied: true,
            stopped: false,
            wanted: true,
            loaded: true,
            verified: true,
            source_same: true,
            part_ours: true,
            place_free: true,
            read: false,
        };
        assert_eq!(commit_ready(ok), Commit::Place);
        let rows: [(&str, Ready, Commit); 9] = [
            (
                "stopped (forget, drop, a mode change, the exit)",
                Ready {
                    stopped: true,
                    ..ok
                },
                Commit::Drop { retry: false },
            ),
            (
                "no longer wanted kept",
                Ready {
                    wanted: false,
                    ..ok
                },
                Commit::Drop { retry: false },
            ),
            (
                "the copy failed (a full disk, a read error)",
                Ready {
                    copied: false,
                    ..ok
                },
                Commit::Drop { retry: true },
            ),
            (
                "not loaded: nothing to check the pieces against",
                Ready {
                    loaded: false,
                    ..ok
                },
                Commit::Wait,
            ),
            (
                "a piece no longer verified",
                Ready {
                    verified: false,
                    ..ok
                },
                Commit::Drop { retry: true },
            ),
            (
                "the source changed",
                Ready {
                    source_same: false,
                    ..ok
                },
                Commit::Drop { retry: true },
            ),
            (
                "the part is not the bridge's recorded one",
                Ready {
                    part_ours: false,
                    ..ok
                },
                Commit::Drop { retry: true },
            ),
            (
                "its place was taken",
                Ready {
                    place_free: false,
                    ..ok
                },
                Commit::Drop { retry: true },
            ),
            (
                "a play reads the cache copy",
                Ready { read: true, ..ok },
                Commit::Wait,
            ),
        ];
        for (why, r, want) in rows {
            assert_eq!(commit_ready(r), want, "{why}");
        }
        // a stop wins over everything, a read never saves a changed source
        let all_bad = Ready {
            copied: false,
            loaded: false,
            verified: false,
            read: true,
            ..ok
        };
        assert_eq!(
            commit_ready(Ready {
                stopped: true,
                ..all_bad
            }),
            Commit::Drop { retry: false }
        );
        assert_eq!(
            commit_ready(Ready {
                source_same: false,
                read: true,
                ..ok
            }),
            Commit::Drop { retry: true },
            "changed while read"
        );
        assert_eq!(
            commit_ready(Ready {
                copied: false,
                loaded: false,
                ..ok
            }),
            Commit::Drop { retry: true },
            "a failed copy does not wait for a load"
        );
    }

    /// A keep copy stopped (`stop` set) ends at its next block with an error, not as copied, and
    /// its part goes (`copy_part`); the source is untouched. One not stopped copies every block.
    #[test]
    fn a_stopped_keep_copy_ends_and_leaves_no_part() {
        let d = std::env::temp_dir().join(format!("mote-copystop-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let (src, part) = (d.join("a.mkv"), d.join(".a.mkv.mote-part"));
        let body: Vec<u8> = (0..COPY_BLOCK * 2 + 7).map(|i| (i % 251) as u8).collect();
        std::fs::write(&src, &body).unwrap();
        let stop = AtomicBool::new(true);
        let c = copy_part(&src, &part, false, |a, b| copy_new_until(a, b, &stop));
        assert!(c.result.is_err() && !c.refused);
        assert!(!part.exists(), "its part went");
        assert_eq!(std::fs::read(&src).unwrap(), body, "source intact");
        stop.store(false, Ordering::Relaxed);
        let c = copy_part(&src, &part, false, |a, b| copy_new_until(a, b, &stop));
        c.result.unwrap();
        assert_eq!(std::fs::read(&part).unwrap(), body, "every block");
        // a part already there that the record does not hold is refused, and stays
        let c = copy_part(&src, &part, false, |a, b| copy_new_until(a, b, &stop));
        assert!(c.refused);
        assert_eq!(std::fs::read(&part).unwrap(), body);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Waits for every keep copy of `store` to end.
    async fn all_finished(store: &Store) {
        while !store.copies.lock().unwrap().iter().all(KeepCopy::finished) {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
    }

    /// The one keep copy of `store`, once ended.
    #[cfg(not(windows))]
    async fn finished_copy(store: &Store) -> KeepCopy {
        all_finished(store).await;
        store.take_copies(|_| true).pop().unwrap()
    }

    /// `start_copy`: the part is recorded on disk before the copy (a quit or a hard kill part way
    /// leaves it to the start sweep), the copy runs in its own task with nothing held, and the file
    /// counts as copying (not moved again, its torrent not evicted) until it is settled. The exit
    /// stops every copy; a file not recorded on disk starts none.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_keep_copy_is_recorded_first_and_runs_on_its_own() {
        let d = std::env::temp_dir().join(format!("mote-copystart-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("keep")).unwrap();
        std::fs::create_dir_all(d.join("index")).unwrap();
        let store = test_store(&d);
        let src = d.join("a.mkv");
        std::fs::write(&src, b"whole file").unwrap();
        let dst = d.join("keep").join("a.mkv");
        let part = keep_part_path(&dst);
        start_copy(&store, H, 0, src.clone(), dst.clone(), "a.mkv".into()).unwrap();
        let (on_disk, _) = load_index(&d.join("index").join("index.json"), now());
        assert_eq!(
            on_disk.parts,
            std::slice::from_ref(&part),
            "recorded on disk first"
        );
        assert!(store.copying(H, Some(0)) && store.copying(H, None));
        assert!(!store.copying(H, Some(1)) && !store.copying("other", None));
        all_finished(&store).await;
        assert_eq!(std::fs::read(&part).unwrap(), b"whole file");
        assert!(
            src.exists() && !dst.exists(),
            "nothing moved before the commit"
        );
        store.stop_copies();
        assert!(store.copies.lock().unwrap()[0].stop.load(Ordering::Relaxed));
        let taken = store.take_copies(|c| c.i == 0);
        assert_eq!(taken.len(), 1);
        assert!(!store.copying(H, None), "taken");
        // a source that is not there: no part recorded, no copy
        let e = start_copy(
            &store,
            H,
            1,
            d.join("gone"),
            d.join("keep").join("b"),
            "b".into(),
        );
        assert!(e.is_err());
        assert!(!store.copying(H, Some(1)));
        assert_eq!(store.index.lock().unwrap().parts, [part]);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// The keep copy against a real librqbit session (Linux in CI only): the copy runs with the
    /// torrent loaded while its file is read through librqbit (served whole, every piece still
    /// verified), a read delays the commit, a torrent not loaded waits; then the commit puts it in
    /// place and the load resumes from the pieces left (no full check). Then each way a copy is
    /// dropped: the file left keep mode, its place taken, its source changed, stopped, and a copy
    /// that failed; each leaves the cache copy and anything at the place untouched, no part and no
    /// record.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_keep_copy_runs_beside_a_read_and_commits_only_when_nothing_changed() {
        use tokio::io::AsyncReadExt;
        let d = std::env::temp_dir().join(format!("mote-keepcopy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let out = d.join("data");
        std::fs::create_dir_all(&out).unwrap();
        std::fs::create_dir_all(d.join("keep")).unwrap();
        std::fs::create_dir_all(d.join("index")).unwrap();
        let files = keep_files();
        let info = test_torrent(&out, &files);
        let session = test_session(&d, None).await;
        let store = test_store(&d);
        let h = test_add(&session, &out, &info).await;
        h.wait_until_initialized().await.unwrap();
        let id = h.info_hash();
        let hx = hex(id);
        let mut e = entry(vec![
            file(Mode::Keep, false, false),
            file(Mode::Stream, false, false),
        ]);
        e.files[0].length = files[0].1.len() as u64;
        e.files[1].length = files[1].1.len() as u64;
        store.index.lock().unwrap().torrents.insert(hx.clone(), e);
        let (src, dst) = (out.join("a"), d.join("keep").join("a"));
        let part = keep_part_path(&dst);
        let start = |store: &Store| {
            start_copy(store, &hx, 0, src.clone(), dst.clone(), "a".into()).unwrap();
        };

        // a play during the copy reads the cache copy, whole and verified
        start(&store);
        let mut read = Vec::new();
        h.clone()
            .stream(0)
            .await
            .unwrap()
            .read_to_end(&mut read)
            .await
            .unwrap();
        assert_eq!(read, files[0].1, "served from the cache copy");
        let c = finished_copy(&store).await;
        assert_eq!(std::fs::read(&part).unwrap(), files[0].1);
        assert_eq!(
            resume_data(&session, id),
            Some(vec![0xfc]),
            "every piece verified"
        );
        // a reader: the commit waits, the copy stays
        let act = store.activity(id, 0);
        act.readers.fetch_add(1, Ordering::SeqCst);
        assert!(settle(&session, &store, c).await.is_none());
        assert!(store.copying(&hx, Some(0)), "waits");
        assert!(src.exists() && part.exists() && !dst.exists());
        act.readers.fetch_sub(1, Ordering::SeqCst);
        // not loaded: waits too
        drop(h);
        let parked = take_out(&session, &store, id, Resume::Keep).await;
        let c = store.take_copies(|_| true).pop().unwrap();
        assert!(settle(&session, &store, c).await.is_none());
        assert!(store.copying(&hx, Some(0)));
        let load = async {
            let h = test_add(&session, &out, &info).await;
            h.wait_until_initialized().await.map(|()| h.info_hash())
        };
        parked.load_by(&d, load).await.unwrap();
        // the second keep of this torrent's file meanwhile would find it copying
        let c = store.take_copies(|_| true).pop().unwrap();
        let mut taken = settle(&session, &store, c).await.expect("placed");
        assert_eq!(std::fs::read(&dst).unwrap(), files[0].1);
        assert!(!src.exists() && !part.exists());
        assert!(
            store.index.lock().unwrap().parts.is_empty(),
            "record settled"
        );
        assert_eq!(
            store.entry(&hx).unwrap().files[0].kept,
            Some(PathBuf::from("a"))
        );
        assert_eq!(
            taken.resume.as_deref(),
            Some(&[0x1c][..]),
            "a's pieces cleared"
        );
        // b's piece 4 cleared too: still missing after the load, so nothing was hashed in full
        taken.resume.as_mut().unwrap()[0] &= !(0x80 >> 4);
        let load = async {
            let h = test_add(&session, &out, &info).await;
            h.wait_until_initialized().await.map(|()| h.info_hash())
        };
        taken.load_by(&d, load).await.unwrap();
        assert_eq!(
            resume_data(&session, id),
            Some(vec![0x14]),
            "resumed, not hashed"
        );

        // the ways a copy is dropped, each from a fresh copy of b's twin: a is back in the cache
        std::fs::rename(&dst, &src).unwrap();
        let forget_kept = |store: &Store, mode: Mode| {
            let mut idx = store.index.lock().unwrap();
            let f = &mut idx.torrents.get_mut(&hx).unwrap().files[0];
            f.kept = None;
            f.mode = mode;
        };
        forget_kept(&store, Mode::Keep);
        // pieces are checked against a loaded torrent with all of a's: load it checked in full
        take_out(&session, &store, id, Resume::Discard)
            .await
            .discard();
        remove_resume_files(&d, &hx);
        let h = test_add(&session, &out, &info).await;
        h.wait_until_initialized().await.unwrap();
        drop(h);
        assert_eq!(resume_data(&session, id), Some(vec![0xfc]));
        let dropped = |store: &Store| {
            assert!(!part.exists(), "no part");
            assert!(store.index.lock().unwrap().parts.is_empty(), "no record");
            assert!(!store.copying(&hx, None));
            assert_eq!(
                std::fs::read(&src).unwrap(),
                files[0].1,
                "cache copy intact"
            );
        };
        let retried = |store: &Store| {
            !store
                .retry
                .lock()
                .unwrap()
                .ready(&format!("{hx}/0"), std::time::Instant::now())
        };
        // left keep mode: dropped, not tried again
        start(&store);
        let c = finished_copy(&store).await;
        forget_kept(&store, Mode::Stream);
        assert!(settle(&session, &store, c).await.is_none());
        dropped(&store);
        assert!(!retried(&store));
        forget_kept(&store, Mode::Keep);
        // its place taken meanwhile: never replaced, tried again later
        start(&store);
        let c = finished_copy(&store).await;
        std::fs::write(&dst, b"the user's").unwrap();
        assert!(settle(&session, &store, c).await.is_none());
        dropped(&store);
        assert_eq!(std::fs::read(&dst).unwrap(), b"the user's");
        assert!(retried(&store));
        std::fs::remove_file(&dst).unwrap();
        store.retry.lock().unwrap().forget_one(&format!("{hx}/0"));
        // its source changed (length) meanwhile
        start(&store);
        let c = finished_copy(&store).await;
        let f = std::fs::OpenOptions::new().append(true).open(&src).unwrap();
        f.set_len(files[0].1.len() as u64 + 1).unwrap();
        assert!(settle(&session, &store, c).await.is_none());
        f.set_len(files[0].1.len() as u64).unwrap();
        drop(f);
        dropped(&store);
        assert!(!dst.exists() && retried(&store));
        store.retry.lock().unwrap().forget_one(&format!("{hx}/0"));
        // stopped (a forget, a drop, the exit): dropped, not tried again
        start(&store);
        store.stop_copies();
        let c = finished_copy(&store).await;
        assert!(settle(&session, &store, c).await.is_none());
        dropped(&store);
        assert!(!dst.exists() && !retried(&store));
        // a copy that failed (a recorded leftover that cannot be removed, a folder here): no
        // commit, the cache copy intact, tried again later; what is still there stays recorded
        std::fs::create_dir_all(&part).unwrap();
        store.index.lock().unwrap().parts.push(part.clone());
        start(&store);
        let c = finished_copy(&store).await;
        assert!(settle(&session, &store, c).await.is_none());
        assert!(part.is_dir() && !dst.exists() && retried(&store));
        assert_eq!(
            store.index.lock().unwrap().parts,
            std::slice::from_ref(&part)
        );
        assert_eq!(std::fs::read(&src).unwrap(), files[0].1);
        session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }
}
