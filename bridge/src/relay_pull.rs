//! Mote-to-Mote streaming, the side that plays: asking the bridges that lend to this one (a
//! `nearby::Host` whose sealed list said `"relay": 1`) for whole pieces, over their two lending
//! routes (`relay_host.rs`, bridge/API.md), as the `PieceSource` of librqbit's local peer
//! (`relay_peer.rs`). Nothing here is trusted: every answer opens only with the pair's key, for
//! its own request and status, and a piece is handed on only once its SHA-1 is the one in this
//! bridge's own info dict (and librqbit checks it again). `Pull` (below) is the bridge's runtime:
//! the setting `fromMotes`, what other bridges' lists say, which torrents have a lender and on which
//! handle it was set, and why one has none (`fromMotes.why`).
//!
//! Every request goes to a stored private or CGNAT IPv4 literal that is not this machine
//! (`remotes::dest_allowed`; loopback only under the `cfg(test)` scope), beside a VPN when the usual
//! way leads nowhere (`beside.rs`), over a fresh connection
//! (the lender cuts every connection 90 s after accepting it), without proxy, redirects, cookies
//! or `Referer`, with its own time limits and a size cap on everything read. At most
//! `PER_PAIR` requests at once to one bridge (its own limit). A bridge that refuses waits; one
//! that fails is not asked for pieces until a `have` answers again, and after `MAX_FAILS`
//! pieces in a row that failed not for the rest of the run: the swarm never waits on it, since the
//! lenders are only one more peer to librqbit. Large pieces (`relay::large`) are asked of a bridge one at a
//! time, and not again in this run of one whose path was too slow for that size (`too_slow`).

use crate::health::MoteBytes;
use crate::nearby::{hex, open_own, random, Host, SEAL_EXTRA};
use crate::relay::{
    bit, have_cap, have_ok, large, list_piece, piece_ok, piece_timeout, tid, Ask, Geometry, Pid,
    Request, SLOWEST_BPS,
};
use crate::relay_host::READ_TIMEOUT;
use crate::relay_peer::{fits, Hash, Lender, PieceSource, Shared};
use crate::remotes::{attempts, dest_allowed, RelayErr, Scope};
use librqbit::{LocalPace, LocalPeer, ManagedTorrent};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::net::Ipv4Addr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;
use tokio::sync::{watch, Semaphore};
use tokio::time::{sleep, timeout, timeout_at, Instant};

/// One piece from the lenders is given at most this long from the first of their places it gets
/// (the requests, the answers, a refusal's wait): one that stalls has failed.
pub fn piece_bound(len: u64) -> Duration {
    piece_timeout(len) * 3 / 4
}

/// Requests at once to one lending bridge: its own limit per pair (`relay_host::PER_PAIR`).
pub const PER_PAIR: usize = crate::relay_host::PER_PAIR;
/// A lender reads an answer off disk within its 10 s (`relay_host::READ_TIMEOUT`): the status
/// line comes after that, or the request is given up.
pub const HEADERS_TIMEOUT: Duration = Duration::from_secs(12);
/// The opened body of a 409: `{"epoch":"<16 hex>","next":<u64>}` is far shorter.
pub const CONFLICT_MAX: usize = 128;
/// Pieces in a row that failed before a lender is no longer asked in this run; as many `have` without
/// an answer, and it is left until its list is had again.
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

/// Times a refused first `have` of a torrent is asked again by itself.
pub const HAVE_TRIES: u32 = 4;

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
    /// A piece came.
    Ok,
    /// A `have` was answered.
    Answered,
    /// A `have` was not (`Failed`, of a `have`).
    Silent,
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

/// Time ran out on a request for a piece: whether that counts as failed. It had the piece's `whole`
/// bound or, after another request for the piece, at least half of it (`Motes::piece` starts none with
/// less), and `came` of its `len` bytes were here. Up to pieces of 1.5 MiB a lender at the slowest pace
/// taken (`SLOWEST_BPS`) brings half in that time, so one merely busy before is not counted, and a crumb
/// is no excuse. Of a larger piece it brings less (37.5 % of 16 MiB) and is counted. The second in a row
/// that is excused counts too (`Standing::nearly`).
pub fn late_counts(whole: bool, came: u64, len: u64) -> bool {
    whole || came < len.div_ceil(2)
}

/// Time ran out on a request for a large piece, or librqbit gave it up: whether the path is too slow for
/// it, so that asking again would only end the same. `came` of its `len` bytes were here, the first
/// `over` ago and the last `since` ago, after `had` of a whole `bound`. At that rate all of it would not
/// have come within the bound. One that had stopped coming is a stall instead (`late_counts`), and a small
/// piece is never judged so.
pub fn too_slow(
    (came, len): (u64, u64),
    (over, since): (Duration, Duration),
    (had, bound): (Duration, Duration),
) -> bool {
    if !large(len) || came == 0 || since > bound / 10 {
        return false;
    }
    let left = over.as_secs_f64() * len.saturating_sub(came) as f64 / came as f64;
    had.as_secs_f64() + left > bound.as_secs_f64()
}

/// Work on a whole piece that no other task should wait for, when it is a large one.
fn aside<T>(len: u64, f: impl FnOnce() -> T) -> T {
    use tokio::runtime::{Handle, RuntimeFlavor};
    match large(len) && Handle::current().runtime_flavor() == RuntimeFlavor::MultiThread {
        true => tokio::task::block_in_place(f),
        false => f(),
    }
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

/// Where a lender stands with this bridge: when it may be asked again, its pieces in a row that
/// failed (a `have` it answers between them ends no such row: one that answers and then stalls is
/// left after `MAX_FAILS`), and its `have` in a row left without an answer.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Standing {
    pub until: u64,
    pub fails: u32,
    pub silent: u32,
    /// Failed since its last good answer: its pieces are not announced and none is asked of it.
    pub hidden: bool,
    /// Its last piece ran out of time and was excused (`late_counts`); until a piece comes.
    pub nearly: bool,
}

impl Standing {
    pub fn after(self, o: Outcome, now: u64) -> Standing {
        let wait = |ms: u64| self.until.max(now + ms);
        let back_off = |n: u32| now + (BACKOFF_MS << n.min(16)).min(BACKOFF_MAX_MS);
        match o {
            Outcome::Ok => Standing::default(),
            Outcome::Answered => Standing {
                fails: self.fails,
                nearly: self.nearly,
                ..Standing::default()
            },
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
                until: back_off(self.fails),
                fails: self.fails.saturating_add(1),
                hidden: true,
                ..self
            },
            Outcome::Silent => Standing {
                until: back_off(self.silent),
                silent: self.silent.saturating_add(1),
                hidden: true,
                ..self
            },
        }
    }

    /// Asked for pieces (and its pieces announced) only with no failure since its last good
    /// answer: after one, a `have` must answer first.
    pub fn shown(&self) -> bool {
        !self.hidden
    }

    /// Asked nothing more: for this run (its pieces failed), or until its list is had again.
    pub fn dropped(&self) -> bool {
        self.fails >= MAX_FAILS || self.silent >= MAX_FAILS
    }
}

/// One lender of a torrent, as `pick` sees it.
#[derive(Clone, Copy, Debug)]
pub struct Cand {
    pub has: bool,
    pub shown: bool,
    pub busy: usize,
    /// Bytes a second its last pieces came at; `None`: none came yet, taken as `SLOWEST_BPS`.
    pub rate: Option<u64>,
    /// Not inside a wait (`Standing::until`) after a 429 or 503.
    pub ready: bool,
}

/// Which lender to ask for a piece: one that has it and is shown, one not waiting out a 429 or
/// 503 first, then the fastest, then the least busy, ties to the first. A slow lender gets a piece
/// only where no faster one can bring it: a piece librqbit asked is asked of one lender at a time.
pub fn pick(c: &[Cand]) -> Option<usize> {
    c.iter()
        .enumerate()
        .filter(|(_, x)| x.has && x.shown)
        .min_by_key(|(i, x)| {
            let rate = x.rate.unwrap_or(SLOWEST_BPS);
            (!x.ready, std::cmp::Reverse(rate), x.busy, *i)
        })
        .map(|(i, _)| i)
}

/// The pace of the slowest that holds a piece none before it holds and that is not `here`; `lent`:
/// fastest first, whose pace it is when nothing is needed.
pub fn slowest_needed(lent: &[(Option<LocalPace>, Vec<u8>)], here: &[u8]) -> Option<LocalPace> {
    let (mut out, first) = lent.first()?;
    let mut seen = vec![0u8; first.len()];
    seen.iter_mut().zip(here).for_each(|(s, h)| *s = *h);
    for (pace, bits) in lent {
        let mut needed = false;
        for (s, b) in seen.iter_mut().zip(bits) {
            needed |= b & !*s != 0;
            *s |= b;
        }
        if needed && pace.is_some() {
            out = *pace;
        }
    }
    out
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

/// What came back for one GET: its status, the body of a 200 or 409 (at most its cap), and how fast.
type Got = (u16, Vec<u8>, LocalPace);

const NO_PACE: LocalPace = LocalPace {
    bytes_per_sec: 0,
    round_trip: Duration::ZERO,
};

/// A lender's pace after one more piece: half what was known, half what was just measured, so one
/// odd piece moves it little and a path that changed is followed within a few.
pub fn blend(old: Option<LocalPace>, new: LocalPace) -> LocalPace {
    old.map_or(new, |o| LocalPace {
        bytes_per_sec: o.bytes_per_sec / 2 + new.bytes_per_sec / 2,
        round_trip: (o.round_trip + new.round_trip) / 2,
    })
}

/// How fast a body came: what the path carried between its first and last byte (`carried`, with
/// what other bodies shared it with), and of a body too short to tell its bytes over all of `whole`.
pub fn rate_of(len: u64, carried: u64, over: Duration, whole: Duration) -> u64 {
    let per_sec = |n: u64, t: Duration| (n as f64 / t.as_secs_f64().max(0.001)) as u64;
    if over < Duration::from_millis(5) || carried == 0 {
        return per_sec(len, whole);
    }
    per_sec(carried, over)
}

/// What came of the 200 to one request: `begun`, set at its first byte, and its bytes.
struct Come<'a> {
    begun: &'a AtomicBool,
    bytes: AtomicU64,
    /// When the first came, and the last.
    at: Mutex<Option<(Instant, Instant)>>,
}

impl Come<'_> {
    fn new(begun: &AtomicBool) -> Come<'_> {
        Come {
            begun,
            bytes: AtomicU64::new(0),
            at: Mutex::default(),
        }
    }
}

/// One GET on a connection of its own, sent by `send`. `path`: the bytes that ever came from this lender.
async fn get(
    send: impl Future<Output = Result<reqwest::Response, RelayErr>>,
    cap: usize,
    headers: Duration,
    body: Duration,
    path: &AtomicU64,
    come: &Come<'_>,
) -> Option<Got> {
    let asked = Instant::now();
    // another address of the same lender starts again
    come.bytes.store(0, Ordering::Relaxed);
    *come.at.lock().unwrap() = None;
    let mut res = timeout(headers, send).await.ok()?.ok()?;
    let status = res.status().as_u16();
    if outcome_of(status).is_some() {
        return Some((status, Vec::new(), NO_PACE));
    }
    if res.content_length().is_some_and(|n| n > cap as u64) {
        return None;
    }
    let read = async {
        let mut out = Vec::new();
        let mut first = None;
        while let Some(ch) = res.chunk().await.ok()? {
            let before = path.fetch_add(ch.len() as u64, Ordering::Relaxed);
            // what came with the first chunk was carried before the clock starts
            first.get_or_insert_with(|| (Instant::now(), before + ch.len() as u64));
            if status == 200 {
                come.begun.store(true, Ordering::Relaxed);
                come.bytes.fetch_add(ch.len() as u64, Ordering::Relaxed);
                let now = Instant::now();
                come.at.lock().unwrap().get_or_insert((now, now)).1 = now;
                if out.is_empty() {
                    // at once what it can become, or growing would hold a large piece up to three times
                    out.reserve_exact(cap);
                }
            }
            if out.len() + ch.len() > cap {
                return None;
            }
            out.extend_from_slice(&ch);
        }
        Some((out, first))
    };
    let (out, first) = timeout(body, read).await.ok()??;
    let pace = first.map_or(NO_PACE, |(at, from)| {
        let carried = path.load(Ordering::Relaxed).saturating_sub(from);
        LocalPace {
            bytes_per_sec: rate_of(out.len() as u64, carried, at.elapsed(), asked.elapsed()),
            round_trip: at - asked,
        }
    });
    Some((status, out, pace))
}

/// A bridge that lends to this one.
pub struct Peer {
    host: Host,
    counter: Mutex<Counter>,
    standing: Mutex<Standing>,
    reached: Mutex<Option<Ipv4Addr>>,
    /// The bridge's `PER_PAIR` places: shared with the pair it replaced, if re-paired.
    places: Arc<Semaphore>,
    /// How fast its last pieces came, and all bytes that ever did (`get`).
    pace: Mutex<Option<LocalPace>>,
    path: AtomicU64,
    /// Its turn for a large piece: one at a time has the path, and leaves the other place to the small.
    turn: Arc<Semaphore>,
    /// Pieces of this length and longer are not asked of it any more in this run (`too_slow`).
    slow_from: AtomicU64,
    /// Taken away or replaced by another pair: sends nothing more.
    gone: AtomicBool,
}

impl Peer {
    fn new(host: Host, places: Arc<Semaphore>) -> Peer {
        Peer {
            host,
            counter: Mutex::default(),
            standing: Mutex::default(),
            reached: Mutex::default(),
            places,
            pace: Mutex::default(),
            path: AtomicU64::new(0),
            turn: Arc::new(Semaphore::new(1)),
            slow_from: AtomicU64::new(u64::MAX),
            gone: false.into(),
        }
    }

    fn gone(&self) -> bool {
        self.gone.load(Ordering::SeqCst)
    }

    /// Known to be too slow for pieces of a torrent of this piece length.
    fn slow_for(&self, piece_len: u64) -> bool {
        piece_len >= self.slow_from.load(Ordering::SeqCst)
    }

    fn standing(&self) -> Standing {
        *self.standing.lock().unwrap()
    }

    fn pace(&self) -> Option<LocalPace> {
        *self.pace.lock().unwrap()
    }

    fn pid(&self) -> &str {
        &self.host.pid
    }

    /// As `pick` sees it at `now`.
    fn cand(&self, has: bool, now: u64) -> Cand {
        let s = self.standing();
        Cand {
            has,
            shown: s.shown(),
            busy: PER_PAIR - self.places.available_permits(),
            rate: self.pace().map(|p| p.bytes_per_sec),
            ready: s.until <= now,
        }
    }
}

/// One lender of one torrent: its id there and what its last `have` said.
struct Lent {
    peer: Arc<Peer>,
    tid: [u8; 20],
    bits: Vec<u8>,
    asked: Option<u64>,
    /// `bits` is its own word (also that it lends nothing of it), not the start's nothing.
    answered: bool,
    /// `have` refused in a row (429, 503) before the first answer.
    refused: u32,
    /// Pieces it said it held and then answered 404 for, since one came.
    missing: u32,
    /// A `have` of it named a piece once.
    held: bool,
    /// Its last `have` was refused (404).
    barred: bool,
    /// The generation it first was at, if it `held` (a list asked for at it or later
    /// was asked for after the refusal); `None` once it says again what it holds.
    refused_at: Option<u64>,
}

/// How the lenders of a torrent stand, all together.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stand {
    /// One that answers holds a piece.
    Holds,
    /// None does, and one that should be asked does not answer.
    Away,
    /// Not asked yet, or not answered yet.
    Asking,
    /// One holds some, and its path was too slow for pieces of that size.
    TooSlow,
    /// One refuses it (404) after it said it holds pieces of it.
    Barred,
    /// One refuses it, and never said otherwise: not held there, or not lent to this bridge.
    Refused,
    /// Every one answered, and none has anything of it.
    Nothing,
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
/// (`None`) within as long as a piece of that size is given (`piece_timeout`); `large`: all a large piece
/// is given, in place of its `piece_bound`.
#[derive(Clone, Copy, Debug)]
pub struct Waits {
    pub headers: Duration,
    pub body: Option<Duration>,
    pub large: Option<Duration>,
}

impl Default for Waits {
    fn default() -> Waits {
        Waits {
            headers: HEADERS_TIMEOUT,
            body: None,
            large: None,
        }
    }
}

/// The pieces of one torrent this bridge has now (librqbit's own bitfield), `None` when not known.
type Here = Arc<dyn Fn() -> Option<Vec<u8>> + Send + Sync>;

/// The pieces other Motes lend this one, as the `PieceSource` of librqbit's local peer.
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
    /// Of the torrents that have the lenders as a local peer (`Pull::give`).
    here: Mutex<HashMap<Hash, Here>>,
    /// Bridges left for their silence in this run (`nearby::Host::id`): how often, and when last.
    absences: Mutex<HashMap<String, (u32, u64)>>,
    tx: watch::Sender<u64>,
    stats: Stats,
    /// The owner's `fromMotes` (as `Pull` sets it): off, nothing is attached or asked.
    on: AtomicBool,
    /// Bumped by every `forget` and every `Lent::refused_at`; `forgets`: the bridges taken away (`nearby::Host::id`) and the
    /// generation each was taken away at, one entry per bridge taken away in this run.
    generation: AtomicU64,
    forgets: Mutex<HashMap<String, u64>>,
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
            here: Mutex::default(),
            absences: Mutex::default(),
            tx: watch::channel(0).0,
            stats: Stats::default(),
            on: true.into(),
            generation: AtomicU64::new(0),
            forgets: Mutex::default(),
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

    /// How a torrent's lenders stand; `None`: it has none.
    pub fn stand(&self, hash: &Hash) -> Option<Stand> {
        let t = self.torrents.lock().unwrap();
        let t = t.get(hash)?;
        let of = |l: &Lent| match (l.peer.standing().shown(), l.answered) {
            (false, _) => Stand::Away,
            (true, false) => Stand::Asking,
            (true, true) if l.bits.iter().any(|&b| b != 0) => {
                match l.peer.slow_for(t.g.piece_len()) {
                    true => Stand::TooSlow,
                    false => Stand::Holds,
                }
            }
            (true, true) if l.refused_at.is_some() => Stand::Barred,
            (true, true) if l.barred => Stand::Refused,
            (true, true) => Stand::Nothing,
        };
        let all: Vec<Stand> = t.lent.iter().map(of).collect();
        [
            Stand::Holds,
            Stand::Away,
            Stand::Asking,
            Stand::TooSlow,
            Stand::Barred,
            Stand::Refused,
            Stand::Nothing,
        ]
        .into_iter()
        .find(|s| all.contains(s))
    }

    /// The bridges that refuse a torrent they had pieces of (`hash`, or any), and the generation each did at.
    fn refusers(&self, hash: Option<&Hash>) -> Vec<(Host, u64)> {
        let t = self.torrents.lock().unwrap();
        t.iter()
            .filter(|(h, _)| hash.is_none_or(|x| x == *h))
            .flat_map(|(_, t)| &t.lent)
            .filter_map(|l| Some((l.peer.host.clone(), l.refused_at?)))
            .collect()
    }

    /// The pieces of a torrent attached (from memory, at once).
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

    /// A bridge's list was had: if its `have` had gone unanswered it is asked again now, also once it
    /// was left for that. One whose pieces failed stays left.
    pub fn back(&self, host: &str) {
        let peers = self.peers.lock().unwrap();
        for p in peers.values().filter(|p| p.host.id == host) {
            let mut s = p.standing.lock().unwrap();
            if s.silent == 0 || s.fails >= MAX_FAILS {
                continue;
            }
            (s.silent, s.until) = (0, 0);
            if let Some(me) = self.me.upgrade() {
                tokio::spawn(me.refresh_peer(p.pid().to_string()));
            }
        }
    }

    /// A bridge left because its `have` went unanswered, which only its list brings back: how often
    /// that was so lately; 0: it is not left for that.
    pub fn silenced(&self, host: &str) -> u32 {
        let left = {
            let peers = self.peers.lock().unwrap();
            peers.values().any(|p| {
                let s = p.standing();
                p.host.id == host && s.silent >= MAX_FAILS && s.fails < MAX_FAILS
            })
        };
        let n = self.absences.lock().unwrap().get(host).map_or(1, |a| a.0);
        if left {
            n
        } else {
            0
        }
    }

    /// Left for its silence once more. Only time makes it a first absence again, so no answer between
    /// two buys a lender its list being asked for once a minute for ever.
    fn left_for_silence_at(&self, host: &str, now: u64) {
        let mut all = self.absences.lock().unwrap();
        let a = all.entry(host.to_string()).or_insert((0, now));
        let n = if now >= a.1 + ABSENCE_MS { 0 } else { a.0 };
        *a = (n.saturating_add(1), now);
    }

    /// The torrents attached that were asked of nobody for `for_ms`.
    pub fn idle(&self, for_ms: u64) -> Vec<Hash> {
        let all: Vec<Hash> = self.torrents.lock().unwrap().keys().copied().collect();
        all.into_iter()
            .filter(|h| self.asked_ago(h).is_none_or(|a| a >= for_ms))
            .collect()
    }

    /// Now, as `forget` and a refusal count: what a caller read its bridges, or asks for a list,
    /// under.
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
        self.absences.lock().unwrap().remove(host);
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
                            answered: false,
                            refused: 0,
                            missing: 0,
                            held: false,
                            barred: false,
                            refused_at: None,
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

    /// Where `pace` reads which pieces of a torrent are here already; `None`: no more.
    fn set_here(&self, hash: Hash, here: Option<Here>) {
        let mut all = self.here.lock().unwrap();
        match here {
            Some(h) => all.insert(hash, h),
            None => all.remove(&hash),
        };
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
                let stood = peer.standing().silent;
                let got = me.have_of(&peer, id, &g).await;
                let o = match &got {
                    // a refusal is an answer too: a lender hidden for a failed piece is not away
                    Ok(_) | Err(Outcome::Missing) => Outcome::Answered,
                    Err(Outcome::Failed) => Outcome::Silent,
                    Err(o) => *o,
                };
                // several torrents asked into one silence are one
                if o != Outcome::Silent || peer.standing().silent == stood {
                    me.noted(&peer, o);
                }
                if matches!(got, Err(Outcome::Missing)) {
                    logln!("Motes: a bridge refused a torrent its list lends");
                }
                if matches!(got, Err(Outcome::Slow | Outcome::Full)) {
                    me.ask_again(hash, &peer);
                }
                let barred = matches!(got, Err(Outcome::Missing));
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
                        // not from `bits` and `missing`: a 404 empties the one, and a piece asked for
                        // before it, in after it, the other
                        l.held |= b.iter().any(|&x| x != 0);
                        l.refused_at = match l.refused_at {
                            _ if !barred => None,
                            None if l.held => {
                                Some(me.generation.fetch_add(1, Ordering::SeqCst) + 1)
                            }
                            at => at,
                        };
                        l.bits = b;
                        (l.answered, l.barred) = (true, barred);
                    }
                }
                me.bump();
            });
        }
        while jobs.join_next().await.is_some() {}
    }

    /// A bridge too busy to say what it holds is asked again soon, or a film under way would do
    /// without it until its next load: `HAVE_TRIES` times, each wait twice the last. One that said it
    /// once keeps its word until then.
    fn ask_again(&self, hash: Hash, peer: &Arc<Peer>) {
        let n = {
            let mut t = self.torrents.lock().unwrap();
            let Some(l) = t
                .get_mut(&hash)
                .and_then(|t| t.lent.iter_mut().find(|l| Arc::ptr_eq(&l.peer, peer)))
            else {
                return;
            };
            if l.answered || l.refused >= HAVE_TRIES {
                return;
            }
            l.refused += 1;
            l.refused
        };
        let (me, pid) = (self.me.clone(), peer.pid().to_string());
        tokio::spawn(async move {
            sleep(Duration::from_millis(HAVE_EVERY_MS << n)).await;
            if let Some(me) = me.upgrade() {
                me.refresh_one(hash, pid).await;
            }
        });
    }

    /// A lender answered 404 for a piece it said it holds: nothing more is asked of it here until it
    /// said again what it holds, so one that no longer lends the torrent costs one piece, not one for
    /// each it held. Asked at once, later each time that happens with no piece between.
    fn gone_stale(&self, hash: Hash, peer: &Arc<Peer>) {
        let wait = {
            let mut t = self.torrents.lock().unwrap();
            let Some(l) = t
                .get_mut(&hash)
                .and_then(|t| t.lent.iter_mut().find(|l| Arc::ptr_eq(&l.peer, peer)))
                // another piece's 404 said it already
                .filter(|l| l.bits.iter().any(|&b| b != 0))
            else {
                return;
            };
            l.bits.fill(0);
            (l.answered, l.refused) = (false, 0);
            let due = l.asked.unwrap_or(0) + (HAVE_EVERY_MS << l.missing.min(6));
            l.missing = l.missing.saturating_add(1);
            due.saturating_sub(self.now())
        };
        self.bump();
        let (me, pid) = (self.me.clone(), peer.pid().to_string());
        tokio::spawn(async move {
            sleep(Duration::from_millis(wait)).await;
            if let Some(me) = me.upgrade() {
                me.refresh_one(hash, pid).await;
            }
        });
    }

    /// `refresh` of one lender (boxed: it may ask again by itself).
    fn refresh_one(
        self: Arc<Self>,
        hash: Hash,
        pid: String,
    ) -> std::pin::Pin<Box<dyn Future<Output = ()> + Send>> {
        Box::pin(async move { self.refresh(hash, &[pid], true).await })
    }

    /// The pieces one lender holds now.
    async fn have_of(
        &self,
        peer: &Arc<Peer>,
        id: [u8; 20],
        g: &Geometry,
    ) -> Result<Vec<u8>, Outcome> {
        let _place = peer.places.clone().acquire_owned().await;
        let begun = AtomicBool::new(false);
        let come = Come::new(&begun);
        let (plain, epoch, _) = self.ask(peer, id, Ask::Have, g, &come).await?;
        let have = have_ok(&plain, g).ok_or(Outcome::Failed)?;
        // the epoch it was asked under: an answer of another run is none of this one's
        if have.epoch != epoch {
            return Err(Outcome::Failed);
        }
        Ok(have.bits)
    }

    /// One request, its answer opened: a 409 teaches the epoch and counter and the request is made
    /// once more. -> the opened body, the epoch it was asked under, and how fast it came.
    async fn ask(
        &self,
        peer: &Arc<Peer>,
        id: [u8; 20],
        ask: Ask,
        g: &Geometry,
        come: &Come<'_>,
    ) -> Result<(Vec<u8>, [u8; 8], LocalPace), Outcome> {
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
            let (status, sealed, pace) = self.send(peer, &path, cap, body, come).await?;
            if let Some(o) = outcome_of(status) {
                return Err(o);
            }
            let open = || open_own(&peer.host.secret, &r.aad(status), sealed);
            let plain =
                aside(cap.saturating_sub(SEAL_EXTRA) as u64, open).ok_or(Outcome::Failed)?;
            if status == 200 {
                return Ok((plain, epoch, pace));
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
        come: &Come<'_>,
    ) -> Result<Got, Outcome> {
        let reached = *peer.reached.lock().unwrap();
        for ip in addrs_of(self.scope, &peer.host, self.tailscale, reached) {
            let url = format!("http://{ip}:{}{path}", peer.host.port);
            let still = || !peer.gone() && self.on();
            let send = crate::beside::send(
                self.scope,
                &peer.host,
                ip,
                |c| c.get(&url).header(reqwest::header::CONNECTION, "close"),
                still,
            );
            let got = get(send, cap, self.waits.headers, body, &peer.path, come).await;
            if let Some(got) = got {
                *peer.reached.lock().unwrap() = Some(ip);
                return Ok(got);
            }
        }
        Err(Outcome::Failed)
    }

    /// Every torrent one lender lends, asked again, up to the first it does not answer: one absence is
    /// one silence, however many torrents it lends, and the next try is after its wait (boxed: a
    /// `have` asked here can learn of a new epoch, which asks again).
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
            let silent = || {
                let p = self.peers.lock().unwrap();
                p.get(&pid).map(|p| p.standing().silent)
            };
            let before = silent();
            for h in hashes {
                self.refresh(h, std::slice::from_ref(&pid), true).await;
                let now = silent();
                if now.is_none() || now > before {
                    return;
                }
            }
        })
    }

    /// An answer's mark on its lender: a failure hides its pieces until a `have` answers again,
    /// asked once its wait is over (never once it is dropped).
    fn noted(&self, peer: &Arc<Peer>, o: Outcome) {
        let (before, after) = {
            let mut s = peer.standing.lock().unwrap();
            let before = *s;
            *s = s.after(o, self.now());
            (before, *s)
        };
        if before.shown() != after.shown() {
            self.bump();
        }
        if before.silent < MAX_FAILS && after.silent >= MAX_FAILS {
            self.left_for_silence_at(&peer.host.id, self.now());
        }
        if matches!(o, Outcome::Failed | Outcome::Silent) {
            self.stats.failed.fetch_add(1, Ordering::Relaxed);
            let what = if o == Outcome::Failed {
                "failed to give a piece"
            } else {
                "did not answer"
            };
            let n = if o == Outcome::Failed {
                after.fails
            } else {
                after.silent
            };
            let wait = after.until.saturating_sub(self.now());
            if after.dropped() {
                logln!("Motes: a lender {what}, {n} times in a row: left alone");
            } else {
                logln!(
                    "Motes: a lender {what} ({n} in a row), asked again in {} s",
                    wait / 1000
                );
                let (me, pid) = (self.me.clone(), peer.pid().to_string());
                tokio::spawn(async move {
                    sleep(Duration::from_millis(wait)).await;
                    if let Some(me) = me.upgrade() {
                        me.refresh_peer(pid).await;
                    }
                });
            }
        }
    }

    /// What one piece is given in all.
    fn bound_of(&self, len: u64) -> Duration {
        let set = self.waits.large.filter(|_| large(len));
        set.unwrap_or_else(|| piece_bound(len))
    }

    /// A lender was too slow for a piece of a torrent of this piece length: it gives none of that size in
    /// this run, and librqbit hears at once that they are not there.
    fn mark_slow(&self, peer: &Peer, piece_len: u64) {
        if peer.slow_from.fetch_min(piece_len, Ordering::SeqCst) > piece_len {
            logln!(
                "Motes: the way to a bridge is too slow for pieces of {} MiB: not asked for such again",
                piece_len >> 20
            );
            self.bump();
        }
    }

    /// Piece `index` from a lender that holds it, checked against the info dict before it is
    /// given: one that fails, or that was sent the request and said nothing more within
    /// `piece_bound`, counts against its lender (and librqbit's connection closes, so it gets the
    /// piece elsewhere at once). The bound starts with the first place a lender gives: before it the
    /// piece only waits its turn behind others that are bounded. A lender that refuses for now (429,
    /// 503) is asked again after its wait when no other holds it, while half the bound is left; what
    /// running out of time then means: `late_counts`. A large piece that is still coming when its time
    /// runs out is no failure, but its lender is not asked for such again (`too_slow`).
    async fn piece(&self, hash: Hash, index: u32, begun: &AtomicBool) -> Result<Vec<u8>, String> {
        let len = {
            let t = self.torrents.lock().unwrap();
            let t = t.get(&hash).ok_or("not attached")?;
            t.g.len_of(index).unwrap_or(0)
        };
        let bound = self.bound_of(len);
        let mut deadline: Option<Instant> = None;
        // the room every request is started with (`late_counts`)
        let room = bound / 2;
        let mut tried: Vec<Arc<Peer>> = Vec::new();
        let mut refused: Vec<Arc<Peer>> = Vec::new();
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
                    .map(|l| {
                        let has = bit(&l.bits, index) && !l.peer.slow_for(t.g.piece_len());
                        l.peer.cand(has, now)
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
            if deadline.is_some_and(|d| Instant::now() + wait + room > d) {
                return Err("no Mote could give it in time".into());
            }
            sleep(wait).await;
            let place = async {
                let turn = match large(len) {
                    true => peer.turn.clone().acquire_owned().await.ok(),
                    false => None,
                };
                (turn, peer.places.clone().acquire_owned().await)
            };
            let _place = match deadline {
                None => place.await,
                Some(d) => match timeout_at(d - room, place).await {
                    Ok(p) => p,
                    Err(_) => return Err("no Mote could give it in time".into()),
                },
            };
            // hidden while this waited its turn: that failure is counted, this would be the same one
            let stood = peer.standing();
            if !stood.shown() || peer.slow_for(g.piece_len()) {
                continue;
            }
            let whole = deadline.is_none();
            let until = *deadline.get_or_insert_with(|| Instant::now() + bound);
            let come = Come::new(begun);
            let asked = Instant::now();
            let (got, slow) = {
                let mut watch = Watch {
                    motes: self,
                    peer: &peer,
                    come: &come,
                    asked,
                    len,
                    piece_len: g.piece_len(),
                    bound,
                    given_up: true,
                };
                let ask = self.ask(&peer, id, Ask::Piece(index), &g, &come);
                let got = timeout_at(until, ask).await;
                watch.given_up = false;
                let slow = got.is_err() && watch.slow();
                (got, slow)
            };
            // the one check a piece from another Mote passes before librqbit's peer sees it: here,
            // where a wrong one is known to be this lender's
            let got = match got {
                Err(_) if slow => {
                    self.mark_slow(&peer, g.piece_len());
                    return Err("a Mote is too slow for its size".into());
                }
                Err(_) if late_counts(whole, come.bytes.load(Ordering::Relaxed), len) => {
                    Err(Outcome::Failed)
                }
                Err(_) => {
                    // the second in a row: excused before this was asked, and no piece came since. One
                    // excused only meanwhile is the same stall
                    let mut now = peer.standing.lock().unwrap();
                    if !(stood.nearly && now.nearly) {
                        now.nearly = true;
                        return Err("no Mote could give it in time".into());
                    }
                    Err(Outcome::Failed)
                }
                Ok(Ok((b, _, pace))) if aside(len, || piece_ok(&b, index, &g)) => {
                    let mut p = peer.pace.lock().unwrap();
                    *p = Some(blend(*p, pace));
                    Ok(b)
                }
                Ok(Ok(_)) => Err(Outcome::Failed),
                Ok(Err(o)) => Err(o),
            };
            // no place says so at once: this one could not read a piece that size in its time
            if got == Err(Outcome::Full) && large(len) && asked.elapsed() >= READ_TIMEOUT {
                self.mark_slow(&peer, g.piece_len());
            }
            // two pieces at once lost to one stall are one failure
            if got != Err(Outcome::Failed) || peer.standing().fails == stood.fails {
                self.noted(&peer, got.as_ref().map_or_else(|o| *o, |_| Outcome::Ok));
            }
            match got {
                Ok(b) => {
                    let n = b.len() as u64;
                    self.stats.pieces.fetch_add(1, Ordering::Relaxed);
                    self.stats.bytes.fetch_add(n, Ordering::Relaxed);
                    if let Some(t) = self.torrents.lock().unwrap().get_mut(&hash) {
                        (t.pieces, t.bytes) = (t.pieces + 1, t.bytes + n);
                        if let Some(l) = t.lent.iter_mut().find(|l| Arc::ptr_eq(&l.peer, &peer)) {
                            l.missing = 0;
                        }
                    }
                    return Ok(b);
                }
                Err(Outcome::Failed) => return Err("a Mote failed".into()),
                // its word no longer stands (the piece let go, or the pair no longer let play)
                Err(Outcome::Missing) => self.gone_stale(hash, &peer),
                // refused for now: another lender, if one holds it, else this one after its wait
                Err(_) => refused.push(peer),
            }
        }
    }
}

/// A large piece being asked of one lender. librqbit may give it up before its time is over, for another
/// peer was faster: dropped then, with half of its time gone, it is judged by what came so far. Else a
/// path too slow for it would be found so never, and asked again and again.
struct Watch<'a> {
    motes: &'a Motes,
    peer: &'a Peer,
    come: &'a Come<'a>,
    asked: Instant,
    len: u64,
    piece_len: u64,
    bound: Duration,
    given_up: bool,
}

impl Watch<'_> {
    fn slow(&self) -> bool {
        let came = self.come.bytes.load(Ordering::Relaxed);
        let at = *self.come.at.lock().unwrap();
        at.is_some_and(|(first, last)| {
            let times = (first.elapsed(), last.elapsed());
            too_slow((came, self.len), times, (self.asked.elapsed(), self.bound))
        })
    }
}

impl Drop for Watch<'_> {
    fn drop(&mut self) {
        if self.given_up && self.asked.elapsed() >= self.bound / 2 && self.slow() {
            self.motes.mark_slow(self.peer, self.piece_len);
        }
    }
}

impl PieceSource for Motes {
    /// What the lenders shown hold, together.
    fn have(&self, hash: &Hash) -> Option<Vec<u8>> {
        let t = self.torrents.lock().unwrap();
        let t = t.get(hash)?;
        let mut out = vec![0u8; t.g.bitfield_bytes()];
        let gives = |l: &&Lent| l.peer.standing().shown() && !l.peer.slow_for(t.g.piece_len());
        for l in t.lent.iter().filter(gives) {
            for (o, b) in out.iter_mut().zip(&l.bits) {
                *o |= b;
            }
        }
        Some(out)
    }

    fn changed(&self) -> watch::Receiver<u64> {
        self.tx.subscribe()
    }

    /// That of the slowest lender needed: one that holds a piece still missing here that no faster one
    /// does (librqbit asks without saying for which piece, and a piece later than declared rests all of
    /// them). One that gave no piece yet names none; `None` before any did.
    fn pace(&self, hash: &Hash) -> Option<LocalPace> {
        let mut lent: Vec<(Option<LocalPace>, Vec<u8>)> = {
            let t = self.torrents.lock().unwrap();
            let t = t.get(hash)?;
            let shown = t.lent.iter().filter(|l| {
                let some = l.bits.iter().any(|&b| b != 0);
                some && l.peer.standing().shown() && !l.peer.slow_for(t.g.piece_len())
            });
            shown.map(|l| (l.peer.pace(), l.bits.clone())).collect()
        };
        // as `pick` ranks them
        lent.sort_by_key(|(p, _)| {
            std::cmp::Reverse(p.as_ref().map_or(SLOWEST_BPS, |p| p.bytes_per_sec))
        });
        if let [(p, _)] = lent[..] {
            return p;
        }
        // librqbit asks under no lock of its own (`LocalPeer::pace`), so it may be asked back, with
        // none of these held
        let here = self.here.lock().unwrap().get(hash).cloned();
        let here = here.and_then(|h| h()).unwrap_or_default();
        slowest_needed(&lent, &here)
    }

    fn fetch(
        &self,
        hash: Hash,
        index: u32,
        begun: Arc<AtomicBool>,
    ) -> impl Future<Output = Result<Vec<u8>, String>> + Send {
        let me = self.me.upgrade();
        async move {
            match me {
                Some(me) => me.piece(hash, index, &begun).await,
                None => Err("gone".into()),
            }
        }
    }
}

// ---- this bridge's side: what it knows of the lenders, the torrents attached ----

/// A paired bridge's list is asked again for lending at most this often (one the page asked for
/// counts too), and not at all while the last is younger than `LIST_FRESH_MS`.
pub const LIST_EVERY_MS: u64 = 60_000;
pub const LIST_FRESH_MS: u64 = 15 * 60_000;
/// What a torrent attached is asked again at most this often, when a load prepares it.
pub const HAVE_AGAIN_MS: u64 = 20_000;
/// A torrent attached and not loaded is let go after this long without a `have` for it.
pub const IDLE_MS: u64 = 60_000;
/// A list that could not be had (no answer, a bad one) is not asked again of that bridge for 1,
/// then 5, then 15 minutes.
pub const LIST_BACKOFF_MS: [u64; 3] = [60_000, 5 * 60_000, 15 * 60_000];

/// Lists of a bridge left for its silence that could not be had before `LIST_BACKOFF_MS` counts for
/// it too.
pub const LIST_QUICK: u32 = 5;
/// An absence this long after the last one is a first one again.
pub const ABSENCE_MS: u64 = 60 * 60_000;

/// Whether a bridge's list is asked for before a load: not asked within `LIST_EVERY_MS` (`asked`:
/// also one still under way), none had for `LIST_FRESH_MS` (`known`: when the last arrived) and past
/// the wait after lists that could not be had (`failed`: how many in a row, and until when). Only its
/// list brings back a lender left for its silence (`silenced`, how often lately; 0: not left): however
/// new the last is, it is asked for again after a minute the first time, 5 the second, then 15, and
/// the first `LIST_QUICK` that fail are not waited out. So a short absence ends soon, and a lender
/// that keeps going silent has no list fetched (up to 16 MiB) every minute.
pub fn list_due(
    known: Option<u64>,
    asked: Option<u64>,
    failed: Option<(u32, u64)>,
    silenced: u32,
    now: u64,
) -> bool {
    now >= list_at(known, asked, failed, silenced)
}

/// When `list_due` holds next.
fn list_at(
    known: Option<u64>,
    asked: Option<u64>,
    failed: Option<(u32, u64)>,
    silenced: u32,
) -> u64 {
    let since_asked = |ms: u64| asked.map_or(0, |t| t + ms);
    if silenced > 0 {
        let waited = failed.filter(|(n, _)| *n >= LIST_QUICK);
        return since_asked(list_backoff(silenced)).max(waited.map_or(0, |f| f.1));
    }
    since_asked(LIST_EVERY_MS)
        .max(failed.map_or(0, |f| f.1))
        .max(known.map_or(0, |k| k + LIST_FRESH_MS))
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

/// What a paired bridge's sealed list says of lending: `"relay": 1` (exactly), the largest piece it lends
/// (`list_piece`), and the info-hashes it lists (`None` for a `same` answer, which lists none: the last
/// list's stay).
pub fn list_relay(plain: &[u8]) -> Option<(bool, u64, Option<HashSet<Hash>>)> {
    let v: serde_json::Value = serde_json::from_slice(plain).ok()?;
    let o = v.as_object()?;
    let lends = o.get("relay").and_then(serde_json::Value::as_u64) == Some(1);
    let piece = list_piece(o.get("relayPiece"));
    if o.get("same").and_then(serde_json::Value::as_bool) == Some(true) {
        return Some((lends, piece, None));
    }
    let hashes = o
        .get("torrents")?
        .as_array()?
        .iter()
        .filter_map(|t| crate::nearby::unhex::<20>(t.get("infoHash")?.as_str()?))
        .collect();
    Some((lends, piece, Some(hashes)))
}

/// What another bridge's last list said: a paired one's, or a link's (which never lends).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Known {
    pub lends: bool,
    /// The largest piece it lends.
    pub piece: u64,
    /// From before 0.10: its list says no install id.
    pub old: bool,
    pub hashes: HashSet<Hash>,
    pub at: u64,
}

/// One paired bridge's list, asked for now; `None`: not had.
async fn list_of(scope: Scope, h: Host) -> (String, Option<Vec<u8>>) {
    let t = crate::remotes::LIST_TIMEOUT;
    let got = crate::remotes::fetch_sealed(scope, &h, None, None, t).await;
    (h.id, got.ok().map(|(b, _)| b))
}

/// Why a torrent another Mote's list names is not played from it: the word `/state` says and the
/// page words (`fromMotes.why`). `None`: it is, no list names it, or its lenders are still asked.
/// What the other side must change first is said first, since nothing done here helps before.
/// `list_failed`: one of their lists could not be had; `list_since`: that of one that refuses it was
/// read after the refusal. `too_big`: none of them lends pieces of its size.
pub fn why<'a>(
    names_it: impl Iterator<Item = &'a Known>,
    private: impl FnOnce() -> bool,
    on: bool,
    too_big: bool,
    stand: Option<Stand>,
    list_failed: bool,
    list_since: bool,
) -> Option<&'static str> {
    let all: Vec<&Known> = names_it.collect();
    if all.is_empty() {
        return None;
    }
    if private() {
        return Some("private");
    }
    if !all.iter().any(|k| k.lends) {
        let old = all.iter().all(|k| k.old);
        return Some(if old { "old-bridge" } else { "not-allowed" });
    }
    if !on {
        return Some("off-here");
    }
    // never asked, so no word about an answer can fit
    if too_big {
        return Some("too-big");
    }
    match stand {
        Some(Stand::Holds) => None,
        Some(Stand::Away) => Some("unreachable"),
        None | Some(Stand::Asking) => list_failed.then_some("unreachable"),
        Some(Stand::TooSlow) => Some("too-big"),
        // a 404 does not say whether the leave to play was taken back or only this torrent's data went:
        // its list, read again since (`Pull::relist`), does. One it refuses as well: this bridge is out
        Some(Stand::Barred | Stand::Refused) if list_failed => Some("not-allowed"),
        // not read again yet
        Some(Stand::Barred) if !list_since => None,
        Some(Stand::Barred) => Some("not-held"),
        Some(Stand::Refused | Stand::Nothing) => Some("not-held"),
    }
}

/// Whether some bridge's list could not be had and none of it is known from before: then nobody can
/// say whether that bridge has a torrent (`fromMotes.why` `no-list`).
pub fn no_list(known: &HashMap<String, Known>, fails: &HashMap<String, (u32, u64)>) -> bool {
    fails.keys().any(|id| !known.contains_key(id))
}

/// The log's line for a list that could not be had: numbers and words only.
fn no_list_line(fails: u32, wait_ms: u64) -> String {
    format!(
        "Motes: a paired bridge's list could not be had ({fails} in a row), a play asks again after {} s",
        wait_ms / 1000
    )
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

/// Those of `lenders` that lend pieces of this length: any does up to `relay::SMALL_PIECE`.
pub fn lend_size(known: &HashMap<String, Known>, len: u64, mut lenders: Vec<Host>) -> Vec<Host> {
    lenders.retain(|h| !large(len) || known.get(&h.id).is_some_and(|k| k.piece >= len));
    lenders
}

/// Whether a torrent is asked of other Motes at all: the owner's `fromMotes` on, never a private
/// torrent, and some paired bridge lends it.
pub fn attach_wanted(on: bool, private: bool, lenders: usize) -> bool {
    crate::relay::wanted(private, u32::from(lenders > 0), lenders > 0, on)
}

/// What becomes of a handle's local peer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    /// Set, or set again: librqbit then connects at once instead of after its own wait.
    Set,
    Clear,
    Leave,
}

/// `given`: `peer_given`; `set_here`: this handle has it; `open`: librqbit holds its connection.
pub fn step(given: bool, set_here: bool, open: bool) -> Step {
    match (given, set_here) {
        (true, true) if open => Step::Leave,
        (true, _) => Step::Set,
        (false, true) => Step::Clear,
        (false, false) => Step::Leave,
    }
}

/// Whether a torrent has the lenders as a local peer: as `attach_wanted`, and only while one of them
/// that answers holds a piece of it.
pub fn peer_given(on: bool, private: bool, holds: bool) -> bool {
    on && !private && holds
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

/// The lenders of one torrent, and the handle they were set on.
struct Given {
    peer: Arc<Lender<Motes>>,
    on: Weak<ManagedTorrent>,
}

/// Streaming from other Motes in this run: the setting, the lists' word, the torrents that have a
/// lender.
pub struct Pull {
    motes: Arc<Motes>,
    shared: Shared,
    given: Mutex<HashMap<Hash, Given>>,
    /// Torrents that ever had a lender in this run: librqbit still counts its bytes.
    had: Mutex<HashSet<Hash>>,
    /// What was used of the lenders' bytes since each torrent last started (`used_of`), and all bytes
    /// it had taken then.
    used: Mutex<HashMap<Hash, (MoteBytes, u64)>>,
    known: Mutex<HashMap<String, Known>>,
    asked: Mutex<HashMap<String, u64>>,
    /// Lists that could not be had: in a row, and not asked again before.
    list_fails: Mutex<HashMap<String, (u32, u64)>>,
    /// Torrents asked for while a bridge had given no list in this run (`no_list`): only for these is
    /// it said, never for a whole library.
    unlisted: Mutex<HashSet<Hash>>,
    /// Torrents of large pieces that were asked for, and their piece length (`u64::MAX`: one that nobody
    /// lends, `fits`): a bridge that does not lend that size is not asked for one, and this is why
    /// (`fromMotes.why` `too-big`).
    sizes: Mutex<HashMap<Hash, u64>>,
    /// Torrents a prepare is under way for: a second request uses what is known, at once.
    preparing: Mutex<HashSet<Hash>>,
    /// The generation the newest list had, or not had, was asked for at.
    tried: Mutex<HashMap<String, u64>>,
    /// Bridges whose list is to be read again (`relist`).
    relisting: Mutex<HashSet<String>>,
}

impl Pull {
    pub fn new(on: bool) -> Pull {
        Pull::with(on, Scope::Lan)
    }

    pub fn with(on: bool, scope: Scope) -> Pull {
        Pull::with_limits(on, scope, Waits::default())
    }

    fn with_limits(on: bool, scope: Scope, waits: Waits) -> Pull {
        let motes = Motes::new(scope, None, waits);
        motes.set_on(on);
        Pull {
            motes,
            shared: Shared::default(),
            given: Mutex::default(),
            had: Mutex::default(),
            used: Mutex::default(),
            known: Mutex::default(),
            asked: Mutex::default(),
            list_fails: Mutex::default(),
            unlisted: Mutex::default(),
            sizes: Mutex::default(),
            preparing: Mutex::default(),
            tried: Mutex::default(),
            relisting: Mutex::default(),
        }
    }

    pub fn on(&self) -> bool {
        self.motes.on()
    }

    /// The setting, applied at once: turned off, every torrent lets go of the lenders (librqbit's
    /// connections to them close), a prepare under way attaches nothing and no request is sent.
    pub fn set_on(&self, on: bool) {
        self.motes.set_on(on);
    }

    /// What a caller reads its bridges under, before it reads them (`prepare_since`,
    /// `note_list_since`).
    pub fn generation(&self) -> u64 {
        self.motes.generation()
    }

    fn now(&self) -> u64 {
        self.motes.now()
    }

    /// A paired bridge's list as it arrived: what it lends (the bridge says since when,
    /// `note_list_since`).
    #[cfg(test)]
    pub fn note_list(&self, host: &str, plain: &[u8]) {
        self.note_list_since(host, plain, self.generation());
    }

    /// A list asked for at `since` (for the page or for a load): kept only while its bridge was
    /// not taken away since, and none asked for later is in; any list had ends that bridge's backoff
    /// (`list_backoff`).
    pub fn note_list_since(&self, host: &str, plain: &[u8], since: u64) {
        let Some((lends, piece, hashes)) = list_relay(plain) else {
            return;
        };
        let now = self.now();
        let mut k = self.known.lock().unwrap();
        if self.motes.forgotten_since(host, since) || self.tried_since(host, since + 1) {
            return;
        }
        self.tried.lock().unwrap().insert(host.to_string(), since);
        let e = k.entry(host.to_string()).or_default();
        (e.lends, e.piece) = (lends, piece);
        e.old = crate::remotes::said_bid(plain).is_none();
        if let Some(h) = hashes {
            e.hashes = h;
        }
        e.at = now;
        self.list_fails.lock().unwrap().remove(host);
        drop(k);
        self.motes.back(host);
    }

    /// The list of a bridge known by a link, kept only for `why`: whatever it says, a link never
    /// lends, and nothing is asked of it (`lenders_of` goes by the paired bridges).
    pub fn note_link(&self, id: &str, plain: &[u8], since: u64) {
        self.note_list_since(id, plain, since);
        if let Some(k) = self.known.lock().unwrap().get_mut(id) {
            k.lends = false;
        }
    }

    /// A bridge that allowed this one taken away (`nearby::Host::id`): what its list said goes,
    /// and no torrent asks it for anything again, from now on (`Motes::forget` first, so a list
    /// or a prepare under way that read it before keeps nothing of it).
    pub fn forget_host(&self, host: &str) {
        self.motes.forget(host);
        self.known.lock().unwrap().remove(host);
        self.asked.lock().unwrap().remove(host);
        self.list_fails.lock().unwrap().remove(host);
        self.tried.lock().unwrap().remove(host);
    }

    /// Before a load a request waits for: the paired bridges' lists when not known lately (a list
    /// that could not be had waits `list_backoff`), then what those that lend this torrent hold
    /// of it (`g`: its pieces, by its own info dict). All of it in the background: a play starts at
    /// once, and the lenders join the running torrent once known (`give`). Of a torrent already
    /// attached to the same lenders what they hold is asked again when older than `HAVE_AGAIN_MS`.
    /// One at a time per torrent. (A test waits for it.)
    #[cfg(test)]
    pub async fn prepare(
        self: &Arc<Self>,
        hash: Hash,
        private: bool,
        g: impl FnOnce() -> Option<Geometry> + Send + 'static,
        hosts: Vec<Host>,
    ) {
        let since = self.generation();
        if let Some(work) = self.prepare_since(hash, private, g, hosts, since) {
            work.await.unwrap();
        }
    }

    /// `prepare` of bridges read at `since` (`generation`, taken before they were read): one
    /// taken away after is neither asked for its list nor attached.
    pub fn prepare_since(
        self: &Arc<Self>,
        hash: Hash,
        private: bool,
        g: impl FnOnce() -> Option<Geometry> + Send + 'static,
        hosts: Vec<Host>,
        since: u64,
    ) -> Option<tokio::task::JoinHandle<()>> {
        if !self.on() || private || hosts.is_empty() {
            self.motes.detach(&hash);
            return None;
        }
        if self.preparing.lock().unwrap().contains(&hash) {
            return None;
        }
        let me = self.clone();
        Some(tokio::spawn(async move {
            let Some(_under_way) = Preparing::start(&me, hash) else {
                return;
            };
            me.prepare_now(hash, g, hosts, since).await;
        }))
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
                        f.get(&h.id).copied(),
                        self.motes.silenced(&h.id),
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
            lists.spawn(list_of(self.motes.scope, h));
        }
        while let Some(r) = lists.join_next().await {
            let Ok((id, got)) = r else { continue };
            self.listed(id, got, since);
        }
        let (lenders, unlisted) = {
            let k = self.known.lock().unwrap();
            let unlisted = no_list(&k, &self.list_fails.lock().unwrap());
            (lenders_of(&k, &hash, &hosts), unlisted)
        };
        if unlisted {
            self.unlisted.lock().unwrap().insert(hash);
        }
        if !attach_wanted(self.on(), false, lenders.len()) {
            self.motes.detach(&hash);
            return;
        }
        let of_size = |len: u64| lend_size(&self.known.lock().unwrap(), len, lenders);
        if let Some(g) = self.motes.geometry(&hash) {
            let lenders = of_size(g.piece_len());
            if lenders.is_empty() {
                self.motes.detach(&hash);
                return;
            }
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
        if !fits(&g) {
            self.sizes.lock().unwrap().insert(hash, u64::MAX);
            return;
        }
        let lenders = of_size(g.piece_len());
        if large(g.piece_len()) {
            self.sizes.lock().unwrap().insert(hash, g.piece_len());
            if lenders.is_empty() {
                return;
            }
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

    /// A list asked for at `since`, had or not.
    fn listed(&self, id: String, got: Option<Vec<u8>>, since: u64) {
        match got {
            Some(b) => self.note_list_since(&id, &b, since),
            None if self.motes.forgotten_since(&id, since) => {}
            // one asked for later is in
            None if self.tried_since(&id, since + 1) => {}
            None => {
                let (n, wait) = {
                    let k = self.known.lock().unwrap();
                    let a = self.asked.lock().unwrap();
                    let mut f = self.list_fails.lock().unwrap();
                    // taken away since the look above: `forget_host` waits for these locks, or was here
                    if self.motes.forgotten_since(&id, since) {
                        return;
                    }
                    let now = self.now();
                    let e = f.entry(id.clone()).or_insert((0, 0));
                    e.0 = e.0.saturating_add(1);
                    e.1 = now + list_backoff(e.0);
                    let at = list_at(
                        k.get(&id).map(|k| k.at),
                        a.get(&id).copied(),
                        Some(*e),
                        self.motes.silenced(&id),
                    );
                    let n = e.0;
                    self.tried.lock().unwrap().insert(id, since);
                    (n, at.saturating_sub(now))
                };
                logln!("{}", no_list_line(n, wait));
            }
        }
    }

    /// Reads the list of each bridge that refuses a torrent it had pieces of, once a refusal, and not
    /// within `LIST_EVERY_MS` of the last time this bridge asked by itself: only the list says why (`why`).
    pub fn relist(self: &Arc<Self>) {
        // before the bridges are read: one taken away from here on is not asked
        let since = self.generation();
        self.relist_of(self.motes.refusers(None), since);
    }

    fn relist_of(self: &Arc<Self>, refusers: Vec<(Host, u64)>, since: u64) {
        for (h, at) in refusers {
            if self.tried_since(&h.id, at) || !self.relisting.lock().unwrap().insert(h.id.clone()) {
                continue;
            }
            let me = self.clone();
            tokio::spawn(async move {
                let now = loop {
                    let wait = {
                        // looked at and taken in one step, as by a load (`prepare_now`): never two at once
                        let mut asked = me.asked.lock().unwrap();
                        let gen = me.generation();
                        // a play or the page read it meanwhile, or nothing is to be asked of it any more
                        if me.tried_since(&h.id, at)
                            || !me.on()
                            || me.motes.forgotten_since(&h.id, since)
                        {
                            None
                        } else {
                            let now = me.now();
                            let due = asked.get(&h.id).map_or(0, |a| a + LIST_EVERY_MS);
                            if now >= due {
                                asked.insert(h.id.clone(), now);
                                break gen;
                            }
                            Some(due - now)
                        }
                    };
                    let Some(wait) = wait else {
                        me.relisting.lock().unwrap().remove(&h.id);
                        return me.relist();
                    };
                    sleep(Duration::from_millis(wait)).await;
                };
                let (id, got) = list_of(me.motes.scope, h).await;
                me.listed(id.clone(), got, now);
                me.relisting.lock().unwrap().remove(&id);
                // one it refused meanwhile; had or not, this answers every refusal before it, so it ends
                me.relist();
            });
        }
    }

    /// Whether a list of this bridge asked for at generation `at` or later was had, or could not be.
    fn tried_since(&self, host: &str, at: u64) -> bool {
        self.tried
            .lock()
            .unwrap()
            .get(host)
            .is_some_and(|&t| t >= at)
    }

    /// Rung whenever a torrent's lenders may have changed (`store::follow_lenders`).
    pub fn changed(&self) -> watch::Receiver<u64> {
        self.motes.changed()
    }

    /// Rung when a connection ended because a piece failed: another lender may go on at once.
    pub fn again(&self) -> Arc<tokio::sync::Notify> {
        self.shared.again.clone()
    }

    /// The lenders on (or off) this handle, as they stand now: the one place librqbit gets a local
    /// peer. In any state of the torrent, on a running one too, so no play waits for a lender and none
    /// is loaded again for one. Never for a private torrent, with the setting off, or while no lender
    /// that answers holds a piece of it.
    ///
    /// librqbit calls the lender back (`connect`, `pace`) from its own places: those take only the
    /// locks of `Motes`, for a moment each, and none of these is ever held while librqbit is called
    /// (`pace`, asked under no lock, asks it which pieces are here). `given` is, and no callback takes it.
    pub fn give(
        &self,
        session: &Arc<librqbit::Session>,
        h: &Arc<ManagedTorrent>,
        private: impl FnOnce() -> bool,
    ) {
        let hash = h.info_hash().0;
        let mut all = self.given.lock().unwrap();
        let holds = self.motes.has_any(&hash);
        if !holds && !all.contains_key(&hash) {
            return;
        }
        let given = peer_given(self.on(), private(), holds);
        let (here, open) = all.get(&hash).map_or((false, false), |x| {
            let here = x.on.upgrade().is_some_and(|o| Arc::ptr_eq(&o, h));
            (here, x.peer.is_open())
        });
        let done = match step(given, here, open) {
            Step::Leave => return,
            Step::Clear => {
                all.remove(&hash);
                self.motes.set_here(hash, None);
                h.set_local_peer(None)
            }
            Step::Set => {
                let peer = match all.get(&hash) {
                    Some(x) => x.peer.clone(),
                    None => {
                        let Some(g) = self.motes.geometry(&hash) else {
                            return;
                        };
                        let (m, s) = (self.motes.clone(), self.shared.clone());
                        match Lender::new(hash, g, m, s) {
                            Some(l) => Arc::new(l),
                            None => return,
                        }
                    }
                };
                let on = Arc::downgrade(h);
                all.insert(
                    hash,
                    Given {
                        peer: peer.clone(),
                        on,
                    },
                );
                self.had.lock().unwrap().insert(hash);
                let (of, id) = (Arc::downgrade(session), h.info_hash());
                let here = move || crate::store::session_bits(&of.upgrade()?, id)?;
                self.motes.set_here(hash, Some(Arc::new(here)));
                h.set_local_peer(Some(peer as Arc<dyn LocalPeer>))
            }
        };
        if done.is_err() {
            all.remove(&hash);
            self.motes.set_here(hash, None);
            elogln!("Motes: a torrent takes no lender");
        }
    }

    /// A torrent deleted or no longer loaded: nothing of it is kept, and no bridge is asked about it.
    pub fn let_go(&self, hash: &Hash) {
        self.motes.detach(hash);
        self.motes.set_here(*hash, None);
        self.given.lock().unwrap().remove(hash);
        self.had.lock().unwrap().remove(hash);
        self.used.lock().unwrap().remove(hash);
        self.unlisted.lock().unwrap().remove(hash);
    }

    /// `let_go` of those not `loaded` and asked about by no play for `IDLE_MS` (from the tick: a play
    /// asks before its torrent is loaded, and a reload has it out of the session for a moment).
    pub fn let_go_unloaded(&self, loaded: impl Fn(&Hash) -> bool) {
        for h in self.motes.idle(IDLE_MS).iter().filter(|h| !loaded(h)) {
            self.let_go(h);
        }
    }

    /// Of `all` bytes this torrent took since it last started, those from other Motes: librqbit's
    /// count of them (`now`) is gone, then starts at 0, once it gave the lenders' connection up.
    fn used_of(&self, hash: &Hash, now: Option<u64>, all: u64) -> u64 {
        let mut used = self.used.lock().unwrap();
        let (m, before) = used.entry(*hash).or_default();
        if all < *before {
            *m = MoteBytes::default();
        }
        *before = all;
        m.swarm(all, now);
        m.taken().min(all)
    }

    /// `/state`'s `fromMotes` for one torrent: numbers and words only, never a pair's name.
    /// `used`: of the bytes this torrent took since it last started, those that came from other
    /// Motes as librqbit counts them now (`peers::lender_bytes`), and all of them.
    pub fn torrent_json(
        &self,
        hash: &Hash,
        private: impl FnOnce() -> bool,
        used: impl FnOnce() -> Option<(Option<u64>, u64)>,
    ) -> serde_json::Value {
        let (pieces, bytes) = self.motes.counts(hash).unwrap_or((0, 0));
        let stand = self.motes.stand(hash);
        let unlisted = self.unlisted.lock().unwrap().contains(hash);
        let size = self.sizes.lock().unwrap().get(hash).copied();
        let why = {
            let known = self.known.lock().unwrap();
            let fails = self.list_fails.lock().unwrap();
            let failed = known
                .iter()
                .any(|(id, k)| k.lends && k.hashes.contains(hash) && fails.contains_key(id));
            let names = known.values().filter(|k| k.hashes.contains(hash));
            let unnamed = names.clone().next().is_none();
            let lent = |n: u64| names.clone().any(|k| k.lends && k.piece >= n);
            let too_big = size.is_some_and(|n| !lent(n));
            let unlisted = unlisted && unnamed && self.on() && no_list(&known, &fails);
            // of one that refuses now, only what its list said (or did not) since
            let (failed, since) = if stand == Some(Stand::Barred) {
                let mut of = self.motes.refusers(Some(hash));
                of.retain(|(h, at)| self.tried_since(&h.id, *at));
                let had = |h: &Host| !fails.contains_key(&h.id);
                (
                    of.iter().any(|(h, _)| !had(h)),
                    of.iter().any(|(h, _)| had(h)),
                )
            } else {
                (failed, false)
            };
            if unlisted {
                (!private()).then_some("no-list")
            } else {
                why(names, private, self.on(), too_big, stand, failed, since)
            }
        };
        let attached = stand == Some(Stand::Holds);
        let (used, of) = attached
            .then(used)
            .flatten()
            .map_or((0, 0), |(now, all)| (self.used_of(hash, now, all), all));
        serde_json::json!({
            "attached": attached,
            "pieces": pieces,
            "bytes": bytes,
            "used": used,
            "of": of,
            "why": why,
        })
    }

    /// `/bridge`'s `fromMotes`: the setting and this run's numbers. `available`, `listening` and
    /// `connections` are for pages from before 0.10, which took a loopback connection out of the
    /// peers they count.
    pub fn bridge_json(&self) -> serde_json::Value {
        let s = self.motes.stats();
        serde_json::json!({
            "on": self.on(),
            "available": true,
            "why": null,
            "listening": false,
            "connections": 0,
            "joined": self.shared.stats.open.load(Ordering::Relaxed),
            "attached": self.motes.attached_count(),
            "pieces": s.pieces.load(Ordering::Relaxed),
            "bytes": s.bytes.load(Ordering::Relaxed),
            "failed": s.failed.load(Ordering::Relaxed),
        })
    }

    /// Whether one of the lenders holds a piece of this torrent now (`/state`'s `attached`).
    pub fn lent(&self, hash: &Hash) -> bool {
        self.motes.has_any(hash)
    }

    /// Whether this torrent ever had a lender in this run (`peers::lender_bytes` is worth reading).
    pub fn had_lender(&self, hash: &Hash) -> bool {
        self.had.lock().unwrap().contains(hash)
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

    impl Motes {
        /// `fetch` as the lender's end of the pipe asks it.
        async fn want(&self, h: Hash, i: u32) -> Result<Vec<u8>, String> {
            self.fetch(h, i, Arc::default()).await
        }
    }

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
        assert_eq!(slow, Standing { until: 1100, ..s });
        assert!(slow.shown(), "a refusal hides nothing");
        assert_eq!(s.after(Outcome::Full, 100).until, 2100);
        assert_eq!(
            Standing { until: 9000, ..s }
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
        // answering a `have` between them shows it again and ends no such row
        let mut f = s;
        for i in 0..MAX_FAILS {
            assert!(!f.dropped(), "{i}");
            f = f.after(Outcome::Failed, 0);
            let back = f.after(Outcome::Answered, 5);
            assert!(back.shown() && back.until == 0);
            f = back;
        }
        assert!(f.dropped());
        // `have` left without an answer: a row of its own, ended by an answer
        let mut q = s.after(Outcome::Failed, 0);
        for i in 0..MAX_FAILS {
            assert!(!q.dropped(), "{i}");
            q = q.after(Outcome::Silent, 0);
            assert!(!q.shown());
        }
        assert!(q.dropped());
        assert_eq!((q.fails, q.until), (1, 16000));
        assert_eq!(q.after(Outcome::Answered, 0).silent, 0);
        assert_eq!(
            Standing { fails: 30, ..s }.after(Outcome::Failed, 0).until,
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
    fn a_piece_is_asked_of_the_fastest_lender_that_has_it() {
        let c = |has, shown, busy| Cand {
            has,
            shown,
            busy,
            rate: None,
            ready: true,
        };
        let at = |rate, busy| Cand {
            rate: Some(rate),
            ..c(true, true, busy)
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
                "the less busy of two full",
            ),
            (
                vec![c(false, true, 0), c(true, false, 0), c(true, true, 2)],
                Some(2),
                "the one left",
            ),
            (
                vec![at(1 << 20, 0), at(20 << 20, 2)],
                Some(1),
                "the fastest, though busy",
            ),
            (
                vec![at(100_000, 0), c(true, true, 0)],
                Some(1),
                "one not measured counts as the slowest path waited for",
            ),
            (
                vec![c(true, true, 0), at(1 << 20, 0)],
                Some(1),
                "which a measured one may beat",
            ),
            (
                vec![
                    at(1 << 20, 0),
                    Cand {
                        ready: false,
                        ..at(20 << 20, 0)
                    },
                ],
                Some(0),
                "not while it waits out a refusal",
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
            pair: None,
            sync: false,
            own: None,
            look: false,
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
            torrents: Arc::new(testkit::Torrents(vec![(t.id, held)], Default::default())),
            port: Default::default(),
        });
        let port = testkit::serve(b.clone()).await;
        (host("127.0.0.1", None, port, &pid, secret), b)
    }

    fn used(b: &testkit::Host) -> serde_json::Value {
        let f = crate::nearby::Facts {
            name: "x",
            here: None,
            nets: vec![],
            port: true,
            own: false,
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
            let p = m.want(t.id.0, i).await.unwrap();
            assert_eq!(p, testkit::piece_of(&t, i as usize), "{i}");
        }
        assert_eq!(
            m.want(t.id.0, 3).await,
            Err("no Mote holds it".into()),
            "a piece it lacks is never asked for"
        );
        let bytes = 3 * 16384 + (77_000 - 4 * 16384) as u64;
        assert_eq!(m.counts(&t.id.0), Some((4, bytes)));
        assert_eq!(m.stats().pieces.load(Ordering::Relaxed), 4);
        assert_eq!(m.stats().failed.load(Ordering::Relaxed), 0);
        m.detach(&t.id.0);
        assert!(!m.attached(&t.id.0) && m.have(&t.id.0).is_none());
        assert!(m.want(t.id.0, 0).await.is_err(), "detached");
        assert_eq!(m.counts(&t.id.0), None);
    }

    /// The usual way leads nowhere (a VPN took it): what it holds and its pieces come by the card.
    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    #[tokio::test]
    async fn pieces_come_beside_a_vpn() {
        let d = testkit::dir("pull-beside");
        let t = three();
        let (h, _b) = lender(&d.0, &t, &[0, 1], true).await;
        let m = Motes::new(Scope::TestBeside, None, Waits::default());
        assert!(
            m.attach(t.id.0, geometry(&t), std::slice::from_ref(&h))
                .await
        );
        let p = m.want(t.id.0, 1).await.unwrap();
        assert_eq!(p, testkit::piece_of(&t, 1));
        assert_eq!(crate::beside::way(&h), Some("beside"));
        assert_eq!(m.stats().failed.load(Ordering::Relaxed), 0);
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
        assert!(lan.want(t.id.0, 0).await.is_err());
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
        /// a good piece, sealed as a 200, so many bytes of it every 50 ms
        Drip(usize, Vec<u8>),
        /// the first so many bytes of a good piece, sealed as a 200, then nothing more
        Crumb(usize, Vec<u8>),
        /// that answer, this long later
        Delayed(u64, Box<Reply>),
        /// a good piece, sealed as a 200, once this rings
        Held(Arc<tokio::sync::Notify>, Vec<u8>),
    }

    struct Fake {
        secret: [u8; 32],
        script: Script,
        seen: Mutex<Vec<(Request, bool)>>,
        /// away: pieces and `have` get no answer, its list an error
        away: AtomicBool,
        /// what its list says, and how often it was asked
        list: Mutex<String>,
        lists: AtomicU64,
        /// how long each list takes, in ms
        slow: AtomicU64,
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
                if seg.last() == Some(&"list") {
                    f.lists.fetch_add(1, Ordering::Relaxed);
                    sleep(ms(f.slow.load(Ordering::Relaxed))).await;
                    if f.away.load(Ordering::Relaxed) {
                        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
                    }
                    let n = uri.query().unwrap_or("").split('&');
                    let n = n.filter_map(|kv| kv.strip_prefix("n=")).next().unwrap();
                    let b = f.list.lock().unwrap().clone().into_bytes();
                    if b.is_empty() {
                        return StatusCode::NOT_FOUND.into_response();
                    }
                    return crate::nearby::seal(&f.secret, seg[2], n, b)
                        .unwrap()
                        .into_response();
                }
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
                if f.away.load(Ordering::Relaxed) {
                    sleep(ms(60_000)).await;
                }
                let mut reply = (f.script)(&r, k);
                if let Reply::Delayed(ms, inner) = reply {
                    sleep(Duration::from_millis(ms)).await;
                    reply = *inner;
                }
                match reply {
                    Reply::Delayed(..) => unreachable!(),
                    Reply::Held(rings, b) => {
                        rings.notified().await;
                        (code(200), seal(r.aad(200), b)).into_response()
                    }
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
                    Reply::Crumb(n, b) => {
                        use tokio_stream::StreamExt;
                        let mut sealed = seal(r.aad(200), b);
                        sealed.truncate(n);
                        let s = tokio_stream::iter([Ok::<_, std::io::Error>(sealed)]);
                        axum::body::Body::from_stream(s.chain(tokio_stream::pending()))
                            .into_response()
                    }
                    Reply::Drip(n, b) => {
                        let sealed = seal(r.aad(200), b);
                        let (tx, rx) = tokio::sync::mpsc::channel::<Result<_, std::io::Error>>(1);
                        tokio::spawn(async move {
                            for c in sealed.chunks(n) {
                                if tx.send(Ok(c.to_vec())).await.is_err() {
                                    return;
                                }
                                sleep(Duration::from_millis(50)).await;
                            }
                        });
                        let s = tokio_stream::wrappers::ReceiverStream::new(rx);
                        axum::body::Body::from_stream(s).into_response()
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
        let g = layout(&t.info, t.id).unwrap().g;
        let all: Vec<u32> = (0..g.pieces()).collect();
        let have = have_json(t, &all, E);
        let each = t.data.chunks(g.piece_len() as usize);
        let data: Vec<Vec<u8>> = each.map(<[u8]>::to_vec).collect();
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
            away: Default::default(),
            list: Mutex::default(),
            lists: Default::default(),
            slow: Default::default(),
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
                m.want(t.id.0, i).await.unwrap(),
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
            ..Waits::default()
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
            assert!(m.want(t.id.0, 1).await.is_err(), "{why}");
            assert!(changed.has_changed().unwrap(), "{why}: the seeder is told");
            assert_eq!(m.have(&t.id.0), Some(vec![0]), "{why}: hidden");
            assert_eq!(m.stats().failed.load(Ordering::Relaxed), 1, "{why}");
            assert_eq!(m.stats().pieces.load(Ordering::Relaxed), 0, "{why}");
            assert!(
                m.want(t.id.0, 0).await.is_err(),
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
        assert!(m.want(t.id.0, 1).await.is_err());
        // after its wait a have answers, and its pieces are shown again
        tokio::time::sleep(ms(BACKOFF_MS + 400)).await;
        assert_eq!(m.have(&t.id.0), Some(vec![0xf8]), "shown again");
        assert_eq!(seen(&f).last().unwrap().0.ask, Ask::Have, "the probe");
        assert_eq!(m.want(t.id.0, 0).await.unwrap(), p0);
    }

    /// A 429 or 503 waits, then another lender is asked.
    #[tokio::test]
    async fn a_refused_piece_is_asked_of_another_lender() {
        let t = three();
        let (m, fa, a) = scripted(
            good(&t, |_, i| (i == 2).then(|| Reply::Plain(429, vec![]))),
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
        let at = Instant::now();
        assert_eq!(m.want(t.id.0, 2).await.unwrap(), testkit::piece_of(&t, 2));
        assert!(at.elapsed() < ms(SLOW_MS), "the other lender, at once");
        assert!(seen(&fb).iter().any(|(r, _)| r.ask == Ask::Piece(2)));
        // the first waits out its 429: the next piece is the other's at once, not the first's later
        let (a0, at) = (asks_of(&fa, 0), Instant::now());
        assert_eq!(m.want(t.id.0, 0).await.unwrap(), testkit::piece_of(&t, 0));
        assert!(at.elapsed() < ms(SLOW_MS / 2), "{:?}", at.elapsed());
        assert_eq!(asks_of(&fa, 0), a0);
        assert_eq!(
            m.stats().failed.load(Ordering::Relaxed),
            0,
            "refusals are no failures"
        );
    }

    /// A 404 for a piece it said it holds: another lender gives it, this one is asked for no other
    /// piece before it said again what it holds, and one that never keeps its word ever more rarely.
    #[tokio::test]
    async fn a_lender_whose_word_no_longer_stands_is_asked_for_it_again_first() {
        let t = three();
        let (m, fa, a) = scripted(
            good(&t, |_, i| (i < 2).then(|| Reply::Plain(404, vec![]))),
            Waits::default(),
        )
        .await;
        let haves = |f: &Fake| {
            let s = seen(f);
            s.iter()
                .filter(|(r, _)| r.ask == Ask::Have && r.epoch == E)
                .count()
        };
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
        assert_eq!(m.want(t.id.0, 1).await.unwrap(), testkit::piece_of(&t, 1));
        assert_eq!((asks_of(&fa, 1), asks_of(&fb, 1)), (1, 1));
        assert_eq!(m.stats().failed.load(Ordering::Relaxed), 0, "no failure");
        // alone: nothing left to claim, and nothing asked, until its `have`
        m.forget(&b.id);
        assert!(!m.has_any(&t.id.0));
        assert!(m.want(t.id.0, 0).await.is_err());
        assert_eq!((asks_of(&fa, 0), haves(&fa)), (0, 1));
        let back = |n: usize, within: u64| {
            let (m, fa, t) = (&m, &fa, &t);
            async move {
                let at = Instant::now();
                while !m.has_any(&t.id.0) {
                    assert!(at.elapsed() < ms(within));
                    sleep(ms(10)).await;
                }
                assert_eq!(haves(fa), n);
                at.elapsed()
            }
        };
        back(2, 2_000).await;
        assert!(m.want(t.id.0, 0).await.is_err());
        assert!(
            back(3, 4_000).await > ms(HAVE_EVERY_MS),
            "later than before"
        );
        // a piece it does give, and its word counts as at first
        assert!(m.want(t.id.0, 3).await.is_ok());
        let missing = |m: &Motes| m.torrents.lock().unwrap()[&t.id.0].lent[0].missing;
        assert_eq!(missing(&m), 0);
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
        assert_eq!(m.want(t.id.0, 3).await.unwrap(), testkit::piece_of(&t, 3));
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
        let (lends, piece, hashes) = list_relay(list(r#","relay":1"#).as_bytes()).unwrap();
        assert!(lends);
        assert_eq!(piece, 16 << 20, "from before 0.11.3");
        let new = r#","relay":1,"relayPiece":67108864"#;
        assert_eq!(list_relay(list(new).as_bytes()).unwrap().1, 64 << 20);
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
            Some((true, 16 << 20, None))
        );
        assert_eq!(
            list_relay(br#"{"v":1,"same":true,"relay":1,"relayPiece":33554432}"#),
            Some((true, 32 << 20, None))
        );
        assert_eq!(list_relay(b"[]"), None);
        assert_eq!(list_relay(br#"{"v":1}"#), None, "no torrents");
        let bad = r#"{"v":1,"relay":1,"torrents":[{"infoHash":"XYZ"},{"infoHash":5},{}]}"#;
        assert!(list_relay(bad.as_bytes()).unwrap().2.unwrap().is_empty());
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
            old: false,
            piece: 16 << 20,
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
            lenders_of(&known, &[1; 20], &[h2, h3.clone()]).is_empty(),
            "not lending, or not naming it"
        );
        assert!(
            lenders_of(&HashMap::new(), &[1; 20], std::slice::from_ref(&h1)).is_empty(),
            "no list known"
        );
        // by the size of its pieces: one from before 0.11.3 up to 16 MiB, no bridge over what it says
        let mut known = known;
        known.get_mut(&h3.id).unwrap().piece = 32 << 20;
        let of = |len: u64| ids(lend_size(&known, len, vec![h1.clone(), h3.clone()]));
        assert_eq!(of(16 << 20), ["a1b2c3d4", "c1b2c3d4"]);
        assert_eq!(of((16 << 20) + 1), ["c1b2c3d4"]);
        assert_eq!(of(32 << 20), ["c1b2c3d4"]);
        assert!(of(64 << 20).is_empty());
    }

    /// Rule 9, `attach_wanted` / `peer_given` / `step`: never a private torrent, never with the
    /// setting off, only with a lender that holds a piece; and set on each handle once.
    #[test]
    fn a_lender_is_given_only_as_the_owner_and_the_lenders_allow() {
        assert!(attach_wanted(true, false, 1));
        assert!(!attach_wanted(false, false, 1), "setting off");
        assert!(!attach_wanted(true, true, 1), "private");
        assert!(!attach_wanted(true, false, 0), "nobody lends it");
        assert!(peer_given(true, false, true));
        assert!(!peer_given(false, false, true), "setting off");
        assert!(!peer_given(true, true, true), "private");
        assert!(!peer_given(true, false, false), "no lender holds a piece");
        for (given, here, open, want, why) in [
            (true, false, false, Step::Set, "new to this handle"),
            (true, false, true, Step::Set, "open on the handle before"),
            (true, true, false, Step::Set, "back: at once"),
            (true, true, true, Step::Leave, "it goes on"),
            (false, true, true, Step::Clear, "taken away"),
            (false, true, false, Step::Clear, "taken away"),
            (false, false, false, Step::Leave, "never had one"),
            (false, false, true, Step::Leave, "another handle's"),
        ] {
            assert_eq!(step(given, here, open), want, "{why}");
        }
    }

    /// `/state` `fromMotes.why`: each word, and none while it plays, is still asked, or no list
    /// names the torrent.
    #[test]
    fn why_a_torrent_is_not_played_from_another_mote() {
        let k = |lends, old| Known {
            lends,
            old,
            ..Default::default()
        };
        let (yes, no, before) = (k(true, false), k(false, false), k(false, true));
        let holds = Some(Stand::Holds);
        for (names, private, on, stand, failed, want) in [
            (vec![], true, false, None, true, None),
            (vec![&yes], false, true, holds, false, None),
            (vec![&yes], true, true, None, false, Some("private")),
            (vec![&no], true, false, None, false, Some("private")),
            (vec![&no], false, true, None, false, Some("not-allowed")),
            (vec![&no], false, false, None, false, Some("not-allowed")),
            (vec![&before], false, true, None, false, Some("old-bridge")),
            (
                vec![&before, &no],
                false,
                true,
                None,
                false,
                Some("not-allowed"),
            ),
            (vec![&before, &yes], false, true, holds, false, None),
            (vec![&yes], false, false, None, false, Some("off-here")),
            (vec![&yes], false, true, None, false, None),
            (vec![&yes], false, true, Some(Stand::Asking), false, None),
            (vec![&yes], false, true, None, true, Some("unreachable")),
            (
                vec![&yes],
                false,
                true,
                Some(Stand::TooSlow),
                false,
                Some("too-big"),
            ),
            (
                vec![&yes],
                false,
                true,
                Some(Stand::Away),
                false,
                Some("unreachable"),
            ),
            (
                vec![&yes],
                false,
                true,
                Some(Stand::Nothing),
                false,
                Some("not-held"),
            ),
            (
                vec![&yes],
                false,
                true,
                Some(Stand::Barred),
                true,
                Some("not-allowed"),
            ),
            (
                vec![&yes],
                false,
                true,
                Some(Stand::Refused),
                true,
                Some("not-allowed"),
            ),
            (
                vec![&yes],
                false,
                true,
                Some(Stand::Refused),
                false,
                Some("not-held"),
            ),
        ] {
            let got = why(
                names.iter().copied(),
                || private,
                on,
                false,
                stand,
                failed,
                false,
            );
            assert_eq!(got, want, "{names:?} {private} {on} {stand:?} {failed}");
        }
        // refused after it held some: (its list since: had, not had) -> the word
        for (had, not, want) in [
            (false, false, None),
            (true, false, Some("not-held")),
            (false, true, Some("not-allowed")),
        ] {
            let got = why(
                [&yes].into_iter(),
                || false,
                true,
                false,
                Some(Stand::Barred),
                not,
                had,
            );
            assert_eq!(got, want, "{had} {not}");
        }
        // too big: after what must change first, before every word about an answer
        for (names, private, on, stand, failed, want) in [
            (&yes, false, true, None, false, "too-big"),
            (&yes, false, true, Some(Stand::Away), true, "too-big"),
            (&yes, false, false, None, false, "off-here"),
            (&yes, true, true, None, false, "private"),
            (&no, false, true, None, false, "not-allowed"),
            (&before, false, true, None, false, "old-bridge"),
        ] {
            let got = why(
                [names].into_iter(),
                || private,
                on,
                true,
                stand,
                failed,
                false,
            );
            assert_eq!(got, Some(want), "{names:?} {private} {on}");
        }
        // what the page knows (`js/playlink.js` whyNot): never a word it cannot say
        let page = include_str!("../../js/playlink.js");
        for w in [
            "private",
            "not-allowed",
            "old-bridge",
            "off-here",
            "too-big",
            "unreachable",
            "not-held",
            "no-list",
        ] {
            assert!(page.contains(&format!("case '{w}':")), "{w}");
        }
    }

    /// The words from what the lists and the lenders really said, a link's list among them; numbers
    /// and words only.
    #[tokio::test]
    async fn the_state_says_why_from_what_was_heard() {
        let t = three();
        let word = |p: &Pull| {
            let v = p.torrent_json(&t.id.0, || false, || Some((Some(3), 9)));
            let v2 = v["why"].as_str().unwrap_or("-").to_string();
            assert_eq!(v["attached"] == true, v["used"] == 3, "{v}");
            v2
        };
        let named = |extra: &str| {
            let a = hex(&t.id.0);
            format!(r#"{{"v":1,"torrents":[{{"infoHash":"{a}"}}]{extra}}}"#)
        };
        let bid = r#","bid":"bbbbbbbbbbbbbbbb""#;
        let pull = Pull::with(true, Scope::TestLoopback);
        assert_eq!(word(&pull), "-");
        pull.note_link("l1", named("").as_bytes(), 0);
        assert_eq!(word(&pull), "old-bridge");
        // a link never lends, whatever its list says
        let says = named(&format!(r#"{bid},"relay":1"#));
        pull.note_link("l1", says.as_bytes(), 0);
        assert_eq!(word(&pull), "not-allowed");
        pull.forget_host("l1");
        assert_eq!(word(&pull), "-");
        for (held, want) in [(&[0u32][..], "-"), (&[][..], "not-held")] {
            let d = testkit::dir("pull-why");
            let (h, _b) = lender(&d.0, &t, held, true).await;
            let pull = patient();
            pull.note_list(&h.id, lends(&t).as_bytes());
            let g = (*geometry(&t)).clone();
            pull.prepare(t.id.0, false, move || Some(g), vec![h]).await;
            assert_eq!(word(&pull), want);
            pull.set_on(false);
            assert_eq!(word(&pull), "off-here");
        }
        // pieces too big to lend: its lender is named and never asked
        let (port, asked) = counting(false).await;
        let lender_of_big = host("127.0.0.1", None, port, "p1234567", [7; 32]);
        let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
        pull.note_list(&lender_of_big.id, lends(&t).as_bytes());
        let over = crate::relay::MAX_PIECE * 2;
        let big = Geometry::new(over, over, &[0; 20]).unwrap();
        pull.prepare(t.id.0, false, move || Some(big), vec![lender_of_big])
            .await;
        assert_eq!(word(&pull), "too-big");
        assert_eq!(asked.load(Ordering::Relaxed), 0);
        // one that closes every connection
        let (port, _) = counting(false).await;
        let gone = host("127.0.0.1", None, port, "p7654321", [7; 32]);
        let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
        pull.note_list(&gone.id, lends(&t).as_bytes());
        let g = (*geometry(&t)).clone();
        pull.prepare(t.id.0, false, move || Some(g), vec![gone])
            .await;
        assert_eq!(word(&pull), "unreachable");
    }

    /// A bridge whose list was never had: a torrent asked for says so, no other does, not a private one,
    /// not with the setting off, and no longer once its list is in or the bridge is taken away. The log's
    /// line holds two numbers.
    #[tokio::test]
    async fn a_list_that_was_never_had_is_said_of_what_was_asked_for() {
        let (t, other) = (three(), torrent(vec![f("o.bin", 20_000)], 16384, false));
        let (port, _) = counting(false).await;
        let gone = host("127.0.0.1", None, port, "p7654321", [7; 32]);
        for end in ["list", "taken away", "let go"] {
            let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
            let word = |t: &T, private: bool| {
                pull.torrent_json(&t.id.0, || private, || None)["why"].clone()
            };
            assert!(word(&t, false).is_null(), "not asked for yet");
            let g = (*geometry(&t)).clone();
            pull.prepare(t.id.0, false, move || Some(g), vec![gone.clone()])
                .await;
            assert_eq!(word(&t, false), "no-list");
            assert!(word(&t, true).is_null(), "private");
            assert!(word(&other, false).is_null(), "nobody asked for it");
            pull.set_on(false);
            assert!(word(&t, false).is_null(), "off here");
            pull.set_on(true);
            assert_eq!(word(&t, false), "no-list");
            match end {
                // it does not name the torrent: nothing to say
                "list" => pull.note_list(&gone.id, lends(&other).as_bytes()),
                "taken away" => pull.forget_host(&gone.id),
                _ => pull.let_go(&t.id.0),
            }
            assert!(word(&t, false).is_null(), "{end}");
        }
        // a lender left for its silence is asked again after its own wait, not after that of failed lists
        let (at, failed) = (1_000_000, Some((3, 1_000_000 + list_backoff(3))));
        assert_eq!(list_at(None, Some(at), failed, 1) - at, 60_000);
        assert_eq!(list_at(None, Some(at), failed, 0) - at, 15 * 60_000);
        // a list known from before is gone by, had again or not
        let known = HashMap::from([("a".to_string(), Known::default())]);
        let fails = |id: &str| HashMap::from([(id.to_string(), (1, 0))]);
        assert!(!no_list(&known, &fails("a")));
        assert!(no_list(&known, &fails("b")));
        assert!(!no_list(&HashMap::new(), &HashMap::new()));
        assert_eq!(
            no_list_line(2, list_backoff(2)),
            "Motes: a paired bridge's list could not be had (2 in a row), a play asks again after 300 s"
        );
    }

    /// A bridge taken away while the answer of its list is being noted leaves no reason behind.
    #[tokio::test]
    async fn a_list_that_failed_of_a_bridge_taken_away_meanwhile_is_not_noted() {
        let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
        let since = pull.generation();
        let mut fails = pull.list_fails.lock().unwrap();
        let p = pull.clone();
        let noting = std::thread::spawn(move || p.listed("p1234567".into(), None, since));
        // it has looked whether the bridge was taken away, and waits for the lock
        std::thread::sleep(ms(200));
        pull.motes().forget("p1234567");
        fails.remove("p1234567");
        drop(fails);
        noting.join().unwrap();
        assert!(pull.list_fails.lock().unwrap().is_empty());
        assert!(pull.tried.lock().unwrap().is_empty());
    }

    /// A lender that had pieces refuses (404) while one is on its way: the cut piece counts as failed
    /// first, and only then is the `have` refused. That refusal is an answer, so the word is never "it does
    /// not answer" for good; which one it is comes from its list, asked once more: the leave to play taken
    /// back, only this torrent's data gone, the torrent gone, or the pair itself.
    #[tokio::test]
    async fn a_lender_that_failed_and_then_refuses_is_not_said_to_be_away() {
        let t = three();
        let other = torrent(vec![f("o.bin", 20_000)], 16384, false);
        let mut runs = tokio::task::JoinSet::new();
        for (list, want) in [
            (
                lends(&t).replace(r#""relay":1"#, r#""bid":"bbbbbbbbbbbbbbbb""#),
                Some("not-allowed"),
            ),
            (lends(&t), Some("not-held")),
            (lends(&other), None),
            // refused like the pieces
            (String::new(), Some("not-allowed")),
        ] {
            let revoked = Arc::new(AtomicBool::new(false));
            let r = revoked.clone();
            let ok = good(&t, |_, i| (i == 1).then_some(Reply::Plain(500, vec![])));
            let script: Script = Box::new(move |q, n| match q.ask {
                Ask::Have if r.load(Ordering::Relaxed) => Reply::Plain(404, vec![]),
                _ => ok(q, n),
            });
            let (g, id, now) = (geometry(&t), t.id.0, lends(&t));
            runs.spawn(async move {
                let (m, f, h) = scripted(script, Waits::default()).await;
                *f.list.lock().unwrap() = list.clone();
                let pull = Arc::new(Pull {
                    motes: m.clone(),
                    ..Pull::with(true, Scope::TestLoopback)
                });
                pull.note_list(&h.id, now.as_bytes());
                let word = || pull.torrent_json(&id, || false, || None)["why"].clone();
                assert!(m.attach(id, g, std::slice::from_ref(&h)).await);
                assert!(word().is_null());
                // a list asked for now and in only after the refusal says nothing of it
                let early = pull.generation();
                revoked.store(true, Ordering::Relaxed);
                assert!(m.want(id, 1).await.is_err());
                assert_eq!(word(), "unreachable", "until it answered again");
                let mut changed = pull.changed();
                while m.stand(&id) != Some(Stand::Barred) {
                    timeout(ms(BACKOFF_MS + 5_000), changed.changed())
                        .await
                        .expect("asked again after its failure")
                        .unwrap();
                }
                assert!(word().is_null(), "its list was not read since");
                pull.note_list_since(&h.id, now.as_bytes(), early);
                assert!(word().is_null(), "that list was asked for before");
                // as `follow_lenders`, at each change
                pull.relist();
                pull.relist();
                let at = Instant::now();
                while word() != serde_json::json!(want) || f.lists.load(Ordering::Relaxed) == 0 {
                    assert!(at.elapsed() < ms(10_000), "{list}: {}", word());
                    sleep(ms(10)).await;
                }
                pull.note_list_since(&h.id, now.as_bytes(), early);
                sleep(ms(300)).await;
                assert_eq!(word(), serde_json::json!(want), "and stays so");
                pull.relist();
                sleep(ms(100)).await;
                assert_eq!(f.lists.load(Ordering::Relaxed), 1, "asked once");
                assert!(m.want(id, 0).await.is_err(), "nothing asked of it");
                let p = m.peers.lock().unwrap().values().next().unwrap().clone();
                assert_eq!(p.standing().fails, 1, "its failed piece still counts");
            });
        }
        while let Some(r) = runs.join_next().await {
            r.unwrap();
        }
    }

    /// A second film refused while the list is read for the first: the list is read once more, since that
    /// one was asked for before. Had or not, it ends there. A failure that comes in after a newer list
    /// changes nothing.
    #[tokio::test]
    async fn a_second_film_refused_while_the_list_is_read_has_it_read_again() {
        let (a, b) = (three(), torrent(vec![f("o.bin", 20_000)], 16384, false));
        for (list, want) in [(true, "not-held"), (false, "not-allowed")] {
            let revoked = Arc::new(AtomicBool::new(false));
            let r = revoked.clone();
            let (goods, tid_b) = (
                [good(&a, |_, _| None), good(&b, |_, _| None)],
                Mutex::new(None),
            );
            let tid_b = Arc::new(tid_b);
            let of_b = tid_b.clone();
            let script: Script = Box::new(move |q, n| match q.ask {
                Ask::Have if r.load(Ordering::Relaxed) => Reply::Plain(404, vec![]),
                _ => goods[usize::from(*of_b.lock().unwrap() == Some(q.tid))](q, n),
            });
            let (m, f, h) = scripted(script, Waits::default()).await;
            *tid_b.lock().unwrap() = Some(tid(&h.secret, &b.id));
            let both = format!(
                r#"{{"v":1,"relay":1,"torrents":[{{"infoHash":"{}"}},{{"infoHash":"{}"}}]}}"#,
                hex(&a.id.0),
                hex(&b.id.0)
            );
            let pull = Arc::new(Pull {
                motes: m.clone(),
                ..Pull::with(true, Scope::TestLoopback)
            });
            pull.note_list(&h.id, both.as_bytes());
            if list {
                *f.list.lock().unwrap() = both.clone();
            }
            for t in [&a, &b] {
                let from = std::slice::from_ref(&h);
                assert!(m.attach(t.id.0, geometry(t), from).await);
            }
            revoked.store(true, Ordering::Relaxed);
            f.slow.store(400, Ordering::Relaxed);
            let refuse = |t: &T| {
                let mut all = m.torrents.lock().unwrap();
                all.get_mut(&t.id.0).unwrap().lent[0].asked = None;
                let (m, id) = (m.clone(), t.id.0);
                async move { m.refresh(id, &[], false).await }
            };
            refuse(&a).await;
            pull.relist();
            let at = Instant::now();
            while f.lists.load(Ordering::Relaxed) == 0 {
                assert!(at.elapsed() < ms(10_000), "never asked");
                sleep(ms(5)).await;
            }
            refuse(&b).await;
            let word = |t: &T| pull.torrent_json(&t.id.0, || false, || None)["why"].clone();
            assert!(word(&b).is_null(), "{list}");
            // nobody else asks for it; no minute between them here, or a loop would not show
            let at = Instant::now();
            while at.elapsed() < ms(2_500) {
                pull.asked.lock().unwrap().clear();
                sleep(ms(5)).await;
            }
            assert_eq!(f.lists.load(Ordering::Relaxed), 2, "{list}: once more");
            assert_eq!((word(&a), word(&b)), (want.into(), want.into()), "{list}");
            let had = pull.list_fails.lock().unwrap().get(&h.id).copied();
            pull.listed(h.id.clone(), None, 0);
            let now = pull.list_fails.lock().unwrap().get(&h.id).copied();
            assert_eq!(now, had, "{list}: a late failure");
            assert_eq!(word(&a), want, "{list}: a late failure");
        }
    }

    /// The leave to play is taken back while a piece is under way: another piece is refused, then that one
    /// comes, then the `have` is refused. It had said it holds pieces, so its list is read for the reason.
    #[tokio::test]
    async fn a_piece_that_came_after_a_refused_one_does_not_hide_the_refusal() {
        let t = three();
        for (list, want) in [(String::new(), "not-allowed"), (lends(&t), "not-held")] {
            let revoked = Arc::new(AtomicBool::new(false));
            let rings = Arc::new(tokio::sync::Notify::new());
            let (r, held, p0) = (
                revoked.clone(),
                rings.clone(),
                testkit::piece_of(&t, 0).to_vec(),
            );
            let ok = good(&t, move |_, i| match i {
                0 => Some(Reply::Held(held.clone(), p0.clone())),
                1 => Some(Reply::Plain(404, vec![])),
                _ => None,
            });
            let script: Script = Box::new(move |q, n| match q.ask {
                Ask::Have if r.load(Ordering::Relaxed) => Reply::Plain(404, vec![]),
                _ => ok(q, n),
            });
            let (m, f, h) = scripted(script, Waits::default()).await;
            *f.list.lock().unwrap() = list.clone();
            let pull = Arc::new(Pull {
                motes: m.clone(),
                ..Pull::with(true, Scope::TestLoopback)
            });
            pull.note_list(&h.id, lends(&t).as_bytes());
            let id = t.id.0;
            assert!(m.attach(id, geometry(&t), std::slice::from_ref(&h)).await);
            let under_way = {
                let m = m.clone();
                tokio::spawn(async move { m.want(id, 0).await })
            };
            let at = Instant::now();
            while asks_of(&f, 0) == 0 {
                assert!(at.elapsed() < ms(10_000), "never asked");
                sleep(ms(5)).await;
            }
            // only this test asks what it holds, so the order is this one
            let asked = |at: Option<u64>| {
                m.torrents.lock().unwrap().get_mut(&id).unwrap().lent[0].asked = at;
            };
            asked(Some(m.now() + 60_000));
            revoked.store(true, Ordering::Relaxed);
            assert!(m.want(id, 1).await.is_err());
            assert!(!m.has_any(&id), "nothing more is asked of it");
            rings.notify_one();
            assert!(under_way.await.unwrap().is_ok());
            asked(None);
            m.refresh(id, &[], false).await;
            assert_eq!(m.stand(&id), Some(Stand::Barred), "{want}");
            pull.relist();
            let word = || pull.torrent_json(&id, || false, || None)["why"].clone();
            let at = Instant::now();
            while word() != want || f.lists.load(Ordering::Relaxed) == 0 {
                assert!(at.elapsed() < ms(10_000), "{want}: {}", word());
                sleep(ms(10)).await;
            }
        }
    }

    /// The list of one that refuses is not asked for within a minute of the last time, nor of one taken
    /// away (also between its being read and asked), nor with the setting off.
    #[tokio::test]
    async fn a_list_is_not_read_again_too_soon_or_of_one_let_go() {
        let t = three();
        for case in [
            "due",
            "asked just now",
            "taken away",
            "taken away before",
            "off",
        ] {
            let (m, f, h) = scripted(good(&t, |_, _| None), Waits::default()).await;
            *f.list.lock().unwrap() = lends(&t);
            let pull = Arc::new(Pull {
                motes: m.clone(),
                ..Pull::with(true, Scope::TestLoopback)
            });
            let since = pull.generation();
            let refuses = vec![(h.clone(), since + 1)];
            if case == "asked just now" {
                pull.asked.lock().unwrap().insert(h.id.clone(), pull.now());
            }
            if case == "taken away before" {
                pull.forget_host(&h.id);
            }
            // its task runs only at the next await
            pull.relist_of(refuses, since);
            match case {
                "taken away" => pull.forget_host(&h.id),
                "off" => pull.set_on(false),
                _ => {}
            }
            sleep(ms(500)).await;
            let asked = f.lists.load(Ordering::Relaxed);
            assert_eq!(asked, u64::from(case == "due"), "{case}");
        }
    }

    /// `blend` / `rate_of`: a body's bytes over its own time with what shared the path, a short
    /// one's over all of it; half old, half new.
    #[test]
    fn a_pace_is_what_the_path_carried() {
        let mib = 1u64 << 20;
        assert_eq!(rate_of(mib, 2 * mib, ms(500), ms(900)), 4 * mib);
        assert_eq!(rate_of(16384, 0, ms(0), ms(100)), 163_840, "one chunk");
        assert_eq!(rate_of(16384, 100, ms(1), ms(100)), 163_840);
        assert!(rate_of(16384, 0, ms(0), ms(0)) > 0);
        let p = |r, t| LocalPace {
            bytes_per_sec: r,
            round_trip: ms(t),
        };
        assert_eq!(blend(None, p(100, 40)), p(100, 40));
        assert_eq!(blend(Some(p(300, 20)), p(100, 40)), p(200, 30));
    }

    /// T10: of two lenders the fast one is found and then asked, each piece of one lender only; and
    /// `pace` is its, at once while a request runs, and none before a first piece.
    #[tokio::test]
    async fn the_faster_lender_gets_the_pieces_and_names_the_pace() {
        let t = torrent(vec![f("a.bin", 40 * 16384)], 16384, false);
        let data: Vec<Vec<u8>> = (0..40).map(|i| testkit::piece_of(&t, i).to_vec()).collect();
        let d2 = data.clone();
        let (_, slow, h1) = scripted(
            good(&t, move |_, i| {
                Some(Reply::Trickle(400, data[i as usize].clone()))
            }),
            Waits::default(),
        )
        .await;
        let (m, fast, h2) = scripted(
            good(&t, move |_, i| {
                (i == 39).then(|| Reply::SealedAfter(1_000, d2[i as usize].clone()))
            }),
            Waits::default(),
        )
        .await;
        let h2 = Host {
            id: "b1b2c3d4".into(),
            pid: "p7654321".into(),
            ..h2
        };
        assert_eq!(m.pace(&t.id.0), None);
        assert!(m.attach(t.id.0, geometry(&t), &[h1, h2]).await);
        assert_eq!(m.pace(&t.id.0), None, "no piece yet");
        // two at once: one each, both measured
        let (a, b) = tokio::join!(m.want(t.id.0, 0), m.want(t.id.0, 1));
        assert!(a.is_ok() && b.is_ok());
        for i in 2..39 {
            assert!(m.want(t.id.0, i).await.is_ok());
        }
        let n = |f: &Fake| (0..40).map(|i| asks_of(f, i)).sum::<usize>();
        let (n1, n2) = (n(&slow), n(&fast));
        assert_eq!(n1 + n2, 39, "each piece asked of one lender");
        assert!(n2 * 10 >= 39 * 7, "slow {n1}, fast {n2}");
        let m2 = m.clone();
        let running = tokio::spawn(async move { m2.want(t.id.0, 39).await });
        sleep(ms(200)).await;
        let at = Instant::now();
        let p = m.pace(&t.id.0).expect("measured");
        assert!(at.elapsed() < ms(100), "no wait for the request");
        assert!(p.bytes_per_sec > 100_000, "the fast one's: {p:?}");
        assert!(running.await.unwrap().is_ok());
    }

    /// T8 whole: a lender that answers every `have` and stalls on every piece is asked again after
    /// each back-off, four times in all, then left alone for the run, also when its list is had;
    /// two pieces lost to one stall are one failure.
    #[tokio::test]
    async fn a_lender_that_stalls_four_times_is_left_alone() {
        let t = three();
        let (m, f, h) =
            scripted(good(&t, |_, _| Some(Reply::Late(60_000))), Waits::default()).await;
        assert!(
            m.attach(t.id.0, geometry(&t), std::slice::from_ref(&h))
                .await
        );
        let all = Some(bits(5, &[0, 1, 2, 3, 4]));
        for i in 1..=MAX_FAILS {
            let (a, b) = tokio::join!(m.want(t.id.0, 0), m.want(t.id.0, 1));
            assert!(a.is_err() && b.is_err());
            assert_eq!(asks_of(&f, 0), i as usize);
            assert_eq!(m.have(&t.id.0), Some(bits(5, &[])), "hidden");
            assert_eq!(m.stats().failed.load(Ordering::Relaxed), u64::from(i));
            if i < MAX_FAILS {
                let at = Instant::now();
                while m.have(&t.id.0) != all {
                    assert!(at.elapsed() < ms(12_000), "shown again after a have");
                    sleep(ms(50)).await;
                }
            }
        }
        m.back(&h.id);
        sleep(ms(500)).await;
        assert_eq!(m.have(&t.id.0), Some(bits(5, &[])), "left alone");
        assert_eq!(m.stand(&t.id.0), Some(Stand::Away));
        assert!(m.want(t.id.0, 0).await.is_err());
        assert_eq!(asks_of(&f, 0), MAX_FAILS as usize);
    }

    /// A lender that holds a piece by its word and says nothing when asked for it: librqbit's pipe
    /// closes within the piece's bound, so what it asked there goes to others, that is one failure
    /// however many pieces waited, and there is no pipe again while the lender is hidden.
    #[tokio::test]
    async fn silence_on_a_claimed_piece_closes_the_pipe_and_counts_once() {
        use crate::relay_peer::{handshake, HANDSHAKE_LEN};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let t = three();
        let (m, f, h) =
            scripted(good(&t, |_, _| Some(Reply::Late(60_000))), Waits::default()).await;
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        let shared = Shared::default();
        let l = crate::relay_peer::Lender::new(t.id.0, geometry(&t), m.clone(), shared).unwrap();
        let mut s = l.connect().expect("it claims pieces");
        s.write_all(&handshake(&t.id.0, &[9; 20])).await.unwrap();
        let mut hs = [0u8; HANDSHAKE_LEN];
        s.read_exact(&mut hs).await.unwrap();
        // its whole window: requests (6) for three pieces
        for i in 0..3u32 {
            let mut b = 13u32.to_be_bytes().to_vec();
            b.push(6);
            for x in [i, 0, 16384] {
                b.extend(x.to_be_bytes());
            }
            s.write_all(&b).await.unwrap();
        }
        let at = Instant::now();
        let mut said = Vec::new();
        timeout(piece_bound(16384) + ms(2_000), s.read_to_end(&mut said))
            .await
            .expect("closed within the bound")
            .unwrap();
        assert!(at.elapsed() > ms(5_000), "{:?}", at.elapsed());
        assert!(
            said.len() < 100,
            "no piece, only what it claims and keepalives"
        );
        assert!(asks_of(&f, 0) + asks_of(&f, 1) >= 2);
        assert_eq!(m.stats().failed.load(Ordering::Relaxed), 1);
        assert!(!l.is_open());
        assert!(l.connect().is_none(), "hidden");
    }

    /// A lender too busy for its first `have` of a torrent is asked again by itself, `HAVE_TRIES`
    /// times; one that answers is asked no more.
    #[tokio::test]
    async fn a_have_refused_is_asked_again_without_a_load() {
        let t = three();
        for busy in [1, u64::MAX] {
            let n = Arc::new(AtomicU64::new(0));
            let (n2, all) = (n.clone(), have_json(&t, &[0, 1, 2, 3, 4], E));
            let script: Script = Box::new(move |r, _| {
                if r.epoch != E {
                    return conflict(r.c + 1);
                }
                match n2.fetch_add(1, Ordering::Relaxed) < busy {
                    true => Reply::Plain(429, vec![]),
                    false => Reply::Sealed(200, 200, all.clone()),
                }
            });
            let (m, _f, h) = scripted(script, Waits::default()).await;
            assert!(!m.attach(t.id.0, geometry(&t), &[h]).await);
            assert_eq!(m.stand(&t.id.0), Some(Stand::Asking));
            if busy == 1 {
                let at = Instant::now();
                while !m.has_any(&t.id.0) {
                    assert!(at.elapsed() < ms(5_000));
                    sleep(ms(20)).await;
                }
                sleep(ms(HAVE_EVERY_MS * 3)).await;
                assert_eq!(n.load(Ordering::Relaxed), 2);
            } else {
                let p = m.peers.lock().unwrap().values().next().unwrap().clone();
                m.torrents.lock().unwrap().get_mut(&t.id.0).unwrap().lent[0].refused = HAVE_TRIES;
                m.ask_again(t.id.0, &p);
                sleep(ms(HAVE_EVERY_MS * 3)).await;
                assert_eq!(
                    n.load(Ordering::Relaxed),
                    2,
                    "the one already under way, no more"
                );
            }
        }
    }

    /// One that was away, left after its `have` went unanswered four times, is asked again as soon
    /// as its list is had.
    #[tokio::test]
    async fn a_lender_that_was_away_is_back_with_its_list() {
        let t = three();
        let (m, _f, h) = scripted(good(&t, |_, _| None), Waits::default()).await;
        assert!(
            m.attach(t.id.0, geometry(&t), std::slice::from_ref(&h))
                .await
        );
        let p = m.peers.lock().unwrap().values().next().unwrap().clone();
        *p.standing.lock().unwrap() = Standing {
            until: u64::MAX,
            silent: MAX_FAILS,
            hidden: true,
            fails: 1,
            nearly: false,
        };
        sleep(ms(HAVE_EVERY_MS)).await;
        m.refresh(t.id.0, &[], true).await;
        assert!(!m.has_any(&t.id.0), "left alone");
        m.back("another");
        m.back(&h.id);
        let at = Instant::now();
        while !m.has_any(&t.id.0) {
            assert!(at.elapsed() < ms(5_000));
            sleep(ms(20)).await;
        }
        assert_eq!(p.standing().fails, 1, "its failed piece still counts");
    }

    /// A lender of four torrents out of reach for a while: one silence a try, not one for each torrent;
    /// once it is left for that a play asks its list again though the last is new (once a minute), and
    /// that brings it back for all four.
    #[tokio::test]
    async fn a_lender_of_four_torrents_comes_back_after_a_short_absence() {
        let ts: Vec<T> = ["0.bin", "1.bin", "2.bin", "3.bin"]
            .into_iter()
            .map(|n| torrent(vec![f(n, 30_000)], 16384, false))
            .collect();
        let waits = Waits {
            headers: ms(400),
            ..Waits::default()
        };
        let (_m, f, h) = scripted(good(&ts[0], |_, _| None), waits).await;
        let items: Vec<String> = ts
            .iter()
            .map(|t| format!(r#"{{"infoHash":"{}"}}"#, hex(&t.id.0)))
            .collect();
        let list = format!(r#"{{"v":1,"relay":1,"torrents":[{}]}}"#, items.join(","));
        *f.list.lock().unwrap() = list.clone();
        let pull = Arc::new(Pull::with_limits(true, Scope::TestLoopback, waits));
        pull.note_list(&h.id, list.as_bytes());
        let play = |t: &T| {
            let g = (*geometry(t)).clone();
            pull.prepare(t.id.0, false, move || Some(g), vec![h.clone()])
        };
        let silenced = |n: u32| {
            assert_eq!(pull.motes().silenced(&h.id), n);
            assert_eq!(pull.motes().silenced("another"), 0);
        };
        for t in &ts {
            play(t).await;
            assert!(pull.lent(&t.id.0));
        }
        assert_eq!(f.lists.load(Ordering::Relaxed), 0, "its list is new");
        let (m, pid) = (pull.motes().clone(), h.pid.clone());
        let p = m.peers.lock().unwrap().values().next().unwrap().clone();
        f.away.store(true, Ordering::Relaxed);
        sleep(ms(HAVE_EVERY_MS)).await;
        let at = Instant::now();
        m.clone().refresh_peer(pid).await;
        assert_eq!(p.standing().silent, 1, "one absence, one silence");
        // asked again by itself after 2, 4 and 8 s
        while !p.standing().dropped() {
            assert!(at.elapsed() < ms(40_000));
            sleep(ms(50)).await;
        }
        assert!(at.elapsed() > ms(14_000), "{:?}", at.elapsed());
        silenced(1);
        play(&ts[1]).await;
        assert_eq!(f.lists.load(Ordering::Relaxed), 1, "asked, and no answer");
        // here again: not asked a second time within the minute
        f.away.store(false, Ordering::Relaxed);
        play(&ts[1]).await;
        assert_eq!(f.lists.load(Ordering::Relaxed), 1);
        assert!(!pull.lent(&ts[1].id.0));
        // the minute over
        pull.asked.lock().unwrap().clear();
        play(&ts[1]).await;
        assert_eq!(f.lists.load(Ordering::Relaxed), 2);
        let at = Instant::now();
        while !ts.iter().all(|t| pull.lent(&t.id.0)) {
            assert!(at.elapsed() < ms(10_000), "back for every torrent");
            sleep(ms(50)).await;
        }
        silenced(0);
        // the next absence waits longer, whatever it answered between, and one an hour later does not
        for (ago, n) in [(0, 2), (ABSENCE_MS - 60_000, 3), (ABSENCE_MS, 1)] {
            m.absences.lock().unwrap().get_mut(&h.id).unwrap().1 = 0;
            m.left_for_silence_at(&h.id, ago);
            p.standing.lock().unwrap().silent = MAX_FAILS;
            silenced(n);
        }
        m.forget(&h.id);
        assert!(m.absences.lock().unwrap().is_empty());
    }

    /// What was used of the lenders stays counted when librqbit drops its count (it gave the connection
    /// up) and starts it again at 0; it starts again with the torrent, and is never above all bytes.
    #[test]
    fn bytes_used_outlive_librqbits_count_of_them() {
        let p = Pull::with(true, Scope::TestLoopback);
        for (now, all, want) in [
            (None, 100, 0),
            (Some(50), 200, 50),
            (None, 220, 50),
            (None, 230, 50),
            (Some(10), 300, 60),
            (Some(40), 330, 90),
            (Some(5), 400, 95),
            // paused and started again
            (Some(7), 20, 7),
            (Some(30), 25, 25),
        ] {
            assert_eq!(p.used_of(&[1; 20], now, all), want, "{now:?} {all}");
        }
    }

    /// A torrent deleted, or out of the session with no play for a minute, is let go: nothing of it
    /// is kept and its lender is not asked about it any more.
    #[tokio::test]
    async fn a_torrent_gone_is_asked_about_no_more() {
        let t = three();
        let (m, f, h) = scripted(good(&t, |_, _| None), Waits::default()).await;
        let pull = Pull {
            motes: m.clone(),
            ..Pull::with(true, Scope::TestLoopback)
        };
        let attach = || m.attach(t.id.0, geometry(&t), std::slice::from_ref(&h));
        assert!(attach().await);
        pull.had.lock().unwrap().insert(t.id.0);
        pull.let_go_unloaded(|_| false);
        assert!(
            m.attached(&t.id.0),
            "asked lately: its load may be on its way"
        );
        let long_ago = || {
            let mut all = m.torrents.lock().unwrap();
            all.get_mut(&t.id.0).unwrap().lent[0].asked = None;
        };
        long_ago();
        pull.let_go_unloaded(|h| *h == t.id.0);
        assert!(m.attached(&t.id.0), "loaded");
        pull.let_go_unloaded(|_| false);
        assert!(!m.attached(&t.id.0) && !pull.had_lender(&t.id.0));
        let asked = seen(&f).len();
        sleep(ms(HAVE_EVERY_MS)).await;
        m.clone().refresh_peer(h.pid.clone()).await;
        assert_eq!(seen(&f).len(), asked, "nothing asked");
        // added again: as new
        assert!(attach().await);
        pull.let_go(&t.id.0);
        assert!(!m.attached(&t.id.0));
    }

    /// The bridge's own tick does that: a torrent attached and never loaded goes, one asked about just
    /// now stays.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn the_tick_lets_go_of_a_torrent_never_loaded() {
        use crate::store::{self, test_support as ts};
        let d = testkit::dir("tick-lets-go");
        std::fs::create_dir_all(d.0.join("index")).unwrap();
        let t = three();
        let (m, _f, h) = scripted(good(&t, |_, _| None), Waits::default()).await;
        let mut app = ts::test_app(&d.0, u64::MAX).await;
        Arc::get_mut(&mut app).unwrap().pull = Arc::new(Pull {
            motes: m.clone(),
            ..Pull::with(true, Scope::TestLoopback)
        });
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        store::tick(&app).await;
        assert!(m.attached(&t.id.0), "its load may be on its way");
        {
            let mut all = m.torrents.lock().unwrap();
            all.get_mut(&t.id.0).unwrap().lent[0].asked = None;
        }
        store::tick(&app).await;
        assert!(!m.attached(&t.id.0));
        app.session.stop().await;
    }

    /// Of several lenders the pace named is the slowest one's that alone holds something: one whose
    /// pieces a faster one holds too is not asked.
    #[test]
    fn the_pace_named_is_that_of_the_slowest_needed() {
        let p = |bps: u64| {
            Some(LocalPace {
                bytes_per_sec: bps,
                round_trip: ms(5),
            })
        };
        // fastest first: (rate, pieces) -> the rate named
        type L = Vec<(Option<u64>, u8)>;
        let two = || vec![(Some(9), 0xc0), (Some(1), 0x20)];
        let cases: [(L, u8, Option<u64>); 10] = [
            (vec![], 0, None),
            (vec![(Some(9), 0xe0), (Some(1), 0x40)], 0, Some(9)),
            (two(), 0, Some(1)),
            (
                vec![(Some(9), 0x80), (Some(5), 0x40), (Some(1), 0xc0)],
                0,
                Some(5),
            ),
            (vec![(Some(9), 0x80), (None, 0x40)], 0, Some(9)),
            (vec![(None, 0x80), (None, 0x40)], 0, None),
            // the piece only the slow one holds is here
            (two(), 0x20, Some(9)),
            (two(), 0xc0, Some(1)),
            // all of it, or what no lender holds
            (two(), 0xe0, Some(9)),
            (two(), 0x10, Some(1)),
        ];
        for (lent, here, want) in cases {
            let of: Vec<(Option<LocalPace>, Vec<u8>)> =
                lent.iter().map(|l| (l.0.and_then(p), vec![l.1])).collect();
            let got = slowest_needed(&of, &[here]).map(|p| p.bytes_per_sec);
            assert_eq!(got, want, "{lent:?} {here:#x}");
            if here == 0 {
                let got = slowest_needed(&of, &[]).map(|p| p.bytes_per_sec);
                assert_eq!(got, want, "not known what is here: {lent:?}");
            }
        }
    }

    /// The same through `Motes::pace`: once the piece only the slow lender holds is here, the fast
    /// one's pace is named, and forgotten with the torrent.
    #[tokio::test]
    async fn a_piece_already_here_slows_no_pace() {
        let t = three();
        let only = |all: Vec<u32>| {
            let have = have_json(&t, &all, E);
            let s: Script = Box::new(move |r, _| match r.epoch == E {
                false => conflict(r.c + 1),
                true => Reply::Sealed(200, 200, have.clone()),
            });
            s
        };
        let (_, _f1, h1) = scripted(only(vec![4]), Waits::default()).await;
        let (m, _f2, h2) = scripted(only(vec![0, 1, 2, 3]), Waits::default()).await;
        let h2 = Host {
            id: "b1b2c3d4".into(),
            pid: "p7654321".into(),
            ..h2
        };
        let (slow, fast) = (h1.pid.clone(), h2.pid.clone());
        assert!(m.attach(t.id.0, geometry(&t), &[h1, h2]).await);
        for (pid, bps) in [(&slow, 1_000), (&fast, 9_000_000)] {
            *m.peers.lock().unwrap()[pid].pace.lock().unwrap() = Some(LocalPace {
                bytes_per_sec: bps,
                round_trip: ms(5),
            });
        }
        let named = || m.pace(&t.id.0).unwrap().bytes_per_sec;
        assert_eq!(named(), 1_000, "needed for the last piece");
        let has = Arc::new(Mutex::new(Some(bits(5, &[0]))));
        let h = has.clone();
        m.set_here(t.id.0, Some(Arc::new(move || h.lock().unwrap().clone())));
        assert_eq!(named(), 1_000, "the last piece is still missing");
        *has.lock().unwrap() = Some(bits(5, &[4]));
        assert_eq!(named(), 9_000_000);
        *has.lock().unwrap() = None;
        assert_eq!(named(), 1_000, "not known (checking)");
        let pull = Pull {
            motes: m.clone(),
            ..Pull::with(true, Scope::TestLoopback)
        };
        pull.let_go(&t.id.0);
        assert!(m.here.lock().unwrap().is_empty());
    }

    /// Against the real lender: a list that lends it, then what a play sets going; a private torrent,
    /// the setting off and a torrent no list names are never asked.
    #[tokio::test]
    async fn a_torrent_is_asked_of_a_lender_only_when_allowed() {
        let d = testkit::dir("pull-wire");
        let t = three();
        let (h, _b) = lender(&d.0, &t, &[0, 1], true).await;
        let pull = patient();
        pull.note_list(&h.id, lends(&t).as_bytes());
        let g = geometry(&t);
        let gg = (*g).clone();
        pull.prepare(t.id.0, true, move || Some(gg), vec![h.clone()])
            .await;
        assert!(!pull.motes().attached(&t.id.0), "private: never asked");
        let gg = (*g).clone();
        pull.prepare(t.id.0, false, move || Some(gg), vec![h.clone()])
            .await;
        assert_eq!(pull.motes().have(&t.id.0), Some(bits(5, &[0, 1])));
        assert!(pull.lent(&t.id.0));
        let v = pull.bridge_json();
        assert_eq!((&v["on"], &v["attached"]), (&true.into(), &1.into()));
        assert_eq!(v["available"], true, "on every system");
        // another torrent no list names
        let other = torrent(vec![f("o.bin", 20_000)], 16384, false);
        let go = (*geometry(&other)).clone();
        pull.prepare(other.id.0, false, move || Some(go), vec![h.clone()])
            .await;
        assert!(!pull.motes().attached(&other.id.0));
        // the setting off: at once nothing, and nothing asked
        pull.set_on(false);
        assert_eq!(pull.motes().have(&t.id.0), None);
        let gg = (*g).clone();
        pull.prepare(t.id.0, false, move || Some(gg), vec![h]).await;
        assert!(!pull.motes().attached(&t.id.0), "off: never asked");
        assert_eq!(pull.bridge_json()["on"], false);
    }

    // ---- the proofs: a real librqbit session and a real lender (`relay_host`'s own routes, on
    // 127.0.0.1); those with a real seed or a whole `App` not on Windows (`relay_peer`'s proofs) ----

    mod proofs {
        use super::*;
        use crate::cache::torrent_bytes;
        use librqbit::api::TorrentIdOrHash;
        use librqbit::{AddTorrent, AddTorrentOptions, Api, Session};
        use std::net::SocketAddr;
        use std::path::Path;
        use std::time::Instant as Clock;

        /// The bridge's own session options, quiet.
        async fn getter(d: &Path) -> Arc<Session> {
            let mut o = crate::session_options(
                &Default::default(),
                &crate::egress::Gate::direct(&Default::default()).made(),
                d,
                false,
                None,
                250,
                None,
            );
            o.dht = None;
            o.disable_local_service_discovery = true;
            o.disable_upload = true;
            o.runtime_worker_threads = None;
            Session::new_with_opts(d.to_path_buf(), o).await.unwrap()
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

        /// As `store::follow_lenders`, for one handle.
        fn follow(
            pull: &Arc<Pull>,
            session: &Arc<Session>,
            h: &Arc<ManagedTorrent>,
        ) -> tokio::task::JoinHandle<()> {
            let (pull, session, h) = (pull.clone(), session.clone(), h.clone());
            tokio::spawn(async move {
                let (mut changed, again) = (pull.changed(), pull.again());
                loop {
                    pull.give(&session, &h, || false);
                    pull.relist();
                    tokio::select! {
                        _ = changed.changed() => {}
                        () = again.notified() => {}
                    }
                }
            })
        }

        /// This bridge's side of its pairs: the bridges that allowed it.
        #[cfg(not(windows))]
        fn paired_with(hosts: Vec<Host>) -> crate::nearby::Nearby {
            let d = crate::nearby::Data {
                bid: "aaaaaaaaaaaaaaaa".into(),
                hosts,
                ..Default::default()
            };
            crate::nearby::Nearby::new(d).unwrap().0
        }

        fn joined(p: &Pull) -> u64 {
            p.bridge_json()["joined"].as_u64().unwrap()
        }

        /// (k) A lender known only after the torrent runs joins it with no reload; the setting off
        /// ends it, on again it is back; a private torrent never gets one.
        #[tokio::test(flavor = "multi_thread")]
        async fn relay_proof_k_a_lender_joins_a_running_torrent_and_leaves_with_the_setting() {
            let root = testkit::dir("proof-k");
            let t = torrent(vec![f("a.bin", 64 * 16384)], 16384, false);
            let (bd, ad) = (root.0.join("b"), root.0.join("a"));
            for x in [&bd, &ad] {
                std::fs::create_dir_all(x).unwrap();
            }
            let (h, _b) = lender(&bd, &t, &(0..8).collect::<Vec<_>>(), true).await;
            let b_bits = testkit::held(&bd, &t).bitv;
            std::fs::write(&b_bits, bits(64, &(0..8).collect::<Vec<_>>())).unwrap();
            let pull = patient();
            pull.note_list(&h.id, lends(&t).as_bytes());
            let get = getter(&ad).await;
            let th = add(&get, &ad, &t, vec![]).await;
            let task = follow(&pull, &get, &th);
            let ask = || {
                let (g, h) = ((*geometry(&t)).clone(), h.clone());
                pull.prepare(t.id.0, false, move || Some(g), vec![h])
            };
            ask().await;
            let took = until("what it holds", Duration::from_secs(30), || {
                have(&get, &th) == 8
            })
            .await;
            assert_eq!(joined(&pull), 1);
            let here = pull.motes().here.lock().unwrap()[&t.id.0].clone();
            assert_eq!(here(), Some(bits(64, &(0..8).collect::<Vec<_>>())));
            let (all, used) = crate::peers::lender_bytes(&th).unwrap();
            assert_eq!(used, 8 * 16384);
            assert!(all >= used);
            pull.give(&get, &th, || true);
            until("private: taken off", Duration::from_secs(5), || {
                joined(&pull) == 0
            })
            .await;
            pull.give(&get, &th, || false);
            until("given again", Duration::from_secs(5), || joined(&pull) == 1).await;
            pull.set_on(false);
            until("off", Duration::from_secs(5), || joined(&pull) == 0).await;
            // on again, and the lender has the rest now
            std::fs::write(&b_bits, bits(64, &(0..64).collect::<Vec<_>>())).unwrap();
            sleep(ms(HAVE_EVERY_MS)).await;
            pull.set_on(true);
            ask().await;
            let rest = until("the rest", Duration::from_secs(60), || {
                have(&get, &th) == 64
            })
            .await;
            assert!(files_equal(&ad, &t));
            eprintln!(
                "relay_proof k: 8 pieces {took:?} after the lender was known, on a running \
                 torrent; off and on again, the other 56 in {rest:?}"
            );
            task.abort();
            get.stop().await;
        }

        /// (m) Pieces of 64 MiB from a real lender into a real librqbit session: every byte right, each
        /// piece asked once, none failed.
        #[tokio::test(flavor = "multi_thread")]
        async fn relay_proof_m_pieces_of_64_mib_come_from_a_lender() {
            let root = testkit::dir("proof-m");
            let t = torrent(vec![f("a.bin", (130 << 20) + 5)], 64 << 20, false);
            let (bd, ad) = (root.0.join("b"), root.0.join("a"));
            for x in [&bd, &ad] {
                std::fs::create_dir_all(x).unwrap();
            }
            let (h, _b) = lender(&bd, &t, &[0, 1, 2], true).await;
            let pull = patient();
            let list = lends(&t).replace(r#""relay":1"#, r#""relay":1,"relayPiece":67108864"#);
            pull.note_list(&h.id, list.as_bytes());
            let get = getter(&ad).await;
            let th = add(&get, &ad, &t, vec![]).await;
            let task = follow(&pull, &get, &th);
            let g = (*geometry(&t)).clone();
            pull.prepare(t.id.0, false, move || Some(g), vec![h]).await;
            let took = until("whole", Duration::from_secs(180), || have(&get, &th) == 3).await;
            assert!(files_equal(&ad, &t));
            let s = pull.motes().stats();
            let n = |a: &AtomicU64| a.load(Ordering::Relaxed);
            assert_eq!((n(&s.pieces), n(&s.failed)), (3, 0));
            eprintln!(
                "relay_proof m: 130 MiB in pieces of 64 MiB in {took:?}, pace {:?}",
                pull.motes().pace(&t.id.0)
            );
            task.abort();
            get.stop().await;
        }

        /// (l) Through the bridge's own `add_stored`, `follow_lenders` and delete: a lender known
        /// before the load is set by the load itself, a deleted torrent is let go, and added again
        /// it gets the lender once that is known.
        #[cfg(not(windows))]
        #[tokio::test(flavor = "multi_thread")]
        async fn relay_proof_l_the_bridges_own_load_follow_and_delete() {
            use crate::store::{self, test_support as ts};
            use tokio::io::AsyncReadExt;
            let root = testkit::dir("proof-l");
            let t = torrent(vec![f("a.bin", 24 * 16384)], 16384, false);
            let (bd, ad) = (root.0.join("b"), root.0.join("a"));
            std::fs::create_dir_all(&bd).unwrap();
            std::fs::create_dir_all(ad.join("index")).unwrap();
            let (h, _b) = lender(&bd, &t, &(0..24).collect::<Vec<_>>(), true).await;
            let pull = patient();
            pull.note_list(&h.id, lends(&t).as_bytes());
            let mut app = ts::test_app(&ad, u64::MAX).await;
            Arc::get_mut(&mut app).unwrap().pull = pull.clone();
            let ask = || {
                let (g, h) = ((*geometry(&t)).clone(), h.clone());
                pull.prepare(t.id.0, false, move || Some(g), vec![h])
            };
            let film = |th: Arc<ManagedTorrent>| async move {
                let mut r = store::preroll::open_stream(th, 0).await.unwrap();
                let mut out = Vec::new();
                timeout(Duration::from_secs(60), r.read_to_end(&mut out))
                    .await
                    .expect("the film from the lender alone")
                    .unwrap();
                out
            };
            ask().await;
            // nothing follows the lenders yet: only the load can have set it
            let th = ts::test_register(&app, &t.info).await;
            assert!(pull.given.lock().unwrap().contains_key(&t.id.0));
            assert!(film(th).await == t.data);
            let follows = tokio::spawn(store::follow_lenders(app.clone()));
            let hx = hex(&t.id.0);
            let gone = store::forget(&app, &hx, None).await;
            assert!(gone.is_ok());
            assert!(!pull.motes().attached(&t.id.0) && !pull.had_lender(&t.id.0));
            assert!(pull.given.lock().unwrap().is_empty());
            until("left", Duration::from_secs(5), || joined(&pull) == 0).await;
            let th = ts::test_register(&app, &t.info).await;
            assert!(!pull.had_lender(&t.id.0), "none known now");
            ask().await;
            until("followed", Duration::from_secs(5), || {
                pull.had_lender(&t.id.0)
            })
            .await;
            assert!(film(th).await == t.data);
            eprintln!("relay_proof l: set by the load, let go by the delete, followed after");
            follows.abort();
            app.session.stop().await;
        }

        /// A TV that asks for more after a long pause, with every page closed for longer than
        /// `PAGE_TIMEOUT_SECS`: what is missing is fetched for it all the same, and it counts as contact
        /// only while it waits.
        #[cfg(not(windows))]
        #[tokio::test(flavor = "multi_thread")]
        async fn a_renderer_gets_missing_data_with_no_page_in_touch() {
            use crate::store::{self, test_support as ts};
            use axum::extract::{ConnectInfo, Path as UrlPath, State};
            let root = testkit::dir("tv-alone");
            let t = torrent(vec![f("a.bin", 24 * 16384)], 16384, false);
            let (bd, ad) = (root.0.join("b"), root.0.join("a"));
            std::fs::create_dir_all(&bd).unwrap();
            std::fs::create_dir_all(ad.join("index")).unwrap();
            let (h, _b) = lender(&bd, &t, &(0..24).collect::<Vec<_>>(), true).await;
            let pull = patient();
            pull.note_list(&h.id, lends(&t).as_bytes());
            let mut app = ts::test_app(&ad, u64::MAX).await;
            {
                let a = Arc::get_mut(&mut app).unwrap();
                (a.pull, a.lan, a.port) = (pull.clone(), true, 8787);
            }
            // the bridge's own hosts: a load asks them (`prepare_load`)
            let hosts = vec![h.clone()];
            Arc::get_mut(&mut app).unwrap().nearby = Some(Mutex::new(paired_with(hosts)));
            let g = (*geometry(&t)).clone();
            pull.prepare(t.id.0, false, move || Some(g), vec![h]).await;
            let th = ts::test_register(&app, &t.info).await;
            let id = crate::tickets::new_id().unwrap();
            let now = crate::library::now_ms();
            let hx = hex(&t.id.0);
            app.tickets.lock().unwrap().issue(id.clone(), &hx, 0, now);
            assert_eq!(app.seen.load(Ordering::Relaxed), 0, "no page");
            let ticks = {
                let app = app.clone();
                tokio::spawn(async move {
                    loop {
                        store::tick(&app).await;
                        sleep(ms(300)).await;
                    }
                })
            };
            let headers = [(
                axum::http::header::HOST,
                axum::http::HeaderValue::from_static("192.168.0.2:8787"),
            )];
            let res = crate::api::ticket_stream(
                State(app.clone()),
                ConnectInfo(SocketAddr::from(([192, 168, 0, 9], 40000))),
                UrlPath((id, "a.bin".into())),
                headers.into_iter().collect(),
            )
            .await;
            assert_eq!(res.status(), 200);
            let body = axum::body::to_bytes(res.into_body(), usize::MAX);
            let got = timeout(Duration::from_secs(30), body).await;
            let run = (th.is_paused(), th.only_files());
            let got = got.unwrap_or_else(|_| panic!("nothing came: paused, selected {run:?}"));
            assert!(got.unwrap() == t.data);
            ts::assert_no_tracker_asked(&app);
            ticks.abort();
            app.session.stop().await;
        }

        /// A file is whole, so librqbit let the lender go. A play of another file then, and a look into
        /// a third that nothing selects (`?peek=1`), still reach the lender.
        #[cfg(not(windows))]
        #[tokio::test(flavor = "multi_thread")]
        async fn a_read_beside_a_finished_file_reaches_the_lender() {
            use crate::store::test_support as ts;
            use axum::extract::{Path as UrlPath, Query, State};
            let root = testkit::dir("beside-finished");
            const N: usize = 8 * 16384;
            let files = vec![f("a.bin", N), f("b.bin", N), f("c.bin", N)];
            let t = torrent(files, 16384, false);
            let (bd, ad) = (root.0.join("b"), root.0.join("a"));
            std::fs::create_dir_all(&bd).unwrap();
            std::fs::create_dir_all(ad.join("index")).unwrap();
            let (h, _b) = lender(&bd, &t, &(0..24).collect::<Vec<_>>(), true).await;
            let pull = patient();
            pull.note_list(&h.id, lends(&t).as_bytes());
            let mut app = ts::test_app(&ad, u64::MAX).await;
            Arc::get_mut(&mut app).unwrap().pull = pull.clone();
            // the bridge's own hosts: a load asks them (`prepare_load`)
            let hosts = vec![h.clone()];
            Arc::get_mut(&mut app).unwrap().nearby = Some(Mutex::new(paired_with(hosts)));
            let g = (*geometry(&t)).clone();
            pull.prepare(t.id.0, false, move || Some(g), vec![h]).await;
            let th = ts::test_register(&app, &t.info).await;
            for (i, peek) in [(0, false), (1, false), (2, true)] {
                app.seen.store(crate::api::now(), Ordering::Relaxed);
                // as if the last play were long over: a look into a file waits for that
                *app.pressure.lock().unwrap() = Default::default();
                app.level.send_replace(Default::default());
                let q = peek.then(|| ("peek".to_string(), "1".to_string()));
                let res = crate::api::file(
                    State(app.clone()),
                    UrlPath((String::new(), hex(&t.id.0), i)),
                    Query(q.into_iter().collect()),
                    Default::default(),
                )
                .await;
                assert_eq!(res.status(), 200, "file {i}");
                let body = axum::body::to_bytes(res.into_body(), usize::MAX);
                let got = timeout(Duration::from_secs(30), body).await;
                let got = got.unwrap_or_else(|_| panic!("file {i}: nothing came"));
                assert!(got.unwrap() == t.data[i * N..(i + 1) * N], "file {i}");
                until("let go", Duration::from_secs(30), || joined(&pull) == 0).await;
            }
            let selected = th.only_files().expect("never every file");
            assert!(!selected.contains(&2), "the look selected nothing");
            ts::assert_no_tracker_asked(&app);
            app.session.stop().await;
        }

        #[cfg(not(windows))]
        mod seeded {
            use super::*;
            use librqbit::limits::LimitsConfig;
            use librqbit::{ListenerMode, ListenerOptions, SessionOptions};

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

            /// How the lender ends in proof i.
            #[derive(Clone, Copy, Debug, PartialEq)]
            enum Ends {
                Never,
                /// Its computer goes away.
                Gone,
                /// `fromMotes` turned off here.
                Off,
                /// The bridge that lends taken away here.
                TakenAway,
                /// Its owner no longer lets this bridge play from it.
                Revoked,
            }

            /// (i) End to end: bridge A (a real session, its lenders through `Pull`) plays a file, read
            /// from its start as a player does, beside a real seed. The lender holds only that file and
            /// the seed only another: A gets both. Then both hold all, the seed at 1 MiB/s, and the
            /// lender goes mid-film in each way it can: the film is read to its end from the seed.
            #[tokio::test(flavor = "multi_thread")]
            async fn relay_proof_i_a_film_plays_on_when_the_lender_ends() {
                use tokio::io::AsyncReadExt;
                const N: usize = 32 * 16384;
                for ends in [
                    Ends::Never,
                    Ends::Gone,
                    Ends::Off,
                    Ends::TakenAway,
                    Ends::Revoked,
                ] {
                    let all = ends != Ends::Never;
                    let root = testkit::dir(&format!("proof-i-{ends:?}"));
                    let len = if all { 16 * N } else { N };
                    let t = torrent(vec![f("a.bin", len), f("b.bin", N)], 16384, false);
                    let pieces = geometry(&t).pieces();
                    let (bd, sd, ad) = (root.0.join("b"), root.0.join("seed"), root.0.join("a"));
                    for x in [&bd, &sd, &ad] {
                        std::fs::create_dir_all(x).unwrap();
                    }
                    let held: Vec<u32> = (0..if all { pieces } else { 32 }).collect();
                    let (h, b) = lender(&bd, &t, &held, true).await;
                    // the same lender behind a listener that can be stopped
                    let (port, stop) = testkit::serve_stoppable(b.clone()).await;
                    let h = Host { port, ..h };
                    let (on_disk, bps) = if all {
                        (&[0, 1][..], Some(1 << 20))
                    } else {
                        (&[1][..], None)
                    };
                    let (seed, seed_at) = seeder(&sd, &t, on_disk, bps).await;
                    let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
                    pull.note_list(&h.id, lends(&t).as_bytes());
                    let get = getter(&ad).await;
                    let th = add(&get, &ad, &t, vec![seed_at]).await;
                    let task = follow(&pull, &get, &th);
                    // the player: the whole file in order, and its longest wait
                    let film = t.data[..len].to_vec();
                    let mut r = crate::store::preroll::open_stream(th.clone(), 0)
                        .await
                        .unwrap();
                    let player = tokio::spawn(async move {
                        let (mut at, mut longest) = (0, Duration::ZERO);
                        let mut buf = vec![0u8; 65_536];
                        while at < film.len() {
                            let t0 = Clock::now();
                            let n = r.read(&mut buf).await.unwrap();
                            longest = longest.max(t0.elapsed());
                            assert!(n > 0 && buf[..n] == film[at..at + n], "at {at}");
                            at += n;
                        }
                        longest
                    });
                    let g = (*geometry(&t)).clone();
                    let _ = pull.prepare_since(
                        t.id.0,
                        false,
                        move || Some(g),
                        vec![h.clone()],
                        pull.generation(),
                    );
                    let (mut at_end, mut first) = (0, Duration::ZERO);
                    if all {
                        until("joined", Duration::from_secs(10), || joined(&pull) == 1).await;
                        // one of B's pieces used by librqbit: what it asked of B first a stranger
                        // may bring sooner
                        first = until("a piece of B's used", Duration::from_secs(30), || {
                            crate::peers::lender_bytes(&th).is_some_and(|b| b.1 > 0)
                        })
                        .await;
                        assert!(!player.is_finished(), "mid-film");
                        match ends {
                            Ends::Never => {}
                            Ends::Gone => stop.abort(),
                            Ends::Off => pull.set_on(false),
                            Ends::TakenAway => pull.forget_host(&h.id),
                            Ends::Revoked => {
                                let ok = b
                                    .nearby
                                    .lock()
                                    .unwrap()
                                    .set_stream(&h.pid, false, |_| Ok::<_, ()>(()));
                                assert_eq!(ok, Ok(true));
                                b.lender.forget(&h.pid);
                            }
                        }
                        until("no lender", Duration::from_secs(10), || joined(&pull) == 0).await;
                        if let Ends::Revoked = ends {
                            // its list was not read again: the word is from its refusal alone
                            until("why", Duration::from_secs(10), || {
                                let j = pull.torrent_json(&t.id.0, || false, || None);
                                j["why"] == "not-allowed"
                            })
                            .await;
                        }
                        at_end = have(&get, &th);
                        assert!(at_end < pieces as usize, "mid-film");
                    }
                    let longest = timeout(Duration::from_secs(120), player)
                        .await
                        .expect("played to its end")
                        .unwrap();
                    let whole = || have(&get, &th) == pieces as usize;
                    until("whole", Duration::from_secs(60), whole).await;
                    assert!(files_equal(&ad, &t), "the files are the torrent's");
                    let (_, used) = crate::peers::lender_bytes(&th).unwrap();
                    eprintln!(
                        "relay_proof i: {ends:?}: {used} of {} bytes from the lender, the first {first:?} \
                         after it joined; {at_end} of {pieces} pieces when it was gone; the player's longest wait {longest:?}; \
                         failed {}",
                        t.data.len(),
                        pull.motes().stats().failed.load(Ordering::Relaxed)
                    );
                    assert!(used > 0 && used < t.data.len() as u64, "both gave: {used}");
                    assert!(longest < Duration::from_secs(10), "{longest:?}");
                    if !all {
                        assert_eq!(used, N as u64, "what only B holds");
                        assert_eq!(pull.motes().stats().failed.load(Ordering::Relaxed), 0);
                    }
                    task.abort();
                    get.stop().await;
                    seed.stop().await;
                }
            }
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
            pull.motes().want(t.id.0, 0).await.is_err(),
            "nothing asked of it"
        );
        assert_eq!(used(&b), uses, "no request reached it");
        // its list is forgotten too: prepared again, it is not a lender until it lists again
        let g = (*geometry(&t)).clone();
        pull.prepare(t.id.0, false, move || Some(g), vec![]).await;
        assert!(!pull.motes().attached(&t.id.0), "no bridge left: let go");
    }

    /// A list that cannot be had is not asked again for 1, 5, then 15 minutes (`list_backoff`); one
    /// asked and not yet answered is not asked again for another torrent; and no play waits for it.
    #[tokio::test]
    async fn a_bridge_that_is_away_is_asked_once_and_waited_for_never() {
        assert_eq!(list_backoff(1), 60_000);
        assert_eq!(list_backoff(2), 5 * 60_000);
        assert_eq!(list_backoff(3), 15 * 60_000);
        assert_eq!(list_backoff(9), 15 * 60_000);
        assert_eq!(list_backoff(0), 60_000);
        // Rule 9, `list_due`: each of its three waits alone, then those of a lender left for its silence
        let now = 100_000_000;
        let (minute, fresh) = (LIST_EVERY_MS, LIST_FRESH_MS);
        let ago = |ms: u64| Some(now - ms);
        for (known, asked, failed, silenced, want, why) in [
            (None, None, None, 0, true, "never asked"),
            (ago(fresh - 1), None, None, 0, false, "fresh"),
            (ago(fresh), None, None, 0, true, "old"),
            (None, ago(minute - 1), None, 0, false, "asked lately"),
            (None, ago(minute), None, 0, true, "a minute ago"),
            (None, ago(minute), Some((1, now + 1)), 0, false, "failed"),
            (None, None, Some((2, now)), 0, true, "its wait is over"),
            // a first absence: only the minute counts, also while its list fails
            (ago(1), ago(minute - 1), None, 1, false, "within it"),
            (ago(1), ago(minute), None, 1, true, "after it"),
            (ago(1), ago(minute), Some((4, now + 1)), 1, true, "not had"),
            (None, ago(minute), Some((5, now + 1)), 1, false, "spoilt"),
            (None, ago(minute), Some((5, now)), 1, true, "waited out"),
            // repeated ones
            (ago(1), ago(minute), None, 2, false, "a second"),
            (ago(1), ago(5 * minute - 1), None, 2, false, "a second"),
            (ago(1), ago(5 * minute), None, 2, true, "5 minutes"),
            (ago(1), ago(15 * minute - 1), None, 3, false, "a third"),
            (ago(1), ago(15 * minute), None, 9, true, "15 at most"),
        ] {
            let got = list_due(known, asked, failed, silenced, now);
            assert_eq!(got, want, "{why}: {silenced}");
            // the log's wait is this one, to the millisecond
            let at = list_at(known, asked, failed, silenced);
            assert!(list_due(known, asked, failed, silenced, at), "{why}");
            assert!(at == 0 || !list_due(known, asked, failed, silenced, at - 1));
        }
        let t = three();
        let other = torrent(vec![f("o.bin", 20_000)], 16384, false);
        // a bridge that holds the connection without a word
        let (port, n) = counting(true).await;
        let silent = host("127.0.0.1", None, port, "p1234567", [7; 32]);
        let pull = Arc::new(Pull::with(true, Scope::TestLoopback));
        let play = |t: &T| {
            let g = (*geometry(t)).clone();
            let (since, all) = (pull.generation(), vec![silent.clone()]);
            pull.prepare_since(t.id.0, false, move || Some(g), all, since)
        };
        let at = Instant::now();
        assert!(play(&t).is_some());
        sleep(ms(300)).await;
        assert!(play(&t).is_none(), "one at a time (a seek)");
        // another torrent: its list is still being asked, not asked again
        let other = play(&other).expect("asked on its own");
        other.await.unwrap();
        assert!(at.elapsed() < ms(2_000), "{:?}", at.elapsed());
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

    // ---- from the review of #87 ----

    fn asks_of(f: &Fake, i: u32) -> usize {
        seen(f)
            .iter()
            .filter(|(r, _)| r.ask == Ask::Piece(i))
            .count()
    }

    /// A lender that accepts and never answers in time is counted as failed: hidden, backed off, and
    /// not asked again at once.
    #[tokio::test]
    async fn a_lender_that_stalls_is_counted_failed_within_its_bound() {
        let t = three();
        let (m, f, h) = scripted(
            good(&t, |_, i| (i == 0).then_some(Reply::Late(20_000))),
            Waits::default(),
        )
        .await;
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        let len = geometry(&t).len_of(0).unwrap();
        let bound = piece_timeout(len);
        let at = Instant::now();
        let r = timeout(bound, m.want(t.id.0, 0)).await;
        assert!(matches!(r, Ok(Err(_))), "Motes gave up first: {r:?}");
        assert!(at.elapsed() < bound && at.elapsed() >= piece_bound(len) - ms(100));
        assert_eq!(m.stats().failed.load(Ordering::Relaxed), 1);
        assert_eq!(
            m.have(&t.id.0),
            Some(bits(5, &[])),
            "hidden until a have answers"
        );
        let before = asks_of(&f, 0);
        assert!(m.want(t.id.0, 0).await.is_err());
        assert_eq!(asks_of(&f, 0), before, "not asked again at once");
    }

    // ---- pieces over 16 MiB ----

    const LARGE: usize = 17 << 20;

    /// Two large pieces and a last one of 5 bytes.
    fn big() -> T {
        torrent(vec![f("big.bin", 2 * LARGE + 5)], LARGE as u64, false)
    }

    fn large_within(ms: u64) -> Waits {
        Waits {
            large: Some(Duration::from_millis(ms)),
            ..Waits::default()
        }
    }

    /// What 64 MiB has to come in, and what a request for a large piece out of time says of its path. A
    /// small piece is never judged by it and has the bound it had.
    #[test]
    fn a_path_is_too_slow_by_what_came_and_only_for_a_large_piece() {
        let s = Duration::from_secs;
        for (len, want) in [
            (16 << 10, 6),
            (2 << 20, 6),
            (16 << 20, 48),
            ((16 << 20) + 1, 60),
            (64 << 20, 60),
        ] {
            assert_eq!(piece_bound(len), s(want), "{len}");
        }
        let (big, half) = (64u64 << 20, 32u64 << 20);
        for (came, len, over, since, had, want, why) in [
            (half, big, 55, 0, 60, true, "half in its whole time"),
            (big - 1, big, 55, 0, 60, true, "all but a byte"),
            (1, big, 1, 0, 60, true, "begun late"),
            (0, big, 0, 0, 60, false, "nothing came: a stall"),
            (half, big, 55, 7, 60, false, "it stopped coming: a stall"),
            (
                half,
                big,
                25,
                0,
                30,
                false,
                "busy before: in 60 s it would do",
            ),
            (
                half / 2,
                big,
                25,
                0,
                30,
                true,
                "busy before, and too slow as well",
            ),
            (8 << 20, 16 << 20, 48, 0, 60, false, "a small piece"),
        ] {
            let got = too_slow((came, len), (s(over), s(since)), (s(had), s(60)));
            assert_eq!(got, want, "{why}");
        }
    }

    /// A lender whose path is too slow for a large piece: found out with one request, though two pieces
    /// were wanted; not a failure; not asked for that size again, also once its `have` answers; its
    /// pieces are not announced, so the swarm has them at once; and small pieces come from it as before.
    #[tokio::test]
    async fn a_lender_too_slow_for_large_pieces_still_gives_small_ones() {
        let (t, small) = (big(), three());
        let of_small = tid(&[7; 32], &small.id);
        let data = t.data[..LARGE].to_vec();
        let slow = good(&t, move |_, i| {
            (i < 2).then(|| Reply::Drip(64 << 10, data.clone()))
        });
        let fast = good(&small, |_, _| None);
        let script: Script = Box::new(move |r, k| match r.tid == of_small {
            true => fast(r, k),
            false => slow(r, k),
        });
        let (m, f, h) = scripted(script, large_within(6_000)).await;
        let hosts = [h];
        assert!(m.attach(t.id.0, geometry(&t), &hosts).await);
        assert!(m.attach(small.id.0, geometry(&small), &hosts).await);
        let (a, b) = tokio::join!(m.want(t.id.0, 0), m.want(t.id.0, 1));
        assert!(a.is_err() && b.is_err());
        assert_eq!(asks_of(&f, 0) + asks_of(&f, 1), 1, "one at a time");
        assert_eq!(m.stats().failed.load(Ordering::Relaxed), 0);
        assert_eq!(m.have(&t.id.0), Some(bits(3, &[])));
        assert_eq!(
            (m.stand(&t.id.0), m.pace(&t.id.0)),
            (Some(Stand::TooSlow), None)
        );
        sleep(ms(HAVE_EVERY_MS)).await;
        assert!(!m.attach(t.id.0, geometry(&t), &hosts).await, "asked again");
        assert_eq!(m.want(t.id.0, 0).await, Err("no Mote holds it".into()));
        assert_eq!(
            asks_of(&f, 0) + asks_of(&f, 1),
            1,
            "never again in this run"
        );
        assert_eq!(m.stand(&small.id.0), Some(Stand::Holds));
        for i in 0..5 {
            let p = m.want(small.id.0, i).await.unwrap();
            assert_eq!(p, testkit::piece_of(&small, i as usize));
        }
    }

    /// One that stops in the middle of a large piece has failed, as with any piece: nothing is said of
    /// its path.
    #[tokio::test]
    async fn a_lender_that_stalls_on_a_large_piece_has_failed() {
        let t = big();
        let data = t.data[..LARGE].to_vec();
        let script = good(&t, move |_, i| {
            (i == 0).then(|| Reply::Crumb(1 << 20, data.clone()))
        });
        let (m, _f, h) = scripted(script, large_within(4_000)).await;
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        assert!(m.want(t.id.0, 0).await.is_err());
        assert_eq!(m.stats().failed.load(Ordering::Relaxed), 1);
        assert_eq!(m.stand(&t.id.0), Some(Stand::Away));
        let at = Instant::now();
        while m.stand(&t.id.0) != Some(Stand::Holds) {
            assert!(at.elapsed() < ms(12_000), "shown again after a have");
            sleep(ms(50)).await;
        }
        assert!(m.want(t.id.0, 1).await.unwrap() == t.data[LARGE..2 * LARGE]);
    }

    /// librqbit gives a large piece up for a faster peer: a path too slow for it is known from then on,
    /// if it had half of its time. Sooner nothing is said.
    #[tokio::test]
    async fn a_large_piece_given_up_late_says_that_its_path_is_too_slow() {
        let t = big();
        let data = t.data[..LARGE].to_vec();
        let script = good(&t, move |_, _| Some(Reply::Drip(64 << 10, data.clone())));
        let (m, f, h) = scripted(script, large_within(6_000)).await;
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        for (after, want) in [(1_000, Stand::Holds), (3_500, Stand::TooSlow)] {
            let (m2, id) = (m.clone(), t.id.0);
            let job = tokio::spawn(async move { m2.want(id, 0).await });
            sleep(ms(after)).await;
            job.abort();
            assert!(job.await.unwrap_err().is_cancelled());
            assert_eq!(m.stand(&t.id.0), Some(want), "after {after} ms");
        }
        assert_eq!(asks_of(&f, 0), 2);
        assert_eq!(m.stats().failed.load(Ordering::Relaxed), 0);
    }

    /// A 503 at once: no place or no room, asked again after its wait. One after the lender's whole time
    /// for a read: it cannot read such a piece in it, and is not made to try again.
    #[tokio::test]
    async fn a_lender_that_cannot_read_a_large_piece_in_time_is_not_asked_again() {
        let t = big();
        for (after, within, asks, want) in [
            (0, 5_000, 2, Stand::Holds),
            (10_200, 30_000, 1, Stand::TooSlow),
        ] {
            let script = good(&t, move |_, _| Some(Reply::PlainAfter(after, 503)));
            let (m, f, h) = scripted(script, large_within(within)).await;
            assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
            assert!(m.want(t.id.0, 0).await.is_err());
            assert_eq!(asks_of(&f, 0), asks, "{after}");
            assert_eq!(m.stand(&t.id.0), Some(want), "{after}");
            assert_eq!(m.stats().failed.load(Ordering::Relaxed), 0);
        }
    }

    /// Old and new together: a bridge whose list does not say how large a piece it lends is never asked
    /// for a large one, and the word is `too-big`; once its list says so, it is asked at the next load.
    #[tokio::test]
    async fn a_lender_from_before_is_never_asked_for_a_large_piece() {
        let d = testkit::dir("pull-size");
        let t = big();
        let (h, b) = lender(&d.0, &t, &[0, 1, 2], true).await;
        let pull = patient();
        let (old, g) = (lends(&t), (*geometry(&t)).clone());
        let says = |n: u64| old.replace(r#""relay":1"#, &format!(r#""relay":1,"relayPiece":{n}"#));
        assert_ne!(says(1), old);
        let word = || pull.torrent_json(&t.id.0, || false, || None)["why"].clone();
        let load = || {
            let (g, h) = (g.clone(), h.clone());
            pull.prepare(t.id.0, false, move || Some(g), vec![h])
        };
        for list in [old.clone(), says(16 << 20)] {
            pull.note_list(&h.id, list.as_bytes());
            load().await;
            assert_eq!(word(), "too-big");
            assert_eq!(used(&b), serde_json::Value::Null, "not even what it holds");
        }
        pull.note_list(&h.id, says(64 << 20).as_bytes());
        assert_eq!(word(), serde_json::Value::Null, "the next load asks");
        load().await;
        assert!(pull.lent(&t.id.0));
        assert_eq!(word(), serde_json::Value::Null);
        assert!(pull.motes().want(t.id.0, 0).await.unwrap() == t.data[..LARGE]);
        // it went back to an older one
        pull.note_list(&h.id, old.as_bytes());
        load().await;
        assert!(!pull.motes().attached(&t.id.0));
        assert_eq!(word(), "too-big");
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
            assert_eq!(m.want(t.id.0, 1).await.unwrap(), testkit::piece_of(&t, 1));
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
        assert!(m.want(t.id.0, 1).await.is_err());
        assert!(at.elapsed() <= bound);
        assert!(asks_of(&f, 1) >= 2, "asked again after each wait");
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
        let (path, begun) = (AtomicU64::new(0), AtomicBool::new(false));
        let come = Come::new(&begun);
        let get = |url: String, cap, h, b| {
            let send = async move {
                let c = crate::remotes::client()?;
                let r = c.get(url).send().await;
                r.map_err(|_| RelayErr::Unreachable)
            };
            get(send, cap, h, b, &path, &come)
        };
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
            assert!(m.want(t.id.0, 0).await.is_ok());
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
        assert!(m.want(t.id.0, 4).await.is_ok());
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
        let r = timeout(piece_timeout(len), m.want(t.id.0, 1)).await;
        assert!(matches!(r, Ok(Err(_))), "given up: {r:?}");
        // asked at 0, 1.45 and 2.9 s; not at 4.35 s, with less than half the bound left
        assert!(
            at.elapsed() < piece_bound(len) - ms(500),
            "{:?}",
            at.elapsed()
        );
        assert!(
            (2..=3).contains(&asks_of(&f, 1)),
            "asked again after each wait"
        );
        assert_eq!(m.stats().failed.load(Ordering::Relaxed), 0);
        assert_eq!(
            m.have(&t.id.0),
            Some(bits(5, &[0, 1, 2, 3, 4])),
            "still shown"
        );
        assert!(m.want(t.id.0, 0).await.is_ok(), "and asked again");
    }

    /// What the last request for a piece got when time ran out -> counted or not. A lender that did
    /// what counts for every piece would hold each up to its bound for ever; one merely busy or slow is
    /// not left for it.
    #[tokio::test]
    async fn what_a_request_out_of_time_got_decides_whether_it_counts() {
        let len = 16384u64;
        for (whole, came, want) in [
            // the piece's whole bound: nothing excuses it
            (true, 0, true),
            (true, len, true),
            // after a 429 or 503
            (false, 0, true),
            (false, 1, true),
            (false, len / 2 - 1, true),
            (false, len / 2, false),
            (false, len, false),
        ] {
            assert_eq!(late_counts(whole, came, len), want, "{whole} {came}");
        }
        assert!(late_counts(false, 0, 1) && !late_counts(false, 1, 1));
        // over the wire: the first answer, the one after it, and that one's place in the table
        let t = three();
        let data = testkit::piece_of(&t, 1).to_vec();
        let crumb = |n: usize| Reply::Crumb(n, data.clone());
        type Case = (Option<u16>, Reply, u64, &'static str);
        let cases: Vec<Case> = vec![
            (None, crumb(16000), 1, "slow with the whole bound"),
            (Some(503), Reply::Late(20_000), 1, "busy, then silence"),
            (Some(429), Reply::PlainAfter(20_000, 429), 1, "the same"),
            (Some(503), crumb(1), 1, "busy, then one byte"),
            (Some(503), crumb(8000), 1, "less than half"),
            (Some(503), crumb(8300), 0, "half"),
            (Some(503), Reply::Plain(503, vec![]), 0, "refused again"),
        ];
        let mut runs = tokio::task::JoinSet::new();
        for (first, then, failed, why) in cases {
            let (g, id) = (geometry(&t), t.id.0);
            let then = Mutex::new(Some(then));
            let n = Arc::new(AtomicU64::new(0));
            let n2 = n.clone();
            let script = good(&t, move |_, i| {
                (i == 1).then(|| match (n2.fetch_add(1, Ordering::Relaxed), first) {
                    (0, Some(code)) => Reply::Plain(code, vec![]),
                    _ => then
                        .lock()
                        .unwrap()
                        .take()
                        .unwrap_or(Reply::Plain(503, vec![])),
                })
            });
            runs.spawn(async move {
                let (m, _f, h) = scripted(script, Waits::default()).await;
                assert!(m.attach(id, g, &[h]).await);
                assert!(m.want(id, 1).await.is_err(), "{why}");
                assert!(n.load(Ordering::Relaxed) > u64::from(first.is_some()));
                assert_eq!(m.stats().failed.load(Ordering::Relaxed), failed, "{why}");
                let shown = m.have(&id) == Some(bits(5, &[0, 1, 2, 3, 4]));
                assert_eq!(shown, failed == 0, "{why}");
            });
        }
        while let Some(r) = runs.join_next().await {
            r.unwrap();
        }
    }

    /// One that says busy and then always brings just over half of a piece gives none, yet none of
    /// those counted: the second in a row does, and each after it, until a piece comes.
    #[tokio::test]
    async fn bringing_half_again_and_again_counts_as_failed() {
        let t = three();
        let data = testkit::piece_of(&t, 1).to_vec();
        let n = AtomicU64::new(0);
        let script = good(&t, move |_, i| {
            (i == 1).then(|| match n.fetch_add(1, Ordering::Relaxed) % 2 {
                0 => Reply::Plain(503, vec![]),
                _ => Reply::Crumb(8300, data.clone()),
            })
        });
        let (m, _f, h) = scripted(script, Waits::default()).await;
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        let failed = || m.stats().failed.load(Ordering::Relaxed);
        assert!(m.want(t.id.0, 1).await.is_err());
        assert_eq!(failed(), 0, "once is excused");
        assert!(m.want(t.id.0, 0).await.is_ok(), "a piece between");
        assert!(m.want(t.id.0, 1).await.is_err());
        assert_eq!(failed(), 0, "the first again");
        assert!(m.want(t.id.0, 1).await.is_err());
        assert_eq!(failed(), 1, "the second in a row");
        assert_ne!(m.have(&t.id.0), Some(bits(5, &[0, 1, 2, 3, 4])), "hidden");
    }

    /// In a row is what it says: a piece that comes while one is late ends the row, and two late in one
    /// stall are one, excused or counted.
    #[tokio::test]
    async fn late_in_a_row_goes_by_what_came_meanwhile() {
        let t = three();
        let id = t.id.0;
        let data = [1, 2].map(|i| testkit::piece_of(&t, i).to_vec());
        let n = [1, 2].map(|_| AtomicU64::new(0));
        let script = good(&t, move |_, i| {
            let k = (i as usize).checked_sub(1).filter(|k| *k < 2)?;
            Some(match n[k].fetch_add(1, Ordering::Relaxed) % 2 {
                0 => Reply::Plain(503, vec![]),
                _ => Reply::Crumb(8300, data[k].clone()),
            })
        });
        let (m, _f, h) = scripted(script, Waits::default()).await;
        assert!(m.attach(id, geometry(&t), &[h]).await);
        let failed = || m.stats().failed.load(Ordering::Relaxed);
        let nearly = || {
            let p = m.peers.lock().unwrap().values().next().unwrap().clone();
            p.standing().nearly
        };
        assert!(m.want(id, 1).await.is_err());
        assert_eq!((failed(), nearly()), (0, true));
        // a good piece while the second is late
        let good = async {
            sleep(ms(3_500)).await;
            assert!(m.want(id, 0).await.is_ok());
            assert!(!nearly(), "the row ended");
        };
        let (late, ()) = tokio::join!(m.want(id, 1), good);
        assert!(late.is_err());
        assert_eq!((failed(), nearly()), (0, true), "the first after a piece");
        assert!(m.want(id, 0).await.is_ok());
        let (a, b) = tokio::join!(m.want(id, 1), m.want(id, 2));
        assert!(a.is_err() && b.is_err());
        assert_eq!((failed(), nearly()), (0, true), "one stall, excused");
        let (a, b) = tokio::join!(m.want(id, 1), m.want(id, 2));
        assert!(a.is_err() && b.is_err());
        assert_eq!(failed(), 1, "one stall, one failure");
    }

    /// A lender busy until late has no second request started with little time left, which it could
    /// only fail; nor has one whose places are taken until then.
    #[tokio::test]
    async fn no_request_starts_with_less_than_half_the_bound() {
        let t = three();
        // 503 after 1.5 s, and a wait of 2 s: 2.5 s of 6 left
        let (m, f, h) = scripted(
            good(&t, |_, i| (i == 1).then_some(Reply::PlainAfter(1_500, 503))),
            Waits::default(),
        )
        .await;
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        let at = Instant::now();
        assert!(m.want(t.id.0, 1).await.is_err());
        assert!(at.elapsed() < ms(3_000), "{:?}", at.elapsed());
        assert_eq!(asks_of(&f, 1), 1);
        // busy at once; the lender's places are taken when its wait is over
        let (m, f, h) = scripted(
            good(&t, |_, i| (i == 1).then_some(Reply::Plain(429, vec![]))),
            Waits::default(),
        )
        .await;
        assert!(m.attach(t.id.0, geometry(&t), &[h]).await);
        let p = m.peers.lock().unwrap().values().next().unwrap().clone();
        let m2 = m.clone();
        let at = Instant::now();
        let want = tokio::spawn(async move { m2.want(t.id.0, 1).await });
        while asks_of(&f, 1) == 0 || p.places.available_permits() < PER_PAIR {
            assert!(at.elapsed() < ms(900));
            sleep(ms(5)).await;
        }
        let _held = p.places.clone().acquire_many_owned(PER_PAIR as u32).await;
        assert!(want.await.unwrap().is_err());
        assert!(at.elapsed() < ms(4_500), "{:?}", at.elapsed());
        assert_eq!(asks_of(&f, 1), 1);
        assert_eq!(m.stats().failed.load(Ordering::Relaxed), 0);
    }

    /// A piece that waits for one of the lender's own `PER_PAIR` places, however long, has asked
    /// nothing yet: its bound starts with the place, and nobody is at fault.
    #[tokio::test]
    async fn a_pieces_bound_starts_with_its_place() {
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
        let m2 = m.clone();
        let waits = tokio::spawn(async move { m2.want(t.id.0, 2).await });
        sleep(piece_bound(16384) + ms(300)).await;
        assert!(!waits.is_finished());
        assert_eq!(asks_of(&f, 2), 0, "nothing sent");
        assert_eq!(m.stats().failed.load(Ordering::Relaxed), 0);
        assert_eq!(m.have(&t.id.0), Some(bits(5, &[0, 1, 2, 3, 4])));
        drop(held);
        assert!(waits.await.unwrap().is_ok());
    }

    // ---- from the second review of #88 ----

    /// A limit for a test about what is answered, not how soon: the disk of a busy machine may
    /// take longer than the bridge itself waits.
    const PATIENT: Duration = Duration::from_secs(120);

    /// A `Pull` that gives its lenders time to answer however slow the machine is.
    fn patient() -> Arc<Pull> {
        let waits = Waits {
            headers: PATIENT,
            body: None,
            large: Some(PATIENT),
        };
        let p = Pull::with_limits(true, Scope::TestLoopback, waits);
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

    /// `attached`: only while a lender holds a piece, though the torrent stays attached.
    #[tokio::test]
    async fn a_lender_with_nothing_or_taken_away_lends_nothing() {
        for (held, first) in [(&[0u32, 1][..], true), (&[][..], false)] {
            let d = testkit::dir("pull-given-by");
            let t = three();
            let (h, _b) = lender(&d.0, &t, held, true).await;
            let pull = patient();
            pull.note_list(&h.id, lends(&t).as_bytes());
            let g = (*geometry(&t)).clone();
            pull.prepare(t.id.0, false, move || Some(g), vec![h.clone()])
                .await;
            assert_eq!(pull.lent(&t.id.0), first, "{held:?}");
            pull.forget_host(&h.id);
            assert!(pull.motes().attached(&t.id.0), "{held:?}");
            assert!(!pull.lent(&t.id.0), "{held:?}");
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
            .unwrap()
            .await
            .unwrap();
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
        let p = tokio::spawn(async move { m2.want(t.id.0, 0).await });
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
        let a = tokio::spawn(async move { ma.want(t.id.0, 1).await });
        let b = tokio::spawn(async move { mb.want(t.id.0, 1).await });
        sleep(ms(150)).await;
        let m3 = m.clone();
        let c = tokio::spawn(async move { m3.want(t.id.0, 2).await });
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
        let p = tokio::spawn(async move { m4.want(t.id.0, 3).await });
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
        let p = tokio::spawn(async move { m5.want(t.id.0, 4).await });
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
        assert!(m.want(t.id.0, 0).await.is_ok());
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
        let a = tokio::spawn(async move { ma.want(t.id.0, 0).await });
        let b = tokio::spawn(async move { mb.want(t.id.0, 1).await });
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
        assert!(m.want(t.id.0, 2).await.is_ok(), "the new pair asked");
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
}
