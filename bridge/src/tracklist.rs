//! The maintained public tracker list (0.8.0): once a day the bridge fetches one fixed file from
//! GitHub's raw host (ngosang/trackerslist, `trackers_best.txt`), keeps the UDP trackers in it that
//! pass `parse_list` (and a few `http` ones for a run behind a proxy, `parse_web`), and adds those listed for at least 20 hours to the public list
//! (`trackers::set_public`, called only here). Each is then checked like any tracker before
//! librqbit gets one, never given to a private torrent, never stored with a torrent or shared.
//!
//! The page can name nothing: the URL and the host are fixed here, and the setting `trackerList`
//! only turns it on or off. The request is the bridge's one request nobody asked for: it tells
//! GitHub's raw host this machine's address and nothing else (no identifier, nothing about the
//! library). What it brought is written as the bridge's own serialisation into the one fixed file
//! `<data>/trackers.json`, and parsed again strictly when read. Nothing here runs under `ops`, and
//! nothing waits for it: start-up and plays go on with the list the file holds, or the built-in one.

use crate::fetch::Got;
use crate::trackers::Public;
use serde_json::{json, Map, Value};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

/// The one address fetched. Nothing from the page or a setting changes it.
pub const URL: &str =
    "https://raw.githubusercontent.com/ngosang/trackerslist/master/trackers_best.txt";
/// Every hop's host must be this one (checked before anything is resolved).
pub const HOSTS: &[&str] = &["raw.githubusercontent.com"];
pub const FILE: &str = "trackers.json";
const VERSION: u64 = 1;

/// The fetched file: at most this many bytes (the list is under 1 KiB).
pub const MAX_BYTES: usize = 64 * 1024;
/// Entries kept from it, in its order.
pub const MAX_ENTRIES: usize = 20;
/// The same for its `http` and `https` ones, which only a run behind a proxy uses.
pub const MAX_WEB: usize = 8;
/// Lines read from it, blank ones included.
pub const MAX_LINES: usize = 400;
/// Bytes of one line.
pub const MAX_LINE: usize = 256;
/// URLs remembered as once on the list (`ever`), the oldest dropped first.
pub const MAX_EVER: usize = 500;
/// Bytes of a stored ETag.
pub const MAX_ETAG: usize = 128;
/// An entry is used once it has been on the list this long (20 h): a hostile edit reverted within
/// a day never reaches the bridge.
pub const ACTIVE_AFTER: u64 = 72_000;
/// A good fetch is followed by the next this much later (plus the run's jitter).
pub const DAY: u64 = 86_400;
/// After 1, 2, 3, 4 or more failures in a row, the next try is this much after the last.
pub const BACKOFF: [u64; 4] = [900, 3_600, 14_400, 86_400];
/// Never sooner than this after start (plus up to a minute): the network or a VPN may not be up.
pub const START_DELAY: u64 = 60;
/// The whole exchange, and the longest wait for a byte.
const TOTAL: Duration = Duration::from_secs(30);
const STALL: Duration = Duration::from_secs(15);

/// Is one line of the fetched list a tracker the bridge takes? Its host, lower-case, when it is:
/// at most `MAX_LINE` bytes of printable ASCII; `udp` only (librqbit's HTTP tracker client follows
/// redirects unchecked, so a stranger's list must not be able to point an announce anywhere); the
/// shareable form (`netguard::tracker_shareable`: no credentials, query, fragment or path beyond
/// `/announce`, no local name, no key-like label); a name, never an address literal
/// (`tracker_target`); and a port the fetch rules allow (`port_ok`, which `tracker_target` skips
/// for udp: a list must not aim announces at DNS, NTP or SNMP).
pub fn entry_ok(line: &str) -> Option<String> {
    entry_of(line, &["udp"])
}

/// The same for a run behind a proxy, which has no UDP: `http` or `https`. The redirects that librqbit's client follows
/// unchecked are then followed by the proxy, from where it stands: the home network, if the
/// proxy stands there.
pub fn web_ok(line: &str) -> Option<String> {
    entry_of(line, &["http", "https"])
}

fn entry_of(line: &str, schemes: &[&str]) -> Option<String> {
    if line.is_empty() || line.len() > MAX_LINE || !line.bytes().all(|b| (0x21..=0x7e).contains(&b))
    {
        return None;
    }
    let url = reqwest::Url::parse(line).ok()?;
    if !schemes.contains(&url.scheme()) || !crate::netguard::tracker_shareable(line) {
        return None;
    }
    match crate::netguard::tracker_target(line) {
        Ok(crate::netguard::TrackerTarget::Name(host, port)) if crate::netguard::port_ok(port) => {
            Some(host)
        }
        _ => None,
    }
}

/// The trackers of a fetched list, in its order, lower-case: at most `MAX_ENTRIES`, one per host,
/// from at most `MAX_LINES` lines; lines that fail `entry_ok` are skipped. A list over `MAX_BYTES`,
/// not UTF-8, or with no entry at all is refused whole (the last good list stays).
pub fn parse_list(bytes: &[u8]) -> Result<Vec<String>, &'static str> {
    match pick(bytes, entry_ok, MAX_ENTRIES)? {
        l if l.is_empty() => Err("no trackers in it"),
        l => Ok(l),
    }
}

/// Its `http` and `https` trackers, by the same rules, at most `MAX_WEB`. None at all is no error.
pub fn parse_web(bytes: &[u8]) -> Result<Vec<String>, &'static str> {
    pick(bytes, web_ok, MAX_WEB)
}

fn pick(
    bytes: &[u8],
    ok: fn(&str) -> Option<String>,
    most: usize,
) -> Result<Vec<String>, &'static str> {
    if bytes.len() > MAX_BYTES {
        return Err("too large");
    }
    let text = std::str::from_utf8(bytes).map_err(|_| "not text")?;
    let mut out = Vec::new();
    let mut hosts = HashSet::new();
    for line in text.lines().take(MAX_LINES) {
        let line = line.trim_matches(|c: char| c.is_ascii_whitespace());
        if line.is_empty() {
            continue;
        }
        let line = line.to_ascii_lowercase();
        if let Some(host) = ok(&line) {
            if hosts.insert(host) {
                out.push(line);
                if out.len() == most {
                    break;
                }
            }
        }
    }
    Ok(out)
}

/// Is this an ETag the bridge sends back? At most `MAX_ETAG` bytes of printable ASCII: an optional
/// `W/`, then one quoted string with no quote inside. Anything else is not stored.
pub fn etag_ok(s: &str) -> bool {
    let inner = s.strip_prefix("W/").unwrap_or(s);
    s.len() <= MAX_ETAG
        && s.bytes().all(|b| (0x20..=0x7e).contains(&b))
        && inner.len() >= 2
        && inner.starts_with('"')
        && inner.ends_with('"')
        && !inner[1..inner.len() - 1].contains('"')
}

/// One entry of the fetched list, and since when it has been on it (unix seconds).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub u: String,
    pub since: u64,
}

/// `<data>/trackers.json`: what the fetches brought and when. Times are unix seconds.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct File {
    /// The last good list's `ETag` (`etag_ok`), sent back as `If-None-Match`.
    pub etag: Option<String>,
    /// The last 200 that brought a list.
    pub fetched: Option<u64>,
    /// The last 200 or 304.
    pub checked: Option<u64>,
    /// The last try, whatever came of it.
    pub tried: Option<u64>,
    /// Failures in a row.
    pub fails: u32,
    pub list: Vec<Entry>,
    /// The `http` and `https` entries. `None`: a file from before they were kept.
    pub web: Option<Vec<Entry>>,
    /// Every URL the list held, oldest first, at most `MAX_EVER`: still known as public after it
    /// left the list (a handle may hold it), so it is never stored as a torrent's own.
    pub ever: Vec<String>,
    /// The last run went through a proxy, or its torrents have not all got their own `udp:` trackers back since.
    pub proxied: bool,
}

/// What one try came to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// The list changed: how many entries, and the hosts new on it.
    Updated { entries: usize, new: Vec<String> },
    /// Not modified (or the same list again).
    Same,
    /// Nothing usable came; the last good list stays. Why, and the wait before the next try.
    Failed { why: String, again: u64 },
}

fn when(v: Option<u64>) -> Value {
    v.map_or(Value::Null, Value::from)
}

fn strict(m: &Map<String, Value>, keys: &[&str]) -> Result<(), String> {
    if m.len() != keys.len() || !keys.iter().all(|k| m.contains_key(*k)) {
        return Err("not the bridge's own fields".into());
    }
    Ok(())
}

fn time(v: &Value) -> Result<Option<u64>, String> {
    match v {
        Value::Null => Ok(None),
        v => v
            .as_u64()
            .map(Some)
            .ok_or_else(|| "a time is not one".into()),
    }
}

/// The entries of one list of the file, each held to the rules once more.
fn entries(v: &Value, ok: fn(&str) -> Option<String>, most: usize) -> Result<Vec<Entry>, String> {
    let Value::Array(items) = v else {
        return Err("no list".into());
    };
    if items.len() > most {
        return Err("too many entries".into());
    }
    let mut list = Vec::new();
    let mut hosts = HashSet::new();
    for it in items {
        let Value::Object(e) = it else {
            return Err("an entry is not an object".into());
        };
        strict(e, &["u", "since"])?;
        let u = e["u"].as_str().ok_or("an entry without a URL")?;
        let since = e["since"].as_u64().ok_or("an entry without a time")?;
        let host = ok(u)
            .filter(|_| u == u.to_ascii_lowercase())
            .ok_or("an entry the list rules refuse")?;
        if !hosts.insert(host) {
            return Err("a host twice".into());
        }
        list.push(Entry {
            u: u.to_string(),
            since,
        });
    }
    Ok(list)
}

/// What a fetched list says now, each entry with the time since when it has been on it.
fn dated(list: &[String], old: &HashMap<&str, u64>, now: u64) -> Vec<Entry> {
    list.iter()
        .map(|u| Entry {
            u: u.clone(),
            since: old.get(u.as_str()).map_or(now, |s| (*s).min(now)),
        })
        .collect()
}

fn in_use(list: &[Entry], now: u64) -> Vec<String> {
    list.iter()
        .filter(|e| e.since.saturating_add(ACTIVE_AFTER) <= now)
        .map(|e| e.u.clone())
        .collect()
}

impl File {
    /// Read back a file this module wrote; anything else is an error (the caller sets it aside).
    /// Every entry passes `entry_ok` again.
    pub fn parse_file(bytes: &[u8]) -> Result<File, String> {
        let v: Value = serde_json::from_slice(bytes).map_err(|_| "not JSON".to_string())?;
        let Value::Object(mut m) = v else {
            return Err("not an object".into());
        };
        let web = m
            .remove("web")
            .map(|v| entries(&v, web_ok, MAX_WEB))
            .transpose()?;
        let proxied = match m.remove("proxied") {
            None => false,
            Some(Value::Bool(true)) => true,
            Some(_) => return Err("a bad mark".into()),
        };
        strict(
            &m,
            &[
                "v", "etag", "fetched", "checked", "tried", "fails", "list", "ever",
            ],
        )?;
        if m["v"].as_u64() != Some(VERSION) {
            return Err("written by another version".into());
        }
        let etag = match &m["etag"] {
            Value::Null => None,
            Value::String(s) if etag_ok(s) => Some(s.clone()),
            _ => return Err("a bad etag".into()),
        };
        let fails = m["fails"]
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .ok_or("a bad count of failures")?;
        let list = entries(&m["list"], entry_ok, MAX_ENTRIES)?;
        let Value::Array(ever) = &m["ever"] else {
            return Err("no ever".into());
        };
        if ever.len() > MAX_EVER {
            return Err("too many URLs".into());
        }
        let ever = ever
            .iter()
            .map(|u| {
                u.as_str()
                    .filter(|u| {
                        u.len() <= crate::netguard::TRACKER_URL_MAX
                            && u.bytes().all(|b| (0x21..=0x7e).contains(&b))
                            && reqwest::Url::parse(u).is_ok()
                    })
                    .map(str::to_string)
                    .ok_or_else(|| "a bad URL".to_string())
            })
            .collect::<Result<Vec<String>, String>>()?;
        Ok(File {
            etag,
            fetched: time(&m["fetched"])?,
            checked: time(&m["checked"])?,
            tried: time(&m["tried"])?,
            fails,
            list,
            web,
            ever,
            proxied,
        })
    }

    pub fn file_bytes(&self) -> Vec<u8> {
        let rows = |l: &[Entry]| -> Vec<Value> {
            l.iter()
                .map(|e| json!({ "u": e.u, "since": e.since }))
                .collect()
        };
        let mut v = json!({
            "v": VERSION,
            "etag": self.etag,
            "fetched": when(self.fetched),
            "checked": when(self.checked),
            "tried": when(self.tried),
            "fails": self.fails,
            "list": rows(&self.list),
            "ever": self.ever,
        });
        if let Some(web) = &self.web {
            v["web"] = rows(web).into();
        }
        if self.proxied {
            v["proxied"] = true.into();
        }
        serde_json::to_vec_pretty(&v).unwrap_or_default()
    }

    /// Every entry's `since` no later than `now`: a file written while the clock was ahead must not
    /// hold its entries back until the clock catches up.
    pub fn clamped(mut self, now: u64) -> File {
        for e in self.list.iter_mut().chain(self.web.iter_mut().flatten()) {
            e.since = e.since.min(now);
        }
        self
    }

    /// The entries in use at `now`: on the list for `ACTIVE_AFTER` or longer, in its order.
    pub fn active(&self, now: u64) -> Vec<String> {
        in_use(&self.list, now)
    }

    /// What the next fetch sends back. Nothing while the `http` entries were never read: "not modified" would keep them
    /// away until the list changes.
    pub fn etag_to_send(&self) -> Option<String> {
        self.etag.clone().filter(|_| self.web.is_some())
    }

    /// When the next entry not yet in use will be.
    pub fn next_active(&self, now: u64) -> Option<u64> {
        self.list
            .iter()
            .chain(self.web.iter().flatten())
            .map(|e| e.since.saturating_add(ACTIVE_AFTER))
            .filter(|t| *t > now)
            .min()
    }

    /// The file after a try at `now` that brought `got` (`fetch`), and what came of it. A failure
    /// (no answer, an error, a list `parse_list` refuses) keeps the list and its ETag.
    pub fn after(&self, got: Result<Got, String>, now: u64) -> (File, Outcome) {
        let mut f = self.clone();
        f.tried = Some(now);
        let fresh = match got {
            Ok(Got::Same) => Ok(None),
            Ok(Got::Fresh { body, etag }) => parse_list(&body)
                .and_then(|l| Ok(Some((l, parse_web(&body)?, etag))))
                .map_err(str::to_string),
            Err(e) => Err(e),
        };
        let (list, web, etag) = match fresh {
            Err(why) => {
                f.fails = f.fails.saturating_add(1);
                let again = BACKOFF[(f.fails.min(4) - 1) as usize];
                return (f, Outcome::Failed { why, again });
            }
            Ok(None) => {
                f.checked = Some(now);
                f.fails = 0;
                return (f, Outcome::Same);
            }
            Ok(Some(l)) => l,
        };
        f.checked = Some(now);
        f.fetched = Some(now);
        f.fails = 0;
        f.etag = etag.filter(|e| etag_ok(e));
        let old: HashMap<&str, u64> = self.list.iter().map(|e| (e.u.as_str(), e.since)).collect();
        f.list = dated(&list, &old, now);
        let old_web = self.web.iter().flatten();
        let old_web = old_web.map(|e| (e.u.as_str(), e.since)).collect();
        f.web = Some(dated(&web, &old_web, now));
        for u in list.iter().chain(&web) {
            if !f.ever.contains(u) {
                f.ever.push(u.clone());
            }
        }
        let over = f.ever.len().saturating_sub(MAX_EVER);
        f.ever.drain(..over);
        if list
            .iter()
            .map(String::as_str)
            .eq(self.list.iter().map(|e| e.u.as_str()))
        {
            return (f, Outcome::Same);
        }
        let new = list
            .iter()
            .filter(|u| !old.contains_key(u.as_str()))
            .filter_map(|u| entry_ok(u))
            .collect();
        let entries = f.list.len();
        (f, Outcome::Updated { entries, new })
    }

    /// The public list this file gives: the built-in one, then the entries in use while the
    /// setting is on; every URL it ever held known as public either way.
    pub fn public(&self, on: bool, now: u64) -> Public {
        if !on {
            return Public::with_fetched(&[], &self.ever);
        }
        let web = in_use(self.web.as_deref().unwrap_or_default(), now);
        Public::with_fetched(&self.active(now), &self.ever).with_web(&web)
    }
}

/// When the next fetch is due.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Next {
    /// The setting is off.
    Never,
    In(Duration),
}

/// The fetch schedule. `now`, `checked` (the last 200 or 304), `tried` (the last try): unix
/// seconds; `up`: seconds since this run started; `jitter`: 0..3600, drawn once per run. Never
/// sooner than `START_DELAY` plus `jitter % 60` after start; then once a day after the last good
/// answer (`checked` is on disk, so restarts add no fetches); after failures, `BACKOFF` after the
/// last try. A clock set back before the last answer makes it due (after the start delay).
pub fn next_fetch(
    on: bool,
    now: u64,
    checked: Option<u64>,
    tried: Option<u64>,
    fails: u32,
    up: u64,
    jitter: u64,
) -> Next {
    if !on {
        return Next::Never;
    }
    let floor = (START_DELAY + jitter % 60).saturating_sub(up);
    let (last, gap) = if fails == 0 {
        (checked, DAY + jitter % 3_600)
    } else {
        (tried.or(checked), BACKOFF[(fails.min(4) - 1) as usize])
    };
    let wait = match last {
        Some(l) if l <= now => l.saturating_add(gap).saturating_sub(now),
        _ => 0,
    };
    Next::In(Duration::from_secs(wait.max(floor)))
}

/// `/bridge`'s `trackerList`: numbers only. `entries`: on the fetched list; `onList`: of them, on
/// the public list now (20 hours listed; a torrent gets at most `FETCHED_PER_TORRENT` of them, and
/// only those its check found usable); `age`: seconds since the last good answer, a 200 or a 304
/// (`null`: never).
pub fn info(f: &File, on: bool, now: u64) -> Value {
    let on_list = f.public(on, now).list().len() - Public::built_in().list().len();
    json!({
        "on": on,
        "entries": match crate::trackers::proxied() {
            true => f.web.as_ref().map_or(0, Vec::len),
            false => f.list.len(),
        },
        "onList": on_list,
        "perTorrent": crate::trackers::FETCHED_PER_TORRENT,
        "age": f.checked.map(|t| now.saturating_sub(t)),
    })
}

/// Of `after` (a new public list), the names `before` did not hold: what `apply` hands to
/// `tracker_upkeep` to check before any load gives one out.
pub fn new_names(before: &[String], after: &[String]) -> Vec<String> {
    after
        .iter()
        .filter(|t| !before.contains(t))
        .cloned()
        .collect()
}

// ---- The run: thin glue around the decisions above. ----

use crate::App;

/// The list kept in this run (`App::tracklist`); none in a temporary run, or when an unusable file
/// could not be moved aside (then nothing is fetched, so nothing is written over it).
pub struct List {
    dir: PathBuf,
    file: Mutex<File>,
    on: AtomicBool,
    wake: tokio::sync::Notify,
    /// Held from reading `file` for a change until that is saved and in its place.
    saving: tokio::sync::Mutex<()>,
}

impl List {
    async fn save(&self, f: &File) -> Result<(), String> {
        let (dir, bytes) = (self.dir.clone(), f.file_bytes());
        tokio::task::spawn_blocking(move || {
            crate::share::save_file(&dir, FILE, &bytes).map_err(|e| e.to_string())
        })
        .await
        .unwrap_or_else(|e| Err(e.to_string()))
    }

    /// At the start of a run, before its torrents get trackers. Is it the first direct one after one behind a proxy? The
    /// engine never had the `udp:` trackers of that run's torrents, and a private one may have no others.
    pub async fn starts(&self, proxied: bool) -> bool {
        if proxied {
            self.mark(true).await;
            return false;
        }
        self.file.lock().unwrap().proxied
    }

    /// `false` once every running torrent has its own back.
    pub async fn mark(&self, proxied: bool) {
        if self.file.lock().unwrap().proxied == proxied {
            return;
        }
        let _one = self.saving.lock().await;
        let mut f = self.file.lock().unwrap().clone();
        f.proxied = proxied;
        if let Err(e) = self.save(&f).await {
            elogln!("Trackers: could not save {FILE} ({e})");
        }
        *self.file.lock().unwrap() = f;
    }
}

/// Read `<data>/trackers.json` (`share::load_file`: a file that is not the bridge's own is moved
/// to `trackers.json.unusable-<time>`).
pub fn open(dir: &Path, on: bool, now: u64) -> Option<List> {
    let file = crate::share::load_file(dir, FILE, now, File::parse_file)?.clamped(now);
    Some(List {
        dir: dir.to_path_buf(),
        file: Mutex::new(file),
        on: AtomicBool::new(on),
        wake: tokio::sync::Notify::new(),
        saving: Default::default(),
    })
}

/// The public list from what the file holds now, the setting and the time. New names on it are
/// checked by `tracker_upkeep`, as a load's asks are, before any load is given one.
pub fn apply(app: &App) {
    let Some(l) = &app.tracklist else {
        return;
    };
    let p = l
        .file
        .lock()
        .unwrap()
        .public(l.on.load(Ordering::Relaxed), crate::api::now());
    let new = new_names(&crate::trackers::public_list(), p.list());
    crate::trackers::set_public(p);
    crate::store::ask_later(app, new);
}

/// The setting changed (`apply_live`): off drops the fetched entries from the public list at once
/// (the file stays, so every URL it held is still known as public); on brings them back.
pub fn set_on(app: &App, on: bool) {
    let Some(l) = &app.tracklist else {
        return;
    };
    if l.on.swap(on, Ordering::Relaxed) != on {
        apply(app);
        l.wake.notify_one();
    }
}

pub fn info_json(app: &App) -> Value {
    match &app.tracklist {
        Some(l) => info(
            &l.file.lock().unwrap(),
            l.on.load(Ordering::Relaxed),
            crate::api::now(),
        ),
        None => Value::Null,
    }
}

/// One conditional GET of `url` under the list's caps, every hop's host on `hosts`.
async fn fetch(
    url: &str,
    hosts: &[&str],
    scope: crate::netguard::Scope,
    gate: &crate::egress::Gate,
    etag: Option<&str>,
    stall: Duration,
) -> Result<Got, String> {
    crate::fetch::get_capped_if(
        url,
        hosts,
        MAX_BYTES as u64,
        TOTAL,
        stall,
        scope,
        gate,
        etag,
    )
    .await
}

/// For the whole run: wait until a fetch is due (or the setting changes, or an entry comes into
/// use), fetch, save the file, then set the public list. Never under `ops`.
pub async fn run(app: Arc<App>) {
    let Some(l) = &app.tracklist else {
        return;
    };
    let jitter = rand::random::<u64>() % 3_600;
    let start = std::time::Instant::now();
    loop {
        let now = crate::api::now();
        let on = l.on.load(Ordering::Relaxed);
        let (next, ripe) = {
            let f = l.file.lock().unwrap();
            let up = start.elapsed().as_secs();
            let next = next_fetch(on, now, f.checked, f.tried, f.fails, up, jitter);
            (next, f.next_active(now).filter(|_| on))
        };
        let due = match next {
            Next::In(d) => Some(d),
            Next::Never => None,
        };
        if due != Some(Duration::ZERO) {
            let ripe = ripe.map(|t| Duration::from_secs(t.saturating_sub(now)));
            let wait = match (due, ripe) {
                (Some(a), Some(b)) => Some(a.min(b)),
                (a, b) => a.or(b),
            };
            tokio::select! {
                _ = async {
                    match wait {
                        Some(w) => tokio::time::sleep(w).await,
                        None => std::future::pending().await,
                    }
                } => {}
                _ = l.wake.notified() => {}
            }
            // an entry may have come into use meanwhile
            apply(&app);
            continue;
        }
        let etag = l.file.lock().unwrap().etag_to_send();
        let got = fetch(
            URL,
            HOSTS,
            crate::netguard::Scope::Public,
            &app.gate,
            etag.as_deref(),
            STALL,
        )
        .await;
        let now = crate::api::now();
        let _one = l.saving.lock().await;
        let (next_file, outcome) = l.file.lock().unwrap().after(got, now);
        if let Err(e) = l.save(&next_file).await {
            // not saved: nothing it brought is used (`ever` would not be on disk), tried again later
            elogln!("Trackers: could not save {FILE} ({e}); the public list stays as it was");
            let (failed, _) = l.file.lock().unwrap().after(Err("not saved".into()), now);
            *l.file.lock().unwrap() = failed;
            continue;
        }
        *l.file.lock().unwrap() = next_file;
        match outcome {
            Outcome::Updated { entries, new } => {
                let new = if new.is_empty() {
                    String::new()
                } else {
                    format!("; new: {}", new.join(", "))
                };
                logln!(
                    "Trackers: public list updated ({entries} entries{new}; each used after 20 h on it)"
                );
            }
            Outcome::Same => {}
            Outcome::Failed { why, again } => logln!(
                "Trackers: public list not fetched ({why}); trying again in {} min",
                again / 60
            ),
        }
        apply(&app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok(line: &str) -> bool {
        parse_list(line.as_bytes()).is_ok_and(|l| l.len() == 1)
    }

    /// Today's file as fetched on 2026-12-24 had this shape: 20 URLs, a blank line between; the
    /// names here are made up.
    fn today() -> String {
        (0..20)
            .map(|i| format!("udp://tracker{i}.example.org:6969/announce\n\n"))
            .collect()
    }

    #[test]
    fn parse_list_takes_udp_trackers_by_name_in_order() {
        let l = parse_list(today().as_bytes()).unwrap();
        assert_eq!(l.len(), 20);
        assert_eq!(l[0], "udp://tracker0.example.org:6969/announce");
        assert_eq!(l[19], "udp://tracker19.example.org:6969/announce");
        // CRLF, trailing spaces and tabs
        assert_eq!(
            parse_list(b"udp://a.example.org:6969/announce  \r\n\tudp://b.example.org:1337\r\n")
                .unwrap(),
            [
                "udp://a.example.org:6969/announce",
                "udp://b.example.org:1337"
            ]
        );
        for good in [
            "udp://a.example.org:6969/announce",
            "udp://a.example.org:6969",
            "udp://a.example.org:6969/",
            "udp://xn--trcker-9ua.example.org:6969/announce",
            "udp://tracker-udp.example.org:80/announce",
        ] {
            assert!(ok(good), "refused {good}");
        }
    }

    /// Rule 9: every reject of `entry_ok`, one row each.
    #[test]
    fn parse_list_refuses_every_other_form() {
        let nul = "udp://a.example.org:6969/announce\0";
        let bell = "udp://a.exa\u{7}mple.org:6969/announce";
        let long = format!("udp://{}.example.org:6969/announce", "a".repeat(240));
        assert!(long.len() > MAX_LINE);
        // labels of words: one long label of letters would look like a key
        let fill = "trackers.".repeat(30)[..MAX_LINE - "udp://.example.org:6969/announce".len()]
            .to_string();
        let at_cap = format!("udp://{fill}.example.org:6969/announce");
        assert_eq!(at_cap.len(), MAX_LINE);
        assert!(ok(&at_cap), "at the cap");
        let past = at_cap.replacen("trackers.", "trackerss.", 1);
        assert_eq!(past.len(), MAX_LINE + 1);
        assert!(entry_ok(&past).is_none(), "a byte past it");
        for bad in [
            // udp only: the fetched list adds no http, https or websocket tracker
            "http://a.example.org:8080/announce",
            "https://a.example.org:443/announce",
            "ws://a.example.org:80/announce",
            "wss://a.example.org:443/announce",
            "ftp://a.example.org:21/announce",
            "magnet:?xt=urn:btih:0000000000000000000000000000000000000000",
            // no port
            "udp://a.example.org/announce",
            // credentials
            "udp://user:pw@a.example.org:1/announce",
            "udp://user@a.example.org:1/announce",
            // address literals, public or not, and their other spellings
            "udp://93.184.216.34:6969/announce",
            "udp://[2001:db8::1]:6969/announce",
            "udp://192.168.1.1:6969/announce",
            "udp://127.0.0.1:1/announce",
            "udp://2130706433:6969/announce",
            "udp://0x7f.1:1/announce",
            "udp://[::1]:6969/announce",
            // local names
            "udp://localhost:6969/announce",
            "udp://nas:6969/announce",
            "udp://x.local:1/announce",
            "udp://x.lan:1/announce",
            "udp://x.home.arpa:1/announce",
            // refused ports, for udp too
            "udp://a.example.org:53/announce",
            "udp://a.example.org:123/announce",
            "udp://a.example.org:25/announce",
            "udp://a.example.org:161/announce",
            "udp://a.example.org:0/announce",
            "udp://a.example.org:70000/announce",
            // query, fragment, a path that may carry a key
            "udp://a.example.org:6969/announce?x=1",
            "udp://a.example.org:6969/announce#f",
            "udp://a.example.org:6969/abc123/announce",
            // an inner space, a non-ASCII letter, control characters
            "udp://a.example.org:6969/announce junk",
            "udp://tr\u{430}cker.example.org:1/announce",
            nul,
            bell,
            // a key-like label
            "udp://a1b2c3d4e5f6g7h8.example.org:6969/announce",
            &long,
        ] {
            assert!(entry_ok(bad).is_none(), "entry_ok took {bad:?}");
            assert!(
                parse_list(bad.as_bytes()).is_err(),
                "parse_list took {bad:?}"
            );
        }
    }

    #[test]
    fn parse_list_keeps_one_entry_per_host_the_first() {
        let l = parse_list(
            b"udp://a.example.org:6969/announce\n\
              udp://a.example.org:6969/announce\n\
              udp://a.example.org:1337/announce\n\
              UDP://A.Example.Org:451/announce\n\
              udp://b.example.org:6969/announce\n",
        )
        .unwrap();
        assert_eq!(
            l,
            [
                "udp://a.example.org:6969/announce",
                "udp://b.example.org:6969/announce"
            ]
        );
        assert_eq!(
            parse_list(b"UDP://A.Example.Org:6969/announce").unwrap(),
            ["udp://a.example.org:6969/announce"],
            "kept lower-case"
        );
    }

    /// Every cap of `parse_list`, at and past it.
    #[test]
    fn parse_list_caps() {
        // entries: the first 20 of 25
        let many: String = (0..25)
            .map(|i| format!("udp://t{i}.example.org:6969/announce\n"))
            .collect();
        let l = parse_list(many.as_bytes()).unwrap();
        assert_eq!(l.len(), 20);
        assert_eq!(l[19], "udp://t19.example.org:6969/announce");
        // bytes: over 64 KiB refused whole, at the cap read
        let line = "udp://a.example.org:6969/announce\n";
        let mut big = line.repeat(MAX_BYTES / line.len());
        big.push_str(&" ".repeat(MAX_BYTES - big.len()));
        assert_eq!(big.len(), MAX_BYTES);
        assert!(parse_list(big.as_bytes()).is_ok());
        big.push(' ');
        assert_eq!(parse_list(big.as_bytes()), Err("too large"));
        let valid: String = (0..10_000)
            .map(|i| format!("udp://t{i}.example.org:6969/announce\n"))
            .collect();
        assert_eq!(parse_list(valid.as_bytes()), Err("too large"));
        // lines: one at line 400 is read, one at 401 is not
        let junk = "junk\n".repeat(MAX_LINES - 1);
        assert!(parse_list(format!("{junk}{line}").as_bytes()).is_ok());
        assert_eq!(
            parse_list(format!("{junk}junk\n{line}").as_bytes()),
            Err("no trackers in it")
        );
        // a single line of 64 KiB is no entry, so the list is refused
        let one = format!(
            "udp://{}.example.org:6969/announce",
            "a".repeat(MAX_BYTES - 40)
        );
        assert!(one.len() <= MAX_BYTES);
        assert_eq!(parse_list(one.as_bytes()), Err("no trackers in it"));
    }

    #[test]
    fn parse_list_refuses_a_list_with_nothing_in_it() {
        for bad in [
            &b""[..],
            b"\n\n\r\n  \n",
            b"<html><body>Too many requests</body></html>",
            b"# comment\nhttp://a.example.org:80/announce\n",
        ] {
            assert_eq!(parse_list(bad), Err("no trackers in it"), "{bad:?}");
        }
        assert_eq!(
            parse_list(b"udp://a.example.org:6969/announce\n\xff\xfe"),
            Err("not text")
        );
    }

    #[test]
    fn etag_ok_table() {
        let quoted = format!("\"{}\"", "a".repeat(64));
        assert!(etag_ok(&quoted), "a strong tag");
        assert!(etag_ok("W/\"abc\""), "a weak tag");
        assert!(etag_ok("\"\""), "empty quotes");
        let at_cap = format!("\"{}\"", "a".repeat(MAX_ETAG - 2));
        assert!(etag_ok(&at_cap));
        let over = format!("\"{}\"", "a".repeat(MAX_ETAG - 1));
        assert_eq!(over.len(), MAX_ETAG + 1);
        for bad in [
            over.as_str(),
            "abc",
            "\"abc",
            "abc\"",
            "\"a\"b\"",
            "\"a\rb\"",
            "\"a\nb\"",
            "\"\u{e9}\"",
            "W/abc",
            "w/\"abc\"",
            "\"",
            "",
        ] {
            assert!(!etag_ok(bad), "took {bad:?}");
        }
    }

    fn entry(u: &str, since: u64) -> Entry {
        Entry { u: u.into(), since }
    }

    fn sample() -> File {
        File {
            etag: Some("\"v1\"".into()),
            fetched: Some(1_000),
            checked: Some(2_000),
            tried: Some(2_000),
            fails: 0,
            list: vec![
                entry("udp://a.example.org:6969/announce", 900),
                entry("udp://b.example.org:1337/announce", 1_000),
            ],
            web: Some(vec![entry("https://w.example.org:443/announce", 900)]),
            ever: vec![
                "udp://old.example.org:6969/announce".into(),
                "udp://a.example.org:6969/announce".into(),
                "udp://b.example.org:1337/announce".into(),
            ],
            proxied: false,
        }
    }

    /// The rules are those of the UDP entries but for the scheme.
    #[test]
    fn web_entries_are_taken_apart_from_the_others() {
        for good in [
            "http://a.example.org:8080/announce",
            "https://a.example.org:443/announce",
            "https://a.example.org/announce",
        ] {
            assert_eq!(web_ok(good).as_deref(), Some("a.example.org"), "{good}");
            assert!(entry_ok(good).is_none());
        }
        for bad in [
            "udp://a.example.org:6969/announce",
            "wss://a.example.org:443/announce",
            "http://a.example.org:25/announce",
            "http://user:pw@a.example.org:80/announce",
            "http://192.168.1.1:80/announce",
            "http://93.184.216.34:80/announce",
            "http://localhost:80/announce",
            "http://nas.lan:80/announce",
            "https://a.example.org/announce?key=1",
            "https://a.example.org/abc123/announce",
            "https://a1b2c3d4e5f6g7h8.example.org/announce",
        ] {
            assert!(web_ok(bad).is_none(), "{bad}");
        }
        // between the others, and over both caps; one host may be on both lists
        let both: String = (0..25)
            .map(|i| {
                format!(
                    "http://t{i}.example.org:80/announce\nudp://t{i}.example.org:6969/announce\n"
                )
            })
            .collect();
        let udp: String = (0..25)
            .map(|i| format!("udp://t{i}.example.org:6969/announce\n"))
            .collect();
        assert_eq!(parse_list(both.as_bytes()), parse_list(udp.as_bytes()));
        let web = parse_web(both.as_bytes()).unwrap();
        assert_eq!(web.len(), MAX_WEB);
        assert_eq!(web[7], "http://t7.example.org:80/announce");
        assert_eq!(parse_web(udp.as_bytes()), Ok(vec![]));
        assert_eq!(parse_web(&[b' '; MAX_BYTES + 1]), Err("too large"));
    }

    #[test]
    fn a_trackers_file_from_before_reads_unchanged() {
        let old = File {
            web: None,
            ..sample()
        };
        let bytes = old.file_bytes();
        assert!(!String::from_utf8_lossy(&bytes).contains("web"));
        assert_eq!(File::parse_file(&bytes).unwrap(), old);
        // the whole list is fetched once more, or its http entries would not come before it changes
        assert_eq!(old.etag_to_send(), None);
        assert_eq!(sample().etag_to_send(), sample().etag);
        let body =
            b"udp://a.example.org:6969/announce\nhttp://w.example.org:80/announce\n".to_vec();
        let got = Got::Fresh {
            body,
            etag: Some("\"v2\"".into()),
        };
        let (f, _) = old.after(Ok(got), 5_000);
        let w = "http://w.example.org:80/announce";
        assert_eq!(f.web, Some(vec![entry(w, 5_000)]));
        assert!(f.ever.iter().any(|u| u == w), "known as public for good");
        assert_eq!(f.etag_to_send().as_deref(), Some("\"v2\""));
        assert_eq!(File::parse_file(&f.file_bytes()).unwrap(), f);
    }

    #[tokio::test]
    async fn the_first_direct_run_after_a_proxied_one_is_known_until_it_is_done() {
        let d = std::env::temp_dir().join(format!("mote-list-proxied-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        crate::share::save_file(&d, FILE, &sample().file_bytes()).unwrap();
        let run = || open(&d, true, 9_000).unwrap();
        assert!(!run().starts(false).await);
        let text = || std::fs::read_to_string(d.join(FILE)).unwrap();
        assert!(!text().contains("proxied"), "nothing written for it");
        assert!(!run().starts(true).await);
        assert!(!run().starts(true).await, "a second one behind it");
        let l = run();
        assert!(l.starts(false).await);
        // it ended before all was loaded again
        let l = run();
        assert!(l.starts(false).await);
        l.mark(false).await;
        assert!(!run().starts(false).await && !text().contains("proxied"));
        assert_eq!(*run().file.lock().unwrap(), sample().clamped(9_000));
        let _ = std::fs::remove_dir_all(&d);
        for bad in [json!(false), Value::Null, json!(1)] {
            let mut v: Value = serde_json::from_slice(&sample().file_bytes()).unwrap();
            v["proxied"] = bad;
            assert!(File::parse_file(&serde_json::to_vec(&v).unwrap()).is_err());
        }
    }

    #[test]
    fn a_damaged_web_list_is_refused() {
        let good: Value = serde_json::from_slice(&sample().file_bytes()).unwrap();
        let nine: Vec<Value> = (0..9)
            .map(|i| json!({ "u": format!("http://t{i}.example.org:80/announce"), "since": 1 }))
            .collect();
        for (web, ok) in [
            (json!(nine[..8]), true),
            (json!([]), true),
            (json!(nine), false),
            (Value::Null, false),
            (json!([nine[0], nine[0]]), false),
            (
                json!([{ "u": "udp://a.example.org:6969/announce", "since": 1 }]),
                false,
            ),
            (
                json!([{ "u": "http://192.168.1.1:80/announce", "since": 1 }]),
                false,
            ),
        ] {
            let mut v = good.clone();
            v["web"] = web;
            let r = File::parse_file(&serde_json::to_vec(&v).unwrap());
            assert_eq!(r.is_ok(), ok, "{}", v["web"]);
        }
    }

    /// A direct run has what it had without the `http` entries; one behind a proxy no `udp:` at all.
    #[test]
    fn only_a_proxied_run_is_given_the_web_entries() {
        use crate::trackers::{is_fallback, public_list, with_proxied, with_public};
        let now = 1_000 + ACTIVE_AFTER;
        let without = File {
            web: None,
            ..sample()
        };
        let w = "https://w.example.org:443/announce";
        with_public(sample().public(true, now), || {
            assert_eq!(public_list(), without.public(true, now).list());
            assert!(is_fallback(w), "a handle of a proxied run may hold it");
            with_proxied(|| {
                let l = public_list();
                assert!(l.iter().all(|t| web_ok(t).is_some()), "{l:?}");
                assert_eq!(l.last().map(String::as_str), Some(w));
                assert_eq!(info(&sample(), true, now)["onList"], 1);
                assert_eq!(info(&sample(), true, now)["entries"], 1);
            });
        });
        // not before its 20 hours, not with the setting off, and the built-in ones either way
        for (on, at) in [(true, 900 + ACTIVE_AFTER - 1), (false, now)] {
            with_proxied(|| {
                let p = sample().public(on, at);
                assert_eq!(p.list(), crate::trackers::PUBLIC_WEB);
            });
        }
    }

    #[test]
    fn trackers_file_round_trip() {
        for f in [sample(), File::default()] {
            assert_eq!(File::parse_file(&f.file_bytes()).unwrap(), f);
        }
    }

    /// Rule 9: what `parse_file` refuses, one row each (the caller sets the file aside).
    #[test]
    fn a_damaged_trackers_file_is_refused() {
        let good: Value = serde_json::from_slice(&sample().file_bytes()).unwrap();
        let with = |f: &dyn Fn(&mut Value)| {
            let mut v = good.clone();
            f(&mut v);
            serde_json::to_vec(&v).unwrap()
        };
        let many = |n: usize| -> Vec<Value> {
            (0..n)
                .map(
                    |i| json!({ "u": format!("udp://t{i}.example.org:6969/announce"), "since": 1 }),
                )
                .collect()
        };
        assert!(File::parse_file(&with(&|v| v["list"] = many(MAX_ENTRIES).into())).is_ok());
        let ever_at_cap: Vec<String> = (0..MAX_EVER)
            .map(|i| format!("udp://e{i}.example.org:6969/announce"))
            .collect();
        assert!(File::parse_file(&with(&|v| v["ever"] = json!(ever_at_cap))).is_ok());
        let mut ever_over = ever_at_cap.clone();
        ever_over.push("udp://one-more.example.org:1/announce".into());
        let rows: Vec<(&str, Vec<u8>)> = vec![
            ("not JSON", b"{nope".to_vec()),
            ("an array", b"[]".to_vec()),
            ("v 2", with(&|v| v["v"] = json!(2))),
            (
                "no v",
                with(&|v| {
                    v.as_object_mut().unwrap().remove("v");
                }),
            ),
            (
                "an extra key",
                with(&|v| v["url"] = json!("https://evil.example/")),
            ),
            (
                "a missing key",
                with(&|v| {
                    v.as_object_mut().unwrap().remove("tried");
                }),
            ),
            (
                "21 entries",
                with(&|v| v["list"] = many(MAX_ENTRIES + 1).into()),
            ),
            (
                "an http entry",
                with(&|v| v["list"][0]["u"] = json!("http://a.example.org:80/announce")),
            ),
            (
                "a private address",
                with(&|v| v["list"][0]["u"] = json!("udp://192.168.1.2:6969/announce")),
            ),
            (
                "a refused port",
                with(&|v| v["list"][0]["u"] = json!("udp://a.example.org:53/announce")),
            ),
            (
                "upper case",
                with(&|v| v["list"][0]["u"] = json!("udp://A.example.org:6969/announce")),
            ),
            (
                "a host twice",
                with(&|v| v["list"][1]["u"] = json!("udp://a.example.org:1337/announce")),
            ),
            (
                "an extra entry key",
                with(&|v| v["list"][0]["x"] = json!(1)),
            ),
            (
                "no since",
                with(&|v| {
                    v["list"][0].as_object_mut().unwrap().remove("since");
                }),
            ),
            (
                "a negative since",
                with(&|v| v["list"][0]["since"] = json!(-1)),
            ),
            ("501 ever", with(&|v| v["ever"] = json!(ever_over))),
            (
                "ever not a URL",
                with(&|v| v["ever"][0] = json!("not a url")),
            ),
            (
                "ever too long",
                with(&|v| v["ever"][0] = json!(format!("udp://{}.org:1/", "a".repeat(600)))),
            ),
            ("ever a number", with(&|v| v["ever"][0] = json!(5))),
            ("a bad etag", with(&|v| v["etag"] = json!("no quotes"))),
            ("an etag number", with(&|v| v["etag"] = json!(5))),
            (
                "fails over u32",
                with(&|v| v["fails"] = json!(u64::from(u32::MAX) + 1)),
            ),
            (
                "a time as text",
                with(&|v| v["fetched"] = json!("yesterday")),
            ),
        ];
        for (why, bytes) in rows {
            assert!(File::parse_file(&bytes).is_err(), "took: {why}");
        }
    }

    /// `load_file` in a temp dir: an unusable file is moved aside and the default used.
    #[test]
    fn an_unusable_file_is_set_aside() {
        let d = std::env::temp_dir().join(format!("mote-tracklist-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let l = open(&d, true, 1).unwrap();
        assert_eq!(*l.file.lock().unwrap(), File::default(), "no file yet");
        crate::share::save_file(&d, FILE, &sample().file_bytes()).unwrap();
        assert_eq!(
            *open(&d, true, 5_000).unwrap().file.lock().unwrap(),
            sample()
        );
        std::fs::write(d.join(FILE), br#"{"v":1,"list":"udp://evil"}"#).unwrap();
        assert_eq!(
            *open(&d, true, 3).unwrap().file.lock().unwrap(),
            File::default()
        );
        assert!(d.join(format!("{FILE}.unusable-3")).is_file());
        assert!(!d.join(FILE).exists());
        // one that cannot be moved aside: no list in this run, so nothing is written over it
        std::fs::create_dir_all(d.join(FILE)).unwrap();
        std::fs::create_dir_all(d.join(format!("{FILE}.unusable-4")).join("x")).unwrap();
        assert!(open(&d, true, 4).is_none());
        let _ = std::fs::remove_dir_all(&d);
    }

    /// The 20-hour rule: an entry is used once it has been on the list `ACTIVE_AFTER`.
    #[test]
    fn active_table() {
        let a = "udp://a.example.org:6969/announce";
        let f = |since: u64| File {
            list: vec![entry(a, since)],
            ..File::default()
        };
        let t = 1_000_000;
        assert!(f(t).active(t).is_empty(), "new");
        assert!(f(t - 19 * 3_600).active(t).is_empty(), "19 h");
        assert!(
            f(t - ACTIVE_AFTER + 1).active(t).is_empty(),
            "a second short"
        );
        assert_eq!(f(t - ACTIVE_AFTER).active(t), [a], "20 h");
        assert_eq!(f(t - ACTIVE_AFTER).next_active(t), None);
        assert_eq!(f(t - 3_600).next_active(t), Some(t - 3_600 + ACTIVE_AFTER));
        assert!(f(t + 10).active(t).is_empty(), "a clock set back");
        // an entry that left and came back starts again
        let first = File::default()
            .after(fresh("udp://a.example.org:6969/announce\n"), 0)
            .0;
        assert_eq!(first.list[0].since, 0);
        let left = first
            .after(fresh("udp://b.example.org:6969/announce\n"), 100)
            .0;
        let back = left
            .after(fresh("udp://a.example.org:6969/announce\n"), 200)
            .0;
        assert_eq!(back.list[0].since, 200);
        assert!(back.active(ACTIVE_AFTER + 199).is_empty());
        // one that stays keeps its time
        let stays = first
            .after(
                fresh("udp://a.example.org:6969/announce\nudp://c.example.org:6969/announce\n"),
                300,
            )
            .0;
        assert_eq!((stays.list[0].since, stays.list[1].since), (0, 300));
        assert_eq!(stays.active(ACTIVE_AFTER), [a]);
    }

    fn fresh(body: &str) -> Result<Got, String> {
        Ok(Got::Fresh {
            body: body.as_bytes().to_vec(),
            etag: Some("\"v2\"".into()),
        })
    }

    #[test]
    fn what_a_try_does_to_the_file() {
        let f = sample();
        // a new list: times, the ETag, new hosts named, `ever` grown
        let (g, o) = f.after(
            fresh("udp://b.example.org:1337/announce\nudp://c.example.org:6969/announce\n"),
            5_000,
        );
        assert_eq!(
            o,
            Outcome::Updated {
                entries: 2,
                new: vec!["c.example.org".into()]
            }
        );
        assert_eq!(
            (g.fetched, g.checked, g.tried, g.fails),
            (Some(5_000), Some(5_000), Some(5_000), 0)
        );
        assert_eq!(g.etag.as_deref(), Some("\"v2\""));
        assert_eq!(
            g.list,
            [
                entry("udp://b.example.org:1337/announce", 1_000),
                entry("udp://c.example.org:6969/announce", 5_000)
            ]
        );
        assert_eq!(g.ever.len(), 4, "a stays known as public after it left");
        assert!(g
            .ever
            .contains(&"udp://a.example.org:6969/announce".to_string()));
        // the same list again, or a 304: nothing to say
        let (h, o) = g.after(
            fresh("udp://b.example.org:1337/announce\nudp://c.example.org:6969/announce\n"),
            6_000,
        );
        assert_eq!(o, Outcome::Same);
        assert_eq!(h.list, g.list);
        let (h, o) = g.after(Ok(Got::Same), 7_000);
        assert_eq!(o, Outcome::Same);
        assert_eq!(
            (h.checked, h.fetched, h.etag.clone()),
            (Some(7_000), Some(5_000), g.etag.clone())
        );
        // a bad ETag is not stored
        let (h, _) = f.after(
            Ok(Got::Fresh {
                body: b"udp://z.example.org:6969/announce".to_vec(),
                etag: Some("no\"quotes".into()),
            }),
            8_000,
        );
        assert_eq!(h.etag, None);
        // failures keep the list and the ETag, count, and back off
        let mut cur = g.clone();
        for (n, again) in [(1, 900), (2, 3_600), (3, 14_400), (4, 86_400), (5, 86_400)] {
            let (next, o) = cur.after(Err("no answer".into()), 9_000 + n);
            assert_eq!(
                o,
                Outcome::Failed {
                    why: "no answer".into(),
                    again
                }
            );
            assert_eq!(
                (next.fails, next.tried, next.checked),
                (n as u32, Some(9_000 + n), g.checked)
            );
            assert_eq!((&next.list, &next.etag), (&g.list, &g.etag));
            cur = next;
        }
        // a list the rules refuse is a failure too
        let (h, o) = g.after(fresh("<html>"), 10_000);
        assert!(matches!(o, Outcome::Failed { .. }));
        assert_eq!(h.list, g.list);
        // then a good answer resets the count
        assert_eq!(cur.after(Ok(Got::Same), 11_000).0.fails, 0);
    }

    #[test]
    fn ever_grows_and_is_capped() {
        let mut f = File::default();
        for round in 0..30u64 {
            let body: String = (0..20)
                .map(|i| format!("udp://r{round}x{i}.example.org:6969/announce\n"))
                .collect();
            f = f.after(fresh(&body), round).0;
        }
        assert_eq!(f.ever.len(), MAX_EVER, "600 seen, 500 kept");
        assert_eq!(
            f.ever[0], "udp://r5x0.example.org:6969/announce",
            "the oldest dropped"
        );
        assert_eq!(
            f.ever[MAX_EVER - 1],
            "udp://r29x19.example.org:6969/announce"
        );
        assert!(File::parse_file(&f.file_bytes()).is_ok());
        // what it knows as public: the built-in list always, every URL kept, the list
        let p = f.public(true, 100_000);
        assert!(p.knows(crate::trackers::FALLBACK[0]));
        assert!(p.knows(crate::trackers::FALLBACK_SKIPPED[0]));
        assert!(p.knows("udp://r29x0.example.org:6969/announce"));
        assert!(p.knows("udp://r5x0.example.org:6969/announce"));
        assert!(!p.knows("udp://r4x19.example.org:6969/announce"), "dropped");
        assert!(!p.knows("udp://mine.example.org:6969/announce"));
    }

    /// The public list a file gives: built-in first, then the entries in use, at most 32; off: the
    /// built-in list alone, every URL still known as public.
    #[test]
    fn the_public_list_of_a_file() {
        let built: Vec<String> = Public::built_in().list().to_vec();
        let t = ACTIVE_AFTER * 2;
        let body: String = (0..20)
            .map(|i| format!("udp://f{i}.example.org:6969/announce\n"))
            .collect();
        let f = File::default().after(fresh(&body), 0).0;
        let p = f.public(true, t);
        assert_eq!(p.list()[..built.len()], built[..], "built-in first");
        assert_eq!(p.list()[built.len()], "udp://f0.example.org:6969/announce");
        assert_eq!(p.list().len(), crate::netguard::MAX_TRACKERS, "at most 32");
        // the setting off: the built-in list alone, the fetched ones still known as public
        let off = f.public(false, t);
        assert_eq!(off.list(), &built[..]);
        assert!(off.knows("udp://f0.example.org:6969/announce"));
        // not yet 20 h: none in use
        assert_eq!(f.public(true, ACTIVE_AFTER - 1).list(), &built[..]);
        // an entry the built-in list already holds is not given twice
        let dup = format!(
            "{}\nudp://g.example.org:6969/announce\n",
            crate::trackers::FALLBACK[1]
        );
        let p = File::default().after(fresh(&dup), 0).0.public(true, t);
        assert_eq!(p.list().len(), built.len() + 1);
        // /bridge: numbers only; `onList` is on the public list, not "in use by torrents"
        let n = crate::netguard::MAX_TRACKERS - built.len();
        assert_eq!(
            info(&f, true, t),
            json!({ "on": true, "entries": 20, "onList": n, "perTorrent": 8, "age": t })
        );
        assert_eq!(
            info(&f, false, t),
            json!({ "on": false, "entries": 20, "onList": 0, "perTorrent": 8, "age": t })
        );
        assert_eq!(
            info(&f, true, ACTIVE_AFTER - 1)["onList"],
            json!(0),
            "listed, not yet 20 h"
        );
        assert_eq!(
            info(&File::default(), true, t),
            json!({ "on": true, "entries": 0, "onList": 0, "perTorrent": 8, "age": null })
        );
        // the age counts from the last good answer, a 304 included, not from the last change
        let same = f.after(Ok(Got::Same), t - 60).0;
        assert_eq!(info(&same, true, t)["age"], json!(60));
        let failed = same.after(Err("no answer".into()), t - 5).0;
        assert_eq!(
            info(&failed, true, t)["age"],
            json!(60),
            "a failure is no answer"
        );
    }

    #[test]
    fn new_names_are_those_the_last_list_lacked() {
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        let (a, b, c) = (
            "udp://a.example.org:1337",
            "udp://b.example.org:1337",
            "udp://c.example.org:1337",
        );
        assert_eq!(new_names(&s(&[a]), &s(&[a, b, c])), s(&[b, c]));
        assert_eq!(
            new_names(&s(&[a, b]), &s(&[a])),
            s(&[]),
            "one gone: nothing to ask"
        );
        assert_eq!(new_names(&s(&[]), &s(&[c, a])), s(&[c, a]), "in order");
        assert_eq!(new_names(&s(&[a, b]), &s(&[b, a])), s(&[]));
    }

    /// A file written while the clock was ahead: its entries' `since` is taken as now, when read and
    /// when merged, so they come into use 20 h later instead of when the clock catches up.
    #[test]
    fn a_since_ahead_of_the_clock_is_now() {
        let a = "udp://a.example.org:6969/announce";
        let now = 1_000_000;
        let ahead = File {
            list: vec![entry(a, now + 10 * DAY)],
            ..File::default()
        };
        let f = ahead.clone().clamped(now);
        assert_eq!(f.list[0].since, now);
        assert_eq!(f.active(now + ACTIVE_AFTER), [a]);
        assert_eq!(
            f.clone().clamped(now + 5).list[0].since,
            now,
            "an earlier one stays"
        );
        let merged = ahead
            .after(fresh("udp://a.example.org:6969/announce\n"), now)
            .0;
        assert_eq!(merged.list[0].since, now);
        // `open` clamps what it reads
        let d = std::env::temp_dir().join(format!("mote-tracklist-ahead-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        crate::share::save_file(&d, FILE, &ahead.file_bytes()).unwrap();
        assert_eq!(
            open(&d, true, now).unwrap().file.lock().unwrap().list[0].since,
            now
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn next_fetch_table() {
        let s = |n: u64| Next::In(Duration::from_secs(n));
        let now = 10_000_000;
        // off: never
        assert_eq!(next_fetch(false, now, None, None, 0, 0, 0), Next::Never);
        assert_eq!(
            next_fetch(false, now, Some(0), Some(0), 3, 9_999, 7),
            Next::Never
        );
        // never fetched: after the start delay, plus up to a minute of jitter
        assert_eq!(next_fetch(true, now, None, None, 0, 0, 0), s(60));
        assert_eq!(next_fetch(true, now, None, None, 0, 0, 3_599), s(60 + 59));
        assert_eq!(next_fetch(true, now, None, None, 0, 30, 0), s(30));
        assert_eq!(next_fetch(true, now, None, None, 0, 600, 0), s(0));
        // fetched an hour ago: a day after it, plus the run's jitter; a restart adds no fetch
        assert_eq!(
            next_fetch(true, now, Some(now - 3_600), Some(now - 3_600), 0, 0, 0),
            s(DAY - 3_600)
        );
        assert_eq!(
            next_fetch(true, now, Some(now - 3_600), None, 0, 5_000, 1_000),
            s(DAY - 3_600 + 1_000)
        );
        // 25 h ago: due once the start delay is over
        assert_eq!(
            next_fetch(true, now, Some(now - 25 * 3_600), None, 0, 0, 3_599),
            s(119)
        );
        assert_eq!(
            next_fetch(true, now, Some(now - 25 * 3_600), None, 0, 999, 3_599),
            s(0)
        );
        // failures back off from the last try
        for (fails, gap) in [
            (1, 900),
            (2, 3_600),
            (3, 14_400),
            (4, 86_400),
            (5, 86_400),
            (u32::MAX, 86_400),
        ] {
            assert_eq!(
                next_fetch(
                    true,
                    now,
                    Some(now - 90_000),
                    Some(now - 100),
                    fails,
                    999,
                    0
                ),
                s(gap - 100),
                "{fails}"
            );
        }
        // a failure with no try recorded counts from the last answer
        assert_eq!(
            next_fetch(true, now, Some(now - 100), None, 1, 999, 0),
            s(800)
        );
        // a clock set back before the last answer: due after the start delay
        assert_eq!(
            next_fetch(true, now, Some(now + 50_000), None, 0, 0, 0),
            s(60)
        );
        assert_eq!(
            next_fetch(true, now, Some(now + 50_000), None, 0, 999, 0),
            s(0)
        );
        assert_eq!(next_fetch(true, now, None, Some(now + 9), 2, 999, 0), s(0));
        // jitter is bounded by an hour on the day and a minute at start
        assert_eq!(
            next_fetch(true, now, Some(now), None, 0, 999, 7_205),
            s(DAY + 5)
        );
        assert_eq!(
            next_fetch(true, u64::MAX, Some(u64::MAX), None, 0, 999, 0),
            s(0)
        );
    }

    // ---- The fetch, in process against 127.0.0.1 (`Scope::TestLoopback`, cfg(test) only). ----

    use crate::fetch::testserver::{resp, server};
    use crate::netguard::Scope;

    fn routes(head: &str, port: u16) -> Vec<u8> {
        let path = head.split(' ').nth(1).unwrap_or("");
        let asked = head
            .to_ascii_lowercase()
            .contains("if-none-match: \"t1\"\r\n");
        match path {
            "/list" if asked => resp("304 Not Modified", "", b""),
            "/list" => resp(
                "200 OK",
                "ETag: \"t1\"\r\nContent-Type: text/plain\r\n",
                b"udp://a.example.org:6969/announce\n\nudp://b.example.org:1337/announce\n",
            ),
            "/bare" => resp("200 OK", "", b"udp://a.example.org:6969/announce\n"),
            "/huge" => resp("200 OK", "", &vec![b' '; MAX_BYTES + 1]),
            "/to-list" => resp(
                "302 Found",
                &format!("Location: http://localhost:{port}/list\r\n"),
                b"",
            ),
            "/to-elsewhere" => resp(
                "302 Found",
                &format!("Location: http://elsewhere.localhost:{port}/list\r\n"),
                b"",
            ),
            "/to-ip" => resp(
                "302 Found",
                &format!("Location: http://127.0.0.1:{port}/list\r\n"),
                b"",
            ),
            "/slow" => resp("200 OK", "", b"udp://a.example.org:6969/announce\n"),
            _ => resp("404 Not Found", "", b""),
        }
    }

    // `localhost` may be tried over IPv6 first, which Windows takes a while to refuse: a stall
    // limit of seconds, as in fetch.rs, except where a stall is the point
    async fn get_within(p: u16, path: &str, etag: Option<&str>, stall: u64) -> Result<Got, String> {
        fetch(
            &format!("http://localhost:{p}{path}"),
            &["localhost"],
            Scope::TestLoopback,
            &crate::egress::Gate::direct(&Default::default()),
            etag,
            Duration::from_millis(stall),
        )
        .await
    }

    async fn get(p: u16, path: &str, etag: Option<&str>) -> Result<Got, String> {
        get_within(p, path, etag, 5_000).await
    }

    #[tokio::test]
    async fn the_fetch_asks_with_its_etag_and_follows_only_its_host() {
        let p = server(routes).await;
        let got = get(p, "/list", None).await.unwrap();
        let Got::Fresh { body, etag } = &got else {
            panic!("{got:?}")
        };
        assert_eq!(etag.as_deref(), Some("\"t1\""));
        assert_eq!(parse_list(body).unwrap().len(), 2);
        assert_eq!(get(p, "/list", Some("\"t1\"")).await.unwrap(), Got::Same);
        assert!(matches!(
            get(p, "/bare", Some("\"t1\"")).await.unwrap(),
            Got::Fresh { etag: None, .. }
        ));
        assert!(matches!(
            get(p, "/to-list", None).await.unwrap(),
            Got::Fresh { .. }
        ));
        // a hop off the host, or to an address, is refused before it is requested
        assert!(get(p, "/to-elsewhere", None)
            .await
            .unwrap_err()
            .contains("outside"));
        assert!(get(p, "/to-ip", None).await.is_err());
        // over the cap, a stall, anything but 200 or 304
        assert!(get(p, "/huge", None).await.unwrap_err().contains("larger"));
        assert!(get_within(p, "/slow", None, 100).await.is_err());
        assert!(get(p, "/gone", None).await.unwrap_err().contains("404"));
        // the first address must be the host too
        let e = fetch(
            &format!("http://localhost:{p}/list"),
            HOSTS,
            Scope::TestLoopback,
            &crate::egress::Gate::direct(&Default::default()),
            None,
            Duration::from_secs(5),
        )
        .await
        .unwrap_err();
        assert!(e.contains("outside"), "{e}");
        // and a public build takes https only
        let e = fetch(
            &format!("http://localhost:{p}/list"),
            &["localhost"],
            Scope::Public,
            &crate::egress::Gate::direct(&Default::default()),
            None,
            Duration::from_secs(5),
        )
        .await
        .unwrap_err();
        assert!(e.contains("https"), "{e}");
    }

    /// The one fixed address: https, on the one host, a path of its own; nothing else is named.
    #[cfg(feature = "self-update")] // for the release hosts
    #[test]
    fn the_address_is_fixed_on_the_one_host() {
        let u = reqwest::Url::parse(URL).unwrap();
        assert_eq!(u.scheme(), "https");
        assert_eq!(HOSTS, ["raw.githubusercontent.com"]);
        assert_eq!(u.host_str(), Some(HOSTS[0]));
        assert!(u.query().is_none() && u.fragment().is_none() && u.port().is_none());
        assert!(crate::netguard::host_matches(&u, &[HOSTS[0].to_string()]));
        assert!(
            !crate::update::HOSTS.contains(&HOSTS[0]),
            "not the release hosts"
        );
    }

    /// A short list a file of today's shape gives, through every step.
    #[test]
    fn todays_shape_end_to_end() {
        let f = File::default().after(fresh(&today()), 0).0;
        assert_eq!(f.list.len(), 20);
        let p = f.public(true, ACTIVE_AFTER);
        assert_eq!(p.list().len(), crate::netguard::MAX_TRACKERS);
        assert!(ok("udp://tracker0.example.org:6969/announce"));
    }
}
