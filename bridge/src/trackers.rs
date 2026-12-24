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
/// (`js/codec.js`), in its order: a test reads that file. Never stored with a torrent, never in a
/// magnet, `/state` or a shared list, and checked like any other tracker before librqbit gets one.
pub const FALLBACK: [&str; 11] = [
    "udp://tracker.opentrackr.org:1337/announce",
    "udp://open.tracker.cl:1337/announce",
    "udp://open.demonii.com:1337/announce",
    "udp://tracker.openbittorrent.com:6969/announce",
    "udp://exodus.desync.com:6969/announce",
    "udp://tracker.torrent.eu.org:451/announce",
    "udp://tracker.tiny-vps.com:6969/announce",
    "udp://explodie.org:6969/announce",
    "udp://open.stealth.si:80/announce",
    "udp://tracker.moeking.me:6969/announce",
    "udp://opentracker.i2p.rocks:6969/announce",
];

pub fn fallback_list() -> Vec<String> {
    FALLBACK.iter().map(|s| s.to_string()).collect()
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
    pub fn record(&mut self, checked: &[String], d: &TrackerDecision, now: Instant) {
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

    /// Is any tracker waiting for its name to answer?
    pub fn any_skipped(&self) -> bool {
        self.waiting.values().any(|(_, silent)| *silent)
    }

    /// What a torrent with these stored trackers is given in this run, from what is known now
    /// (no lookup): `with_fallback` over the usable own and fallback trackers.
    pub fn session(&self, stored: &[String]) -> (Vec<String>, bool) {
        let own = self.usable(stored);
        if !own.is_empty() {
            return (own, false);
        }
        with_fallback(own, self.usable(&fallback_list()))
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
    let norm = |v: &[String]| -> HashSet<String> {
        v.iter()
            .map(|s| {
                reqwest::Url::parse(s)
                    .map(|u| u.to_string())
                    .unwrap_or_else(|_| s.clone())
            })
            .collect()
    };
    norm(a) == norm(b)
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
    fn the_fallback_is_the_pages_udp_trackers() {
        let codec = include_str!("../../js/codec.js");
        let start = codec.find("export const KNOWN_TRACKERS = [").unwrap();
        let end = start + codec[start..].find(']').unwrap();
        let udp: Vec<&str> = codec[start..end]
            .lines()
            .map(|l| l.trim().trim_end_matches(',').trim_matches('\''))
            .filter(|l| l.starts_with("udp://"))
            .collect();
        assert_eq!(udp, FALLBACK);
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
        let list = fallback_list();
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
        let (given, fb) = seen.session(&[]);
        assert!(fb);
        assert_eq!(given.len(), FALLBACK.len() - 1);
        assert!(
            !given.iter().any(|t| t == private),
            "a refused name is never in it"
        );
        // Stored ones not usable (refused, or not checked yet): still the fallback.
        let own = vec!["udp://tracker.example.org:1337/announce".to_string()];
        assert!(seen.session(&own).1);
        // Once one of its own is usable, that alone: the fallback drops away.
        let d = decide_trackers(&own, &resolved(), &|_| false);
        seen.record(&own, &d, Instant::now());
        assert_eq!(seen.session(&own), (own.clone(), false));
        // Nothing usable anywhere (offline): nothing, and no fallback claimed.
        assert_eq!(with_fallback(vec![], vec![]), (vec![], false));
        assert_eq!(Seen::default().session(&[]), (vec![], false));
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
