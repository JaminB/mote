//! The loopback seeder ("shim") for Mote-to-Mote streaming: a tiny BitTorrent peer on
//! 127.0.0.1 that this bridge's own librqbit dials like any other peer (through `initial_peers`),
//! which answers piece requests with pieces a `PieceSource` fetched (the paired bridges that lend:
//! `relay_pull::Motes`), each checked against the torrent's own info dict before a byte of it is
//! sent. Started by `relay_pull::Pull` the first time a torrent has a lender, with `own_socket` as
//! its admission: only a socket whose other end this process holds.
//!
//! Memory: at most two pieces per connection (the one being sent and the one fetched ahead; the
//! one being sent is dropped before another is fetched), each at most `relay::MAX_PIECE`, plus a
//! bitfield and up to `QUEUE` queued requests (12 bytes each) and one frame of `MAX_FRAME`; at
//! most `MAX_CONNS` connections; and at most `FETCHES` pieces being fetched at once in all. So
//! at most 2 x 16 MiB per torrent attached, and never more than 16 held plus 4 arriving pieces:
//! 320 MiB at the caps with 16 MiB pieces.

use crate::relay::{bit, bitfield_ok, piece_ok, Geometry, MAX_PIECE};
use std::collections::{HashSet, VecDeque};
use std::future::Future;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, watch, OwnedSemaphorePermit, Semaphore};
use tokio::task::{AbortHandle, JoinHandle, JoinSet};
use tokio::time::{interval_at, timeout, Instant, Interval, MissedTickBehavior};

pub type Hash = [u8; 20];

/// librqbit drops a peer it has heard nothing from for 10 s (its read timeout).
pub const KEEPALIVE: Duration = Duration::from_secs(3);
/// The least time a requested piece is given before the connection closes (`piece_timeout`).
pub const PIECE_TIMEOUT: Duration = Duration::from_secs(8);
/// The slowest source a whole piece is waited for: 2 Mbit/s (a Tailscale relay is slower than
/// 2 MB/s, where 8 s would fail every 16 MiB piece, each failure costing librqbit's backoff).
pub const SLOWEST_BPS: u64 = 256 * 1024;
/// librqbit writes its handshake first, at once: a socket silent this long is not librqbit.
pub const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(2);
pub const WRITE_TIMEOUT: Duration = Duration::from_secs(10);
/// librqbit sends a keepalive every 120 s when it has nothing else to say.
pub const IDLE_READ: Duration = Duration::from_secs(240);
/// Connections served at once (past the handshake).
pub const MAX_CONNS: usize = 16;
/// Sockets still handshaking, counted apart from the served ones; a new one past this closes
/// the oldest of them, so silent sockets never keep librqbit out.
pub const MAX_HANDSHAKING: usize = 32;
/// Pieces being fetched at once, over every connection.
pub const FETCHES: usize = 4;
/// librqbit's read buffer for one peer (librqbit 9.1 `read_buf.rs:13`, `BUFLEN = 0x8000`): a
/// message must fit in it whole (`Message::deserialize` needs a bitfield contiguous, and
/// `read_message` fails with `ReadBufFull` once the buffer is full and bytes are still missing).
pub const LIBRQBIT_READ_BUF: usize = 0x8000;
pub const MAX_FRAME: u32 = 128 * 1024;
pub const MAX_CHUNK: u32 = 16 * 1024;
/// Requests read and not yet answered: the reader waits beyond this.
pub const QUEUE: usize = 256;
/// New pieces told one by one; more go as a whole bitfield.
pub const HAVES_MAX: usize = 8;
pub const HANDSHAKE_LEN: usize = 68;
const PSTR: &[u8; 19] = b"BitTorrent protocol";

const CHOKE: u8 = 0;
const UNCHOKE: u8 = 1;
const INTERESTED: u8 = 2;
const NOT_INTERESTED: u8 = 3;
const HAVE: u8 = 4;
const BITFIELD: u8 = 5;
const REQUEST: u8 = 6;
const PIECE: u8 = 7;
const CANCEL: u8 = 8;

/// Where the pieces come from (the Motes that lend them: `relay_pull::Motes`).
pub trait PieceSource: Send + Sync + 'static {
    /// The pieces held now, as a BitTorrent bitfield (high bit first); `None` when unknown.
    fn have(&self, hash: &Hash) -> Option<Vec<u8>>;
    /// Bumped whenever `have` may answer differently.
    fn changed(&self) -> watch::Receiver<u64>;
    /// One whole piece, unverified: the shim checks it.
    fn fetch(&self, hash: Hash, index: u32)
        -> impl Future<Output = Result<Vec<u8>, String>> + Send;
}

/// A torrent the shim may serve: indexed, running, not private. Anything else is `None`. Called on
/// the accept path with no lock held; it must answer at once and never block.
pub type Lookup = Arc<dyn Fn(&Hash) -> Option<Arc<Geometry>> + Send + Sync>;

/// Whether a socket may talk to the shim at all, asked before anything is read (the bridge's:
/// `own_socket`, this process's own). Must not block.
pub type Admit = Arc<dyn Fn(&TcpStream) -> bool + Send + Sync>;

/// How long a requested piece is waited for: `PIECE_TIMEOUT`, or the piece at `SLOWEST_BPS`,
/// whichever is longer, at most a `MAX_PIECE` piece at that rate (`PieceSource::fetch` gives a
/// whole piece and no progress, so the bound is the whole piece's).
pub fn piece_timeout(len: u64) -> Duration {
    let at_slowest = Duration::from_millis(len.min(MAX_PIECE).saturating_mul(1000) / SLOWEST_BPS);
    at_slowest.max(PIECE_TIMEOUT)
}

/// The bytes of a bitfield message of `g`: what librqbit must hold at once.
pub fn bitfield_frame(g: &Geometry) -> usize {
    5 + g.bitfield_bytes()
}

#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    Protocol,
    PeerId,
    Unknown,
    TooBig,
    Busy,
}

/// An incoming handshake: BitTorrent's, from this session's own librqbit (its peer id), for a
/// torrent the lookup allows with pieces small enough to lend and a bitfield librqbit can read.
/// Whether the torrent is already served is `claim`'s, under the lock this never takes.
pub fn handshake_ok(
    b: &[u8; HANDSHAKE_LEN],
    own_peer_id: &Hash,
    lookup: &dyn Fn(&Hash) -> Option<Arc<Geometry>>,
) -> Result<(Hash, Arc<Geometry>), Refusal> {
    if b[0] != 19 || &b[1..20] != PSTR {
        return Err(Refusal::Protocol);
    }
    let hash: Hash = b[28..48].try_into().unwrap();
    if &b[48..68] != own_peer_id {
        return Err(Refusal::PeerId);
    }
    let g = lookup(&hash).ok_or(Refusal::Unknown)?;
    if !g.lendable() || bitfield_frame(&g) > LIBRQBIT_READ_BUF {
        return Err(Refusal::TooBig);
    }
    Ok((hash, g))
}

/// One connection per torrent.
pub fn claim(open: &mut HashSet<Hash>, hash: Hash) -> Result<(), Refusal> {
    open.insert(hash).then_some(()).ok_or(Refusal::Busy)
}

/// Ours: no extension bits, so librqbit sends no extended messages.
pub fn handshake(hash: &Hash, peer_id: &Hash) -> [u8; HANDSHAKE_LEN] {
    let mut b = [0u8; HANDSHAKE_LEN];
    b[0] = 19;
    b[1..20].copy_from_slice(PSTR);
    b[28..48].copy_from_slice(hash);
    b[48..68].copy_from_slice(peer_id);
    b
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Block {
    pub index: u32,
    pub begin: u32,
    pub length: u32,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Msg {
    KeepAlive,
    Choke,
    Unchoke,
    Interested,
    NotInterested,
    Have(u32),
    Bitfield,
    Request(Block),
    Cancel(Block),
}

pub fn frame_len_ok(len: u32) -> bool {
    len <= MAX_FRAME
}

/// A chunk of one piece: 16 KiB at most, inside the piece.
pub fn block_ok(b: &Block, g: &Geometry) -> bool {
    let Some(len) = g.len_of(b.index) else {
        return false;
    };
    b.length > 0 && b.length <= MAX_CHUNK && u64::from(b.begin) + u64::from(b.length) <= len
}

fn u32_at(p: &[u8], at: usize) -> u32 {
    u32::from_be_bytes(p[at..at + 4].try_into().unwrap())
}

/// A message librqbit may send a seed, by its exact length; anything else (a piece, an extended
/// message we never offered, an unknown id) closes the connection.
pub fn parse_message(body: &[u8], g: &Geometry) -> Option<Msg> {
    let Some((&id, p)) = body.split_first() else {
        return Some(Msg::KeepAlive);
    };
    let block = |p: &[u8]| Block {
        index: u32_at(p, 0),
        begin: u32_at(p, 4),
        length: u32_at(p, 8),
    };
    Some(match (id, p.len()) {
        (CHOKE, 0) => Msg::Choke,
        (UNCHOKE, 0) => Msg::Unchoke,
        (INTERESTED, 0) => Msg::Interested,
        (NOT_INTERESTED, 0) => Msg::NotInterested,
        (HAVE, 4) if u32_at(p, 0) < g.pieces() => Msg::Have(u32_at(p, 0)),
        (BITFIELD, n) if n == g.bitfield_bytes() => Msg::Bitfield,
        (REQUEST, 12) if block_ok(&block(p), g) => Msg::Request(block(p)),
        (CANCEL, 12) => Msg::Cancel(block(p)),
        _ => return None,
    })
}

pub const KEEPALIVE_MSG: [u8; 4] = [0; 4];

pub fn message(id: u8, payload: &[u8]) -> Vec<u8> {
    let mut m = Vec::with_capacity(5 + payload.len());
    m.extend_from_slice(&(payload.len() as u32 + 1).to_be_bytes());
    m.push(id);
    m.extend_from_slice(payload);
    m
}

pub fn piece_msg(b: &Block, data: &[u8]) -> Vec<u8> {
    let mut m = Vec::with_capacity(13 + data.len());
    m.extend_from_slice(&(data.len() as u32 + 9).to_be_bytes());
    m.push(PIECE);
    m.extend_from_slice(&b.index.to_be_bytes());
    m.extend_from_slice(&b.begin.to_be_bytes());
    m.extend_from_slice(data);
    m
}

/// What librqbit is told when the source's pieces change.
#[derive(Debug, PartialEq, Eq)]
pub enum Announce {
    Nothing,
    Haves(Vec<u32>),
    /// Replaces what librqbit knew: also how a piece the source lost is taken back.
    Bitfield(Vec<u8>),
}

pub fn announce(told: &[u8], now: &[u8], pieces: u32) -> Announce {
    if told == now {
        return Announce::Nothing;
    }
    let lost = (0..pieces).any(|i| bit(told, i) && !bit(now, i));
    let new: Vec<u32> = (0..pieces)
        .filter(|&i| bit(now, i) && !bit(told, i))
        .collect();
    if lost || new.len() > HAVES_MAX {
        Announce::Bitfield(now.to_vec())
    } else {
        Announce::Haves(new)
    }
}

/// The source's pieces as a bitfield of this torrent, none when it answers anything else.
pub fn held(have: Option<Vec<u8>>, g: &Geometry) -> Vec<u8> {
    have.filter(|b| bitfield_ok(b, g))
        .unwrap_or_else(|| vec![0; g.bitfield_bytes()])
}

#[derive(Default, Debug)]
pub struct Stats {
    /// Connections that passed the handshake.
    pub accepted: AtomicU64,
    /// Sockets closed before or at the handshake.
    pub refused: AtomicU64,
    /// Connections open now.
    pub open: AtomicU64,
    /// Pieces fetched and verified for a request.
    pub pieces: AtomicU64,
    /// Connections closed because a requested piece failed.
    pub failed: AtomicU64,
    /// Sockets handshaking now.
    pub handshaking: AtomicU64,
    /// The most pieces one connection held or was fetching at once.
    pub held_max: AtomicU64,
    /// The most it held while it waited for a piece it was asked for.
    pub held_waiting_max: AtomicU64,
}

pub struct Shim {
    addr: SocketAddr,
    stats: Arc<Stats>,
    task: JoinHandle<()>,
}

impl Drop for Shim {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Shim {
    pub fn addr(&self) -> SocketAddr {
        self.addr
    }

    #[cfg(test)]
    pub fn stats(&self) -> &Stats {
        &self.stats
    }

    pub fn stats_arc(&self) -> Arc<Stats> {
        self.stats.clone()
    }
}

struct Shared<S> {
    own: Hash,
    me: Hash,
    lookup: Lookup,
    source: Arc<S>,
    stats: Arc<Stats>,
    open: Arc<Mutex<HashSet<Hash>>>,
    slots: Arc<Semaphore>,
    fetches: Arc<Semaphore>,
    admit: Admit,
}

/// Binds 127.0.0.1 on a port the OS picks. `own_peer_id`: this session's librqbit's. Tests only:
/// the bridge starts it with its admission (`start_with`, `own_socket`).
#[cfg(test)]
pub async fn start<S: PieceSource>(
    own_peer_id: Hash,
    lookup: Lookup,
    source: Arc<S>,
) -> std::io::Result<Shim> {
    start_with(own_peer_id, lookup, source, Arc::new(|_: &TcpStream| true)).await
}

pub async fn start_with<S: PieceSource>(
    own_peer_id: Hash,
    lookup: Lookup,
    source: Arc<S>,
    admit: Admit,
) -> std::io::Result<Shim> {
    let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
    let addr = l.local_addr()?;
    let stats = Arc::new(Stats::default());
    let mut me = *b"-MO0001-000000000000";
    me[8..].copy_from_slice(&rand::random::<[u8; 12]>());
    let sh = Arc::new(Shared {
        own: own_peer_id,
        me,
        lookup,
        source,
        stats: stats.clone(),
        open: Arc::default(),
        slots: Arc::new(Semaphore::new(MAX_CONNS)),
        fetches: Arc::new(Semaphore::new(FETCHES)),
        admit,
    });
    let task = tokio::spawn(accept_loop(l, sh));
    Ok(Shim { addr, stats, task })
}

async fn accept_loop<S: PieceSource>(l: TcpListener, sh: Arc<Shared<S>>) {
    // dropped with the loop: every connection goes with the shim
    let mut conns = JoinSet::new();
    // the sockets still handshaking, oldest first: (passed the handshake, its task)
    let mut waiting: VecDeque<(Arc<AtomicBool>, AbortHandle)> = VecDeque::new();
    loop {
        tokio::select! {
            r = l.accept() => match r {
                Ok((s, peer)) if peer.ip().is_loopback() && (sh.admit)(&s) => {
                    waiting.retain(|(passed, t)| !passed.load(Ordering::Relaxed) && !t.is_finished());
                    if waiting.len() >= MAX_HANDSHAKING {
                        if let Some((_, oldest)) = waiting.pop_front() {
                            oldest.abort();
                        }
                    }
                    let passed = Arc::new(AtomicBool::new(false));
                    let t = conns.spawn(connection(s, sh.clone(), passed.clone()));
                    waiting.push_back((passed, t));
                }
                Ok(_) => {
                    sh.stats.refused.fetch_add(1, Ordering::Relaxed);
                }
                // out of descriptors and the like: no busy loop
                Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
            },
            Some(_) = conns.join_next(), if !conns.is_empty() => {}
        }
    }
}

/// Counts a socket as handshaking while it lives (an aborted task drops it too).
struct Handshaking(Arc<Stats>);

impl Drop for Handshaking {
    fn drop(&mut self) {
        self.0.handshaking.fetch_sub(1, Ordering::Relaxed);
    }
}

/// The hash's place among the open connections, given back however the connection ends.
struct Claim {
    open: Arc<Mutex<HashSet<Hash>>>,
    hash: Hash,
    stats: Arc<Stats>,
}

impl Drop for Claim {
    fn drop(&mut self) {
        self.open.lock().unwrap().remove(&self.hash);
        self.stats.open.fetch_sub(1, Ordering::Relaxed);
    }
}

async fn connection<S: PieceSource>(mut s: TcpStream, sh: Arc<Shared<S>>, passed: Arc<AtomicBool>) {
    let _ = s.set_nodelay(true);
    sh.stats.handshaking.fetch_add(1, Ordering::Relaxed);
    let handshaking = Handshaking(sh.stats.clone());
    let mut hs = [0u8; HANDSHAKE_LEN];
    let read = timeout(HANDSHAKE_TIMEOUT, s.read_exact(&mut hs)).await;
    // the lookup with no lock held; then the place for the torrent, then a served slot
    let ok = read.ok().and_then(|r| r.ok()).and_then(|_| {
        let (hash, g) = handshake_ok(&hs, &sh.own, &*sh.lookup).ok()?;
        let permit = sh.slots.clone().try_acquire_owned().ok()?;
        claim(&mut sh.open.lock().unwrap(), hash).ok()?;
        Some((hash, g, permit))
    });
    passed.store(true, Ordering::Relaxed);
    drop(handshaking);
    let Some((hash, g, _permit)) = ok else {
        sh.stats.refused.fetch_add(1, Ordering::Relaxed);
        return;
    };
    sh.stats.open.fetch_add(1, Ordering::Relaxed);
    let _claim = Claim {
        open: sh.open.clone(),
        hash,
        stats: sh.stats.clone(),
    };
    sh.stats.accepted.fetch_add(1, Ordering::Relaxed);
    if !matches!(
        timeout(WRITE_TIMEOUT, s.write_all(&handshake(&hash, &sh.me))).await,
        Ok(Ok(()))
    ) {
        return;
    }
    let ctx = Ctx {
        hash,
        g,
        source: sh.source.clone(),
        stats: sh.stats.clone(),
        fetches: sh.fetches.clone(),
    };
    if serve(s, ctx).await == Close::Failed {
        sh.stats.failed.fetch_add(1, Ordering::Relaxed);
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Close {
    Gone,
    Protocol,
    Failed,
}

struct Ctx<S> {
    hash: Hash,
    g: Arc<Geometry>,
    source: Arc<S>,
    stats: Arc<Stats>,
    fetches: Arc<Semaphore>,
}

async fn serve<S: PieceSource>(s: TcpStream, ctx: Ctx<S>) -> Close {
    let (rd, wr) = s.into_split();
    let (tx, rx) = mpsc::channel(QUEUE);
    tokio::select! {
        c = read_loop(rd, ctx.g.clone(), tx) => c,
        c = write_loop(wr, rx, &ctx) => c,
    }
}

async fn read_loop(mut rd: OwnedReadHalf, g: Arc<Geometry>, tx: mpsc::Sender<Block>) -> Close {
    loop {
        let mut len = [0u8; 4];
        if !matches!(timeout(IDLE_READ, rd.read_exact(&mut len)).await, Ok(Ok(_))) {
            return Close::Gone;
        }
        let n = u32::from_be_bytes(len);
        if !frame_len_ok(n) {
            return Close::Protocol;
        }
        let mut body = vec![0u8; n as usize];
        if !matches!(
            timeout(IDLE_READ, rd.read_exact(&mut body)).await,
            Ok(Ok(_))
        ) {
            return Close::Gone;
        }
        match parse_message(&body, &g) {
            None => return Close::Protocol,
            Some(Msg::Request(b)) => {
                if tx.send(b).await.is_err() {
                    return Close::Gone;
                }
            }
            // Cancel too: librqbit 9.1 never sends one, and a chunk sent anyway is harmless
            Some(_) => {}
        }
    }
}

struct Out {
    wr: OwnedWriteHalf,
    tick: Interval,
}

impl Out {
    async fn send(&mut self, b: &[u8]) -> Result<(), Close> {
        match timeout(WRITE_TIMEOUT, self.wr.write_all(b)).await {
            Ok(Ok(())) => Ok(()),
            _ => Err(Close::Gone),
        }
    }
}

/// A fetch in its own task, verified there; aborted when dropped.
struct Fetch {
    index: u32,
    task: JoinHandle<Option<Vec<u8>>>,
}

impl Drop for Fetch {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// A fetch of a wanted piece: it waits for one of the `FETCHES` places (taken only while a
/// fetch runs, so the wait is bounded by the fetches ahead of it).
fn fetch_wanted<S: PieceSource>(ctx: &Ctx<S>, index: u32) -> Fetch {
    let places = ctx.fetches.clone();
    spawn_fetch(ctx, index, async move { places.acquire_owned().await.ok() })
}

/// A fetch ahead, only while at least two places are free, so a wanted piece (this connection's
/// next or another's) never waits behind one.
fn fetch_ahead<S: PieceSource>(ctx: &Ctx<S>, index: u32) -> Option<Fetch> {
    if ctx.fetches.available_permits() < 2 {
        return None;
    }
    let place = ctx.fetches.clone().try_acquire_owned().ok()?;
    Some(spawn_fetch(ctx, index, async move { Some(place) }))
}

fn spawn_fetch<S: PieceSource>(
    ctx: &Ctx<S>,
    index: u32,
    place: impl Future<Output = Option<OwnedSemaphorePermit>> + Send + 'static,
) -> Fetch {
    let (source, g, hash) = (ctx.source.clone(), ctx.g.clone(), ctx.hash);
    let bound = piece_timeout(g.len_of(index).unwrap_or(0));
    let task = tokio::spawn(async move {
        let _place = place.await?;
        let d = timeout(bound, source.fetch(hash, index)).await.ok()?.ok()?;
        // the one check every piece passes before any of it is sent
        piece_ok(&d, index, &g).then_some(d)
    });
    Fetch { index, task }
}

#[derive(Default)]
struct Pieces {
    current: Option<(u32, Arc<Vec<u8>>)>,
    ahead: Option<Fetch>,
}

async fn write_loop<S: PieceSource>(
    wr: OwnedWriteHalf,
    mut rx: mpsc::Receiver<Block>,
    ctx: &Ctx<S>,
) -> Close {
    let mut tick = interval_at(Instant::now() + KEEPALIVE, KEEPALIVE);
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    let mut out = Out { wr, tick };
    // subscribed before the first look, so no change falls between the two
    let mut changed = ctx.source.changed();
    // What the source holds now, in the first message: librqbit's requester, finding nothing
    // to ask of a peer, sleeps 5 s before it looks again (a Have does not wake it), so a zero
    // bitfield followed at once by Haves delayed every first piece by 5 s (proof a, b, g).
    let mut told = held(ctx.source.have(&ctx.hash), &ctx.g);
    let mut pieces = Pieces::default();
    let first = async {
        out.send(&message(BITFIELD, &told)).await?;
        out.send(&message(UNCHOKE, &[])).await
    };
    if let Err(c) = first.await {
        return c;
    }
    loop {
        let step = tokio::select! {
            b = rx.recv() => match b {
                Some(b) => answer(&mut out, &mut pieces, b, &told, ctx).await,
                None => Err(Close::Gone),
            },
            _ = out.tick.tick() => out.send(&KEEPALIVE_MSG).await,
            r = changed.changed() => match r {
                Ok(()) => sync(&mut out, &mut told, ctx).await,
                Err(_) => Err(Close::Gone),
            },
        };
        if let Err(c) = step {
            return c;
        }
    }
}

async fn sync<S: PieceSource>(
    out: &mut Out,
    told: &mut Vec<u8>,
    ctx: &Ctx<S>,
) -> Result<(), Close> {
    // let go (the setting off, the torrent detached): an idle connection is closed too
    let Some(have) = ctx.source.have(&ctx.hash) else {
        return Err(Close::Gone);
    };
    let now = held(Some(have), &ctx.g);
    match announce(told, &now, ctx.g.pieces()) {
        Announce::Nothing => {}
        Announce::Haves(v) => {
            for i in v {
                out.send(&message(HAVE, &i.to_be_bytes())).await?;
            }
        }
        Announce::Bitfield(b) => out.send(&message(BITFIELD, &b)).await?,
    }
    *told = now;
    Ok(())
}

async fn answer<S: PieceSource>(
    out: &mut Out,
    pieces: &mut Pieces,
    b: Block,
    told: &[u8],
    ctx: &Ctx<S>,
) -> Result<(), Close> {
    if !bit(told, b.index) {
        return Err(Close::Protocol);
    }
    let data = match &pieces.current {
        Some((i, d)) if *i == b.index => d.clone(),
        _ => obtain(out, pieces, b.index, told, ctx).await?,
    };
    let at = b.begin as usize;
    out.send(&piece_msg(&b, &data[at..at + b.length as usize]))
        .await
}

/// Piece `i`, verified, and the next one fetched ahead; the piece sent before is let go first.
async fn obtain<S: PieceSource>(
    out: &mut Out,
    pieces: &mut Pieces,
    i: u32,
    told: &[u8],
    ctx: &Ctx<S>,
) -> Result<Arc<Vec<u8>>, Close> {
    pieces.current = None;
    // a fetch ahead of another piece is dropped (aborted) here
    let (mut f, ahead) = match pieces.ahead.take() {
        Some(f) if f.index == i => (f, true),
        _ => (fetch_wanted(ctx, i), false),
    };
    note(&ctx.stats.held_waiting_max, pieces, 1);
    let mut got = wait(out, &mut f).await?;
    if got.is_none() && ahead {
        // it failed before it was asked for: once more, now that it is
        f = fetch_wanted(ctx, i);
        got = wait(out, &mut f).await?;
    }
    let Some(d) = got else {
        return Err(Close::Failed);
    };
    let d = Arc::new(d);
    pieces.current = Some((i, d.clone()));
    if i + 1 < ctx.g.pieces() && bit(told, i + 1) {
        pieces.ahead = fetch_ahead(ctx, i + 1);
    }
    note(&ctx.stats.held_max, pieces, 0);
    ctx.stats.pieces.fetch_add(1, Ordering::Relaxed);
    Ok(d)
}

/// Pieces held or being fetched by one connection, `more` beside its own two places.
fn note(max: &AtomicU64, p: &Pieces, more: u64) {
    let n = u64::from(p.current.is_some()) + u64::from(p.ahead.is_some()) + more;
    max.fetch_max(n, Ordering::Relaxed);
}

/// Keepalives go on while the source is asked.
async fn wait(out: &mut Out, f: &mut Fetch) -> Result<Option<Vec<u8>>, Close> {
    loop {
        tokio::select! {
            r = &mut f.task => return Ok(r.ok().flatten()),
            _ = out.tick.tick() => out.send(&KEEPALIVE_MSG).await?,
        }
    }
}

// ---- who may talk to the shim ----

/// Who holds the other end of an accepted loopback socket.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Owner {
    /// This process: the bridge's own librqbit.
    Here,
    /// Another process, or the OS did not say (a failed table query, a system where it is not
    /// asked): refused.
    Elsewhere,
}

/// Whether the OS can tell this bridge who holds a loopback socket: Windows (the TCP table) and
/// Linux (`/proc`). Elsewhere (macOS, Android) streaming from other Motes is not available.
pub const OWNER_KNOWN: bool = cfg!(any(windows, target_os = "linux"));

/// The shim's admission: only a socket this process holds. Never on the peer id alone.
pub fn admit_owner(o: Owner) -> bool {
    o == Owner::Here
}

/// The shim's `Admit`: the connecting end of `s` is this process's own (Windows: the owner's
/// process id in the TCP table; Linux: the socket's inode among this process's descriptors),
/// else refused, also when the OS does not say.
pub fn own_socket(s: &TcpStream) -> bool {
    admit_owner(owner_of(s))
}

/// The connecting end of an accepted socket: its address and the shim's, from the socket itself.
fn ends(s: &TcpStream) -> Option<(SocketAddrV4, SocketAddrV4)> {
    match (s.peer_addr(), s.local_addr()) {
        (Ok(SocketAddr::V4(client)), Ok(SocketAddr::V4(shim))) => Some((client, shim)),
        _ => None,
    }
}

#[cfg(windows)]
pub fn owner_of(s: &TcpStream) -> Owner {
    owner_of_row(client_row(s), std::process::id())
}

#[cfg(target_os = "linux")]
pub fn owner_of(s: &TcpStream) -> Owner {
    match client_inode(s) {
        Some(i) if inode_is_ours(i) => Owner::Here,
        _ => Owner::Elsewhere,
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn owner_of(_: &TcpStream) -> Owner {
    Owner::Elsewhere
}

/// One connection of the OS's TCP table: its two ends and the process that owns it.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Row {
    pub local: SocketAddrV4,
    pub remote: SocketAddrV4,
    pub pid: u32,
}

/// The table's row of the client's end of the connection from `client` to the shim at `shim`
/// (its local end is the client's, its remote the shim's), the first that matches.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn row_in(rows: &[Row], client: SocketAddrV4, shim: SocketAddrV4) -> Option<Row> {
    rows.iter()
        .find(|r| r.local == client && r.remote == shim)
        .copied()
}

/// That connection: ours only when the client's end is owned by `me` (`client_row` and
/// `owner_of` on Windows, as a table).
#[cfg(test)]
pub fn owner_in(rows: &[Row], client: SocketAddrV4, shim: SocketAddrV4, me: u32) -> Owner {
    owner_of_row(row_in(rows, client, shim), me)
}

/// The client's row found (or not): ours only when `me` owns it.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn owner_of_row(r: Option<Row>, me: u32) -> Owner {
    match r {
        Some(r) if r.pid == me => Owner::Here,
        _ => Owner::Elsewhere,
    }
}

/// Windows' `MIB_TCPTABLE_OWNER_PID` as words: a count, then six words a row (state, local
/// address and port, remote address and port, owner), addresses and ports in network order.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn rows_of(words: &[u32]) -> Vec<Row> {
    let Some((&n, rest)) = words.split_first() else {
        return vec![];
    };
    let addr = |a: u32, p: u32| {
        let pb = p.to_ne_bytes();
        SocketAddrV4::new(
            Ipv4Addr::from(a.to_ne_bytes()),
            u16::from_be_bytes([pb[0], pb[1]]),
        )
    };
    rest.as_chunks::<6>()
        .0
        .iter()
        .take(n as usize)
        .map(|w| Row {
            local: addr(w[1], w[2]),
            remote: addr(w[3], w[4]),
            pid: w[5],
        })
        .collect()
}

/// The client's row of an accepted socket in Windows' TCP table (`None`: not there, or the table
/// could not be read).
#[cfg(windows)]
pub fn client_row(s: &TcpStream) -> Option<Row> {
    #[link(name = "iphlpapi")]
    extern "system" {
        fn GetExtendedTcpTable(
            table: *mut std::ffi::c_void,
            size: *mut u32,
            order: i32,
            af: u32,
            class: i32,
            reserved: u32,
        ) -> u32;
    }
    const AF_INET: u32 = 2;
    const TCP_TABLE_OWNER_PID_CONNECTIONS: i32 = 4;
    const NO_ERROR: u32 = 0;
    let (client, shim) = ends(s)?;
    let mut size = 0u32;
    // the table may grow between the two calls: a few tries
    for _ in 0..4 {
        let mut words = vec![0u32; (size as usize).div_ceil(4).max(1)];
        let mut have = (words.len() * 4) as u32;
        // SAFETY: `words` is `have` bytes long and lives through the call; the OS writes at most
        // `have` bytes and sets `have` to the size it needs otherwise.
        let r = unsafe {
            GetExtendedTcpTable(
                words.as_mut_ptr().cast(),
                &mut have,
                0,
                AF_INET,
                TCP_TABLE_OWNER_PID_CONNECTIONS,
                0,
            )
        };
        if r == NO_ERROR {
            return row_in(&rows_of(&words), client, shim);
        }
        size = have.saturating_add(1024);
    }
    None
}

/// In `/proc/net/tcp` or `tcp6` (a v4 address mapped into v6 there), the inode of the socket from
/// `local` to `remote`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn inode_in(table: &str, local: SocketAddrV4, remote: SocketAddrV4) -> Option<u64> {
    let end = |s: &str| -> Option<SocketAddrV4> {
        let (a, p) = s.split_once(':')?;
        let port = u16::from_str_radix(p, 16).ok()?;
        let word = |h: &str| u32::from_str_radix(h, 16).ok().map(u32::to_ne_bytes);
        let ip = match a.len() {
            8 => Ipv4Addr::from(word(a)?),
            32 => {
                let mut b = [0u8; 16];
                for k in 0..4 {
                    b[4 * k..4 * k + 4].copy_from_slice(&word(a.get(8 * k..8 * k + 8)?)?);
                }
                std::net::Ipv6Addr::from(b).to_ipv4_mapped()?
            }
            _ => return None,
        };
        Some(SocketAddrV4::new(ip, port))
    };
    table.lines().skip(1).find_map(|l| {
        let f: Vec<&str> = l.split_whitespace().collect();
        (f.len() > 9 && end(f[1])? == local && end(f[2])? == remote)
            .then(|| f[9].parse().ok())
            .flatten()
    })
}

/// The inode of the client's end of an accepted socket (`None`: not found, or no table).
#[cfg(target_os = "linux")]
pub fn client_inode(s: &TcpStream) -> Option<u64> {
    let (client, shim) = ends(s)?;
    ["/proc/net/tcp", "/proc/net/tcp6"]
        .iter()
        .filter_map(|f| std::fs::read_to_string(f).ok())
        .find_map(|t| inode_in(&t, client, shim))
}

/// Whether this process holds the socket `inode` (a failed read: no).
#[cfg(target_os = "linux")]
fn inode_is_ours(inode: u64) -> bool {
    let Ok(fds) = std::fs::read_dir("/proc/self/fd") else {
        return false;
    };
    let want = format!("socket:[{inode}]");
    fds.flatten()
        .any(|e| std::fs::read_link(e.path()).is_ok_and(|l| l.as_os_str() == want.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use aws_lc_rs::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};
    use std::collections::HashMap;

    const OWN: Hash = *b"-RQ9100-ownpeerid000";

    // ---- a fake source ----

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Mode {
        Good,
        Corrupt,
        Fail,
        Hang,
    }

    struct Fake {
        hash: Hash,
        data: Vec<u8>,
        g: Arc<Geometry>,
        have: Mutex<Vec<u8>>,
        tx: watch::Sender<u64>,
        modes: Mutex<HashMap<u32, Mode>>,
        /// every fetch fails while set
        failing: std::sync::atomic::AtomicBool,
        /// fetches that still succeed while `failing` is set
        budget: Mutex<u32>,
        log: Mutex<Vec<(u32, std::time::Instant, bool)>>,
        /// fetches running now, and the most at once
        inflight: Arc<AtomicU64>,
        inflight_max: Arc<AtomicU64>,
    }

    struct Running(Arc<AtomicU64>);

    impl Drop for Running {
        fn drop(&mut self) {
            self.0.fetch_sub(1, Ordering::SeqCst);
        }
    }

    impl Fake {
        fn new(hash: Hash, data: Vec<u8>, g: Arc<Geometry>, all: bool) -> Arc<Fake> {
            let have = if all {
                full(&g)
            } else {
                vec![0; g.bitfield_bytes()]
            };
            Arc::new(Fake {
                hash,
                data,
                g,
                have: Mutex::new(have),
                tx: watch::channel(0).0,
                modes: Mutex::default(),
                failing: Default::default(),
                budget: Default::default(),
                log: Mutex::default(),
                inflight: Arc::default(),
                inflight_max: Arc::default(),
            })
        }

        fn set(&self, pieces: impl IntoIterator<Item = u32>) {
            {
                let mut h = self.have.lock().unwrap();
                for i in pieces {
                    h[i as usize / 8] |= 0x80 >> (i % 8);
                }
            }
            self.tx.send_modify(|v| *v += 1);
        }

        fn mode(&self, i: u32, m: Mode) {
            self.modes.lock().unwrap().insert(i, m);
        }

        fn fetched(&self) -> Vec<u32> {
            self.log.lock().unwrap().iter().map(|e| e.0).collect()
        }
    }

    fn full(g: &Geometry) -> Vec<u8> {
        let mut b = vec![0u8; g.bitfield_bytes()];
        for i in 0..g.pieces() {
            b[i as usize / 8] |= 0x80 >> (i % 8);
        }
        b
    }

    impl PieceSource for Fake {
        fn have(&self, hash: &Hash) -> Option<Vec<u8>> {
            // any hash: the tests that serve several torrents serve the same bytes
            let _ = (hash, self.hash);
            Some(self.have.lock().unwrap().clone())
        }

        fn changed(&self) -> watch::Receiver<u64> {
            self.tx.subscribe()
        }

        fn fetch(
            &self,
            _hash: Hash,
            index: u32,
        ) -> impl Future<Output = Result<Vec<u8>, String>> + Send {
            let failing = self.failing.load(Ordering::SeqCst) && {
                let mut b = self.budget.lock().unwrap();
                let spent = *b == 0;
                *b = b.saturating_sub(1);
                spent
            };
            self.log
                .lock()
                .unwrap()
                .push((index, std::time::Instant::now(), failing));
            let mode = if failing {
                Mode::Fail
            } else {
                *self
                    .modes
                    .lock()
                    .unwrap()
                    .get(&index)
                    .unwrap_or(&Mode::Good)
            };
            let p = self.g.piece_len() as usize;
            let at = index as usize * p;
            let mut d = self.data[at..(at + p).min(self.data.len())].to_vec();
            let n = self.inflight.fetch_add(1, Ordering::SeqCst) + 1;
            self.inflight_max.fetch_max(n, Ordering::SeqCst);
            let running = Running(self.inflight.clone());
            async move {
                let _running = running;
                match mode {
                    Mode::Good => Ok(d),
                    Mode::Corrupt => {
                        d[0] ^= 0xff;
                        Ok(d)
                    }
                    Mode::Fail => Err("gone".into()),
                    Mode::Hang => std::future::pending().await,
                }
            }
        }
    }

    fn geometry_of(data: &[u8], piece: usize) -> Arc<Geometry> {
        let mut hashes = Vec::new();
        for p in data.chunks(piece) {
            hashes.extend(digest(&SHA1_FOR_LEGACY_USE_ONLY, p).as_ref());
        }
        Arc::new(Geometry::new(piece as u64, data.len() as u64, &hashes).unwrap())
    }

    fn pattern(len: usize, seed: u8) -> Vec<u8> {
        (0..len)
            .map(|i| (i as u32).wrapping_mul(2654435761).to_be_bytes()[0] ^ seed)
            .collect()
    }

    fn lookup_of(hash: Hash, g: Arc<Geometry>) -> Lookup {
        Arc::new(move |h: &Hash| (h == &hash).then(|| g.clone()))
    }

    const H: Hash = [7u8; 20];

    /// Three pieces of 32 KiB, the last 20,000 bytes.
    async fn small(all: bool) -> (Shim, Arc<Fake>) {
        let data = pattern(32768 * 2 + 20000, 1);
        let g = geometry_of(&data, 32768);
        let fake = Fake::new(H, data, g.clone(), all);
        let shim = start(OWN, lookup_of(H, g), fake.clone()).await.unwrap();
        (shim, fake)
    }

    // ---- a raw client ----

    async fn dial(shim: &Shim, hash: &Hash, peer: &Hash) -> TcpStream {
        let mut s = TcpStream::connect(shim.addr()).await.unwrap();
        s.write_all(&handshake(hash, peer)).await.unwrap();
        s
    }

    /// The shim's handshake, or `None` when it closed instead.
    async fn their_handshake(s: &mut TcpStream) -> Option<[u8; HANDSHAKE_LEN]> {
        let mut b = [0u8; HANDSHAKE_LEN];
        s.read_exact(&mut b).await.ok().map(|_| b)
    }

    /// The next frame's body (empty: a keepalive), `None` at the end.
    async fn frame(s: &mut TcpStream) -> Option<Vec<u8>> {
        let mut len = [0u8; 4];
        s.read_exact(&mut len).await.ok()?;
        let mut b = vec![0u8; u32::from_be_bytes(len) as usize];
        s.read_exact(&mut b).await.ok()?;
        Some(b)
    }

    async fn not_keepalive(s: &mut TcpStream) -> Option<Vec<u8>> {
        loop {
            let f = frame(s).await?;
            if !f.is_empty() {
                return Some(f);
            }
        }
    }

    /// Handshake, the bitfield of what the source holds (`bits`: one byte, three pieces),
    /// unchoke.
    async fn opened(shim: &Shim, bits: u8) -> TcpStream {
        let mut s = dial(shim, &H, &OWN).await;
        let hs = their_handshake(&mut s).await.unwrap();
        assert_eq!(&hs[..48], &handshake(&H, &[0; 20])[..48]);
        assert_ne!(&hs[48..], &OWN, "a peer id of its own");
        assert_eq!(&hs[20..28], &[0u8; 8], "no extensions offered");
        assert_eq!(not_keepalive(&mut s).await.unwrap(), vec![BITFIELD, bits]);
        assert_eq!(not_keepalive(&mut s).await.unwrap(), vec![UNCHOKE]);
        s
    }

    fn request(index: u32, begin: u32, length: u32) -> Vec<u8> {
        let mut p = index.to_be_bytes().to_vec();
        p.extend(begin.to_be_bytes());
        p.extend(length.to_be_bytes());
        message(REQUEST, &p)
    }

    /// Reads to the end; true when no piece message came.
    async fn closes_without_a_piece(s: &mut TcpStream) -> bool {
        while let Some(f) = frame(s).await {
            if f.first() == Some(&PIECE) {
                return false;
            }
        }
        true
    }

    // ---- pure parts ----

    #[test]
    fn the_wire_matches_bittorrent_byte_for_byte() {
        let mut want = vec![19u8];
        want.extend(b"BitTorrent protocol");
        want.extend([0u8; 8]);
        want.extend([7u8; 20]);
        want.extend(*b"-RQ9100-ownpeerid000");
        assert_eq!(handshake(&H, &OWN).to_vec(), want);
        assert_eq!(message(UNCHOKE, &[]), vec![0, 0, 0, 1, 1]);
        assert_eq!(
            message(HAVE, &5u32.to_be_bytes()),
            vec![0, 0, 0, 5, 4, 0, 0, 0, 5]
        );
        assert_eq!(message(BITFIELD, &[0xa0]), vec![0, 0, 0, 2, 5, 0xa0]);
        assert_eq!(
            piece_msg(
                &Block {
                    index: 2,
                    begin: 16384,
                    length: 3
                },
                b"abc"
            ),
            vec![0, 0, 0, 12, 7, 0, 0, 0, 2, 0, 0, 64, 0, b'a', b'b', b'c']
        );
        assert_eq!(
            request(1, 0, 16384),
            vec![0, 0, 0, 13, 6, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 64, 0]
        );
    }

    #[test]
    fn a_handshake_passes_only_from_our_librqbit_for_an_allowed_torrent() {
        let g = Arc::new(Geometry::new(16384, 40000, &[0; 60]).unwrap());
        let gg = g.clone();
        let lookup = move |h: &Hash| (h == &H).then(|| gg.clone());
        let ok = handshake_ok(&handshake(&H, &OWN), &OWN, &lookup).unwrap();
        assert_eq!((ok.0, ok.1), (H, g));
        let mut reserved = handshake(&H, &OWN);
        reserved[25] = 0x10;
        assert!(
            handshake_ok(&reserved, &OWN, &lookup).is_ok(),
            "librqbit's extension bits are fine"
        );
        let bad = |b: [u8; 68]| handshake_ok(&b, &OWN, &lookup).map(|_| ());
        assert_eq!(bad(handshake(&H, &[1; 20])), Err(Refusal::PeerId));
        assert_eq!(
            bad(handshake(&[8; 20], &OWN)),
            Err(Refusal::Unknown),
            "unknown or private"
        );
        let mut p = handshake(&H, &OWN);
        p[0] = 18;
        assert_eq!(bad(p), Err(Refusal::Protocol));
        let mut p = handshake(&H, &OWN);
        p[5] = b'X';
        assert_eq!(bad(p), Err(Refusal::Protocol), "the protocol string");
        let big = Arc::new(Geometry::new(32 << 20, 32 << 20, &[0; 20]).unwrap());
        let huge = move |_: &Hash| Some(big.clone());
        assert_eq!(
            handshake_ok(&handshake(&H, &OWN), &OWN, &huge).map(|_| ()),
            Err(Refusal::TooBig)
        );
        let mut open = HashSet::new();
        assert_eq!(claim(&mut open, H), Ok(()));
        assert_eq!(
            claim(&mut open, H),
            Err(Refusal::Busy),
            "a second connection for a hash"
        );
        assert_eq!(claim(&mut open, [8; 20]), Ok(()), "another torrent");
    }

    /// librqbit reads a bitfield whole into its 32 KiB buffer: 5 bytes of frame and 32,763 of
    /// bitfield fit (262,104 pieces), one piece more does not.
    #[test]
    fn a_bitfield_librqbit_cannot_read_is_too_big() {
        let fits = (LIBRQBIT_READ_BUF - 5) as u64 * 8;
        for (pieces, want) in [(fits, Ok(())), (fits + 1, Err(Refusal::TooBig))] {
            let g = Arc::new(
                Geometry::new(16384, pieces * 16384, &vec![0; pieces as usize * 20]).unwrap(),
            );
            assert_eq!(bitfield_frame(&g), 5 + pieces.div_ceil(8) as usize);
            let l = move |_: &Hash| Some(g.clone());
            assert_eq!(
                handshake_ok(&handshake(&H, &OWN), &OWN, &l).map(|_| ()),
                want,
                "{pieces}"
            );
        }
        assert_eq!(fits, 262_104);
    }

    #[test]
    fn a_bigger_piece_is_waited_for_longer() {
        let s = |n: u64| Duration::from_secs(n);
        for (len, want) in [
            (0, s(8)),
            (16384, s(8)),
            (2 << 20, s(8)),
            ((2 << 20) + 262_144, s(9)),
            (4 << 20, s(16)),
            (16 << 20, s(64)),
            (32 << 20, s(64)),
            (u64::MAX, s(64)),
        ] {
            assert_eq!(piece_timeout(len), want, "{len}");
        }
        assert!(piece_timeout(MAX_PIECE) <= Duration::from_secs(64));
    }

    #[test]
    fn messages_are_read_by_their_exact_shape() {
        // 3 pieces: 32 KiB, 32 KiB, 20,000 bytes
        let g = geometry_of(&pattern(32768 * 2 + 20000, 0), 32768);
        let req = |i: u32, b: u32, l: u32| request(i, b, l)[4..].to_vec();
        let ok = |body: Vec<u8>| parse_message(&body, &g);
        assert_eq!(ok(vec![]), Some(Msg::KeepAlive));
        assert_eq!(ok(vec![CHOKE]), Some(Msg::Choke));
        assert_eq!(ok(vec![UNCHOKE]), Some(Msg::Unchoke));
        assert_eq!(ok(vec![INTERESTED]), Some(Msg::Interested));
        assert_eq!(ok(vec![NOT_INTERESTED]), Some(Msg::NotInterested));
        assert_eq!(ok(vec![HAVE, 0, 0, 0, 2]), Some(Msg::Have(2)));
        assert_eq!(ok(vec![BITFIELD, 0xe0]), Some(Msg::Bitfield));
        let b = |index, begin, length| Block {
            index,
            begin,
            length,
        };
        assert_eq!(ok(req(0, 0, 16384)), Some(Msg::Request(b(0, 0, 16384))));
        assert_eq!(
            ok(req(2, 16384, 3616)),
            Some(Msg::Request(b(2, 16384, 3616))),
            "the end of the short last piece"
        );
        let mut cancel = req(9, 0, 1);
        cancel[0] = CANCEL;
        assert_eq!(ok(cancel), Some(Msg::Cancel(b(9, 0, 1))), "parsed, ignored");
        for (body, why) in [
            (req(0, 0, 16385), "a chunk over 16 KiB"),
            (req(0, 0, 0), "an empty chunk"),
            (req(0, 32768 - 100, 101), "past the piece"),
            (req(2, 16384, 3617), "past the short last piece"),
            (req(3, 0, 1), "no such piece"),
            (req(u32::MAX, u32::MAX, 16384), "overflow"),
            (req(0, 0, 16384)[..12].to_vec(), "short request"),
            (vec![HAVE, 0, 0, 0, 3], "have out of range"),
            (vec![HAVE, 0, 0, 3], "short have"),
            (vec![BITFIELD, 0, 0], "bitfield of the wrong length"),
            (vec![CHOKE, 0], "choke with a payload"),
            (
                vec![PIECE, 0, 0, 0, 0, 0, 0, 0, 0, 1],
                "a piece: we never ask",
            ),
            (vec![9, 0x1a, 0xe1], "port (unknown)"),
            (vec![20, 0, b'd', b'e'], "extended: never offered"),
            (vec![255], "unknown"),
        ] {
            assert_eq!(ok(body), None, "{why}");
        }
        assert!(frame_len_ok(MAX_FRAME) && !frame_len_ok(MAX_FRAME + 1));
    }

    #[test]
    fn new_pieces_go_as_haves_and_lost_ones_as_a_bitfield() {
        let n = 20;
        assert_eq!(announce(&[0, 0, 0], &[0, 0, 0], n), Announce::Nothing);
        assert_eq!(
            announce(&[0, 0, 0], &[0x80, 0x01, 0], n),
            Announce::Haves(vec![0, 15])
        );
        assert_eq!(
            announce(&[0xff, 0, 0], &[0xff, 0xf0, 0], n),
            Announce::Haves(vec![8, 9, 10, 11])
        );
        assert_eq!(
            announce(&[0, 0, 0], &[0xff, 0, 0], n),
            Announce::Haves((0..8).collect()),
            "exactly HAVES_MAX new"
        );
        assert_eq!(HAVES_MAX, 8);
        assert_eq!(
            announce(&[0, 0, 0], &[0xff, 0x80, 0], n),
            Announce::Bitfield(vec![0xff, 0x80, 0]),
            "nine new"
        );
        assert_eq!(
            announce(&[0xc0, 0, 0], &[0x40, 0x80, 0], n),
            Announce::Bitfield(vec![0x40, 0x80, 0]),
            "one lost"
        );
        let g = Geometry::new(1, 20, &[0; 400]).unwrap();
        assert_eq!(
            held(Some(vec![0xff, 0xff, 0xf0]), &g),
            vec![0xff, 0xff, 0xf0]
        );
        assert_eq!(
            held(Some(vec![0xff, 0xff, 0xf8]), &g),
            vec![0; 3],
            "spare bit"
        );
        assert_eq!(held(Some(vec![0xff]), &g), vec![0; 3], "wrong length");
        assert_eq!(held(None, &g), vec![0; 3]);
    }

    // ---- the shim against a raw client ----

    #[tokio::test]
    async fn a_good_piece_arrives_whole_in_chunks_in_request_order() {
        let (shim, fake) = small(true).await;
        let mut s = opened(&shim, 0xe0).await;
        s.write_all(&message(INTERESTED, &[])).await.unwrap();
        let asks = [
            (2, 16384, 3616),
            (2, 0, 16384),
            (0, 0, 16384),
            (0, 16384, 16384),
        ];
        for (i, b, l) in asks {
            s.write_all(&request(i, b, l)).await.unwrap();
        }
        for (i, b, l) in asks {
            let f = not_keepalive(&mut s).await.unwrap();
            let at = i as usize * 32768 + b as usize;
            let want = piece_msg(
                &Block {
                    index: i,
                    begin: b,
                    length: l,
                },
                &fake.data[at..at + l as usize],
            );
            assert_eq!(f, want[4..], "{i} {b}");
        }
        assert_eq!(shim.stats().pieces.load(Ordering::Relaxed), 2);
        assert_eq!(shim.stats().failed.load(Ordering::Relaxed), 0);
        let f = fake.fetched();
        assert_eq!(&f[..1], &[2], "the piece asked for first: {f:?}");
        assert!(f.contains(&0), "{f:?}");
    }

    #[tokio::test]
    async fn the_next_piece_is_fetched_ahead_once() {
        let (shim, fake) = small(true).await;
        let mut s = opened(&shim, 0xe0).await;
        for i in 0..3 {
            s.write_all(&request(i, 0, 16384)).await.unwrap();
            assert_eq!(not_keepalive(&mut s).await.unwrap()[0], PIECE);
        }
        assert_eq!(fake.fetched(), vec![0, 1, 2], "each once: ahead, then used");
        let st = shim.stats();
        assert_eq!(
            st.held_max.load(Ordering::Relaxed),
            2,
            "the piece sent and one ahead"
        );
        assert_eq!(
            st.held_waiting_max.load(Ordering::Relaxed),
            1,
            "the piece sent before is let go before the next is waited for"
        );
    }

    #[tokio::test]
    async fn a_piece_with_a_bad_hash_is_never_sent() {
        let (shim, fake) = small(true).await;
        fake.mode(1, Mode::Corrupt);
        let mut s = opened(&shim, 0xe0).await;
        s.write_all(&request(1, 0, 16384)).await.unwrap();
        assert!(closes_without_a_piece(&mut s).await);
        assert_eq!(shim.stats().failed.load(Ordering::Relaxed), 1);
        assert_eq!(shim.stats().pieces.load(Ordering::Relaxed), 0);
    }

    #[tokio::test]
    async fn a_corrupt_piece_fetched_ahead_is_fetched_again_then_refused() {
        let (shim, fake) = small(true).await;
        fake.mode(1, Mode::Corrupt);
        let mut s = opened(&shim, 0xe0).await;
        s.write_all(&request(0, 0, 16384)).await.unwrap();
        assert_eq!(not_keepalive(&mut s).await.unwrap()[0], PIECE);
        s.write_all(&request(1, 0, 16384)).await.unwrap();
        assert!(closes_without_a_piece(&mut s).await);
        assert_eq!(fake.fetched(), vec![0, 1, 1]);
    }

    #[tokio::test]
    async fn a_failing_source_closes_the_connection() {
        let (shim, fake) = small(true).await;
        fake.mode(0, Mode::Fail);
        let mut s = opened(&shim, 0xe0).await;
        s.write_all(&request(0, 0, 16384)).await.unwrap();
        assert!(closes_without_a_piece(&mut s).await);
        assert_eq!(shim.stats().failed.load(Ordering::Relaxed), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_source_that_hangs_closes_after_the_timeout_with_keepalives_meanwhile() {
        let (shim, fake) = small(true).await;
        fake.mode(0, Mode::Hang);
        let mut s = opened(&shim, 0xe0).await;
        s.write_all(&request(0, 0, 16384)).await.unwrap();
        let t = Instant::now();
        let mut keepalives = 0;
        while let Some(f) = frame(&mut s).await {
            assert!(f.is_empty(), "nothing but keepalives");
            keepalives += 1;
        }
        let took = t.elapsed();
        assert_eq!(piece_timeout(32768), PIECE_TIMEOUT);
        assert!(
            took >= PIECE_TIMEOUT && took < PIECE_TIMEOUT + KEEPALIVE,
            "{took:?}"
        );
        assert_eq!(keepalives, 2, "at 3 s and 6 s");
        assert_eq!(shim.stats().failed.load(Ordering::Relaxed), 1);
    }

    #[tokio::test(start_paused = true)]
    async fn keepalives_go_every_three_seconds() {
        let (shim, _) = small(false).await;
        let mut s = opened(&shim, 0).await;
        let mut at = Instant::now();
        for _ in 0..4 {
            assert_eq!(frame(&mut s).await.unwrap(), Vec::<u8>::new());
            assert_eq!(at.elapsed(), KEEPALIVE);
            at = Instant::now();
        }
    }

    #[tokio::test]
    async fn pieces_announced_later_come_as_haves() {
        let (shim, fake) = small(false).await;
        let mut s = opened(&shim, 0).await;
        fake.set([1]);
        assert_eq!(not_keepalive(&mut s).await.unwrap(), vec![HAVE, 0, 0, 0, 1]);
        s.write_all(&request(1, 0, 16384)).await.unwrap();
        assert_eq!(not_keepalive(&mut s).await.unwrap()[0], PIECE);
        fake.set([0, 2]);
        assert_eq!(not_keepalive(&mut s).await.unwrap(), vec![HAVE, 0, 0, 0, 0]);
        assert_eq!(not_keepalive(&mut s).await.unwrap(), vec![HAVE, 0, 0, 0, 2]);
        assert_eq!(
            fake.fetched(),
            vec![1],
            "nothing ahead of what it lacked then"
        );
    }

    #[tokio::test]
    async fn a_request_for_a_piece_not_announced_closes() {
        let (shim, fake) = small(false).await;
        let mut s = opened(&shim, 0).await;
        s.write_all(&request(0, 0, 16384)).await.unwrap();
        assert!(closes_without_a_piece(&mut s).await);
        assert!(fake.fetched().is_empty());
    }

    #[tokio::test]
    async fn a_bad_message_closes() {
        for bad in [
            vec![0, 2, 0, 1, 6],       // a frame over 128 KiB
            message(9, &[0x1a, 0xe1]), // unknown id
            request(0, 0, 16385),      // a chunk too big
            message(PIECE, &[0; 9]),   // a piece
        ] {
            let (shim, _) = small(true).await;
            let mut s = opened(&shim, 0xe0).await;
            s.write_all(&bad).await.unwrap();
            assert!(closes_without_a_piece(&mut s).await, "{bad:?}");
        }
    }

    #[tokio::test]
    async fn a_refused_handshake_gets_no_answer() {
        let (shim, _) = small(true).await;
        for (hash, peer) in [([8u8; 20], OWN), (H, [1u8; 20])] {
            let mut s = dial(&shim, &hash, &peer).await;
            assert_eq!(their_handshake(&mut s).await, None);
        }
        let mut s = TcpStream::connect(shim.addr()).await.unwrap();
        let mut p = handshake(&H, &OWN);
        p[1] = b'b';
        s.write_all(&p).await.unwrap();
        assert_eq!(their_handshake(&mut s).await, None);
        assert_eq!(shim.stats().accepted.load(Ordering::Relaxed), 0);
        assert_eq!(shim.stats().refused.load(Ordering::Relaxed), 3);
    }

    /// A shim serving `n` torrents `[1; 20]`.. `[n; 20]` of `small`'s bytes.
    async fn many(n: u8, all: bool) -> (Shim, Arc<Fake>) {
        let data = pattern(32768 * 2 + 20000, 1);
        let g = geometry_of(&data, 32768);
        let fake = Fake::new(H, data, g.clone(), all);
        let lookup: Lookup = Arc::new(move |h: &Hash| {
            (h[0] >= 1 && h[0] <= n && h.iter().all(|b| *b == h[0])).then(|| g.clone())
        });
        let shim = start(OWN, lookup, fake.clone()).await.unwrap();
        (shim, fake)
    }

    async fn opened_as(shim: &Shim, hash: &Hash) -> Option<TcpStream> {
        let mut s = dial(shim, hash, &OWN).await;
        their_handshake(&mut s).await?;
        Some(s)
    }

    async fn settle(want: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !want() {
            assert!(Instant::now() < deadline);
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    #[tokio::test]
    async fn one_connection_per_torrent_and_sixteen_served() {
        let (shim, _) = many(17, true).await;
        let first = opened_as(&shim, &[1; 20]).await.unwrap();
        assert!(opened_as(&shim, &[1; 20]).await.is_none(), "same torrent");
        drop(first);
        // the place is given back once the first one ends
        settle(|| shim.stats().open.load(Ordering::Relaxed) == 0).await;
        let mut served = Vec::new();
        for i in 1..=16u8 {
            served.push(opened_as(&shim, &[i; 20]).await.expect("within 16"));
        }
        assert!(opened_as(&shim, &[17; 20]).await.is_none(), "the 17th");
        drop(served.pop());
        settle(|| shim.stats().open.load(Ordering::Relaxed) == 15).await;
        assert!(
            opened_as(&shim, &[17; 20]).await.is_some(),
            "a place came back"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_silent_socket_is_closed_at_the_handshake_bound() {
        let (shim, _) = small(true).await;
        let mut s = TcpStream::connect(shim.addr()).await.unwrap();
        let t = Instant::now();
        let mut b = [0u8; 1];
        assert_eq!(s.read(&mut b).await.unwrap(), 0);
        assert_eq!(t.elapsed(), HANDSHAKE_TIMEOUT);
        assert_eq!(HANDSHAKE_TIMEOUT, Duration::from_secs(2));
        settle(|| shim.stats().handshaking.load(Ordering::Relaxed) == 0).await;
        assert_eq!(shim.stats().refused.load(Ordering::Relaxed), 1);
    }

    #[tokio::test]
    async fn silent_sockets_never_keep_librqbit_out() {
        let (shim, _) = small(true).await;
        let mut silent = Vec::new();
        for _ in 0..MAX_HANDSHAKING {
            silent.push(TcpStream::connect(shim.addr()).await.unwrap());
        }
        settle(|| shim.stats().handshaking.load(Ordering::Relaxed) == MAX_HANDSHAKING as u64).await;
        // the 33rd, librqbit, gets in: the oldest silent one makes room
        let t = Instant::now();
        let _s = opened(&shim, 0xe0).await;
        let mut b = [0u8; 1];
        // closed to make room, long before its own handshake bound
        let read = timeout(Duration::from_millis(300), silent[0].read(&mut b)).await;
        assert!(matches!(read, Ok(Ok(0))), "the oldest was closed: {read:?}");
        assert!(t.elapsed() < HANDSHAKE_TIMEOUT / 2, "{:?}", t.elapsed());
        let newest = timeout(
            Duration::from_millis(100),
            silent[MAX_HANDSHAKING - 1].read(&mut b),
        )
        .await;
        assert!(newest.is_err(), "the newest still waits");
        assert!(shim.stats().handshaking.load(Ordering::Relaxed) <= MAX_HANDSHAKING as u64);
        assert_eq!(shim.stats().accepted.load(Ordering::Relaxed), 1);
    }

    #[tokio::test]
    async fn a_socket_admit_refuses_is_closed_unread() {
        let data = pattern(32768 * 2 + 20000, 1);
        let g = geometry_of(&data, 32768);
        let fake = Fake::new(H, data, g.clone(), true);
        let shim = start_with(OWN, lookup_of(H, g), fake, Arc::new(|_: &TcpStream| false))
            .await
            .unwrap();
        let mut s = dial(&shim, &H, &OWN).await;
        assert_eq!(their_handshake(&mut s).await, None);
        assert_eq!(shim.stats().accepted.load(Ordering::Relaxed), 0);
        assert_eq!(shim.stats().refused.load(Ordering::Relaxed), 1);
        assert_eq!(
            shim.stats().handshaking.load(Ordering::Relaxed),
            0,
            "never read"
        );
    }

    /// Six connections each asking for a piece the source never gives: four fetches run, the
    /// others wait, and none fetches ahead while places are short.
    #[tokio::test]
    async fn at_most_four_pieces_are_fetched_at_once() {
        let (shim, fake) = many(6, true).await;
        fake.mode(0, Mode::Hang);
        let mut conns = Vec::new();
        for i in 1..=6u8 {
            let mut s = opened_as(&shim, &[i; 20]).await.unwrap();
            assert_eq!(not_keepalive(&mut s).await.unwrap(), vec![BITFIELD, 0xe0]);
            assert_eq!(not_keepalive(&mut s).await.unwrap(), vec![UNCHOKE]);
            s.write_all(&request(0, 0, 16384)).await.unwrap();
            conns.push(s);
        }
        settle(|| fake.inflight.load(Ordering::SeqCst) == FETCHES as u64).await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(fake.inflight_max.load(Ordering::SeqCst), FETCHES as u64);
        assert_eq!(fake.fetched(), vec![0; FETCHES], "no fetch ahead, no fifth");
    }

    /// With places free, a piece ahead is fetched; with one place left, it is not.
    #[tokio::test]
    async fn a_fetch_ahead_leaves_a_place_for_a_wanted_piece() {
        let (shim, fake) = many(4, true).await;
        fake.mode(0, Mode::Hang);
        let mut conns = Vec::new();
        for i in 1..=3u8 {
            let mut s = opened_as(&shim, &[i; 20]).await.unwrap();
            not_keepalive(&mut s).await.unwrap();
            not_keepalive(&mut s).await.unwrap();
            s.write_all(&request(0, 0, 16384)).await.unwrap();
            conns.push(s);
        }
        settle(|| fake.inflight.load(Ordering::SeqCst) == 3).await;
        // one place left: piece 1 is fetched, and nothing ahead of it
        let mut s = opened_as(&shim, &[4; 20]).await.unwrap();
        not_keepalive(&mut s).await.unwrap();
        not_keepalive(&mut s).await.unwrap();
        s.write_all(&request(1, 0, 16384)).await.unwrap();
        assert_eq!(not_keepalive(&mut s).await.unwrap()[0], PIECE);
        tokio::time::sleep(Duration::from_millis(200)).await;
        let f = fake.fetched();
        assert_eq!(f.iter().filter(|&&i| i == 1).count(), 1, "{f:?}");
        assert!(!f.contains(&2), "no fetch ahead with one place: {f:?}");
    }

    #[test]
    fn only_the_shim_binds_and_only_loopback() {
        let code = include_str!("relay_shim.rs");
        let code = &code[..code.find("#[cfg(test)]\nmod tests").unwrap()];
        assert_eq!(code.matches("TcpListener::bind(").count(), 1);
        assert!(code.contains("TcpListener::bind((Ipv4Addr::LOCALHOST, 0))"));
        assert!(code.contains("piece_ok(&d, index, &g).then_some(d)"));
        assert_eq!(
            code.matches("piece_msg(&b,").count(),
            1,
            "sent in one place"
        );
    }

    fn v4(s: &str) -> SocketAddrV4 {
        s.parse().unwrap()
    }

    /// Rule 9, `owner_in` / `rows_of` / `admit_owner`: only the connection from that port to the
    /// shim, and only when this process owns it; where the OS cannot say, the peer id decides.
    #[test]
    fn only_a_socket_this_process_owns_is_admitted() {
        let (peer, shim) = (v4("127.0.0.1:50000"), v4("127.0.0.1:40000"));
        let row = |l: &str, r: &str, pid| Row {
            local: v4(l),
            remote: v4(r),
            pid,
        };
        let me = 4242;
        for (rows, want, why) in [
            (
                vec![row("127.0.0.1:50000", "127.0.0.1:40000", me)],
                Owner::Here,
                "ours",
            ),
            (
                vec![row("127.0.0.1:50000", "127.0.0.1:40000", 7)],
                Owner::Elsewhere,
                "another process",
            ),
            (
                vec![row("127.0.0.1:40000", "127.0.0.1:50000", me)],
                Owner::Elsewhere,
                "the shim's own end",
            ),
            (
                vec![row("127.0.0.1:50001", "127.0.0.1:40000", me)],
                Owner::Elsewhere,
                "another port",
            ),
            (
                vec![row("127.0.0.2:50000", "127.0.0.1:40000", me)],
                Owner::Elsewhere,
                "another address",
            ),
            (vec![], Owner::Elsewhere, "not in the table"),
            (
                vec![
                    row("127.0.0.1:50000", "127.0.0.1:40000", 7),
                    row("127.0.0.1:50000", "127.0.0.1:40000", me),
                ],
                Owner::Elsewhere,
                "the first match decides",
            ),
        ] {
            assert_eq!(owner_in(&rows, peer, shim, me), want, "{why}");
        }
        assert!(admit_owner(Owner::Here));
        assert!(!admit_owner(Owner::Elsewhere), "never on the peer id alone");
        // the client's row is another process's, the shim's own accepted end is ours: refused
        let both = [
            row("127.0.0.1:40000", "127.0.0.1:50000", me),
            row("127.0.0.1:50000", "127.0.0.1:40000", 7),
        ];
        assert_eq!(owner_in(&both, peer, shim, me), Owner::Elsewhere);
        assert_eq!(row_in(&both, peer, shim), Some(both[1]), "the client's end");
        assert_eq!(
            owner_in(&both, shim, peer, me),
            Owner::Here,
            "(swapped, it would pass)"
        );
        // Windows' table: addresses and ports in network order, a count first
        let ip = |a: [u8; 4]| u32::from_ne_bytes(a);
        let port = |p: u16| u32::from_ne_bytes([(p >> 8) as u8, p as u8, 0, 0]);
        let words = [
            2,
            5,
            ip([127, 0, 0, 1]),
            port(50000),
            ip([127, 0, 0, 1]),
            port(40000),
            me,
            5,
            ip([10, 0, 0, 2]),
            port(443),
            ip([10, 0, 0, 9]),
            port(8080),
            9,
            5,
            ip([1, 1, 1, 1]),
            port(1),
            ip([1, 1, 1, 1]),
            port(1),
            1,
        ];
        assert_eq!(
            rows_of(&words),
            vec![
                row("127.0.0.1:50000", "127.0.0.1:40000", me),
                row("10.0.0.2:443", "10.0.0.9:8080", 9)
            ],
            "as many rows as it counts"
        );
        assert!(rows_of(&[]).is_empty() && rows_of(&[3, 1, 2]).is_empty());
    }

    /// Rule 9, `inode_in`: Linux's tables as the kernel writes them (`tcp` and a v4 address mapped
    /// in `tcp6`).
    #[test]
    fn a_sockets_inode_is_found_in_procs_tables() {
        let le = |a: [u8; 4]| format!("{:08X}", u32::from_ne_bytes(a));
        let head = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";
        let tcp = format!(
            "{head}\n   0: {}:9C40 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 111 1 0 100 0 0 10 0\n   1: {}:C350 {}:9C40 01 00000000:00000000 00:00000000 00000000  1000        0 222 1 0 20 4 30 10 -1\n",
            le([127, 0, 0, 1]),
            le([127, 0, 0, 1]),
            le([127, 0, 0, 1])
        );
        let (peer, shim) = (v4("127.0.0.1:50000"), v4("127.0.0.1:40000"));
        assert_eq!(inode_in(&tcp, peer, shim), Some(222));
        assert_eq!(inode_in(&tcp, shim, peer), None, "the other end");
        assert_eq!(inode_in(&tcp, v4("127.0.0.1:50001"), shim), None);
        let mapped = format!(
            "{}{}{}{}",
            le([0; 4]),
            le([0; 4]),
            le([0, 0, 0xff, 0xff]),
            le([127, 0, 0, 1])
        );
        let tcp6 = format!(
            "{head}\n   0: {mapped}:C350 {mapped}:9C40 01 00000000:00000000 00:00000000 00000000  1000        0 333 1 0 20 4 30 10 -1\n"
        );
        assert_eq!(inode_in(&tcp6, peer, shim), Some(333));
        for bad in [
            "",
            head,
            "   0: zz:C350 00:9C40 01 x x x 0 0 444",
            "   0: 0100007F:C350 0100007F:9C40 01",
        ] {
            assert_eq!(inode_in(bad, peer, shim), None, "{bad}");
        }
    }

    /// The real table: a connection made from this process to a listener of its own is its own
    /// (on Windows and Linux), found by the client's own end; elsewhere refused.
    #[tokio::test]
    async fn a_connection_from_this_process_is_its_own() {
        let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let at = l.local_addr().unwrap();
        let c = TcpStream::connect(at).await.unwrap();
        let (s, _) = l.accept().await.unwrap();
        let want = if OWNER_KNOWN {
            Owner::Here
        } else {
            Owner::Elsewhere
        };
        assert_eq!(owner_of(&s), want);
        assert_eq!(own_socket(&s), OWNER_KNOWN);
        #[cfg(windows)]
        {
            let r = client_row(&s).expect("in the table");
            assert_eq!(
                SocketAddr::V4(r.local),
                c.local_addr().unwrap(),
                "the client's end"
            );
            assert_eq!(SocketAddr::V4(r.remote), at);
            assert_eq!(r.pid, std::process::id());
        }
        #[cfg(target_os = "linux")]
        {
            use std::os::fd::AsRawFd;
            let link = std::fs::read_link(format!("/proc/self/fd/{}", c.as_raw_fd())).unwrap();
            let want = format!("socket:[{}]", client_inode(&s).expect("in the table"));
            assert_eq!(link.as_os_str(), want.as_str(), "the client's end");
        }
        drop(c);
    }

    // ---- the proofs: real librqbit sessions on 127.0.0.1 ----
    //
    // Not on Windows: the seeding session listens, and the firewall there asks the user about
    // every new test program. Each prints what it measured (CI runs them with --nocapture).

    #[cfg(not(windows))]
    mod proofs {
        use super::*;
        use crate::cache::torrent_bytes;
        use crate::store::preroll::open_stream;
        use librqbit::api::TorrentIdOrHash;
        use librqbit::limits::LimitsConfig;
        use librqbit::{
            AddTorrent, AddTorrentOptions, Api, ListenerMode, ListenerOptions, ManagedTorrent,
            Session, SessionOptions,
        };
        use std::path::{Path, PathBuf};
        use std::time::Instant as Clock;

        type Handle = Arc<ManagedTorrent>;

        struct Torrent {
            info: Vec<u8>,
            hash: Hash,
            data: Vec<u8>,
            g: Arc<Geometry>,
            files: Vec<(String, Vec<u8>)>,
        }

        /// A torrent `t` of these files and 16 KiB pieces.
        fn torrent(files: &[(&str, usize)]) -> Torrent {
            torrent_named("t", files)
        }

        /// The same under another name: the same pieces, another info-hash.
        fn torrent_named(name: &str, files: &[(&str, usize)]) -> Torrent {
            const PIECE: usize = 16384;
            let files: Vec<(String, Vec<u8>)> = files
                .iter()
                .enumerate()
                .map(|(k, (n, l))| (n.to_string(), pattern(*l, k as u8 + 3)))
                .collect();
            let data: Vec<u8> = files.iter().flat_map(|f| f.1.clone()).collect();
            let mut info = String::from("d5:filesl");
            for (n, b) in &files {
                info += &format!("d6:lengthi{}e4:pathl{}:{n}ee", b.len(), n.len());
            }
            let mut info = (info + &format!("e4:name{}:{name}", name.len())).into_bytes();
            let g = geometry_of(&data, PIECE);
            info.extend(format!("12:piece lengthi{PIECE}e6:pieces{}:", g.pieces() * 20).bytes());
            for p in data.chunks(PIECE) {
                info.extend(digest(&SHA1_FOR_LEGACY_USE_ONLY, p).as_ref());
            }
            info.push(b'e');
            let hash = digest(&SHA1_FOR_LEGACY_USE_ONLY, &info)
                .as_ref()
                .try_into()
                .unwrap();
            Torrent {
                info,
                hash,
                data,
                g,
                files,
            }
        }

        fn dir(name: &str) -> PathBuf {
            let d = std::env::temp_dir().join(format!("mote-relay-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&d);
            std::fs::create_dir_all(&d).unwrap();
            d
        }

        /// The bridge's own session options (its request window and connect timeout), quiet:
        /// no DHT, discovery or listener, upload off, this session's peer id fixed.
        async fn getter(d: &Path, persist: bool) -> Arc<Session> {
            let mut o = crate::session_options(&Default::default(), d, persist, None, 250, None);
            o.dht = None;
            o.disable_local_service_discovery = true;
            o.disable_upload = true;
            o.peer_id = Some(librqbit::dht::Id20::new(OWN));
            o.runtime_worker_threads = None;
            Session::new_with_opts(d.to_path_buf(), o).await.unwrap()
        }

        /// A real seed of `t` on 127.0.0.1, its upload limited to `bps` when given.
        async fn seeder(d: &Path, t: &Torrent, bps: Option<u32>) -> (Arc<Session>, SocketAddr) {
            for (n, b) in &t.files {
                std::fs::write(d.join(n), b).unwrap();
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
            let add = AddTorrent::TorrentFileBytes(torrent_bytes(&t.info, &[]).into());
            let opts = AddTorrentOptions {
                overwrite: true,
                output_folder: Some(d.to_str().unwrap().into()),
                ..Default::default()
            };
            let h = s.add_torrent(add, Some(opts)).await.unwrap();
            h.into_handle()
                .unwrap()
                .wait_until_initialized()
                .await
                .unwrap();
            let at = s.listen_addr().unwrap();
            (s, at)
        }

        async fn add(
            s: &Arc<Session>,
            d: &Path,
            t: &Torrent,
            peers: Vec<SocketAddr>,
            paused: bool,
            only: Option<Vec<usize>>,
        ) -> Handle {
            let add = AddTorrent::TorrentFileBytes(torrent_bytes(&t.info, &[]).into());
            let opts = AddTorrentOptions {
                paused,
                only_files: only,
                overwrite: true,
                output_folder: Some(d.to_str().unwrap().into()),
                initial_peers: Some(peers),
                ..Default::default()
            };
            let h = s.add_torrent(add, Some(opts)).await.unwrap();
            let h = h.into_handle().unwrap();
            h.wait_until_initialized().await.unwrap();
            h
        }

        async fn shim_for(t: &Torrent, fake: &Arc<Fake>) -> Shim {
            start(OWN, lookup_of(t.hash, t.g.clone()), fake.clone())
                .await
                .unwrap()
        }

        fn have(s: &Arc<Session>, h: &Handle) -> Vec<bool> {
            let api = Api::new(s.clone(), None);
            let (bf, n) = api
                .api_dump_haves(TorrentIdOrHash::Hash(h.info_hash()))
                .unwrap();
            (0..n as usize).map(|i| bf[i]).collect()
        }

        fn count(s: &Arc<Session>, h: &Handle) -> usize {
            have(s, h).iter().filter(|b| **b).count()
        }

        fn all_states<F: serde::de::DeserializeOwned + Default>() -> F {
            serde_json::from_value(serde_json::json!({ "state": "all" })).unwrap_or_default()
        }

        /// librqbit's view of one peer: its state and the pieces it gave.
        fn peer(h: &Handle, at: SocketAddr) -> Option<(String, u32)> {
            let l = h.live()?;
            let all = l.per_peer_stats_snapshot(all_states());
            all.peers.get(&at.to_string()).map(|p| {
                (
                    p.state.to_string(),
                    p.counters.downloaded_and_checked_pieces,
                )
            })
        }

        async fn until(what: &str, limit: Duration, want: impl Fn() -> bool) -> Duration {
            let t = Clock::now();
            while !want() {
                assert!(t.elapsed() < limit, "{what}: not within {limit:?}");
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            t.elapsed()
        }

        fn n(a: &AtomicU64) -> u64 {
            a.load(Ordering::Relaxed)
        }

        /// (h) Lending reads what librqbit wrote: a torrent fetched from a real seed into the cache
        /// folder, then every piece read back by `relay_host` from librqbit's own bitfield and files,
        /// equal to the torrent's, and `have` saying all of them.
        #[tokio::test(flavor = "multi_thread")]
        async fn relay_proof_h_a_lent_piece_is_what_librqbit_wrote() {
            use crate::relay_host::{layout, read_have, read_piece, Held};
            let d = dir("h");
            let (sd, gd) = (d.join("seed"), d.join("get"));
            std::fs::create_dir_all(&sd).unwrap();
            std::fs::create_dir_all(&gd).unwrap();
            let t = torrent(&[("a.bin", 50_000), ("b.bin", 16_384), ("c.bin", 7_777)]);
            let (seed, at) = seeder(&sd, &t, None).await;
            let get = getter(&gd, false).await;
            let h = add(&get, &gd, &t, vec![at], false, None).await;
            let took = until("whole", Duration::from_secs(30), || {
                count(&get, &h) == t.g.pieces() as usize
            })
            .await;
            let id = librqbit::dht::Id20::new(t.hash);
            let bits = Api::new(get.clone(), None)
                .api_dump_haves(TorrentIdOrHash::Hash(id))
                .unwrap()
                .0
                .as_raw_slice()
                .to_vec();
            std::fs::write(d.join("t.info"), &t.info).unwrap();
            let held = Held {
                info: d.join("t.info"),
                cache: gd.clone(),
                bitv: d.join("none.bitv"),
                cached: true,
                kept: vec![None; 3],
                loaded: Some(Some(bits)),
            };
            let l = layout(&t.info, id).unwrap();
            let t0 = Clock::now();
            for i in 0..t.g.pieces() {
                let p = read_piece(&held, &l, i).unwrap_or_else(|| panic!("piece {i}"));
                let at = i as usize * 16384;
                assert_eq!(p, t.data[at..(at + 16384).min(t.data.len())], "piece {i}");
            }
            let read = t0.elapsed();
            let have =
                crate::relay::have_ok(&read_have(&held, &l, &[1; 8]).unwrap(), &t.g).unwrap();
            assert!((0..t.g.pieces()).all(|i| bit(&have.bits, i)));
            eprintln!(
                "relay_proof h: {} pieces fetched by librqbit in {took:?}, all lent back equal in {read:?}",
                t.g.pieces()
            );
            get.stop().await;
            seed.stop().await;
            let _ = std::fs::remove_dir_all(&d);
        }

        /// (a) A torrent added with the shim as its only peer comes whole from the fake source,
        /// every piece checked by librqbit, and the files on disk are the torrent's.
        #[tokio::test(flavor = "multi_thread")]
        async fn relay_proof_a_a_whole_torrent_from_the_shim() {
            let d = dir("a");
            let t = torrent(&[("a.bin", 100_000), ("b.bin", 70_000), ("c.bin", 33_333)]);
            let fake = Fake::new(t.hash, t.data.clone(), t.g.clone(), true);
            let shim = shim_for(&t, &fake).await;
            let get = getter(&d, false).await;
            let t0 = Clock::now();
            let h = add(&get, &d, &t, vec![shim.addr()], false, None).await;
            let took = until("whole", Duration::from_secs(60), || {
                count(&get, &h) == t.g.pieces() as usize
            })
            .await;
            until("finished", Duration::from_secs(10), || h.stats().finished).await;
            for (name, bytes) in &t.files {
                assert_eq!(&std::fs::read(d.join(name)).unwrap(), bytes, "{name}");
            }
            let st = shim.stats();
            assert_eq!((n(&st.accepted), n(&st.failed)), (1, 0));
            // the source's bitfield is the first message: no 5 s wait on librqbit's requester
            assert!(took < Duration::from_secs(3), "{took:?}");
            eprintln!(
                "relay_proof a: {} pieces (last {} bytes) whole from the shim in {:?} \
                 ({:?} from add), 1 connection, {} pieces verified by the shim, fetches {}",
                t.g.pieces(),
                t.g.len_of(t.g.pieces() - 1).unwrap(),
                took,
                t0.elapsed(),
                n(&st.pieces),
                fake.fetched().len(),
            );
            get.stop().await;
            let _ = std::fs::remove_dir_all(&d);
        }

        /// (b) An empty shim stays connected 30 s (one connection, librqbit's keeps it live),
        /// then pieces it announces later (Have, then a whole Bitfield) are fetched.
        #[tokio::test(flavor = "multi_thread")]
        async fn relay_proof_b_an_idle_shim_stays_and_late_pieces_are_used() {
            let d = dir("b");
            let t = torrent(&[("a.bin", 40 * 16384 + 5)]);
            let fake = Fake::new(t.hash, t.data.clone(), t.g.clone(), false);
            let shim = shim_for(&t, &fake).await;
            let get = getter(&d, false).await;
            let h = add(&get, &d, &t, vec![shim.addr()], false, None).await;
            let st = shim.stats();
            until("connected", Duration::from_secs(20), || {
                n(&st.accepted) == 1
            })
            .await;
            // 32.5 s: half way between two of librqbit's 5 s re-checks of what to ask
            tokio::time::sleep(Duration::from_millis(32_500)).await;
            let state = peer(&h, shim.addr());
            assert_eq!(n(&st.accepted), 1, "no reconnects in 32.5 s");
            assert_eq!(n(&st.open), 1);
            assert_eq!(state.as_ref().map(|s| s.0.as_str()), Some("live"));
            fake.set([0, 3, 5]);
            let haves = until("haves", Duration::from_secs(20), || {
                let v = have(&get, &h);
                v[0] && v[3] && v[5]
            })
            .await;
            fake.set(0..t.g.pieces());
            let rest = until("rest", Duration::from_secs(30), || {
                count(&get, &h) == t.g.pieces() as usize
            })
            .await;
            eprintln!(
                "relay_proof b: idle 32.5 s on 1 connection (librqbit state {state:?}); 3 pieces \
                 told by Have fetched {:?} after; the other {} told by Bitfield all in {:?} \
                 (first-arrival bound in librqbit: its requester re-checks every 5 s); \
                 connections {}",
                haves,
                t.g.pieces() - 3,
                rest,
                n(&st.accepted),
            );
            assert!(
                haves < Duration::from_secs(7),
                "late Have used within ~5 s: {haves:?}"
            );
            assert_eq!(n(&st.accepted), 1);
            get.stop().await;
            let _ = std::fs::remove_dir_all(&d);
        }

        /// (c) A source that fails: the shim closes, librqbit takes the piece from a second
        /// (slow, real) seed, and dials the shim again after its backoff; measured.
        #[tokio::test(flavor = "multi_thread")]
        async fn relay_proof_c_a_failing_source_closes_and_librqbit_comes_back() {
            let d = dir("c");
            let (sd, gd) = (d.join("seed"), d.join("get"));
            std::fs::create_dir_all(&sd).unwrap();
            std::fs::create_dir_all(&gd).unwrap();
            // the seed alone would take 200 s; librqbit's limiter needs a rate of at least one
            // 16 KiB chunk a second, or it never sends one
            let t = torrent(&[("a.bin", 1600 * 16384)]);
            let (seed, seed_at) = seeder(&sd, &t, Some(128 * 1024)).await;
            let fake = Fake::new(t.hash, t.data.clone(), t.g.clone(), true);
            fake.failing.store(true, Ordering::SeqCst);
            let shim = shim_for(&t, &fake).await;
            let get = getter(&gd, false).await;
            let h = add(&get, &gd, &t, vec![shim.addr(), seed_at], false, None).await;
            let st = shim.stats();
            let limit = Duration::from_secs(240);
            // 1: the first request fails, the shim closes
            until("first failure", Duration::from_secs(30), || {
                n(&st.failed) == 1
            })
            .await;
            let closed1 = Clock::now();
            let failed_piece = fake.log.lock().unwrap()[0].0 as usize;
            // 2: librqbit comes back; the source still fails. Meanwhile: when the failed piece
            // arrives from the seed
            let from_seed = std::cell::Cell::new(None);
            let r1 = until("redial 1", limit, || {
                if from_seed.get().is_none() && have(&get, &h)[failed_piece] {
                    from_seed.set(Some(closed1.elapsed()));
                }
                n(&st.accepted) == 2
            })
            .await;
            let from_seed = from_seed.get();
            until("second failure", Duration::from_secs(30), || {
                n(&st.failed) == 2
            })
            .await;
            let closed2 = Clock::now();
            eprintln!("relay_proof c: redial after the 1st failure {r1:?}; failed piece from the seed {from_seed:?} after the close");
            // 3: the next visit gets three good pieces (librqbit resets its backoff on a good
            // piece), then fails again
            *fake.budget.lock().unwrap() = 3;
            until("redial 2", limit, || n(&st.accepted) == 3).await;
            let r2 = closed2.elapsed();
            eprintln!("relay_proof c: redial after the 2nd failure {r2:?}");
            until("third failure", Duration::from_secs(60), || {
                n(&st.failed) == 3
            })
            .await;
            let closed3 = Clock::now();
            let good = n(&st.pieces);
            fake.failing.store(false, Ordering::SeqCst);
            until("redial 3", limit, || n(&st.accepted) == 4).await;
            let r3 = closed3.elapsed();
            until("whole", limit, || count(&get, &h) == t.g.pieces() as usize).await;
            let seed_gave = peer(&h, seed_at).map(|p| p.1);
            let shim_gave = peer(&h, shim.addr()).map(|p| p.1);
            eprintln!(
                "relay_proof c: redial after the 1st failure {r1:?}, after the 2nd {r2:?}, \
                 after a good piece then a 3rd failure {r3:?}; the failed piece {failed_piece} \
                 came from the seed {:?} after the close (None: not before the redial); good \
                 pieces before the 3rd failure {good}; \
                 pieces by peer at the end: seed {seed_gave:?}, shim {shim_gave:?}; \
                 shim stats {st:?}",
                from_seed,
            );
            assert!(r1 >= Duration::from_secs(9), "{r1:?}");
            assert!(
                from_seed.is_some(),
                "the failed piece came from the seed meanwhile"
            );
            assert!(r2 > r1, "backoff grows: {r1:?} then {r2:?}");
            assert!(r3 < r2, "reset by a good piece: {r3:?} after {r2:?}");
            get.stop().await;
            seed.stop().await;
            let _ = std::fs::remove_dir_all(&d);
        }

        /// (d) Pause and unpause: librqbit dials the shim again (its `initial_peers` fed again).
        #[tokio::test(flavor = "multi_thread")]
        async fn relay_proof_d_unpause_dials_the_shim_again() {
            let d = dir("d");
            let t = torrent(&[("a.bin", 32 * 16384)]);
            let fake = Fake::new(t.hash, t.data.clone(), t.g.clone(), false);
            fake.set(0..16);
            let shim = shim_for(&t, &fake).await;
            let get = getter(&d, false).await;
            let h = add(&get, &d, &t, vec![shim.addr()], false, None).await;
            let st = shim.stats();
            until("half", Duration::from_secs(30), || count(&get, &h) == 16).await;
            get.pause(&h).await.unwrap();
            until("closed on pause", Duration::from_secs(20), || {
                n(&st.open) == 0
            })
            .await;
            let t0 = Clock::now();
            get.unpause(&h).await.unwrap();
            let back = until("dialled again", Duration::from_secs(30), || {
                n(&st.accepted) == 2
            })
            .await;
            fake.set(16..32);
            let rest = until("rest", Duration::from_secs(30), || count(&get, &h) == 32).await;
            eprintln!(
                "relay_proof d: after unpause the shim was dialled again in {back:?} \
                 ({:?} incl. unpause), the rest came in {rest:?}",
                t0.elapsed() - rest
            );
            get.stop().await;
            let _ = std::fs::remove_dir_all(&d);
        }

        /// (e) A handle librqbit restores from its session list in a new session lacks the shim:
        /// `initial_peers` is not persisted, and a pause and unpause there does not bring it.
        #[tokio::test(flavor = "multi_thread")]
        async fn relay_proof_e_a_restored_handle_lacks_the_shim() {
            let d = dir("e");
            let t = torrent(&[("a.bin", 8 * 16384)]);
            // the positive control: another torrent of the same pieces, added fresh later
            let fresh = torrent_named("u", &[("a.bin", 8 * 16384)]);
            assert_ne!(fresh.hash, t.hash);
            let fake = Fake::new(t.hash, t.data.clone(), t.g.clone(), false);
            let (a, b, g) = (t.hash, fresh.hash, t.g.clone());
            let lookup: Lookup = Arc::new(move |h: &Hash| (h == &a || h == &b).then(|| g.clone()));
            let shim = start(OWN, lookup, fake.clone()).await.unwrap();
            let st = shim.stats();
            let first = getter(&d, true).await;
            let _h = add(&first, &d, &t, vec![shim.addr()], false, None).await;
            until("connected", Duration::from_secs(20), || {
                n(&st.accepted) == 1
            })
            .await;
            first.stop().await;
            drop(first);
            until("closed", Duration::from_secs(20), || n(&st.open) == 0).await;
            let second = getter(&d, true).await;
            let id = librqbit::dht::Id20::new(t.hash);
            until("restored", Duration::from_secs(20), || {
                second.get(TorrentIdOrHash::Hash(id)).is_some()
            })
            .await;
            let h = second.get(TorrentIdOrHash::Hash(id)).unwrap();
            fake.set(0..8);
            tokio::time::sleep(Duration::from_secs(12)).await;
            let after_restore = n(&st.accepted);
            let paused = h.is_paused();
            if !paused {
                second.pause(&h).await.unwrap();
            }
            second.unpause(&h).await.unwrap();
            tokio::time::sleep(Duration::from_secs(12)).await;
            let after_unpause = n(&st.accepted);
            let restored_pieces = count(&second, &h);
            // the same session, the same shim: a torrent added with it in `initial_peers` dials it
            let fd = d.join("fresh");
            std::fs::create_dir_all(&fd).unwrap();
            let t0 = Clock::now();
            let h2 = add(&second, &fd, &fresh, vec![shim.addr()], false, None).await;
            let dialled = until("fresh add dials", Duration::from_secs(20), || {
                n(&st.accepted) == after_unpause + 1
            })
            .await;
            until("fresh whole", Duration::from_secs(30), || {
                count(&second, &h2) == 8
            })
            .await;
            eprintln!(
                "relay_proof e: restored handle (paused: {paused}); shim connections 12 s after \
                 the restore {after_restore} (1 is the first session's), 12 s after a \
                 pause+unpause {after_unpause}; pieces {restored_pieces}; control: a fresh add in \
                 that session dialled the shim in {dialled:?} and came whole in {:?}",
                t0.elapsed()
            );
            assert_eq!((after_restore, after_unpause), (1, 1));
            assert_eq!(restored_pieces, 0);
            second.stop().await;
            let _ = std::fs::remove_dir_all(&d);
        }

        /// A seed far away, reached at `at`: every message passes both ways but its pieces, which
        /// never arrive. Its connections end when this is dropped.
        struct Far {
            at: SocketAddr,
            /// When it last sent piece 0, which it was asked for then.
            sent_head: watch::Receiver<Option<Clock>>,
            _task: JoinSet<()>,
        }

        /// The next message whole, its length in front; `None` when the connection ends.
        async fn frame(rd: &mut OwnedReadHalf) -> Option<Vec<u8>> {
            let mut m = vec![0u8; 4];
            rd.read_exact(&mut m).await.ok()?;
            let n = u32_at(&m, 0) as usize;
            m.resize(4 + n, 0);
            rd.read_exact(&mut m[4..]).await.ok()?;
            Some(m)
        }

        /// The handshake, then each message `pass` lets through.
        async fn relay_frames(
            mut rd: OwnedReadHalf,
            mut wr: OwnedWriteHalf,
            pass: impl Fn(&[u8]) -> bool,
        ) -> Option<()> {
            let mut hs = [0u8; HANDSHAKE_LEN];
            rd.read_exact(&mut hs).await.ok()?;
            wr.write_all(&hs).await.ok()?;
            loop {
                let m = frame(&mut rd).await?;
                if pass(&m) {
                    wr.write_all(&m).await.ok()?;
                }
            }
        }

        async fn far(seed: SocketAddr) -> Far {
            let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let at = l.local_addr().unwrap();
            let (tx, sent_head) = watch::channel(None);
            let mut task = JoinSet::new();
            task.spawn(async move {
                while let Ok((near, _)) = l.accept().await {
                    let Ok(s) = TcpStream::connect(seed).await else {
                        continue;
                    };
                    let ((nr, nw), (sr, sw)) = (near.into_split(), s.into_split());
                    let is_piece = |m: &[u8]| m.len() >= 13 && m[4] == PIECE;
                    tokio::select! {
                        _ = relay_frames(nr, sw, |_| true) => {}
                        _ = relay_frames(sr, nw, |m| {
                            if is_piece(m) && u32_at(m, 5) == 0 {
                                tx.send_replace(Some(Clock::now()));
                            }
                            !is_piece(m)
                        }) => {}
                    }
                }
            });
            Far {
                at,
                sent_head,
                _task: task,
            }
        }

        /// An address that reaches `to` only from the time `open` gives; before, a connection waits.
        async fn door(
            to: SocketAddr,
            mut open: watch::Receiver<Option<Clock>>,
        ) -> (SocketAddr, JoinSet<()>) {
            let l = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
            let at = l.local_addr().unwrap();
            let mut task = JoinSet::new();
            task.spawn(async move {
                while let Ok((mut near, _)) = l.accept().await {
                    if open.wait_for(Option::is_some).await.is_err() {
                        return;
                    }
                    if let Ok(mut s) = TcpStream::connect(to).await {
                        let _ = tokio::io::copy_bidirectional(&mut near, &mut s).await;
                    }
                }
            });
            (at, task)
        }

        /// (f) A stream opened while a slow real seed and the shim both have everything: the shim
        /// brings the head, also when the seed was asked for it first, and soon. That order is
        /// made here (the shim is reached only once the seed was asked for piece 0 and sent it),
        /// and the seed's pieces never arrive: a rate limit is no slow seed for a head this small,
        /// as librqbit's lets a second's worth through at once (at 64 KiB/s, four pieces here).
        #[tokio::test(flavor = "multi_thread")]
        async fn relay_proof_f_a_stream_with_a_slow_seed_and_the_shim() {
            const HEAD: u32 = 16;
            let d = dir("f");
            let (sd, gd) = (d.join("seed"), d.join("get"));
            std::fs::create_dir_all(&sd).unwrap();
            std::fs::create_dir_all(&gd).unwrap();
            let t = torrent(&[("a.bin", 256 * 16384)]);
            let (seed, seed_at) = seeder(&sd, &t, None).await;
            let slow = far(seed_at).await;
            let fake = Fake::new(t.hash, t.data.clone(), t.g.clone(), true);
            let shim = shim_for(&t, &fake).await;
            let (shim_at, _door) = door(shim.addr(), slow.sent_head.clone()).await;
            let get = getter(&gd, false).await;
            // as the bridge pre-rolls: added paused with nothing selected, started, then the stream
            let peers = vec![slow.at, shim_at];
            let h = add(&get, &gd, &t, peers, true, Some(vec![])).await;
            get.unpause(&h).await.unwrap();
            let mut stream = open_stream(h.clone(), 0).await.unwrap();
            // the open stream alone asks for its pieces: of the seed, the one peer reached yet
            let mut sent = slow.sent_head.clone();
            let t0 = timeout(Duration::from_secs(30), sent.wait_for(Option::is_some))
                .await
                .expect("the seed is asked for piece 0 and sends it")
                .unwrap()
                .unwrap();
            let mut first = vec![0u8; 16384];
            timeout(Duration::from_secs(30), stream.read_exact(&mut first))
                .await
                .expect("the shim is reached")
                .unwrap();
            let first_at = t0.elapsed();
            assert_eq!(first, t.data[..16384]);
            let mut head = vec![0u8; (HEAD as usize - 1) * 16384];
            stream.read_exact(&mut head).await.unwrap();
            let head_at = t0.elapsed();
            assert_eq!(head, t.data[16384..HEAD as usize * 16384]);
            let fetched = fake.fetched();
            let by = (peer(&h, shim_at), peer(&h, slow.at));
            eprintln!(
                "relay_proof f: after a slow seed was asked for piece 0, the shim reached: first \
                 16 KiB read in {first_at:?}, first 256 KiB in {head_at:?}; piece 0 was the \
                 shim's fetch {:?} of {}; by peer (state, pieces): shim {:?}, seed {:?}",
                fetched.iter().position(|&i| i == 0),
                fetched.len(),
                by.0,
                by.1,
            );
            // within librqbit's 5 s requester sleep (what this guards); the rest is structural
            assert!(first_at < Duration::from_secs(5), "{first_at:?}");
            assert!(
                (0..HEAD).all(|i| fetched.contains(&i)),
                "the head from the shim: {fetched:?}"
            );
            let (shim_n, seed_n) = (by.0.map_or(0, |p| p.1), by.1.map_or(0, |p| p.1));
            assert!(shim_n > seed_n, "shim {shim_n}, seed {seed_n}");
            drop(stream);
            get.stop().await;
            seed.stop().await;
            let _ = std::fs::remove_dir_all(&d);
        }

        /// (g) The shim as the only peer of a torrent librqbit counts as finished (nothing
        /// selected, no stream): it is never dialled while so, and is dialled again by a stream
        /// or a selection, after it was let go too.
        #[tokio::test(flavor = "multi_thread")]
        async fn relay_proof_g_a_not_needed_shim_is_dialled_again_when_needed() {
            let d = dir("g");
            let t = torrent(&[("a.bin", 64 * 16384)]);
            let fake = Fake::new(t.hash, t.data.clone(), t.g.clone(), true);
            let shim = shim_for(&t, &fake).await;
            let st = shim.stats();
            let get = getter(&d, false).await;
            let h = add(&get, &d, &t, vec![shim.addr()], true, Some(vec![])).await;
            get.unpause(&h).await.unwrap();
            tokio::time::sleep(Duration::from_secs(45)).await;
            let idle = (n(&st.accepted), peer(&h, shim.addr()));
            let t0 = Clock::now();
            let mut stream = open_stream(h.clone(), 0).await.unwrap();
            let mut b = vec![0u8; 4 * 16384];
            stream.read_exact(&mut b).await.unwrap();
            let by_stream = t0.elapsed();
            let after_stream = n(&st.accepted);
            drop(stream);
            // the stream gone and nothing selected: librqbit lets the shim go
            let let_go = until("let go", Duration::from_secs(60), || n(&st.open) == 0).await;
            tokio::time::sleep(Duration::from_secs(20)).await;
            let quiet = (n(&st.accepted), peer(&h, shim.addr()));
            let t1 = Clock::now();
            get.update_only_files(&h, &HashSet::from([0]))
                .await
                .unwrap();
            until("dialled for a selection", Duration::from_secs(30), || {
                n(&st.accepted) == after_stream + 1
            })
            .await;
            let by_select = t1.elapsed();
            until("whole", Duration::from_secs(60), || count(&get, &h) == 64).await;
            eprintln!(
                "relay_proof g: 45 s finished-and-idle: connections {}, librqbit's entry {:?}; \
                 a stream dialled it and read 64 KiB in {by_stream:?} (connections {after_stream}); \
                 let go {let_go:?} after the stream closed; 20 s later connections {}, entry {:?}; \
                 a selection dialled it again in {by_select:?}",
                idle.0, idle.1, quiet.0, quiet.1,
            );
            assert_eq!(idle.0, 0, "not dialled while not needed");
            assert!(by_stream < Duration::from_secs(3), "{by_stream:?}");
            assert_eq!(quiet.0, after_stream, "not dialled while not needed");
            get.stop().await;
            let _ = std::fs::remove_dir_all(&d);
        }
    }
}
