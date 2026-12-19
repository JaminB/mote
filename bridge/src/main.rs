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
mod ssdp;
mod store;
mod tickets;
mod trackers;

use librqbit::{DhtSessionConfig, Session, SessionOptions, SessionPersistenceConfig};
use std::{
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::{atomic::AtomicU64, Arc, Mutex},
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

#[tokio::main]
async fn main() -> anyhow_free::Result {
    if std::env::args().any(|a| a == "--version" || a == "-V") {
        println!(
            "mote-bridge {} (pairs with {SITE})",
            env!("CARGO_PKG_VERSION")
        );
        return Ok(());
    }
    let site = arg("--site").unwrap_or_else(|| SITE.to_string());
    let site = site.trim_end_matches('/').to_string();
    let origin = {
        // scheme://host[:port] only
        let rest = site.split_once("://").map(|(_, r)| r).unwrap_or(&site);
        let scheme = site.split_once("://").map(|(s, _)| s).unwrap_or("https");
        format!("{scheme}://{}", rest.split('/').next().unwrap_or(rest))
    };

    let tmp = std::env::temp_dir();
    sweep_stale(&tmp);
    let (dirs, persistent, limit, _lock) = choose_dirs(&tmp)?;

    let session = start_session(&dirs.cache, persistent).await?;

    let token: String = (0..2)
        .map(|_| format!("{:016x}", rand::random::<u64>()))
        .collect();
    let lan = std::env::args().any(|a| a == "--lan");
    let bind_ip: [u8; 4] = if lan { [0, 0, 0, 0] } else { [127, 0, 0, 1] };
    let listener = tokio::net::TcpListener::bind(SocketAddr::from((bind_ip, 0)))
        .await
        .map_err(|e| e.to_string())?;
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
    });
    if persistent {
        store::reconcile(&app).await;
    }

    let link = format!("{site}/#b={port}.{token}");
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
    if !std::env::args().any(|a| a == "--no-open") {
        open_page(&link);
    }

    tokio::spawn(store::housekeeping(app.clone()));
    let server = axum::serve(
        listener,
        api::router(app.clone()).into_make_service_with_connect_info::<SocketAddr>(),
    );

    tokio::select! {
        r = server => { if let Err(e) = r { eprintln!("server: {e}"); } }
        _ = shutdown() => {}
    }
    if let Some(l) = &app.library {
        l.save();
    }
    store::pause_all(&app).await;
    session.stop().await;
    if !persistent {
        let _ = std::fs::remove_dir_all(&dirs.cache);
    }
    Ok(())
}

fn flag(name: &str) -> bool {
    std::env::args().any(|a| a == name)
}

/// Directories, whether they persist, the cache limit, and the lock that keeps a second
/// bridge out of them (a second bridge falls back to a private temp dir).
fn choose_dirs(tmp: &Path) -> Result<(paths::Dirs, bool, u64, Option<std::fs::File>), String> {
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
        return Ok((d, false, u64::MAX, None));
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
    if lock.try_lock().is_err() {
        eprintln!(
            "Another bridge is using {}; this one runs without a cache (temp dir, wiped on exit).",
            dirs.data.display()
        );
        let d = temp();
        make(&d)?;
        return Ok((d, false, u64::MAX, None));
    }
    Ok((dirs, true, limit, Some(lock)))
}

/// librqbit's own session file (torrent list + per-torrent piece bitfields, "fastresume")
/// lives in `<cache>/.session`, so a restart does not re-hash the whole cache. A file it
/// cannot read is set aside rather than deleted; the index then re-adds what it knows.
async fn start_session(cache_dir: &Path, persistent: bool) -> Result<Arc<Session>, String> {
    let opts = |persist: bool| SessionOptions {
        // No DHT state file: nothing outside our directories, and two bridges can run side by side.
        dht: Some(DhtSessionConfig {
            persistence: None,
            ..Default::default()
        }),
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
