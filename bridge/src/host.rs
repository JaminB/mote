//! The bridge inside another program: Mote's Android app loads it as a library and runs it in its own
//! process (`android/bridge-jni`). One `Host` runs at most one bridge, on a thread of its own with a
//! runtime of its own, so that it can stop, start again and break down without the app ending.
//!
//! What differs from the program (`run` asks `Link` for it): the directories and the one origin come from
//! the app; port and token are new at each start and only ever handed to the app, never written or logged;
//! no install, no update, no signal, no browser; another process on the data directory is an error, not a
//! run in a temporary one. `POST /restart` starts it again in here, on the same port and with the same token;
//! the port stays taken meanwhile, so that no other app can answer the page there (`Held::port`).
//!
//! Everything goes in and out as JSON text and nothing panics out of here.

use crate::{cache, log, paths, run, settings, share, space, Flags, Held, Restart, Start, SITE};
use serde_json::{json, Value};
use std::{
    path::{Component, Path, PathBuf},
    sync::{mpsc, Arc, Condvar, LazyLock, Mutex, MutexGuard, Once},
    time::{Duration, Instant},
};
use tokio::sync::watch;

/// Names every thread a bridge in here runs on: a panic on one of them is that bridge's end.
pub(crate) const THREAD: &str = "mote-host";

/// What `run` says when another process holds the data directory.
pub(crate) const IN_USE: &str = "another process uses the data directory";

/// How long a start may take, and the parts of an end one after the other: neither a write that never returns
/// nor a thread the system does not give may hold up the app for ever.
struct Waits {
    /// A start, until it listens. Opening the files is what takes long, on a slow card.
    start: Duration,
    /// Pausing and saving, from the word to end on.
    save: Duration,
    /// The runtime's shutdown.
    shutdown: Duration,
    /// Threads the shutdown left behind.
    threads: Duration,
    /// Above those three, for `stop`: the bridge's own thread may hang too.
    more: Duration,
}

const WAITS: Waits = Waits {
    start: Duration::from_secs(60),
    save: Duration::from_secs(60),
    shutdown: Duration::from_secs(10),
    threads: Duration::from_secs(20),
    more: Duration::from_secs(10),
};

/// Counts the panics on this module's threads (`hook`).
static PANICS: LazyLock<watch::Sender<u64>> = LazyLock::new(|| watch::Sender::new(0));

#[derive(Clone, Debug, PartialEq, Eq)]
struct Config {
    origin: String,
    site: String,
    dirs: paths::DirFlags,
    /// The device's name as other Motes see it.
    device: Option<String>,
    cache_limit: Option<u64>,
}

/// The least a cache limit from the app, or worked out here, may be.
const LEAST_CACHE: u64 = 1_000_000_000;

/// The cache limit while the owner has set none: a quarter of what the cache could have, which is the free
/// space and what it holds already, so that it does not shrink as it fills. Never less than it holds, up to the
/// usual limit: a phone filled by something else must not cost the user what is there at the next start.
pub(crate) fn default_limit(free: Option<u64>, taken: u64) -> u64 {
    let could = free.map_or(0, |f| f.saturating_add(taken));
    (could / 4)
        .max(taken)
        .clamp(LEAST_CACHE, cache::DEFAULT_CACHE_LIMIT)
}

/// `https://` and a host name, nothing else: what a browser writes as an origin, compared whole.
fn https_origin(s: &str) -> bool {
    let Some(host) = s.strip_prefix("https://") else {
        return false;
    };
    host.len() <= 253
        && host.split('.').all(|l| {
            (1..=63).contains(&l.len())
                && !l.starts_with('-')
                && !l.ends_with('-')
                && l.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

impl Config {
    /// The whole text or nothing. An error names the key, never its value.
    fn parse(text: &str) -> Result<Config, String> {
        let Ok(Value::Object(mut m)) = serde_json::from_str(text) else {
            return Err("the configuration is not a JSON object".into());
        };
        if m.remove("v") != Some(json!(1)) {
            return Err("v must be 1".into());
        }
        let mut word = |k: &str| match m.remove(k) {
            None => Ok(None),
            Some(Value::String(s)) => Ok(Some(s)),
            Some(_) => Err(format!("{k} must be a text")),
        };
        let origin = word("origin")?.ok_or("origin is missing")?;
        let site = word("site")?.unwrap_or_else(|| SITE.trim_end_matches('/').to_string());
        let device = word("name")?
            .map(|n| share::usable_name(&n))
            .filter(|n| !n.is_empty());
        let mut dir = |k: &str| -> Result<PathBuf, String> {
            let p = PathBuf::from(word(k)?.ok_or(format!("{k} is missing"))?);
            let plain = !p.components().any(|c| c == Component::ParentDir);
            if p.is_absolute() && plain {
                Ok(p)
            } else {
                Err(format!("{k} must be an absolute path without \"..\""))
            }
        };
        let dirs = paths::Dirs {
            data: dir("data")?,
            cache: dir("cache")?,
            keep: dir("keep")?,
            engine: PathBuf::new(), // `choose_dirs`
        };
        let cache_limit = match m.remove("cacheLimit") {
            None => None,
            Some(v) => Some(
                v.as_u64()
                    .filter(|n| (LEAST_CACHE..=settings::MAX_CACHE).contains(n))
                    .ok_or("cacheLimit must be a number of bytes, 1 GB or more")?,
            ),
        };
        if let Some(k) = m.keys().next() {
            return Err(format!("unknown key {k:?}"));
        }
        if !https_origin(&origin) {
            return Err("origin must be https:// and a host name".into());
        }
        // the built-in one is http://localhost in a development build
        if !https_origin(&site) && site != SITE {
            return Err("site must be https:// and a host name".into());
        }
        let dirs = paths::check_dirs(dirs)?;
        Ok(Config {
            origin,
            site,
            dirs: paths::DirFlags {
                data: Some(dirs.data),
                cache: Some(dirs.cache),
                keep: Some(dirs.keep),
            },
            device,
            cache_limit,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Failure {
    code: &'static str,
    message: String,
}

impl Failure {
    /// `message` without any path in it: the app may show or log it.
    fn new(code: &'static str, message: &str) -> Failure {
        Failure {
            code,
            message: log::no_paths(message),
        }
    }
    fn panic() -> Failure {
        Failure::new("panic", "the bridge broke down; bridge.log has the line")
    }
    /// Saving at the end did not come back.
    fn storage() -> Failure {
        Failure::new(
            "storage",
            "saving did not finish in time; what was fetched last may be missing",
        )
    }
    /// A thread of the run is still there, and nothing tells what it waits for: a write, or only a name lookup.
    /// The data directory stays locked meanwhile, for a write could land in the next run's files.
    fn hung() -> Failure {
        Failure::new("hung", "a part of the bridge has not ended yet")
    }
    /// Also when the runtime waits for ever in `build`: it does when the system gives it a first thread and
    /// not a later one.
    fn timeout() -> Failure {
        Failure::new("timeout", "the bridge has not started yet")
    }
    fn stopped() -> Failure {
        Failure::new("stopped", "stopped while it started")
    }
    fn json(&self) -> Value {
        json!({ "code": self.code, "message": self.message })
    }
    fn answer(&self) -> String {
        json!({ "v": 1, "ok": false, "error": self.json() }).to_string()
    }
}

/// `Host::start` without a text to read, for the library around this one.
pub fn no_config() -> String {
    Failure::new("config", "the configuration is missing").answer()
}

/// A panic on the way in or out of here, for the library around this one.
pub fn broken() -> String {
    Failure::panic().answer()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State {
    Stopped,
    Starting,
    Running,
    Restarting,
    Stopping,
    Failed,
}

impl State {
    fn name(self) -> &'static str {
        match self {
            State::Stopped => "stopped",
            State::Starting => "starting",
            State::Running => "running",
            State::Restarting => "restarting",
            State::Stopping => "stopping",
            State::Failed => "failed",
        }
    }
    fn over(self) -> bool {
        matches!(self, State::Stopped | State::Failed)
    }
}

struct Inner {
    state: State,
    /// Counts the changes of state.
    seq: u64,
    /// Counts the starts, so that who waits for one's end does not wait for the next one's.
    start: u64,
    port: Option<u16>,
    error: Option<Failure>,
    stop: Option<watch::Sender<bool>>,
    /// Of a run that failed, until the next `stop` or `start`.
    left: Option<Left>,
    /// A `stop` gave up waiting for the bridge's own thread, and answered this.
    stuck: Option<Failure>,
    /// A `start` gave up waiting: what it was asked for, and where the answer will come. The run goes on, and
    /// the next `start` with the same configuration waits on.
    slow: Option<(Config, mpsc::Receiver<First>)>,
    /// This start has taken too long once.
    late: bool,
}

/// What a failed run leaves behind.
struct Left {
    /// Its port, so that no other app can answer the page, which may still be open; and the lock while
    /// `threads` are there.
    held: Held,
    threads: Arc<Threads>,
}

/// The threads of one run's runtime that are there: `shutdown_timeout` does not say whether any is left.
#[derive(Default)]
struct Threads {
    n: Mutex<usize>,
    none: Condvar,
}

impl Threads {
    fn change(&self, by: impl FnOnce(usize) -> usize) {
        let mut n = self.n.lock().unwrap_or_else(|e| e.into_inner());
        *n = by(*n);
        if *n == 0 {
            self.none.notify_all();
        }
    }

    /// Whether all are gone, now or within `wait`.
    fn gone(&self, wait: Duration) -> bool {
        let n = self.n.lock().unwrap_or_else(|e| e.into_inner());
        let r = self.none.wait_timeout_while(n, wait, |n| *n > 0);
        *r.unwrap_or_else(|e| e.into_inner()).0 == 0
    }
}

/// What `start` waits for: the port and the token, or why there is none.
type First = Result<(u16, String), Failure>;

pub struct Host {
    inner: Mutex<Inner>,
    changed: Condvar,
    waits: Waits,
    /// What goes wrong in the next run.
    #[cfg(test)]
    trouble: Mutex<Option<Trouble>>,
}

#[cfg(test)]
enum Trouble {
    /// The system gives no thread for the runtime.
    NoThread,
    /// `build` does not return until something is sent.
    Build(mpsc::Receiver<()>),
    /// A write hangs until something is sent.
    Write(mpsc::Receiver<()>),
    /// Saving at the end never comes back.
    Save,
    /// The bridge's own thread hangs in a write until something is sent.
    Own(mpsc::Receiver<()>),
}

/// What `run` has from the app instead of a command line.
pub(crate) struct Link {
    host: &'static Host,
    pub origin: String,
    pub site: String,
    pub device: Option<String>,
    cache_limit: Option<u64>,
    stop: watch::Receiver<bool>,
    first: mpsc::Sender<First>,
    /// This run has begun to end (`once` takes it back for the next).
    ending: watch::Sender<bool>,
}

impl Link {
    pub fn cache_default(&self, cache: &Path) -> u64 {
        self.cache_limit
            .unwrap_or_else(|| default_limit(space::free(cache), space::taken(cache)))
    }

    /// The app gave no limit: it is worked out from the disk (`api::limit_from_disk`).
    pub fn limit_follows(&self) -> bool {
        self.cache_limit.is_none()
    }

    /// The API's port is bound.
    pub fn listening(&self, port: u16, token: &str) {
        if self.host.running(port) {
            // only the first of a start is waited for, not one after a restart
            let _ = self.first.send(Ok((port, token.to_string())));
        }
    }

    /// Returns once `Host::stop` was called.
    pub async fn stopped(&self) {
        // an error: the sender is gone, which it is only after the end
        let _ = self.stop.clone().wait_for(|s| *s).await;
    }

    /// The run has begun to end, for a restart or not.
    pub fn ending(&self, restart: bool) {
        self.ending.send_replace(true);
        let mut i = self.host.lock();
        if restart && i.state == State::Running {
            self.host.set(&mut i, State::Restarting);
        }
    }

    /// Returns when a run that is to end has not: at once before it listens, for nothing is to be saved yet.
    async fn cut_off(&self) -> Failure {
        tokio::select! {
            _ = self.stopped() => {
                if self.host.lock().port.is_none() {
                    return Failure::stopped();
                }
            }
            _ = async { let _ = self.ending.subscribe().wait_for(|e| *e).await; } => {}
        }
        tokio::time::sleep(self.host.waits.save).await;
        Failure::storage()
    }

    fn stop_asked(&self) -> bool {
        *self.stop.borrow()
    }
}

impl Default for Host {
    fn default() -> Self {
        Host::new()
    }
}

impl Host {
    pub const fn new() -> Host {
        Host::with(WAITS)
    }

    const fn with(waits: Waits) -> Host {
        Host {
            inner: Mutex::new(Inner {
                state: State::Stopped,
                seq: 0,
                start: 0,
                port: None,
                error: None,
                stop: None,
                left: None,
                stuck: None,
                slow: None,
                late: false,
            }),
            changed: Condvar::new(),
            waits,
            #[cfg(test)]
            trouble: Mutex::new(None),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn set(&self, i: &mut Inner, state: State) {
        i.state = state;
        i.seq += 1;
        self.changed.notify_all();
    }

    fn wait<'a>(&self, i: MutexGuard<'a, Inner>) -> MutexGuard<'a, Inner> {
        self.changed.wait(i).unwrap_or_else(|e| e.into_inner())
    }

    /// Starts the bridge and returns once it listens, has failed, or takes long (`timeout`). That one goes on,
    /// and another `start` waits on for it: only a `start` tells the token.
    pub fn start(&'static self, config: &str) -> String {
        let config = match Config::parse(config) {
            Ok(c) => c,
            Err(m) => return Failure::new("config", &m).answer(),
        };
        let (stop_tx, stop) = watch::channel(false);
        let mine = {
            let mut i = self.lock();
            if let Some(f) = &i.stuck {
                return f.answer();
            }
            if !i.state.over() {
                if let Some((_, answer)) = i.slow.take_if(|(c, _)| *c == config) {
                    let mine = i.start;
                    drop(i);
                    return self.told(mine, config, answer);
                }
                return Failure::new("running", "a bridge is there already").answer();
            }
            if i.left
                .as_ref()
                .is_some_and(|l| !l.threads.gone(Duration::ZERO))
            {
                return Failure::hung().answer();
            }
            i.left = None;
            i.slow = None;
            i.late = false;
            i.start += 1;
            i.port = None;
            i.error = None;
            i.stop = Some(stop_tx);
            self.set(&mut i, State::Starting);
            i.start
        };
        let (first, answer) = mpsc::channel();
        let asked = config.clone();
        let link = Link {
            host: self,
            origin: config.origin,
            site: config.site,
            device: config.device,
            cache_limit: config.cache_limit,
            stop,
            first,
            ending: watch::Sender::new(false),
        };
        let thread = std::thread::Builder::new().name(THREAD.into());
        if let Err(e) = thread.spawn(move || self.supervise(link, config.dirs)) {
            let f = Failure::new("start", &format!("no thread: {e}"));
            self.end(Some(f.clone()), None);
            return f.answer();
        }
        self.told(mine, asked, answer)
    }

    /// Waits for what the start `mine` comes to.
    fn told(&self, mine: u64, config: Config, answer: mpsc::Receiver<First>) -> String {
        let told = match answer.recv_timeout(self.waits.start) {
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let mut i = self.lock();
                if i.start == mine && matches!(i.state, State::Starting | State::Stopping) {
                    if i.state == State::Starting {
                        i.slow = Some((config, answer));
                        i.late = true;
                    }
                    return Failure::timeout().answer();
                }
                drop(i);
                // it listens or is over: that is told in a moment
                answer.recv()
            }
            r => r.map_err(|_| mpsc::RecvError),
        };
        match told.unwrap_or_else(|_| Err(Failure::panic())) {
            Ok((port, token)) => json!({
                "v": 1, "ok": true, "port": port, "token": token, "bridge": env!("CARGO_PKG_VERSION"),
            })
            .to_string(),
            Err(f) => f.answer(),
        }
    }

    /// Returns once the bridge has saved everything and is gone, or with why not (`storage`, `hung`). The port
    /// is free then, but for a bridge whose own thread hangs (`stuck`).
    pub fn stop(&self) -> String {
        let mut i = self.lock();
        let mine = i.start;
        let w = &self.waits;
        // one that took too long already is not given all that time again
        let late = i.late && i.state == State::Starting;
        i.slow = None;
        let long = if late || i.stuck.is_some() {
            w.more
        } else {
            w.save + w.shutdown + w.threads + w.more
        };
        let until = Instant::now() + long;
        let waited = !i.state.over();
        while i.start == mine && !i.state.over() {
            if i.state != State::Stopping {
                if let Some(s) = &i.stop {
                    let _ = s.send(true);
                }
                self.set(&mut i, State::Stopping);
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return i.stuck.get_or_insert_with(Failure::hung).answer();
            }
            let r = self.changed.wait_timeout(i, left);
            i = r.unwrap_or_else(|e| e.into_inner()).0;
        }
        // another start since then is not this one's
        if i.start == mine {
            if let Some(l) = &mut i.left {
                l.held.free_port();
                if !l.threads.gone(Duration::ZERO) {
                    return Failure::hung().answer();
                }
                i.left = None;
            }
            match &i.error {
                // it ended because of this call, and not whole
                Some(f) if waited && matches!(f.code, "storage" | "hung") => return f.answer(),
                _ => {}
            }
        }
        json!({ "v": 1, "ok": true }).to_string()
    }

    pub fn status(&self) -> String {
        Self::say(&self.lock())
    }

    /// The status, once it is another one than that with `seq`.
    pub fn wait_for_change(&self, seq: i64) -> String {
        let mut i = self.lock();
        while i64::try_from(i.seq) == Ok(seq) {
            i = self.wait(i);
        }
        Self::say(&i)
    }

    fn say(i: &Inner) -> String {
        let error = i.error.as_ref().map(Failure::json);
        json!({ "v": 1, "seq": i.seq, "state": i.state.name(), "port": i.port, "error": error })
            .to_string()
    }

    /// It listens: false when it is to stop, and nobody is to be told.
    fn running(&self, port: u16) -> bool {
        let mut i = self.lock();
        let go = matches!(i.state, State::Starting | State::Restarting);
        if go {
            i.port = Some(port);
            self.set(&mut i, State::Running);
        }
        go
    }

    /// `left`: kept only after an error.
    fn end(&self, error: Option<Failure>, mut left: Option<Left>) {
        let mut i = self.lock();
        // the `stop` that should have freed the port has answered already
        if let Some(l) = left.as_mut().filter(|_| i.stuck.is_some()) {
            l.held.free_port();
        }
        i.left = left.filter(|_| error.is_some());
        i.port = None;
        i.stop = None;
        i.stuck = None;
        i.slow = None;
        let state = error.as_ref().map_or(State::Stopped, |_| State::Failed);
        i.error = error;
        self.set(&mut i, state);
    }

    /// The bridge's thread, from its start to its end. Whatever breaks in it, the end is told.
    fn supervise(&self, link: Link, dirs: paths::DirFlags) {
        let mut left = Left {
            held: Held::default(),
            threads: Arc::default(),
        };
        let rounds = std::panic::AssertUnwindSafe(|| self.rounds(&link, dirs, &mut left));
        let error = std::panic::catch_unwind(rounds).unwrap_or_else(|_| Some(Failure::panic()));
        if left.threads.gone(Duration::ZERO) {
            left.held.free();
        }
        self.end(error.clone(), Some(left));
        // heard only when it never listened
        let _ = link.first.send(Err(error.unwrap_or_else(Failure::stopped)));
    }

    /// One run after the other, until one ends without a restart.
    fn rounds(&self, link: &Link, dirs: paths::DirFlags, left: &mut Left) -> Option<Failure> {
        hooks();
        let mut flags = Flags {
            dirs,
            no_open: true,
            ..Default::default()
        };
        let error = loop {
            let ended = once(link, flags.clone(), left);
            match ended {
                Err(f) if f.code == "stopped" => break None,
                Err(f) => break Some(f),
                Ok(_) if link.stop_asked() => break None,
                Ok(None) => break Some(Failure::new("start", "the bridge ended by itself")),
                Ok(Some(r)) => {
                    flags.resume = Some((r.port, r.token));
                }
            }
        };
        if let Some(f) = &error {
            log::line(
                log::Level::Error,
                &format!("stopped: {} ({})", f.message, f.code),
            );
        }
        log::flush(Duration::from_secs(1));
        error
    }
}

/// One run with its own runtime. All it had is let go of when this returns, but the port; and the lock when
/// a thread of it is left.
fn once(link: &Link, flags: Flags, left: &mut Left) -> Result<Option<Restart>, Failure> {
    #[cfg(test)]
    let trouble = link.host.trouble.lock().unwrap().take();
    #[cfg(test)]
    if matches!(trouble, Some(Trouble::NoThread)) {
        panic!("a test's own panic, as `build` does without a thread");
    }
    #[cfg(test)]
    if let Some(Trouble::Build(rx)) = &trouble {
        let _ = rx.recv();
    }
    link.ending.send_replace(false);
    let threads: Arc<Threads> = Arc::default();
    left.threads = threads.clone();
    let held = &mut left.held;
    let (one_more, one_less) = (threads.clone(), threads.clone());
    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .thread_name(THREAD)
        .on_thread_start(move || one_more.change(|n| n + 1))
        .on_thread_stop(move || one_less.change(|n| n.saturating_sub(1)))
        .build()
        .map_err(|e| Failure::new("start", &e.to_string()))?;
    #[cfg(test)]
    let (mut save_hangs, mut own) = (false, None);
    #[cfg(test)]
    match trouble {
        Some(Trouble::Write(rx)) => drop(rt.spawn_blocking(move || rx.recv())),
        Some(Trouble::Save) => save_hangs = true,
        Some(Trouble::Own(rx)) => own = Some(rx),
        _ => {}
    }
    let mut panics = PANICS.subscribe();
    let whole = async {
        let run = async {
            let run = async {
                let r = run(Start::embedded(link, flags), &mut *held).await;
                #[cfg(test)]
                if save_hangs {
                    std::future::pending::<()>().await;
                }
                #[cfg(test)]
                if let Some(rx) = own {
                    let _ = rx.recv();
                }
                r
            };
            let r = tokio::select! {
                r = run => r,
                f = link.cut_off() => return Err(f),
            };
            r.map_err(|e| Failure::new(if e == IN_USE { "busy" } else { "start" }, &e))
        };
        tokio::select! {
            biased;
            // what a broken task held may be half done: nothing is saved, as if the power had gone
            _ = panics.changed() => Err(Failure::panic()),
            r = run => r,
        }
    };
    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| rt.block_on(whole)));
    let r = r.unwrap_or_else(|_| Err(Failure::panic()));
    rt.shutdown_timeout(link.host.waits.shutdown);
    // not before: the index may be locked by the very write that hangs
    if threads.gone(link.host.waits.threads) {
        held.free();
        return r;
    }
    match r {
        // what went wrong first says more; the next start says that something hangs
        Err(f) if f.code != "stopped" => Err(f),
        _ => Err(Failure::hung()),
    }
}

/// Once per process: a panic goes to the log, and ends the bridge it happened in.
fn hooks() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let before = std::panic::take_hook();
        std::panic::set_hook(Box::new(move |info| {
            if std::thread::current().name() == Some(THREAD) {
                PANICS.send_modify(|n| *n += 1);
            }
            before(info)
        }));
        log::panic_hook();
        log::tap();
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORIGIN: &str = "https://appassets.androidplatform.net";

    fn host() -> &'static Host {
        Box::leak(Box::new(Host::new()))
    }

    fn of(s: &str) -> Value {
        serde_json::from_str(s).unwrap()
    }

    fn state(h: &Host) -> Value {
        of(&h.status())["state"].clone()
    }

    #[test]
    fn a_configuration_is_taken_whole_or_not_at_all() {
        let root = std::env::temp_dir();
        let good = json!({
            "v": 1, "origin": ORIGIN, "site": "https://mote.example",
            "data": root.join("a"), "cache": root.join("b"), "keep": root.join("c"),
        });
        let c = Config::parse(&good.to_string()).unwrap();
        assert_eq!(c.origin, ORIGIN);
        assert_eq!(c.site, "https://mote.example");
        assert_eq!(c.dirs.keep, Some(root.join("c")));
        let with = |k: &str, v: Value| {
            let mut g = good.clone();
            g[k] = v;
            Config::parse(&g.to_string())
        };
        let without = |k: &str| {
            let mut g = good.clone();
            g.as_object_mut().unwrap().remove(k);
            Config::parse(&g.to_string())
        };
        assert_eq!((c.device, c.cache_limit), (None, None));
        assert_eq!(
            with("name", json!(" My\u{202e} phone "))
                .unwrap()
                .device
                .as_deref(),
            Some("My phone")
        );
        assert_eq!(with("name", json!("localhost")).unwrap().device, None);
        assert!(with("name", json!(7)).is_err());
        let limit = |v| with("cacheLimit", v).map(|c| c.cache_limit);
        assert_eq!(limit(json!(1_000_000_000)), Ok(Some(1_000_000_000)));
        for bad in [
            json!(999_999_999),
            json!(-1),
            json!(2e9),
            json!("2GB"),
            json!(null),
            json!(u64::MAX),
        ] {
            assert!(limit(bad.clone()).is_err(), "{bad}");
        }
        assert_eq!(without("site").unwrap().site, SITE.trim_end_matches('/'));
        for k in ["v", "origin", "data", "cache", "keep"] {
            assert!(without(k).unwrap_err().starts_with(k), "{k}");
            assert!(with(k, json!(["x"])).unwrap_err().starts_with(k), "{k}");
        }
        assert!(with("v", json!(2)).is_err());
        for k in ["data", "cache", "keep"] {
            assert!(with(k, json!("relative/path")).is_err(), "{k}");
            assert!(with(k, json!("")).is_err(), "{k}");
            let up = root.join("x").join("..").join("y");
            assert!(with(k, json!(up)).is_err(), "{k}");
        }
        // eviction deletes inside the cache
        assert!(with("keep", json!(root.join("b").join("kept"))).is_err());
        assert!(with("cache", json!(root.join("c").join("cache"))).is_err());
        assert_eq!(
            with("token", json!("0123456789abcdef0123456789abcdef")).unwrap_err(),
            "unknown key \"token\"",
            "the key is named, not its value"
        );
        assert!(with("site", json!("http://mote.example")).is_err());
        for text in ["", "[]", "null", "{", "\"v\""] {
            assert!(Config::parse(text).is_err(), "{text}");
        }
    }

    #[test]
    fn an_origin_is_https_and_a_host_name() {
        for ok in [ORIGIN, "https://mote.watch", "https://localhost"] {
            assert!(https_origin(ok), "{ok}");
        }
        for bad in [
            "",
            "https://",
            "http://mote.watch",
            "https://mote.watch/",
            "https://mote.watch/x",
            "https://mote.watch:443",
            "https://Mote.watch",
            "https://a@mote.watch",
            "https://mote.watch?x",
            "https://mote.watch#x",
            "https://mote watch",
            "https://.watch",
            "https://mote..watch",
            "https://-mote.watch",
            "https://*",
            "null",
            "*",
            "file://",
        ] {
            assert!(!https_origin(bad), "{bad}");
        }
    }

    #[test]
    fn a_small_disk_gets_a_small_cache() {
        const GB: u64 = 1_000_000_000;
        assert_eq!(default_limit(Some(40 * GB), 0), 10 * GB);
        assert_eq!(
            default_limit(Some(32 * GB), 8 * GB),
            10 * GB,
            "the same as it fills"
        );
        assert_eq!(default_limit(Some(500 * GB), 0), 20 * GB);
        assert_eq!(default_limit(Some(GB), 0), GB);
        assert_eq!(default_limit(None, 0), GB, "unknown");
        assert_eq!(
            default_limit(Some(GB), 12 * GB),
            12 * GB,
            "a phone filled by something else keeps its cache"
        );
        assert_eq!(default_limit(None, 100 * GB), 20 * GB);
        assert_eq!(default_limit(Some(u64::MAX), u64::MAX), 20 * GB);
    }

    #[test]
    fn a_failure_names_no_path() {
        let f = Failure::new(
            "start",
            "/data/user/0/app/files: Permission denied (os error 13)",
        );
        assert!(!f.message.contains("/data"), "{}", f.message);
        assert!(f.message.contains("os error 13"));
    }

    /// The port after a failure is kept for the next `stop`, but not once that has given up and answered.
    #[cfg(unix)]
    #[test]
    fn an_end_after_a_stop_gave_up_keeps_no_port() {
        for stuck in [false, true] {
            let h = host();
            let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let at = l.local_addr().unwrap();
            let left = Left {
                held: Held {
                    port: Some(l.into()),
                    ..Default::default()
                },
                threads: Arc::default(),
            };
            {
                let mut i = h.lock();
                i.stuck = stuck.then(Failure::hung);
                h.set(&mut i, State::Stopping);
            }
            h.end(Some(Failure::hung()), Some(left));
            assert_eq!(state(h), "failed");
            assert_eq!(std::net::TcpListener::bind(at).is_ok(), stuck);
        }
    }

    #[test]
    fn what_the_library_says_by_itself_is_an_answer_like_the_others() {
        for (text, code) in [(no_config(), "config"), (broken(), "panic")] {
            let v = of(&text);
            assert_eq!((&v["v"], &v["ok"]), (&json!(1), &json!(false)));
            assert_eq!(v["error"]["code"], code);
        }
    }

    #[test]
    fn a_stop_before_it_listens_is_told_apart() {
        let h = host();
        {
            let mut i = h.lock();
            let (tx, _) = watch::channel(false);
            i.stop = Some(tx);
            h.set(&mut i, State::Starting);
            h.set(&mut i, State::Stopping);
        }
        assert!(
            !h.running(5000),
            "nobody is told a port of a bridge that stops"
        );
        assert_eq!(state(h), "stopping");
        h.end(None, None);
        assert_eq!(state(h), "stopped");
        assert_eq!(of(&h.wait_for_change(-1))["state"], "stopped");
    }

    /// A whole bridge, with settings that keep it off the network. Not on Windows, whose firewall asks about
    /// every new test program that opens a UDP socket, as librqbit's session does for trackers.
    #[cfg(not(windows))]
    mod whole {
        use super::*;
        use crate::settings::{Settings, FILE};
        use crate::SESSION_DIR;
        use std::io::{Read, Write};

        /// A bridge logs, and counts panics, for the whole process: one test with one at a time.
        static ALONE: Mutex<()> = Mutex::new(());

        /// Directories and a configuration for them. Its settings keep the bridge off the network.
        fn bed(name: &str) -> (PathBuf, String) {
            let d = std::env::temp_dir().join(format!("mote-host-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&d);
            std::fs::create_dir_all(d.join("data")).unwrap();
            let quiet = Settings {
                dht: false,
                local_discovery: false,
                tracker_list: false,
                discover: false,
                fetch: false,
                health: false,
                ..Default::default()
            };
            std::fs::write(d.join("data").join(FILE), quiet.file_bytes()).unwrap();
            let c = json!({
                "v": 1, "origin": ORIGIN, "site": "https://mote.example",
                "data": d.join("data"), "cache": d.join("cache"), "keep": d.join("keep"),
                "name": "A phone", "cacheLimit": 3_000_000_000u64,
            });
            (d, c.to_string())
        }

        fn seq(h: &Host) -> i64 {
            of(&h.status())["seq"].as_i64().unwrap()
        }

        /// One that gives up sooner.
        fn with(save: Duration, shutdown: Duration, threads: Duration) -> &'static Host {
            let more = Duration::from_secs(1);
            Box::leak(Box::new(Host::with(Waits {
                start: Duration::from_secs(60),
                save,
                shutdown,
                threads,
                more,
            })))
        }

        fn code(s: &str) -> String {
            let v = of(s);
            assert_eq!(v["ok"], false, "{v}");
            v["error"]["code"].as_str().unwrap().to_string()
        }

        /// Port and token of a start that went well.
        fn up(s: &str) -> (u16, String) {
            let v = of(s);
            assert_eq!(v["ok"], true, "{v}");
            let t = v["token"].as_str().unwrap().to_string();
            assert!(crate::pairing::token_ok(&t));
            (v["port"].as_u64().unwrap() as u16, t)
        }

        /// (status, body)
        fn ask(port: u16, token: &str, how: &str, path: &str, origin: &str) -> (u16, Value) {
            let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
            s.set_read_timeout(Some(Duration::from_secs(30))).unwrap();
            write!(
            s,
            "{how} /{token}{path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: {origin}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        )
        .unwrap();
            let mut b = Vec::new();
            s.read_to_end(&mut b).unwrap();
            let t = String::from_utf8_lossy(&b).into_owned();
            let status = t[9..12].parse().unwrap();
            let body = t.split_once("\r\n\r\n").map_or("", |x| x.1);
            (status, serde_json::from_str(body).unwrap_or(Value::Null))
        }

        /// The next change after `v`, by `wait_for_change` as the app does. That one has no limit;
        /// a test has, or it holds `ALONE` for ever.
        fn next(h: &'static Host, v: &Value, want: &str) -> Value {
            let (seq, (tx, rx)) = (v["seq"].as_i64().unwrap(), mpsc::channel());
            std::thread::spawn(move || tx.send(h.wait_for_change(seq)));
            match rx.recv_timeout(Duration::from_secs(90)) {
                Ok(s) => of(&s),
                Err(_) => panic!("waited for {want}, and it stays {v}"),
            }
        }

        /// Waits for `want` after the change `since`.
        fn until(h: &'static Host, want: &str, since: i64) -> Value {
            let mut v = of(&h.status());
            while v["state"] != want || v["seq"].as_i64() <= Some(since) {
                v = next(h, &v, want);
            }
            v
        }

        fn files(d: &Path, out: &mut Vec<PathBuf>) {
            for e in std::fs::read_dir(d).unwrap() {
                let p = e.unwrap().path();
                if p.is_dir() {
                    files(&p, out);
                } else {
                    out.push(p);
                }
            }
        }

        #[test]
        fn it_starts_restarts_stops_and_starts_again() {
            let _one = ALONE.lock().unwrap_or_else(|e| e.into_inner());
            let (d, config) = bed("life");
            let h = host();
            assert_eq!(state(h), "stopped");
            assert_eq!(of(&h.stop())["ok"], true, "nothing to stop");
            assert_eq!(code(&h.start("{}")), "config");
            assert_eq!(state(h), "stopped", "a refused one changes nothing");

            let (port, token) = up(&h.start(&config));
            let s = of(&h.status());
            assert_eq!((&s["state"], &s["port"]), (&json!("running"), &json!(port)));
            assert!(
                !s.to_string().contains(&token),
                "only start tells the token"
            );
            assert_eq!(code(&h.start(&config)), "running");
            // a second one, as another process would be
            let other = host();
            assert_eq!(code(&other.start(&config)), "busy");
            assert_eq!(state(other), "failed");

            let (st, b) = ask(port, &token, "GET", "/bridge", ORIGIN);
            assert_eq!(st, 200);
            assert_eq!(b["install"]["state"], "embedded");
            assert_eq!(b["install"]["path"], Value::Null);
            assert_eq!(b["install"]["autostart"]["supported"], false);
            assert_eq!(b["update"]["can"], false);
            assert_eq!(b["update"]["why"], "host");
            // the same fields with and without the updater (`update.rs`, `no_update.rs`)
            let mut has: Vec<_> = b["update"].as_object().unwrap().keys().collect();
            has.sort();
            let all = [
                "can", "error", "found", "phase", "received", "result", "total", "why",
            ];
            assert_eq!(has, all);
            assert_eq!(b["update"]["phase"], "idle");
            assert_eq!(b["site"], "https://mote.example");
            assert_eq!(b["origins"], json!([ORIGIN]));
            assert_eq!(b["persistent"], true);
            assert_eq!(b["cacheDefault"], 3_000_000_000u64);
            assert_eq!(b["cacheLimit"], 3_000_000_000u64);
            let share = ask(port, &token, "GET", "/share", ORIGIN).1;
            assert_eq!(
                (&share["name"], &share["site"]),
                (&json!("A phone"), &json!("https://mote.example"))
            );
            // what the engine trusts is out of other apps' reach
            assert!(d.join("data").join(SESSION_DIR).is_dir());
            assert!(!d.join("cache").join(SESSION_DIR).exists());
            // one origin, and neither the site nor a built-in one
            for o in ["https://mote.example", SITE, "null"] {
                assert_eq!(ask(port, &token, "GET", "/bridge", o).0, 403, "{o}");
            }
            for p in ["/quit", "/pairing/rotate", "/update"] {
                let (st, b) = ask(port, &token, "POST", p, ORIGIN);
                assert_eq!(
                    (st, &b["error"]),
                    (409, &json!("the app owns this bridge")),
                    "{p}"
                );
            }

            let (st, _) = ask(port, &token, "POST", "/restart", ORIGIN);
            assert_eq!(st, 202);
            let since = s["seq"].as_i64().unwrap();
            // the port is never free for somebody else meanwhile
            #[cfg(unix)]
            let t = Instant::now();
            #[cfg(unix)]
            while of(&h.status())["seq"].as_i64() < Some(since + 2) {
                assert!(t.elapsed() < Duration::from_secs(90), "no other run");
                // not asked by connecting: one that comes just as the old listener closes is reset
                assert!(std::net::TcpListener::bind(("127.0.0.1", port)).is_err());
                std::thread::sleep(Duration::from_millis(1));
            }
            let v = until(h, "running", since);
            assert_eq!(v["port"], port, "the same port, another run");
            assert_eq!(
                ask(port, &token, "GET", "/bridge", ORIGIN).0,
                200,
                "still paired"
            );

            // a connection left open gets no answer after the stop, and there is no port to ask at
            let mut open = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
            assert_eq!(of(&h.stop())["ok"], true);
            assert_eq!(state(h), "stopped");
            let _ = write!(
                open,
                "GET /{token}/bridge HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
            );
            assert!(matches!(open.read(&mut [0; 16]), Ok(0) | Err(_)));
            assert!(std::net::TcpStream::connect(("127.0.0.1", port)).is_err());

            // nothing on disk tells the token, the log among it
            let mut all = Vec::new();
            files(&d, &mut all);
            assert!(all.iter().all(|f| !f.ends_with("pairing.json")));
            assert!(all.len() > 2);
            for f in &all {
                let b = std::fs::read(f).unwrap();
                let there = b.windows(token.len()).any(|w| w == token.as_bytes());
                assert!(!there, "{}", f.display());
            }

            let (_, again) = up(&h.start(&config));
            assert_ne!(again, token, "each start has its own");
            h.stop();
            assert_eq!(
                up(&other.start(&config)).1.len(),
                32,
                "the directory is free again"
            );
            other.stop();
            let _ = std::fs::remove_dir_all(&d);
        }

        /// A write that hangs past the end keeps the directory from everybody, and the app is told.
        #[test]
        fn a_thread_left_behind_keeps_the_lock_and_is_told() {
            let _one = ALONE.lock().unwrap_or_else(|e| e.into_inner());
            let (d, config) = bed("hang");
            let short = Duration::from_millis(200);
            let h = with(Duration::from_secs(60), short, short);
            let hang = || {
                let (tx, rx) = mpsc::channel();
                *h.trouble.lock().unwrap() = Some(Trouble::Write(rx));
                tx
            };
            // a stop
            let go = hang();
            let (port, _) = up(&h.start(&config));
            assert_eq!(code(&h.stop()), "hung");
            let s = of(&h.status());
            assert_eq!(
                (&s["state"], &s["error"]["code"]),
                (&json!("failed"), &json!("hung"))
            );
            assert!(
                std::net::TcpStream::connect(("127.0.0.1", port)).is_err(),
                "closed all the same"
            );
            assert_eq!(code(&h.start(&config)), "hung");
            assert_eq!(
                code(&host().start(&config)),
                "busy",
                "the lock is still held"
            );
            // the storage answers again
            go.send(()).unwrap();
            let t = h.lock().left.as_ref().unwrap().threads.clone();
            assert!(t.gone(Duration::from_secs(60)));
            let go = hang();
            let (port, token) = up(&h.start(&config));
            // a restart does not open the same files beside it either
            let before = seq(h);
            assert!(ask(port, &token, "POST", "/restart", ORIGIN).0 < 300);
            assert_eq!(until(h, "failed", before)["error"]["code"], "hung");
            assert_eq!(code(&host().start(&config)), "busy");
            go.send(()).unwrap();
            let t = h.lock().left.as_ref().unwrap().threads.clone();
            assert!(t.gone(Duration::from_secs(60)));
            assert_eq!(of(&h.stop())["ok"], true);
            let other = host();
            up(&other.start(&config));
            other.stop();
            let _ = std::fs::remove_dir_all(&d);
        }

        /// An end that never comes: `stop` answers all the same, and a start says why it cannot.
        #[test]
        fn an_end_that_hangs_is_cut_off() {
            let _one = ALONE.lock().unwrap_or_else(|e| e.into_inner());
            let (d, config) = bed("end");
            let two = Duration::from_secs(2);
            // saving waits for ever: given up, and nothing is left behind
            let h = with(two, Duration::from_secs(10), Duration::from_secs(60));
            *h.trouble.lock().unwrap() = Some(Trouble::Save);
            up(&h.start(&config));
            assert_eq!(code(&h.stop()), "storage");
            assert_eq!(of(&h.stop())["ok"], true, "gone by now");
            // the same for a restart; and the run after it is not cut off by that one's end
            *h.trouble.lock().unwrap() = Some(Trouble::Save);
            let (port, token) = up(&h.start(&config));
            let before = seq(h);
            assert!(ask(port, &token, "POST", "/restart", ORIGIN).0 < 300);
            let v = until(h, "restarting", before);
            assert_eq!(v["port"], port, "said as it begins, not once it is over");
            until(h, "failed", before);
            let (port, token) = up(&h.start(&config));
            let before = seq(h);
            assert!(ask(port, &token, "POST", "/restart", ORIGIN).0 < 300);
            until(h, "running", before);
            std::thread::sleep(two * 2);
            assert_eq!(state(h), "running");
            h.stop();
            // the bridge's own thread hangs
            let h = with(two, two, two);
            let (go, rx) = mpsc::channel();
            *h.trouble.lock().unwrap() = Some(Trouble::Own(rx));
            up(&h.start(&config));
            assert_eq!(code(&h.stop()), "hung");
            assert_eq!(state(h), "stopping");
            assert_eq!(code(&h.start(&config)), "hung");
            let before = seq(h);
            go.send(()).unwrap();
            until(h, "stopped", before);
            up(&h.start(&config));
            h.stop();
            let _ = std::fs::remove_dir_all(&d);
        }

        /// The network answers no name (a phone in a tunnel): the trackers' names, asked for at each
        /// start, hold up neither an end nor a restart.
        #[test]
        fn names_without_an_answer_do_not_hold_up_an_end() {
            let _one = ALONE.lock().unwrap_or_else(|e| e.into_inner());
            let (d, config) = bed("names");
            let two = Duration::from_secs(2);
            let h = with(Duration::from_secs(20), two, two);
            let stuck = crate::egress::names::tests::Stuck::new(THREAD);
            let asked = |more_than: usize| {
                let t = Instant::now();
                while stuck.count() <= more_than {
                    assert!(t.elapsed() < Duration::from_secs(30), "no name asked for");
                    std::thread::sleep(Duration::from_millis(5));
                }
                stuck.count()
            };
            let (port, token) = up(&h.start(&config));
            let first = asked(0);
            let before = seq(h);
            assert!(ask(port, &token, "POST", "/restart", ORIGIN).0 < 300);
            let v = until(h, "restarting", before);
            let v = next(h, &v, "running");
            assert_eq!(v["state"], "running", "{v}");
            asked(first);
            assert_eq!(of(&h.stop()), json!({ "v": 1, "ok": true }));
            assert_eq!(state(h), "stopped");
            drop(stuck);
            let _ = std::fs::remove_dir_all(&d);
        }

        /// The runtime's `build` panics when the system gives no thread.
        #[test]
        fn a_start_without_a_thread_fails_and_can_be_tried_again() {
            let _one = ALONE.lock().unwrap_or_else(|e| e.into_inner());
            let (d, config) = bed("thread");
            let h = host();
            *h.trouble.lock().unwrap() = Some(Trouble::NoThread);
            assert_eq!(code(&h.start(&config)), "panic");
            assert_eq!(state(h), "failed");
            up(&h.start(&config));
            h.stop();
            let _ = std::fs::remove_dir_all(&d);
        }

        /// `build` never returns when a later worker gets no thread: it waits for the first, which nobody ends.
        #[test]
        fn a_start_that_takes_long_can_be_waited_for_or_stopped() {
            let _one = ALONE.lock().unwrap_or_else(|e| e.into_inner());
            let (d, config) = bed("build");
            let h: &'static Host = Box::leak(Box::new(Host::with(Waits {
                start: Duration::from_secs(1),
                more: Duration::from_millis(200),
                ..WAITS
            })));
            let (go, rx) = mpsc::channel();
            *h.trouble.lock().unwrap() = Some(Trouble::Build(rx));
            assert_eq!(code(&h.start(&config)), "timeout");
            assert_eq!(state(h), "starting");
            assert_eq!(code(&h.start(&config)), "timeout");
            // the token is not for one who asks for something else
            let mut another = of(&config);
            another["origin"] = json!("https://mote.example");
            assert_eq!(code(&h.start(&another.to_string())), "running");
            // it was only slow
            go.send(()).unwrap();
            let port = until(h, "running", 0)["port"].clone();
            assert_eq!(code(&h.start(&another.to_string())), "running");
            let (p, token) = up(&h.start(&config));
            assert_eq!(port, p);
            assert_eq!(ask(p, &token, "GET", "/bridge", ORIGIN).0, 200);
            assert_eq!(code(&h.start(&config)), "running", "told once");
            assert_eq!(of(&h.stop())["ok"], true);
            // it hangs
            let (go, rx) = mpsc::channel();
            *h.trouble.lock().unwrap() = Some(Trouble::Build(rx));
            assert_eq!(code(&h.start(&config)), "timeout");
            // also while the app waits on in another `start`
            let again = config.clone();
            let second = std::thread::spawn(move || h.start(&again));
            let t = Instant::now();
            while h.lock().slow.is_some() {
                assert!(t.elapsed() < Duration::from_secs(30), "nobody waits on");
                std::thread::sleep(Duration::from_millis(1));
            }
            let t = Instant::now();
            assert_eq!(code(&h.stop()), "hung");
            assert!(t.elapsed() < WAITS.save, "not after the whole wait");
            assert_eq!(code(&second.join().unwrap()), "timeout");
            assert_eq!(state(h), "stopping");
            assert_eq!(code(&h.start(&config)), "hung");
            // once stopped nobody is told a port any more
            go.send(()).unwrap();
            let v = until(h, "stopped", 0);
            assert_eq!((&v["port"], &v["error"]), (&Value::Null, &Value::Null));
            let other = host();
            up(&other.start(&config));
            other.stop();
            let _ = std::fs::remove_dir_all(&d);
        }

        #[test]
        fn a_panic_ends_the_bridge_and_not_the_program() {
            let _one = ALONE.lock().unwrap_or_else(|e| e.into_inner());
            let (d, config) = bed("panic");
            let h = host();
            let boom = |name: &str| {
                let t = std::thread::Builder::new().name(name.into());
                let r = t.spawn(|| panic!("a test's own panic")).unwrap().join();
                assert!(r.is_err());
            };
            let (port, _) = up(&h.start(&config));
            boom("somebody else's");
            assert_eq!(state(h), "running", "not this bridge's");
            boom(THREAD);
            let v = until(h, "failed", 0);
            assert_eq!(v["error"]["code"], "panic");
            assert_eq!(v["port"], Value::Null);
            // the page may still be open: the port is not for another app until the app says so
            let took = || std::net::TcpListener::bind(("127.0.0.1", port)).is_ok();
            assert!(!took());
            assert_eq!(of(&h.stop())["ok"], true);
            assert!(took(), "free after a stop");
            let (port, _) = up(&h.start(&config));
            let before = seq(h);
            boom(THREAD);
            until(h, "failed", before);
            assert!(std::net::TcpListener::bind(("127.0.0.1", port)).is_err());
            up(&h.start(&config));
            h.stop();
            assert_eq!(state(h), "stopped");
            let _ = std::fs::remove_dir_all(&d);
        }
    }
}
