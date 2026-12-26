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
}

/// One torrent's task.
#[derive(Default)]
struct Save {
    /// Paused again since the task's last snapshot was asked for: the handle to save next.
    again: Option<Handle>,
    /// Held while its data is synced, here or at exit: never two syncs for one torrent.
    sync: Arc<Mutex<()>>,
}

impl Default for Saves {
    fn default() -> Self {
        Saves {
            all: Default::default(),
            slots: Arc::new(tokio::sync::Semaphore::new(SAVES_AT_ONCE)),
            closed: AtomicBool::new(false),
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
        self.sync_lock(id).try_lock().is_err()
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
                None => return,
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
        let done = snap.sync(&c, sync, || all.wanted(&s, &of))?;
        Ok(done.map(|d| (snap, d)))
    })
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

    /// A sync the test holds: says which torrent's it is, then waits for one `go` per call.
    struct Held {
        began: tokio::sync::mpsc::UnboundedReceiver<PathBuf>,
        go: mpsc::Sender<()>,
    }

    impl Held {
        /// The next sync to begin.
        async fn next(&mut self) -> PathBuf {
            let began = tokio::time::timeout(Duration::from_secs(20), self.began.recv());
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
            // a test that failed drops its end: the sync goes on
            let _ = wait.lock().unwrap().recv();
            sync_file(dir, rel)
        };
        (Held { began, go }, sync)
    }

    /// Waits for what another task is about to do; the proof is the state itself, never the time.
    async fn until(what: &str, f: impl Fn() -> bool) {
        let end = std::time::Instant::now() + Duration::from_secs(20);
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
            let data: Vec<u8> = (0..16384 * 4).map(|i| (i / 16384) as u8 + n).collect();
            let tmp = self.d.join("make");
            std::fs::create_dir_all(&tmp).unwrap();
            let info = test_torrent(&tmp, &[("a", data)]);
            let out = self.d.join(hex(parse_info(&info).unwrap().hash));
            std::fs::create_dir_all(&out).unwrap();
            std::fs::rename(tmp.join("a"), out.join("a")).unwrap();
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
            tokio::spawn(async move { flush_all(&s, &st, sync_file).await })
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
        let said = flush_all(&bed.session, &bed.store, sync_file).await;
        assert_eq!(said, exit_flush_line(1, 0, 0, None));
        assert_eq!(bed.on_disk(&slow), [0x00]);
        held.go.send(()).unwrap();
        until("written", || bed.on_disk(&slow) == [0xf0]).await;
        bed.end().await;
    }
}
