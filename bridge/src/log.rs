//! The bridge's log file, `<data>/bridge.log`. A bridge started at login has no console
//! (`--background` runs without a window), so without it every line it prints is lost, as are
//! librqbit's own warnings and a panic (release builds abort).
//!
//! `logln!` / `elogln!` print exactly as `println!` / `eprintln!` did and also queue the line for
//! the file. A thread of its own writes the file, so a slow disk never holds up the runtime; a full
//! queue drops lines (and says how many). The file is capped at 1 MiB with one older file
//! (`bridge.log.1`), each line has a UTC time, every line goes through `redact` (no token, pairing
//! link, link key, pair secret or tracker passkey) and through `Limiter` (a line that repeats is
//! written at most 5 times a minute). There is no file in a temporary run (no data directory to
//! keep), like `dht.json`. `Tap` is a minimal `tracing` subscriber for librqbit: WARN and ERROR from
//! every target, and its INFO lines about checking a torrent's data.

use std::{
    collections::HashMap,
    fmt::Write as _,
    io::Write as _,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc, Mutex, OnceLock,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

pub const FILE: &str = "bridge.log";
pub const OLD: &str = "bridge.log.1";
/// Size of `bridge.log` before it becomes `bridge.log.1`.
pub const CAP: u64 = 1 << 20;
/// Lines waiting for the writer thread; more are dropped (and counted).
const QUEUE: usize = 1024;
/// Lines kept before the data directory is known (the start of `run`).
const EARLY: usize = 256;
/// Longest line written (longer ones are cut, at a character boundary).
const MAX_LINE: usize = 4096;
/// The same line at most this often per window.
pub const REPEATS: u32 = 5;
/// All lines at most this often per window.
pub const BUDGET: u32 = 300;
pub const WINDOW: u64 = 60;
/// librqbit's module that checks a torrent's data ("Doing initial checksum validation", "Initial
/// check results"); its INFO lines are kept, the rest of librqbit's INFO is not.
const CHECK_TARGET: &str = "librqbit::torrent_state::initializing";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Level {
    Info,
    Warn,
    Error,
    Panic,
}

impl Level {
    fn word(self) -> &'static str {
        match self {
            Level::Info => "INFO",
            Level::Warn => "WARN",
            Level::Error => "ERROR",
            Level::Panic => "PANIC",
        }
    }
}

/// `println!` that also goes to the log file.
macro_rules! logln {
    ($($t:tt)*) => {{
        let s = format!($($t)*);
        println!("{s}");
        $crate::log::line($crate::log::Level::Info, &s);
    }};
}

/// `eprintln!` that also goes to the log file.
macro_rules! elogln {
    ($($t:tt)*) => {{
        let s = format!($($t)*);
        eprintln!("{s}");
        $crate::log::line($crate::log::Level::Warn, &s);
    }};
}

enum State {
    /// Before `start` / `none`: lines are kept (at most `EARLY`).
    Early(Vec<String>),
    Open(mpsc::SyncSender<String>),
    /// No file in this run.
    Off,
}

struct Sink {
    state: State,
    limiter: Limiter,
    /// Lines a full queue dropped since the last one written.
    dropped: u64,
}

static SINK: Mutex<Sink> = Mutex::new(Sink {
    state: State::Early(Vec::new()),
    limiter: Limiter::new(),
    dropped: 0,
});
/// Where the file is, once `start` opened it (the panic hook writes there itself).
static PATH: OnceLock<PathBuf> = OnceLock::new();
/// Lines queued and not yet written.
static PENDING: AtomicUsize = AtomicUsize::new(0);
/// A write failed once: said on stderr, never again.
static FAILED: AtomicBool = AtomicBool::new(false);

fn sink() -> std::sync::MutexGuard<'static, Sink> {
    SINK.lock().unwrap_or_else(|e| e.into_inner())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// One line for the file (the console has already printed it).
pub fn line(level: Level, text: &str) {
    let ms = now_ms();
    let text = redact(text);
    let mut s = sink();
    if matches!(s.state, State::Off) {
        return;
    }
    let (write, notes) = s.limiter.admit(&text, ms / 1000);
    let mut out: Vec<String> = notes
        .iter()
        .map(|n| format_line(ms, Level::Info, n))
        .collect();
    if write {
        out.push(format_line(ms, level, &text));
    }
    for l in out {
        push(&mut s, l, ms);
    }
}

fn push(s: &mut Sink, l: String, ms: u64) {
    match &mut s.state {
        State::Off => {}
        State::Early(v) => {
            if v.len() < EARLY {
                v.push(l);
            }
        }
        State::Open(tx) => {
            if s.dropped > 0 {
                let n = format_line(
                    ms,
                    Level::Warn,
                    &format!("log: {} lines not written (queue full)", s.dropped),
                );
                PENDING.fetch_add(1, Ordering::SeqCst);
                if tx.try_send(n).is_err() {
                    PENDING.fetch_sub(1, Ordering::SeqCst);
                    s.dropped += 1;
                    return;
                }
                s.dropped = 0;
            }
            PENDING.fetch_add(1, Ordering::SeqCst);
            if tx.try_send(l).is_err() {
                PENDING.fetch_sub(1, Ordering::SeqCst);
                s.dropped += 1;
            }
        }
    }
}

/// A temporary run (no data directory kept): no file, and what was kept so far is dropped.
pub fn none() {
    sink().state = State::Off;
}

/// Open `<data>/bridge.log` and write what was kept so far. A file that cannot be opened is said
/// once on stderr; the bridge runs on without one.
pub fn start(data: &Path) {
    let path = data.join(FILE);
    let file = match open(&path) {
        Ok(f) => f,
        Err(e) => {
            eprintln!(
                "log: could not open {} ({e}); no log file in this run",
                path.display()
            );
            FAILED.store(true, Ordering::SeqCst);
            none();
            return;
        }
    };
    let _ = PATH.set(path.clone());
    let (tx, rx) = mpsc::sync_channel::<String>(QUEUE);
    let len = file.metadata().map_or(0, |m| m.len());
    let spawned = std::thread::Builder::new()
        .name("mote-log".into())
        .spawn(move || writer(rx, path, Some(file), len));
    let mut s = sink();
    if spawned.is_err() {
        s.state = State::Off;
        return;
    }
    let early = match std::mem::replace(&mut s.state, State::Open(tx)) {
        State::Early(v) => v,
        _ => Vec::new(),
    };
    let ms = now_ms();
    for l in early {
        push(&mut s, l, ms);
    }
}

/// Append, created owner-only where the platform has modes (as `pairing.json`). On Windows the
/// data directory is under the user's own profile.
fn open(path: &Path) -> std::io::Result<std::fs::File> {
    let mut o = std::fs::OpenOptions::new();
    o.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    o.open(path)
}

fn writer(
    rx: mpsc::Receiver<String>,
    path: PathBuf,
    mut file: Option<std::fs::File>,
    mut len: u64,
) {
    while let Ok(first) = rx.recv() {
        let mut batch = vec![first];
        while let Ok(l) = rx.try_recv() {
            batch.push(l);
        }
        for l in &batch {
            if rotate_needed(len + l.len() as u64, CAP) && len > 0 {
                file = None; // closed before the rename (Windows)
                rotate(&path);
                len = 0;
            }
            if file.is_none() {
                file = open(&path).map_err(failed).ok();
                len = file
                    .as_ref()
                    .and_then(|f| f.metadata().ok())
                    .map_or(0, |m| m.len());
            }
            if let Some(f) = &mut file {
                match f.write_all(l.as_bytes()) {
                    Ok(()) => len += l.len() as u64,
                    Err(e) => {
                        failed(e);
                        file = None;
                    }
                }
            }
        }
        if let Some(f) = &mut file {
            let _ = f.flush();
        }
        PENDING.fetch_sub(batch.len(), Ordering::SeqCst);
    }
}

fn failed(e: std::io::Error) {
    if !FAILED.swap(true, Ordering::SeqCst) {
        eprintln!("log: could not write the log file ({e}); later failures are not shown");
    }
}

/// The file would pass the cap with this much in it: move it to `bridge.log.1` first.
pub fn rotate_needed(len: u64, cap: u64) -> bool {
    len > cap
}

/// `bridge.log` becomes `bridge.log.1` (an older one is replaced).
pub fn rotate(path: &Path) {
    let old = path.with_file_name(OLD);
    let _ = std::fs::remove_file(&old);
    if let Err(e) = std::fs::rename(path, &old) {
        failed(e);
        // could not be moved: start it afresh rather than grow past the cap
        let _ = std::fs::remove_file(path);
    }
}

/// `2026-12-24T09:05:01.042Z WARN text`, one per line of `text` (control characters dropped),
/// cut at `MAX_LINE`, ending in a newline.
pub fn format_line(unix_ms: u64, level: Level, text: &str) -> String {
    let (y, mo, d, h, mi, s) = utc(unix_ms / 1000);
    let stamp = format!(
        "{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{:03}Z {}",
        unix_ms % 1000,
        level.word()
    );
    let mut out = String::new();
    let lines: Vec<&str> = text.split('\n').collect();
    for l in lines {
        let clean: String = l
            .chars()
            .map(|c| if c == '\t' { ' ' } else { c })
            .filter(|c| !c.is_control())
            .collect();
        let mut one = if clean.is_empty() {
            stamp.clone()
        } else {
            format!("{stamp} {clean}")
        };
        if one.len() > MAX_LINE {
            let mut cut = MAX_LINE;
            while !one.is_char_boundary(cut) {
                cut -= 1;
            }
            one.truncate(cut);
            one.push('…');
        }
        out.push_str(&one);
        out.push('\n');
    }
    out
}

/// Unix seconds as UTC (year, month, day, hour, minute, second); Howard Hinnant's civil_from_days.
fn utc(secs: u64) -> (i64, u32, u32, u32, u32, u32) {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = yoe + era * 400 + i64::from(m <= 2);
    (
        y,
        m,
        d,
        (rem / 3600) as u32,
        (rem % 3600 / 60) as u32,
        (rem % 60) as u32,
    )
}

const HIDDEN: &str = "[redacted]";

/// What a line may say in the file. URLs keep only their shareable form
/// (`netguard::tracker_shareable`): another URL keeps its scheme, host and port, and a path other
/// than `/announce` becomes `/[redacted]` (a passkey, a token, a link key); a host label that looks
/// like a key goes too. A magnet's `tr=` is kept only when it is shareable. The pairing link's
/// `#b=<port>.<token>` loses both. Any other run of 32 or more hex digits (the token, a link key, a
/// ticket, a pair's secret) goes, except 40 (an info-hash).
pub fn redact(text: &str) -> String {
    let t = urls(text);
    let t = magnet_trackers(&t);
    let t = pairing(&t);
    hex_runs(&t)
}

fn scheme_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')
}

fn url_end(c: char) -> bool {
    c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>' | '`' | ')' | '}' | '|')
}

fn urls(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find("://") {
        let head = &rest[..i];
        let start = head
            .char_indices()
            .rev()
            .take_while(|&(_, c)| scheme_char(c))
            .last()
            .map_or(i, |(j, _)| j);
        // the scheme starts with a letter; skip anything before one
        let start = head[start..]
            .char_indices()
            .find(|&(_, c)| c.is_ascii_alphabetic())
            .map_or(i, |(j, _)| start + j);
        if start == i {
            out.push_str(&rest[..i + 3]);
            rest = &rest[i + 3..];
            continue;
        }
        let tail = &rest[i + 3..];
        let mut end = tail.find(url_end).unwrap_or(tail.len());
        while end > 0 && tail[..end].ends_with(['.', ',', ';', ':', '!', '?']) {
            end -= 1;
        }
        let url = &rest[start..i + 3 + end];
        out.push_str(&rest[..start]);
        out.push_str(&shareable_url(url));
        rest = &rest[i + 3 + end..];
    }
    out.push_str(rest);
    out
}

/// One URL in the form a log may hold.
fn shareable_url(url: &str) -> String {
    if crate::netguard::tracker_shareable(url) {
        return url.to_string();
    }
    let scheme = url.split("://").next().unwrap_or("");
    let Ok(u) = url::Url::parse(url) else {
        return format!("{scheme}://{HIDDEN}");
    };
    let host = match u.host_str() {
        Some(h) if !crate::netguard::token_label(h) => h.to_string(),
        _ => HIDDEN.to_string(),
    };
    let port = u.port().map(|p| format!(":{p}")).unwrap_or_default();
    let clean = u.username().is_empty()
        && u.password().is_none()
        && u.query().is_none()
        && u.fragment().is_none();
    let path = match u.path() {
        p @ ("" | "/" | "/announce" | "/announce.php") if clean => p.to_string(),
        _ => format!("/{HIDDEN}"),
    };
    format!("{scheme}://{host}{port}{path}")
}

/// `tr=` in a magnet link (percent-encoded, so `urls` does not see it).
fn magnet_trackers(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find("tr=") {
        let after_sep = i > 0 && matches!(rest.as_bytes()[i - 1], b'?' | b'&');
        out.push_str(&rest[..i + 3]);
        rest = &rest[i + 3..];
        if !after_sep {
            continue;
        }
        let end = rest
            .find(|c: char| c == '&' || url_end(c))
            .unwrap_or(rest.len());
        let v = &rest[..end];
        let decoded = url::form_urlencoded::parse(format!("x={v}").as_bytes())
            .next()
            .map(|(_, d)| d.into_owned())
            .unwrap_or_default();
        if crate::netguard::tracker_shareable(&decoded) {
            out.push_str(v);
        } else {
            out.push_str(HIDDEN);
        }
        rest = &rest[end..];
    }
    out.push_str(rest);
    out
}

/// The pairing link's fragment, `#b=<port>.<token>`.
fn pairing(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find("#b=") {
        out.push_str(&rest[..i + 3]);
        rest = &rest[i + 3..];
        let end = rest
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '.'))
            .unwrap_or(rest.len());
        if end > 0 {
            out.push_str(HIDDEN);
        }
        rest = &rest[end..];
    }
    out.push_str(rest);
    out
}

/// Runs of letters and digits that are all hex, 32 long or more, and not 40 (an info-hash).
fn hex_runs(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut run = String::new();
    let flush = |run: &mut String, out: &mut String| {
        if run.len() >= 32 && run.len() != 40 && run.bytes().all(|b| b.is_ascii_hexdigit()) {
            out.push_str(HIDDEN);
        } else {
            out.push_str(run);
        }
        run.clear();
    };
    for c in text.chars() {
        if c.is_ascii_alphanumeric() {
            run.push(c);
        } else {
            flush(&mut run, &mut out);
            out.push(c);
        }
    }
    flush(&mut run, &mut out);
    out
}

/// Keeps a line that repeats from filling the file: in each `WINDOW` (fixed, from the first line
/// in it) the same text is written at most `REPEATS` times and all lines at most `BUDGET` times.
/// What was held back is said at the first line of a later window ("… repeated K times").
pub struct Limiter {
    window: u64,
    seen: Option<HashMap<String, (u32, u64)>>,
    total: u32,
    over: u64,
}

/// Distinct lines counted per window; more are counted only against `BUDGET`.
const KEYS: usize = 1024;

impl Limiter {
    pub const fn new() -> Self {
        Limiter {
            window: 0,
            seen: None,
            total: 0,
            over: 0,
        }
    }

    /// Whether to write `text` at `now` (Unix seconds), and notes to write before it.
    pub fn admit(&mut self, text: &str, now: u64) -> (bool, Vec<String>) {
        let mut notes = Vec::new();
        if self.seen.is_none() || now >= self.window + WINDOW || now < self.window {
            if let Some(seen) = self.seen.take() {
                let mut held: Vec<(&String, &u64)> = seen
                    .iter()
                    .filter(|(_, (_, h))| *h > 0)
                    .map(|(k, (_, h))| (k, h))
                    .collect();
                held.sort();
                for (k, h) in held {
                    let mut k = k.clone();
                    if k.len() > 200 {
                        let mut cut = 200;
                        while !k.is_char_boundary(cut) {
                            cut -= 1;
                        }
                        k.truncate(cut);
                        k.push('…');
                    }
                    notes.push(format!("… repeated {h} more times: {k}"));
                }
            }
            if self.over > 0 {
                notes.push(format!(
                    "… {} lines not written (more than {BUDGET} a minute)",
                    self.over
                ));
            }
            self.window = now;
            self.seen = Some(HashMap::new());
            self.total = 0;
            self.over = 0;
        }
        let seen = self.seen.get_or_insert_with(HashMap::new);
        if self.total >= BUDGET {
            self.over += 1;
            return (false, notes);
        }
        let entry = if seen.len() < KEYS || seen.contains_key(text) {
            Some(seen.entry(text.to_string()).or_insert((0, 0)))
        } else {
            None
        };
        if let Some(e) = entry {
            if e.0 >= REPEATS {
                e.1 += 1;
                return (false, notes);
            }
            e.0 += 1;
        }
        self.total += 1;
        (true, notes)
    }
}

/// Waits (at most `wait`) for queued lines to reach the file: before the process ends.
pub fn flush(wait: Duration) {
    if PATH.get().is_none() {
        return;
    }
    let until = std::time::Instant::now() + wait;
    while PENDING.load(Ordering::SeqCst) > 0 && std::time::Instant::now() < until {
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// The panic as one line: where, in which thread, and what it said.
pub fn panic_text(
    message: Option<&str>,
    at: Option<(&str, u32, u32)>,
    thread: Option<&str>,
) -> String {
    let mut s = String::from("panic");
    if let Some(t) = thread {
        let _ = write!(s, " in thread '{t}'");
    }
    if let Some((f, l, c)) = at {
        let _ = write!(s, " at {f}:{l}:{c}");
    }
    let _ = write!(s, ": {}", message.unwrap_or("(no message)"));
    s
}

/// Writes a panic to the file before the process ends (release builds abort), after giving queued
/// lines a moment to reach it. Then the panic is printed as before.
pub fn panic_hook() {
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let p = info.payload();
        let message = p
            .downcast_ref::<&str>()
            .copied()
            .or_else(|| p.downcast_ref::<String>().map(String::as_str));
        let at = info.location().map(|l| (l.file(), l.line(), l.column()));
        let current = std::thread::current();
        let text = panic_text(message, at, current.name());
        if let Some(path) = PATH.get() {
            flush(Duration::from_millis(300));
            if let Ok(mut f) = open(path) {
                let _ = f.write_all(format_line(now_ms(), Level::Panic, &redact(&text)).as_bytes());
                let _ = f.sync_all();
            }
        }
        before(info);
    }));
}

/// librqbit's events, through `tracing`: WARN and ERROR from any target, INFO from the data check.
/// Spans are never enabled (librqbit's are all DEBUG or TRACE), so they cost nothing.
pub struct Tap<F>(pub F);

/// Installs `Tap` for the whole process, writing to the log (once; a second call changes nothing).
pub fn tap() {
    let _ = tracing::subscriber::set_global_default(Tap(line));
}

fn wanted(m: &tracing::Metadata<'_>) -> bool {
    m.is_event()
        && (*m.level() <= tracing::Level::WARN
            || (*m.level() == tracing::Level::INFO && m.target().starts_with(CHECK_TARGET)))
}

impl<F: Fn(Level, &str) + Send + Sync + 'static> tracing::Subscriber for Tap<F> {
    fn register_callsite(
        &self,
        m: &'static tracing::Metadata<'static>,
    ) -> tracing::subscriber::Interest {
        if wanted(m) {
            tracing::subscriber::Interest::always()
        } else {
            tracing::subscriber::Interest::never()
        }
    }
    fn enabled(&self, m: &tracing::Metadata<'_>) -> bool {
        wanted(m)
    }
    fn max_level_hint(&self) -> Option<tracing::level_filters::LevelFilter> {
        Some(tracing::level_filters::LevelFilter::INFO)
    }
    fn new_span(&self, _: &tracing::span::Attributes<'_>) -> tracing::span::Id {
        tracing::span::Id::from_u64(1)
    }
    fn record(&self, _: &tracing::span::Id, _: &tracing::span::Record<'_>) {}
    fn record_follows_from(&self, _: &tracing::span::Id, _: &tracing::span::Id) {}
    fn event(&self, e: &tracing::Event<'_>) {
        let m = e.metadata();
        let mut v = Fields::default();
        e.record(&mut v);
        let level = match *m.level() {
            tracing::Level::ERROR => Level::Error,
            tracing::Level::WARN => Level::Warn,
            _ => Level::Info,
        };
        (self.0)(level, &event_text(m.target(), &v.message, &v.rest));
    }
    fn enter(&self, _: &tracing::span::Id) {}
    fn exit(&self, _: &tracing::span::Id) {}
}

/// `target: message k=v k=v`.
fn event_text(target: &str, message: &str, rest: &str) -> String {
    format!("{target}: {message}{rest}")
}

#[derive(Default)]
struct Fields {
    message: String,
    rest: String,
}

impl tracing::field::Visit for Fields {
    fn record_str(&mut self, f: &tracing::field::Field, v: &str) {
        if f.name() == "message" {
            self.message = v.to_string();
        } else {
            let _ = write!(self.rest, " {}={v}", f.name());
        }
    }
    fn record_debug(&mut self, f: &tracing::field::Field, v: &dyn std::fmt::Debug) {
        if f.name() == "message" {
            self.message = format!("{v:?}");
        } else {
            let _ = write!(self.rest, " {}={v:?}", f.name());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";
    const HASH: &str = "08ada5a7a6183aae1e09d831df6748d566095a10";

    #[test]
    fn a_line_has_a_utc_time_and_its_level() {
        // 2026-12-24 09:05:01.042 UTC
        let ms = 1_798_103_101_042;
        assert_eq!(
            format_line(ms, Level::Warn, "cache: x"),
            "2026-12-24T09:05:01.042Z WARN cache: x\n"
        );
        assert_eq!(
            format_line(0, Level::Info, ""),
            "1970-01-01T00:00:00.000Z INFO\n"
        );
        // a leap day, and the end of a year
        assert!(format_line(1_709_164_800_000, Level::Error, "a")
            .starts_with("2024-02-29T00:00:00.000Z ERROR a"));
        assert!(format_line(1_798_761_599_999, Level::Panic, "b")
            .starts_with("2026-12-31T23:59:59.999Z PANIC b"));
    }

    #[test]
    fn each_line_of_a_message_gets_its_time_and_control_characters_go() {
        let s = format_line(
            0,
            Level::Info,
            "Mote bridge running\nPairing link: x\x1b[31m\ttab\r",
        );
        assert_eq!(
            s,
            "1970-01-01T00:00:00.000Z INFO Mote bridge running\n1970-01-01T00:00:00.000Z INFO Pairing link: x[31m tab\n"
        );
        let long = "é".repeat(MAX_LINE);
        let s = format_line(0, Level::Info, &long);
        assert!(s.len() <= MAX_LINE + "…\n".len() && s.ends_with("…\n"));
    }

    #[test]
    fn rotates_only_past_the_cap() {
        assert!(!rotate_needed(0, CAP));
        assert!(!rotate_needed(CAP, CAP));
        assert!(rotate_needed(CAP + 1, CAP));
    }

    #[test]
    fn rotation_keeps_one_older_file() {
        let d = std::env::temp_dir().join(format!("mote-log-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let p = d.join(FILE);
        std::fs::write(&p, b"first").unwrap();
        rotate(&p);
        assert!(!p.exists());
        assert_eq!(std::fs::read(d.join(OLD)).unwrap(), b"first");
        std::fs::write(&p, b"second").unwrap();
        rotate(&p);
        assert_eq!(std::fs::read(d.join(OLD)).unwrap(), b"second");
        // the writer: past the cap the file moves aside before the line that would pass it
        let (tx, rx) = mpsc::sync_channel(8);
        let line = "x".repeat(600) + "\n";
        std::fs::write(&p, "y".repeat((CAP - 100) as usize)).unwrap();
        PENDING.fetch_add(2, Ordering::SeqCst);
        tx.send(line.clone()).unwrap();
        tx.send(line.clone()).unwrap();
        drop(tx);
        let f = open(&p).unwrap();
        writer(rx, p.clone(), Some(f), CAP - 100);
        assert_eq!(std::fs::read_to_string(&p).unwrap(), line.repeat(2));
        assert_eq!(std::fs::metadata(d.join(OLD)).unwrap().len(), CAP - 100);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&p).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn the_token_in_a_path_goes() {
        assert_eq!(
            redact(&format!("GET /{TOKEN}/t/{HASH}/0 failed")),
            format!("GET /[redacted]/t/{HASH}/0 failed")
        );
        assert_eq!(
            redact(&format!("http://127.0.0.1:50123/{TOKEN}/state")),
            "http://127.0.0.1:50123/[redacted]"
        );
    }

    #[test]
    fn the_pairing_link_goes() {
        assert_eq!(
            redact(&format!(
                "Pairing link: https://jaminb.github.io/mote/#b=50123.{TOKEN}"
            )),
            "Pairing link: https://jaminb.github.io/[redacted]"
        );
        assert_eq!(
            redact(&format!("Opening http://192.168.1.5:8137/#b=50123.{TOKEN}")),
            "Opening http://192.168.1.5:8137/[redacted]"
        );
        assert_eq!(
            redact(&format!("#b=50123.{TOKEN} and on")),
            "#b=[redacted] and on"
        );
        assert_eq!(redact("MOTE_RESUME=50123.0123"), "MOTE_RESUME=50123.0123");
    }

    #[test]
    fn keys_and_secrets_go_but_an_info_hash_stays() {
        let secret = TOKEN.repeat(2);
        assert_eq!(redact(&format!("key {TOKEN}.")), "key [redacted].");
        assert_eq!(redact(&format!("secret={secret}")), "secret=[redacted]");
        assert_eq!(
            redact(&format!("cache: evicting {HASH}")),
            format!("cache: evicting {HASH}")
        );
        // upper case and a short hex run stay as they were too: only 32+ goes
        assert_eq!(redact("id deadbeef"), "id deadbeef");
        assert_eq!(redact(&TOKEN.to_uppercase()), "[redacted]");
    }

    #[test]
    fn trackers_keep_only_their_shareable_form() {
        // a passkey in the path, the query, credentials, a key-like label
        assert_eq!(
            redact("tracker http://tracker.example.org/a1b2c3d4e5/announce refused"),
            "tracker http://tracker.example.org/[redacted] refused"
        );
        assert_eq!(
            redact("https://tracker.example.org:443/announce?passkey=abc123"),
            "https://tracker.example.org/[redacted]"
        );
        assert_eq!(
            redact("udp://user:pw@tracker.example.org:6969/announce"),
            "udp://tracker.example.org:6969/[redacted]"
        );
        assert_eq!(
            redact("https://k3j4h5g6f7d8s9a0.tracker.example.org/announce"),
            "https://[redacted]/announce"
        );
        // a magnet's trackers, percent-encoded
        let m = format!(
            "magnet:?xt=urn:btih:{HASH}&tr=http%3A%2F%2Ftracker.example.org%2Fa1b2c3d4e5%2Fannounce&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce"
        );
        assert_eq!(
            redact(&m),
            format!("magnet:?xt=urn:btih:{HASH}&tr=[redacted]&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce")
        );
    }

    #[test]
    fn ordinary_lines_are_left_as_they_are() {
        for l in [
            "Trackers: 3 stored tracker(s) not used (not public); kept",
            "udp://tracker.opentrackr.org:1337/announce answered",
            "Kept C:\\Users\\someone\\Downloads\\Mote\\Sintel\\sintel.mp4",
            "Cache: /home/x/.cache/mote (limit 20.00 GB)",
            "Mote bridge running on 127.0.0.1:50123",
            "scheme-less ://thing and a lone tr=x",
            "",
            "日本語のファイル名",
        ] {
            assert_eq!(redact(l), l);
        }
        assert_eq!(
            redact("see https://example.org/."),
            "see https://example.org/."
        );
    }

    #[test]
    fn a_repeated_line_is_written_a_few_times_a_minute() {
        let mut l = Limiter::new();
        for _ in 0..REPEATS {
            assert_eq!(l.admit("same", 100), (true, vec![]));
        }
        assert_eq!(l.admit("same", 120), (false, vec![]));
        assert_eq!(l.admit("same", 159), (false, vec![]));
        assert_eq!(l.admit("other", 159), (true, vec![]));
        // the next window says what was held back first
        let (w, notes) = l.admit("other", 160);
        assert!(w);
        assert_eq!(notes, vec!["… repeated 2 more times: same".to_string()]);
        assert_eq!(l.admit("same", 161), (true, vec![]));
    }

    #[test]
    fn all_lines_together_have_a_budget() {
        let mut l = Limiter::new();
        for i in 0..BUDGET {
            assert!(l.admit(&format!("line {i}"), 5).0);
        }
        assert!(!l.admit("one more", 5).0);
        assert!(!l.admit("and another", 64).0);
        let (w, notes) = l.admit("later", 65);
        assert!(w);
        assert_eq!(
            notes,
            vec![format!(
                "… 2 lines not written (more than {BUDGET} a minute)"
            )]
        );
        // a clock set back starts a window too
        assert!(l.admit("later", 10).0);
    }

    #[test]
    fn a_panic_reads_as_one_line() {
        assert_eq!(
            panic_text(Some("boom"), Some(("src/store.rs", 12, 5)), Some("main")),
            "panic in thread 'main' at src/store.rs:12:5: boom"
        );
        assert_eq!(panic_text(None, None, None), "panic: (no message)");
    }

    #[test]
    fn the_subscriber_keeps_warnings_and_the_data_check() {
        let got = std::sync::Arc::new(Mutex::new(Vec::new()));
        let into = got.clone();
        let tap = Tap(move |l: Level, s: &str| into.lock().unwrap().push((l, s.to_string())));
        tracing::subscriber::with_default(tap, || {
            tracing::warn!(target: "librqbit::torrent_state::initializing", id = 3, "data corrupted, ignoring fastresume data");
            tracing::error!(target: "librqbit::session", "error persisting");
            tracing::debug!(target: "librqbit::torrent_state::initializing", "not this");
            tracing::trace!(target: "librqbit::peer_connection", "nor this");
            tracing::info!(target: "librqbit::session", "nor INFO elsewhere");
            tracing::info!(target: "librqbit::torrent_state::initializing", "Doing initial checksum validation, this might take a while...");
            let s = tracing::debug_span!("torrent", id = 3);
            let _g = s.enter();
            tracing::info!(target: "librqbit::torrent_state::initializing", torrent = 3, "Initial check results: have {}, needed {}", "1 MiB", "2 MiB");
        });
        let got = got.lock().unwrap().clone();
        assert_eq!(
            got,
            vec![
                (Level::Warn, "librqbit::torrent_state::initializing: data corrupted, ignoring fastresume data id=3".to_string()),
                (Level::Error, "librqbit::session: error persisting".to_string()),
                (Level::Info, "librqbit::torrent_state::initializing: Doing initial checksum validation, this might take a while...".to_string()),
                (Level::Info, "librqbit::torrent_state::initializing: Initial check results: have 1 MiB, needed 2 MiB torrent=3".to_string()),
            ]
        );
    }
}
