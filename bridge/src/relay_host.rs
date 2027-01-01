//! Lending (Mote-to-Mote streaming, the side that holds the data): the two routes of the share
//! listener a pair the owner lets stream may ask (`Pair::stream`), `GET /pair/{pid}/have/{tid}`
//! and `GET /pair/{pid}/piece/{tid}/{index}` (bridge/API.md; `tid`: the pair's own id of the
//! torrent, `relay::tid`, never its info-hash). Whole pieces only, of a torrent in
//! this bridge's own index that is not private, that this bridge holds verified (librqbit's
//! bitfield, or a kept file at its full length), read only from the cache or keep file the index
//! names (`join_inside`) and checked against the torrent's own info dict before a byte goes out;
//! every answer sealed to its request. Lending reads files: it never loads, starts, selects, touches
//! (`lastUsed`) or pins a torrent, announces nothing, fetches nothing, and never takes `ops`. The one
//! thing it changes is in the index: a file that is streamed from here is no longer "watched to its end"
//! (`Holder::lent`, `store/watched.rs`), for somebody is in the middle of it.

use crate::nearby::{hex, seal_for, Nearby, SEAL_EXTRA};
use crate::paths::join_inside;
use crate::relay::{
    b64_encode, bit, piece_ok, tid_key, tid_with, Ask, Geometry, Request, Room, Window64, MAX_PIECE,
};
use axum::{
    body::{Body, Bytes},
    http::{header, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
};
use librqbit::dht::Id20;
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio_util::sync::CancellationToken;

pub const HAVE: &str = "/pair/{pid}/have/{tid}";
pub const PIECE: &str = "/pair/{pid}/piece/{tid}/{index}";
/// Answers being read or sent at once, over every pair; and for one pair.
pub const IN_FLIGHT: usize = 4;
pub const PER_PAIR: usize = 2;
/// One `have` a second per pair and torrent.
pub const HAVE_EVERY_MS: u64 = 1000;
/// The log says at most this often per pair what it was told this bridge holds.
pub const SAY_EVERY_MS: u64 = 60_000;
/// The least time an answer is given to be read off disk, and to be sent (a piece is given as long
/// as the asking side waits for it, `relay::piece_timeout`).
pub const READ_TIMEOUT: Duration = Duration::from_secs(10);
pub const SEND_TIMEOUT: Duration = Duration::from_secs(10);
/// What an answer is sent in: a stalled reader holds one of these, never the piece.
const CHUNK: usize = 64 << 10;
/// Torrents whose layout is kept parsed (a piece request must not parse a 5 MB info dict).
const LAYOUTS: usize = 8;

// ---- what a torrent is made of ----

/// One file of a torrent, where the torrent's bytes put it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FileAt {
    pub offset: u64,
    pub len: u64,
    /// BEP 47: all zeros, never on disk.
    pub padding: bool,
}

/// A torrent as its own info dict gives it: the pieces and their hashes, the files in order (as
/// the index lists them), their paths, and `private`.
pub struct Layout {
    pub g: Geometry,
    pub files: Vec<FileAt>,
    pub parts: Vec<Vec<String>>,
    pub private: bool,
}

/// An info dict, read for lending: `None` unless it is the torrent `id` names.
pub fn layout(info: &[u8], id: Id20) -> Option<Layout> {
    let tb = crate::cache::torrent_bytes(info, &[]);
    let t = librqbit::torrent_from_bytes(&tb).ok()?;
    if t.info_hash != id {
        return None;
    }
    let private = t.info.data.private;
    let v = t.info.data.validate().ok()?;
    let i = v.info();
    let g = Geometry::new(
        u64::from(i.piece_length),
        v.lengths().total_length(),
        i.pieces.as_ref(),
    )?;
    let (mut files, mut parts, mut at) = (Vec::new(), Vec::new(), 0u64);
    for d in v.iter_file_details() {
        files.push(FileAt {
            offset: at,
            len: d.len,
            padding: d.attrs().padding,
        });
        parts.push(d.filename.to_vec());
        at = at.checked_add(d.len)?;
    }
    Some(Layout {
        g,
        files,
        parts,
        private,
    })
}

/// The bytes of piece `i` by file, in order: (file, offset in it, length). `None` past the last
/// piece, or when the files do not cover it exactly.
pub fn spans(files: &[FileAt], g: &Geometry, i: u32) -> Option<Vec<(usize, u64, u64)>> {
    let len = g.len_of(i)?;
    let start = u64::from(i) * g.piece_len();
    let end = start + len;
    let first = files.partition_point(|f| f.offset + f.len <= start);
    let mut out = Vec::new();
    for (k, f) in files.iter().enumerate().skip(first) {
        if f.offset >= end {
            break;
        }
        if f.len == 0 {
            continue;
        }
        let (s, e) = (start.max(f.offset), end.min(f.offset + f.len));
        out.push((k, s - f.offset, e - s));
    }
    (out.iter().map(|x| x.2).sum::<u64>() == len).then_some(out)
}

/// Where one file of a torrent can be read right now.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Avail {
    /// Its kept file is on disk, as long as the torrent says.
    pub kept: bool,
    /// Bytes of it in the cache (0: none there).
    pub cache_len: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Src {
    Kept,
    Cache,
    /// A padding file: zeros.
    Zero,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Span {
    pub file: usize,
    pub at: u64,
    pub len: u64,
    pub from: Src,
}

/// Can piece `i` be lent, and from where? Never of a private torrent or one with pieces over
/// `MAX_PIECE`, nothing while librqbit checks (`bits` `None`). Each file the piece overlaps must give its
/// part: a kept file whole on disk, else the cache when the piece is verified there (its bit) and
/// the file holds those bytes. A piece shared with a file that has neither is not lent.
pub fn servable(
    l: &Layout,
    bits: Option<&[u8]>,
    avail: impl Fn(usize) -> Avail,
    i: u32,
) -> Option<Vec<Span>> {
    let bits = bits?;
    if l.private || !l.g.lendable() {
        return None;
    }
    let verified = bit(bits, i);
    spans(&l.files, &l.g, i)?
        .into_iter()
        .map(|(file, at, len)| {
            let from = if l.files[file].padding {
                Src::Zero
            } else {
                let a = avail(file);
                if a.kept {
                    Src::Kept
                } else if verified && a.cache_len >= at + len {
                    Src::Cache
                } else {
                    return None;
                }
            };
            Some(Span {
                file,
                at,
                len,
                from,
            })
        })
        .collect()
}

/// The pieces that can be lent now: what `have` says, and nothing it cannot give.
pub fn have_bits(l: &Layout, bits: Option<&[u8]>, avail: &[Avail]) -> Vec<u8> {
    let mut out = vec![0u8; l.g.bitfield_bytes()];
    let at = |k: usize| avail.get(k).copied().unwrap_or_default();
    for i in 0..l.g.pieces() {
        if servable(l, bits, at, i).is_some() {
            out[i as usize / 8] |= 0x80 >> (i % 8);
        }
    }
    out
}

// ---- what this bridge holds of a torrent ----

/// What the index and the session say of one torrent, gathered without reading a file and without
/// `ops` (`store::Lending`).
pub struct Held {
    /// Its info dict (`<data>/torrents/<hash>.info`).
    pub info: PathBuf,
    /// Its folder in the cache: the files are there by the torrent's own paths.
    pub cache: PathBuf,
    /// librqbit's resume file (`<cache>/.session/<hash>.bitv`), read when it is not loaded.
    pub bitv: PathBuf,
    /// The index's `cached`: false, and nothing in the cache is lent.
    pub cached: bool,
    /// Each file's kept copy, where the index names it inside the keep directory.
    pub kept: Vec<Option<PathBuf>>,
    /// Loaded: its verified pieces as librqbit holds them, `None` while it checks. Not loaded: `None`.
    pub loaded: Option<Option<Vec<u8>>>,
}

/// Where lending learns what is held. Must answer at once from memory: it is asked on the
/// request's own task.
pub trait Holder: Send + Sync {
    /// `None`: not in this bridge's index.
    fn held(&self, id: Id20) -> Option<Held>;
    /// Every torrent in this bridge's index (to learn what a pair's `tid` stands for).
    fn hashes(&self) -> Vec<Id20>;
    /// A piece with bytes of these files was read for a pair.
    fn lent(&self, id: Id20, files: &[usize]);
}

/// The verified pieces: librqbit's when loaded (`None` while it checks), else the resume file;
/// all clear when the index says the cache holds nothing or the length is not this torrent's.
fn bits_of(h: &Held, l: &Layout) -> Option<Vec<u8>> {
    let n = l.g.bitfield_bytes();
    let b = match &h.loaded {
        Some(None) => return None,
        Some(Some(b)) => b.clone(),
        None => std::fs::read(&h.bitv).unwrap_or_default(),
    };
    Some(if h.cached && b.len() == n {
        b
    } else {
        vec![0; n]
    })
}

fn cache_path(h: &Held, l: &Layout, k: usize) -> Option<PathBuf> {
    join_inside(&h.cache, &l.parts.get(k)?.iter().collect::<PathBuf>())
}

fn avail(h: &Held, l: &Layout, k: usize) -> Avail {
    let meta = |p: Option<PathBuf>| {
        p.and_then(|p| std::fs::metadata(p).ok())
            .filter(|m| m.is_file())
    };
    Avail {
        kept: meta(h.kept.get(k).cloned().flatten()).is_some_and(|m| m.len() == l.files[k].len),
        cache_len: meta(cache_path(h, l, k)).map_or(0, |m| m.len()),
    }
}

/// Where each file is that is whole: kept, or in the cache with every piece that has bytes of it verified.
#[cfg(feature = "networks")]
pub fn whole(h: &Held, l: &Layout) -> Vec<Option<PathBuf>> {
    let bits = bits_of(h, l).unwrap_or_default();
    let one = |(k, f): (usize, &FileAt)| {
        let a = avail(h, l, k);
        if f.padding || f.len == 0 {
            return None;
        }
        if a.kept {
            return h.kept.get(k).cloned().flatten();
        }
        let of = f.offset / l.g.piece_len()..=(f.offset + f.len - 1) / l.g.piece_len();
        let here = a.cache_len == f.len && of.into_iter().all(|p| bit(&bits, p as u32));
        here.then(|| cache_path(h, l, k)).flatten()
    };
    l.files.iter().enumerate().map(one).collect()
}

/// `have`'s answer: `{"v":1,"pieces","pieceLen","have","epoch"}` (`relay::have_ok`).
pub fn read_have(h: &Held, l: &Layout, epoch: &[u8; 8]) -> Option<Vec<u8>> {
    let avail: Vec<Avail> = (0..l.files.len()).map(|k| avail(h, l, k)).collect();
    let have = have_bits(l, bits_of(h, l).as_deref(), &avail);
    let v = serde_json::json!({ "v": 1, "pieces": l.g.pieces(), "pieceLen": l.g.piece_len(),
                                "have": b64_encode(&have), "epoch": hex(epoch) });
    Some(v.to_string().into_bytes())
}

/// The log's line for a `have` answered (`read_have`'s bytes): numbers and words only.
fn told_line(answer: &[u8], g: &Geometry) -> Option<String> {
    let have = crate::relay::have_ok(answer, g)?;
    let n: u32 = have.bits.iter().map(|b| b.count_ones()).sum();
    Some(format!(
        "Motes: a paired bridge asked what this one holds of a torrent: {n} of {} pieces",
        g.pieces()
    ))
}

/// Piece `i` read whole from where `servable` says, and only if its SHA-1 is the info dict's.
pub fn read_piece(h: &Held, l: &Layout, i: u32) -> Option<Vec<u8>> {
    let bits = bits_of(h, l)?;
    let spans = servable(l, Some(&bits), |k| avail(h, l, k), i)?;
    let len = l.g.len_of(i)? as usize;
    let mut b = Vec::with_capacity(len + SEAL_EXTRA);
    for s in spans {
        let start = b.len();
        b.resize(start + s.len as usize, 0);
        let p = match s.from {
            Src::Zero => continue,
            Src::Kept => h.kept.get(s.file).cloned().flatten()?,
            Src::Cache => cache_path(h, l, s.file)?,
        };
        let mut f = std::fs::File::open(p).ok()?;
        f.seek(SeekFrom::Start(s.at)).ok()?;
        f.read_exact(&mut b[start..]).ok()?;
    }
    // the one check every lent piece passes before any of it is sent
    piece_ok(&b, i, &l.g).then_some(b)
}

// ---- the gate ----

/// Why a request that passed its MAC is not answered now.
#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    /// Another epoch, or a counter seen already or too old: 409, with the epoch and the next
    /// counter, sealed.
    Epoch,
    /// A `have` within the second, or this pair's places taken: 429.
    Slow,
    /// Every place taken: 503.
    Full,
}

/// A place among the answers in flight: this pair's and one of all, and for a large piece its room in
/// memory.
pub struct Places {
    _pair: OwnedSemaphorePermit,
    _all: OwnedSemaphorePermit,
    large: OnceLock<OwnedSemaphorePermit>,
}

#[derive(Default)]
struct Gate {
    windows: HashMap<String, Window64>,
    asked: HashMap<(String, [u8; 20]), u64>,
    pairs: HashMap<String, Arc<Semaphore>>,
    /// When the log last said what a pair was told.
    said: HashMap<String, u64>,
}

/// One pair's torrent ids (`tid`) and when they were last worked out.
#[derive(Default)]
struct Tids {
    at: Option<u64>,
    of: HashMap<[u8; 20], Id20>,
}

/// How often one pair's ids may be worked out again when one is not known (the whole index, a
/// MAC each): a request for an unknown id costs at most that.
const TIDS_EVERY_MS: u64 = 1000;

/// This run's lending: its epoch, each pair's replay window and places, the torrents read lately,
/// each pair's torrent ids.
pub struct Lender {
    epoch: [u8; 8],
    gate: Mutex<Gate>,
    all: Arc<Semaphore>,
    /// What the large pieces being read or sent hold in memory.
    room: Room,
    layouts: Mutex<Vec<(Id20, Arc<Layout>)>>,
    /// Each pair's ids behind a lock of its own: only that pair's requests, past their MAC, wait
    /// on it while its ids are worked out.
    tids: Mutex<HashMap<String, Arc<tokio::sync::Mutex<Tids>>>>,
    /// Cancelled for a pair when it may no longer stream: what is being read for it or sent to it ends.
    cuts: Mutex<HashMap<String, CancellationToken>>,
    /// How long an answer's read may take: `READ_TIMEOUT` (a test may pass another).
    read_for: Duration,
}

impl Default for Lender {
    fn default() -> Lender {
        Lender::with_epoch(rand::random())
    }
}

impl Lender {
    pub fn with_epoch(epoch: [u8; 8]) -> Lender {
        Lender {
            epoch,
            gate: Mutex::default(),
            all: Arc::new(Semaphore::new(IN_FLIGHT)),
            room: Room::default(),
            layouts: Mutex::default(),
            tids: Mutex::default(),
            cuts: Mutex::default(),
            read_for: READ_TIMEOUT,
        }
    }

    #[cfg(test)]
    pub fn reading_within(self, read_for: Duration) -> Lender {
        Lender { read_for, ..self }
    }

    /// The torrent a pair names by `id` (its `tid`), if this bridge's index holds it. Asked only
    /// for a request whose MAC passed. Worked out for the whole index when first asked, and again
    /// for an id not known at most once a second, off the async workers. `live`: the pairs that may
    /// stream now; any other pair's ids are dropped.
    pub async fn resolve(
        &self,
        now: u64,
        (pid, secret, live): (&str, &[u8; 32], &[String]),
        id: [u8; 20],
        holder: Arc<dyn Holder>,
    ) -> Option<Id20> {
        let pair = {
            let mut all = self.tids.lock().unwrap();
            all.retain(|p, _| live.iter().any(|l| l == p));
            if !all.contains_key(pid) && all.len() >= crate::nearby::MAX_PAIRS {
                all.clear();
            }
            all.entry(pid.to_string()).or_default().clone()
        };
        let mut t = pair.lock().await;
        if let Some(h) = t.of.get(&id) {
            return Some(*h);
        }
        if t.at.is_some_and(|at| now < at + TIDS_EVERY_MS) {
            return None;
        }
        let key = tid_key(secret);
        let of = tokio::task::spawn_blocking(move || {
            let hashes = holder.hashes();
            hashes
                .into_iter()
                .map(|h| (tid_with(&key, &h), h))
                .collect()
        })
        .await
        .ok()?;
        (t.at, t.of) = (Some(now), of);
        t.of.get(&id).copied()
    }

    /// A pair taken away or no longer let stream: its ids go at once, and answers under way are cut.
    /// Called after the pair itself was changed.
    pub fn forget(&self, pid: &str) {
        self.forget_ids(pid);
        if let Some(c) = self.cuts.lock().unwrap().remove(pid) {
            c.cancel();
        }
    }

    /// Its torrent ids are worked out again when it next asks. Cuts nothing.
    pub fn forget_ids(&self, pid: &str) {
        self.tids.lock().unwrap().remove(pid);
    }

    /// `forget` for every pair but `live`, the ones that may stream now.
    pub fn only(&self, live: &[String]) {
        let known: Vec<String> = self.cuts.lock().unwrap().keys().cloned().collect();
        for pid in known.iter().filter(|p| !live.contains(p)) {
            self.forget(pid);
        }
    }

    /// What `forget` cancels for `pid`. Taken before the pair is checked for the last time, so a switch
    /// turned off in between is seen by one or the other.
    pub(crate) fn cut_of(&self, pid: &str) -> CancellationToken {
        let mut all = self.cuts.lock().unwrap();
        all.entry(pid.to_string()).or_default().clone()
    }

    pub fn epoch(&self) -> [u8; 8] {
        self.epoch
    }

    /// A request whose MAC passed: its counter once under this run's epoch, a `have` at most once
    /// a second per pair and torrent, then a place (this pair's first, then one of all).
    pub fn admit(&self, now: u64, r: &Request) -> Result<Places, Refusal> {
        let pid = r.pid.as_str().to_string();
        let mut g = self.gate.lock().unwrap();
        let w = g
            .windows
            .entry(pid.clone())
            .or_insert_with(|| Window64::new(self.epoch));
        if !w.admit(&r.epoch, r.c) {
            return Err(Refusal::Epoch);
        }
        let key = (pid.clone(), r.tid);
        if r.ask == Ask::Have {
            g.asked.retain(|_, at| now < *at + HAVE_EVERY_MS);
            if g.asked.contains_key(&key) {
                return Err(Refusal::Slow);
            }
        }
        let mine = g
            .pairs
            .entry(pid)
            .or_insert_with(|| Arc::new(Semaphore::new(PER_PAIR)))
            .clone();
        let pair = mine.try_acquire_owned().map_err(|_| Refusal::Slow)?;
        let all = self
            .all
            .clone()
            .try_acquire_owned()
            .map_err(|_| Refusal::Full)?;
        // only an answered `have` takes the second: a refused one (a repeat, no place) does not
        if r.ask == Ask::Have {
            g.asked.insert(key, now);
        }
        Ok(Places {
            _pair: pair,
            _all: all,
            large: OnceLock::new(),
        })
    }

    /// Whether the log says now what `pid` was told, which is then marked as said.
    fn say_due(&self, now: u64, pid: &str) -> bool {
        let mut g = self.gate.lock().unwrap();
        if g.said.get(pid).is_some_and(|at| now < at + SAY_EVERY_MS) {
            return false;
        }
        g.said.insert(pid.to_string(), now);
        true
    }

    /// The first counter `pid` may use now.
    pub fn next(&self, pid: &str) -> u64 {
        self.gate
            .lock()
            .unwrap()
            .windows
            .get(pid)
            .map_or(0, Window64::next)
    }

    /// The torrent's layout, read and parsed once while it is among the last few lent.
    fn layout(&self, id: Id20, info: &Path) -> Option<Arc<Layout>> {
        if let Some((_, l)) = self.layouts.lock().unwrap().iter().find(|(h, _)| *h == id) {
            return Some(l.clone());
        }
        let l = Arc::new(layout(&std::fs::read(info).ok()?, id)?);
        let mut all = self.layouts.lock().unwrap();
        all.retain(|(h, _)| *h != id);
        if all.len() >= LAYOUTS {
            all.remove(0);
        }
        all.push((id, l.clone()));
        Some(l)
    }
}

/// A pair's list says it may stream (`"relay": 1`, beside `addrs`, outside the etag, also on the
/// short answer): a bridge sees it only in a list sealed to it. And how large a piece this one lends
/// (`relayPiece`, 0.11.3), since a refusal does not say why: a bridge from before does not look at it.
pub fn mark_list(v: &mut serde_json::Value, streams: bool) {
    if streams {
        v["relay"] = 1.into();
        v["relayPiece"] = MAX_PIECE.into();
    }
}

// ---- the request ----

/// `GET` only (never `HEAD`), then what a pair's list asks: `Host`, peer, no `Origin`, the id's shape.
pub fn relay_request_ok(
    method: &Method,
    host: (&str, u16),
    peer: SocketAddr,
    origin: Option<&[u8]>,
    pid: &str,
) -> Result<(), StatusCode> {
    if method != Method::GET {
        return Err(StatusCode::METHOD_NOT_ALLOWED);
    }
    crate::share::pair_request_ok(method, host, peer, origin, pid)
}

/// What `share_guard` checks of a `/pair/{pid}/...` request: a lending path as
/// `relay_request_ok` (`GET` only), a pair's list as `share::pair_request_ok`.
pub fn pair_path_ok(
    method: &Method,
    path: &str,
    host: (&str, u16),
    peer: SocketAddr,
    origin: Option<&[u8]>,
) -> Result<(), StatusCode> {
    let pid = path
        .strip_prefix("/pair/")
        .and_then(|r| r.split('/').next())
        .unwrap_or("");
    if is_relay_path(path) {
        relay_request_ok(method, host, peer, origin, pid)
    } else {
        crate::share::pair_request_ok(method, host, peer, origin, pid)
    }
}

/// `/pair/{pid}/have/...` or `/pair/{pid}/piece/...`: what `share_guard` checks as lending.
pub fn is_relay_path(path: &str) -> bool {
    let mut s = path.strip_prefix("/pair/").unwrap_or("").split('/');
    s.next();
    matches!(s.next(), Some("have" | "piece"))
}

/// `e`, `c`, `n` and `m`, each exactly once and nothing else.
pub fn query(raw: Option<&str>) -> Option<[&str; 4]> {
    let mut out: [Option<&str>; 4] = [None; 4];
    for kv in raw?.split('&') {
        let (k, v) = kv.split_once('=')?;
        let i = ["e", "c", "n", "m"].iter().position(|x| *x == k)?;
        if out[i].replace(v).is_some() {
            return None;
        }
    }
    Some([out[0]?, out[1]?, out[2]?, out[3]?])
}

/// What one request names.
pub struct Asked<'a> {
    pub kind: &'a str,
    pub pid: &'a str,
    pub tid: &'a str,
    pub index: Option<&'a str>,
    pub query: Option<&'a str>,
}

/// What came of reading an answer.
enum Got {
    /// Sealed, and how long it may take to go out.
    Sealed(Vec<u8>, Duration),
    /// A large piece, and no room for it now.
    NoRoom,
    NotSealed,
}

fn empty(code: StatusCode) -> Response {
    code.into_response()
}

fn sealed(code: StatusCode, body: Body) -> Response {
    (
        code,
        [(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/octet-stream"),
        )],
        body,
    )
        .into_response()
}

/// One lending request, after `share_guard`. `now`: this run's milliseconds; `secs`, `from`: what
/// the owner's page says of the pair's last use. Every refusal before the MAC, or of a torrent or
/// piece not lent, is the same empty 404. `open`: is sharing on now.
pub async fn answer(
    lender: Arc<Lender>,
    nearby: &Mutex<Nearby>,
    holder: Arc<dyn Holder>,
    open: impl Fn() -> bool,
    (now, secs, from): (u64, u64, IpAddr),
    a: Asked<'_>,
) -> Response {
    let Some([e, c, n, m]) = query(a.query) else {
        return empty(StatusCode::NOT_FOUND);
    };
    let Some(r) = Request::parse(a.kind, a.pid, e, c, n, a.tid, a.index) else {
        return empty(StatusCode::NOT_FOUND);
    };
    // the MAC first (over the path's torrent id as sent): before it, no index work and no map
    let Ok(secret) = nearby.lock().unwrap().check_relay(&r, m) else {
        return empty(StatusCode::NOT_FOUND);
    };
    let places = match lender.admit(now, &r) {
        Ok(p) => Arc::new(p),
        Err(Refusal::Epoch) => {
            let v = serde_json::json!({ "epoch": hex(&lender.epoch()),
                                        "next": lender.next(r.pid.as_str()) });
            return match seal_for(&secret, &r.aad(409), v.to_string().into_bytes()) {
                Some(b) => sealed(StatusCode::CONFLICT, Body::from(b)),
                None => empty(StatusCode::INTERNAL_SERVER_ERROR),
            };
        }
        Err(Refusal::Slow) => return empty(StatusCode::TOO_MANY_REQUESTS),
        Err(Refusal::Full) => return empty(StatusCode::SERVICE_UNAVAILABLE),
    };
    // looked at again only now that `cut` is there: sharing turned off, or the pair taken away, before
    // this is seen here, and after it cancels `cut`
    let cut = lender.cut_of(r.pid.as_str());
    if !open() {
        return empty(StatusCode::NOT_FOUND);
    }
    // a request taken in its epoch, never a replayed one, counts as this pair's use
    let live = {
        let mut nb = nearby.lock().unwrap();
        nb.note_use(r.pid.as_str(), secs, from);
        nb.streaming()
    };
    if !live.iter().any(|p| p == r.pid.as_str()) {
        return empty(StatusCode::NOT_FOUND); // turned off since the MAC was checked
    }
    // which torrent the pair's id stands for: only the pair and this bridge know
    let ask = (r.pid.as_str(), &secret, live.as_slice());
    let Some(hash) = lender.resolve(now, ask, r.tid, holder.clone()).await else {
        return empty(StatusCode::NOT_FOUND);
    };
    let Some(held) = holder.held(hash) else {
        return empty(StatusCode::NOT_FOUND);
    };
    let read_for = lender.read_for;
    let (held_places, l) = (places.clone(), lender.clone());
    // the place stays taken until the read ends, even when the answer stopped waiting for it
    let job = tokio::task::spawn_blocking(move || {
        let places = held_places;
        let lay = l.layout(hash, &held.info)?;
        // a torrent never lent says nothing of itself either
        if lay.private || !lay.g.lendable() || held.kept.len() != lay.files.len() {
            return None;
        }
        let plain = match r.ask {
            Ask::Have => {
                let b = read_have(&held, &lay, &l.epoch())?;
                if l.say_due(now, r.pid.as_str()) {
                    if let Some(line) = told_line(&b, &lay.g) {
                        logln!("{line}");
                    }
                }
                b
            }
            Ask::Piece(i) => {
                // before a byte of it is read, and until the last is sent
                let Some(hold) = l.room.try_take(lay.g.len_of(i)?) else {
                    return Some(Got::NoRoom);
                };
                if let Some(p) = hold {
                    let _ = places.large.set(p);
                }
                let b = read_piece(&held, &lay, i)?;
                let of = spans(&lay.files, &lay.g, i)?.into_iter().map(|s| s.0);
                let real: Vec<usize> = of.filter(|k| !lay.files[*k].padding).collect();
                holder.lent(hash, &real);
                b
            }
        };
        // here too: sealing a large piece takes a moment no other request should wait for
        let bound = send_bound(plain.len());
        Some(match seal_for(&secret, &r.aad(200), plain) {
            Some(b) => Got::Sealed(b, bound),
            None => Got::NotSealed,
        })
    });
    let read = tokio::select! {
        biased;
        _ = cut.cancelled() => return empty(StatusCode::NOT_FOUND),
        r = tokio::time::timeout(read_for, job) => r,
    };
    match read {
        Ok(Ok(Some(Got::Sealed(b, bound)))) => {
            sealed(StatusCode::OK, timed_body(b, places, bound, cut))
        }
        Ok(Ok(Some(Got::NotSealed))) => empty(StatusCode::INTERNAL_SERVER_ERROR),
        Err(_) | Ok(Ok(Some(Got::NoRoom))) => empty(StatusCode::SERVICE_UNAVAILABLE),
        Ok(_) => empty(StatusCode::NOT_FOUND),
    }
}

// ---- sending ----

/// How long an answer of `len` bytes may take to go out: as long as the asking side waits for a
/// piece that size (at its slowest rate), at least `SEND_TIMEOUT`.
pub fn send_bound(len: usize) -> Duration {
    SEND_TIMEOUT.max(crate::relay::piece_timeout(len as u64))
}

/// Every connection of the share listener is closed this long after it was accepted, whatever it
/// is doing: the longest answer's read (`READ_TIMEOUT`) and send (`send_bound`: 64 s for a 16 MiB piece,
/// 80 s for a larger one, whose asker gives up 20 s before that). A reader that stops reading cannot hold one past it (`share::Conns`).
pub const CONN_DEADLINE: Duration = Duration::from_secs(90);

struct Left {
    b: Vec<u8>,
    at: usize,
    _places: Arc<Places>,
}

/// The answer as it goes out, and the timer that ends it.
struct Sending {
    left: Arc<Mutex<Option<Left>>>,
    dog: tokio::task::AbortHandle,
    cut: CancellationToken,
    failed: bool,
}

impl Drop for Sending {
    fn drop(&mut self) {
        self.dog.abort();
    }
}

impl Iterator for Sending {
    type Item = std::io::Result<Bytes>;

    fn next(&mut self) -> Option<Self::Item> {
        if self.failed {
            return None;
        }
        let mut g = self.left.lock().unwrap();
        if self.cut.is_cancelled() {
            *g = None;
        }
        let Some(l) = g.as_mut() else {
            self.failed = true;
            return Some(Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "not sent in time",
            )));
        };
        if l.at >= l.b.len() {
            *g = None;
            return None;
        }
        let end = (l.at + CHUNK).min(l.b.len());
        let c = Bytes::copy_from_slice(&l.b[l.at..end]);
        l.at = end;
        Some(Ok(c))
    }
}

/// `b` in chunks, holding `places` until it is sent, the client leaves, `bound` passes or `cut` is
/// cancelled (the pair may no longer stream): then the
/// answer and its places are let go at once and the connection is cut at its next chunk. A reader
/// that stopped reading holds one chunk, never the piece.
pub fn timed_body(
    b: Vec<u8>,
    places: Arc<Places>,
    bound: Duration,
    cut: CancellationToken,
) -> Body {
    let left = Arc::new(Mutex::new(Some(Left {
        b,
        at: 0,
        _places: places,
    })));
    let w: Weak<Mutex<Option<Left>>> = Arc::downgrade(&left);
    let ends = cut.clone();
    let dog = tokio::spawn(async move {
        tokio::select! {
            _ = tokio::time::sleep(bound) => {}
            _ = ends.cancelled() => {}
        }
        if let Some(l) = w.upgrade() {
            l.lock().unwrap().take();
        }
    })
    .abort_handle();
    Body::from_stream(tokio_stream::iter(Sending {
        left,
        dog,
        cut,
        failed: false,
    }))
}

#[cfg(test)]
mod tests {
    //! Pure tables, the reads in a temp dir, and the routes in process on 127.0.0.1 (a pair made
    //! by `nearby`'s own ask and allow).
    use super::testkit::*;
    use super::*;
    use crate::relay::{have_ok, tid, Pid};

    #[test]
    fn an_info_dict_is_read_only_for_its_own_hash() {
        let t = three();
        let l = layout(&t.info, t.id).unwrap();
        assert_eq!(l.g.pieces(), 5);
        assert_eq!(l.g.len_of(4), Some(77_000 - 4 * P));
        let offsets: Vec<(u64, u64, bool)> = l
            .files
            .iter()
            .map(|x| (x.offset, x.len, x.padding))
            .collect();
        assert_eq!(
            offsets,
            vec![
                (0, 40_000, false),
                (40_000, 1_000, true),
                (41_000, 30_000, false),
                (71_000, 6_000, false)
            ]
        );
        assert_eq!(l.parts[2], vec!["d".to_string(), "b.bin".into()]);
        assert!(!l.private);
        assert!(
            layout(&t.info, Id20::new([1; 20])).is_none(),
            "another torrent's"
        );
        assert!(layout(b"garbage", t.id).is_none());
        let p = torrent(vec![f("x.bin", 100)], P, true);
        assert!(layout(&p.info, p.id).unwrap().private);
    }

    #[test]
    fn a_piece_is_split_over_the_files_it_covers() {
        let t = three();
        let l = layout(&t.info, t.id).unwrap();
        let s = |i| spans(&l.files, &l.g, i);
        assert_eq!(s(0), Some(vec![(0, 0, P)]), "inside one file");
        assert_eq!(
            s(2),
            Some(vec![(0, 32768, 7232), (1, 0, 1000), (2, 0, 8152)]),
            "over three"
        );
        assert_eq!(
            s(4),
            Some(vec![(2, 24536, 5464), (3, 0, 6000)]),
            "the short last piece"
        );
        assert_eq!(s(5), None, "past the last");
        // a file of no length is skipped
        let z = torrent(vec![f("a", 100), f("empty", 0), f("b", 100)], P, false);
        let lz = layout(&z.info, z.id).unwrap();
        assert_eq!(
            spans(&lz.files, &lz.g, 0),
            Some(vec![(0, 0, 100), (2, 0, 100)])
        );
        // files that do not cover the piece: none
        let mut short = lz.files.clone();
        short.pop();
        assert_eq!(spans(&short, &lz.g, 0), None);
    }

    fn ok(len: u64) -> Avail {
        Avail {
            kept: false,
            cache_len: len,
        }
    }

    const KEPT: Avail = Avail {
        kept: true,
        cache_len: 0,
    };
    const NONE: Avail = Avail {
        kept: false,
        cache_len: 0,
    };

    /// Rule 9, `servable`: every way a piece is lent and every way it is not.
    #[test]
    fn a_piece_is_lent_only_from_what_this_bridge_holds_verified() {
        let t = three();
        let l = layout(&t.info, t.id).unwrap();
        let all = bits(5, &[0, 1, 2, 3, 4]);
        let full = |k: usize| ok([40_000, 0, 30_000, 6_000][k]);
        let from = |b: &[u8], av: &dyn Fn(usize) -> Avail, i| {
            servable(&l, Some(b), av, i).map(|v| v.iter().map(|s| s.from).collect::<Vec<_>>())
        };
        use Src::*;
        assert_eq!(
            from(&all, &full, 0),
            Some(vec![Cache]),
            "verified in the cache"
        );
        assert_eq!(
            from(&all, &full, 2),
            Some(vec![Cache, Zero, Cache]),
            "padding is zeros"
        );
        assert_eq!(from(&bits(5, &[1]), &full, 0), None, "its bit clear");
        let kept_a = |k: usize| if k == 0 { KEPT } else { NONE };
        assert_eq!(
            from(&bits(5, &[]), &kept_a, 0),
            Some(vec![Kept]),
            "a kept file, no bit needed"
        );
        assert_eq!(
            from(&bits(5, &[]), &kept_a, 2),
            None,
            "a piece shared with a file held nowhere"
        );
        let kept_ab = |k: usize| if k < 3 { KEPT } else { NONE };
        assert_eq!(
            from(&bits(5, &[]), &kept_ab, 2),
            Some(vec![Kept, Zero, Kept]),
            "two kept files"
        );
        let mix = |k: usize| if k == 0 { KEPT } else { full(k) };
        assert_eq!(
            from(&all, &mix, 2),
            Some(vec![Kept, Zero, Cache]),
            "kept and verified beside it"
        );
        assert_eq!(
            from(&bits(5, &[0, 1, 3, 4]), &mix, 2),
            None,
            "kept beside an unverified neighbour"
        );
        let cut = |k: usize| if k == 2 { ok(20_000) } else { full(k) };
        assert_eq!(
            from(&all, &cut, 3),
            None,
            "the cache file short of the bytes"
        );
        assert_eq!(
            from(&all, &cut, 2),
            Some(vec![Cache, Zero, Cache]),
            "short past this piece is fine"
        );
        assert_eq!(from(&all, &|_| NONE, 0), None, "no file at all");
        assert_eq!(servable(&l, None, full, 0), None, "while librqbit checks");
        assert_eq!(
            servable(&l, Some(&all), full, 5),
            None,
            "past the last piece"
        );
        let p = torrent(vec![f("x.bin", 100)], P, true);
        let lp = layout(&p.info, p.id).unwrap();
        assert_eq!(
            servable(&lp, Some(&[0x80]), |_| ok(100), 0),
            None,
            "private"
        );
        let big = torrent(vec![f("x.bin", 100)], 128 << 20, false);
        let lb = layout(&big.info, big.id).unwrap();
        assert_eq!(
            servable(&lb, Some(&[0x80]), |_| ok(100), 0),
            None,
            "pieces over 64 MiB"
        );
        let edge = torrent(vec![f("x.bin", 100)], 64 << 20, false);
        let le = layout(&edge.info, edge.id).unwrap();
        assert!(
            servable(&le, Some(&[0x80]), |_| ok(100), 0).is_some(),
            "64 MiB exactly"
        );
        // what have says is what servable gives
        let av = [ok(40_000), NONE, ok(20_000), ok(6_000)];
        assert_eq!(have_bits(&l, Some(&all), &av), bits(5, &[0, 1, 2]));
        assert_eq!(have_bits(&l, None, &av), bits(5, &[]));
    }

    fn places(l: &Lender, r: &Request, now: u64) -> Result<Places, Refusal> {
        l.admit(now, r)
    }

    fn req(ask: Ask, c: u64, epoch: [u8; 8]) -> Request {
        Request {
            ask,
            pid: Pid::parse("p1234abc").unwrap(),
            epoch,
            c,
            n: [7; 12],
            tid: [5; 20],
        }
    }

    /// Rule 9, the gate: a counter once, this run's epoch, a have a second, 2 a pair, 4 in all.
    #[test]
    fn a_request_is_admitted_once_in_its_epoch_and_within_the_places() {
        let e = [9; 8];
        let l = Lender::with_epoch(e);
        assert_eq!(l.next("p1234abc"), 0);
        let a = places(&l, &req(Ask::Piece(0), 5, e), 0).unwrap();
        assert_eq!(l.next("p1234abc"), 6);
        assert_eq!(
            places(&l, &req(Ask::Piece(0), 5, e), 0).err(),
            Some(Refusal::Epoch),
            "replayed"
        );
        assert_eq!(
            places(&l, &req(Ask::Piece(0), 6, [8; 8]), 0).err(),
            Some(Refusal::Epoch),
            "another epoch"
        );
        let b = places(&l, &req(Ask::Piece(1), 6, e), 0).unwrap();
        assert_eq!(
            places(&l, &req(Ask::Piece(2), 7, e), 0).err(),
            Some(Refusal::Slow),
            "a third for one pair"
        );
        drop(a);
        let a = places(&l, &req(Ask::Piece(2), 8, e), 0).unwrap();
        let other = |c, pid: &str| Request {
            pid: Pid::parse(pid).unwrap(),
            ..req(Ask::Piece(0), c, e)
        };
        let c = places(&l, &other(1, "p0000001"), 0).unwrap();
        let d = places(&l, &other(2, "p0000001"), 0).unwrap();
        assert_eq!(
            places(&l, &other(1, "p0000002"), 0).err(),
            Some(Refusal::Full),
            "4 in all"
        );
        drop((a, b, c, d));
        // a have once a second per pair and torrent
        let h = places(&l, &req(Ask::Have, 20, e), 1000).unwrap();
        drop(h);
        assert_eq!(
            places(&l, &req(Ask::Have, 21, e), 1999).err(),
            Some(Refusal::Slow)
        );
        let another = Request {
            tid: [6; 20],
            ..req(Ask::Have, 22, e)
        };
        assert!(places(&l, &another, 1999).is_ok(), "another torrent");
        assert!(
            places(&l, &req(Ask::Have, 23, e), 2000).is_ok(),
            "a second later"
        );
        assert!(
            places(&l, &req(Ask::Piece(0), 24, e), 2000).is_ok(),
            "pieces have no such rate"
        );
        // a have refused for want of a place does not use up its second
        let busy: Vec<Places> = (30..32)
            .map(|c| places(&l, &req(Ask::Piece(0), c, e), 5000).unwrap())
            .collect();
        assert_eq!(
            places(&l, &req(Ask::Have, 32, e), 5000).err(),
            Some(Refusal::Slow),
            "no place"
        );
        drop(busy);
        assert!(
            places(&l, &req(Ask::Have, 33, e), 5001).is_ok(),
            "the second was not taken"
        );
    }

    #[test]
    fn a_large_answer_may_take_as_long_as_the_asker_waits_for_it() {
        assert_eq!(send_bound(0), SEND_TIMEOUT);
        assert_eq!(send_bound(16 << 10), SEND_TIMEOUT);
        let big = 16 << 20;
        assert_eq!(send_bound(big), crate::relay::piece_timeout(big as u64));
        assert!(send_bound(big) > SEND_TIMEOUT, "not flat");
        for len in [big, big + 1, crate::relay::MAX_PIECE as usize] {
            assert!(
                CONN_DEADLINE >= READ_TIMEOUT + send_bound(len),
                "a connection outlives its longest answer"
            );
            let asked = crate::relay_pull::piece_bound(len as u64);
            assert!(asked < send_bound(len), "the asker gives up first");
        }
        assert_eq!(CONN_DEADLINE, Duration::from_secs(90));
    }

    #[test]
    fn a_pair_path_is_checked_as_lending_or_as_a_list() {
        let peer: SocketAddr = "192.168.1.33:5000".parse().unwrap();
        let host = ("192.168.1.20:6683", 6683);
        let have = "/pair/p1234abc/have/08ada5a7a6183aae1e09d831df6748d566095a10";
        let list = "/pair/p1234abc/list";
        assert_eq!(pair_path_ok(&Method::GET, have, host, peer, None), Ok(()));
        assert_eq!(
            pair_path_ok(&Method::HEAD, have, host, peer, None),
            Err(StatusCode::METHOD_NOT_ALLOWED),
            "lending: GET only"
        );
        assert_eq!(
            pair_path_ok(&Method::HEAD, list, host, peer, None),
            Ok(()),
            "a list may"
        );
        assert_eq!(
            pair_path_ok(&Method::GET, have, host, peer, Some(b"http://x")),
            Err(StatusCode::FORBIDDEN)
        );
        assert!(
            pair_path_ok(&Method::GET, "/pair/P1234ABC/have/x", host, peer, None).is_err(),
            "the id's shape"
        );
    }

    #[test]
    fn a_list_says_relay_only_to_a_pair_that_may_stream() {
        let full = serde_json::json!({ "v": 1, "etag": "0123456789abcdef", "torrents": [] });
        for asked in [None, Some("0123456789abcdef")] {
            let mut v = crate::share::list_answer(full.clone(), asked);
            mark_list(&mut v, true);
            assert_eq!(v["relay"], 1, "{asked:?}");
            assert_eq!(v["relayPiece"], 64 << 20, "{asked:?}");
            assert_eq!(v["etag"], "0123456789abcdef", "the etag is unchanged");
            let mut v = crate::share::list_answer(full.clone(), asked);
            mark_list(&mut v, false);
            assert!(v.get("relay").is_none() && v.get("relayPiece").is_none());
        }
    }

    #[test]
    fn the_query_is_exactly_its_four_fields() {
        assert_eq!(query(Some("e=1&c=2&n=3&m=4")), Some(["1", "2", "3", "4"]));
        assert_eq!(
            query(Some("m=4&n=3&c=2&e=1")),
            Some(["1", "2", "3", "4"]),
            "in any order"
        );
        for bad in [
            None,
            Some(""),
            Some("e=1&c=2&n=3"),
            Some("e=1&c=2&n=3&m=4&x=5"),
            Some("e=1&c=2&n=3&m=4&m=4"),
            Some("e=1&c=2&n=3&m"),
            Some("e=1&c=2&n=3&M=4"),
        ] {
            assert_eq!(query(bad), None, "{bad:?}");
        }
    }

    /// Rule 9, `relay_request_ok`: GET only, then the pair's list checks.
    #[test]
    fn a_lending_request_is_a_get_from_a_home_peer_without_an_origin() {
        let lan: SocketAddr = "192.168.1.40:5000".parse().unwrap();
        let ts: SocketAddr = "100.101.102.103:5000".parse().unwrap();
        let ok = |m: Method, h: &str, p: SocketAddr, o: Option<&[u8]>, pid: &str| {
            relay_request_ok(&m, (h, 6683), p, o, pid)
        };
        assert_eq!(
            ok(Method::GET, "192.168.1.20:6683", lan, None, "p1234abc"),
            Ok(())
        );
        assert_eq!(
            ok(Method::GET, "100.64.0.1:6683", ts, None, "p1234abc"),
            Ok(())
        );
        for (m, h, p, o, pid, code) in [
            (
                Method::HEAD,
                "192.168.1.20:6683",
                lan,
                None,
                "p1234abc",
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::POST,
                "192.168.1.20:6683",
                lan,
                None,
                "p1234abc",
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::GET,
                "mote.local:6683",
                lan,
                None,
                "p1234abc",
                StatusCode::FORBIDDEN,
            ),
            (
                Method::GET,
                "192.168.1.20:80",
                lan,
                None,
                "p1234abc",
                StatusCode::FORBIDDEN,
            ),
            (
                Method::GET,
                "192.168.1.20:6683",
                "203.0.113.9:5000".parse().unwrap(),
                None,
                "p1234abc",
                StatusCode::FORBIDDEN,
            ),
            (
                Method::GET,
                "192.168.1.20:6683",
                lan,
                Some(&b"http://x"[..]),
                "p1234abc",
                StatusCode::FORBIDDEN,
            ),
            (
                Method::GET,
                "192.168.1.20:6683",
                lan,
                Some(&b"null"[..]),
                "p1234abc",
                StatusCode::FORBIDDEN,
            ),
            (
                Method::GET,
                "192.168.1.20:6683",
                lan,
                None,
                "3f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40",
                StatusCode::NOT_FOUND,
            ),
        ] {
            assert_eq!(ok(m.clone(), h, p, o, pid), Err(code), "{m} {h} {p} {pid}");
        }
        assert!(is_relay_path("/pair/p1234abc/have/x"));
        assert!(is_relay_path("/pair/p1234abc/piece/x/0"));
        for p in [
            "/pair/p1234abc/list",
            "/pair/have/x",
            "/guest/k/list",
            "/knock",
            "/pair/p1234abc",
        ] {
            assert!(!is_relay_path(p), "{p}");
        }
    }

    // ---- the reads, in a temp dir ----

    /// What the log says of a `have`: the counts and nothing that names the torrent or the pair, and
    /// once a minute per pair.
    #[test]
    fn the_log_says_what_a_pair_was_told_once_a_minute() {
        let d = dir("told");
        let t = three();
        let l = layout(&t.info, t.id).unwrap();
        let h = held(&d.0, &t);
        std::fs::write(&h.bitv, bits(5, &[0, 2, 4])).unwrap();
        let answer = read_have(&h, &l, &[3; 8]).unwrap();
        assert_eq!(
            told_line(&answer, &l.g).as_deref(),
            Some("Motes: a paired bridge asked what this one holds of a torrent: 3 of 5 pieces")
        );
        assert_eq!(told_line(b"{}", &l.g), None);
        let g = Lender::with_epoch([1; 8]);
        assert!(g.say_due(5, "p0000001"));
        assert!(!g.say_due(5 + SAY_EVERY_MS - 1, "p0000001"));
        assert!(g.say_due(6, "p0000002"), "each pair its own");
        assert!(g.say_due(5 + SAY_EVERY_MS, "p0000001"));
        assert!(
            !g.say_due(6 + SAY_EVERY_MS, "p0000001"),
            "from the last one"
        );
    }

    #[test]
    fn a_piece_is_read_whole_and_only_when_it_hashes() {
        let d = dir("read");
        let t = three();
        let l = layout(&t.info, t.id).unwrap();
        let mut h = held(&d.0, &t);
        assert_eq!(read_piece(&h, &l, 0), None, "no bitfield: nothing verified");
        std::fs::write(&h.bitv, bits(5, &[0, 2, 4])).unwrap();
        for i in [0u32, 2, 4] {
            assert_eq!(
                read_piece(&h, &l, i).as_deref(),
                Some(piece_of(&t, i as usize)),
                "{i}"
            );
        }
        assert_eq!(read_piece(&h, &l, 1), None, "not verified");
        let have = read_have(&h, &l, &[3; 8]).unwrap();
        let got = have_ok(&have, &l.g).unwrap();
        assert_eq!((got.bits, got.epoch), (bits(5, &[0, 2, 4]), [3; 8]));
        // a bitfield of another length is none
        std::fs::write(&h.bitv, [0xff, 0xff]).unwrap();
        assert_eq!(read_piece(&h, &l, 0), None);
        // loaded: librqbit's bitfield, not the file; while it checks, nothing at all
        h.loaded = Some(Some(bits(5, &[1])));
        assert_eq!(read_piece(&h, &l, 1).as_deref(), Some(piece_of(&t, 1)));
        assert_eq!(read_piece(&h, &l, 0), None);
        h.loaded = Some(None);
        assert_eq!(read_piece(&h, &l, 1), None);
        assert!(
            have_ok(&read_have(&h, &l, &[3; 8]).unwrap(), &l.g)
                .unwrap()
                .bits
                == bits(5, &[])
        );
        // the index says the cache holds nothing
        h.loaded = Some(Some(bits(5, &[1])));
        h.cached = false;
        assert_eq!(read_piece(&h, &l, 1), None);
        h.cached = true;
        // bytes changed on disk under a set bit are never sent
        let a = h.cache.join("a.bin");
        let mut bytes = std::fs::read(&a).unwrap();
        bytes[P as usize + 5] ^= 1;
        std::fs::write(&a, &bytes).unwrap();
        assert_eq!(read_piece(&h, &l, 1), None, "fails its SHA-1");
    }

    #[test]
    fn a_kept_file_is_lent_whole_and_only_at_its_length() {
        let d = dir("kept");
        let t = torrent(vec![f("a.bin", 40_000), f("b.bin", 9_000)], P, false);
        let l = layout(&t.info, t.id).unwrap();
        let mut h = held(&d.0, &t);
        let keep = d.0.join("keep").join("A.bin");
        std::fs::create_dir_all(keep.parent().unwrap()).unwrap();
        std::fs::rename(h.cache.join("a.bin"), &keep).unwrap();
        h.kept[0] = Some(keep.clone());
        for i in [0u32, 1] {
            assert_eq!(
                read_piece(&h, &l, i).as_deref(),
                Some(piece_of(&t, i as usize)),
                "{i}"
            );
        }
        assert_eq!(
            read_piece(&h, &l, 2),
            None,
            "shares bytes with b, which is not verified"
        );
        std::fs::write(&h.bitv, bits(3, &[2])).unwrap();
        assert_eq!(
            read_piece(&h, &l, 2).as_deref(),
            Some(piece_of(&t, 2)),
            "b verified beside it"
        );
        let have = have_ok(&read_have(&h, &l, &[0; 8]).unwrap(), &l.g).unwrap();
        assert_eq!(have.bits, bits(3, &[0, 1, 2]));
        // while librqbit checks it, nothing at all, the kept file's pieces included
        h.loaded = Some(None);
        assert_eq!(read_piece(&h, &l, 0), None);
        let have = have_ok(&read_have(&h, &l, &[0; 8]).unwrap(), &l.g).unwrap();
        assert_eq!(have.bits, bits(3, &[]));
        h.loaded = None;
        assert!(read_piece(&h, &l, 0).is_some());
        // cut short: not whole, so not lent, and not announced
        let f = std::fs::OpenOptions::new().write(true).open(&keep).unwrap();
        f.set_len(39_999).unwrap();
        drop(f);
        assert_eq!(read_piece(&h, &l, 0), None);
        let have = have_ok(&read_have(&h, &l, &[0; 8]).unwrap(), &l.g).unwrap();
        assert_eq!(have.bits, bits(3, &[]));
        std::fs::remove_file(&keep).unwrap();
        assert_eq!(read_piece(&h, &l, 0), None, "gone");
    }

    // ---- sending ----

    #[tokio::test(start_paused = true)]
    async fn an_answer_holds_its_places_until_sent_and_never_past_its_bound() {
        use tokio_stream::StreamExt;
        let all = Arc::new(Semaphore::new(2));
        let take = |s: &Arc<Semaphore>| {
            Arc::new(Places {
                _pair: s.clone().try_acquire_owned().unwrap(),
                _all: Arc::new(Semaphore::new(1)).try_acquire_owned().unwrap(),
                large: OnceLock::new(),
            })
        };
        let body = timed_body(vec![1; 3 * CHUNK + 5], take(&all), SEND_TIMEOUT, no_cut());
        assert_eq!(all.available_permits(), 1);
        let sent = axum::body::to_bytes(body, 1 << 20).await.unwrap();
        assert_eq!(sent.len(), 3 * CHUNK + 5);
        assert_eq!(all.available_permits(), 2, "sent: let go");
        // a client that leaves lets them go at once
        drop(timed_body(vec![1; 10], take(&all), SEND_TIMEOUT, no_cut()));
        assert_eq!(all.available_permits(), 2);
        // a reader that stops reading: let go at the bound, and cut at its next chunk
        let mut s =
            timed_body(vec![2; 3 * CHUNK], take(&all), SEND_TIMEOUT, no_cut()).into_data_stream();
        assert_eq!(s.next().await.unwrap().unwrap().len(), CHUNK);
        tokio::time::sleep(SEND_TIMEOUT - Duration::from_millis(1)).await;
        assert_eq!(all.available_permits(), 1, "still within its bound");
        tokio::time::sleep(Duration::from_millis(2)).await;
        tokio::task::yield_now().await;
        assert_eq!(
            all.available_permits(),
            2,
            "let go at the bound, still unread"
        );
        assert!(s.next().await.unwrap().is_err());
        assert!(s.next().await.is_none());
        // the pair is turned off while its answer goes out: no further chunk, and the piece is let go
        // though nobody reads
        let l = Lender::with_epoch([1; 8]);
        let (cut, other) = (l.cut_of("p1234abc"), l.cut_of("p0000001"));
        let body = |cut| timed_body(vec![3; 3 * CHUNK], take(&all), SEND_TIMEOUT, cut);
        let mut s = body(cut).into_data_stream();
        let mut o = body(other).into_data_stream();
        assert_eq!(s.next().await.unwrap().unwrap().len(), CHUNK);
        assert_eq!(all.available_permits(), 0);
        l.forget("p1234abc");
        for _ in 0..3 {
            tokio::task::yield_now().await;
        }
        assert_eq!(all.available_permits(), 1, "let go unread");
        assert!(s.next().await.unwrap().is_err());
        assert!(s.next().await.is_none());
        assert_eq!(
            o.next().await.unwrap().unwrap().len(),
            CHUNK,
            "another pair's goes on"
        );
        l.only(&["p0000001".to_string()]);
        assert_eq!(
            o.next().await.unwrap().unwrap().len(),
            CHUNK,
            "it may stream"
        );
        l.only(&[]);
        assert!(o.next().await.unwrap().is_err(), "sharing was turned off");
        assert!(
            !l.cut_of("p1234abc").is_cancelled(),
            "turned on again: a new one"
        );
    }

    fn no_cut() -> CancellationToken {
        CancellationToken::new()
    }

    // ---- in process, over HTTP on 127.0.0.1 ----

    /// An index that can change and counts how often it was read whole.
    #[derive(Default)]
    struct Index {
        hashes: Mutex<Vec<Id20>>,
        reads: std::sync::atomic::AtomicUsize,
    }

    impl Holder for Index {
        fn held(&self, _: Id20) -> Option<Held> {
            None
        }

        fn lent(&self, _: Id20, _: &[usize]) {}

        fn hashes(&self) -> Vec<Id20> {
            self.reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            self.hashes.lock().unwrap().clone()
        }
    }

    impl Index {
        fn of(ids: &[u8]) -> Arc<Index> {
            let i = Index::default();
            *i.hashes.lock().unwrap() = ids.iter().map(|b| Id20::new([*b; 20])).collect();
            Arc::new(i)
        }

        fn reads(&self) -> usize {
            self.reads.load(std::sync::atomic::Ordering::SeqCst)
        }
    }

    fn pids(n: usize) -> Vec<String> {
        (0..n).map(|i| format!("p{i:07x}")).collect()
    }

    /// Rule 9, `Lender::resolve`: a pair's ids follow the index (a torrent taken away stops
    /// resolving at the next rebuild, a new one resolves within the throttle), an unknown id costs
    /// one rebuild a second at most, and only pairs that may stream keep a map.
    #[tokio::test]
    async fn a_pairs_torrent_ids_follow_the_index_at_most_once_a_second() {
        let l = Lender::with_epoch([1; 8]);
        let s = [3u8; 32];
        let ix = Index::of(&[1, 2]);
        let h = |b: u8| Id20::new([b; 20]);
        let live = pids(1);
        let p = live[0].as_str();
        let go = |now: u64, b: u8| l.resolve(now, (p, &s, &live), tid(&s, &h(b)), ix.clone());
        assert_eq!(go(0, 1).await, Some(h(1)));
        assert_eq!(ix.reads(), 1, "worked out once");
        assert_eq!(go(1, 2).await, Some(h(2)), "a known id: no rebuild");
        assert_eq!(ix.reads(), 1);
        // under another pair's secret the same torrent has another id
        assert_eq!(
            l.resolve(1, (p, &s, &live), tid(&[4; 32], &h(1)), ix.clone())
                .await,
            None
        );
        assert_eq!(ix.reads(), 1, "an unknown id within the second: none");
        // a torrent added: resolves once a second has passed, not before
        ix.hashes.lock().unwrap().push(h(3));
        assert_eq!(go(999, 3).await, None, "999 ms: not yet");
        assert_eq!(ix.reads(), 1);
        assert_eq!(go(1000, 3).await, Some(h(3)), "1000 ms: rebuilt");
        assert_eq!(ix.reads(), 2);
        // a torrent taken away: still known until the next rebuild, then gone
        ix.hashes.lock().unwrap().retain(|x| *x != h(1));
        assert_eq!(go(1500, 1).await, Some(h(1)), "known until rebuilt");
        assert_eq!(go(2000, 9).await, None, "an unknown id rebuilds");
        assert_eq!(ix.reads(), 3);
        assert_eq!(go(2001, 1).await, None, "taken away");
        assert_eq!(go(2001, 2).await, Some(h(2)));
    }

    #[tokio::test]
    async fn only_pairs_that_may_stream_keep_their_torrent_ids_and_never_more_than_their_bound() {
        let l = Lender::with_epoch([1; 8]);
        let s = [3u8; 32];
        let ix = Index::of(&[1]);
        let id = tid(&s, &Id20::new([1; 20]));
        let max = crate::nearby::MAX_PAIRS;
        let all = pids(max + 1);
        let held = |l: &Lender| {
            let mut v: Vec<String> = l.tids.lock().unwrap().keys().cloned().collect();
            v.sort();
            v
        };
        for p in &all[..max] {
            let got = l.resolve(0, (p, &s, &all), id, ix.clone()).await;
            assert!(got.is_some());
        }
        assert_eq!(held(&l), all[..max].to_vec());
        // one more than a bridge keeps pairs: the maps start again, never past the bound
        l.resolve(0, (&all[max], &s, &all), id, ix.clone()).await;
        assert_eq!(held(&l), vec![all[max].clone()]);
        for p in &all[..max] {
            l.resolve(0, (p, &s, &all), id, ix.clone()).await;
            assert!(l.tids.lock().unwrap().len() <= max, "never past the bound");
        }
        l.resolve(0, (&all[0], &s, &all), id, ix.clone()).await;
        // a pair switched off (no longer among those that may stream): its map goes at its
        // pair's next ask
        let some = held(&l);
        let (gone, kept) = (some[0].clone(), some[1].clone());
        let live: Vec<String> = all.iter().filter(|p| **p != gone).cloned().collect();
        l.resolve(0, (&kept, &s, &live), id, ix.clone()).await;
        assert!(!held(&l).contains(&gone), "switched off: dropped");
        assert!(held(&l).contains(&kept));
        // the ids alone: what is under way goes on
        let cut = l.cut_of(&kept);
        l.forget_ids(&kept);
        assert!(!held(&l).contains(&kept) && !cut.is_cancelled());
        l.resolve(0, (&kept, &s, &live), id, ix.clone()).await;
        assert!(held(&l).contains(&kept));
        // and taken away (or switched off) by the owner: at once
        l.forget(&kept);
        assert!(!held(&l).contains(&kept), "forgotten at once");
        assert!(cut.is_cancelled());
    }

    /// Item 1 of the PR #84 review: the MAC is checked before any index work, so a request from
    /// anyone who only saw a pid costs no rebuild and no map.
    #[tokio::test]
    async fn a_request_is_checked_before_any_torrent_id_is_worked_out() {
        let mut n = Nearby::new(crate::nearby::Data {
            bid: "aaaaaaaaaaaaaaaa".into(),
            ..Default::default()
        })
        .unwrap()
        .0;
        let (pid, secret) = pair(&mut n, true);
        let nearby = Arc::new(Mutex::new(n));
        let l = Arc::new(Lender::with_epoch([2; 8]));
        let ix = Index::of(&[1]);
        let one = Id20::new([1; 20]);
        let ask = |c: u64, id: [u8; 20], key: [u8; 32]| {
            let r = Request {
                ask: Ask::Have,
                pid: Pid::parse(&pid).unwrap(),
                epoch: [2; 8],
                c,
                n: [c as u8; 12],
                tid: id,
            };
            let q = format!(
                "e={}&c={c}&n={}&m={}",
                hex(&r.epoch),
                hex(&r.n),
                hex(&r.tag(&key))
            );
            (hex(&id), q)
        };
        let is_open: Mutex<Box<dyn Fn() -> bool>> = Mutex::new(Box::new(|| true));
        let now = std::cell::Cell::new(5000);
        let send = |(id, q): (String, String), who: &str| {
            let (l, ix, nearby, is_open) = (l.clone(), ix.clone(), &nearby, &is_open);
            let at = now.get();
            let who = who.to_string();
            async move {
                let a = Asked {
                    kind: "have",
                    pid: &who,
                    tid: &id,
                    index: None,
                    query: Some(&q),
                };
                let ip = "127.0.0.1".parse().unwrap();
                let open = || is_open.lock().unwrap()();
                answer(l, nearby, ix, open, (at, 7, ip), a).await.status()
            }
        };
        let good = tid(&secret, &one);
        // a bad MAC, another secret's MAC, an unknown pid: 404 and no index read, no map
        for (q, who) in [
            (ask(1, good, [9; 32]), pid.as_str()),
            (ask(2, [0; 20], [9; 32]), pid.as_str()),
            (ask(3, good, secret), "p0000000"),
        ] {
            assert_eq!(send(q, who).await, StatusCode::NOT_FOUND);
        }
        assert_eq!(ix.reads(), 0, "no index work before the MAC");
        assert!(l.tids.lock().unwrap().is_empty(), "and no map");
        // MAC'd: the id is worked out (the torrent is not held here, so still 404)
        assert_eq!(
            send(ask(4, good, secret), &pid).await,
            StatusCode::NOT_FOUND
        );
        assert_eq!(ix.reads(), 1);
        assert!(l.tids.lock().unwrap().contains_key(&pid));
        // sharing was turned off after the guard let the request in: refused before any torrent is
        // looked up, with what would have cut it already there
        l.only(&[]);
        now.set(7000);
        let (l2, pid2) = (l.clone(), pid.clone());
        *is_open.lock().unwrap() = Box::new(move || {
            assert!(l2.cuts.lock().unwrap().contains_key(&pid2));
            false
        });
        let r = send(ask(5, good, secret), &pid).await;
        assert_eq!(r, StatusCode::NOT_FOUND);
        assert!(l.tids.lock().unwrap().is_empty(), "not looked up");
        // the pair is taken away at that moment: the same
        now.set(9000);
        let (n2, l3, pid3) = (nearby.clone(), l.clone(), pid.clone());
        *is_open.lock().unwrap() = Box::new(move || {
            n2.lock().unwrap().data.pairs.retain(|p| p.pid != pid3);
            l3.forget(&pid3);
            true
        });
        let r = send(ask(6, good, secret), &pid).await;
        assert_eq!(r, StatusCode::NOT_FOUND);
        assert!(nearby.lock().unwrap().data.pairs.is_empty(), "it got there");
        assert!(l.tids.lock().unwrap().is_empty());
    }

    struct Client {
        port: u16,
        pid: String,
        secret: [u8; 32],
        epoch: [u8; 8],
        c: u64,
    }

    impl Client {
        fn path(&mut self, ask: Ask, hash: Id20) -> (String, Request) {
            let id = tid(&self.secret, &hash);
            self.path_id(ask, id)
        }

        /// A request MAC'd over the torrent id `id` as sent.
        fn path_id(&mut self, ask: Ask, id: [u8; 20]) -> (String, Request) {
            self.c += 1;
            let r = Request {
                ask,
                pid: Pid::parse(&self.pid).unwrap(),
                epoch: self.epoch,
                c: self.c,
                n: rand::random(),
                tid: id,
            };
            let (kind, idx) = match ask {
                Ask::Have => ("have", String::new()),
                Ask::Piece(i) => ("piece", format!("/{i}")),
            };
            let q = format!(
                "e={}&c={}&n={}&m={}",
                hex(&r.epoch),
                r.c,
                hex(&r.n),
                hex(&r.tag(&self.secret))
            );
            (
                format!("/pair/{}/{kind}/{}{idx}?{q}", self.pid, hex(&id)),
                r,
            )
        }

        async fn raw(
            &self,
            path: &str,
            head: &[(&str, &str)],
            m: reqwest::Method,
        ) -> (u16, Vec<u8>) {
            let c = reqwest::Client::builder().no_proxy().build().unwrap();
            let mut b = c.request(m, format!("http://127.0.0.1:{}{path}", self.port));
            for (k, v) in head {
                b = b.header(*k, *v);
            }
            let r = b.send().await.unwrap();
            (r.status().as_u16(), r.bytes().await.unwrap().to_vec())
        }

        /// One request, opened. -> status, the answer opened (or the body, refused)
        async fn ask(&mut self, ask: Ask, hash: Id20) -> (u16, Vec<u8>) {
            let (p, r) = self.path(ask, hash);
            let (code, b) = self.raw(&p, &[], reqwest::Method::GET).await;
            match crate::nearby::open_for(&self.secret, &r.aad(code), &b) {
                Some(open) => (code, open),
                None => (code, b),
            }
        }
    }

    /// A large piece over HTTP: whole, and only while there is room in memory for it; a small piece and a
    /// `have` are answered all the same. Its room is free again once it is sent.
    #[tokio::test]
    async fn a_large_piece_is_lent_within_its_room_and_a_small_one_beside_it() {
        let d = dir("large");
        let mut n = Nearby::new(crate::nearby::Data {
            bid: "aaaaaaaaaaaaaaaa".into(),
            ..Default::default()
        })
        .unwrap()
        .0;
        let (pid, secret) = pair(&mut n, true);
        const LARGE: u64 = 17 << 20;
        let big = torrent(vec![f("big.bin", LARGE as usize + 100)], LARGE, false);
        let small = three();
        let mut torrents: Vec<(Id20, Box<dyn Fn() -> Held + Send + Sync>)> = Vec::new();
        for (x, sub, all) in [(&big, "b", 2), (&small, "s", 5)] {
            let root = d.0.join(sub);
            std::fs::create_dir_all(&root).unwrap();
            held(&root, x);
            std::fs::write(root.join("x.bitv"), bits(all, &[0, 1])).unwrap();
            let (cache, files) = (root.join("cache").join(hex(&x.id.0)), x.files.len());
            torrents.push((
                x.id,
                Box::new(move || Held {
                    info: root.join("x.info"),
                    cache: cache.clone(),
                    bitv: root.join("x.bitv"),
                    cached: true,
                    kept: vec![None; files],
                    loaded: None,
                }),
            ));
        }
        let epoch = [0x5a; 8];
        let lender = Arc::new(Lender::with_epoch(epoch).reading_within(Duration::from_secs(120)));
        let host = Arc::new(Host {
            lender: lender.clone(),
            nearby: Mutex::new(n),
            torrents: Arc::new(Torrents(torrents, Default::default())),
            port: Default::default(),
        });
        let port = serve(host).await;
        let mut c = Client {
            port,
            pid,
            secret,
            epoch,
            c: 0,
        };
        let whole = lender.room.try_take(LARGE).unwrap();
        let other = lender.room.try_take(LARGE).unwrap();
        assert!(whole.is_some() && other.is_some());
        assert_eq!(c.ask(Ask::Piece(0), big.id).await, (503, vec![]), "no room");
        assert_eq!(c.ask(Ask::Have, big.id).await.0, 200);
        let (code, b) = c.ask(Ask::Piece(1), big.id).await;
        assert!(
            code == 200 && b == big.data[LARGE as usize..],
            "its short last piece"
        );
        assert_eq!(c.ask(Ask::Piece(0), small.id).await.0, 200);
        drop((whole, other));
        for _ in 0..3 {
            let (code, b) = c.ask(Ask::Piece(0), big.id).await;
            assert!(code == 200 && b == big.data[..LARGE as usize]);
        }
        let at = std::time::Instant::now();
        while lender.room.try_take(crate::relay::LARGE_ROOM).is_none() {
            assert!(
                at.elapsed() < Duration::from_secs(5),
                "its room is free again"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    /// Ask, allow with streaming on, then `have` and every piece over HTTP, sealed and checked;
    /// and the refusals of the routes themselves.
    #[tokio::test]
    async fn a_pair_that_may_stream_gets_what_is_held_and_nothing_else() {
        let d = dir("http");
        let t = three();
        let p = torrent(vec![f("p.bin", 20_000)], P, true);
        let big = torrent(vec![f("big.bin", 100)], 128 << 20, false);
        let mut n = Nearby::new(crate::nearby::Data {
            bid: "aaaaaaaaaaaaaaaa".into(),
            ..Default::default()
        })
        .unwrap()
        .0;
        let (pid, secret) = pair(&mut n, true);
        let (off_pid, off_secret) = {
            // a second bridge allowed without streaming
            let mut m = Nearby::new(crate::nearby::Data {
                bid: "cccccccccccccccc".into(),
                ..Default::default()
            })
            .unwrap()
            .0;
            let x = pair(&mut m, false);
            n.data.pairs.extend(m.data.pairs);
            x
        };
        let mut torrents: Vec<(Id20, Box<dyn Fn() -> Held + Send + Sync>)> = Vec::new();
        for (x, sub, set) in [
            (&t, "t", vec![0u32, 1, 2, 4]),
            (&p, "p", vec![0]),
            (&big, "b", vec![0]),
        ] {
            let root = d.0.join(sub);
            std::fs::create_dir_all(&root).unwrap();
            let h0 = held(&root, x);
            std::fs::write(
                &h0.bitv,
                bits(
                    x.files
                        .iter()
                        .map(|f| f.len)
                        .sum::<usize>()
                        .div_ceil(P as usize)
                        .max(1) as u32,
                    &set,
                ),
            )
            .unwrap();
            let (info, cache, bitv, kept) = (h0.info, h0.cache, h0.bitv, h0.kept);
            torrents.push((
                x.id,
                Box::new(move || Held {
                    info: info.clone(),
                    cache: cache.clone(),
                    bitv: bitv.clone(),
                    cached: true,
                    kept: kept.clone(),
                    loaded: None,
                }),
            ));
        }
        let epoch = [0x5a; 8];
        let host = Arc::new(Host {
            lender: Arc::new(Lender::with_epoch(epoch)),
            nearby: Mutex::new(n),
            torrents: Arc::new(Torrents(torrents, Default::default())),
            port: Default::default(),
        });
        let port = serve(host.clone()).await;
        let mut c = Client {
            port,
            pid: pid.clone(),
            secret,
            epoch: [0; 8],
            c: 0,
        };
        // the first ask learns the epoch, sealed
        let (code, b) = c.ask(Ask::Have, t.id).await;
        assert_eq!(code, 409);
        let v: serde_json::Value = serde_json::from_slice(&b).unwrap();
        assert_eq!(v, serde_json::json!({ "epoch": hex(&epoch), "next": 0 }));
        c.epoch = epoch;
        let (code, b) = c.ask(Ask::Have, t.id).await;
        assert_eq!(code, 200);
        let l = layout(&t.info, t.id).unwrap();
        let have = have_ok(&b, &l.g).unwrap();
        assert_eq!((have.bits, have.epoch), (bits(5, &[0, 1, 2, 4]), epoch));
        assert!(
            host.nearby.lock().unwrap().view(
                0,
                &crate::nearby::Facts {
                    name: "x",
                    here: None,
                    nets: vec![],
                    port: true,
                    own: false,
                }
            )["pairs"][0]["used"]
                == 7
        );
        let lent = || std::mem::take(&mut *host.torrents.1.lock().unwrap());
        assert!(lent().is_empty(), "asking what is held lends nothing");
        for i in [0u32, 1, 2, 4] {
            let (code, b) = c.ask(Ask::Piece(i), t.id).await;
            assert_eq!(code, 200, "{i}");
            assert!(piece_ok(&b, i, &l.g), "{i}");
            assert_eq!(b, piece_of(&t, i as usize));
        }
        // the files with bytes in each, never the padding between them
        let of: Vec<(Id20, Vec<usize>)> = [vec![0], vec![0], vec![0, 2], vec![2, 3]]
            .map(|f| (t.id, f))
            .into();
        assert_eq!(lent(), of);
        let (code, b) = c.ask(Ask::Have, t.id).await;
        assert_eq!((code, b.len()), (429, 0), "a second have within the second");
        for (why, ask, hash) in [
            ("a piece not held", Ask::Piece(3), t.id),
            ("past the last piece", Ask::Piece(5), t.id),
            ("a private torrent", Ask::Piece(0), p.id),
            ("its have too", Ask::Have, p.id),
            ("pieces over 64 MiB", Ask::Piece(0), big.id),
            ("not in the index", Ask::Piece(0), Id20::new([1; 20])),
        ] {
            let (code, b) = c.ask(ask, hash).await;
            assert_eq!((code, b.len()), (404, 0), "{why}");
        }
        assert!(lent().is_empty(), "nothing was lent");
        // a pair made by a play link is lent to alike: never a private torrent
        let mut by_link = {
            let (pid, secret) = crate::playlink::tests::claimed(&mut host.nearby.lock().unwrap());
            Client {
                port,
                pid,
                secret,
                epoch,
                c: 0,
            }
        };
        assert_eq!(by_link.ask(Ask::Piece(0), t.id).await.0, 200);
        assert_eq!(by_link.ask(Ask::Piece(0), p.id).await, (404, vec![]));
        assert_eq!(by_link.ask(Ask::Have, p.id).await, (404, vec![]));
        // a replayed request: refused, sealed for a 409 only, and not counted as a use
        let (path, r) = c.path(Ask::Piece(0), t.id);
        assert_eq!(c.raw(&path, &[], reqwest::Method::GET).await.0, 200);
        let used = || {
            let mut n = host.nearby.lock().unwrap();
            let f = crate::nearby::Facts {
                name: "x",
                here: None,
                nets: vec![],
                port: true,
                own: false,
            };
            n.view(0, &f)["pairs"][0]["used"].clone()
        };
        host.nearby
            .lock()
            .unwrap()
            .note_use(&pid, 1, "127.0.0.1".parse().unwrap());
        let (code, b) = c.raw(&path, &[], reqwest::Method::GET).await;
        assert_eq!(code, 409, "replayed");
        assert_eq!(used(), 1, "a replay is no use");
        assert!(b.len() > SEAL_EXTRA, "sealed: only the pair reads it");
        assert!(crate::nearby::open_for(&secret, &r.aad(409), &b).is_some());
        assert!(
            crate::nearby::open_for(&secret, &r.aad(200), &b).is_none(),
            "a refusal does not open as an answer"
        );
        // the path names the torrent by this pair's id only: not its hash, not another pair's id
        // (each MAC'd as sent, so the id, not the MAC, is refused)
        for (bad, why) in [
            (t.id.0, "the info-hash itself"),
            (tid(&off_secret, &t.id), "another pair's id"),
            ([0; 20], "no torrent's id"),
        ] {
            let (p, _) = c.path_id(Ask::Piece(0), bad);
            assert_eq!(
                c.raw(&p, &[], reqwest::Method::GET).await,
                (404, vec![]),
                "{why}"
            );
        }
        // the MAC binds the id as sent: another id under this request's MAC is refused
        let (good, _) = c.path(Ask::Piece(0), t.id);
        let mine = hex(&tid(&secret, &t.id));
        let moved = good.replacen(&mine, &hex(&tid(&secret, &big.id)), 1);
        assert_eq!(
            c.raw(&moved, &[], reqwest::Method::GET).await,
            (404, vec![]),
            "an id the MAC was not made over"
        );
        let tampered = format!(
            "{}{}",
            &good[..good.len() - 1],
            if good.ends_with('0') { "1" } else { "0" }
        );
        assert_eq!(
            c.raw(&tampered, &[], reqwest::Method::GET).await,
            (404, vec![]),
            "a bad MAC"
        );
        assert_eq!(
            c.raw(&good, &[], reqwest::Method::GET).await.0,
            200,
            "as sent"
        );
        // the last counter is never taken
        let mut last = Client {
            port,
            pid: pid.clone(),
            secret,
            epoch,
            c: u64::MAX - 1,
        };
        assert_eq!(last.ask(Ask::Piece(0), t.id).await.0, 409, "u64::MAX");
        // another epoch: an old run's
        let mut old = Client {
            port,
            pid: pid.clone(),
            secret,
            epoch: [1; 8],
            c: 100,
        };
        assert_eq!(old.ask(Ask::Piece(0), t.id).await.0, 409);
        // a bad MAC, another pair's key, a pair that may not stream, an unknown one
        let mut wrong = Client {
            port,
            pid: pid.clone(),
            secret: [9; 32],
            epoch,
            c: 500,
        };
        assert_eq!(wrong.ask(Ask::Piece(0), t.id).await, (404, vec![]));
        let mut off = Client {
            port,
            pid: off_pid.clone(),
            secret: off_secret,
            epoch,
            c: 0,
        };
        assert_eq!(
            off.ask(Ask::Piece(0), t.id).await,
            (404, vec![]),
            "stream off"
        );
        let mut gone = Client {
            port,
            pid: "p0000000".into(),
            secret,
            epoch,
            c: 0,
        };
        assert_eq!(gone.ask(Ask::Piece(0), t.id).await, (404, vec![]));
        // the request itself
        let (path, _) = c.path(Ask::Piece(0), t.id);
        let here = format!("127.0.0.1:{port}");
        for (head, m, code) in [
            (vec![("host", "localhost")], reqwest::Method::GET, 403),
            (
                vec![("host", here.as_str()), ("origin", "http://127.0.0.1:8137")],
                reqwest::Method::GET,
                403,
            ),
            (vec![], reqwest::Method::HEAD, 405),
            (vec![], reqwest::Method::POST, 405),
        ] {
            assert_eq!(c.raw(&path, &head, m.clone()).await.0, code, "{head:?} {m}");
        }
        let key = "3f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40";
        let as_guest = path.replacen(&pid, key, 1);
        assert_eq!(
            c.raw(&as_guest, &[], reqwest::Method::GET).await,
            (404, vec![]),
            "a link's key"
        );
        let extra = format!("{path}&x=1");
        assert_eq!(
            c.raw(&extra, &[], reqwest::Method::GET).await,
            (404, vec![]),
            "another field"
        );
        // over the places: 2 a pair (429), 4 in all (503)
        let r = |pid: &str, cc| Request {
            ask: Ask::Piece(0),
            pid: Pid::parse(pid).unwrap(),
            epoch,
            c: cc,
            n: [0; 12],
            tid: tid(&secret, &t.id),
        };
        let held: Vec<Places> = (0..2)
            .map(|i| host.lender.admit(0, &r(&pid, 1000 + i)).unwrap())
            .collect();
        c.c = 2000;
        assert_eq!(
            c.ask(Ask::Piece(0), t.id).await,
            (429, vec![]),
            "this pair's two are taken"
        );
        drop(held);
        let more: Vec<Places> = ["p7777777", "p7777777", "p6666666", "p6666666"]
            .iter()
            .enumerate()
            .map(|(i, p)| host.lender.admit(0, &r(p, i as u64)).unwrap())
            .collect();
        assert_eq!(
            c.ask(Ask::Piece(0), t.id).await.0,
            503,
            "all four are taken"
        );
        drop(more);
        assert_eq!(c.ask(Ask::Piece(0), t.id).await.0, 200);
        // the owner turns streaming off
        let _ = host
            .nearby
            .lock()
            .unwrap()
            .set_stream(&pid, false, |_| Ok::<(), ()>(()));
        assert_eq!(c.ask(Ask::Piece(0), t.id).await, (404, vec![]));
    }
}

/// What the lending tests use, and the asking side's (`relay_pull.rs`) against a real lender: test
/// torrents, their files in a temp dir, and the two routes served on 127.0.0.1 as `api.rs` serves them.
#[cfg(test)]
pub mod testkit {
    use super::*;
    use aws_lc_rs::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};

    pub const P: u64 = 16384;

    /// One file of a test torrent: its path, its bytes (a padding file: zeros, not on disk).
    pub struct F {
        pub path: Vec<&'static str>,
        pub len: usize,
        pub pad: bool,
    }

    pub fn f(path: &'static str, len: usize) -> F {
        F {
            path: path.split('/').collect(),
            len,
            pad: false,
        }
    }

    pub fn pad(len: usize) -> F {
        F {
            path: vec![".pad", "x"],
            len,
            pad: true,
        }
    }

    pub fn bs(o: &mut Vec<u8>, b: &[u8]) {
        o.extend_from_slice(format!("{}:", b.len()).as_bytes());
        o.extend_from_slice(b);
    }

    pub fn int(o: &mut Vec<u8>, n: u64) {
        o.extend_from_slice(format!("i{n}e").as_bytes());
    }

    pub struct T {
        pub info: Vec<u8>,
        pub id: Id20,
        pub data: Vec<u8>,
        pub files: Vec<F>,
    }

    /// A torrent of these files (one alone: a single-file torrent), its bytes a pattern.
    pub fn torrent(files: Vec<F>, piece: u64, private: bool) -> T {
        let mut data = Vec::new();
        for (k, x) in files.iter().enumerate() {
            data.extend((0..x.len).map(|i| {
                if x.pad {
                    0
                } else {
                    (i * 7 + k * 13 + i / 251) as u8
                }
            }));
        }
        let hashes: Vec<u8> = data
            .chunks(piece as usize)
            .flat_map(|c| digest(&SHA1_FOR_LEGACY_USE_ONLY, c).as_ref().to_vec())
            .collect();
        let mut o = b"d".to_vec();
        if files.len() == 1 {
            bs(&mut o, b"length");
            int(&mut o, files[0].len as u64);
            bs(&mut o, b"name");
            bs(&mut o, files[0].path[0].as_bytes());
        } else {
            bs(&mut o, b"files");
            o.push(b'l');
            for x in &files {
                o.push(b'd');
                if x.pad {
                    bs(&mut o, b"attr");
                    bs(&mut o, b"p");
                }
                bs(&mut o, b"length");
                int(&mut o, x.len as u64);
                bs(&mut o, b"path");
                o.push(b'l');
                for c in &x.path {
                    bs(&mut o, c.as_bytes());
                }
                o.extend_from_slice(b"ee");
            }
            o.push(b'e');
            bs(&mut o, b"name");
            bs(&mut o, b"t");
        }
        bs(&mut o, b"piece length");
        int(&mut o, piece);
        bs(&mut o, b"pieces");
        bs(&mut o, &hashes);
        if private {
            bs(&mut o, b"private");
            int(&mut o, 1);
        }
        o.push(b'e');
        let id = Id20::new(
            digest(&SHA1_FOR_LEGACY_USE_ONLY, &o)
                .as_ref()
                .try_into()
                .unwrap(),
        );
        T {
            info: o,
            id,
            data,
            files,
        }
    }

    /// a (40,000 bytes: pieces 0-2), padding (1,000), b (30,000: pieces 2-4), c (6,000: piece 4)
    pub fn three() -> T {
        torrent(
            vec![
                f("a.bin", 40_000),
                pad(1_000),
                f("d/b.bin", 30_000),
                f("c.bin", 6_000),
            ],
            P,
            false,
        )
    }

    pub fn bits(n: u32, set: &[u32]) -> Vec<u8> {
        let mut b = vec![0u8; (n as usize).div_ceil(8)];
        for &i in set {
            b[i as usize / 8] |= 0x80 >> (i % 8);
        }
        b
    }

    pub struct Dir(pub PathBuf);

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    pub fn dir(name: &str) -> Dir {
        let d = std::env::temp_dir().join(format!("mote-lend-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        Dir(d)
    }

    /// The torrent's files written into a cache folder (padding never), its info dict and no `.bitv`.
    pub fn held(d: &Path, t: &T) -> Held {
        let cache = d.join("cache").join(hex(&t.id.0));
        let mut at = 0;
        for x in &t.files {
            if !x.pad {
                let p = x.path.iter().fold(cache.clone(), |p, c| p.join(c));
                std::fs::create_dir_all(p.parent().unwrap()).unwrap();
                std::fs::write(&p, &t.data[at..at + x.len]).unwrap();
            }
            at += x.len;
        }
        let info = d.join("x.info");
        std::fs::write(&info, &t.info).unwrap();
        Held {
            info,
            cache,
            bitv: d.join("x.bitv"),
            cached: true,
            kept: vec![None; t.files.len()],
            loaded: None,
        }
    }

    pub fn piece_of(t: &T, i: usize) -> &[u8] {
        &t.data[i * P as usize..((i + 1) * P as usize).min(t.data.len())]
    }

    /// And what was lent of them.
    pub struct Torrents(
        pub Vec<(Id20, Box<dyn Fn() -> Held + Send + Sync>)>,
        pub Mutex<Vec<(Id20, Vec<usize>)>>,
    );

    impl Holder for Torrents {
        fn held(&self, id: Id20) -> Option<Held> {
            self.0.iter().find(|(h, _)| *h == id).map(|(_, f)| f())
        }

        fn lent(&self, id: Id20, files: &[usize]) {
            self.1.lock().unwrap().push((id, files.to_vec()));
        }

        fn hashes(&self) -> Vec<Id20> {
            self.0.iter().map(|(h, _)| *h).collect()
        }
    }

    pub struct Host {
        pub lender: Arc<Lender>,
        pub nearby: Mutex<Nearby>,
        pub torrents: Arc<Torrents>,
        pub port: std::sync::atomic::AtomicU16,
    }

    pub type St = axum::extract::State<Arc<Host>>;

    /// A clock that runs, as the bridge's own (a `have` a second).
    fn clock() -> u64 {
        static T0: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
        let t0 = T0.get_or_init(std::time::Instant::now);
        5000 + t0.elapsed().as_millis() as u64
    }

    /// The two routes as `api.rs` serves them, `share_guard`'s lending checks included.
    pub async fn serve(h: Arc<Host>) -> u16 {
        serve_stoppable(h).await.0
    }

    /// `serve`, and the handle that stops listening (a lender that goes away).
    pub async fn serve_stoppable(h: Arc<Host>) -> (u16, tokio::task::AbortHandle) {
        use axum::{
            extract::{ConnectInfo, Path as P, RawQuery},
            http::HeaderMap,
            routing::get,
            Router,
        };
        async fn go(
            h: Arc<Host>,
            (m, hd, peer): (Method, HeaderMap, SocketAddr),
            (kind, pid, tid, index): (&str, &str, &str, Option<&str>),
            q: Option<String>,
        ) -> Response {
            let port = h.port.load(std::sync::atomic::Ordering::Relaxed);
            let host = hd
                .get(header::HOST)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("");
            let origin = hd.get(header::ORIGIN).map(|v| v.as_bytes());
            let path = format!("/pair/{pid}/{kind}/{tid}");
            if let Err(c) = pair_path_ok(&m, &path, (host, port), peer, origin) {
                return c.into_response();
            }
            let a = Asked {
                kind,
                pid,
                tid,
                index,
                query: q.as_deref(),
            };
            answer(
                h.lender.clone(),
                &h.nearby,
                h.torrents.clone(),
                || true,
                (clock(), 7, peer.ip()),
                a,
            )
            .await
        }
        let have = |axum::extract::State(h): St,
                    m: Method,
                    hd: HeaderMap,
                    ConnectInfo(peer): ConnectInfo<SocketAddr>,
                    P((pid, hash)): P<(String, String)>,
                    RawQuery(q): RawQuery| async move {
            go(h, (m, hd, peer), ("have", &pid, &hash, None), q).await
        };
        let piece = |axum::extract::State(h): St,
                     m: Method,
                     hd: HeaderMap,
                     ConnectInfo(peer): ConnectInfo<SocketAddr>,
                     P((pid, hash, i)): P<(String, String, String)>,
                     RawQuery(q): RawQuery| async move {
            go(h, (m, hd, peer), ("piece", &pid, &hash, Some(&i)), q).await
        };
        let app = Router::new()
            .route(HAVE, get(have))
            .route(PIECE, get(piece))
            .with_state(h.clone());
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        h.port.store(port, std::sync::atomic::Ordering::Relaxed);
        let task = tokio::spawn(async move {
            axum::serve(l, app.into_make_service_with_connect_info::<SocketAddr>()).await
        });
        (port, task.abort_handle())
    }

    /// The pair as the asking bridge holds it: `nearby`'s own ask, the owner's allow (`stream`).
    pub fn pair(n: &mut Nearby, stream: bool) -> (String, [u8; 32]) {
        use crate::nearby::{parse_knock, Asker, Found, Net, Step, Verdict};
        let nets = vec![Net {
            ip: "127.0.0.2".parse().unwrap(),
            mask: "255.0.0.0".parse().unwrap(),
        }];
        n.data.show_on(&nets[0].cidr());
        let f = Found {
            bid: n.data.bid.clone(),
            name: "DESK-PC".into(),
            ip: "127.0.0.1".parse().unwrap(),
            port: 6683,
            pk: n.public_key(),
            also: Vec::new(),
        };
        let mut a = Asker::new(&f, "bbbbbbbbbbbbbbbb", "anna-laptop").unwrap();
        let mut turn = |n: &mut Nearby, now| {
            let k = parse_knock(a.body().to_string().as_bytes()).unwrap();
            let (code, v) = n.knock(now, "127.0.0.1".parse().unwrap(), &nets, &k);
            a.step(code, &v.unwrap_or_default())
        };
        assert_eq!(turn(n, 0), Step::Reveal);
        assert_eq!(turn(n, 10), Step::Wait);
        let facts = crate::nearby::Facts {
            name: "DESK-PC",
            here: None,
            nets: vec![],
            port: true,
            own: false,
        };
        let rid = n.view(10, &facts)["asking"][0]["rid"]
            .as_str()
            .unwrap()
            .to_string();
        let v = Verdict {
            rid,
            allow: true,
            block: false,
            stream,
            back: false,
        };
        n.answer(10, 1, &v, |_| Ok::<(), ()>(())).unwrap();
        let Step::Yes(pid) = turn(n, 2000) else {
            panic!("allowed")
        };
        (pid, a.secret())
    }
}
