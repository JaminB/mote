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
/// Most bytes one message (all its lines) may take in the file.
const MAX_MESSAGE: usize = 16 * 1024;
/// The same line of the bridge's own at most this often per window.
pub const REPEATS: u32 = 5;
/// The bridge's own lines at most this often per window: high, since a start-up says a line per
/// torrent and a big library has hundreds.
pub const BUDGET: u32 = 2000;
/// librqbit's lines from one place in its code at most this often per window. Its texts carry peer
/// addresses and chunk numbers, so they are limited by where they come from, not by what they say.
pub const PER_SITE: u32 = 10;
/// All of librqbit's lines at most this often per window, apart from the bridge's own, so a
/// hostile swarm cannot hide them.
pub const LIB_BUDGET: u32 = 120;
pub const WINDOW: u64 = 60;
/// librqbit's data-check lines (one or two per torrent, which a start-up with a big library has
/// hundreds of) at most this often per window, counted by text, apart from its other lines.
pub const CHECK_BUDGET: u32 = 1000;
/// Longest key a limiter counts by (a longer one is cut).
const KEY_MAX: usize = 256;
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

/// `logln!` for a line that names a place on this machine (a directory, the install path): the
/// console prints it as formatted, the file gets `$log` (a `&str`), which names none, since a
/// log is a file people send. No `logln!` / `elogln!` formats a `.display()` (a scan in `store`).
/// `@to print, file,` names where each goes (the tests' recorders); without it, stdout and the log.
macro_rules! logln_at {
    (@to $print:expr, $file:expr, $level:expr, $log:expr, $($t:tt)*) => {{
        let s = format!($($t)*);
        ($print)(&s);
        ($file)($level, $log);
    }};
    ($log:expr, $($t:tt)*) => {
        logln_at!(@to |s: &str| println!("{s}"), $crate::log::line, $crate::log::Level::Info, $log, $($t)*)
    };
}

/// `elogln!` as `logln_at!` is to `logln!`.
macro_rules! elogln_at {
    ($log:expr, $($t:tt)*) => {
        logln_at!(@to |s: &str| eprintln!("{s}"), $crate::log::line, $crate::log::Level::Warn, $log, $($t)*)
    };
}

enum State {
    /// Before `start` / `none`: lines are kept (at most `EARLY`).
    Early(Vec<String>),
    Open(mpsc::SyncSender<String>),
    /// No file in this run.
    Off,
}

/// Where a line comes from, for `Limiter`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Origin<'a> {
    Bridge,
    /// librqbit, through `Tap`: its target and place in the code.
    Lib(&'a str),
}

/// What happens to a line before the writer thread: the limiter, the early buffer, the queue.
struct Sink {
    state: State,
    limiter: Limiter,
    /// Lines a full queue dropped since the last one written.
    dropped: u64,
}

impl Sink {
    const fn new() -> Self {
        Sink {
            state: State::Early(Vec::new()),
            limiter: Limiter::new(),
            dropped: 0,
        }
    }

    /// One line, already redacted.
    fn accept(&mut self, level: Level, text: &str, origin: Origin<'_>, ms: u64) {
        if matches!(self.state, State::Off) {
            return;
        }
        let (write, notes) = self.limiter.admit(text, origin, ms / 1000);
        for n in notes {
            self.push(format_line(ms, Level::Info, &n), ms);
        }
        if write {
            self.push(format_line(ms, level, text), ms);
        }
    }

    fn push(&mut self, l: String, ms: u64) {
        match &mut self.state {
            State::Off => {}
            State::Early(v) => {
                if v.len() < EARLY {
                    v.push(l);
                }
            }
            State::Open(tx) => {
                if self.dropped > 0 {
                    let n = format_line(
                        ms,
                        Level::Warn,
                        &format!("log: {} lines not written (queue full)", self.dropped),
                    );
                    PENDING.fetch_add(1, Ordering::SeqCst);
                    if tx.try_send(n).is_err() {
                        PENDING.fetch_sub(1, Ordering::SeqCst);
                        self.dropped += 1;
                        return;
                    }
                    self.dropped = 0;
                }
                PENDING.fetch_add(1, Ordering::SeqCst);
                if tx.try_send(l).is_err() {
                    PENDING.fetch_sub(1, Ordering::SeqCst);
                    self.dropped += 1;
                }
            }
        }
    }

    /// The writer is ready: what was kept goes to it first, in order.
    fn open(&mut self, tx: mpsc::SyncSender<String>, ms: u64) {
        if matches!(self.state, State::Off) {
            return;
        }
        if let State::Early(early) = std::mem::replace(&mut self.state, State::Open(tx)) {
            for l in early {
                self.push(l, ms);
            }
        }
    }
}

static SINK: Mutex<Sink> = Mutex::new(Sink::new());
/// The file, once `start` opened it: the writer thread writes there, and the panic hook through
/// the same `Out`, so its line counts toward the cap like any other.
static OUT: OnceLock<Mutex<Out>> = OnceLock::new();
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

/// One of the bridge's own lines for the file (the console has already printed it).
pub fn line(level: Level, text: &str) {
    entry(level, text, Origin::Bridge);
}

fn entry(level: Level, text: &str, origin: Origin<'_>) {
    let ms = now_ms();
    let text = redact(text);
    sink().accept(level, &text, origin, ms);
}

/// A temporary run (no data directory kept): no file, and what was kept so far is dropped.
pub fn none() {
    sink().state = State::Off;
}

/// Open `<data>/bridge.log` and write what was kept so far. A file that cannot be opened is said
/// once on stderr; the bridge runs on without one. In an app the next `start` of the bridge tries again.
pub fn start(data: &Path) {
    start_in(data, &SINK, &OUT);
}

fn start_in(data: &Path, sink: &Mutex<Sink>, out: &'static OnceLock<Mutex<Out>>) {
    let path = data.join(FILE);
    let file = match open(&path) {
        Ok(f) => f,
        Err(e) => {
            eprintln!(
                "log: could not open {} ({e}); no log file for now",
                path.display()
            );
            FAILED.store(true, Ordering::SeqCst);
            // lines are still kept, at most `EARLY`
            return;
        }
    };
    let len = file.metadata().map_or(0, |m| m.len());
    if out
        .set(Mutex::new(Out::new(path, Some(file), len)))
        .is_err()
    {
        return; // started already
    }
    let (tx, rx) = mpsc::sync_channel::<String>(QUEUE);
    FAILED.store(false, Ordering::SeqCst);
    let spawned = std::thread::Builder::new()
        .name("mote-log".into())
        .spawn(move || writer(rx, out.get().expect("set above")));
    let mut s = sink.lock().unwrap_or_else(|e| e.into_inner());
    if spawned.is_err() {
        s.state = State::Off;
        return;
    }
    s.open(tx, now_ms());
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

/// The open file and what the writer knows of it: its length (every line written, the panic line
/// too), and a rotation that failed.
struct Out {
    path: PathBuf,
    file: Option<std::fs::File>,
    len: u64,
    /// a rotation that failed and a file that could not be started afresh either: nothing is
    /// written until then (the cap holds), and the rotation is tried again once
    blocked: Option<std::time::Instant>,
    skipped: u64,
}

impl Out {
    fn new(path: PathBuf, file: Option<std::fs::File>, len: u64) -> Out {
        Out {
            path,
            file,
            len,
            blocked: None,
            skipped: 0,
        }
    }

    fn reopen(&mut self) {
        self.file = open(&self.path).map_err(failed).ok();
        self.len = self
            .file
            .as_ref()
            .and_then(|f| f.metadata().ok())
            .map_or(0, |m| m.len());
    }

    /// Writes one formatted line, moving the file aside first if it would pass the cap. Whether
    /// it was written.
    fn put(&mut self, l: &str) -> bool {
        if self.blocked.is_some_and(|t| std::time::Instant::now() < t) {
            self.skipped += 1;
            return false;
        }
        self.blocked = None;
        if self.file.is_none() {
            self.reopen();
        }
        // what goes before the line counts toward the cap too
        let mut pre = String::new();
        if self.skipped > 0 {
            pre = format_line(
                now_ms(),
                Level::Warn,
                &format!(
                    "log: {} lines not written (the file could not be rotated or opened)",
                    self.skipped
                ),
            );
        }
        if rotate_needed(self.len + (pre.len() + l.len()) as u64, CAP) && self.len > 0 {
            self.file = None; // closed before the rename (Windows)
            if let Err(e) = rotate(&self.path) {
                // could not be moved aside (another program holds bridge.log or bridge.log.1):
                // start it afresh in place, never past the cap and never by deleting it, and
                // say so as its first line
                if let Err(e) = truncate(&self.path) {
                    failed(e);
                    self.blocked = Some(std::time::Instant::now() + Duration::from_secs(WINDOW));
                    self.skipped += 1;
                    return false;
                }
                let note = format_line(
                    now_ms(),
                    Level::Warn,
                    &format!("log: could not rotate ({e}); emptied in place"),
                );
                pre = note + &pre;
            }
            self.reopen();
        }
        let Some(f) = &mut self.file else {
            self.skipped += 1;
            return false;
        };
        let whole = pre + l;
        match f.write_all(whole.as_bytes()) {
            Ok(()) => {
                self.len += whole.len() as u64;
                self.skipped = 0;
                true
            }
            Err(e) => {
                failed(e);
                self.file = None;
                self.skipped += 1;
                false
            }
        }
    }
}

fn lock(out: &Mutex<Out>) -> std::sync::MutexGuard<'_, Out> {
    out.lock().unwrap_or_else(|e| e.into_inner())
}

fn writer(rx: mpsc::Receiver<String>, out: &Mutex<Out>) {
    while let Ok(first) = rx.recv() {
        let mut batch = vec![first];
        while let Ok(l) = rx.try_recv() {
            batch.push(l);
        }
        for l in &batch {
            // one line at a time: the panic hook may need the file between two
            let _ = lock(out).put(l);
        }
        if let Some(f) = &mut lock(out).file {
            let _ = f.flush();
        }
        PENDING.fetch_sub(batch.len(), Ordering::SeqCst);
    }
}

/// The panic line, through the writer's own `Out` (its length and the cap hold), synced to disk.
/// Waits at most `wait` for the writer to let go of it; a panic in the writer thread itself, which
/// holds it, writes nothing rather than wait for itself. Whether it was written.
fn write_panic(out: &Mutex<Out>, line: &str, wait: Duration) -> bool {
    let until = std::time::Instant::now() + wait;
    loop {
        let mut o = match out.try_lock() {
            Ok(o) => o,
            Err(std::sync::TryLockError::Poisoned(p)) => p.into_inner(),
            Err(std::sync::TryLockError::WouldBlock) => {
                if std::time::Instant::now() >= until {
                    return false;
                }
                std::thread::sleep(Duration::from_millis(5));
                continue;
            }
        };
        let written = o.put(line);
        if let Some(f) = &o.file {
            let _ = f.sync_all();
        }
        return written;
    }
}

fn failed(e: std::io::Error) {
    if !FAILED.swap(true, Ordering::SeqCst) {
        // never `eprintln!`: it panics when stderr is gone, and the panic hook comes here too
        let _ = writeln!(
            std::io::stderr(),
            "log: could not write the log file ({e}); later failures are not shown"
        );
    }
}

/// The file would pass the cap with this much in it: move it to `bridge.log.1` first.
pub fn rotate_needed(len: u64, cap: u64) -> bool {
    len > cap
}

/// `bridge.log` becomes `bridge.log.1` (an older one is replaced). The newer file is never removed.
pub fn rotate(path: &Path) -> std::io::Result<()> {
    let old = path.with_file_name(OLD);
    match std::fs::remove_file(&old) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    std::fs::rename(path, &old)
}

/// Empty the file in place (a handle with write access: an append-only one may not shorten it).
fn truncate(path: &Path) -> std::io::Result<()> {
    std::fs::OpenOptions::new()
        .write(true)
        .open(path)?
        .set_len(0)
}

/// `2026-12-24T09:05:01.042Z WARN text`, one per line of `text` (control characters dropped),
/// each cut at `MAX_LINE`, all at `MAX_MESSAGE`, ending in a newline.
pub fn format_line(unix_ms: u64, level: Level, text: &str) -> String {
    let (y, mo, d, h, mi, s) = utc(unix_ms / 1000);
    let stamp = format!(
        "{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}.{:03}Z {}",
        unix_ms % 1000,
        level.word()
    );
    let mut out = String::new();
    for l in text.split('\n') {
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
        if out.len() + one.len() > MAX_MESSAGE {
            out.push_str(&stamp);
            out.push_str(" …\n");
            break;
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
/// ticket, a pair's secret) goes, also glued to letters, except 40 standing alone (an info-hash).
/// Every secret the bridge makes is hex: a secret in another format must extend this. One that somebody typed (a
/// proxy's login) is told with `hide` and `hide_name`.
pub fn redact(text: &str) -> String {
    // hidden texts last: one taken out of an address before would keep `urls` from knowing it
    without_hidden(&by_form(text))
}

fn by_form(text: &str) -> String {
    let t = urls(text);
    let t = magnet_trackers(&t);
    let t = pairing(&t);
    hex_runs(&t)
}

/// While one of these lives its text is in no line of the file.
#[derive(Clone)]
pub struct Hidden(#[allow(dead_code)] std::sync::Arc<()>);

struct Secret {
    held: std::sync::Weak<()>,
    /// As it is, and as an address or a quoted text writes it.
    forms: Vec<String>,
    /// Only where it stands alone.
    alone: bool,
}

static SECRETS: Mutex<Vec<Secret>> = Mutex::new(Vec::new());
/// So many that nobody holds any more stay hidden as well: a line about one can come late.
const LET_GO: usize = 32;

/// Take a password out of every line from now on. One under 4 characters only where it stands alone, or it would eat
/// half the log.
pub fn hide(text: &str) -> Hidden {
    hide_by(text, text.chars().count() < 4)
}

/// The same for a user name, which may be a common word: only where it stands alone, whatever its length.
pub fn hide_name(text: &str) -> Hidden {
    hide_by(text, true)
}

fn hide_by(text: &str, alone: bool) -> Hidden {
    let encoded = |keep: fn(u8) -> bool| -> String {
        let one = |b: u8| match keep(b) {
            true => char::from(b).to_string(),
            false => format!("%{b:02X}"),
        };
        text.bytes().map(one).collect()
    };
    let quoted = format!("{text:?}");
    let mut forms = vec![
        text.to_string(),
        quoted[1..quoted.len() - 1].to_string(),
        encoded(|b| b.is_ascii_alphanumeric()),
        encoded(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b)),
        encoded(|b| b.is_ascii_graphic() && !b"\"#%/:;<=>?@[\\]^`{|}'".contains(&b)),
        // `Url::set_password` leaves a `%` as it is
        encoded(|b| b.is_ascii_graphic() && !b"\"#/:;<=>?@[\\]^`{|}'".contains(&b)),
    ];
    // and as the steps before leave it, when it looks like an address itself
    let left: Vec<String> = forms.iter().map(|f| by_form(f)).collect();
    forms.extend(left.into_iter().filter(|f| f != HIDDEN));
    forms.sort();
    forms.dedup();
    forms.retain(|f| !f.is_empty());
    let mut all = SECRETS.lock().unwrap_or_else(|e| e.into_inner());
    // a file read again and again tells the same one each time: it must not push the others out
    if let Some(s) = all
        .iter_mut()
        .find(|s| s.alone == alone && s.forms == forms)
    {
        let mark = s.held.upgrade().unwrap_or_default();
        s.held = std::sync::Arc::downgrade(&mark);
        return Hidden(mark);
    }
    let mark = std::sync::Arc::new(());
    let gone = |all: &[Secret]| all.iter().filter(|s| s.held.strong_count() == 0).count();
    while gone(&all) > LET_GO {
        let Some(i) = all.iter().position(|s| s.held.strong_count() == 0) else {
            break;
        };
        all.remove(i);
    }
    all.push(Secret {
        held: std::sync::Arc::downgrade(&mark),
        forms,
        alone,
    });
    Hidden(mark)
}

/// Is what stands at `a..b` no part of a longer word, name (`mote-bridge`, `mote.watch`) or scheme (`http://`)?
fn stands_alone(text: &str, a: usize, b: usize) -> bool {
    let word = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() || c == '_');
    let part = |c: &mut dyn Iterator<Item = char>| {
        let first = c.next();
        word(first) || (matches!(first, Some('-' | '.')) && word(c.next()))
    };
    !part(&mut text[..a].chars().rev())
        && !part(&mut text[b..].chars())
        && !text[b..].starts_with("://")
}

fn without_hidden(text: &str) -> String {
    let all = SECRETS.lock().unwrap_or_else(|e| e.into_inner());
    let mut each: Vec<(&String, bool)> = all
        .iter()
        .flat_map(|s| s.forms.iter().map(|f| (f, s.alone)))
        .collect();
    // one may lie inside another
    each.sort_by_key(|(f, _)| std::cmp::Reverse(f.len()));
    let mut out = text.to_string();
    for (f, alone) in each {
        if !alone {
            out = out.replace(f.as_str(), HIDDEN);
            continue;
        }
        let (mut done, mut from) = (String::new(), 0);
        for (i, _) in out.match_indices(f.as_str()) {
            if stands_alone(&out, i, i + f.len()) {
                done += &out[from..i];
                done += HIDDEN;
                from = i + f.len();
            }
        }
        out = done + &out[from..];
    }
    out
}

/// What stands for a peer's address in librqbit's lines (`addresses`).
const ADDRESS: &str = "[address]";

/// librqbit's lines without a socket address: an IPv4 `a.b.c.d[:port]` (exactly four dotted
/// numbers that make an address, so a version such as `0.8.0` or `1.2.3.4.5` stays), a bracketed
/// IPv6 `[…][:port]` and a plain IPv6 address all become `[address]`. Only librqbit's lines go
/// through it (`Tap`): the bridge's own lines name its own listen and LAN addresses on purpose.
pub fn addresses(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        if c == '[' {
            if let Some(n) = bracketed_v6(rest) {
                out.push_str(ADDRESS);
                rest = &rest[n..];
                continue;
            }
            out.push(c);
            rest = &rest[1..];
            continue;
        }
        if !addr_char(c) {
            out.push(c);
            rest = &rest[c.len_utf8()..];
            continue;
        }
        // one run of letters, digits, dots and colons: an address, or left as it is
        let n = rest.find(|c: char| !addr_char(c)).unwrap_or(rest.len());
        let run = &rest[..n];
        // `2001:db8::` ends in colons; `::1:` is `::1` before a colon
        let core = Some(run.trim_end_matches('.'))
            .filter(|c| is_address(c))
            .unwrap_or_else(|| run.trim_end_matches([':', '.']));
        if is_address(core) {
            out.push_str(ADDRESS);
            out.push_str(&run[core.len()..]);
        } else {
            out.push_str(run);
        }
        rest = &rest[n..];
    }
    out
}

fn addr_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '.' || c == ':'
}

/// A whole run that is an IPv4 address with or without a port, or a plain IPv6 address (at least
/// one digit, so `::` alone, a Rust path, stays).
fn is_address(run: &str) -> bool {
    use std::net::{Ipv4Addr, Ipv6Addr, SocketAddrV4};
    run.parse::<Ipv4Addr>().is_ok()
        || run.parse::<SocketAddrV4>().is_ok()
        || (run.matches(':').count() >= 2
            && run.bytes().any(|b| b.is_ascii_hexdigit())
            && run.parse::<Ipv6Addr>().is_ok())
}

/// `[<IPv6>[%scope]][:port]` at the start of `text`: its length.
fn bracketed_v6(text: &str) -> Option<usize> {
    let close = text.bytes().take(66).position(|b| b == b']')?;
    let inner = &text[1..close];
    let ip = inner.split('%').next().unwrap_or("");
    ip.parse::<std::net::Ipv6Addr>().ok()?;
    let mut end = close + 1;
    if let Some(port) = text[end..].strip_prefix(':') {
        let digits = port.bytes().take_while(u8::is_ascii_digit).count();
        if digits > 0 {
            end += 1 + digits;
        }
    }
    Some(end)
}

/// An error text of librqbit's for the log, without the paths it can carry: a quoted string (how
/// librqbit writes a file name or a path, `("a.mkv")`, `{path:?}`) and an unquoted absolute path
/// (`/…`, `~/…`, `C:\…`, `C:/…`, `\\…`, up to `": "` or the end of its line) become `[path]`.
/// The rest stays, the OS's reason and its `(os error N)` among it. Only the log line uses it:
/// `/state`'s `err` is librqbit's text as it is.
pub fn no_paths(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    let mut prev: Option<char> = None;
    while let Some(c) = rest.chars().next() {
        if c == '"' {
            out.push_str(PATH);
            rest = &rest[quoted_len(rest)..];
            prev = Some('"');
            continue;
        }
        let at_start = prev.is_none_or(|p| p.is_whitespace() || matches!(p, '(' | '=' | ','));
        if at_start && absolute_path(rest) {
            out.push_str(PATH);
            let end = [rest.find(": "), rest.find('\n')]
                .into_iter()
                .flatten()
                .min()
                .unwrap_or(rest.len());
            rest = &rest[end..];
            prev = Some('/');
            continue;
        }
        out.push(c);
        rest = &rest[c.len_utf8()..];
        prev = Some(c);
    }
    out
}

const PATH: &str = "[path]";

/// A string in double quotes at the start of `text`, `\"` inside it skipped: its length (all of
/// `text` when it is never closed).
fn quoted_len(text: &str) -> usize {
    let b = text.as_bytes();
    let mut i = 1;
    while i < b.len() {
        match b[i] {
            b'\\' => i += 2,
            b'"' => return i + 1,
            _ => i += 1,
        }
    }
    text.len()
}

/// `/x`, `~/`, `\\x`, `C:\` or `C:/` at the start of `text`.
fn absolute_path(text: &str) -> bool {
    let b = text.as_bytes();
    let after = |i: usize| b.get(i).is_some_and(|c| !c.is_ascii_whitespace());
    match b {
        [b'/', c, ..] => *c != b'/' && after(1),
        [b'~', b'/', ..] => true,
        [b'\\', b'\\', ..] => after(2),
        [d, b':', b'\\' | b'/', ..] => d.is_ascii_alphabetic(),
        _ => false,
    }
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

/// Hex runs of 32 or more inside each run of letters and digits; 40 only when it is the whole run.
fn hex_runs(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut word = String::new();
    let flush = |word: &mut String, out: &mut String| {
        let b = word.as_bytes();
        let mut i = 0;
        while i < b.len() {
            if !b[i].is_ascii_hexdigit() {
                out.push(b[i] as char);
                i += 1;
                continue;
            }
            let j = (i..b.len())
                .find(|&k| !b[k].is_ascii_hexdigit())
                .unwrap_or(b.len());
            let n = j - i;
            // an info-hash stands alone (or is written as a number, 0x…)
            let alone = j == b.len() && (i == 0 || (i == 2 && word.starts_with("0x")));
            if n >= 32 && !(n == 40 && alone) {
                out.push_str(HIDDEN);
            } else {
                out.push_str(&word[i..j]);
            }
            i = j;
        }
        word.clear();
    };
    for c in text.chars() {
        if c.is_ascii_alphanumeric() {
            word.push(c);
        } else {
            flush(&mut word, &mut out);
            out.push(c);
        }
    }
    flush(&mut word, &mut out);
    out
}

/// Keeps a line that repeats from filling the file. Windows are fixed, from the first line in
/// one. The bridge's own lines: the same text at most `REPEATS` times, all at most `BUDGET`.
/// librqbit's: at most `PER_SITE` from one place in its code, all at most `LIB_BUDGET`, apart from
/// the bridge's; its data-check module's (`CHECK_TARGET`) by text, under `CHECK_BUDGET`. What was held back is said at the first line of a later window.
pub struct Limiter {
    start: u64,
    window: Option<Window>,
}

#[derive(Default)]
struct Window {
    texts: HashMap<String, (u32, u64)>,
    sites: HashMap<String, (u32, u64)>,
    own: u32,
    own_over: u64,
    lib: u32,
    lib_over: u64,
    checks: HashMap<String, (u32, u64)>,
    check: u32,
    check_over: u64,
}

/// Distinct keys counted per window and kind; more are counted only against the budget.
const KEYS: usize = 1024;

fn cut(s: &str, max: usize) -> &str {
    if s.len() <= max {
        return s;
    }
    let mut i = max;
    while !s.is_char_boundary(i) {
        i -= 1;
    }
    &s[..i]
}

/// One more of `key`: whether it is under `max` in this window.
fn count(map: &mut HashMap<String, (u32, u64)>, key: &str, max: u32) -> bool {
    let key = cut(key, KEY_MAX);
    if map.len() >= KEYS && !map.contains_key(key) {
        return true;
    }
    let e = map.entry(key.to_string()).or_insert((0, 0));
    if e.0 >= max {
        e.1 += 1;
        return false;
    }
    e.0 += 1;
    true
}

impl Window {
    fn notes(self) -> Vec<String> {
        let held = |m: HashMap<String, (u32, u64)>| {
            let mut v: Vec<(String, u64)> = m
                .into_iter()
                .filter(|(_, (_, h))| *h > 0)
                .map(|(k, (_, h))| (k, h))
                .collect();
            v.sort();
            v
        };
        let mut notes = Vec::new();
        for (k, h) in held(self.texts) {
            notes.push(format!("… repeated {h} more times: {}", cut(&k, 200)));
        }
        for (k, h) in held(self.checks) {
            notes.push(format!("… repeated {h} more times: {}", cut(&k, 200)));
        }
        for (k, h) in held(self.sites) {
            notes.push(format!("… {h} more lines from {}", cut(&k, 200)));
        }
        if self.own_over > 0 {
            notes.push(format!(
                "… {} lines not written (more than {BUDGET} a minute)",
                self.own_over
            ));
        }
        if self.check_over > 0 {
            notes.push(format!(
                "… {} librqbit data-check lines not written (more than {CHECK_BUDGET} a minute)",
                self.check_over
            ));
        }
        if self.lib_over > 0 {
            notes.push(format!(
                "… {} librqbit lines not written (more than {LIB_BUDGET} a minute)",
                self.lib_over
            ));
        }
        notes
    }
}

impl Limiter {
    pub const fn new() -> Self {
        Limiter {
            start: 0,
            window: None,
        }
    }

    /// Whether to write `text` at `now` (Unix seconds), and notes to write before it.
    pub fn admit(&mut self, text: &str, origin: Origin<'_>, now: u64) -> (bool, Vec<String>) {
        let mut notes = Vec::new();
        if self.window.is_none() || now >= self.start + WINDOW || now < self.start {
            if let Some(w) = self.window.take() {
                notes = w.notes();
            }
            self.start = now;
        }
        let w = self.window.get_or_insert_with(Window::default);
        let write = match origin {
            Origin::Bridge if w.own >= BUDGET => {
                w.own_over += 1;
                false
            }
            Origin::Bridge => {
                count(&mut w.texts, text, REPEATS) && {
                    w.own += 1;
                    true
                }
            }
            // a line per torrent: counted by what it says, or a start-up would keep only a few
            Origin::Lib(site) if site.starts_with(CHECK_TARGET) => {
                if w.check >= CHECK_BUDGET {
                    w.check_over += 1;
                    false
                } else {
                    count(&mut w.checks, text, REPEATS) && {
                        w.check += 1;
                        true
                    }
                }
            }
            Origin::Lib(_) if w.lib >= LIB_BUDGET => {
                w.lib_over += 1;
                false
            }
            Origin::Lib(site) => {
                count(&mut w.sites, site, PER_SITE) && {
                    w.lib += 1;
                    true
                }
            }
        };
        (write, notes)
    }
}

/// Waits (at most `wait`) for queued lines to reach the file: before the process ends.
pub fn flush(wait: Duration) {
    if OUT.get().is_none() {
        return;
    }
    let until = std::time::Instant::now() + wait;
    while PENDING.load(Ordering::SeqCst) > 0 && std::time::Instant::now() < until {
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// The panic as one line: where (`src_tail`), in which thread, and what it said.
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
        let _ = write!(s, " at {}:{l}:{c}", src_tail(f));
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
        if let Some(out) = OUT.get() {
            flush(Duration::from_millis(300));
            let line = format_line(now_ms(), Level::Panic, &redact(&text));
            write_panic(out, &line, Duration::from_millis(300));
        }
        before(info);
    }));
}

/// librqbit's events, through `tracing`: WARN and ERROR from any target, INFO from the data check.
/// Spans are never enabled (librqbit's are all DEBUG or TRACE), so they cost nothing. A release build
/// does not even hold the DEBUG and TRACE calls (`release_max_level_info`, Cargo.toml).
pub struct Tap<F>(pub F);

/// Installs `Tap` for the whole process, writing to the log (once; a second call changes nothing).
pub fn tap() {
    let _ = tracing::subscriber::set_global_default(Tap(|l: Level, text: &str, site: &str| {
        entry(l, text, Origin::Lib(site))
    }));
}

fn wanted(m: &tracing::Metadata<'_>) -> bool {
    m.is_event()
        && (*m.level() <= tracing::Level::WARN
            || (*m.level() == tracing::Level::INFO && m.target().starts_with(CHECK_TARGET)))
}

impl<F: Fn(Level, &str, &str) + Send + Sync + 'static> tracing::Subscriber for Tap<F> {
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
        (self.0)(
            level,
            &no_paths(&addresses(&event_text(m.target(), &v.message, &v.rest))),
            &site(m),
        );
    }
    fn enter(&self, _: &tracing::span::Id) {}
    fn exit(&self, _: &tracing::span::Id) {}
}

/// Where an event comes from in librqbit's code, the key `Limiter` counts its lines by (and names
/// in its "more lines from" note).
fn site(m: &tracing::Metadata<'_>) -> String {
    site_text(m.target(), m.file().unwrap_or("?"), m.line().unwrap_or(0))
}

/// `target file:line`, the file as `src_tail` gives it.
fn site_text(target: &str, file: &str, line: u32) -> String {
    format!("{target} {}:{line}", src_tail(file))
}

/// A source file as the compiler named it, from its last `src` directory on (only its name without
/// one), `/` between parts: a crate from the registry is compiled from under the user's home, and
/// the compiler's absolute path names it. A release is built with short paths instead (`r` for the
/// registry, `g` for the git checkouts, scripts/bridge-paths.mjs), which read the same here.
fn src_tail(file: &str) -> String {
    let parts: Vec<&str> = file.split(['/', '\\']).collect();
    let from = parts
        .iter()
        .rposition(|p| *p == "src")
        .unwrap_or(parts.len() - 1);
    parts[from..].join("/")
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

/// librqbit's event fields never written, by their last part (`?fi.relative_filename` is named
/// `fi.relative_filename`). Peers: `addr` (`session.rs`, handing over an incoming connection, and
/// `peer_connection.rs`; the DHT's bootstrap `addr` and uTP's too), `peer` (`torrent_state/live`),
/// `peer_addr` (none in 9.1, kept for a later version). Paths and file names: `relative_filename`
/// (`session.rs`, a file it could not delete), `path` (`session.rs`, `storage/filesystem`),
/// `filename` and `file` (`session.rs`, a `.torrent` read or written), `storage` (`session.rs`: a
/// `Debug` of the session store, which holds its directory). `hostname` is a DHT span field (spans are
/// never recorded) and a router's name, dropped all the same. Read from librqbit 9.1's `warn!` and
/// `error!` sites (and those of librqbit-dht, -utp, -upnp, -core); the message itself still goes
/// through `addresses`.
const DROPPED: &[&str] = &[
    "addr",
    "peer",
    "peer_addr",
    "hostname",
    "relative_filename",
    "path",
    "filename",
    "file",
    "storage",
];

fn dropped(name: &str) -> bool {
    DROPPED.contains(&name.rsplit('.').next().unwrap_or(name))
}

impl tracing::field::Visit for Fields {
    fn record_str(&mut self, f: &tracing::field::Field, v: &str) {
        if f.name() == "message" {
            self.message = v.to_string();
        } else if !dropped(f.name()) {
            let _ = write!(self.rest, " {}={v}", f.name());
        }
    }
    fn record_debug(&mut self, f: &tracing::field::Field, v: &dyn std::fmt::Debug) {
        if f.name() == "message" {
            self.message = format!("{v:?}");
        } else if !dropped(f.name()) {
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
        rotate(&p).unwrap();
        assert!(!p.exists());
        assert_eq!(std::fs::read(d.join(OLD)).unwrap(), b"first");
        std::fs::write(&p, b"second").unwrap();
        rotate(&p).unwrap();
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
        writer(rx, &Mutex::new(Out::new(p.clone(), Some(f), CAP - 100)));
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

    /// The panic line goes through the writer's `Out`: it moves a full file aside rather than pass
    /// the cap, and the writer's length counts it, so the next line is placed by the true size.
    #[test]
    fn the_panic_line_counts_toward_the_cap() {
        let d = std::env::temp_dir().join(format!("mote-log-panic-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let p = d.join(FILE);
        std::fs::write(&p, "y".repeat((CAP - 10) as usize)).unwrap();
        let out = Mutex::new(Out::new(p.clone(), Some(open(&p).unwrap()), CAP - 10));
        let panic = format_line(0, Level::Panic, "panic at src/x.rs:1:1: boom");
        assert!(write_panic(&out, &panic, Duration::from_millis(50)));
        assert_eq!(
            std::fs::read_to_string(&p).unwrap(),
            panic,
            "moved aside first"
        );
        assert_eq!(std::fs::metadata(d.join(OLD)).unwrap().len(), CAP - 10);
        assert_eq!(lock(&out).len, panic.len() as u64, "counted");
        // then lines up to the cap, and never past it
        let line = "x".repeat(999) + "\n";
        for _ in 0..1100 {
            assert!(lock(&out).put(&line));
            let on_disk = std::fs::metadata(&p).unwrap().len();
            assert_eq!(lock(&out).len, on_disk);
            assert!(on_disk <= CAP);
        }
        // a rotation that failed and is waiting: not written, and said so
        lock(&out).blocked = Some(std::time::Instant::now() + Duration::from_secs(60));
        assert!(!write_panic(&out, &panic, Duration::from_millis(20)));
        lock(&out).blocked = None;
        // the writer holding the file (a panic in its own thread): nothing, and no hang
        let held = lock(&out);
        assert!(!write_panic(&out, &panic, Duration::from_millis(20)));
        drop(held);
        drop(out);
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
            redact(&format!("Opening https://mote.watch/#b=50123.{TOKEN}")),
            "Opening https://mote.watch/[redacted]"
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

    /// The texts are of this test alone: what is hidden is hidden from every other test's lines too.
    #[test]
    fn a_hidden_text_is_in_no_line() {
        assert_eq!(redact("as Qx-user7 today"), "as Qx-user7 today");
        let pass = "zW\"q@ 9%é";
        let held = [hide("Qx-user7"), hide("Qx-user7b"), hide(pass), hide("q7Z")];
        assert_eq!(
            redact("as Qx-user7, Qx-user7b!"),
            "as [redacted], [redacted]!"
        );
        assert_eq!(redact(&format!("pass {pass}.")), "pass [redacted].");
        assert_eq!(redact(&format!("pass {pass:?}.")), "pass \"[redacted]\".");
        let mut u = url::Url::parse("socks5h://proxy.example:1080").unwrap();
        u.set_password(Some(pass)).unwrap();
        assert_ne!(u.password(), Some(pass));
        assert_eq!(redact(u.password().unwrap()), HIDDEN);
        assert_eq!(redact("zW%22q%40%209%25%C3%A9"), HIDDEN);
        // a short one would eat half the log
        assert_eq!(
            redact("q7Z aq7Z q7Z1 (q7Z)"),
            "[redacted] aq7Z q7Z1 ([redacted])"
        );
        // one that the other steps change first
        let odd = hide("Kk7://Ww8word/Yy9");
        assert!(!redact("pass Kk7://Ww8word/Yy9 no").contains("Ww8word"));
        // a line that comes after it was let go
        drop((held, odd));
        assert_eq!(redact("as Qx-user7"), "as [redacted]");
    }

    #[test]
    fn a_user_name_goes_only_where_it_stands_alone() {
        let _held = hide_name("Nn8word");
        for (line, want) in [
            ("login Nn8word refused", "login [redacted] refused"),
            ("as Nn8word.", "as [redacted]."),
            ("Nn8word: no", "[redacted]: no"),
            ("(user=Nn8word)", "(user=[redacted])"),
            ("say \"Nn8word\"", "say \"[redacted]\""),
            ("//Nn8word:pw@h", "//[redacted]:pw@h"),
            ("Nn8words", "Nn8words"),
            ("aNn8word", "aNn8word"),
            ("Nn8word-bridge", "Nn8word-bridge"),
            ("the-Nn8word", "the-Nn8word"),
            ("Nn8word.watch", "Nn8word.watch"),
            ("Nn8word_x", "Nn8word_x"),
        ] {
            assert_eq!(redact(line), want);
        }
        assert_eq!(without_hidden("Nn8word://x"), "Nn8word://x");
    }

    #[test]
    fn hidden_texts_that_nobody_holds_make_room() {
        let held = hide("Vv-held-0");
        drop(hide("Vv-first"));
        for _ in 0..100 {
            hide("Vv-again");
        }
        assert_eq!(redact("Vv-first"), HIDDEN);
        for i in 0..100 {
            hide(&format!("Vv-gone-{i}-"));
        }
        assert_eq!(redact("Vv-held-0 Vv-gone-99-"), "[redacted] [redacted]");
        assert_eq!(redact("Vv-gone-0-"), "Vv-gone-0-");
        // many let go at once
        let many: Vec<Hidden> = (0..200).map(|i| hide(&format!("Vv-many-{i}-"))).collect();
        drop(many);
        hide("Vv-one-more");
        let all = SECRETS.lock().unwrap_or_else(|e| e.into_inner());
        let left = all
            .iter()
            .filter(|s| s.forms[0].starts_with("Vv-many"))
            .count();
        assert!(left <= LET_GO, "{left}");
        drop(all);
        drop(held);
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

    const B: Origin<'static> = Origin::Bridge;

    #[test]
    fn a_repeated_line_is_written_a_few_times_a_minute() {
        let mut l = Limiter::new();
        for _ in 0..REPEATS {
            assert_eq!(l.admit("same", B, 100), (true, vec![]));
        }
        assert_eq!(l.admit("same", B, 120), (false, vec![]));
        assert_eq!(l.admit("same", B, 159), (false, vec![]));
        assert_eq!(l.admit("other", B, 159), (true, vec![]));
        // the next window says what was held back first
        let (w, notes) = l.admit("other", B, 160);
        assert!(w);
        assert_eq!(notes, vec!["… repeated 2 more times: same".to_string()]);
        assert_eq!(l.admit("same", B, 161), (true, vec![]));
    }

    #[test]
    fn the_bridges_lines_have_a_budget_a_start_up_burst_fits_in() {
        let mut l = Limiter::new();
        // a "Trackers: …" line per torrent of a big library at start-up
        for i in 0..1500 {
            assert!(
                l.admit(&format!("Trackers: loading {i:040x} again"), B, 5)
                    .0
            );
        }
        for i in 1500..BUDGET {
            assert!(l.admit(&format!("line {i}"), B, 5).0);
        }
        assert!(!l.admit("one more", B, 5).0);
        assert!(!l.admit("and another", B, 64).0);
        let (w, notes) = l.admit("later", B, 65);
        assert!(w);
        assert_eq!(
            notes,
            vec![format!(
                "… 2 lines not written (more than {BUDGET} a minute)"
            )]
        );
        // a clock set back starts a window too
        assert!(l.admit("later", B, 10).0);
    }

    #[test]
    fn a_librqbit_flood_never_hides_the_bridges_own_lines() {
        let mut l = Limiter::new();
        let site = Origin::Lib("librqbit::torrent_state::live src/live/mod.rs:900");
        let mut written = 0;
        for i in 0..5000 {
            // per peer: no two texts alike
            let t = format!(
                "librqbit::torrent_state::live: we already requested chunk {i} addr=1.2.3.{}:6881",
                i % 250
            );
            written += u32::from(l.admit(&t, site, 100).0);
        }
        assert_eq!(written, PER_SITE);
        assert!(
            l.admit("cache: could not write the index: disk full", B, 101)
                .0
        );
        // other places in librqbit's code, together under their own budget
        let mut others = 0;
        for i in 0..500 {
            let s = format!("librqbit::x src/x.rs:{i}");
            others += u32::from(l.admit("w", Origin::Lib(&s), 102).0);
        }
        assert_eq!(others, LIB_BUDGET - PER_SITE);
        assert!(l.admit("Kept a file", B, 103).0);
        let (_, notes) = l.admit("x", B, 200);
        assert!(notes.contains(&format!(
            "… {} more lines from librqbit::torrent_state::live src/live/mod.rs:900",
            5000 - PER_SITE
        )));
        assert!(notes
            .iter()
            .any(|n| n.contains("librqbit lines not written")));
    }

    /// librqbit's call site names its source file as the compiler saw it: for a crate from the
    /// registry an absolute path under the user's home. The log keeps it from its `src` on.
    #[test]
    fn a_call_site_names_no_directory_of_this_machine() {
        let t = "librqbit::torrent_state::live";
        for (file, want) in [
            (
                r"C:\Users\someone\.cargo\registry\src\index.crates.io-1949cf8c6b5b557f\librqbit-9.1.0\src\torrent_state\live\mod.rs",
                "src/torrent_state/live/mod.rs",
            ),
            (
                "/home/someone/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/librqbit-9.1.0/src/session.rs",
                "src/session.rs",
            ),
            ("src/live/mod.rs", "src/live/mod.rs"),
            ("/opt/b/lib.rs", "lib.rs"),
            (r"D:\x\lib.rs", "lib.rs"),
            ("?", "?"),
        ] {
            assert_eq!(site_text(t, file, 7), format!("{t} {want}:7"), "{file}");
        }
    }

    #[test]
    fn a_limiters_keys_are_cut() {
        let mut l = Limiter::new();
        let long = "k".repeat(10_000);
        for _ in 0..REPEATS {
            assert!(l.admit(&long, B, 1).0);
        }
        // the same first KEY_MAX bytes count as the same line
        assert!(!l.admit(&(long.clone() + "x"), B, 1).0);
        let (_, notes) = l.admit("y", B, 100);
        assert!(notes[0].len() < 300, "a note quotes a cut key");
    }

    #[test]
    fn lines_before_the_file_wait_and_go_first_in_order() {
        let mut s = Sink::new();
        s.accept(Level::Info, "one", B, 0);
        s.accept(Level::Warn, "two", B, 0);
        for i in 0..EARLY + 10 {
            s.accept(Level::Info, &format!("n {i}"), B, 0);
        }
        let (tx, rx) = mpsc::sync_channel(EARLY * 2);
        s.open(tx, 0);
        s.accept(Level::Info, "after", B, 0);
        let got: Vec<String> = rx.try_iter().collect();
        assert_eq!(got.len(), EARLY + 1);
        assert_eq!(got[0], format_line(0, Level::Info, "one"));
        assert_eq!(got[1], format_line(0, Level::Warn, "two"));
        assert_eq!(got[EARLY], format_line(0, Level::Info, "after"));
        // a temporary run keeps nothing, and opening afterwards changes nothing
        let mut s = Sink::new();
        s.accept(Level::Info, "kept?", B, 0);
        s.state = State::Off;
        let (tx, rx) = mpsc::sync_channel(4);
        s.open(tx, 0);
        s.accept(Level::Info, "no", B, 0);
        assert_eq!(rx.try_iter().count(), 0);
    }

    #[test]
    fn a_log_that_could_not_be_opened_is_opened_by_a_later_start() {
        static S: Mutex<Sink> = Mutex::new(Sink::new());
        static O: OnceLock<Mutex<Out>> = OnceLock::new();
        let d = std::env::temp_dir().join(format!("mote-log-later-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        start_in(&d, &S, &O); // no such directory
        S.lock().unwrap().accept(Level::Info, "before", B, 0);
        assert!(O.get().is_none());
        std::fs::create_dir_all(&d).unwrap();
        start_in(&d, &S, &O);
        S.lock().unwrap().accept(Level::Info, "after", B, 0);
        let whole = |t: &str| t.contains("before") && t.contains("after");
        let end = std::time::Instant::now() + Duration::from_secs(20);
        while !std::fs::read_to_string(d.join(FILE)).is_ok_and(|t| whole(&t)) {
            assert!(std::time::Instant::now() < end);
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn a_full_queue_says_how_many_lines_it_dropped() {
        let mut s = Sink::new();
        let (tx, rx) = mpsc::sync_channel(1);
        s.open(tx, 0);
        for t in ["a", "b", "c"] {
            s.accept(Level::Info, t, B, 0);
        }
        assert_eq!(
            rx.try_iter().collect::<Vec<_>>(),
            [format_line(0, Level::Info, "a")]
        );
        s.accept(Level::Info, "d", B, 0);
        assert_eq!(
            rx.try_recv().unwrap(),
            format_line(0, Level::Warn, "log: 2 lines not written (queue full)")
        );
        // the note took the one place; "d" is counted for the next note
        assert!(rx.try_recv().is_err());
        s.accept(Level::Info, "e", B, 0);
        assert_eq!(
            rx.try_recv().unwrap(),
            format_line(0, Level::Warn, "log: 1 lines not written (queue full)")
        );
    }

    #[test]
    fn a_panic_reads_as_one_line() {
        assert_eq!(
            panic_text(Some("boom"), Some(("src/store.rs", 12, 5)), Some("main")),
            "panic in thread 'main' at src/store.rs:12:5: boom"
        );
        assert_eq!(panic_text(None, None, None), "panic: (no message)");
        // a panic inside a crate from the registry: its place from `src` on, as `site_text`
        for f in [
            r"C:\Users\someone\.cargo\registry\src\index.crates.io-1949cf8c6b5b557f\librqbit-9.1.0\src\session.rs",
            "/home/someone/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/librqbit-9.1.0/src/session.rs",
            // as a release has them
            "r/librqbit-9.1.0/src/session.rs",
            r"g\rqbit-9a36188dd3e341f9\74c806d\crates\librqbit\src\session.rs",
        ] {
            assert_eq!(
                panic_text(Some("boom"), Some((f, 3, 1)), None),
                "panic at src/session.rs:3:1: boom",
                "{f}"
            );
        }
    }

    #[test]
    fn the_subscriber_keeps_warnings_and_the_data_check() {
        let got = std::sync::Arc::new(Mutex::new(Vec::new()));
        let into = got.clone();
        let tap = Tap(move |l: Level, s: &str, site: &str| {
            assert!(site.starts_with("librqbit::") && site.contains("log.rs:"));
            into.lock().unwrap().push((l, s.to_string()))
        });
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

    /// A release's short paths (scripts/bridge-paths.mjs) read as the whole ones did, so a line's
    /// place, and what `Limiter` counts by, is the same in every build.
    #[test]
    fn a_short_source_path_reads_as_the_whole_one() {
        for (short, whole, want) in [
            (
                "r/librqbit-utp-0.7.0/src/socket.rs",
                "/home/someone/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/librqbit-utp-0.7.0/src/socket.rs",
                "src/socket.rs",
            ),
            (
                r"r\tokio-1.54.2\src\sync\once_cell.rs",
                r"C:\Users\someone\.cargo\registry\src\index.crates.io-1949cf8c6b5b557f\tokio-1.54.2\src\sync\once_cell.rs",
                "src/sync/once_cell.rs",
            ),
            (
                r"g\rqbit-9a36188dd3e341f9\74c806d\crates\librqbit\src\session.rs",
                r"C:\Users\someone\.cargo\git\checkouts\rqbit-9a36188dd3e341f9\74c806d\crates\librqbit\src\session.rs",
                "src/session.rs",
            ),
            (r"src\log.rs", "src/log.rs", "src/log.rs"),
        ] {
            assert_eq!(src_tail(short), want);
            assert_eq!(src_tail(whole), want);
            assert_eq!(
                site_text("librqbit::session", short, 7),
                site_text("librqbit::session", whole, 7)
            );
        }
    }

    /// Hears everything, and notes what `wanted` says of it: (level, target, an event, wanted).
    #[cfg(debug_assertions)]
    type Asked = (tracing::Level, String, bool, bool);
    #[cfg(debug_assertions)]
    struct Ask(std::sync::Arc<Mutex<Vec<Asked>>>);
    #[cfg(debug_assertions)]
    impl Ask {
        fn note(&self, m: &tracing::Metadata<'_>) {
            let asked = (*m.level(), m.target().into(), m.is_event(), wanted(m));
            self.0.lock().unwrap().push(asked);
        }
    }
    #[cfg(debug_assertions)]
    impl tracing::Subscriber for Ask {
        fn enabled(&self, _: &tracing::Metadata<'_>) -> bool {
            true
        }
        fn new_span(&self, a: &tracing::span::Attributes<'_>) -> tracing::span::Id {
            self.note(a.metadata());
            tracing::span::Id::from_u64(1)
        }
        fn event(&self, e: &tracing::Event<'_>) {
            self.note(e.metadata());
        }
        fn record(&self, _: &tracing::span::Id, _: &tracing::span::Record<'_>) {}
        fn record_follows_from(&self, _: &tracing::span::Id, _: &tracing::span::Id) {}
        fn enter(&self, _: &tracing::span::Id) {}
        fn exit(&self, _: &tracing::span::Id) {}
    }

    /// `release_max_level_info` takes DEBUG and TRACE out of a release build: the log must never
    /// have wanted one, from anywhere, so that no line is lost by it.
    #[cfg(debug_assertions)]
    #[test]
    fn no_debug_or_trace_event_and_no_span_is_ever_wanted() {
        use tracing::Level as L;
        macro_rules! say_all {
            ($($t:expr),*) => {$(
                tracing::trace!(target: $t, "x");
                tracing::debug!(target: $t, "x");
                tracing::info!(target: $t, "x");
                tracing::warn!(target: $t, "x");
                tracing::error!(target: $t, "x");
                let _ = tracing::trace_span!(target: $t, "s");
                let _ = tracing::debug_span!(target: $t, "s");
                let _ = tracing::info_span!(target: $t, "s");
                let _ = tracing::warn_span!(target: $t, "s");
                let _ = tracing::error_span!(target: $t, "s");
            )*};
        }
        let asked = std::sync::Arc::new(Mutex::new(Vec::new()));
        tracing::subscriber::with_default(Ask(asked.clone()), || {
            say_all!(
                CHECK_TARGET,
                "librqbit::torrent_state::initializing::inner",
                "librqbit::session",
                "librqbit_dht::dht",
                "librqbit_utp::socket",
                "mote_bridge::log",
                ""
            );
        });
        let asked = asked.lock().unwrap();
        assert_eq!(asked.len(), 7 * 10, "a debug build has them all");
        for (level, target, event, wanted) in asked.iter() {
            let kept = *event
                && (*level <= L::WARN || (*level == L::INFO && target.starts_with(CHECK_TARGET)));
            assert_eq!(*wanted, kept, "{level} {target:?} event: {event}");
            assert!(!(*wanted && *level > L::INFO), "{level} {target:?}");
        }
        assert_eq!(asked.iter().filter(|a| a.3).count(), 7 * 2 + 2);
    }

    /// The build keeps every level the subscriber asks for, and a debug build all of them.
    #[test]
    fn a_release_build_drops_debug_and_trace_and_nothing_the_log_takes() {
        use tracing::{level_filters::*, Subscriber as _};
        let hint = Tap(|_: Level, _: &str, _: &str| {}).max_level_hint();
        assert_eq!(hint, Some(LevelFilter::INFO));
        let built = if cfg!(debug_assertions) {
            LevelFilter::TRACE
        } else {
            LevelFilter::INFO
        };
        assert_eq!(STATIC_MAX_LEVEL, built);
        let toml = include_str!("../Cargo.toml");
        let deps: Vec<&str> = toml
            .lines()
            .filter(|l| l.starts_with("tracing = "))
            .collect();
        assert_eq!(deps.len(), 1);
        assert!(
            deps[0].contains("\"release_max_level_info\""),
            "{}",
            deps[0]
        );
        assert!(!deps[0].contains("\"max_level_"), "a debug build keeps all");
    }

    /// Another program holding bridge.log without FILE_SHARE_DELETE (a tail) blocks the rename: the
    /// file must still never pass the cap.
    #[cfg(windows)]
    #[test]
    fn a_rotation_another_handle_blocks_still_keeps_the_cap() {
        use std::os::windows::fs::OpenOptionsExt;
        let d = std::env::temp_dir().join(format!("mote-log-held-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let p = d.join(FILE);
        std::fs::write(&p, "y".repeat((CAP - 100) as usize)).unwrap();
        // FILE_SHARE_READ | FILE_SHARE_WRITE, no FILE_SHARE_DELETE
        let held = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0x1 | 0x2)
            .open(&p)
            .unwrap();
        let (tx, rx) = mpsc::sync_channel(4096);
        let line = "x".repeat(1000) + "\n";
        let n = 2000;
        PENDING.fetch_add(n, Ordering::SeqCst);
        for _ in 0..n {
            tx.send(line.clone()).unwrap();
        }
        drop(tx);
        let f = open(&p).unwrap();
        writer(rx, &Mutex::new(Out::new(p.clone(), Some(f), CAP - 100)));
        let len = std::fs::metadata(&p).unwrap().len();
        drop(held);
        let _ = std::fs::remove_dir_all(&d);
        assert!(len <= CAP, "bridge.log grew to {len} past the cap {CAP}");
    }

    /// bridge.log.1 held by another program: the newer file is emptied in place, never deleted to
    /// keep the older one, and the older one is left as it was.
    #[cfg(windows)]
    #[test]
    fn a_held_older_file_is_left_and_the_newer_starts_afresh() {
        use std::os::windows::fs::OpenOptionsExt;
        let d = std::env::temp_dir().join(format!("mote-log-held1-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let p = d.join(FILE);
        std::fs::write(d.join(OLD), b"older").unwrap();
        let held = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0x1 | 0x2)
            .open(d.join(OLD))
            .unwrap();
        std::fs::write(&p, "y".repeat((CAP - 10) as usize)).unwrap();
        let (tx, rx) = mpsc::sync_channel(4);
        PENDING.fetch_add(1, Ordering::SeqCst);
        tx.send("newest line\n".to_string()).unwrap();
        drop(tx);
        writer(
            rx,
            &Mutex::new(Out::new(p.clone(), Some(open(&p).unwrap()), CAP - 10)),
        );
        drop(held);
        let now = std::fs::read_to_string(&p).unwrap();
        let older = std::fs::read(d.join(OLD)).unwrap();
        let _ = std::fs::remove_dir_all(&d);
        let lines: Vec<&str> = now.lines().collect();
        assert_eq!(lines.len(), 2, "{now}");
        assert!(
            lines[0].contains("WARN log: could not rotate (")
                && lines[0].ends_with("); emptied in place")
        );
        assert_eq!(lines[1], "newest line");
        assert_eq!(older, b"older");
    }

    #[test]
    fn a_hex_secret_glued_to_letters_goes_too() {
        assert_eq!(redact(&format!("token{TOKEN}")), "token[redacted]");
        assert_eq!(redact(&format!("x{TOKEN}g")), "x[redacted]g");
        assert_eq!(redact(&format!("pk{}", TOKEN.repeat(2))), "pk[redacted]");
        // a glued 40-hex run is no info-hash as librqbit or the bridge writes one
        assert_eq!(redact(&format!("pk{HASH}")), "pk[redacted]");
        assert_eq!(redact(&format!("{HASH}0")), "[redacted]");
        // a 40-hex run in a URL path stays: it is an info-hash there (/t/{hash}), the token is 32
        assert_eq!(
            redact(&format!("GET /t/{HASH}/0")),
            format!("GET /t/{HASH}/0")
        );
        assert_eq!(redact(&format!("btih:{HASH}")), format!("btih:{HASH}"));
    }

    #[test]
    fn one_message_has_a_size_cap() {
        let huge = "line\n".repeat(100_000);
        assert!(format_line(0, Level::Info, &huge).len() <= MAX_MESSAGE + MAX_LINE);
    }

    #[test]
    fn redact_addresses_and_no_paths_never_panic() {
        let parts = [
            "://",
            "http",
            "é",
            "ü",
            "日",
            "?",
            "&",
            "tr=",
            "#b=",
            ".",
            ":",
            "/",
            "%",
            "@",
            "[",
            "]",
            "a",
            "0",
            "f",
            " ",
            ")",
            "\n",
            "udp",
            "magnet:?",
            "x=",
            "%3A%2F%2F",
            "%E9",
            "\u{200b}",
            "0123456789abcdef0123456789abcdef",
            "\"",
            "\\",
            "~",
            "C:",
            "1.2.3.4",
            "::1",
            "%",
        ];
        let mut seed: u64 = 0x9e37_79b9_7f4a_7c15;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        for _ in 0..50_000 {
            let mut s = String::new();
            for _ in 0..next() % 12 {
                s.push_str(parts[(next() % parts.len() as u64) as usize]);
            }
            let _ = redact(&s);
            let _ = addresses(&s);
            let _ = no_paths(&s);
        }
    }

    #[test]
    fn every_torrents_data_check_line_is_kept() {
        let mut l = Limiter::new();
        let site = "librqbit::torrent_state::initializing src/torrent_state/initializing.rs:252";
        for i in 0..400 {
            let t = format!("{CHECK_TARGET}: Initial check results: have 1 MiB torrent={i}");
            assert!(l.admit(&t, Origin::Lib(site), 100).0, "torrent {i}");
        }
        // still counted by text: one torrent's line repeating is held back
        let same = format!(
            "{CHECK_TARGET}: Doing initial checksum validation, this might take a while..."
        );
        let kept = (0..20)
            .filter(|_| l.admit(&same, Origin::Lib(site), 100).0)
            .count();
        assert_eq!(kept, REPEATS as usize);
        // and they never use up the budget of librqbit's other lines or the bridge's
        assert!(
            l.admit("w", Origin::Lib("librqbit::session src/session.rs:1"), 100)
                .0
        );
        assert!(l.admit("cache: x", Origin::Bridge, 101).0);
        // a flood of them has a budget of its own
        let n = (0..CHECK_BUDGET * 2)
            .filter(|i| {
                l.admit(&format!("{CHECK_TARGET}: x {i}"), Origin::Lib(site), 102)
                    .0
            })
            .count();
        assert_eq!(n as u32, CHECK_BUDGET - 400 - REPEATS);
    }

    #[test]
    fn a_40_hex_number_written_0x_is_kept() {
        assert_eq!(redact(&format!("0x{HASH}")), format!("0x{HASH}"));
        assert_eq!(redact(&format!("0x{TOKEN}")), "0x[redacted]");
        assert_eq!(redact(&format!("ax{HASH}")), "ax[redacted]");
    }

    #[test]
    fn a_peers_address_never_stays_in_librqbits_lines() {
        let a = ADDRESS;
        let rows = [
            // (librqbit's text, what the log gets)
            ("1.2.3.4".to_string(), a.to_string()),
            ("from 203.0.113.7:51413".into(), format!("from {a}")),
            (
                "error handing over incoming connection: x addr=198.51.100.2:6881 kind=Tcp".into(),
                format!("error handing over incoming connection: x addr={a} kind=Tcp"),
            ),
            ("(10.0.0.1),".into(), format!("({a}),")),
            (
                "peers 192.0.2.1:1,192.0.2.2:2.".into(),
                format!("peers {a},{a}."),
            ),
            // `addresses` alone: in the file `redact` then makes the whole URL `udp://[redacted]`
            (
                "udp://192.0.2.1:6969/announce".into(),
                format!("udp://{a}/announce"),
            ),
            ("[::1]:80".into(), a.to_string()),
            ("[2001:db8::7]:6881 refused".into(), format!("{a} refused")),
            ("addr=[fe80::1%3]:80".into(), format!("addr={a}")),
            ("[::ffff:192.0.2.9]".into(), a.to_string()),
            ("2001:db8::7 refused".into(), format!("{a} refused")),
            ("at ::1: refused".into(), format!("at {a}: refused")),
            ("::ffff:192.0.2.9".into(), a.to_string()),
            ("2001:db8:: and".into(), format!("{a} and")),
        ];
        for (text, want) in rows {
            assert_eq!(addresses(&text), want, "{text}");
        }
        // the whole way into the file (`Tap`, then `entry`'s `redact`)
        let line = "error from 198.51.100.2:6881 and http://192.0.2.1:6969/announce?passkey=abc123";
        assert_eq!(
            redact(&no_paths(&addresses(line))),
            format!("error from {a} and http://[redacted]")
        );
        for same in [
            "mote-bridge 0.8.0",
            "1.2.3",
            "1.2.3.4.5",
            "v1.2.3.4",
            "256.1.1.1",
            "2026-12-24T09:05:01.042Z WARN x",
            "12:30:45",
            "took 1.50 GiB in 3.2 s",
            "librqbit::torrent_state::live: piece=12 chunk 3:4",
            "Self::new",
            "[redacted] and [address] and [1]",
            "[aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa::1]",
            "x[",
            "",
        ] {
            assert_eq!(addresses(same), same);
        }
    }

    #[test]
    fn a_librqbit_error_loses_its_paths_and_keeps_its_reason() {
        let p = "[path]";
        let rows = [
            (
                "error writing to file 0 (\"a.mkv\")\n\nCaused by:\n    There is not enough space on the disk. (os error 112)".to_string(),
                format!("error writing to file 0 ({p})\n\nCaused by:\n    There is not enough space on the disk. (os error 112)"),
            ),
            (
                r#"error opening "C:\\Users\\someone\\Cache\\Some Film\\a.mkv" in read/write mode"#.into(),
                format!("error opening {p} in read/write mode"),
            ),
            (
                "error opening /home/someone/.cache/mote/Some Film/a.mkv in read/write mode: Permission denied (os error 13)".into(),
                format!("error opening {p}: Permission denied (os error 13)"),
            ),
            (
                r"C:\Users\someone\Some Film\a.mkv: Access is denied. (os error 5)".into(),
                format!("{p}: Access is denied. (os error 5)"),
            ),
            ("x D:/Films/a.mkv\nnext".into(), format!("x {p}\nnext")),
            (r"\\server\share\a.mkv: gone".into(), format!("{p}: gone")),
            ("in ~/Some Film/a.mkv".into(), format!("in {p}")),
            ("removing (/srv/x/a b.mkv".into(), format!("removing ({p}")),
            ("bad \"half quoted".into(), format!("bad {p}")),
            (r#"error removing "a \"b\" c": x"#.into(), format!("error removing {p}: x")),
        ];
        for (text, want) in rows {
            assert_eq!(no_paths(&text), want, "{text}");
        }
        for same in [
            "error writing to file 3: No space left on device (os error 28)",
            "unknown error",
            "error opening file in read/write mode",
            "udp://tracker.example.org:1337/announce",
            "1/2 pieces, error checking piece=3",
            "",
        ] {
            assert_eq!(no_paths(same), same);
        }
    }

    /// librqbit 9.1 also puts paths in its message text with `{:?}` (`fs.rs:120`, `session.rs:1772`
    /// and `:1508`, `initializing.rs:278`): an eviction that leaves a folder would log a title.
    /// A place on this machine goes to the console only: the file gets the other text.
    #[test]
    fn logln_at_sends_the_path_to_the_console_only() {
        let console = std::cell::RefCell::new(Vec::new());
        let file = std::cell::RefCell::new(Vec::new());
        let print = |s: &str| console.borrow_mut().push(s.to_string());
        let to_file = |l: Level, s: &str| file.borrow_mut().push((l, s.to_string()));
        let dir = std::path::Path::new("/home/someone/cache");
        logln_at!(@to print, to_file, Level::Warn, "cache moved", "cache moved to {}", dir.display());
        assert_eq!(*console.borrow(), ["cache moved to /home/someone/cache"]);
        assert_eq!(*file.borrow(), [(Level::Warn, "cache moved".to_string())]);
    }

    #[test]
    fn librqbits_message_loses_its_paths() {
        let got = std::sync::Arc::new(Mutex::new(Vec::new()));
        let into = got.clone();
        let tap = Tap(move |_: Level, s: &str, _: &str| into.lock().unwrap().push(s.to_string()));
        let dir = std::path::PathBuf::from("/home/someone/.cache/mote/abc/Some Film");
        let rel = std::path::PathBuf::from("Some Film/a.mkv");
        tracing::subscriber::with_default(tap, || {
            tracing::warn!(target: "librqbit::storage", "did not remove {dir:?} as it was not empty");
            tracing::warn!(target: "librqbit::session", "error removing {dir:?}: {}", "x (os error 145)");
            tracing::warn!(target: "librqbit::session", "error removing {:?}", dir);
            tracing::warn!(target: "librqbit::torrent_state::initializing", "Error setting length for file {:?} to {}: {:#?}", rel, 7, "denied");
        });
        let got = got.lock().unwrap().clone();
        assert_eq!(
            got,
            vec![
                "librqbit::storage: did not remove [path] as it was not empty".to_string(),
                "librqbit::session: error removing [path]: x (os error 145)".to_string(),
                "librqbit::session: error removing [path]".to_string(),
                "librqbit::torrent_state::initializing: Error setting length for file [path] to 7: [path]".to_string(),
            ]
        );
    }

    #[test]
    fn librqbits_address_and_path_fields_are_never_written() {
        let got = std::sync::Arc::new(Mutex::new(Vec::new()));
        let into = got.clone();
        let tap = Tap(move |_: Level, s: &str, _: &str| into.lock().unwrap().push(s.to_string()));
        let addr: std::net::SocketAddr = "203.0.113.7:51413".parse().unwrap();
        let v6: std::net::SocketAddr = "[2001:db8::7]:6881".parse().unwrap();
        let path = std::path::PathBuf::from("/srv/Some Film/a.mkv");
        struct Fi {
            relative_filename: std::path::PathBuf,
        }
        let fi = Fi {
            relative_filename: path.clone(),
        };
        tracing::subscriber::with_default(tap, || {
            // as session.rs hands over an incoming connection
            tracing::warn!(target: "librqbit::session", ?addr, kind = "tcp", "error handing over incoming connection: {}", "x");
            tracing::warn!(target: "librqbit::torrent_state::live", peer = ?v6, "error from {addr}");
            tracing::warn!(target: "librqbit::torrent_state::live", peer_addr = %addr, id = 3, "y");
            tracing::warn!(?fi.relative_filename, error = "gone", "could not delete file");
            tracing::warn!(target: "librqbit::session", filename = ?path, file = ?path, ?path, storage = "s", "z");
            tracing::warn!(target: "librqbit_dht", hostname = "router.example.org", "w");
        });
        let got = got.lock().unwrap().clone();
        assert_eq!(
            got,
            vec![
                "librqbit::session: error handing over incoming connection: x kind=tcp".to_string(),
                format!("librqbit::torrent_state::live: error from {ADDRESS}"),
                "librqbit::torrent_state::live: y id=3".to_string(),
                "mote_bridge::log::tests: could not delete file error=gone".to_string(),
                "librqbit::session: z".to_string(),
                "librqbit_dht: w".to_string(),
            ]
        );
    }
}
