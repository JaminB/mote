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

/// A copy into the part `copy_part` made (`create_new`), as `copy_checked` without its checks.
#[cfg(test)]
fn copy_new(a: &Path, b: &Path) -> std::io::Result<()> {
    copy_checked(
        a,
        b,
        &AtomicBool::new(false),
        PieceCheck::none(),
        |_| {},
        |f| f.sync_all(),
    )
}

/// How much a keep copy writes between two looks at its stop flag.
#[cfg(not(test))]
const COPY_BLOCK: usize = 1 << 20;
/// Small in tests, so a copy of a test torrent's file takes several blocks (a seam holds it).
#[cfg(test)]
const COPY_BLOCK: usize = 4096;

/// A copy into the part `copy_part` made, given up between two blocks once `stop` is set (a forget, a drop, a mode change,
/// the exit): a keep copy runs without `ops` for minutes, and stops within a block. Every whole
/// piece inside the file is hashed as it passes and compared with the torrent's own (`check`): a
/// file that changed under the copy, or bytes that are not this file's, fail it. `between` runs
/// after each block (a test holds the copy there); `sync` makes the part durable once whole.
fn copy_checked(
    a: &Path,
    b: &Path,
    stop: &AtomicBool,
    mut check: PieceCheck,
    between: impl Fn(u64),
    sync: impl FnOnce(&std::fs::File) -> std::io::Result<()>,
) -> std::io::Result<()> {
    use std::io::{Read, Write};
    let stopped = || std::io::Error::other("the copy was stopped");
    // the part is this copy's own already (`copy_part` made it), so a failure from here on,
    // the source gone included, takes away only what this copy made
    let mut to = std::fs::OpenOptions::new().write(true).open(b)?;
    let mut from = std::fs::File::open(a)?;
    let mut buf = vec![0u8; COPY_BLOCK];
    let mut done = 0u64;
    loop {
        if stop.load(Ordering::Relaxed) {
            return Err(stopped());
        }
        let n = match from.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        if !check.feed(&buf[..n]) {
            return Err(std::io::Error::other("a piece does not match the torrent"));
        }
        to.write_all(&buf[..n])?;
        done += n as u64;
        between(done);
    }
    if !check.whole() {
        return Err(std::io::Error::other(
            "the file is shorter than the torrent says",
        ));
    }
    sync(&to)
}

/// The whole pieces inside one file, hashed as a copy reads it from the file's start and compared
/// with the torrent's own SHA-1s: piece `first` begins `start` bytes into the file, each `piece`
/// long but the torrent's last; a piece the file shares with a neighbour is not checked here (its
/// bitfield bit is, at the commit).
pub(super) struct PieceCheck {
    hashes: Vec<[u8; 20]>,
    start: u64,
    piece: u64,
    /// Where in the file the last checked piece ends.
    end: u64,
    pos: u64,
    next: usize,
    ctx: aws_lc_rs::digest::Context,
}

impl PieceCheck {
    /// For the file at `off` of `len` bytes in a torrent of `total` bytes in pieces of `piece`,
    /// the torrent's SHA-1s in `all` (20 bytes each). `None`: the hashes do not cover it.
    pub(super) fn new(
        all: &[u8],
        off: u64,
        len: u64,
        piece: u64,
        total: u64,
    ) -> Option<PieceCheck> {
        let (first, count, start) = inner_pieces(off, len, piece, total)?;
        let hashes = (first..first + count)
            .map(|p| {
                let at = usize::try_from(p).ok()?.checked_mul(20)?;
                all.get(at..at + 20)?.try_into().ok()
            })
            .collect::<Option<Vec<[u8; 20]>>>()?;
        let end = if count == 0 {
            start
        } else {
            ((first + count) * piece).min(total) - off
        };
        Some(PieceCheck {
            hashes,
            start,
            piece,
            end,
            pos: 0,
            next: 0,
            ctx: sha1(),
        })
    }

    /// Checks nothing (a test's plain copy).
    #[cfg(test)]
    fn none() -> PieceCheck {
        PieceCheck {
            hashes: Vec::new(),
            start: 0,
            piece: 1,
            end: 0,
            pos: 0,
            next: 0,
            ctx: sha1(),
        }
    }

    /// The next bytes of the file, in order: false at the first piece that does not match.
    fn feed(&mut self, mut data: &[u8]) -> bool {
        while !data.is_empty() {
            if self.next >= self.hashes.len() {
                self.pos += data.len() as u64;
                return true;
            }
            let s = self.start + self.next as u64 * self.piece;
            let e = (s + self.piece).min(self.end);
            if self.pos < s {
                let skip = (s - self.pos).min(data.len() as u64) as usize;
                self.pos += skip as u64;
                data = &data[skip..];
                continue;
            }
            let take = (e - self.pos).min(data.len() as u64) as usize;
            self.ctx.update(&data[..take]);
            self.pos += take as u64;
            data = &data[take..];
            if self.pos == e {
                let got = std::mem::replace(&mut self.ctx, sha1()).finish();
                if got.as_ref() != self.hashes[self.next] {
                    return false;
                }
                self.next += 1;
            }
        }
        true
    }

    /// Where its whole pieces begin and end in the file; `None`: it holds none.
    fn inner(&self) -> Option<(u64, u64)> {
        (!self.hashes.is_empty()).then_some((self.start, self.end))
    }

    /// Every piece it holds was read and matched.
    fn whole(&self) -> bool {
        self.next == self.hashes.len()
    }
}

fn sha1() -> aws_lc_rs::digest::Context {
    aws_lc_rs::digest::Context::new(&aws_lc_rs::digest::SHA1_FOR_LEGACY_USE_ONLY)
}

/// The pieces lying wholly inside a file at `off` of `len` bytes: (first piece, how many, where
/// the first begins in the file). The torrent's last piece ends at `total`. `None`: no piece length.
fn inner_pieces(off: u64, len: u64, piece: u64, total: u64) -> Option<(u64, u64, u64)> {
    if piece == 0 {
        return None;
    }
    let first = off.div_ceil(piece);
    let end = off.checked_add(len)?;
    let mut count = 0;
    while (first + count) * piece < end && ((first + count + 1) * piece).min(total) <= end {
        count += 1;
    }
    Some((first, count, first * piece - off))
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
/// not make (`create_new` refused it): that file is someone else's, and must not stay recorded.
/// Only the copy step sets `refused`; a place taken meanwhile (`place_part`) says `AlreadyExists`
/// too, but the part there is the bridge's own. `created`: this copy made the part, the one fact
/// that lets anything remove a file at the part's name.
#[derive(Debug)]
struct Copied {
    result: std::io::Result<()>,
    refused: bool,
    created: bool,
}

/// A keep move across volumes, its first step (`start_copy`, run without `ops`): the cache file
/// copied to its part file (`keep_part_path`), a part at `part` removed first when the record holds
/// it (`leftover`: the bridge's own, from a crash or a removal that failed; one the record does not
/// hold is not touched: the part is made with `create_new`, before the source is opened). A copy
/// that fails takes away the part it made, and nothing it did not make.
fn copy_part(
    src: &Path,
    part: &Path,
    leftover: bool,
    copy: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
) -> Copied {
    let failed = |e, refused, created| Copied {
        result: Err(e),
        refused,
        created,
    };
    if leftover {
        match remove_part_file(part) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                return failed(e, false, false);
            }
            _ => {}
        }
    }
    let made = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(part);
    if let Err(e) = made {
        // a part name already there is someone else's file: left alone
        let refused = e.kind() == std::io::ErrorKind::AlreadyExists;
        return failed(e, refused, false);
    }
    if let Err(e) = copy(src, part) {
        let _ = std::fs::remove_file(part);
        return failed(e, false, true);
    }
    Copied {
        result: Ok(()),
        refused: false,
        created: true,
    }
}

/// Its last step (`place_copies`, under `ops`, the torrent taken out): the whole part linked into
/// place (`place_part`), made durable there (`sync_placed`), then the cache's copy goes.
fn finish_copy(
    src: &Path,
    dst: &Path,
    part: &Path,
    link: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
) -> std::io::Result<()> {
    finish_copy_by(src, dst, part, link, sync_placed, |p| {
        std::fs::remove_file(p)
    })
}

/// `finish_copy`, the sync and the removal given (a test records their order): the cache's copy
/// goes only once the placed one is durable, as a bitfield is written only after its data
/// (`sync_files`). If either fails, the placed copy goes again and the cache's stays.
fn finish_copy_by(
    src: &Path,
    dst: &Path,
    part: &Path,
    link: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
    sync: impl FnOnce(&Path) -> std::io::Result<()>,
    remove: impl FnOnce(&Path) -> std::io::Result<()>,
) -> std::io::Result<()> {
    place_part(part, dst, link)?;
    sync(dst).and_then(|()| remove(src)).inspect_err(|_| {
        let _ = std::fs::remove_file(dst);
    })
}

/// A whole part made durable before it is reported copied (so before its commit).
fn sync_part(f: &std::fs::File) -> std::io::Result<()> {
    f.sync_all()
}

/// A placed copy made durable: its data (opened for writing, which Windows' flush needs), and on
/// Unix the directory that now names it.
fn sync_placed(dst: &Path) -> std::io::Result<()> {
    std::fs::OpenOptions::new()
        .write(true)
        .open(dst)?
        .sync_all()?;
    #[cfg(unix)]
    if let Some(dir) = dst.parent() {
        std::fs::File::open(dir)?.sync_all()?;
    }
    Ok(())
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
        created: true,
    }
}

/// The end of the names the bridge copies to (`keep_part_path`).
pub(crate) const KEEP_PART: &str = ".mote-part";

/// Where a copy to `dst` is written until it is whole: `.<name>.mote-part` beside it.
pub(crate) fn keep_part_path(dst: &Path) -> PathBuf {
    let name = dst
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    dst.with_file_name(format!(".{name}{KEEP_PART}"))
}

/// Is this a name `keep_part_path` makes? Only those are the bridge's own in the keep directory;
/// every other file there is the user's.
pub(crate) fn is_keep_part(name: &std::ffi::OsStr) -> bool {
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
pub(crate) fn remove_part_file(p: &Path) -> std::io::Result<()> {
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
    let g = app.store.ops.lock().await;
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
        drop(g);
        app.store.saved().await;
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
/// its backoff now; `name(i, n)`: its `n`th name; `taken(i, r)`: a name used in the keep directory,
/// or by the index for another file. A
/// name is never given twice in one batch, also not two that differ only in case (one file on most
/// keep volumes). A file with no free name is skipped and the others go on.
fn plan_keep(
    files: Vec<(usize, Option<PathBuf>)>,
    waiting: impl Fn(usize) -> bool,
    name: impl Fn(usize, usize) -> PathBuf,
    taken: impl Fn(usize, &Path) -> bool,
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
            .find(|r| !taken(i, r) && !moves.iter().any(|m| fold(&m.rel) == fold(r)));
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
pub(super) struct Geo {
    pub(super) piece: u64,
    pub(super) total: u64,
    pub(super) offsets: Vec<(u64, u64)>,
}

pub(super) fn geo_of(h: &ManagedTorrent) -> Result<Geo, Fail> {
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

/// The torrent's own piece SHA-1s, 20 bytes each, from its info dict.
fn piece_hashes(info: &[u8]) -> Result<Vec<u8>, String> {
    let tb = torrent_bytes(info, &[]);
    let t = torrent_from_bytes(&tb).map_err(|e| format!("bad torrent: {e}"))?;
    Ok(t.info.data.pieces.as_ref().to_vec())
}

/// File `i` of the torrent taken out (`out`) landed in the keep directory at `rel`: its pieces
/// cleared in what the take-out kept (`clear_file_pieces`: librqbit re-creates it empty, and a
/// claimed piece there would fail its sample check and cost a check of every piece), marked kept,
/// a save of the index begun and the pieces left written to its resume file, so a quit or an update
/// part way loses no kept file and no piece (the exit waits for the save). Nothing waits for the save
/// here, under `ops`: the file moved already, so a crash before the index says so costs the same
/// waited for or not (its data fetched again, the copy in the keep directory left there unnamed;
/// `keep_batch` gave it no name the older index has for another file).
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
    store.save_soon();
    if let Some(have) = &out.resume {
        if let Err(e) = put_resume_off(&store.dirs.engine, &hx, have).await {
            elogln!("cache: resume data of {hx}: {e}");
        }
    }
    logln!("Kept file {i} of {hx}");
}

/// A path as the keep volume may see it: two names that differ only in case are one file there.
pub(super) fn folded(p: &Path) -> String {
    p.to_string_lossy().to_lowercase()
}

/// A file a batch found on another volume: copied once the torrent is loaded again.
pub(super) struct ToCopy {
    i: usize,
    src: PathBuf,
    dst: PathBuf,
    rel: PathBuf,
    check: PieceCheck,
}

/// A keep move's first step for one file (`keep_first` on disk; a test answers "another volume").
type First = fn(&Path, &Path) -> std::io::Result<bool>;

fn keep_first_on_disk(src: &Path, dst: &Path) -> std::io::Result<bool> {
    keep_first(
        src,
        dst,
        |a, b| std::fs::rename(a, b),
        |a, b| std::fs::hard_link(a, b),
    )
}

/// Complete keep-mode files leave the cache for the keep directory, all of a torrent's in one take
/// out (`keep_batch`), then the torrent is loaded again and the files on another volume are copied
/// from then on (`start_copies`), without `ops` and with the torrent loaded; a later tick keeps them
/// (`settle_copies`).
pub(super) async fn move_to_keep(app: &App, hx: &str, files: &[usize]) -> Result<(), Fail> {
    let Some((out, to_copy)) =
        keep_batch(&app.session, &app.store, hx, files, keep_first_on_disk).await?
    else {
        return Ok(());
    };
    let loaded = out.load(app).await.map(|_| ());
    start_copies(&app.store, hx, to_copy);
    loaded
}

/// `move_to_keep` up to the load. librqbit cannot relocate a file it has open, so: 1. the torrent
/// is taken out keeping its verified pieces (paused or live here: from memory); 2. the files move
/// one by one, each in its own blocking task, `ops` still held, each one on the same volume linked
/// into place (`first`) and kept as it lands (`land`); one on another volume is given back to be
/// copied. Nothing while a copy of this torrent runs or waits: its files land together, as one take
/// out, so a neighbour's piece cleared by one does not fail another's commit. A file that could not
/// be moved stays in the cache and is tried again after a backoff (`ErrorRetry`, keyed
/// `<hash>/<file>`), not under the next free name 2 s later. A name a copy of another torrent is
/// writing to counts as taken, and one the index in memory or on disk has for another file
/// (`Store::kept_names`). `None`: nothing taken out.
async fn keep_batch(
    session: &Arc<librqbit::Session>,
    store: &Store,
    hx: &str,
    files: &[usize],
    first: First,
) -> Result<Option<(Removed, Vec<ToCopy>)>, Fail> {
    let id = Id20::from_str(hx).map_err(fail_internal)?;
    // nor while its data is synced after its pause: a link or a rename would wait for the disk
    if store.copying(hx, None) || store.saves.busy(id) {
        return Ok(None);
    }
    let h = session
        .get(TorrentIdOrHash::Hash(id))
        .ok_or_else(|| fail_internal("not loaded"))?;
    let geo = geo_of(&h)?;
    let info = std::fs::read(store.info_path(hx)).map_err(fail_internal)?;
    let meta = parse_info(&info).map_err(fail_internal)?;
    // read only when a file needs a copy: a move on one volume parses nothing more than 0.8.0 did
    let mut hashes: Option<Vec<u8>> = None;
    let multi = meta.files.len() > 1;
    let name = store.entry(hx).map(|e| e.name).unwrap_or_default();
    let now = std::time::Instant::now();
    let key = |i: usize| format!("{hx}/{i}");
    let cands: Vec<(usize, Option<PathBuf>)> = files
        .iter()
        .filter_map(|&i| {
            let (parts, _) = meta.files.get(i)?;
            Some((i, join_inside(&store.torrent_dir(hx), &rel_of(parts))))
        })
        .collect();
    let places = store.copy_places();
    let names = store.kept_names();
    // an index entry whose file is gone, on disk still after a crash, must not find this one there
    let anothers = |i: usize, r: &Path| {
        names
            .get(&folded(r))
            .is_some_and(|of| of.iter().any(|(h, k)| (h.as_str(), *k) != (hx, i)))
    };
    let (moves, skips) = {
        let retry = store.retry.lock().unwrap();
        plan_keep(
            cands,
            |i| !retry.ready(&key(i), now),
            |i, n| keep_rel_path(&name, &meta.files[i].0, multi, n as u32),
            |i, r| {
                let p = store.dirs.keep.join(r);
                p.exists() || places.contains(&folded(&p)) || anothers(i, r)
            },
        )
    };
    for (i, why) in skips {
        let say = match why {
            KeepSkip::Backoff => continue,
            KeepSkip::Unsafe => "its place in the cache is not inside the torrent's folder",
            KeepSkip::NoName => "no free name in the keep directory",
        };
        store.retry.lock().unwrap().record(&key(i), now);
        elogln!("cache: keeping file {i} of {hx}: {say}");
    }
    let moves: Vec<(KeepMove, PathBuf)> = moves
        .into_iter()
        .filter_map(|m| match join_inside(&store.dirs.keep, &m.rel) {
            Some(dst) => Some((m, dst)),
            None => {
                store.retry.lock().unwrap().record(&key(m.i), now);
                elogln!(
                    "cache: keeping file {} of {hx}: no safe name in the keep directory",
                    m.i
                );
                None
            }
        })
        .collect();
    if moves.is_empty() {
        return Ok(None);
    }
    drop(h);
    let mut out = take_out(session, store, id, Resume::Keep).await;
    // on disk at once: a crash before the first file lands costs no check of every piece
    if let Some(have) = &out.resume {
        if let Err(e) = put_resume_off(&store.dirs.engine, hx, have).await {
            elogln!("cache: resume data of {hx}: {e}");
        }
    }
    let mut to_copy = Vec::new();
    for (KeepMove { i, src, rel }, dst) in moves {
        let (s, d) = (src.clone(), dst.clone());
        // the move and its two looks at the disk, off the async workers
        let done = tokio::task::spawn_blocking(move || {
            let r = first(&s, &d);
            (r, s.exists(), d.exists())
        })
        .await;
        let (first_r, src_there, dst_there) = match done {
            Ok((r, s, d)) => (Ok(r), s, d),
            // a task that died: counted by which side is on disk
            Err(e) => (Err(e), src.exists(), dst.exists()),
        };
        let r = match first_r {
            // another volume: copied once the torrent is loaded again, without `ops`
            Ok(Ok(false)) => {
                let (off, len) = geo.offsets.get(i).copied().unwrap_or_default();
                let hs = hashes.get_or_insert_with(|| piece_hashes(&info).unwrap_or_default());
                match PieceCheck::new(hs, off, len, geo.piece, geo.total) {
                    Some(check) => {
                        to_copy.push(ToCopy {
                            i,
                            src,
                            dst,
                            rel,
                            check,
                        });
                        continue;
                    }
                    None => Ok(Err(std::io::Error::other(
                        "its pieces are not in the info dict",
                    ))),
                }
            }
            Ok(Ok(true)) => Ok(Ok(())),
            other => other.map(|r| r.map(|_| ())),
        };
        if moved_file(r.as_ref().ok(), src_there, dst_there) {
            land(store, &mut out, i, rel, &geo).await;
        } else {
            store.retry.lock().unwrap().record(&key(i), now);
            match r {
                Ok(Err(e)) => elogln!("cache: keeping file {i} of {hx}: {e}"),
                Ok(Ok(())) => {}
                Err(e) => elogln!("cache: keeping file {i} of {hx}: {e}"),
            }
        }
    }
    Ok(Some((out, to_copy)))
}

/// The batch's copies started (`start_copies_by`). One that cannot start (its place another copy's)
/// is a failed move, tried again after its backoff.
fn start_copies(store: &Store, hx: &str, to_copy: Vec<ToCopy>) {
    let now = std::time::Instant::now();
    for (i, e) in start_copies_by(store, hx, to_copy, |_| {}) {
        store
            .retry
            .lock()
            .unwrap()
            .record(&format!("{hx}/{i}"), now);
        elogln!("cache: keeping file {i} of {hx}: {e}");
    }
}

/// A file's length and change time.
type Stamp = (u64, Option<std::time::SystemTime>);

/// How many keep copies run at once, in all (a season pack to one USB disk is copied two by two).
pub(super) const COPIES_AT_ONCE: usize = 2;

/// A keep copy across volumes (`start_copy`) not settled yet (`settle_copies`): file `i` of `hx`,
/// from `src` in the cache to `part`, then to `dst` (`rel` in the keep directory).
pub(super) struct KeepCopy {
    hx: String,
    i: usize,
    src: PathBuf,
    dst: PathBuf,
    rel: PathBuf,
    part: PathBuf,
    /// The cache file when the copy began (`source_matches`).
    was: Stamp,
    /// The part as the copy left it once whole: the commit takes only that file (`part_matches`).
    wrote: Option<Stamp>,
    /// Its part was recorded before this copy (the bridge's own leftover, `prepare_copy`).
    leftover: bool,
    /// Where the file's whole pieces begin and end (`PieceCheck::inner`): the bytes outside them
    /// are compared with the cache at the commit (`ends_match`).
    inner: Option<(u64, u64)>,
    /// Bytes copied so far (`QUEUED` while it waits for a slot), and the value and time the tick
    /// last saw change (`stalled_copies`), and whether it said so.
    done: Arc<AtomicU64>,
    seen: (u64, std::time::Instant),
    warned: bool,
    /// Set by a forget, a drop, a mode change or the exit: the copy stops within a block, and its
    /// commit can never pass.
    stop: Arc<AtomicBool>,
    job: Job,
}

enum Job {
    /// The copy runs (or waits for one of `COPIES_AT_ONCE`); nothing holds `ops` for it.
    Running(tokio::task::JoinHandle<(Copied, Option<Stamp>)>),
    /// Copied whole: its commit waits (a reader, a load, a neighbour's copy).
    Copied,
}

/// What a copy's task answered.
struct Ended {
    copied: bool,
    refused: bool,
    /// The copy made its part (`Copied::created`): only then may a drop remove a file there.
    created: bool,
    why: Option<String>,
}

impl KeepCopy {
    fn finished(&self) -> bool {
        match &self.job {
            Job::Running(t) => t.is_finished(),
            Job::Copied => true,
        }
    }

    /// Its task's answer (at once for a finished one, which is all `settle_torrent` takes).
    async fn end(&mut self) -> Ended {
        match std::mem::replace(&mut self.job, Job::Copied) {
            Job::Copied => Ended {
                copied: true,
                refused: false,
                created: true,
                why: None,
            },
            Job::Running(t) => match t.await {
                Ok((c, wrote)) => {
                    self.wrote = wrote;
                    let (refused, created) = (c.refused, c.created);
                    match c.result {
                        Ok(()) => Ended {
                            copied: true,
                            refused,
                            created,
                            why: None,
                        },
                        Err(e) => Ended {
                            copied: false,
                            refused,
                            created,
                            why: Some(e.to_string()),
                        },
                    }
                }
                // a copy task that died leaves its part recorded while it is there
                Err(e) => Ended {
                    copied: false,
                    refused: false,
                    created: false,
                    why: Some(e.to_string()),
                },
            },
        }
    }
}

impl Store {
    /// Is a keep copy of `hx` (of file `i`, or of any) under way or waiting for its commit? Such a
    /// torrent is not evicted, and no batch of it is moved meanwhile.
    pub(super) fn copying(&self, hx: &str, i: Option<usize>) -> bool {
        self.copies
            .lock()
            .unwrap()
            .iter()
            .any(|c| c.hx == hx && i.is_none_or(|i| c.i == i))
    }

    /// The places copies are writing to, case folded: taken for any other batch.
    fn copy_places(&self) -> HashSet<String> {
        let all = self.copies.lock().unwrap();
        all.iter().map(|c| folded(&c.dst)).collect()
    }

    /// At exit: every keep copy stops within a block and takes its part away; a part left (a copy
    /// already whole, a hard kill) stays recorded and is swept at the next start.
    pub fn stop_copies(&self) {
        for c in self.copies.lock().unwrap().iter() {
            c.stop.store(true, Ordering::Relaxed);
        }
    }

    /// Before a torrent's data goes (forget, drop, eviction) or files of it leave keep mode
    /// (`files`; `None`: all): their copies are told to stop, and nothing waits for them. A stopped
    /// copy's commit never passes; the tick settles it once its task ended (its part removed by the
    /// copy itself, or by the settle), and until then it pins nothing but its own part and record.
    pub(super) fn cancel_copies(&self, hx: &str, files: Option<&[usize]>) {
        for c in self.copies.lock().unwrap().iter() {
            if c.hx == hx && files.is_none_or(|f| f.contains(&c.i)) {
                c.stop.store(true, Ordering::Relaxed);
            }
        }
    }

    fn take_copies(&self, which: impl Fn(&KeepCopy) -> bool) -> Vec<KeepCopy> {
        let mut all = self.copies.lock().unwrap();
        let (out, keep): (Vec<_>, Vec<_>) = all.drain(..).partition(|c| which(c));
        *all = keep;
        out
    }

    /// The torrents whose copies have all ended (`due`).
    fn due_copies(&self) -> Vec<String> {
        let all = self.copies.lock().unwrap();
        let rows: Vec<(&str, bool)> = all.iter().map(|c| (c.hx.as_str(), c.finished())).collect();
        due(&rows)
    }
}

/// Of each torrent's copies (`hx`, ended), the torrents due for their commits: every copy ended.
/// One still running holds the others (they land in one take-out, after it).
fn due(rows: &[(&str, bool)]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for &(hx, _) in rows {
        if !out.iter().any(|h| h == hx) && rows.iter().all(|&(h, done)| h != hx || done) {
            out.push(hx.to_string());
        }
    }
    out
}

/// A cache file's stamp (it follows no link: the cache is the bridge's own).
fn stamp(p: &Path) -> std::io::Result<Stamp> {
    let m = std::fs::metadata(p)?;
    Ok((m.len(), m.modified().ok()))
}

/// A part's stamp, only if a regular file (never through a link).
fn stamp_file(p: &Path) -> Option<Stamp> {
    let m = std::fs::symlink_metadata(p).ok()?;
    m.file_type()
        .is_file()
        .then(|| (m.len(), m.modified().ok()))
}

/// A copy about to start: its part recorded in memory (`leftover`: it was already, a file there is
/// the bridge's own), the cache file's stamp taken.
struct Prepared {
    c: ToCopy,
    part: PathBuf,
    was: Stamp,
    leftover: bool,
}

/// File `c.i` made ready to copy: refused while another copy (running, or `others` of this
/// batch) writes to that place or part, so a recorded part is a leftover only when no copy owns
/// it; else its part recorded in memory.
fn prepare_copy(store: &Store, c: ToCopy, others: &[Prepared]) -> std::io::Result<Prepared> {
    let part = keep_part_path(&c.dst);
    let owns = |p: &Path, d: &Path| p == part || folded(d) == folded(&c.dst);
    let busy = store
        .copies
        .lock()
        .unwrap()
        .iter()
        .any(|k| owns(&k.part, &k.dst))
        || others.iter().any(|o| owns(&o.part, &o.c.dst));
    if busy {
        return Err(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            "another copy is writing to its place",
        ));
    }
    let was = stamp(&c.src)?;
    let leftover = record_part(&mut store.index.lock().unwrap().parts, &part);
    Ok(Prepared {
        c,
        part,
        was,
        leftover,
    })
}

/// Starts a batch's copies across volumes: each prepared (`prepare_copy`), its part recorded in
/// memory, then each given its task (`spawn_copy`), which waits, without `ops`, for the index with
/// every part on disk before it makes its own. The refused ones come back with their errors.
/// `between` runs after each block of each copy.
fn start_copies_by(
    store: &Store,
    hx: &str,
    to_copy: Vec<ToCopy>,
    between: impl Fn(u64) + Send + Clone + 'static,
) -> Vec<(usize, std::io::Error)> {
    let mut ready: Vec<Prepared> = Vec::new();
    let mut failed = Vec::new();
    for c in to_copy {
        let i = c.i;
        match prepare_copy(store, c, &ready) {
            Ok(p) => ready.push(p),
            Err(e) => failed.push((i, e)),
        }
    }
    if ready.iter().any(|p| !p.leftover) {
        store.mark_dirty();
    }
    for p in ready {
        spawn_copy(store, hx, p, between.clone());
    }
    failed
}

/// A copy not running yet (waiting for a slot): its progress says so.
const QUEUED: u64 = u64::MAX;

/// Starts a prepared copy (`copy_part`) in a task of its own. First the index that records its part
/// is on disk (`IndexFile::on_disk`; the batch's copies share one write), so a quit or a crash part way
/// leaves no part the record does not name: a save that fails ends the copy with nothing made, a
/// failed move (`drop_copy` takes its record out again). Then it waits for one of
/// `COPIES_AT_ONCE`: nothing holds `ops` for it, and the torrent stays loaded, so a play reads the
/// cache copy meanwhile. Stopped while it waits, it ends at once (a look every 100 ms) and makes
/// nothing; the stop is looked at again with the slot, and by the copy between blocks.
/// `settle_copies` ends it.
fn spawn_copy(store: &Store, hx: &str, p: Prepared, between: impl Fn(u64) + Send + 'static) {
    let stop = Arc::new(AtomicBool::new(false));
    let done = Arc::new(AtomicU64::new(QUEUED));
    let inner = p.c.check.inner();
    let (s, pt, halt, check) = (p.c.src.clone(), p.part.clone(), stop.clone(), p.c.check);
    let (watch, prog, leftover) = (stop.clone(), done.clone(), p.leftover);
    let (slots, file) = (store.copy_slots.clone(), store.file.clone());
    let task = tokio::spawn(async move {
        let failed = |e| {
            let c = Copied {
                result: Err(e),
                refused: false,
                created: false,
            };
            (c, None)
        };
        let stopped = || failed(std::io::Error::other("the copy was stopped"));
        let wait = std::time::Duration::from_millis(100);
        let mut saved = std::pin::pin!(file.on_disk());
        let saved = loop {
            if watch.load(Ordering::Relaxed) {
                return stopped();
            }
            if let Ok(s) = tokio::time::timeout(wait, &mut saved).await {
                break s;
            }
        };
        if !saved {
            return failed(std::io::Error::other(
                "the index naming its part was not saved",
            ));
        }
        let _slot = loop {
            if watch.load(Ordering::Relaxed) {
                return stopped();
            }
            if let Ok(s) = tokio::time::timeout(wait, slots.clone().acquire_owned()).await {
                break s.ok();
            }
        };
        if watch.load(Ordering::Relaxed) {
            return stopped();
        }
        prog.store(0, Ordering::Relaxed);
        tokio::task::spawn_blocking(move || {
            let step = |n| {
                prog.store(n, Ordering::Relaxed);
                between(n)
            };
            let r = copy_part(&s, &pt, leftover, |a, b| {
                copy_checked(a, b, &halt, check, step, sync_part)
            });
            let wrote = r.result.is_ok().then(|| stamp_file(&pt)).flatten();
            (r, wrote)
        })
        .await
        .unwrap_or_else(|e| {
            let c = Copied {
                result: Err(std::io::Error::other(e.to_string())),
                refused: false,
                // not known: the part is left to the record and the start sweep
                created: false,
            };
            (c, None)
        })
    });
    store.copies.lock().unwrap().push(KeepCopy {
        hx: hx.to_string(),
        i: p.c.i,
        src: p.c.src,
        dst: p.c.dst,
        rel: p.c.rel,
        part: p.part,
        was: p.was,
        wrote: None,
        leftover,
        inner,
        done,
        seen: (QUEUED, std::time::Instant::now()),
        warned: false,
        stop,
        job: Job::Running(task),
    });
}

/// The cache file is as the copy found it: the file's length, then the same length and change time.
fn source_matches(was: Stamp, now: Option<Stamp>, len: Option<u64>) -> bool {
    Some(was.0) == len && now == Some(was)
}

/// The part is the one this copy wrote: recorded, a regular file of the file's length with the
/// length and change time it had when the copy ended (another copy's bytes there are not).
fn part_matches(
    recorded: bool,
    wrote: Option<Stamp>,
    now: Option<Stamp>,
    len: Option<u64>,
) -> bool {
    recorded && wrote.is_some() && now == wrote && wrote.map(|w| w.0) == len
}

/// What the tick sees of a finished keep copy, under `ops` (`decide`), for `commit_ready`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Ready {
    /// The copy answered that the part is whole and every whole piece in it matched.
    copied: bool,
    /// Stopped: a forget, a drop, a mode change or the exit.
    stopped: bool,
    /// The file is still in the index, in keep mode and not kept.
    wanted: bool,
    /// Its torrent is in the session and not checking.
    loaded: bool,
    /// Every piece of the file is in its bitfield.
    verified: bool,
    /// `source_matches`.
    source_same: bool,
    /// `part_matches`.
    part_ours: bool,
    /// Nothing is at its place in the keep directory.
    place_free: bool,
    /// The torrent is being read (a play, a peek).
    read: bool,
}

/// What becomes of a finished keep copy.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Commit {
    /// Put in its place now (`place_copies`).
    Place,
    /// Left for a later tick: the torrent is read, or not loaded to be checked.
    Wait,
    /// The part goes; tried again after the backoff when `retry`.
    Drop { retry: bool },
}

/// The commit of a keep copy, decided again under `ops` since nothing held it during the copy: the
/// file still wanted kept, the torrent loaded with the file's pieces verified, the cache file as it
/// was, the part the one this copy wrote, its place still free, nobody reading; else the part goes.
/// A read only delays it: the cache copy stays whole and verified until the commit.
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

/// What the tick sees of a torrent, once for all its copies.
#[derive(Default)]
struct Now {
    loaded: bool,
    /// Bytes of each file in its bitfield (`file_bytes`).
    have: Vec<u64>,
    read: bool,
}

fn torrent_now(session: &Arc<librqbit::Session>, store: &Store, hx: &str) -> Now {
    let Ok(id) = Id20::from_str(hx) else {
        return Now::default();
    };
    let h = session.get(TorrentIdOrHash::Hash(id));
    now_of(
        h.as_ref().map(|h| run_of(h)),
        || {
            h.as_ref()
                .map(|h| file_bytes(session, h))
                .unwrap_or_default()
        },
        store.any_readers(id),
    )
}

/// `torrent_now` from the torrent's state (`None`: not in the session): loaded only when settled
/// (paused or live), so one still checking waits rather than counting its pieces half checked.
fn now_of(run: Option<Run>, have: impl FnOnce() -> Vec<u64>, read: bool) -> Now {
    let loaded = run.is_some_and(Run::settled);
    Now {
        loaded,
        have: if loaded { have() } else { Vec::new() },
        read,
    }
}

/// Each ended copy of one torrent decided (`commit_ready`), its disk facts read off the async
/// workers. They land together: a Place needs the torrent loaded and unread, and so does every
/// Place of the others, so a Place never stands beside a Wait.
async fn decide(
    store: &Store,
    ended: Vec<(KeepCopy, Ended)>,
    now: &Now,
) -> Vec<(KeepCopy, Ended, Commit)> {
    let mut out = Vec::new();
    for (c, e) in ended {
        let f = store.entry(&c.hx).and_then(|t| t.files.get(c.i).cloned());
        let len = f.as_ref().map(|f| f.length);
        let (s, p, d) = (c.src.clone(), c.part.clone(), c.dst.clone());
        let (src_now, part_now, free) = tokio::task::spawn_blocking(move || {
            let free = std::fs::symlink_metadata(&d)
                .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound);
            (stamp(&s).ok(), stamp_file(&p), free)
        })
        .await
        .unwrap_or((None, None, false));
        let recorded = store.index.lock().unwrap().parts.contains(&c.part);
        let r = Ready {
            copied: e.copied,
            stopped: c.stop.load(Ordering::Relaxed),
            wanted: f
                .as_ref()
                .is_some_and(|f| f.mode == Mode::Keep && f.kept.is_none()),
            loaded: now.loaded,
            verified: len.is_some() && now.have.get(c.i).copied() == len,
            source_same: source_matches(c.was, src_now, len),
            part_ours: part_matches(recorded, c.wrote, part_now, len),
            place_free: free,
            read: now.read,
        };
        let d = commit_ready(r);
        out.push((c, e, d));
    }
    out
}

/// A dropped copy: its part removed only when this copy made it and the record holds it (never a
/// file the copy did not make: someone else's, refused, or one there when a copy stopped before it
/// made anything), the record settled (`part_done`: one metadata call, as small as the save beside
/// it; a record this copy added for a part it never made goes too, a leftover's stays while the
/// file is there), and when `retry`, its backoff.
fn drop_copy(store: &Store, c: &KeepCopy, e: &Ended, retry: bool) {
    if e.created && store.index.lock().unwrap().parts.contains(&c.part) {
        let _ = remove_part_file(&c.part);
    }
    store.part_done(&c.part, e.refused || (!e.created && !c.leftover));
    if retry {
        let key = format!("{}/{}", c.hx, c.i);
        store
            .retry
            .lock()
            .unwrap()
            .record(&key, std::time::Instant::now());
        let why = e.why.as_deref().unwrap_or("it changed during its copy");
        elogln!("cache: keeping file {} of {}: {why}", c.i, c.hx);
    }
}

/// The decisions carried out but the placing: a waiting copy goes back, a dropped one goes.
/// What is left is to be placed.
fn apply_decisions(store: &Store, decided: Vec<(KeepCopy, Ended, Commit)>) -> Vec<KeepCopy> {
    let mut places = Vec::new();
    for (c, e, d) in decided {
        match d {
            Commit::Wait => store.copies.lock().unwrap().push(c),
            Commit::Drop { retry } => drop_copy(store, &c, &e, retry),
            Commit::Place => places.push(c),
        }
    }
    places
}

/// A torrent's whole copies put in place, under `ops`, in one take-out keeping its pieces: each
/// part linked into place, made durable and the cache's copy removed (`finish_copy`), the file kept
/// as it lands (`land`); else tried again after the backoff. The torrent taken out goes back to the
/// caller to load.
async fn place_copies(
    session: &Arc<librqbit::Session>,
    store: &Store,
    hx: &str,
    places: Vec<KeepCopy>,
) -> Option<Removed> {
    let id = Id20::from_str(hx).ok();
    let geo = id
        .and_then(|id| session.get(TorrentIdOrHash::Hash(id)))
        .and_then(|h| geo_of(&h).ok());
    let (Some(id), Some(geo)) = (id, geo) else {
        // seen loaded a moment ago, under the same `ops`: never; the parts go
        let e = Ended {
            copied: true,
            refused: false,
            created: true,
            why: Some("not loaded".into()),
        };
        for c in &places {
            drop_copy(store, c, &e, true);
        }
        return None;
    };
    let mut out = take_out(session, store, id, Resume::Keep).await;
    place_into(store, &mut out, &geo, places).await;
    Some(out)
}

/// `place_copies` once the torrent is out (`out`, its pieces kept).
async fn place_into(store: &Store, out: &mut Removed, geo: &Geo, places: Vec<KeepCopy>) {
    for c in places {
        let (s, d, p) = (c.src.clone(), c.dst.clone(), c.part.clone());
        let (inner, len) = (c.inner, c.was.0);
        let r = tokio::task::spawn_blocking(move || {
            // the bytes outside its whole pieces, which the piece check could not see: the
            // source's are verified by the bitfield now, the torrent out
            if !ends_match(&s, &p, inner, len).unwrap_or(false) {
                let _ = remove_part_file(&p);
                let why = "its copy differs from the cache file at an end";
                return (false, Some(why.to_string()));
            }
            let r = finish_copy(&s, &d, &p, |a, b| std::fs::hard_link(a, b));
            let moved = moved_file(Some(&r), s.exists(), d.exists());
            (moved, r.err().map(|e| e.to_string()))
        })
        .await;
        // a task that died: counted by which side is on disk
        let (moved, why) = r.unwrap_or_else(|e| {
            let moved = moved_file(None, c.src.exists(), c.dst.exists());
            (moved, Some(e.to_string()))
        });
        store.part_done(&c.part, false);
        if moved {
            land(store, out, c.i, c.rel.clone(), geo).await;
        } else {
            let key = format!("{}/{}", c.hx, c.i);
            store
                .retry
                .lock()
                .unwrap()
                .record(&key, std::time::Instant::now());
            let why = why.unwrap_or_default();
            elogln!("cache: keeping file {} of {}: {why}", c.i, c.hx);
        }
    }
}

/// The part's bytes outside the file's whole pieces (`inner`, where they begin and end; `None`:
/// the whole file, which then holds under two pieces) equal the cache file's: each end is under one
/// piece, read whole.
fn ends_match(
    src: &Path,
    part: &Path,
    inner: Option<(u64, u64)>,
    len: u64,
) -> std::io::Result<bool> {
    let (head, tail) = inner.unwrap_or((len, len));
    Ok(same_bytes(src, part, 0, head.min(len))? && same_bytes(src, part, tail.min(len), len)?)
}

fn same_bytes(a: &Path, b: &Path, from: u64, to: u64) -> std::io::Result<bool> {
    use std::io::{Read, Seek, SeekFrom};
    let n = usize::try_from(to.saturating_sub(from)).map_err(std::io::Error::other)?;
    let read = |p: &Path| -> std::io::Result<Vec<u8>> {
        let mut f = std::fs::File::open(p)?;
        f.seek(SeekFrom::Start(from))?;
        let mut v = vec![0u8; n];
        f.read_exact(&mut v)?;
        Ok(v)
    };
    Ok(read(a)? == read(b)?)
}

/// One torrent's copies, all ended (`due_copies`): decided together and placed in one take-out.
async fn settle_torrent(
    session: &Arc<librqbit::Session>,
    store: &Store,
    hx: &str,
) -> Option<Removed> {
    let ended = take_ended(store, hx).await;
    let now = torrent_now(session, store, hx);
    let places = apply_decisions(store, decide(store, ended, &now).await);
    if places.is_empty() {
        return None;
    }
    place_copies(session, store, hx, places).await
}

/// A torrent's copies taken out of `copies`, each with its task's answer: only for a torrent
/// `due_copies` named, whose copies have all ended, so nothing here waits on a running one.
async fn take_ended(store: &Store, hx: &str) -> Vec<(KeepCopy, Ended)> {
    let mut ended = Vec::new();
    for mut c in store.take_copies(|c| c.hx == hx) {
        let e = c.end().await;
        ended.push((c, e));
    }
    ended
}

/// Every torrent whose copies all ended is settled; the ones taken out to be placed come back.
async fn settle_all(session: &Arc<librqbit::Session>, store: &Store) -> Vec<Removed> {
    let mut out = Vec::new();
    for hx in store.due_copies() {
        // one whose data is still being synced: the tick after that
        if Id20::from_str(&hx).is_ok_and(|id| store.saves.busy(id)) {
            continue;
        }
        if let Some(r) = settle_torrent(session, store, &hx).await {
            out.push(r);
        }
    }
    out
}

/// How long a running copy may copy nothing before the log says so (once a copy).
const COPY_STALL: std::time::Duration = std::time::Duration::from_secs(300);

/// The copies running that copied nothing for `COPY_STALL` (a hung disk or share): one line each,
/// once, numbers only (hash and file index, bytes copied, the file's length).
fn stalled_copies(store: &Store, now: std::time::Instant) -> Vec<String> {
    let mut lines = Vec::new();
    for c in store.copies.lock().unwrap().iter_mut() {
        let done = c.done.load(Ordering::Relaxed);
        if done != c.seen.0 {
            c.seen = (done, now);
        } else if done != QUEUED
            && !c.warned
            && !c.finished()
            && now.duration_since(c.seen.1) >= COPY_STALL
        {
            c.warned = true;
            lines.push(format!(
                "cache: keep copy of file {} of {}: nothing copied for {} s ({done} of {} bytes)",
                c.i,
                c.hx,
                now.duration_since(c.seen.1).as_secs(),
                c.was.0
            ));
        }
    }
    lines
}

/// Run by `tick` under `ops`: the torrents whose keep copies all ended are settled (`settle_all`)
/// and loaded again. A copy still running is left alone, and holds its torrent's others; one that
/// copied nothing for long is said in the log (`stalled_copies`).
pub(super) async fn settle_copies(app: &App) {
    for line in stalled_copies(&app.store, std::time::Instant::now()) {
        elogln!("{line}");
    }
    for out in settle_all(&app.session, &app.store).await {
        if let Err(e) = out.load(app).await {
            elogln!("cache: keeping files: {}", e.logged());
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
    let _shut = not_sent(app, hx);
    let info = std::fs::read(app.store.info_path(hx)).map_err(fail_internal)?;
    let meta = parse_info(&info).map_err(fail_internal)?;
    let dst = join_inside(&app.store.torrent_dir(hx), &rel_of(&meta.files[i].0))
        .ok_or_else(|| fail_internal("unsafe path"))?;
    take_out(&app.session, &app.store, id, Resume::Discard)
        .await
        .discard();
    forget_pieces(&app.store.unloaded, &app.store.dirs.engine, hx);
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
    with_ops_saved(
        app,
        |_| false,
        move |a| async move {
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
            let _shut = not_sent(app, hx);
            delete_kept_file(app, f);
            if let Some(t) = app.store.index.lock().unwrap().torrents.get_mut(hx) {
                t.files[i].kept = None;
                t.files[i].mode = Mode::Stream;
            }
            app.store.unwatch(hx, &[i]);
            app.store.clear_holds(hx, &[i]);
            app.store.mark_dirty();
            Ok(())
        },
    )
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
        let none = |_: usize, _: &Path| false;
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
        let full = |_: usize, r: &Path| r.to_string_lossy().starts_with("f0");
        let (m, sk) = plan_keep(vec![(0, src(0)), (3, src(3))], |_| false, name, full);
        assert_eq!(rel(&m), [(3, p("f3"))]);
        assert_eq!(sk, [(0, KeepSkip::NoName)]);

        // taken on disk: the next name
        let first = |_: usize, r: &Path| r == Path::new("f3");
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

    /// A gate a test copy waits at after its first block, until opened (or dropped: a failing
    /// test leaves no blocking thread waiting for ever).
    struct Gate(Arc<(Mutex<bool>, std::sync::Condvar)>);

    impl Gate {
        fn new() -> Gate {
            Gate(Arc::new((Mutex::new(false), std::sync::Condvar::new())))
        }

        /// A copy's `between`: it waits once, after its first block.
        fn hold(&self) -> impl Fn(u64) + Send + Clone + 'static {
            let g = self.0.clone();
            move |done| {
                if done == COPY_BLOCK as u64 {
                    let (m, c) = &*g;
                    let mut open = m.lock().unwrap();
                    while !*open {
                        open = c.wait(open).unwrap();
                    }
                }
            }
        }

        fn open(&self) {
            let (m, c) = &*self.0;
            *m.lock().unwrap() = true;
            c.notify_all();
        }
    }

    impl Drop for Gate {
        fn drop(&mut self) {
            self.open();
        }
    }

    const PIECE: u64 = 16384;

    /// The SHA-1s of `bytes` in pieces of `piece`, as an info dict holds them.
    fn hashes_of(bytes: &[u8], piece: usize) -> Vec<u8> {
        use aws_lc_rs::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};
        bytes
            .chunks(piece)
            .flat_map(|c| digest(&SHA1_FOR_LEGACY_USE_ONLY, c).as_ref().to_vec())
            .collect()
    }

    /// File `i` of `bytes` (checked as a torrent of its own), written to the cache as `d/<name>`,
    /// to be copied to `d/keep/<name>`.
    fn to_copy(d: &Path, i: usize, name: &str, bytes: &[u8]) -> ToCopy {
        let len = bytes.len() as u64;
        to_copy_in(d, i, name, bytes, &hashes_of(bytes, PIECE as usize), 0, len)
    }

    /// `to_copy` of a file at `off` in a torrent of `total` bytes whose piece hashes are `hashes`.
    fn to_copy_in(
        d: &Path,
        i: usize,
        name: &str,
        bytes: &[u8],
        hashes: &[u8],
        off: u64,
        total: u64,
    ) -> ToCopy {
        let src = d.join(name);
        std::fs::write(&src, bytes).unwrap();
        let len = bytes.len() as u64;
        ToCopy {
            i,
            src,
            dst: d.join("keep").join(name),
            rel: name.into(),
            check: PieceCheck::new(hashes, off, len, PIECE, total).unwrap(),
        }
    }

    /// One copy started as a batch of one (`start_copies_by`, the index saved): its refusal back.
    fn start_copy(
        store: &Store,
        hx: &str,
        c: ToCopy,
        between: impl Fn(u64) + Send + Clone + 'static,
    ) -> std::io::Result<()> {
        match start_copies_by(store, hx, vec![c], between).pop() {
            Some((_, e)) => Err(e),
            None => Ok(()),
        }
    }

    /// A torrent whose files of these lengths are all wanted kept.
    fn keep_entry(lens: &[u64]) -> TorrentEntry {
        let files = lens
            .iter()
            .map(|&length| FileEntry {
                length,
                ..file(Mode::Keep, false, false)
            })
            .collect();
        entry(files)
    }

    /// A loaded torrent with every piece of these files, nobody reading.
    fn full(lens: &[u64]) -> Now {
        Now {
            loaded: true,
            have: lens.to_vec(),
            read: false,
        }
    }

    fn copy_dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("keep")).unwrap();
        std::fs::create_dir_all(d.join("index")).unwrap();
        d
    }

    fn body(len: usize, salt: u8) -> Vec<u8> {
        (0..len).map(|i| (i % 251) as u8 ^ salt).collect()
    }

    /// Five blocks and a bit: a copy a gate can hold part way.
    const LEN: usize = COPY_BLOCK * 5 + 100;

    async fn until(what: impl Fn() -> bool) {
        for _ in 0..2000 {
            if what() {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        panic!("timed out");
    }

    fn ended(store: &Store, hx: &str, i: usize) -> bool {
        let all = store.copies.lock().unwrap();
        all.iter()
            .filter(|c| c.hx == hx && c.i == i)
            .all(KeepCopy::finished)
    }

    fn all_ended(store: &Store) -> bool {
        store.copies.lock().unwrap().iter().all(KeepCopy::finished)
    }

    fn stopped(store: &Store, hx: &str, i: usize) -> bool {
        let all = store.copies.lock().unwrap();
        let c = all.iter().find(|c| c.hx == hx && c.i == i).unwrap();
        c.stop.load(Ordering::Relaxed)
    }

    fn commits(d: &[(KeepCopy, Ended, Commit)]) -> Vec<Commit> {
        d.iter().map(|(_, _, c)| *c).collect()
    }

    fn again(d: Vec<(KeepCopy, Ended, Commit)>) -> Vec<(KeepCopy, Ended)> {
        d.into_iter().map(|(c, e, _)| (c, e)).collect()
    }

    fn retried(store: &Store, key: &str) -> bool {
        !store
            .retry
            .lock()
            .unwrap()
            .ready(key, std::time::Instant::now())
    }

    /// The cache file and the part as the commit compares them: the source by its length and
    /// change time against the start and the file's length; the part only when recorded, a file
    /// this copy left as it found it at the end, of the file's length.
    #[test]
    fn a_copy_is_committed_only_from_the_source_and_part_it_had() {
        let t0 = Some(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1000));
        let t1 = Some(std::time::UNIX_EPOCH + std::time::Duration::from_secs(2000));
        assert!(source_matches((5, t0), Some((5, t0)), Some(5)));
        assert!(
            !source_matches((5, t0), Some((5, t1)), Some(5)),
            "changed time"
        );
        assert!(
            !source_matches((5, t0), Some((6, t0)), Some(5)),
            "changed length"
        );
        assert!(
            !source_matches((5, t0), Some((5, t0)), Some(6)),
            "not the file's length"
        );
        assert!(!source_matches((5, t0), None, Some(5)), "gone");
        assert!(
            !source_matches((5, t0), Some((5, t0)), None),
            "file gone from the index"
        );
        assert!(part_matches(true, Some((5, t0)), Some((5, t0)), Some(5)));
        assert!(
            !part_matches(false, Some((5, t0)), Some((5, t0)), Some(5)),
            "not recorded"
        );
        assert!(
            !part_matches(true, None, Some((5, t0)), Some(5)),
            "never written whole"
        );
        assert!(
            !part_matches(true, Some((5, t0)), Some((5, t1)), Some(5)),
            "written since"
        );
        assert!(
            !part_matches(true, Some((5, t0)), None, Some(5)),
            "gone or not a file"
        );
        assert!(
            !part_matches(true, Some((4, t0)), Some((4, t0)), Some(5)),
            "short"
        );
        assert!(!part_matches(true, Some((5, t0)), Some((5, t0)), None));
    }

    /// The torrents due for their commits: all of a torrent's copies ended.
    #[test]
    fn a_torrents_copies_are_committed_together() {
        assert_eq!(due(&[]), Vec::<String>::new());
        assert_eq!(due(&[("a", true), ("a", true)]), ["a"]);
        assert_eq!(due(&[("a", true), ("a", false), ("b", true)]), ["b"]);
        assert_eq!(due(&[("a", false), ("b", true), ("a", true)]), ["b"]);
        assert_eq!(due(&[("b", true), ("a", true), ("b", true)]), ["b", "a"]);
    }

    /// B1: two copies never write to one place. Another torrent's file named the same (a sanitize
    /// collision, the same keep path) or differing only in case is refused while the first runs, so
    /// the first part is never taken for a leftover and removed; any other batch's plan counts the
    /// place taken; the first commits its own bytes, and a part of the same length written there
    /// after its copy ended is not its own.
    #[tokio::test(flavor = "multi_thread")]
    async fn two_copies_never_write_to_one_place() {
        let d = copy_dir("mote-copyone");
        let store = test_store(&d);
        let (ours, theirs) = (body(LEN, 0), body(LEN, 0x5a));
        let len = LEN as u64;
        store
            .index
            .lock()
            .unwrap()
            .torrents
            .insert(H.into(), keep_entry(&[len]));
        let gate = Gate::new();
        start_copy(&store, H, to_copy(&d, 0, "a.mkv", &ours), gate.hold()).unwrap();
        let dst = d.join("keep").join("a.mkv");
        let part = keep_part_path(&dst);
        until(|| part.exists()).await;
        let places = store.copy_places();
        assert!(places.contains(&folded(&dst)));
        assert!(places.contains(&folded(&d.join("keep").join("A.MKV"))));
        for name in ["a.mkv", "A.mkv"] {
            let mut other = to_copy(&d, 0, "b.mkv", &theirs);
            other.dst = d.join("keep").join(name);
            let e = start_copy(&store, "other", other, |_| {}).unwrap_err();
            assert_eq!(e.kind(), std::io::ErrorKind::AlreadyExists, "{name}");
            assert!(!store.copying("other", None));
        }
        assert_eq!(
            store.index.lock().unwrap().parts,
            std::slice::from_ref(&part)
        );
        gate.open();
        until(|| all_ended(&store)).await;
        assert_eq!(std::fs::read(&part).unwrap(), ours, "its own bytes");
        let ended = take_ended(&store, H).await;
        let decided = decide(&store, ended, &full(&[len])).await;
        assert_eq!(commits(&decided), [Commit::Place]);
        // the same length of other bytes there since: not this copy's part
        std::fs::write(&part, &theirs).unwrap();
        let old = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1000);
        std::fs::File::options()
            .write(true)
            .open(&part)
            .unwrap()
            .set_modified(old)
            .unwrap();
        let decided = decide(&store, again(decided), &full(&[len])).await;
        assert_eq!(commits(&decided), [Commit::Drop { retry: true }]);
        drop(decided);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// B2 and the tick: a copy still running holds its torrent's other copies (they land in one
    /// take-out, after it), and settling another torrent takes only its own copies and waits on
    /// none that runs. Once all ended, they are decided together: a read or a torrent not loaded
    /// holds every place, a file not verified drops only its own copy; the start's stamp is the
    /// source's, so an unchanged source places.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_running_copy_holds_its_torrents_others_and_the_tick_waits_on_none() {
        let d = copy_dir("mote-copyhold");
        let store = test_store(&d);
        let bytes = body(LEN, 0);
        let len = LEN as u64;
        {
            let mut idx = store.index.lock().unwrap();
            idx.torrents.insert(H.into(), keep_entry(&[len, len]));
            idx.torrents.insert("other".into(), keep_entry(&[len]));
        }
        let gate = Gate::new();
        start_copy(&store, H, to_copy(&d, 0, "a", &bytes), gate.hold()).unwrap();
        start_copy(&store, H, to_copy(&d, 1, "b", &bytes), |_| {}).unwrap();
        start_copy(&store, "other", to_copy(&d, 0, "c", &bytes), |_| {}).unwrap();
        until(|| ended(&store, H, 1) && ended(&store, "other", 0)).await;
        assert!(!ended(&store, H, 0));
        assert_eq!(store.due_copies(), ["other"]);
        let wait = std::time::Duration::from_secs(5);
        let theirs = tokio::time::timeout(wait, take_ended(&store, "other"))
            .await
            .expect("waited on a running copy");
        assert_eq!(theirs.len(), 1);
        assert!(store.copying(H, Some(0)) && store.copying(H, Some(1)));
        assert!(!store.copying("other", None));
        gate.open();
        until(|| ended(&store, H, 0)).await;
        assert_eq!(store.due_copies(), [H]);
        let ours = take_ended(&store, H).await;
        let decided = decide(&store, ours, &full(&[len, len])).await;
        assert_eq!(commits(&decided), [Commit::Place, Commit::Place]);
        let read = Now {
            read: true,
            ..full(&[len, len])
        };
        let decided = decide(&store, again(decided), &read).await;
        assert_eq!(commits(&decided), [Commit::Wait, Commit::Wait]);
        let unloaded = Now {
            loaded: false,
            ..full(&[len, len])
        };
        let decided = decide(&store, again(decided), &unloaded).await;
        assert_eq!(commits(&decided), [Commit::Wait, Commit::Wait]);
        let decided = decide(&store, again(decided), &full(&[len, len - 1])).await;
        assert_eq!(
            commits(&decided),
            [Commit::Place, Commit::Drop { retry: true }],
            "b lacks a piece"
        );
        // the source touched since the start (its change time only)
        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(60);
        std::fs::File::options()
            .write(true)
            .open(d.join("a"))
            .unwrap()
            .set_modified(later)
            .unwrap();
        let decided = decide(&store, again(decided), &full(&[len, len])).await;
        assert_eq!(
            commits(&decided),
            [Commit::Drop { retry: true }, Commit::Place]
        );
        drop((decided, theirs));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// S1: a forget, a drop or a mode change only tells a copy to stop (`cancel_copies`, its
    /// torrent and files only) and waits for nothing. The copy ends at its next block and takes its
    /// own part away; until then it stays, pinning its torrent and recording its part, and is not
    /// due. Its settle drops it, not to be tried again, and touches nothing else.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_stopped_copy_ends_by_itself_and_its_settle_touches_only_its_part() {
        let d = copy_dir("mote-copycancel");
        let store = test_store(&d);
        let bytes = body(LEN, 0);
        let len = LEN as u64;
        store
            .index
            .lock()
            .unwrap()
            .torrents
            .insert(H.into(), keep_entry(&[len, len]));
        let gate = Gate::new();
        start_copy(&store, H, to_copy(&d, 0, "a", &bytes), gate.hold()).unwrap();
        start_copy(&store, H, to_copy(&d, 1, "b", &bytes), |_| {}).unwrap();
        let part = keep_part_path(&d.join("keep").join("a"));
        until(|| part.exists() && ended(&store, H, 1)).await;
        store.cancel_copies(H, Some(&[1]));
        assert!(!stopped(&store, H, 0) && stopped(&store, H, 1));
        store.cancel_copies("other", None);
        assert!(!stopped(&store, H, 0));
        store.cancel_copies(H, Some(&[0]));
        assert!(stopped(&store, H, 0));
        // forgotten meanwhile: the copy still runs, pinned and recorded, not due
        store.index.lock().unwrap().torrents.remove(H);
        assert!(store.copying(H, Some(0)));
        assert!(store.due_copies().is_empty());
        assert!(store.index.lock().unwrap().parts.contains(&part));
        gate.open();
        until(|| ended(&store, H, 0)).await;
        assert!(!part.exists(), "the copy took its part away");
        let decided = decide(&store, take_ended(&store, H).await, &full(&[len, len])).await;
        assert_eq!(
            commits(&decided),
            [Commit::Drop { retry: false }, Commit::Drop { retry: false }]
        );
        assert!(apply_decisions(&store, decided).is_empty());
        assert!(store.index.lock().unwrap().parts.is_empty(), "record ended");
        assert!(!store.copying(H, None), "pin ended");
        assert!(!retried(&store, &format!("{H}/0")) && !retried(&store, &format!("{H}/1")));
        assert_eq!(
            std::fs::read(d.join("a")).unwrap(),
            bytes,
            "cache copy intact"
        );
        assert!(!d.join("keep").join("a").exists() && !d.join("keep").join("b").exists());
        assert!(!keep_part_path(&d.join("keep").join("b")).exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A dropped copy takes its part away (a place taken meanwhile: tried again later, the file
    /// there untouched), but never a file at the part's name that the copy refused: someone else's.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_dropped_copy_takes_its_part_away_and_never_a_strangers() {
        let d = copy_dir("mote-copydrop");
        let store = test_store(&d);
        let bytes = body(LEN, 0);
        let len = LEN as u64;
        store
            .index
            .lock()
            .unwrap()
            .torrents
            .insert(H.into(), keep_entry(&[len]));
        let dst = d.join("keep").join("a");
        let part = keep_part_path(&dst);
        start_copy(&store, H, to_copy(&d, 0, "a", &bytes), |_| {}).unwrap();
        until(|| all_ended(&store)).await;
        std::fs::write(&dst, b"the user's").unwrap();
        let decided = decide(&store, take_ended(&store, H).await, &full(&[len])).await;
        assert_eq!(commits(&decided), [Commit::Drop { retry: true }]);
        assert!(apply_decisions(&store, decided).is_empty());
        assert!(!part.exists() && store.index.lock().unwrap().parts.is_empty());
        assert_eq!(std::fs::read(&dst).unwrap(), b"the user's");
        assert!(retried(&store, &format!("{H}/0")));
        // a stranger's file at the part's name: refused, left where it is, not recorded
        std::fs::remove_file(&dst).unwrap();
        std::fs::write(&part, b"someone's").unwrap();
        start_copy(&store, H, to_copy(&d, 0, "a", &bytes), |_| {}).unwrap();
        until(|| all_ended(&store)).await;
        let decided = decide(&store, take_ended(&store, H).await, &full(&[len])).await;
        assert_eq!(commits(&decided), [Commit::Drop { retry: true }]);
        assert!(decided[0].1.refused);
        assert!(apply_decisions(&store, decided).is_empty());
        assert_eq!(std::fs::read(&part).unwrap(), b"someone's");
        assert!(store.index.lock().unwrap().parts.is_empty());
        assert_eq!(std::fs::read(d.join("a")).unwrap(), bytes);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// B2: a torrent's whole copies placed in one take-out: each linked in, its cache copy gone,
    /// kept, and the pieces of both cleared once from what the take-out kept, the boundary piece
    /// they share included (`keep_files`: a ends inside piece 2, b starts there).
    #[tokio::test(flavor = "multi_thread")]
    async fn placed_copies_land_together_in_one_take_out() {
        let d = copy_dir("mote-copyplace");
        let store = test_store(&d);
        let files = keep_files();
        let lens: Vec<u64> = files.iter().map(|f| f.1.len() as u64).collect();
        store
            .index
            .lock()
            .unwrap()
            .torrents
            .insert(H.into(), keep_entry(&lens));
        for (i, (name, bytes)) in files.iter().enumerate() {
            start_copy(&store, H, to_copy(&d, i, name, bytes), |_| {}).unwrap();
        }
        until(|| all_ended(&store)).await;
        let decided = decide(&store, take_ended(&store, H).await, &full(&lens)).await;
        let places = apply_decisions(&store, decided);
        assert_eq!(places.len(), 2);
        let geo = Geo {
            piece: PIECE,
            total: lens.iter().sum(),
            offsets: vec![(0, lens[0]), (lens[0], lens[1])],
        };
        let mut out = Removed {
            hx: H.into(),
            resume: Some(vec![0xfc]),
        };
        place_into(&store, &mut out, &geo, places).await;
        for (i, (name, bytes)) in files.iter().enumerate() {
            assert_eq!(&std::fs::read(d.join("keep").join(name)).unwrap(), bytes);
            assert!(!d.join(name).exists(), "cache copy gone");
            assert_eq!(
                store.entry(H).unwrap().files[i].kept,
                Some(PathBuf::from(name))
            );
        }
        assert!(store.index.lock().unwrap().parts.is_empty());
        assert_eq!(
            out.resume.as_deref(),
            Some(&[0x00][..]),
            "every piece cleared"
        );
        out.discard();
        let _ = std::fs::remove_dir_all(&d);
    }

    /// S2: the cache's copy goes only once the placed one is durable; a sync or a removal that
    /// fails takes the placed copy away again and leaves the cache's.
    #[test]
    fn the_cache_copy_goes_only_once_the_placed_one_is_durable() {
        let d = copy_dir("mote-copysync");
        let (src, dst) = (d.join("a"), d.join("keep").join("a"));
        let part = keep_part_path(&dst);
        let log = std::cell::RefCell::new(Vec::new());
        let link = |a: &Path, b: &Path| {
            log.borrow_mut().push("link");
            std::fs::hard_link(a, b)
        };
        let fresh = || {
            std::fs::write(&src, b"data").unwrap();
            std::fs::write(&part, b"data").unwrap();
        };
        fresh();
        finish_copy_by(
            &src,
            &dst,
            &part,
            link,
            |p| {
                log.borrow_mut().push("sync");
                assert_eq!(p, dst);
                sync_placed(p)
            },
            |p| {
                log.borrow_mut().push("remove");
                std::fs::remove_file(p)
            },
        )
        .unwrap();
        assert_eq!(*log.borrow(), ["link", "sync", "remove"]);
        assert_eq!(std::fs::read(&dst).unwrap(), b"data");
        assert!(!src.exists() && !part.exists());
        std::fs::remove_file(&dst).unwrap();
        fresh();
        let e = finish_copy_by(
            &src,
            &dst,
            &part,
            |a, b| std::fs::hard_link(a, b),
            |_| Err(std::io::Error::other("disk")),
            |_| panic!("removed before durable"),
        );
        assert!(e.is_err() && src.exists() && !dst.exists());
        fresh();
        let e = finish_copy_by(
            &src,
            &dst,
            &part,
            |a, b| std::fs::hard_link(a, b),
            |_| Ok(()),
            |_| Err(std::io::Error::other("held")),
        );
        assert!(e.is_err() && src.exists() && !dst.exists());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// S4: the whole pieces inside a file, and the copy comparing each with the torrent's own
    /// SHA-1 as it passes: a changed byte in one fails it, one in a piece shared with a neighbour
    /// is left to the bitfield, a file shorter than said fails, in any size of reads.
    #[test]
    fn a_copy_checks_every_whole_piece_inside_its_file() {
        let p = PIECE;
        for ((off, len, total), want) in [
            ((0, 2 * p + p / 2, 6 * p), (0, 2, 0)),
            ((2 * p + p / 2, 3 * p + p / 2, 6 * p), (3, 3, p / 2)),
            ((0, 100, 100), (0, 1, 0)),
            ((100, 50, 1000), (1, 0, p - 100)),
            ((p, p, 2 * p), (1, 1, 0)),
            ((p, p, 3 * p), (1, 1, 0)),
            ((p, p - 1, 3 * p), (1, 0, 0)),
            ((0, 0, 0), (0, 0, 0)),
        ] {
            assert_eq!(
                inner_pieces(off, len, p, total),
                Some(want),
                "{off} {len} {total}"
            );
        }
        assert_eq!(inner_pieces(0, 10, 0, 10), None);
        let all: Vec<u8> = keep_files().into_iter().flat_map(|f| f.1).collect();
        let total = all.len() as u64;
        let hashes = hashes_of(&all, p as usize);
        let (off, len) = (2 * p + p / 2, 3 * p + p / 2);
        let b = &all[off as usize..];
        let run = |bytes: &[u8], step: usize| {
            let mut c = PieceCheck::new(&hashes, off, len, p, total).unwrap();
            bytes.chunks(step).all(|ch| c.feed(ch)) && c.whole()
        };
        for step in [1000, 4096, 16384, 70000] {
            assert!(run(b, step), "{step}");
        }
        let mut inner = b.to_vec();
        inner[(p / 2 + p + 5) as usize] ^= 1;
        assert!(!run(&inner, 4096), "a piece inside changed");
        let mut shared = b.to_vec();
        shared[100] ^= 1;
        assert!(run(&shared, 4096), "the shared piece is the bitfield's");
        assert!(!run(&b[..b.len() - 1], 4096), "short");
        assert!(PieceCheck::new(&hashes[..100], off, len, p, total).is_none());
    }

    /// A copy syncs its part once, whole, and fails without a sync on a piece that is not the
    /// torrent's, a source shorter than the torrent says, or a stop (seen at the next block).
    #[test]
    fn a_copy_fails_on_bytes_not_the_torrents_and_syncs_only_when_whole() {
        let d = copy_dir("mote-copycheck");
        let bytes = body(LEN, 0);
        let len = LEN as u64;
        let hashes = hashes_of(&bytes, PIECE as usize);
        let check = || PieceCheck::new(&hashes, 0, len, PIECE, len).unwrap();
        let (src, part) = (d.join("a"), d.join(".a.mote-part"));
        std::fs::write(&src, &bytes).unwrap();
        let no = AtomicBool::new(false);
        let synced = std::cell::Cell::new(0);
        // `copy_part` makes the part; here by hand
        std::fs::File::create(&part).unwrap();
        copy_checked(
            &src,
            &part,
            &no,
            check(),
            |_| {},
            |f| {
                synced.set(synced.get() + 1);
                assert_eq!(f.metadata().unwrap().len(), len);
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(synced.get(), 1);
        assert_eq!(std::fs::read(&part).unwrap(), bytes);
        std::fs::remove_file(&part).unwrap();
        let fails = |b: &[u8]| {
            std::fs::write(&src, b).unwrap();
            let c = copy_part(&src, &part, false, |a, p| {
                copy_checked(a, p, &no, check(), |_| {}, |_| panic!("synced"))
            });
            c.result.is_err() && !c.refused && !part.exists()
        };
        let mut changed = bytes.clone();
        changed[10] ^= 1;
        assert!(fails(&changed), "changed");
        assert!(fails(&bytes[..10000]), "short");
        std::fs::write(&src, &bytes).unwrap();
        std::fs::File::create(&part).unwrap();
        let stop = AtomicBool::new(false);
        let blocks = std::cell::Cell::new(0);
        let e = copy_checked(
            &src,
            &part,
            &stop,
            check(),
            |_| {
                blocks.set(blocks.get() + 1);
                stop.store(true, Ordering::Relaxed);
            },
            |_| panic!("synced"),
        );
        assert!(e.is_err());
        assert_eq!(blocks.get(), 1, "stopped at the next block");
        let _ = std::fs::remove_dir_all(&d);
    }

    /// At most `COPIES_AT_ONCE` copies run; the next waits its turn without making its part.
    #[tokio::test(flavor = "multi_thread")]
    async fn at_most_two_copies_run_at_once() {
        let d = copy_dir("mote-copyslots");
        let store = test_store(&d);
        let bytes = body(LEN, 0);
        let gate = Gate::new();
        for (i, n) in ["a", "b", "c"].into_iter().enumerate() {
            start_copy(&store, H, to_copy(&d, i, n, &bytes), gate.hold()).unwrap();
        }
        let parts = || {
            ["a", "b", "c"]
                .iter()
                .filter(|n| keep_part_path(&d.join("keep").join(n)).exists())
                .count()
        };
        until(|| parts() == 2).await;
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert_eq!(parts(), 2);
        gate.open();
        until(|| all_ended(&store)).await;
        assert_eq!(parts(), 3);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A file that landed waits for no save, under `ops`: with the disk stuck, its pieces are in the
    /// resume file and the next file goes on; one save then has them all.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_landed_file_does_not_wait_for_the_index() {
        let d = copy_dir("mote-landwait");
        std::fs::create_dir_all(d.join(crate::SESSION_DIR)).unwrap();
        let store = test_store(&d);
        let e = keep_entry(&[16384, 16384]);
        store
            .index
            .lock()
            .unwrap()
            .torrents
            .insert(H.to_string(), e);
        let (go, wait) = std::sync::mpsc::channel::<()>();
        let wait = Mutex::new(wait);
        *store.file.hook.lock().unwrap() = Some(Arc::new(move || {
            let _ = wait.lock().unwrap().recv();
            Ok(())
        }));
        let mut out = Removed {
            hx: H.to_string(),
            resume: Some(vec![0xc0]),
        };
        let geo = Geo {
            piece: 16384,
            total: 32768,
            offsets: vec![(0, 16384), (16384, 16384)],
        };
        let long = std::time::Duration::from_secs(20);
        for (i, n) in ["a", "b"].into_iter().enumerate() {
            let land = land(&store, &mut out, i, n.into(), &geo);
            let r = tokio::time::timeout(long, land).await;
            r.expect("waited for the index");
        }
        let bitv = std::fs::read(resume_path(&d, H)).unwrap();
        assert_eq!(bitv, [0x00], "both files' pieces cleared");
        drop(go);
        assert!(store.file.on_disk().await);
        let (on_disk, _) = load_index(&d.join("index").join("index.json"), now());
        let kept = on_disk.torrents[H].files.iter().map(|f| f.kept.clone());
        assert_eq!(
            kept.collect::<Vec<_>>(),
            [Some("a".into()), Some("b".into())]
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    /// `start_copy`: the part is recorded on disk before the copy (a quit or a hard kill part way
    /// leaves it to the start sweep), and the file counts as copying (not moved again, its torrent
    /// not evicted) until it is settled. The exit stops every copy; a source not there starts none.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_keep_copy_is_recorded_first_and_runs_on_its_own() {
        let d = copy_dir("mote-copystart");
        let store = test_store(&d);
        let gate = Gate::new();
        let bytes = body(LEN, 0);
        start_copy(&store, H, to_copy(&d, 0, "a.mkv", &bytes), gate.hold()).unwrap();
        let dst = d.join("keep").join("a.mkv");
        let part = keep_part_path(&dst);
        until(|| part.exists()).await;
        let (on_disk, _) = load_index(&d.join("index").join("index.json"), now());
        assert_eq!(
            on_disk.parts,
            std::slice::from_ref(&part),
            "recorded on disk first"
        );
        assert!(store.copying(H, Some(0)) && store.copying(H, None));
        assert!(!store.copying(H, Some(1)) && !store.copying("other", None));
        store.stop_copies();
        assert!(stopped(&store, H, 0));
        gate.open();
        until(|| all_ended(&store)).await;
        assert!(!part.exists() && !dst.exists() && d.join("a.mkv").exists());
        let mut gone = to_copy(&d, 1, "b", &bytes);
        gone.src = d.join("gone");
        assert!(start_copy(&store, H, gone, |_| {}).is_err());
        assert!(!store.copying(H, Some(1)));
        assert_eq!(store.index.lock().unwrap().parts, [part]);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Second review, 1: a copy never removes a file it did not make. A stranger's file at the
    /// part's name, the cache file gone while the copy waited for a slot: the copy makes its part
    /// before it opens the source, is refused, leaves the file and clears the record. With no file
    /// there, the gone source fails the copy, which removes only the part it made.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_queued_copy_whose_source_went_leaves_a_strangers_file() {
        let d = copy_dir("mote-copystranger");
        let store = test_store(&d);
        let bytes = body(LEN, 0);
        let len = LEN as u64;
        store
            .index
            .lock()
            .unwrap()
            .torrents
            .insert(H.into(), keep_entry(&[len, len, len, len]));
        let gate = Gate::new();
        start_copy(&store, H, to_copy(&d, 0, "a", &bytes), gate.hold()).unwrap();
        start_copy(&store, H, to_copy(&d, 1, "b", &bytes), gate.hold()).unwrap();
        let part = |n: &str| keep_part_path(&d.join("keep").join(n));
        until(|| part("a").exists() && part("b").exists()).await;
        std::fs::write(part("c"), b"someone's").unwrap();
        start_copy(&store, H, to_copy(&d, 2, "c", &bytes), |_| {}).unwrap();
        start_copy(&store, H, to_copy(&d, 3, "e", &bytes), |_| {}).unwrap();
        std::fs::remove_file(d.join("c")).unwrap();
        std::fs::remove_file(d.join("e")).unwrap();
        gate.open();
        until(|| all_ended(&store)).await;
        assert_eq!(std::fs::read(part("c")).unwrap(), b"someone's");
        assert!(!part("e").exists(), "the part it made went");
        let decided = decide(&store, take_ended(&store, H).await, &full(&[len; 4])).await;
        assert_eq!(decided[2].2, Commit::Drop { retry: true });
        assert!(decided[2].1.refused && !decided[2].1.created);
        assert_eq!(decided[3].2, Commit::Drop { retry: true });
        assert!(decided[3].1.created);
        apply_decisions(&store, decided);
        assert_eq!(std::fs::read(part("c")).unwrap(), b"someone's");
        let parts = store.index.lock().unwrap().parts.clone();
        assert!(!parts.contains(&part("c")) && !parts.contains(&part("e")));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Second review, 1: a copy stopped while it waits for a slot ends at once, without a slot, and
    /// makes nothing: a stranger's file at its part's name stays, and the record its batch added
    /// goes at the settle.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_copy_stopped_while_queued_ends_at_once_and_makes_nothing() {
        let d = copy_dir("mote-copyqueued");
        let store = test_store(&d);
        let bytes = body(LEN, 0);
        let len = LEN as u64;
        store
            .index
            .lock()
            .unwrap()
            .torrents
            .insert(H.into(), keep_entry(&[len, len, len, len]));
        let gate = Gate::new();
        start_copy(&store, H, to_copy(&d, 0, "a", &bytes), gate.hold()).unwrap();
        start_copy(&store, H, to_copy(&d, 1, "b", &bytes), gate.hold()).unwrap();
        let part = |n: &str| keep_part_path(&d.join("keep").join(n));
        until(|| part("a").exists() && part("b").exists()).await;
        std::fs::write(part("c"), b"someone's").unwrap();
        start_copy(&store, H, to_copy(&d, 2, "c", &bytes), |_| {}).unwrap();
        start_copy(&store, H, to_copy(&d, 3, "e", &bytes), |_| {}).unwrap();
        store.cancel_copies(H, Some(&[2, 3]));
        // the gate still holds both slots
        until(|| ended(&store, H, 2) && ended(&store, H, 3)).await;
        assert!(!ended(&store, H, 0) && !ended(&store, H, 1));
        assert_eq!(std::fs::read(part("c")).unwrap(), b"someone's");
        assert!(!part("e").exists(), "nothing made");
        let mine: Vec<(KeepCopy, Ended)> = {
            let mut v = Vec::new();
            for mut c in store.take_copies(|c| c.i >= 2) {
                let e = c.end().await;
                v.push((c, e));
            }
            v
        };
        let decided = decide(&store, mine, &full(&[len; 4])).await;
        assert!(decided.iter().all(|(_, e, _)| !e.created));
        assert_eq!(
            commits(&decided),
            [Commit::Drop { retry: false }, Commit::Drop { retry: false }]
        );
        apply_decisions(&store, decided);
        assert_eq!(std::fs::read(part("c")).unwrap(), b"someone's");
        let parts = store.index.lock().unwrap().parts.clone();
        assert_eq!(parts, [part("a"), part("b")]);
        gate.open();
        until(|| all_ended(&store)).await;
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Second review, 2: a recorded part still there (a leftover the start sweep could not take)
    /// is the bridge's own: the next copy removes it and copies afresh, not refused for ever.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_recorded_leftover_is_replaced_by_the_next_copy() {
        let d = copy_dir("mote-copyleft");
        let store = test_store(&d);
        let bytes = body(LEN, 0);
        let len = LEN as u64;
        store
            .index
            .lock()
            .unwrap()
            .torrents
            .insert(H.into(), keep_entry(&[len]));
        let part = keep_part_path(&d.join("keep").join("a"));
        std::fs::write(&part, b"half a copy").unwrap();
        store.index.lock().unwrap().parts.push(part.clone());
        start_copy(&store, H, to_copy(&d, 0, "a", &bytes), |_| {}).unwrap();
        until(|| all_ended(&store)).await;
        assert_eq!(std::fs::read(&part).unwrap(), bytes);
        let decided = decide(&store, take_ended(&store, H).await, &full(&[len])).await;
        assert_eq!(commits(&decided), [Commit::Place]);
        drop(decided);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Second review, 2: a torrent still checking is not loaded for the commit: its copies wait,
    /// never dropped for pieces not checked yet. Paused or live, its pieces are asked.
    #[test]
    fn a_checking_torrent_holds_its_copies() {
        let asked = std::cell::Cell::new(false);
        let have = || {
            asked.set(true);
            vec![5]
        };
        let n = now_of(Some(Run::Checking { will_run: true }), have, false);
        assert!(!n.loaded && n.have.is_empty() && !asked.get());
        let n = now_of(None, have, false);
        assert!(!n.loaded && !asked.get());
        let n = now_of(Some(Run::Errored), have, false);
        assert!(!n.loaded);
        for run in [Run::Paused, Run::Live] {
            let n = now_of(Some(run), have, true);
            assert!(n.loaded && n.read && n.have == [5]);
        }
        let ok = Ready {
            copied: true,
            stopped: false,
            wanted: true,
            loaded: false,
            verified: false,
            source_same: true,
            part_ours: true,
            place_free: true,
            read: false,
        };
        assert_eq!(commit_ready(ok), Commit::Wait, "checking: waits");
    }

    /// Second review, 3: a batch's parts are recorded and the index saved once, before any copy
    /// starts, and nothing waits for that save but the copies; a save that fails starts none and
    /// leaves no record of them, tried again later. Two files of a batch to one place: the second
    /// is refused.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_batch_saves_its_parts_once_before_any_copy_starts() {
        let d = copy_dir("mote-copysave");
        let store = test_store(&d);
        let bytes = body(LEN, 0);
        let batch_of = |names: &[&str]| -> Vec<ToCopy> {
            names
                .iter()
                .enumerate()
                .map(|(i, n)| to_copy(&d, i, n, &bytes))
                .collect()
        };
        let part = |n: &str| keep_part_path(&d.join("keep").join(n));
        let (saves, gate) = (Arc::new(AtomicUsize::new(0)), Arc::new(Mutex::new(())));
        let held = gate.lock().unwrap();
        let (n, g) = (saves.clone(), gate.clone());
        *store.file.hook.lock().unwrap() = Some(Arc::new(move || {
            n.fetch_add(1, Ordering::SeqCst);
            drop(g.lock().unwrap());
            Ok(())
        }));
        // returns while the save is held
        assert!(start_copies_by(&store, H, batch_of(&["a", "b", "c"]), |_| {}).is_empty());
        let began = std::time::Instant::now();
        while saves.load(Ordering::SeqCst) == 0 {
            assert!(began.elapsed().as_secs() < 20, "no save began");
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert!(["a", "b", "c"].iter().all(|n| !part(n).exists()));
        assert_eq!(store.copy_slots.available_permits(), COPIES_AT_ONCE);
        drop(held);
        until(|| all_ended(&store)).await;
        assert_eq!(saves.load(Ordering::SeqCst), 1);
        let (on_disk, _) = load_index(&d.join("index").join("index.json"), now());
        assert_eq!(on_disk.parts.len(), 3);
        assert!(["a", "b", "c"].iter().all(|n| part(n).exists()));
        drop(store.take_copies(|_| true));
        // a failed save: no part made, no record left once settled, tried again
        let store = test_store(&d);
        *store.file.hook.lock().unwrap() = Some(Arc::new(|| Err(std::io::Error::other("disk"))));
        let len = LEN as u64;
        let e = keep_entry(&[len, len]);
        store
            .index
            .lock()
            .unwrap()
            .torrents
            .insert("other".into(), e);
        assert!(start_copies_by(&store, "other", batch_of(&["x", "y"]), |_| {}).is_empty());
        until(|| all_ended(&store)).await;
        let decided = decide(
            &store,
            take_ended(&store, "other").await,
            &full(&[len, len]),
        )
        .await;
        assert_eq!(commits(&decided), [Commit::Drop { retry: true }; 2]);
        assert!(apply_decisions(&store, decided).is_empty());
        assert!(!store.copying("other", None));
        let parts = store.index.lock().unwrap().parts.clone();
        for (i, n) in ["x", "y"].into_iter().enumerate() {
            assert!(!part(n).exists());
            assert!(!parts.contains(&part(n)));
            assert!(retried(&store, &format!("other/{i}")));
        }
        *store.file.hook.lock().unwrap() = None;
        // two of one batch to one place
        let mut two = batch_of(&["p", "q"]);
        two[1].dst = two[0].dst.clone();
        let failed = start_copies_by(&store, "two", two, |_| {});
        assert_eq!(failed.len(), 1);
        assert_eq!(failed[0].0, 1);
        until(|| all_ended(&store)).await;
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Second review, 5: the bytes outside a file's whole pieces, which the piece check cannot see,
    /// are compared with the cache file before the part is placed: a part whose tail differs is not
    /// placed (tried again later, the part gone, the cache copy kept), its neighbour still is.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_part_whose_end_differs_is_not_placed() {
        let d = copy_dir("mote-copyends");
        let store = test_store(&d);
        let files = keep_files();
        let all: Vec<u8> = files.iter().flat_map(|f| f.1.clone()).collect();
        let total = all.len() as u64;
        let hashes = hashes_of(&all, PIECE as usize);
        let lens: Vec<u64> = files.iter().map(|f| f.1.len() as u64).collect();
        store
            .index
            .lock()
            .unwrap()
            .torrents
            .insert(H.into(), keep_entry(&lens));
        let mut off = 0;
        for (i, (name, bytes)) in files.iter().enumerate() {
            let c = to_copy_in(&d, i, name, bytes, &hashes, off, total);
            start_copy(&store, H, c, |_| {}).unwrap();
            off += lens[i];
        }
        until(|| all_ended(&store)).await;
        let decided = decide(&store, take_ended(&store, H).await, &full(&lens)).await;
        let places = apply_decisions(&store, decided);
        assert_eq!(places.len(), 2);
        // a's last bytes lie in the piece it shares with b
        let pa = keep_part_path(&d.join("keep").join("a"));
        let mut a = std::fs::read(&pa).unwrap();
        *a.last_mut().unwrap() ^= 1;
        std::fs::write(&pa, &a).unwrap();
        let geo = Geo {
            piece: PIECE,
            total,
            offsets: vec![(0, lens[0]), (lens[0], lens[1])],
        };
        let mut out = Removed {
            hx: H.into(),
            resume: Some(vec![0xfc]),
        };
        place_into(&store, &mut out, &geo, places).await;
        assert!(!d.join("keep").join("a").exists() && !pa.exists());
        assert_eq!(
            std::fs::read(d.join("a")).unwrap(),
            files[0].1,
            "cache copy kept"
        );
        assert!(store.entry(H).unwrap().files[0].kept.is_none());
        assert!(retried(&store, &format!("{H}/0")));
        assert_eq!(std::fs::read(d.join("keep").join("b")).unwrap(), files[1].1);
        assert!(store.entry(H).unwrap().files[1].kept.is_some());
        assert_eq!(
            out.resume.as_deref(),
            Some(&[0xc0][..]),
            "only b's pieces cleared"
        );
        assert!(store.index.lock().unwrap().parts.is_empty());
        out.discard();
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Second review, 10: a running copy that copied nothing for `COPY_STALL` is said once in the
    /// log, numbers only; a queued one never.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_copy_that_stalls_is_said_once() {
        let d = copy_dir("mote-copystall");
        let store = test_store(&d);
        let bytes = body(LEN, 0);
        let gate = Gate::new();
        for (i, n) in ["a", "b", "c"].into_iter().enumerate() {
            start_copy(&store, H, to_copy(&d, i, n, &bytes), gate.hold()).unwrap();
        }
        let progressed = || {
            let all = store.copies.lock().unwrap();
            all.iter()
                .filter(|c| c.done.load(Ordering::Relaxed) == COPY_BLOCK as u64)
                .count()
        };
        until(|| progressed() == 2).await;
        let t = std::time::Instant::now();
        assert!(stalled_copies(&store, t).is_empty());
        let later = t + COPY_STALL;
        let lines = stalled_copies(&store, later);
        assert_eq!(lines.len(), 2, "the queued one is not stalled: {lines:?}");
        for l in &lines {
            assert!(l.contains(&format!(
                "of {H}: nothing copied for 300 s (4096 of {LEN} bytes)"
            )));
        }
        assert!(
            stalled_copies(&store, later + COPY_STALL).is_empty(),
            "once"
        );
        gate.open();
        until(|| all_ended(&store)).await;
        let _ = std::fs::remove_dir_all(&d);
    }

    /// The keep copy against a real librqbit session (Linux in CI only). B2: both files of a
    /// torrent (`keep_files`, sharing piece 2) on another volume: the batch takes the torrent out
    /// once and loads it again, both copy beside a read through librqbit (served whole), a second
    /// batch moves nothing meanwhile, a read and an unloaded torrent delay the commit, and then both
    /// land in one take-out (the boundary piece cleared once, after both), neither dropped or tried
    /// again: nothing to fetch again.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn both_copies_of_a_torrent_land_and_nothing_is_fetched_again() {
        use tokio::io::AsyncReadExt;
        let d = copy_dir("mote-keepcopy");
        let made = d.join("data");
        std::fs::create_dir_all(&made).unwrap();
        let files = keep_files();
        let info = test_torrent(&made, &files);
        // the cache's own place for it, where the batch looks
        let out = d.join(hex(parse_info(&info).unwrap().hash));
        std::fs::rename(&made, &out).unwrap();
        let session = test_session(&d, None).await;
        let store = test_store(&d);
        let h = test_add(&session, &out, &info).await;
        h.wait_until_initialized().await.unwrap();
        let id = h.info_hash();
        let hx = hex(id);
        std::fs::create_dir_all(store.info_path(&hx).parent().unwrap()).unwrap();
        std::fs::write(store.info_path(&hx), &info).unwrap();
        let lens: Vec<u64> = files.iter().map(|f| f.1.len() as u64).collect();
        store
            .index
            .lock()
            .unwrap()
            .torrents
            .insert(hx.clone(), keep_entry(&lens));
        drop(h);
        let reload = || async {
            let h = test_add(&session, &out, &info).await;
            h.wait_until_initialized().await.map(|()| h.info_hash())
        };
        let other_volume: First = |_, dst| {
            std::fs::create_dir_all(dst.parent().unwrap())?;
            Ok(false)
        };
        let (taken, to_copy) = keep_batch(&session, &store, &hx, &[0, 1], other_volume)
            .await
            .unwrap()
            .expect("taken out");
        assert_eq!(to_copy.len(), 2);
        taken.load_by(&d, reload()).await.unwrap();
        assert_eq!(resume_data(&session, id), Some(vec![0xfc]));
        start_copies(&store, &hx, to_copy);
        let h = session.get(TorrentIdOrHash::Hash(id)).unwrap();
        let mut read = Vec::new();
        h.clone()
            .stream(0)
            .await
            .unwrap()
            .read_to_end(&mut read)
            .await
            .unwrap();
        assert_eq!(read, files[0].1, "served from the cache copy");
        drop(h);
        until(|| all_ended(&store)).await;
        // a second batch meanwhile moves nothing
        assert!(keep_batch(&session, &store, &hx, &[0, 1], other_volume)
            .await
            .unwrap()
            .is_none());
        let act = store.activity(id, 0);
        act.readers.fetch_add(1, Ordering::SeqCst);
        assert!(settle_all(&session, &store).await.is_empty());
        assert!(store.copying(&hx, Some(0)) && store.copying(&hx, Some(1)));
        act.readers.fetch_sub(1, Ordering::SeqCst);
        let parked = take_out(&session, &store, id, Resume::Keep).await;
        assert!(settle_all(&session, &store).await.is_empty(), "not loaded");
        parked.load_by(&d, reload()).await.unwrap();
        let mut placed = settle_all(&session, &store).await;
        assert_eq!(placed.len(), 1);
        let taken = placed.pop().unwrap();
        for (i, (name, bytes)) in files.iter().enumerate() {
            assert_eq!(
                &std::fs::read(store.dirs.keep.join("t").join(name)).unwrap(),
                bytes
            );
            assert!(
                store.entry(&hx).unwrap().files[i].kept.is_some(),
                "{name} kept"
            );
            assert!(!retried(&store, &format!("{hx}/{i}")), "{name} not dropped");
        }
        assert!(store.copies.lock().unwrap().is_empty());
        assert!(store.index.lock().unwrap().parts.is_empty());
        assert_eq!(
            taken.resume.as_deref(),
            Some(&[0x00][..]),
            "cleared once, both"
        );
        taken.discard();
        session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A torrent whose data is synced after its pause (Linux in CI only): its finished files are not
    /// moved, nor its ended copies placed, until that save ended; then they are.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_torrent_being_synced_is_not_moved_until_its_save_ended() {
        let d = copy_dir("mote-keepsync");
        let made = d.join("data");
        std::fs::create_dir_all(&made).unwrap();
        let files = keep_files();
        let info = test_torrent(&made, &files);
        let out = d.join(hex(parse_info(&info).unwrap().hash));
        std::fs::rename(&made, &out).unwrap();
        let session = test_session(&d, None).await;
        let store = test_store(&d);
        let h = test_add(&session, &out, &info).await;
        h.wait_until_initialized().await.unwrap();
        let (id, hx) = (h.info_hash(), hex(h.info_hash()));
        std::fs::create_dir_all(store.info_path(&hx).parent().unwrap()).unwrap();
        std::fs::write(store.info_path(&hx), &info).unwrap();
        let lens: Vec<u64> = files.iter().map(|f| f.1.len() as u64).collect();
        let e = keep_entry(&lens);
        store.index.lock().unwrap().torrents.insert(hx.clone(), e);
        std::fs::write(resume_path(&d, &hx), [0x00]).unwrap();
        // held at its first file until the test lets go
        let (go, wait) = std::sync::mpsc::channel::<()>();
        let wait = Arc::new(Mutex::new(wait));
        save_later(&session, &store, &h, move |_, _| {
            let _ = wait.lock().unwrap().recv();
            Ok(())
        });
        let batch = || keep_batch(&session, &store, &hx, &[0, 1], keep_first_on_disk);
        assert!(batch().await.unwrap().is_none(), "left for later");
        assert!(session.get(TorrentIdOrHash::Hash(id)).is_some());
        // a copy that ended meanwhile waits as well
        let c = to_copy(&d, 0, "x", &body(LEN, 0));
        start_copy(&store, &hx, c, |_| {}).unwrap();
        until(|| all_ended(&store)).await;
        assert!(settle_all(&session, &store).await.is_empty());
        assert!(store.copying(&hx, Some(0)), "not looked at");
        drop(store.take_copies(|_| true));
        drop(go);
        until(|| !store.saves.busy(id)).await;
        let (taken, to_copy) = batch().await.unwrap().expect("moved now");
        assert!(to_copy.is_empty());
        for (i, (name, bytes)) in files.iter().enumerate() {
            let kept = store.dirs.keep.join("t").join(name);
            assert_eq!(&std::fs::read(kept).unwrap(), bytes);
            assert!(store.entry(&hx).unwrap().files[i].kept.is_some());
        }
        taken.discard();
        session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A kept file is gone and the index on disk does not say so yet when another torrent's file
    /// lands (Linux in CI only): never under that name, so after a crash the old entry finds
    /// nothing there, neither to play nor to delete. Once the index is saved the name is free.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_file_never_lands_under_a_name_the_index_on_disk_has_for_another() {
        let d = copy_dir("mote-keptname");
        let made = d.join("data");
        std::fs::create_dir_all(&made).unwrap();
        let files = keep_files();
        let info = test_torrent(&made, &files);
        let out = d.join(hex(parse_info(&info).unwrap().hash));
        std::fs::rename(&made, &out).unwrap();
        let session = test_session(&d, None).await;
        let store = test_store(&d);
        let h = test_add(&session, &out, &info).await;
        h.wait_until_initialized().await.unwrap();
        let (id, hx) = (h.info_hash(), hex(h.info_hash()));
        drop(h);
        std::fs::create_dir_all(store.info_path(&hx).parent().unwrap()).unwrap();
        std::fs::write(store.info_path(&hx), &info).unwrap();
        let lens: Vec<u64> = files.iter().map(|f| f.1.len() as u64).collect();
        // the other torrent kept files of these names and, so that only the name tells, lengths
        let mut other = keep_entry(&lens);
        for (f, (name, _)) in other.files.iter_mut().zip(&files) {
            f.kept = Some(Path::new("t").join(name));
        }
        {
            let mut index = store.index.lock().unwrap();
            index.torrents.insert(hx.clone(), keep_entry(&lens));
            index.torrents.insert(H.into(), other);
        }
        store.mark_dirty();
        store.saved().await;
        // both deleted; no save that says so, nor one that says what lands, reaches the disk
        *store.file.hook.lock().unwrap() = Some(Arc::new(|| Err(std::io::Error::other("full"))));
        for f in &mut store
            .index
            .lock()
            .unwrap()
            .torrents
            .get_mut(H)
            .unwrap()
            .files
        {
            f.kept = None;
        }
        store.mark_dirty();
        let (taken, _) = keep_batch(&session, &store, &hx, &[0], keep_first_on_disk)
            .await
            .unwrap()
            .expect("moved");
        let kept = store.kept_path_of(&hx, 0).expect("kept, not waited for");
        assert_eq!(std::fs::read(&kept).unwrap(), files[0].1);
        let crashed = test_store(&d);
        assert!(
            crashed.entry(H).unwrap().files[0].kept.is_some(),
            "the old index"
        );
        assert_eq!(crashed.kept_path_of(H, 0), None, "another torrent's file");
        let reload = async {
            let h = test_add(&session, &out, &info).await;
            h.wait_until_initialized().await.map(|()| h.info_hash())
        };
        taken.load_by(&d, reload).await.unwrap();
        *store.file.hook.lock().unwrap() = None;
        store.saved().await;
        let (taken, _) = keep_batch(&session, &store, &hx, &[1], keep_first_on_disk)
            .await
            .unwrap()
            .expect("moved");
        let kept = store.kept_path_of(&hx, 1).unwrap();
        assert_eq!(kept, store.dirs.keep.join("t").join("b"), "free again");
        taken.discard();
        assert!(session.get(TorrentIdOrHash::Hash(id)).is_none());
        session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A file of another length in a kept file's place is not it: neither played nor deleted.
    #[test]
    fn a_kept_file_is_one_of_its_length() {
        let d = copy_dir("mote-keptlen");
        let store = test_store(&d);
        let mut e = keep_entry(&[5]);
        e.files[0].kept = Some("a".into());
        store.index.lock().unwrap().torrents.insert(H.into(), e);
        assert_eq!(store.kept_path_of(H, 0), None);
        for (bytes, is) in [(&b"12345"[..], true), (b"1234", false), (b"123456", false)] {
            std::fs::write(d.join("keep").join("a"), bytes).unwrap();
            assert_eq!(store.kept_path_of(H, 0).is_some(), is, "{}", bytes.len());
        }
        let _ = std::fs::remove_dir_all(&d);
    }
}
