//! The `Peers:` log line: how many peers the running torrents find and reach, so a slow start can be
//! read from `bridge.log`. One aggregate line, never a torrent's hash, name or path, nor a peer's
//! address. `peers_line` decides when (pure); `sample` reads librqbit's counters (atomic loads).
//!
//! And the `swarm` key of `/events`: what the page's picture of a watched torrent's peers is drawn
//! from (`swarm_json`, pure). A peer is a number of this run and of that torrent, never an address.

use crate::store::{run_of, Run};
use librqbit::{Session, LOCAL_PEER};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::hash::{BuildHasher, RandomState};

/// The first line this long after a torrent starts running (time to first peer).
pub const FIRST_AFTER: u64 = 15;
/// Then one line this often while torrents run.
pub const EVERY: u64 = 300;
/// A torrent starting soon after a line waits at least this long for its own.
pub const MIN_GAP: u64 = 60;

/// One reading: gauges summed over the running torrents, connects counted by the session since it
/// started (TCP: the bridge has no proxy and opens no uTP socket; with incoming connections on it
/// listens on TCP only).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PeersSample {
    pub running: u64,
    pub live: u64,
    pub connecting: u64,
    pub queued: u64,
    pub dead: u64,
    pub seen: u64,
    pub v4_tried: u64,
    pub v4_made: u64,
    pub v6_tried: u64,
    pub v6_made: u64,
    /// Live peers that connected in (`incoming_connections`), while the session listens; 0 otherwise.
    pub incoming: u64,
    /// Peers of the running torrents that connected in at some time, gone ones too (librqbit keeps an
    /// incoming peer that died as dead, never retried): `/bridge`'s `reached` latches on it, so a
    /// connection that ended between two readings still counts.
    pub incoming_seen: u64,
}

impl PeersSample {
    pub fn tried(&self) -> u64 {
        self.v4_tried.saturating_add(self.v6_tried)
    }

    pub fn made(&self) -> u64 {
        self.v4_made.saturating_add(self.v6_made)
    }
}

/// What the last lines were, for the next decision.
#[derive(Debug, Default)]
pub struct PeersLog {
    /// Torrents running at the last reading.
    running: u64,
    /// When a line is owed because a torrent started running.
    first: Option<u64>,
    /// When the last line was written.
    last: Option<u64>,
    /// Connects tried at the last line.
    tried: u64,
}

/// The line to write now, if any. None while nothing runs, and none unless connects were tried
/// since the last line (a count lower than before, after librqbit's session started again, counts
/// as moved). The first `FIRST_AFTER` seconds after a torrent starts running (not sooner than
/// `MIN_GAP` after the last line), then every `EVERY` seconds. A torrent that starts while another
/// stops in the same 2 s is not seen as a start.
pub fn peers_line(log: &mut PeersLog, s: &PeersSample, now: u64) -> Option<String> {
    if s.running == 0 {
        log.running = 0;
        log.first = None;
        return None;
    }
    if s.running > log.running {
        log.first.get_or_insert(now.saturating_add(FIRST_AFTER));
    }
    log.running = s.running;
    let after = |l: Option<u64>, d: u64| l.is_none_or(|l| now >= l.saturating_add(d));
    let due = match log.first {
        Some(f) => now >= f && after(log.last, MIN_GAP),
        None => after(log.last, EVERY),
    };
    if !due || s.tried() == log.tried {
        return None;
    }
    log.first = None;
    log.last = Some(now);
    log.tried = s.tried();
    Some(format!(
        "Peers: {} running; {} connected, {} connecting, {} waiting, {} failed, {} known; connects {} tried, {} made (IPv4 {} of {}, IPv6 {} of {})",
        s.running,
        s.live,
        s.connecting,
        s.queued,
        s.dead,
        s.seen,
        s.tried(),
        s.made(),
        s.v4_made,
        s.v4_tried,
        s.v6_made,
        s.v6_tried,
    ))
}

/// One torrent's peer gauges, as librqbit counts them.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct PeerCounts {
    pub live: u32,
    pub connecting: u32,
    pub queued: u32,
    pub dead: u32,
    pub seen: u32,
    /// Live peers that connected in.
    pub incoming: u32,
    /// Peers that connected in, live or not.
    pub incoming_seen: u32,
}

/// TCP connects (tried, made) by address family, since librqbit's session started.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Connects {
    pub v4: (u64, u64),
    pub v6: (u64, u64),
}

/// The reading from each loaded torrent's state and gauges (`None`: not live in librqbit) and the
/// session's connects. Only running torrents count: a paused one holds no peers.
pub fn tally(
    torrents: impl IntoIterator<Item = (Run, Option<PeerCounts>)>,
    c: Connects,
) -> PeersSample {
    let mut p = PeersSample::default();
    for (run, counts) in torrents {
        let (Run::Live, Some(s)) = (run, counts) else {
            continue;
        };
        p.running += 1;
        p.live += u64::from(s.live);
        p.connecting += u64::from(s.connecting);
        p.queued += u64::from(s.queued);
        p.dead += u64::from(s.dead);
        p.seen += u64::from(s.seen);
        p.incoming += u64::from(s.incoming);
        p.incoming_seen += u64::from(s.incoming_seen);
    }
    (p.v4_tried, p.v4_made) = c.v4;
    (p.v6_tried, p.v6_made) = c.v6;
    p
}

/// (live, any state) among one torrent's peers whose own `incoming_connections` counter is not 0,
/// from (state name, counter) pairs. The counter is librqbit's, per address: it also counts an
/// incoming attempt refused while every peer place was taken, on an entry already known by that
/// address, so a peer we dialed at the very address a refused one came from counts as well (rare:
/// an incoming peer's address is its outgoing port).
pub fn count_incoming<'a>(peers: impl IntoIterator<Item = (&'a str, u32)>) -> (u32, u32) {
    let (mut live, mut seen) = (0u32, 0u32);
    for (state, n) in peers {
        if n > 0 {
            seen = seen.saturating_add(1);
            if state == "live" {
                live = live.saturating_add(1);
            }
        }
    }
    (live, seen)
}

/// librqbit's per-peer filter for every state (`{"state":"all"}`, its serde form), else its default.
fn all_states<F: serde::de::DeserializeOwned + Default>() -> F {
    serde_json::from_value(serde_json::json!({ "state": "all" })).unwrap_or_default()
}

/// Which of a torrent's peers `sample` reads for the incoming counts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scan {
    /// Not listening: none.
    No,
    /// Live peers only.
    Live,
    /// Every state, gone peers too.
    All,
}

/// Every state only until a peer has reached this bridge (`reached`, latched by the callers):
/// librqbit never forgets an incoming peer's address while its torrent runs, so a host that
/// connects again and again from new ports grows that table, and scanning all of it every 2 s
/// would cost more each time. Once reached, live peers answer `incoming.peers` alone.
pub fn scan(listening: bool, reached: bool) -> Scan {
    match (listening, reached) {
        (false, _) => Scan::No,
        (true, false) => Scan::All,
        (true, true) => Scan::Live,
    }
}

/// Is a peer connected? librqbit's local peer, through which other Motes' pieces come, is not counted (`relay_peer.rs`).
pub fn any(session: &Session) -> bool {
    session.with_torrents(|it| {
        let mut any = false;
        it.for_each(|(_, h)| {
            any |= h
                .live()
                .is_some_and(|l| l.stats_snapshot().peer_stats.live > 0);
        });
        any
    })
}

/// Read the counters (`tally`). Atomic loads and librqbit's short locks; nothing waits. Peers that
/// connected in are counted only while the session listens (librqbit keeps no total of them: each
/// peer's own counter is read, its address dropped at once), in every state until `reached`
/// (`scan`).
pub fn sample(session: &Session, reached: bool) -> PeersSample {
    let which = scan(session.listen_addr().is_some(), reached);
    let torrents: Vec<(Run, Option<PeerCounts>)> = session.with_torrents(|it| {
        it.map(|(_, h)| {
            let counts = h.live().map(|l| {
                let s = l.stats_snapshot().peer_stats;
                // librqbit's filter type cannot be named from outside the crate: its default is
                // live only, and every state is made from its serde form (`all_states`)
                let peers = match which {
                    Scan::No => None,
                    Scan::Live => Some(l.per_peer_stats_snapshot(Default::default())),
                    Scan::All => Some(l.per_peer_stats_snapshot(all_states())),
                };
                let (incoming, incoming_seen) = peers.map_or((0, 0), |all| {
                    count_incoming(
                        all.peers
                            .values()
                            .map(|p| (p.state, p.counters.incoming_connections)),
                    )
                });
                PeerCounts {
                    live: s.live,
                    connecting: s.connecting,
                    queued: s.queued,
                    dead: s.dead,
                    seen: s.seen,
                    incoming,
                    incoming_seen,
                }
            });
            (run_of(h), counts)
        })
        .collect()
    });
    let tcp = session.stats_snapshot().connections.tcp;
    tally(
        torrents,
        Connects {
            v4: (tcp.v4.attempts, tcp.v4.successes),
            v6: (tcp.v6.attempts, tcp.v6.successes),
        },
    )
}

/// Live peers `swarm` names at most, and connecting ones.
pub const SWARM_LIVE: usize = 256;
pub const SWARM_CONNECTING: usize = 32;
/// Addresses librqbit remembers of a torrent, above which only its live peers are read: it builds
/// a table of all it reads, once a second, and never forgets one while the torrent runs.
pub const SWARM_SEEN: u32 = 4096;

/// What one `/events` stream told of a torrent's peers in its last message: bytes by id.
pub type Told = HashMap<u32, u64>;

/// A torrent's peers as `/events` tells them to the page (`API.md`): (address, librqbit's state
/// name, bytes fetched) of each in; numbers out, no address. `n`: every live peer; `p`: at most
/// `SWARM_LIVE` of them as [id, bytes], those whose bytes grew since `told` first (above the limit a
/// peer that sends now must not be cut for one that sent more before), then most bytes, then by id;
/// `told` then holds this message's; `q`: ids of at most
/// `SWARM_CONNECTING` connecting ones. librqbit's local peer, through which other Motes' pieces come
/// (`relay_peer.rs`), is in none of them; its bytes are `mote`, `null` while no Mote holds a part
/// (`lent`).
///
/// An id is the low half of a hash of the info-hash and the address, keyed by `key`, which is made
/// once a run and never leaves memory: the same peer keeps its id for the run in this torrent, has
/// another in another torrent, and none of it says anything after a restart.
pub fn swarm_json<'a>(
    peers: impl IntoIterator<Item = (&'a str, &'a str, u64)>,
    lent: bool,
    key: &RandomState,
    hash: &[u8; 20],
    told: &mut Told,
) -> Value {
    let local = LOCAL_PEER.to_string();
    let mut mote = 0;
    let (mut live, mut connecting) = (Vec::new(), Vec::new());
    for (addr, state, bytes) in peers {
        if addr == local {
            mote = bytes;
            continue;
        }
        let id = key.hash_one((hash, addr)) as u32;
        match state {
            "live" => live.push((id, bytes)),
            "connecting" => connecting.push(id),
            _ => {}
        }
    }
    let n = live.len();
    let grew = |id, bytes| bytes > told.get(&id).copied().unwrap_or(0);
    live.sort_by_cached_key(|&(id, bytes)| (!grew(id, bytes), std::cmp::Reverse(bytes), id));
    *told = live.iter().copied().collect();
    live.truncate(SWARM_LIVE);
    connecting.sort_unstable();
    connecting.truncate(SWARM_CONNECTING);
    json!({ "n": n, "p": live, "q": connecting, "mote": lent.then_some(mote) })
}

/// `swarm_json` of a loaded torrent; `None` unless it runs. One snapshot of its peers, addresses
/// and client names dropped here.
pub fn swarm(
    h: &librqbit::ManagedTorrent,
    lent: bool,
    key: &RandomState,
    told: &mut Told,
) -> Option<Value> {
    let l = h.live()?;
    let s = l.stats_snapshot().peer_stats;
    let all = if s.connecting > 0 && s.seen <= SWARM_SEEN {
        l.per_peer_stats_snapshot(all_states())
    } else {
        l.per_peer_stats_snapshot(Default::default())
    };
    let local = LOCAL_PEER.to_string();
    let peers = all.peers.iter().map(|(a, p)| {
        // of a lender what was used: it may bring a piece another peer had first
        let bytes = if *a == local {
            p.counters.accepted_bytes
        } else {
            p.counters.fetched_bytes
        };
        (a.as_str(), p.state, bytes)
    });
    Some(swarm_json(peers, lent, key, &h.info_hash().0, told))
}

/// What other Motes brought a running torrent since it last started: all of it (as librqbit's own
/// `fetched_bytes` counts it) and what was used of it. `None`: not running, no lender yet, or librqbit gave
/// its connection up: it counts from 0 when the lender is back (`MoteBytes`, `Pull::used_of`).
pub fn lender_bytes(h: &librqbit::ManagedTorrent) -> Option<(u64, u64)> {
    // one look-up: strangers can make the table of peers long
    h.live()?.local_peer_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;

    const HASH: [u8; 20] = [7; 20];

    fn ids(v: &Value) -> Vec<u64> {
        let p = v["p"].as_array().unwrap();
        p.iter().map(|x| x[0].as_u64().unwrap()).collect()
    }

    #[test]
    fn the_swarm_holds_numbers_only() {
        let peers = [
            ("203.0.113.77:51413", "live", 900),
            ("[2001:db8::beef]:6881", "live", 0),
            ("198.51.100.23:49001", "connecting", 0),
            ("198.51.100.24:49002", "queued", 0),
            ("198.51.100.25:49003", "dead", 5000),
            ("198.51.100.26:49004", "not_needed", 0),
        ];
        let v = swarm_json(peers, false, &RandomState::new(), &HASH, &mut Told::new());
        assert_eq!(v["n"], 2);
        assert_eq!(v["p"].as_array().unwrap().len(), 2);
        assert_eq!(v["q"].as_array().unwrap().len(), 1);
        assert_eq!(v["mote"], Value::Null);
        let keys: Vec<&String> = v.as_object().unwrap().keys().collect();
        assert_eq!(keys.len(), 4, "{keys:?}");
        let text = v.to_string();
        let ok = |c: char| c.is_ascii_digit() || "[]{},:\"npqmoteul".contains(c);
        assert!(text.chars().all(ok), "{text}");
        for (addr, _, _) in peers {
            for part in [addr, addr.rsplit_once(':').unwrap().0] {
                assert!(!text.contains(part), "{part} in {text}");
            }
        }
        for n in ids(&v) {
            assert!(n <= u64::from(u32::MAX));
        }
    }

    #[test]
    fn the_swarm_is_bounded_and_counts_them_all() {
        let addrs: Vec<String> = (0..300)
            .map(|i| format!("203.0.113.1:{}", 1000 + i))
            .collect();
        let live = addrs.iter().map(|a| (a.as_str(), "live", 0));
        let trying: Vec<String> = (0..90)
            .map(|i| format!("203.0.113.2:{}", 1000 + i))
            .collect();
        let all = live.chain(trying.iter().map(|a| (a.as_str(), "connecting", 0)));
        let v = swarm_json(all, true, &RandomState::new(), &HASH, &mut Told::new());
        assert_eq!(v["n"], 300);
        assert_eq!(v["p"].as_array().unwrap().len(), SWARM_LIVE);
        assert_eq!(v["q"].as_array().unwrap().len(), SWARM_CONNECTING);
        assert_eq!(v["mote"], 0);
    }

    /// The lenders are no peer of the swarm, in any state; their bytes are `mote` only while one
    /// holds a part.
    #[test]
    fn a_lender_is_no_peer() {
        let key = RandomState::new();
        for state in ["live", "connecting"] {
            let peers = [
                ("0.0.0.0:1", state, 524_288),
                // another bridge on this computer is one
                ("127.0.0.1:50124", "live", 3),
            ];
            for lent in [true, false] {
                let v = swarm_json(peers, lent, &key, &HASH, &mut Told::new());
                assert_eq!(v["n"], 1);
                assert_eq!(v["p"].as_array().unwrap().len(), 1);
                assert_eq!(v["p"][0][1], 3);
                assert_eq!(v["q"], json!([]));
                assert_eq!(v["mote"], if lent { json!(524_288) } else { Value::Null });
            }
        }
    }

    #[test]
    fn the_swarm_is_in_a_stable_order() {
        let key = RandomState::new();
        let peers = [
            ("203.0.113.1:1", "live", 5),
            ("203.0.113.2:1", "live", 0),
            ("203.0.113.3:1", "live", 70),
            ("203.0.113.4:1", "live", 0),
            ("203.0.113.5:1", "live", 0),
        ];
        let v = swarm_json(peers, false, &key, &HASH, &mut Told::new());
        let bytes: Vec<u64> = v["p"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x[1].as_u64().unwrap())
            .collect();
        assert_eq!(bytes, [70, 5, 0, 0, 0]);
        let i = ids(&v);
        assert!(i[2] < i[3] && i[3] < i[4], "{i:?}");
        let mut back = peers;
        back.reverse();
        assert_eq!(swarm_json(back, false, &key, &HASH, &mut Told::new()), v);
    }

    /// 300 peers that sent much before and 5 that send now: the five are told, whatever they sent.
    #[test]
    fn who_sends_now_is_never_cut() {
        let addrs: Vec<String> = (0..305)
            .map(|i| format!("203.0.113.1:{}", 1000 + i))
            .collect();
        let at = |now: u64| {
            addrs.iter().enumerate().map(move |(i, a)| {
                let bytes = if i < 300 { 9_000_000 } else { 16_384 * now };
                (a.as_str(), "live", bytes)
            })
        };
        let (key, mut told) = (RandomState::new(), Told::new());
        let senders: Vec<u64> = addrs[300..]
            .iter()
            .map(|a| u64::from(key.hash_one((&HASH, a.as_str())) as u32))
            .collect();
        let sent = |v: &Value| ids(v).iter().filter(|i| senders.contains(i)).count();
        let first = swarm_json(at(1), false, &key, &HASH, &mut told);
        assert_eq!(sent(&first), 0, "nothing to compare with yet");
        assert_eq!(told.len(), 305, "those cut are compared too");
        for now in 2..5 {
            let v = swarm_json(at(now), false, &key, &HASH, &mut told);
            assert_eq!(v["n"], 305);
            assert_eq!(v["p"].as_array().unwrap().len(), SWARM_LIVE);
            assert!(ids(&v)[..5].iter().all(|i| senders.contains(i)), "{now}");
        }
        // they stop: by bytes again; and one that left is forgotten
        let v = swarm_json(at(4), false, &key, &HASH, &mut told);
        assert_eq!(sent(&v), 0);
        swarm_json(at(4).take(3), false, &key, &HASH, &mut told);
        assert_eq!(told.len(), 3);
    }

    #[test]
    fn an_id_lasts_for_a_run_and_one_torrent() {
        let id = |key: &RandomState, hash: &[u8; 20]| {
            ids(&swarm_json(
                [("203.0.113.1:1", "live", 1)],
                false,
                key,
                hash,
                &mut Told::new(),
            ))[0]
        };
        // four of each: one pair alone is equal by chance once in 2^32
        let (a, b) = (RandomState::new(), RandomState::new());
        assert_eq!(id(&a, &HASH), id(&a, &HASH));
        assert!((0..4u8).any(|n| id(&a, &[n; 20]) != id(&b, &[n; 20])));
        assert!((0..4u8).any(|n| id(&a, &[n; 20]) != id(&a, &HASH)));
    }

    fn running(n: u64, tried: u64) -> PeersSample {
        PeersSample {
            running: n,
            live: 41,
            connecting: 118,
            queued: 902,
            dead: 377,
            seen: 1438,
            v4_tried: tried,
            v4_made: tried / 10,
            v6_tried: 0,
            v6_made: 0,
            incoming: 0,
            incoming_seen: 0,
        }
    }

    #[test]
    fn only_running_torrents_count_and_each_family_keeps_its_own_connects() {
        let c = |n: u32| PeerCounts {
            live: n,
            connecting: 10 * n,
            queued: 100 * n,
            dead: 1000 * n,
            seen: 10_000 * n,
            incoming: n / 2,
            incoming_seen: n,
        };
        let p = tally(
            [
                (Run::Live, Some(c(1))),
                (Run::Paused, Some(c(2))),
                (Run::Checking { will_run: true }, None),
                (Run::Errored, Some(c(3))),
                (Run::Live, None),
                (Run::Live, Some(c(4))),
            ],
            Connects {
                v4: (1900, 190),
                v6: (310, 11),
            },
        );
        assert_eq!(
            p,
            PeersSample {
                running: 2,
                live: 5,
                connecting: 50,
                queued: 500,
                dead: 5000,
                seen: 50_000,
                v4_tried: 1900,
                v4_made: 190,
                v6_tried: 310,
                v6_made: 11,
                incoming: 2,
                incoming_seen: 5,
            }
        );
        assert_eq!((p.tried(), p.made()), (2210, 201));
        assert_eq!(tally([], Connects::default()), PeersSample::default());
    }

    #[test]
    fn peers_that_connected_in_are_counted_live_and_at_all() {
        assert_eq!(count_incoming([]), (0, 0));
        assert_eq!(
            count_incoming([
                ("live", 1),
                ("live", 0),
                ("dead", 2),
                ("queued", 0),
                ("connecting", 1),
                ("not_needed", 3),
                ("live", 7),
            ]),
            (2, 5)
        );
        // one that connected in and left between two readings still counts at all
        assert_eq!(count_incoming([("dead", 1)]), (0, 1));
    }

    #[test]
    fn every_state_is_read_only_until_a_peer_reached_it() {
        assert_eq!(scan(false, false), Scan::No);
        assert_eq!(scan(false, true), Scan::No);
        assert_eq!(scan(true, false), Scan::All);
        assert_eq!(scan(true, true), Scan::Live);
    }

    /// `all_states` is librqbit's every-state filter: its JSON says "all" in librqbit's serde shape
    /// (a lookalike, since its type cannot be named or compared), and librqbit's own type takes it
    /// (inferred from `per_peer_stats_snapshot`), so the live-only fallback is never what runs.
    #[test]
    fn the_every_state_filter_is_librqbits_all() {
        #[derive(serde::Deserialize, Default, Debug, PartialEq)]
        enum State {
            #[serde(rename = "all")]
            All,
            #[default]
            #[serde(rename = "live")]
            Live,
        }
        #[derive(serde::Deserialize, Default, Debug, PartialEq)]
        struct Filter {
            #[serde(default)]
            state: State,
        }
        assert_eq!(all_states::<Filter>(), Filter { state: State::All });
        assert_eq!(Filter::default().state, State::Live);
        fn takes<A: serde::de::DeserializeOwned, R>(
            _: impl Fn(&librqbit::ManagedTorrent, A) -> R,
        ) -> bool {
            serde_json::from_value::<A>(serde_json::json!({ "state": "all" })).is_ok()
        }
        assert!(takes(|h, f| h
            .live()
            .map(|l| l.per_peer_stats_snapshot(f).peers.len())));
    }

    #[test]
    fn nothing_running_says_nothing() {
        let mut l = PeersLog::default();
        for t in [0, 15, 400, 10_000] {
            assert_eq!(peers_line(&mut l, &running(0, t + 1), t), None);
        }
    }

    #[test]
    fn the_first_line_comes_15_s_after_a_start_then_every_5_minutes() {
        let mut l = PeersLog::default();
        // A torrent starts at 100.
        assert_eq!(peers_line(&mut l, &running(1, 10), 100), None);
        assert_eq!(peers_line(&mut l, &running(1, 20), 114), None);
        assert!(peers_line(&mut l, &running(1, 30), 115).is_some());
        // The next one 300 s after that line, not a second sooner.
        assert_eq!(peers_line(&mut l, &running(1, 40), 116), None);
        assert_eq!(peers_line(&mut l, &running(1, 50), 414), None);
        assert!(peers_line(&mut l, &running(1, 60), 415).is_some());
        assert_eq!(peers_line(&mut l, &running(1, 70), 714), None);
        assert!(peers_line(&mut l, &running(1, 80), 715).is_some());
    }

    #[test]
    fn no_new_connects_no_line() {
        let mut l = PeersLog::default();
        assert_eq!(peers_line(&mut l, &running(1, 0), 0), None);
        // Due at 15, but nothing was tried yet: the line waits for the first attempt.
        assert_eq!(peers_line(&mut l, &running(1, 0), 15), None);
        assert_eq!(peers_line(&mut l, &running(1, 0), 40), None);
        assert!(peers_line(&mut l, &running(1, 5), 42).is_some());
        // Due again at 342, but the count stood still.
        assert_eq!(peers_line(&mut l, &running(1, 5), 342), None);
        assert_eq!(peers_line(&mut l, &running(1, 5), 900), None);
        assert!(peers_line(&mut l, &running(1, 6), 902).is_some());
    }

    #[test]
    fn counts_that_go_back_after_a_restarted_session_still_count_as_moved() {
        let mut l = PeersLog::default();
        peers_line(&mut l, &running(1, 0), 0);
        assert!(peers_line(&mut l, &running(1, 5000), 15).is_some());
        assert!(peers_line(&mut l, &running(1, 12), 315).is_some());
        assert!(peers_line(&mut l, &running(1, 13), 615).is_some());
    }

    #[test]
    fn another_start_gets_its_own_first_line_but_not_right_after_one() {
        let mut l = PeersLog::default();
        peers_line(&mut l, &running(1, 0), 0);
        assert!(peers_line(&mut l, &running(1, 10), 15).is_some());
        // A second torrent starts at 30: owed at 45, but the last line was at 15 (gap 60).
        assert_eq!(peers_line(&mut l, &running(2, 20), 30), None);
        assert_eq!(peers_line(&mut l, &running(2, 30), 45), None);
        assert_eq!(peers_line(&mut l, &running(2, 40), 74), None);
        assert!(peers_line(&mut l, &running(2, 50), 75).is_some());
        // A start long after: its line 15 s later, not 300 s after the last.
        assert_eq!(peers_line(&mut l, &running(3, 60), 200), None);
        assert!(peers_line(&mut l, &running(3, 70), 215).is_some());
        // A start while one is owed keeps the earlier time.
        assert_eq!(peers_line(&mut l, &running(4, 80), 300), None);
        assert_eq!(peers_line(&mut l, &running(5, 90), 310), None);
        assert!(peers_line(&mut l, &running(5, 100), 315).is_some());
        // Fewer running is no start.
        assert_eq!(peers_line(&mut l, &running(2, 110), 320), None);
        assert_eq!(peers_line(&mut l, &running(2, 120), 400), None);
        assert!(peers_line(&mut l, &running(2, 130), 615).is_some());
    }

    #[test]
    fn a_start_after_an_idle_spell_waits_15_s_again() {
        let mut l = PeersLog::default();
        peers_line(&mut l, &running(1, 0), 0);
        assert!(peers_line(&mut l, &running(1, 10), 15).is_some());
        assert_eq!(peers_line(&mut l, &running(0, 20), 100), None);
        // Long enough after the last line for the 5-minute rule, but the start's own 15 s come first.
        assert_eq!(peers_line(&mut l, &running(1, 30), 1000), None);
        assert_eq!(peers_line(&mut l, &running(1, 40), 1014), None);
        assert!(peers_line(&mut l, &running(1, 50), 1015).is_some());
    }

    #[test]
    fn a_torrent_that_stops_before_its_line_owes_none_to_the_next() {
        let mut l = PeersLog::default();
        // Starts at 0 (a line owed at 15), stops at 5 having tried connects.
        assert_eq!(peers_line(&mut l, &running(1, 10), 0), None);
        assert_eq!(peers_line(&mut l, &running(0, 20), 5), None);
        // Another starts at 100: its own 15 s, not the old torrent's time.
        assert_eq!(peers_line(&mut l, &running(1, 30), 100), None);
        assert_eq!(peers_line(&mut l, &running(1, 40), 114), None);
        assert!(peers_line(&mut l, &running(1, 50), 115).is_some());
    }

    #[test]
    fn the_line_is_an_aggregate_and_names_nothing() {
        let mut l = PeersLog::default();
        peers_line(&mut l, &running(2, 0), 0);
        let s = PeersSample {
            running: 2,
            live: 41,
            connecting: 118,
            queued: 902,
            dead: 377,
            seen: 1438,
            v4_tried: 1900,
            v4_made: 190,
            v6_tried: 310,
            v6_made: 11,
            incoming: 3,
            incoming_seen: 4,
        };
        let t = peers_line(&mut l, &s, 15).unwrap();
        assert_eq!(
            t,
            "Peers: 2 running; 41 connected, 118 connecting, 902 waiting, 377 failed, 1438 known; connects 2210 tried, 201 made (IPv4 190 of 1900, IPv6 11 of 310)"
        );
        let b = t.as_bytes();
        // No hex run that could be a hash, no dotted address, no port after a colon.
        let mut hex = 0;
        for (i, &c) in b.iter().enumerate() {
            hex = if c.is_ascii_hexdigit() { hex + 1 } else { 0 };
            assert!(hex < 8, "hex run in {t}");
            if c == b'.' || c == b':' {
                let next = b.get(i + 1).copied().unwrap_or(b' ');
                let prev = if i > 0 { b[i - 1] } else { b' ' };
                assert!(
                    !next.is_ascii_digit() && !prev.is_ascii_digit(),
                    "address-like {} in {t}",
                    c as char
                );
            }
        }
        assert!(!t.contains('/') && !t.contains('['), "{t}");
        assert_eq!(crate::log::redact(&t), t);
    }
}
