//! Tracker URLs on their way to librqbit: only trackers whose every address was checked public
//! (and not this machine) are handed over. Every tracker is stored as given: a check decides only
//! what librqbit gets in this run, so one refused (its form, a private address) or skipped (no
//! network yet, a slow answer) is asked again later and never lost. The decisions are `netguard::tracker_target`,
//! `tracker_addrs_ok` and `decide_trackers` (pure, tested); this file resolves names, with a hard
//! deadline, and remembers what this run learned (`Seen`).
//!
//! Not binding against DNS rebinding: librqbit 9.1 resolves tracker names again itself on every
//! announce (its own reqwest client for http/https, `tokio::net::lookup_host` for udp) and offers
//! no resolver, connector or address hook, so a name that is public when checked and private
//! later still reaches the private address. See API.md.

use crate::egress::{Gate, Purpose};
pub use crate::netguard::TrackerDecision;
use crate::netguard::{
    decide_trackers, decide_trackers_by_form, local_or_on_link, tracker_is_udp, tracker_target,
    TrackerTarget,
};
use std::{
    collections::{HashMap, HashSet},
    net::SocketAddr,
    sync::Arc,
    time::{Duration, Instant},
};

/// The whole resolution step never takes longer than this; names not answered by then count as
/// not resolved (kept, and skipped until they are asked again).
pub const DEADLINE: Duration = Duration::from_secs(3);
/// Names resolved at once, and in all per call.
const CONCURRENT: usize = 32;
const MAX_NAMES: usize = 512;

pub(crate) fn is_self(a: &SocketAddr) -> bool {
    local_or_on_link(a.ip(), crate::tickets::local_ip_toward(*a))
}

/// The names one resolution pass over `lists` looks up: the distinct ones, in order, at most
/// `MAX_TRACKERS * 2` from each list and `MAX_NAMES` in all. A name past that is not looked up
/// (`record_all` then records nothing for it).
fn names_looked_up<'a>(lists: impl IntoIterator<Item = &'a [String]>) -> Vec<TrackerTarget> {
    let mut names: Vec<TrackerTarget> = Vec::new();
    let mut seen = HashSet::new();
    for list in lists {
        for t in list.iter().take(crate::netguard::MAX_TRACKERS * 2) {
            if let Ok(n @ TrackerTarget::Name(..)) = tracker_target(t) {
                if names.len() < MAX_NAMES && seen.insert(n.clone()) {
                    names.push(n);
                }
            }
        }
    }
    names
}

/// Resolve the distinct names among `lists` (`names_looked_up`), concurrently, within `DEADLINE`.
async fn resolve_all<'a>(
    gate: &Gate,
    lists: impl IntoIterator<Item = &'a [String]>,
) -> HashMap<TrackerTarget, Vec<SocketAddr>> {
    resolve_in(gate, crate::egress::places(), lists).await
}

/// `resolve_all` with these places, shared with every other pass. A name still without one at the
/// deadline did not resolve, like one still without an answer, and every one while the gate is closed.
async fn resolve_in<'a>(
    gate: &Gate,
    places: Arc<tokio::sync::Semaphore>,
    lists: impl IntoIterator<Item = &'a [String]>,
) -> HashMap<TrackerTarget, Vec<SocketAddr>> {
    let names = names_looked_up(lists);
    let slots = Arc::new(tokio::sync::Semaphore::new(CONCURRENT));
    let mut set = tokio::task::JoinSet::new();
    for n in names {
        let (slots, places, gate) = (slots.clone(), places.clone(), gate.clone());
        set.spawn(async move {
            let _p = slots.acquire_owned().await.ok()?;
            let TrackerTarget::Name(h, port) = &n else {
                return None;
            };
            let place = places.acquire_owned().await.ok()?;
            let addrs = gate.lookup(place, h, *port, Purpose::Torrent).await.ok()?;
            Some((n, addrs))
        });
    }
    let mut out = HashMap::new();
    let collect = async {
        while let Some(r) = set.join_next().await {
            if let Ok(Some((n, a))) = r {
                out.insert(n, a);
            }
        }
    };
    let _ = tokio::time::timeout(DEADLINE, collect).await;
    // The rest is abandoned: a name still waiting is not looked up any more, and a lookup that
    // runs keeps its place until the OS answers.
    out
}

/// One torrent's trackers: which to store and which librqbit may use now.
pub async fn filter(gate: &Gate, list: &[String]) -> TrackerDecision {
    if proxied() {
        return decide_trackers_by_form(list, &is_self);
    }
    let resolved = resolve_all(gate, [list]).await;
    decide_trackers(list, &resolved, &is_self)
}

/// Several torrents at once (start-up): one resolution pass over the distinct names, and whether
/// the network answered. `false` when there were names and not one of them answered: the network
/// is not up (a login start before Wi-Fi or a VPN is), and such a pass must change nothing stored.
pub async fn filter_many(gate: &Gate, lists: &[Vec<String>]) -> (Vec<TrackerDecision>, bool) {
    if proxied() {
        let by_form = |l: &Vec<String>| decide_trackers_by_form(l, &is_self);
        return (lists.iter().map(by_form).collect(), true);
    }
    let resolved = resolve_all(gate, lists.iter().map(Vec::as_slice)).await;
    decide_pass(lists, &resolved, &is_self)
}

fn decide_pass(
    lists: &[Vec<String>],
    resolved: &HashMap<TrackerTarget, Vec<SocketAddr>>,
    is_self: &dyn Fn(&SocketAddr) -> bool,
) -> (Vec<TrackerDecision>, bool) {
    let names = lists
        .iter()
        .flatten()
        .any(|t| matches!(tracker_target(t), Ok(TrackerTarget::Name(..))));
    let answered = !names || resolved.values().any(|a| !a.is_empty());
    let d = lists
        .iter()
        .map(|l| decide_trackers(l, resolved, is_self))
        .collect();
    (d, answered)
}

/// The first part of the public list (`public_list`): the UDP entries of the page's
/// `KNOWN_TRACKERS` (`js/codec.js`), in its order, less `FALLBACK_SKIPPED`: a test reads that file.
/// Never stored with a torrent, never in a magnet, `/state` or a shared list, and checked like any
/// other tracker before librqbit gets one.
pub const FALLBACK: [&str; 7] = [
    "udp://tracker.opentrackr.org:1337/announce",
    "udp://open.tracker.cl:1337/announce",
    "udp://open.demonii.com:1337/announce",
    "udp://exodus.desync.com:6969/announce",
    "udp://tracker.torrent.eu.org:451/announce",
    "udp://explodie.org:6969/announce",
    "udp://open.stealth.si:80/announce",
];

/// UDP entries of `KNOWN_TRACKERS` left out of `FALLBACK` (0.7.4): their names no longer resolve,
/// so each only cost a lookup that ran to the deadline. `KNOWN_TRACKERS` keeps them (it is
/// append-only: share links carry its indexes). Still recognised as fallback trackers in a handle
/// an earlier run gave them to (`is_fallback`).
pub const FALLBACK_SKIPPED: [&str; 4] = [
    "udp://tracker.openbittorrent.com:6969/announce",
    "udp://tracker.tiny-vps.com:6969/announce",
    "udp://tracker.moeking.me:6969/announce",
    "udp://opentracker.i2p.rocks:6969/announce",
];

/// The rest of the public list (0.8.0), after `FALLBACK`. Not tied to the page (`KNOWN_TRACKERS`
/// is the share-link format). Entries seen in public tracker lists on 2026-12-24; whether one
/// answers is not known here: the bridge checks each like any tracker (its name and addresses),
/// and a tracker that never answers costs librqbit an announce retried in the background. UDP
/// only: librqbit's HTTP tracker client follows redirects without a check (API.md, "Limit, in
/// plain words"), and the bridge adds no such tracker by its own choice.
pub const PUBLIC_MORE: [&str; 6] = [
    "udp://tracker.qu.ax:6969/announce",
    "udp://tracker-udp.gbitt.info:80/announce",
    "udp://tracker.dler.org:6969/announce",
    "udp://tracker.bittor.pw:1337/announce",
    "udp://tracker.theoks.net:6969/announce",
    "udp://tracker.tryhackx.org:6969/announce",
];

/// The public list of a run behind a proxy, which has no UDP: the `http` addresses that five of the trackers above also
/// have (in the maintained list's own files on 2026-12-28; whether each answers is not known here).
pub const PUBLIC_WEB: [&str; 5] = [
    "http://tracker.opentrackr.org:1337/announce",
    "http://open.tracker.cl:1337/announce",
    "http://tracker.qu.ax:6969/announce",
    "http://tracker.dler.org:6969/announce",
    "http://tracker.bittor.pw:1337/announce",
];

// The public list is checked as one list (`recheck_trackers`, `learn_for_loads`): never past the
// cap of one decision, which would drop the rest.
const _: () = assert!(FALLBACK.len() + PUBLIC_MORE.len() <= crate::netguard::MAX_TRACKERS);

/// Public-list trackers a load gives one torrent beside its own (`with_fallback`): the first
/// usable ones, in the list's order.
pub const PUBLIC_PER_TORRENT: usize = 12;
/// Of those, at most this many from the fetched list (`tracklist.rs`, 0.8.0): the rest of a
/// torrent's public places stay with the built-in list while enough of it is usable.
pub const FETCHED_PER_TORRENT: usize = 8;
const _: () = assert!(FETCHED_PER_TORRENT < PUBLIC_PER_TORRENT);

/// Every URL ever on the built-in public list (`FALLBACK`, `FALLBACK_SKIPPED`, `PUBLIC_MORE`, `PUBLIC_WEB`) as
/// parsed URLs, made once.
static BUILT_IN: std::sync::LazyLock<HashSet<String>> = std::sync::LazyLock::new(|| {
    FALLBACK
        .iter()
        .chain(&FALLBACK_SKIPPED)
        .chain(&PUBLIC_MORE)
        .chain(&PUBLIC_WEB)
        .map(|f| norm(f))
        .collect()
});

/// Is this one of the built-in public trackers (compared as parsed URLs)? Every other public-list
/// tracker came from the fetched list.
fn built_in(t: &str) -> bool {
    BUILT_IN.contains(&norm(t))
}

/// The public list in effect, and every URL known as public (0.8.0): the built-in list, then the
/// fetched list's entries in use (`tracklist.rs`), and every URL the fetched list ever held, as
/// parsed URLs. Process-wide (`current`), set only by `tracklist.rs` (`set_public`, a scan).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Public {
    list: Vec<String>,
    /// In place of `list` while this run is behind a proxy (`proxied`).
    web: Vec<String>,
    ever: HashSet<String>,
}

impl Public {
    /// The built-in list alone (no fetched list, or the setting off).
    pub fn built_in() -> Public {
        Public::with_fetched(&[], &[])
    }

    /// The built-in list, then the `fetched` entries in use that it does not hold already, at most
    /// `MAX_TRACKERS` in all (the public list is checked as one list, the cap of one decision);
    /// known as public: the built-in ones, `ever` (every URL the fetched list held) and the list.
    pub fn with_fetched(fetched: &[String], ever: &[String]) -> Public {
        let mut list: Vec<String> = FALLBACK
            .iter()
            .chain(&PUBLIC_MORE)
            .map(|s| s.to_string())
            .collect();
        let mut has: HashSet<String> = list.iter().map(|t| norm(t)).collect();
        for t in fetched {
            if list.len() >= crate::netguard::MAX_TRACKERS {
                break;
            }
            if has.insert(norm(t)) {
                list.push(t.clone());
            }
        }
        let mut known = BUILT_IN.clone();
        known.extend(ever.iter().chain(&list).map(|t| norm(t)));
        let web = PUBLIC_WEB.iter().map(|s| s.to_string()).collect();
        Public {
            list,
            web,
            ever: known,
        }
    }

    /// With the fetched list's `http` entries in use, after the built-in ones.
    pub fn with_web(mut self, fetched: &[String]) -> Public {
        for t in fetched {
            if !self.web.iter().any(|w| norm(w) == norm(t)) {
                self.ever.insert(norm(t));
                self.web.push(t.clone());
            }
        }
        self
    }

    /// The one that this run may use.
    pub fn list(&self) -> &[String] {
        match proxied() {
            true => &self.web,
            false => &self.list,
        }
    }

    /// Is `t` a public-list tracker, of this list or an earlier one (compared as parsed URLs)?
    pub fn knows(&self, t: &str) -> bool {
        self.ever.contains(&norm(t))
    }
}

/// Is this run behind a proxy? Then its trackers go through it, over TCP only. Set at every start of the bridge, before
/// the first load, and not again: a change of the proxy starts it anew.
static PROXIED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn set_proxied(on: bool) {
    PROXIED.store(on, std::sync::atomic::Ordering::Relaxed);
}

pub fn proxied() -> bool {
    #[cfg(test)]
    if TEST_PROXIED.with(|c| c.get()) {
        return true;
    }
    PROXIED.load(std::sync::atomic::Ordering::Relaxed)
}

/// Run `f` as behind a proxy, on this thread (tests only).
#[cfg(test)]
pub fn with_proxied<R>(f: impl FnOnce() -> R) -> R {
    struct Reset(bool);
    impl Drop for Reset {
        fn drop(&mut self) {
            TEST_PROXIED.with(|c| c.set(self.0));
        }
    }
    let _r = Reset(TEST_PROXIED.with(|c| c.replace(true)));
    f()
}

static CURRENT: std::sync::LazyLock<std::sync::RwLock<Arc<Public>>> =
    std::sync::LazyLock::new(|| std::sync::RwLock::new(Arc::new(Public::built_in())));

#[cfg(test)]
thread_local! {
    /// A test's own public list (`with_public`), for this thread only: tests never call
    /// `set_public`, which would change the list under every other test.
    static TEST_PUBLIC: std::cell::RefCell<Option<Arc<Public>>> = const { std::cell::RefCell::new(None) };
    static TEST_PROXIED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// The public list in effect. Never held across an await, nor while `Seen` is locked.
fn current() -> Arc<Public> {
    #[cfg(test)]
    if let Some(p) = TEST_PUBLIC.with(|c| c.borrow().clone()) {
        return p;
    }
    CURRENT.read().unwrap_or_else(|e| e.into_inner()).clone()
}

/// The public list from now on. Called only by `tracklist.rs` (a scan says so): the file holding
/// every URL in `p` is saved first, so no URL is given to librqbit before it is known as public.
pub fn set_public(p: Public) {
    *CURRENT.write().unwrap_or_else(|e| e.into_inner()) = Arc::new(p);
}

/// Run `f` with `p` as this thread's public list (tests only).
#[cfg(test)]
pub fn with_public<R>(p: Public, f: impl FnOnce() -> R) -> R {
    struct Reset(Option<Arc<Public>>);
    impl Drop for Reset {
        fn drop(&mut self) {
            TEST_PUBLIC.with(|c| *c.borrow_mut() = self.0.take());
        }
    }
    let _r = Reset(TEST_PUBLIC.with(|c| c.borrow_mut().replace(Arc::new(p))));
    f()
}

/// The public trackers a load may give a torrent that is not private, beside its own: the one
/// place that says which (`FALLBACK`, then `PUBLIC_MORE`, then the fetched list's entries in use).
/// Every plan, view and check of the public list asks this, and is handed what it answers.
/// Behind a proxy: the `http` ones in their place.
pub fn public_list() -> Vec<String> {
    current().list().to_vec()
}

/// Is this one of the public-list trackers, of this run or an earlier one (compared as parsed
/// URLs): built in, or ever on the fetched list (`Public::knows`)? What a handle holds of these is
/// never stored as a torrent's own (`own_trackers`), so it never reaches a magnet or a shared list.
pub fn is_fallback(t: &str) -> bool {
    current().knows(t)
}

/// Was this handle loaded by a run behind a proxy? Such a load gives all of `PUBLIC_WEB`: they are usable by their form,
/// come first in that run's list, and fit into `PUBLIC_PER_TORRENT`. A torrent's own trackers are hardly these five.
pub fn from_a_proxied_run(handle: &[String]) -> bool {
    let has: HashSet<String> = handle.iter().map(|t| norm(t)).collect();
    PUBLIC_WEB.iter().all(|t| has.contains(&norm(t)))
}

const _: () = assert!(PUBLIC_WEB.len() <= PUBLIC_PER_TORRENT);

/// A tracker URL in the form librqbit reports it (a parsed URL), or as given if it does not parse.
fn norm(s: &str) -> String {
    reqwest::Url::parse(s)
        .map(|u| u.to_string())
        .unwrap_or_else(|_| s.to_string())
}

/// Does a loaded handle announce to the fallback (`/state`'s `fallback`)? Yes when it has
/// trackers and every one is a fallback tracker, of this run or an earlier one (librqbit's
/// `.session` keeps what a handle was given), that the torrent does not store as its own.
pub fn fallback_in_use(handle: &[String], stored: &[String]) -> bool {
    // Nearly every handle holds a tracker of its own: answered at the first, nothing stored parsed.
    if handle.is_empty() || !handle.iter().all(|t| is_fallback(t)) {
        return false;
    }
    let own: HashSet<String> = stored.iter().map(|t| norm(t)).collect();
    handle.iter().all(|t| !own.contains(&norm(t)))
}

/// Does a loaded handle announce to any public-list tracker that is not its own (`/state`'s
/// `publicTrackers`, 0.8.0)? The `any` twin of `fallback_in_use`.
pub fn public_in_use(handle: &[String], stored: &[String]) -> bool {
    if !handle.iter().any(|t| is_fallback(t)) {
        return false;
    }
    let own: HashSet<String> = stored.iter().map(|t| norm(t)).collect();
    handle
        .iter()
        .any(|t| is_fallback(t) && !own.contains(&norm(t)))
}

/// Why a loaded handle should be loaded again with this run's trackers. librqbit 9.1 cannot change a
/// loaded torrent's trackers, and loading again means deleting the handle, which deletes its piece
/// bitfield (`.bitv`): the bridge puts it back (`store::Removed::load`), and a sample is checked. Still only for a real reason.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reload {
    /// Nothing to gain: what it has is what this run would give, or differs only by trackers that
    /// were silent or not checked in this run (a slow lookup at start-up is not a reason).
    Keep,
    /// It lacks a tracker this run found usable: one of its own, or public ones when nothing it
    /// holds may still work or it ran in this run and holds none of them (`Held::public_due`).
    Gain,
    /// It has a tracker this run refused (a private or own address, or a form not allowed): it
    /// must not announce there.
    Refused,
}

/// `handle`: the trackers the handle was loaded with, of a torrent that is not private and stores
/// `stored`, in a run where it did not run yet: `view(..).held.need()`, as the bridge asks.
#[cfg(test)]
pub fn reload_need(seen: &Seen, handle: &[String], stored: &[String]) -> Reload {
    let now = Instant::now();
    let v = view(
        seen,
        stored,
        false,
        &public_list(),
        Some(handle),
        false,
        now,
    );
    v.held.map_or(Reload::Keep, Held::need)
}

/// How a loaded handle's trackers compare with what this run knows (no lookup).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Held {
    /// It holds a tracker this run refused (and did not find usable under another spelling).
    pub refused: bool,
    /// It lacks a usable tracker of its own that a load would give.
    pub lacks_own: bool,
    /// It lacks a usable public-list tracker that a load would give.
    pub lacks_public: bool,
    /// It holds something that may still work: one of its own not refused (silent, unchecked; a
    /// stored one spelt like a public-list URL counts as its own), or anything usable.
    pub may_work: bool,
    /// It ran in this run (`Runtime::ran`, memory only: never at start-up), a load would give it
    /// public-list trackers, and it holds none of the list's (any that is not its own): it gains
    /// them once, when idle (0.8.0).
    pub public_due: bool,
}

impl Held {
    /// Is it loaded again, and why?
    pub fn need(self) -> Reload {
        if self.refused {
            Reload::Refused
        } else if self.lacks_own {
            Reload::Gain
        } else if self.lacks_public && (!self.may_work || self.public_due) {
            // Lacking only public-list trackers while something it holds may work: kept (a sample
            // check is not worth it), unless it ran in this run and holds none of them: then once,
            // when idle. This is what makes the first 0.8.0 start reload nothing new.
            Reload::Gain
        } else {
            Reload::Keep
        }
    }
}

/// What this run knows of tracker URLs, as parsed URLs (librqbit's spelling): usable, and refused
/// but not usable under another spelling. Made once per comparison, or once per upkeep pass.
pub struct Known {
    usable: HashSet<String>,
    refused: HashSet<String>,
}

/// `handle` against what a load gives now (`load`: its first `own` are the torrent's own, the rest
/// public-list ones) for a torrent that stores `stored`; `ran`: it ran in this run. Lacking own and
/// lacking public are told apart part by part: after the union (0.8.0) every handle loaded before
/// lacks public ones, and that alone is no reason.
fn held(k: &Known, handle: &[String], stored: &[String], load: &Load, ran: bool) -> Held {
    let has: HashSet<String> = handle.iter().map(|t| norm(t)).collect();
    let own: HashSet<String> = stored.iter().map(|t| norm(t)).collect();
    let (mine, public) = load.given.split_at(load.own.min(load.given.len()));
    let lacks = |l: &[String]| l.iter().any(|t| !has.contains(&norm(t)));
    // what an earlier run was given by the other rule: UDP goes through no proxy, and an `http` tracker of a stranger's
    // list could send a direct run anywhere (`tracklist::web_ok`)
    let other_run = |t: &String| match proxied() {
        true => tracker_is_udp(t),
        false => !tracker_is_udp(t) && is_fallback(t) && !own.contains(t),
    };
    Held {
        refused: has.iter().any(|t| k.refused.contains(t) || other_run(t)),
        lacks_own: lacks(mine),
        lacks_public: lacks(public),
        may_work: handle.iter().any(|t| {
            let n = norm(t);
            ((!is_fallback(t) || own.contains(&n)) && !k.refused.contains(&n))
                || k.usable.contains(&n)
        }),
        // none of the list at all, not only of today's 12: which 12 a load gives moves as more of
        // the list proves usable, and a handle that gained some is never due again
        public_due: ran
            && !public.is_empty()
            && !handle
                .iter()
                .any(|t| is_fallback(t) && !own.contains(&norm(t))),
    }
}

/// A torrent's tracker situation: what a load gives and leaves to ask (`Seen::plan`), and, when it
/// is loaded, how its handle compares.
#[derive(Debug, PartialEq, Eq)]
pub struct View {
    pub load: Load,
    pub held: Option<Held>,
}

/// `view_with`, the parsed sets made for this one torrent.
pub fn view(
    seen: &Seen,
    stored: &[String],
    private: bool,
    public: &[String],
    handle: Option<&[String]>,
    ran: bool,
    now: Instant,
) -> View {
    let known = handle.map(|_| seen.known());
    view_with(
        seen,
        known.as_ref(),
        stored,
        private,
        public,
        handle,
        ran,
        now,
    )
}

/// A torrent with these stored trackers, private or not, the public list `public` (from
/// `public_list`), loaded with `handle` or not; `ran`: its handle ran in this run
/// (`Runtime::ran`). `known`: `seen.known()`, made once for many (needed only with a handle).
#[allow(clippy::too_many_arguments)]
pub fn view_with(
    seen: &Seen,
    known: Option<&Known>,
    stored: &[String],
    private: bool,
    public: &[String],
    handle: Option<&[String]>,
    ran: bool,
    now: Instant,
) -> View {
    let load = seen.plan(stored, private, public, now);
    let held = handle.map(|h| {
        let own;
        let k = match known {
            Some(k) => k,
            None => {
                own = seen.known();
                &own
            }
        };
        held(k, h, stored, &load, ran)
    });
    View { load, held }
}

/// Where a tracker reload is decided.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum At {
    /// At start-up (`reconcile`): handles librqbit restored.
    Start,
    /// Just before a paused handle starts (`apply`, a stream: `reload_refused`).
    BeforeStart,
    /// An upkeep pass (`refresh_trackers`), and a pause waking one.
    Upkeep,
    /// The upkeep passes after the gate opened: what was loaded or restored meanwhile got no tracker checked.
    Opened,
}

/// What `action` says to do with a loaded handle.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Act {
    Leave,
    /// Take it out and load it again (`take_out`, `Resume::Keep`).
    Reload,
    /// Not now: a later upkeep pass, once it is paused and unread.
    Later,
}

/// The tracker reload policy: what is done with a handle that `need`s it, in state `run`, with or
/// without a reader other than the asking one, at `at`.
/// - At start-up only a running one with a refused tracker (one still checking its data after a
///   hard kill counts as running): a paused one announces nothing, and readers are none yet.
/// - Before a start, one with the paused flag set (paused, or checking and not to run after) that
///   holds a refused tracker and that nobody else reads (an open stream holds the old handle).
/// - In upkeep, a paused unread one for any reason but `Keep`; a running or read one later.
/// - Once the gate opened, a running unread one too: it was given its trackers while no name could be asked for.
///   One still checking its data later: the check would begin again.
pub fn action(need: Reload, run: crate::store::Run, other_readers: bool, at: At) -> Act {
    use crate::store::Run;
    let reload = |yes: bool| if yes { Act::Reload } else { Act::Leave };
    match at {
        At::Start => reload(need == Reload::Refused && run.runs()),
        At::BeforeStart => reload(
            need == Reload::Refused
                && matches!(run, Run::Paused | Run::Checking { will_run: false })
                && !other_readers,
        ),
        At::Upkeep | At::Opened if need == Reload::Keep => Act::Leave,
        At::Upkeep | At::Opened if run == Run::Paused && !other_readers => Act::Reload,
        At::Opened if run == Run::Live && !other_readers => Act::Reload,
        At::Upkeep | At::Opened => Act::Later,
    }
}

/// What librqbit is given in this run for a torrent that is not private: its own usable trackers,
/// then up to `PUBLIC_PER_TORRENT` usable public-list ones it does not already have (compared as
/// parsed URLs), in the list's order, at most `FETCHED_PER_TORRENT` of them not built in (0.8.0:
/// before, the public ones only when it had none of its own); and whether it has only public ones
/// (`fallback`).
pub fn with_fallback(own_usable: Vec<String>, public_usable: Vec<String>) -> (Vec<String>, bool) {
    let own = own_usable.len();
    let mut has: HashSet<String> = own_usable.iter().map(|t| norm(t)).collect();
    let mut out = own_usable;
    let mut fetched = 0;
    for t in public_usable {
        if out.len() - own >= PUBLIC_PER_TORRENT {
            break;
        }
        let from_list = !built_in(&t);
        if from_list && fetched >= FETCHED_PER_TORRENT {
            continue;
        }
        if has.insert(norm(&t)) {
            fetched += usize::from(from_list);
            out.push(t);
        }
    }
    let only_public = own == 0 && !out.is_empty();
    (out, only_public)
}

/// What a load gives librqbit, and what to check for it in the background.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Load {
    /// The torrent's own usable trackers (the first `own`), then public-list ones.
    pub given: Vec<String>,
    pub own: usize,
    /// `given` holds only public-list ones.
    pub fallback: bool,
    pub ask: Vec<String>,
}

/// Remember what one check decided, list by list; `t`: when the check began. Every result this
/// run learns goes through here (`Seen::record` is private to this file). The lists are those of
/// one resolution pass: a name that pass did not look up (past `MAX_NAMES`) is not recorded at all,
/// so it is neither taken for silent nor does it lose what an earlier check found.
fn record_all<'a>(
    seen: &std::sync::Mutex<Seen>,
    checked: impl IntoIterator<Item = (&'a [String], &'a TrackerDecision)>,
    t: Instant,
) {
    let checked: Vec<(&[String], &TrackerDecision)> = checked.into_iter().collect();
    let looked: HashSet<TrackerTarget> = names_looked_up(checked.iter().map(|(l, _)| *l))
        .into_iter()
        .collect();
    let mut s = seen.lock().unwrap();
    for (list, d) in checked {
        let asked: Vec<String> = list
            .iter()
            .filter(|t| match tracker_target(t) {
                Ok(n @ TrackerTarget::Name(..)) => proxied() || looked.contains(&n),
                _ => true,
            })
            .cloned()
            .collect();
        s.record(&asked, d, t);
    }
}

/// A list given with a torrent (an add, an index rebuilt), checked as one with `check` (`filter`
/// at run time): the cap of a stored list applies (`keep`, `over`). Its decision, remembered.
pub async fn learn_given<F, Fut>(
    seen: &std::sync::Mutex<Seen>,
    list: &[String],
    check: F,
) -> TrackerDecision
where
    F: FnOnce(Vec<String>) -> Fut,
    Fut: std::future::Future<Output = TrackerDecision>,
{
    let t = Instant::now();
    let d = check(list.to_vec()).await;
    record_all(seen, [(list, &d)], t);
    d
}

/// Of `ask`, in the order first asked and each once: what one round checks, in lists of at most
/// `MAX_TRACKERS` (the cap of one decision, so none is dropped) and at most `MAX_NAMES` in all (as
/// many as one resolution pass looks up, so none is taken for silent without a lookup); and the
/// rest, for the next round.
fn batches(ask: Vec<String>) -> (Vec<Vec<String>>, Vec<String>) {
    let mut once = HashSet::new();
    let mut ask = ask;
    ask.retain(|t| once.insert(t.clone()));
    let rest = ask.split_off(ask.len().min(MAX_NAMES));
    let lists = ask
        .chunks(crate::netguard::MAX_TRACKERS)
        .map(<[String]>::to_vec)
        .collect();
    (lists, rest)
}

/// Check `ask` with `check` (the resolver: `filter_many` at run time, one resolution pass and one
/// deadline for all its lists) and remember the answer. What one round could not take is given
/// back, unrecorded. Called only where no lock is held that a request waits on.
pub async fn learn<F, Fut>(seen: &std::sync::Mutex<Seen>, ask: Vec<String>, check: F) -> Vec<String>
where
    F: FnOnce(Vec<Vec<String>>) -> Fut,
    Fut: std::future::Future<Output = Vec<TrackerDecision>>,
{
    let (lists, rest) = batches(ask);
    if lists.is_empty() {
        return rest;
    }
    let t = Instant::now();
    let d = check(lists.clone()).await;
    record_all(seen, lists.iter().map(Vec::as_slice).zip(&d), t);
    rest
}

/// What a request that waits on a load must not leave for later (`Seen::ask_first`), checked now in
/// one `check` (one deadline for all, not per name), before it takes the lock. The rest of what the
/// load leaves (`Seen::plan`) goes to the background as any load's. At most `MAX_TRACKERS` of its
/// own and the public list: one round always takes them all.
pub async fn learn_for_load<F, Fut>(
    seen: &std::sync::Mutex<Seen>,
    stored: &[String],
    private: bool,
    now: Instant,
    check: F,
) where
    F: FnOnce(Vec<Vec<String>>) -> Fut,
    Fut: std::future::Future<Output = Vec<TrackerDecision>>,
{
    let ask = seen
        .lock()
        .unwrap()
        .ask_first(stored, private, &public_list(), now);
    // Nothing is left (at most 64 asks); were anything, the load would queue it as it queues
    // every ask it leaves (`session_trackers`).
    let _ = learn(seen, ask, check).await;
}

/// Every stored list checked again (start-up, and the 30 min pass), in one `check` (`filter_many`
/// at run time): each list's decision, and whether the network answered. Remembered either way:
/// offline, every name is only silent, so the loads that follow do not each wait for the
/// deadline.
pub async fn learn_all<F, Fut>(
    seen: &std::sync::Mutex<Seen>,
    lists: &[Vec<String>],
    check: F,
) -> (Vec<TrackerDecision>, bool)
where
    F: FnOnce(Vec<Vec<String>>) -> Fut,
    Fut: std::future::Future<Output = (Vec<TrackerDecision>, bool)>,
{
    let t = Instant::now();
    let (d, answered) = check(lists.to_vec()).await;
    record_all(seen, lists.iter().map(Vec::as_slice).zip(&d), t);
    (d, answered)
}

/// `learn_for_load` for several torrents at once (resume all): what each load must not leave for
/// later (`Seen::ask_first`), every tracker once, checked in one `check` (`filter_many` at run time: one resolution
/// pass, one deadline for all of them, not one per torrent). Each torrent's own list stays a list
/// of its own (at most `MAX_TRACKERS`, so the cap of one decision never drops one), and the
/// fallback's, asked for any of them, is one more. At most `MAX_NAMES` trackers in all, so every
/// name asked is really looked up (`resolve_all` stops there, and a name it skipped would count as
/// silent until `RETRY`): a torrent past that is left out whole, and its load leaves what it lacks
/// to `tracker_upkeep` as any load does. Whether anything was checked: the caller then wakes
/// `tracker_upkeep`, which reloads a paused torrent that this check gave other trackers.
pub async fn learn_for_loads<F, Fut>(
    seen: &std::sync::Mutex<Seen>,
    loads: &[(Vec<String>, bool)],
    now: Instant,
    check: F,
) -> bool
where
    F: FnOnce(Vec<Vec<String>>) -> Fut,
    Fut: std::future::Future<Output = Vec<TrackerDecision>>,
{
    let lists: Vec<Vec<String>> = {
        let s = seen.lock().unwrap();
        let fallback = public_list();
        let room = MAX_NAMES - fallback.len();
        let mut taken: HashSet<String> = HashSet::new();
        let mut lists: Vec<Vec<String>> = Vec::new();
        let mut fb: Vec<String> = Vec::new();
        for (stored, private) in loads {
            let mut own = Vec::new();
            let mut own_fb = Vec::new();
            for t in s.ask_first(stored, *private, &fallback, now) {
                if fallback.contains(&t) && !stored.contains(&t) {
                    own_fb.push(t);
                } else if !taken.contains(&t) && !own.contains(&t) {
                    own.push(t);
                }
            }
            if taken.len() + own.len() > room {
                continue;
            }
            taken.extend(own.iter().cloned());
            for t in own_fb {
                if !fb.contains(&t) {
                    fb.push(t);
                }
            }
            if !own.is_empty() {
                lists.push(own);
            }
        }
        fb.retain(|t| !taken.contains(t));
        if !fb.is_empty() {
            lists.push(fb);
        }
        lists
    };
    if lists.is_empty() {
        return false;
    }
    let t = Instant::now();
    let decisions = check(lists.clone()).await;
    record_all(seen, lists.iter().map(Vec::as_slice).zip(&decisions), t);
    true
}

/// A tracker found not usable (refused or not resolved) is asked again at a load no sooner than
/// this.
pub const RETRY: Duration = Duration::from_secs(300);

/// What this run learned about tracker URLs, so a load does not resolve again what the start-up
/// pass or an add just checked. Memory only.
#[derive(Default)]
pub struct Seen {
    usable: HashSet<String>,
    /// Not usable when last checked: when, and whether it was because the name did not answer.
    waiting: HashMap<String, (Instant, bool)>,
}

impl Seen {
    /// Of `list`: the ones usable now, in order, and the ones to check first (never checked in
    /// this run, or found not usable more than `RETRY` ago).
    pub fn split(&self, list: &[String], now: Instant) -> (Vec<String>, Vec<String>) {
        let mut usable = Vec::new();
        let mut ask = Vec::new();
        for t in list {
            if self.usable.contains(t) {
                usable.push(t.clone());
            } else if self
                .waiting
                .get(t)
                .is_none_or(|(at, _)| now.saturating_duration_since(*at) >= RETRY)
            {
                ask.push(t.clone());
            }
        }
        (usable, ask)
    }

    /// Remember what checking `checked` decided (`record_all` leaves out the names its pass did not
    /// look up). A tracker found usable stays usable for the run unless a check refuses it: a
    /// lookup that fails finds no private address, and librqbit cannot reach the name then either.
    /// Likewise a refused one stays refused until a check finds it usable: a lookup that fails
    /// says nothing of where the name points (it is asked again `RETRY` after that check).
    fn record(&mut self, checked: &[String], d: &TrackerDecision, now: Instant) {
        for t in checked {
            if d.usable.contains(t) {
                self.usable.insert(t.clone());
                self.waiting.remove(t);
            } else if d.silent.contains(t) {
                if !self.usable.contains(t) {
                    let refused = self.waiting.get(t).is_some_and(|(_, silent)| !silent);
                    self.waiting.insert(t.clone(), (now, !refused));
                }
            } else if d.keep.contains(t) {
                self.usable.remove(t);
                self.waiting.insert(t.clone(), (now, false));
            } else {
                self.usable.remove(t);
                self.waiting.remove(t);
            }
        }
    }

    /// A run that found these usable (and checked nothing else), for tests outside this file.
    #[cfg(test)]
    pub fn knowing(usable: &[&str]) -> Seen {
        Seen {
            usable: usable.iter().map(|t| t.to_string()).collect(),
            ..Default::default()
        }
    }

    /// Is any tracker waiting for its name to answer?
    #[cfg(test)]
    pub fn any_skipped(&self) -> bool {
        self.waiting.values().any(|(_, silent)| *silent)
    }

    /// What a torrent with these stored trackers is given in this run, from what is known now
    /// (no lookup): `with_fallback` over the usable own and public (`public`, from `public_list`)
    /// trackers. A private torrent (info `private=1`: librqbit then keeps it off the DHT) never
    /// gets the public ones: its info-hash and this machine's address would go to public trackers.
    /// This is the one place that says so.
    pub fn session(
        &self,
        stored: &[String],
        private: bool,
        public: &[String],
    ) -> (Vec<String>, bool) {
        let own = self.usable(stored);
        if private {
            return (own, false);
        }
        with_fallback(own, self.usable(public))
    }

    /// A load: what librqbit is given now (`session`, no lookup; `own`: how many of `given` are
    /// its own) and what to check later, away from the caller (its stored trackers this run has
    /// not checked, or not lately, and, for a torrent that is not private, the public ones). A load
    /// never waits for a name to resolve.
    pub fn plan(&self, stored: &[String], private: bool, public: &[String], now: Instant) -> Load {
        let (given, fallback) = self.session(stored, private, public);
        let own = self.usable(stored).len();
        let mut ask = self.split(stored, now).1;
        if !private {
            ask.extend(self.split(public, now).1);
        }
        Load {
            given,
            own,
            fallback,
            ask,
        }
    }

    /// What a request that waits on a load checks first (`learn_for_load`, `learn_for_loads`):
    /// its own trackers this run has not checked (or not lately), and the public ones only when it
    /// must wait for them (`must_wait_for_public`). The rest of `plan`'s asks go to the background:
    /// with a usable tracker of its own a play never waits for a public name (0.8.0; a silent one
    /// costs the whole deadline, asked again every `RETRY`).
    pub fn ask_first(
        &self,
        stored: &[String],
        private: bool,
        public: &[String],
        now: Instant,
    ) -> Vec<String> {
        let mut ask = self.split(stored, now).1;
        if self.must_wait_for_public(stored, private, public) {
            ask.extend(self.split(public, now).1);
        }
        ask
    }

    /// Must a request wait for the public list before a load? Only for a torrent that is not
    /// private, has no usable tracker of its own and knows no usable public one yet: it would
    /// otherwise be given nothing at all.
    pub fn must_wait_for_public(
        &self,
        stored: &[String],
        private: bool,
        public: &[String],
    ) -> bool {
        !private && self.usable(stored).is_empty() && self.usable(public).is_empty()
    }

    /// What this run knows, as parsed URLs, for comparing handles (`view_with`). `Seen` keeps each
    /// spelling as given; a spelling of the same tracker that this run found usable is what
    /// `session` hands out, so it is no refusal (else a load giving that spelling would be loaded
    /// again, and again).
    pub fn known(&self) -> Known {
        let usable = self.usable_norm();
        let refused = self
            .refused_norm()
            .into_iter()
            .filter(|t| !usable.contains(t))
            .collect();
        Known { usable, refused }
    }

    /// Is any tracker waiting for an answer that may change: a name that did not answer, or one
    /// (a name or an address) refused for where it points, which a captive portal or a network
    /// not up yet may have caused. One refused for its form never changes and is not counted.
    pub fn recheck_due(&self) -> bool {
        self.waiting
            .keys()
            .any(|t| tracker_target(t).is_ok() && !(proxied() && tracker_is_udp(t)))
    }

    /// Trackers this run refused when it last checked them (not merely silent), as parsed URLs.
    fn refused_norm(&self) -> HashSet<String> {
        self.waiting
            .iter()
            .filter(|(_, (_, silent))| !silent)
            .map(|(t, _)| norm(t))
            .collect()
    }

    /// Trackers usable in this run, as parsed URLs.
    fn usable_norm(&self) -> HashSet<String> {
        self.usable.iter().map(|t| norm(t)).collect()
    }

    /// Tests elsewhere: `t` as if a check had found it usable.
    #[cfg(test)]
    pub(crate) fn mark_usable(&mut self, t: &str) {
        self.usable.insert(t.to_string());
    }

    /// Tests elsewhere: no tracker was checked, with an answer or without.
    #[cfg(all(test, not(windows)))]
    pub(crate) fn asked_nothing(&self) -> bool {
        self.usable.is_empty() && self.waiting.is_empty()
    }

    /// Of `list`, the ones usable now (anything not known to be usable is not).
    pub fn usable(&self, list: &[String]) -> Vec<String> {
        list.iter()
            .filter(|t| self.usable.contains(*t))
            .cloned()
            .collect()
    }
}

/// A stored list with more trackers added: the stored ones first and never lost, then the new
/// ones not already there (compared as parsed URLs), at most `MAX_TRACKERS` in all. A re-add
/// that brings fewer trackers (an info-hash only) keeps every stored one.
pub fn merge(stored: &[String], more: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for t in stored.iter().chain(more) {
        if out.len() >= crate::netguard::MAX_TRACKERS {
            break;
        }
        if !out
            .iter()
            .any(|k| same_set(std::slice::from_ref(k), std::slice::from_ref(t)))
        {
            out.push(t.clone());
        }
    }
    out
}

/// librqbit reports trackers as parsed URLs; compare on that form.
pub fn same_set(a: &[String], b: &[String]) -> bool {
    let set = |v: &[String]| -> HashSet<String> { v.iter().map(|s| norm(s)).collect() };
    set(a) == set(b)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{cache::torrent_bytes, netguard::decide_trackers};

    fn resolved() -> HashMap<TrackerTarget, Vec<SocketAddr>> {
        let a = |s: &str| s.parse::<SocketAddr>().unwrap();
        [
            (
                TrackerTarget::Name("tracker.example.org".into(), 1337),
                vec![a("93.184.216.34:1337")],
            ),
            (
                TrackerTarget::Name("evil.example.org".into(), 8080),
                vec![a("127.0.0.1:8080")],
            ),
        ]
        .into_iter()
        .collect()
    }

    const MIXED: [&str; 5] = [
        "udp://tracker.example.org:1337/announce",
        "http://evil.example.org:8080/announce",
        "http://192.168.1.1/announce",
        "udp://localhost:6969",
        "https://93.184.216.34/announce",
    ];
    const KEPT: [&str; 2] = [
        "udp://tracker.example.org:1337/announce",
        "https://93.184.216.34/announce",
    ];

    #[test]
    fn a_magnets_trackers_are_filtered() {
        let tr: String = MIXED
            .iter()
            .map(|t| format!("&tr={}", t.replace(':', "%3A").replace('/', "%2F")))
            .collect();
        let magnet = format!("magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10{tr}");
        let m = librqbit::Magnet::parse(&magnet).unwrap();
        assert_eq!(m.trackers.len(), 5);
        let d = decide_trackers(&m.trackers, &resolved(), &|_| false);
        let kept = d.usable;
        assert_eq!(kept, KEPT);
        assert_eq!(d.refused, 3);
        // What librqbit is then given for metadata: a magnet with the kept trackers only.
        let again =
            crate::cache::build_magnet("08ada5a7a6183aae1e09d831df6748d566095a10", "", &kept);
        assert_eq!(librqbit::Magnet::parse(&again).unwrap().trackers, KEPT);
    }

    #[test]
    fn a_torrents_announce_list_is_filtered() {
        let info = b"d6:lengthi1e4:name1:x12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaae";
        let all: Vec<String> = MIXED.iter().map(|s| s.to_string()).collect();
        let original = torrent_bytes(info, &all);
        let t = librqbit::torrent_from_bytes(&original).unwrap();
        let listed: Vec<String> = t
            .iter_announce()
            .map(|b| String::from_utf8(b.as_ref().to_vec()).unwrap())
            .collect();
        let kept = decide_trackers(&listed, &resolved(), &|_| false).usable;
        assert_eq!(kept, KEPT);
        // The bytes librqbit receives are rebuilt from the kept list only.
        let given = torrent_bytes(info, &kept);
        let t = librqbit::torrent_from_bytes(&given).unwrap();
        let mut seen: Vec<String> = t
            .iter_announce()
            .map(|b| String::from_utf8(b.as_ref().to_vec()).unwrap())
            .collect();
        seen.sort();
        seen.dedup();
        let mut want: Vec<String> = KEPT.iter().map(|s| s.to_string()).collect();
        want.sort();
        assert_eq!(seen, want);
    }

    #[test]
    fn the_fallback_is_the_pages_udp_trackers_less_the_skipped_ones() {
        let codec = include_str!("../../js/codec.js");
        let start = codec.find("export const KNOWN_TRACKERS = [").unwrap();
        let end = start + codec[start..].find(']').unwrap();
        let udp: Vec<&str> = codec[start..end]
            .lines()
            .map(|l| l.trim().trim_end_matches(',').trim_matches('\''))
            .filter(|l| l.starts_with("udp://"))
            .collect();
        // A documented subset, in the page's order: every UDP entry is either in FALLBACK or named
        // in FALLBACK_SKIPPED, and nothing else is in either.
        let kept: Vec<&str> = udp
            .iter()
            .copied()
            .filter(|t| !FALLBACK_SKIPPED.contains(t))
            .collect();
        assert_eq!(kept, FALLBACK);
        assert!(FALLBACK_SKIPPED.iter().all(|t| udp.contains(t)));
        assert_eq!(udp.len(), FALLBACK.len() + FALLBACK_SKIPPED.len());
        for t in FALLBACK.iter().chain(&FALLBACK_SKIPPED) {
            assert!(is_fallback(t), "{t}");
        }
        assert!(is_fallback("udp://explodie.org:6969/announce"));
        assert!(!is_fallback("udp://tracker.example.org:1337/announce"));
    }

    /// `is_fallback` asks a set made once; before, it parsed the 11 URLs on every call.
    #[test]
    fn the_public_set_answers_as_the_per_call_parse_did() {
        let per_call = |t: &str| {
            let n = norm(t);
            FALLBACK
                .iter()
                .chain(&FALLBACK_SKIPPED)
                .chain(&PUBLIC_MORE)
                .chain(&PUBLIC_WEB)
                .any(|f| norm(f) == n)
        };
        let others = [
            "UDP://tracker.opentrackr.org:1337/announce",
            "udp://TRACKER.OPENTRACKR.ORG:1337/announce",
            "udp://tracker.opentrackr.org:1337/announce/",
            "udp://tracker.opentrackr.org:1338/announce",
            "http://tracker.opentrackr.org:1337/announce",
            "udp://tracker.opentrackr.org:1337",
            "udp://tracker.example.org:1337/announce",
            "tracker.opentrackr.org:1337",
            "not a url",
            "",
        ];
        assert_eq!(
            BUILT_IN.len(),
            FALLBACK.len() + FALLBACK_SKIPPED.len() + PUBLIC_MORE.len() + PUBLIC_WEB.len()
        );
        for t in FALLBACK
            .iter()
            .chain(&FALLBACK_SKIPPED)
            .chain(&PUBLIC_MORE)
            .chain(&PUBLIC_WEB)
            .chain(&others)
        {
            assert_eq!(is_fallback(t), per_call(t), "{t}");
        }
        assert!(is_fallback(others[0]), "a scheme spelt otherwise");
        // its plain-http face is known too: a run behind a proxy gives it
        assert!(is_fallback(others[4]));
        assert!(!is_fallback(others[3]));
    }

    fn st(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn a_restored_handle_with_only_fallback_trackers_was_given_the_fallback() {
        let fb = public_list();
        assert!(fallback_in_use(&fb, &[]));
        // an earlier run's longer list, the skipped ones included
        let old: Vec<String> = fb
            .iter()
            .cloned()
            .chain(FALLBACK_SKIPPED.iter().map(|s| s.to_string()))
            .collect();
        assert!(fallback_in_use(
            &old,
            &st(&["http://192.168.1.2:80/announce"])
        ));
        // one of them alone
        assert!(fallback_in_use(
            &st(&["udp://explodie.org:6969/announce"]),
            &[]
        ));
        // its own trackers, or one of them spelt like a fallback one: not the fallback
        let own = st(&["udp://tracker.example.org:1337/announce"]);
        assert!(!fallback_in_use(&own, &own));
        assert!(!fallback_in_use(&[fb[0].clone()], &[fb[0].clone()]));
        let mixed: Vec<String> = own.iter().chain(&fb).cloned().collect();
        assert!(!fallback_in_use(&mixed, &own));
        assert!(!fallback_in_use(&[], &[]));
    }

    /// `/state`'s `fallback` was "a load in this run was planned with the fallback"
    /// (`Seen::session(..).1`, kept in a map until 0.8.0); it is "the handle holds only public-list
    /// trackers that are not its own" (`fallback_in_use`), asked of the handle a load got
    /// (`given`). The two agree on every row but the last.
    #[test]
    fn the_fallback_flag_as_before() {
        let fbs: Vec<&str> = FALLBACK.to_vec();
        let own = "udp://tracker.example.org:1337/announce";
        let old: Vec<String> = public_list()
            .into_iter()
            .chain(FALLBACK_SKIPPED.iter().map(|s| s.to_string()))
            .collect();
        // (what this run knows, stored, private, what the handle holds: None = what a load gives)
        let rows = vec![
            (
                "none stored",
                seen_with(&fbs, &[], &[]),
                vec![],
                false,
                None,
            ),
            (
                "own unusable",
                seen_with(&fbs, &[], &[own]),
                st(&[own]),
                false,
                None,
            ),
            (
                "own usable",
                seen_with(&[own, fbs[0]], &[], &[]),
                st(&[own]),
                false,
                None,
            ),
            (
                "private",
                seen_with(&fbs, &[], &[own]),
                st(&[own]),
                true,
                None,
            ),
            (
                "an earlier run's list, the skipped names in it",
                seen_with(&fbs, &[], &[]),
                vec![],
                false,
                Some(old),
            ),
        ];
        for (name, seen, stored, private, held) in rows {
            let (given, planned) = seen.session(&stored, private, &public_list());
            let held = held.unwrap_or(given);
            assert_eq!(fallback_in_use(&held, &stored), planned, "{name}");
        }
        // On purpose: a stored tracker that is another spelling of a public one is the torrent's
        // own. The load was planned with the fallback (its own spelling was never checked), but
        // the handle announces to its own tracker.
        let spelt = "UDP://tracker.opentrackr.org:1337/announce";
        assert_eq!(norm(spelt), FALLBACK[0]);
        let seen = seen_with(&fbs, &[], &[]);
        let (given, planned) = seen.session(&st(&[spelt]), false, &public_list());
        assert!(planned);
        assert!(!fallback_in_use(&given, &st(&[spelt])));
    }

    fn seen_with(usable: &[&str], silent: &[&str], refused: &[&str]) -> Seen {
        let mut s = Seen::default();
        let t = Instant::now();
        for u in usable {
            s.usable.insert(u.to_string());
        }
        for u in silent {
            s.waiting.insert(u.to_string(), (t, true));
        }
        for u in refused {
            s.waiting.insert(u.to_string(), (t, false));
        }
        s
    }

    #[test]
    fn a_handle_is_loaded_again_only_for_a_real_gain_or_a_refusal() {
        let a = "udp://tracker.example.org:1337/announce";
        let b = "http://other.example.org:80/announce";
        let lan = "http://nas.example.org:80/announce";
        // The start-up lookup of `a` was slow (silent): the handle keeps it, nothing to gain.
        let s = seen_with(&[b], &[a], &[]);
        let want = s.session(&st(&[a, b]), false, &public_list()).0;
        assert_eq!(want, st(&[b]));
        assert_eq!(reload_need(&s, &st(&[a, b]), &st(&[a, b])), Reload::Keep);
        // Not checked at all in this run: the same.
        let s = seen_with(&[b], &[], &[]);
        assert_eq!(reload_need(&s, &st(&[a, b]), &st(&[a, b])), Reload::Keep);
        // A usable tracker it lacks: a gain.
        let s = seen_with(&[a, b], &[], &[]);
        assert_eq!(reload_need(&s, &st(&[b]), &st(&[a, b])), Reload::Gain);
        // One it has now answers a private address: it must go, whatever else.
        let s = seen_with(&[b], &[], &[lan]);
        assert_eq!(
            reload_need(&s, &st(&[b, lan]), &st(&[b, lan])),
            Reload::Refused
        );
        // Exactly what it would get: nothing to do.
        let s = seen_with(&[a, b], &[], &[]);
        assert_eq!(reload_need(&s, &st(&[a, b]), &st(&[b, a])), Reload::Keep);
    }

    #[test]
    fn two_spellings_of_one_tracker_never_reload_for_ever() {
        // Stored twice, spelt two ways; one check found the name private, a later one public.
        let up = "UDP://tracker.example.org:1337/announce";
        let low = "udp://tracker.example.org:1337/announce";
        let mut s = Seen::default();
        let t = Instant::now();
        let refused = TrackerDecision {
            keep: st(&[up]),
            ..Default::default()
        };
        s.record(&st(&[up]), &refused, t);
        let ok = TrackerDecision {
            usable: st(&[low]),
            ..Default::default()
        };
        s.record(&st(&[low]), &ok, t);
        let stored = st(&[up, low]);
        let given = s.session(&stored, false, &public_list()).0;
        assert_eq!(given, st(&[low]));
        // a handle loaded with what this run gives is never loaded again for it
        assert_eq!(reload_need(&s, &given, &stored), Reload::Keep);
        // nor is a handle that librqbit spells its own way
        assert_eq!(reload_need(&s, &st(&[up]), &stored), Reload::Keep);
        // while the only spelling known is refused, it is
        let mut r = Seen::default();
        r.record(&st(&[up]), &refused, t);
        assert_eq!(reload_need(&r, &st(&[low]), &st(&[up])), Reload::Refused);
    }

    #[test]
    fn the_fallback_replaces_its_own_trackers_only_when_none_may_work() {
        let a = "udp://tracker.example.org:1337/announce";
        // what this run found usable of the public list: the first part of it
        let fb: Vec<String> = FALLBACK.map(String::from).to_vec();
        let fbs: Vec<&str> = FALLBACK.to_vec();
        // Its own `a` was silent at start-up, so a load would give the fallback: not worth it.
        let s = seen_with(&fbs, &[a], &[]);
        assert_eq!(
            s.session(&st(&[a]), false, &public_list()),
            (fb.clone(), true)
        );
        assert_eq!(reload_need(&s, &st(&[a]), &st(&[a])), Reload::Keep);
        // Its own was refused since: it goes (refused wins), and gets the fallback.
        let s = seen_with(&fbs, &[], &[a]);
        assert_eq!(reload_need(&s, &st(&[a]), &st(&[a])), Reload::Refused);
        // Restored with an earlier run's fallback, the skipped names among them: they answer
        // nothing, the rest is what it would get.
        let old: Vec<String> = fb
            .iter()
            .cloned()
            .chain(FALLBACK_SKIPPED.iter().map(|s| s.to_string()))
            .collect();
        let s = seen_with(&fbs, &[], &[]);
        assert_eq!(reload_need(&s, &old, &[]), Reload::Keep);
        // Some of the fallback it lacks, but it has usable ones: kept.
        assert_eq!(reload_need(&s, &fb[..2], &[]), Reload::Keep);
        // Nothing at all (loaded while offline): a gain.
        assert_eq!(reload_need(&s, &[], &[]), Reload::Gain);
        // Restored with the fallback, and one of its own is usable now: a gain.
        let s = seen_with(&[a], &[], &[]);
        assert_eq!(reload_need(&s, &fb, &st(&[a])), Reload::Gain);
    }

    fn hd(refused: bool, lacks_own: bool, lacks_public: bool, may_work: bool) -> Held {
        hd5(refused, lacks_own, lacks_public, may_work, false)
    }

    fn hd5(
        refused: bool,
        lacks_own: bool,
        lacks_public: bool,
        may_work: bool,
        public_due: bool,
    ) -> Held {
        Held {
            refused,
            lacks_own,
            lacks_public,
            may_work,
            public_due,
        }
    }

    /// Every (refused, lacks own, lacks public, may work, public due): 32 rows.
    #[test]
    fn held_need_table() {
        use Reload::*;
        let (f, t) = (false, true);
        #[rustfmt::skip]
        let rows = [
            // refused, lacks_own, lacks_public, may_work, public_due
            (hd5(f, f, f, f, f), Keep),
            (hd5(f, f, f, t, f), Keep),
            (hd5(f, f, t, f, f), Gain),
            // Every usable tracker of its own (or none), lacking only public ones, and something
            // that may work: kept. This is what makes the first 0.8.0 start reload nothing (every
            // handle loaded before 0.8.0 lacks the public ones its torrent now gets).
            (hd5(f, f, t, t, f), Keep),
            (hd5(f, t, f, f, f), Gain),
            (hd5(f, t, f, t, f), Gain),
            (hd5(f, t, t, f, f), Gain),
            (hd5(f, t, t, t, f), Gain),
            (hd5(t, f, f, f, f), Refused),
            (hd5(t, f, f, t, f), Refused),
            (hd5(t, f, t, f, f), Refused),
            (hd5(t, f, t, t, f), Refused),
            (hd5(t, t, f, f, f), Refused),
            (hd5(t, t, f, t, f), Refused),
            (hd5(t, t, t, f, f), Refused),
            (hd5(t, t, t, t, f), Refused),
            // public due (it ran in this run and holds none of the public ones a load gives)
            // without lacking public ones: `held` never builds it; kept anyway
            (hd5(f, f, f, f, t), Keep),
            (hd5(f, f, f, t, t), Keep),
            (hd5(f, f, t, f, t), Gain),
            // ran, holds a tracker that may work and none of the public ones: gains them once
            (hd5(f, f, t, t, t), Gain),
            (hd5(f, t, f, f, t), Gain),
            (hd5(f, t, f, t, t), Gain),
            (hd5(f, t, t, f, t), Gain),
            (hd5(f, t, t, t, t), Gain),
            (hd5(t, f, f, f, t), Refused),
            (hd5(t, f, f, t, t), Refused),
            (hd5(t, f, t, f, t), Refused),
            (hd5(t, f, t, t, t), Refused),
            (hd5(t, t, f, f, t), Refused),
            (hd5(t, t, f, t, t), Refused),
            (hd5(t, t, t, f, t), Refused),
            (hd5(t, t, t, t, t), Refused),
        ];
        assert_eq!(rows.len(), 32);
        for (h, want) in rows {
            assert_eq!(h.need(), want, "{h:?}");
        }
    }

    /// The cases of the three `reload_need` tests above, as `held` sees them.
    #[test]
    fn held_matches_reload_need() {
        let a = "udp://tracker.example.org:1337/announce";
        let b = "http://other.example.org:80/announce";
        let lan = "http://nas.example.org:80/announce";
        let up = "UDP://tracker.example.org:1337/announce";
        let fb: Vec<String> = FALLBACK.map(String::from).to_vec();
        let fbs: Vec<&str> = FALLBACK.to_vec();
        let old: Vec<String> = fb
            .iter()
            .cloned()
            .chain(FALLBACK_SKIPPED.iter().map(|s| s.to_string()))
            .collect();
        let (f, t) = (false, true);
        let now = Instant::now();
        // (what this run knows, handle, stored, held)
        type Row = (Seen, Vec<String>, Vec<String>, Held);
        let rows: Vec<Row> = vec![
            (
                seen_with(&[b], &[a], &[]),
                st(&[a, b]),
                st(&[a, b]),
                hd(f, f, f, t),
            ),
            (
                seen_with(&[b], &[], &[]),
                st(&[a, b]),
                st(&[a, b]),
                hd(f, f, f, t),
            ),
            (
                seen_with(&[a, b], &[], &[]),
                st(&[b]),
                st(&[a, b]),
                hd(f, t, f, t),
            ),
            (
                seen_with(&[b], &[], &[lan]),
                st(&[b, lan]),
                st(&[b, lan]),
                hd(t, f, f, t),
            ),
            (
                seen_with(&[a, b], &[], &[]),
                st(&[a, b]),
                st(&[b, a]),
                hd(f, f, f, t),
            ),
            // two spellings: refused as `up`, usable as `a`
            (
                seen_with(&[a], &[], &[up]),
                st(&[a]),
                st(&[a]),
                hd(f, f, f, t),
            ),
            (
                seen_with(&[a], &[], &[up]),
                st(&[up]),
                st(&[a]),
                hd(f, f, f, t),
            ),
            (
                seen_with(&[], &[], &[up]),
                st(&[a]),
                st(&[up]),
                hd(t, f, f, f),
            ),
            // the fallback
            (
                seen_with(&fbs, &[a], &[]),
                st(&[a]),
                st(&[a]),
                hd(f, f, t, t),
            ),
            (
                seen_with(&fbs, &[], &[a]),
                st(&[a]),
                st(&[a]),
                hd(t, f, t, f),
            ),
            (seen_with(&fbs, &[], &[]), old, vec![], hd(f, f, f, t)),
            (
                seen_with(&fbs, &[], &[]),
                fb[..2].to_vec(),
                vec![],
                hd(f, f, t, t),
            ),
            (seen_with(&fbs, &[], &[]), vec![], vec![], hd(f, f, t, f)),
            (
                seen_with(&[a], &[], &[]),
                fb.clone(),
                st(&[a]),
                hd(f, t, f, f),
            ),
        ];
        for (seen, handle, stored, want) in rows {
            let load = seen.plan(&stored, false, &public_list(), now);
            let got = held(&seen.known(), &handle, &stored, &load, false);
            assert_eq!(got, want, "{handle:?} {stored:?}");
            assert_eq!(got.need(), reload_need(&seen, &handle, &stored));
        }
    }

    #[test]
    fn with_fallback_table() {
        let own = |n: usize| many("own", n);
        let public = |n: usize| many("pub", n);
        // both empty; own only; public only
        assert_eq!(with_fallback(vec![], vec![]), (vec![], false));
        assert_eq!(with_fallback(own(2), vec![]), (own(2), false));
        assert_eq!(with_fallback(vec![], public(3)), (public(3), true));
        // own plus public: own first, then the public ones in their order; not "only public"
        let (g, only) = with_fallback(own(2), public(3));
        assert_eq!(g, [own(2), public(3)].concat());
        assert!(!only);
        // a public entry that is another spelling of an own one is dropped, the own one kept
        let mine = vec!["UDP://tracker.opentrackr.org:1337/announce".to_string()];
        let (g, _) = with_fallback(mine.clone(), public_list());
        assert_eq!(g[0], mine[0]);
        assert!(!g[1..].contains(&FALLBACK[0].to_string()));
        assert_eq!(g[1..], public_list()[1..=PUBLIC_PER_TORRENT]);
        // and one listed twice in the public list under two spellings, once
        let twice = st(&[FALLBACK[1], "UDP://open.tracker.cl:1337/announce"]);
        assert_eq!(with_fallback(vec![], twice.clone()).0, twice[..1]);
        // the 13 built-in ones: the first 12
        let built = public_list();
        assert!(built.len() > PUBLIC_PER_TORRENT);
        assert_eq!(with_fallback(vec![], built.clone()).0, built[..12]);
        // 20 that are not built in (a fetched list): the first 8 (`FETCHED_PER_TORRENT`)
        assert_eq!(with_fallback(vec![], public(20)).0, public(20)[..8]);
        // own 32 plus the public list: 44, every own one kept
        let (g, only) = with_fallback(own(32), built.clone());
        assert_eq!(g.len(), 32 + PUBLIC_PER_TORRENT);
        assert_eq!(g[..32], own(32));
        assert_eq!(g[32..], built[..12]);
        assert!(!only);
    }

    /// The booleans `held` gives the handles a 0.8.0 start meets.
    #[test]
    fn held_table() {
        let a = "udp://tracker.example.org:1337/announce";
        let hop = PUBLIC_MORE[0];
        let fbs: Vec<&str> = FALLBACK.to_vec();
        let fb: Vec<String> = FALLBACK.map(String::from).to_vec();
        let all: Vec<String> = public_list();
        let alls: Vec<&str> = all.iter().map(String::as_str).collect();
        let now = Instant::now();
        let h = |seen: &Seen, handle: &[String], stored: &[String], ran: bool| {
            let load = seen.plan(stored, false, &public_list(), now);
            held(&seen.known(), handle, stored, &load, ran)
        };
        let (f, t) = (false, true);
        // a pre-0.8.0 handle with its own only: it lacks public ones, not its own: kept
        let s = seen_with(&[&[a][..], &fbs].concat(), &[], &[]);
        let x = h(&s, &st(&[a]), &st(&[a]), false);
        assert_eq!(x, hd(f, f, t, t));
        assert_eq!(x.need(), Reload::Keep);
        // a plugin's handle holding the old 7, with the whole list usable now: kept
        let s = seen_with(&alls, &[], &[]);
        let x = h(&s, &fb, &[], false);
        assert_eq!(x, hd(f, f, t, t));
        assert_eq!(x.need(), Reload::Keep);
        // an empty handle: a gain, own or public
        assert_eq!(h(&s, &[], &[], false).need(), Reload::Gain);
        assert_eq!(h(&s, &[], &st(&[a]), false), hd(f, f, t, f));
        // its only tracker is a newly built-in URL it stores as its own, silent in this run: it
        // may still work (its own), so the public ones are no reason
        let s = seen_with(&fbs, &[hop], &[]);
        let x = h(&s, &st(&[hop]), &st(&[hop]), false);
        assert_eq!(x, hd(f, f, t, t));
        assert_eq!(x.need(), Reload::Keep);
        // the same URL held but not stored (a handle a public list gave it): no tracker of its own
        assert!(!h(&s, &st(&[hop]), &[], false).may_work);
        // ran in this run, holding none of the public ones: due
        let s = seen_with(&[&[a][..], &fbs].concat(), &[], &[]);
        let x = h(&s, &st(&[a]), &st(&[a]), true);
        assert_eq!(x, hd5(f, f, t, t, t));
        assert_eq!(x.need(), Reload::Gain);
        // ran, holding one of them: not due
        let one = st(&[a, FALLBACK[2]]);
        assert_eq!(h(&s, &one, &st(&[a]), true), hd5(f, f, t, t, f));
        // ran, nothing public usable: nothing to gain
        let s = seen_with(&[a], &[], &[]);
        assert_eq!(h(&s, &st(&[a]), &st(&[a]), true), hd5(f, f, f, t, f));
        // ran, private: never
        let s = seen_with(&[&[a][..], &fbs].concat(), &[], &[]);
        let v = view(
            &s,
            &st(&[a]),
            true,
            &public_list(),
            Some(&st(&[a])),
            true,
            now,
        );
        assert_eq!(v.held, Some(hd5(f, f, f, t, f)));
    }

    /// P1: a private torrent that a run behind a proxy left without any tracker. The first direct run loads it again
    /// while it runs (`At::Opened`, by `List::starts`), any other start leaves it.
    #[test]
    fn a_private_torrent_gets_its_udp_tracker_back_after_a_proxied_run() {
        use crate::store::Run;
        let a = "udp://tracker.example.org:1337/announce";
        let s = seen_with(&[a], &[], &[]);
        // behind the proxy its form alone was judged, and refused
        let behind = seen_with(&[], &[], &[a]);
        let given = with_proxied(|| {
            let v = view(
                &behind,
                &st(&[a]),
                true,
                &public_list(),
                None,
                false,
                Instant::now(),
            );
            v.load.given
        });
        assert!(given.is_empty(), "{given:?}");
        let v = view(
            &s,
            &st(&[a]),
            true,
            &public_list(),
            Some(&given),
            false,
            Instant::now(),
        );
        let need = v.held.map_or(Reload::Keep, Held::need);
        assert_eq!(need, Reload::Gain);
        assert_eq!(action(need, Run::Live, false, At::Opened), Act::Reload);
        assert_eq!(action(need, Run::Live, false, At::Start), Act::Leave);
    }

    /// Option B (3.5): a handle that ran in this run and holds none of the public trackers gains
    /// them once, when idle; never at start-up; once it holds them, never again.
    #[test]
    fn a_handle_that_ran_gains_the_public_trackers_once() {
        use crate::store::Run;
        let a = "udp://tracker.example.org:1337/announce";
        let fbs: Vec<&str> = FALLBACK.to_vec();
        let s = seen_with(&[&[a][..], &fbs].concat(), &[], &[]);
        let now = Instant::now();
        let need = |handle: &[String], ran: bool, public: &[String]| {
            let v = view(&s, &st(&[a]), false, public, Some(handle), ran, now);
            v.held.map_or(Reload::Keep, Held::need)
        };
        let old = st(&[a]);
        // at start-up nothing ran (memory only): kept, also by the start's own rule
        assert_eq!(need(&old, false, &public_list()), Reload::Keep);
        // after it ran and was paused: one reload through the normal upkeep rule
        assert_eq!(need(&old, true, &public_list()), Reload::Gain);
        let upkeep = |n, run, readers| action(n, run, readers, At::Upkeep);
        assert_eq!(upkeep(Reload::Gain, Run::Paused, false), Act::Reload);
        assert_eq!(upkeep(Reload::Gain, Run::Paused, true), Act::Later);
        assert_eq!(upkeep(Reload::Gain, Run::Live, false), Act::Later);
        assert_eq!(
            action(Reload::Gain, Run::Live, false, At::Start),
            Act::Leave
        );
        // loaded again: it holds what a load gives, the public ones included
        let reloaded = s.plan(&st(&[a]), false, &public_list(), now).given;
        assert!(reloaded.len() > 1);
        assert_eq!(need(&reloaded, true, &public_list()), Reload::Keep);
        // the list changes (one entry gone, others new): it still holds some: never again
        let changed: Vec<String> = public_list()[1..]
            .iter()
            .cloned()
            .chain(many("new", 3))
            .collect();
        assert_eq!(need(&reloaded, true, &changed), Reload::Keep);
    }

    /// Review of #69: the public part of a load is capped at 12, so which public trackers a load
    /// gives can move as more of the list proves usable. A handle that already holds a usable
    /// public tracker outside today's 12 is not due again.
    #[test]
    fn a_handle_holding_a_public_tracker_past_the_cap_is_not_due_again() {
        let a = "udp://tracker.example.org:1337/announce";
        let list = public_list();
        let last = list[list.len() - 1].clone();
        let now = Instant::now();
        // only its own and the last entry were usable when it was reloaded
        let s = seen_with(&[a, last.as_str()], &[], &[]);
        let reloaded = s.plan(&st(&[a]), false, &list, now).given;
        assert_eq!(reloaded, st(&[a, last.as_str()]));
        // later the whole list is usable: the last entry falls outside the first 12
        let alls: Vec<&str> = list.iter().map(String::as_str).collect();
        let s = seen_with(&[&[a][..], &alls].concat(), &[], &[]);
        let v = view(&s, &st(&[a]), false, &list, Some(&reloaded), true, now);
        assert!(!v.load.given.contains(&last));
        assert_eq!(v.held.unwrap().need(), Reload::Keep);
    }

    /// 3.6: with `ran` false (every handle at start-up), a 0.8.0 run reloads nothing new except a
    /// handle with nothing that may still work, when a newly added list entry is the only usable
    /// one (then through upkeep: 4 a pass, bitfield kept). 6b's `held`, `session` and public set
    /// are written out here and compared over every (what the run knows, stored, private, handle)
    /// below; every difference must be that exception.
    #[test]
    fn the_first_start_reloads_nothing_new() {
        let old_public: HashSet<String> = FALLBACK
            .iter()
            .chain(&FALLBACK_SKIPPED)
            .map(|t| norm(t))
            .collect();
        let old_fallback = |t: &str| old_public.contains(&norm(t));
        let old_session = |s: &Seen, stored: &[String], private: bool| {
            let own = s.usable(stored);
            if private || !own.is_empty() {
                return (own, false);
            }
            let fb = s.usable(&FALLBACK.map(String::from));
            let only = !fb.is_empty();
            (fb, only)
        };
        let old_need = |s: &Seen, handle: &[String], stored: &[String], private: bool| {
            let (given, fallback) = old_session(s, stored, private);
            let k = s.known();
            let has: HashSet<String> = handle.iter().map(|t| norm(t)).collect();
            let lacks = given.iter().any(|t| !has.contains(&norm(t)));
            Held {
                refused: has.iter().any(|t| k.refused.contains(t)),
                lacks_own: lacks && !fallback,
                lacks_public: lacks && fallback,
                may_work: handle.iter().any(|t| {
                    let n = norm(t);
                    (!old_fallback(t) && !k.refused.contains(&n)) || k.usable.contains(&n)
                }),
                public_due: false,
            }
            .need()
        };
        let a = "udp://tracker.example.org:1337/announce";
        let b = "http://other.example.org:80/announce";
        let lan = "http://nas.example.org:80/announce";
        let hop = PUBLIC_MORE[0];
        let up = "UDP://tracker.opentrackr.org:1337/announce";
        let fbs: Vec<&str> = FALLBACK.to_vec();
        let all: Vec<String> = public_list();
        let alls: Vec<&str> = all.iter().map(String::as_str).collect();
        fn cat<'a>(l: &[&[&'a str]]) -> Vec<&'a str> {
            l.concat()
        }
        let seens = [
            seen_with(&[], &[], &[]),
            seen_with(&[a], &[], &[]),
            seen_with(&[], &[a], &[]),
            seen_with(&[], &[], &[a]),
            seen_with(&fbs, &[], &[]),
            seen_with(&cat(&[&fbs, &[a]]), &[], &[]),
            seen_with(&fbs, &[a], &[]),
            seen_with(&fbs, &[], &[a, lan]),
            seen_with(&alls, &[], &[]),
            seen_with(&cat(&[&alls, &[a, b]]), &[], &[]),
            seen_with(&fbs, &[hop], &[]),
            seen_with(&alls[1..], &[], &[alls[0]]),
            seen_with(&[b], &[a], &[lan]),
            seen_with(&cat(&[&alls, &[b]]), &[a, up], &[lan]),
            seen_with(&alls[FALLBACK.len()..], &fbs, &[]),
        ];
        let storeds = [
            vec![],
            st(&[a]),
            st(&[a, b]),
            st(&[hop]),
            st(&[a, hop]),
            st(&[b, lan]),
            st(&[up]),
            st(&[FALLBACK[0]]),
        ];
        let old_list: Vec<String> = FALLBACK
            .iter()
            .chain(&FALLBACK_SKIPPED)
            .map(|t| t.to_string())
            .collect();
        let now = Instant::now();
        let (mut rows, mut kept, mut gains, mut excepted) = (0, 0, 0, 0);
        for s in &seens {
            for stored in &storeds {
                for private in [false, true] {
                    let handles = [
                        old_session(s, stored, private).0,
                        vec![],
                        old_list.clone(),
                        stored.clone(),
                        stored.iter().take(1).cloned().collect(),
                        old_list[..2].to_vec(),
                        FALLBACK.map(String::from).to_vec(),
                    ];
                    for handle in &handles {
                        let old = old_need(s, handle, stored, private);
                        let v = view(s, stored, private, &all, Some(handle), false, now);
                        let held = v.held.unwrap();
                        let new = held.need();
                        let row = format!("{stored:?} private={private} {handle:?}");
                        if new != old {
                            // the one exception: nothing on the handle may still work and a
                            // newly added list entry is the only usable tracker
                            assert_eq!((old, new), (Reload::Keep, Reload::Gain), "{row}");
                            assert!(!held.may_work && held.lacks_public, "{row}");
                            assert!(!held.lacks_own && !held.refused, "{row}");
                            excepted += 1;
                        }
                        rows += 1;
                        kept += usize::from(new == Reload::Keep);
                        gains += usize::from(new == Reload::Gain);
                    }
                }
            }
        }
        assert_eq!(rows, seens.len() * storeds.len() * 2 * 7);
        assert!(
            kept > 0 && gains > 0 && kept + gains < rows,
            "every outcome met"
        );
        assert!(excepted > 0, "the exception is met");
    }

    #[test]
    fn ask_first_table() {
        let own = "udp://tracker.example.org:1337/announce";
        let silent = "udp://silent.example.org:6969/announce";
        let public = public_list();
        // past RETRY from every check `seen_with` records below
        let later = Instant::now() + RETRY + Duration::from_secs(60);
        let fbs: Vec<&str> = FALLBACK.to_vec();
        // (own usable, public usable known, private) -> public names asked first
        for own_usable in [false, true] {
            for public_usable in [false, true] {
                for private in [false, true] {
                    let mut usable: Vec<&str> = vec![];
                    if own_usable {
                        usable.push(own);
                    }
                    if public_usable {
                        usable.extend(&fbs);
                    }
                    // the rest of the public list, and one stored name, silent long ago
                    let silents: Vec<&str> = std::iter::once(silent)
                        .chain(PUBLIC_MORE)
                        .chain(if public_usable { vec![] } else { fbs.clone() })
                        .collect();
                    let s = seen_with(&usable, &silents, &[]);
                    let stored = st(&[own, silent]);
                    let first = s.ask_first(&stored, private, &public, later);
                    let waits = !private && !own_usable && !public_usable;
                    let row = format!("own={own_usable} public={public_usable} private={private}");
                    assert_eq!(
                        s.must_wait_for_public(&stored, private, &public),
                        waits,
                        "{row}"
                    );
                    // its own unchecked ones always
                    assert!(first.contains(&silent.to_string()), "{row}");
                    assert_eq!(first.iter().any(|t| is_fallback(t)), waits, "{row}");
                    // the background queue (`plan`) has the public ones whenever not private
                    let plan = s.plan(&stored, private, &public, later);
                    assert_eq!(plan.ask.iter().any(|t| is_fallback(t)), !private, "{row}");
                    assert!(first.iter().all(|t| plan.ask.contains(t)), "{row}");
                }
            }
        }
    }

    /// 6.3: a play of a torrent with a usable tracker of its own never waits for a public name (a
    /// silent one costs the whole deadline, and is asked again every `RETRY`).
    #[tokio::test]
    async fn a_play_does_not_wait_for_a_silent_public_name() {
        let own = vec!["udp://tracker.example.org:1337/announce".to_string()];
        let seen = std::sync::Mutex::new(fallback_checked("none"));
        let t0 = Instant::now();
        let d = decide_trackers(&own, &resolved(), &|_| false);
        seen.lock().unwrap().record(&own, &d, t0);
        // the public names that did not answer are due again
        let later = t0 + RETRY + Duration::from_secs(1);
        assert!(seen
            .lock()
            .unwrap()
            .plan(&own, false, &public_list(), later)
            .ask
            .iter()
            .any(|t| is_fallback(t)));
        let mut asked: Vec<String> = Vec::new();
        learn_for_load(&seen, &own, false, later, |l| {
            asked = l.concat();
            async move { each(&l, &resolved()) }
        })
        .await;
        assert!(asked.is_empty(), "{asked:?}");
    }

    #[test]
    fn public_in_use_table() {
        let own = "udp://tracker.example.org:1337/announce";
        let fb = FALLBACK[0];
        let hop = PUBLIC_MORE[0];
        let skipped = FALLBACK_SKIPPED[0];
        // (handle, stored) -> (public_in_use, fallback_in_use)
        let rows: [(&[&str], &[&str], bool, bool); 9] = [
            (&[], &[], false, false),
            (&[own], &[own], false, false),
            (&[own, fb], &[own], true, false),
            (&[fb], &[], true, true),
            (&[hop], &[], true, true),
            (&[own, skipped], &[own], true, false),
            // its own tracker spelt like a public one is its own
            (&[fb], &[fb], false, false),
            (&[hop, fb], &[hop], true, false),
            (&[own, hop], &[own, hop], false, false),
        ];
        for (handle, stored, any, only) in rows {
            let row = format!("{handle:?} {stored:?}");
            assert_eq!(public_in_use(&st(handle), &st(stored)), any, "{row}");
            assert_eq!(fallback_in_use(&st(handle), &st(stored)), only, "{row}");
        }
    }

    /// The bridge adds no http(s) tracker by its own choice: librqbit follows an http(s) tracker's
    /// redirects to any address without a check. A torrent's own http trackers are unchanged.
    #[test]
    fn the_built_in_public_list_is_udp_only() {
        let every: Vec<&str> = FALLBACK
            .iter()
            .chain(&FALLBACK_SKIPPED)
            .chain(&PUBLIC_MORE)
            .copied()
            .collect();
        let not_udp: Vec<&&str> = every.iter().filter(|t| !t.starts_with("udp://")).collect();
        assert!(not_udp.is_empty(), "{not_udp:?}");
        assert!(public_list().iter().all(|t| t.starts_with("udp://")));
    }

    #[test]
    fn the_public_list_fits_one_decision() {
        let list = public_list();
        assert!(list.len() <= crate::netguard::MAX_TRACKERS);
        assert_eq!(list.len(), FALLBACK.len() + PUBLIC_MORE.len());
        assert_eq!(list[..FALLBACK.len()], FALLBACK.map(String::from));
        let mut once = HashSet::new();
        for t in &list {
            assert!(tracker_target(t).is_ok(), "{t}");
            assert!(crate::netguard::tracker_shareable(t), "{t}");
            assert!(is_fallback(t), "{t}");
            assert!(once.insert(norm(t)), "{t} twice");
        }
        // one check of the list as one decision keeps every entry
        let d = decide_trackers(&list, &answering(&list, [93, 184, 216, 34]), &|_| false);
        assert_eq!(d.usable, list);
        assert_eq!(d.over, 0);
    }

    /// `view`: what a load gives and leaves to ask, and how a loaded handle compares.
    #[test]
    fn view_table() {
        let a = "udp://tracker.example.org:1337/announce";
        let b = "http://other.example.org:80/announce";
        let lan = "http://nas.example.org:80/announce";
        let fb = public_list();
        let fbs: Vec<&str> = FALLBACK.to_vec();
        let now = Instant::now();
        let seen = seen_with(&[&[a, b][..], &fbs].concat(), &[], &[lan]);
        let v = |stored: &[&str], private: bool, handle: Option<Vec<String>>| {
            view(
                &seen,
                &st(stored),
                private,
                &fb,
                handle.as_deref(),
                false,
                now,
            )
        };
        let need = |v: View| v.held.map(Held::need);
        // not loaded: the plan, nothing held
        let x = v(&[a, b], false, None);
        assert_eq!(x.load, seen.plan(&st(&[a, b]), false, &fb, now));
        assert_eq!(x.held, None);
        // loaded with exactly what a load gives
        assert_eq!(
            need(v(&[a, b], false, Some(st(&[a, b])))),
            Some(Reload::Keep)
        );
        // holding a refused tracker
        let x = v(&[a, lan], false, Some(st(&[a, lan])));
        assert!(x.held.unwrap().refused);
        assert_eq!(need(x), Some(Reload::Refused));
        // lacking a usable tracker of its own (0.8.0: and the public ones a load gives beside it)
        let x = v(&[a, b], false, Some(st(&[a])));
        assert_eq!(x.held, Some(hd(false, true, true, true)));
        assert_eq!((x.load.own, x.load.given.len()), (2, 2 + FALLBACK.len()));
        // the fallback while its own is silent
        let s2 = seen_with(&fbs, &[a], &[]);
        let usable_fb: Vec<String> = FALLBACK.map(String::from).to_vec();
        let x = view(&s2, &st(&[a]), false, &fb, Some(&usable_fb), false, now);
        assert!(x.load.fallback && x.load.given == usable_fb && x.load.own == 0);
        assert_eq!(x.held, Some(hd(false, false, false, true)));
        // holding nothing: what a load gives is a gain, own or public
        assert_eq!(need(v(&[a], false, Some(vec![]))), Some(Reload::Gain));
        let x = v(&[], false, Some(vec![]));
        assert_eq!(x.held, Some(hd(false, false, true, false)));
        assert_eq!(need(x), Some(Reload::Gain));
        // private with no usable tracker of its own: nothing given, no public tracker asked
        let s3 = seen_with(&[], &[a], &[]);
        let x = view(&s3, &st(&[a]), true, &fb, Some(&st(&[a])), false, now);
        assert!(x.load.given.is_empty() && !x.load.fallback);
        assert!(!x.load.ask.iter().any(|t| is_fallback(t)));
        assert_eq!(x.held, Some(hd(false, false, false, true)));
    }

    fn fallback_checked(private: &str) -> Seen {
        // Every fallback name answers public except `private`, which answers a LAN address.
        let a = |s: &str| s.parse::<SocketAddr>().unwrap();
        let resolved: HashMap<TrackerTarget, Vec<SocketAddr>> = FALLBACK
            .iter()
            .map(|t| {
                let n = tracker_target(t).unwrap();
                let ip = if *t == private {
                    "192.168.1.9:1"
                } else {
                    "93.184.216.34:1"
                };
                (n, vec![a(ip)])
            })
            .collect();
        let list = public_list();
        let mut seen = Seen::default();
        let d = decide_trackers(&list, &resolved, &|_| false);
        seen.record(&list, &d, Instant::now());
        seen
    }

    #[test]
    fn a_torrent_with_no_usable_tracker_of_its_own_gets_the_checked_fallback() {
        let private = FALLBACK[3];
        let mut seen = fallback_checked(private);
        // None stored: the fallback, without the one whose name answered a private address.
        let (given, fb) = seen.session(&[], false, &public_list());
        assert!(fb);
        assert_eq!(given, seen.usable(&public_list()));
        assert_eq!(given.len(), FALLBACK.len() - 1);
        assert!(
            !given.iter().any(|t| t == private),
            "a refused name is never in it"
        );
        // Stored ones not usable (refused, or not checked yet): still the fallback.
        let own = vec!["udp://tracker.example.org:1337/announce".to_string()];
        assert!(seen.session(&own, false, &public_list()).1);
        // Once one of its own is usable: its own first, the public ones beside it, and it no
        // longer has only public ones (0.8.0; before, its own alone).
        let d = decide_trackers(&own, &resolved(), &|_| false);
        seen.record(&own, &d, Instant::now());
        let (given, only_public) = seen.session(&own, false, &public_list());
        assert!(!only_public);
        assert_eq!(given[..1], own);
        assert_eq!(given[1..], seen.usable(&public_list()));
        // Nothing usable anywhere (offline): nothing, and no fallback claimed.
        assert_eq!(with_fallback(vec![], vec![]), (vec![], false));
        assert_eq!(
            Seen::default().session(&[], false, &public_list()),
            (vec![], false)
        );
    }

    /// 0.8.0: a torrent that is not private announces to its own usable trackers and the public
    /// list together (before, the public list only when none of its own was usable).
    #[test]
    fn a_torrent_with_its_own_trackers_gets_the_public_ones_too() {
        let mut seen = fallback_checked("none");
        let own = vec!["udp://tracker.example.org:1337/announce".to_string()];
        let d = decide_trackers(&own, &resolved(), &|_| false);
        seen.record(&own, &d, Instant::now());
        let (given, only_public) = seen.session(&own, false, &public_list());
        assert!(!only_public);
        assert_eq!(given[..1], own);
        assert_eq!(given[1..], seen.usable(&public_list()));
        assert!(given.len() > 1 + FALLBACK.len() - 1);
    }

    #[test]
    fn a_private_torrent_never_gets_the_public_fallback() {
        // Its own tracker on the LAN (refused) or silent at load; the fallback all usable.
        let mut seen = fallback_checked("none");
        let own = vec!["http://192.168.1.20:2710/announce".to_string()];
        let d = decide_trackers(&own, &HashMap::new(), &|_| false);
        seen.record(&own, &d, Instant::now());
        assert!(
            seen.session(&own, false, &public_list()).1,
            "a public torrent does get it"
        );
        assert_eq!(seen.session(&own, true, &public_list()), (vec![], false));
        let l = seen.plan(&own, true, &public_list(), Instant::now());
        assert!(l.given.is_empty() && !l.fallback);
        assert!(!l.ask.iter().any(|t| is_fallback(t)));
        // Its own usable (0.8.0, the union): still its own only, by every path.
        let mine = vec!["udp://tracker.example.org:1337/announce".to_string()];
        let d = decide_trackers(&mine, &resolved(), &|_| false);
        seen.record(&mine, &d, Instant::now());
        assert!(seen.session(&mine, false, &public_list()).0.len() > 1);
        assert_eq!(
            seen.session(&mine, true, &public_list()),
            (mine.clone(), false)
        );
        let later = Instant::now() + RETRY;
        for stored in [&mine, &own] {
            let l = seen.plan(stored, true, &public_list(), later);
            assert!(!l.given.iter().any(|t| is_fallback(t)));
            assert!(!l.ask.iter().any(|t| is_fallback(t)));
            assert_eq!(l.own, l.given.len());
            let first = seen.ask_first(stored, true, &public_list(), later);
            assert!(!first.iter().any(|t| is_fallback(t)));
            assert!(!seen.must_wait_for_public(stored, true, &public_list()));
        }
        // with nothing at all known either
        let none = Seen::default();
        assert!(!none.must_wait_for_public(&[], true, &public_list()));
        assert!(none.ask_first(&[], true, &public_list(), later).is_empty());
        let v = view(&none, &[], true, &public_list(), Some(&[]), true, later);
        assert_eq!(v.held.map(Held::need), Some(Reload::Keep));
    }

    #[test]
    fn a_pass_answered_by_a_portal_is_checked_again() {
        // Every name answered a private address (a captive portal, DNS hijacked at start): all
        // refused, none silent, and still due for a recheck.
        let a = |s: &str| s.parse::<SocketAddr>().unwrap();
        let own = vec!["udp://tracker.example.org:1337/announce".to_string()];
        let mut seen = Seen::default();
        for l in [own.clone(), public_list()] {
            let r: HashMap<_, _> = l
                .iter()
                .map(|t| (tracker_target(t).unwrap(), vec![a("10.9.9.9:1")]))
                .collect();
            let d = decide_trackers(&l, &r, &|_| false);
            seen.record(&l, &d, Instant::now());
        }
        assert_eq!(seen.session(&own, false, &public_list()), (vec![], false));
        assert!(!seen.any_skipped());
        assert!(seen.recheck_due());
        // A tracker refused for its form only never needs it.
        let mut seen = Seen::default();
        let bad = vec!["wss://tracker.example.org/announce".to_string()];
        let d = decide_trackers(&bad, &HashMap::new(), &|_| false);
        seen.record(&bad, &d, Instant::now());
        assert!(!seen.recheck_due());
    }

    #[tokio::test]
    async fn a_load_resolves_nothing_and_what_it_lacks_is_learned_later() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let calls = AtomicUsize::new(0);
        let seen = std::sync::Mutex::new(Seen::default());
        let own = vec!["udp://tracker.example.org:1337/announce".to_string()];
        let ops = tokio::sync::Mutex::new(());
        // Under the lock a load only plans: nothing known yet, so the fallback is not usable
        // either, and both are left to ask.
        let plan = {
            let _g = ops.lock().await;
            seen.lock()
                .unwrap()
                .plan(&own, false, &public_list(), Instant::now())
        };
        assert_eq!(
            calls.load(Ordering::SeqCst),
            0,
            "no resolver call under the lock"
        );
        assert!(plan.given.is_empty());
        assert_eq!(plan.ask.len(), 1 + public_list().len());
        // Away from the lock, the fake resolver answers; the next plan has the torrent's own.
        learn(&seen, plan.ask, |l| {
            calls.fetch_add(1, Ordering::SeqCst);
            async move { each(&l, &resolved()) }
        })
        .await;
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        let again = seen
            .lock()
            .unwrap()
            .plan(&own, false, &public_list(), Instant::now());
        assert_eq!((again.given, again.fallback), (own.clone(), false));
        assert!(again.ask.is_empty());
    }

    #[tokio::test]
    async fn a_play_after_a_start_with_no_network_gets_its_tracker() {
        // The start-up pass found nothing (silent); the network is back after RETRY.
        let own = vec!["udp://tracker.example.org:1337/announce".to_string()];
        let seen = std::sync::Mutex::new(Seen::default());
        let t0 = Instant::now();
        let d = decide_trackers(&own, &HashMap::new(), &|_| false);
        seen.lock().unwrap().record(&own, &d, t0);
        let later = t0 + RETRY + Duration::from_secs(1);
        let plan = seen
            .lock()
            .unwrap()
            .plan(&own, false, &public_list(), later);
        assert!(plan.given.is_empty() && plan.ask.contains(&own[0]));
        // The play route checks what the load lacks first (one check, before the lock) ...
        let mut calls = 0;
        learn_for_load(&seen, &own, false, later, |l| {
            calls += 1;
            async move { each(&l, &resolved()) }
        })
        .await;
        assert_eq!(calls, 1);
        // ... and the load then gives librqbit the tracker.
        let plan = seen
            .lock()
            .unwrap()
            .plan(&own, false, &public_list(), later);
        assert_eq!(plan.given, own);
    }

    #[tokio::test]
    async fn resume_all_after_a_start_with_no_network_checks_every_torrent_in_one_pass() {
        let a = "udp://tracker.example.org:1337/announce".to_string();
        let b = "http://other.example.org:80/announce".to_string();
        let loads = vec![
            (vec![a.clone()], false),
            // shares `a` with the first: asked once
            (vec![b.clone(), a.clone()], false),
            // none of its own: the fallback is asked, once
            (vec![], false),
            (vec![], false),
        ];
        let seen = std::sync::Mutex::new(Seen::default());
        let t0 = Instant::now();
        let silent: Vec<String> = [a.clone(), b.clone()]
            .into_iter()
            .chain(public_list())
            .collect();
        let d = decide_trackers(&silent, &HashMap::new(), &|_| false);
        seen.lock().unwrap().record(&silent, &d, t0);
        let later = t0 + RETRY + Duration::from_secs(1);
        for (s, p) in &loads {
            assert!(seen
                .lock()
                .unwrap()
                .plan(s, *p, &public_list(), later)
                .given
                .is_empty());
        }
        let mut all = resolved();
        let pub_addr = |p: u16| vec![SocketAddr::from(([93, 184, 216, 34], p))];
        all.insert(
            TrackerTarget::Name("other.example.org".into(), 80),
            pub_addr(80),
        );
        for t in public_list() {
            if let Ok(TrackerTarget::Name(h, p)) = tracker_target(&t) {
                all.insert(TrackerTarget::Name(h, p), pub_addr(p));
            }
        }
        let mut calls = 0;
        let mut asked: Vec<String> = Vec::new();
        let checked = learn_for_loads(&seen, &loads, later, |lists| {
            calls += 1;
            asked = lists.iter().flatten().cloned().collect();
            let all = all.clone();
            async move {
                lists
                    .iter()
                    .map(|l| decide_trackers(l, &all, &|_| false))
                    .collect()
            }
        })
        .await;
        assert!(
            checked,
            "the caller wakes upkeep for already loaded torrents"
        );
        // One check in all (one deadline), every tracker in it once.
        assert_eq!(calls, 1);
        let mut distinct = asked.clone();
        distinct.sort();
        distinct.dedup();
        assert_eq!(distinct.len(), asked.len());
        assert_eq!(asked.len(), 2 + public_list().len());
        // Every load now gives librqbit its trackers and up to 12 public ones (0.8.0: beside its
        // own too), only those to the ones with none.
        {
            let s = seen.lock().unwrap();
            let public = &public_list()[..PUBLIC_PER_TORRENT];
            let p0 = s.plan(&loads[0].0, false, &public_list(), later);
            assert_eq!((p0.given[..1].to_vec(), p0.own), (vec![a.clone()], 1));
            assert_eq!(p0.given[1..], *public);
            let p1 = s.plan(&loads[1].0, false, &public_list(), later);
            assert_eq!(p1.given[..2], [b, a]);
            assert_eq!(p1.given[2..], *public);
            let fb = s.plan(&[], false, &public_list(), later);
            assert!(fb.fallback && fb.given == public);
        }
        // Nothing left to ask: a second resume checks nothing.
        let mut again = 0;
        let checked = learn_for_loads(&seen, &loads, later, |_| {
            again += 1;
            async { Vec::new() }
        })
        .await;
        assert_eq!((again, checked), (0, false));
    }

    #[tokio::test]
    async fn resume_all_never_asks_more_names_than_one_pass_looks_up() {
        // 20 torrents of 32 trackers each: 640 in all, past MAX_NAMES.
        let loads: Vec<(Vec<String>, bool)> = (0..20)
            .map(|i| {
                let l = (0..32)
                    .map(|j| format!("udp://t{i}-{j}.example.org:6969/announce"))
                    .collect();
                (l, false)
            })
            .collect();
        let seen = std::sync::Mutex::new(Seen::default());
        let now = Instant::now();
        let mut asked: Vec<String> = Vec::new();
        learn_for_loads(&seen, &loads, now, |lists| {
            asked = lists.iter().flatten().cloned().collect();
            async move {
                lists
                    .iter()
                    .map(|l| decide_trackers(l, &HashMap::new(), &|_| false))
                    .collect()
            }
        })
        .await;
        assert!(asked.len() <= MAX_NAMES && asked.len() > MAX_NAMES - 2 * 32);
        // A torrent left out is not marked silent: its own load still asks all of it.
        let s = seen.lock().unwrap();
        let last = &loads[19].0;
        assert!(!asked.contains(&last[0]));
        // (The fallback was asked for the others, so it waits RETRY like their own.)
        assert_eq!(s.plan(last, false, &public_list(), now).ask, *last);
        // One that was asked waits RETRY like any silent tracker.
        assert!(s
            .plan(&loads[0].0, false, &public_list(), now)
            .ask
            .is_empty());
    }

    /// The whole tracker reload policy, one row per (where, run state, need, other readers): 90
    /// rows. Each `(at, run)` line gives the answer for `Keep`, `Refused`, `Gain`, each without and
    /// with another reader. Pinned on the code before `action` (PR 6b's first commit: start-up
    /// was `reload_at_start`, upkeep `pick_reloads` and `pause`'s wake for anything but `Keep`,
    /// before a start the paused flag the stream path read and `reload_refused`'s own rule).
    #[test]
    fn action_table() {
        use crate::store::Run;
        // `Reload` here is the answer; the need is `super::Reload`
        use Act::{Later, Leave, Reload};
        use At::*;
        let ct = Run::Checking { will_run: true };
        let cf = Run::Checking { will_run: false };
        let p = Run::Paused;
        let l = Run::Live;
        let e = Run::Errored;
        #[rustfmt::skip]
        let lines: [(At, Run, [Act; 6]); 20] = [
            //                  Keep            Refused          Gain
            (Start, ct,       [Leave, Leave, Reload, Reload, Leave, Leave]),
            (Start, cf,       [Leave, Leave, Leave, Leave, Leave, Leave]),
            (Start, p,        [Leave, Leave, Leave, Leave, Leave, Leave]),
            (Start, l,        [Leave, Leave, Reload, Reload, Leave, Leave]),
            (Start, e,        [Leave, Leave, Leave, Leave, Leave, Leave]),
            (BeforeStart, ct, [Leave, Leave, Leave, Leave, Leave, Leave]),
            (BeforeStart, cf, [Leave, Leave, Reload, Leave, Leave, Leave]),
            (BeforeStart, p,  [Leave, Leave, Reload, Leave, Leave, Leave]),
            (BeforeStart, l,  [Leave, Leave, Leave, Leave, Leave, Leave]),
            (BeforeStart, e,  [Leave, Leave, Leave, Leave, Leave, Leave]),
            (Upkeep, ct,      [Leave, Leave, Later, Later, Later, Later]),
            (Upkeep, cf,      [Leave, Leave, Later, Later, Later, Later]),
            (Upkeep, p,       [Leave, Leave, Reload, Later, Reload, Later]),
            (Upkeep, l,       [Leave, Leave, Later, Later, Later, Later]),
            (Upkeep, e,       [Leave, Leave, Later, Later, Later, Later]),
            (Opened, ct,      [Leave, Leave, Later, Later, Later, Later]),
            (Opened, cf,      [Leave, Leave, Later, Later, Later, Later]),
            (Opened, p,       [Leave, Leave, Reload, Later, Reload, Later]),
            (Opened, l,       [Leave, Leave, Reload, Later, Reload, Later]),
            (Opened, e,       [Leave, Leave, Later, Later, Later, Later]),
        ];
        let mut n = 0;
        for (at, run, acts) in lines {
            for (k, need) in [
                super::Reload::Keep,
                super::Reload::Refused,
                super::Reload::Gain,
            ]
            .into_iter()
            .enumerate()
            {
                for (j, readers) in [false, true].into_iter().enumerate() {
                    let row = format!("{at:?} {run:?} {need:?} readers={readers}");
                    assert_eq!(action(need, run, readers, at), acts[k * 2 + j], "{row}");
                    n += 1;
                }
            }
        }
        assert_eq!(n, 120);
    }

    /// Every name of `list` answers `ip`.
    fn answering(list: &[String], ip: [u8; 4]) -> HashMap<TrackerTarget, Vec<SocketAddr>> {
        list.iter()
            .filter_map(|t| match tracker_target(t) {
                Ok(n @ TrackerTarget::Name(_, p)) => Some((n, vec![SocketAddr::from((ip, p))])),
                _ => None,
            })
            .collect()
    }

    fn many(prefix: &str, n: usize) -> Vec<String> {
        (0..n)
            .map(|i| format!("udp://{prefix}{i}.example.org:6969/announce"))
            .collect()
    }

    /// A fake `filter_many`: each list decided against `resolved`.
    fn each(
        lists: &[Vec<String>],
        resolved: &HashMap<TrackerTarget, Vec<SocketAddr>>,
    ) -> Vec<TrackerDecision> {
        lists
            .iter()
            .map(|l| decide_trackers(l, resolved, &|_| false))
            .collect()
    }

    /// Is `t` known to this run (usable, or waiting after a check)?
    fn checked(seen: &Seen, t: &str) -> bool {
        seen.usable.contains(t) || seen.waiting.contains_key(t)
    }

    /// Bug: one check of more than `MAX_TRACKERS` asks dropped the rest (the cap of one decision),
    /// and they were left never checked, so nothing asked them again.
    #[tokio::test]
    async fn asks_past_32_are_all_checked() {
        let ask = many("t", 40);
        let all = answering(&ask, [93, 184, 216, 34]);
        let seen = std::sync::Mutex::new(Seen::default());
        let mut calls = 0;
        let mut sizes = Vec::new();
        let left = learn(&seen, ask.clone(), |l| {
            calls += 1;
            sizes = l.iter().map(Vec::len).collect();
            let all = all.clone();
            async move { each(&l, &all) }
        })
        .await;
        assert_eq!(calls, 1, "one check, one deadline");
        assert_eq!(sizes, [32, 8], "lists no decision caps");
        assert!(left.is_empty());
        let s = seen.lock().unwrap();
        let unknown: Vec<&String> = ask.iter().filter(|t| !checked(&s, t)).collect();
        assert!(unknown.is_empty(), "never checked: {unknown:?}");
        assert_eq!(s.usable(&ask), ask);
    }

    /// Bug: a load's asks are its own unchecked trackers (up to 32) and then the public list: with
    /// 32 of its own, the public ones fell off, and when its own then proved unusable it got none.
    #[tokio::test]
    async fn a_load_with_32_trackers_still_learns_the_fallback() {
        let own = many("own", crate::netguard::MAX_TRACKERS);
        let mut all = answering(&own, [10, 1, 2, 3]);
        all.extend(answering(&public_list(), [93, 184, 216, 34]));
        let seen = std::sync::Mutex::new(Seen::default());
        let now = Instant::now();
        learn_for_load(&seen, &own, false, now, |l| {
            let all = all.clone();
            async move { each(&l, &all) }
        })
        .await;
        let plan = seen.lock().unwrap().plan(&own, false, &public_list(), now);
        assert!(plan.fallback);
        assert_eq!(plan.given, public_list()[..PUBLIC_PER_TORRENT]);
    }

    /// One round asks at most `MAX_NAMES` (a resolution pass looks up no more); the rest are left
    /// for the next round, unrecorded: not marked silent without having been looked up.
    #[tokio::test]
    async fn asks_past_one_round_come_back() {
        let ask = many("r", 600);
        let all = answering(&ask, [93, 184, 216, 34]);
        let seen = std::sync::Mutex::new(Seen::default());
        let mut asked: Vec<String> = Vec::new();
        let left = learn(&seen, ask.clone(), |l| {
            asked = l.concat();
            let all = all.clone();
            async move { each(&l, &all) }
        })
        .await;
        assert_eq!(left, ask[MAX_NAMES..], "the 88 left, in order");
        assert_eq!(asked.len(), MAX_NAMES);
        assert_eq!(asked, ask[..MAX_NAMES]);
        let s = seen.lock().unwrap();
        assert!(ask[..MAX_NAMES].iter().all(|t| s.usable.contains(t)));
        assert!(ask[MAX_NAMES..].iter().all(|t| !checked(&s, t)));
    }

    #[test]
    fn batches_table() {
        let sizes = |n: usize| {
            let (lists, rest) = batches(many("b", n));
            (lists.iter().map(Vec::len).collect::<Vec<_>>(), rest.len())
        };
        assert_eq!(sizes(0), (vec![], 0));
        assert_eq!(sizes(1), (vec![1], 0));
        assert_eq!(sizes(32), (vec![32], 0));
        assert_eq!(sizes(33), (vec![32, 1], 0));
        assert_eq!(sizes(39), (vec![32, 7], 0));
        assert_eq!(sizes(512), (vec![32; 16], 0));
        assert_eq!(sizes(513), (vec![32; 16], 1));
        assert_eq!(sizes(1100), (vec![32; 16], 588));
        // duplicates dropped, the first place kept; every list in the order asked
        let x = many("b", 3);
        let ask = vec![
            x[2].clone(),
            x[0].clone(),
            x[2].clone(),
            x[1].clone(),
            x[0].clone(),
        ];
        assert_eq!(
            batches(ask),
            (vec![vec![x[2].clone(), x[0].clone(), x[1].clone()]], vec![])
        );
        let all = many("b", 1100);
        let (lists, rest) = batches(all.clone());
        assert_eq!(lists.concat(), all[..MAX_NAMES]);
        assert_eq!(rest, all[MAX_NAMES..]);
    }

    #[test]
    fn tracker_sets_compare_as_parsed_urls() {
        assert!(same_set(
            &["http://t.example.org".into()],
            &["http://t.example.org/".into()]
        ));
        assert!(!same_set(
            &[
                "http://t.example.org/".into(),
                "udp://x.example.org:1".into()
            ],
            &["http://t.example.org/".into()]
        ));
    }

    #[tokio::test]
    async fn closed_tracker_names_are_not_asked() {
        use crate::egress::names::tests::{Stuck, ASKED};
        let asked = Stuck::new(ASKED);
        let gate = Gate::direct(&Default::default());
        let list = [vec![format!("udp://t{ASKED}:1337/announce")]];
        gate.stop(true);
        let (got, answered) = filter_many(&gate, &list).await;
        assert!(!answered);
        assert_eq!((got[0].refused, got[0].skipped), (0, 1), "kept for later");
        assert_eq!(asked.count(), 0);
        // the same one with the gate open
        gate.stop(false);
        let wait = Duration::from_millis(500);
        let _ = tokio::time::timeout(wait, filter_many(&gate, &list)).await;
        assert_eq!(asked.count(), 1);
    }

    /// A lookup nobody waits for any more (a client that left, the deadline, the end of a bridge in
    /// its app) keeps its place until the system answers: silent names cannot pile up threads.
    #[test]
    fn abandoned_lookups_keep_their_places() {
        use crate::egress::names::{
            self,
            tests::{Stuck, HANGS},
        };
        let gate = Gate::direct(&Default::default());
        const PLACES: usize = 40;
        let stuck = Stuck::new(HANGS);
        let places = Arc::new(tokio::sync::Semaphore::new(PLACES));
        let run = |n: usize, wait: Duration| {
            let list: Vec<String> = (0..30)
                .map(|i| format!("udp://t{n}-{i}{HANGS}:1337/announce"))
                .collect();
            let rt = tokio::runtime::Runtime::new().unwrap();
            let got = rt.block_on(async {
                let all = resolve_in(&gate, places.clone(), [list.as_slice()]);
                tokio::time::timeout(wait, all).await
            });
            rt.shutdown_background();
            got
        };
        for n in 0..5 {
            assert!(run(n, Duration::from_millis(300)).is_err(), "dropped");
        }
        let t = Instant::now();
        assert_eq!(run(5, DEADLINE * 10), Ok(HashMap::new()), "its own end");
        assert!(
            t.elapsed() < DEADLINE * 3,
            "places are waited for within it"
        );
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!((stuck.count(), places.available_permits()), (PLACES, 0));
        drop(stuck);
        let t = Instant::now();
        while places.available_permits() < PLACES {
            assert!(t.elapsed() < Duration::from_secs(30), "a place is lost");
            std::thread::sleep(Duration::from_millis(5));
        }
        let rt = tokio::runtime::Runtime::new().unwrap();
        let again = rt.block_on(async {
            let place = places.acquire_owned().await.unwrap();
            names::lookup(place, "localhost", 7).await
        });
        assert!(!again.unwrap().is_empty());
    }

    fn v(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn a_pass_in_which_nothing_answers_is_told_apart() {
        let lists = vec![
            v(&["udp://tracker.example.org:1337/announce"]),
            v(&["udp://other.example.net:6969", "ws://x.example.org/"]),
        ];
        // The start-up pass at login, before the network is up: no name answered. Every name is
        // only skipped (so loads do not ask again at once), and the pass says it was offline.
        let (d, answered) = decide_pass(&lists, &HashMap::new(), &|_| false);
        assert!(!answered);
        assert_eq!(d[0].keep, lists[0]);
        assert!(d.iter().all(|d| d.usable.is_empty()));
        // Answers with no address are no answers either.
        let empty = [(
            TrackerTarget::Name("tracker.example.org".into(), 1337),
            vec![],
        )]
        .into_iter()
        .collect();
        assert!(!decide_pass(&lists, &empty, &|_| false).1);
        // One name answered: the network is up, and the pass decides (the silent one is kept).
        let (d, answered) = decide_pass(&lists, &resolved(), &|_| false);
        assert!(answered);
        assert_eq!(d[0].usable, lists[0]);
        assert_eq!(d[1].keep, lists[1], "stored as given");
        assert!(d[1].usable.is_empty());
        assert_eq!((d[1].skipped, d[1].refused), (1, 1));
        // Lists without names need no network at all.
        let literal = vec![v(&["udp://93.184.216.34:6969"])];
        let (d, answered) = decide_pass(&literal, &HashMap::new(), &|_| false);
        assert!(answered);
        assert_eq!(d[0].usable, literal[0]);
    }

    #[test]
    fn what_a_run_learned_is_used_and_a_skipped_name_is_asked_again_later() {
        let list = v(&[
            "udp://tracker.example.org:1337/announce",
            "udp://silent.example.net:6969",
            "http://evil.example.org:8080/announce",
        ]);
        let t0 = Instant::now();
        let mut seen = Seen::default();
        // Nothing known yet: every one is asked.
        assert_eq!(seen.split(&list, t0), (vec![], list.clone()));
        let d = decide_trackers(&list, &resolved(), &|_| false);
        seen.record(&list, &d, t0);
        assert!(seen.any_skipped());
        assert_eq!(seen.usable(&list), list[..1]);
        // Right after: the usable one is used, the silent and the refused one wait (both stay
        // stored), and both are asked again after RETRY: an answer may change.
        let (use_now, ask) = seen.split(&list, t0 + Duration::from_secs(10));
        assert_eq!(use_now, list[..1]);
        assert!(ask.is_empty());
        let (_, ask) = seen.split(&list, t0 + RETRY);
        assert_eq!(ask, list[1..], "asked again after RETRY");
        // It answers now: usable from then on.
        let answered: HashMap<TrackerTarget, Vec<SocketAddr>> = [(
            TrackerTarget::Name("silent.example.net".into(), 6969),
            vec!["93.184.216.35:6969".parse().unwrap()],
        )]
        .into_iter()
        .collect();
        let d = decide_trackers(&list[1..2], &answered, &|_| false);
        seen.record(&list[1..2], &d, t0 + RETRY);
        assert_eq!(seen.usable(&list), list[..2]);
        assert!(!seen.any_skipped());
        // A later lookup that fails (or is not made) leaves a usable one usable.
        let d = decide_trackers(&list[1..2], &HashMap::new(), &|_| false);
        seen.record(&list[1..2], &d, t0 + RETRY);
        assert_eq!(seen.usable(&list), list[..2]);
        assert!(!seen.any_skipped());
        // A later check that refuses a name takes it out.
        let private: HashMap<TrackerTarget, Vec<SocketAddr>> = [(
            TrackerTarget::Name("silent.example.net".into(), 6969),
            vec!["10.1.2.3:6969".parse().unwrap()],
        )]
        .into_iter()
        .collect();
        let d = decide_trackers(&list[1..2], &private, &|_| false);
        seen.record(&list[1..2], &d, t0 + RETRY);
        assert_eq!(seen.usable(&list), list[..1]);
    }

    /// Bug (PR #67 review): a check that found a refused name merely silent (no answer this time)
    /// turned the refusal into "silent", so `known().refused` lost it and a handle still holding
    /// that tracker was no longer loaded again. A refusal stays until a check finds it usable; it is
    /// still asked again after `RETRY` from the last check.
    #[test]
    fn a_refusal_stays_until_a_check_finds_the_name_usable() {
        let lan = "http://nas.example.org:80/announce";
        let list = st(&[lan]);
        let private: HashMap<TrackerTarget, Vec<SocketAddr>> = [(
            TrackerTarget::Name("nas.example.org".into(), 80),
            vec!["192.168.1.5:80".parse().unwrap()],
        )]
        .into_iter()
        .collect();
        let t0 = Instant::now();
        let mut seen = Seen::default();
        seen.record(&list, &decide_trackers(&list, &private, &|_| false), t0);
        assert!(seen.known().refused.contains(&norm(lan)));
        // asked again after RETRY; this time the name does not answer
        let t1 = t0 + RETRY;
        assert_eq!(seen.split(&list, t1).1, list);
        seen.record(
            &list,
            &decide_trackers(&list, &HashMap::new(), &|_| false),
            t1,
        );
        assert!(
            seen.known().refused.contains(&norm(lan)),
            "still refused after a silent check"
        );
        assert!(!seen.any_skipped());
        assert!(seen.recheck_due());
        assert_eq!(
            held(&seen.known(), &list, &[], &Load::default(), false).need(),
            Reload::Refused
        );
        // not asked again before RETRY from that last check, and asked after it
        assert!(seen.split(&list, t1 + Duration::from_secs(10)).1.is_empty());
        assert_eq!(seen.split(&list, t1 + RETRY).1, list);
        // a check that finds it usable ends the refusal
        let public: HashMap<TrackerTarget, Vec<SocketAddr>> = [(
            TrackerTarget::Name("nas.example.org".into(), 80),
            vec!["93.184.216.40:80".parse().unwrap()],
        )]
        .into_iter()
        .collect();
        seen.record(
            &list,
            &decide_trackers(&list, &public, &|_| false),
            t1 + RETRY,
        );
        assert!(!seen.known().refused.contains(&norm(lan)));
        assert_eq!(seen.usable(&list), list);
    }

    /// Bug (PR #67 review): the check of every stored list looks up at most `MAX_NAMES` names; the
    /// names past that came back silent without a lookup and were recorded as silent (a refusal
    /// among them lost). A name not looked up in a pass is not recorded at all.
    #[tokio::test]
    async fn names_past_one_pass_are_not_recorded() {
        let lists: Vec<Vec<String>> = many("p", 600)
            .chunks(crate::netguard::MAX_TRACKERS)
            .map(<[String]>::to_vec)
            .collect();
        let all: Vec<String> = lists.concat();
        let seen = std::sync::Mutex::new(Seen::default());
        // the last one was refused earlier in the run
        let last = all.last().unwrap().clone();
        let lan = answering(std::slice::from_ref(&last), [10, 0, 0, 7]);
        {
            let one = vec![last.clone()];
            let d = decide_trackers(&one, &lan, &|_| false);
            seen.lock().unwrap().record(&one, &d, Instant::now());
        }
        // a fake `filter_many`: the first MAX_NAMES names answer, the rest are never looked up
        let looked = answering(&all[..MAX_NAMES], [93, 184, 216, 34]);
        learn_all(&seen, &lists, |l| {
            let looked = looked.clone();
            async move { (each(&l, &looked), true) }
        })
        .await;
        let s = seen.lock().unwrap();
        assert_eq!(s.usable(&all[..MAX_NAMES]), all[..MAX_NAMES]);
        let recorded: Vec<&String> = all[MAX_NAMES..all.len() - 1]
            .iter()
            .filter(|t| checked(&s, t))
            .collect();
        assert!(recorded.is_empty(), "recorded unlooked: {recorded:?}");
        assert!(s.known().refused.contains(&norm(&last)), "still refused");
    }

    #[test]
    fn merging_never_loses_a_stored_tracker() {
        let stored = v(&[
            "udp://a.example.org:1337/announce",
            "http://b.example.org/announce",
        ]);
        // A re-add by info-hash only brings nothing: everything stays.
        assert_eq!(merge(&stored, &[]), stored);
        // More trackers are added after the stored ones, a parsed duplicate once.
        assert_eq!(
            merge(
                &stored,
                &v(&["http://b.example.org/announce", "udp://c.example.org:6969"])
            ),
            v(&[
                "udp://a.example.org:1337/announce",
                "http://b.example.org/announce",
                "udp://c.example.org:6969"
            ])
        );
        assert_eq!(merge(&[], &stored), stored);
        // At most MAX_TRACKERS in all, the stored ones first.
        let many: Vec<String> = (0..40)
            .map(|i| format!("udp://t{i}.example.org:6969"))
            .collect();
        let m = merge(&stored, &many);
        assert_eq!(m.len(), crate::netguard::MAX_TRACKERS);
        assert_eq!(m[..2], stored);
    }

    // ---- The fetched list (`tracklist.rs`, 0.8.0) ----

    fn fetched(n: usize) -> Vec<String> {
        (0..n)
            .map(|i| format!("udp://f{i}.example.org:6969/announce"))
            .collect()
    }

    /// A public list of the built-in entries and `n` fetched ones, as `tracklist` composes it.
    fn with_list(n: usize) -> Public {
        Public::with_fetched(&fetched(n), &fetched(n))
    }

    /// 3.8: at most 12 public trackers per torrent, at most 8 of them from the fetched list, in the
    /// list's order (built in first).
    #[test]
    fn at_most_8_of_a_torrents_12_public_trackers_are_fetched() {
        let mine = st(&["udp://tracker.example.org:1337/announce"]);
        let built: Vec<String> = Public::built_in().list().to_vec();
        let p = with_list(20);
        assert_eq!(p.list()[..built.len()], built[..]);
        // every built-in one usable: the first 12 of them, no fetched one
        let (g, _) = with_fallback(mine.clone(), p.list().to_vec());
        assert_eq!(g[1..], built[..PUBLIC_PER_TORRENT]);
        // 3 built-in usable: those, then 8 fetched, not 9
        let usable: Vec<String> = built[..3].iter().cloned().chain(fetched(20)).collect();
        let (g, _) = with_fallback(mine.clone(), usable);
        assert_eq!(g.len(), 1 + 3 + FETCHED_PER_TORRENT);
        assert_eq!(g[4..], fetched(FETCHED_PER_TORRENT)[..]);
        // 5 built-in usable: 5 + 7 fetched fill the 12
        let usable: Vec<String> = built[..5].iter().cloned().chain(fetched(20)).collect();
        let (g, _) = with_fallback(vec![], usable);
        assert_eq!(g.len(), PUBLIC_PER_TORRENT);
        assert_eq!(g.iter().filter(|t| !built_in(t)).count(), 7);
        // none built in: 8 fetched only, and the torrent holds only public ones
        let (g, only) = with_fallback(vec![], fetched(20));
        assert_eq!(g, fetched(FETCHED_PER_TORRENT));
        assert!(only);
        // built-in ones after the fetched ones in the list still get their places
        let usable: Vec<String> = fetched(10).into_iter().chain(built[..2].to_vec()).collect();
        let (g, _) = with_fallback(vec![], usable);
        assert_eq!(g.len(), FETCHED_PER_TORRENT + 2);
        // a fetched one the torrent holds as its own is its own, not counted
        let own = st(&["udp://f0.example.org:6969/announce"]);
        let (g, _) = with_fallback(own, fetched(20));
        assert_eq!(g.len(), 1 + FETCHED_PER_TORRENT);
        assert_eq!(g[1..], fetched(9)[1..]);
    }

    #[test]
    fn the_composed_list_is_capped_and_knows_every_url_it_held() {
        let built = Public::built_in();
        assert_eq!(
            built.list(),
            public_list(),
            "tests run with the built-in list"
        );
        let p = with_list(40);
        assert_eq!(p.list().len(), crate::netguard::MAX_TRACKERS);
        assert!(
            p.knows("udp://f39.example.org:6969/announce"),
            "ever, not listed"
        );
        assert!(
            p.knows("UDP://f0.example.org:6969/announce"),
            "as parsed URLs"
        );
        assert!(p.knows(FALLBACK_SKIPPED[0]) && p.knows(PUBLIC_MORE[0]));
        assert!(!p.knows("udp://tracker.example.org:1337/announce"));
        assert!(!built.knows("udp://f0.example.org:6969/announce"));
        // `is_fallback` asks the list in effect
        let f = "udp://f3.example.org:6969/announce";
        assert!(!is_fallback(f));
        with_public(with_list(5), || {
            assert!(is_fallback(f));
            assert_eq!(public_list().len(), built.list().len() + 5);
        });
        assert!(!is_fallback(f), "a test's list ends with it");
    }

    /// A private torrent with a fetched list in effect still gets its own trackers only, by every
    /// path (`Seen::session`, `plan`, `ask_first`).
    #[test]
    fn a_private_torrent_gets_no_fetched_tracker() {
        let a = "udp://tracker.example.org:1337/announce";
        let p = with_list(20);
        let all: Vec<&str> = p.list().iter().map(String::as_str).collect();
        let s = seen_with(&[&[a][..], &all].concat(), &[], &[]);
        let now = Instant::now();
        let (given, fallback) = s.session(&st(&[a]), true, p.list());
        assert_eq!((given, fallback), (st(&[a]), false));
        assert_eq!(s.plan(&st(&[a]), true, p.list(), now).given, st(&[a]));
        assert!(s.session(&[], true, p.list()).0.is_empty());
        let fresh = Seen::default();
        assert!(fresh
            .plan(&st(&[a]), true, p.list(), now)
            .ask
            .iter()
            .all(|t| t == a));
        assert_eq!(
            fresh.ask_first(&[], true, p.list(), now),
            Vec::<String>::new()
        );
        assert!(!fresh.must_wait_for_public(&[], true, p.list()));
        // the same torrent not private gets fetched ones beside the built-in ones
        let given = s.session(&st(&[a]), false, p.list()).0;
        assert_eq!(given.len(), 1 + PUBLIC_PER_TORRENT);
        // a view of a private handle compares only its own
        with_public(p.clone(), || {
            let v = view(&s, &st(&[a]), true, p.list(), Some(&st(&[a])), true, now);
            assert_eq!(v.held.map(Held::need), Some(Reload::Keep));
        });
    }

    /// A fetched tracker a handle holds is known as public: never taken for its own (may it still
    /// work, an index rebuilt, `/state`), as long as the file remembers it, also after it left the
    /// list or the setting was turned off.
    #[test]
    fn a_fetched_tracker_is_never_a_torrents_own() {
        let a = "udp://tracker.example.org:1337/announce";
        let f0 = "udp://f0.example.org:6969/announce";
        let handle = st(&[a, f0]);
        with_public(with_list(3), || {
            assert!(is_fallback(f0));
            assert!(public_in_use(&handle, &st(&[a])));
            assert!(!fallback_in_use(&handle, &st(&[a])));
            assert!(fallback_in_use(&st(&[f0]), &[]));
        });
        // the setting off: the list is the built-in one, f0 still known
        let off = Public::with_fetched(&[], &fetched(3));
        with_public(off.clone(), || {
            assert_eq!(public_list(), Public::built_in().list());
            assert!(is_fallback(f0));
            assert!(public_in_use(&handle, &st(&[a])));
        });
        assert!(!is_fallback(f0), "unknown without the file");
    }

    /// A changed fetched list reloads no handle that holds public trackers (`Held::public_due`
    /// counts any public-list tracker, the built-in ones included): one reload per handle at most.
    #[test]
    fn a_new_fetched_list_reloads_no_handle_holding_public_trackers() {
        let a = "udp://tracker.example.org:1337/announce";
        let built: Vec<String> = Public::built_in().list().to_vec();
        let now = Instant::now();
        // what a handle loaded with the built-in list holds
        let handle: Vec<String> = std::iter::once(a.to_string())
            .chain(built[..PUBLIC_PER_TORRENT].to_vec())
            .collect();
        // a new list: 3 built-in names dead, 20 fetched ones usable
        let p = with_list(20);
        let usable: Vec<&str> = std::iter::once(a)
            .chain(built[3..].iter().map(String::as_str))
            .chain(p.list()[built.len()..].iter().map(String::as_str))
            .collect();
        let s = seen_with(
            &usable,
            &built[..3].iter().map(String::as_str).collect::<Vec<_>>(),
            &[],
        );
        with_public(p.clone(), || {
            for ran in [false, true] {
                let v = view(&s, &st(&[a]), false, p.list(), Some(&handle), ran, now);
                let held = v.held.unwrap();
                assert!(held.lacks_public, "a load would give fetched ones");
                assert!(!held.public_due, "it holds public ones");
                assert_eq!(held.need(), Reload::Keep, "ran: {ran}");
            }
            // one holding the earlier fetched entries only (since left the list): not due either
            let old = Public::with_fetched(&[], &fetched(40));
            with_public(old, || {
                let h = st(&[a, "udp://f30.example.org:6969/announce"]);
                let v = view(&s, &st(&[a]), false, p.list(), Some(&h), true, now);
                assert_eq!(v.held.map(Held::need), Some(Reload::Keep));
            });
        });
        // a handle that ran holding none: once, as before
        with_public(p.clone(), || {
            let v = view(&s, &st(&[a]), false, p.list(), Some(&st(&[a])), true, now);
            assert_eq!(v.held.map(Held::need), Some(Reload::Gain));
        });
    }

    /// The lookup stand-in is the clock: with names that nobody could answer, both come back at once and with a verdict.
    #[test]
    fn no_name_is_looked_up_while_proxied() {
        use std::future::Future;
        let l: Vec<String> = [
            "http://a.invalid:80/announce",
            "https://b.invalid/x?passkey=1",
            "udp://c.invalid:6969/announce",
            "http://192.168.1.1:80/announce",
            "http://nas:80/announce",
        ]
        .map(String::from)
        .into();
        let mut cx = std::task::Context::from_waker(std::task::Waker::noop());
        let gate = Gate::direct(&Default::default());
        with_proxied(|| {
            // one poll and no runtime: a lookup would need both a thread and a second one
            let one = std::pin::pin!(filter(&gate, &l)).poll(&mut cx);
            let std::task::Poll::Ready(d) = one else {
                panic!("it waits for something")
            };
            assert_eq!(d.usable, l[..2]);
            assert_eq!((d.keep.len(), d.refused, d.skipped), (5, 3, 0));
            let lists = [l.clone(), vec![]];
            let many = std::pin::pin!(filter_many(&gate, &lists)).poll(&mut cx);
            let std::task::Poll::Ready((many, answered)) = many else {
                panic!("it waits for something")
            };
            assert!(answered);
            assert_eq!(many[0], d);
        });
    }

    /// Neither a load nor a handle from an earlier run keeps one, and nothing asks for ever.
    #[test]
    fn no_udp_tracker_reaches_the_engine() {
        let own: Vec<String> = [
            "udp://a.example.org:6969/announce",
            "http://b.example.org:80/announce",
        ]
        .map(String::from)
        .into();
        with_public(Public::built_in(), || {
            with_proxied(|| {
                let seen = std::sync::Mutex::new(Seen::default());
                let public = public_list();
                for l in [&own, &public] {
                    let d = decide_trackers_by_form(l, &|_| false);
                    record_all(&seen, [(&l[..], &d)], Instant::now());
                }
                let seen = seen.into_inner().unwrap();
                let load = seen.plan(&own, false, &public, Instant::now());
                assert_eq!(load.own, 1);
                assert_eq!(load.given.len(), 1 + PUBLIC_WEB.len());
                assert!(from_a_proxied_run(&load.given));
                assert!(!load.given.iter().any(|t| tracker_is_udp(t)));
                assert!(!seen.recheck_due(), "its form will not change");
                assert_eq!(reload_need(&seen, &load.given, &own), Reload::Keep);
                for t in [&own[0], &FALLBACK[0].to_string()] {
                    let held = [own[1].clone(), t.clone()];
                    assert_eq!(reload_need(&seen, &held, &own), Reload::Refused, "{t}");
                }
            });
            // and back: one's own stays, one of the list's goes
            let seen = Seen::knowing(&[&own[1]]);
            let held = |t: &str| reload_need(&seen, &[own[1].clone(), t.into()], &own);
            assert_eq!(held(PUBLIC_WEB[0]), Reload::Refused);
            assert_eq!(held(FALLBACK[0]), Reload::Keep);
        });
    }
}
