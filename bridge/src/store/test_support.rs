use super::*;

pub(super) const H: &str = "08ada5a7a6183aae1e09d831df6748d566095a10";

pub(super) fn file(mode: Mode, held: bool, kept: bool) -> FileEntry {
    FileEntry {
        path: "a.mkv".into(),
        length: 10,
        mode,
        kept: kept.then(|| "a.mkv".into()),
        held,
        watched: None,
    }
}

pub(super) fn entry(files: Vec<FileEntry>) -> TorrentEntry {
    TorrentEntry {
        name: "t".into(),
        magnet: String::new(),
        trackers: vec![],
        files,
        last_used: 0,
        added: 0,
        cached: false,
        seen: None,
        origin: None,
    }
}

/// Would the cache leave this torrent alone, whatever its limit?
#[cfg(feature = "networks")]
#[cfg(not(windows))]
pub(crate) fn test_pinned(app: &App, hx: &str) -> bool {
    cache_rows(app).iter().any(|r| r.hx == hx && r.pinned)
}

/// A real librqbit session for the tests below: no DHT, no discovery, its list and resume files
/// in `<d>/.session`, as the bridge keeps them. `init`: how many torrents may check at once
/// (librqbit's default is 3; 0 keeps every one checking).
#[cfg(not(windows))]
pub(super) async fn test_session(d: &Path, init: Option<usize>) -> Arc<librqbit::Session> {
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
pub(crate) fn test_torrent(out: &Path, files: &[(&str, Vec<u8>)]) -> Vec<u8> {
    test_torrent_of(out, files, 16384)
}

/// `test_torrent` with pieces of `piece` bytes.
pub(super) fn test_torrent_of(out: &Path, files: &[(&str, Vec<u8>)], piece: usize) -> Vec<u8> {
    use aws_lc_rs::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};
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
    let pieces = all.len().div_ceil(piece);
    info.extend(format!("12:piece lengthi{piece}e6:pieces{}:", pieces * 20).bytes());
    for p in all.chunks(piece) {
        info.extend(digest(&SHA1_FOR_LEGACY_USE_ONLY, p).as_ref());
    }
    info.push(b'e');
    info
}

/// Adds the torrent paused, as `ensure_loaded` does, into `out`.
#[cfg(not(windows))]
pub(super) async fn test_add(session: &Arc<librqbit::Session>, out: &Path, info: &[u8]) -> Handle {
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

pub(super) fn test_store(d: &Path) -> Store {
    Store::new(
        Dirs {
            data: d.join("index"),
            cache: d.to_path_buf(),
            keep: d.join("keep"),
            engine: d.to_path_buf(),
        },
        false,
        1000,
    )
}

/// Its info dict in the index and the torrent loaded, as `add` does once it has both. No name is
/// looked up (a load only notes what `tracker_upkeep` should ask).
#[cfg(not(windows))]
pub(crate) async fn test_register(app: &App, info: &[u8]) -> Handle {
    let hx = register(app, info.to_vec(), vec![], Some(true), false, vec![]).await;
    let hx = hx.unwrap_or_else(|e| panic!("{}", e.logged()));
    let id = Id20::from_str(&hx).unwrap();
    app.session.get(TorrentIdOrHash::Hash(id)).unwrap()
}

/// A play in a test with `test_app` stays off the network only while its torrent is loaded and has no
/// tracker: its load then checks none, and none known is given to it.
#[cfg(not(windows))]
pub(crate) fn assert_no_tracker_asked(app: &App) {
    assert!(app.store.seen.lock().unwrap().asked_nothing());
}

/// The whole `App` over `test_session`, for what only it can show (the tick, a request beside
/// another). It must stay off the network: no listener is bound, no DHT, no discovery, no upkeep or
/// housekeeping task started, every directory in `d`; a test with it runs no torrent that has a
/// tracker.
#[cfg(not(windows))]
pub(crate) async fn test_app(d: &Path, limit: u64) -> Arc<App> {
    use crate::*;
    let dirs = Dirs {
        data: d.join("index"),
        cache: d.to_path_buf(),
        keep: d.join("keep"),
        engine: d.to_path_buf(),
    };
    let sem = tokio::sync::Semaphore::new;
    let gate = egress::Gate::direct(&Default::default());
    Arc::new(App {
        #[cfg(feature = "networks")]
        net: net::start(Vec::new(), &gate, &dirs, true),
        session: test_session(d, None).await,
        token: String::new(),
        port: 0,
        origins: Vec::new(),
        device: None,
        cache_default: crate::cache::DEFAULT_CACHE_LIMIT,
        limit_due: Default::default(),
        lan: false,
        site_port: None,
        store: Store::new(dirs, true, limit),
        space: None,
        peers: 1,
        library: None,
        seen: Default::default(),
        tv_waits: Default::default(),
        plugins: None,
        fetch_slots: sem(1),
        ssdp_slot: sem(1),
        renderers: Default::default(),
        tickets: Default::default(),
        site: String::new(),
        started: 0,
        settings: None,
        door: None,
        door_op: Default::default(),
        held_by: None,
        running: Default::default(),
        locks: Default::default(),
        fetch_on: AtomicBool::new(false),
        discover_on: AtomicBool::new(false),
        restart: Default::default(),
        shares: None,
        share_usage: Default::default(),
        share_listener: Default::default(),
        share_op: Default::default(),
        guest_slots: Arc::new(sem(1)),
        remotes: None,
        remote_op: Default::default(),
        reached: Default::default(),
        nearby: None,
        wants: None,
        instep: None,
        told: None,
        asker: Default::default(),
        lender: Default::default(),
        pull: Arc::new(relay_pull::Pull::new(false)),
        meet: Default::default(),
        keep: Default::default(),
        follow: Default::default(),
        nearby_task: Default::default(),
        search_slot: sem(1),
        sweep: Default::default(),
        hearing: Default::default(),
        clock: std::time::Instant::now(),
        viewers: Default::default(),
        quit: Default::default(),
        install: install::State::Dev,
        install_target: None,
        exe: PathBuf::new(),
        update: Default::default(),
        next_token: Default::default(),
        level: tokio::sync::watch::Sender::new(downloads::Level::default()),
        pressure: Default::default(),
        gate,
        finder: Default::default(),
        quiet: AtomicBool::new(false),
        stops: Default::default(),
        stop_resolves: Default::default(),
        downloads: Mutex::new(Arc::from(downloads::EMPTY)),
        stream_slots: Arc::new(sem(1)),
        peek_slots: Arc::new(sem(1)),
        tracklist: None,
        incoming_reached: AtomicBool::new(false),
        peer_ids: Default::default(),
        health: Arc::new(healthnet::Health::public(
            false,
            egress::Gate::direct(&Default::default()),
        )),
    })
}
