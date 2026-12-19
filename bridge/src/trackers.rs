//! Tracker URLs on their way to librqbit: only trackers whose every address is public (and not
//! this machine) are handed over or stored. The decisions are `netguard::tracker_target`,
//! `tracker_addrs_ok` and `decide_trackers` (pure, tested); this file only resolves names, with a
//! hard deadline, and applies them.
//!
//! Not binding against DNS rebinding: librqbit 9.1 resolves tracker names again itself on every
//! announce (its own reqwest client for http/https, `tokio::net::lookup_host` for udp) and offers
//! no resolver, connector or address hook, so a name that is public when checked and private
//! later still reaches the private address. See API.md.

use crate::netguard::{decide_trackers, local_or_on_link, tracker_target, TrackerTarget};
use std::{
    collections::{HashMap, HashSet},
    net::SocketAddr,
    sync::Arc,
    time::Duration,
};

/// The whole resolution step never takes longer than this; names not answered by then count as
/// not resolved (and are dropped).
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

/// The trackers of one torrent librqbit may use, and how many were dropped.
pub async fn filter(list: &[String]) -> (Vec<String>, usize) {
    let resolved = resolve_all([list]).await;
    decide_trackers(list, &resolved, &is_self)
}

/// Several torrents at once (start-up): one resolution pass over the distinct names.
pub async fn filter_many(lists: &[Vec<String>]) -> Vec<(Vec<String>, usize)> {
    let resolved = resolve_all(lists.iter().map(Vec::as_slice)).await;
    lists
        .iter()
        .map(|l| decide_trackers(l, &resolved, &is_self))
        .collect()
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
        let (kept, refused) = decide_trackers(&m.trackers, &resolved(), &|_| false);
        assert_eq!(kept, KEPT);
        assert_eq!(refused, 3);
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
        let (kept, _) = decide_trackers(&listed, &resolved(), &|_| false);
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
}
