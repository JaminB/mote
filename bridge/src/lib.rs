// Mote bridge: opens real BitTorrent connections (TCP, DHT, UDP trackers; uTP never) on behalf of
// the Mote web page, which talks to it over a token-guarded loopback HTTP API.
// Torrent data is cached on disk (verified by piece hash) under a directory the bridge
// chooses; `--no-cache` keeps the old behaviour (temp dir, wiped on exit).
//
// This is the library, and by `include!` in `main.rs` also the program. `program` is all that one
// needs; `host` is for an app that has the bridge inside.

#[macro_use]
mod log;
mod api;
mod beside;
mod bothways;
mod browser;
mod cache;
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))] // no listener there
mod door;
mod downloads;
mod egress;
// Here and below: parts that only the bridge's own updater uses.
#[cfg_attr(not(feature = "self-update"), allow(dead_code))]
mod fetch;
mod health;
mod healthnet;
#[cfg(any(windows, target_os = "linux"))]
mod hello;
mod home;
#[allow(dead_code)] // the program has no host
pub mod host;
#[cfg_attr(not(feature = "self-update"), allow(dead_code))]
mod install;
mod instep;
mod instep_back;
mod instep_run;
mod library;
mod licenses;
mod meet;
mod nearby;
mod neighbours;
#[cfg(feature = "networks")]
mod net;
mod netguard;
mod nudge;
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))] // who asks it is not there
mod owner;
mod pairing;
mod paths;
mod peers;
mod playlink;
mod plugins;
#[cfg(all(feature = "networks", any(test, feature = "test-drivers")))]
mod testnet;
#[cfg(all(test, not(windows), feature = "networks"))]
mod testnet_bridge;
// Mote-to-Mote streaming: compiled in, exercised only by its tests until the later changes wire it.
mod relay;
mod relay_host;
mod relay_peer;
mod relay_pull;
mod remotes;
mod settings;
mod share;
#[allow(dead_code)] // android/bridge-jni asks it too
pub mod signature;
mod space;
mod ssdp;
mod steady;
#[cfg_attr(not(feature = "self-update"), allow(dead_code))]
mod store;
mod streams;
mod stuck;
mod tickets;
mod told;
mod trackers;
mod tracklist;
#[cfg(feature = "self-update")]
mod update;
#[cfg(not(feature = "self-update"))]
#[path = "no_update.rs"]
mod update;
#[cfg_attr(not(feature = "self-update"), allow(dead_code))]
mod viewers;
mod want_ask;
mod want_host;
#[allow(dead_code)] // the asking side comes next (#280)
mod wants;

use librqbit::{
    dht::DhtPersistenceConfig, limits::LimitsConfig, ConnectionOptions, DhtSessionConfig,
    ListenerMode, ListenerOptions, PeerConnectionOptions, Session, SessionOptions,
    SessionPersistenceConfig,
};
use std::{
    net::{IpAddr, Ipv6Addr, SocketAddr},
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

/// A second address of the same page, accepted and never opened or named (`MOTE_SITE_ALSO`, empty for none).
const SITE_ALSO: Option<&str> = option_env!("MOTE_SITE_ALSO");

/// `scheme://host[:port]` of a page's address.
fn origin_of(site: &str) -> String {
    let (scheme, rest) = site.split_once("://").unwrap_or(("https", site));
    format!("{scheme}://{}", rest.split('/').next().unwrap_or(rest))
}

/// The page this bridge opens and names, and the origins it answers: with `--site` that one alone, else
/// the built-in one and its second address.
fn sites(arg: Option<String>, site: &str, also: Option<&str>) -> (String, Vec<String>) {
    let also = also.filter(|a| arg.is_none() && !a.is_empty());
    let site = arg.unwrap_or_else(|| site.to_string());
    let site = site.trim_end_matches('/').to_string();
    let mut origins = vec![origin_of(&site)];
    origins.extend(also.map(origin_of));
    (site, origins)
}

/// librqbit's own state, inside `Dirs::engine`.
pub(crate) const SESSION_DIR: &str = ".session";

pub(crate) struct App {
    /// Networks beside BitTorrent (`net/`).
    #[cfg(feature = "networks")]
    pub net: Arc<net::Net>,
    pub session: Arc<Session>,
    pub token: String,
    pub port: u16,
    /// The origins a request may come from (`sites`), compared whole.
    pub origins: Vec<String>,
    /// What the app this runs in calls the device; `None`: the computer's own name (`name`).
    pub device: Option<String>,
    /// The cache limit while the owner has set none; where it goes by the disk (`Space::counts`), that at the
    /// start.
    pub cache_default: u64,
    /// The limit is to be worked out anew, by the disk as it is from then on (`api::limit_from_disk`).
    pub limit_due: Mutex<Option<std::time::Instant>>,
    /// `--lan`: listening on all interfaces so a phone on the same network can use it.
    pub lan: bool,
    /// Port of the site's origin (LAN pages are served from other hosts on the same port).
    pub site_port: Option<u16>,
    pub store: store::Store,
    /// Room on the cache's and the keep directory's disks, for `/state`; `None` without a persistent
    /// data directory.
    pub space: Option<space::Space>,
    /// Peers per torrent librqbit was given (`peer_limit`): the setting within the open files.
    pub peers: usize,
    /// The page's library mirror (`<data>/library.json`); `None` without a persistent data
    /// directory (`--no-cache`, or another bridge holds it).
    pub library: Option<library::Library>,
    /// Unix seconds of the last sign of life from a page (or a renderer reading a ticket).
    pub seen: AtomicU64,
    /// TVs' reads waiting for bytes right now (`streams::Waits`): each is a sign of life too.
    pub tv_waits: Arc<std::sync::atomic::AtomicUsize>,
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
    /// Whether browsers here may find this bridge by themselves; `None` where they never can.
    pub door: Option<Mutex<door::Door>>,
    /// One at a time opens or closes it (`hello::follow`).
    #[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
    pub door_op: tokio::sync::Mutex<()>,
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
    /// Which address of each other bridge last answered, by its id: this run only, never on disk.
    pub reached: Mutex<std::collections::HashMap<String, std::net::Ipv4Addr>>,
    /// Bridges nearby (`<data>/nearby.json` and this run's requests); `None` like `remotes`.
    pub nearby: Option<Mutex<nearby::Nearby>>,
    /// What other Motes asked this one to download (`want_host.rs`); `None` without a data directory and on Android.
    pub wants: Option<Arc<want_host::Host>>,
    /// Keeping in step with linked Motes (`instep_run.rs`); `None` without a data directory.
    pub instep: Option<Arc<instep_run::Steps>>,
    /// Telling linked Motes that something changed, and what they ended (`nudge.rs`); `None` without a data directory.
    pub told: Option<Arc<nudge::Nudges>>,
    /// Asking other Motes to download (`want_ask.rs`): what each said in this run.
    pub asker: want_ask::Asker,
    /// Lending to pairs that may stream (`relay_host.rs`): this run's epoch, replay windows, places.
    pub lender: Arc<relay_host::Lender>,
    /// Streaming from other Motes (`relay_pull.rs`): the setting `fromMotes`, what paired bridges
    /// lend, the torrents that have a lender. This run only.
    pub pull: Arc<relay_pull::Pull>,
    /// The meeting point (`meet.rs`): the setting `meet`, its limits, when it was last asked.
    pub meet: Mutex<meet::Meet>,
    /// How keeping sharing and the UDP port open goes (`steady.rs`, `api::keep_up`).
    pub keep: Mutex<steady::Keep>,
    /// How often this bridge looks for another one's new address by itself.
    pub follow: Mutex<remotes::Follow>,
    /// Answers searches while sharing is on, and the meeting point's question while `meet` is on;
    /// `None` also when the discovery port is taken.
    pub nearby_task: Mutex<Option<tokio::task::JoinHandle<()>>>,
    /// One search at a time.
    pub search_slot: tokio::sync::Semaphore,
    /// The rounds that ask each address: which runs, and when each network had its last.
    pub sweep: Mutex<nearby::Sweeps>,
    /// What the page's searches under way have heard so far.
    pub hearing: Mutex<nearby::Hearing>,
    /// What `nearby` measures its limits with (never set back, unlike the system's clock).
    pub clock: std::time::Instant,
    /// The pages' viewing leases (`PUT /viewing`), memory only.
    pub viewers: Mutex<viewers::Viewers>,
    /// `POST /quit` asked for: shut down as Ctrl+C does.
    pub quit: tokio::sync::Notify,
    /// Where this program runs from, as `install::decide` found it.
    pub install: install::State,
    /// The computed install path (`install::target`); `None` where there is none (Android).
    pub install_target: Option<PathBuf>,
    /// This program's own path, read once at start: what a restart starts again.
    pub exe: PathBuf,
    /// The update run (`POST /update`).
    pub update: Mutex<update::Status>,
    /// Set by `POST /pairing/rotate`: the token the restarted bridge uses.
    pub next_token: Mutex<Option<String>>,
    /// Stream first (`downloads.rs`): what watched streams hold back right now. A watch channel,
    /// so a background resolve in flight can stop the moment a stream starts.
    pub level: tokio::sync::watch::Sender<downloads::Level>,
    pub pressure: Mutex<downloads::Pressure>,
    /// The way out for torrents and plugins, or that there is none (`egress`).
    pub gate: egress::Gate,
    /// The addresses a plugin had tried.
    pub finder: egress::finder::Shelf,
    /// Stop all: background resolves and peeks wait until resume all (memory only). Read with the gate: `stopped`.
    pub quiet: AtomicBool,
    /// Counts stop alls, so a resume all that waited (tracker checks) never undoes a newer one.
    pub stops: std::sync::atomic::AtomicU64,
    /// Cancels every resolve in flight (stop all).
    pub stop_resolves: tokio::sync::Notify,
    /// The "fetching now" list as last built (`store::refresh_downloads`).
    pub downloads: Mutex<Arc<str>>,
    /// Reads through librqbit open at once: players and renderers, and peeks apart (`streams.rs`).
    pub stream_slots: Arc<tokio::sync::Semaphore>,
    pub peek_slots: Arc<tokio::sync::Semaphore>,
    /// The maintained public tracker list (`<data>/trackers.json`, 0.8.0); `None` without a
    /// persistent data directory, or when an unusable file could not be moved aside.
    pub tracklist: Option<tracklist::List>,
    /// A peer has connected in while this run listened (`/bridge` `incoming.reached`).
    pub incoming_reached: AtomicBool,
    /// Keys the peers' ids in `/events` (`peers::swarm_json`): of this run, never written or sent.
    pub peer_ids: std::hash::RandomState,
    /// Stream health (`POST /health`): the scrape client, holding the setting `health` (`on`).
    pub health: Arc<healthnet::Health>,
}

impl App {
    /// Does background work wait: after stop all, or while the gate is closed? That is all the gate holds in here: the
    /// engine itself sends nothing then, and nothing is written into the index.
    pub fn stopped(&self) -> bool {
        self.quiet.load(std::sync::atomic::Ordering::SeqCst) || self.gate.closed()
    }
}

impl App {
    /// This computer's name, as other bridges see it. Empty when nothing usable is known.
    pub fn name(&self) -> String {
        self.device.clone().unwrap_or_else(share::host_name)
    }
}

/// The flags whose value says which page is trusted or where data goes. Left out by a slip (`--site=x`, or
/// nothing after it) they would fall back to the built-in pages or the usual folders without a word.
const NEED_VALUE: [&str; 4] = ["--site", "--data-dir", "--cache-dir", "--keep-dir"];

/// Stops the start when one of `NEED_VALUE` is there without its value.
fn check_args(args: &[String]) -> Result<(), String> {
    for (i, a) in args.iter().enumerate() {
        let (flag, joined) = match a.split_once('=') {
            Some((f, _)) => (f, true),
            None => (a.as_str(), false),
        };
        if !NEED_VALUE.contains(&flag) {
            continue;
        }
        if joined {
            return Err(format!(
                "write {flag} and its value with a space between, not \"=\""
            ));
        }
        if args
            .get(i + 1)
            .is_none_or(|v| v.trim().is_empty() || v.starts_with("--"))
        {
            return Err(format!("{flag} needs a value after it"));
        }
    }
    Ok(())
}

/// Where the log of a start with these arguments is, one that is refused too: the folder `--data-dir` names, or
/// the usual one (also when that flag is the wrong one: before 0.10.1 such a flag was not read at all). `None`:
/// no log is wanted, or no bridge has been there: a refused start puts its files into no other folder.
fn refusal_data(env: &paths::Env, args: &[String]) -> Option<PathBuf> {
    let flags = Flags::read(args, |_| None);
    if flags.no_cache {
        return None;
    }
    let named = |d: &PathBuf| {
        let d = d.to_string_lossy();
        !d.trim().is_empty() && !d.starts_with("--")
    };
    let asked = paths::DirFlags {
        data: flags.dirs.data.filter(named),
        ..Default::default()
    };
    let data = paths::resolve_dirs(env, &asked).ok()?.data;
    let used = ["lock", log::FILE].iter().any(|f| data.join(f).is_file());
    used.then_some(data)
}

/// Writes why this start was refused into `bridge.log`: a bridge that an update started has no console, so
/// nobody would see it. Never in the folder of a bridge that holds it (`tries`, 200 ms apart: the one that
/// started this one may still be ending). `why` names a flag, never its value.
fn log_refusal(data: &Path, why: &str, mut tries: u32) {
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(data.join("lock"));
    let Ok(lock) = lock else { return };
    while lock.try_lock().is_err() {
        tries = tries.saturating_sub(1);
        if tries == 0 {
            return;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    log::start(data);
    log::line(log::Level::Error, &format!("not started: {why}"));
    log::flush(Duration::from_secs(1));
}

/// What `--version` says. A bridge about to install reads the first two words (`ask_version`).
fn version_line() -> String {
    let also = SITE_ALSO.filter(|a| !a.is_empty());
    let also = also.map(|a| format!(" and {a}")).unwrap_or_default();
    format!(
        "mote-bridge {} (pairs with {SITE}{also})",
        env!("CARGO_PKG_VERSION")
    )
}

/// What this start was asked for: its flags, and what a bridge that restarts itself hands over in the
/// environment. Read once.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Flags {
    site: Option<String>,
    dirs: paths::DirFlags,
    cache_limit: Option<String>,
    no_cache: bool,
    lan: bool,
    share: bool,
    no_open: bool,
    autostart: bool,
    background: bool,
    /// `MOTE_RESUME`, set only by a bridge that restarted itself (`POST /restart`): the same port and
    /// token, so the page stays paired.
    resume: Option<(u16, String)>,
    /// `NEW_PAIRING`.
    new_pairing: bool,
    /// `OPEN_PAIRING`.
    open_pairing: bool,
}

impl Flags {
    /// `args`: without the program's name. `var`: a variable of the environment.
    fn read(args: &[String], var: impl Fn(&str) -> Option<String>) -> Flags {
        let on = |name: &str| args.iter().any(|a| a == name);
        let value = |name: &str| {
            let i = args.iter().position(|a| a == name)?;
            args.get(i + 1).cloned()
        };
        Flags {
            site: value("--site"),
            dirs: paths::DirFlags {
                data: value("--data-dir").map(PathBuf::from),
                cache: value("--cache-dir").map(PathBuf::from),
                keep: value("--keep-dir").map(PathBuf::from),
            },
            cache_limit: value("--cache-limit"),
            no_cache: on("--no-cache"),
            lan: on("--lan"),
            share: on("--share"),
            no_open: on("--no-open"),
            autostart: on("--autostart"),
            background: on("--background"),
            resume: var(RESUME).and_then(|s| settings::parse_resume(&s)),
            new_pairing: var(NEW_PAIRING).is_some(),
            open_pairing: var(OPEN_PAIRING).is_some(),
        }
    }
}

/// The address other devices on the LAN would use to reach us (UDP "connect" sends nothing).
/// Opens the pairing link in the default browser. Failure is fine: the link is printed too.
fn open_page(link: &str) {
    let _ = browser::open(link);
}

pub(crate) fn lan_ip() -> Option<std::net::IpAddr> {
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
    /// `token` is a new one (`POST /pairing/rotate`).
    new_pairing: bool,
    /// The new process opens its pairing link.
    open: bool,
}

/// After a restart: only for a new token, and not when the door (`door.rs`) was open. Browsers here find that
/// token by themselves then: no tab nobody asked for.
fn opens_tab(new_token: bool, door_was_open: bool) -> bool {
    new_token && !door_was_open
}

/// What a run must not let go of before its runtime, and so every task and open file, has ended: another
/// run on the same data directory begins as soon as it is free.
#[derive(Default)]
struct Held {
    lock: Option<std::fs::File>,
    index: Option<Arc<store::IndexFile>>,
    /// In an app: the API's port, kept through a restart until the next run listens on it (`listen_on`), and
    /// after a failure until the app has put the page away.
    #[cfg(unix)]
    port: Option<std::os::fd::OwnedFd>,
}

impl Held {
    /// The index and the lock; not the port.
    fn free(&mut self) {
        // a save the shutdown did not wait for must not land on the next run's index
        if let Some(i) = self.index.take() {
            i.stop();
        }
        self.lock = None;
    }

    #[cfg(unix)]
    fn keep_port(&mut self, l: &tokio::net::TcpListener) {
        use std::os::fd::AsFd;
        match l.as_fd().try_clone_to_owned() {
            Ok(p) => self.port = Some(p),
            Err(e) => elogln!("The port cannot be kept through a restart or a failure: {e}"),
        }
    }

    #[cfg(unix)]
    fn free_port(&mut self) {
        self.port = None;
    }

    #[cfg(not(unix))]
    fn free_port(&mut self) {}

    #[cfg(not(unix))]
    fn keep_port(&mut self, _: &tokio::net::TcpListener) {}

    /// The program's run is over: only a restart keeps the lock until the runtime has ended. A bridge started
    /// right after a quit gets the directory at once.
    fn after_run<E>(&mut self, r: &Result<Option<Restart>, E>) {
        if !matches!(r, Ok(Some(_))) {
            self.lock = None;
        }
    }
}

/// Compiled as the released program, which has no app around it: what only an app needs (`Start::host`) is
/// then left out of the file. Cargo names a program to the compiler, a library never.
const PROGRAM: bool = option_env!("CARGO_BIN_NAME").is_some() && !cfg!(test);

/// How `run` is started: as the program, or inside an app (`host`).
struct Start<'a> {
    state: install::State,
    install_target: Option<PathBuf>,
    exe: PathBuf,
    flags: Flags,
    host: Option<&'a host::Link>,
}

/// `None` in the program, known when it is compiled.
#[inline(always)]
fn app_only<T>(host: Option<T>) -> Option<T> {
    if PROGRAM {
        None
    } else {
        host
    }
}

impl<'a> Start<'a> {
    fn embedded(link: &'a host::Link, flags: Flags) -> Start<'a> {
        Start {
            state: install::State::Embedded,
            install_target: None,
            exe: PathBuf::new(),
            flags,
            host: Some(link),
        }
    }
}

/// Set only by a restart: the port and token (`settings::parse_resume`).
const RESUME: &str = "MOTE_RESUME";
/// Set only by a restart after `POST /pairing/rotate`: the token is a new one.
const NEW_PAIRING: &str = "MOTE_NEW_PAIRING";
/// Set only by such a restart: open the new pairing link (`opens_tab`).
const OPEN_PAIRING: &str = "MOTE_OPEN_PAIRING";
const HANDED_OVER: [&str; 3] = [RESUME, NEW_PAIRING, OPEN_PAIRING];

/// What a restart handed over is for this process only: the browser it opens, and a bridge somebody starts from
/// there, must not have it. Only while there is one thread: others may read the environment.
fn forget_handed_over() {
    for name in HANDED_OVER {
        std::env::remove_var(name);
    }
}

/// The process id of a bridge holding this data directory's lock, if one runs (0: unknown).
/// Opens an existing lock file only; creates nothing.
fn running_bridge(data: &Path) -> Option<u32> {
    let f = std::fs::OpenOptions::new()
        .write(true)
        .open(data.join("lock"))
        .ok()?;
    if f.try_lock().is_ok() {
        return None; // dropped at once: nobody holds it
    }
    Some(
        std::fs::read_to_string(data.join(paths::PID_FILE))
            .ok()
            .and_then(|s| paths::parse_pid(&s))
            .unwrap_or(0),
    )
}

/// What `mote-bridge` does, from its arguments to its end.
pub fn program() -> Result<(), String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--version" || a == "-V") {
        println!("{}", version_line());
        return Ok(());
    }
    if args.iter().any(|a| a == "--licenses") {
        licenses::print();
        return Ok(());
    }
    if let Err(why) = check_args(&args) {
        // main's own error goes to stderr only
        if let Some(data) = refusal_data(&paths::Env::current(), &args) {
            let restarted = std::env::var_os(RESUME).is_some();
            log_refusal(&data, &why, if restarted { 50 } else { 1 });
        }
        return Err(why);
    }
    let flags = Flags::read(&args, |k| {
        std::env::var_os(k).map(|v| v.to_string_lossy().into_owned())
    });
    forget_handed_over(); // from here on `flags` alone knows of the restart
    log::panic_hook();
    log::tap();
    // Before any runtime, socket or lock: the first run of a release build installs itself and
    // hands over, so only the installed copy ever listens (one firewall prompt, for one path).
    let env = paths::Env::current();
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let target = install::target(&env);
    let data = paths::resolve_dirs(
        &env,
        &paths::DirFlags {
            data: flags.dirs.data.clone(),
            ..Default::default()
        },
    )
    .ok()
    .map(|d| d.data);
    // `--no-install`: a program that is not there stays so
    let no_install_env = std::env::var_os("MOTE_NO_INSTALL").is_some();
    let alone = no_install_env || args.iter().any(|a| a == "--no-install");
    if let (Some(t), false) = (&target, alone) {
        install::repair(t);
    }
    let facts = install::Facts {
        debug: cfg!(debug_assertions),
        os: env.os,
        args: args.clone(),
        resume: flags.resume.is_some(),
        no_install_env,
        exe: exe.clone(),
        target: target.clone(),
        running_pid: data.as_deref().and_then(running_bridge),
    };
    let state = match install::decide(&facts) {
        install::Step::RunHere(s) => s,
        install::Step::Uninstall => return install::uninstall(&env, &exe, facts.running_pid),
        install::Step::Install => {
            let t = facts.target.clone().unwrap_or_default();
            let own = install::Version::own();
            match install_copy(&env, &exe, &t, data.as_deref()) {
                Ok(install::Placement::Keep(v)) => {
                    logln!("mote-bridge {v} is installed; starting that one.");
                    return install::hand_off(&t, &args);
                }
                Ok(install::Placement::CopyIn) => {
                    if let Some(pid) = facts.running_pid {
                        logln_at!(
                            &format!("mote-bridge {own} is installed. Another bridge (process {pid}) is still running: quit that one, then start the installed one."),
                            "{}",
                            switch_message(own, pid, &t)
                        );
                        std::thread::sleep(Duration::from_secs(10));
                        return Ok(());
                    }
                    logln_at!(
                        &format!(
                            "mote-bridge {own} is installed for this user; starting it there."
                        ),
                        "mote-bridge {own} is installed for this user at {}; starting it there.",
                        t.display()
                    );
                    return install::hand_off(&t, &args);
                }
                Ok(install::Placement::Unknown) => {
                    logln_at!(
                        "The installed bridge did not say its version, so it was left alone; running this one from here. To install again, run this one with --uninstall first.",
                        "The installed bridge at {} did not say its version, so it was left alone; running this one from here. To install again, run this one with --uninstall first.",
                        t.display()
                    );
                    install::State::Portable
                }
                Err(e) => {
                    logln!("Could not install the bridge ({e}); running it from here.");
                    install::State::Portable
                }
            }
        }
    };
    // A second copy started by hand while one runs: open the running bridge's pairing link.
    let plain = args.iter().all(|a| a == "--no-open" || a == "--autostart");
    if let (Some(pid), true, Some(d)) = (facts.running_pid, plain, data.as_deref()) {
        if let Some((port, token)) = pairing::load(d) {
            if flags.autostart {
                return Ok(());
            }
            let (site, _) = sites(flags.site, SITE, SITE_ALSO);
            let link = format!("{site}/#b={port}.{token}");
            logln!("A bridge is already running (process {pid}). Its pairing link:\n{link}");
            if !flags.no_open {
                open_page(&link);
            }
            return Ok(());
        }
    }
    if state == install::State::Installed {
        if let Some(t) = &target {
            install::tidy(t);
            // the program set aside by a swap may still be running for a moment (an update this run
            // has staged by then is left alone)
            let t = t.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(30));
                install::tidy(&t);
            });
        }
        #[cfg(windows)]
        if flags.autostart && !flags.background {
            // started at login from a console program: carry on without a window
            use std::os::windows::process::CommandExt;
            std::process::Command::new(&exe)
                .args(&args)
                .arg("--background")
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| e.to_string())?;
            return Ok(());
        }
    }
    let rt = tokio::runtime::Runtime::new().map_err(|e| e.to_string())?;
    let mut held = Held::default();
    let start = Start {
        state,
        install_target: target,
        exe,
        flags,
        host: None,
    };
    let restart = rt.block_on(run(start, &mut held));
    held.after_run(&restart);
    // every task (housekeeping, librqbit's own, open file handles) ends with the runtime, before the
    // data directory lock is released: the new process must never share the cache with this one
    rt.shutdown_timeout(Duration::from_secs(10));
    if let Err(e) = &restart {
        // main's own error goes to stderr only
        log::line(log::Level::Error, &format!("stopped: {e}"));
    }
    log::flush(Duration::from_secs(1));
    if let Some(r) = restart? {
        held.free();
        if let Err(e) = relaunch(&r) {
            // nothing else will say why the bridge did not come back
            log::line(log::Level::Error, &e);
            log::flush(Duration::from_secs(1));
            return Err(e);
        }
    }
    Ok(())
}

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// What to do when another bridge still runs after an install. It may run from another path, and a
/// restart from the page would start that path again, so: quit it, then start the installed one.
fn switch_message(v: install::Version, pid: u32, target: &Path) -> String {
    format!(
        "mote-bridge {v} is installed. Another bridge (process {pid}) is still running. To switch, quit that one (Ctrl+C in its window, or quit on the page's bridge view), then start {}",
        target.display()
    )
}

/// First run (or an older copy installed): copy in and start at login as saved (on unless the page
/// turned it off). One lock is held from asking the installed program its version to the swap.
fn install_copy(
    env: &paths::Env,
    exe: &Path,
    target: &Path,
    data: Option<&Path>,
) -> Result<install::Placement, String> {
    let _lock = install::lock(target)?;
    let there = target.exists();
    let installed = there.then(|| install::ask_version(target)).flatten();
    let place = install::placement(there, installed, install::Version::own());
    if place != install::Placement::CopyIn {
        return Ok(place);
    }
    install::copy_in(exe, target)?;
    let on = data
        .and_then(|d| std::fs::read(d.join(settings::FILE)).ok())
        .and_then(|b| settings::Settings::parse_file(&b).ok())
        .is_none_or(|s| s.autostart);
    if install::autostart_supported(env) {
        if let Err(e) = install::set_autostart(env, target, on) {
            logln!("Could not set start at login: {e}");
        }
    }
    Ok(place)
}

async fn run(start: Start<'_>, held: &mut Held) -> Result<Option<Restart>, String> {
    let Start {
        state,
        install_target,
        exe,
        flags,
        host,
    } = start;
    let (site, origins) = match app_only(host) {
        Some(h) => (h.site.clone(), vec![h.origin.clone()]),
        None => sites(flags.site.clone(), SITE, SITE_ALSO),
    };
    let resume = flags.resume.clone();
    let tmp = std::env::temp_dir();
    if app_only(host).is_none() {
        sweep_stale(&tmp);
    }
    let (dirs, persistent, limit, lock, held_by, record) =
        choose_dirs(&tmp, &flags, app_only(host).is_some()).await?;
    held.lock = lock;
    // a log only in our own data directory, like dht.json: none in a temporary run (and never in the
    // directory of the bridge that holds it)
    if persistent {
        log::start(&dirs.data);
    } else {
        log::none();
    }

    // before anything of ours but the log is written: from the next file on it is an existing installation
    if fresh(&dirs, persistent) {
        egress::ask_first(&dirs.data);
    }

    let locks = settings::Locks {
        lan: flags.lan,
        cache_limit: flags.cache_limit.is_some(),
        autostart: state != install::State::Installed,
    };
    let mut saved = if persistent {
        settings::load(&dirs.data, api::now())
    } else {
        None
    };
    let has_door = door::HERE && persistent && PROGRAM && app_only(host).is_none();
    #[cfg(any(windows, target_os = "linux"))]
    let has_door = has_door
        && hello::possible(
            state == install::State::Dev,
            &origins,
            owner::ordinary_user(),
        );
    let door = has_door.then(|| door::Door::load(&dirs.data, saved.is_some(), api::now()));
    let mut s = saved.clone().unwrap_or_default();
    // the phone's storage may be small, and nearly full
    let cache_default =
        app_only(host).map_or(cache::DEFAULT_CACHE_LIMIT, |h| h.cache_default(&dirs.cache));
    let limit = if app_only(host).is_some() {
        cache_default
    } else {
        limit
    };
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

    if state == install::State::Installed && persistent {
        // the start-at-login entry follows the saved setting (someone may have removed it by hand)
        let env = paths::Env::current();
        if let Some(t) = &install_target {
            if install::autostart_supported(&env) && install::autostart_on(&env, t) != s.autostart {
                if let Err(e) = install::set_autostart(&env, t, s.autostart) {
                    elogln!("start at login: {e}");
                }
            }
        }
    }

    // The pairing is remembered (pairing.json): the same token every start, and the same port when
    // it is free, so a page stays paired across logins. Read before the session starts: the
    // incoming port must not be the API's (`port_clash`), nor the share listener's.
    // In an app nothing is remembered: its token must never be on disk, and is another each start.
    let remember = persistent && app_only(host).is_none();
    let saved_pair = remember.then(|| pairing::load(&dirs.data)).flatten();
    let shares = persistent
        .then(|| {
            share::load_file(
                &dirs.data,
                share::FILE,
                api::now(),
                share::Shares::parse_file,
            )
        })
        .flatten();
    // before the session, whose torrents would otherwise run until somebody read what the owner asked for
    let place = egress::Place {
        dir: record,
        mine: persistent,
    };
    let record = place.load(api::now());
    let first = egress::first(&record, egress::HOLD).await;
    let pin = egress::pin_of(&record).await;
    let gate = egress::Gate::start(record, place, first, pin, &s);
    // before the first load, and at every start: in the app the next one is in the same process
    trackers::set_proxied(gate.proxied());
    if gate.closed() {
        log::line(log::Level::Warn, egress::said(&gate.now().way));
    }
    let listen = match listen_opts(&s, IpAddr::V6(Ipv6Addr::UNSPECIFIED)) {
        Some(o) => {
            let port = o.listen_addr.port();
            let api_port = resume
                .as_ref()
                .or(saved_pair.as_ref())
                .map_or(0, |(p, _)| *p);
            let share_port = shares
                .as_ref()
                .and_then(|s| s.port)
                .unwrap_or(share::DEFAULT_PORT);
            let why = match settings::port_clash(port, api_port, share_port) {
                Some(m) => Err(m.to_string()),
                // after a restart the previous process may still be releasing it
                None => probe_port(port, if resume.is_some() { 5 } else { 1 }).await,
            };
            match why {
                Ok(()) => Some(o),
                Err(e) => {
                    log::line(log::Level::Warn, &incoming_warn(port, &e));
                    None
                }
            }
        }
        None => None,
    };

    // Once, before librqbit opens anything: the peer limit is sized from what this leaves after
    // the files the library's torrents will hold (and the listener's sockets).
    let store = store::Store::new(dirs.clone(), persistent, limit);
    held.index = Some(store.file.clone());
    let library = persistent
        .then(|| library::Library::open(&dirs.data, api::now()))
        .and_then(|r| r.map_err(|e| elogln!("library: {e}")).ok());
    store.take_old_marks(api::now(), |h| library.as_ref()?.one(h));
    let files = library_files(&store.index.lock().unwrap());
    let open = raise_nofile();
    let reserve = listener_files(listen.is_some());
    let peers = peer_limit(running.peer_limit, open.limit(), files + reserve);
    log::line(
        log::Level::Info,
        &start_line(
            persistent,
            limit,
            &running,
            &locks,
            state,
            resume.is_some(),
            peers,
        ),
    );
    if let Some(l) = files_line(&open, running.peer_limit, files, reserve) {
        let level = if open.failed() {
            log::Level::Warn
        } else {
            log::Level::Info
        };
        log::line(level, &l);
    }
    let dht_file = dht_state(&dirs.data, persistent, api::now());
    let made = gate.engine();
    let dht_file = dht_file
        .filter(|_| made.opts.dht)
        .and_then(|f| dht_as_held(&dirs.data, f, made.held_to.as_ref()));
    let (session, fallback) = start_session(
        (&dirs.engine, &dirs.cache),
        persistent,
        dht_file,
        &s,
        made,
        peers,
        listen,
    )
    .await?;
    if let Some(l) = fallback {
        log::line(log::Level::Warn, &l);
    }
    let token: String = match (&resume, &saved_pair) {
        (Some((_, t)), _) | (None, Some((_, t))) => t.clone(),
        _ => pairing::new_token(),
    };
    let bind_ip: [u8; 4] = if lan { [0, 0, 0, 0] } else { [127, 0, 0, 1] };
    let shared = app_only(host).is_some();
    let listener = match (&resume, &saved_pair) {
        (Some((p, _)), _) => bind(bind_ip, Some(*p), 50, shared).await?,
        (None, Some((p, _))) => match bind(bind_ip, Some(*p), 1, shared).await {
            Ok(l) => l,
            Err(_) => bind(bind_ip, None, 1, shared).await?,
        },
        _ => bind(bind_ip, None, 1, shared).await?,
    };
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    if remember && saved_pair.as_ref() != Some(&(port, token.clone())) {
        if let Err(e) = pairing::save(&dirs.data, port, &token) {
            elogln!("pairing: could not save it ({e}); the page pairs again next start");
        }
    }
    if let Some(h) = app_only(host) {
        held.keep_port(&listener);
        h.listening(port, &token);
    }

    let mut nearby = persistent.then(|| load_nearby(&dirs.data)).flatten();
    if let Some(saved) = &mut saved {
        settle_links(&dirs.data, saved, nearby.as_mut());
        s.from_motes = saved.from_motes;
        running.from_motes = saved.from_motes;
    }
    let wants = (nearby.is_some() && !cfg!(target_os = "android"))
        .then(|| want_host::Host::load(&dirs.data, api::now()))
        .flatten()
        .map(Arc::new);
    let instep = (nearby.is_some() && library.is_some())
        .then(|| Arc::new(instep_run::Steps::load(&dirs.data, api::now())));
    let told = nearby
        .as_ref()
        .and_then(|_| nudge::Nudges::load(&dirs.data, api::now()))
        .map(Arc::new);
    let app = Arc::new(App {
        #[cfg(feature = "networks")]
        net: net::start(net::slots().await, &gate, &dirs, persistent),
        session: session.clone(),
        token: token.clone(),
        port,
        site_port: origins[0].rsplit(':').next().and_then(|p| p.parse().ok()),
        origins,
        device: app_only(host).and_then(|h| h.device.clone()),
        cache_default,
        limit_due: Mutex::default(),
        lan,
        seen: AtomicU64::new(api::now()),
        tv_waits: Default::default(),
        store,
        space: persistent.then(|| {
            let count = app_only(host).is_some_and(|h| h.limit_follows());
            let s = space::Space::new(&dirs.cache, &dirs.keep, count);
            s.refresh(std::time::Instant::now());
            s
        }),
        peers,
        library,
        plugins: persistent
            .then(|| plugins::Plugins::open(&dirs.data))
            .and_then(|r| r.map_err(|e| elogln!("plugins: {e}")).ok()),
        fetch_slots: tokio::sync::Semaphore::new(netguard::MAX_IN_FLIGHT),
        ssdp_slot: tokio::sync::Semaphore::new(1),
        renderers: Mutex::default(),
        tickets: Mutex::default(),
        site: site.clone(),
        started: api::now(),
        fetch_on: AtomicBool::new(s.fetch),
        discover_on: AtomicBool::new(s.discover),
        settings: saved.map(Mutex::new),
        door: door.map(Mutex::new),
        door_op: Default::default(),
        held_by,
        running: Mutex::new(running),
        locks,
        restart: tokio::sync::Notify::new(),
        shares: shares.map(Mutex::new),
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
        reached: Mutex::default(),
        nearby: nearby.map(Mutex::new),
        wants,
        instep,
        told,
        asker: Default::default(),
        lender: Arc::default(),
        pull: Arc::new(relay_pull::Pull::new(s.plays_from_motes())),
        meet: Mutex::new(meet::Meet::new(s.meet)),
        keep: Mutex::default(),
        follow: Mutex::default(),
        nearby_task: Mutex::new(None),
        search_slot: tokio::sync::Semaphore::new(1),
        sweep: Mutex::default(),
        hearing: Mutex::default(),
        clock: std::time::Instant::now(),
        viewers: Mutex::default(),
        quit: tokio::sync::Notify::new(),
        install: state,
        install_target,
        exe,
        update: Mutex::default(),
        next_token: Mutex::new(None),
        level: tokio::sync::watch::Sender::new(downloads::Level::default()),
        pressure: Mutex::default(),
        gate: gate.clone(),
        finder: Default::default(),
        quiet: AtomicBool::new(false),
        stops: Default::default(),
        stop_resolves: tokio::sync::Notify::new(),
        downloads: Mutex::new(Arc::from(downloads::EMPTY)),
        stream_slots: Arc::new(tokio::sync::Semaphore::new(streams::STREAM_SLOTS)),
        peek_slots: Arc::new(tokio::sync::Semaphore::new(streams::PEEK_SLOTS)),
        tracklist: persistent
            .then(|| tracklist::open(&dirs.data, s.tracker_list, api::now()))
            .flatten(),
        incoming_reached: AtomicBool::new(false),
        peer_ids: std::hash::RandomState::new(),
        health: Arc::new(healthnet::Health::public(s.health, gate)),
    });
    tokio::spawn(egress::follow(app.clone(), resume.is_some()));
    egress::watch(&app.gate);
    tokio::spawn(egress::keep(app.clone()));
    #[cfg(feature = "networks")]
    tokio::spawn(net::api::run(app.clone()));
    tokio::spawn(store::follow_lenders(app.clone()));
    if persistent {
        // the list the file holds, before the start-up check of every tracker (which asks it first)
        tracklist::apply(&app);
        let after_proxy = match &app.tracklist {
            Some(l) => l.starts(trackers::proxied()).await,
            None => false,
        };
        // from before the first check, which asks nothing while the gate is closed
        let opens = app.gate.state();
        let checked = store::reconcile(&app).await;
        tokio::spawn(store::tracker_upkeep(
            app.clone(),
            checked,
            opens,
            after_proxy,
        ));
        tokio::spawn(tracklist::run(app.clone()));
    }

    let link = format!("{site}/#b={port}.{token}");
    if resume.is_some() {
        if flags.new_pairing {
            logln!("Restarted with a new pairing: pages paired before must pair again.");
        } else {
            logln!("Restarted by the page, which stays paired.");
        }
        #[cfg(unix)]
        if app_only(host).is_none() {
            logln!(
                "Ctrl+C no longer reaches this bridge from this terminal; stop it with: kill {}",
                std::process::id()
            );
        }
    }
    if lan && !locks.lan {
        logln!("LAN mode was turned on in the bridge settings (from the page).");
    }
    let open = flags.open_pairing || !(flags.no_open || flags.autostart);
    let quiet = flags.autostart || flags.background || app_only(host).is_some();
    if app_only(host).is_some() {
        // neither the port nor the link: they are the app's alone
        logln!("Mote bridge running in its app");
    } else {
        logln!(
            "Mote bridge running on {}:{port}\n{}",
            if lan { "0.0.0.0" } else { "127.0.0.1" },
            pairing_line(quiet, open, &link)
        );
    }
    if persistent {
        logln_at!(
            &format!("Cache limit {:.2} GB", limit as f64 / 1e9),
            "Cache: {} (limit {:.2} GB)\nKept files: {}\n(Ctrl+C to quit)",
            dirs.cache.display(),
            limit as f64 / 1e9,
            dirs.keep.display()
        );
    } else {
        logln!("(Ctrl+C to quit; downloaded data is deleted on exit)");
    }
    if lan {
        if let Some(ip) = api::lan_address() {
            let sp = app.site_port.map(|p| format!(":{p}")).unwrap_or_default();
            logln!(
                "{}",
                lan_line(quiet, &format!("http://{ip}{sp}/#b={port}.{token}"))
            );
        }
    }
    let saved_on = app.shares.as_ref().is_some_and(|s| s.lock().unwrap().on);
    if flags.share && app.shares.is_none() {
        logln!("\nCould not start sharing: it needs the bridge's data directory (not with --no-cache, or while another bridge uses it).");
    }
    let shares = share::start_on(flags.share, saved_on) && app.shares.is_some();
    // before anybody can ask, and before the runner: what is still the asked one's, and who may ask
    want_host::settle(&app, shares);
    instep_run::follow(&app);
    if shares {
        app.keep.lock().unwrap().share.want(true);
        api::open_sharing(&app, true).await;
    }
    // sharing opened the UDP port already, if it is on
    api::answer_udp(&app).await;
    if app.shares.is_some() || app.settings.is_some() {
        tokio::spawn(api::keep_up(app.clone()));
    }
    #[cfg(any(windows, target_os = "linux"))]
    {
        let (app, restarted) = (app.clone(), resume.is_some());
        tokio::spawn(async move { hello::follow(&app, restarted).await });
    }
    if open {
        open_page(&link);
    }

    // the listener is bound; before the first tick, which may move a keep file to the same part
    store::sweep_parts_at_start(app.clone()).await;
    tokio::spawn(store::housekeeping(app.clone()));
    tokio::spawn(store::asked::run(app.clone()));
    tokio::spawn(instep_run::run(app.clone()));
    nudge::start(&app);
    let server = axum::serve(
        listener,
        api::router(app.clone()).into_make_service_with_connect_info::<SocketAddr>(),
    );

    let mut restart = false;
    tokio::select! {
        r = server => { if let Err(e) = r { elogln!("server: {e}"); } }
        _ = asked_to_end(host) => {}
        _ = app.restart.notified() => { restart = true; logln!("Restarting…"); }
        _ = app.quit.notified() => { logln!("Quit from the page."); }
    }
    let door_was_open = app.door.as_ref().is_some_and(|d| d.lock().unwrap().close());
    if let Some(h) = app_only(host) {
        h.ending(restart);
    }
    // keep copies run without `ops`: told to stop, each ends within a block (1 MiB) and takes its
    // part away; the runtime's shutdown waits up to 10 s for their blocking tasks
    // (`shutdown_timeout`), and a part left (a copy already whole, one cut off) stays recorded for
    // the next start's sweep
    app.store.stop_copies();
    instep_run::save_at_exit(&app);
    if let Some(l) = &app.library {
        l.save();
    }
    store::pause_all(&app).await;
    session.stop().await;
    // librqbit writes its resume files only every 16 MiB and at the end, and its last write at
    // drop fails by now: the pieces since then are written here
    store::flush_at_exit(&app).await;
    store::save_at_exit(&app.store).await;
    if let Some(w) = &app.wants {
        w.save(&app.store);
    }
    // last, and after `pause_all`: from then on nothing of the networks begins again
    #[cfg(feature = "networks")]
    app.net.stop();
    if !persistent {
        let _ = std::fs::remove_dir_all(&dirs.cache);
    }
    if !restart {
        return Ok(None);
    }
    // the path read once at start: after an update swapped the file, this is the new program; on
    // Linux /proc/self/exe would now say "(deleted)"
    // it stays set until the process ends: connections still live, and `door_put` looks at it
    let next = app.next_token.lock().unwrap().clone();
    Ok(Some(Restart {
        exe: app.exe.clone(),
        port,
        new_pairing: next.is_some(),
        open: opens_tab(next.is_some(), door_was_open),
        token: next.unwrap_or(token),
    }))
}

/// `<data>/nearby.json`, with an install id made on the first start.
fn load_nearby(data: &Path) -> Option<nearby::Nearby> {
    let mut d = share::load_file(data, nearby::FILE, api::now(), nearby::Data::parse_file)?;
    // the bridge's own clock starts right after this
    let over = d.settle((0, api::now()), true);
    let (mut n, fresh) = nearby::Nearby::new(d)
        .map_err(|e| elogln!("nearby: {e}"))
        .ok()?;
    if fresh {
        if let Err(e) = pairing::save_private(data, nearby::FILE, &n.data.file_bytes()) {
            elogln!("nearby: could not save {} ({e})", nearby::FILE);
        }
    }
    n.unsaved = over;
    Some(n)
}

/// What a start owes a data directory once, before anything reads it. Nobody chose whether to play from other Motes: on, but off where
/// bridges are linked already, for which an update changes nothing. And the old `sharePlugins`, if on, becomes `plugins` of the
/// pairs there are; `nearby.json` is saved first, so none of them loses it.
fn settle_links(data: &Path, saved: &mut settings::Settings, nearby: Option<&mut nearby::Nearby>) {
    let Some(n) = nearby else {
        saved.from_motes.get_or_insert(false); // nobody knows with whom; tried again at the next start
        return;
    };
    let was = saved.clone();
    let linked = !n.data.pairs.is_empty() || !n.data.hosts.is_empty();
    saved.from_motes.get_or_insert(!linked);
    if saved.share_plugins {
        let save = |d: &nearby::Data| pairing::save_private(data, nearby::FILE, &d.file_bytes());
        match n.set_plugins(None, true, save) {
            Ok(_) => saved.share_plugins = false,
            Err(e) => elogln!("nearby: could not save {} ({e})", nearby::FILE),
        }
    }
    if *saved != was {
        if let Err(e) = settings::save(data, saved) {
            elogln!("settings: could not save {} ({e})", settings::FILE);
        }
    }
}

/// What a log needs to read on its own: version and the settings in effect (no secrets). No
/// directory: the log is a file people send, and the console's start lines name them.
/// `peers`: the peer limit in effect (`peer_limit`), not the setting.
#[allow(clippy::too_many_arguments)] // one line of many facts, each passed as it is
fn start_line(
    persistent: bool,
    limit: u64,
    s: &settings::Settings,
    locks: &settings::Locks,
    state: install::State,
    resumed: bool,
    peers: usize,
) -> String {
    let opt = |v: Option<u64>| v.map_or("none".to_string(), |n| n.to_string());
    format!(
        "mote-bridge {} starting ({}, {:?}{}{}): cache limit {}; lan {}, dht {}, local discovery {}, upload {}, incoming {}, peer limit {}, down limit {}, up limit {}, fetch {}, discover {}, start at login {}",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        state,
        if persistent { "" } else { ", temporary" },
        if resumed { ", restarted" } else { "" },
        if locks.cache_limit { format!("{limit} (--cache-limit)") } else { limit.to_string() },
        s.lan,
        s.dht,
        s.local_discovery,
        s.upload,
        if s.incoming { format!("true (port {})", s.peer_port()) } else { "false".into() },
        peers,
        opt(s.down_limit),
        opt(s.up_limit),
        s.fetch,
        s.discover,
        s.autostart,
    )
}

/// The pairing outlives this run, and what a login start prints may end up in a log someone else can
/// read: `quiet` (--autostart, --background) never prints a link.
fn pairing_line(quiet: bool, open: bool, link: &str) -> String {
    match (quiet, open) {
        (true, true) => "Opening its pairing link.".into(),
        (true, false) => {
            "Start mote-bridge again by hand to open its pairing link (not printed here).".into()
        }
        (false, true) => format!("Opening {link}"),
        (false, false) => format!("Pairing link: {link}"),
    }
}

fn lan_line(quiet: bool, link: &str) -> String {
    if quiet {
        return "LAN mode: devices on this network can use the bridge with its link.".into();
    }
    format!("\nLAN mode: anyone on this network who gets the link below can drive the bridge. Open it on your phone:\n  {link}")
}

/// The way to turn it off is named as the page names it (js/nav.js).
fn sharing_line(at: &str, links: usize) -> String {
    format!("\nSharing this bridge's list (names, file lists and magnet links; the files only to a bridge nearby you let play from here) at {at} ({links} links). To turn it off, open devices in the page and press pause sharing.")
}

/// Sharing is on and could not be opened: the only line until it is.
fn sharing_waits_line(why: &str) -> String {
    format!("\nSharing is on but cannot start yet: {why}. The bridge keeps trying.")
}

/// Sharing goes on at another address than the last line said.
fn sharing_moved_line(at: &str) -> String {
    format!("This computer's address changed: sharing is now at {at}. A link made before may name the old one.")
}

/// Start this same program again, from the same path, with the arguments it was started with
/// (never anything from the page) and the port and token, so the page stays paired (or, after a
/// new pairing, opens the new link).
fn relaunch(r: &Restart) -> Result<(), String> {
    let mut cmd = std::process::Command::new(&r.exe);
    cmd.args(std::env::args().skip(1).filter(|a| a != "--no-open"))
        .arg("--no-open")
        .env(RESUME, format!("{}.{}", r.port, r.token));
    for (name, set) in [(NEW_PAIRING, r.new_pairing), (OPEN_PAIRING, r.open)] {
        if set {
            cmd.env(name, "1");
        } else {
            cmd.env_remove(name);
        }
    }
    #[cfg(windows)]
    if std::env::args().any(|a| a == "--background") {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.spawn().map_err(|e| format!("restart: {e}"))?;
    Ok(())
}

/// The API's listener on a port of the OS's choosing, or on a given one (`tries` times, 200 ms
/// apart: after a restart the previous process may still be releasing it).
async fn bind(
    ip: [u8; 4],
    port: Option<u16>,
    tries: u32,
    shared: bool,
) -> Result<tokio::net::TcpListener, String> {
    let mut tries = tries.max(1);
    loop {
        match listen_on(SocketAddr::from((ip, port.unwrap_or(0))), shared).await {
            Ok(l) => return Ok(l),
            Err(e) if tries <= 1 => return Err(e.to_string()),
            Err(_) => {
                tries -= 1;
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        }
    }
}

/// `shared` (in an app): while the port is still held from before a restart. The system allows that only
/// to the same user, which on Android is the same app.
async fn listen_on(at: SocketAddr, shared: bool) -> std::io::Result<tokio::net::TcpListener> {
    #[cfg(unix)]
    if shared && !PROGRAM {
        let s = tokio::net::TcpSocket::new_v4()?;
        s.set_reuseaddr(true)?;
        s.set_reuseport(true)?;
        s.bind(at)?;
        return s.listen(1024);
    }
    let _ = shared;
    tokio::net::TcpListener::bind(at).await
}

/// Directories, whether they persist, the cache limit, and the lock that keeps a second
/// bridge out of them (a second bridge falls back to a private temp dir; `hosted`, in an app, it is an
/// error). Last: whose record of the gate counts, `record_dir` or the directory this bridge did not get.
#[allow(clippy::type_complexity)] // read once, in `run`
async fn choose_dirs(
    tmp: &Path,
    flags: &Flags,
    hosted: bool,
) -> Result<
    (
        paths::Dirs,
        bool,
        u64,
        Option<std::fs::File>,
        Option<u32>,
        Option<PathBuf>,
    ),
    String,
> {
    let limit = match &flags.cache_limit {
        Some(s) => paths::parse_size(s).ok_or(format!("--cache-limit: cannot read {s:?}"))?,
        None => cache::DEFAULT_CACHE_LIMIT,
    };
    let temp = || {
        let d = tmp.join(format!("mote-{}", std::process::id()));
        paths::Dirs {
            data: d.join(".meta"),
            cache: d.clone(),
            keep: d.join(".nokeep"),
            engine: d,
        }
    };
    let make = |d: &paths::Dirs| -> Result<(), String> {
        for p in [&d.data, &d.cache] {
            std::fs::create_dir_all(p).map_err(|e| format!("{}: {e}", p.display()))?;
        }
        Ok(())
    };
    if flags.no_cache {
        let d = temp();
        make(&d)?;
        let record = record_dir(&paths::Env::current(), &flags.dirs);
        return Ok((d, false, u64::MAX, None, None, record));
    }
    let mut dirs = paths::resolve_dirs(&paths::Env::current(), &flags.dirs)?;
    if hosted && !PROGRAM {
        dirs.engine = dirs.data.clone();
    }
    make(&dirs)?;
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dirs.data.join("lock"))
        .map_err(|e| e.to_string())?;
    // after a restart the previous process may hold the lock for a moment longer
    // (one successful try_lock only: on Windows a second lock through the same handle fails)
    let mut tries = if flags.resume.is_some() { 50 } else { 1 };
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
    if !locked && hosted && !PROGRAM {
        // a run beside the app's own list would look like an empty one
        return Err(host::IN_USE.into());
    }
    if !locked {
        let held_by = std::fs::read_to_string(dirs.data.join(paths::PID_FILE))
            .ok()
            .and_then(|s| paths::parse_pid(&s));
        let who = held_by
            .map(|p| format!(" (process {p})"))
            .unwrap_or_default();
        elogln_at!(
            &format!("Another bridge{who} is using this data directory; this one runs without a cache (temp dir, wiped on exit)."),
            "Another bridge{who} is using {}; this one runs without a cache (temp dir, wiped on exit). Close the other one, then restart this one.",
            dirs.data.display()
        );
        let d = temp();
        make(&d)?;
        return Ok((d, false, u64::MAX, None, held_by, Some(dirs.data)));
    }
    let _ = std::fs::write(
        dirs.data.join(paths::PID_FILE),
        std::process::id().to_string(),
    );
    let record = Some(dirs.data.clone());
    Ok((dirs, true, limit, Some(lock), None, record))
}

/// What a run leaves in its data directory. In an app there is never a `pairing.json`.
const OF_A_RUN: [&str; 15] = [
    pairing::FILE,
    settings::FILE,
    "index.json",
    "library.json",
    "torrents",
    "gate.json",
    "gate.held",
    "gate.stop",
    "gate.hint",
    DHT_FILE,
    tracklist::FILE,
    door::FILE,
    share::FILE,
    remotes::FILE,
    nearby::FILE,
];

/// Is this the first start of a new installation? Then the owner chooses how torrents connect before any does. Of one
/// that has been used nothing may be asked, so one file of a run is enough, and so is one that cannot be told.
/// Where the data directory alone is gone or another one, the engine's list brings the torrents back (`store::reconcile`),
/// and the folder for kept files is made with the first of them. That one is not read: macOS would ask the owner whether
/// Mote may look into the downloads. `kept`: the directories are this run's own and stay.
fn fresh(dirs: &paths::Dirs, kept: bool) -> bool {
    let not_there = |p: &Path| matches!(std::fs::symlink_metadata(p), Err(e) if e.kind() == std::io::ErrorKind::NotFound);
    let elsewhere = [
        dirs.engine.join(SESSION_DIR),
        dirs.cache.join(SESSION_DIR),
        dirs.keep.clone(),
    ];
    kept && OF_A_RUN.iter().all(|f| not_there(&dirs.data.join(f)))
        && elsewhere.iter().all(|p| not_there(p))
}

/// The directory whose record of the gate a run without a cache obeys: the one it would have used. `None` when the usual
/// one was never made. One that was named and is not there may be a drive that is away: its record cannot be read then.
fn record_dir(env: &paths::Env, flags: &paths::DirFlags) -> Option<PathBuf> {
    if let Some(d) = &flags.data {
        return Some(d.clone());
    }
    let d = paths::resolve_dirs(env, &paths::DirFlags::default())
        .ok()?
        .data;
    let never = matches!(std::fs::metadata(&d), Err(e) if e.kind() == std::io::ErrorKind::NotFound);
    (!never).then_some(d)
}

/// The DHT routing table librqbit keeps between starts (`<data>/dht.json`, dumped every 60 s), so
/// a restart does not begin with an empty table and slow first lookups. Only in our own data
/// directory, never librqbit's OS default; none in a temporary run (no data directory to keep).
/// Two bridges with their own data directories each keep their own. A file that is not JSON, or
/// cannot be read, is set aside (`dht.json.unusable-<time>`) and the table starts empty; if it
/// cannot be moved, the table is not kept in this run.
fn dht_state(data: &Path, persistent: bool, now: u64) -> Option<PathBuf> {
    if !persistent {
        return None;
    }
    let f = data.join(DHT_FILE);
    match std::fs::read(&f) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(f),
        // Held by another program, or no access: left alone, and not kept in this run.
        Err(e) => {
            elogln!("DHT: state not readable ({e}); not kept in this run");
            None
        }
        Ok(b) if serde_json::from_slice::<serde_json::Value>(&b).is_ok() => Some(f),
        Ok(_) => {
            let to = data.join(format!("{DHT_FILE}.unusable-{now}"));
            match std::fs::rename(&f, &to) {
                Ok(()) => {
                    elogln!("DHT: state not JSON; moved to {DHT_FILE}.unusable-{now}");
                    Some(f)
                }
                Err(e) => {
                    elogln!("DHT: state not JSON and not movable ({e}); not kept in this run");
                    None
                }
            }
        }
    }
}

/// Beside a DHT table that was last used under a VPN hold (`dht_as_held`): which one, as a hash.
const DHT_HELD: &str = "dht.held";

/// The node id and the port in a kept table are this computer's for every node it talks to. When a VPN hold was turned
/// on or off, or went to another VPN, since the table was last used, both are made anew, so that nobody can tell by them that the computer behind
/// the VPN is the one from before. The nodes it knows stay. What cannot be done costs the table, not this.
fn dht_as_held(data: &Path, table: PathBuf, held: Option<&egress::AdapterId>) -> Option<PathBuf> {
    let mark = data.join(DHT_HELD);
    let held = held.map(egress::AdapterId::hash);
    // one that cannot be read is no match
    let was = match std::fs::read(&mark) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        r => Some(r.unwrap_or_default()),
    };
    if was.as_deref() == held.as_ref().map(String::as_bytes) {
        return Some(table);
    }
    let renew = || -> std::io::Result<()> {
        match std::fs::read(&table) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            r => {
                let name = table
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or(DHT_FILE);
                pairing::save_private(data, name, &other_node(&r?)?)?;
            }
        }
        // last: broken off before it, the next start does all of it again
        match &held {
            Some(h) => pairing::save_private(data, DHT_HELD, h.as_bytes()),
            None => std::fs::remove_file(&mark),
        }
    };
    match renew() {
        Ok(()) => Some(table),
        Err(e) => {
            elogln!(
                "DHT: its identity could not be renewed ({e}); the table is not used in this run"
            );
            None
        }
    }
}

/// The table with another id and no port.
fn other_node(table: &[u8]) -> std::io::Result<Vec<u8>> {
    let mut v: serde_json::Value = serde_json::from_slice(table)?;
    let id: [u8; 20] = rand::random();
    let id: String = id.iter().map(|b| format!("{b:02x}")).collect();
    for t in ["table", "table_v6"] {
        if let Some(old) = v.get_mut(t).and_then(|t| t.get_mut("id")) {
            *old = serde_json::Value::from(id.clone());
        }
    }
    if let Some(a) = v.get_mut("addr") {
        *a = serde_json::Value::from("0.0.0.0:0");
    }
    Ok(serde_json::to_vec(&v)?)
}

/// What one start of librqbit's session is given: the kept DHT table, the incoming listener.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Try {
    dht: bool,
    listen: bool,
}

/// How a start that failed is tried again. A listener (`listen`: its port) that cannot be bound
/// fails librqbit's whole start ("error starting listeners", `is_listen_error`): never a reason to
/// fail the bridge or touch its session list, so that start is made again once without it, and the
/// run is outbound only (the second value: the line that says so). Any other failure keeps the
/// listener. A kept DHT table can make it fail for reasons of its own (librqbit binds the UDP port
/// it remembers, and another program may hold it): then without it (a random port; `dht.json` left
/// as it is). Only a start that fails without it is taken for an unreadable session list
/// (`<cache>/.session/session.json`), which is then set aside; the piece bitfields beside it stay
/// (`set_aside_plan`).
async fn start_with<T, F, Fut>(
    persistent: bool,
    dht_kept: bool,
    listen: Option<u16>,
    mut start: F,
    set_aside: impl FnOnce() -> Result<(), String>,
) -> Result<(T, Option<String>), String>
where
    F: FnMut(Try) -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    let mut said = None;
    let mut e = match start_once(&mut start, dht_kept, listen, &mut said).await {
        Ok(s) => return Ok((s, said)),
        Err(e) => e,
    };
    if dht_kept {
        match start_once(&mut start, false, listen, &mut said).await {
            Ok(s) => {
                elogln!(
                    "DHT: could not start with its kept state ({}); started without it",
                    log::no_paths(&e)
                );
                return Ok((s, said));
            }
            Err(e2) => e = e2,
        }
    }
    if !persistent {
        return Err(e);
    }
    elogln!(
        "cache: librqbit's session list unreadable ({}); setting it aside, piece bitfields kept",
        log::no_paths(&e)
    );
    set_aside()?;
    start_once(&mut start, false, listen, &mut said)
        .await
        .map(|s| (s, said))
}

/// One step of `start_with`: with the listener while `said` is empty, and again once without it
/// when the listener's own bind is what failed (`said` then holds the line, and later steps
/// start without it).
async fn start_once<T, F, Fut>(
    start: &mut F,
    dht: bool,
    listen: Option<u16>,
    said: &mut Option<String>,
) -> Result<T, String>
where
    F: FnMut(Try) -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    let on = listen.is_some() && said.is_none();
    match start(Try { dht, listen: on }).await {
        Err(e) if on && is_listen_error(&e) => {
            *said = listen.map(|p| incoming_warn(p, &e));
            start(Try { dht, listen: false }).await
        }
        r => r,
    }
}

/// Handshake checks librqbit runs at once for incoming connections before it stops accepting
/// (`max_pending_incoming_handshake_checks`; its default is 256). Each holds a socket and a 32 KiB
/// buffer for at most 10 s (15 s for a torrent that is still starting).
const INCOMING_PENDING: usize = 32;

/// The incoming listener (setting `incoming`, off by default): TCP only on `peerPort`, on `ip`
/// (every interface, `[::]`, in the bridge; 127.0.0.1 in tests). No uTP: librqbit-utp 0.7.0's
/// socket stops for good after one receive error (`socket.rs` `run_forever`), and Windows reports
/// an ICMP port unreachable as one. No UPnP or NAT-PMP: the owner forwards the port. The only way
/// `SessionOptions.listen` is set (a source scan in `store/` pins it).
fn listen_opts(s: &settings::Settings, ip: IpAddr) -> Option<ListenerOptions> {
    if !s.incoming {
        return None;
    }
    let port = s.peer_port();
    Some(ListenerOptions {
        mode: ListenerMode::TcpOnly,
        listen_addr: SocketAddr::new(ip, port),
        enable_upnp_port_forwarding: false,
        utp_opts: None,
        announce_port: Some(port),
        ipv4_only: false,
        max_pending_incoming_handshake_checks: INCOMING_PENDING,
    })
}

/// Whether nothing holds these addresses: each bound and let go at once. A check before the
/// session starts, so a busy port is reported plainly (its address and the OS's words); librqbit's
/// own bind failing anyway still leaves the run outbound only (`start_with`).
///
/// Bound only, never listening: the gate may be closed, and nobody is to be answered then. Asked also in such a start:
/// on Windows librqbit's own bind can succeed beside another program that has the port, and nobody would say so.
fn port_free(addrs: &[SocketAddr]) -> Result<(), String> {
    let bind = |a: &SocketAddr| {
        let s = match a {
            SocketAddr::V4(_) => tokio::net::TcpSocket::new_v4()?,
            SocketAddr::V6(_) => tokio::net::TcpSocket::new_v6()?,
        };
        // as `std` does for a listener: a port whose last connections are still closing is free
        #[cfg(unix)]
        s.set_reuseaddr(true)?;
        s.bind(*a)
    };
    for a in addrs {
        bind(a).map_err(|e| format!("{a}: {e}"))?;
    }
    Ok(())
}

/// `port_free` on every interface, IPv4 and IPv6, `tries` times 200 ms apart.
async fn probe_port(port: u16, tries: u32) -> Result<(), String> {
    let addrs = [
        SocketAddr::from(([0, 0, 0, 0], port)),
        SocketAddr::from((Ipv6Addr::UNSPECIFIED, port)),
    ];
    let mut tries = tries.max(1);
    loop {
        match port_free(&addrs) {
            Ok(()) => return Ok(()),
            Err(e) if tries <= 1 => return Err(e),
            Err(_) => {
                tries -= 1;
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
        }
    }
}

/// Whether a failed start is the listener's: librqbit binds it first in
/// `Session::new_with_opts`, and its failure carries this context (librqbit 9.1 `session.rs`).
fn is_listen_error(e: &str) -> bool {
    e.starts_with("error starting listeners")
}

/// The one line a run without its listener writes (at WARN).
fn incoming_warn(port: u16, why: &str) -> String {
    format!("Incoming: could not listen on port {port} ({why}); outbound only until the next start")
}

/// Open files the listener needs beside the peers: itself and every pending handshake check.
fn listener_files(listening: bool) -> u64 {
    if listening {
        INCOMING_PENDING as u64 + 1
    } else {
        0
    }
}

const DHT_FILE: &str = "dht.json";

/// librqbit's session list in `<cache>/.session`, and the temporary file it writes it through
/// (`session_persistence/json.rs`: `session.json.tmp`, then renamed).
const SESSION_FILES: [&str; 2] = ["session.json", "session.json.tmp"];

/// What to move when librqbit cannot start from `<cache>/.session` (a `session.json` torn by a
/// power cut, one entry it refuses): only the session list, never the `<hash>.bitv` piece
/// bitfields. librqbit finds a bitfield by info-hash when that torrent is added again
/// (`initializing.rs` `check` loads `<hash>.bitv` and checks a sample of it), so the index's
/// re-adds start from what was verified instead of hashing the whole cache. `<hash>.torrent`
/// files stay too: librqbit reads one only for an entry of `session.json`, and an add writes it
/// again. `names`: the directory's entries.
fn set_aside_plan(dir: &Path, names: &[String], now: u64) -> Vec<(PathBuf, PathBuf)> {
    SESSION_FILES
        .iter()
        .filter(|f| names.iter().any(|n| n == *f))
        .map(|f| (dir.join(f), dir.join(format!("{f}.unusable-{now}"))))
        .collect()
}

/// Set aside what `set_aside_plan` names. A `.session` that is not a directory is moved whole
/// (`.session.unusable-<time>`); nothing to move is an error (starting again would fail the same way).
fn set_aside_session(engine_dir: &Path, now: u64) -> Result<(), String> {
    let dir = engine_dir.join(SESSION_DIR);
    let meta = std::fs::metadata(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let moves = if meta.is_dir() {
        let names: Vec<String> = std::fs::read_dir(&dir)
            .map_err(|e| format!("{}: {e}", dir.display()))?
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        set_aside_plan(&dir, &names, now)
    } else {
        vec![(
            dir.clone(),
            engine_dir.join(format!("{SESSION_DIR}.unusable-{now}")),
        )]
    };
    if moves.is_empty() {
        return Err(format!("nothing to set aside in {}", dir.display()));
    }
    for (from, to) in moves {
        let name = |p: &Path| {
            p.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned()
        };
        std::fs::rename(&from, &to).map_err(|e| format!("{}: {e}", name(&from)))?;
        elogln!("cache: set aside {} as {}", name(&from), name(&to));
    }
    Ok(())
}

/// librqbit's blocking permits (`runtime_worker_threads`, default 8): one is held for the life of
/// every open file stream (`streaming.rs`), and the same pool runs the initial checks, every piece
/// write, bitfield flushes and each add. With 8, a few open streams and a check starved the writes,
/// and a play then waited in `add_torrent` while holding `ops`. The bridge caps its own streams
/// (`streams::STREAM_SLOTS`, `streams::PEEK_SLOTS`, `viewers::MAX_PREROLL_FILES`) well below this.
const BLOCKING_PERMITS: usize = 64;
/// Torrents librqbit checks at once (`concurrent_init_limit`, default 3); each holds a blocking
/// permit for the whole check.
const INIT_LIMIT: usize = 2;

/// How long a peer's TCP connect may take (librqbit's default is 10 s). It spans the first SYN and
/// its retransmits at about 1 s and 3 s; a peer that misses it is tried again after librqbit's
/// backoff. The handshake after it keeps librqbit's own 10 s.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(4);
/// Chunk requests (16 KiB each) kept outstanding per peer: 512 KiB, librqbit's default 128 (2 MiB).
/// librqbit gives a player's next piece to the next peer that asks, and that peer sends it after the
/// chunks already asked of it, so the piece a read waits on queues behind up to 2 MiB of other
/// pieces at one peer's rate. Measured on one real swarm within an hour (a 129 MB file of 128 KiB
/// pieces, 40-60 peers at 1-3 MB/s, a player reading at 1 MB/s from a fresh cache): the longest
/// wait of the read on one piece was 18, 25, 43 and 72 s with 128, and once for ever (see
/// `cache::counter_ran_ahead`); 7-37 s with 32 over 9 runs; 16 looked as good (3 runs).
/// Suggestive, not settled: one swarm, one piece size, few runs. It caps one peer at 32 x 16 KiB a
/// round trip, about 2.6 MB/s at 200 ms, for every torrent, so a torrent with few fast distant
/// seeds may fetch slower than with 128; fast seeds and 2-16 MiB pieces were never measured. Those
/// numbers are from stock librqbit. Kept with the patched one (`Cargo.toml`), whose real-swarm runs
/// all used it; what it costs there is in bridge/GAPS.md, "One piece holding a player".
pub(crate) const REQUEST_WINDOW: usize = 32;
/// Peers per torrent without a `peerLimit` setting.
pub(crate) const PEERS_DEFAULT: u64 = 250;
/// librqbit's own default: the most an unset `peerLimit` gives where the open-file budget binds,
/// so a low limit is never pushed harder than before 0.8.0.
const PEERS_BEFORE: u64 = 128;
/// Open files kept back for the bridge itself: streams, the log, HTTP, its own files.
const FD_RESERVE: u64 = 128;
/// Running torrents the open-file budget is shared between (a budget: nothing enforces it): 4 for
/// players, warm and keep, and beside them the hot starts (`viewers::MAX_PREROLL_TORRENTS`).
const FD_TORRENTS: u64 = 4 + viewers::MAX_PREROLL_TORRENTS as u64;
/// Fewest peers per torrent the budget gives, however low the limit.
const FD_FLOOR: u64 = 32;
/// The open-file limit assumed when it could be neither raised nor read (macOS's default for a
/// login item).
const FD_ASSUMED: u64 = 256;
/// A limit this high is none (`RLIM_INFINITY` and the like).
const FD_NO_LIMIT: u64 = 1 << 31;

/// The open-file limit at start (`open_files`).
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(not(unix), allow(dead_code))] // Windows has none of these
enum OpenFiles {
    /// Windows: no such limit.
    #[cfg_attr(unix, allow(dead_code))]
    NotHere,
    /// The soft limit after raising it.
    Raised(u64),
    /// The raise failed: the soft limit as it stands, and why.
    Kept(u64, String),
    /// The raise failed and the limit could not be read either: `FD_ASSUMED`, and why.
    Assumed(String),
}

impl OpenFiles {
    /// The limit peers are held to; `None` where none binds (Windows, or one too high to matter).
    fn limit(&self) -> Option<u64> {
        let n = match self {
            OpenFiles::NotHere => return None,
            OpenFiles::Raised(n) | OpenFiles::Kept(n, _) => *n,
            OpenFiles::Assumed(_) => FD_ASSUMED,
        };
        (n < FD_NO_LIMIT).then_some(n)
    }

    fn failed(&self) -> bool {
        matches!(self, OpenFiles::Kept(..) | OpenFiles::Assumed(_))
    }
}

/// What the raise came to; `current` (the soft limit as it stands) is asked only after a failure.
#[cfg_attr(not(unix), allow(dead_code))]
fn open_files(raised: Result<u64, String>, current: impl FnOnce() -> Option<u64>) -> OpenFiles {
    match raised {
        Ok(n) => OpenFiles::Raised(n),
        Err(e) => match current() {
            Some(n) => OpenFiles::Kept(n, e),
            None => OpenFiles::Assumed(e),
        },
    }
}

/// Files the library's torrents hold open. librqbit 9.1 opens every (non-padding) file of every
/// torrent in its session when it is added, restored and paused ones too, and holds it for the
/// torrent's life (`Session::add_torrent` -> `create_and_init`, `storage/filesystem/fs.rs` `init`,
/// `OpenedFile`, `TorrentStatePaused::files`). The index's count is an upper bound of that.
fn library_files(index: &cache::Index) -> u64 {
    index.torrents.values().map(|e| e.files.len() as u64).sum()
}

/// Peers per torrent the open files allow: what is left after the bridge's reserve and the
/// library's files, shared by `FD_TORRENTS`, at least `FD_FLOOR`. `None`: no limit binds.
fn peer_cap(nofile: Option<u64>, files: u64) -> Option<u64> {
    let n = nofile.filter(|&n| n < FD_NO_LIMIT)?;
    let left = n.saturating_sub(FD_RESERVE).saturating_sub(files);
    Some((left / FD_TORRENTS).max(FD_FLOOR))
}

/// Peers per torrent: the setting (`None`: `PEERS_DEFAULT`), never more than the open files allow
/// (`peer_cap`). Each connecting or live peer holds a socket, and librqbit's limit is per torrent.
/// Without a setting, a limit that binds gives at most librqbit's old 128.
/// `nofile`: the limit in force (`OpenFiles::limit`); `files`: `library_files`.
fn peer_limit(setting: Option<u64>, nofile: Option<u64>, files: u64) -> usize {
    let want = setting.unwrap_or(PEERS_DEFAULT);
    let Some(cap) = peer_cap(nofile, files) else {
        return want as usize;
    };
    let want = if setting.is_none() && cap < PEERS_DEFAULT {
        want.min(PEERS_BEFORE)
    } else {
        want
    };
    want.min(cap) as usize
}

/// What every peer connection uses, restored torrents and magnet lookups too.
fn peer_opts(_s: &settings::Settings) -> PeerConnectionOptions {
    PeerConnectionOptions {
        connect_timeout: Some(CONNECT_TIMEOUT),
        max_request_window: Some(REQUEST_WINDOW),
        ..Default::default()
    }
}

/// The open-file limit in force: raised on Unix to the hard limit (librqbit's helper, which also
/// respects macOS's per-process maximum), once, before the session starts; read as it stands if
/// that fails. Not called by tests: it changes the test process. Programs the bridge starts (the
/// browser opener, its own restart) inherit the raised limit.
#[cfg(unix)]
fn raise_nofile() -> OpenFiles {
    open_files(
        librqbit::try_increase_nofile_limit().map_err(|e| format!("{e:#}")),
        soft_nofile,
    )
}

/// The soft `RLIMIT_NOFILE` as it stands.
#[cfg(unix)]
#[allow(clippy::unnecessary_cast)] // rlim_t is u64 on some systems, not on all
fn soft_nofile() -> Option<u64> {
    // SAFETY: a zeroed rlimit is a valid value, and getrlimit only writes the struct it is given.
    let mut r: libc::rlimit = unsafe { std::mem::zeroed() };
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut r) } == 0 {
        Some(r.rlim_cur as u64)
    } else {
        None
    }
}

/// Windows has no such limit.
#[cfg(not(unix))]
fn raise_nofile() -> OpenFiles {
    OpenFiles::NotHere
}

/// The start's line about open files (none on Windows): the limit, and the peer limit when it cut
/// it, saying so when the library's own files are why it is at the floor. Numbers only.
/// `reserve`: other files held beside the library's (`listener_files`).
fn files_line(open: &OpenFiles, setting: Option<u64>, files: u64, reserve: u64) -> Option<String> {
    let head = match open {
        OpenFiles::NotHere => return None,
        OpenFiles::Raised(n) if *n >= FD_NO_LIMIT => "Files: no limit on open files".to_string(),
        OpenFiles::Raised(n) => format!("Files: this program may hold {n} open at once"),
        OpenFiles::Kept(n, e) if *n >= FD_NO_LIMIT => {
            format!("Files: could not raise the open-file limit ({e}); there is no limit")
        }
        OpenFiles::Kept(n, e) => {
            format!("Files: could not raise the open-file limit ({e}); it stays at {n}")
        }
        OpenFiles::Assumed(e) => format!(
            "Files: could not raise or read the open-file limit ({e}); assuming {FD_ASSUMED}"
        ),
    };
    let nofile = open.limit();
    let peers = peer_limit(setting, nofile, files + reserve) as u64;
    if peers >= setting.unwrap_or(PEERS_DEFAULT) {
        return Some(head);
    }
    let by_library = peer_cap(nofile, files + reserve) == Some(FD_FLOOR)
        && peer_cap(nofile, reserve).is_some_and(|c| c > FD_FLOOR);
    Some(if by_library {
        format!(
            "{head}; peers per torrent limited to {peers}, since the library's torrents keep {files} files open"
        )
    } else {
        format!("{head}; peers per torrent limited to {peers}")
    })
}

/// The ports the bridge itself has, or will have at the next start.
pub(crate) fn own_ports(app: &App) -> Vec<u16> {
    let mut own = vec![app.port, api::share_port_wanted(app)];
    own.push(app.running.lock().unwrap().peer_port());
    if let Some(s) = &app.settings {
        own.push(s.lock().unwrap().peer_port());
    }
    own
}

/// The session's options, from the settings in effect at start and what the gate makes of them (`made`; the session has
/// its handle from here alone). `dht_file`: the DHT table to keep,
/// if any (`dht_state`, and `None` for a start without it). `peers`: peers per torrent
/// (`peer_limit`). `listen`: `listen_opts`, or `None` (outbound only).
fn session_options(
    s: &settings::Settings,
    made: &egress::Made,
    engine_dir: &Path,
    persist: bool,
    dht_file: Option<PathBuf>,
    peers: usize,
    listen: Option<ListenerOptions>,
) -> SessionOptions {
    let bps = |v: Option<u64>| v.and_then(|n| NonZeroU32::new(n.min(u32::MAX as u64) as u32));
    let opts = &made.opts;
    let listen = listen.filter(|_| opts.listen);
    SessionOptions {
        way_out: Some(made.way_out.clone()),
        resolver: made.resolver.clone(),
        ipv4_only: opts.ipv4_only,
        // The DHT state only in our own data directory (`dht_state`): nothing outside our
        // directories, and two bridges with their own data directories can run side by side.
        dht: opts.dht.then(|| DhtSessionConfig {
            persistence: dht_file.map(|f| DhtPersistenceConfig {
                config_filename: Some(f),
                dump_interval: None,
            }),
            ..Default::default()
        }),
        disable_local_service_discovery: !opts.lsd,
        disable_upload: !s.upload,
        peer_limit: Some(peers),
        // TCP only, as librqbit's default; a shorter connect timeout. Behind a proxy all of it goes there.
        connect: Some(ConnectionOptions {
            proxy_url: opts.proxy.as_ref().map(egress::url),
            peer_opts: Some(peer_opts(s)),
            ..Default::default()
        }),
        ratelimits: LimitsConfig {
            download_bps: bps(s.down_limit),
            upload_bps: bps(s.up_limit),
        },
        // outbound only unless the owner turned incoming on: then `listen_opts`, TCP on one port
        listen,
        persistence: persist.then(|| SessionPersistenceConfig::Json {
            folder: Some(engine_dir.join(SESSION_DIR)),
        }),
        fastresume: persist,
        runtime_worker_threads: Some(BLOCKING_PERMITS),
        concurrent_init_limit: Some(INIT_LIMIT),
        ..Default::default()
    }
}

/// librqbit's own session file (torrent list + per-torrent piece bitfields, "fastresume")
/// lives in `<cache>/.session` (`Dirs::engine`), so a restart does not re-hash the whole cache. A session list it
/// cannot read is set aside rather than deleted; the index then re-adds what it knows. A listener
/// that cannot be bound leaves the run outbound only (`start_with`; the line to log at WARN).
async fn start_session(
    (engine_dir, cache_dir): (&Path, &Path),
    persistent: bool,
    dht_file: Option<PathBuf>,
    s: &settings::Settings,
    made: &egress::Made,
    peers: usize,
    listen: Option<ListenerOptions>,
) -> Result<(Arc<Session>, Option<String>), String> {
    let kept = dht_file.is_some() && made.opts.dht;
    let port = listen.as_ref().map(|o| o.listen_addr.port());
    start_with(
        persistent,
        kept,
        port,
        |t: Try| {
            let o = session_options(
                s,
                made,
                engine_dir,
                persistent,
                dht_file.clone().filter(|_| t.dht),
                peers,
                listen.clone().filter(|_| t.listen),
            );
            async move {
                Session::new_with_opts(cache_dir.to_path_buf(), o)
                    .await
                    .map_err(|e| format!("{e:#}"))
            }
        },
        || set_aside_session(engine_dir, api::now()),
    )
    .await
}

/// The app's word inside one, else the system's.
async fn asked_to_end(host: Option<&host::Link>) {
    match app_only(host) {
        Some(h) => h.stopped().await,
        None => shutdown().await,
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

#[cfg(test)]
mod tests {
    use super::*;

    /// The id and the port in the file are all that the engine takes up as its own (`PersistentDht::create`).
    #[test]
    fn a_hold_turned_on_or_off_or_to_another_vpn_makes_another_dht_node_of_us() {
        let d = std::env::temp_dir().join(format!("mote-dht-held-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let f = d.join(DHT_FILE);
        let vpn = |name: &str| egress::AdapterId {
            id: None,
            name: name.into(),
            descr: None,
            kind: egress::Kind::Tunnel,
        };
        let (one, two) = (vpn("Example VPN"), vpn("Other VPN"));
        let start = |held| dht_as_held(&d, f.clone(), held);
        let read = || -> serde_json::Value {
            serde_json::from_slice(&std::fs::read(&f).unwrap()).unwrap()
        };
        // no table yet, and no hold: nothing is written
        assert_eq!(start(None), Some(f.clone()));
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 0);

        let node = serde_json::json!({ "nodes": [{ "id": "bb", "addr": "192.0.2.1:6881" }] });
        let table = serde_json::json!({ "id": "aa", "size": 1, "buckets": node });
        let was = serde_json::json!({
            "addr": "0.0.0.0:40001", "table": table, "table_v6": table, "peer_store": null,
        });
        std::fs::write(&f, was.to_string()).unwrap();
        assert_eq!(start(None), Some(f.clone()));
        assert_eq!(read(), was, "as it was");
        let mut ids = vec![serde_json::json!("aa")];
        for held in [Some(&one), Some(&two), None] {
            assert_eq!(start(held), Some(f.clone()));
            let v = read();
            assert_eq!(
                (&v["addr"], &v["table"]["buckets"]),
                (&serde_json::json!("0.0.0.0:0"), &node)
            );
            let id = v["table"]["id"].clone();
            assert!(id.as_str().is_some_and(|s| s.len() == 40) && !ids.contains(&id));
            assert_eq!(v["table_v6"]["id"], id);
            ids.push(id);
            assert_eq!(start(held), Some(f.clone()));
            assert_eq!(read(), v, "a restart keeps it");
            let mark = std::fs::read_to_string(d.join(DHT_HELD)).unwrap_or_default();
            assert!(mark.is_empty() == held.is_none() && !mark.contains("VPN"));
        }
        // it cannot be written: the table stays out
        std::fs::create_dir(d.join("dht.held.tmp")).unwrap();
        std::fs::remove_file(&f).unwrap();
        assert_eq!(start(Some(&one)), None);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_flag_without_its_value_stops_the_start() {
        let of = |a: &str| check_args(&a.split(' ').map(str::to_string).collect::<Vec<_>>());
        for ok in [
            "",
            "--no-open --autostart",
            "--site http://127.0.0.1:8137",
            "--lan --site https://a.example/mote/?x=1 --no-open",
            "--data-dir /a --cache-dir /b --keep-dir /c",
            "--sitemap=x",
        ] {
            assert_eq!(of(ok), Ok(()), "{ok}");
        }
        for name in NEED_VALUE {
            for bad in ["", "=", "=https://a.example", " ", " --lan"] {
                let said = of(&format!("--no-open {name}{bad}"));
                assert!(said.is_err_and(|e| e.contains(name)), "{name}{bad}");
            }
        }
        // looked at before anything is installed, opened or listened on
        let code = include_str!("lib.rs");
        let start = code.split("pub fn program()").nth(1).unwrap();
        let at = |s: &str| start.find(s).unwrap();
        assert!(at("check_args(&args)") < at("return Err(why);"));
        assert!(at("return Err(why);") < at("Flags::read(&args"));
        assert!(at("return Err(why);") < at("install::target(&env)"));
        // and before there is a second thread
        assert!(at("Flags::read(&args") < at("forget_handed_over();"));
        // `--no-install` puts nothing back
        let before = start[..at("install::repair(t);")].trim_end();
        assert!(before.ends_with("if let (Some(t), false) = (&target, alone) {"));
        assert!(at("forget_handed_over();") < at("log::panic_hook();"));
    }

    #[test]
    fn a_refused_start_finds_the_log_it_would_have_had() {
        let tmp = std::env::temp_dir().join(format!("mote-refused-{}", std::process::id()));
        let (own, gone) = (tmp.join("own"), tmp.join("gone"));
        std::fs::create_dir_all(&own).unwrap();
        let env = paths::Env {
            os: paths::Os::Macos,
            home: Some(tmp.join("home")),
            vars: Default::default(),
            termux_storage: false,
        };
        let of = |a: &[&str]| {
            let a: Vec<_> = a.iter().map(|s| s.to_string()).collect();
            refusal_data(&env, &a)
        };
        let usual = paths::resolve_dirs(&env, &Default::default()).unwrap().data;
        // a refused start makes no folder, and leaves one alone that is not a bridge's
        assert_eq!(of(&["--site=x"]), None);
        assert!(!usual.exists());
        std::fs::create_dir_all(&usual).unwrap();
        std::fs::write(own.join("notes.txt"), "").unwrap();
        assert_eq!(of(&["--site=x"]), None);
        assert_eq!(of(&["--site=x", "--data-dir", own.to_str().unwrap()]), None);
        std::fs::write(usual.join("lock"), "").unwrap();
        std::fs::write(own.join("bridge.log"), "").unwrap();
        let path = |p: &Path| p.to_str().unwrap().to_string();
        assert_eq!(of(&["--site=x"]), Some(usual.clone()));
        assert_eq!(
            of(&["--site=x", "--data-dir", &path(&own)]),
            Some(own.clone())
        );
        // the folder's own flag is the wrong one
        for bad in [
            &["--data-dir"][..],
            &["--data-dir", ""],
            &["--data-dir", "--lan"],
            &["--data-dir=x"],
        ] {
            assert_eq!(of(bad), Some(usual.clone()), "{bad:?}");
        }
        // no log is wanted, no such folder, not a whole path
        assert_eq!(of(&["--site=x", "--no-cache"]), None);
        assert_eq!(of(&["--site=x", "--data-dir", &path(&gone)]), None);
        assert_eq!(of(&["--site=x", "--data-dir", "own"]), None);
        assert!(!gone.exists());
        std::fs::remove_dir_all(&tmp).unwrap();
    }

    /// This test program again as the start that is refused: a log belongs to a whole process.
    #[test]
    fn a_refused_start_is_said_in_the_log_unless_a_bridge_holds_the_folder() {
        const DIR: &str = "MOTE_TEST_REFUSED";
        let args = ["--site=https://secret.example/x".to_string()];
        if let Some(dir) = std::env::var_os(DIR) {
            log_refusal(Path::new(&dir), &check_args(&args).unwrap_err(), 2);
            return;
        }
        let dir = std::env::temp_dir().join(format!("mote-refusal-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let run = || {
            let out = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "--test-threads=1"])
                .arg("tests::a_refused_start_is_said_in_the_log_unless_a_bridge_holds_the_folder")
                .env(DIR, &dir)
                .output()
                .unwrap();
            let said = String::from_utf8_lossy(&out.stdout);
            assert!(out.status.success() && said.contains("1 passed"), "{said}");
            std::fs::read_to_string(dir.join("bridge.log")).ok()
        };
        let held = std::fs::File::create(dir.join("lock")).unwrap();
        held.try_lock().unwrap();
        assert_eq!(run(), None);
        drop(held);
        let log = run().unwrap();
        assert!(
            log.contains("not started: write --site and its value with a space between"),
            "{log}"
        );
        assert!(!log.contains("secret"), "{log}");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// This test program again as the restarted bridge, and from there as the browser it opens.
    #[test]
    fn what_a_restart_hands_over_goes_no_further() {
        const PART: &str = "MOTE_TEST_PART";
        let run = |part: &str, env: &[&str]| {
            let out = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "--test-threads=1"])
                .arg("tests::what_a_restart_hands_over_goes_no_further")
                .env(PART, part)
                .envs(env.iter().map(|k| (*k, "1")))
                .output()
                .unwrap();
            let said = String::from_utf8_lossy(&out.stdout);
            assert!(out.status.success() && said.contains("1 passed"), "{said}");
        };
        let there = || HANDED_OVER.map(|k| std::env::var_os(k).is_some());
        match std::env::var(PART).as_deref() {
            Ok("bridge") => {
                assert_eq!(there(), [true; 3]);
                forget_handed_over();
                run("browser", &[]);
            }
            Ok(_) => assert_eq!(there(), [false; 3]),
            Err(_) => run("bridge", &HANDED_OVER),
        }
    }

    /// The one place that reads the flags. A value is the word after its flag, whatever it is
    /// (`check_args` has refused a missing one where it matters).
    #[test]
    fn the_flags_of_a_start_are_read_once() {
        let of = |a: &str, env: &[(&str, &str)]| {
            let args: Vec<String> = a.split_whitespace().map(str::to_string).collect();
            let var = |k: &str| env.iter().find(|e| e.0 == k).map(|e| e.1.to_string());
            Flags::read(&args, var)
        };
        assert_eq!(of("", &[]), Flags::default());
        assert_eq!(of("--sitemap x --LAN --no-opens", &[]), Flags::default());
        let token = "0123456789abcdef0123456789abcdef";
        let resume = format!("50123.{token}");
        let all = of(
            "--site https://a.example --data-dir /d --cache-dir /c --keep-dir /k --cache-limit 5GB \
             --no-cache --lan --share --no-open --autostart --background",
            &[
                ("MOTE_RESUME", &resume),
                (NEW_PAIRING, "1"),
                (OPEN_PAIRING, "1"),
            ],
        );
        let want = Flags {
            site: Some("https://a.example".into()),
            dirs: paths::DirFlags {
                data: Some("/d".into()),
                cache: Some("/c".into()),
                keep: Some("/k".into()),
            },
            cache_limit: Some("5GB".into()),
            no_cache: true,
            lan: true,
            share: true,
            no_open: true,
            autostart: true,
            background: true,
            resume: Some((50123, token.into())),
            new_pairing: true,
            open_pairing: true,
        };
        assert_eq!(all, want);
        let quiet = of("", &[(NEW_PAIRING, "1")]);
        assert!(quiet.new_pairing && !quiet.open_pairing, "each for itself");
        // the first of two counts; the last word has nothing after it
        assert_eq!(of("--site a --site b", &[]).site.as_deref(), Some("a"));
        assert_eq!(of("--lan --cache-limit", &[]).cache_limit, None);
        assert_eq!(of("", &[("MOTE_RESUME", "nonsense")]).resume, None);
        // and nothing else looks at the command line, but the restart that hands it on
        let code = include_str!("lib.rs").split("mod tests {").next().unwrap();
        assert_eq!(code.matches("env::args()").count(), 3);
    }

    #[test]
    fn the_version_line_names_what_it_pairs_with() {
        let l = version_line();
        let start = format!("mote-bridge {} (pairs with ", env!("CARGO_PKG_VERSION"));
        assert!(
            l.starts_with(&start) && l.ends_with(')') && l.contains(SITE),
            "{l}"
        );
        assert!(SITE_ALSO.is_none_or(|a| l.contains(a)));
    }

    #[test]
    fn the_sharing_line_names_the_page_section_that_turns_it_off() {
        let l = sharing_line("192.168.1.5:6683", 2);
        assert!(l.contains("at 192.168.1.5:6683 (2 links)"));
        assert!(l.contains("open devices in the page and press pause sharing"));
        // the page's own labels
        let page = include_str!("../../js/devicespage.js");
        assert!(page.contains("title: 'devices'") && page.contains("pause: 'pause sharing'"));
    }

    #[test]
    fn the_lines_about_waiting_and_moving_say_what_and_no_secret() {
        let w = sharing_waits_line("port 6683 is in use");
        assert!(w.contains("port 6683 is in use") && w.contains("keeps trying"));
        let m = sharing_moved_line("192.168.1.31:6683 (this network)");
        assert!(m.contains("now at 192.168.1.31:6683"));
        for l in [w, m] {
            assert_eq!(log::redact(&l), l);
        }
    }

    /// Rule 9: the origins answered are the built-in page's and its second address's; with `--site`
    /// (a user's, or a fork's one built-in) exactly one.
    #[test]
    fn a_site_of_ones_own_is_the_only_one() {
        let (new, old) = ("https://mote.watch", "https://jaminb.github.io/mote");
        let of = |arg: Option<&str>, also| sites(arg.map(str::to_string), new, also);
        assert_eq!(
            of(None, Some(old)),
            (
                new.to_string(),
                vec![new.to_string(), "https://jaminb.github.io".to_string()]
            )
        );
        // the other way round: the second one is never the page that is opened
        assert_eq!(
            sites(None, old, Some(new)),
            (
                old.to_string(),
                vec!["https://jaminb.github.io".to_string(), new.to_string()]
            )
        );
        for also in [None, Some("")] {
            assert_eq!(of(None, also).1, [new], "a fork's: one");
        }
        for (arg, site, origin) in [
            (
                "http://127.0.0.1:8137",
                "http://127.0.0.1:8137",
                "http://127.0.0.1:8137",
            ),
            (
                "https://a.example/m/",
                "https://a.example/m",
                "https://a.example",
            ),
            ("a.example/m", "a.example/m", "https://a.example"),
            // one of the built-in ones named: the other goes too
            (new, new, new),
        ] {
            let got = of(Some(arg), Some(old));
            assert_eq!(got, (site.to_string(), vec![origin.to_string()]), "{arg}");
        }
    }

    #[test]
    fn a_login_start_never_prints_the_token() {
        let t = "0123456789abcdef0123456789abcdef";
        let link = format!("https://site.example/#b=50123.{t}");
        for open in [true, false] {
            assert!(!pairing_line(true, open, &link).contains(t));
            assert!(pairing_line(false, open, &link).contains(&link));
        }
        assert!(!lan_line(true, &link).contains(t));
        assert!(lan_line(false, &link).contains(&link));
    }

    #[test]
    fn the_dht_state_is_kept_only_in_our_data_directory() {
        let d = std::env::temp_dir().join(format!("mote-dht-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        // A temporary run (no data directory kept) keeps no table.
        assert_eq!(dht_state(&d, false, 7), None);
        // None yet, or a good one: under the data directory, left as it is.
        assert_eq!(dht_state(&d, true, 7), Some(d.join("dht.json")));
        std::fs::write(d.join("dht.json"), b"{\"addr\":\"0.0.0.0:1\"}").unwrap();
        assert_eq!(dht_state(&d, true, 7), Some(d.join("dht.json")));
        // A broken one is set aside, not fatal: the table starts empty in the same place.
        // (One that cannot be read at all, held by another program, is left alone: not kept.)
        std::fs::write(d.join("dht.json"), b"\x00not json").unwrap();
        assert_eq!(dht_state(&d, true, 7), Some(d.join("dht.json")));
        assert!(!d.join("dht.json").exists());
        assert_eq!(
            std::fs::read(d.join("dht.json.unusable-7")).unwrap(),
            b"\x00not json"
        );
        // A second bridge with its own data directory has its own file.
        let other = d.join("other");
        assert_eq!(dht_state(&other, true, 7), Some(other.join("dht.json")));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[tokio::test]
    async fn a_start_the_kept_dht_table_breaks_starts_without_it_and_keeps_the_session() {
        use std::cell::{Cell, RefCell};
        // The kept table's port is taken: only a start with it fails.
        let tries = RefCell::new(Vec::new());
        let aside = Cell::new(false);
        let r = start_with(
            true,
            true,
            None,
            |t: Try| {
                tries.borrow_mut().push(t.dht);
                assert!(!t.listen, "no listener asked for");
                async move {
                    if t.dht {
                        Err("port in use".to_string())
                    } else {
                        Ok(1)
                    }
                }
            },
            || {
                aside.set(true);
                Ok(())
            },
        )
        .await;
        assert_eq!(r, Ok((1, None)));
        assert_eq!(*tries.borrow(), [true, false]);
        assert!(!aside.get(), ".session is never touched for a DHT error");
        // A session that cannot be read: set aside only after a start without the table failed.
        let tries = RefCell::new(Vec::new());
        let r = start_with(
            true,
            true,
            None,
            |t: Try| {
                let n = tries.borrow().len();
                tries.borrow_mut().push(t.dht);
                async move {
                    if n < 2 {
                        Err("bad session".to_string())
                    } else {
                        Ok(2)
                    }
                }
            },
            || {
                aside.set(true);
                Ok(())
            },
        )
        .await;
        assert_eq!(r, Ok((2, None)));
        assert_eq!(*tries.borrow(), [true, false, false]);
        assert!(aside.get());
        // A temporary run (nothing kept) never sets anything aside.
        aside.set(false);
        let r: Result<(i32, _), String> = start_with(
            false,
            false,
            None,
            |_| async { Err("no".to_string()) },
            || {
                aside.set(true);
                Ok(())
            },
        )
        .await;
        assert!(r.is_err() && !aside.get());
    }

    /// Only librqbit's own listener error blames the listener: its bind comes first in
    /// `Session::new_with_opts`, under this context.
    #[test]
    fn only_the_listeners_own_error_blames_it() {
        for (e, yes) in [
            (
                "error starting listeners: error binding to [::]:6684: in use",
                true,
            ),
            ("error starting listeners", true),
            ("error initializing persistent DHT: in use", false),
            ("error initializing DHT: in use", false),
            (
                "error initializing session persistence store: bad json",
                false,
            ),
            (
                "error initializing JsonSessionPersistenceStore: denied",
                false,
            ),
            ("cache: error starting listeners", false),
            ("", false),
        ] {
            assert_eq!(is_listen_error(e), yes, "{e}");
        }
    }

    /// A start that fails for another reason keeps the listener through main's chain: the same
    /// tries as without it, no line blaming the port, and incoming still on where the run starts.
    #[tokio::test]
    async fn a_failure_that_is_not_the_listeners_keeps_it() {
        use std::cell::{Cell, RefCell};
        let t = |dht, listen| Try { dht, listen };
        // The kept DHT port is held: without the table it starts, listening.
        let tries = RefCell::new(Vec::new());
        let r = start_with(
            true,
            true,
            Some(6684),
            |x: Try| {
                tries.borrow_mut().push(x);
                async move {
                    if x.dht {
                        Err("error initializing persistent DHT: in use".to_string())
                    } else {
                        Ok(1)
                    }
                }
            },
            || unreachable!(),
        )
        .await;
        assert_eq!(r, Ok((1, None)), "no line blames the port");
        assert_eq!(*tries.borrow(), [t(true, true), t(false, true)]);
        // An unreadable session list: set aside, as on main, listening all the way.
        let aside = Cell::new(false);
        let tries = RefCell::new(Vec::new());
        let r = start_with(
            true,
            true,
            Some(6684),
            |x: Try| {
                tries.borrow_mut().push(x);
                let ok = aside.get();
                async move {
                    if ok {
                        Ok(2)
                    } else {
                        Err("error initializing session persistence store: bad".to_string())
                    }
                }
            },
            || {
                aside.set(true);
                Ok(())
            },
        )
        .await;
        assert_eq!(r, Ok((2, None)));
        assert_eq!(
            *tries.borrow(),
            [t(true, true), t(false, true), t(false, true)],
            "main's three tries, the listener kept"
        );
        // Without a kept table: one try, the set-aside, one more.
        let aside = Cell::new(false);
        let tries = RefCell::new(Vec::new());
        let r = start_with(
            true,
            false,
            Some(6684),
            |x: Try| {
                tries.borrow_mut().push(x);
                let ok = aside.get();
                async move {
                    if ok {
                        Ok(3)
                    } else {
                        Err("error initializing session persistence store: bad".to_string())
                    }
                }
            },
            || {
                aside.set(true);
                Ok(())
            },
        )
        .await;
        assert_eq!(r, Ok((3, None)));
        assert_eq!(*tries.borrow(), [t(false, true), t(false, true)]);
    }

    /// A listener that cannot be bound never fails the start and never costs the session list: the
    /// next start drops it, and the run is outbound only, saying so once.
    #[tokio::test]
    async fn a_listener_that_cannot_start_leaves_the_run_outbound_only() {
        use std::cell::{Cell, RefCell};
        let t = |dht, listen| Try { dht, listen };
        let aside = Cell::new(false);
        let set_aside = || {
            aside.set(true);
            Ok(())
        };
        // The port is taken: only a start with the listener fails.
        let tries = RefCell::new(Vec::new());
        let r = start_with(
            true,
            true,
            Some(6684),
            |x: Try| {
                tries.borrow_mut().push(x);
                async move {
                    if x.listen {
                        Err("error starting listeners: in use".to_string())
                    } else {
                        Ok(1)
                    }
                }
            },
            set_aside,
        )
        .await;
        assert_eq!(
            r,
            Ok((
                1,
                Some("Incoming: could not listen on port 6684 (error starting listeners: in use); outbound only until the next start".into())
            ))
        );
        assert_eq!(
            *tries.borrow(),
            [t(true, true), t(true, false)],
            "the kept DHT table stays"
        );
        assert!(!aside.get(), "nothing set aside for a listener");
        // It listens: one start, nothing said.
        let tries = RefCell::new(Vec::new());
        let r = start_with(
            true,
            true,
            Some(6684),
            |x: Try| {
                tries.borrow_mut().push(x);
                async { Ok(2) }
            },
            || unreachable!(),
        )
        .await;
        assert_eq!(r, Ok((2, None)));
        assert_eq!(*tries.borrow(), [t(true, true)]);
        // Fails both ways: the chain goes on as before, with the listener off, the line still said.
        let tries = RefCell::new(Vec::new());
        let r = start_with(
            true,
            true,
            Some(50000),
            |x: Try| {
                let n = tries.borrow().len();
                tries.borrow_mut().push(x);
                async move {
                    match n {
                        0 => Err("error starting listeners: no 0".to_string()),
                        1 | 2 => Err(format!("no {n}")),
                        _ => Ok(3),
                    }
                }
            },
            set_aside,
        )
        .await;
        let (v, said) = r.unwrap();
        assert_eq!(v, 3);
        assert!(said.unwrap().starts_with(
            "Incoming: could not listen on port 50000 (error starting listeners: no 0)"
        ));
        assert_eq!(
            *tries.borrow(),
            [
                t(true, true),
                t(true, false),
                t(false, false),
                t(false, false)
            ]
        );
        assert!(aside.get());
        // Without a kept table: the listener, then without it, then the session list.
        aside.set(false);
        let tries = RefCell::new(Vec::new());
        let r = start_with(
            true,
            false,
            Some(6684),
            |x: Try| {
                let n = tries.borrow().len();
                tries.borrow_mut().push(x);
                async move {
                    match n {
                        0 => Err("error starting listeners: in use".to_string()),
                        1 => Err("no".to_string()),
                        _ => Ok(4),
                    }
                }
            },
            set_aside,
        )
        .await;
        assert_eq!(r.unwrap().0, 4);
        assert_eq!(
            *tries.borrow(),
            [t(false, true), t(false, false), t(false, false)]
        );
        assert!(aside.get());
        // The kept DHT table fails first, then the listener: dropped there, once, and said.
        let tries = RefCell::new(Vec::new());
        let r = start_with(
            true,
            true,
            Some(6684),
            |x: Try| {
                tries.borrow_mut().push(x);
                async move {
                    if x.dht {
                        Err("error initializing persistent DHT: in use".to_string())
                    } else if x.listen {
                        Err("error starting listeners: in use".to_string())
                    } else {
                        Ok(5)
                    }
                }
            },
            || unreachable!(),
        )
        .await;
        let (v, said) = r.unwrap();
        assert_eq!(v, 5);
        assert!(said.unwrap().contains("(error starting listeners: in use)"));
        assert_eq!(
            *tries.borrow(),
            [t(true, true), t(false, true), t(false, false)]
        );
        // A temporary run: never set aside, and an error in the end.
        aside.set(false);
        let r: Result<(i32, _), String> = start_with(
            false,
            false,
            Some(6684),
            |_| async { Err("no".to_string()) },
            set_aside,
        )
        .await;
        assert!(r.is_err() && !aside.get());
    }

    #[test]
    fn the_listener_is_tcp_only_on_one_port_and_off_by_default() {
        let ip = IpAddr::V6(Ipv6Addr::UNSPECIFIED);
        let d = settings::Settings::default();
        assert!(listen_opts(&d, ip).is_none(), "off by default");
        let port_only = settings::Settings {
            peer_port: Some(50000),
            ..d.clone()
        };
        assert!(
            listen_opts(&port_only, ip).is_none(),
            "a port alone opens nothing"
        );
        for (port, want) in [(None, 6684), (Some(50000), 50000), (Some(1024), 1024)] {
            let s = settings::Settings {
                incoming: true,
                peer_port: port,
                ..d.clone()
            };
            let o = listen_opts(&s, ip).expect("on");
            assert!(matches!(o.mode, ListenerMode::TcpOnly), "{:?}", o.mode);
            assert_eq!(o.listen_addr, SocketAddr::new(ip, want));
            assert!(!o.enable_upnp_port_forwarding, "no UPnP");
            assert!(o.utp_opts.is_none());
            assert_eq!(o.announce_port, Some(want));
            assert!(!o.ipv4_only);
            assert_eq!(o.max_pending_incoming_handshake_checks, 32);
            // the address is the caller's: tests bind loopback only
            let lo = listen_opts(&s, IpAddr::from([127, 0, 0, 1])).unwrap();
            assert_eq!(lo.listen_addr, SocketAddr::from(([127, 0, 0, 1], want)));
            // and the session gets exactly that
            let so = session_options(
                &s,
                &direct(&s),
                Path::new("c"),
                true,
                None,
                250,
                Some(o.clone()),
            );
            let l = so.listen.expect("listening");
            assert_eq!(l.listen_addr, o.listen_addr);
            assert!(matches!(l.mode, ListenerMode::TcpOnly));
        }
        assert_eq!(
            incoming_warn(6684, "in use"),
            "Incoming: could not listen on port 6684 (in use); outbound only until the next start"
        );
        assert_eq!(
            log::redact(&incoming_warn(6684, "x")),
            incoming_warn(6684, "x")
        );
    }

    /// As in an app's restart, step by step. What still waited in the old listener is cut: a reset, not a
    /// free port.
    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn the_next_run_gets_the_port_without_a_free_moment() {
        use std::net::{TcpListener, TcpStream};
        let old = listen_on("127.0.0.1:0".parse().unwrap(), true)
            .await
            .unwrap();
        let a = old.local_addr().unwrap();
        let free = || TcpListener::bind(a).is_ok();
        let mut held = Held::default();
        held.keep_port(&old);
        drop(old);
        assert!(!free(), "between the two runs");
        let mut waits = TcpStream::connect(a).unwrap();
        waits
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        let new = listen_on(a, true).await.unwrap();
        assert!(!free(), "both listen");
        held.keep_port(&new);
        assert!(!free(), "the old one is gone");
        let cut = std::io::Read::read(&mut waits, &mut [0; 1]).unwrap_err();
        assert_eq!(cut.kind(), std::io::ErrorKind::ConnectionReset);
        let _next = TcpStream::connect(a).unwrap();
        new.accept().await.unwrap();
        drop(new);
        assert!(!free(), "kept for the run after");
        held.free_port();
        assert!(free());
    }

    #[test]
    fn a_held_port_is_not_free() {
        let held = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let a = held.local_addr().unwrap();
        assert!(port_free(&[a]).is_err());
        // every address must be free: one held is enough to refuse
        let other = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let b = other.local_addr().unwrap();
        drop(other);
        assert!(port_free(&[b, a]).is_err());
        drop(held);
        assert_eq!(port_free(&[a]), Ok(()));
        assert_eq!(port_free(&[a, b]), Ok(()));
        assert_eq!(port_free(&[]), Ok(()));
    }

    #[test]
    fn the_listener_has_its_files_kept_back() {
        assert_eq!((listener_files(false), listener_files(true)), (0, 33));
        // (32 + 1) / 6 fewer peers where the open files bind: 761 - 128 = 633 = 6 * 100 + 33
        assert_eq!(peer_limit(Some(500), Some(761), listener_files(false)), 105);
        assert_eq!(peer_limit(Some(500), Some(761), listener_files(true)), 100);
        assert_eq!(
            peer_limit(Some(500), Some(761), 600 + listener_files(true)),
            32
        );
        // no limit (Windows): nothing changes
        assert_eq!(peer_limit(None, None, listener_files(true)), 250);
        // the line says the library's files, the reserve kept apart
        assert_eq!(
            files_line(&OpenFiles::Raised(761), Some(500), 0, 33).unwrap(),
            "Files: this program may hold 761 open at once; peers per torrent limited to 100"
        );
        assert_eq!(
            files_line(&OpenFiles::Raised(1024), None, 800, 33).unwrap(),
            "Files: this program may hold 1024 open at once; peers per torrent limited to 32, since the library's torrents keep 800 files open"
        );
    }

    /// A real session listening on 127.0.0.1: an unknown torrent gets no answer at all.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_listening_session_answers_nothing_to_a_torrent_it_does_not_run() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let d = std::env::temp_dir().join(format!("mote-listen-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = free.local_addr().unwrap().port();
        drop(free);
        let s = settings::Settings {
            dht: false,
            local_discovery: false,
            incoming: true,
            peer_port: Some(port as u64),
            ..Default::default()
        };
        let listen = listen_opts(&s, IpAddr::from([127, 0, 0, 1]));
        let (session, said) = start_session((&d, &d), false, None, &s, &direct(&s), 50, listen)
            .await
            .unwrap();
        assert_eq!(said, None);
        assert_eq!(
            session.listen_addr(),
            Some(SocketAddr::from(([127, 0, 0, 1], port)))
        );
        assert_eq!(session.announce_port(), Some(port));
        let mut c = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        let mut hs = vec![19u8];
        hs.extend(b"BitTorrent protocol");
        hs.extend([0u8; 8]);
        hs.extend([0x5au8; 20]); // an info-hash no torrent here has
        hs.extend(b"-XX0000-000000000000");
        assert_eq!(hs.len(), 68);
        c.write_all(&hs).await.unwrap();
        let mut buf = [0u8; 68];
        let n = tokio::time::timeout(Duration::from_secs(20), c.read(&mut buf))
            .await
            .expect("closed, not left open")
            .unwrap_or(0);
        assert_eq!(n, 0, "no handshake back");
        session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A port another program holds: the real start goes on outbound only, and librqbit's session
    /// list is left as it was.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_held_port_starts_outbound_only_and_keeps_the_session_list() {
        let d = std::env::temp_dir().join(format!("mote-held-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let held = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = held.local_addr().unwrap().port();
        let s = settings::Settings {
            dht: false,
            local_discovery: false,
            incoming: true,
            peer_port: Some(port as u64),
            ..Default::default()
        };
        // a session list from an earlier run (no torrents)
        let dir = d.join(SESSION_DIR);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("session.json"), br#"{"torrents":{}}"#).unwrap();
        let listen = listen_opts(&s, IpAddr::from([127, 0, 0, 1]));
        let (session, said) = start_session((&d, &d), true, None, &s, &direct(&s), 50, listen)
            .await
            .unwrap();
        assert_eq!(session.listen_addr(), None, "outbound only");
        assert!(said
            .unwrap()
            .starts_with(&format!("Incoming: could not listen on port {port} (")));
        session.stop().await;
        drop(session);
        let names: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert!(names.iter().all(|n| !n.contains("unusable")), "{names:?}");
        assert!(std::fs::read_dir(&d).unwrap().all(|e| !e
            .unwrap()
            .file_name()
            .to_string_lossy()
            .contains("unusable")));
        let kept: serde_json::Value =
            serde_json::from_slice(&std::fs::read(dir.join("session.json")).unwrap()).unwrap();
        assert_eq!(
            kept,
            serde_json::json!({ "torrents": {} }),
            "session.json kept"
        );
        drop(held);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn only_the_session_list_is_set_aside() {
        let d = Path::new("c");
        let names: Vec<String> = [
            "session.json",
            "session.json.tmp",
            "08ada5a7a6183aae1e09d831df6748d566095a10.bitv",
            "08ada5a7a6183aae1e09d831df6748d566095a10.torrent",
            "session.json.unusable-3",
        ]
        .map(String::from)
        .to_vec();
        assert_eq!(
            set_aside_plan(d, &names, 7),
            vec![
                (d.join("session.json"), d.join("session.json.unusable-7")),
                (
                    d.join("session.json.tmp"),
                    d.join("session.json.tmp.unusable-7")
                ),
            ]
        );
        // Bitfields alone: nothing to move.
        assert!(set_aside_plan(d, &names[2..4], 7).is_empty());
    }

    #[tokio::test]
    async fn a_session_that_cannot_start_loses_its_list_and_keeps_its_bitfields() {
        let c = std::env::temp_dir().join(format!("mote-aside-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&c);
        let s = c.join(SESSION_DIR);
        std::fs::create_dir_all(&s).unwrap();
        let bitv = s.join("08ada5a7a6183aae1e09d831df6748d566095a10.bitv");
        let torrent = s.join("08ada5a7a6183aae1e09d831df6748d566095a10.torrent");
        std::fs::write(s.join("session.json"), b"{\"torrents\":{\"0\":").unwrap();
        std::fs::write(&bitv, [0xf0]).unwrap();
        std::fs::write(&torrent, b"d4:infod").unwrap();
        // Like librqbit: a session.json it cannot parse fails the start.
        let starts = std::cell::Cell::new(0);
        let r = start_with(
            true,
            false,
            None,
            |_| {
                starts.set(starts.get() + 1);
                let torn = s.join("session.json").exists();
                async move {
                    if torn {
                        Err("error deserializing session database".to_string())
                    } else {
                        Ok(())
                    }
                }
            },
            || set_aside_session(&c, 9),
        )
        .await;
        assert_eq!(r, Ok(((), None)));
        assert_eq!(starts.get(), 2);
        assert_eq!(std::fs::read(&bitv).unwrap(), [0xf0], "bitfield kept");
        assert!(torrent.exists());
        assert!(!s.join("session.json").exists());
        assert!(s.join("session.json.unusable-9").exists());
        assert!(
            !c.join(".session.unusable-9").exists(),
            "the directory stays"
        );
        // Nothing left to set aside: the start fails instead of trying the same again.
        assert!(set_aside_session(&c, 10).is_err());
        // A `.session` that is not a directory is moved whole.
        std::fs::remove_dir_all(&s).unwrap();
        std::fs::write(&s, b"x").unwrap();
        set_aside_session(&c, 11).unwrap();
        assert!(!s.exists() && c.join(".session.unusable-11").exists());
        let _ = std::fs::remove_dir_all(&c);
    }

    #[test]
    fn the_session_gets_enough_blocking_permits_for_the_streams_the_bridge_allows() {
        // Streams, peeks and pre-rolls each hold a permit for life, each check one: what is left runs the
        // piece writes, bitfield flushes and adds those reads wait for.
        const MARGIN: usize = 16;
        const {
            assert!(
                BLOCKING_PERMITS
                    >= streams::STREAM_SLOTS
                        + streams::PEEK_SLOTS
                        + viewers::MAX_PREROLL_FILES
                        + INIT_LIMIT
                        + MARGIN
            )
        };
        let s = settings::Settings::default();
        let o = session_options(&s, &direct(&s), Path::new("c"), true, None, 250, None);
        assert_eq!(o.runtime_worker_threads, Some(BLOCKING_PERMITS));
        assert_eq!(o.concurrent_init_limit, Some(INIT_LIMIT));
        assert!(o.listen.is_none(), "none by default");
        assert!(o.fastresume);
        assert!(matches!(
            o.persistence,
            Some(SessionPersistenceConfig::Json { folder: Some(ref f) }) if f == &Path::new("c").join(SESSION_DIR)
        ));
        // A temporary run keeps nothing; a kept DHT table only when given.
        let t = session_options(
            &s,
            &direct(&s),
            Path::new("c"),
            false,
            Some(PathBuf::from("d/dht.json")),
            250,
            None,
        );
        assert!(t.persistence.is_none() && !t.fastresume);
        let dht = t.dht.expect("dht on by default");
        assert_eq!(
            dht.persistence.and_then(|p| p.config_filename),
            Some(PathBuf::from("d/dht.json"))
        );
    }

    #[test]
    fn the_start_line_says_how_and_holds_no_secret_or_path() {
        let s = settings::Settings {
            peer_limit: Some(50),
            ..Default::default()
        };
        let locks = settings::Locks {
            lan: false,
            cache_limit: true,
            autostart: false,
        };
        // The limit in effect (40), not the setting (50).
        let l = start_line(true, 7, &s, &locks, install::State::Dev, true, 40);
        assert!(l.starts_with(&format!(
            "mote-bridge {} starting (",
            env!("CARGO_PKG_VERSION")
        )));
        for part in [
            "Dev, restarted): cache limit 7 (--cache-limit)",
            "incoming false, peer limit 40, down limit none",
            "dht true",
        ] {
            assert!(l.contains(part), "{part} in {l}");
        }
        assert!(
            start_line(false, 7, &s, &locks, install::State::Dev, false, 40)
                .contains("Dev, temporary)")
        );
        let on = settings::Settings {
            incoming: true,
            peer_port: Some(50000),
            ..s.clone()
        };
        let l = start_line(true, 7, &on, &locks, install::State::Dev, false, 40);
        assert!(
            l.contains("incoming true (port 50000), peer limit 40"),
            "{l}"
        );
        assert_eq!(log::redact(&l), l);
        // the log is a file people send: no directory of this machine (the console names them)
        for p in ["/d", "/c", "/k"] {
            assert!(!l.contains(p), "{p} in {l}");
        }
    }

    #[test]
    fn the_peer_limit_is_the_setting_within_the_open_file_budget() {
        // shared by the torrents that run: 4 for players, warm and keep, and the hot starts
        assert_eq!(FD_TORRENTS, 6);
        assert_eq!(FD_TORRENTS, 4 + viewers::MAX_PREROLL_TORRENTS as u64);
        for (setting, nofile, files, want) in [
            (None, None, 0, 250),
            (None, None, 100_000, 250),
            (None, Some(256), 0, 32),
            // Where the budget binds, an unset limit stays at librqbit's old 128.
            (None, Some(1024), 0, 128),
            (None, Some(1127), 0, 128),
            (None, Some(4096), 0, 250),
            (None, Some(1 << 20), 0, 250),
            (None, Some(0), 0, 32),
            (None, Some(100), 0, 32),
            (None, Some(128 + 6 * 32), 0, 32),
            (None, Some(128 + 6 * 33), 0, 33),
            // The library's files come off the budget first.
            (None, Some(1024), 600, 49),
            (None, Some(1024), 800, 32),
            (None, Some(65536), 600, 250),
            (None, Some(1024), 5000, 32),
            (None, Some(1024), u64::MAX, 32),
            // A limit that high is none.
            (None, Some(FD_NO_LIMIT), 5000, 250),
            (None, Some(u64::MAX), 0, 250),
            (Some(500), Some(u64::MAX), 0, 500),
            // An explicit setting is clamped to the budget (the floor still holds), never to 128.
            (Some(500), Some(1024), 0, 149),
            (Some(140), Some(1024), 0, 140),
            (Some(500), Some(1024), 600, 49),
            (Some(500), Some(256), 0, 32),
            (Some(500), Some(4096), 0, 500),
            (Some(500), None, 0, 500),
            (Some(5), Some(256), 0, 5),
            (Some(5), Some(0), 0, 5),
            (Some(100), Some(1024), 0, 100),
            (Some(settings::MIN_PEERS), None, 0, 5),
            (Some(settings::MAX_PEERS), None, 0, 500),
        ] {
            assert_eq!(
                peer_limit(setting, nofile, files),
                want,
                "{setting:?} {nofile:?} {files}"
            );
        }
        for n in [0, 1, 255, 256, 1023, 1024, 4095, u64::MAX] {
            for files in [0, 600, u64::MAX] {
                let p = peer_limit(None, Some(n), files) as u64;
                assert!((FD_FLOOR..=PEERS_DEFAULT).contains(&p), "{n} {files}");
            }
        }
    }

    #[test]
    fn the_library_files_are_counted_from_the_index() {
        let mut i = cache::Index::default();
        assert_eq!(library_files(&i), 0);
        let entry = |n: usize| {
            let mut e: cache::TorrentEntry = serde_json::from_value(serde_json::json!({
                "name": "x", "magnet": "magnet:?xt=urn:btih:00", "files": [], "lastUsed": 0, "added": 0
            }))
            .unwrap();
            e.files = (0..n)
                .map(|k| {
                    serde_json::from_value(
                        serde_json::json!({ "path": format!("x/{k}"), "length": 1 }),
                    )
                    .unwrap()
                })
                .collect();
            e
        };
        i.torrents.insert("a".into(), entry(1));
        i.torrents.insert("b".into(), entry(40));
        assert_eq!(library_files(&i), 41);
    }

    #[test]
    fn a_failed_raise_reads_the_limit_as_it_stands_then_assumes() {
        let never = || -> Option<u64> { panic!("read only after a failure") };
        assert_eq!(open_files(Ok(4096), never), OpenFiles::Raised(4096));
        assert_eq!(
            open_files(Err("denied".into()), || Some(1024)),
            OpenFiles::Kept(1024, "denied".into())
        );
        assert_eq!(
            open_files(Err("denied".into()), || None),
            OpenFiles::Assumed("denied".into())
        );
        for (o, limit, failed) in [
            (OpenFiles::NotHere, None, false),
            (OpenFiles::Raised(4096), Some(4096), false),
            (OpenFiles::Raised(u64::MAX), None, false),
            (OpenFiles::Raised(FD_NO_LIMIT), None, false),
            (
                OpenFiles::Raised(FD_NO_LIMIT - 1),
                Some(FD_NO_LIMIT - 1),
                false,
            ),
            (OpenFiles::Kept(1024, "e".into()), Some(1024), true),
            (OpenFiles::Kept(u64::MAX, "e".into()), None, true),
            (OpenFiles::Assumed("e".into()), Some(FD_ASSUMED), true),
        ] {
            assert_eq!((o.limit(), o.failed()), (limit, failed), "{o:?}");
        }
    }

    #[test]
    fn the_session_connects_with_a_short_timeout_and_tcp() {
        let s = settings::Settings::default();
        assert_eq!(
            peer_opts(&s),
            PeerConnectionOptions {
                connect_timeout: Some(Duration::from_secs(4)),
                read_write_timeout: None,
                keep_alive_interval: None,
                max_request_window: Some(32),
            }
        );
        for peers in [5, 128, 250, 500] {
            let o = session_options(&s, &direct(&s), Path::new("c"), true, None, peers, None);
            assert_eq!(o.peer_limit, Some(peers));
            let c = o.connect.expect("connect options");
            assert!(c.enable_tcp && c.proxy_url.is_none());
            assert_eq!(c.peer_opts, Some(peer_opts(&s)));
            assert!(o.listen.is_none(), "none by default");
        }
    }

    fn flags_in(d: &Path, no_cache: bool) -> Flags {
        Flags {
            dirs: paths::DirFlags {
                data: Some(d.join("data")),
                cache: Some(d.join("cache")),
                keep: Some(d.join("keep")),
            },
            no_cache,
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn every_run_obeys_the_record_of_its_own_installation() {
        let d = std::env::temp_dir().join(format!("mote-record-of-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let tmp = d.join("tmp");
        let of = async |place: &str, no_cache: bool| {
            let flags = flags_in(&d.join(place), no_cache);
            let (dirs, mine, _, lock, _, record) = choose_dirs(&tmp, &flags, false).await.unwrap();
            assert_eq!(mine, record.as_ref() == Some(&dirs.data));
            (mine, record, lock)
        };
        let one = Some(d.join("one").join("data"));
        let first = of("one", false).await;
        assert_eq!((first.0, &first.1), (true, &one));
        // a second bridge there could not get the lock
        let second = of("one", false).await;
        assert_eq!((second.0, second.1), (false, one.clone()));
        let none = of("one", true).await;
        assert_eq!((none.0, none.1), (false, one));
        // another directory is another installation
        let other = of("two", false).await;
        assert_eq!((other.0, other.1), (true, Some(d.join("two").join("data"))));
        drop((first.2, other.2));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_run_without_a_cache_looks_where_an_installation_would_be() {
        let d = std::env::temp_dir().join(format!("mote-record-dir-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let env = paths::Env {
            home: Some(d.clone()),
            vars: Default::default(),
            ..paths::Env::current()
        };
        let none = paths::DirFlags::default();
        assert_eq!(record_dir(&env, &none), None, "never installed");
        let usual = paths::resolve_dirs(&env, &none).unwrap().data;
        std::fs::create_dir_all(&usual).unwrap();
        assert_eq!(record_dir(&env, &none), Some(usual));
        // named and not there: it may be a drive that is away, which `record::read` tells from one still to be made
        let named = paths::DirFlags {
            data: Some(d.join("away")),
            ..none
        };
        assert_eq!(record_dir(&env, &named), Some(d.join("away")));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Directories as they are on a desktop, only the first two made.
    fn new_dirs(name: &str) -> paths::Dirs {
        let d = std::env::temp_dir().join(format!("mote-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let dirs = paths::Dirs {
            data: d.join("data"),
            cache: d.join("data").join("Cache"),
            keep: d.join("Downloads").join("Mote"),
            engine: d.join("data").join("Cache"),
        };
        std::fs::create_dir_all(&dirs.cache).unwrap();
        dirs
    }

    #[test]
    fn only_a_fresh_directory_asks() {
        let dirs = new_dirs("fresh");
        let d = &dirs.data;
        // what a start makes before it asks, also one that ended right after
        for f in ["lock", paths::PID_FILE, log::FILE] {
            std::fs::write(d.join(f), "").unwrap();
        }
        assert!(fresh(&dirs, true));
        assert!(
            !fresh(&dirs, false),
            "a second bridge, or a run without a cache"
        );
        for f in OF_A_RUN {
            std::fs::write(d.join(f), "").unwrap();
            assert!(!fresh(&dirs, true), "{f}");
            std::fs::remove_file(d.join(f)).unwrap();
        }
        // it cannot be told
        let odd = d.join("a\0b");
        for bad in [
            paths::Dirs {
                data: odd.clone(),
                ..dirs.clone()
            },
            paths::Dirs {
                cache: odd.clone(),
                ..dirs.clone()
            },
            paths::Dirs {
                engine: odd.clone(),
                ..dirs.clone()
            },
            paths::Dirs {
                keep: odd.clone(),
                ..dirs.clone()
            },
        ] {
            assert!(!fresh(&bad, true), "{bad:?}");
        }
        assert!(fresh(&dirs, true));
        egress::ask_first(d);
        assert!(!fresh(&dirs, true), "asked once");
        let _ = std::fs::remove_dir_all(d.parent().unwrap());
    }

    /// Somebody whose torrents come back is no new owner.
    #[test]
    fn a_new_data_directory_beside_an_old_cache_asks_nothing() {
        let dirs = new_dirs("fresh-cache");
        let root = dirs.data.parent().unwrap().to_path_buf();
        // the cache elsewhere: its own place, or one given by flag
        let other = |data: &str, cache: &str| paths::Dirs {
            data: root.join(data),
            cache: root.join(cache),
            engine: root.join(cache),
            ..dirs.clone()
        };
        let list = root.join("cache").join(SESSION_DIR);
        std::fs::create_dir_all(&list).unwrap();
        std::fs::write(list.join("session.json"), r#"{"torrents":{}}"#).unwrap();
        // the data directory gone; a new `--data-dir`; a new cache too
        assert!(!fresh(&other("gone", "cache"), true));
        std::fs::create_dir_all(root.join("new")).unwrap();
        assert!(!fresh(&other("new", "cache"), true));
        std::fs::create_dir_all(root.join("empty")).unwrap();
        assert!(fresh(&other("new", "empty"), true));
        // in an app the list is with the data
        let app = paths::Dirs {
            engine: root.join("cache"),
            ..other("new", "empty")
        };
        assert!(!fresh(&app, true));
        // and files that were kept
        std::fs::create_dir_all(&dirs.keep).unwrap();
        assert!(!fresh(&other("new", "empty"), true));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A crash in between leaves a directory that is asked at the next start.
    #[test]
    fn the_mark_is_on_the_disk_before_everything_else() {
        let src = include_str!("lib.rs");
        let run = &src[src.find("async fn run(").unwrap()..];
        let at = |what: &str| run.find(what).unwrap_or_else(|| panic!("{what}"));
        let mark = at("egress::ask_first(&dirs.data)");
        for later in [
            "settings::load(",
            "Door::load(",
            "place.load(",
            "Gate::start(",
            "Store::new(",
            "dht_state(",
            "start_session(",
            "pairing::save(",
        ] {
            assert!(mark < at(later), "{later}");
        }
        assert!(at("choose_dirs(") < mark);
    }

    /// The first start after the update, on every kind of data directory, and the one after that.
    #[test]
    fn an_update_changes_no_linked_device_and_a_new_mote_plays_from_others() {
        let dir = std::env::temp_dir().join(format!("mote-settle-links-{}", std::process::id()));
        let linked = br#"{"v":1,"bid":"aaaaaaaaaaaaaaaa","visible":false,"asks":true,"nets":[],"blocked":[],"hosts":[],"pairs":[
            {"pid":"p0000001","secret":"0707070707070707070707070707070707070707070707070707070707070707","name":"Laptop",
             "bid":"bbbbbbbbbbbbbbbb","ip":"192.168.1.9","made":1,"stream":true,"fetch":true,"fetchAsk":true,"sync":true}]}"#;
        let start = |settings: Option<&str>, links: bool| {
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            if let Some(s) = settings {
                std::fs::write(dir.join(settings::FILE), s).unwrap();
            }
            if links {
                std::fs::write(dir.join(nearby::FILE), linked).unwrap();
            }
        };
        let go = || {
            let mut s = settings::load(&dir, 1).unwrap();
            let mut n = load_nearby(&dir).unwrap();
            let was = n.data.clone();
            settle_links(&dir, &mut s, Some(&mut n));
            assert!(settings::load(&dir, 1).unwrap() == s, "on the disk");
            assert!(load_nearby(&dir).unwrap().data == n.data);
            (s, was, n.data)
        };
        for (file, links, on) in [
            (None, false, true),
            (Some(r#"{"v":1,"dht":false}"#), false, true),
            (None, true, false),
            (Some(r#"{"v":1,"dht":false}"#), true, false),
            (Some(r#"{"v":1,"fromMotes":true}"#), true, true),
            (Some(r#"{"v":1,"fromMotes":false}"#), false, false),
        ] {
            start(file, links);
            let (s, was, now) = go();
            assert_eq!(s.from_motes, Some(on), "{file:?} {links}");
            assert!(was == now && now.pairs.iter().all(|p| !p.plugins && p.own.is_none()));
        }
        // a new one keeps it once something is linked
        start(None, false);
        go();
        std::fs::write(dir.join(nearby::FILE), linked).unwrap();
        assert_eq!(go().0.from_motes, Some(true));

        // the old setting for all becomes that of the pairs there are, once
        start(Some(r#"{"v":1,"sharePlugins":true}"#), true);
        let (s, mut was, now) = go();
        was.pairs[0].plugins = true;
        assert!(was == now && !s.share_plugins);
        let off = |d: &nearby::Data| pairing::save_private(&dir, nearby::FILE, &d.file_bytes());
        let mut n = load_nearby(&dir).unwrap();
        assert!(n.set_plugins(Some("p0000001"), false, off).unwrap());
        assert!(!go().2.pairs[0].plugins);

        // nobody can tell who is linked: off, and nothing is written
        start(None, false);
        let mut s = settings::Settings::default();
        settle_links(&dir, &mut s, None);
        assert!(s.from_motes == Some(false) && !dir.join(settings::FILE).exists());
        let _ = std::fs::remove_dir_all(&dir);

        let code: String = include_str!("lib.rs").split_whitespace().collect();
        let at = |what: &str| code.find(what).unwrap_or_else(|| panic!("{what}"));
        assert!(at("settle_links(&dirs.data") < at("Arc::new(App{"));
        assert!(at("running.from_motes=saved.from_motes;") < at("running:Mutex::new(running)"));
    }

    /// `nearby.json` as 0.11.2 wrote it: a device of both directions that may do everything, one that waits for its owner, and a
    /// bridge that only let this one in; visible at home without an end.
    pub(crate) const OF_0_11_2: &str = r#"{"v":1,"bid":"aaaaaaaaaaaaaaaa","visible":true,"asks":true,"nets":["192.168.1.0/24"],"brief":null,
        "blocked":[{"bid":"dddddddddddddddd","name":"x","at":1}],
        "pairs":[{"pid":"p0000001","secret":"0707070707070707070707070707070707070707070707070707070707070707","name":"Attic","bid":"bbbbbbbbbbbbbbbb",
            "ip":"192.168.1.9","made":1,"stream":true,"via":null,"new":false,"fetch":true,"fetchAsk":true,"fetchRoom":null,"back":null},
           {"pid":"p0000002","secret":"0808080808080808080808080808080808080808080808080808080808080808","name":"Robin","bid":"cccccccccccccccc",
            "ip":"192.168.1.8","made":1,"stream":true,"via":"k0000001","new":true,"fetch":false,"fetchAsk":false,"fetchRoom":null,
            "back":{"pid":"p0000003","port":6683}}],
        "hosts":[{"id":"0000000a","pid":"p0000004","secret":"0909090909090909090909090909090909090909090909090909090909090909","bid":"bbbbbbbbbbbbbbbb",
            "ip":"192.168.1.9","port":6683,"alt":null,"name":"Attic","added":1,"pair":"p0000001"},
           {"id":"0000000b","pid":"p0000005","secret":"0606060606060606060606060606060606060606060606060606060606060606","bid":"eeeeeeeeeeeeeeee",
            "ip":"192.168.1.7","port":6683,"alt":null,"name":"Cellar","added":1,"pair":null}]}"#;

    /// An update from 0.11.2, all parts of the new linking together: until the owner answers, no link gives or asks more than it
    /// did, and this bridge is found where it was and nowhere else. `nudge.rs` has the same over the whole `App`.
    #[test]
    fn an_update_from_0_11_2_opens_nothing_until_the_owner_answers() {
        use nearby::Whose;
        let dir = std::env::temp_dir().join(format!("mote-from-0-11-2-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(nearby::FILE), OF_0_11_2).unwrap();
        std::fs::write(
            dir.join(settings::FILE),
            r#"{"v":1,"dht":false,"discover":true}"#,
        )
        .unwrap();
        let play = r#"{"v":1,"on":true,"port":6683,"links":[],"noLink":true,"plays":[]}"#;
        assert!(share::Shares::parse_file(play.as_bytes()).unwrap().on);
        let start = || {
            let mut s = settings::load(&dir, 2).unwrap();
            let mut n = load_nearby(&dir).unwrap();
            settle_links(&dir, &mut s, Some(&mut n));
            (s, n)
        };
        let old: serde_json::Value = serde_json::from_str(OF_0_11_2).unwrap();
        for _ in 0..2 {
            let (s, mut n) = start();
            assert!(!s.plays_from_motes() && !s.share_plugins);
            // what the old file said is what the new one says, and everything new is off
            let bytes = n.data.file_bytes();
            let now: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            for list in ["pairs", "hosts"] {
                for (o, e) in old[list]
                    .as_array()
                    .unwrap()
                    .iter()
                    .zip(now[list].as_array().unwrap())
                {
                    for (k, v) in e.as_object().unwrap() {
                        match o.get(k) {
                            Some(was) => assert_eq!(was, v, "{list} {k}"),
                            None => assert!(v.is_null() || v == false, "{list} {k}"),
                        }
                    }
                }
            }
            for k in ["bid", "visible", "asks", "nets", "blocked"] {
                assert_eq!(old[k], now[k], "{k}");
            }
            assert!(n.data.found_at().is_empty() && n.data.met.is_empty());
            n.routers = vec![home::tests::router("192.168.1.20", 1)];
            assert!(!n.at_home("192.168.1.0/24"), "by its numbers, as before");
            assert!(!n.tells_plugins(None) && n.fetching() == ["p0000001"]);
            assert!(pairing::save_private(&dir, nearby::FILE, &bytes).is_ok());
        }
        // the answer opens what it says, for that device alone; the press for one that waits is a separate one
        let (_, mut n) = start();
        let was = n.data.clone();
        let as_host = ("000000ff".to_string(), 0, 5);
        let save = |d: &nearby::Data| pairing::save_private(&dir, nearby::FILE, &d.file_bytes());
        let done = n.set_own("0000000a", Whose::Mine, true, as_host, save);
        assert!(matches!(done, Ok(true)));
        let d = start().1.data;
        assert!(d == n.data && d.pairs[1] == was.pairs[1] && d.hosts[1] == was.hosts[1]);
        assert!(d.pairs[0].sync && d.pairs[0].plugins && d.hosts[0].sync && d.pairs[0].fetch_ask);
        // nobody knows at which network an old link was made: none is kept by the answer
        assert!(d.found_at().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The engine's options and its handle come from the gate, in one place.
    #[test]
    fn session_options_is_the_only_maker() {
        let all: String = include_str!("lib.rs").split_whitespace().collect();
        let code = all.split("modtests{").next().unwrap();
        assert_eq!(code.matches("way_out:").count(), 1);
        assert!(code.contains("way_out:Some(made.way_out.clone()),resolver:made.resolver.clone(),ipv4_only:opts.ipv4_only,"));
        assert_eq!(
            code.matches("SessionOptions{").count(),
            2,
            "it, and what it returns"
        );
        for old in ["dht:s.dht", ":!s.local_discovery"] {
            assert!(!code.contains(old), "{old}");
        }
        // the gate is there before the session
        let at = |what: &str| code.find(what).unwrap_or_else(|| panic!("{what}"));
        assert!(at("egress::Gate::start(") < at("let(session,fallback)=start_session("));
    }

    /// What a session is made with when nothing was asked of the gate.
    fn direct(s: &settings::Settings) -> egress::Made {
        egress::Gate::direct(s).made()
    }

    /// Whatever the options can make of the network, as one line.
    fn on_the_wire(o: &SessionOptions) -> String {
        let c = o.connect.as_ref().expect("connect options");
        format!(
            "way {}, dht {} at {:?} port {:?}, lsd {}, listen {:?}, tcp {} proxy {}, device {:?}, trackers {} own {}, v4 only {}, \
             lists {}, id {}, name {:?}, upload {}, limits {:?}",
            o.way_out
                .as_ref()
                .is_some_and(|w| w.is_open() && w.tie() == librqbit::Tie::None),
            o.dht.is_some(),
            o.dht.as_ref().and_then(|d| d.bootstrap_addrs.clone()),
            o.dht.as_ref().and_then(|d| d.port),
            !o.disable_local_service_discovery,
            o.listen.as_ref().map(|l| l.listen_addr),
            c.enable_tcp,
            c.proxy_url.is_some(),
            o.bind_device_name,
            !o.disable_trackers,
            o.trackers.len(),
            o.ipv4_only,
            o.blocklist_url.is_some() || o.allowlist_url.is_some(),
            o.peer_id.is_some(),
            o.client_name_and_version,
            !o.disable_upload,
            o.ratelimits,
        )
    }

    #[test]
    fn behind_a_proxy_nothing_goes_beside_it() {
        let s = settings::Settings {
            dht: true,
            local_discovery: true,
            incoming: true,
            ..Default::default()
        };
        let g = egress::Gate::behind(([127, 0, 0, 1], 9).into(), None, &s);
        let at = listen_opts(&s, IpAddr::from([127, 0, 0, 1]));
        assert!(at.is_some());
        let o = session_options(&s, &g.made(), Path::new("c"), true, None, 250, at);
        let url = o.connect.as_ref().unwrap().proxy_url.as_deref();
        assert_eq!(url, Some("socks5h://127.0.0.1:9"));
        let got = on_the_wire(&o);
        let want =
            "way true, dht false at None port None, lsd false, listen None, tcp true proxy true,";
        assert!(got.starts_with(want), "{got}");
    }

    /// Written before the gate made the session's options. Since then only its open handle is new.
    #[test]
    fn direct_is_todays_session() {
        let none = "LimitsConfig { upload_bps: None, download_bps: None }";
        let line = |dht: bool, lsd: bool, listen: &str, up: bool, limits: &str| {
            format!(
                "way true, dht {dht} at None port None, lsd {lsd}, listen {listen}, tcp true proxy false, device None, trackers \
                 true own 0, v4 only false, lists false, id false, name None, upload {up}, limits {limits}"
            )
        };
        let s = settings::Settings::default();
        let got = on_the_wire(&session_options(
            &s,
            &direct(&s),
            Path::new("c"),
            true,
            None,
            250,
            None,
        ));
        assert_eq!(got, line(s.dht, s.local_discovery, "None", s.upload, none));
        for (dht, lsd, up) in [
            (true, true, true),
            (false, false, false),
            (true, false, true),
        ] {
            let s = settings::Settings {
                dht,
                local_discovery: lsd,
                upload: up,
                incoming: true,
                down_limit: Some(7),
                ..Default::default()
            };
            let at = listen_opts(&s, IpAddr::from([127, 0, 0, 1]));
            let port = at.as_ref().expect("incoming").listen_addr;
            let got = on_the_wire(&session_options(
                &s,
                &direct(&s),
                Path::new("c"),
                true,
                None,
                250,
                at,
            ));
            let limits = "LimitsConfig { upload_bps: None, download_bps: Some(7) }";
            assert_eq!(got, line(dht, lsd, &format!("Some({port})"), up, limits));
        }
    }

    /// Before the choice: the DHT, local discovery, trackers and a listener are all set up as without a gate, behind a
    /// handle that is shut. So nothing of them sends, and "go on without" opens this very session.
    #[test]
    fn a_new_installations_session_is_todays_and_shut() {
        let dirs = new_dirs("fresh-options");
        assert!(fresh(&dirs, true));
        let d = dirs.data;
        egress::ask_first(&d);
        let gate = egress::Gate::at(egress::Place {
            dir: Some(d.clone()),
            mine: true,
        });
        let s = settings::Settings {
            dht: true,
            local_discovery: true,
            ..Default::default()
        };
        let of = |m: &egress::Made| {
            let o = session_options(&s, m, Path::new("c"), true, None, 250, None);
            assert!(o.way_out.is_some(), "without one it would be open");
            on_the_wire(&o)
        };
        let made = gate.made();
        assert!(!made.way_out.is_open());
        let (shut, today) = (of(&made), of(&direct(&s)));
        assert!(shut.starts_with("way false, dht true"), "{shut}");
        assert_eq!(shut.replacen("way false", "way true", 1), today);
        gate.change(&egress::Ask::Off).unwrap();
        assert_eq!(of(&made), today, "opened in place");
        let _ = std::fs::remove_dir_all(d.parent().unwrap());
    }

    #[test]
    fn the_files_line_says_the_limit_and_when_it_cut_the_peers() {
        let line = |o: OpenFiles, setting, files| files_line(&o, setting, files, 0);
        // Windows: no limit, no line.
        assert_eq!(line(OpenFiles::NotHere, None, 0), None);
        assert_eq!(
            line(OpenFiles::Raised(4096), None, 0).unwrap(),
            "Files: this program may hold 4096 open at once"
        );
        assert_eq!(
            line(OpenFiles::Raised(u64::MAX), Some(500), 100_000).unwrap(),
            "Files: no limit on open files"
        );
        assert_eq!(
            line(OpenFiles::Raised(1024), None, 0).unwrap(),
            "Files: this program may hold 1024 open at once; peers per torrent limited to 128"
        );
        // A setting under the budget is not cut.
        assert_eq!(
            line(OpenFiles::Raised(1024), Some(100), 0).unwrap(),
            "Files: this program may hold 1024 open at once"
        );
        assert_eq!(
            line(OpenFiles::Raised(1024), Some(500), 0).unwrap(),
            "Files: this program may hold 1024 open at once; peers per torrent limited to 149"
        );
        // At the floor because of the library: said, with numbers only.
        assert_eq!(
            line(OpenFiles::Raised(1024), None, 900).unwrap(),
            "Files: this program may hold 1024 open at once; peers per torrent limited to 32, since the library's torrents keep 900 files open"
        );
        // At the floor whatever the library holds: nothing about it.
        assert_eq!(
            line(OpenFiles::Raised(256), None, 900).unwrap(),
            "Files: this program may hold 256 open at once; peers per torrent limited to 32"
        );
        assert_eq!(
            line(OpenFiles::Kept(1024, "denied".into()), Some(100), 0).unwrap(),
            "Files: could not raise the open-file limit (denied); it stays at 1024"
        );
        assert_eq!(
            line(OpenFiles::Kept(u64::MAX, "denied".into()), None, 0).unwrap(),
            "Files: could not raise the open-file limit (denied); there is no limit"
        );
        assert_eq!(
            line(OpenFiles::Assumed("denied".into()), None, 0).unwrap(),
            "Files: could not raise or read the open-file limit (denied); assuming 256; peers per torrent limited to 32"
        );
    }

    #[test]
    fn a_tab_only_for_a_new_pairing_nobody_here_finds() {
        assert!(opens_tab(true, false));
        assert!(!opens_tab(true, true));
        assert!(!opens_tab(false, false));
        assert!(!opens_tab(false, true));
    }

    #[test]
    fn a_quit_lets_the_next_bridge_in_at_once_and_a_restart_does_not() {
        let d = std::env::temp_dir().join(format!("mote-after-run-{}", std::process::id()));
        let open = || std::fs::File::create(&d).unwrap();
        let held = || {
            let lock = open();
            lock.try_lock().unwrap();
            Held {
                lock: Some(lock),
                ..Default::default()
            }
        };
        let free = || open().try_lock().is_ok();
        let again = Restart {
            exe: PathBuf::new(),
            port: 1,
            token: String::new(),
            new_pairing: false,
            open: false,
        };
        let mut h = held();
        h.after_run(&Ok::<_, String>(Some(again)));
        assert!(!free(), "until the runtime has ended");
        drop(h);
        for r in [Ok(None), Err("broken".to_string())] {
            let mut h = held();
            h.after_run(&r);
            assert!(free());
        }
        let start = include_str!("lib.rs")
            .split("pub fn program()")
            .nth(1)
            .unwrap();
        let at = |s: &str| start.find(s).unwrap();
        assert!(at("held.after_run(&restart)") < at("rt.shutdown_timeout("));
        // a page still connected while it ends must find that a new pairing is being made
        let code = start.split("mod tests {").next().unwrap();
        assert!(code.contains("next_token.lock().unwrap().clone()"));
        assert!(!code.contains("next_token.lock().unwrap().take()"));
        let _ = std::fs::remove_file(&d);
    }

    #[test]
    fn switching_means_quitting_the_other_one() {
        let m = switch_message(install::Version(0, 6, 1), 42, Path::new("/x/mote-bridge"));
        assert!(m.contains("process 42") && m.contains("quit that one"));
        assert!(m.ends_with("start /x/mote-bridge") && !m.contains("restart"));
    }
}
