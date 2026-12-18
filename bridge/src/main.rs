//! Mote bridge: opens real BitTorrent connections (TCP/uTP/DHT/UDP trackers) on behalf of
//! the Mote web page, which talks to it over a token-guarded loopback HTTP API.
//! Nothing is persisted: pieces live in a temp dir that is wiped on exit.

mod api;

use librqbit::{dht::Id20, DhtSessionConfig, Session, SessionOptions};
use std::{
    collections::{HashMap, HashSet},
    net::SocketAddr,
    path::PathBuf,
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
    /// Files currently selected per torrent (nothing downloads until the page streams a file).
    pub selected: Mutex<HashMap<Id20, HashSet<usize>>>,
    /// Unix seconds of the last sign of life from a page.
    pub seen: AtomicU64,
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

fn lan_ip() -> Option<std::net::IpAddr> {
    let s = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect("192.0.2.1:9").ok()?;
    s.local_addr().ok().map(|a| a.ip())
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
    let dir: PathBuf = tmp.join(format!("mote-{}", std::process::id()));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let session = Session::new_with_opts(
        dir.clone(),
        SessionOptions {
            // No DHT state file: nothing outside our temp dir, and two bridges can run side by side.
            dht: Some(DhtSessionConfig {
                persistence: None,
                ..Default::default()
            }),
            listen: None, // outbound only: no open port, no UPnP, no firewall prompt
            persistence: None,
            fastresume: false,
            ..Default::default()
        },
    )
    .await
    .map_err(|e| e.to_string())?;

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
        selected: Default::default(),
        seen: AtomicU64::new(api::now()),
    });

    let link = format!("{site}/#b={port}.{token}");
    println!("Mote bridge running on {}:{port}\nOpening {link}\n(Ctrl+C to quit; downloaded data is deleted on exit)", if lan { "0.0.0.0" } else { "127.0.0.1" });
    if lan {
        if let Some(ip) = lan_ip() {
            let sp = app.site_port.map(|p| format!(":{p}")).unwrap_or_default();
            println!("\nLAN mode: anyone on this network who gets the link below can drive the bridge. Open it on your phone:\n  http://{ip}{sp}/#b={port}.{token}");
        }
    }
    if !std::env::args().any(|a| a == "--no-open") {
        open_page(&link);
    }

    tokio::spawn(api::deadman(app.clone()));
    let server = axum::serve(listener, api::router(app.clone()));

    tokio::select! {
        r = server => { if let Err(e) = r { eprintln!("server: {e}"); } }
        _ = shutdown() => {}
    }
    session.stop().await;
    let _ = std::fs::remove_dir_all(&dir);
    Ok(())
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
