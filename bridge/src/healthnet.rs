//! Stream health's network side, a thin shell over `health.rs`: one IPv4 UDP socket on a port
//! the OS picks, bound the first time it is needed, a task that hands each datagram to the
//! request it answers (by transaction id, and only from the address asked), tracker names
//! resolved with a deadline and checked like any tracker, and the round driver. Nothing here
//! decides what to ask or what to take.

use crate::health::{
    self, connect_packet, parse_connect, parse_scrape, reply_from_ok, scrape_packet, targets, Age,
    Budget, Cache, Counts, Entry, Fact, Hash, Rank, Refused, Request, State,
};
use crate::netguard::{tracker_addrs_ok, tracker_target, TrackerTarget};
use std::{
    collections::HashMap,
    net::SocketAddr,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{net::UdpSocket, sync::oneshot};

/// Which addresses a tracker may have.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    /// Public and not this machine (`tracker_addrs_ok`), as for any tracker.
    Public,
    /// Tests only: 127.0.0.1 trackers. It does not exist in a non-test build.
    #[cfg(test)]
    TestLoopback,
}

impl Scope {
    fn addrs_ok(self, addrs: &[SocketAddr]) -> bool {
        match self {
            Scope::Public => tracker_addrs_ok(Some(addrs), &crate::trackers::is_self),
            #[cfg(test)]
            Scope::TestLoopback => !addrs.is_empty() && addrs.iter().all(|a| a.ip().is_loopback()),
        }
    }

    fn target(self, t: &str) -> Option<TrackerTarget> {
        if !url::Url::parse(t.trim()).is_ok_and(|u| u.scheme() == "udp") {
            return None;
        }
        match self {
            Scope::Public => tracker_target(t).ok(),
            #[cfg(test)]
            Scope::TestLoopback => {
                let u = url::Url::parse(t).ok()?;
                let port = u.port()?;
                match u.host()? {
                    url::Host::Ipv4(ip) => {
                        Some(TrackerTarget::Addr(SocketAddr::new(ip.into(), port)))
                    }
                    // `udp:` is no special scheme: its host is not parsed as an address
                    url::Host::Domain(d) => Some(match d.parse::<std::net::IpAddr>() {
                        Ok(ip) => TrackerTarget::Addr(SocketAddr::new(ip, port)),
                        Err(_) => TrackerTarget::Name(d.to_string(), port),
                    }),
                    url::Host::Ipv6(_) => None,
                }
            }
        }
    }
}

/// One hash of a request, with what the bridge knows of it.
#[derive(Debug, Clone)]
pub struct Ask {
    pub hash: Hash,
    /// In the bridge's index.
    pub known: bool,
    /// From its info dict (an indexed torrent's is always read; see `Store::health_private`).
    pub private: bool,
    /// Its own trackers this run found usable.
    pub own: Vec<String>,
}

/// Why a request is not answered.
#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The setting `health` is off: 403.
    Off,
    /// `CALLS_PER_MIN` spent: 429.
    Busy,
    /// 400.
    Bad(String),
}

/// What one round asked of one tracker came to.
enum Outcome {
    Answered(Duration, Vec<(Hash, Counts)>),
    Missed,
    /// Not asked (its packet budget spent, no socket): no answer and no miss.
    Skipped,
}

struct Inner {
    cache: Cache,
    rank: Rank,
    calls: Budget,
    new: Budget,
    deep: Budget,
    per: HashMap<String, Budget>,
    conns: HashMap<SocketAddr, (u64, Instant)>,
    pins: HashMap<String, (SocketAddr, Instant)>,
    /// The last round's trackers asked and answering.
    last: (usize, usize),
}

type Waiters = Arc<Mutex<HashMap<u32, (SocketAddr, oneshot::Sender<Vec<u8>>)>>>;

pub struct Health {
    bind: SocketAddr,
    scope: Scope,
    round_for: Duration,
    sock: tokio::sync::OnceCell<Arc<UdpSocket>>,
    waiting: Waiters,
    inner: Mutex<Inner>,
    /// A round is running: one at a time (`Running` sets it back).
    round: Arc<std::sync::atomic::AtomicBool>,
    /// One DHT sample at a time.
    pub dht_slot: tokio::sync::Semaphore,
    #[cfg(test)]
    dns: Mutex<HashMap<String, Vec<SocketAddr>>>,
    #[cfg(test)]
    lookups: std::sync::atomic::AtomicUsize,
}

impl Health {
    /// The bridge's own: a socket on every IPv4 interface, port 0 (outbound only), public trackers.
    pub fn public() -> Health {
        Health::new(
            SocketAddr::from(([0, 0, 0, 0], 0)),
            Scope::Public,
            health::ROUND,
        )
    }

    fn new(bind: SocketAddr, scope: Scope, round_for: Duration) -> Health {
        let min = Duration::from_secs(60);
        Health {
            bind,
            scope,
            round_for,
            sock: tokio::sync::OnceCell::new(),
            waiting: Arc::default(),
            inner: Mutex::new(Inner {
                cache: Cache::default(),
                rank: Rank::default(),
                calls: Budget::new(health::CALLS_PER_MIN, min),
                new: Budget::new(health::NEW_PER_10_MIN, Duration::from_secs(600)),
                deep: Budget::new(health::DEEP_PER_MIN, min),
                per: HashMap::new(),
                conns: HashMap::new(),
                pins: HashMap::new(),
                last: (0, 0),
            }),
            round: Arc::default(),
            dht_slot: tokio::sync::Semaphore::new(1),
            #[cfg(test)]
            dns: Mutex::default(),
            #[cfg(test)]
            lookups: Default::default(),
        }
    }

    /// The setting, the route's budget, then the body (`parse_request`).
    pub fn admit(&self, on: bool, body: &[u8], now: Instant) -> Result<Request, Refusal> {
        if !on {
            return Err(Refusal::Off);
        }
        if !self.inner.lock().unwrap().calls.take(1, now) {
            return Err(Refusal::Busy);
        }
        health::parse_request(body).map_err(Refusal::Bad)
    }

    /// May a deep check sample the DHT now (`DEEP_PER_MIN`)?
    pub fn deep_ok(&self, now: Instant) -> bool {
        self.inner.lock().unwrap().deep.take(1, now)
    }

    /// `/bridge`'s `health.trackers`: the usable public UDP trackers, and of them those whose last
    /// answer came.
    pub fn trackers(&self, public: &[String]) -> (usize, usize) {
        let usable: Vec<String> = public
            .iter()
            .filter(|t| self.scope.target(t).is_some())
            .cloned()
            .collect();
        (
            usable.len(),
            self.inner.lock().unwrap().rank.answering(&usable),
        )
    }

    /// Facts for every ask: from the cache when fresh; else one round (if none is running, at most
    /// `round_for`, the new hashes held to `NEW_PER_10_MIN`), the rest pending. Also the round's
    /// trackers asked and answering (the last round's when none ran).
    pub async fn check(
        self: &Arc<Self>,
        asks: &[Ask],
        public: &[String],
    ) -> (Vec<(Hash, Fact)>, (usize, usize)) {
        let now = Instant::now();
        let ask: Vec<&Ask> = {
            let mut g = self.inner.lock().unwrap();
            g.cache.sweep(now);
            let new = asks
                .iter()
                .filter(|a| !a.private && g.cache.get(&a.hash, now).is_none())
                .count();
            let mut granted = g.new.grant(new, now);
            asks.iter()
                .filter(|a| !a.private)
                .filter(|a| match g.cache.get(&a.hash, now) {
                    Some((_, Age::Fresh)) => false,
                    Some(_) => true,
                    None if granted > 0 => {
                        granted -= 1;
                        true
                    }
                    None => false,
                })
                .collect()
        };
        if !ask.is_empty() {
            if let Some(guard) = Running::take(&self.round) {
                let plan = {
                    let g = self.inner.lock().unwrap();
                    let mut by: Vec<(String, Vec<Hash>)> = Vec::new();
                    for a in &ask {
                        for t in targets(a.known, a.private, &a.own, public, &g.rank, now) {
                            match by.iter_mut().find(|(k, _)| *k == t) {
                                Some((_, v)) => v.push(a.hash),
                                None => by.push((t, vec![a.hash])),
                            }
                        }
                    }
                    by
                };
                let me = self.clone();
                // spawned: the round ends and is remembered even if the page stops waiting
                let _ = tokio::spawn(async move {
                    let _g = guard;
                    me.run_round(plan).await
                })
                .await;
            }
        }
        let now = Instant::now();
        let g = self.inner.lock().unwrap();
        let facts = asks
            .iter()
            .map(|a| {
                let cached = g.cache.get(&a.hash, now);
                let state = match (a.private, cached) {
                    (true, _) => State::Private,
                    (_, Some((_, Age::Fresh))) => State::Fresh,
                    (_, Some((_, Age::Stale))) => State::Stale,
                    _ => State::Pending,
                };
                let swarm = cached
                    .filter(|(_, age)| !a.private && *age != Age::Old)
                    .map(|(e, _)| (e.counts, e.n, now.saturating_duration_since(e.at).as_secs()));
                (
                    a.hash,
                    Fact {
                        state,
                        swarm,
                        dht: None,
                        piece: None,
                        own: None,
                    },
                )
            })
            .collect();
        (facts, g.last)
    }

    async fn run_round(self: Arc<Self>, plan: Vec<(String, Vec<Hash>)>) {
        let deadline = tokio::time::Instant::now() + self.round_for;
        let mut set = tokio::task::JoinSet::new();
        for (t, hashes) in plan {
            let me = self.clone();
            set.spawn(async move {
                let o = me.ask_tracker(&t, &hashes, deadline).await;
                (t, o)
            });
        }
        let mut done = Vec::new();
        while let Some(r) = set.join_next().await {
            if let Ok(x) = r {
                done.push(x);
            }
        }
        let now = Instant::now();
        let mut g = self.inner.lock().unwrap();
        let mut answers = Vec::new();
        let (mut asked, mut answered) = (0, 0);
        for (t, o) in done {
            match o {
                Outcome::Answered(lat, a) => {
                    g.rank.answered(&t, lat, now);
                    answers.push(a);
                    asked += 1;
                    answered += 1;
                }
                Outcome::Missed => {
                    g.rank.missed(&t, now);
                    asked += 1;
                }
                Outcome::Skipped => {}
            }
        }
        for (h, (counts, n)) in health::merge(&answers) {
            g.cache.put(h, Entry { counts, n, at: now });
        }
        g.last = (asked, answered);
    }

    async fn socket(&self) -> Option<Arc<UdpSocket>> {
        self.sock
            .get_or_try_init(|| async {
                let s = Arc::new(UdpSocket::bind(self.bind).await?);
                tokio::spawn(receive(s.clone(), self.waiting.clone()));
                Ok::<_, std::io::Error>(s)
            })
            .await
            .ok()
            .cloned()
    }

    /// The tracker's checked IPv4 address: pinned for `PIN_TTL`, else its name resolved within
    /// `DNS` (and the round), every address checked, the first IPv4 one taken.
    async fn address(&self, t: &str, deadline: tokio::time::Instant) -> Option<SocketAddr> {
        let (name, port) = match self.scope.target(t)? {
            TrackerTarget::Addr(a) => {
                return (a.is_ipv4() && self.scope.addrs_ok(&[a])).then_some(a)
            }
            TrackerTarget::Name(n, p) => (n, p),
        };
        let now = Instant::now();
        if let Some((a, at)) = self.inner.lock().unwrap().pins.get(t) {
            if now.saturating_duration_since(*at) < health::PIN_TTL {
                return Some(*a);
            }
        }
        let until = deadline.min(tokio::time::Instant::now() + health::DNS);
        let addrs = tokio::time::timeout_at(until, self.lookup(&name, port))
            .await
            .ok()
            .flatten()?;
        if !self.scope.addrs_ok(&addrs) {
            return None;
        }
        let a = *addrs.iter().find(|a| a.is_ipv4())?;
        self.inner
            .lock()
            .unwrap()
            .pins
            .insert(t.to_string(), (a, Instant::now()));
        Some(a)
    }

    async fn lookup(&self, name: &str, port: u16) -> Option<Vec<SocketAddr>> {
        #[cfg(test)]
        if self.scope == Scope::TestLoopback {
            self.lookups
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            return self.dns.lock().unwrap().get(name).cloned();
        }
        tokio::net::lookup_host((name, port))
            .await
            .ok()
            .map(|it| it.collect())
    }

    /// One datagram out, its answer back (from `to` only, the same transaction), or nothing by the
    /// deadline. No retransmit.
    async fn exchange(
        &self,
        sock: &UdpSocket,
        to: SocketAddr,
        packet: &[u8],
        txid: u32,
        deadline: tokio::time::Instant,
    ) -> Option<Vec<u8>> {
        let (tx, rx) = oneshot::channel();
        self.waiting.lock().unwrap().insert(txid, (to, tx));
        let got = match sock.send_to(packet, to).await {
            Ok(_) => tokio::time::timeout_at(deadline, rx)
                .await
                .ok()
                .and_then(Result::ok),
            Err(_) => None,
        };
        self.waiting.lock().unwrap().remove(&txid);
        got
    }

    /// `n` packets to tracker `t` within its budget (`TRACKER_BURST`, one a second), or none.
    fn packets(&self, t: &str, n: usize) -> bool {
        let burst = health::TRACKER_BURST;
        self.inner
            .lock()
            .unwrap()
            .per
            .entry(t.to_string())
            .or_insert_with(|| Budget::new(burst, Duration::from_secs(burst as u64)))
            .take(n, Instant::now())
    }

    async fn ask_tracker(
        &self,
        t: &str,
        hashes: &[Hash],
        deadline: tokio::time::Instant,
    ) -> Outcome {
        let started = Instant::now();
        let Some(addr) = self.address(t, deadline).await else {
            return Outcome::Missed;
        };
        let chunks: Vec<&[Hash]> = hashes.chunks(health::PER_PACKET).collect();
        let conn = self
            .inner
            .lock()
            .unwrap()
            .conns
            .get(&addr)
            .filter(|(_, at)| at.elapsed() < health::CONN_TTL)
            .map(|(c, _)| *c);
        let Some(sock) = self.socket().await else {
            return Outcome::Skipped;
        };
        let conn = match conn {
            Some(c) => c,
            None => {
                if !self.packets(t, 1) {
                    return Outcome::Skipped;
                }
                let tx = txid();
                let got = self
                    .exchange(&sock, addr, &connect_packet(tx), tx, deadline)
                    .await;
                let Some(c) = got.and_then(|r| parse_connect(&r, tx).ok()) else {
                    return Outcome::Missed;
                };
                self.inner
                    .lock()
                    .unwrap()
                    .conns
                    .insert(addr, (c, Instant::now()));
                c
            }
        };
        if !self.packets(t, chunks.len()) {
            return Outcome::Skipped;
        }
        let mut out = Vec::new();
        let mut missed = false;
        // at most two packets (`MAX_HASHES`), one after the other, under the same deadline
        for c in &chunks {
            let tx = txid();
            let got = self
                .exchange(&sock, addr, &scrape_packet(conn, tx, c), tx, deadline)
                .await;
            match got.as_deref().map(|b| parse_scrape(b, tx, c.len())) {
                Some(Ok(counts)) => out.extend(c.iter().copied().zip(counts)),
                Some(Err(Refused::Error)) => {
                    // its connection id may have run out: the next round connects again
                    self.inner.lock().unwrap().conns.remove(&addr);
                    missed = true;
                }
                _ => missed = true,
            }
        }
        if missed {
            Outcome::Missed
        } else {
            Outcome::Answered(started.elapsed(), out)
        }
    }
}

/// The one round running; dropped, the next may start.
struct Running(Arc<std::sync::atomic::AtomicBool>);

impl Running {
    fn take(flag: &Arc<std::sync::atomic::AtomicBool>) -> Option<Running> {
        use std::sync::atomic::Ordering::SeqCst;
        flag.compare_exchange(false, true, SeqCst, SeqCst)
            .ok()
            .map(|_| Running(flag.clone()))
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        self.0.store(false, std::sync::atomic::Ordering::SeqCst);
    }
}

/// 32 bits from the OS RNG.
fn txid() -> u32 {
    use rand::TryRngCore;
    rand::rngs::OsRng
        .try_next_u32()
        .unwrap_or_else(|_| rand::random())
}

/// Hands each datagram to the request it answers: its transaction id waited for, and only from
/// the address that request went to. Anything else is dropped unread.
async fn receive(sock: Arc<UdpSocket>, waiting: Waiters) {
    let mut buf = [0u8; 2048];
    loop {
        let Ok((n, from)) = sock.recv_from(&mut buf).await else {
            tokio::time::sleep(Duration::from_millis(50)).await;
            continue;
        };
        if n < 8 {
            continue;
        }
        let tx = u32::from_be_bytes(buf[4..8].try_into().unwrap());
        let mut w = waiting.lock().unwrap();
        if w.get(&tx).is_some_and(|(to, _)| reply_from_ok(from, *to)) {
            if let Some((_, s)) = w.remove(&tx) {
                let _ = s.send(buf[..n].to_vec());
            }
        }
    }
}

/// Distinct peer addresses the DHT gives for `id` within `DHT_FOR`, at most `DHT_CAP`; the lookup
/// is dropped then. `announce_port` is `None`: librqbit-dht 9.1 sends an announce only when given
/// a port (`RecursiveRequestCallbacksGetPeers::on_request_end` returns at once on `None`), so
/// this only asks. `None` without a DHT (the setting `dht` off).
pub async fn dht_count(session: &librqbit::Session, id: librqbit::dht::Id20) -> Option<u32> {
    use tokio_stream::StreamExt;
    let dht = session.get_dht()?.clone();
    let mut peers = dht.get_peers(id, None);
    let mut seen = std::collections::HashSet::new();
    let end = tokio::time::Instant::now() + health::DHT_FOR;
    while seen.len() < health::DHT_CAP {
        match tokio::time::timeout_at(end, peers.next()).await {
            Ok(Some(a)) => {
                seen.insert(a);
            }
            _ => break,
        }
    }
    Some(seen.len() as u32)
}

#[cfg(test)]
mod tests {
    //! In process against a fake UDP tracker on 127.0.0.1 (`Scope::TestLoopback`, cfg(test) only):
    //! a release build has no way to reach loopback.
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Act {
        Good,
        FromElsewhere,
        WrongTxid,
        WrongLength,
        Error,
        Silent,
        Huge,
    }

    struct Fake {
        url: String,
        packets: Arc<AtomicUsize>,
        connects: Arc<AtomicUsize>,
        /// Hashes per scrape packet received.
        sizes: Arc<Mutex<Vec<usize>>>,
    }

    async fn fake(act: Act) -> Fake {
        let s = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let other = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let port = s.local_addr().unwrap().port();
        let packets = Arc::new(AtomicUsize::new(0));
        let connects = Arc::new(AtomicUsize::new(0));
        let sizes = Arc::new(Mutex::new(Vec::new()));
        let (p, c, z) = (packets.clone(), connects.clone(), sizes.clone());
        tokio::spawn(async move {
            let mut buf = [0u8; 2048];
            loop {
                let Ok((n, from)) = s.recv_from(&mut buf).await else {
                    return;
                };
                p.fetch_add(1, Ordering::SeqCst);
                let b = &buf[..n];
                let action = u32::from_be_bytes(b[8..12].try_into().unwrap());
                let mut tx = u32::from_be_bytes(b[12..16].try_into().unwrap());
                if act == Act::WrongTxid {
                    tx = tx.wrapping_add(1);
                }
                let mut r = Vec::new();
                if action == 0 {
                    c.fetch_add(1, Ordering::SeqCst);
                    r.extend_from_slice(&0u32.to_be_bytes());
                    r.extend_from_slice(&tx.to_be_bytes());
                    r.extend_from_slice(&0xc0ffee_u64.to_be_bytes());
                } else {
                    let k = (n - 16) / 20;
                    z.lock().unwrap().push(k);
                    let a: u32 = if act == Act::Error { 3 } else { 2 };
                    r.extend_from_slice(&a.to_be_bytes());
                    r.extend_from_slice(&tx.to_be_bytes());
                    if act == Act::Error {
                        r.extend_from_slice(b"not today");
                    } else {
                        for i in 0..k {
                            let s = if act == Act::Huge {
                                u32::MAX
                            } else {
                                10 + b[16 + 20 * i] as u32
                            };
                            for v in [s, 7, 3] {
                                r.extend_from_slice(&v.to_be_bytes());
                            }
                        }
                        if act == Act::WrongLength {
                            r.push(0);
                        }
                    }
                }
                match act {
                    Act::Silent => {}
                    Act::FromElsewhere => {
                        let _ = other.send_to(&r, from).await;
                    }
                    _ => {
                        let _ = s.send_to(&r, from).await;
                    }
                }
            }
        });
        Fake {
            url: format!("udp://127.0.0.1:{port}/announce"),
            packets,
            connects,
            sizes,
        }
    }

    fn net() -> Arc<Health> {
        Arc::new(Health::new(
            SocketAddr::from(([127, 0, 0, 1], 0)),
            Scope::TestLoopback,
            Duration::from_millis(300),
        ))
    }

    fn ask(n: u8) -> Ask {
        Ask {
            hash: [n; 20],
            known: false,
            private: false,
            own: vec![],
        }
    }

    #[tokio::test]
    async fn a_tracker_answers_and_the_answer_is_cached() {
        let f = fake(Act::Good).await;
        let h = net();
        let (facts, tr) = h.check(&[ask(1)], std::slice::from_ref(&f.url)).await;
        assert_eq!(tr, (1, 1));
        assert_eq!(facts[0].1.state, State::Fresh);
        assert_eq!(facts[0].1.swarm, Some((Counts { s: 11, c: 7, l: 3 }, 1, 0)));
        // asked again: from the cache, no packet
        let before = f.packets.load(Ordering::SeqCst);
        let (facts, _) = h.check(&[ask(1)], std::slice::from_ref(&f.url)).await;
        assert_eq!(facts[0].1.state, State::Fresh);
        assert_eq!(f.packets.load(Ordering::SeqCst), before);
        // the connection id is used again for a new hash: one scrape, no connect
        h.check(&[ask(2)], std::slice::from_ref(&f.url)).await;
        assert_eq!(f.connects.load(Ordering::SeqCst), 1);
        assert_eq!(f.packets.load(Ordering::SeqCst), before + 1);
        assert_eq!(h.trackers(std::slice::from_ref(&f.url)), (1, 1));
    }

    #[tokio::test]
    async fn answers_that_do_not_fit_are_misses() {
        for act in [
            Act::FromElsewhere,
            Act::WrongTxid,
            Act::WrongLength,
            Act::Error,
            Act::Silent,
        ] {
            let f = fake(act).await;
            let h = net();
            let (facts, tr) = h.check(&[ask(1)], std::slice::from_ref(&f.url)).await;
            assert_eq!(tr, (1, 0));
            assert_eq!(facts[0].1.state, State::Pending);
            assert_eq!(facts[0].1.swarm, None);
            assert!(f.packets.load(Ordering::SeqCst) >= 1);
        }
    }

    #[tokio::test]
    async fn a_hundred_hashes_go_in_two_packets_and_counts_are_clamped() {
        let f = fake(Act::Huge).await;
        let h = net();
        let asks: Vec<Ask> = (0..100).map(ask).collect();
        let (facts, tr) = h.check(&asks, std::slice::from_ref(&f.url)).await;
        assert_eq!(tr, (1, 1));
        let mut sizes = f.sizes.lock().unwrap().clone();
        sizes.sort();
        assert_eq!(sizes, vec![26, 74]);
        assert!(facts
            .iter()
            .all(|(_, x)| x.state == State::Fresh && x.swarm.unwrap().0.s == health::COUNT_MAX));
    }

    #[tokio::test]
    async fn three_misses_and_the_tracker_is_left_alone() {
        let f = fake(Act::Silent).await;
        let h = net();
        for i in 0..3 {
            h.check(&[ask(i)], std::slice::from_ref(&f.url)).await;
        }
        let n = f.packets.load(Ordering::SeqCst);
        assert_eq!(n, 3);
        let (_, tr) = h.check(&[ask(9)], std::slice::from_ref(&f.url)).await;
        assert_eq!(tr, (0, 0));
        assert_eq!(f.packets.load(Ordering::SeqCst), n);
    }

    #[tokio::test]
    async fn one_round_at_a_time_and_a_second_request_reads_the_cache() {
        let f = fake(Act::Silent).await;
        let h = net();
        let (h2, url) = (h.clone(), f.url.clone());
        let first = tokio::spawn(async move { h2.check(&[ask(1)], &[url]).await });
        tokio::time::sleep(Duration::from_millis(100)).await;
        let started = Instant::now();
        let (facts, _) = h.check(&[ask(2)], std::slice::from_ref(&f.url)).await;
        assert!(
            started.elapsed() < Duration::from_millis(150),
            "it did not wait for a round"
        );
        assert_eq!(facts[0].1.state, State::Pending);
        first.await.unwrap();
        assert_eq!(
            f.packets.load(Ordering::SeqCst),
            1,
            "only the first round asked"
        );
    }

    #[tokio::test]
    async fn a_private_torrent_is_never_asked_about() {
        let f = fake(Act::Good).await;
        let h = net();
        let a = Ask {
            private: true,
            known: true,
            own: vec![f.url.clone()],
            ..ask(1)
        };
        let (facts, _) = h.check(&[a], std::slice::from_ref(&f.url)).await;
        assert_eq!(facts[0].1.state, State::Private);
        assert_eq!(facts[0].1.swarm, None);
        assert_eq!(f.packets.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn a_name_is_resolved_once_and_its_address_pinned() {
        let f = fake(Act::Good).await;
        let port = f
            .url
            .rsplit(':')
            .next()
            .unwrap()
            .split('/')
            .next()
            .unwrap()
            .to_string();
        let named = format!("udp://tracker.example.org:{port}/announce");
        let h = net();
        h.dns.lock().unwrap().insert(
            "tracker.example.org".into(),
            vec![format!("127.0.0.1:{port}").parse().unwrap()],
        );
        h.check(&[ask(1)], std::slice::from_ref(&named)).await;
        h.check(&[ask(2)], std::slice::from_ref(&named)).await;
        assert_eq!(h.lookups.load(Ordering::SeqCst), 1);
        assert_eq!(
            f.packets.load(Ordering::SeqCst),
            3,
            "a connect and two scrapes"
        );
        // a name pointing somewhere the scope refuses is never sent to
        let bad = format!("udp://elsewhere.example.org:{port}/announce");
        h.dns.lock().unwrap().insert(
            "elsewhere.example.org".into(),
            vec!["93.184.216.34:6969".parse().unwrap()],
        );
        let (_, tr) = h.check(&[ask(3)], &[bad]).await;
        assert_eq!(tr, (1, 0));
        assert_eq!(f.packets.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn a_trackers_packet_budget_holds() {
        let f = fake(Act::Good).await;
        let h = net();
        // connect + scrape, then two scrapes: the burst of 4 is spent
        for i in 0..3 {
            h.check(&[ask(i)], std::slice::from_ref(&f.url)).await;
        }
        assert_eq!(f.packets.load(Ordering::SeqCst), 4);
        let (facts, tr) = h.check(&[ask(9)], std::slice::from_ref(&f.url)).await;
        assert_eq!(tr, (0, 0));
        assert_eq!(facts[0].1.state, State::Pending);
        assert_eq!(f.packets.load(Ordering::SeqCst), 4);
    }

    #[test]
    fn admission_is_the_setting_the_budget_then_the_body() {
        let h = Health::new(
            SocketAddr::from(([127, 0, 0, 1], 0)),
            Scope::TestLoopback,
            health::ROUND,
        );
        let now = Instant::now();
        let body = br#"{"h":["08ada5a7a6183aae1e09d831df6748d566095a10"]}"#;
        assert_eq!(h.admit(false, body, now), Err(Refusal::Off));
        assert!(h.admit(true, body, now).is_ok());
        assert!(matches!(h.admit(true, b"{}", now), Err(Refusal::Bad(_))));
        for _ in 2..health::CALLS_PER_MIN {
            assert!(h.admit(true, body, now).is_ok());
        }
        assert_eq!(h.admit(true, body, now), Err(Refusal::Busy));
        assert!(h.admit(true, body, now + Duration::from_secs(60)).is_ok());
        for _ in 0..health::DEEP_PER_MIN {
            assert!(h.deep_ok(now));
        }
        assert!(!h.deep_ok(now));
    }

    #[test]
    fn only_udp_trackers_are_targets_and_the_public_scope_refuses_loopback() {
        assert!(Scope::Public
            .target("http://tracker.example.org/announce")
            .is_none());
        assert!(Scope::Public
            .target("udp://127.0.0.1:6969/announce")
            .is_none());
        assert!(Scope::Public
            .target("udp://tracker.example.org:6969/announce")
            .is_some());
        assert!(!Scope::Public.addrs_ok(&["127.0.0.1:6969".parse().unwrap()]));
        assert!(!Scope::Public.addrs_ok(&[]));
        assert!(Scope::Public.addrs_ok(&["93.184.216.34:6969".parse().unwrap()]));
    }
}
