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

pub use crate::netguard::TrackerDecision;
use crate::netguard::{decide_trackers, local_or_on_link, tracker_target, TrackerTarget};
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

fn is_self(a: &SocketAddr) -> bool {
    local_or_on_link(a.ip(), crate::tickets::local_ip_toward(*a))
}

/// Resolve the distinct names among `lists`, concurrently, within `DEADLINE`.
async fn resolve_all<'a>(
    lists: impl IntoIterator<Item = &'a [String]>,
) -> HashMap<TrackerTarget, Vec<SocketAddr>> {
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
    let slots = Arc::new(tokio::sync::Semaphore::new(CONCURRENT));
    let mut set = tokio::task::JoinSet::new();
    for n in names {
        let slots = slots.clone();
        set.spawn(async move {
            let _p = slots.acquire_owned().await.ok()?;
            let TrackerTarget::Name(h, port) = &n else {
                return None;
            };
            let addrs: Vec<SocketAddr> = tokio::net::lookup_host((h.as_str(), *port))
                .await
                .ok()?
                .collect();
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
    // Lookups still running are abandoned (their tasks end when the OS answers).
    set.detach_all();
    out
}

/// One torrent's trackers: which to store and which librqbit may use now.
pub async fn filter(list: &[String]) -> TrackerDecision {
    let resolved = resolve_all([list]).await;
    decide_trackers(list, &resolved, &is_self)
}

/// Several torrents at once (start-up): one resolution pass over the distinct names, and whether
/// the network answered. `false` when there were names and not one of them answered: the network
/// is not up (a login start before Wi-Fi or a VPN is), and such a pass must change nothing stored.
pub async fn filter_many(lists: &[Vec<String>]) -> (Vec<TrackerDecision>, bool) {
    let resolved = resolve_all(lists.iter().map(Vec::as_slice)).await;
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

/// Public trackers a torrent is announced to when none of its own is usable (a plugin's magnet
/// carries none; a private one may be refused). The UDP entries of the page's `KNOWN_TRACKERS`
/// (`js/codec.js`), in its order, less `FALLBACK_SKIPPED`: a test reads that file. Never stored with
/// a torrent, never in a magnet, `/state` or a shared list, and checked like any other tracker before
/// librqbit gets one.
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

/// The public trackers a load may give a torrent with none of its own usable: the one place that
/// says which (`FALLBACK`). Every plan, view and check of the public list asks this, and is handed
/// what it answers.
pub fn public_list() -> Vec<String> {
    FALLBACK.iter().map(|s| s.to_string()).collect()
}

/// `FALLBACK` and `FALLBACK_SKIPPED` as parsed URLs, made once: `/state` asks per torrent.
static PUBLIC_EVER: std::sync::LazyLock<HashSet<String>> = std::sync::LazyLock::new(|| {
    FALLBACK
        .iter()
        .chain(&FALLBACK_SKIPPED)
        .map(|f| norm(f))
        .collect()
});

/// Is this one of the fallback trackers, of this run or an earlier one (compared as parsed URLs)?
pub fn is_fallback(t: &str) -> bool {
    PUBLIC_EVER.contains(&norm(t))
}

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

/// Why a loaded handle should be loaded again with this run's trackers. librqbit 9.1 cannot change a
/// loaded torrent's trackers, and loading again means deleting the handle, which deletes its piece
/// bitfield (`.bitv`): the bridge puts it back (`store::Removed::load`), and a sample is checked. Still only for a real reason.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reload {
    /// Nothing to gain: what it has is what this run would give, or differs only by trackers that
    /// were silent or not checked in this run (a slow lookup at start-up is not a reason).
    Keep,
    /// It lacks a tracker this run found usable (one of its own, or the fallback for one that has
    /// nothing usable or silent left).
    Gain,
    /// It has a tracker this run refused (a private or own address, or a form not allowed): it
    /// must not announce there.
    Refused,
}

/// `handle`: the trackers the handle was loaded with; `expected`: what a load would give now
/// (`Seen::session`); `fallback`: `expected` is the fallback list. `held(..).need()`; the bridge
/// asks `view`, which compares the same way.
#[cfg(test)]
pub fn reload_need(seen: &Seen, handle: &[String], expected: &[String], fallback: bool) -> Reload {
    held(&seen.known(), handle, expected, fallback).need()
}

/// How a loaded handle's trackers compare with what this run knows (no lookup).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Held {
    /// It holds a tracker this run refused (and did not find usable under another spelling).
    pub refused: bool,
    /// It lacks a usable tracker of its own that a load would give.
    pub lacks_own: bool,
    /// It lacks a usable public-list tracker that a load would give (the torrent has no usable
    /// tracker of its own).
    pub lacks_public: bool,
    /// It holds something that may still work: one of its own not refused (silent, unchecked),
    /// or anything usable.
    pub may_work: bool,
}

impl Held {
    /// Is it loaded again, and why?
    pub fn need(self) -> Reload {
        if self.refused {
            Reload::Refused
        } else if self.lacks_own {
            Reload::Gain
        } else if self.lacks_public && !self.may_work {
            // The public list instead of trackers of its own that may still work: not worth
            // checking every piece again.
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

/// `handle` against what a load gives now (`given`, the public list when `fallback`).
fn held(k: &Known, handle: &[String], given: &[String], fallback: bool) -> Held {
    let has: HashSet<String> = handle.iter().map(|t| norm(t)).collect();
    let lacks = given.iter().any(|t| !has.contains(&norm(t)));
    Held {
        refused: has.iter().any(|t| k.refused.contains(t)),
        lacks_own: lacks && !fallback,
        lacks_public: lacks && fallback,
        may_work: handle.iter().any(|t| {
            let n = norm(t);
            (!is_fallback(t) && !k.refused.contains(&n)) || k.usable.contains(&n)
        }),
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
    now: Instant,
) -> View {
    let known = handle.map(|_| seen.known());
    view_with(seen, known.as_ref(), stored, private, public, handle, now)
}

/// A torrent with these stored trackers, private or not, the public list `public` (from
/// `public_list`), loaded with `handle` or not. `known`: `seen.known()`, made once for many
/// (needed only with a handle).
pub fn view_with(
    seen: &Seen,
    known: Option<&Known>,
    stored: &[String],
    private: bool,
    public: &[String],
    handle: Option<&[String]>,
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
        held(k, h, &load.given, load.fallback)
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
        At::Upkeep if need == Reload::Keep => Act::Leave,
        At::Upkeep if run == Run::Paused && !other_readers => Act::Reload,
        At::Upkeep => Act::Later,
    }
}

/// What librqbit is given in this run: the torrent's own usable trackers, or, only when it has
/// none, the usable fallback ones; and whether the fallback is in use.
pub fn with_fallback(own_usable: Vec<String>, fallback_usable: Vec<String>) -> (Vec<String>, bool) {
    if !own_usable.is_empty() || fallback_usable.is_empty() {
        (own_usable, false)
    } else {
        (fallback_usable, true)
    }
}

/// What a load gives librqbit, and what to check for it in the background.
#[derive(Debug, PartialEq, Eq)]
pub struct Load {
    pub given: Vec<String>,
    pub fallback: bool,
    pub ask: Vec<String>,
}

/// Remember what one check decided, list by list; `t`: when the check began. Every result this
/// run learns goes through here (`Seen::record` is private to this file).
fn record_all<'a>(
    seen: &std::sync::Mutex<Seen>,
    checked: impl IntoIterator<Item = (&'a [String], &'a TrackerDecision)>,
    t: Instant,
) {
    let mut s = seen.lock().unwrap();
    for (list, d) in checked {
        s.record(list, d, t);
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

/// What a load would leave for later (`Seen::plan`), checked now in one `check` (one deadline for
/// all, not per name). For a request that waits on the load, before it takes the lock. At most
/// `MAX_TRACKERS` of its own and the public list: one round always takes them all.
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
        .plan(stored, private, &public_list(), now)
        .ask;
    // Nothing is left (at most 39 asks); were anything, the load would queue it as it queues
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

/// `learn_for_load` for several torrents at once (resume all): what each load would leave for
/// later, every tracker once, checked in one `check` (`filter_many` at run time: one resolution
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
        let room = MAX_NAMES - FALLBACK.len();
        let mut taken: HashSet<String> = HashSet::new();
        let mut lists: Vec<Vec<String>> = Vec::new();
        let mut fb: Vec<String> = Vec::new();
        for (stored, private) in loads {
            let mut own = Vec::new();
            let mut own_fb = Vec::new();
            for t in s.plan(stored, *private, &fallback, now).ask {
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

    /// Remember what checking `checked` decided. A tracker found usable stays usable for the run
    /// unless a check refuses it: a lookup that fails (or was not made, past `MAX_NAMES`) finds no
    /// private address, and librqbit cannot reach the name then either.
    fn record(&mut self, checked: &[String], d: &TrackerDecision, now: Instant) {
        for t in checked {
            if d.usable.contains(t) {
                self.usable.insert(t.clone());
                self.waiting.remove(t);
            } else if d.silent.contains(t) {
                if !self.usable.contains(t) {
                    self.waiting.insert(t.clone(), (now, true));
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
    pub fn session(
        &self,
        stored: &[String],
        private: bool,
        public: &[String],
    ) -> (Vec<String>, bool) {
        let own = self.usable(stored);
        if !self.needs_public(stored, private) {
            return (own, false);
        }
        with_fallback(own, self.usable(public))
    }

    /// A load: what librqbit is given now (`session`, no lookup) and what to check later, away
    /// from the caller (its stored trackers this run has not checked, or not lately, and the
    /// public ones while it may need them). A load never waits for a name to resolve.
    pub fn plan(&self, stored: &[String], private: bool, public: &[String], now: Instant) -> Load {
        let (given, fallback) = self.session(stored, private, public);
        let mut ask = self.split(stored, now).1;
        if self.needs_public(stored, private) {
            ask.extend(self.split(public, now).1);
        }
        Load {
            given,
            fallback,
            ask,
        }
    }

    /// May a torrent with these stored trackers need the public list? Only one that is not private
    /// and has no usable tracker of its own.
    pub fn needs_public(&self, stored: &[String], private: bool) -> bool {
        !private && self.usable(stored).is_empty()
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
        self.waiting.keys().any(|t| tracker_target(t).is_ok())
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
        assert_eq!(PUBLIC_EVER.len(), FALLBACK.len() + FALLBACK_SKIPPED.len());
        for t in FALLBACK.iter().chain(&FALLBACK_SKIPPED).chain(&others) {
            assert_eq!(is_fallback(t), per_call(t), "{t}");
        }
        assert!(is_fallback(others[0]), "a scheme spelt otherwise");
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
        assert_eq!(reload_need(&s, &st(&[a, b]), &want, false), Reload::Keep);
        // Not checked at all in this run: the same.
        let s = seen_with(&[b], &[], &[]);
        assert_eq!(
            reload_need(&s, &st(&[a, b]), &st(&[b]), false),
            Reload::Keep
        );
        // A usable tracker it lacks: a gain.
        let s = seen_with(&[a, b], &[], &[]);
        assert_eq!(
            reload_need(&s, &st(&[b]), &st(&[a, b]), false),
            Reload::Gain
        );
        // One it has now answers a private address: it must go, whatever else.
        let s = seen_with(&[b], &[], &[lan]);
        assert_eq!(
            reload_need(&s, &st(&[b, lan]), &st(&[b]), false),
            Reload::Refused
        );
        // Exactly what it would get: nothing to do.
        let s = seen_with(&[a, b], &[], &[]);
        assert_eq!(
            reload_need(&s, &st(&[a, b]), &st(&[b, a]), false),
            Reload::Keep
        );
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
        assert_eq!(reload_need(&s, &given, &given, false), Reload::Keep);
        // nor is a handle that librqbit spells its own way
        assert_eq!(reload_need(&s, &st(&[up]), &given, false), Reload::Keep);
        // while the only spelling known is refused, it is
        let mut r = Seen::default();
        r.record(&st(&[up]), &refused, t);
        assert_eq!(reload_need(&r, &st(&[low]), &[], false), Reload::Refused);
    }

    #[test]
    fn the_fallback_replaces_its_own_trackers_only_when_none_may_work() {
        let a = "udp://tracker.example.org:1337/announce";
        let fb = public_list();
        let fbs: Vec<&str> = FALLBACK.to_vec();
        // Its own `a` was silent at start-up, so a load would give the fallback: not worth it.
        let s = seen_with(&fbs, &[a], &[]);
        assert_eq!(
            s.session(&st(&[a]), false, &public_list()),
            (fb.clone(), true)
        );
        assert_eq!(reload_need(&s, &st(&[a]), &fb, true), Reload::Keep);
        // Its own was refused since: it goes (refused wins), and gets the fallback.
        let s = seen_with(&fbs, &[], &[a]);
        assert_eq!(reload_need(&s, &st(&[a]), &fb, true), Reload::Refused);
        // Restored with an earlier run's fallback, the skipped names among them: they answer
        // nothing, the rest is what it would get.
        let old: Vec<String> = fb
            .iter()
            .cloned()
            .chain(FALLBACK_SKIPPED.iter().map(|s| s.to_string()))
            .collect();
        let s = seen_with(&fbs, &[], &[]);
        assert_eq!(reload_need(&s, &old, &fb, true), Reload::Keep);
        // Some of the fallback it lacks, but it has usable ones: kept.
        assert_eq!(reload_need(&s, &fb[..2], &fb, true), Reload::Keep);
        // Nothing at all (loaded while offline): a gain.
        assert_eq!(reload_need(&s, &[], &fb, true), Reload::Gain);
        // Restored with the fallback, and one of its own is usable now: a gain.
        let s = seen_with(&[a], &[], &[]);
        assert_eq!(reload_need(&s, &fb, &st(&[a]), false), Reload::Gain);
    }

    fn hd(refused: bool, lacks_own: bool, lacks_public: bool, may_work: bool) -> Held {
        Held {
            refused,
            lacks_own,
            lacks_public,
            may_work,
        }
    }

    /// Every (refused, lacks own, lacks public, may work).
    #[test]
    fn held_need_table() {
        use Reload::*;
        let (f, t) = (false, true);
        #[rustfmt::skip]
        let rows = [
            // refused, lacks_own, lacks_public, may_work
            (hd(f, f, f, f), Keep),
            (hd(f, f, f, t), Keep),
            (hd(f, f, t, f), Gain),
            // Every usable tracker of its own (or none), lacking only public ones, and something
            // that may work: kept. PR 7 (the public list as well as its own) edits this row.
            (hd(f, f, t, t), Keep),
            (hd(f, t, f, f), Gain),
            (hd(f, t, f, t), Gain),
            (hd(f, t, t, f), Gain),
            (hd(f, t, t, t), Gain),
            (hd(t, f, f, f), Refused),
            (hd(t, f, f, t), Refused),
            (hd(t, f, t, f), Refused),
            (hd(t, f, t, t), Refused),
            (hd(t, t, f, f), Refused),
            (hd(t, t, f, t), Refused),
            (hd(t, t, t, f), Refused),
            (hd(t, t, t, t), Refused),
        ];
        assert_eq!(rows.len(), 16);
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
        let fb = public_list();
        let fbs: Vec<&str> = FALLBACK.to_vec();
        let old: Vec<String> = fb
            .iter()
            .cloned()
            .chain(FALLBACK_SKIPPED.iter().map(|s| s.to_string()))
            .collect();
        let (f, t) = (false, true);
        // (what this run knows, handle, expected, fallback, held)
        type Row = (Seen, Vec<String>, Vec<String>, bool, Held);
        let rows: Vec<Row> = vec![
            (
                seen_with(&[b], &[a], &[]),
                st(&[a, b]),
                st(&[b]),
                f,
                hd(f, f, f, t),
            ),
            (
                seen_with(&[b], &[], &[]),
                st(&[a, b]),
                st(&[b]),
                f,
                hd(f, f, f, t),
            ),
            (
                seen_with(&[a, b], &[], &[]),
                st(&[b]),
                st(&[a, b]),
                f,
                hd(f, t, f, t),
            ),
            (
                seen_with(&[b], &[], &[lan]),
                st(&[b, lan]),
                st(&[b]),
                f,
                hd(t, f, f, t),
            ),
            (
                seen_with(&[a, b], &[], &[]),
                st(&[a, b]),
                st(&[b, a]),
                f,
                hd(f, f, f, t),
            ),
            // two spellings: refused as `up`, usable as `a`
            (
                seen_with(&[a], &[], &[up]),
                st(&[a]),
                st(&[a]),
                f,
                hd(f, f, f, t),
            ),
            (
                seen_with(&[a], &[], &[up]),
                st(&[up]),
                st(&[a]),
                f,
                hd(f, f, f, t),
            ),
            (
                seen_with(&[], &[], &[up]),
                st(&[a]),
                vec![],
                f,
                hd(t, f, f, f),
            ),
            // the fallback
            (
                seen_with(&fbs, &[a], &[]),
                st(&[a]),
                fb.clone(),
                t,
                hd(f, f, t, t),
            ),
            (
                seen_with(&fbs, &[], &[a]),
                st(&[a]),
                fb.clone(),
                t,
                hd(t, f, t, f),
            ),
            (
                seen_with(&fbs, &[], &[]),
                old,
                fb.clone(),
                t,
                hd(f, f, f, t),
            ),
            (
                seen_with(&fbs, &[], &[]),
                fb[..2].to_vec(),
                fb.clone(),
                t,
                hd(f, f, t, t),
            ),
            (
                seen_with(&fbs, &[], &[]),
                vec![],
                fb.clone(),
                t,
                hd(f, f, t, f),
            ),
            (
                seen_with(&[a], &[], &[]),
                fb.clone(),
                st(&[a]),
                f,
                hd(f, t, f, f),
            ),
        ];
        for (seen, handle, expected, fallback, want) in rows {
            let got = held(&seen.known(), &handle, &expected, fallback);
            assert_eq!(got, want, "{handle:?} {expected:?}");
            assert_eq!(got.need(), reload_need(&seen, &handle, &expected, fallback));
        }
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
            view(&seen, &st(stored), private, &fb, handle.as_deref(), now)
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
        // lacking a usable tracker of its own
        let x = v(&[a, b], false, Some(st(&[a])));
        assert_eq!(x.held, Some(hd(false, true, false, true)));
        // the fallback while its own is silent
        let s2 = seen_with(&fbs, &[a], &[]);
        let x = view(&s2, &st(&[a]), false, &fb, Some(&fb), now);
        assert!(x.load.fallback && x.load.given == fb);
        assert_eq!(x.held, Some(hd(false, false, false, true)));
        // holding nothing: what a load gives is a gain, own or public
        assert_eq!(need(v(&[a], false, Some(vec![]))), Some(Reload::Gain));
        let x = v(&[], false, Some(vec![]));
        assert_eq!(x.held, Some(hd(false, false, true, false)));
        assert_eq!(need(x), Some(Reload::Gain));
        // private with no usable tracker of its own: nothing given, no public tracker asked
        let s3 = seen_with(&[], &[a], &[]);
        let x = view(&s3, &st(&[a]), true, &fb, Some(&st(&[a])), now);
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
        assert_eq!(given.len(), FALLBACK.len() - 1);
        assert!(
            !given.iter().any(|t| t == private),
            "a refused name is never in it"
        );
        // Stored ones not usable (refused, or not checked yet): still the fallback.
        let own = vec!["udp://tracker.example.org:1337/announce".to_string()];
        assert!(seen.session(&own, false, &public_list()).1);
        // Once one of its own is usable, that alone: the fallback drops away.
        let d = decide_trackers(&own, &resolved(), &|_| false);
        seen.record(&own, &d, Instant::now());
        assert_eq!(
            seen.session(&own, false, &public_list()),
            (own.clone(), false)
        );
        // Nothing usable anywhere (offline): nothing, and no fallback claimed.
        assert_eq!(with_fallback(vec![], vec![]), (vec![], false));
        assert_eq!(
            Seen::default().session(&[], false, &public_list()),
            (vec![], false)
        );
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
        assert!(!l.ask.iter().any(|t| FALLBACK.contains(&t.as_str())));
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
        assert_eq!(plan.ask.len(), 1 + FALLBACK.len());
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
        for t in FALLBACK {
            if let Ok(TrackerTarget::Name(h, p)) = tracker_target(t) {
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
        assert_eq!(asked.len(), 2 + FALLBACK.len());
        // Every load now gives librqbit its trackers, the fallback to those with none.
        {
            let s = seen.lock().unwrap();
            assert_eq!(
                s.plan(&loads[0].0, false, &public_list(), later).given,
                vec![a.clone()]
            );
            assert_eq!(
                s.plan(&loads[1].0, false, &public_list(), later).given,
                vec![b, a]
            );
            let fb = s.plan(&[], false, &public_list(), later);
            assert!(fb.fallback && fb.given.len() == FALLBACK.len());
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
        let lines: [(At, Run, [Act; 6]); 15] = [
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
        assert_eq!(n, 90);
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
        assert_eq!(plan.given, public_list());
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
}
