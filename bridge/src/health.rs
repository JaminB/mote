//! Stream health (`POST /{token}/health`): the facts the page scores, kept pure. The bridge asks
//! a few public trackers how many share a torrent (BEP 15 scrape over UDP), remembers the answers
//! for a while, and reports them with what it measured itself. It never scores: the page does
//! (`js/health.js`). The network side is `healthnet.rs`, a thin shell over these decisions.
//!
//! What a scrape tells a tracker: this machine's address and the info-hashes asked about. So a
//! private torrent is never asked about anywhere (`targets`), the trackers come only from the
//! bridge's own lists (never from the request: `parse_request` takes info-hashes and a flag), and
//! only UDP trackers this run found usable are asked.

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    net::SocketAddr,
    time::{Duration, Instant},
};

pub type Hash = [u8; 20];

/// The request body, at most.
pub const BODY_LIMIT: usize = 8 * 1024;
/// Info-hashes in one request.
pub const MAX_HASHES: usize = 100;
/// Info-hashes in one scrape packet (BEP 15: what fits in a 1500-byte datagram).
pub const PER_PACKET: usize = 74;
/// A deep check (the DHT sample) is for at most this many hashes.
pub const DEEP_MAX: usize = 2;
/// Every count a tracker gives is held to this.
pub const COUNT_MAX: u32 = 10_000_000;
/// Trackers asked per round: the best-answering public ones, one more to learn about, and up to
/// two of a torrent's own usable UDP trackers.
pub const RANKED: usize = 6;
pub const EXPLORE: usize = 1;
pub const OWN_MAX: usize = 2;
/// Torrents' own trackers asked in one round, all hashes together (a round with many indexed
/// torrents would otherwise ask two of each one's own).
pub const OWN_PER_ROUND: usize = 8;
/// A tracker's connection id is used again for this long (BEP 15 says a minute).
pub const CONN_TTL: Duration = Duration::from_secs(60);
/// A tracker's checked address is used again for this long without resolving its name.
pub const PIN_TTL: Duration = Duration::from_secs(600);
/// Misses in a row before a tracker is left out, and for how long.
pub const MISSES: u32 = 3;
pub const SKIP: Duration = Duration::from_secs(600);
/// One round, everything included (names, connect, scrape).
pub const ROUND: Duration = Duration::from_millis(1500);
/// A tracker's name must resolve within this.
pub const DNS: Duration = Duration::from_secs(1);
/// The DHT sample: how long, how many addresses at most, how many a minute.
pub const DHT_FOR: Duration = Duration::from_millis(2000);
pub const DHT_CAP: usize = 200;
pub const DEEP_PER_MIN: usize = 6;
/// Requests a minute, then 429.
pub const CALLS_PER_MIN: usize = 30;
/// Hashes not asked about in the last day, per 10 minutes; the rest stay pending.
pub const NEW_PER_10_MIN: usize = 600;
/// Packets to one tracker: a burst of 4, one a second.
pub const TRACKER_BURST: usize = 4;
/// The bridge's cache of answers.
pub const CACHE_MAX: usize = 5000;
pub const FRESH: Duration = Duration::from_secs(600);
pub const STALE: Duration = Duration::from_secs(6 * 3600);
pub const DROP: Duration = Duration::from_secs(24 * 3600);
/// Weight of the latest outcome in a tracker's answer rate.
pub const EWMA: f64 = 0.2;

const PROTOCOL_ID: u64 = 0x0417_2710_1980;
const CONNECT: u32 = 0;
const SCRAPE: u32 = 2;
const ERROR: u32 = 3;

/// A checked request: distinct info-hashes, in order, and whether to sample the DHT.
#[derive(Debug, PartialEq, Eq)]
pub struct Request {
    pub hashes: Vec<Hash>,
    pub deep: bool,
}

// Unknown fields and a field given twice are refused by serde itself.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Wire {
    h: Vec<String>,
    #[serde(default)]
    deep: bool,
}

/// `{"h": ["<40 lowercase hex>", ...], "deep": false}` and nothing else: no other key (a tracker,
/// an address), no key twice, 1 to `MAX_HASHES` distinct hashes, `deep` only with `DEEP_MAX`.
pub fn parse_request(body: &[u8]) -> Result<Request, String> {
    if body.len() > BODY_LIMIT {
        return Err(format!("body over {BODY_LIMIT} bytes"));
    }
    let w: Wire = serde_json::from_slice(body)
        .map_err(|_| "body must be {\"h\": [info-hashes], \"deep\": false} and nothing else")?;
    if w.h.is_empty() || w.h.len() > MAX_HASHES {
        return Err(format!("h must hold 1 to {MAX_HASHES} info-hashes"));
    }
    if w.deep && w.h.len() > DEEP_MAX {
        return Err(format!("deep is for at most {DEEP_MAX} info-hashes"));
    }
    let mut seen = HashSet::new();
    let mut hashes = Vec::with_capacity(w.h.len());
    for s in &w.h {
        let h = hash_of(s).ok_or("an info-hash is 40 lowercase hex characters")?;
        if !seen.insert(h) {
            return Err("an info-hash is given twice".into());
        }
        hashes.push(h);
    }
    Ok(Request {
        hashes,
        deep: w.deep,
    })
}

/// 40 lowercase hex characters as 20 bytes.
pub fn hash_of(s: &str) -> Option<Hash> {
    if !crate::cache::is_hex_hash(s) {
        return None;
    }
    let mut h = [0u8; 20];
    for (i, b) in h.iter_mut().enumerate() {
        *b = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).ok()?;
    }
    Some(h)
}

pub fn hex(h: &Hash) -> String {
    h.iter().map(|b| format!("{b:02x}")).collect()
}

/// BEP 15 connect request: protocol id, action 0, transaction id.
pub fn connect_packet(txid: u32) -> [u8; 16] {
    let mut p = [0u8; 16];
    p[..8].copy_from_slice(&PROTOCOL_ID.to_be_bytes());
    p[8..12].copy_from_slice(&CONNECT.to_be_bytes());
    p[12..].copy_from_slice(&txid.to_be_bytes());
    p
}

/// BEP 15 scrape request: connection id, action 2, transaction id, 20 bytes per hash (at most
/// `PER_PACKET`; more are left out). Always larger than its answer (12 bytes a hash after 8).
pub fn scrape_packet(conn: u64, txid: u32, hashes: &[Hash]) -> Vec<u8> {
    let hashes = &hashes[..hashes.len().min(PER_PACKET)];
    let mut p = Vec::with_capacity(16 + 20 * hashes.len());
    p.extend_from_slice(&conn.to_be_bytes());
    p.extend_from_slice(&SCRAPE.to_be_bytes());
    p.extend_from_slice(&txid.to_be_bytes());
    for h in hashes {
        p.extend_from_slice(h);
    }
    p
}

/// Why an answer was not taken.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Refused {
    /// Not the transaction asked.
    Txid,
    /// The tracker said no (action 3). Its text is never read, logged or passed on.
    Error,
    /// Another action than the one asked.
    Action,
    /// Not the length the action has.
    Length,
}

fn header(buf: &[u8], txid: u32) -> Result<u32, Refused> {
    if buf.len() < 8 {
        return Err(Refused::Length);
    }
    let action = u32::from_be_bytes(buf[..4].try_into().unwrap());
    let t = u32::from_be_bytes(buf[4..8].try_into().unwrap());
    if t != txid {
        return Err(Refused::Txid);
    }
    if action == ERROR {
        return Err(Refused::Error);
    }
    Ok(action)
}

/// A connect answer: action 0, the transaction asked, 16 bytes or more; its connection id.
pub fn parse_connect(buf: &[u8], txid: u32) -> Result<u64, Refused> {
    if header(buf, txid)? != CONNECT {
        return Err(Refused::Action);
    }
    if buf.len() < 16 {
        return Err(Refused::Length);
    }
    Ok(u64::from_be_bytes(buf[8..16].try_into().unwrap()))
}

/// Seeders, times completed and leechers one tracker gave for one hash, each held to `COUNT_MAX`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Counts {
    pub s: u32,
    pub c: u32,
    pub l: u32,
}

/// A scrape answer for `n` hashes: action 2, the transaction asked, exactly `8 + 12n` bytes.
pub fn parse_scrape(buf: &[u8], txid: u32, n: usize) -> Result<Vec<Counts>, Refused> {
    if header(buf, txid)? != SCRAPE {
        return Err(Refused::Action);
    }
    if buf.len() != 8 + 12 * n {
        return Err(Refused::Length);
    }
    let word = |i: usize| u32::from_be_bytes(buf[i..i + 4].try_into().unwrap()).min(COUNT_MAX);
    Ok((0..n)
        .map(|k| {
            let o = 8 + 12 * k;
            Counts {
                s: word(o),
                c: word(o + 4),
                l: word(o + 8),
            }
        })
        .collect())
}

/// An answer counts only from the address the request went to (the checked, pinned one).
pub fn reply_from_ok(from: SocketAddr, asked: SocketAddr) -> bool {
    from == asked
}

fn udp(t: &str) -> bool {
    url::Url::parse(t.trim()).is_ok_and(|u| u.scheme() == "udp")
}

/// One UDP tracker however it is spelled: its host (lower case) and port. BEP 15 has no path,
/// so `udp://t.example.org:451` and `udp://T.example.org:451/announce` are the same tracker.
pub fn tracker_key(t: &str) -> String {
    match url::Url::parse(t.trim()) {
        Ok(u) => format!(
            "{}:{}",
            u.host_str().unwrap_or_default().to_ascii_lowercase(),
            u.port().unwrap_or(0)
        ),
        Err(_) => t.to_string(),
    }
}

/// Which trackers to ask about one hash. A private torrent: none, ever. Otherwise the
/// `RANKED` best-answering usable public ones, `EXPLORE` more (the one asked longest ago), and,
/// for a torrent the bridge holds, up to `OWN_MAX` of its own usable trackers. UDP only (never
/// http or https), only trackers `public` / `own` hold (this run's usable ones, from the bridge's
/// own lists), never one left out after misses.
pub fn targets(
    known: bool,
    private: bool,
    own: &[String],
    public: &[String],
    rank: &Rank,
    now: Instant,
) -> Vec<String> {
    if private {
        return Vec::new();
    }
    let ok = |t: &&String| udp(t) && !rank.skipped(t, now);
    // one tracker spelled two ways is asked once (the first spelling)
    let mut keys = HashSet::new();
    let pubs: Vec<&String> = public
        .iter()
        .filter(ok)
        .filter(|t| keys.insert(tracker_key(t)))
        .collect();
    let ordered = rank.order(&pubs);
    let mut out: Vec<String> = ordered.iter().take(RANKED).map(|t| t.to_string()).collect();
    let rest: Vec<&String> = ordered.iter().skip(RANKED).copied().collect();
    out.extend(rank.explore(&rest, EXPLORE).into_iter().cloned());
    if known {
        let mut asked: HashSet<String> = out.iter().map(|t| tracker_key(t)).collect();
        let mine: Vec<String> = own
            .iter()
            .filter(ok)
            .filter(|t| asked.insert(tracker_key(t)))
            .take(OWN_MAX)
            .cloned()
            .collect();
        out.extend(mine);
    }
    out
}

/// One round's plan: each tracker with the hashes to ask it about, in order, from each hash's
/// `targets`. A tracker `public` does not hold is a torrent's own: at most `OWN_PER_ROUND` of
/// them in a round, the first ones met.
pub fn plan(per_hash: &[(Hash, Vec<String>)], public: &[String]) -> Vec<(String, Vec<Hash>)> {
    let public: HashSet<String> = public.iter().map(|t| tracker_key(t)).collect();
    let mut by: Vec<(String, Vec<Hash>)> = Vec::new();
    let mut own = 0;
    for (h, ts) in per_hash {
        for t in ts {
            match by.iter_mut().find(|(k, _)| k == t) {
                Some((_, v)) => v.push(*h),
                None => {
                    if !public.contains(&tracker_key(t)) {
                        if own >= OWN_PER_ROUND {
                            continue;
                        }
                        own += 1;
                    }
                    by.push((t.clone(), vec![*h]));
                }
            }
        }
    }
    by
}

#[derive(Debug, Clone, Copy)]
pub struct Stat {
    /// EWMA of answered (1) or missed (0).
    pub rate: f64,
    /// EWMA of the round's `shares` when it answered: how much of the most any tracker reported
    /// this one reports.
    pub share: f64,
    latency_ms: f64,
    misses: u32,
    skip_until: Option<Instant>,
    asked: Option<Instant>,
    last_ok: bool,
}

impl Default for Stat {
    fn default() -> Self {
        Stat {
            rate: 0.5,
            share: 0.5,
            latency_ms: f64::INFINITY,
            misses: 0,
            skip_until: None,
            asked: None,
            last_ok: false,
        }
    }
}

/// A tracker's worth when asked: the chance it answers times the share of the best count it
/// gives when it does (its expected share of the round's most). Both start at 0.5, so a run
/// starts in the built-in list's order, no tracker favoured by name.
pub fn merit(rate: f64, share: f64) -> f64 {
    rate * share
}

/// The most of one count (seeders, or leechers) of the trackers that report it (above 0) for a
/// hash, held to 4 times the next plus 4 when two or more report it: one tracker alone cannot
/// lift a torrent far above what the others say (a tracker that answers 10,000,000 for
/// everything). Give only the counts above 0.
pub fn held(v: &[u64]) -> u64 {
    let (mut top, mut second) = (0u64, 0u64);
    for &x in v {
        if x > top {
            second = top;
            top = x;
        } else if x > second {
            second = x;
        }
    }
    if v.len() >= 2 {
        top.min(second.saturating_mul(4).saturating_add(4))
    } else {
        top
    }
}

/// Each hash's seeders and leechers as each tracker that reports them (above 0) said them.
fn reported(answers: &[Vec<(Hash, Counts)>]) -> HashMap<Hash, (Vec<u64>, Vec<u64>)> {
    let mut r: HashMap<Hash, (Vec<u64>, Vec<u64>)> = HashMap::new();
    for a in answers {
        for (h, c) in a {
            let e = r.entry(*h).or_default();
            if c.s > 0 {
                e.0.push(c.s as u64);
            }
            if c.l > 0 {
                e.1.push(c.l as u64);
            }
        }
    }
    r
}

/// Each answer's share of one round: over the hashes some tracker of the round reports anyone
/// for (s + l > 0), the mean of this tracker's s + l over the most any tracker reported. A count
/// above its hold (`held`, seeders and leechers each) is not believed and counts as none, so a
/// tracker that inflates its counts never ranks above an honest one. `None` for an answer with no
/// such hash (it says nothing of the tracker's yield).
pub fn shares(answers: &[Vec<(Hash, Counts)>]) -> Vec<Option<f64>> {
    let hold: HashMap<Hash, (u64, u64)> = reported(answers)
        .into_iter()
        .map(|(h, (s, l))| (h, (held(&s), held(&l))))
        .collect();
    let count = |h: &Hash, c: &Counts| {
        let (hs, hl) = hold[h];
        let s = c.s as u64;
        let l = c.l as u64;
        (if s > hs { 0 } else { s }) + (if l > hl { 0 } else { l })
    };
    let mut most: HashMap<Hash, u64> = HashMap::new();
    for a in answers {
        for (h, c) in a {
            let m = most.entry(*h).or_default();
            *m = (*m).max(count(h, c));
        }
    }
    answers
        .iter()
        .map(|a| {
            let v: Vec<f64> = a
                .iter()
                .filter_map(|(h, c)| {
                    let m = most[h];
                    (m > 0).then(|| count(h, c) as f64 / m as f64)
                })
                .collect();
            (!v.is_empty()).then(|| v.iter().sum::<f64>() / v.len() as f64)
        })
        .collect()
}

/// How well each tracker served in this run (memory only): `merit` of an EWMA of answered and
/// an EWMA of its `shares` (alpha `EWMA` each), ties by latency, then the list's order;
/// `MISSES` misses in a row leave it out for `SKIP`.
#[derive(Debug, Default)]
pub struct Rank {
    by: HashMap<String, Stat>,
}

impl Rank {
    /// An answer in `latency`; `share`: its `shares` entry for the round.
    pub fn answered(&mut self, t: &str, latency: Duration, now: Instant, share: Option<f64>) {
        let s = self.by.entry(t.to_string()).or_default();
        s.rate = s.rate * (1.0 - EWMA) + EWMA;
        if let Some(x) = share {
            s.share = s.share * (1.0 - EWMA) + x.clamp(0.0, 1.0) * EWMA;
        }
        let ms = latency.as_secs_f64() * 1000.0;
        s.latency_ms = if s.latency_ms.is_finite() {
            s.latency_ms * (1.0 - EWMA) + ms * EWMA
        } else {
            ms
        };
        s.misses = 0;
        s.skip_until = None;
        s.asked = Some(now);
        s.last_ok = true;
    }

    pub fn missed(&mut self, t: &str, now: Instant) {
        let s = self.by.entry(t.to_string()).or_default();
        s.rate *= 1.0 - EWMA;
        s.misses += 1;
        if s.misses >= MISSES {
            s.skip_until = Some(now + SKIP);
            s.misses = 0;
        }
        s.asked = Some(now);
        s.last_ok = false;
    }

    pub fn skipped(&self, t: &str, now: Instant) -> bool {
        self.by
            .get(t)
            .and_then(|s| s.skip_until)
            .is_some_and(|u| now < u)
    }

    /// One tracker's numbers (a fresh one's when never asked).
    pub fn stat(&self, t: &str) -> Stat {
        self.by.get(t).copied().unwrap_or_default()
    }

    /// `list`, best first: `merit`, then latency, then the list's own order.
    pub fn order<'a>(&self, list: &[&'a String]) -> Vec<&'a String> {
        let mut v: Vec<(usize, &'a String)> = list.iter().copied().enumerate().collect();
        v.sort_by(|(i, a), (j, b)| {
            let (sa, sb) = (self.stat(a), self.stat(b));
            merit(sb.rate, sb.share)
                .total_cmp(&merit(sa.rate, sa.share))
                .then(sa.latency_ms.total_cmp(&sb.latency_ms))
                .then(i.cmp(j))
        });
        v.into_iter().map(|(_, t)| t).collect()
    }

    /// Of `list`, the `n` asked longest ago (never asked first), in the list's order on ties.
    fn explore<'a>(&self, list: &[&'a String], n: usize) -> Vec<&'a String> {
        let mut v: Vec<(usize, &'a String)> = list.iter().copied().enumerate().collect();
        v.sort_by_key(|(i, t)| (self.by.get(t.as_str()).and_then(|s| s.asked), *i));
        v.into_iter().take(n).map(|(_, t)| t).collect()
    }

    /// Of `list`, how many answered when last asked.
    pub fn answering(&self, list: &[String]) -> usize {
        list.iter()
            .filter(|t| self.by.get(t.as_str()).is_some_and(|s| s.last_ok))
            .count()
    }
}

/// At most `max` takes in any `per` (a sliding window). Memory only.
#[derive(Debug)]
pub struct Budget {
    max: usize,
    per: Duration,
    at: VecDeque<Instant>,
}

impl Budget {
    pub fn new(max: usize, per: Duration) -> Budget {
        Budget {
            max,
            per,
            at: VecDeque::new(),
        }
    }

    fn left(&mut self, now: Instant) -> usize {
        while self
            .at
            .front()
            .is_some_and(|t| now.saturating_duration_since(*t) >= self.per)
        {
            self.at.pop_front();
        }
        self.max - self.at.len().min(self.max)
    }

    /// `n` at once, or none.
    pub fn take(&mut self, n: usize, now: Instant) -> bool {
        if self.left(now) < n {
            return false;
        }
        self.at.extend(std::iter::repeat_n(now, n));
        true
    }

    /// Give back `n` of the latest takes (what a round reserved and could not send).
    pub fn refund(&mut self, n: usize) {
        for _ in 0..n.min(self.at.len()) {
            self.at.pop_back();
        }
    }

    /// As many of `n` as are left; how many were taken.
    pub fn grant(&mut self, n: usize, now: Instant) -> usize {
        let k = n.min(self.left(now));
        self.at.extend(std::iter::repeat_n(now, k));
        k
    }
}

/// What the trackers of one round said about one hash: the most any of them said, how many
/// reported anyone (`n`) and how many answered (`a`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Entry {
    pub counts: Counts,
    pub n: u32,
    pub a: u32,
    pub ns: u32,
    pub at: Instant,
}

/// The answers of every round, by hash (memory only): `CACHE_MAX` entries, fresh for `FRESH`,
/// served stale to `STALE`, dropped at `DROP` (until then a hash asked again is no new one).
#[derive(Debug, Default)]
pub struct Cache {
    map: HashMap<Hash, Entry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Age {
    Fresh,
    Stale,
    /// Older than `STALE`: not served, but asked about within the day.
    Old,
}

impl Cache {
    pub fn get(&self, h: &Hash, now: Instant) -> Option<(Entry, Age)> {
        let e = *self.map.get(h)?;
        let age = now.saturating_duration_since(e.at);
        if age >= DROP {
            return None;
        }
        Some((
            e,
            if age < FRESH {
                Age::Fresh
            } else if age < STALE {
                Age::Stale
            } else {
                Age::Old
            },
        ))
    }

    pub fn put(&mut self, h: Hash, e: Entry) {
        self.map.insert(h, e);
        while self.map.len() > CACHE_MAX {
            let Some(oldest) = self.map.iter().min_by_key(|(_, e)| e.at).map(|(k, _)| *k) else {
                break;
            };
            self.map.remove(&oldest);
        }
    }

    pub fn sweep(&mut self, now: Instant) {
        self.map
            .retain(|_, e| now.saturating_duration_since(e.at) < DROP);
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.map.len()
    }
}

/// One round's answers joined per hash: the most any tracker said of each count (a healthy torrent
/// often lives on one tracker), seeders held against the trackers reporting seeders and leechers
/// against those reporting leechers (`held`: 4 x the next + 4 when two or more report it); how many
/// trackers report anyone for it (`n`, s + l > 0: BEP 15 answers zeros for a hash a tracker does
/// not know, so an answer alone says nothing), how many answered (`a`) and how many report
/// seeders (`ns`, s > 0). -> (counts, n, a, ns)
pub fn merge(answers: &[Vec<(Hash, Counts)>]) -> HashMap<Hash, (Counts, u32, u32, u32)> {
    let mut out: HashMap<Hash, (Counts, u32, u32, u32)> = HashMap::new();
    for a in answers {
        for (h, c) in a {
            let e = out.entry(*h).or_default();
            e.0.c = e.0.c.max(c.c);
            if c.s > 0 || c.l > 0 {
                e.1 += 1;
            }
            if c.s > 0 {
                e.3 += 1;
            }
            e.2 += 1;
        }
    }
    for (h, (s, l)) in reported(answers) {
        let e = out.get_mut(&h).expect("every reported hash was answered");
        e.0.s = held(&s) as u32;
        e.0.l = held(&l) as u32;
    }
    out
}

/// What the bridge saw of one torrent while it fetched (`TorrentEntry.seen` in the index): the
/// highest 10 s average download rate (bytes/s), the most live peers, the seconds it fetched,
/// and when (unix seconds). Numbers the bridge measured, nothing else.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Seen {
    pub at: u64,
    pub peak: u64,
    pub peers: u32,
    pub secs: u64,
}

/// The highest 10 s average download rate of the whole bridge (`Index.line`), and when.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Line {
    pub peak: u64,
    pub at: u64,
}

/// The moving average's window, and the shortest span it reports a rate over.
const WINDOW_MS: u64 = 10_000;
const SPAN_MIN_MS: u64 = 8_000;
/// Two samples further apart than this are not one stretch of fetching (a pause between).
const GAP_MS: u64 = 5_000;
const SAMPLES: usize = 8;

/// One torrent's observation in this run (`Runtime.obs`), folded every tick while it runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Observed {
    win: [(u64, u64); SAMPLES],
    len: usize,
    pub peak: u64,
    pub peers: u32,
    fetching_ms: u64,
    pub at: u64,
}

/// The bytes other Motes brought a torrent in this run (`peers::lender_bytes`, a counter that starts
/// at 0 each time the torrent does, or once librqbit gave the lenders' connection up), kept so that what the swarm fetched is the rest: bytes a Mote
/// brought never count as the swarm's, before or after it goes.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct MoteBytes {
    base: u64,
    last: u64,
}

impl MoteBytes {
    /// `fetched`: all bytes fetched so far; `now`: the Motes' counter now (`None`: none).
    /// -> the swarm's bytes.
    pub fn swarm(&mut self, fetched: u64, now: Option<u64>) -> u64 {
        let now = now.unwrap_or(0);
        if now < self.last {
            self.base = self.base.saturating_add(self.last);
        }
        self.last = now;
        fetched.saturating_sub(self.taken())
    }

    /// All bytes Motes lent so far.
    pub fn taken(&self) -> u64 {
        self.base.saturating_add(self.last)
    }
}

impl Observed {
    /// A tick's reading: `t_ms` on a monotonic clock, the bytes fetched so far (never going
    /// back within a run), live peers, and the unix time. The 10 s average rate, once the window
    /// spans 8 s or more.
    pub fn fold(&mut self, t_ms: u64, bytes: u64, peers: u32, unix: u64) -> Option<u64> {
        if let Some(&(lt, lb)) = self.win[..self.len].last() {
            let dt = t_ms.saturating_sub(lt);
            if dt > GAP_MS || bytes < lb || t_ms < lt {
                self.len = 0;
            } else if bytes > lb {
                self.fetching_ms += dt;
            }
        }
        while self.len > 0
            && (t_ms.saturating_sub(self.win[0].0) > WINDOW_MS || self.len == SAMPLES)
        {
            self.win.copy_within(1..self.len, 0);
            self.len -= 1;
        }
        self.win[self.len] = (t_ms, bytes);
        self.len += 1;
        self.peers = self.peers.max(peers);
        let (t0, b0) = self.win[0];
        let span = t_ms - t0;
        (span >= SPAN_MIN_MS).then(|| {
            let r = (bytes - b0).saturating_mul(1000) / span;
            self.peak = self.peak.max(r);
            // when it was measured: a tick that measures no rate never renews an old measurement
            self.at = unix;
            r
        })
    }

    /// What the index keeps: only once it fetched for a second or more.
    pub fn seen(&self) -> Option<Seen> {
        let secs = self.fetching_ms / 1000;
        // and only once a rate was measured: seconds of short stretches alone say nothing of speed
        (secs > 0 && self.peak > 0).then_some(Seen {
            at: self.at,
            peak: self.peak,
            peers: self.peers,
            secs,
        })
    }
}

/// This connection, as the reply's `me` says it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Me {
    pub incoming: bool,
    pub peak: Option<u64>,
    pub limit: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Fresh,
    Stale,
    Pending,
    Private,
}

impl State {
    fn name(self) -> &'static str {
        match self {
            State::Fresh => "fresh",
            State::Stale => "stale",
            State::Pending => "pending",
            State::Private => "private",
        }
    }
}

/// One hash's facts for the reply.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Fact {
    pub state: State,
    /// The counts, trackers reporting anyone, trackers answering, the answer's age in seconds and
    /// trackers reporting seeders.
    pub swarm: Option<(Counts, u32, u32, u64, u32)>,
    pub dht: Option<u32>,
    pub piece: Option<u64>,
    /// The bridge's own observation and its age in seconds.
    pub own: Option<(Seen, u64)>,
}

/// The reply: numbers and booleans only, hashes as keys.
pub fn facts_json(
    at: u64,
    me: &Me,
    asked: usize,
    answered: usize,
    facts: &[(Hash, Fact)],
) -> Value {
    let mut t = Map::new();
    for (h, f) in facts {
        let (s, l, c, n, a, age, ns) = match f.swarm {
            Some((k, n, a, age, ns)) => (
                json!(k.s),
                json!(k.l),
                json!(k.c),
                json!(n),
                json!(a),
                json!(age),
                json!(ns),
            ),
            None => (
                Value::Null,
                Value::Null,
                Value::Null,
                Value::Null,
                Value::Null,
                Value::Null,
                Value::Null,
            ),
        };
        let own = f.own.map_or(
            Value::Null,
            |(o, age)| json!({ "peak": o.peak, "peers": o.peers, "secs": o.secs, "age": age }),
        );
        t.insert(
            hex(h),
            json!({
                "state": f.state.name(), "s": s, "l": l, "c": c, "n": n, "ns": ns, "a": a, "age": age,
                "dht": f.dht, "piece": f.piece, "own": own,
            }),
        );
    }
    json!({
        "at": at,
        "me": {
            "incoming": me.incoming, "peak": me.peak, "limit": me.limit,
        },
        "trackers": { "asked": asked, "answered": answered },
        "t": t,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SINTEL: &str = "08ada5a7a6183aae1e09d831df6748d566095a10";

    fn h(n: u8) -> Hash {
        [n; 20]
    }

    #[test]
    fn a_request_is_hashes_and_a_flag() {
        let r = parse_request(format!(r#"{{"h":["{SINTEL}"],"deep":true}}"#).as_bytes()).unwrap();
        assert_eq!(r.hashes, vec![hash_of(SINTEL).unwrap()]);
        assert!(r.deep);
        let r = parse_request(format!(r#"{{"h":["{SINTEL}"]}}"#).as_bytes()).unwrap();
        assert!(!r.deep);
        let many: Vec<String> = (0..MAX_HASHES).map(|i| format!("{i:040x}")).collect();
        let body = json!({ "h": many }).to_string();
        assert_eq!(
            parse_request(body.as_bytes()).unwrap().hashes.len(),
            MAX_HASHES
        );
    }

    #[test]
    fn a_request_naming_a_tracker_is_refused() {
        for body in [
            json!({ "h": [SINTEL], "tr": ["udp://tracker.example.org:1337/announce"] }),
            json!({ "h": [SINTEL], "trackers": [] }),
            json!({ "h": [SINTEL], "addr": "127.0.0.1:6969" }),
        ] {
            assert!(
                parse_request(body.to_string().as_bytes()).is_err(),
                "{body}"
            );
        }
    }

    #[test]
    fn every_other_request_is_refused() {
        let upper = SINTEL.to_ascii_uppercase();
        let short = &SINTEL[..39];
        let many: Vec<String> = (0..=MAX_HASHES).map(|i| format!("{i:040x}")).collect();
        let three: Vec<String> = (0..3).map(|i| format!("{i:040x}")).collect();
        let bodies = [
            String::new(),
            "[]".into(),
            "{}".into(),
            r#"{"h":[]}"#.into(),
            format!(r#"{{"h":["{upper}"]}}"#),
            format!(r#"{{"h":["{short}"]}}"#),
            format!(r#"{{"h":["{SINTEL}0"]}}"#),
            format!(r#"{{"h":["{SINTEL}","{SINTEL}"]}}"#),
            format!(r#"{{"h":["{SINTEL}"],"h":["{SINTEL}"]}}"#),
            format!(r#"{{"h":["{SINTEL}"],"deep":1}}"#),
            format!(r#"{{"h":"{SINTEL}"}}"#),
            json!({ "h": many }).to_string(),
            json!({ "h": three, "deep": true }).to_string(),
            format!(r#"{{"h":["{SINTEL}"],"pad":"{}"}}"#, "x".repeat(BODY_LIMIT)),
        ];
        // over the limit with nothing serde would refuse: only the length check stops it
        let padded = format!(r#"{{"h":["{SINTEL}"]{}}}"#, " ".repeat(BODY_LIMIT));
        assert!(serde_json::from_str::<Wire>(&padded).is_ok());
        assert_eq!(
            parse_request(padded.as_bytes()),
            Err(format!("body over {BODY_LIMIT} bytes"))
        );
        let just = format!(r#"{{"h":["{SINTEL}"]{}}}"#, " ".repeat(BODY_LIMIT - 50));
        assert_eq!(just.len(), BODY_LIMIT);
        assert!(parse_request(just.as_bytes()).is_ok());
        for b in bodies {
            assert!(parse_request(b.as_bytes()).is_err(), "{b}");
        }
        // two deep is allowed, three is not (above)
        let two: Vec<String> = (0..2).map(|i| format!("{i:040x}")).collect();
        assert!(parse_request(json!({ "h": two, "deep": true }).to_string().as_bytes()).is_ok());
    }

    #[test]
    fn packets_are_bep_15() {
        let c = connect_packet(0x0102_0304);
        assert_eq!(
            c,
            [0, 0, 4, 0x17, 0x27, 0x10, 0x19, 0x80, 0, 0, 0, 0, 1, 2, 3, 4]
        );
        let s = scrape_packet(0x1122_3344_5566_7788, 9, &[h(1), h(2)]);
        assert_eq!(s.len(), 16 + 40);
        assert_eq!(&s[..8], &0x1122_3344_5566_7788u64.to_be_bytes());
        assert_eq!(&s[8..16], &[0, 0, 0, 2, 0, 0, 0, 9]);
        assert_eq!(&s[16..36], &h(1));
        let many: Vec<Hash> = (0..100).map(|i| h(i as u8)).collect();
        assert_eq!(scrape_packet(1, 1, &many).len(), 16 + 20 * PER_PACKET);
        // larger than its answer, always
        for n in 1..=PER_PACKET {
            assert!(16 + 20 * n > 8 + 12 * n);
        }
    }

    fn reply(action: u32, txid: u32, rest: &[u8]) -> Vec<u8> {
        let mut v = action.to_be_bytes().to_vec();
        v.extend_from_slice(&txid.to_be_bytes());
        v.extend_from_slice(rest);
        v
    }

    #[test]
    fn a_connect_answer_is_taken_only_as_asked() {
        let ok = reply(0, 7, &42u64.to_be_bytes());
        assert_eq!(parse_connect(&ok, 7), Ok(42));
        let mut longer = ok.clone();
        longer.extend_from_slice(&[0; 4]);
        assert_eq!(parse_connect(&longer, 7), Ok(42));
        assert_eq!(parse_connect(&ok, 8), Err(Refused::Txid));
        assert_eq!(parse_connect(&ok[..15], 7), Err(Refused::Length));
        assert_eq!(parse_connect(&ok[..4], 7), Err(Refused::Length));
        assert_eq!(
            parse_connect(&reply(2, 7, &42u64.to_be_bytes()), 7),
            Err(Refused::Action)
        );
        assert_eq!(
            parse_connect(&reply(3, 7, b"go away"), 7),
            Err(Refused::Error)
        );
    }

    fn counts(v: &[(u32, u32, u32)]) -> Vec<u8> {
        let mut b = Vec::new();
        for (s, c, l) in v {
            b.extend_from_slice(&s.to_be_bytes());
            b.extend_from_slice(&c.to_be_bytes());
            b.extend_from_slice(&l.to_be_bytes());
        }
        b
    }

    #[test]
    fn a_scrape_answer_is_taken_only_as_asked() {
        let ok = reply(2, 5, &counts(&[(140, 5231, 12), (0, 0, 0)]));
        assert_eq!(
            parse_scrape(&ok, 5, 2),
            Ok(vec![
                Counts {
                    s: 140,
                    c: 5231,
                    l: 12
                },
                Counts::default()
            ])
        );
        assert_eq!(parse_scrape(&ok, 6, 2), Err(Refused::Txid));
        assert_eq!(parse_scrape(&ok, 5, 1), Err(Refused::Length));
        assert_eq!(parse_scrape(&ok, 5, 3), Err(Refused::Length));
        let mut longer = ok.clone();
        longer.push(0);
        assert_eq!(parse_scrape(&longer, 5, 2), Err(Refused::Length));
        assert_eq!(
            parse_scrape(&reply(0, 5, &counts(&[(1, 1, 1)])), 5, 1),
            Err(Refused::Action)
        );
        assert_eq!(
            parse_scrape(&reply(3, 5, b"nope"), 5, 1),
            Err(Refused::Error)
        );
        // every count held to the clamp
        let huge = reply(2, 5, &counts(&[(u32::MAX, COUNT_MAX + 1, COUNT_MAX)]));
        assert_eq!(
            parse_scrape(&huge, 5, 1),
            Ok(vec![Counts {
                s: COUNT_MAX,
                c: COUNT_MAX,
                l: COUNT_MAX
            }])
        );
    }

    #[test]
    fn a_reply_from_another_address_is_dropped() {
        let asked: SocketAddr = "93.184.216.34:6969".parse().unwrap();
        assert!(reply_from_ok(asked, asked));
        for other in ["93.184.216.35:6969", "93.184.216.34:6970", "127.0.0.1:6969"] {
            assert!(!reply_from_ok(other.parse().unwrap(), asked), "{other}");
        }
    }

    fn list(n: usize) -> Vec<String> {
        (0..n)
            .map(|i| format!("udp://t{i}.example.org:6969/announce"))
            .collect()
    }

    #[test]
    fn a_private_torrent_yields_no_target() {
        let now = Instant::now();
        let own = vec!["udp://own.example.org:1337/announce".to_string()];
        assert!(targets(true, true, &own, &list(8), &Rank::default(), now).is_empty());
        assert!(targets(false, true, &[], &list(8), &Rank::default(), now).is_empty());
    }

    #[test]
    fn targets_are_six_ranked_one_more_and_two_own() {
        let now = Instant::now();
        let public = list(9);
        let mut rank = Rank::default();
        // t5 and t6 answer, t0 misses: they go first, t0 last
        rank.answered(&public[5], Duration::from_millis(80), now, None);
        rank.answered(&public[6], Duration::from_millis(40), now, None);
        rank.missed(&public[0], now);
        let own: Vec<String> = vec![
            "http://own.example.org/announce".into(),
            "udp://own1.example.org:1337/announce".into(),
            public[6].clone(),
            "udp://own2.example.org:1337/announce".into(),
            "udp://own3.example.org:1337/announce".into(),
        ];
        let t = targets(true, false, &own, &public, &rank, now);
        assert_eq!(
            t,
            vec![
                public[6].clone(), // faster of the two that answered
                public[5].clone(),
                public[1].clone(),
                public[2].clone(),
                public[3].clone(),
                public[4].clone(),
                public[7].clone(), // the one more: never asked, first in the list's order
                own[1].clone(),
                own[3].clone(),
            ]
        );
        // an unknown hash gets no own trackers
        assert_eq!(targets(false, false, &own, &public, &rank, now).len(), 7);
        // never http(s), even from the public side
        let mixed = vec![
            "https://t.example.org/announce".to_string(),
            "http://u.example.org/announce".to_string(),
        ];
        assert!(targets(false, false, &[], &mixed, &rank, now).is_empty());
    }

    #[test]
    fn a_round_asks_at_most_eight_own_trackers_in_all() {
        let public = list(2);
        let per: Vec<(Hash, Vec<String>)> = (0..10u8)
            .map(|i| {
                let mut ts = public.clone();
                ts.push(format!("udp://own{i}a.example.org:1/announce"));
                ts.push(format!("udp://own{i}b.example.org:1/announce"));
                (h(i), ts)
            })
            .collect();
        let p = plan(&per, &public);
        assert_eq!(p.len(), 2 + OWN_PER_ROUND);
        assert_eq!(p[0], (public[0].clone(), (0..10u8).map(h).collect()));
        let own: Vec<&String> = p.iter().skip(2).map(|(t, _)| t).collect();
        assert_eq!(own[0], "udp://own0a.example.org:1/announce");
        assert_eq!(own[7], "udp://own3b.example.org:1/announce");
        assert!(p.iter().skip(2).all(|(_, v)| v.len() == 1));
        // a tracker already planned takes more hashes, own or not
        let again = vec![
            (h(1), vec!["udp://own.example.org:1".to_string()]),
            (h(2), vec!["udp://own.example.org:1".to_string()]),
        ];
        assert_eq!(
            plan(&again, &[]),
            vec![("udp://own.example.org:1".to_string(), vec![h(1), h(2)])]
        );
    }

    #[test]
    fn one_tracker_spelled_two_ways_is_one_target() {
        let now = Instant::now();
        let rank = Rank::default();
        let public = vec![
            "udp://tracker.example.org:451/announce".to_string(),
            "udp://TRACKER.example.org:451".to_string(),
            "udp://other.example.org:451/announce".to_string(),
        ];
        let own = vec![
            "udp://tracker.example.org:451".to_string(),
            "udp://other.example.org:451/a/announce".to_string(),
            "udp://tracker.example.org:452/announce".to_string(),
        ];
        assert_eq!(
            targets(true, false, &own, &public, &rank, now),
            vec![public[0].clone(), public[2].clone(), own[2].clone()]
        );
        assert_eq!(
            tracker_key("udp://T.example.org:451/announce"),
            "t.example.org:451"
        );
        assert_eq!(tracker_key("not a url"), "not a url");
    }

    #[test]
    fn three_misses_leave_a_tracker_out_for_ten_minutes() {
        let t0 = Instant::now();
        let public = list(1);
        let mut rank = Rank::default();
        for _ in 0..2 {
            rank.missed(&public[0], t0);
        }
        assert_eq!(targets(false, false, &[], &public, &rank, t0).len(), 1);
        rank.missed(&public[0], t0);
        assert!(targets(false, false, &[], &public, &rank, t0).is_empty());
        assert!(targets(
            false,
            false,
            &[],
            &public,
            &rank,
            t0 + SKIP - Duration::from_secs(1)
        )
        .is_empty());
        assert_eq!(
            targets(false, false, &[], &public, &rank, t0 + SKIP).len(),
            1
        );
        // an answer clears it
        rank.answered(&public[0], Duration::from_millis(10), t0, None);
        assert!(!rank.skipped(&public[0], t0));
        assert_eq!(rank.answering(&public), 1);
    }

    #[test]
    fn a_budget_takes_within_its_window() {
        let t0 = Instant::now();
        let mut b = Budget::new(4, Duration::from_secs(4));
        assert!(b.take(3, t0));
        assert!(!b.take(2, t0), "all or none");
        assert!(b.take(1, t0));
        assert!(!b.take(1, t0 + Duration::from_millis(3999)));
        assert!(b.take(4, t0 + Duration::from_secs(4)));
        let mut n = Budget::new(NEW_PER_10_MIN, Duration::from_secs(600));
        assert_eq!(n.grant(550, t0), 550);
        assert_eq!(n.grant(100, t0), 50);
        assert_eq!(n.grant(1, t0), 0);
        assert_eq!(n.grant(10, t0 + Duration::from_secs(600)), 10);
        // what a round could not send goes back, newest first, never more than was taken
        let mut r = Budget::new(10, Duration::from_secs(600));
        assert_eq!(r.grant(4, t0), 4);
        assert_eq!(r.grant(4, t0 + Duration::from_secs(1)), 4);
        r.refund(3);
        assert_eq!(r.grant(10, t0 + Duration::from_secs(2)), 5);
        r.refund(100);
        assert_eq!(r.grant(10, t0 + Duration::from_secs(2)), 10);
    }

    #[test]
    fn the_cache_is_fresh_then_stale_then_old_then_gone() {
        let t0 = Instant::now();
        let mut c = Cache::default();
        let e = Entry {
            counts: Counts { s: 3, c: 1, l: 2 },
            n: 2,
            a: 3,
            ns: 2,
            at: t0,
        };
        c.put(h(1), e);
        assert_eq!(c.get(&h(1), t0), Some((e, Age::Fresh)));
        assert_eq!(c.get(&h(1), t0 + FRESH), Some((e, Age::Stale)));
        assert_eq!(c.get(&h(1), t0 + STALE), Some((e, Age::Old)));
        assert_eq!(c.get(&h(1), t0 + DROP), None);
        c.sweep(t0 + DROP);
        assert_eq!(c.len(), 0);
        for i in 0..=CACHE_MAX {
            c.put(
                [
                    (i % 251) as u8,
                    (i / 251) as u8,
                    0,
                    0,
                    0,
                    0,
                    0,
                    0,
                    0,
                    0,
                    0,
                    0,
                    0,
                    0,
                    0,
                    0,
                    0,
                    0,
                    0,
                    1,
                ],
                Entry {
                    at: t0 + Duration::from_millis(i as u64),
                    ..e
                },
            );
        }
        assert_eq!(c.len(), CACHE_MAX);
        let first = [0u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1];
        assert!(c.get(&first, t0).is_none(), "the oldest went");
    }

    #[test]
    fn merging_keeps_the_most_and_counts_trackers() {
        let a = vec![
            (h(1), Counts { s: 140, c: 9, l: 3 }),
            (h(2), Counts::default()),
        ];
        let b = vec![(
            h(1),
            Counts {
                s: 2,
                c: 5231,
                l: 12,
            },
        )];
        // a tracker that does not know a hash answers zeros (BEP 15): it answered, it reports nobody
        let c = vec![
            (h(1), Counts::default()),
            (h(2), Counts { s: 0, c: 7, l: 0 }),
        ];
        let m = merge(&[a, b, c]);
        // two report anyone: 140 seeders against 2 is held to 4 x 2 + 4
        assert_eq!(
            m[&h(1)],
            (
                Counts {
                    s: 12,
                    c: 5231,
                    l: 12
                },
                2,
                3,
                2
            )
        );
        // completions alone are no one there now
        assert_eq!(m[&h(2)], (Counts { s: 0, c: 7, l: 0 }, 0, 2, 0));
    }

    fn k(s: u32, l: u32) -> Counts {
        Counts { s, c: 0, l }
    }

    #[test]
    fn a_trackers_share_is_its_count_over_the_rounds_most() {
        // hash 1: most 100 (t0); hash 2: most 10 (t1); hash 3: nobody anywhere (left out)
        let answers = vec![
            vec![(h(1), k(90, 10)), (h(2), k(0, 0)), (h(3), k(0, 0))],
            vec![(h(1), k(25, 0)), (h(2), k(8, 2)), (h(3), k(0, 0))],
            vec![(h(3), k(0, 0))],
            vec![],
        ];
        let s = shares(&answers);
        assert_eq!(s.len(), 4);
        assert!((s[0].unwrap() - 0.5).abs() < 1e-9, "(1 + 0) / 2");
        assert!((s[1].unwrap() - 0.625).abs() < 1e-9, "(0.25 + 1) / 2");
        assert_eq!(s[2], None, "only hashes nobody reports");
        assert_eq!(s[3], None);
    }

    #[test]
    fn trackers_rank_by_answers_times_share() {
        // (answer rate, share) -> merit, a table
        for (rate, share, want) in [
            (0.5, 0.5, 0.25),
            (1.0, 1.0, 1.0),
            (1.0, 0.3, 0.3),
            (0.5, 1.0, 0.5),
            (0.0, 1.0, 0.0),
        ] {
            assert!((merit(rate, share) - want).abs() < 1e-12, "{rate} {share}");
        }
        let now = Instant::now();
        let public = list(4);
        let refs: Vec<&String> = public.iter().collect();
        let mut rank = Rank::default();
        // cold: the built-in order, whatever the names
        assert_eq!(rank.order(&refs), refs);
        // t0 always answers fast but knows little; t1 answers slower and has the most; t2 answers
        // half the time with the most; t3 is never asked
        for i in 0..10 {
            rank.answered(&public[0], Duration::from_millis(20), now, Some(0.1));
            rank.answered(&public[1], Duration::from_millis(90), now, Some(1.0));
            if i % 2 == 0 {
                rank.answered(&public[2], Duration::from_millis(50), now, Some(1.0));
            } else {
                rank.missed(&public[2], now);
            }
        }
        let o = rank.order(&refs);
        assert_eq!(o, vec![refs[1], refs[2], refs[3], refs[0]]);
        // an answer with no hash anyone reports leaves the share as it was
        let before = rank.order(&refs);
        rank.answered(&public[0], Duration::from_millis(20), now, None);
        assert_eq!(rank.order(&refs)[3], before[3]);
        // the folds: EWMA of answered and of share, alpha EWMA, both from 0.5
        let mut r = Rank::default();
        r.answered(&public[0], Duration::from_millis(1), now, Some(1.0));
        let st = r.stat(&public[0]);
        assert!((st.rate - 0.6).abs() < 1e-12 && (st.share - 0.6).abs() < 1e-12);
        r.missed(&public[0], now);
        let st = r.stat(&public[0]);
        assert!((st.rate - 0.48).abs() < 1e-12 && (st.share - 0.6).abs() < 1e-12);
    }

    #[test]
    fn an_observation_folds_a_ten_second_average() {
        let mut o = Observed::default();
        let mb = 1_000_000;
        // 1 MB/s for 12 s, a tick every 2 s
        let mut rates = Vec::new();
        for k in 0..=6u64 {
            rates.push(o.fold(k * 2000, k * 2 * mb, 10 + k as u32, 100 + k));
        }
        assert_eq!(&rates[..4], &[None, None, None, None]);
        assert_eq!(rates[4], Some(mb));
        assert_eq!(rates[6], Some(mb));
        assert_eq!(o.peak, mb);
        assert_eq!(o.peers, 16);
        assert_eq!(
            o.seen(),
            Some(Seen {
                at: 106,
                peak: mb,
                peers: 16,
                secs: 12
            })
        );
        // a burst over a short span is no peak; a gap starts again and counts no seconds
        o.fold(60_000, 100 * mb, 1, 200);
        o.fold(62_000, 150 * mb, 1, 202);
        assert_eq!(o.peak, mb);
        assert_eq!(o.seen().unwrap().secs, 14);
        // the measurement keeps its own time: ticks that measure no rate never renew it
        assert_eq!(o.seen().unwrap().at, 106);
        o.fold(900_000, 150 * mb, 1, 9_000);
        assert_eq!(o.seen().unwrap().at, 106);
        // fetching in short stretches that never fill a window: seconds, but no rate, so nothing to keep
        let mut gaps = Observed::default();
        for k in 0..15u64 {
            let t = k * 10_000;
            gaps.fold(t, k * 10 * mb, 2, k);
            gaps.fold(t + 4_000, k * 10 * mb + 4 * mb, 2, k);
        }
        assert!(gaps.fetching_ms >= 60_000);
        assert_eq!(gaps.peak, 0);
        assert_eq!(gaps.seen(), None);
        // nothing fetched: nothing to keep
        let mut idle = Observed::default();
        for k in 0..6u64 {
            idle.fold(k * 2000, 5, 3, 1);
        }
        assert_eq!(idle.seen(), None);
    }

    #[test]
    fn seen_and_line_are_plain_numbers() {
        let s = Seen {
            at: 1,
            peak: 2,
            peers: 3,
            secs: 4,
        };
        let j = serde_json::to_value(s).unwrap();
        assert_eq!(j, json!({ "at": 1, "peak": 2, "peers": 3, "secs": 4 }));
        assert_eq!(serde_json::from_value::<Seen>(j).unwrap(), s);
        let l = Line { peak: 9, at: 8 };
        assert_eq!(
            serde_json::to_value(l).unwrap(),
            json!({ "peak": 9, "at": 8 })
        );
    }

    #[test]
    fn the_reply_is_numbers_and_booleans() {
        let me = Me {
            incoming: false,
            peak: Some(11_744_051),
            limit: None,
        };
        let facts = [
            (
                hash_of(SINTEL).unwrap(),
                Fact {
                    state: State::Fresh,
                    swarm: Some((
                        Counts {
                            s: 140,
                            c: 5231,
                            l: 12,
                        },
                        4,
                        5,
                        0,
                        3,
                    )),
                    dht: None,
                    piece: Some(4_194_304),
                    own: Some((
                        Seen {
                            at: 1,
                            peak: 1_992_294,
                            peers: 31,
                            secs: 412,
                        },
                        86_400,
                    )),
                },
            ),
            (
                h(1),
                Fact {
                    state: State::Private,
                    swarm: None,
                    dht: None,
                    piece: None,
                    own: None,
                },
            ),
        ];
        let j = facts_json(1_798_100_000, &me, 5, 4, &facts);
        assert_eq!(
            j,
            json!({
                "at": 1_798_100_000u64,
                "me": { "incoming": false, "peak": 11_744_051, "limit": null },
                "trackers": { "asked": 5, "answered": 4 },
                "t": {
                    SINTEL: { "state": "fresh", "s": 140, "l": 12, "c": 5231, "n": 4, "ns": 3, "a": 5, "age": 0,
                              "dht": null, "piece": 4_194_304,
                              "own": { "peak": 1_992_294, "peers": 31, "secs": 412, "age": 86_400 } },
                    hex(&h(1)): { "state": "private", "s": null, "l": null, "c": null, "n": null, "ns": null, "a": null,
                                  "age": null, "dht": null, "piece": null, "own": null },
                }
            })
        );
        // this connection's reach is no input to the score: never sent
        let me0 = facts_json(0, &Me::default(), 0, 0, &[]);
        assert_eq!(
            me0["me"],
            json!({ "incoming": false, "peak": null, "limit": null })
        );
    }

    #[test]
    fn one_trackers_count_is_held_to_four_times_the_next_plus_four() {
        // (counts of the trackers reporting anyone) -> the count kept
        for (v, want) in [
            (vec![], 0),
            (vec![10_000_000], 10_000_000), // alone: nothing to hold it to
            (vec![10_000_000, 100], 404),
            (vec![100, 10_000_000, 90], 404),
            (vec![140, 2], 12),
            (vec![404, 100], 404),
            (vec![405, 100], 404),
            (vec![0, 9], 4),
            (vec![50, 0], 4),
            (vec![u64::MAX, u64::MAX], u64::MAX),
        ] {
            assert_eq!(held(&v), want, "{v:?}");
        }
        // merged: seeders and leechers each held; zeros (a tracker that does not know it) do not count
        let liar = vec![(h(1), k(10_000_000, 10_000_000))];
        let honest = vec![(h(1), k(100, 20))];
        let blank = vec![(h(1), k(0, 0))];
        let m = merge(&[liar.clone(), honest, blank]);
        assert_eq!(
            (m[&h(1)].0.s, m[&h(1)].0.l, m[&h(1)].1, m[&h(1)].2),
            (404, 84, 2, 3)
        );
        let alone = merge(&[liar, vec![(h(1), k(0, 0))]]);
        assert_eq!(alone[&h(1)].0.s, 10_000_000);
    }

    #[test]
    fn a_tracker_inflating_its_counts_never_ranks_above_an_honest_one() {
        // three rounds over three hashes: two honest trackers, one that says 10,000,000 for all
        let liar = |hs: &[u8]| {
            hs.iter()
                .map(|&i| (h(i), k(10_000_000, 10_000_000)))
                .collect::<Vec<_>>()
        };
        let rounds = [
            vec![
                vec![(h(1), k(100, 10)), (h(2), k(30, 3))],
                vec![(h(1), k(80, 9)), (h(2), k(25, 1))],
                liar(&[1, 2]),
            ],
            vec![vec![(h(3), k(12, 0))], vec![(h(3), k(10, 2))], liar(&[3])],
            vec![vec![(h(1), k(90, 4))], vec![(h(1), k(95, 3))], liar(&[1])],
        ];
        let now = Instant::now();
        let names = list(3);
        let mut rank = Rank::default();
        for r in &rounds {
            for (t, share) in shares(r).into_iter().enumerate() {
                rank.answered(&names[t], Duration::from_millis(30), now, share);
            }
        }
        let m = |i: usize| {
            let st = rank.stat(&names[i]);
            merit(st.rate, st.share)
        };
        assert!(
            m(2) <= m(0) && m(2) <= m(1),
            "liar {} honest {} {}",
            m(2),
            m(0),
            m(1)
        );
    }

    #[test]
    fn bytes_from_other_motes_never_count_as_the_swarms() {
        // (fetched in all, what the Motes counter says now) -> the swarm's bytes
        let mut m = MoteBytes::default();
        assert_eq!(m.swarm(1_000, None), 1_000, "no Mote lends it");
        assert_eq!(m.swarm(5_000, Some(3_000)), 2_000);
        assert_eq!(m.swarm(9_000, Some(6_000)), 3_000);
        // gone: the counter is gone, its bytes stay taken out (never a burst of "swarm" bytes)
        assert_eq!(m.swarm(9_500, None), 3_500);
        // started again: a new counter from 0 adds to what was taken out before
        assert_eq!(m.swarm(10_500, Some(1_000)), 3_500);
        assert_eq!(
            m.swarm(10_600, Some(400)),
            3_200,
            "a smaller counter is a new one"
        );
        assert_eq!(m.taken(), 7_400);
        // never below 0, never going back
        let mut z = MoteBytes::default();
        assert_eq!(z.swarm(100, Some(500)), 0);
        // a torrent only a Mote lends reads no rate at all from the swarm
        let mut o = Observed::default();
        let mut mb = MoteBytes::default();
        for i in 0..=10u64 {
            let fetched = i * 2_000_000;
            o.fold(i * 1000, mb.swarm(fetched, Some(fetched)), 1, 0);
        }
        assert_eq!(o.peak, 0);
    }

    #[test]
    fn a_leechers_only_answer_counts_toward_n() {
        let m = merge(&[vec![(h(1), k(0, 7))], vec![(h(1), k(0, 0))]]);
        assert_eq!(m[&h(1)], (Counts { s: 0, c: 0, l: 7 }, 1, 2, 0));
    }

    #[test]
    fn each_count_is_held_only_against_trackers_that_report_it() {
        // (answers as seeders/leechers) -> (seeders, leechers, n, ns): a zero is no report of that count
        for (v, want) in [
            (vec![(500, 20), (0, 3)], (500, 16, 2, 1)),
            (vec![(60, 0), (0, 1)], (60, 1, 2, 1)),
            (vec![(500, 0), (0, 0)], (500, 0, 1, 1)),
            (vec![(40, 2), (30, 0), (0, 9)], (40, 9, 3, 2)),
            // the liar against two honest seeders-reporters is still held
            (
                vec![(10_000_000, 10_000_000), (100, 20), (90, 10)],
                (404, 84, 3, 3),
            ),
        ] {
            let answers: Vec<Vec<(Hash, Counts)>> =
                v.iter().map(|&(s, l)| vec![(h(1), k(s, l))]).collect();
            let m = merge(&answers)[&h(1)];
            assert_eq!((m.0.s, m.0.l, m.1, m.3), want, "{v:?}");
        }
        // a tracker that alone reports seeders keeps its full share in the ranking
        let s = shares(&[vec![(h(1), k(500, 20))], vec![(h(1), k(0, 3))]]);
        assert!((s[0].unwrap() - 1.0).abs() < 1e-9, "{s:?}");
    }

    #[test]
    fn a_request_holds_at_most_one_hundred_hashes() {
        assert_eq!(MAX_HASHES, 100);
        let body = |n: usize| {
            let h: Vec<String> = (0..n).map(|i| format!("{i:040x}")).collect();
            serde_json::to_vec(&json!({ "h": h })).unwrap()
        };
        assert!(parse_request(&body(100)).is_ok());
        assert!(parse_request(&body(101)).is_err());
    }
}
