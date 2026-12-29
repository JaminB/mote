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
    sync::{Arc, Mutex, Weak},
    time::{Duration, Instant},
};
use tokio::{net::UdpSocket, sync::oneshot};

use crate::egress::{Gate, Purpose};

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
    /// The gate is closed: 503.
    Stopped,
    /// Behind a proxy, which carries no UDP: 503.
    Proxied,
    /// 400.
    Bad(String),
}

/// What one round asked of one tracker came to.
enum Outcome {
    Answered(Duration, Vec<(Hash, Counts)>),
    Missed,
    /// Not asked (its packet budget spent, no socket, no place to look its name up): no answer and
    /// no miss.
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
    gate: Gate,
    /// The socket and the gate's number it was made under. Its receive task holds it and ends with that number.
    sock: tokio::sync::Mutex<Option<(u64, Weak<UdpSocket>)>>,
    waiting: Waiters,
    inner: Mutex<Inner>,
    /// A round is running: one at a time (`Running` sets it back).
    round: Arc<std::sync::atomic::AtomicBool>,
    /// The setting `health`: off, nothing more is sent, also by a round already running.
    pub on: std::sync::atomic::AtomicBool,
    /// One DHT sample at a time (held until its lookups have ended, also when the page left).
    pub dht_slot: Arc<tokio::sync::Semaphore>,
    /// Where its names are looked up (`egress::places`).
    places: Arc<tokio::sync::Semaphore>,
    #[cfg(test)]
    dns: Mutex<HashMap<String, Vec<SocketAddr>>>,
    #[cfg(test)]
    lookups: std::sync::atomic::AtomicUsize,
}

impl Health {
    /// The bridge's own: a socket on every IPv4 interface, port 0 (outbound only), public trackers.
    pub fn public(on: bool, gate: Gate) -> Health {
        let h = Health::new(
            SocketAddr::from(([0, 0, 0, 0], 0)),
            Scope::Public,
            health::ROUND,
            gate,
        );
        h.on.store(on, std::sync::atomic::Ordering::Relaxed);
        h
    }

    fn new(bind: SocketAddr, scope: Scope, round_for: Duration, gate: Gate) -> Health {
        let min = Duration::from_secs(60);
        Health {
            bind,
            scope,
            round_for,
            gate,
            sock: Default::default(),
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
            on: std::sync::atomic::AtomicBool::new(true),
            dht_slot: Arc::new(tokio::sync::Semaphore::new(1)),
            places: crate::egress::places(),
            #[cfg(test)]
            dns: Mutex::default(),
            #[cfg(test)]
            lookups: Default::default(),
        }
    }

    /// The setting, the route's budget, then the body (`parse_request`).
    pub fn admit(&self, body: &[u8], now: Instant) -> Result<Request, Refusal> {
        if !self.on.load(std::sync::atomic::Ordering::Relaxed) {
            return Err(Refusal::Off);
        }
        if self.gate.closed() {
            return Err(Refusal::Stopped);
        }
        if self.gate.proxied() {
            return Err(Refusal::Proxied);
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
    /// trackers asked and answering (the last round's when none ran). The new-hash budget is spent
    /// only on hashes a round that starts really asks about (one with a tracker to ask).
    pub async fn check(
        self: &Arc<Self>,
        asks: &[Ask],
        public: &[String],
    ) -> (Vec<(Hash, Fact)>, (usize, usize)) {
        let now = Instant::now();
        let wanted = {
            let mut g = self.inner.lock().unwrap();
            g.cache.sweep(now);
            asks.iter()
                .any(|a| !a.private && !matches!(g.cache.get(&a.hash, now), Some((_, Age::Fresh))))
        };
        if wanted {
            if let Some(guard) = Running::take(&self.round) {
                let plan = {
                    let mut g = self.inner.lock().unwrap();
                    let with: Vec<(&Ask, Vec<String>)> = asks
                        .iter()
                        .filter(|a| !a.private)
                        .filter(|a| !matches!(g.cache.get(&a.hash, now), Some((_, Age::Fresh))))
                        .map(|a| (a, targets(a.known, a.private, &a.own, public, &g.rank, now)))
                        .filter(|(_, t)| !t.is_empty())
                        .collect();
                    let new = with
                        .iter()
                        .filter(|(a, _)| g.cache.get(&a.hash, now).is_none())
                        .count();
                    // reserved now, and given back after the round for those no scrape carried
                    let mut granted = g.new.grant(new, now);
                    let mut reserved: Vec<Hash> = Vec::new();
                    let per: Vec<(Hash, Vec<String>)> = with
                        .into_iter()
                        .filter(|(a, _)| {
                            if g.cache.get(&a.hash, now).is_some() {
                                return true;
                            }
                            let ok = granted > 0;
                            granted = granted.saturating_sub(1);
                            if ok {
                                reserved.push(a.hash);
                            }
                            ok
                        })
                        .map(|(a, t)| (a.hash, t))
                        .collect();
                    (health::plan(&per, public), reserved)
                };
                let (plan, reserved) = plan;
                if plan.is_empty() {
                    // a round with no tracker to ask: it asked none
                    self.inner.lock().unwrap().last = (0, 0);
                    return self.answer(asks);
                }
                let me = self.clone();
                // spawned: the round ends and is remembered even if the page stops waiting
                let _ = tokio::spawn(async move {
                    let _g = guard;
                    let gate = me.gate.clone();
                    let new = reserved.len();
                    // cut off with the way it began under, and then it gave nothing back itself
                    let round = me.clone().run_round(plan, reserved);
                    if gate.run(Purpose::Torrent, round).await.is_err() {
                        me.inner.lock().unwrap().new.refund(new);
                    }
                })
                .await;
            }
        }
        self.answer(asks)
    }

    /// Each ask as the cache now has it, and the last round's trackers asked and answering.
    fn answer(&self, asks: &[Ask]) -> (Vec<(Hash, Fact)>, (usize, usize)) {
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
                    .map(|(e, _)| {
                        (
                            e.counts,
                            e.n,
                            e.a,
                            now.saturating_duration_since(e.at).as_secs(),
                            e.ns,
                        )
                    });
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

    /// `reserved`: new hashes charged to the new-hash budget for this round; those no scrape
    /// carried (no address, or the tracker's packet budget spent) are given back at its end.
    async fn run_round(self: Arc<Self>, plan: Vec<(String, Vec<Hash>)>, reserved: Vec<Hash>) {
        let started = Instant::now();
        let deadline = tokio::time::Instant::now() + self.round_for;
        // every name first: one address under two names (or two spellings) is asked once, and
        // its answer counts once
        let mut set = tokio::task::JoinSet::new();
        for (t, hashes) in plan {
            let me = self.clone();
            set.spawn(async move {
                let a = me.address(&t, deadline).await;
                (t, hashes, a)
            });
        }
        let mut groups: Vec<(SocketAddr, Vec<String>, Vec<Hash>)> = Vec::new();
        let mut done: Vec<(Vec<String>, Outcome)> = Vec::new();
        while let Some(r) = set.join_next().await {
            let Ok((t, hashes, a)) = r else { continue };
            match a {
                Err(o) => done.push((vec![t], o)),
                Ok(a) => match groups.iter_mut().find(|g| g.0 == a) {
                    Some(g) => {
                        g.1.push(t);
                        for h in hashes {
                            if !g.2.contains(&h) {
                                g.2.push(h);
                            }
                        }
                    }
                    None => groups.push((a, vec![t], hashes)),
                },
            }
        }
        let mut set = tokio::task::JoinSet::new();
        for (addr, names, hashes) in groups {
            let me = self.clone();
            set.spawn(async move {
                let o = me.ask_tracker(addr, &hashes, deadline, started).await;
                (names, o, hashes)
            });
        }
        let mut sent: std::collections::HashSet<Hash> = std::collections::HashSet::new();
        while let Some(r) = set.join_next().await {
            if let Ok((names, o, hashes)) = r {
                if !matches!(o, Outcome::Skipped) {
                    sent.extend(hashes);
                }
                done.push((names, o));
            }
        }
        let now = Instant::now();
        let mut g = self.inner.lock().unwrap();
        let mut answers = Vec::new();
        let mut by = Vec::new();
        let (mut asked, mut answered) = (0, 0);
        for (names, o) in done {
            match o {
                Outcome::Answered(lat, a) => {
                    by.push((names, lat));
                    answers.push(a);
                    asked += 1;
                    answered += 1;
                }
                Outcome::Missed => {
                    for t in &names {
                        g.rank.missed(t, now);
                    }
                    asked += 1;
                }
                Outcome::Skipped => {}
            }
        }
        // each answering tracker's rank takes its share of the round's most (its yield)
        for ((names, lat), share) in by.iter().zip(health::shares(&answers)) {
            for t in names {
                g.rank.answered(t, *lat, now, share);
            }
        }
        for (h, (counts, n, a, ns)) in health::merge(&answers) {
            g.cache.put(
                h,
                Entry {
                    counts,
                    n,
                    a,
                    ns,
                    at: now,
                },
            );
        }
        g.last = (asked, answered);
        g.new
            .refund(reserved.iter().filter(|h| !sent.contains(*h)).count());
    }

    /// One for each number of the gate.
    async fn socket(&self) -> Option<Arc<UdpSocket>> {
        let mut had = self.sock.lock().await;
        if let Some((n, s)) = &*had {
            if let Some(s) = s.upgrade().filter(|_| *n == self.gate.now().n) {
                return Some(s);
            }
        }
        // its connection ids were given to another address
        self.inner.lock().unwrap().conns.clear();
        let (n, s) = self.gate.udp(self.bind, Purpose::Torrent).await.ok()?;
        let s = Arc::new(s);
        *had = Some((n, Arc::downgrade(&s)));
        let (gate, sock, waiting) = (self.gate.clone(), s.clone(), self.waiting.clone());
        tokio::spawn(async move { gate.run(Purpose::Torrent, receive(sock, waiting)).await });
        Some(s)
    }

    /// The tracker's checked IPv4 address: pinned for `PIN_TTL`, else its name resolved within
    /// `DNS` (and the round), every address checked, the first IPv4 one taken. When too many
    /// other names have no answer, this one was not asked, which says nothing about the tracker.
    async fn address(
        &self,
        t: &str,
        deadline: tokio::time::Instant,
    ) -> Result<SocketAddr, Outcome> {
        let (name, port) = match self.scope.target(t).ok_or(Outcome::Missed)? {
            TrackerTarget::Addr(a) => {
                return (a.is_ipv4() && self.scope.addrs_ok(&[a]))
                    .then_some(a)
                    .ok_or(Outcome::Missed)
            }
            TrackerTarget::Name(n, p) => (n, p),
        };
        let now = Instant::now();
        if let Some((a, at)) = self.inner.lock().unwrap().pins.get(t) {
            if now.saturating_duration_since(*at) < health::PIN_TTL {
                return Ok(*a);
            }
        }
        let until = deadline.min(tokio::time::Instant::now() + health::DNS);
        let place = tokio::time::timeout_at(until, self.places.clone().acquire_owned());
        let Ok(Ok(place)) = place.await else {
            return Err(Outcome::Skipped);
        };
        let addrs = tokio::time::timeout_at(until, self.lookup(place, &name, port)).await;
        let addrs = addrs.ok().flatten().filter(|a| self.scope.addrs_ok(a));
        let a = addrs.and_then(|a| a.into_iter().find(SocketAddr::is_ipv4));
        let a = a.ok_or(Outcome::Missed)?;
        self.inner
            .lock()
            .unwrap()
            .pins
            .insert(t.to_string(), (a, Instant::now()));
        Ok(a)
    }

    async fn lookup(
        &self,
        place: tokio::sync::OwnedSemaphorePermit,
        name: &str,
        port: u16,
    ) -> Option<Vec<SocketAddr>> {
        #[cfg(test)]
        if self.scope == Scope::TestLoopback {
            self.lookups
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            return self.dns.lock().unwrap().get(name).cloned();
        }
        self.gate
            .lookup(place, name, port, Purpose::Torrent)
            .await
            .ok()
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
        if !self.on.load(std::sync::atomic::Ordering::Relaxed) {
            return None; // the setting was turned off: not one more packet
        }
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

    /// `n` packets to the tracker at `t` (its address) within its budget (`TRACKER_BURST`, one a
    /// second), or none.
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
        addr: SocketAddr,
        hashes: &[Hash],
        deadline: tokio::time::Instant,
        started: Instant,
    ) -> Outcome {
        let t = &addr.to_string();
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
        // a packet answered counts, also when the other was lost (its hashes stay unanswered)
        if missed && out.is_empty() {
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
        let (n, from) = match sock.recv_from(&mut buf).await {
            Ok(x) => x,
            // an earlier packet's ICMP "port unreachable" (Windows reports it here): nothing to
            // wait out, the next datagram may be an answer
            Err(e) if e.kind() == std::io::ErrorKind::ConnectionReset => continue,
            Err(_) => {
                tokio::time::sleep(Duration::from_millis(50)).await;
                continue;
            }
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
        /// Answers a scrape of 74 hashes, never a shorter one (the second packet of 100).
        FirstOnly,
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
                let short_scrape = action == 2 && (n - 16) / 20 < health::PER_PACKET;
                match act {
                    Act::Silent => {}
                    Act::FirstOnly if short_scrape => {}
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
            Gate::direct(&Default::default()),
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
        assert_eq!(
            facts[0].1.swarm,
            Some((Counts { s: 11, c: 7, l: 3 }, 1, 1, 0, 1))
        );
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
        // a name pointing somewhere the scope refuses is never sent to (an address that never
        // leaves this machine, should a broken check send to it)
        let bad = format!("udp://elsewhere.example.org:{port}/announce");
        h.dns.lock().unwrap().insert(
            "elsewhere.example.org".into(),
            vec!["0.0.0.0:6969".parse().unwrap()],
        );
        let (_, tr) = h.check(&[ask(3)], &[bad]).await;
        assert_eq!(tr, (1, 0));
        assert_eq!(f.packets.load(Ordering::SeqCst), 3);
    }

    /// Silent names of others took every place: that is no miss of this tracker's, which would leave
    /// it out for ten minutes after three.
    #[tokio::test]
    async fn no_place_for_a_lookup_is_no_miss() {
        let f = fake(Act::Good).await;
        let named = format!("udp://tracker.example.org:{}/announce", port_of(&f.url));
        let mut h = net();
        let places = Arc::new(tokio::sync::Semaphore::new(1));
        Arc::get_mut(&mut h).unwrap().places = places.clone();
        h.dns.lock().unwrap().insert(
            "tracker.example.org".into(),
            vec![format!("127.0.0.1:{}", port_of(&f.url)).parse().unwrap()],
        );
        let taken = places.acquire_owned().await.unwrap();
        for i in 0..health::MISSES as u8 {
            let (_, tr) = h.check(&[ask(i)], std::slice::from_ref(&named)).await;
            assert_eq!(tr, (0, 0));
        }
        assert_eq!(h.lookups.load(Ordering::SeqCst), 0);
        drop(taken);
        let (facts, tr) = h.check(&[ask(9)], std::slice::from_ref(&named)).await;
        assert_eq!((facts[0].1.state, tr), (State::Fresh, (1, 1)));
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

    fn port_of(url: &str) -> String {
        url.rsplit(':')
            .next()
            .unwrap()
            .split('/')
            .next()
            .unwrap()
            .to_string()
    }

    fn many(k: u32) -> Vec<Ask> {
        (0..100u32)
            .map(|i| {
                let mut x = [0u8; 20];
                x[..4].copy_from_slice(&(k * 1000 + i + 7).to_be_bytes());
                Ask { hash: x, ..ask(0) }
            })
            .collect()
    }

    /// A name with one address the scope takes (first) and one it refuses: the whole name is
    /// refused, and nothing is sent to either. The packet count at the fake tells "refused"
    /// from "sent to the first address".
    #[tokio::test]
    async fn a_mixed_dns_answer_is_never_sent_to() {
        let f = fake(Act::Good).await;
        let named = format!("udp://mixed.example.org:{}/announce", port_of(&f.url));
        let h = net();
        h.dns.lock().unwrap().insert(
            "mixed.example.org".into(),
            vec![
                format!("127.0.0.1:{}", port_of(&f.url)).parse().unwrap(),
                "0.0.0.0:6969".parse().unwrap(),
            ],
        );
        let (_, tr) = h.check(&[ask(1)], &[named]).await;
        assert_eq!(tr, (1, 0));
        assert_eq!(f.packets.load(Ordering::SeqCst), 0);
    }

    /// The 10-minute budget of new hashes is not spent while a round runs (nothing is asked).
    #[tokio::test]
    async fn the_new_hash_budget_is_not_spent_while_a_round_runs() {
        let silent = fake(Act::Silent).await;
        let good = fake(Act::Good).await;
        let h = net();
        let (h2, url) = (h.clone(), silent.url.clone());
        let first = tokio::spawn(async move { h2.check(&[ask(250)], &[url]).await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        for k in 0..6 {
            let (facts, _) = h.check(&many(k), std::slice::from_ref(&good.url)).await;
            assert!(facts.iter().all(|(_, f)| f.state == State::Pending));
        }
        first.await.unwrap();
        assert_eq!(good.packets.load(Ordering::SeqCst), 0);
        let (facts, _) = h.check(&[ask(99)], std::slice::from_ref(&good.url)).await;
        assert_eq!(facts[0].1.state, State::Fresh);
    }

    /// Nor on a round that the gate cut off.
    #[tokio::test]
    async fn the_new_hash_budget_of_a_round_cut_off_is_given_back() {
        let good = fake(Act::Good).await;
        let h = net();
        for k in 0..6 {
            // one each: a tracker is asked a few packets only
            let silent = fake(Act::Silent).await;
            let (h2, url) = (h.clone(), silent.url.clone());
            let round = tokio::spawn(async move { h2.check(&many(k), &[url]).await });
            tokio::time::sleep(Duration::from_millis(50)).await;
            h.gate.stop(true);
            round.await.unwrap();
            h.gate.stop(false);
        }
        let (facts, _) = h.check(&[ask(99)], std::slice::from_ref(&good.url)).await;
        assert_eq!(facts[0].1.state, State::Fresh);
    }

    /// Nor on hashes with no tracker to ask (at start-up, before any is found usable).
    #[tokio::test]
    async fn the_new_hash_budget_is_not_spent_with_no_tracker_to_ask() {
        let good = fake(Act::Good).await;
        let h = net();
        for k in 0..6 {
            h.check(&many(k), &[]).await;
        }
        let (facts, _) = h.check(&[ask(99)], std::slice::from_ref(&good.url)).await;
        assert_eq!(facts[0].1.state, State::Fresh);
        // and it still holds when spent on hashes really asked (a tracker each, so every packet goes)
        let h = net();
        let mut each = Vec::new();
        for k in 0..6 {
            let t = fake(Act::Good).await;
            h.check(&many(k), std::slice::from_ref(&t.url)).await;
            each.push(t);
        }
        let before = good.packets.load(Ordering::SeqCst);
        let (facts, _) = h.check(&[ask(99)], std::slice::from_ref(&good.url)).await;
        assert_eq!(facts[0].1.state, State::Pending);
        assert_eq!(good.packets.load(Ordering::SeqCst), before);
    }

    /// A tracker that answers one packet of a round and not the other: the answered packet's
    /// counts are kept, the other hashes stay pending.
    #[tokio::test]
    async fn an_answered_packet_counts_when_the_other_is_lost() {
        let f = fake(Act::FirstOnly).await;
        let h = net();
        let (facts, tr) = h.check(&many(0), std::slice::from_ref(&f.url)).await;
        assert_eq!(tr, (1, 1), "it answered");
        let fresh = facts
            .iter()
            .filter(|(_, x)| x.state == State::Fresh)
            .count();
        let pending = facts
            .iter()
            .filter(|(_, x)| x.state == State::Pending)
            .count();
        assert_eq!(
            (fresh, pending),
            (health::PER_PACKET, 100 - health::PER_PACKET)
        );
    }

    /// A hash asked again while no tracker answers it (so nothing is cached) is charged to the
    /// new-hash budget once in its window, not at every ask.
    #[tokio::test]
    async fn an_unanswered_hash_is_charged_once() {
        let silent = fake(Act::Silent).await;
        let good = fake(Act::Good).await;
        let h = net();
        for _ in 0..7 {
            let (facts, _) = h.check(&many(0), std::slice::from_ref(&silent.url)).await;
            assert!(facts.iter().all(|(_, f)| f.state == State::Pending));
        }
        let (facts, _) = h.check(&[ask(99)], std::slice::from_ref(&good.url)).await;
        assert_eq!(facts[0].1.state, State::Fresh, "100 charged, not 700");
    }

    /// Hashes a round could not send (the tracker's packet budget spent) are not charged to the
    /// new-hash budget: only those in a scrape that went out are.
    #[tokio::test]
    async fn hashes_never_sent_are_not_charged() {
        let good = fake(Act::Good).await;
        let h = net();
        for k in 0..6 {
            h.check(&many(k), std::slice::from_ref(&good.url)).await;
        }
        // the tracker's burst lets only a few packets out: most of the 600 hashes were never sent
        assert!(good.packets.load(Ordering::SeqCst) <= 6);
        tokio::time::sleep(Duration::from_millis(2_100)).await;
        let (facts, _) = h.check(&[ask(99)], std::slice::from_ref(&good.url)).await;
        assert_eq!(facts[0].1.state, State::Fresh, "200 charged, not 600");
    }

    /// One tracker spelled two ways (the public list's and a torrent's own), or two names of one
    /// address: asked once, counted once.
    #[tokio::test]
    async fn one_tracker_is_asked_once_however_it_is_named() {
        let f = fake(Act::Good).await;
        let h = net();
        let bare = f.url.trim_end_matches("/announce").to_string();
        let a = Ask {
            known: true,
            own: vec![bare],
            ..ask(1)
        };
        let (facts, tr) = h.check(&[a], std::slice::from_ref(&f.url)).await;
        assert_eq!(facts[0].1.swarm.unwrap().1, 1);
        assert_eq!(tr, (1, 1));
        assert_eq!(
            f.packets.load(Ordering::SeqCst),
            2,
            "a connect and a scrape"
        );

        let g = fake(Act::Good).await;
        let h = net();
        let port = port_of(&g.url);
        for n in ["one.example.org", "two.example.org"] {
            h.dns
                .lock()
                .unwrap()
                .insert(n.into(), vec![format!("127.0.0.1:{port}").parse().unwrap()]);
        }
        let names = vec![
            format!("udp://one.example.org:{port}/announce"),
            format!("udp://two.example.org:{port}/announce"),
        ];
        let (facts, tr) = h.check(&[ask(1)], &names).await;
        assert_eq!(facts[0].1.swarm.unwrap().1, 1);
        assert_eq!(tr, (1, 1));
        assert_eq!(g.packets.load(Ordering::SeqCst), 2);
        // both names are ranked by that one answer
        assert_eq!(h.trackers(&names), (2, 2));
    }

    /// With the setting off, a check that is already under way sends nothing more.
    #[tokio::test]
    async fn nothing_is_sent_once_the_setting_is_off() {
        let f = fake(Act::Good).await;
        let h = net();
        h.on.store(false, Ordering::SeqCst);
        let (facts, _) = h.check(&[ask(1)], std::slice::from_ref(&f.url)).await;
        assert_eq!(facts[0].1.state, State::Pending);
        assert_eq!(f.packets.load(Ordering::SeqCst), 0);
    }

    /// An error answer drops the connection id: the next round connects again.
    #[tokio::test]
    async fn an_error_answer_drops_the_connection_id() {
        let f = fake(Act::Error).await;
        let h = net();
        h.check(&[ask(1)], std::slice::from_ref(&f.url)).await;
        h.check(&[ask(2)], std::slice::from_ref(&f.url)).await;
        assert_eq!(f.connects.load(Ordering::SeqCst), 2);
    }

    /// Trackers that are not there (closed ports: on Windows each sends back an ICMP "port
    /// unreachable" that the next receive reports) do not hold up a good tracker's answer.
    #[tokio::test]
    async fn dead_trackers_do_not_hold_up_a_good_answer() {
        let good = fake(Act::Good).await;
        let dead = || {
            let c = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
            format!("udp://{}/announce", c.local_addr().unwrap())
        };
        let mut public: Vec<String> = (0..4).map(|_| dead()).collect();
        public.push(good.url.clone());
        let a = Ask {
            known: true,
            own: vec![dead(), dead()],
            ..ask(1)
        };
        let h = Arc::new(Health::new(
            SocketAddr::from(([127, 0, 0, 1], 0)),
            Scope::TestLoopback,
            Duration::from_millis(250),
            Gate::direct(&Default::default()),
        ));
        let (facts, tr) = h.check(&[a], &public).await;
        assert_eq!(tr, (7, 1));
        assert_eq!(facts[0].1.state, State::Fresh);
    }

    #[tokio::test]
    async fn closed_health_opens_nothing_and_each_number_has_its_socket() {
        let f = fake(Act::Good).await;
        let h = net();
        let list = std::slice::from_ref(&f.url);
        let at = async || h.socket().await.unwrap().local_addr().unwrap();
        let held = h.socket().await.unwrap();
        assert_eq!(at().await, held.local_addr().unwrap(), "one for a number");
        h.check(&[ask(1)], list).await;
        assert_eq!(f.connects.load(Ordering::SeqCst), 1);
        let before = f.packets.load(Ordering::SeqCst);

        h.gate.stop(true);
        let body = br#"{"h":["08ada5a7a6183aae1e09d831df6748d566095a10"]}"#;
        assert_eq!(h.admit(body, Instant::now()), Err(Refusal::Stopped));
        assert!(h.socket().await.is_none());
        h.check(&[ask(2)], list).await;
        assert_eq!(f.packets.load(Ordering::SeqCst), before);

        h.gate.stop(false);
        assert_ne!(at().await, held.local_addr().unwrap());
        let (_, tr) = h.check(&[ask(3)], list).await;
        assert_eq!(tr, (1, 1));
        assert_eq!(f.connects.load(Ordering::SeqCst), 2, "a new connection id");
    }

    /// `health_is_unavailable`, also while the proxy works.
    #[tokio::test]
    async fn behind_a_proxy_health_is_unavailable() {
        let f = fake(Act::Good).await;
        let h = Health::new(
            SocketAddr::from(([127, 0, 0, 1], 0)),
            Scope::TestLoopback,
            Duration::from_millis(250),
            Gate::behind(([127, 0, 0, 1], 9).into(), None, &Default::default()),
        );
        let body = br#"{"h":["08ada5a7a6183aae1e09d831df6748d566095a10"]}"#;
        assert_eq!(h.admit(body, Instant::now()), Err(Refusal::Proxied));
        assert!(h.socket().await.is_none());
        let h = Arc::new(h);
        h.check(&[ask(1)], std::slice::from_ref(&f.url)).await;
        assert_eq!(f.packets.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn admission_is_the_setting_the_budget_then_the_body() {
        let h = Health::new(
            SocketAddr::from(([127, 0, 0, 1], 0)),
            Scope::TestLoopback,
            health::ROUND,
            Gate::direct(&Default::default()),
        );
        let now = Instant::now();
        let body = br#"{"h":["08ada5a7a6183aae1e09d831df6748d566095a10"]}"#;
        h.on.store(false, Ordering::SeqCst);
        assert_eq!(h.admit(body, now), Err(Refusal::Off));
        h.on.store(true, Ordering::SeqCst);
        assert!(h.admit(body, now).is_ok());
        assert!(matches!(h.admit(b"{}", now), Err(Refusal::Bad(_))));
        for _ in 2..health::CALLS_PER_MIN {
            assert!(h.admit(body, now).is_ok());
        }
        assert_eq!(h.admit(body, now), Err(Refusal::Busy));
        assert!(h.admit(body, now + Duration::from_secs(60)).is_ok());
        assert!(!Health::public(false, Gate::direct(&Default::default()))
            .on
            .load(Ordering::SeqCst));
        assert!(Health::public(true, Gate::direct(&Default::default()))
            .on
            .load(Ordering::SeqCst));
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
