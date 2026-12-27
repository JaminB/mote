//! Mote-to-Mote streaming, the side that plays: asking the bridges that lend to this one (a
//! `nearby::Host` whose sealed list said `"relay": 1`) for whole pieces, over their two lending
//! routes (`relay_host.rs`, bridge/API.md), as the `PieceSource` of the loopback seeder
//! (`relay_shim.rs`). Nothing here is trusted: every answer opens only with the pair's key, for
//! its own request and status, and a piece is handed on only once its SHA-1 is the one in this
//! bridge's own info dict (and librqbit checks it again). `Pull` (below) is the bridge's runtime:
//! the setting `fromMotes`, what paired bridges' lists say they lend, the seeder started the first
//! time a torrent has a lender, and which handles were loaded with it as an initial peer.
//!
//! Every request goes to a stored private or CGNAT IPv4 literal that is not this machine
//! (`remotes::dest_allowed`; loopback only under the `cfg(test)` scope), over a fresh connection
//! (the lender cuts every connection 90 s after accepting it), without proxy, redirects, cookies
//! or `Referer`, with its own time limits and a size cap on everything read. At most
//! `PER_PAIR` requests at once to one bridge (its own limit). A bridge that refuses waits; one
//! that fails is not asked for pieces until a `have` answers again, and after `MAX_FAILS`
//! failures in a row not for the rest of the run: the swarm never waits on it, since the
//! seeder is only one more peer to librqbit.

use crate::nearby::{hex, open_for, random, Host, SEAL_EXTRA};
use crate::relay::{bit, have_cap, have_ok, piece_ok, tid, Ask, Geometry, Pid, Request};
use crate::relay_shim::{piece_timeout, Hash, PieceSource, SLOWEST_BPS};
use crate::remotes::{attempts, dest_allowed, Scope};
use std::collections::HashMap;
use std::future::Future;
use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;
use tokio::sync::{watch, Semaphore};
use tokio::time::{sleep, timeout, timeout_at, Instant};

/// One piece from one lender (its wait, a place, the request, the answer) is given at most this
/// share of the seeder's own bound (`piece_timeout`): a lender that stalls is counted as failed
/// here, before the seeder drops the fetch and nothing would be noted.
pub fn piece_bound(len: u64) -> Duration {
    piece_timeout(len) * 3 / 4
}

/// A piece that took longer than it would at the seeder's slowest rate (`SLOWEST_BPS`), with
/// `SLOW_GRACE_MS` for the round trip, is slow; `SLOW_PIECES` slow pieces in a row count as one
/// failure of that lender (hidden, backed off), so a lender behind a slow relay stops holding the
/// piece a player waits on.
pub const SLOW_GRACE_MS: u64 = 500;
pub const SLOW_PIECES: u32 = 3;

pub fn too_slow(len: u64, took_ms: u64) -> bool {
    took_ms > SLOW_GRACE_MS + len.saturating_mul(1000) / SLOWEST_BPS
}

/// Requests at once to one lending bridge: its own limit per pair (`relay_host::PER_PAIR`).
pub const PER_PAIR: usize = crate::relay_host::PER_PAIR;
/// A lender reads an answer off disk within its 10 s (`relay_host::READ_TIMEOUT`): the status
/// line comes after that, or the request is given up.
pub const HEADERS_TIMEOUT: Duration = Duration::from_secs(12);
/// The opened body of a 409: `{"epoch":"<16 hex>","next":<u64>}` is far shorter.
pub const CONFLICT_MAX: usize = 128;
/// Failures in a row before a lender is no longer asked in this run.
pub const MAX_FAILS: u32 = 4;
/// After a failure a lender waits this long, doubled for each failure in a row, at most `BACKOFF_MAX_MS`.
pub const BACKOFF_MS: u64 = 2_000;
pub const BACKOFF_MAX_MS: u64 = 120_000;
/// After a 429 (its places for this pair taken, or a `have` within the second) and a 503 (all
/// its places taken).
pub const SLOW_MS: u64 = 1_000;
pub const FULL_MS: u64 = 2_000;
/// A lender answers one `have` a second per pair and torrent (`relay_host::HAVE_EVERY_MS`).
pub const HAVE_EVERY_MS: u64 = crate::relay_host::HAVE_EVERY_MS + 100;

// ---- the decisions ----

/// A 409's opened body, strictly: exactly `{"epoch": 16 lowercase hex, "next": a counter}`, and
/// never the last counter (a lender takes none past it). Anything else is a failure.
pub fn conflict_ok(plain: &[u8]) -> Option<([u8; 8], u64)> {
    if plain.len() > CONFLICT_MAX {
        return None;
    }
    let v: serde_json::Value = serde_json::from_slice(plain).ok()?;
    let o = v.as_object()?;
    if o.len() != 2 {
        return None;
    }
    let epoch = crate::nearby::unhex::<8>(o.get("epoch")?.as_str()?)?;
    let next = o.get("next")?.as_u64()?;
    (next != u64::MAX).then_some((epoch, next))
}

/// One pair's counter: under the lender's epoch as last learnt, and only ever going up, so no
/// counter is sent twice, whatever the lender says.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Counter {
    epoch: Option<[u8; 8]>,
    next: u64,
}

impl Counter {
    /// The epoch to send (zeros before one is known: the lender answers 409 with its own) and a
    /// counter never sent before. `None` once the counters are used up.
    pub fn take(&mut self) -> Option<([u8; 8], u64)> {
        if self.next == u64::MAX {
            return None;
        }
        let c = self.next;
        self.next += 1;
        Some((self.epoch.unwrap_or([0; 8]), c))
    }

    /// What a 409 said. -> whether the epoch moved from one known before (the lender started
    /// again: what it holds is asked again).
    pub fn learn(&mut self, epoch: [u8; 8], next: u64) -> bool {
        let moved = self.epoch.is_some_and(|e| e != epoch);
        self.epoch = Some(epoch);
        self.next = self.next.max(next);
        moved
    }

    #[cfg(test)]
    pub fn epoch(&self) -> Option<[u8; 8]> {
        self.epoch
    }
}

/// How one answer went.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Ok,
    /// 429: this pair's places taken, or a `have` within the second.
    Slow,
    /// 503: every place taken.
    Full,
    /// 404: not lent (a piece it no longer holds, a torrent it does not lend).
    Missing,
    /// Anything else: no answer in time, a bad status, a body over its cap, one that does not
    /// open for its request and status, a 409 that is not exactly its two fields, two 409s in a
    /// row, a `have` of another torrent's shape or epoch, a piece that is not the info dict's.
    Failed,
}

/// The status of an answer: what it means before its body is read.
pub fn outcome_of(status: u16) -> Option<Outcome> {
    match status {
        200 | 409 => None,
        404 => Some(Outcome::Missing),
        429 => Some(Outcome::Slow),
        503 => Some(Outcome::Full),
        _ => Some(Outcome::Failed),
    }
}

/// Where a lender stands with this bridge: when it may be asked again and its failures in a row.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Standing {
    pub until: u64,
    pub fails: u32,
}

impl Standing {
    pub fn after(self, o: Outcome, now: u64) -> Standing {
        let wait = |ms: u64| self.until.max(now + ms);
        match o {
            Outcome::Ok => Standing::default(),
            Outcome::Slow => Standing {
                until: wait(SLOW_MS),
                ..self
            },
            Outcome::Full => Standing {
                until: wait(FULL_MS),
                ..self
            },
            Outcome::Missing => self,
            Outcome::Failed => Standing {
                until: now + (BACKOFF_MS << self.fails.min(16)).min(BACKOFF_MAX_MS),
                fails: self.fails.saturating_add(1),
            },
        }
    }

    /// Asked for pieces (and its pieces announced) only with no failure since its last good
    /// answer: after one, a `have` must answer first.
    pub fn shown(&self) -> bool {
        self.fails == 0
    }

    /// Not asked again in this run.
    pub fn dropped(&self) -> bool {
        self.fails >= MAX_FAILS
    }
}

/// One lender of a torrent, as `pick` sees it.
#[derive(Clone, Copy, Debug)]
pub struct Cand {
    pub has: bool,
    pub shown: bool,
    pub busy: usize,
    /// Not inside a wait (`Standing::until`) after a 429 or 503.
    pub ready: bool,
}

/// Which lender to ask for a piece: one that has it and is shown, one not waiting out a 429 or
/// 503 first, then one with a free place, then the least busy, ties to the first.
pub fn pick(c: &[Cand]) -> Option<usize> {
    c.iter()
        .enumerate()
        .filter(|(_, x)| x.has && x.shown)
        .min_by_key(|(i, x)| (!x.ready, x.busy >= PER_PAIR, x.busy, *i))
        .map(|(i, _)| i)
}

/// The path and query of one request, its MAC over the torrent id as sent.
pub fn path_of(r: &Request, secret: &[u8; 32]) -> String {
    let index = match r.ask {
        Ask::Have => String::new(),
        Ask::Piece(i) => format!("/{i}"),
    };
    let kind = match r.ask {
        Ask::Have => "have",
        Ask::Piece(_) => "piece",
    };
    format!(
        "/pair/{}/{kind}/{}{index}?e={}&c={}&n={}&m={}",
        r.pid.as_str(),
        hex(&r.tid),
        hex(&r.epoch),
        r.c,
        hex(&r.n),
        hex(&r.tag(secret)),
    )
}

/// The most read of an answer to `ask`: the sealed answer, or a sealed 409, whichever is larger.
pub fn cap_of(ask: Ask, g: &Geometry) -> Option<usize> {
    let answer = match ask {
        Ask::Have => have_cap(g),
        Ask::Piece(i) => usize::try_from(g.len_of(i)?).ok()?,
    };
    Some(answer.max(CONFLICT_MAX) + SEAL_EXTRA)
}

/// The addresses a lender is asked at, in order: the one that answered last first, then as
/// `remotes::attempts` orders them; only those `dest_allowed` passes now.
pub fn addrs_of(
    scope: Scope,
    h: &Host,
    tailscale: Option<bool>,
    reached: Option<Ipv4Addr>,
) -> Vec<Ipv4Addr> {
    let mut all = attempts(h.ip, h.alt, tailscale);
    if let Some(r) = reached.filter(|r| all.contains(r)) {
        all.retain(|a| *a != r);
        all.insert(0, r);
    }
    all.retain(|ip| dest_allowed(scope, *ip, h.port));
    all
}

// ---- the requests ----

/// What came back for one GET: its status, the body of a 200 or 409 (at most its cap), and how
/// long that body took from its first byte to its last.
type Got = (u16, Vec<u8>, Duration);

/// One GET on a connection of its own.
async fn get(url: String, cap: usize, headers: Duration, body: Duration) -> Option<Got> {
    let c = crate::remotes::client().ok()?;
    let req = c.get(url).header(reqwest::header::CONNECTION, "close");
    let mut res = timeout(headers, req.send()).await.ok()?.ok()?;
    let status = res.status().as_u16();
    if outcome_of(status).is_some() {
        return Some((status, Vec::new(), Duration::ZERO));
    }
    if res.content_length().is_some_and(|n| n > cap as u64) {
        return None;
    }
    let read = async {
        let mut out = Vec::new();
        let mut first = None;
        while let Some(ch) = res.chunk().await.ok()? {
            first.get_or_insert_with(Instant::now);
            if out.len() + ch.len() > cap {
                return None;
            }
            out.extend_from_slice(&ch);
        }
        Some((out, first.map_or(Duration::ZERO, |f| f.elapsed())))
    };
    let (out, took) = timeout(body, read).await.ok()??;
    Some((status, out, took))
}

/// A bridge that lends to this one.
pub struct Peer {
    host: Host,
    counter: Mutex<Counter>,
    standing: Mutex<Standing>,
    reached: Mutex<Option<Ipv4Addr>>,
    /// The bridge's `PER_PAIR` places: shared with the pair it replaced, if re-paired.
    places: Arc<Semaphore>,
    /// Pieces in a row slower than `too_slow` allows.
    slow: Mutex<u32>,
    /// Taken away or replaced by another pair: sends nothing more.
    gone: std::sync::atomic::AtomicBool,
}

impl Peer {
    fn new(host: Host, places: Arc<Semaphore>) -> Peer {
        Peer {
            host,
            counter: Mutex::default(),
            standing: Mutex::default(),
            reached: Mutex::default(),
            places,
            slow: Mutex::default(),
            gone: false.into(),
        }
    }

    fn gone(&self) -> bool {
        self.gone.load(Ordering::SeqCst)
    }

    fn standing(&self) -> Standing {
        *self.standing.lock().unwrap()
    }

    fn pid(&self) -> &str {
        &self.host.pid
    }
}

/// One lender of one torrent: its id there and what its last `have` said.
struct Lent {
    peer: Arc<Peer>,
    tid: [u8; 20],
    bits: Vec<u8>,
    asked: Option<u64>,
}

struct Torrent {
    g: Arc<Geometry>,
    lent: Vec<Lent>,
    pieces: u64,
    bytes: u64,
}

/// What came from other Motes in this run.
#[derive(Default, Debug)]
pub struct Stats {
    pub pieces: AtomicU64,
    pub bytes: AtomicU64,
    pub failed: AtomicU64,
}

/// The time limits of a request: the status line within `headers`, the body within `body`, or
/// (`None`) within as long as the seeder waits for a piece of that size (`piece_timeout`).
#[derive(Clone, Copy, Debug)]
pub struct Waits {
    pub headers: Duration,
    pub body: Option<Duration>,
}

impl Default for Waits {
    fn default() -> Waits {
        Waits {
            headers: HEADERS_TIMEOUT,
            body: None,
        }
    }
}

/// The pieces other Motes lend this one, as the seeder's `PieceSource`.
pub struct Motes {
    me: Weak<Motes>,
    scope: Scope,
    tailscale: Option<bool>,
    waits: Waits,
    start: Instant,
    peers: Mutex<HashMap<String, Arc<Peer>>>,
    torrents: Mutex<HashMap<Hash, Torrent>>,
    /// One attach at a time per torrent: an entry per torrent attached and not yet detached
    /// (`detach` drops it), so no more entries than torrents attached.
    gates: Mutex<HashMap<Hash, Arc<tokio::sync::Mutex<()>>>>,
    tx: watch::Sender<u64>,
    stats: Stats,
    /// The owner's `fromMotes` (as `Pull` sets it): off, nothing is attached or asked.
    on: std::sync::atomic::AtomicBool,
    /// Bumped by every `forget`; `forgets`: the bridges taken away (`nearby::Host::id`) and the
    /// generation each was taken away at, one entry per bridge taken away in this run.
    generation: AtomicU64,
    forgets: Mutex<HashMap<String, u64>>,
    /// Bytes each torrent got from other Motes in this run, attached or not since (one entry per
    /// torrent that got any): stream health takes them out of what it measures of the swarm.
    given: Mutex<HashMap<Hash, u64>>,
}

impl Motes {
    pub fn new(scope: Scope, tailscale: Option<bool>, waits: Waits) -> Arc<Motes> {
        Arc::new_cyclic(|me| Motes {
            me: me.clone(),
            scope,
            tailscale,
            waits,
            start: Instant::now(),
            peers: Mutex::default(),
            torrents: Mutex::default(),
            gates: Mutex::default(),
            tx: watch::channel(0).0,
            stats: Stats::default(),
            on: true.into(),
            generation: AtomicU64::new(0),
            forgets: Mutex::default(),
            given: Mutex::default(),
        })
    }

    pub fn now(&self) -> u64 {
        self.start.elapsed().as_millis() as u64
    }

    fn bump(&self) {
        self.tx.send_modify(|v| *v = v.wrapping_add(1));
    }

    pub fn stats(&self) -> &Stats {
        &self.stats
    }

    /// Bytes this torrent got from other Motes in this run, before and after any detach.
    pub fn given(&self, hash: &Hash) -> u64 {
        self.given.lock().unwrap().get(hash).copied().unwrap_or(0)
    }

    /// Pieces and bytes this torrent got from other Motes in this run, while attached.
    pub fn counts(&self, hash: &Hash) -> Option<(u64, u64)> {
        let t = self.torrents.lock().unwrap();
        t.get(hash).map(|t| (t.pieces, t.bytes))
    }

    #[cfg(test)]
    pub fn attached(&self, hash: &Hash) -> bool {
        self.torrents.lock().unwrap().contains_key(hash)
    }

    pub fn attached_count(&self) -> usize {
        self.torrents.lock().unwrap().len()
    }

    /// The pieces of a torrent attached (the seeder's lookup: from memory, at once).
    pub fn geometry(&self, hash: &Hash) -> Option<Arc<Geometry>> {
        self.torrents.lock().unwrap().get(hash).map(|t| t.g.clone())
    }

    /// How long ago its lenders were last asked what they hold.
    pub fn asked_ago(&self, hash: &Hash) -> Option<u64> {
        let now = self.now();
        let t = self.torrents.lock().unwrap();
        t.get(hash)?
            .lent
            .iter()
            .filter_map(|l| l.asked)
            .max()
            .map(|a| now.saturating_sub(a))
    }

    /// Every torrent lets go of its lenders.
    pub fn detach_all(&self) {
        self.torrents.lock().unwrap().clear();
        self.gates.lock().unwrap().clear();
        self.bump();
    }

    /// Whether a torrent's lenders are exactly these, each at the same pair as then.
    pub fn same_lenders(&self, hash: &Hash, hosts: &[Host]) -> bool {
        let t = self.torrents.lock().unwrap();
        t.get(hash).is_some_and(|t| {
            t.lent.len() == hosts.len().min(crate::nearby::MAX_PAIRS)
                && t.lent.iter().all(|l| hosts.contains(&l.peer.host))
        })
    }

    pub fn on(&self) -> bool {
        self.on.load(Ordering::SeqCst)
    }

    /// The setting: off, every torrent lets go of its lenders and nothing more is asked.
    pub fn set_on(&self, on: bool) {
        self.on.store(on, Ordering::SeqCst);
        if !on {
            self.detach_all();
        }
    }

    /// What the seeder serves: a torrent attached, while on.
    pub fn lookup(&self, h: &Hash) -> Option<Arc<Geometry>> {
        if !self.on() {
            return None;
        }
        self.geometry(h)
    }

    /// Now, as `forget` counts: what a caller read its bridges under (`attach_since`).
    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    /// Taken away after `since`: whatever was read of it before is not used.
    pub fn forgotten_since(&self, host: &str, since: u64) -> bool {
        self.forgets
            .lock()
            .unwrap()
            .get(host)
            .is_some_and(|&g| g > since)
    }

    /// A paired bridge taken away (`nearby::Host::id`): no torrent asks it again, from now on,
    /// not even a request already holding it (it checks before each send), nor an attach or a
    /// list that read it before.
    pub fn forget(&self, host: &str) {
        let g = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        self.forgets.lock().unwrap().insert(host.to_string(), g);
        let mut t = self.torrents.lock().unwrap();
        for x in t.values_mut() {
            x.lent.retain(|l| l.peer.host.id != host);
        }
        drop(t);
        self.peers.lock().unwrap().retain(|_, p| {
            let keep = p.host.id != host;
            if !keep {
                p.gone.store(true, Ordering::SeqCst);
            }
            keep
        });
        self.bump();
    }

    /// The bridge behind `h`: the same one while its pair is the same (its counter goes on). A
    /// pair that replaced another of the same bridge (re-paired, moved) has the old one send
    /// nothing more and takes over its places, so no more than `PER_PAIR` are open to it.
    fn peer(&self, h: &Host) -> Arc<Peer> {
        let mut all = self.peers.lock().unwrap();
        match all.get(&h.pid) {
            Some(p) if p.host == *h => p.clone(),
            _ => {
                let mut places = None;
                all.retain(|_, o| {
                    let keep = o.host.id != h.id;
                    if !keep {
                        o.gone.store(true, Ordering::SeqCst);
                        places.get_or_insert_with(|| o.places.clone());
                    }
                    keep
                });
                let places = places.unwrap_or_else(|| Arc::new(Semaphore::new(PER_PAIR)));
                let p = Arc::new(Peer::new(h.clone(), places));
                all.insert(h.pid.clone(), p.clone());
                p
            }
        }
    }

    /// Ask these bridges what they hold of a torrent (`g`: this bridge's own info dict for it) and
    /// keep them as its lenders, and only them: a lender attached before keeps what it said (and
    /// is not asked again within `HAVE_EVERY_MS`), one left out is let go at once, one whose pair
    /// changed (another address, re-paired) is a new lender. One attach at a time per torrent, so
    /// a second waits for the first's answers. -> whether any of them holds a piece.
    #[cfg(test)]
    pub async fn attach(&self, hash: Hash, g: Arc<Geometry>, hosts: &[Host]) -> bool {
        self.attach_since(hash, g, hosts, self.generation()).await
    }

    /// `attach` of bridges read at `since` (`generation`): one taken away after is left out, and
    /// with the setting off, or none left, the torrent is let go and nothing is asked. Both are
    /// checked under the torrent's gate and lock, after every wait.
    pub async fn attach_since(
        &self,
        hash: Hash,
        g: Arc<Geometry>,
        hosts: &[Host],
        since: u64,
    ) -> bool {
        if !g.lendable() {
            return false;
        }
        let gate = self.gates.lock().unwrap().entry(hash).or_default().clone();
        let _one = gate.lock().await;
        let pids: Vec<String> = {
            let mut all = self.torrents.lock().unwrap();
            let (mut old, pieces, bytes) = all
                .remove(&hash)
                .map_or((Vec::new(), 0, 0), |t| (t.lent, t.pieces, t.bytes));
            let hosts: Vec<&Host> = hosts
                .iter()
                .filter(|h| !self.forgotten_since(&h.id, since))
                .take(crate::nearby::MAX_PAIRS)
                .collect();
            if !self.on() || hosts.is_empty() {
                drop(all);
                self.gates.lock().unwrap().remove(&hash);
                self.bump();
                return false;
            }
            let lent: Vec<Lent> = hosts
                .into_iter()
                .map(|h| {
                    let peer = self.peer(h);
                    match old.iter().position(|l| Arc::ptr_eq(&l.peer, &peer)) {
                        Some(i) => old.swap_remove(i),
                        None => Lent {
                            tid: tid(&h.secret, &librqbit::dht::Id20::new(hash)),
                            peer,
                            bits: vec![0; g.bitfield_bytes()],
                            asked: None,
                        },
                    }
                })
                .collect();
            let pids = lent.iter().map(|l| l.peer.pid().to_string()).collect();
            all.insert(
                hash,
                Torrent {
                    g,
                    lent,
                    pieces,
                    bytes,
                },
            );
            pids
        };
        self.bump();
        self.refresh(hash, &pids, true).await;
        self.has_any(&hash)
    }

    /// No more pieces of this torrent from other Motes.
    pub fn detach(&self, hash: &Hash) {
        self.gates.lock().unwrap().remove(hash);
        if self.torrents.lock().unwrap().remove(hash).is_some() {
            self.bump();
        }
    }

    pub fn has_any(&self, hash: &Hash) -> bool {
        self.have(hash).is_some_and(|b| b.iter().any(|&x| x != 0))
    }

    /// Ask again what the lenders `pids` (all of them: empty) hold of a torrent, each at most once
    /// in `HAVE_EVERY_MS`; with `probe`, also those not shown (a lender that failed answers a
    /// `have` before it is asked for pieces again).
    pub async fn refresh(&self, hash: Hash, pids: &[String], probe: bool) {
        let now = self.now();
        let asks: Vec<(Arc<Peer>, [u8; 20], Arc<Geometry>)> = {
            let mut t = self.torrents.lock().unwrap();
            let Some(t) = t.get_mut(&hash) else { return };
            let g = t.g.clone();
            t.lent
                .iter_mut()
                .filter(|l| pids.is_empty() || pids.iter().any(|p| p == l.peer.pid()))
                .filter(|l| !l.peer.standing().dropped() && (probe || l.peer.standing().shown()))
                .filter(|l| l.asked.is_none_or(|a| now >= a + HAVE_EVERY_MS))
                .map(|l| {
                    l.asked = Some(now);
                    (l.peer.clone(), l.tid, g.clone())
                })
                .collect()
        };
        let mut jobs = tokio::task::JoinSet::new();
        for (peer, id, g) in asks {
            let Some(me) = self.me.upgrade() else { return };
            jobs.spawn(async move {
                let got = me.have_of(&peer, id, &g).await;
                me.noted(&peer, got.as_ref().map(|_| ()).map_err(|o| *o));
                let bits = match got {
                    Ok(b) => Some(b),
                    // not lent there (any more): nothing of it
                    Err(Outcome::Missing) => Some(vec![0; g.bitfield_bytes()]),
                    Err(_) => None,
                };
                if let Some(b) = bits {
                    let mut t = me.torrents.lock().unwrap();
                    if let Some(l) = t
                        .get_mut(&hash)
                        .and_then(|t| t.lent.iter_mut().find(|l| Arc::ptr_eq(&l.peer, &peer)))
                    {
                        l.bits = b;
                    }
                }
                me.bump();
            });
        }
        while jobs.join_next().await.is_some() {}
    }

    /// The pieces one lender holds now.
    async fn have_of(
        &self,
        peer: &Arc<Peer>,
        id: [u8; 20],
        g: &Geometry,
    ) -> Result<Vec<u8>, Outcome> {
        let _place = peer.places.clone().acquire_owned().await;
        let (plain, epoch, _) = self.ask(peer, id, Ask::Have, g).await?;
        let have = have_ok(&plain, g).ok_or(Outcome::Failed)?;
        // the epoch it was asked under: an answer of another run is none of this one's
        if have.epoch != epoch {
            return Err(Outcome::Failed);
        }
        Ok(have.bits)
    }

    /// One request, its answer opened: a 409 teaches the epoch and counter and the request is made
    /// once more. -> the opened body, the epoch it was asked under, and how long the body took.
    async fn ask(
        &self,
        peer: &Arc<Peer>,
        id: [u8; 20],
        ask: Ask,
        g: &Geometry,
    ) -> Result<(Vec<u8>, [u8; 8], Duration), Outcome> {
        let cap = cap_of(ask, g).ok_or(Outcome::Failed)?;
        let pid = Pid::parse(peer.pid()).ok_or(Outcome::Failed)?;
        let body = self.waits.body.unwrap_or_else(|| match ask {
            Ask::Have => self.waits.headers,
            Ask::Piece(i) => piece_timeout(g.len_of(i).unwrap_or(0)),
        });
        for _ in 0..2 {
            // taken away, re-paired or turned off since this request began: nothing sent
            if peer.gone() || !self.on() {
                return Err(Outcome::Missing);
            }
            let (epoch, c) = peer.counter.lock().unwrap().take().ok_or(Outcome::Failed)?;
            let n = random::<12>().map_err(|_| Outcome::Failed)?;
            let r = Request {
                ask,
                pid,
                epoch,
                c,
                n,
                tid: id,
            };
            let path = path_of(&r, &peer.host.secret);
            let (status, sealed, took) = self.send(peer, &path, cap, body).await?;
            if let Some(o) = outcome_of(status) {
                return Err(o);
            }
            let plain =
                open_for(&peer.host.secret, &r.aad(status), &sealed).ok_or(Outcome::Failed)?;
            if status == 200 {
                return Ok((plain, epoch, took));
            }
            let (e, next) = conflict_ok(&plain).ok_or(Outcome::Failed)?;
            if peer.counter.lock().unwrap().learn(e, next) {
                // it started again: what it holds then is asked again, for every torrent
                if let Some(me) = self.me.upgrade() {
                    let pid = peer.pid().to_string();
                    tokio::spawn(me.refresh_peer(pid));
                }
            }
        }
        Err(Outcome::Failed)
    }

    /// Over the lender's addresses in order, the next only when one cannot be reached.
    async fn send(
        &self,
        peer: &Peer,
        path: &str,
        cap: usize,
        body: Duration,
    ) -> Result<Got, Outcome> {
        let reached = *peer.reached.lock().unwrap();
        for ip in addrs_of(self.scope, &peer.host, self.tailscale, reached) {
            let url = format!("http://{ip}:{}{path}", peer.host.port);
            if let Some(got) = get(url, cap, self.waits.headers, body).await {
                *peer.reached.lock().unwrap() = Some(ip);
                return Ok(got);
            }
        }
        Err(Outcome::Failed)
    }

    /// Every torrent one lender lends, asked again (boxed: a `have` asked here can learn of a new
    /// epoch, which asks again).
    fn refresh_peer(
        self: Arc<Self>,
        pid: String,
    ) -> std::pin::Pin<Box<dyn Future<Output = ()> + Send>> {
        Box::pin(async move {
            let hashes: Vec<Hash> = {
                let t = self.torrents.lock().unwrap();
                t.iter()
                    .filter(|(_, t)| t.lent.iter().any(|l| l.peer.pid() == pid))
                    .map(|(h, _)| *h)
                    .collect()
            };
            for h in hashes {
                self.refresh(h, std::slice::from_ref(&pid), true).await;
            }
        })
    }

    /// An answer's mark on its lender: a failure hides its pieces until a `have` answers again,
    /// asked once its wait is over (never once it is dropped).
    fn noted(&self, peer: &Arc<Peer>, r: Result<(), Outcome>) {
        let o = r.err().unwrap_or(Outcome::Ok);
        let (before, after) = {
            let mut s = peer.standing.lock().unwrap();
            let before = *s;
            *s = s.after(o, self.now());
            (before, *s)
        };
        if before.shown() != after.shown() {
            self.bump();
        }
        if o == Outcome::Failed {
            // hidden: once shown again its slow pieces are counted from none
            *peer.slow.lock().unwrap() = 0;
            self.stats.failed.fetch_add(1, Ordering::Relaxed);
            if !after.dropped() {
                let (me, pid) = (self.me.clone(), peer.pid().to_string());
                let wait = after.until.saturating_sub(self.now());
                tokio::spawn(async move {
                    sleep(Duration::from_millis(wait)).await;
                    if let Some(me) = me.upgrade() {
                        me.refresh_peer(pid).await;
                    }
                });
            }
        }
    }

    /// Piece `index` from a lender that holds it, checked against the info dict before it is
    /// given: one that fails, or that was sent the request and said nothing more within
    /// `piece_bound`, counts against its lender (and the seeder closes that connection). A lender
    /// that refuses for now (429, 503) is asked again after its wait when no other holds it, while
    /// a request still has room before the bound; running out of time after a refusal, or while
    /// waiting for one of the lender's own `PER_PAIR` places, is no failure of it.
    async fn piece(&self, hash: Hash, index: u32) -> Result<Vec<u8>, String> {
        let len = {
            let t = self.torrents.lock().unwrap();
            let t = t.get(&hash).ok_or("not attached")?;
            t.g.len_of(index).unwrap_or(0)
        };
        let bound = piece_bound(len);
        let deadline = Instant::now() + bound;
        // the room a request is started with: a status line's own wait, at most a quarter of the
        // bound (under 4 MiB the bound is shorter than `HEADERS_TIMEOUT`)
        let margin = self.waits.headers.min(bound / 4);
        let mut tried: Vec<Arc<Peer>> = Vec::new();
        let mut refused: Vec<Arc<Peer>> = Vec::new();
        // a 429 or 503 for this piece: time running out after one is a refusal, not a failure
        let mut busy = false;
        loop {
            let picked = {
                let now = self.now();
                let t = self.torrents.lock().unwrap();
                let t = t.get(&hash).ok_or("not attached")?;
                let lent: Vec<&Lent> = t
                    .lent
                    .iter()
                    .filter(|l| !tried.iter().any(|p| Arc::ptr_eq(p, &l.peer)))
                    .collect();
                let cands: Vec<Cand> = lent
                    .iter()
                    .map(|l| Cand {
                        has: bit(&l.bits, index),
                        shown: l.peer.standing().shown(),
                        busy: PER_PAIR - l.peer.places.available_permits(),
                        ready: l.peer.standing().until <= now,
                    })
                    .collect();
                pick(&cands).map(|i| (lent[i].peer.clone(), lent[i].tid, t.g.clone()))
            };
            let (peer, id, g) = match picked {
                Some(p) => p,
                // every lender that holds it refused for now: those again, once their wait is over
                None if !refused.is_empty() => {
                    tried.retain(|p| !refused.iter().any(|r| Arc::ptr_eq(p, r)));
                    refused.clear();
                    continue;
                }
                None => return Err("no Mote holds it".into()),
            };
            tried.push(peer.clone());
            let wait = Duration::from_millis(peer.standing().until.saturating_sub(self.now()));
            if Instant::now() + wait + margin > deadline {
                return Err("no Mote could give it in time".into());
            }
            sleep(wait).await;
            let mut sent = false;
            let got = timeout_at(deadline, async {
                let _place = peer.places.clone().acquire_owned().await;
                sent = true;
                self.ask(&peer, id, Ask::Piece(index), &g).await
            })
            .await;
            // the one check a piece from another Mote passes before the seeder sees it
            let (got, took) = match got {
                Err(_) if sent && !busy => (Err(Outcome::Failed), Duration::ZERO),
                Err(_) => return Err("no Mote could give it in time".into()),
                Ok(Ok((b, _, took))) if piece_ok(&b, index, &g) => (Ok(b), took),
                Ok(Ok(_)) => (Err(Outcome::Failed), Duration::ZERO),
                Ok(Err(o)) => (Err(o), Duration::ZERO),
            };
            let mut mark = got.as_ref().map(|_| ()).map_err(|o| *o);
            if let Ok(b) = &got {
                let mut slow = peer.slow.lock().unwrap();
                *slow = if too_slow(b.len() as u64, took.as_millis() as u64) {
                    *slow + 1
                } else {
                    0
                };
                if *slow >= SLOW_PIECES {
                    // given, but this lender too slow to hold a piece a player waits on
                    *slow = 0;
                    mark = Err(Outcome::Failed);
                }
            }
            self.noted(&peer, mark);
            match got {
                Ok(b) => {
                    let n = b.len() as u64;
                    self.stats.pieces.fetch_add(1, Ordering::Relaxed);
                    self.stats.bytes.fetch_add(n, Ordering::Relaxed);
                    if let Some(t) = self.torrents.lock().unwrap().get_mut(&hash) {
                        (t.pieces, t.bytes) = (t.pieces + 1, t.bytes + n);
                    }
                    *self.given.lock().unwrap().entry(hash).or_default() += n;
                    return Ok(b);
                }
                Err(Outcome::Failed) => return Err("a Mote failed".into()),
                Err(Outcome::Missing) => {
                    // it no longer holds it: never announced from there again until its next `have`
                    if let Some(l) = self
                        .torrents
                        .lock()
                        .unwrap()
                        .get_mut(&hash)
                        .and_then(|t| t.lent.iter_mut().find(|l| Arc::ptr_eq(&l.peer, &peer)))
                    {
                        let i = index as usize;
                        if let Some(b) = l.bits.get_mut(i / 8) {
                            *b &= !(0x80 >> (i % 8));
                        }
                    }
                    self.bump();
                }
                // refused for now: another lender, if one holds it, else this one after its wait
                Err(_) => {
                    busy = true;
                    refused.push(peer);
                }
            }
        }
    }
}

impl PieceSource for Motes {
    /// What the lenders shown hold, together.
    fn have(&self, hash: &Hash) -> Option<Vec<u8>> {
        let t = self.torrents.lock().unwrap();
        let t = t.get(hash)?;
        let mut out = vec![0u8; t.g.bitfield_bytes()];
        for l in t.lent.iter().filter(|l| l.peer.standing().shown()) {
            for (o, b) in out.iter_mut().zip(&l.bits) {
                *o |= b;
            }
        }
        Some(out)
    }

    fn changed(&self) -> watch::Receiver<u64> {
        self.tx.subscribe()
    }

    fn fetch(
        &self,
        hash: Hash,
        index: u32,
    ) -> impl Future<Output = Result<Vec<u8>, String>> + Send {
        let me = self.me.upgrade();
        async move {
            match me {
                Some(me) => me.piece(hash, index).await,
                None => Err("gone".into()),
            }
        }
    }
}

// ---- this bridge's side: what it knows of the lenders, the seeder, the torrents attached ----

/// How long a load that a request waits for (a play, a mode, a resume) waits for what the
/// lenders hold before it goes on without them (the asking goes on, for the next load).
pub const PREPARE: Duration = Duration::from_millis(2000);
/// A paired bridge's list is asked again for lending at most this often (one the page asked for
/// counts too), and not at all while the last is younger than `LIST_FRESH_MS`.
pub const LIST_EVERY_MS: u64 = 60_000;
pub const LIST_FRESH_MS: u64 = 15 * 60_000;
/// What a torrent attached is asked again at most this often, when a load prepares it (in the
/// background: that load does not wait for it).
pub const HAVE_AGAIN_MS: u64 = 20_000;
/// A list that could not be had (no answer, a bad one) is not asked again of that bridge for 1,
/// then 5, then 15 minutes, so a bridge that is away costs a load its wait once, not every time.
pub const LIST_BACKOFF_MS: [u64; 3] = [60_000, 5 * 60_000, 15 * 60_000];
/// A loopback peer that could not listen is tried again after this long.
pub const SHIM_RETRY_MS: u64 = 60_000;

/// Whether streaming from other Motes can be used on this system at all: only where the OS tells
/// the loopback peer which process holds a socket (`relay_shim::OWNER_KNOWN`: Windows and Linux).
pub const AVAILABLE: bool = crate::relay_shim::OWNER_KNOWN;
/// Why not, for `/bridge` (a code the page words).
pub const UNAVAILABLE_WHY: &str = "owner-unknown";

/// Whether a bridge's list is asked for before a load: none had for `LIST_FRESH_MS` (`known`:
/// when the last arrived), not asked within `LIST_EVERY_MS` (`asked`: also one still under way),
/// and past the wait after lists that could not be had (`until`).
pub fn list_due(known: Option<u64>, asked: Option<u64>, until: Option<u64>, now: u64) -> bool {
    known.is_none_or(|k| now >= k + LIST_FRESH_MS)
        && asked.is_none_or(|t| now >= t + LIST_EVERY_MS)
        && until.is_none_or(|u| now >= u)
}

/// The wait after `fails` lists in a row could not be had from a bridge.
pub fn list_backoff(fails: u32) -> u64 {
    let i = (fails.max(1) - 1) as usize;
    LIST_BACKOFF_MS[i.min(LIST_BACKOFF_MS.len() - 1)]
}

/// The pieces of a torrent by its own stored info dict, never a private one: what `prepare_load`
/// attaches (the second check of private, beside `Store::private_of`).
pub fn geometry_of(info: &[u8], id: librqbit::dht::Id20) -> Option<Geometry> {
    let l = crate::relay_host::layout(info, id)?;
    (!l.private).then_some(l.g)
}

/// This session's peer id, made once a run as librqbit makes its own: librqbit sends it in every
/// handshake, and the seeder answers only a handshake that carries it.
pub fn own_peer_id() -> librqbit::dht::Id20 {
    static ID: std::sync::OnceLock<librqbit::dht::Id20> = std::sync::OnceLock::new();
    *ID.get_or_init(|| librqbit::generate_azereus_style(*b"rQ", (9, 1, 0, 0)))
}

/// What a paired bridge's sealed list says of lending: `"relay": 1` (exactly), and the
/// info-hashes it lists (`None` for a `same` answer, which lists none: the last list's stay).
pub fn list_relay(plain: &[u8]) -> Option<(bool, Option<std::collections::HashSet<Hash>>)> {
    let v: serde_json::Value = serde_json::from_slice(plain).ok()?;
    let o = v.as_object()?;
    let lends = o.get("relay").and_then(serde_json::Value::as_u64) == Some(1);
    if o.get("same").and_then(serde_json::Value::as_bool) == Some(true) {
        return Some((lends, None));
    }
    let hashes = o
        .get("torrents")?
        .as_array()?
        .iter()
        .filter_map(|t| crate::nearby::unhex::<20>(t.get("infoHash")?.as_str()?))
        .collect();
    Some((lends, Some(hashes)))
}

/// What one paired bridge's last list said.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Known {
    pub lends: bool,
    pub hashes: std::collections::HashSet<Hash>,
    pub at: u64,
}

/// The bridges asked for a torrent's pieces: those whose last list said they lend and named it.
pub fn lenders_of(known: &HashMap<String, Known>, hash: &Hash, hosts: &[Host]) -> Vec<Host> {
    hosts
        .iter()
        .filter(|h| {
            known
                .get(&h.id)
                .is_some_and(|k| k.lends && k.hashes.contains(hash))
        })
        .cloned()
        .collect()
}

/// Whether a torrent is asked of other Motes at all: the owner's `fromMotes` on, never a private
/// torrent, and some paired bridge lends it.
pub fn attach_wanted(on: bool, private: bool, lenders: usize) -> bool {
    crate::relay::wanted(private, u32::from(lenders > 0), lenders > 0, on)
}

/// Whether a load gives librqbit the seeder as an initial peer: as `attach_wanted`, and only once
/// a lender said it holds a piece of it and the seeder listens.
pub fn peer_given(on: bool, private: bool, holds: bool, listening: bool) -> bool {
    on && !private && holds && listening
}

/// Whether a paused handle is loaded again before it starts: one the seeder would be given to that
/// was not loaded with it in this run (librqbit never dials a peer added later, and a handle
/// restored from its session list has none).
pub fn reload_for_shim(given: bool, loaded_with_it: bool) -> bool {
    given && !loaded_with_it
}

/// The setting as it is used here: on only where it is available (`AVAILABLE`), so `running`
/// says what is in force.
pub fn usable(on: bool, available: bool) -> bool {
    on && available
}

/// A torrent marked as being prepared for as long as this lives (a prepare that panics too).
pub struct Preparing<'a>(&'a Pull, Hash);

impl<'a> Preparing<'a> {
    /// `None` while another prepare of it is under way.
    pub fn start(p: &'a Pull, h: Hash) -> Option<Preparing<'a>> {
        let fresh = p.preparing.lock().unwrap().insert(h);
        fresh.then(|| Preparing(p, h))
    }
}

impl Drop for Preparing<'_> {
    fn drop(&mut self) {
        self.0.preparing.lock().unwrap().remove(&self.1);
    }
}

/// Streaming from other Motes in this run: the setting, the lists' word, the seeder, the
/// torrents loaded with it.
pub struct Pull {
    motes: Arc<Motes>,
    /// The seeder once it listens, and when a bind that failed may be tried again.
    shim: tokio::sync::Mutex<(Option<crate::relay_shim::Shim>, u64)>,
    shim_at: Mutex<Option<std::net::SocketAddr>>,
    shim_open: Mutex<Option<Arc<crate::relay_shim::Stats>>>,
    known: Mutex<HashMap<String, Known>>,
    asked: Mutex<HashMap<String, u64>>,
    /// Lists that could not be had: in a row, and not asked again before.
    list_fails: Mutex<HashMap<String, (u32, u64)>>,
    /// Torrents a prepare is under way for: a second request uses what is known, at once.
    preparing: Mutex<std::collections::HashSet<Hash>>,
    with_shim: Mutex<std::collections::HashSet<Hash>>,
    /// How long a load waits for a prepare: `PREPARE` (a test may pass another).
    prepare_for: Duration,
}

impl Pull {
    pub fn new(on: bool) -> Pull {
        Pull::with(on, Scope::Lan)
    }

    pub fn with(on: bool, scope: Scope) -> Pull {
        Pull::with_limits(on, scope, Waits::default(), PREPARE)
    }

    fn with_limits(on: bool, scope: Scope, waits: Waits, prepare_for: Duration) -> Pull {
        let motes = Motes::new(scope, None, waits);
        motes.set_on(usable(on, AVAILABLE));
        Pull {
            motes,
            shim: tokio::sync::Mutex::default(),
            shim_at: Mutex::default(),
            shim_open: Mutex::default(),
            known: Mutex::default(),
            asked: Mutex::default(),
            list_fails: Mutex::default(),
            preparing: Mutex::default(),
            with_shim: Mutex::default(),
            prepare_for,
        }
    }

    pub fn on(&self) -> bool {
        self.motes.on()
    }

    /// The setting, applied at once: turned off, every torrent lets go of the lenders (the seeder
    /// closes its connections), a prepare under way attaches nothing and no request is sent.
    pub fn set_on(&self, on: bool) {
        self.motes.set_on(usable(on, AVAILABLE));
    }

    /// What a caller reads its bridges under, before it reads them (`prepare_since`,
    /// `note_list_since`).
    pub fn generation(&self) -> u64 {
        self.motes.generation()
    }

    fn now(&self) -> u64 {
        self.motes.now()
    }

    /// A paired bridge's list as it arrived: what it lends.
    pub fn note_list(&self, host: &str, plain: &[u8]) {
        self.note_list_since(host, plain, self.generation());
    }

    /// A list asked for at `since` (for the page or for a load): kept only while its bridge was
    /// not taken away since; any list had ends that bridge's backoff (`list_backoff`).
    pub fn note_list_since(&self, host: &str, plain: &[u8], since: u64) {
        let Some((lends, hashes)) = list_relay(plain) else {
            return;
        };
        let now = self.now();
        let mut k = self.known.lock().unwrap();
        if self.motes.forgotten_since(host, since) {
            return;
        }
        let e = k.entry(host.to_string()).or_default();
        e.lends = lends;
        if let Some(h) = hashes {
            e.hashes = h;
        }
        e.at = now;
        self.list_fails.lock().unwrap().remove(host);
    }

    /// A bridge that allowed this one taken away (`nearby::Host::id`): what its list said goes,
    /// and no torrent asks it for anything again, from now on (`Motes::forget` first, so a list
    /// or a prepare under way that read it before keeps nothing of it).
    pub fn forget_host(&self, host: &str) {
        self.motes.forget(host);
        self.known.lock().unwrap().remove(host);
        self.asked.lock().unwrap().remove(host);
        self.list_fails.lock().unwrap().remove(host);
    }

    /// The seeder's address once it listens.
    pub fn shim_addr(&self) -> Option<std::net::SocketAddr> {
        *self.shim_at.lock().unwrap()
    }

    /// The seeder, started the first time a torrent has a lender; a bind that failed is tried
    /// again after `SHIM_RETRY_MS`.
    async fn shim(&self) -> Option<std::net::SocketAddr> {
        let mut s = self.shim.lock().await;
        if let Some(x) = &s.0 {
            return Some(x.addr());
        }
        if self.now() < s.1 {
            return None;
        }
        let motes = Arc::downgrade(&self.motes);
        let lookup: crate::relay_shim::Lookup =
            Arc::new(move |h: &Hash| motes.upgrade()?.lookup(h));
        match crate::relay_shim::start_with(
            own_peer_id().0,
            lookup,
            self.motes.clone(),
            Arc::new(crate::relay_shim::own_socket),
        )
        .await
        {
            Ok(x) => {
                *self.shim_at.lock().unwrap() = Some(x.addr());
                *self.shim_open.lock().unwrap() = Some(x.stats_arc());
                s.0 = Some(x);
                *self.shim_at.lock().unwrap()
            }
            Err(_) => {
                elogln!("Motes: the loopback peer could not listen; tried again in a minute");
                s.1 = self.now() + SHIM_RETRY_MS;
                None
            }
        }
    }

    /// Before a load a request waits for: the paired bridges' lists when not known lately (a list
    /// that could not be had waits `list_backoff`), then what those that lend this torrent hold
    /// of it (`g`: its pieces, by its own info dict). Within `PREPARE` when awaited; the asking
    /// goes on in the background. A torrent already attached to the same lenders waits for
    /// nothing (what they hold is asked again in the background when older than `HAVE_AGAIN_MS`),
    /// and neither does a second request while one prepares.
    pub async fn prepare(
        self: &Arc<Self>,
        hash: Hash,
        private: bool,
        g: impl FnOnce() -> Option<Geometry> + Send + 'static,
        hosts: Vec<Host>,
    ) {
        let since = self.generation();
        self.prepare_since(hash, private, g, hosts, since).await;
    }

    /// `prepare` of bridges read at `since` (`generation`, taken before they were read): one
    /// taken away after is neither asked for its list nor attached.
    pub async fn prepare_since(
        self: &Arc<Self>,
        hash: Hash,
        private: bool,
        g: impl FnOnce() -> Option<Geometry> + Send + 'static,
        hosts: Vec<Host>,
        since: u64,
    ) {
        if !self.on() || private || hosts.is_empty() {
            self.motes.detach(&hash);
            return;
        }
        if self.preparing.lock().unwrap().contains(&hash) {
            return;
        }
        let me = self.clone();
        let work = tokio::spawn(async move {
            let Some(_under_way) = Preparing::start(&me, hash) else {
                return;
            };
            me.prepare_now(hash, g, hosts, since).await;
        });
        let _ = timeout(self.prepare_for, work).await;
    }

    async fn prepare_now(
        &self,
        hash: Hash,
        g: impl FnOnce() -> Option<Geometry> + Send + 'static,
        hosts: Vec<Host>,
        since: u64,
    ) {
        let hosts: Vec<Host> = hosts
            .into_iter()
            .filter(|h| !self.motes.forgotten_since(&h.id, since))
            .collect();
        let now = self.now();
        let due: Vec<Host> = {
            let k = self.known.lock().unwrap();
            let mut a = self.asked.lock().unwrap();
            let f = self.list_fails.lock().unwrap();
            let due: Vec<Host> = hosts
                .iter()
                .filter(|h| {
                    list_due(
                        k.get(&h.id).map(|k| k.at),
                        a.get(&h.id).copied(),
                        f.get(&h.id).map(|f| f.1),
                        now,
                    )
                })
                .cloned()
                .collect();
            for h in &due {
                a.insert(h.id.clone(), now);
            }
            due
        };
        let mut lists = tokio::task::JoinSet::new();
        for h in due {
            let scope = self.motes.scope;
            lists.spawn(async move {
                let got = crate::remotes::fetch_sealed(
                    scope,
                    &h,
                    None,
                    None,
                    crate::remotes::LIST_TIMEOUT,
                )
                .await;
                (h.id, got.ok().map(|(b, _)| b))
            });
        }
        while let Some(r) = lists.join_next().await {
            let Ok((id, got)) = r else { continue };
            match got {
                Some(b) => self.note_list_since(&id, &b, since),
                None if self.motes.forgotten_since(&id, since) => {}
                None => {
                    let mut f = self.list_fails.lock().unwrap();
                    let e = f.entry(id).or_insert((0, 0));
                    e.0 = e.0.saturating_add(1);
                    e.1 = self.now() + list_backoff(e.0);
                }
            }
        }
        let lenders = lenders_of(&self.known.lock().unwrap(), &hash, &hosts);
        if !attach_wanted(self.on(), false, lenders.len()) {
            self.motes.detach(&hash);
            return;
        }
        if let Some(g) = self.motes.geometry(&hash) {
            if self.motes.same_lenders(&hash, &lenders) {
                if self
                    .motes
                    .asked_ago(&hash)
                    .is_none_or(|a| a >= HAVE_AGAIN_MS)
                {
                    let m = self.motes.clone();
                    tokio::spawn(async move { m.refresh(hash, &[], false).await });
                }
            } else {
                // a lender new, gone or at another address: those kept keep what they said
                self.motes.attach_since(hash, g, &lenders, since).await;
            }
            return;
        }
        let Some(g) = tokio::task::spawn_blocking(g).await.ok().flatten() else {
            return;
        };
        if self.shim().await.is_none() {
            return;
        }
        let pieces = g.pieces();
        self.motes
            .attach_since(hash, Arc::new(g), &lenders, since)
            .await;
        let have = self.motes.have(&hash).unwrap_or_default();
        let n: u32 = have.iter().map(|b| b.count_ones()).sum();
        logln!(
            "Motes: {n} of {pieces} pieces of a torrent held by the {} bridges that lend it",
            lenders.len()
        );
    }

    /// The seeder as an initial peer of a load (`add_stored`), and the note that this handle has
    /// it: never for a private torrent, with the setting off, before a lender said it holds a
    /// piece of it, or while the seeder does not listen. Never stored, shared or put in a magnet.
    pub fn initial_peer(&self, hash: Hash, private: bool) -> Option<std::net::SocketAddr> {
        let at = self.shim_addr();
        let given = peer_given(self.on(), private, self.motes.has_any(&hash), at.is_some());
        let mut w = self.with_shim.lock().unwrap();
        if given {
            w.insert(hash);
            at
        } else {
            w.remove(&hash);
            None
        }
    }

    /// Before a paused handle starts: loaded again so librqbit dials the seeder (`reload_refused`).
    pub fn reload_due(&self, hash: Hash, private: bool) -> bool {
        let given = peer_given(
            self.on(),
            private,
            self.motes.has_any(&hash),
            self.shim_addr().is_some(),
        );
        reload_for_shim(given, self.with_shim.lock().unwrap().contains(&hash))
    }

    /// `/state`'s `fromMotes` for one torrent: numbers and a boolean only, never a pair's name.
    pub fn torrent_json(&self, hash: &Hash) -> serde_json::Value {
        let (pieces, bytes) = self.motes.counts(hash).unwrap_or((0, 0));
        serde_json::json!({ "attached": self.motes.has_any(hash), "pieces": pieces, "bytes": bytes })
    }

    /// `/bridge`'s `fromMotes`: the setting and this run's numbers.
    pub fn bridge_json(&self) -> serde_json::Value {
        let s = self.motes.stats();
        serde_json::json!({
            "on": self.on(),
            "available": AVAILABLE,
            "why": (!AVAILABLE).then_some(UNAVAILABLE_WHY),
            "listening": self.shim_addr().is_some(),
            "connections": self.shim_open.lock().unwrap().as_ref().map_or(0, |s| s.open.load(Ordering::Relaxed)),
            "attached": self.motes.attached_count(),
            "pieces": s.pieces.load(Ordering::Relaxed),
            "bytes": s.bytes.load(Ordering::Relaxed),
            "failed": s.failed.load(Ordering::Relaxed),
        })
    }

    /// Whether other Motes lend this torrent now (attached), and the bytes they gave it in this
    /// run, attached or not since (stream health takes them out of what it measures).
    pub fn lent(&self, hash: &Hash) -> (bool, u64) {
        (self.motes.counts(hash).is_some(), self.motes.given(hash))
    }

    /// The bytes other Motes gave this torrent in this run, while one of them holds a piece of it
    /// (as `/state`'s `attached`: a lender that holds nothing, or was taken away, is none).
    pub fn given_by(&self, hash: &Hash) -> Option<u64> {
        self.motes.has_any(hash).then(|| self.motes.given(hash))
    }

    #[cfg(test)]
    pub fn motes(&self) -> &Arc<Motes> {
        &self.motes
    }
}

#[cfg(test)]
mod tests {
    //! The decisions as tables; the requests against a lender built from `relay_host`'s own
    //! routes and against a scripted one, both on 127.0.0.1 (`Scope::TestLoopback`).
    use super::*;
    use crate::relay::b64_encode;
    use crate::relay_host::testkit::{self, bits, f, three, torrent, T};
    use crate::relay_host::{layout, query, Lender};
    use librqbit::dht::Id20;

    const E: [u8; 8] = [0x5a; 8];

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    /// Rule 9, `conflict_ok`: exactly its two fields, a counter that can be used.
    #[test]
    fn a_409_is_exactly_its_epoch_and_next_counter() {
        let ok = br#"{"epoch":"0011223344556677","next":5}"#;
        assert_eq!(
            conflict_ok(ok),
            Some(([0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77], 5))
        );
        assert_eq!(
            conflict_ok(br#"{"next":0,"epoch":"ffffffffffffffff"}"#),
            Some(([0xff; 8], 0))
        );
        let max = format!(r#"{{"epoch":"0011223344556677","next":{}}}"#, u64::MAX);
        let long = format!(
            r#"{{"epoch":"0011223344556677","next":5{}}}"#,
            " ".repeat(CONFLICT_MAX)
        );
        for (bad, why) in [
            (
                &br#"{"epoch":"0011223344556677","next":5,"x":1}"#[..],
                "a third field",
            ),
            (br#"{"epoch":"0011223344556677"}"#, "no next"),
            (br#"{"next":5,"e":"0011223344556677"}"#, "no epoch"),
            (br#"{"epoch":"0011223344556677","next":-1}"#, "a negative"),
            (br#"{"epoch":"0011223344556677","next":5.5}"#, "a fraction"),
            (br#"{"epoch":"0011223344556677","next":"5"}"#, "a string"),
            (br#"{"epoch":"00112233445566","next":5}"#, "short hex"),
            (br#"{"epoch":"00112233445566778","next":5}"#, "long hex"),
            (br#"{"epoch":"001122334455667G","next":5}"#, "not hex"),
            (br#"{"epoch":"00112233445566AA","next":5}"#, "capitals"),
            (br#"[1,2]"#, "not an object"),
            (b"", "nothing"),
            (max.as_bytes(), "the last counter"),
            (long.as_bytes(), "over its cap"),
        ] {
            assert_eq!(conflict_ok(bad), None, "{why}");
        }
    }

    /// Rule 9, `Counter`: never a counter twice, never down, never the last one.
    #[test]
    fn counters_only_go_up() {
        let mut c = Counter::default();
        assert_eq!(c.take(), Some(([0; 8], 0)), "no epoch yet: zeros");
        assert_eq!(c.take(), Some(([0; 8], 1)));
        assert!(!c.learn(E, 0), "the first epoch learnt is no move");
        assert_eq!(c.take(), Some((E, 2)), "a lower next does not go back");
        assert!(!c.learn(E, 40));
        assert_eq!(c.take(), Some((E, 40)), "a higher next is taken");
        assert!(c.learn([1; 8], 0), "a new epoch: the lender started again");
        assert_eq!(c.take(), Some(([1; 8], 41)), "and still never down");
        assert_eq!(c.epoch(), Some([1; 8]));
        c.learn([1; 8], u64::MAX - 1);
        assert_eq!(c.take(), Some(([1; 8], u64::MAX - 1)));
        assert_eq!(c.take(), None, "never the last counter");
        assert_eq!(c.take(), None);
    }

    /// Rule 9, `Standing`: refusals wait, failures back off and hide a lender, then drop it.
    #[test]
    fn a_lender_waits_backs_off_and_is_dropped() {
        let s = Standing::default();
        assert!(s.shown() && !s.dropped());
        let slow = s.after(Outcome::Slow, 100);
        assert_eq!(
            slow,
            Standing {
                until: 1100,
                fails: 0
            }
        );
        assert!(slow.shown(), "a refusal hides nothing");
        assert_eq!(s.after(Outcome::Full, 100).until, 2100);
        assert_eq!(
            Standing {
                until: 9000,
                fails: 0
            }
            .after(Outcome::Slow, 100)
            .until,
            9000,
            "a refusal never shortens a wait"
        );
        assert_eq!(
            slow.after(Outcome::Missing, 5000),
            slow,
            "404: the lender is fine"
        );
        let mut f = s;
        let mut waits = vec![];
        for _ in 0..MAX_FAILS {
            assert!(!f.dropped());
            f = f.after(Outcome::Failed, 0);
            waits.push(f.until);
            assert!(!f.shown(), "a failure hides its pieces");
        }
        assert_eq!(waits, [2000, 4000, 8000, 16000]);
        assert!(f.dropped(), "after {MAX_FAILS} in a row");
        assert_eq!(
            Standing {
                until: 0,
                fails: 30
            }
            .after(Outcome::Failed, 0)
            .until,
            BACKOFF_MAX_MS
        );
        let back = s.after(Outcome::Failed, 0).after(Outcome::Ok, 10);
        assert_eq!(back, Standing::default(), "a good answer resets it");
        assert!(back.shown());
        for (code, o) in [
            (404, Some(Outcome::Missing)),
            (429, Some(Outcome::Slow)),
            (503, Some(Outcome::Full)),
            (200, None),
            (409, None),
            (301, Some(Outcome::Failed)),
            (403, Some(Outcome::Failed)),
            (500, Some(Outcome::Failed)),
        ] {
            assert_eq!(outcome_of(code), o, "{code}");
        }
    }

    #[test]
    fn a_piece_is_asked_of_a_lender_that_has_it_and_is_least_busy() {
        let c = |has, shown, busy| Cand {
            has,
            shown,
            busy,
            ready: true,
        };
        let w = |busy| Cand {
            ready: false,
            ..c(true, true, busy)
        };
        for (cands, want, why) in [
            (vec![], None, "none"),
            (vec![c(false, true, 0)], None, "it lacks it"),
            (vec![c(true, false, 0)], None, "hidden after a failure"),
            (vec![c(true, true, 0)], Some(0), "one"),
            (
                vec![c(true, true, 1), c(true, true, 0)],
                Some(1),
                "the less busy",
            ),
            (
                vec![c(true, true, 0), c(true, true, 0)],
                Some(0),
                "ties to the first",
            ),
            (
                vec![c(true, true, 2), c(false, true, 0)],
                Some(0),
                "busy, but the only one",
            ),
            (
                vec![c(true, true, 2), c(true, true, 1)],
                Some(1),
                "a free place first",
            ),
            (
                vec![c(false, true, 0), c(true, false, 0), c(true, true, 2)],
                Some(2),
                "the one left",
            ),
            (
                vec![w(0), c(true, true, 1)],
                Some(1),
                "one not waiting first",
            ),
            (vec![w(0), c(true, true, 2)], Some(1), "even busy"),
            (
                vec![w(0), c(false, true, 0)],
                Some(0),
                "waiting, but the only one",
            ),
            (vec![w(1), w(0)], Some(1), "both waiting: the less busy"),
        ] {
            assert_eq!(pick(&cands), want, "{why}");
        }
    }

    fn req(ask: Ask, secret: &[u8; 32], hash: Id20) -> Request {
        Request {
            ask,
            pid: Pid::parse("p1234567").unwrap(),
            epoch: E,
            c: 77,
            n: [3; 12],
            tid: tid(secret, &hash),
        }
    }

    /// What the lender reads back out of the path: the same request, its MAC over the id as sent,
    /// the id the pair's own (never the info-hash).
    #[test]
    fn a_request_is_spelt_as_the_lender_checks_it() {
        let s = [7u8; 32];
        let hash = Id20::new([9; 20]);
        for ask in [Ask::Have, Ask::Piece(0), Ask::Piece(4_000_000)] {
            let r = req(ask, &s, hash);
            let p = path_of(&r, &s);
            assert!(!p.contains(&hex(&hash.0)), "never the info-hash");
            let (path, q) = p.split_once('?').unwrap();
            let seg: Vec<&str> = path.split('/').collect();
            let [e, c, n, m] = query(Some(q)).unwrap();
            let back =
                Request::parse(seg[3], seg[2], e, c, n, seg[4], seg.get(5).copied()).unwrap();
            assert_eq!(back, r);
            assert!(back.tag_ok(&s, &crate::nearby::unhex::<32>(m).unwrap()));
            assert!(!back.tag_ok(&[8; 32], &crate::nearby::unhex::<32>(m).unwrap()));
        }
    }

    #[test]
    fn what_is_read_of_an_answer_is_capped() {
        let t = three();
        let g = layout(&t.info, t.id).unwrap().g;
        assert_eq!(cap_of(Ask::Piece(0), &g), Some(16384 + SEAL_EXTRA));
        // the last piece is short; a 409 still fits
        assert_eq!(
            cap_of(Ask::Piece(4), &g),
            Some(77_000 - 4 * 16384 + SEAL_EXTRA)
        );
        assert_eq!(
            cap_of(Ask::Have, &g),
            Some(have_cap(&g).max(CONFLICT_MAX) + SEAL_EXTRA)
        );
        assert_eq!(cap_of(Ask::Piece(5), &g), None, "past the end");
        let tiny = torrent(vec![f("x.bin", 10)], 16384, false);
        let g = layout(&tiny.info, tiny.id).unwrap().g;
        assert_eq!(cap_of(Ask::Piece(0), &g), Some(CONFLICT_MAX + SEAL_EXTRA));
    }

    fn host(ip: &str, alt: Option<&str>, port: u16, pid: &str, secret: [u8; 32]) -> Host {
        Host {
            id: "a1b2c3d4".into(),
            pid: pid.into(),
            secret,
            bid: "aaaaaaaaaaaaaaaa".into(),
            ip: ip.parse().unwrap(),
            port,
            alt: alt.map(|a| a.parse().unwrap()),
            name: "DESK-PC".into(),
            added: 0,
        }
    }

    /// Rule 9, `addrs_of`: only where other bridges are called (`dest_allowed` on every request),
    /// the address that answered last first.
    #[test]
    fn a_lender_is_asked_only_at_an_address_bridges_are_called_at() {
        let s = [7u8; 32];
        let lo = |ip, alt| host(ip, alt, 6683, "p1234567", s);
        for (h, why) in [
            (lo("127.0.0.1", None), "loopback"),
            (lo("8.8.8.8", None), "a public address"),
            (lo("169.254.1.1", None), "link-local"),
            (
                host("192.168.1.20", None, 53, "p1234567", s),
                "a refused port",
            ),
        ] {
            assert!(addrs_of(Scope::Lan, &h, None, None).is_empty(), "{why}");
        }
        assert_eq!(
            addrs_of(Scope::Lan, &lo("192.168.1.20", Some("8.8.8.8")), None, None),
            vec!["192.168.1.20".parse::<Ipv4Addr>().unwrap()],
            "the public one is left out"
        );
        let two = lo("127.0.0.1", Some("127.0.0.2"));
        let ip = |s: &str| s.parse::<Ipv4Addr>().unwrap();
        assert_eq!(
            addrs_of(Scope::TestLoopback, &two, None, None),
            vec![ip("127.0.0.1"), ip("127.0.0.2")]
        );
        assert_eq!(
            addrs_of(Scope::TestLoopback, &two, None, Some(ip("127.0.0.2"))),
            vec![ip("127.0.0.2"), ip("127.0.0.1")],
            "the one that answered last first"
        );
        assert_eq!(
            addrs_of(Scope::TestLoopback, &two, None, Some(ip("127.0.0.9"))),
            vec![ip("127.0.0.1"), ip("127.0.0.2")],
            "never one it does not store"
        );
    }

    // ---- against a lender built from relay_host's own routes ----

    /// A lender holding pieces `set` of `t`, a pair that may stream (`stream`): the asking side's
    /// `Host` for it and the lender.
    async fn lender(
        d: &std::path::Path,
        t: &T,
        set: &[u32],
        stream: bool,
    ) -> (Host, Arc<testkit::Host>) {
        let mut n = crate::nearby::Nearby::new(crate::nearby::Data {
            bid: "bbbbbbbbbbbbbbbb".into(),
            ..Default::default()
        })
        .unwrap()
        .0;
        let (pid, secret) = testkit::pair(&mut n, stream);
        let h0 = testkit::held(d, t);
        let pieces = layout(&t.info, t.id).unwrap().g.pieces();
        std::fs::write(&h0.bitv, bits(pieces, set)).unwrap();
        let (info, cache, bitv, kept) = (h0.info, h0.cache, h0.bitv, h0.kept);
        let held: Box<dyn Fn() -> crate::relay_host::Held + Send + Sync> =
            Box::new(move || crate::relay_host::Held {
                info: info.clone(),
                cache: cache.clone(),
                bitv: bitv.clone(),
                cached: true,
                kept: kept.clone(),
                loaded: None,
            });
        let b = Arc::new(testkit::Host {
            lender: Arc::new(Lender::with_epoch(E).reading_within(PATIENT)),
            nearby: Mutex::new(n),
            torrents: Arc::new(testkit::Torrents(vec![(t.id, held)])),
            port: Default::default(),
        });
        let port = testkit::serve(b.clone()).await;
        (host("127.0.0.1", None, port, &pid, secret), b)
    }

    fn used(b: &testkit::Host) -> serde_json::Value {
        let f = crate::nearby::Facts {
            name: "x",
            here: None,
            port: true,
        };
        b.nearby.lock().unwrap().view(0, &f)["pairs"][0]["used"].clone()
    }

    fn geometry(t: &T) -> Arc<Geometry> {
        Arc::new(layout(&t.info, t.id).unwrap().g)
    }

    /// The lender's own routes: its epoch learnt from a sealed 409, what it holds from `have`,
    /// every piece it holds fetched, opened and checked; nothing asked of it for a piece it lacks.
    #[tokio::test]
    async fn pieces_come_from_a_lender_through_its_own_routes() {
        let d = testkit::dir("pull-real");
        let t = three();
        let (h, b) = lender(&d.0, &t, &[0, 1, 2, 4], true).await;
        let m = Motes::new(Scope::TestLoopback, None, Waits::default());
        let changed = m.changed();
        assert!(
            m.attach(t.id.0, geometry(&t), std::slice::from_ref(&h))
                .await
        );
        assert!(changed.has_changed().unwrap());
        assert_eq!(m.have(&t.id.0), Some(bits(5, &[0, 1, 2, 4])));
        assert_eq!(used(&b), 7, "the have was taken as the pair's use");
        for i in [0u32, 1, 2, 4] {
            let p = m.fetch(t.id.0, i).await.unwrap();
            assert_eq!(p, testkit::piece_of(&t, i as usize), "{i}");
        }
        assert_eq!(
            m.fetch(t.id.0, 3).await,
            Err("no Mote holds it".into()),
            "a piece it lacks is never asked for"
        );
        let bytes = 3 * 16384 + (77_000 - 4 * 16384) as u64;
        assert_eq!(m.counts(&t.id.0), Some((4, bytes)));
        assert_eq!(m.stats().pieces.load(Ordering::Relaxed), 4);
        assert_eq!(m.stats().failed.load(Ordering::Relaxed), 0);
        assert_eq!(m.given(&t.id.0), bytes);
        m.detach(&t.id.0);
        assert!(!m.attached(&t.id.0) && m.have(&t.id.0).is_none());
        assert!(m.fetch(t.id.0, 0).await.is_err(), "detached");
        // what it gave in this run outlives the attach (stream health takes it out of the swarm's)
        assert_eq!(m.counts(&t.id.0), None);
        assert_eq!(m.given(&t.id.0), bytes);
        m.detach_all();
        assert_eq!(m.given(&t.id.0), bytes);
        assert_eq!(m.given(&[9; 20]), 0);
    }

    /// Rule 9, the destination and the pair's key, against the real lender: a loopback lender
    /// under the real scope is never called; a wrong key, another pair's torrent id or a pair
    /// that may not stream gets nothing.
    #[tokio::test]
    async fn nothing_is_had_from_a_lender_this_bridge_may_not_ask() {
        let d = testkit::dir("pull-refused");
        let t = three();
        let (h, b) = lender(&d.0, &t, &[0, 1], true).await;
        let lan = Motes::new(Scope::Lan, None, Waits::default());
        assert!(
            !lan.attach(t.id.0, geometry(&t), std::slice::from_ref(&h))
                .await
        );
        assert_eq!(used(&b), serde_json::Value::Null, "no request reached it");
        assert!(lan.fetch(t.id.0, 0).await.is_err());
        let m = Motes::new(Scope::TestLoopback, None, Waits::default());
        let wrong = Host {
            secret: [9; 32],
            ..h.clone()
        };
        assert!(
            !m.attach(t.id.0, geometry(&t), &[wrong]).await,
            "a wrong key"
        );
        assert_eq!(used(&b), serde_json::Value::Null);
        let d2 = testkit::dir("pull-off");
        let (off, _) = lender(&d2.0, &t, &[0, 1], false).await;
        assert!(!m.attach(t.id.0, geometry(&t), &[off]).await, "stream off");
        // the torrent named by its own hash, not this pair's id for it: not lent
        let other = torrent(vec![f("o.bin", 20_000)], 16384, false);
        assert!(
            !m.attach(other.id.0, geometry(&other), &[h]).await,
            "a torrent it does not hold"
        );
    }

    // ---- against a scripted lender ----

    type Script = Box<dyn Fn(&Request, usize) -> Reply + Send + Sync>;
    type Maker = Box<dyn Fn() -> Script>;

    enum Reply {
        /// sealed with the AAD of this status (the status sent may differ)
        Sealed(u16, u16, Vec<u8>),
        /// sealed under another request's AAD
        Other(u16, Vec<u8>),
        Plain(u16, Vec<u8>),
        /// the status line only after this long
        Late(u64),
        /// a good piece, sealed as a 200, after this long
        SealedAfter(u64, Vec<u8>),
        /// this status, no body, after this long
        PlainAfter(u64, u16),
        /// a good piece, sealed as a 200 at once, its second half this long after its first
        Trickle(u64, Vec<u8>),
        /// that answer, this long later
        Delayed(u64, Box<Reply>),
    }

    struct Fake {
        secret: [u8; 32],
        script: Script,
        seen: Mutex<Vec<(Request, bool)>>,
    }

    async fn fake(f: Arc<Fake>) -> u16 {
        use axum::{
            http::{StatusCode, Uri},
            response::IntoResponse,
            Router,
        };
        let app = Router::new().fallback(move |uri: Uri| {
            let f = f.clone();
            async move {
                let seg: Vec<&str> = uri.path().split('/').collect();
                let [e, c, n, m] = query(uri.query()).unwrap();
                let r =
                    Request::parse(seg[3], seg[2], e, c, n, seg[4], seg.get(5).copied()).unwrap();
                let mac = crate::nearby::unhex::<32>(m).is_some_and(|m| r.tag_ok(&f.secret, &m));
                let k = {
                    let mut s = f.seen.lock().unwrap();
                    s.push((r, mac));
                    s.len() - 1
                };
                let code = |c: u16| StatusCode::from_u16(c).unwrap();
                let seal =
                    |aad: Vec<u8>, b: Vec<u8>| crate::nearby::seal_for(&f.secret, &aad, b).unwrap();
                let mut reply = (f.script)(&r, k);
                if let Reply::Delayed(ms, inner) = reply {
                    sleep(Duration::from_millis(ms)).await;
                    reply = *inner;
                }
                match reply {
                    Reply::Delayed(..) => unreachable!(),
                    Reply::Sealed(s, a, b) => (code(s), seal(r.aad(a), b)).into_response(),
                    Reply::Other(s, b) => {
                        let o = Request { c: r.c + 1, ..r };
                        (code(s), seal(o.aad(s), b)).into_response()
                    }
                    Reply::Plain(s, b) => (code(s), b).into_response(),
                    Reply::Late(ms) => {
                        sleep(Duration::from_millis(ms)).await;
                        StatusCode::NOT_FOUND.into_response()
                    }
                    Reply::SealedAfter(ms, b) => {
                        sleep(Duration::from_millis(ms)).await;
                        (code(200), seal(r.aad(200), b)).into_response()
                    }
                    Reply::PlainAfter(ms, s) => {
                        sleep(Duration::from_millis(ms)).await;
                        code(s).into_response()
                    }
                    Reply::Trickle(ms, b) => {
                        let mut sealed = seal(r.aad(200), b);
                        let rest = sealed.split_off(sealed.len() / 2);
                        let (tx, rx) = tokio::sync::mpsc::channel::<Result<_, std::io::Error>>(2);
                        tokio::spawn(async move {
                            let _ = tx.send(Ok(sealed)).await;
                            sleep(Duration::from_millis(ms)).await;
                            let _ = tx.send(Ok(rest)).await;
                        });
                        let s = tokio_stream::wrappers::ReceiverStream::new(rx);
                        axum::body::Body::from_stream(s).into_response()
                    }
                }
            }
        });
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(l, app).await });
        port
    }

    fn have_json(t: &T, set: &[u32], epoch: [u8; 8]) -> Vec<u8> {
        let g = layout(&t.info, t.id).unwrap().g;
        serde_json::json!({ "v": 1, "pieces": g.pieces(), "pieceLen": g.piece_len(),
                            "have": b64_encode(&bits(g.pieces(), set)), "epoch": hex(&epoch) })
        .to_string()
        .into_bytes()
    }

    fn conflict(next: u64) -> Reply {
        let b = serde_json::json!({ "epoch": hex(&E), "next": next });
        Reply::Sealed(409, 409, b.to_string().into_bytes())
    }

    /// A lender of `t` holding every piece, as `relay_host` answers; `piece` overrides a piece's answer.
    fn good(
        t: &T,
        piece: impl Fn(&Request, u32) -> Option<Reply> + Send + Sync + 'static,
    ) -> Script {
        let all: Vec<u32> = (0..layout(&t.info, t.id).unwrap().g.pieces()).collect();
        let have = have_json(t, &all, E);
        let data: Vec<Vec<u8>> = all
            .iter()
            .map(|&i| testkit::piece_of(t, i as usize).to_vec())
            .collect();
        Box::new(move |r, _| {
            if r.epoch != E {
                return conflict(r.c + 1);
            }
            match r.ask {
                Ask::Have => Reply::Sealed(200, 200, have.clone()),
                Ask::Piece(i) => {
                    piece(r, i).unwrap_or_else(|| Reply::Sealed(200, 200, data[i as usize].clone()))
                }
            }
        })
    }

    async fn scripted(script: Script, waits: Waits) -> (Arc<Motes>, Arc<Fake>, Host) {
        let secret = [7u8; 32];
        let f = Arc::new(Fake {
            secret,
            script,
            seen: Mutex::default(),
        });
        let port = fake(f.clone()).await;
        let h = host("127.0.0.1", None, port, "p1234567", secret);
        let m = Motes::new(Scope::TestLoopback, None, waits);
        (m, f, h)
    }

    fn seen(f: &Fake) -> Vec<(Request, bool)> {
        f.seen.lock().unwrap().clone()
    }

    /// Rule 9, the counter and the MAC on the wire: every request MAC'd under the pair's key over
    /// the pair's id of the torrent, each counter once and higher than the last, the 409's `next`
    /// taken and its epoch used from then on.
    #[tokio::test]
    async fn every_request_has_a_new_counter_and_the_pairs_mac() {
        let t = three();
        let (m, f, h) = scripted(good(&t, |_, _| None), Waits::default()).await;
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        for i in 0..5 {
            assert_eq!(
                m.fetch(t.id.0, i).await.unwrap(),
                testkit::piece_of(&t, i as usize)
            );
        }
        let s = seen(&f);
        assert_eq!(s.len(), 7, "a 409, the have, five pieces");
        assert_eq!(s[0].0.epoch, [0; 8], "no epoch known at first");
        assert_eq!(s[1].0.c, s[0].0.c + 1, "the 409's next");
        assert!(s[1..].iter().all(|(r, _)| r.epoch == E));
        assert!(
            s.iter().all(|(_, mac)| *mac),
            "every one MAC'd under the pair's key"
        );
        assert!(
            s.iter().all(|(r, _)| r.tid == tid(&[7; 32], &t.id)),
            "the pair's id of it"
        );
        assert!(
            s.windows(2).all(|w| w[1].0.c > w[0].0.c),
            "counters only go up"
        );
        // a next far ahead is taken; one behind is not gone back to
        let (m, f, h) = scripted(
            Box::new(|r, k| match k {
                0 => conflict(1000),
                1 => conflict(3),
                _ => good(&three(), |_, _| None)(r, k),
            }),
            Waits::default(),
        )
        .await;
        assert!(
            !m.attach(t.id.0, geometry(&t), std::slice::from_ref(&h))
                .await,
            "two 409s in a row"
        );
        m.refresh(t.id.0, &[], true).await;
        assert!(!m.has_any(&t.id.0), "not before its wait is over");
        let c: Vec<u64> = seen(&f).iter().map(|(r, _)| r.c).collect();
        assert_eq!(c, [0, 1000], "the second ask under the next it was given");
    }

    /// Rule 9, the AAD's status, the 409's shape and the caps: an answer that does not open for its
    /// own request and status, a 409 that is not exactly its two fields, a body over its cap, a
    /// `have` of another shape or epoch and a status line too late each fail, and hide the lender.
    #[tokio::test]
    async fn an_answer_is_taken_only_as_sealed_for_its_request_and_status() {
        let t = three();
        let fast = Waits {
            headers: ms(300),
            body: Some(ms(300)),
        };
        let g = layout(&t.info, t.id).unwrap().g;
        let other = torrent(vec![f("o.bin", 50_000)], 16384, false);
        let cases: Vec<(&str, Maker)> = vec![
            (
                "a 200 sealed as a 409",
                Box::new(|| {
                    Box::new(|r: &Request, k| match (r.ask, k) {
                        (Ask::Have, 0) => conflict(1),
                        _ => Reply::Sealed(200, 409, have_json(&three(), &[0], E)),
                    })
                }),
            ),
            (
                "a 409 sealed as a 200",
                Box::new(|| {
                    let b = serde_json::json!({ "epoch": hex(&E), "next": 1 })
                        .to_string()
                        .into_bytes();
                    Box::new(move |_: &Request, _| Reply::Sealed(409, 200, b.clone()))
                }),
            ),
            (
                "another request's answer",
                Box::new(|| {
                    Box::new(|r: &Request, k| {
                        if k == 0 {
                            conflict(1)
                        } else {
                            let _ = r;
                            Reply::Other(200, have_json(&three(), &[0], E))
                        }
                    })
                }),
            ),
            (
                "not sealed",
                Box::new(|| {
                    Box::new(|_: &Request, k| {
                        if k == 0 {
                            conflict(1)
                        } else {
                            Reply::Plain(200, have_json(&three(), &[0], E))
                        }
                    })
                }),
            ),
            (
                "a 409 with a third field",
                Box::new(|| {
                    let b = serde_json::json!({ "epoch": hex(&E), "next": 1, "x": 1 })
                        .to_string()
                        .into_bytes();
                    Box::new(move |_: &Request, _| Reply::Sealed(409, 409, b.clone()))
                }),
            ),
            (
                "a 409 giving the last counter",
                Box::new(|| {
                    let b =
                        format!(r#"{{"epoch":"{}","next":{}}}"#, hex(&E), u64::MAX).into_bytes();
                    Box::new(move |_: &Request, _| Reply::Sealed(409, 409, b.clone()))
                }),
            ),
            (
                "a have over its cap",
                Box::new(move || {
                    let big = vec![b' '; cap_of(Ask::Have, &g).unwrap() + 1];
                    Box::new(move |_: &Request, k| {
                        if k == 0 {
                            conflict(1)
                        } else {
                            Reply::Plain(200, big.clone())
                        }
                    })
                }),
            ),
            (
                "a have of another epoch",
                Box::new(|| {
                    Box::new(|_: &Request, k| {
                        if k == 0 {
                            conflict(1)
                        } else {
                            Reply::Sealed(200, 200, have_json(&three(), &[0], [1; 8]))
                        }
                    })
                }),
            ),
            (
                "a have of another torrent",
                Box::new(move || {
                    let b = have_json(&other, &[0], E);
                    Box::new(move |_: &Request, k| {
                        if k == 0 {
                            conflict(1)
                        } else {
                            Reply::Sealed(200, 200, b.clone())
                        }
                    })
                }),
            ),
            (
                "no status in time",
                Box::new(|| Box::new(|_: &Request, _| Reply::Late(2_000))),
            ),
            (
                "a redirect",
                Box::new(|| Box::new(|_: &Request, _| Reply::Plain(302, vec![]))),
            ),
        ];
        for (why, script) in cases {
            let (m, _, h) = scripted(script(), fast).await;
            assert!(!m.attach(t.id.0, geometry(&t), &[h]).await, "{why}");
            assert_eq!(m.stats().failed.load(Ordering::Relaxed), 1, "{why}");
            assert_eq!(m.have(&t.id.0), Some(vec![0]), "{why}");
        }
    }

    /// Rule 9, `piece_ok` before the seeder: a piece that is not the info dict's (another piece's
    /// bytes, one byte changed, too short, too long, over its cap) is never given, counts as a
    /// failure and hides the lender; a `have` that answers again brings it back.
    #[tokio::test]
    async fn a_piece_is_given_only_when_it_is_the_info_dicts() {
        let t = three();
        let p0 = testkit::piece_of(&t, 0).to_vec();
        let p1 = testkit::piece_of(&t, 1).to_vec();
        let mut flipped = p1.clone();
        flipped[100] ^= 1;
        let cases = [
            ("another piece", p0.clone()),
            ("a byte changed", flipped),
            ("short", p1[..p1.len() - 1].to_vec()),
            ("long", [p1.clone(), vec![0]].concat()),
        ];
        for (why, body) in cases {
            let (m, _, h) = scripted(
                good(&t, move |_, i| {
                    (i == 1).then(|| Reply::Sealed(200, 200, body.clone()))
                }),
                Waits::default(),
            )
            .await;
            assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
            let mut changed = m.changed();
            changed.borrow_and_update();
            assert!(m.fetch(t.id.0, 1).await.is_err(), "{why}");
            assert!(changed.has_changed().unwrap(), "{why}: the seeder is told");
            assert_eq!(m.have(&t.id.0), Some(vec![0]), "{why}: hidden");
            assert_eq!(m.stats().failed.load(Ordering::Relaxed), 1, "{why}");
            assert_eq!(m.stats().pieces.load(Ordering::Relaxed), 0, "{why}");
            assert!(
                m.fetch(t.id.0, 0).await.is_err(),
                "{why}: not asked while hidden"
            );
        }
        // over its cap: not read whole
        let (m, f, h) = scripted(
            good(&t, |_, i| {
                (i == 1).then(|| Reply::Plain(200, vec![0; 16384 + SEAL_EXTRA + 1]))
            }),
            Waits::default(),
        )
        .await;
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        assert!(m.fetch(t.id.0, 1).await.is_err());
        // after its wait a have answers, and its pieces are shown again
        tokio::time::sleep(ms(BACKOFF_MS + 400)).await;
        assert_eq!(m.have(&t.id.0), Some(vec![0xf8]), "shown again");
        assert_eq!(seen(&f).last().unwrap().0.ask, Ask::Have, "the probe");
        assert_eq!(m.fetch(t.id.0, 0).await.unwrap(), p0);
    }

    /// A lender's refusals: a 404 takes that piece from what it is asked for (another lender may
    /// still give it), a 429 or 503 waits, then another lender is asked.
    #[tokio::test]
    async fn a_refused_piece_is_asked_of_another_lender() {
        let t = three();
        let (m, fa, a) = scripted(
            good(&t, |_, i| match i {
                1 => Some(Reply::Plain(404, vec![])),
                2 => Some(Reply::Plain(429, vec![])),
                _ => None,
            }),
            Waits::default(),
        )
        .await;
        let (_, fb, b0) = scripted(good(&t, |_, _| None), Waits::default()).await;
        let b = Host {
            id: "b1b2c3d4".into(),
            pid: "p7654321".into(),
            ..b0
        };
        assert!(m.attach(t.id.0, geometry(&t), &[a, b]).await);
        assert_eq!(m.fetch(t.id.0, 1).await.unwrap(), testkit::piece_of(&t, 1));
        let first = seen(&fa)
            .iter()
            .filter(|(r, _)| r.ask == Ask::Piece(1))
            .count();
        assert_eq!(first, 1);
        // the 404: no longer asked of the first
        assert_eq!(m.fetch(t.id.0, 1).await.unwrap(), testkit::piece_of(&t, 1));
        let again = seen(&fa)
            .iter()
            .filter(|(r, _)| r.ask == Ask::Piece(1))
            .count();
        assert_eq!(
            again, 1,
            "a piece it said it lacks is not asked of it again"
        );
        let at = Instant::now();
        assert_eq!(m.fetch(t.id.0, 2).await.unwrap(), testkit::piece_of(&t, 2));
        assert!(at.elapsed() < ms(SLOW_MS), "the other lender, at once");
        assert!(seen(&fb).iter().any(|(r, _)| r.ask == Ask::Piece(2)));
        // the first waits out its 429: the next piece is the other's at once, not the first's later
        let (a0, at) = (asks_of(&fa, 0), Instant::now());
        assert_eq!(m.fetch(t.id.0, 0).await.unwrap(), testkit::piece_of(&t, 0));
        assert!(at.elapsed() < ms(SLOW_MS / 2), "{:?}", at.elapsed());
        assert_eq!(asks_of(&fa, 0), a0);
        assert_eq!(
            m.stats().failed.load(Ordering::Relaxed),
            0,
            "refusals are no failures"
        );
    }

    /// A lender that started again (a new epoch learnt on a piece): what it holds is asked again.
    #[tokio::test]
    async fn a_lender_that_started_again_is_asked_what_it_holds() {
        let t = three();
        let restarted = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let r2 = restarted.clone();
        let base = good(&t, |_, _| None);
        let have_now = have_json(&t, &[0], [2; 8]);
        let (m, f, h) = scripted(
            Box::new(move |r, k| {
                if !r2.load(Ordering::Relaxed) {
                    return base(r, k);
                }
                if r.epoch != [2; 8] {
                    let b = serde_json::json!({ "epoch": hex(&[2; 8]), "next": 0 });
                    return Reply::Sealed(409, 409, b.to_string().into_bytes());
                }
                match r.ask {
                    Ask::Have => Reply::Sealed(200, 200, have_now.clone()),
                    Ask::Piece(i) => {
                        Reply::Sealed(200, 200, testkit::piece_of(&three(), i as usize).to_vec())
                    }
                }
            }),
            Waits::default(),
        )
        .await;
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        assert_eq!(m.have(&t.id.0), Some(vec![0xf8]));
        restarted.store(true, Ordering::Relaxed);
        tokio::time::sleep(ms(HAVE_EVERY_MS)).await;
        assert_eq!(m.fetch(t.id.0, 3).await.unwrap(), testkit::piece_of(&t, 3));
        for _ in 0..50 {
            if m.have(&t.id.0) == Some(vec![0x80]) {
                break;
            }
            tokio::time::sleep(ms(20)).await;
        }
        assert_eq!(m.have(&t.id.0), Some(vec![0x80]), "its have of the new run");
        let s = seen(&f);
        assert!(
            s.windows(2).all(|w| w[1].0.c > w[0].0.c),
            "counters still only go up"
        );
    }

    // ---- this bridge's side ----

    /// Rule 9, `list_relay` / `lenders_of`: only a list that says `"relay": 1` exactly, and only
    /// for a torrent it names; a `same` answer keeps the torrents last named.
    #[test]
    fn a_bridge_is_asked_only_for_a_torrent_its_list_lends() {
        let a = hex(&[1; 20]);
        let list = |extra: &str| format!(r#"{{"v":1,"torrents":[{{"infoHash":"{a}"}}]{extra}}}"#);
        let (lends, hashes) = list_relay(list(r#","relay":1"#).as_bytes()).unwrap();
        assert!(lends);
        assert_eq!(
            hashes.unwrap().into_iter().collect::<Vec<_>>(),
            vec![[1u8; 20]]
        );
        for (extra, why) in [
            ("", "no relay"),
            (r#","relay":2"#, "another level"),
            (r#","relay":"1""#, "a string"),
            (r#","relay":true"#, "a boolean"),
        ] {
            assert!(!list_relay(list(extra).as_bytes()).unwrap().0, "{why}");
        }
        assert_eq!(
            list_relay(br#"{"v":1,"same":true,"relay":1}"#),
            Some((true, None))
        );
        assert_eq!(list_relay(b"[]"), None);
        assert_eq!(list_relay(br#"{"v":1}"#), None, "no torrents");
        let bad = r#"{"v":1,"relay":1,"torrents":[{"infoHash":"XYZ"},{"infoHash":5},{}]}"#;
        assert!(list_relay(bad.as_bytes()).unwrap().1.unwrap().is_empty());
        let s = [7u8; 32];
        let h1 = host("192.168.1.20", None, 6683, "p1234567", s);
        let h2 = Host {
            id: "b1b2c3d4".into(),
            pid: "p7654321".into(),
            ..h1.clone()
        };
        let h3 = Host {
            id: "c1b2c3d4".into(),
            pid: "p0000003".into(),
            ..h1.clone()
        };
        let k = |lends, hs: &[[u8; 20]]| Known {
            lends,
            hashes: hs.iter().copied().collect(),
            at: 0,
        };
        let known: HashMap<String, Known> = [
            (h1.id.clone(), k(true, &[[1; 20]])),
            (h2.id.clone(), k(false, &[[1; 20]])),
            (h3.id.clone(), k(true, &[[2; 20]])),
        ]
        .into();
        let ids = |v: Vec<Host>| v.into_iter().map(|h| h.id).collect::<Vec<_>>();
        assert_eq!(
            ids(lenders_of(
                &known,
                &[1; 20],
                &[h1.clone(), h2.clone(), h3.clone()]
            )),
            ["a1b2c3d4"]
        );
        assert_eq!(
            ids(lenders_of(&known, &[3; 20], &[h1.clone(), h3.clone()])),
            Vec::<String>::new()
        );
        assert!(
            lenders_of(&known, &[1; 20], &[h2, h3]).is_empty(),
            "not lending, or not naming it"
        );
        assert!(
            lenders_of(&HashMap::new(), &[1; 20], &[h1]).is_empty(),
            "no list known"
        );
    }

    /// Rule 9, `attach_wanted` / `peer_given` / `reload_for_shim`: never a private torrent, never
    /// with the setting off, only with a lender that holds a piece and the seeder listening.
    #[test]
    fn the_seeder_is_given_only_as_the_owner_and_the_lenders_allow() {
        assert!(attach_wanted(true, false, 1));
        assert!(!attach_wanted(false, false, 1), "setting off");
        assert!(!attach_wanted(true, true, 1), "private");
        assert!(!attach_wanted(true, false, 0), "nobody lends it");
        assert!(peer_given(true, false, true, true));
        for (on, private, holds, listening, why) in [
            (false, false, true, true, "setting off"),
            (true, true, true, true, "private"),
            (true, false, false, true, "no lender holds a piece"),
            (true, false, true, false, "the seeder does not listen"),
        ] {
            assert!(!peer_given(on, private, holds, listening), "{why}");
        }
        assert!(
            reload_for_shim(true, false),
            "loaded without it: again first"
        );
        assert!(!reload_for_shim(true, true), "loaded with it");
        assert!(!reload_for_shim(false, false), "not given");
        assert!(!reload_for_shim(false, true));
    }

    /// Against the real lender: a list that lends it, then a load's preparation, then the seeder
    /// as an initial peer; a private torrent, the setting off and a torrent no list names never.
    #[tokio::test]
    async fn a_load_gets_the_seeder_only_when_a_lender_holds_its_pieces() {
        let d = testkit::dir("pull-wire");
        let t = three();
        let (h, _b) = lender(&d.0, &t, &[0, 1], true).await;
        let list = format!(
            r#"{{"v":1,"relay":1,"torrents":[{{"infoHash":"{}"}}]}}"#,
            hex(&t.id.0)
        );
        let pull = patient();
        assert_eq!(pull.initial_peer(t.id.0, false), None, "nothing known yet");
        pull.note_list(&h.id, list.as_bytes());
        let g = geometry(&t);
        let gg = (*g).clone();
        pull.prepare(t.id.0, true, move || Some(gg), vec![h.clone()])
            .await;
        assert!(!pull.motes().attached(&t.id.0), "private: never asked");
        assert_eq!(pull.initial_peer(t.id.0, true), None);
        let gg = (*g).clone();
        pull.prepare(t.id.0, false, move || Some(gg), vec![h.clone()])
            .await;
        assert_eq!(pull.motes().have(&t.id.0), Some(bits(5, &[0, 1])));
        let at = pull.shim_addr().expect("the seeder listens");
        assert!(at.ip().is_loopback());
        assert!(
            pull.reload_due(t.id.0, false),
            "a handle loaded before has it not"
        );
        assert_eq!(pull.initial_peer(t.id.0, false), Some(at));
        assert!(!pull.reload_due(t.id.0, false), "loaded with it");
        assert_eq!(
            pull.initial_peer(t.id.0, true),
            None,
            "never for a private one"
        );
        assert!(
            pull.reload_due(t.id.0, false),
            "a load without it is noted too"
        );
        assert_eq!(pull.torrent_json(&t.id.0)["attached"], true);
        assert_eq!(pull.bridge_json()["listening"], true);
        // another torrent no list names
        let other = torrent(vec![f("o.bin", 20_000)], 16384, false);
        let go = (*geometry(&other)).clone();
        pull.prepare(other.id.0, false, move || Some(go), vec![h.clone()])
            .await;
        assert!(!pull.motes().attached(&other.id.0));
        assert_eq!(pull.initial_peer(other.id.0, false), None);
        // the setting off: at once nothing, and nothing asked
        pull.set_on(false);
        assert_eq!(pull.initial_peer(t.id.0, false), None);
        assert!(!pull.reload_due(t.id.0, false));
        assert_eq!(pull.motes().have(&t.id.0), None);
        let gg = (*g).clone();
        pull.prepare(t.id.0, false, move || Some(gg), vec![h]).await;
        assert!(!pull.motes().attached(&t.id.0), "off: never asked");
        assert_eq!(pull.bridge_json()["on"], false);
    }

    // ---- the proof: real librqbit sessions on 127.0.0.1 (Linux in CI; not on Windows, where a
    // listening seed raises the firewall prompt) ----

    #[cfg(not(windows))]
    mod proofs {
        use super::*;
        use crate::cache::torrent_bytes;
        use crate::relay_shim::{own_socket, start_with, Lookup};
        use librqbit::api::TorrentIdOrHash;
        use librqbit::limits::LimitsConfig;
        use librqbit::{
            AddTorrent, AddTorrentOptions, Api, ListenerMode, ListenerOptions, ManagedTorrent,
            Session, SessionOptions,
        };
        use std::net::SocketAddr;
        use std::path::Path;
        use std::time::Instant as Clock;

        /// The bridge's own session options, quiet; its peer id the bridge's own (`own_peer_id`).
        async fn getter(d: &Path) -> Arc<Session> {
            let mut o = crate::session_options(&Default::default(), d, false, None, 250, None);
            o.dht = None;
            o.disable_local_service_discovery = true;
            o.disable_upload = true;
            o.runtime_worker_threads = None;
            assert_eq!(o.peer_id, Some(own_peer_id()));
            Session::new_with_opts(d.to_path_buf(), o).await.unwrap()
        }

        /// A real seed on 127.0.0.1 holding only the files `on_disk` of `t`.
        async fn seeder(
            d: &Path,
            t: &T,
            on_disk: &[usize],
            bps: Option<u32>,
        ) -> (Arc<Session>, SocketAddr) {
            let mut at = 0;
            for (k, x) in t.files.iter().enumerate() {
                if on_disk.contains(&k) {
                    std::fs::write(d.join(x.path.join("/")), &t.data[at..at + x.len]).unwrap();
                }
                at += x.len;
            }
            let s = Session::new_with_opts(
                d.to_path_buf(),
                SessionOptions {
                    dht: None,
                    disable_local_service_discovery: true,
                    listen: Some(ListenerOptions {
                        mode: ListenerMode::TcpOnly,
                        listen_addr: (Ipv4Addr::LOCALHOST, 0).into(),
                        ipv4_only: true,
                        ..Default::default()
                    }),
                    ratelimits: LimitsConfig {
                        upload_bps: bps.and_then(std::num::NonZeroU32::new),
                        download_bps: None,
                    },
                    ..Default::default()
                },
            )
            .await
            .unwrap();
            let opts = AddTorrentOptions {
                overwrite: true,
                output_folder: Some(d.to_str().unwrap().into()),
                ..Default::default()
            };
            let add = AddTorrent::TorrentFileBytes(torrent_bytes(&t.info, &[]).into());
            let h = s
                .add_torrent(add, Some(opts))
                .await
                .unwrap()
                .into_handle()
                .unwrap();
            h.wait_until_initialized().await.unwrap();
            let at = s.listen_addr().unwrap();
            (s, at)
        }

        async fn add(
            s: &Arc<Session>,
            d: &Path,
            t: &T,
            peers: Vec<SocketAddr>,
        ) -> Arc<ManagedTorrent> {
            let opts = AddTorrentOptions {
                overwrite: true,
                output_folder: Some(d.to_str().unwrap().into()),
                initial_peers: Some(peers),
                ..Default::default()
            };
            let add = AddTorrent::TorrentFileBytes(torrent_bytes(&t.info, &[]).into());
            let h = s
                .add_torrent(add, Some(opts))
                .await
                .unwrap()
                .into_handle()
                .unwrap();
            h.wait_until_initialized().await.unwrap();
            h
        }

        fn have(s: &Arc<Session>, h: &ManagedTorrent) -> usize {
            let (bf, n) = Api::new(s.clone(), None)
                .api_dump_haves(TorrentIdOrHash::Hash(h.info_hash()))
                .unwrap();
            (0..n as usize).filter(|&i| bf[i]).count()
        }

        /// Pieces librqbit took from the peer at `at`.
        fn gave(h: &ManagedTorrent, at: SocketAddr) -> u32 {
            let all =
                serde_json::from_value(serde_json::json!({ "state": "all" })).unwrap_or_default();
            h.live()
                .and_then(|l| {
                    l.per_peer_stats_snapshot(all)
                        .peers
                        .get(&at.to_string())
                        .map(|p| p.counters.downloaded_and_checked_pieces)
                })
                .unwrap_or(0)
        }

        async fn until(what: &str, limit: Duration, want: impl Fn() -> bool) -> Duration {
            let t = Clock::now();
            while !want() {
                assert!(t.elapsed() < limit, "{what}: not within {limit:?}");
                sleep(ms(50)).await;
            }
            t.elapsed()
        }

        fn files_equal(d: &Path, t: &T) -> bool {
            let mut at = 0;
            t.files.iter().all(|x| {
                let ok = std::fs::read(d.join(x.path.join("/")))
                    .is_ok_and(|b| b == t.data[at..at + x.len]);
                at += x.len;
                ok
            })
        }

        /// (i) End to end: bridge A (a real session, the seeder as an initial peer through `Pull`
        /// with its admission) pulls a file's pieces over HTTP from lender B (`relay_host`'s own
        /// routes) while a real seed holds only the other file: A completes, its files are the
        /// torrent's, the pieces B lacks came from the seed. Then B goes away mid-way and A
        /// completes from a seed alone.
        #[tokio::test(flavor = "multi_thread")]
        async fn relay_proof_i_a_mote_lends_what_it_holds_and_the_swarm_the_rest() {
            const N: usize = 32 * 16384;
            let root = testkit::dir("proof-i");
            let t = torrent(vec![f("a.bin", N), f("b.bin", N)], 16384, false);
            let g = geometry(&t);
            let (bd, sd, ad) = (root.0.join("b"), root.0.join("seed"), root.0.join("a"));
            for x in [&bd, &sd, &ad] {
                std::fs::create_dir_all(x).unwrap();
            }
            let a_pieces: Vec<u32> = (0..32).collect();
            let (h, b) = lender(&bd, &t, &a_pieces, true).await;
            let (seed, seed_at) = seeder(&sd, &t, &[1], None).await;
            let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
            let list = format!(
                r#"{{"v":1,"relay":1,"torrents":[{{"infoHash":"{}"}}]}}"#,
                hex(&t.id.0)
            );
            pull.note_list(&h.id, list.as_bytes());
            let t0 = Clock::now();
            let gg = (*g).clone();
            pull.prepare(t.id.0, false, move || Some(gg), vec![h]).await;
            let shim_at = pull
                .initial_peer(t.id.0, false)
                .expect("the seeder is given");
            let prepared = t0.elapsed();
            let get = getter(&ad).await;
            let th = add(&get, &ad, &t, vec![shim_at, seed_at]).await;
            let took = until("whole", Duration::from_secs(60), || have(&get, &th) == 64).await;
            assert!(files_equal(&ad, &t), "the files are the torrent's");
            let (from_b, _) = pull.motes().counts(&t.id.0).unwrap();
            let (shim_gave, seed_gave) = (gave(&th, shim_at), gave(&th, seed_at));
            eprintln!(
                "relay_proof i: prepared (lists known, have asked, seeder up) in {prepared:?}; whole in {took:?}; \
                 pieces from B over HTTP {from_b}, librqbit took {shim_gave} from the seeder and {seed_gave} from the seed; \
                 B's uses {}; failures {}",
                used(&b),
                pull.motes().stats().failed.load(Ordering::Relaxed)
            );
            // the seeder fetches one piece ahead, and asks again for one librqbit asks again, so B
            // may answer a piece more than librqbit took; B holds only file 1's 32 pieces
            assert!(
                shim_gave > 0 && shim_gave <= 32 && from_b >= u64::from(shim_gave),
                "only pieces B holds came from it: {shim_gave} taken, {from_b} answered"
            );
            assert!(
                seed_gave >= 32,
                "every piece B lacks came from the seed: {seed_gave}"
            );
            assert_eq!(pull.motes().stats().failed.load(Ordering::Relaxed), 0);
            get.stop().await;
            seed.stop().await;

            // B goes away mid-way: A completes from a slow full seed
            let root2 = testkit::dir("proof-i-gone");
            let (bd, sd, ad) = (root2.0.join("b"), root2.0.join("seed"), root2.0.join("a"));
            for x in [&bd, &sd, &ad] {
                std::fs::create_dir_all(x).unwrap();
            }
            let all: Vec<u32> = (0..64).collect();
            let (h, b, stop) = {
                let (h, b) = lender(&bd, &t, &all, true).await;
                // the same lender behind a listener that can be stopped
                let (port, stop) = testkit::serve_stoppable(b.clone()).await;
                (Host { port, ..h }, b, stop)
            };
            let (seed, seed_at) = seeder(&sd, &t, &[0, 1], Some(256 * 1024)).await;
            let motes = Motes::new(Scope::TestLoopback, None, Waits::default());
            assert!(motes.attach(t.id.0, g.clone(), &[h]).await);
            /// The lender, a piece every 300 ms: slow enough to go away mid-way.
            struct Slow(Arc<Motes>);
            impl PieceSource for Slow {
                fn have(&self, h: &Hash) -> Option<Vec<u8>> {
                    self.0.have(h)
                }
                fn changed(&self) -> watch::Receiver<u64> {
                    self.0.changed()
                }
                fn fetch(
                    &self,
                    h: Hash,
                    i: u32,
                ) -> impl Future<Output = Result<Vec<u8>, String>> + Send {
                    let m = self.0.clone();
                    async move {
                        sleep(ms(300)).await;
                        m.fetch(h, i).await
                    }
                }
            }
            let (id, gl) = (t.id.0, g.clone());
            let lookup: Lookup = Arc::new(move |x: &Hash| (*x == id).then(|| gl.clone()));
            let shim = start_with(
                own_peer_id().0,
                lookup,
                Arc::new(Slow(motes.clone())),
                Arc::new(own_socket),
            )
            .await
            .unwrap();
            let get = getter(&ad).await;
            let th = add(&get, &ad, &t, vec![shim.addr(), seed_at]).await;
            until("a few pieces from B", Duration::from_secs(30), || {
                motes.counts(&t.id.0).is_some_and(|c| c.0 >= 2)
            })
            .await;
            // what `/events` says of it: the seeder on loopback is no peer, by the address librqbit
            // itself lists it under, and it is live here
            let key = std::hash::RandomState::new();
            let bytes = |v: &serde_json::Value| -> u64 {
                let p = v["p"].as_array().unwrap();
                p.iter().map(|x| x[1].as_u64().unwrap()).sum()
            };
            // (two readings: a peer may come or go between them)
            until("the seeder told apart", Duration::from_secs(10), || {
                let every =
                    crate::peers::swarm(&th, None, None, &key, &mut Default::default()).unwrap();
                let but = crate::peers::swarm(
                    &th,
                    Some(shim.addr()),
                    Some(7),
                    &key,
                    &mut Default::default(),
                )
                .unwrap();
                assert_eq!(but["mote"], 7);
                but["n"].as_u64().unwrap() + 1 == every["n"].as_u64().unwrap()
                    && bytes(&every) > bytes(&but)
            })
            .await;
            stop.abort();
            let gone = Clock::now();
            let (before, _) = motes.counts(&t.id.0).unwrap();
            let took = until("whole after B went away", Duration::from_secs(120), || {
                have(&get, &th) == 64
            })
            .await;
            assert!(files_equal(&ad, &t), "the files are the torrent's");
            let (after, _) = motes.counts(&t.id.0).unwrap();
            let st = shim.stats();
            eprintln!(
                "relay_proof i: B went away after {before} pieces ({after} in all, some in flight); whole {took:?} later \
                 ({:?} since); seed gave {}; failures {}; seeder accepted {} refused {} failed {}; B's uses {}",
                gone.elapsed(),
                gave(&th, seed_at),
                motes.stats().failed.load(Ordering::Relaxed),
                st.accepted.load(Ordering::Relaxed),
                st.refused.load(Ordering::Relaxed),
                st.failed.load(Ordering::Relaxed),
                used(&b)
            );
            assert!(after < 64, "not everything from B");
            assert!(gave(&th, seed_at) as u64 + after >= 64);
            assert_eq!(
                st.refused.load(Ordering::Relaxed),
                0,
                "librqbit's socket was admitted as this process's"
            );
            get.stop().await;
            seed.stop().await;
        }
    }

    // ---- from the review of #88 ----

    fn lends(t: &T) -> String {
        format!(
            r#"{{"v":1,"relay":1,"torrents":[{{"infoHash":"{}"}}]}}"#,
            hex(&t.id.0)
        )
    }

    /// A listener that counts connections and does as told with each: close at once, or hold it
    /// without a word.
    async fn counting(hold: bool) -> (u16, Arc<AtomicU64>) {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let n = Arc::new(AtomicU64::new(0));
        let n2 = n.clone();
        tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((c, _)) = l.accept().await {
                n2.fetch_add(1, Ordering::Relaxed);
                if hold {
                    held.push(c);
                }
            }
        });
        (port, n)
    }

    /// A bridge taken away on this side (unpaired, removed): no torrent asks it again, from now
    /// on, and a prepare with no bridge left lets go of the torrent.
    #[tokio::test]
    async fn a_bridge_taken_away_is_asked_nothing_more_at_once() {
        let d = testkit::dir("pull-forget");
        let t = three();
        let (h, b) = lender(&d.0, &t, &[0, 1], true).await;
        let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
        pull.note_list(&h.id, lends(&t).as_bytes());
        let g = (*geometry(&t)).clone();
        pull.prepare(t.id.0, false, move || Some(g), vec![h.clone()])
            .await;
        settled(&pull, &t.id.0).await;
        assert!(pull.motes().has_any(&t.id.0));
        let uses = used(&b);
        pull.forget_host(&h.id);
        assert_eq!(
            pull.motes().have(&t.id.0),
            Some(bits(5, &[])),
            "nothing announced from it"
        );
        assert!(
            pull.motes().fetch(t.id.0, 0).await.is_err(),
            "nothing asked of it"
        );
        assert_eq!(pull.initial_peer(t.id.0, false), None);
        assert!(!pull.reload_due(t.id.0, false));
        assert_eq!(used(&b), uses, "no request reached it");
        // its list is forgotten too: prepared again, it is not a lender until it lists again
        let g = (*geometry(&t)).clone();
        pull.prepare(t.id.0, false, move || Some(g), vec![]).await;
        assert!(!pull.motes().attached(&t.id.0), "no bridge left: let go");
    }

    /// A list that cannot be had costs a load its wait once (within `PREPARE`), not every time:
    /// `list_backoff` holds it 1, 5, 15 minutes; one asked and not yet answered is not asked
    /// again for another torrent; and a second request while one prepares waits for nothing.
    #[tokio::test]
    async fn a_bridge_that_is_away_costs_a_load_its_wait_once() {
        assert_eq!(list_backoff(1), 60_000);
        assert_eq!(list_backoff(2), 5 * 60_000);
        assert_eq!(list_backoff(3), 15 * 60_000);
        assert_eq!(list_backoff(9), 15 * 60_000);
        assert_eq!(list_backoff(0), 60_000);
        // Rule 9, `list_due`: each of its three waits alone
        let now = 10_000_000;
        assert!(list_due(None, None, None, now), "never asked");
        assert!(
            !list_due(Some(now - LIST_FRESH_MS + 1), None, None, now),
            "fresh"
        );
        assert!(list_due(Some(now - LIST_FRESH_MS), None, None, now));
        assert!(
            !list_due(None, Some(now - LIST_EVERY_MS + 1), None, now),
            "asked lately"
        );
        assert!(list_due(None, Some(now - LIST_EVERY_MS), None, now));
        let after_two = now - LIST_EVERY_MS - 1 + list_backoff(2);
        assert!(
            !list_due(None, Some(now - LIST_EVERY_MS - 1), Some(after_two), now),
            "backoff"
        );
        assert!(list_due(None, None, Some(now), now));
        let t = three();
        let other = torrent(vec![f("o.bin", 20_000)], 16384, false);
        // a bridge that holds the connection without a word
        let (port, n) = counting(true).await;
        let silent = host("127.0.0.1", None, port, "p1234567", [7; 32]);
        let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
        let g = (*geometry(&t)).clone();
        let at = Instant::now();
        pull.prepare(t.id.0, false, move || Some(g), vec![silent.clone()])
            .await;
        let first = at.elapsed();
        assert!(first < PREPARE + ms(300), "within PREPARE: {first:?}");
        // the same torrent again (a seek) while that one still asks: at once
        let g = (*geometry(&t)).clone();
        let at = Instant::now();
        pull.prepare(t.id.0, false, move || Some(g), vec![silent.clone()])
            .await;
        assert!(at.elapsed() < ms(100), "{:?}", at.elapsed());
        // another torrent: its list is still being asked, not asked again
        let g = (*geometry(&other)).clone();
        pull.prepare(other.id.0, false, move || Some(g), vec![silent.clone()])
            .await;
        assert_eq!(n.load(Ordering::Relaxed), 1, "one list asked of it");
        // a bridge that refuses at once: asked once, then left for list_backoff
        let (port, n) = counting(false).await;
        let gone = host("127.0.0.1", None, port, "p7654321", [7; 32]);
        let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
        for _ in 0..3 {
            let g = (*geometry(&t)).clone();
            pull.prepare(t.id.0, false, move || Some(g), vec![gone.clone()])
                .await;
        }
        assert_eq!(n.load(Ordering::Relaxed), 1, "asked once in its backoff");
        let at = Instant::now();
        let g = (*geometry(&t)).clone();
        pull.prepare(t.id.0, false, move || Some(g), vec![gone.clone()])
            .await;
        assert!(at.elapsed() < ms(100), "no wait: {:?}", at.elapsed());
    }

    /// A second request for a torrent while its prepare is under way (a seek) waits for nothing:
    /// it uses what is known, even while the first still reads its info dict and its lender is
    /// slow to answer.
    #[tokio::test]
    async fn a_second_request_while_one_prepares_waits_for_nothing() {
        let t = three();
        let (_m, _f, h) = scripted(
            Box::new(|r: &Request, _| match r.ask {
                Ask::Have => Reply::Late(5_000),
                Ask::Piece(_) => Reply::Late(5_000),
            }),
            Waits::default(),
        )
        .await;
        let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
        pull.note_list(&h.id, lends(&t).as_bytes());
        let (p1, h1, g1) = (pull.clone(), h.clone(), (*geometry(&t)).clone());
        let first = tokio::spawn(async move {
            p1.prepare(
                t.id.0,
                false,
                move || {
                    std::thread::sleep(Duration::from_millis(400));
                    Some(g1)
                },
                vec![h1],
            )
            .await
        });
        sleep(ms(100)).await;
        let g = (*geometry(&t)).clone();
        let at = Instant::now();
        pull.prepare(t.id.0, false, move || Some(g), vec![h]).await;
        assert!(at.elapsed() < ms(150), "{:?}", at.elapsed());
        first.await.unwrap();
    }

    /// A torrent already attached that another bridge now lends too (or whose lender moved): the
    /// next load asks it, and those kept keep what they said.
    #[tokio::test]
    async fn a_new_lender_of_an_attached_torrent_is_asked_at_the_next_load() {
        let t = three();
        let (da, db) = (testkit::dir("pull-new-a"), testkit::dir("pull-new-b"));
        let (a, _ba) = lender(&da.0, &t, &[0, 1], true).await;
        let (b0, _bb) = lender(&db.0, &t, &[2], true).await;
        let b = Host {
            id: "b9b8b7b6".into(),
            ..b0
        };
        let pull = patient();
        pull.note_list(&a.id, lends(&t).as_bytes());
        let g = (*geometry(&t)).clone();
        pull.prepare(t.id.0, false, move || Some(g), vec![a.clone(), b.clone()])
            .await;
        settled(&pull, &t.id.0).await;
        assert_eq!(pull.motes().have(&t.id.0), Some(bits(5, &[0, 1])));
        pull.note_list(&b.id, lends(&t).as_bytes());
        let g = (*geometry(&t)).clone();
        pull.prepare(t.id.0, false, move || Some(g), vec![a, b])
            .await;
        settled(&pull, &t.id.0).await;
        assert_eq!(pull.motes().have(&t.id.0), Some(bits(5, &[0, 1, 2])));
    }

    /// From the review: two loads prepared at once for one torrent (a player's two first requests)
    /// keep what the lender holds.
    #[tokio::test]
    async fn two_prepares_at_once_keep_what_the_lender_holds() {
        let d = testkit::dir("pull-race2");
        let t = three();
        let (h, _b) = lender(&d.0, &t, &[0, 1], true).await;
        let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
        pull.note_list(&h.id, lends(&t).as_bytes());
        let g = geometry(&t);
        let (g1, g2) = ((*g).clone(), (*g).clone());
        let (p1, p2) = (pull.clone(), pull.clone());
        let (h1, h2) = (h.clone(), h.clone());
        let a = tokio::spawn(
            async move { p1.prepare(t.id.0, false, move || Some(g1), vec![h1]).await },
        );
        let b = tokio::spawn(async move {
            p2.prepare(
                t.id.0,
                false,
                move || {
                    std::thread::sleep(Duration::from_millis(300));
                    Some(g2)
                },
                vec![h2],
            )
            .await
        });
        let _ = tokio::join!(a, b);
        // past `PREPARE` under load: what the first asked, once it is in
        settled(&pull, &t.id.0).await;
        assert_eq!(
            pull.motes().have(&t.id.0),
            Some(bits(5, &[0, 1])),
            "what it holds"
        );
    }

    /// Rule 9, `geometry_of`: the second check of private, from the torrent's own info dict.
    #[test]
    fn a_private_torrents_info_dict_gives_nothing_to_attach() {
        let open = three();
        assert_eq!(
            geometry_of(&open.info, open.id).map(|g| g.pieces()),
            Some(5)
        );
        let private = torrent(vec![f("p.bin", 40_000)], 16384, true);
        assert!(geometry_of(&private.info, private.id).is_none());
        assert!(
            geometry_of(&open.info, private.id).is_none(),
            "another torrent's"
        );
        assert!(geometry_of(b"not bencode", open.id).is_none());
    }

    /// The peer id is spelt as librqbit spells its own, from the librqbit version in Cargo.lock
    /// (librqbit does not export its version): a librqbit update that is not followed here fails.
    #[test]
    fn the_peer_id_names_the_librqbit_in_use() {
        let lock = include_str!("../Cargo.lock");
        let at = lock.find("name = \"librqbit\"").unwrap();
        let v = &lock[at..];
        let v = &v[v.find("version = \"").unwrap() + 11..];
        let v: Vec<u8> = v[..v.find('"').unwrap()]
            .split('.')
            .map(|p| p.parse().unwrap())
            .collect();
        let id = own_peer_id().0;
        let want = format!("-rQ{}{}{}0-", v[0], v[1], v[2]);
        assert_eq!(
            &id[..8],
            want.as_bytes(),
            "{}",
            String::from_utf8_lossy(&id[..8])
        );
        assert_eq!(own_peer_id(), own_peer_id(), "one a run");
    }

    /// Where the OS cannot tell who connects, it is never on.
    #[test]
    fn it_is_only_on_where_it_is_available() {
        let p = Pull::with(true, Scope::TestLoopback);
        assert_eq!(p.on(), AVAILABLE);
        p.set_on(true);
        assert_eq!(p.on(), AVAILABLE);
        assert_eq!(p.bridge_json()["available"], AVAILABLE);
        assert_eq!(AVAILABLE, cfg!(any(windows, target_os = "linux")));
        p.set_on(false);
        assert!(!p.on());
    }

    // ---- from the review of #87 ----

    fn asks_of(f: &Fake, i: u32) -> usize {
        seen(f)
            .iter()
            .filter(|(r, _)| r.ask == Ask::Piece(i))
            .count()
    }

    /// A lender that accepts and never answers in time is counted as failed by `Motes` itself,
    /// before the seeder's own bound (`piece_timeout`) drops the fetch: hidden, backed off, and
    /// not asked again at once.
    #[tokio::test]
    async fn a_lender_that_stalls_is_counted_failed_before_the_seeder_gives_up() {
        let t = three();
        let (m, f, h) = scripted(
            good(&t, |_, i| (i == 0).then_some(Reply::Late(20_000))),
            Waits::default(),
        )
        .await;
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        let len = geometry(&t).len_of(0).unwrap();
        let bound = crate::relay_shim::piece_timeout(len);
        let at = Instant::now();
        // exactly what the seeder's spawn_fetch does
        let r = timeout(bound, m.fetch(t.id.0, 0)).await;
        assert!(matches!(r, Ok(Err(_))), "Motes gave up first: {r:?}");
        assert!(at.elapsed() < bound && at.elapsed() >= piece_bound(len) - ms(100));
        assert_eq!(m.stats().failed.load(Ordering::Relaxed), 1);
        assert_eq!(
            m.have(&t.id.0),
            Some(bits(5, &[])),
            "hidden until a have answers"
        );
        let before = asks_of(&f, 0);
        assert!(m.fetch(t.id.0, 0).await.is_err());
        assert_eq!(asks_of(&f, 0), before, "not asked again at once");
    }

    #[test]
    fn a_piece_is_too_slow_below_the_seeders_slowest_rate() {
        let len = 1024 * 1024;
        let at_slowest = len * 1000 / crate::relay_shim::SLOWEST_BPS;
        assert!(!too_slow(len, at_slowest + SLOW_GRACE_MS));
        assert!(too_slow(len, at_slowest + SLOW_GRACE_MS + 1));
        assert!(!too_slow(16384, SLOW_GRACE_MS));
        assert!(too_slow(16384, 1000));
        assert!(piece_bound(len) < crate::relay_shim::piece_timeout(len));
        assert!(piece_bound(16 << 20) < crate::relay_shim::piece_timeout(16 << 20));
    }

    /// A lender that answers, but slower than the seeder's slowest rate, `SLOW_PIECES` pieces in a
    /// row: its pieces are given, then it is hidden and backed off (a fast piece resets the count).
    #[tokio::test]
    async fn a_lender_slower_than_the_floor_is_hidden_after_a_few_pieces() {
        let t = three();
        let slow = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let s2 = slow.clone();
        let data: Vec<Vec<u8>> = (0..5).map(|i| testkit::piece_of(&t, i).to_vec()).collect();
        // 16 KiB in 0.8 s: about 20 KiB/s, far under 256 KiB/s
        let (m, _f, h) = scripted(
            good(&t, move |_, i| {
                s2.load(Ordering::Relaxed)
                    .then(|| Reply::Trickle(800, data[i as usize].clone()))
            }),
            Waits::default(),
        )
        .await;
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        for i in 0..SLOW_PIECES - 1 {
            assert_eq!(
                m.fetch(t.id.0, i).await.unwrap(),
                testkit::piece_of(&t, i as usize)
            );
        }
        slow.store(false, Ordering::Relaxed);
        assert!(m.fetch(t.id.0, 3).await.is_ok(), "a fast one");
        slow.store(true, Ordering::Relaxed);
        for i in 0..SLOW_PIECES {
            assert!(m.fetch(t.id.0, i).await.is_ok(), "still given");
            assert_eq!(
                m.stats().failed.load(Ordering::Relaxed),
                u64::from(i + 1 == SLOW_PIECES)
            );
        }
        assert_eq!(m.have(&t.id.0), Some(bits(5, &[])), "hidden for a backoff");
    }

    /// The only lender busy (429, 503): the piece waits its 1 s / 2 s and asks the same lender
    /// again within the piece's bound, rather than failing (which closes librqbit's connection).
    #[tokio::test]
    async fn a_busy_sole_lender_is_asked_again_after_its_wait() {
        let t = three();
        for (code, wait) in [(429u16, SLOW_MS), (503, FULL_MS)] {
            let once = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let o2 = once.clone();
            let (m, f, h) = scripted(
                good(&t, move |_, i| {
                    (i == 1 && !o2.swap(true, Ordering::Relaxed))
                        .then(|| Reply::Plain(code, vec![]))
                }),
                Waits::default(),
            )
            .await;
            assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
            let at = Instant::now();
            assert_eq!(m.fetch(t.id.0, 1).await.unwrap(), testkit::piece_of(&t, 1));
            assert!(
                at.elapsed() >= ms(wait - 50),
                "{code}: waited {:?}",
                at.elapsed()
            );
            assert_eq!(asks_of(&f, 1), 2, "{code}: the same lender again");
            assert_eq!(m.stats().failed.load(Ordering::Relaxed), 0);
        }
        // always busy: given up within the piece's bound, no failure counted
        let (m, f, h) = scripted(
            good(&t, |_, i| (i == 1).then(|| Reply::Plain(429, vec![]))),
            Waits::default(),
        )
        .await;
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        let bound = piece_bound(geometry(&t).len_of(1).unwrap());
        let at = Instant::now();
        assert!(m.fetch(t.id.0, 1).await.is_err());
        assert!(at.elapsed() <= bound);
        assert!(asks_of(&f, 1) >= 3, "asked again after each wait");
        assert_eq!(m.stats().failed.load(Ordering::Relaxed), 0);
    }

    /// A server that answers every request with these body chunks (then, with `stall`, nothing
    /// more), saying `length` as its Content-Length when given.
    async fn body_server(chunks: Vec<Vec<u8>>, stall: bool, length: Option<u64>) -> String {
        use tokio_stream::StreamExt;
        let app = axum::Router::new().fallback(move || {
            let chunks = chunks.clone();
            async move {
                let s = tokio_stream::iter(chunks.into_iter().map(Ok::<_, std::io::Error>));
                let body = if stall {
                    axum::body::Body::from_stream(s.chain(tokio_stream::pending()))
                } else {
                    axum::body::Body::from_stream(s)
                };
                let mut r = axum::response::Response::new(body);
                if let Some(n) = length {
                    r.headers_mut()
                        .insert(reqwest::header::CONTENT_LENGTH, n.into());
                }
                r
            }
        });
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(l, app).await });
        format!("http://127.0.0.1:{port}/x")
    }

    /// Every bound of `get` alone: a chunked body over the cap, a Content-Length over the cap
    /// (refused before a byte is waited for), a body that stops coming.
    #[tokio::test]
    async fn every_bound_on_a_body_holds_alone() {
        let (h, b) = (ms(2_000), ms(5_000));
        let ok = body_server(vec![vec![1; 50], vec![2; 50]], false, None).await;
        assert_eq!(
            get(ok, 100, h, b).await.map(|(s, v, _)| (s, v.len())),
            Some((200, 100))
        );
        let over = body_server(vec![vec![1; 60], vec![2; 60]], false, None).await;
        assert_eq!(get(over, 100, h, b).await, None, "chunked, over the cap");
        let said = body_server(vec![], true, Some(101)).await;
        let at = Instant::now();
        assert_eq!(get(said, 100, h, b).await, None, "a length over the cap");
        assert!(
            at.elapsed() < ms(1_000),
            "refused before the body: {:?}",
            at.elapsed()
        );
        let stops = body_server(vec![vec![1; 10]], true, None).await;
        let r = timeout(ms(3_000), get(stops, 100, h, ms(300))).await;
        assert_eq!(
            r,
            Ok(None),
            "a body that stops coming ends at its own bound"
        );
    }

    /// Attaching again: lenders kept keep what they said; a lender left out is let go at once; one
    /// at a new address (or re-paired) is asked there.
    #[tokio::test]
    async fn attaching_again_keeps_lenders_lets_go_of_others_and_follows_an_address() {
        let t = three();
        let (m, fa, a) = scripted(good(&t, |_, _| None), Waits::default()).await;
        let (_, fb, b0) = scripted(good(&t, |_, _| None), Waits::default()).await;
        let b = Host {
            id: "b1b2c3d4".into(),
            pid: "p7654321".into(),
            ..b0
        };
        assert!(
            m.attach(t.id.0, geometry(&t), &[a.clone(), b.clone()])
                .await
        );
        let haves = |f: &Fake| seen(f).iter().filter(|(r, _)| r.ask == Ask::Have).count();
        let (ha, hb) = (haves(&fa), haves(&fb));
        // at once again: both kept, nothing lost, nothing asked again within the second
        assert!(
            m.attach(t.id.0, geometry(&t), &[a.clone(), b.clone()])
                .await
        );
        assert_eq!((haves(&fa), haves(&fb)), (ha, hb));
        // b left out: never asked again
        assert!(
            m.attach(t.id.0, geometry(&t), std::slice::from_ref(&a))
                .await
        );
        let before = asks_of(&fb, 0);
        for _ in 0..3 {
            assert!(m.fetch(t.id.0, 0).await.is_ok());
        }
        assert_eq!(asks_of(&fb, 0), before);
        // a now at b's address (same pair, another port): asked there
        let moved = Host {
            port: b.port,
            ..a.clone()
        };
        let fb_before = seen(&fb).len();
        assert!(
            m.attach(t.id.0, geometry(&t), std::slice::from_ref(&moved))
                .await
        );
        assert!(seen(&fb).len() > fb_before, "the new address asked");
        let fa_before = seen(&fa).len();
        assert!(m.fetch(t.id.0, 4).await.is_ok());
        assert_eq!(seen(&fa).len(), fa_before, "the old one no more");
    }

    /// Two attaches at once (a player's first two requests): the second waits for the first's
    /// `have`s instead of replacing them with an empty bitfield.
    #[tokio::test]
    async fn two_attaches_at_once_keep_what_the_lender_holds() {
        let d = testkit::dir("pull-race");
        let t = three();
        let (h, _b) = lender(&d.0, &t, &[0, 1], true).await;
        let m = Motes::new(Scope::TestLoopback, None, Waits::default());
        let (m1, m2, h1, h2) = (m.clone(), m.clone(), h.clone(), h.clone());
        let g = geometry(&t);
        let (g1, g2) = (g.clone(), g.clone());
        let a = tokio::spawn(async move { m1.attach(t.id.0, g1, &[h1]).await });
        let b = tokio::spawn(async move { m2.attach(t.id.0, g2, &[h2]).await });
        let (a, b) = tokio::join!(a, b);
        assert!(a.unwrap() && b.unwrap(), "both see what it holds");
        assert_eq!(m.have(&t.id.0), Some(bits(5, &[0, 1])));
    }

    // ---- from the second review of #87 ----

    /// The only lender busy and slow to say so (a 429 after 450 ms, every time): asked again after
    /// each wait while a request still has room before the piece's bound, then given up, never
    /// counted as a failure (not hidden, not backed off).
    #[tokio::test]
    async fn a_busy_sole_lender_slow_to_say_so_is_never_counted_failed() {
        let t = three();
        let (m, f, h) = scripted(
            good(&t, |_, i| (i == 1).then_some(Reply::PlainAfter(450, 429))),
            Waits::default(),
        )
        .await;
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        let len = geometry(&t).len_of(1).unwrap();
        let at = Instant::now();
        let r = timeout(crate::relay_shim::piece_timeout(len), m.fetch(t.id.0, 1)).await;
        assert!(matches!(r, Ok(Err(_))), "given up: {r:?}");
        // asked at 0, 1.45, 2.9 and 4.35 s; not at 5.8 s, too near the bound for a request
        assert!(
            at.elapsed() < piece_bound(len) - ms(500),
            "{:?}",
            at.elapsed()
        );
        assert!(
            (3..=4).contains(&asks_of(&f, 1)),
            "asked again after each wait"
        );
        assert_eq!(m.stats().failed.load(Ordering::Relaxed), 0);
        assert_eq!(
            m.have(&t.id.0),
            Some(bits(5, &[0, 1, 2, 3, 4])),
            "still shown"
        );
        assert!(m.fetch(t.id.0, 0).await.is_ok(), "and asked again");
        // busy at once, then cut at the bound on its next answer: still a refusal
        let n = Arc::new(AtomicU64::new(0));
        let n2 = n.clone();
        let (m, f, h) = scripted(
            good(&t, move |_, i| {
                (i == 1).then(|| match n2.fetch_add(1, Ordering::Relaxed) {
                    0 => Reply::Plain(429, vec![]),
                    _ => Reply::PlainAfter(20_000, 429),
                })
            }),
            Waits::default(),
        )
        .await;
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        assert!(m.fetch(t.id.0, 1).await.is_err());
        assert_eq!(asks_of(&f, 1), 2);
        assert_eq!(m.stats().failed.load(Ordering::Relaxed), 0);
        assert_eq!(m.have(&t.id.0), Some(bits(5, &[0, 1, 2, 3, 4])));
    }

    /// A piece that waits past its bound for one of the lender's own `PER_PAIR` places sent
    /// nothing: no failure of that lender.
    #[tokio::test]
    async fn waiting_past_the_bound_for_a_place_is_no_failure() {
        let t = three();
        let (m, f, h) = scripted(good(&t, |_, _| None), Waits::default()).await;
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        let places = m
            .peers
            .lock()
            .unwrap()
            .values()
            .next()
            .unwrap()
            .places
            .clone();
        let held = places.acquire_many_owned(PER_PAIR as u32).await.unwrap();
        assert!(m.fetch(t.id.0, 2).await.is_err());
        assert_eq!(asks_of(&f, 2), 0, "nothing sent");
        assert_eq!(m.stats().failed.load(Ordering::Relaxed), 0);
        assert_eq!(m.have(&t.id.0), Some(bits(5, &[0, 1, 2, 3, 4])));
        drop(held);
        assert!(m.fetch(t.id.0, 2).await.is_ok());
    }

    /// Slow is the body's transfer: a lender slow to start answering (reading off its disk) but
    /// quick to send is not slow.
    #[tokio::test]
    async fn a_lender_slow_only_to_start_an_answer_is_not_slow() {
        let t = three();
        let data: Vec<Vec<u8>> = (0..5).map(|i| testkit::piece_of(&t, i).to_vec()).collect();
        let (m, _f, h) = scripted(
            good(&t, move |_, i| {
                Some(Reply::SealedAfter(800, data[i as usize].clone()))
            }),
            Waits::default(),
        )
        .await;
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        for i in 0..=SLOW_PIECES {
            assert!(m.fetch(t.id.0, i).await.is_ok());
        }
        assert_eq!(m.stats().failed.load(Ordering::Relaxed), 0);
        assert_eq!(m.have(&t.id.0), Some(bits(5, &[0, 1, 2, 3, 4])));
    }

    /// A lender hidden by a failure starts its count of slow pieces again once it is shown.
    #[tokio::test]
    async fn a_failure_starts_the_count_of_slow_pieces_again() {
        let t = three();
        let data: Vec<Vec<u8>> = (0..5).map(|i| testkit::piece_of(&t, i).to_vec()).collect();
        let (m, _f, h) = scripted(
            good(&t, move |_, i| match i {
                2 => Some(Reply::Plain(500, vec![])),
                4 => None,
                _ => Some(Reply::Trickle(800, data[i as usize].clone())),
            }),
            Waits::default(),
        )
        .await;
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        for i in 0..SLOW_PIECES - 1 {
            assert!(m.fetch(t.id.0, i).await.is_ok());
        }
        assert!(m.fetch(t.id.0, 2).await.is_err());
        assert_eq!(m.stats().failed.load(Ordering::Relaxed), 1);
        let at = Instant::now();
        while m.have(&t.id.0) != Some(bits(5, &[0, 1, 2, 3, 4])) {
            assert!(at.elapsed() < ms(6_000), "shown again after its have");
            sleep(ms(50)).await;
        }
        assert!(m.fetch(t.id.0, 3).await.is_ok());
        assert_eq!(
            m.stats().failed.load(Ordering::Relaxed),
            1,
            "one slow piece after the failure is not the third in a row"
        );
    }

    // ---- from the second review of #88 ----

    /// A limit for a test about what is answered, not how soon: the disk of a busy machine may
    /// take longer than the bridge itself waits.
    const PATIENT: Duration = Duration::from_secs(120);

    /// A `Pull` that waits for its lenders' answers however slow the machine is.
    fn patient() -> Arc<Pull> {
        let waits = Waits {
            headers: PATIENT,
            body: None,
        };
        let p = Pull::with_limits(true, Scope::TestLoopback, waits, PATIENT);
        Arc::new(p)
    }

    /// Until no prepare of `hash` is under way (its background part included).
    async fn settled(pull: &Pull, hash: &Hash) {
        let at = Instant::now();
        while pull.preparing.lock().unwrap().contains(hash) {
            assert!(at.elapsed() < ms(30_000), "a prepare never ended");
            sleep(ms(20)).await;
        }
    }

    /// A paired bridge's list route, as `share.rs` answers it: `body` sealed to each request, after
    /// `delay` ms; (port, lists asked).
    async fn list_server(secret: [u8; 32], body: String, delay: u64) -> (u16, Arc<AtomicU64>) {
        let n = Arc::new(AtomicU64::new(0));
        let n2 = n.clone();
        let app = axum::Router::new().fallback(move |uri: axum::http::Uri| {
            let (body, n2) = (body.clone(), n2.clone());
            async move {
                use axum::response::IntoResponse;
                if !uri.path().ends_with("/list") {
                    return axum::http::StatusCode::NOT_FOUND.into_response();
                }
                n2.fetch_add(1, Ordering::Relaxed);
                sleep(ms(delay)).await;
                let pid = uri.path().split('/').nth(2).unwrap_or("").to_string();
                let nonce = uri
                    .query()
                    .unwrap_or("")
                    .split('&')
                    .find_map(|kv| kv.strip_prefix("n="))
                    .unwrap_or("")
                    .to_string();
                let sealed = crate::nearby::seal(&secret, &pid, &nonce, body.into_bytes()).unwrap();
                sealed.into_response()
            }
        });
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(l, app).await });
        (port, n)
    }

    /// The probe of fix 2: `fromMotes` turned off while a prepare reads the info dict: nothing is
    /// attached and the lender is asked nothing.
    #[tokio::test]
    async fn turned_off_while_a_prepare_is_under_way_nothing_is_asked() {
        let d = testkit::dir("pull-off-mid");
        let t = three();
        let (h, b) = lender(&d.0, &t, &[0, 1], true).await;
        let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
        pull.note_list(&h.id, lends(&t).as_bytes());
        let (p1, h1, g1) = (pull.clone(), h.clone(), (*geometry(&t)).clone());
        let first = tokio::spawn(async move {
            p1.prepare(
                t.id.0,
                false,
                move || {
                    std::thread::sleep(Duration::from_millis(400));
                    Some(g1)
                },
                vec![h1],
            )
            .await
        });
        sleep(ms(100)).await;
        pull.set_on(false);
        first.await.unwrap();
        settled(&pull, &t.id.0).await;
        assert!(!pull.motes().attached(&t.id.0));
        assert_eq!(used(&b), serde_json::Value::Null, "no have asked");
    }

    /// The seeder's lookup knows no torrent while the setting is off, even one still attached.
    #[tokio::test]
    async fn the_seeder_knows_no_torrent_while_off() {
        let t = three();
        let (m, _f, h) = scripted(good(&t, |_, _| None), Waits::default()).await;
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        assert!(m.lookup(&t.id.0).is_some());
        m.on.store(false, Ordering::Relaxed);
        assert!(m.attached(&t.id.0));
        assert!(m.lookup(&t.id.0).is_none());
    }

    /// The probe of fix 3a: a bridge taken away while a prepare reads the info dict is not asked
    /// by that prepare.
    #[tokio::test]
    async fn a_bridge_taken_away_during_a_prepare_is_not_asked_by_it() {
        let d = testkit::dir("pull-forget-mid");
        let t = three();
        let (h, b) = lender(&d.0, &t, &[0, 1], true).await;
        let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
        pull.note_list(&h.id, lends(&t).as_bytes());
        let (p1, h1, g1) = (pull.clone(), h.clone(), (*geometry(&t)).clone());
        let first = tokio::spawn(async move {
            p1.prepare(
                t.id.0,
                false,
                move || {
                    std::thread::sleep(Duration::from_millis(400));
                    Some(g1)
                },
                vec![h1],
            )
            .await
        });
        sleep(ms(100)).await;
        pull.forget_host(&h.id);
        first.await.unwrap();
        settled(&pull, &t.id.0).await;
        assert!(!pull.motes().has_any(&t.id.0));
        assert_eq!(used(&b), serde_json::Value::Null, "no have asked");
        assert!(pull.motes().peers.lock().unwrap().is_empty());
    }

    /// `swarm.mote`: null unless a lender holds a piece, though the torrent stays attached.
    #[tokio::test]
    async fn a_lender_with_nothing_or_taken_away_gives_no_bytes() {
        for (held, first) in [(&[0u32, 1][..], Some(0)), (&[][..], None)] {
            let d = testkit::dir("pull-given-by");
            let t = three();
            let (h, _b) = lender(&d.0, &t, held, true).await;
            let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
            pull.note_list(&h.id, lends(&t).as_bytes());
            let g = (*geometry(&t)).clone();
            pull.prepare(t.id.0, false, move || Some(g), vec![h.clone()])
                .await;
            settled(&pull, &t.id.0).await;
            assert_eq!(pull.given_by(&t.id.0), first, "{held:?}");
            pull.forget_host(&h.id);
            assert!(pull.lent(&t.id.0).0, "still attached: {held:?}");
            assert_eq!(pull.given_by(&t.id.0), None, "{held:?}");
        }
    }

    /// The probe of fix 3b: a list under way when its bridge is taken away is not kept.
    #[tokio::test]
    async fn a_list_that_lands_after_its_bridge_is_taken_away_is_not_kept() {
        let t = three();
        let secret = [9u8; 32];
        let (port, n) = list_server(secret, lends(&t), 500).await;
        let h = host("127.0.0.1", None, port, "p1234567", secret);
        let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
        let (p1, h1, g1) = (pull.clone(), h.clone(), (*geometry(&t)).clone());
        let first =
            tokio::spawn(
                async move { p1.prepare(t.id.0, false, move || Some(g1), vec![h1]).await },
            );
        sleep(ms(150)).await;
        assert_eq!(n.load(Ordering::Relaxed), 1, "under way");
        pull.forget_host(&h.id);
        first.await.unwrap();
        settled(&pull, &t.id.0).await;
        assert!(!pull.known.lock().unwrap().contains_key(&h.id), "not kept");
        assert!(!pull.list_fails.lock().unwrap().contains_key(&h.id));
        // paired again at once: its list is asked again, and kept
        let g = (*geometry(&t)).clone();
        pull.prepare(t.id.0, false, move || Some(g), vec![h.clone()])
            .await;
        settled(&pull, &t.id.0).await;
        assert_eq!(n.load(Ordering::Relaxed), 2, "asked again");
        assert!(pull.known.lock().unwrap().contains_key(&h.id));
        // a list that fails after its bridge is taken away leaves no backoff either
        let (port, _) = list_server([1; 32], lends(&t), 500).await;
        let bad = host("127.0.0.1", None, port, "p2345678", secret);
        let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
        let (p1, b1, g1) = (pull.clone(), bad.clone(), (*geometry(&t)).clone());
        let first =
            tokio::spawn(
                async move { p1.prepare(t.id.0, false, move || Some(g1), vec![b1]).await },
            );
        sleep(ms(150)).await;
        pull.forget_host(&bad.id);
        first.await.unwrap();
        settled(&pull, &t.id.0).await;
        assert!(!pull.list_fails.lock().unwrap().contains_key(&bad.id));
        // read before it was taken away, prepared after: its list is not even asked
        let since = pull.generation();
        let (port, n) = list_server(secret, lends(&t), 0).await;
        let h = host("127.0.0.1", None, port, "p3456789", secret);
        pull.forget_host(&h.id);
        let g = (*geometry(&t)).clone();
        pull.prepare_since(t.id.0, false, move || Some(g), vec![h], since)
            .await;
        settled(&pull, &t.id.0).await;
        assert_eq!(n.load(Ordering::Relaxed), 0);
    }

    /// The probe of fix 3c: a piece that already holds its lender sends nothing once that bridge
    /// is taken away: not after a 429's wait, not after waiting for a place, not as a 409's retry.
    #[tokio::test]
    async fn a_piece_under_way_sends_nothing_once_its_bridge_is_taken_away() {
        let t = three();
        // after a 429's wait
        let once = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let o2 = once.clone();
        let (m, f, h) = scripted(
            good(&t, move |_, i| {
                (i == 0 && !o2.swap(true, Ordering::Relaxed)).then(|| Reply::Plain(429, vec![]))
            }),
            Waits::default(),
        )
        .await;
        assert!(
            m.attach(t.id.0, geometry(&t), std::slice::from_ref(&h))
                .await
        );
        let m2 = m.clone();
        let p = tokio::spawn(async move { m2.fetch(t.id.0, 0).await });
        sleep(ms(300)).await;
        m.forget(&h.id);
        assert!(p.await.unwrap().is_err());
        assert_eq!(asks_of(&f, 0), 1, "not asked after its wait");
        // after waiting for a place
        let data = testkit::piece_of(&t, 1).to_vec();
        let (m, f, h) = scripted(
            good(&t, move |_, i| {
                (i == 1).then(|| Reply::SealedAfter(600, data.clone()))
            }),
            Waits::default(),
        )
        .await;
        assert!(
            m.attach(t.id.0, geometry(&t), std::slice::from_ref(&h))
                .await
        );
        let (ma, mb) = (m.clone(), m.clone());
        let a = tokio::spawn(async move { ma.fetch(t.id.0, 1).await });
        let b = tokio::spawn(async move { mb.fetch(t.id.0, 1).await });
        sleep(ms(150)).await;
        let m3 = m.clone();
        let c = tokio::spawn(async move { m3.fetch(t.id.0, 2).await });
        sleep(ms(150)).await;
        m.forget(&h.id);
        let _ = (a.await, b.await);
        assert!(c.await.unwrap().is_err());
        assert_eq!(asks_of(&f, 2), 0, "not asked once a place was free");
        // a 409's retry
        let first = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let f2 = first.clone();
        let (m, f, h) = scripted(
            good(&t, move |r, i| {
                (i == 3 && !f2.swap(true, Ordering::Relaxed))
                    .then(|| Reply::Delayed(400, Box::new(conflict(r.c + 1))))
            }),
            Waits::default(),
        )
        .await;
        assert!(
            m.attach(t.id.0, geometry(&t), std::slice::from_ref(&h))
                .await
        );
        let m4 = m.clone();
        let p = tokio::spawn(async move { m4.fetch(t.id.0, 3).await });
        sleep(ms(150)).await;
        m.forget(&h.id);
        assert!(p.await.unwrap().is_err());
        assert_eq!(asks_of(&f, 3), 1, "the 409 not asked again");
        // turned off during a 429's wait
        let once = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let o2 = once.clone();
        let (m, f, h) = scripted(
            good(&t, move |_, i| {
                (i == 4 && !o2.swap(true, Ordering::Relaxed)).then(|| Reply::Plain(429, vec![]))
            }),
            Waits::default(),
        )
        .await;
        assert!(
            m.attach(t.id.0, geometry(&t), std::slice::from_ref(&h))
                .await
        );
        let m5 = m.clone();
        let p = tokio::spawn(async move { m5.fetch(t.id.0, 4).await });
        sleep(ms(300)).await;
        m.set_on(false);
        assert!(p.await.unwrap().is_err());
        assert_eq!(asks_of(&f, 4), 1, "not asked after its wait");
    }

    /// A bridge taken away and paired again (the same pair) is asked as a new lender.
    #[tokio::test]
    async fn a_bridge_paired_again_after_it_was_taken_away_is_asked_again() {
        let t = three();
        let (m, _f, h) = scripted(good(&t, |_, _| None), Waits::default()).await;
        assert!(
            m.attach(t.id.0, geometry(&t), std::slice::from_ref(&h))
                .await
        );
        m.forget(&h.id);
        assert!(!m.has_any(&t.id.0));
        assert!(
            m.attach(t.id.0, geometry(&t), std::slice::from_ref(&h))
                .await
        );
        assert!(m.fetch(t.id.0, 0).await.is_ok());
    }

    /// Taken away: its list's word, when it was asked and its failed lists all go, so a bridge
    /// paired again is asked at once; any list had (by a load or by the page) ends the backoff.
    #[tokio::test]
    async fn a_bridge_taken_away_leaves_nothing_behind_and_a_list_ends_a_backoff() {
        let t = three();
        let pull = Pull::with(true, Scope::TestLoopback);
        pull.note_list("b1", lends(&t).as_bytes());
        pull.asked.lock().unwrap().insert("b1".into(), 5);
        pull.list_fails.lock().unwrap().insert("b1".into(), (2, 1));
        pull.forget_host("b1");
        assert!(!pull.known.lock().unwrap().contains_key("b1"));
        assert!(!pull.asked.lock().unwrap().contains_key("b1"));
        assert!(!pull.list_fails.lock().unwrap().contains_key("b1"));
        // the page's own fetch of the list
        pull.list_fails.lock().unwrap().insert("b2".into(), (2, 1));
        pull.note_list("b2", lends(&t).as_bytes());
        assert!(!pull.list_fails.lock().unwrap().contains_key("b2"));
    }

    /// A load's own fetch of a list ends a backoff too: the next failure waits the first wait.
    #[tokio::test]
    async fn a_list_had_by_a_load_ends_the_backoff() {
        let t = three();
        let secret = [9u8; 32];
        let (port, _n) = list_server(secret, lends(&t), 0).await;
        let h = host("127.0.0.1", None, port, "p1234567", secret);
        let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
        pull.list_fails.lock().unwrap().insert(h.id.clone(), (2, 0));
        let g = (*geometry(&t)).clone();
        pull.prepare(t.id.0, false, move || Some(g), vec![h.clone()])
            .await;
        settled(&pull, &t.id.0).await;
        assert!(pull.known.lock().unwrap().contains_key(&h.id));
        assert!(!pull.list_fails.lock().unwrap().contains_key(&h.id));
    }

    /// Re-paired while attached (another pair of the same bridge): the old pair sends nothing more
    /// and shares its places with the new, so at most `PER_PAIR` requests are open to it.
    #[tokio::test]
    async fn a_bridge_paired_anew_while_attached_has_at_most_its_places_open() {
        let t = three();
        let data: Vec<Vec<u8>> = (0..5).map(|i| testkit::piece_of(&t, i).to_vec()).collect();
        let (m, _f, h) = scripted(
            good(&t, move |_, i| {
                (i < 2).then(|| Reply::SealedAfter(800, data[i as usize].clone()))
            }),
            Waits::default(),
        )
        .await;
        assert!(
            m.attach(t.id.0, geometry(&t), std::slice::from_ref(&h))
                .await
        );
        let (ma, mb) = (m.clone(), m.clone());
        let a = tokio::spawn(async move { ma.fetch(t.id.0, 0).await });
        let b = tokio::spawn(async move { mb.fetch(t.id.0, 1).await });
        sleep(ms(150)).await;
        let anew = Host {
            pid: "p7654321".into(),
            ..h.clone()
        };
        // the new pair's first `have` waits for a place the old pair's two pieces hold
        let at = Instant::now();
        assert!(
            m.attach(t.id.0, geometry(&t), std::slice::from_ref(&anew))
                .await
        );
        assert!(at.elapsed() >= ms(400), "{:?}", at.elapsed());
        assert!(a.await.unwrap().is_ok() && b.await.unwrap().is_ok());
        assert!(m.fetch(t.id.0, 2).await.is_ok(), "the new pair asked");
        assert_eq!(m.peers.lock().unwrap().len(), 1);
    }

    /// A prepare that panics leaves no torrent marked as being prepared.
    #[tokio::test]
    async fn a_prepare_that_panics_is_not_left_under_way() {
        let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
        let h = [3u8; 20];
        let p = pull.clone();
        let r = tokio::spawn(async move {
            let _under_way = Preparing::start(&p, h).unwrap();
            assert!(Preparing::start(&p, h).is_none(), "one at a time");
            panic!("a prepare that panics");
        })
        .await;
        assert!(r.is_err());
        assert!(!pull.preparing.lock().unwrap().contains(&h));
    }

    /// Off (or a torrent let go): the seeder's open connections are closed, so `/bridge` says none.
    #[tokio::test]
    async fn turned_off_the_seeders_connections_close() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let d = testkit::dir("pull-off-conns");
        let t = three();
        let (h, _b) = lender(&d.0, &t, &[0, 1], true).await;
        for off in [true, false] {
            let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
            pull.note_list(&h.id, lends(&t).as_bytes());
            let g = (*geometry(&t)).clone();
            pull.prepare(t.id.0, false, move || Some(g), vec![h.clone()])
                .await;
            settled(&pull, &t.id.0).await;
            let at = pull.shim_addr().expect("the seeder listens");
            let mut c = tokio::net::TcpStream::connect(at).await.unwrap();
            c.write_all(&crate::relay_shim::handshake(&t.id.0, &own_peer_id().0))
                .await
                .unwrap();
            let mut buf = [0u8; 68];
            c.read_exact(&mut buf).await.unwrap();
            let open = || pull.bridge_json()["connections"].as_u64();
            let at = Instant::now();
            while open() != Some(1) {
                assert!(at.elapsed() < ms(3_000), "{:?}", open());
                sleep(ms(20)).await;
            }
            if off {
                pull.set_on(false);
            } else {
                pull.motes().detach(&t.id.0);
            }
            let mut rest = Vec::new();
            let r = timeout(ms(3_000), c.read_to_end(&mut rest)).await;
            assert!(r.is_ok(), "closed by the seeder (off: {off})");
            let at = Instant::now();
            while open() != Some(0) {
                assert!(at.elapsed() < ms(3_000), "{:?}", open());
                sleep(ms(20)).await;
            }
        }
    }

    /// `running.fromMotes` after a save: never on where it is not available.
    #[test]
    fn a_saved_setting_is_on_only_where_available() {
        for (on, available, want) in [
            (true, true, true),
            (true, false, false),
            (false, true, false),
            (false, false, false),
        ] {
            assert_eq!(usable(on, available), want, "{on} {available}");
        }
    }
}
