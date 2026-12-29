use super::*;

/// How long an answer waits for the index to be on disk (`Store::saved`).
const ANSWER_WAIT: std::time::Duration = std::time::Duration::from_secs(30);

/// Names in the keep directory (`folded`), each with the files said to be kept there: a torrent and
/// its file's number.
pub(super) type Names = HashMap<String, HashSet<(String, usize)>>;

/// The names `index` gives its kept files, added to `to`.
fn add_names(to: &mut Names, index: &Index) {
    for (hx, t) in &index.torrents {
        for (i, f) in t.files.iter().enumerate() {
            if let Some(rel) = &f.kept {
                to.entry(folded(rel)).or_default().insert((hx.clone(), i));
            }
        }
    }
}

/// index.json and its one writer. The snapshot is taken and written with `writing` held, so a write
/// always has the newest state and never lands on a newer one, and saves asked for while one runs
/// become the next one. A write is an fsync, many seconds on a busy disk: it runs on a blocking
/// thread, holds `index` only to copy it, and nothing waits for it under `ops`. Those who wait do so
/// for `tried`, not on a thread each: at most two threads are held, by the write under way and the
/// one that waits to begin.
pub struct IndexFile {
    path: PathBuf,
    /// `Store::index`.
    index: Arc<Mutex<Index>>,
    /// Counts the changes: each one after it was made (`Store::mark_dirty`).
    marked: AtomicU64,
    /// `marked` as the newest snapshot on disk had it; behind it: dirty, or that write failed.
    saved: AtomicU64,
    /// The kept files' names as index.json has them, and, from the start of a write until one
    /// succeeds, also as that write would (`Store::kept_names`).
    names: Mutex<Names>,
    /// The writes that ended, failed ones too: how many, and what the last one had of `marked`.
    tried: tokio::sync::watch::Sender<(u64, u64)>,
    writing: Mutex<()>,
    /// A write asked for (`ask`) waits to begin: it will write whatever changed until then.
    soon: AtomicBool,
    /// The process hands over to its next one: a write still under way is left unplaced. Held while
    /// one is placed, so `stop` comes before that or after it.
    stopped: Mutex<bool>,
    /// Run before each sync of the file (a test holds or fails a save there).
    #[cfg(test)]
    pub(super) hook: Mutex<Option<Hook>>,
}

#[cfg(test)]
pub(super) type Hook = Arc<dyn Fn() -> std::io::Result<()> + Send + Sync>;

impl IndexFile {
    /// `index`: as just read from `path`.
    pub(super) fn new(path: PathBuf, index: Arc<Mutex<Index>>) -> IndexFile {
        let mut names = Names::new();
        add_names(&mut names, &index.lock().unwrap());
        IndexFile {
            path,
            names: Mutex::new(names),
            index,
            marked: AtomicU64::new(0),
            saved: AtomicU64::new(0),
            tried: Default::default(),
            writing: Mutex::new(()),
            soon: AtomicBool::new(false),
            stopped: Mutex::new(false),
            #[cfg(test)]
            hook: Mutex::new(None),
        }
    }

    /// The index on disk with every change marked so far, by this write or by the one it waited
    /// for. Blocks: only on a blocking thread. A failure leaves it to be tried again.
    pub(super) fn write(&self) -> std::io::Result<()> {
        let _one = self.writing.lock().unwrap_or_else(|e| e.into_inner());
        self.soon.store(false, Ordering::SeqCst);
        let marked = self.marked();
        let r = if marked == self.saved.load(Ordering::SeqCst) {
            Ok(())
        } else {
            // both under `index`, so no name it has is dropped there before it is known here
            let snapshot = {
                let index = self.index.lock().unwrap();
                add_names(&mut self.names.lock().unwrap(), &index);
                index.clone()
            };
            save_index(&self.path, &snapshot, |f| self.sync(f), || self.may_place()).inspect(|()| {
                let mut names = Names::new();
                add_names(&mut names, &snapshot);
                *self.names.lock().unwrap() = names;
                self.saved.store(marked, Ordering::SeqCst)
            })
        };
        self.tried.send_modify(|t| *t = (t.0 + 1, marked));
        r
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

    /// How many changes so far: a section that left it as it was changed nothing.
    pub(super) fn marked(&self) -> u64 {
        self.marked.load(Ordering::SeqCst)
    }

    /// The index written soon, and nobody waits: at most one such write waits for the one under way.
    fn ask(self: &Arc<Self>) {
        if self.marked() == self.saved.load(Ordering::SeqCst)
            || self.soon.swap(true, Ordering::SeqCst)
        {
            return;
        }
        let file = self.clone();
        match tokio::runtime::Handle::try_current() {
            Ok(rt) => drop(rt.spawn_blocking(move || file.write_or_say())),
            // no runtime (a plain test)
            Err(_) => file.write_or_say(),
        }
    }

    /// Asks for a save and waits until one that has every change marked so far ended: whether they
    /// are on disk. As long as the disk takes; the write goes on also when the caller is dropped.
    pub(super) async fn on_disk(self: &Arc<Self>) -> bool {
        let want = self.marked();
        let there = || self.saved.load(Ordering::SeqCst) >= want;
        let mut tried = self.tried.subscribe();
        let before = tried.borrow().0;
        self.ask();
        let _ = tried
            .wait_for(|&(n, had)| there() || (n > before && had >= want))
            .await;
        there()
    }

    /// The place to rename into, unless the process hands over; `stop` waits while it is held.
    fn may_place(&self) -> Option<std::sync::MutexGuard<'_, bool>> {
        let stopped = self.stopped.lock().unwrap_or_else(|e| e.into_inner());
        (!*stopped).then_some(stopped)
    }

    /// Before another process may use the files: a write the runtime's shutdown did not wait for
    /// must not put its older index over that one's.
    pub fn stop(&self) {
        *self.stopped.lock().unwrap_or_else(|e| e.into_inner()) = true;
    }
}

impl Store {
    pub fn mark_dirty(&self) {
        self.file.marked.fetch_add(1, Ordering::SeqCst);
    }

    /// The names in the keep directory a file is said to be kept under, by the index now or by the
    /// one a crash would leave on disk, whether or not anything is there. No wait for a save.
    pub(super) fn kept_names(&self) -> Names {
        let index = self.index.lock().unwrap();
        let mut names = self.file.names.lock().unwrap().clone();
        add_names(&mut names, &index);
        names
    }

    /// The index on disk before the caller answers (every change marked so far), `ANSWER_WAIT` at
    /// most. Never under `ops`. A save that fails is said, and tried again by the tick.
    pub async fn saved(&self) {
        self.saved_within(ANSWER_WAIT).await
    }

    async fn saved_within(&self, limit: std::time::Duration) {
        if tokio::time::timeout(limit, self.file.on_disk())
            .await
            .is_err()
        {
            elogln!(
                "cache: the index is not on disk after {} s; going on, it is saved once the disk answers",
                limit.as_secs()
            );
        }
    }

    /// The index written soon, and nobody waits.
    pub fn save_soon(&self) {
        self.file.ask();
    }
}

/// At exit, after everything else: the write `pause_all` began, or one more for what changed since,
/// waited for no longer than the exit's other writes. One given up on goes on until the runtime's
/// shutdown ends.
pub async fn save_at_exit(store: &Store) {
    save_at_exit_within(store, EXIT_FLUSH_WAIT).await
}

async fn save_at_exit_within(store: &Store, limit: std::time::Duration) {
    if tokio::time::timeout(limit, store.saved()).await.is_err() {
        elogln!(
            "cache: the index was not saved at exit within {} s",
            limit.as_secs()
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

    /// A name in the keep directory is known from the moment an index has it, in memory or on disk,
    /// until neither has: over a save under way, over one that failed, and from the start.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_kept_name_is_known_until_no_index_has_it() {
        let mut bed = Bed::new("names");
        let known = |s: &Store| {
            let mut v: Vec<String> = s.kept_names().into_keys().collect();
            v.sort();
            v
        };
        let keep = |s: &Store, name: Option<&str>| {
            let mut e = entry(vec![file(Mode::Keep, false, false)]);
            e.files[0].kept = name.map(PathBuf::from);
            s.index.lock().unwrap().torrents.insert(H.into(), e);
            s.mark_dirty();
        };
        assert!(known(&bed.store).is_empty());
        keep(&bed.store, Some("X.mkv"));
        assert_eq!(known(&bed.store), ["x.mkv"], "in memory");
        bed.go.send(Ok(())).unwrap();
        bed.store.saved().await;
        bed.began().await;
        assert_eq!(known(&test_store(&bed.d)), ["x.mkv"], "read at a start");
        keep(&bed.store, None);
        assert_eq!(known(&bed.store), ["x.mkv"], "on disk still");
        bed.store.save_soon();
        bed.began().await;
        assert_eq!(known(&bed.store), ["x.mkv"], "its save under way");
        keep(&bed.store, Some("y.mkv"));
        bed.go.send(Err(std::io::Error::other("full"))).unwrap();
        let mut tried = bed.store.file.tried.subscribe();
        let _ = tried.wait_for(|t| t.0 == 2).await;
        assert_eq!(known(&bed.store), ["x.mkv", "y.mkv"], "its save failed");
        bed.go.send(Ok(())).unwrap();
        bed.store.saved().await;
        assert_eq!(known(&bed.store), ["y.mkv"], "on disk no more");
        bed.end();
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
            under(&s.ops, section, |_| async move { b.saved().await }).await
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

    #[test]
    fn the_exit_waits_for_a_save_as_long_as_for_its_other_writes() {
        let code = include_str!("index_file.rs").split("mod tests {").next();
        assert!(code
            .unwrap()
            .contains("save_at_exit_within(store, EXIT_FLUSH_WAIT).await"));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_exit_during_a_save_writes_the_newest() {
        let mut bed = Bed::new("exit");
        bed.change(1);
        bed.store.save_soon();
        bed.began().await;
        bed.change(2);
        let s = bed.store.clone();
        // two real syncs have to end: not within the exit's own limit but the longer one of an answer
        let exit = tokio::spawn(async move { save_at_exit_within(&s, ANSWER_WAIT).await });
        bed.go.send(Ok(())).unwrap();
        bed.go.send(Ok(())).unwrap();
        exit.await.unwrap();
        assert_eq!(bed.on_disk(), Some(2));
        bed.began().await;

        // a disk slower than the exit waits: given up on, and still written while there is time
        bed.change(3);
        save_at_exit_within(&bed.store, Duration::from_millis(100)).await;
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

    /// A save the disk never ends: those who wait for it hold no threads (the runtime has 3 for
    /// blocking work here), and are let go at their limit.
    #[test]
    fn a_stuck_save_holds_no_threads_and_answers_at_the_limit() {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .max_blocking_threads(3)
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let mut bed = Bed::new("stuck");
            bed.change(1);
            bed.store.save_soon();
            bed.began().await;
            bed.change(2);
            let waits: Vec<_> = (0..20)
                .map(|_| {
                    let s = bed.store.clone();
                    tokio::spawn(async move { s.saved_within(Duration::from_millis(100)).await })
                })
                .collect();
            for w in waits {
                w.await.unwrap();
            }
            let free = tokio::task::spawn_blocking(|| ());
            let free = tokio::time::timeout(Duration::from_secs(60), free).await;
            free.expect("every blocking thread waits").unwrap();
            assert_eq!(bed.on_disk(), None, "answered without it");
            bed.go.send(Ok(())).unwrap();
            bed.go.send(Ok(())).unwrap();
            assert!(bed.store.file.on_disk().await);
            assert_eq!(bed.on_disk(), Some(2), "and saved in the end");
            bed.end();
        });
    }

    /// The hand-over comes before a write is placed or after it, never between its look and its
    /// rename.
    #[test]
    fn a_stop_never_comes_between_the_look_and_the_rename() {
        let bed = Bed::new("place");
        let place = bed.store.file.may_place().expect("not stopped");
        assert!(bed.store.file.stopped.try_lock().is_err(), "a stop waits");
        drop(place);
        bed.store.file.stop();
        assert!(bed.store.file.may_place().is_none());
        bed.end();
    }

    /// A request waits for the index only when it changed it: not when it failed, nor when it
    /// changed nothing, whatever the disk does with an earlier save.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_request_that_changed_nothing_is_answered_while_a_save_is_stuck() {
        const LONG: Duration = Duration::from_secs(20);
        let d = std::env::temp_dir().join(format!("mote-index-app-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("index")).unwrap();
        let app = test_app(&d, u64::MAX).await;
        let e = entry(vec![file(Mode::Stream, false, true)]);
        let torrents = |app: &App| app.store.index.lock().unwrap().torrents.clone();
        app.store.index.lock().unwrap().torrents.insert(H.into(), e);
        let (say, mut began) = tokio::sync::mpsc::unbounded_channel();
        let (go, wait) = mpsc::channel::<()>();
        let wait = Mutex::new(wait);
        *app.store.file.hook.lock().unwrap() = Some(Arc::new(move || {
            let _ = say.send(());
            let _ = wait.lock().unwrap().recv();
            Ok(())
        }));
        app.store.mark_dirty();
        app.store.save_soon();
        began.recv().await.unwrap();
        // no such file: refused; nothing to pause: answered
        let refused = tokio::time::timeout(LONG, delete_kept(&app, H, 7)).await;
        assert!(refused.expect("waited").is_err());
        let same = tokio::time::timeout(LONG, pause_files(&app, H, None)).await;
        assert!(same.expect("waited").is_ok());
        // one that failed part way is not answered as saved: at once too
        let part_way = with_ops_saved(
            &app,
            |_| false,
            |a| async move {
                a.store.mark_dirty();
                Err::<(), Fail>(Fail::NotFound("no".into()))
            },
        );
        let part_way = tokio::time::timeout(LONG, part_way).await;
        assert!(part_way.expect("waited").is_err());
        // a change waits, with `ops` let go
        let mut change = Box::pin(delete_kept(&app, H, 0));
        let early = tokio::time::timeout(Duration::from_millis(200), &mut change).await;
        assert!(early.is_err(), "answered before it was on disk");
        assert!(torrents(&app)[H].files[0].kept.is_none() && app.store.ops.try_lock().is_ok());
        drop(go);
        assert!(tokio::time::timeout(LONG, change).await.unwrap().is_ok());
        let (on_disk, _) = load_index(&d.join("index").join("index.json"), now());
        assert!(on_disk.torrents[H].files[0].kept.is_none());
        app.session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }
}
