//! Mote bridge: opens real BitTorrent connections (TCP/uTP/DHT/UDP trackers) on behalf of
//! the Mote web page, which talks to it over a token-guarded loopback HTTP API.
//! Torrent data is cached on disk (verified by piece hash) under a directory the bridge
//! chooses; `--no-cache` keeps the old behaviour (temp dir, wiped on exit).

mod api;
mod cache;
mod fetch;
mod library;
mod netguard;
mod paths;
mod plugins;
mod remotes;
mod settings;
mod share;
mod ssdp;
mod store;
mod tickets;
mod trackers;

use librqbit::{
    limits::LimitsConfig, DhtSessionConfig, Session, SessionOptions, SessionPersistenceConfig,
};
use std::{
    net::SocketAddr,
    num::NonZeroU32,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64},
        Arc, Mutex,
    },
    time::{Duration, SystemTime},
};

/// Origin of the hosted page. Bake a production one in with `MOTE_SITE=https://… cargo build`.
const SITE: &str = match option_env!("MOTE_SITE") {
    Some(s) => s,
    None => "http://localhost:8137",
};

pub struct App {
    pub session: Arc<Session>,
    pub token: String,
    pub port: u16,
    pub origin: String,
    /// `--lan`: listening on all interfaces so a phone on the same network can use it.
    pub lan: bool,
    /// Port of the site's origin (LAN pages are served from other hosts on the same port).
    pub site_port: Option<u16>,
    pub store: store::Store,
    /// The page's library mirror (`<data>/library.json`); `None` without a persistent data
    /// directory (`--no-cache`, or another bridge holds it).
    pub library: Option<library::Library>,
    /// Unix seconds of the last sign of life from a page (or a renderer reading a ticket).
    pub seen: AtomicU64,
    /// Plugin packages (`<data>/plugins`); `None` in the same cases as `library`.
    pub plugins: Option<plugins::Plugins>,
    /// `POST /fetch` in flight (at most `netguard::MAX_IN_FLIGHT`).
    pub fetch_slots: tokio::sync::Semaphore,
    /// One SSDP discovery at a time.
    pub ssdp_slot: tokio::sync::Semaphore,
    /// Renderer origins found by discoveries in this run: all a `lan: true` fetch may reach.
    pub renderers: Mutex<ssdp::Renderers>,
    /// Stream tickets (memory only: they end with the bridge).
    pub tickets: Mutex<tickets::Tickets>,
    /// The site the page is served from (for display).
    pub site: String,
    /// Unix seconds when this bridge started.
    pub started: u64,
    /// What the page saved (`<data>/settings.json`); `None` without a persistent data directory.
    pub settings: Option<Mutex<settings::Settings>>,
    /// The process id of another bridge that holds the data directory (this one then runs in a temp dir).
    pub held_by: Option<u32>,
    /// What is in effect now: start-time fields as this run started, live fields as last applied.
    pub running: Mutex<settings::Settings>,
    /// Fields a start flag decides.
    pub locks: settings::Locks,
    /// `POST /fetch` and `POST /lan/ssdp` allowed (settings `fetch`, `discover`).
    pub fetch_on: AtomicBool,
    pub discover_on: AtomicBool,
    /// `POST /restart` asked for: shut down cleanly, then start this program again.
    pub restart: tokio::sync::Notify,
    /// Sharing this bridge's list (`<data>/share.json`); `None` without a persistent data directory.
    pub shares: Option<Mutex<share::Shares>>,
    /// Last guest request per share link in this run.
    pub share_usage: Mutex<share::Usage>,
    /// The share listener while it is open: its port and its task.
    pub share_listener: Mutex<Option<(u16, tokio::task::JoinHandle<()>)>>,
    /// One sharing change at a time.
    pub share_op: tokio::sync::Mutex<()>,
    /// Guest responses in flight (at most `share::MAX_GUEST_IN_FLIGHT`).
    pub guest_slots: Arc<tokio::sync::Semaphore>,
    /// Other bridges (`<data>/remotes.json`); `None` without a persistent data directory.
    pub remotes: Option<Mutex<remotes::Remotes>>,
    /// One add at a time.
    pub remote_op: tokio::sync::Mutex<()>,
}

fn arg(name: &str) -> Option<String> {
    let a: Vec<String> = std::env::args().collect();
    a.iter()
        .position(|x| x == name)
        .and_then(|i| a.get(i + 1).cloned())
}

/// The address other devices on the LAN would use to reach us (UDP "connect" sends nothing).
/// Opens the pairing link in the default browser. Failure is fine: the link is printed too.
fn open_page(link: &str) {
    // Termux (Android) has its own opener; the generic ones are usually absent there.
    #[cfg(target_os = "android")]
    if std::process::Command::new("termux-open-url")
        .arg(link)
        .status()
        .is_ok_and(|s| s.success())
    {
        return;
    }
    let _ = open::that(link);
}

pub fn lan_ip() -> Option<std::net::IpAddr> {
    tickets::local_ip_toward(SocketAddr::from(([192, 0, 2, 1], 9)))
}

fn sweep_stale(tmp: &std::path::Path) {
    let Ok(rd) = std::fs::read_dir(tmp) else {
        return;
    };
    for e in rd.flatten() {
        let n = e.file_name().to_string_lossy().into_owned();
        let old = e
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| SystemTime::now().duration_since(t).ok())
            .is_some_and(|d| d > Duration::from_secs(24 * 3600));
        if (n.starts_with("mote-") || n.starts_with("magnetic-")) && old {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

/// What a restart hands from the old process to the new one, once the old one is fully stopped.
struct Restart {
    exe: PathBuf,
    port: u16,
    token: String,
    lock: Option<std::fs::File>,
}

fn main() -> anyhow_free::Result {
    if std::env::args().any(|a| a == "--version" || a == "-V") {
        println!(
            "mote-bridge {} (pairs with {SITE})",
            env!("CARGO_PKG_VERSION")
        );
        return Ok(());
    }
    let rt = tokio::runtime::Runtime::new().map_err(|e| e.to_string())?;
    let restart = rt.block_on(run());
    // every task (housekeeping, librqbit's own, open file handles) ends with the runtime, before the
    // data directory lock is released: the new process must never share the cache with this one
    rt.shutdown_timeout(Duration::from_secs(10));
    if let Some(r) = restart? {
        drop(r.lock);
        relaunch(&r.exe, r.port, &r.token)?;
    }
    Ok(())
}

async fn run() -> Result<Option<Restart>, String> {
    let site = arg("--site").unwrap_or_else(|| SITE.to_string());
    let site = site.trim_end_matches('/').to_string();
    let origin = {
        // scheme://host[:port] only
        let rest = site.split_once("://").map(|(_, r)| r).unwrap_or(&site);
        let scheme = site.split_once("://").map(|(s, _)| s).unwrap_or("https");
        format!("{scheme}://{}", rest.split('/').next().unwrap_or(rest))
    };

    // Set only by a bridge that restarted itself (POST /restart): same port and token, so the
    // page stays paired.
    let resume = std::env::var("MOTE_RESUME")
        .ok()
        .and_then(|s| settings::parse_resume(&s));
    let tmp = std::env::temp_dir();
    sweep_stale(&tmp);
    let (dirs, persistent, limit, lock, held_by) = choose_dirs(&tmp, resume.is_some()).await?;

    let locks = settings::Locks {
        lan: flag("--lan"),
        cache_limit: arg("--cache-limit").is_some(),
    };
    let saved = if persistent {
        settings::load(&dirs.data, api::now())
    } else {
        None
    };
    let s = saved.clone().unwrap_or_default();
    let limit = match s.cache_limit {
        Some(l) if persistent && !locks.cache_limit => l,
        _ => limit,
    };
    let lan = locks.lan || s.lan;
    let mut running = s.clone();
    running.lan = lan;
    if locks.cache_limit {
        running.cache_limit = Some(limit); // what --cache-limit set, not what the file says
    }

    let session = start_session(&dirs.cache, persistent, &s).await?;

    let token: String = match &resume {
        Some((_, t)) => t.clone(),
        None => (0..2)
            .map(|_| format!("{:016x}", rand::random::<u64>()))
            .collect(),
    };
    let bind_ip: [u8; 4] = if lan { [0, 0, 0, 0] } else { [127, 0, 0, 1] };
    let listener = bind(bind_ip, resume.as_ref().map(|r| r.0)).await?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();

    let app = Arc::new(App {
        session: session.clone(),
        token: token.clone(),
        port,
        origin: origin.clone(),
        lan,
        site_port: origin.rsplit(':').next().and_then(|p| p.parse().ok()),
        seen: AtomicU64::new(api::now()),
        store: store::Store::new(dirs.clone(), persistent, limit),
        library: persistent
            .then(|| library::Library::open(&dirs.data, api::now()))
            .and_then(|r| r.map_err(|e| eprintln!("library: {e}")).ok()),
        plugins: persistent
            .then(|| plugins::Plugins::open(&dirs.data))
            .and_then(|r| r.map_err(|e| eprintln!("plugins: {e}")).ok()),
        fetch_slots: tokio::sync::Semaphore::new(netguard::MAX_IN_FLIGHT),
        ssdp_slot: tokio::sync::Semaphore::new(1),
        renderers: Mutex::default(),
        tickets: Mutex::default(),
        site: site.clone(),
        started: api::now(),
        fetch_on: AtomicBool::new(s.fetch),
        discover_on: AtomicBool::new(s.discover),
        settings: saved.map(Mutex::new),
        held_by,
        running: Mutex::new(running),
        locks,
        restart: tokio::sync::Notify::new(),
        shares: persistent
            .then(|| {
                share::load_file(
                    &dirs.data,
                    share::FILE,
                    api::now(),
                    share::Shares::parse_file,
                )
            })
            .flatten()
            .map(Mutex::new),
        share_usage: Mutex::default(),
        share_listener: Mutex::new(None),
        share_op: tokio::sync::Mutex::new(()),
        guest_slots: Arc::new(tokio::sync::Semaphore::new(share::MAX_GUEST_IN_FLIGHT)),
        remotes: persistent
            .then(|| {
                share::load_file(
                    &dirs.data,
                    remotes::FILE,
                    api::now(),
                    remotes::Remotes::parse_file,
                )
            })
            .flatten()
            .map(Mutex::new),
        remote_op: tokio::sync::Mutex::new(()),
    });
    if persistent {
        store::reconcile(&app).await;
    }

    let link = format!("{site}/#b={port}.{token}");
    if resume.is_some() {
        println!("Restarted by the page, which stays paired.");
        #[cfg(unix)]
        println!(
            "Ctrl+C no longer reaches this bridge from this terminal; stop it with: kill {}",
            std::process::id()
        );
    }
    if lan && !locks.lan {
        println!("LAN mode was turned on in the bridge settings (from the page).");
    }
    println!(
        "Mote bridge running on {}:{port}\nOpening {link}",
        if lan { "0.0.0.0" } else { "127.0.0.1" }
    );
    if persistent {
        println!(
            "Cache: {} (limit {:.2} GB)\nKept files: {}\n(Ctrl+C to quit)",
            dirs.cache.display(),
            limit as f64 / 1e9,
            dirs.keep.display()
        );
    } else {
        println!("(Ctrl+C to quit; downloaded data is deleted on exit)");
    }
    if lan {
        if let Some(ip) = lan_ip() {
            let sp = app.site_port.map(|p| format!(":{p}")).unwrap_or_default();
            println!("\nLAN mode: anyone on this network who gets the link below can drive the bridge. Open it on your phone:\n  http://{ip}{sp}/#b={port}.{token}");
        }
    }
    let saved_on = app.shares.as_ref().is_some_and(|s| s.lock().unwrap().on);
    if flag("--share") && app.shares.is_none() {
        println!("\nCould not start sharing: it needs the bridge's data directory (not with --no-cache, or while another bridge uses it).");
    }
    if share::start_on(flag("--share"), saved_on) && app.shares.is_some() {
        match api::start_sharing(&app).await {
            Ok(p) => {
                let links = app
                    .shares
                    .as_ref()
                    .map_or(0, |s| s.lock().unwrap().links.len());
                let ip = share::link_addr(lan_ip()).unwrap_or_default();
                println!("\nSharing this bridge's list (names, file lists and magnet links, never the files) at {ip}:{p} ({links} links). Turn it off under \"bridges\" in the page.");
            }
            Err((_, m)) => println!("\nCould not start sharing: {m}"),
        }
    }
    if !std::env::args().any(|a| a == "--no-open") {
        open_page(&link);
    }

    tokio::spawn(store::housekeeping(app.clone()));
    let server = axum::serve(
        listener,
        api::router(app.clone()).into_make_service_with_connect_info::<SocketAddr>(),
    );

    let mut restart = false;
    tokio::select! {
        r = server => { if let Err(e) = r { eprintln!("server: {e}"); } }
        _ = shutdown() => {}
        _ = app.restart.notified() => { restart = true; println!("Restarting…"); }
    }
    if let Some(l) = &app.library {
        l.save();
    }
    store::pause_all(&app).await;
    session.stop().await;
    if !persistent {
        let _ = std::fs::remove_dir_all(&dirs.cache);
    }
    if !restart {
        return Ok(None);
    }
    // resolved while running: once this process is gone its own path is still the one it started from
    let exe = std::env::current_exe().map_err(|e| format!("restart: {e}"))?;
    Ok(Some(Restart {
        exe,
        port,
        token,
        lock,
    }))
}

/// Start this same program again, from the same path, with the arguments it was started with
/// (never anything from the page) and the port and token, so the page stays paired.
fn relaunch(exe: &Path, port: u16, token: &str) -> Result<(), String> {
    std::process::Command::new(exe)
        .args(std::env::args().skip(1).filter(|a| a != "--no-open"))
        .arg("--no-open")
        .env("MOTE_RESUME", format!("{port}.{token}"))
        .spawn()
        .map_err(|e| format!("restart: {e}"))?;
    Ok(())
}

/// The API's listener: a fresh port, or after a restart the old one, which the previous
/// process may still be releasing.
async fn bind(ip: [u8; 4], port: Option<u16>) -> Result<tokio::net::TcpListener, String> {
    let mut tries = if port.is_some() { 50 } else { 1 };
    loop {
        match tokio::net::TcpListener::bind(SocketAddr::from((ip, port.unwrap_or(0)))).await {
            Ok(l) => return Ok(l),
            Err(e) if tries <= 1 => return Err(e.to_string()),
            Err(_) => {
                tries -= 1;
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        }
    }
}

fn flag(name: &str) -> bool {
    std::env::args().any(|a| a == name)
}

/// Directories, whether they persist, the cache limit, and the lock that keeps a second
/// bridge out of them (a second bridge falls back to a private temp dir).
async fn choose_dirs(
    tmp: &Path,
    resuming: bool,
) -> Result<(paths::Dirs, bool, u64, Option<std::fs::File>, Option<u32>), String> {
    let limit = match arg("--cache-limit") {
        Some(s) => paths::parse_size(&s).ok_or(format!("--cache-limit: cannot read {s:?}"))?,
        None => cache::DEFAULT_CACHE_LIMIT,
    };
    let temp = || {
        let d = tmp.join(format!("mote-{}", std::process::id()));
        paths::Dirs {
            data: d.join(".meta"),
            cache: d.clone(),
            keep: d.join(".nokeep"),
        }
    };
    let make = |d: &paths::Dirs| -> Result<(), String> {
        for p in [&d.data, &d.cache] {
            std::fs::create_dir_all(p).map_err(|e| format!("{}: {e}", p.display()))?;
        }
        Ok(())
    };
    if flag("--no-cache") {
        let d = temp();
        make(&d)?;
        return Ok((d, false, u64::MAX, None, None));
    }
    let flags = paths::DirFlags {
        data: arg("--data-dir").map(PathBuf::from),
        cache: arg("--cache-dir").map(PathBuf::from),
        keep: arg("--keep-dir").map(PathBuf::from),
    };
    let dirs = paths::resolve_dirs(&paths::Env::current(), &flags)?;
    make(&dirs)?;
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dirs.data.join("lock"))
        .map_err(|e| e.to_string())?;
    // after a restart the previous process may hold the lock for a moment longer
    // (one successful try_lock only: on Windows a second lock through the same handle fails)
    let mut tries = if resuming { 50 } else { 1 };
    let locked = loop {
        if lock.try_lock().is_ok() {
            break true;
        }
        tries -= 1;
        if tries == 0 {
            break false;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    };
    if !locked {
        let held_by = std::fs::read_to_string(dirs.data.join(paths::PID_FILE))
            .ok()
            .and_then(|s| paths::parse_pid(&s));
        let who = held_by
            .map(|p| format!(" (process {p})"))
            .unwrap_or_default();
        eprintln!(
            "Another bridge{who} is using {}; this one runs without a cache (temp dir, wiped on exit). Close the other one, then restart this one.",
            dirs.data.display()
        );
        let d = temp();
        make(&d)?;
        return Ok((d, false, u64::MAX, None, held_by));
    }
    let _ = std::fs::write(
        dirs.data.join(paths::PID_FILE),
        std::process::id().to_string(),
    );
    Ok((dirs, true, limit, Some(lock), None))
}

/// librqbit's own session file (torrent list + per-torrent piece bitfields, "fastresume")
/// lives in `<cache>/.session`, so a restart does not re-hash the whole cache. A file it
/// cannot read is set aside rather than deleted; the index then re-adds what it knows.
async fn start_session(
    cache_dir: &Path,
    persistent: bool,
    s: &settings::Settings,
) -> Result<Arc<Session>, String> {
    let bps = |v: Option<u64>| v.and_then(|n| NonZeroU32::new(n.min(u32::MAX as u64) as u32));
    let opts = |persist: bool| SessionOptions {
        // No DHT state file: nothing outside our directories, and two bridges can run side by side.
        dht: s.dht.then(|| DhtSessionConfig {
            persistence: None,
            ..Default::default()
        }),
        disable_local_service_discovery: !s.local_discovery,
        disable_upload: !s.upload,
        peer_limit: s.peer_limit.map(|n| n as usize),
        ratelimits: LimitsConfig {
            download_bps: bps(s.down_limit),
            upload_bps: bps(s.up_limit),
        },
        listen: None, // outbound only: no open port, no UPnP, no firewall prompt
        persistence: persist.then(|| SessionPersistenceConfig::Json {
            folder: Some(cache_dir.join(".session")),
        }),
        fastresume: persist,
        ..Default::default()
    };
    match Session::new_with_opts(cache_dir.to_path_buf(), opts(persistent)).await {
        Ok(s) => Ok(s),
        Err(e) if persistent => {
            let from = cache_dir.join(".session");
            let to = cache_dir.join(format!(".session.unusable-{}", api::now()));
            eprintln!(
                "cache: session state unreadable ({e:#}); moved to {}",
                to.display()
            );
            std::fs::rename(&from, &to).map_err(|e| e.to_string())?;
            Session::new_with_opts(cache_dir.to_path_buf(), opts(true))
                .await
                .map_err(|e| e.to_string())
        }
        Err(e) => Err(e.to_string()),
    }
}

async fn shutdown() {
    #[cfg(windows)]
    {
        let mut close = tokio::signal::windows::ctrl_close().expect("ctrl_close");
        tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = close.recv() => {} }
    }
    #[cfg(unix)]
    {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("sigterm");
        tokio::select! { _ = tokio::signal::ctrl_c() => {}, _ = term.recv() => {} }
    }
}

/// Tiny error shim so `main` can use `?` on String errors without pulling in anyhow.
mod anyhow_free {
    pub type Result = std::result::Result<(), String>;
}
