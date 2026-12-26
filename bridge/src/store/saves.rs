use super::*;

/// How many torrents are saved after a pause at once, in all: a slow disk is not asked for more.
pub(super) const SAVES_AT_ONCE: usize = 2;

/// The saves after a pause (`save_later`) queued or under way: one task per torrent, which holds no
/// `ops` while it syncs. Memory only.
pub(super) struct Saves {
    all: Mutex<HashMap<Id20, Save>>,
    slots: Arc<tokio::sync::Semaphore>,
    /// The exit writes from now on (`flush_all`): nothing here syncs or writes any more.
    closed: AtomicBool,
    /// A save ended (`ops_clear` waits for one).
    ended: tokio::sync::Notify,
    /// Tracker upkeep left a torrent alone for its save (`leave`): woken when one ends.
    owed: AtomicBool,
}

/// How long a request that must take out, load or delete a torrent waits for its save before it goes
/// on under `ops` (`ops_clear`).
pub(super) const SAVE_WAIT: std::time::Duration = std::time::Duration::from_secs(30);

/// A sync that runs this long is said once.
const SLOW_SYNC: std::time::Duration = std::time::Duration::from_secs(60);

/// One torrent's task.
#[derive(Default)]
struct Save {
    /// Paused again since the task's last snapshot was asked for: the handle to save next.
    again: Option<Handle>,
    /// Held while its data is synced, here or at exit: never two syncs for one torrent.
    sync: Arc<Mutex<()>>,
    /// The pieces whose data this task made durable, of this handle (`Snapshot::covered`): not all in
    /// the resume file yet.
    durable: Option<(Handle, Vec<u8>)>,
}

impl Default for Saves {
    fn default() -> Self {
        Saves {
            all: Default::default(),
            slots: Arc::new(tokio::sync::Semaphore::new(SAVES_AT_ONCE)),
            closed: AtomicBool::new(false),
            ended: Default::default(),
            owed: AtomicBool::new(false),
        }
    }
}

impl Saves {
    /// Is a task needed for this pause? Not while one runs for the torrent: it goes round again.
    fn ask(&self, h: &Handle) -> bool {
        let mut all = self.all.lock().unwrap();
        if let Some(s) = all.get_mut(&h.info_hash()) {
            s.again = Some(h.clone());
            return false;
        }
        all.insert(h.info_hash(), Save::default());
        true
    }

    /// The handle paused again meanwhile, else the task ends (one lock for both, so a pause either
    /// finds the task or starts another).
    fn next(&self, id: Id20) -> Option<Handle> {
        let mut all = self.all.lock().unwrap();
        let again = all.get_mut(&id).and_then(|s| s.again.take());
        if again.is_none() {
            all.remove(&id);
        }
        again
    }

    /// A save of this torrent is queued or under way. While a file is synced, Windows holds up
    /// whoever opens it for writing, renames, links or deletes it until the sync ends, so what takes
    /// the torrent out, loads it or deletes its data would hold `ops` for the disk: work that can wait
    /// leaves it for a later pass, a request waits first (`ops_clear`). Certain only under `ops`.
    pub(super) fn busy(&self, id: Id20) -> bool {
        self.all.lock().unwrap().contains_key(&id)
    }

    /// `busy`, for tracker upkeep, which is woken when a save ends if it left one alone.
    pub(super) fn leave(&self, id: Id20) -> bool {
        let all = self.all.lock().unwrap();
        let busy = all.contains_key(&id);
        if busy {
            self.owed.store(true, Ordering::SeqCst);
        }
        busy
    }

    /// Some of `h`'s pieces are durable now.
    fn note(&self, h: &Handle, pieces: Vec<u8>) {
        let mut all = self.all.lock().unwrap();
        let Some(s) = all.get_mut(&h.info_hash()) else {
            return;
        };
        match &mut s.durable {
            Some((of, have)) if Arc::ptr_eq(of, h) && have.len() == pieces.len() => {
                have.iter_mut().zip(pieces).for_each(|(a, b)| *a |= b);
            }
            d => *d = Some((h.clone(), pieces)),
        }
    }

    /// Of the pieces `mem` a paused torrent holds, those whose data is known to be on disk: the ones
    /// its resume file claims (`file`) and the ones its save synced since. A claim without its data
    /// would pass librqbit's sample check, and the file, equal to memory then, would never be saved
    /// again; a piece left out is only fetched again. `None`: nothing is known (no file, nothing
    /// synced), so the next load checks every piece.
    pub(super) fn durable(
        &self,
        h: &Handle,
        file: Option<Vec<u8>>,
        mem: Vec<u8>,
    ) -> Option<Vec<u8>> {
        let file = file.filter(|f| f.len() == mem.len());
        let all = self.all.lock().unwrap();
        let synced = all
            .get(&h.info_hash())
            .and_then(|s| s.durable.as_ref())
            .filter(|(of, d)| Arc::ptr_eq(of, h) && d.len() == mem.len())
            .map(|(_, d)| d);
        if file.is_none() && synced.is_none() {
            return None;
        }
        let at = |b: Option<&Vec<u8>>, i: usize| b.map_or(0, |b| b[i]);
        Some(
            mem.iter()
                .enumerate()
                .map(|(i, m)| m & (at(file.as_ref(), i) | at(synced, i)))
                .collect(),
        )
    }

    /// The exit takes over.
    pub(super) fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
    }

    /// The lock a sync of this torrent holds.
    pub(super) fn sync_lock(&self, id: Id20) -> Arc<Mutex<()>> {
        let all = self.all.lock().unwrap();
        all.get(&id).map(|s| s.sync.clone()).unwrap_or_default()
    }

    /// Is its data being synced now?
    pub(super) fn syncing(&self, id: Id20) -> bool {
        matches!(
            self.sync_lock(id).try_lock(),
            Err(std::sync::TryLockError::WouldBlock)
        )
    }

    /// Is a snapshot of `h` still worth writing: the same handle in the session (not evicted, nor
    /// taken out and loaded again: its pieces may be fewer then), still paused (librqbit writes a
    /// running one's file itself), not paused again since (a newer one is due), no exit under way.
    /// Certain only under `ops`.
    fn wanted(&self, session: &Arc<librqbit::Session>, h: &Handle) -> bool {
        let id = h.info_hash();
        !self.closed.load(Ordering::SeqCst)
            && self
                .all
                .lock()
                .unwrap()
                .get(&id)
                .is_some_and(|s| s.again.is_none())
            && session
                .get(TorrentIdOrHash::Hash(id))
                .is_some_and(|now| Arc::ptr_eq(&now, h))
            && run_of(h) == Run::Paused
    }
}

/// A save's task: whatever ends it, a panic or the runtime's shutdown included, its torrent does not
/// stay `busy`, and those that wait or left it alone are told.
struct Task {
    id: Id20,
    saves: Arc<Saves>,
    upkeep: Arc<tokio::sync::Notify>,
    /// `next` ended it: another task may have begun for the torrent since.
    over: bool,
}

impl Task {
    /// After `next` ended it. Takes the whole guard, so the task owns it until then.
    fn end(mut self) {
        self.over = true;
    }
}

impl Drop for Task {
    fn drop(&mut self) {
        if !self.over {
            let mut all = self.saves.all.lock().unwrap_or_else(|e| e.into_inner());
            all.remove(&self.id);
        }
        self.saves.ended.notify_waiters();
        if self.saves.owed.swap(false, Ordering::SeqCst) {
            self.upkeep.notify_one();
        }
    }
}

/// `f`'s answer, `say` called once if it takes longer than `after`.
async fn saying_slow<T>(
    f: impl std::future::Future<Output = T>,
    after: std::time::Duration,
    say: impl FnOnce(),
) -> T {
    tokio::pin!(f);
    if let Ok(r) = tokio::time::timeout(after, &mut f).await {
        return r;
    }
    say();
    f.await
}

/// `ops` for a request that may take out, load or delete a torrent (`blocked`: one whose save is
/// under way, `Saves::busy`; asked under `ops`, so again after each wait). It waits for the save with
/// `ops` let go, `limit` at most in all, then goes on whatever the disk does.
pub(super) async fn ops_clear(
    store: &Store,
    limit: std::time::Duration,
    blocked: impl Fn() -> bool,
) -> tokio::sync::OwnedMutexGuard<()> {
    let end = tokio::time::Instant::now() + limit;
    loop {
        let g = store.ops.clone().lock_owned().await;
        let ended = store.saves.ended.notified();
        tokio::pin!(ended);
        // counted from here on: a save that ends before the wait begins is not missed
        ended.as_mut().enable();
        if !blocked() || tokio::time::Instant::now() >= end {
            return g;
        }
        drop(g);
        let _ = tokio::time::timeout_at(end, ended).await;
    }
}

/// A torrent just paused: its pieces to its resume file, from a task of its own (`save`), so the
/// caller's `ops` is not held for the disk. One task per torrent: paused again while it runs, it
/// goes round once more with the pieces of then. A failure is logged and changes nothing else (the
/// file is only older), and is not said of a torrent that left or runs again meanwhile.
pub(super) fn save_later(
    session: &Arc<librqbit::Session>,
    store: &Store,
    h: &Handle,
    sync: impl Fn(&Path, &Path) -> std::io::Result<()> + Send + Clone + 'static,
) {
    if !store.saves.ask(h) {
        return;
    }
    let (session, cache) = (session.clone(), store.dirs.cache.clone());
    let (saves, ops) = (store.saves.clone(), store.ops.clone());
    let mut h = h.clone();
    let task = Task {
        id: h.info_hash(),
        saves: saves.clone(),
        upkeep: store.upkeep.clone(),
        over: false,
    };
    tokio::spawn(async move {
        loop {
            let r = save(&session, &cache, &saves, &ops, &h, sync.clone()).await;
            if let Err(os) = r {
                if saves.wanted(&session, &h) {
                    elogln!("{}", flush_failed_line(1, os));
                }
            }
            match saves.next(h.info_hash()) {
                Some(again) => h = again,
                None => {
                    task.end();
                    return;
                }
            }
        }
    });
}

/// One save: a snapshot of the pieces, their data made durable without `ops`, then, under `ops` and
/// only if it is still `wanted`, that snapshot written (`Snapshot::write`). The write itself stays
/// under `ops`: without it a take-out could delete the file and put back one that claims fewer
/// pieces (a keep move) between the look and the write, which would then claim them again. It is
/// one small file into the OS's cache; its own sync comes after `ops` is let go, through the open
/// file (it only makes durable what is there, as librqbit's own does).
async fn save(
    session: &Arc<librqbit::Session>,
    cache: &Path,
    saves: &Arc<Saves>,
    ops: &Arc<tokio::sync::Mutex<()>>,
    h: &Handle,
    sync: impl Fn(&Path, &Path) -> std::io::Result<()> + Send + 'static,
) -> Result<Flush, Option<i32>> {
    let _slot = saves.slots.acquire().await;
    if !saves.wanted(session, h) {
        return Ok(Flush::Skip);
    }
    let Some(snap) = Snapshot::take(session, h) else {
        return Ok(Flush::Skip);
    };
    let one = saves.sync_lock(h.info_hash());
    let (c, s, all, of) = (
        cache.to_path_buf(),
        session.clone(),
        saves.clone(),
        h.clone(),
    );
    let synced = tokio::task::spawn_blocking(move || {
        let _one = one.lock().unwrap_or_else(|e| e.into_inner());
        let files = std::cell::RefCell::new(HashSet::new());
        // each file as it is synced: a take-out meanwhile keeps its pieces (`Saves::durable`)
        let noting = |dir: &Path, rel: &Path| {
            sync(dir, rel)?;
            files.borrow_mut().insert(rel.to_path_buf());
            all.note(&of, snap.covered(&files.borrow()));
            Ok(())
        };
        let done = snap.sync(&c, noting, || all.wanted(&s, &of))?;
        Ok(done.map(|d| (snap, d)))
    });
    let slow = || {
        elogln!(
            "cache: syncing the data of {} after its pause takes over {} s; the disk is slow",
            hex(h.info_hash()),
            SLOW_SYNC.as_secs()
        )
    };
    let synced = saying_slow(synced, SLOW_SYNC, slow)
        .await
        .map_err(|_| None)?
        .map_err(|e: std::io::Error| e.raw_os_error())?;
    let Some((snap, synced)) = synced else {
        return Ok(Flush::Skip);
    };
    let guard = ops.clone().lock_owned().await;
    if !saves.wanted(session, h) {
        return Ok(Flush::Skip);
    }
    let c = cache.to_path_buf();
    tokio::task::spawn_blocking(move || {
        let (how, file) = snap.write(&c, &synced)?;
        drop(guard);
        file.map_or(Ok(()), |f| f.sync_all())?;
        Ok(how)
    })
    .await
    .map_err(|_| None)?
    .map_err(|e: std::io::Error| e.raw_os_error())
}

/// Against real librqbit sessions (Linux in CI only, as the others), the sync held by the test.
#[cfg(not(windows))]
#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::test_support::*;
    use std::sync::mpsc;
    use std::time::Duration;

    /// For what must happen: only a failure takes this long.
    const LONG: Duration = Duration::from_secs(120);

    fn no_sync(_: &Path, _: &Path) -> std::io::Result<()> {
        Ok(())
    }

    /// A sync the test holds: says which torrent's it is, then waits for one `go` per call.
    struct Held {
        began: tokio::sync::mpsc::UnboundedReceiver<PathBuf>,
        go: mpsc::Sender<()>,
    }

    impl Held {
        /// The next sync to begin.
        async fn next(&mut self) -> PathBuf {
            let began = tokio::time::timeout(LONG, self.began.recv());
            began.await.expect("no sync began").unwrap()
        }
    }

    fn held() -> (
        Held,
        impl Fn(&Path, &Path) -> std::io::Result<()> + Send + Clone + 'static,
    ) {
        let (say, began) = tokio::sync::mpsc::unbounded_channel();
        let (go, wait) = mpsc::channel::<()>();
        let wait = Arc::new(Mutex::new(wait));
        let sync = move |dir: &Path, rel: &Path| {
            say.send(dir.to_path_buf()).unwrap();
            // a test that failed drops its end: the sync goes on. No real one: a slow disk must not
            // fail a test (`sync_file` has its own)
            let _ = (rel, wait.lock().unwrap().recv());
            Ok(())
        };
        (Held { began, go }, sync)
    }

    /// Waits for what another task is about to do; the proof is the state itself, never the time.
    async fn until(what: &str, f: impl Fn() -> bool) {
        let end = std::time::Instant::now() + LONG;
        while !f() {
            assert!(std::time::Instant::now() < end, "{what}");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    struct Bed {
        d: PathBuf,
        session: Arc<librqbit::Session>,
        store: Arc<Store>,
    }

    impl Bed {
        async fn new(name: &str) -> Bed {
            let d = std::env::temp_dir().join(format!("mote-saves-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&d);
            std::fs::create_dir_all(&d).unwrap();
            Bed {
                session: test_session(&d, None).await,
                store: Arc::new(test_store(&d)),
                d,
            }
        }

        /// A torrent of 4 pieces, `n` its content, all verified in memory and none in its file.
        async fn add(&self, n: u8) -> Handle {
            self.add_files(n, &[("a", 4)]).await
        }

        /// The same in several files, each of so many pieces.
        async fn add_files(&self, n: u8, files: &[(&str, usize)]) -> Handle {
            let files: Vec<(&str, Vec<u8>)> = files
                .iter()
                .zip(n..)
                .map(|(&(name, len), n)| {
                    let data = (0..16384 * len).map(|i| (i / 16384) as u8 + n);
                    (name, data.collect())
                })
                .collect();
            let tmp = self.d.join("make");
            std::fs::create_dir_all(&tmp).unwrap();
            let info = test_torrent(&tmp, &files);
            let out = self.d.join(hex(parse_info(&info).unwrap().hash));
            std::fs::rename(&tmp, &out).unwrap();
            let h = test_add(&self.session, &out, &info).await;
            h.wait_until_initialized().await.unwrap();
            assert_eq!(resume_data(&self.session, h.info_hash()), Some(vec![0xf0]));
            std::fs::write(self.bitv(&h), [0x00]).unwrap();
            h
        }

        fn bitv(&self, h: &Handle) -> PathBuf {
            resume_path(&self.d, &hex(h.info_hash()))
        }

        fn on_disk(&self, h: &Handle) -> Vec<u8> {
            std::fs::read(self.bitv(h)).unwrap()
        }

        async fn run(&self, h: &Handle) {
            self.session.unpause(h).await.unwrap();
            until("live", || run_of(h) == Run::Live).await;
        }

        async fn saved(&self) {
            until("the saves end", || {
                self.store.saves.all.lock().unwrap().is_empty()
            })
            .await;
        }

        async fn end(self) {
            self.session.stop().await;
            let _ = std::fs::remove_dir_all(&self.d);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_slow_sync_does_not_hold_ops_and_two_run_at_once() {
        let bed = Bed::new("slow").await;
        let hs = [bed.add(1).await, bed.add(20).await, bed.add(40).await];
        let (mut held, sync) = held();
        for h in &hs {
            save_later(&bed.session, &bed.store, h, sync.clone());
        }
        let first = held.next().await;
        assert!(bed.store.ops.try_lock().is_ok(), "nothing holds ops");
        let second = held.next().await;
        assert_ne!(first, second, "two torrents");
        assert_eq!(bed.store.saves.slots.available_permits(), 0);
        assert!(held.began.try_recv().is_err(), "the third waits its turn");
        for h in &hs {
            assert_eq!(bed.on_disk(h), [0x00], "nothing before the data");
        }
        // the write waits for `ops`, and is the only thing that does
        let ops = bed.store.ops.lock().await;
        held.go.send(()).unwrap();
        held.go.send(()).unwrap();
        until("both syncs end", || {
            hs.iter().all(|h| !bed.store.saves.syncing(h.info_hash()))
        })
        .await;
        for h in &hs {
            assert_eq!(bed.on_disk(h), [0x00], "not without ops");
        }
        drop(ops);
        held.go.send(()).unwrap();
        bed.saved().await;
        for h in &hs {
            assert_eq!(bed.on_disk(h), [0xf0]);
        }
        bed.end().await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_torrent_resumed_or_gone_during_its_sync_is_not_written() {
        let bed = Bed::new("resumed").await;
        let h = bed.add(1).await;
        let (mut held, sync) = held();
        save_later(&bed.session, &bed.store, &h, sync.clone());
        held.next().await;
        bed.run(&h).await;
        held.go.send(()).unwrap();
        bed.saved().await;
        assert_eq!(bed.on_disk(&h), [0x00], "librqbit writes a running one's");

        // evicted during the sync: its files go at once and none comes back
        let gone = bed.add(20).await;
        save_later(&bed.session, &bed.store, &gone, sync);
        held.next().await;
        let id = TorrentIdOrHash::Hash(gone.info_hash());
        bed.session.delete(id, true).await.unwrap();
        assert!(!bed.bitv(&gone).exists());
        held.go.send(()).unwrap();
        bed.saved().await;
        assert!(!bed.bitv(&gone).exists(), "not made again");
        bed.end().await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_second_pause_during_a_sync_is_saved_after_it() {
        let bed = Bed::new("again").await;
        let h = bed.add(1).await;
        let (mut held, sync) = held();
        save_later(&bed.session, &bed.store, &h, sync.clone());
        held.next().await;
        bed.run(&h).await;
        bed.session.pause(&h).await.unwrap();
        save_later(&bed.session, &bed.store, &h, sync.clone());
        assert!(held.began.try_recv().is_err(), "never two for one torrent");
        held.go.send(()).unwrap();
        // the first snapshot is not written: a sync of a newer one begins
        held.next().await;
        assert_eq!(bed.on_disk(&h), [0x00]);
        held.go.send(()).unwrap();
        bed.saved().await;
        assert_eq!(bed.on_disk(&h), [0xf0]);

        // taken out during a sync, a piece fewer kept (as a keep move clears them), loaded again
        std::fs::write(bed.bitv(&h), [0x00]).unwrap();
        save_later(&bed.session, &bed.store, &h, sync.clone());
        let out = held.next().await;
        let info = h.with_metadata(|m| m.info_bytes.to_vec()).unwrap();
        let mut taken = take_out(&bed.session, &bed.store, h.info_hash(), Resume::Keep).await;
        taken.resume = Some(vec![0x70]);
        taken.park(&bed.d, &Default::default()).await;
        let h2 = test_add(&bed.session, &out, &info).await;
        h2.wait_until_initialized().await.unwrap();
        held.go.send(()).unwrap();
        bed.saved().await;
        assert_eq!(bed.on_disk(&h2), [0x70], "the old handle's piece not back");
        bed.end().await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_exit_during_a_sync_saves_every_torrent() {
        let bed = Bed::new("exit").await;
        let slow = bed.add(1).await;
        let mut others = Vec::new();
        for n in [20, 40, 60, 80] {
            others.push(bed.add(n).await);
        }
        let (mut held, sync) = held();
        save_later(&bed.session, &bed.store, &slow, sync);
        held.next().await;
        let exit = |s: &Arc<librqbit::Session>, st: &Arc<Store>| {
            let (s, st) = (s.clone(), st.clone());
            tokio::spawn(async move { flush_all(&s, &st, no_sync, LONG).await })
        };
        let running = exit(&bed.session, &bed.store);
        until("the others, wherever the slow one is in line", || {
            others.iter().all(|h| bed.on_disk(h) == [0xf0])
        })
        .await;
        assert_eq!(bed.on_disk(&slow), [0x00], "its data first");
        held.go.send(()).unwrap();
        assert_eq!(running.await.unwrap(), None, "nothing left");
        assert_eq!(bed.on_disk(&slow), [0xf0]);
        bed.saved().await;
        bed.end().await;
    }

    /// The exit gives up waiting after its limit and says so; the write still lands when the sync
    /// ends before the process does (the runtime's shutdown waits for blocking tasks).
    #[tokio::test(flavor = "multi_thread")]
    async fn an_exit_that_gave_up_on_a_sync_still_writes_after_it() {
        let bed = Bed::new("exitslow").await;
        let slow = bed.add(1).await;
        let (mut held, sync) = held();
        save_later(&bed.session, &bed.store, &slow, sync);
        held.next().await;
        let limit = Duration::from_millis(200);
        let said = flush_all(&bed.session, &bed.store, no_sync, limit).await;
        assert_eq!(said, exit_flush_line(1, 0, 0, None));
        assert_eq!(bed.on_disk(&slow), [0x00]);
        held.go.send(()).unwrap();
        until("written", || bed.on_disk(&slow) == [0xf0]).await;
        bed.end().await;
    }

    /// Taken out while its data is synced, only the pieces known to be on disk go back to its resume
    /// file: what the file held and what was synced by then. Before, all of memory did; the save then
    /// stopped (another handle), and as the file equalled memory nothing was ever synced again.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_take_out_during_a_sync_claims_only_what_is_on_disk() {
        let bed = Bed::new("claims").await;
        // pieces: a 0-1, b 2, c 3
        let h = bed.add_files(1, &[("a", 2), ("b", 1), ("c", 1)]).await;
        let id = h.info_hash();
        let info = h.with_metadata(|m| m.info_bytes.to_vec()).unwrap();
        std::fs::write(bed.bitv(&h), [0x10]).unwrap(); // the older file: c's piece
        let (mut held, sync) = held();
        save_later(&bed.session, &bed.store, &h, sync.clone());
        let out = held.next().await;
        held.go.send(()).unwrap();
        held.next().await; // a is synced, b's sync is under way
        let taken = take_out(&bed.session, &bed.store, id, Resume::Keep).await;
        assert_eq!(taken.resume, Some(vec![0xd0]), "not b's piece");
        let load = async {
            let h = test_add(&bed.session, &out, &info).await;
            h.wait_until_initialized().await.map(|()| h)
        };
        let h2 = taken.load_by(&bed.d, load).await.unwrap();
        assert_eq!(
            resume_data(&bed.session, id),
            Some(vec![0xd0]),
            "fetched again"
        );
        // another take-out before that sync ends: the old handle's task vouches for nothing more
        // (a piece the new one fetched again is not the data that was synced)
        let known = |h: &Handle| bed.store.saves.durable(h, Some(vec![0x00]), vec![0xf0]);
        assert_eq!(known(&h), Some(vec![0xc0]));
        assert_eq!(known(&h2), Some(vec![0x00]));
        let taken = take_out(&bed.session, &bed.store, id, Resume::Keep).await;
        assert_eq!(taken.resume, Some(vec![0xd0]));
        drop(h2);
        taken.park(&bed.d, &Default::default()).await;
        held.go.send(()).unwrap();
        bed.saved().await;
        assert_eq!(
            std::fs::read(bed.bitv(&h)).unwrap(),
            [0xd0],
            "the old task writes nothing"
        );

        // a save that failed leaves its pieces unsaid too; one that ended, none
        let h = bed.add(40).await;
        let id = h.info_hash();
        save_later(&bed.session, &bed.store, &h, |_, _| {
            Err(std::io::Error::other("disk"))
        });
        bed.saved().await;
        assert_eq!(bed.on_disk(&h), [0x00]);
        assert_eq!(
            bed.store.saves.durable(&h, Some(vec![0x00]), vec![0xf0]),
            Some(vec![0x00])
        );
        assert_eq!(
            bed.store.saves.durable(&h, None, vec![0xf0]),
            None,
            "a full check"
        );
        save_later(&bed.session, &bed.store, &h, no_sync);
        bed.saved().await;
        let taken = take_out(&bed.session, &bed.store, id, Resume::Keep).await;
        assert_eq!(taken.resume, Some(vec![0xf0]));
        taken.discard();
        bed.end().await;
    }

    /// `ops_clear`: a request whose torrent is being synced waits without `ops`, so another's goes
    /// through; it goes on once the save ended, or at its limit; one that is not blocked never waits.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_play_waits_for_its_save_without_ops() {
        let bed = Bed::new("clear").await;
        let h = bed.add(1).await;
        let id = h.info_hash();
        let (mut held, sync) = held();
        save_later(&bed.session, &bed.store, &h, sync);
        held.next().await;
        let (say, mut asked) = tokio::sync::mpsc::unbounded_channel();
        let store = bed.store.clone();
        let play = tokio::spawn(async move {
            let blocked = || {
                let _ = say.send(());
                store.saves.busy(id)
            };
            let _g = ops_clear(&store, LONG, blocked).await;
            assert!(!store.saves.busy(id), "looked again under ops");
        });
        asked.recv().await.unwrap();
        // another torrent's play, whose own answer is no: at once, though the disk still syncs
        let other = tokio::time::timeout(LONG, ops_clear(&bed.store, LONG, || false)).await;
        assert!(bed.store.saves.busy(id) && !play.is_finished());
        drop(other.expect("ops was held"));
        // the limit: it goes on, with `ops`, while the save still runs
        let limit = Duration::from_millis(50);
        let g = ops_clear(&bed.store, limit, || bed.store.saves.busy(id)).await;
        assert!(bed.store.saves.busy(id) && bed.store.ops.try_lock().is_err());
        drop(g);
        held.go.send(()).unwrap();
        tokio::time::timeout(LONG, play).await.unwrap().unwrap();
        bed.end().await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn upkeep_leaves_a_syncing_torrent_and_is_woken_after_it() {
        let bed = Bed::new("upkeep").await;
        let h = bed.add(1).await;
        let id = h.info_hash();
        assert!(!bed.store.saves.leave(id), "nothing under way");
        let (mut held, sync) = held();
        save_later(&bed.session, &bed.store, &h, sync);
        held.next().await;
        assert!(bed.store.saves.leave(id));
        held.go.send(()).unwrap();
        let woken = tokio::time::timeout(LONG, bed.store.upkeep.notified()).await;
        woken.expect("not woken");
        assert!(!bed.store.saves.leave(id), "its turn");
        // a save it left nothing for wakes nothing
        std::fs::write(bed.bitv(&h), [0x00]).unwrap();
        save_later(&bed.session, &bed.store, &h, no_sync);
        bed.saved().await;
        until("the task ends", || {
            Arc::strong_count(&bed.store.upkeep) == 1
        })
        .await;
        let none = tokio::time::timeout(Duration::ZERO, bed.store.upkeep.notified()).await;
        assert!(none.is_err());
        bed.end().await;
    }

    /// One task a torrent, by `ask`'s own answers; and one that ends any other way than by `next`
    /// leaves no torrent busy, nor takes away the entry of a task begun since.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_torrent_has_one_task_and_none_after_a_panic() {
        let bed = Bed::new("one").await;
        let h = bed.add(1).await;
        let id = h.info_hash();
        let saves = &bed.store.saves;
        let task = |over| Task {
            id,
            saves: saves.clone(),
            upkeep: bed.store.upkeep.clone(),
            over,
        };
        assert!(saves.ask(&h), "the first");
        assert!(
            !saves.ask(&h) && !saves.ask(&h),
            "it goes round again instead"
        );
        assert!(saves.next(id).is_some(), "once for both");
        assert!(saves.next(id).is_none() && !saves.busy(id));
        assert!(saves.ask(&h), "a task again");
        drop(task(true));
        assert!(saves.busy(id), "another task's entry stays");
        let t = task(false);
        let died = tokio::spawn(async move {
            let _t = t;
            panic!("a save's task dies (expected in this test)");
        });
        assert!(died.await.unwrap_err().is_panic());
        assert!(!saves.busy(id));
        // a sync that panics is a failed save
        save_later(&bed.session, &bed.store, &h, |_, _| {
            panic!("a sync dies (expected in this test)")
        });
        bed.saved().await;
        assert_eq!(bed.on_disk(&h), [0x00]);
        assert!(!saves.syncing(id));
        bed.end().await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_long_sync_is_said_once() {
        let said = std::cell::Cell::new(0);
        let of = |secs| tokio::time::sleep(Duration::from_secs(secs));
        saying_slow(of(59), SLOW_SYNC, || said.set(said.get() + 1)).await;
        assert_eq!(said.get(), 0);
        saying_slow(of(600), SLOW_SYNC, || said.set(said.get() + 1)).await;
        assert_eq!(said.get(), 1);
    }
}
