use super::*;

/// index.json and its one writer. The snapshot is taken and written with `writing` held, so a write
/// always has the newest state and never lands on a newer one, and saves asked for while one runs
/// become the next one. A write is an fsync, many seconds on a busy disk: it runs on blocking
/// threads, holds `index` only to copy it, and nothing waits for it under `ops` but `land`.
pub struct IndexFile {
    path: PathBuf,
    /// `Store::index`.
    index: Arc<Mutex<Index>>,
    /// Changed since the last write's snapshot (set after the change), or that write failed.
    dirty: AtomicBool,
    writing: Mutex<()>,
    /// A `save_soon` waits to begin: it will write whatever changed until then.
    soon: AtomicBool,
    /// The process hands over to its next one: a write still under way is left unplaced.
    stopped: AtomicBool,
    /// Run before each sync of the file (a test holds or fails a save there).
    #[cfg(test)]
    pub(super) hook: Mutex<Option<Hook>>,
}

#[cfg(test)]
pub(super) type Hook = Arc<dyn Fn() -> std::io::Result<()> + Send + Sync>;

impl IndexFile {
    pub(super) fn new(path: PathBuf, index: Arc<Mutex<Index>>) -> IndexFile {
        IndexFile {
            path,
            index,
            dirty: AtomicBool::new(false),
            writing: Mutex::new(()),
            soon: AtomicBool::new(false),
            stopped: AtomicBool::new(false),
            #[cfg(test)]
            hook: Mutex::new(None),
        }
    }

    /// The index on disk with every change marked so far, by this write or by the one it waited
    /// for. Blocks: only on a blocking thread. A failure leaves it to be tried again.
    pub(super) fn write(&self) -> std::io::Result<()> {
        let _one = self.writing.lock().unwrap_or_else(|e| e.into_inner());
        self.soon.store(false, Ordering::SeqCst);
        if !self.dirty.swap(false, Ordering::SeqCst) {
            return Ok(());
        }
        let snapshot = self.index.lock().unwrap().clone();
        let place = || !self.stopped.load(Ordering::SeqCst);
        save_index(&self.path, &snapshot, |f| self.sync(f), place)
            .inspect_err(|_| self.dirty.store(true, Ordering::SeqCst))
    }

    fn sync(&self, f: &std::fs::File) -> std::io::Result<()> {
        #[cfg(test)]
        {
            let hook = self.hook.lock().unwrap().clone();
            hook.map_or(Ok(()), |h| h())?;
        }
        f.sync_all()
    }

    fn write_or_say(&self) {
        if let Err(e) = self.write() {
            elogln!("cache: could not write the index: {e}");
        }
    }

    /// Before another process may use the files: a write the runtime's shutdown did not wait for
    /// must not put its older index over that one's.
    pub fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
    }
}

impl Store {
    pub fn mark_dirty(&self) {
        self.file.dirty.store(true, Ordering::SeqCst);
    }

    /// The index on disk before the caller goes on (every change marked so far). Never under `ops`
    /// but in `land`. The write goes on to its end also when the caller is dropped. One that fails
    /// is said, and tried again by the tick.
    pub async fn saved(&self) {
        let file = self.file.clone();
        let _ = tokio::task::spawn_blocking(move || file.write_or_say()).await;
    }

    /// The index written soon, and nobody waits: at most one such write waits for the one under way.
    pub fn save_soon(&self) {
        if !self.file.dirty.load(Ordering::SeqCst) || self.file.soon.swap(true, Ordering::SeqCst) {
            return;
        }
        let file = self.file.clone();
        match tokio::runtime::Handle::try_current() {
            Ok(rt) => drop(rt.spawn_blocking(move || file.write_or_say())),
            // no runtime (a plain test)
            Err(_) => file.write_or_say(),
        }
    }
}

/// At exit, after everything else: the write `pause_all` began, or one more for what changed since,
/// waited for no longer than the exit's other writes. One given up on goes on until the runtime's
/// shutdown ends.
pub async fn save_at_exit(store: &Store) {
    if tokio::time::timeout(EXIT_FLUSH_WAIT, store.saved())
        .await
        .is_err()
    {
        elogln!(
            "cache: the index was not saved at exit within {} s",
            EXIT_FLUSH_WAIT.as_secs()
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::test_support::*;
    use std::sync::mpsc;
    use std::time::Duration;

    struct Bed {
        d: PathBuf,
        store: Arc<Store>,
        /// One message per save that reached its sync.
        began: tokio::sync::mpsc::UnboundedReceiver<()>,
        /// What the held save answers.
        go: mpsc::Sender<std::io::Result<()>>,
    }

    impl Bed {
        /// A store whose saves each wait for the test's word.
        fn new(name: &str) -> Bed {
            let d = std::env::temp_dir().join(format!("mote-index-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&d);
            std::fs::create_dir_all(d.join("index")).unwrap();
            let store = Arc::new(test_store(&d));
            let (say, began) = tokio::sync::mpsc::unbounded_channel();
            let (go, wait) = mpsc::channel();
            let wait = Mutex::new(wait);
            *store.file.hook.lock().unwrap() = Some(Arc::new(move || {
                let _ = say.send(());
                // a test that failed drops its end: the save goes on
                wait.lock().unwrap().recv().unwrap_or(Ok(()))
            }));
            Bed {
                d,
                store,
                began,
                go,
            }
        }

        async fn began(&mut self) {
            let b = tokio::time::timeout(Duration::from_secs(20), self.began.recv());
            b.await.expect("no save began").unwrap();
        }

        fn change(&self, at: u64) {
            self.store.index.lock().unwrap().line = Some(crate::health::Line { peak: at, at });
            self.store.mark_dirty();
        }

        fn on_disk(&self) -> Option<u64> {
            let (i, _) = load_index(&self.d.join("index").join("index.json"), now());
            i.line.map(|l| l.at)
        }

        fn end(self) {
            let _ = std::fs::remove_dir_all(&self.d);
        }
    }

    /// A request's section ends and lets `ops` go before its save; its answer waits for the save.
    /// The tick's save is waited for by nobody.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_slow_save_holds_neither_ops_nor_the_index_and_the_answer_waits_for_it() {
        let mut bed = Bed::new("ops");
        let s = bed.store.clone();
        let answer = tokio::spawn(async move {
            let (a, b) = (s.clone(), s.clone());
            let section = async move {
                a.index.lock().unwrap().line = Some(crate::health::Line { peak: 1, at: 1 });
                a.mark_dirty();
            };
            under(&s.ops, section, async move { b.saved().await }).await
        });
        bed.began().await;
        assert!(bed.store.ops.try_lock().is_ok(), "ops is free");
        assert!(bed.store.index.try_lock().is_ok(), "so is the index");
        assert_eq!(
            bed.on_disk(),
            None,
            "the old file, whole, until the new one is"
        );
        assert!(!answer.is_finished(), "not answered before it is saved");
        bed.go.send(Ok(())).unwrap();
        answer.await.unwrap();
        assert_eq!(bed.on_disk(), Some(1));

        bed.change(2);
        {
            let _ops = bed.store.ops.lock().await;
            bed.store.save_soon();
        }
        bed.began().await;
        assert!(bed.store.ops.try_lock().is_ok());
        bed.go.send(Ok(())).unwrap();
        drop(bed.go.clone());
        bed.store.saved().await;
        assert_eq!(bed.on_disk(), Some(2));
        bed.end();
    }

    /// Changes during a save: the saves asked for meanwhile become one, of the newest state, and one
    /// that waits (`saved`) is not answered by the write that began before its change.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_newest_state_wins_and_saves_become_one() {
        let mut bed = Bed::new("newest");
        bed.change(1);
        bed.store.save_soon();
        bed.began().await;
        let mut waiting = Vec::new();
        for at in 2..=9 {
            bed.change(at);
            bed.store.save_soon();
            let s = bed.store.clone();
            waiting.push(tokio::spawn(async move { s.saved().await }));
        }
        bed.go.send(Ok(())).unwrap();
        bed.began().await;
        assert_eq!(bed.on_disk(), Some(1), "the first, whole");
        assert!(
            waiting.iter().all(|w| !w.is_finished()),
            "none in the first"
        );
        bed.go.send(Ok(())).unwrap();
        for w in waiting {
            w.await.unwrap();
        }
        assert_eq!(bed.on_disk(), Some(9));
        assert!(bed.began.try_recv().is_err(), "two writes in all");
        bed.end();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_failed_save_is_tried_again() {
        let mut bed = Bed::new("failed");
        bed.change(1);
        bed.go.send(Ok(())).unwrap();
        bed.store.saved().await;
        bed.began().await;
        bed.change(2);
        bed.go.send(Err(std::io::Error::other("disk"))).unwrap();
        bed.store.saved().await;
        bed.began().await;
        assert_eq!(bed.on_disk(), Some(1), "the old file stays");
        // nothing changed since: the tick's own save writes it
        bed.store.save_soon();
        bed.began().await;
        bed.go.send(Ok(())).unwrap();
        bed.store.saved().await;
        assert_eq!(bed.on_disk(), Some(2));
        assert!(bed.began.try_recv().is_err(), "clean: nothing to write");
        bed.end();
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_exit_during_a_save_writes_the_newest() {
        let mut bed = Bed::new("exit");
        bed.change(1);
        bed.store.save_soon();
        bed.began().await;
        bed.change(2);
        let s = bed.store.clone();
        let exit = tokio::spawn(async move { save_at_exit(&s).await });
        bed.go.send(Ok(())).unwrap();
        bed.go.send(Ok(())).unwrap();
        exit.await.unwrap();
        assert_eq!(bed.on_disk(), Some(2));
        bed.began().await;

        // a disk slower than the exit waits: given up on, and still written while there is time
        bed.change(3);
        save_at_exit(&bed.store).await;
        assert_eq!(bed.on_disk(), Some(2));
        bed.go.send(Ok(())).unwrap();
        bed.store.saved().await;
        assert_eq!(bed.on_disk(), Some(3));
        bed.began().await;

        // the next process may run: a write still under way never replaces the index
        bed.change(4);
        bed.store.save_soon();
        bed.began().await;
        bed.store.file.stop();
        bed.go.send(Ok(())).unwrap();
        drop(bed.go);
        let s = bed.store.clone();
        s.saved().await;
        let (i, _) = load_index(&bed.d.join("index").join("index.json"), now());
        assert_eq!(i.line.map(|l| l.at), Some(3));
        let _ = std::fs::remove_dir_all(&bed.d);
    }
}
