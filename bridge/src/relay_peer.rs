//! What this bridge's librqbit hears of the paired bridges that lend a torrent: one `LocalPeer` per
//! torrent, a seeder inside this process at the other end of a pipe (`tokio::io::duplex`), beside the
//! ordinary peers and never instead of them (librqbit picks who brings what, by the pace declared
//! here). It answers with pieces a `PieceSource` fetched and checked against the torrent's own info
//! dict (`relay_pull::Motes::piece`: there a wrong one is known to be its lender's). Nothing here binds, dials or is reached
//! from outside: the pipe has no address.
//!
//! What librqbit cancels makes way (`Asks`): a cancelled block is never sent; a piece with no block
//! left is dropped at once unless its bytes are on their way, and then given up as soon as another
//! piece is to be fetched; the last piece fetched is kept for `KEEP_LAST`, so asked again it is not
//! fetched again.
//!
//! A piece given up before its first byte is no failure of its lender: another peer may just have been
//! faster. A lender that never brings one is librqbit's to judge: a piece late against the pace declared
//! is taken over and the local peer rests, 10 s and twice as long each time in a row (to 320 s).
//!
//! Memory: at most `FETCHES` pieces under way in all; per connection the pieces librqbit has asked
//! for (its window: one and at most three more) and, for `KEEP_LAST`, the last one, each at most
//! `relay::SMALL_PIECE`. Larger ones, under way or here, hold `relay::LARGE_ROOM` at most, over every
//! torrent: one more waits until there is room, and a last one kept makes way for it.

use crate::relay::{bit, bitfield_ok, Geometry, Hold, Room};
use librqbit::{LocalPace, LocalPeer};
use std::collections::VecDeque;
use std::convert::Infallible;
use std::future::Future;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream, ReadHalf, WriteHalf};
use tokio::sync::{mpsc, watch, Notify, Semaphore};
use tokio::task::{AbortHandle, JoinSet};
use tokio::time::{interval_at, timeout, Instant, MissedTickBehavior};

pub type Hash = [u8; 20];

/// librqbit drops a peer it has heard nothing from for 10 s (its read timeout).
pub const KEEPALIVE: Duration = Duration::from_secs(3);
/// The last piece fetched, once nothing of it is wanted, is let go after this long (looked at every
/// `KEEPALIVE`): idle connections of many torrents would hold 16 MiB each (or all the room of the large).
pub const KEEP_LAST: Duration = Duration::from_secs(6);
/// librqbit reads and writes its end at once: longer than this and it is gone.
pub const WRITE_TIMEOUT: Duration = Duration::from_secs(10);
/// What the pipe holds each way (a write past it waits for the reader).
pub const PIPE: usize = 1 << 20;
/// Pieces being fetched at once, over every torrent.
pub const FETCHES: usize = 4;
/// librqbit's read buffer for one peer (`read_buf.rs`, `BUFLEN = 0x8000`): a message must fit in
/// it whole (`Message::deserialize` needs a bitfield contiguous).
pub const LIBRQBIT_READ_BUF: usize = 0x8000;
pub const MAX_FRAME: u32 = 128 * 1024;
pub const MAX_CHUNK: u32 = 16 * 1024;
/// Blocks asked and not yet sent: librqbit asks for at most three pieces ahead of the one on its
/// way, 1024 blocks each at 16 MiB; more than one such piece above that is not librqbit (`queue`).
pub const QUEUE: usize = 5 * 1024;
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
    /// The pieces held now, as a BitTorrent bitfield (high bit first); `None` when let go.
    fn have(&self, hash: &Hash) -> Option<Vec<u8>>;
    /// Bumped whenever `have` may answer differently.
    fn changed(&self) -> watch::Receiver<u64>;
    /// How soon a piece asked now would come; at once, never waiting on a request.
    fn pace(&self, hash: &Hash) -> Option<LocalPace>;
    /// One whole piece whose SHA-1 is the info dict's (the source checks it; librqbit does again),
    /// within a time the source bounds itself. `begun` is set once its bytes are on their way.
    fn fetch(
        &self,
        hash: Hash,
        index: u32,
        begun: Arc<AtomicBool>,
    ) -> impl Future<Output = Result<Vec<u8>, String>> + Send;
}

/// The bytes of a bitfield message of `g`: what librqbit must hold at once.
pub fn bitfield_frame(g: &Geometry) -> usize {
    5 + g.bitfield_bytes()
}

/// `QUEUE`, or as many pieces of this torrent if those have more blocks.
pub fn queue(g: &Geometry) -> usize {
    QUEUE.max(5 * g.piece_len().div_ceil(u64::from(MAX_CHUNK)) as usize)
}

/// A torrent whose pieces are small enough to lend and whose bitfield librqbit can read.
pub fn fits(g: &Geometry) -> bool {
    g.lendable() && bitfield_frame(g) <= LIBRQBIT_READ_BUF
}

/// librqbit's handshake for this torrent (its peer id is its own business).
pub fn handshake_ok(b: &[u8; HANDSHAKE_LEN], hash: &Hash) -> bool {
    b[0] == 19 && &b[1..20] == PSTR && &b[28..48] == hash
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
    /// Connections open now, and made in this run.
    pub open: AtomicU64,
    pub joined: AtomicU64,
    /// Pieces fetched and verified.
    pub pieces: AtomicU64,
    /// Connections closed because a requested piece failed.
    pub failed: AtomicU64,
}

/// What every torrent's lender shares: the places for fetches, the room for large pieces, the counts, and the bell rung when a
/// connection ended because a piece failed (another lender may take over at once).
#[derive(Clone)]
pub struct Shared {
    fetches: Arc<Semaphore>,
    room: Room,
    pub stats: Arc<Stats>,
    pub again: Arc<Notify>,
}

impl Default for Shared {
    fn default() -> Shared {
        Shared {
            fetches: Arc::new(Semaphore::new(FETCHES)),
            room: Room::default(),
            stats: Arc::default(),
            again: Arc::default(),
        }
    }
}

struct Ctx<S> {
    hash: Hash,
    me: Hash,
    g: Arc<Geometry>,
    source: Arc<S>,
    shared: Shared,
    open: AtomicU64,
    /// The refusal was said: not again before a connection.
    refused: AtomicBool,
}

/// The bridges that lend one torrent, as librqbit's local peer (`ManagedTorrent::set_local_peer`).
pub struct Lender<S>(Arc<Ctx<S>>);

/// An open connection, counted while it lives.
struct Open<S>(Arc<Ctx<S>>);

impl<S> Open<S> {
    fn new(ctx: Arc<Ctx<S>>) -> Open<S> {
        ctx.open.fetch_add(1, Ordering::SeqCst);
        ctx.shared.stats.open.fetch_add(1, Ordering::Relaxed);
        ctx.shared.stats.joined.fetch_add(1, Ordering::Relaxed);
        Open(ctx)
    }
}

impl<S> Drop for Open<S> {
    fn drop(&mut self) {
        self.0.open.fetch_sub(1, Ordering::SeqCst);
        self.0.shared.stats.open.fetch_sub(1, Ordering::Relaxed);
    }
}

impl<S: PieceSource> Lender<S> {
    /// `None`: a torrent this cannot serve (`fits`).
    pub fn new(hash: Hash, g: Arc<Geometry>, source: Arc<S>, shared: Shared) -> Option<Lender<S>> {
        if !fits(&g) {
            return None;
        }
        // another peer id than the session's, or librqbit takes it for itself
        let mut me = *b"-MO0001-000000000000";
        me[8..].copy_from_slice(&rand::random::<[u8; 12]>());
        Some(Lender(Arc::new(Ctx {
            hash,
            me,
            g,
            source,
            shared,
            open: AtomicU64::new(0),
            refused: AtomicBool::new(false),
        })))
    }

    /// Whether librqbit holds a connection to it now.
    pub fn is_open(&self) -> bool {
        self.0.open.load(Ordering::SeqCst) > 0
    }

    /// A new pipe, served in its own task until either end lets go.
    fn open(&self) -> DuplexStream {
        let (ours, theirs) = tokio::io::duplex(PIPE);
        let open = Open::new(self.0.clone());
        tokio::spawn(async move {
            let shared = open.0.shared.clone();
            let why = serve(ours, &open.0).await;
            logln!("Motes: a lender left a torrent's peers: {}", why.words());
            // counted closed before the bell: whoever hears it looks at `is_open`
            drop(open);
            if why == Close::Failed {
                shared.stats.failed.fetch_add(1, Ordering::Relaxed);
                shared.again.notify_one();
            }
        });
        theirs
    }
}

impl<S: PieceSource> LocalPeer for Lender<S> {
    fn connect(&self) -> Option<DuplexStream> {
        let c = &self.0;
        let holds: u32 = held(c.source.have(&c.hash), &c.g)
            .iter()
            .map(|b| b.count_ones())
            .sum();
        if holds == 0 {
            if !c.refused.swap(true, Ordering::Relaxed) {
                logln!(
                    "Motes: no lender for a torrent now: none holds a piece of it, or none answers"
                );
            }
            return None;
        }
        c.refused.store(false, Ordering::Relaxed);
        logln!(
            "Motes: a lender joined a torrent's peers with {holds} of {} pieces",
            c.g.pieces()
        );
        Some(self.open())
    }

    fn pace(&self) -> Option<LocalPace> {
        self.0.source.pace(&self.0.hash)
    }
}

/// Why a connection ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Close {
    /// librqbit let go: paused, finished, taken out.
    Gone,
    /// The lenders were: `fromMotes` off, the last one taken away or failing.
    LetGo,
    Protocol,
    /// librqbit asked for a piece just as its last holder let it go: it gets it elsewhere at once.
    Crossed,
    /// A piece librqbit was promised did not come.
    Failed,
}

impl Close {
    fn words(self) -> &'static str {
        match self {
            Close::Gone => "librqbit needs it no more",
            Close::LetGo => "none is left that holds a piece",
            Close::Protocol => "a message it cannot take",
            Close::Crossed => "a piece was asked just as it was let go",
            Close::Failed => "a piece did not come",
        }
    }
}

async fn serve<S: PieceSource>(pipe: DuplexStream, ctx: &Ctx<S>) -> Close {
    let (mut rd, wr) = tokio::io::split(pipe);
    let mut out = Out(wr);
    let mut hs = [0u8; HANDSHAKE_LEN];
    if !matches!(
        timeout(WRITE_TIMEOUT, rd.read_exact(&mut hs)).await,
        Ok(Ok(_))
    ) {
        return Close::Gone;
    }
    if !handshake_ok(&hs, &ctx.hash) {
        return Close::Protocol;
    }
    if let Err(c) = out.send(&handshake(&ctx.hash, &ctx.me)).await {
        return c;
    }
    // read all the time, whatever is being fetched or written: librqbit drops a peer it cannot
    // write to, and a cancel must be heard before the block goes out
    let (tx, rx) = mpsc::unbounded_channel();
    tokio::select! {
        c = read_loop(rd, &ctx.g, tx) => c,
        r = talk(out, rx, ctx) => match r {
            Ok(never) => match never {},
            Err(c) => c,
        },
    }
}

async fn read_loop(
    mut rd: ReadHalf<DuplexStream>,
    g: &Geometry,
    tx: mpsc::UnboundedSender<Msg>,
) -> Close {
    loop {
        let Ok(n) = rd.read_u32().await else {
            return Close::Gone;
        };
        if !frame_len_ok(n) {
            return Close::Protocol;
        }
        let mut body = vec![0u8; n as usize];
        if rd.read_exact(&mut body).await.is_err() {
            return Close::Gone;
        }
        match parse_message(&body, g) {
            None => return Close::Protocol,
            Some(m @ (Msg::Request(_) | Msg::Cancel(_))) => {
                if tx.send(m).is_err() {
                    return Close::Gone;
                }
            }
            Some(_) => {}
        }
    }
}

struct Out(WriteHalf<DuplexStream>);

impl Out {
    async fn send(&mut self, b: &[u8]) -> Result<(), Close> {
        match timeout(WRITE_TIMEOUT, self.0.write_all(b)).await {
            Ok(Ok(())) => Ok(()),
            _ => Err(Close::Gone),
        }
    }
}

/// A piece fetched, and its room if it is a large one.
struct Piece {
    bytes: Vec<u8>,
    room: Hold,
}

/// A piece being fetched in its own task; given up when dropped.
struct Fetch {
    index: u32,
    begun: Arc<AtomicBool>,
    /// A large one, and there is no room for it yet.
    waits: Arc<AtomicBool>,
    task: AbortHandle,
}

impl Drop for Fetch {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// What librqbit asked and was not sent yet, by piece in the order each was first asked, and the
/// pieces fetched for it. A piece is in `asked` for as long as one of its blocks is wanted.
#[derive(Default)]
struct Asks {
    asked: Vec<(u32, VecDeque<Block>)>,
    fetching: Vec<Fetch>,
    here: Vec<(u32, Piece)>,
    /// The last piece fetched, and when it was last of use: kept for `KEEP_LAST` though nothing of it
    /// is wanted.
    last: Option<(u32, Instant)>,
}

impl Asks {
    fn wants(&self, piece: u32) -> bool {
        self.asked.iter().any(|a| a.0 == piece)
    }

    fn blocks(&self) -> usize {
        self.asked.iter().map(|a| a.1.len()).sum()
    }

    fn piece(&self, piece: u32) -> Option<&Piece> {
        self.here.iter().find(|h| h.0 == piece).map(|h| &h.1)
    }

    /// A block asked. -> whether its piece is to be fetched (`fetching` gets it then).
    fn ask(&mut self, b: Block) -> bool {
        match self.asked.iter_mut().find(|a| a.0 == b.index) {
            Some(a) => a.1.push_back(b),
            None => self.asked.push((b.index, VecDeque::from([b]))),
        }
        self.piece(b.index).is_none() && self.fetching.iter().all(|f| f.index != b.index)
    }

    fn cancel(&mut self, b: &Block) {
        if let Some(a) = self.asked.iter_mut().find(|a| a.0 == b.index) {
            a.1.retain(|x| x != b);
        }
        self.settle();
    }

    /// The next block that can go: of the piece asked first among those here.
    fn next(&mut self) -> Option<Vec<u8>> {
        let here = &self.here;
        let (blocks, data) = self.asked.iter_mut().find_map(|a| {
            let h = here.iter().find(|h| h.0 == a.0)?;
            Some((&mut a.1, &h.1))
        })?;
        let b = blocks.pop_front()?;
        let at = b.begin as usize;
        let m = piece_msg(&b, &data.bytes[at..at + b.length as usize]);
        if let Some(l) = self.last.as_mut().filter(|l| l.0 == b.index) {
            l.1 = Instant::now();
        }
        self.settle();
        Some(m)
    }

    fn can_send(&self) -> bool {
        self.asked.iter().any(|a| self.piece(a.0).is_some())
    }

    /// The fetch `task` ended. A piece nobody waits for any more may fail unnoticed.
    fn arrived(&mut self, task: tokio::task::Id, got: Option<Piece>) -> Result<bool, Close> {
        // one given up since it ended
        let Some(i) = self.fetching.iter().position(|f| f.task.id() == task) else {
            return Ok(false);
        };
        let index = self.fetching.remove(i).index;
        match got {
            Some(d) => {
                self.here.push((index, d));
                self.last = Some((index, Instant::now()));
                self.settle();
                Ok(true)
            }
            None if self.wants(index) => Err(Close::Failed),
            None => Ok(false),
        }
    }

    /// The last piece let go once it was of no use for `KEEP_LAST`.
    fn idle(&mut self) {
        if self.last.is_some_and(|l| l.1.elapsed() >= KEEP_LAST) {
            self.last = None;
        }
        self.settle();
    }

    /// What nothing is wanted of any more makes way (the rule at the top of this file), a large last piece
    /// as soon as another waits for room.
    fn settle(&mut self) {
        self.asked.retain(|a| !a.1.is_empty());
        let asked = &self.asked;
        let wanted = |p: u32| asked.iter().any(|a| a.0 == p);
        let waits =
            (self.fetching.iter()).any(|f| wanted(f.index) && f.waits.load(Ordering::Relaxed));
        self.here.retain(|h| {
            let last = self.last.is_some_and(|l| l.0 == h.0);
            wanted(h.0) || (last && !(waits && h.1.room.is_some()))
        });
        let another = self.fetching.iter().any(|f| wanted(f.index));
        self.fetching
            .retain(|f| wanted(f.index) || (!another && f.begun.load(Ordering::Relaxed)));
    }
}

/// Piece `index` fetched in a task of `tasks`, once one of the `FETCHES` places is free (they are
/// given in the order asked), and there is room if it is large: that first, so that one waiting for it
/// keeps no place from the small.
fn fetch<S: PieceSource>(ctx: &Ctx<S>, tasks: &mut JoinSet<Option<Piece>>, index: u32) -> Fetch {
    let begun = Arc::new(AtomicBool::new(false));
    let (source, hash) = (ctx.source.clone(), ctx.hash);
    let (places, b) = (ctx.shared.fetches.clone(), begun.clone());
    let (all, len) = (ctx.shared.room.clone(), ctx.g.len_of(index).unwrap_or(0));
    let now = all.try_take(len);
    let waits = Arc::new(AtomicBool::new(now.is_none()));
    let w = waits.clone();
    let task = tasks.spawn(async move {
        let room = match now {
            Some(r) => r,
            None => all.take(len).await,
        };
        w.store(false, Ordering::Relaxed);
        let _place = places.acquire_owned().await.ok()?;
        let bytes = source.fetch(hash, index, b).await.ok()?;
        Some(Piece { bytes, room })
    });
    Fetch {
        index,
        begun,
        waits,
        task,
    }
}

/// The seeder's side after the handshakes: ends only with a reason.
async fn talk<S: PieceSource>(
    mut out: Out,
    mut rx: mpsc::UnboundedReceiver<Msg>,
    ctx: &Ctx<S>,
) -> Result<Infallible, Close> {
    let mut tick = interval_at(Instant::now() + KEEPALIVE, KEEPALIVE);
    tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
    // subscribed before the first look, so no change falls between the two
    let mut changed = ctx.source.changed();
    // what the source holds now, in the first message: librqbit, finding nothing to ask of a peer,
    // looks again only seconds later
    let mut told = held(ctx.source.have(&ctx.hash), &ctx.g);
    out.send(&message(BITFIELD, &told)).await?;
    out.send(&message(UNCHOKE, &[])).await?;
    // every piece ever told here: one of these asked after it was taken back is no wrong message
    let mut ever = told.clone();
    let mut asks = Asks::default();
    let mut tasks = JoinSet::new();
    let most = queue(&ctx.g);
    loop {
        tokio::select! {
            // what librqbit says comes first: a block cancelled is not sent
            biased;
            m = rx.recv() => match m.ok_or(Close::Gone)? {
                Msg::Request(b) => {
                    if !bit(&ever, b.index) || asks.blocks() >= most {
                        return Err(Close::Protocol);
                    }
                    if !bit(&told, b.index) {
                        return Err(Close::Crossed);
                    }
                    if asks.ask(b) {
                        asks.fetching.push(fetch(ctx, &mut tasks, b.index));
                    }
                    asks.settle();
                }
                Msg::Cancel(b) => asks.cancel(&b),
                _ => {}
            },
            _ = tick.tick() => {
                asks.idle();
                out.send(&KEEPALIVE_MSG).await?;
            }
            r = changed.changed() => {
                r.map_err(|_| Close::LetGo)?;
                sync(&mut out, &mut told, ctx).await?;
                ever.iter_mut().zip(&told).for_each(|(e, t)| *e |= t);
            }
            Some(r) = tasks.join_next_with_id() => {
                let (id, got) = match r {
                    Ok((id, got)) => (id, got),
                    Err(e) => (e.id(), None),
                };
                if asks.arrived(id, got)? {
                    ctx.shared.stats.pieces.fetch_add(1, Ordering::Relaxed);
                }
            }
            () = std::future::ready(()), if asks.can_send() => {
                if let Some(m) = asks.next() {
                    out.send(&m).await?;
                }
            }
        }
    }
}

async fn sync<S: PieceSource>(
    out: &mut Out,
    told: &mut Vec<u8>,
    ctx: &Ctx<S>,
) -> Result<(), Close> {
    let now = held(ctx.source.have(&ctx.hash), &ctx.g);
    match announce(told, &now, ctx.g.pieces()) {
        Announce::Nothing => return Ok(()),
        // let go (the setting off, the torrent detached) or the last lender gone: librqbit gives
        // what it asked here to others at once
        _ if now.iter().all(|&b| b == 0) => return Err(Close::LetGo),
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

#[cfg(test)]
mod tests {
    use super::*;
    use aws_lc_rs::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};
    use std::collections::HashMap;
    use std::sync::Mutex;

    const OWN: Hash = *b"-RQ9100-ownpeerid000";

    // ---- a fake source ----

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    enum Mode {
        Good,
        Fail,
        /// Never answers; its bytes are on their way or not.
        Hang {
            begun: bool,
        },
        /// Its bytes on their way at once, whole after this many ms.
        Slow(u64),
        Panic,
    }

    struct Fake {
        data: Vec<u8>,
        g: Arc<Geometry>,
        have: Mutex<Option<Vec<u8>>>,
        tx: watch::Sender<u64>,
        modes: Mutex<HashMap<u32, Mode>>,
        /// every fetch fails while set
        failing: AtomicBool,
        log: Mutex<Vec<u32>>,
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
        fn new(data: Vec<u8>, g: Arc<Geometry>, all: bool) -> Arc<Fake> {
            let have = if all {
                full(&g)
            } else {
                vec![0; g.bitfield_bytes()]
            };
            Arc::new(Fake {
                data,
                g,
                have: Mutex::new(Some(have)),
                tx: watch::channel(0).0,
                modes: Mutex::default(),
                failing: Default::default(),
                log: Mutex::default(),
                inflight: Arc::default(),
                inflight_max: Arc::default(),
            })
        }

        fn set(&self, pieces: impl IntoIterator<Item = u32>) {
            {
                let mut h = self.have.lock().unwrap();
                let h = h.get_or_insert_with(|| vec![0; self.g.bitfield_bytes()]);
                for i in pieces {
                    h[i as usize / 8] |= 0x80 >> (i % 8);
                }
            }
            self.tx.send_modify(|v| *v += 1);
        }

        /// What it holds from now on.
        fn holds(&self, have: Option<Vec<u8>>) {
            *self.have.lock().unwrap() = have;
            self.tx.send_modify(|v| *v += 1);
        }

        fn mode(&self, i: u32, m: Mode) {
            self.modes.lock().unwrap().insert(i, m);
        }

        fn fetched(&self) -> Vec<u32> {
            self.log.lock().unwrap().clone()
        }

        fn set_all(&self, m: Mode) {
            for i in 0..self.g.pieces() {
                self.mode(i, m);
            }
        }

        fn running(&self) -> u64 {
            self.inflight.load(Ordering::SeqCst)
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
        // any hash: the tests that serve several torrents serve the same bytes
        fn have(&self, _: &Hash) -> Option<Vec<u8>> {
            self.have.lock().unwrap().clone()
        }

        fn changed(&self) -> watch::Receiver<u64> {
            self.tx.subscribe()
        }

        fn pace(&self, _: &Hash) -> Option<LocalPace> {
            Some(LocalPace {
                bytes_per_sec: 20 << 20,
                round_trip: Duration::from_millis(1),
            })
        }

        fn fetch(
            &self,
            _hash: Hash,
            index: u32,
            begun: Arc<AtomicBool>,
        ) -> impl Future<Output = Result<Vec<u8>, String>> + Send {
            self.log.lock().unwrap().push(index);
            let mode = if self.failing.load(Ordering::SeqCst) {
                Mode::Fail
            } else {
                let m = self.modes.lock().unwrap();
                m.get(&index).copied().unwrap_or(Mode::Good)
            };
            let p = self.g.piece_len() as usize;
            let at = index as usize * p;
            let d = self.data[at..(at + p).min(self.data.len())].to_vec();
            let n = self.inflight.fetch_add(1, Ordering::SeqCst) + 1;
            self.inflight_max.fetch_max(n, Ordering::SeqCst);
            let running = Running(self.inflight.clone());
            async move {
                let _running = running;
                let on_way = !matches!(mode, Mode::Hang { begun: false });
                begun.store(on_way, Ordering::SeqCst);
                match mode {
                    Mode::Good => Ok(d),
                    Mode::Fail => Err("gone".into()),
                    Mode::Hang { .. } => std::future::pending().await,
                    Mode::Slow(ms) => {
                        tokio::time::sleep(Duration::from_millis(ms)).await;
                        Ok(d)
                    }
                    Mode::Panic => panic!("a source that panics"),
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

    const H: Hash = [7u8; 20];

    /// Three pieces of 32 KiB, the last 20,000 bytes.
    fn small(all: bool) -> (Lender<Fake>, Arc<Fake>) {
        let data = pattern(32768 * 2 + 20000, 1);
        let g = geometry_of(&data, 32768);
        let fake = Fake::new(data, g.clone(), all);
        (
            Lender::new(H, g, fake.clone(), Shared::default()).unwrap(),
            fake,
        )
    }

    fn n(a: &AtomicU64) -> u64 {
        a.load(Ordering::SeqCst)
    }

    fn stats(l: &Lender<Fake>) -> &Stats {
        &l.0.shared.stats
    }

    // ---- librqbit's end, by hand ----

    /// The next frame's body (empty: a keepalive), `None` at the end.
    async fn frame(s: &mut DuplexStream) -> Option<Vec<u8>> {
        let n = s.read_u32().await.ok()?;
        let mut b = vec![0u8; n as usize];
        s.read_exact(&mut b).await.ok()?;
        Some(b)
    }

    async fn not_keepalive(s: &mut DuplexStream) -> Option<Vec<u8>> {
        loop {
            let f = frame(s).await?;
            if !f.is_empty() {
                return Some(f);
            }
        }
    }

    /// Handshake, the bitfield of what the source holds (`bits`: one byte, three pieces),
    /// unchoke.
    async fn opened(l: &Lender<Fake>, bits: u8) -> DuplexStream {
        let mut s = l.open();
        s.write_all(&handshake(&H, &OWN)).await.unwrap();
        let mut hs = [0u8; HANDSHAKE_LEN];
        s.read_exact(&mut hs).await.unwrap();
        assert_eq!(&hs[..48], &handshake(&H, &[0; 20])[..48]);
        assert_ne!(&hs[48..], &OWN, "a peer id of its own");
        assert_eq!(&hs[20..28], &[0u8; 8], "no extensions offered");
        assert_eq!(not_keepalive(&mut s).await.unwrap(), vec![BITFIELD, bits]);
        assert_eq!(not_keepalive(&mut s).await.unwrap(), vec![UNCHOKE]);
        s
    }

    fn block(id: u8, index: u32, begin: u32, length: u32) -> Vec<u8> {
        let mut p = index.to_be_bytes().to_vec();
        p.extend(begin.to_be_bytes());
        p.extend(length.to_be_bytes());
        message(id, &p)
    }

    fn request(index: u32, begin: u32, length: u32) -> Vec<u8> {
        block(REQUEST, index, begin, length)
    }

    fn cancel(index: u32, begin: u32, length: u32) -> Vec<u8> {
        block(CANCEL, index, begin, length)
    }

    /// Which block a piece message brings.
    fn brings(f: &[u8]) -> (u32, u32) {
        assert_eq!(f[0], PIECE, "{:?}", &f[..f.len().min(9)]);
        (u32_at(f, 1), u32_at(f, 5))
    }

    /// Reads to the end; true when no piece message came.
    async fn closes_without_a_piece(s: &mut DuplexStream) -> bool {
        while let Some(f) = frame(s).await {
            if f.first() == Some(&PIECE) {
                return false;
            }
        }
        true
    }

    async fn settle(want: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !want() {
            assert!(Instant::now() < deadline);
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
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
        assert_eq!(
            ok(cancel),
            Some(Msg::Cancel(b(9, 0, 1))),
            "parsed whatever it names"
        );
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

    #[test]
    fn a_handshake_is_librqbits_for_this_torrent() {
        let mut ok = handshake(&H, &OWN);
        assert!(handshake_ok(&ok, &H));
        ok[25] = 0x10;
        assert!(handshake_ok(&ok, &H), "librqbit's extension bits are fine");
        assert!(!handshake_ok(&ok, &[8; 20]), "another torrent");
        for at in [0, 5] {
            let mut bad = handshake(&H, &OWN);
            bad[at] ^= 1;
            assert!(!handshake_ok(&bad, &H), "byte {at}");
        }
    }

    /// librqbit reads a bitfield whole into its 32 KiB buffer: 5 bytes of frame and 32,763 of
    /// bitfield fit (262,104 pieces), one piece more does not. Nor does a piece over the largest lent.
    #[test]
    fn a_torrent_librqbit_cannot_hear_of_has_no_lender() {
        let most = (LIBRQBIT_READ_BUF - 5) as u64 * 8;
        assert_eq!(most, 262_104);
        let of = |piece: u64, pieces: u64| {
            Arc::new(Geometry::new(piece, pieces * piece, &vec![0; pieces as usize * 20]).unwrap())
        };
        for (g, want) in [
            (of(16384, most), true),
            (of(16384, most + 1), false),
            (of(64 << 20, 1), true),
            (of((64 << 20) + 1, 1), false),
        ] {
            assert_eq!(fits(&g), want, "{} x {}", g.pieces(), g.piece_len());
            let source = Fake::new(vec![], g.clone(), true);
            assert_eq!(Lender::new(H, g, source, Shared::default()).is_some(), want);
        }
    }

    /// Rule 8: a lender is reached over a pipe in this process, so nothing of the asking side
    /// listens, and librqbit is never given an address for it.
    #[test]
    fn nothing_in_the_relay_binds_a_socket() {
        for (name, code) in [
            ("relay.rs", include_str!("relay.rs")),
            ("relay_peer.rs", include_str!("relay_peer.rs")),
            ("relay_pull.rs", include_str!("relay_pull.rs")),
        ] {
            let code = &code[..code.find("#[cfg(test)]\nmod tests").unwrap()];
            for no in [
                "TcpListener",
                "UdpSocket",
                "TcpStream",
                ".bind(",
                "initial_peers",
            ] {
                assert!(!code.contains(no), "{name}: {no}");
            }
        }
        let code = include_str!("relay_peer.rs");
        let code = &code[..code.find("#[cfg(test)]\nmod tests").unwrap()];
        // the source's check, before any piece leaves it
        let pull = include_str!("relay_pull.rs");
        let pull = &pull[..pull.find("#[cfg(test)]\nmod tests").unwrap()];
        assert_eq!(pull.matches("piece_ok(&b, index, &g)) =>").count(), 1);
        assert_eq!(pull.matches("return Ok(b);").count(), 1);
        assert_eq!(
            code.matches("piece_msg(&b,").count(),
            1,
            "sent in one place"
        );
    }

    // ---- over the pipe, librqbit's end by hand ----

    #[tokio::test]
    async fn a_good_piece_arrives_whole_in_chunks() {
        let (l, fake) = small(true);
        let mut s = opened(&l, 0xe0).await;
        s.write_all(&message(INTERESTED, &[])).await.unwrap();
        // the first piece slow: its blocks go out once it is here, those of a piece here before it
        fake.mode(2, Mode::Slow(300));
        for (i, b, n) in [
            (2, 16384, 3616),
            (2, 0, 16384),
            (0, 0, 16384),
            (0, 16384, 16384),
        ] {
            s.write_all(&request(i, b, n)).await.unwrap();
        }
        for (i, b, n) in [
            (0, 0, 16384),
            (0, 16384, 16384),
            (2, 16384, 3616),
            (2, 0, 16384),
        ] {
            let f = not_keepalive(&mut s).await.unwrap();
            let at = i as usize * 32768 + b as usize;
            let want = piece_msg(
                &Block {
                    index: i,
                    begin: b,
                    length: n,
                },
                &fake.data[at..at + n as usize],
            );
            assert!(f == want[4..], "{i} {b}: {:?}", brings(&f));
        }
        assert_eq!(fake.fetched(), vec![2, 0], "in the order asked, none ahead");
        assert_eq!((n(&stats(&l).pieces), n(&stats(&l).failed)), (2, 0));
    }

    #[tokio::test]
    async fn a_piece_that_fails_is_never_sent_and_closes() {
        for mode in [Mode::Fail, Mode::Panic] {
            let (l, fake) = small(true);
            fake.mode(1, mode);
            let mut s = opened(&l, 0xe0).await;
            s.write_all(&request(1, 0, 16384)).await.unwrap();
            assert!(closes_without_a_piece(&mut s).await, "{mode:?}");
            settle(|| n(&stats(&l).failed) == 1).await;
            assert_eq!(n(&stats(&l).pieces), 0);
            assert!(!l.is_open());
            // the bell: another lender may be there
            timeout(Duration::from_secs(1), l.0.shared.again.notified())
                .await
                .expect("rung");
        }
    }

    /// The Cancel rule: a block cancelled while its piece is fetched is never sent; the others are.
    #[tokio::test]
    async fn a_cancelled_block_is_never_sent() {
        let (l, fake) = small(true);
        fake.mode(0, Mode::Slow(300));
        let mut s = opened(&l, 0xe0).await;
        s.write_all(&request(0, 0, 16384)).await.unwrap();
        s.write_all(&request(0, 16384, 16384)).await.unwrap();
        s.write_all(&cancel(0, 0, 16384)).await.unwrap();
        // one never asked is nothing
        s.write_all(&cancel(1, 0, 16384)).await.unwrap();
        s.write_all(&request(2, 0, 100)).await.unwrap();
        let mut got = Vec::new();
        for _ in 0..2 {
            got.push(brings(&not_keepalive(&mut s).await.unwrap()));
        }
        assert_eq!(got, [(2, 0), (0, 16384)]);
        let more = timeout(Duration::from_millis(300), not_keepalive(&mut s)).await;
        assert!(more.is_err(), "{more:?}");
    }

    /// The Cancel rule: a piece with no block left whose bytes are not on their way is dropped at once.
    #[tokio::test]
    async fn a_cancelled_piece_not_begun_is_dropped_at_once() {
        let (l, fake) = small(true);
        fake.mode(0, Mode::Hang { begun: false });
        let mut s = opened(&l, 0xe0).await;
        s.write_all(&request(0, 0, 16384)).await.unwrap();
        s.write_all(&request(0, 16384, 16384)).await.unwrap();
        settle(|| fake.running() == 1).await;
        s.write_all(&cancel(0, 0, 16384)).await.unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(fake.running(), 1, "a block of it is still wanted");
        s.write_all(&cancel(0, 16384, 16384)).await.unwrap();
        settle(|| fake.running() == 0).await;
        assert!(l.is_open());
    }

    /// The Cancel rule: one whose bytes are on their way goes on, until another piece is asked.
    #[tokio::test]
    async fn a_cancelled_piece_under_way_makes_way_for_another() {
        let (l, fake) = small(true);
        fake.mode(0, Mode::Hang { begun: true });
        let mut s = opened(&l, 0xe0).await;
        s.write_all(&request(0, 0, 16384)).await.unwrap();
        settle(|| fake.running() == 1).await;
        tokio::time::sleep(Duration::from_millis(50)).await;
        s.write_all(&cancel(0, 0, 16384)).await.unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(fake.running(), 1, "nothing else is wanted: to its end");
        fake.mode(1, Mode::Hang { begun: true });
        s.write_all(&request(1, 0, 16384)).await.unwrap();
        settle(|| fake.fetched() == [0, 1] && fake.running() == 1).await;
        fake.mode(0, Mode::Good);
        s.write_all(&request(0, 0, 16384)).await.unwrap();
        assert_eq!(brings(&not_keepalive(&mut s).await.unwrap()), (0, 0));
        assert_eq!(fake.fetched(), [0, 1, 0], "0 was given up");
    }

    /// The Cancel rule: a piece cancelled and asked again is fetched once, under way or here.
    #[tokio::test]
    async fn a_cancelled_piece_asked_again_is_fetched_once() {
        let (l, fake) = small(true);
        fake.mode(0, Mode::Slow(300));
        let mut s = opened(&l, 0xe0).await;
        s.write_all(&request(0, 0, 16384)).await.unwrap();
        settle(|| fake.running() == 1).await;
        tokio::time::sleep(Duration::from_millis(50)).await;
        s.write_all(&cancel(0, 0, 16384)).await.unwrap();
        s.write_all(&request(0, 16384, 16384)).await.unwrap();
        assert_eq!(brings(&not_keepalive(&mut s).await.unwrap()), (0, 16384));
        // here now, nothing of it wanted: kept
        s.write_all(&request(0, 0, 16384)).await.unwrap();
        assert_eq!(brings(&not_keepalive(&mut s).await.unwrap()), (0, 0));
        assert_eq!(fake.fetched(), [0]);
        // until another piece is the last one
        s.write_all(&request(1, 0, 16384)).await.unwrap();
        assert_eq!(brings(&not_keepalive(&mut s).await.unwrap()), (1, 0));
        s.write_all(&request(0, 0, 16384)).await.unwrap();
        assert_eq!(brings(&not_keepalive(&mut s).await.unwrap()), (0, 0));
        assert_eq!(fake.fetched(), [0, 1, 0]);
    }

    /// The last piece, nothing of it wanted, does not stay for the life of an idle connection.
    #[tokio::test(start_paused = true)]
    async fn the_last_piece_is_let_go_after_a_while() {
        let (l, fake) = small(true);
        let mut s = opened(&l, 0xe0).await;
        for (after, want) in [
            (Duration::ZERO, vec![0]),
            (KEEP_LAST - KEEPALIVE, vec![0]),
            (KEEP_LAST + KEEPALIVE + Duration::from_secs(1), vec![0, 0]),
        ] {
            tokio::time::sleep(after).await;
            s.write_all(&request(0, 0, 16384)).await.unwrap();
            assert_eq!(brings(&not_keepalive(&mut s).await.unwrap()), (0, 0));
            assert_eq!(fake.fetched(), want, "{after:?} later");
        }
    }

    /// A request on its way while its piece is taken back is librqbit's good right: said so, unlike
    /// one for a piece never told.
    #[tokio::test]
    async fn a_request_that_crosses_a_lost_piece_is_no_wrong_message() {
        for (all, why) in [(true, Close::Crossed), (false, Close::Protocol)] {
            let (l, fake) = small(all);
            fake.set([1]);
            let (ours, mut s) = tokio::io::duplex(PIPE);
            let ctx = l.0.clone();
            let ends = tokio::spawn(async move { serve(ours, &ctx).await });
            s.write_all(&handshake(&H, &OWN)).await.unwrap();
            let mut hs = [0u8; HANDSHAKE_LEN];
            s.read_exact(&mut hs).await.unwrap();
            let told = if all { 0xe0 } else { 0x40 };
            assert_eq!(not_keepalive(&mut s).await.unwrap(), vec![BITFIELD, told]);
            assert_eq!(not_keepalive(&mut s).await.unwrap(), vec![UNCHOKE]);
            if all {
                fake.holds(Some(vec![0x40]));
                assert_eq!(not_keepalive(&mut s).await.unwrap(), vec![BITFIELD, 0x40]);
            }
            s.write_all(&request(0, 0, 16384)).await.unwrap();
            assert_eq!(ends.await.unwrap(), why);
            assert!(fake.fetched().is_empty());
        }
    }

    /// A piece cancelled that then fails is nobody's loss: the connection stays.
    #[tokio::test]
    async fn a_cancelled_piece_that_fails_closes_nothing() {
        let g = geometry_of(&pattern(40000, 1), 32768);
        let mut a = Asks::default();
        let mut tasks: JoinSet<Option<Piece>> = JoinSet::new();
        let one = || Piece {
            bytes: vec![1],
            room: None,
        };
        let b = Block {
            index: 0,
            begin: 0,
            length: 100,
        };
        assert!(block_ok(&b, &g));
        for wanted in [false, true] {
            assert!(a.ask(b));
            let task = tasks.spawn(async { None });
            let id = task.id();
            a.fetching.push(Fetch {
                index: 0,
                begun: Arc::new(true.into()),
                waits: Arc::default(),
                task,
            });
            if !wanted {
                a.cancel(&b);
                assert_eq!(a.fetching.len(), 1, "under way, nothing else wanted");
            }
            let want = if wanted {
                Err(Close::Failed)
            } else {
                Ok(false)
            };
            assert_eq!(a.arrived(id, None), want);
            assert_eq!(a.arrived(id, Some(one())), Ok(false), "given up: ignored");
            assert!(a.here.is_empty());
        }
    }

    #[tokio::test(start_paused = true)]
    async fn keepalives_go_every_three_seconds_also_while_a_piece_is_fetched() {
        let (l, fake) = small(true);
        fake.mode(0, Mode::Hang { begun: false });
        for asked in [false, true] {
            let mut s = opened(&l, 0xe0).await;
            let mut at = Instant::now();
            if asked {
                s.write_all(&request(0, 0, 16384)).await.unwrap();
            }
            for _ in 0..4 {
                assert_eq!(frame(&mut s).await.unwrap(), Vec::<u8>::new());
                assert_eq!(at.elapsed(), KEEPALIVE);
                at = Instant::now();
            }
        }
        assert!(KEEPALIVE * 3 < Duration::from_secs(10), "librqbit's limit");
    }

    #[tokio::test]
    async fn pieces_announced_later_come_as_haves() {
        let (l, fake) = small(false);
        assert!(l.connect().is_none(), "nothing held: no connection");
        fake.set([1]);
        let mut s = opened(&l, 0x40).await;
        s.write_all(&request(1, 0, 16384)).await.unwrap();
        assert_eq!(brings(&not_keepalive(&mut s).await.unwrap()), (1, 0));
        fake.set([0, 2]);
        assert_eq!(not_keepalive(&mut s).await.unwrap(), vec![HAVE, 0, 0, 0, 0]);
        assert_eq!(not_keepalive(&mut s).await.unwrap(), vec![HAVE, 0, 0, 0, 2]);
        fake.holds(Some(vec![0x80]));
        assert_eq!(not_keepalive(&mut s).await.unwrap(), vec![BITFIELD, 0x80]);
        assert_eq!(fake.fetched(), vec![1], "nothing asked, nothing fetched");
    }

    /// The setting off, the torrent let go, or the last lender gone or failing: closed though idle,
    /// so librqbit gives to others what it asked here, and no new connection until one is back.
    #[tokio::test]
    async fn nothing_held_any_more_closes_and_refuses() {
        for left in [None, Some(vec![0])] {
            let (l, fake) = small(true);
            let mut s = opened(&l, 0xe0).await;
            assert!(l.is_open());
            fake.holds(left);
            assert!(closes_without_a_piece(&mut s).await);
            settle(|| !l.is_open()).await;
            assert!(l.connect().is_none());
            assert_eq!(n(&stats(&l).failed), 0, "no failure");
            fake.set([1]);
            assert!(l.connect().is_some());
        }
    }

    #[tokio::test]
    async fn what_librqbit_never_says_closes() {
        for bad in [
            vec![0, 2, 0, 1, 6],       // a frame over 128 KiB
            message(9, &[0x1a, 0xe1]), // unknown id
            request(0, 0, 16385),      // a chunk too big
            message(PIECE, &[0; 9]),   // a piece
        ] {
            let (l, _) = small(true);
            let mut s = opened(&l, 0xe0).await;
            s.write_all(&bad).await.unwrap();
            assert!(closes_without_a_piece(&mut s).await, "{bad:?}");
        }
        // a piece not announced, and never fetched
        let (l, fake) = small(false);
        fake.set([1]);
        let mut s = opened(&l, 0x40).await;
        s.write_all(&request(0, 0, 16384)).await.unwrap();
        assert!(closes_without_a_piece(&mut s).await);
        assert!(fake.fetched().is_empty());
        // another torrent's handshake
        let mut s = l.open();
        s.write_all(&handshake(&[8; 20], &OWN)).await.unwrap();
        assert!(s.read_u8().await.is_err(), "no answer");
        // more blocks outstanding than librqbit ever has
        let (l, fake) = small(true);
        fake.mode(0, Mode::Hang { begun: false });
        let mut s = opened(&l, 0xe0).await;
        for _ in 0..QUEUE {
            s.write_all(&request(0, 0, 16384)).await.unwrap();
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(l.is_open(), "room for its whole window");
        s.write_all(&request(0, 0, 16384)).await.unwrap();
        assert!(closes_without_a_piece(&mut s).await);
    }

    /// The window of a torrent of 64 MiB pieces fits, one piece's blocks more than librqbit can have out
    /// and no more; that of every torrent of pieces up to 16 MiB is what it was.
    #[tokio::test]
    async fn the_window_of_large_pieces_fits_and_small_ones_keep_theirs() {
        let of = |len: u64| Geometry::new(len, len, &[0; 20]).unwrap();
        for (len, want) in [
            (16 << 10, 5 * 1024),
            (16 << 20, 5 * 1024),
            (32 << 20, 5 * 2048),
            (64 << 20, 5 * 4096),
        ] {
            assert_eq!(queue(&of(len)), want, "{len}");
        }
        let g = Arc::new(of(64 << 20));
        let fake = Fake::new(vec![], g.clone(), true);
        fake.mode(0, Mode::Hang { begun: false });
        let l = Lender::new(H, g, fake, Shared::default()).unwrap();
        let mut s = opened(&l, 0x80).await;
        // one on its way, three ahead and the first block of another
        for _ in 0..4 * 4096 + 1 {
            s.write_all(&request(0, 0, 16384)).await.unwrap();
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(l.is_open(), "room for its whole window");
        for _ in 0..4096 {
            s.write_all(&request(0, 0, 16384)).await.unwrap();
        }
        assert!(closes_without_a_piece(&mut s).await);
    }

    const LARGE: usize = 17 << 20;

    /// A lender of `n` large pieces, with what it shares.
    fn large(n: usize, shared: Shared) -> (Lender<Fake>, Arc<Fake>) {
        let data = vec![5; n * LARGE];
        let g = Geometry::new(LARGE as u64, data.len() as u64, &vec![0; n * 20]).unwrap();
        let g = Arc::new(g);
        let fake = Fake::new(data, g.clone(), true);
        (Lender::new(H, g, fake.clone(), shared).unwrap(), fake)
    }

    /// Large pieces of several torrents: two under way in all, the others wait and hold no place, so small
    /// ones go on beside them.
    #[tokio::test]
    async fn large_pieces_wait_for_room_and_small_ones_do_not() {
        let shared = Shared::default();
        let (a, fa) = large(3, shared.clone());
        let (b, fb) = large(3, shared.clone());
        fa.set_all(Mode::Hang { begun: true });
        fb.set_all(Mode::Hang { begun: true });
        let (mut sa, mut sb) = (opened(&a, 0xe0).await, opened(&b, 0xe0).await);
        for i in 0..3 {
            sa.write_all(&request(i, 0, 16384)).await.unwrap();
        }
        settle(|| fa.running() == 2).await;
        sb.write_all(&request(0, 0, 16384)).await.unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!((fa.fetched().len(), fb.fetched().len()), (2, 0));
        let data = pattern(32768 * 2 + 20000, 1);
        let g = geometry_of(&data, 32768);
        let fake = Fake::new(data, g.clone(), true);
        let l = Lender::new(H, g, fake.clone(), shared).unwrap();
        let mut s = opened(&l, 0xe0).await;
        fake.set_all(Mode::Hang { begun: true });
        for i in 0..2 {
            s.write_all(&request(i, 0, 16384)).await.unwrap();
        }
        settle(|| fake.running() == 2).await;
        // the first torrent gone: all it held is free
        drop(sa);
        settle(|| fb.running() == 1).await;
        assert_eq!(fa.fetched().len(), 2, "its third was never fetched");
    }

    /// A large last piece is kept as a small one is while there is room, and makes way at once for one
    /// that waits.
    #[tokio::test]
    async fn a_large_last_piece_makes_way_for_one_that_waits() {
        for (room, kept) in [(2 * LARGE, true), (LARGE, false)] {
            let shared = Shared {
                room: Room::new(room as u64),
                ..Shared::default()
            };
            let (l, fake) = large(2, shared);
            let mut s = opened(&l, 0xc0).await;
            s.write_all(&request(0, 0, 16384)).await.unwrap();
            assert_eq!(brings(&not_keepalive(&mut s).await.unwrap()), (0, 0));
            fake.mode(1, Mode::Hang { begun: true });
            s.write_all(&request(1, 0, 16384)).await.unwrap();
            let at = Instant::now();
            settle(|| fake.fetched() == [0, 1]).await;
            assert!(at.elapsed() < KEEPALIVE, "no wait for the next look");
            s.write_all(&cancel(1, 0, 16384)).await.unwrap();
            s.write_all(&request(0, 16384, 16384)).await.unwrap();
            assert_eq!(brings(&not_keepalive(&mut s).await.unwrap()), (0, 16384));
            let want = if kept { vec![0, 1] } else { vec![0, 1, 0] };
            assert_eq!(fake.fetched(), want, "{room}");
        }
    }

    /// Two torrents each asking for more than a few pieces: `FETCHES` run in all, the others wait
    /// their turn, and a cancelled one that waited is never fetched.
    #[tokio::test]
    async fn at_most_four_pieces_are_fetched_at_once() {
        let data = pattern(16384 * 6, 1);
        let g = geometry_of(&data, 16384);
        let fake = Fake::new(data, g.clone(), true);
        for i in 0..6 {
            fake.mode(i, Mode::Hang { begun: true });
        }
        let shared = Shared::default();
        let l: Vec<_> = (0..2)
            .map(|_| Lender::new(H, g.clone(), fake.clone(), shared.clone()).unwrap())
            .collect();
        let (mut a, mut b) = (opened(&l[0], 0xfc).await, opened(&l[1], 0xfc).await);
        for i in 0..3 {
            a.write_all(&request(i, 0, 16384)).await.unwrap();
        }
        settle(|| fake.running() == 3).await;
        for i in 3..6 {
            b.write_all(&request(i, 0, 16384)).await.unwrap();
        }
        settle(|| fake.running() == FETCHES as u64).await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(fake.fetched(), [0, 1, 2, 3], "in the order asked");
        b.write_all(&cancel(4, 0, 16384)).await.unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        // one torrent gone: its places are given back
        drop(a);
        settle(|| fake.fetched() == [0, 1, 2, 3, 5]).await;
        assert_eq!(n(&fake.inflight_max), FETCHES as u64);
    }

    // ---- the proofs: a real librqbit session. Those with a real seed not on Windows, like the
    // store's whole `App`: librqbit's own sockets are its business, and the firewall there asks the
    // user about a program that listens past 127.0.0.1 (one on 127.0.0.1 alone, as the tests of
    // `relay_pull` and `relay_host` are, is not asked about). Each prints what it measured (CI runs
    // them with --nocapture). ----

    mod proofs {
        use super::*;
        use crate::cache::torrent_bytes;
        use crate::store::preroll::open_stream;
        use librqbit::api::TorrentIdOrHash;
        use librqbit::{AddTorrent, AddTorrentOptions, Api, ManagedTorrent, Session};
        use std::collections::HashSet;
        use std::net::SocketAddr;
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
            torrent_of("t", files, false)
        }

        fn torrent_of(name: &str, files: &[(&str, usize)], private: bool) -> Torrent {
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
            if private {
                info.extend(b"7:privatei1e");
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
        /// no DHT, discovery or listener, upload off.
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

        /// Against hanging only. (b) and (g) check what comes after what and print how long it took: a single write to
        /// a nearly full disk was seen to block for 29 s.
        const HANG: Duration = Duration::from_secs(180);

        async fn until(what: &str, limit: Duration, want: impl Fn() -> bool) -> Duration {
            let t = Clock::now();
            while !want() {
                assert!(t.elapsed() < limit, "{what}: not within {limit:?}");
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            t.elapsed()
        }

        fn lender(t: &Torrent, fake: &Arc<Fake>) -> Arc<Lender<Fake>> {
            let l = Lender::new(t.hash, t.g.clone(), fake.clone(), Shared::default());
            Arc::new(l.unwrap())
        }

        fn joined(l: &Lender<Fake>) -> u64 {
            n(&stats(l).joined)
        }

        /// (a) A torrent whose only peer is the lender comes whole through the pipe, every piece
        /// checked by librqbit, and the files on disk are the torrent's.
        #[tokio::test(flavor = "multi_thread")]
        async fn relay_proof_a_a_whole_torrent_from_the_lender() {
            let d = dir("a");
            let t = torrent(&[("a.bin", 100_000), ("b.bin", 70_000), ("c.bin", 33_333)]);
            let fake = Fake::new(t.data.clone(), t.g.clone(), true);
            let l = lender(&t, &fake);
            let get = getter(&d).await;
            let h = add(&get, &d, &t, vec![], true, None).await;
            // set while paused, kept when it starts
            h.set_local_peer(Some(l.clone())).unwrap();
            let t0 = Clock::now();
            get.unpause(&h).await.unwrap();
            let took = until("whole", Duration::from_secs(60), || {
                count(&get, &h) == t.g.pieces() as usize
            })
            .await;
            until("finished", Duration::from_secs(10), || h.stats().finished).await;
            for (name, bytes) in &t.files {
                assert_eq!(&std::fs::read(d.join(name)).unwrap(), bytes, "{name}");
            }
            assert_eq!((joined(&l), n(&stats(&l).failed)), (1, 0));
            assert!(took < Duration::from_secs(3), "{took:?}");
            let (_, used) = crate::peers::lender_bytes(&h).unwrap();
            assert_eq!(used, t.data.len() as u64, "all of it, each byte once");
            let s = h.live().unwrap().stats_snapshot().peer_stats;
            assert_eq!((s.live, s.seen), (0, 0), "no peer of the swarm");
            assert!(!crate::peers::any(&get), "nor is the lender one");
            eprintln!(
                "relay_proof a: {} pieces whole from the lender in {took:?} ({:?} from the start)",
                t.g.pieces(),
                t0.elapsed(),
            );
            get.stop().await;
            let _ = std::fs::remove_dir_all(&d);
        }

        /// (b) A lender with nothing to give now stays connected 32 s, then pieces it announces
        /// later (Have, then a whole Bitfield) are fetched.
        #[tokio::test(flavor = "multi_thread")]
        async fn relay_proof_b_an_idle_lender_stays_and_late_pieces_are_used() {
            let d = dir("b");
            let t = torrent(&[("a.bin", 40 * 16384 + 5)]);
            let fake = Fake::new(t.data.clone(), t.g.clone(), false);
            fake.set([1]);
            let l = lender(&t, &fake);
            let get = getter(&d).await;
            let h = add(&get, &d, &t, vec![], false, None).await;
            h.set_local_peer(Some(l.clone())).unwrap();
            until("the one piece", HANG, || count(&get, &h) == 1).await;
            tokio::time::sleep(Duration::from_millis(32_500)).await;
            assert_eq!(joined(&l), 1, "no reconnects in 32.5 s");
            assert!(l.is_open());
            fake.set([0, 3, 5]);
            let haves = until("haves", HANG, || {
                let v = have(&get, &h);
                v[0] && v[3] && v[5]
            })
            .await;
            let mut fetched = fake.fetched();
            fetched.sort();
            assert_eq!(
                fetched,
                [0, 1, 3, 5],
                "each once, and nothing before it was told"
            );
            fake.set(0..t.g.pieces());
            let rest = until("rest", HANG, || count(&get, &h) == t.g.pieces() as usize).await;
            eprintln!(
                "relay_proof b: 3 pieces told by Have fetched {haves:?} after; the others, told by \
                 Bitfield, all in {rest:?}"
            );
            assert_eq!(joined(&l), 1, "all on the one connection");
            get.stop().await;
            let _ = std::fs::remove_dir_all(&d);
        }

        /// (g) The lender of a torrent librqbit counts as finished (nothing selected, no stream)
        /// is not connected while so, and is by a stream or a selection, after it was let go too.
        #[tokio::test(flavor = "multi_thread")]
        async fn relay_proof_g_a_lender_not_needed_joins_again_when_needed() {
            let d = dir("g");
            let t = torrent(&[("a.bin", 64 * 16384)]);
            let fake = Fake::new(t.data.clone(), t.g.clone(), true);
            let l = lender(&t, &fake);
            let get = getter(&d).await;
            let h = add(&get, &d, &t, vec![], true, Some(vec![])).await;
            h.set_local_peer(Some(l.clone())).unwrap();
            get.unpause(&h).await.unwrap();
            tokio::time::sleep(Duration::from_secs(15)).await;
            assert_eq!(joined(&l), 0, "not connected while not needed");
            let t0 = Clock::now();
            let mut stream = open_stream(h.clone(), 0).await.unwrap();
            let mut b = vec![0u8; 4 * 16384];
            timeout(HANG, stream.read_exact(&mut b))
                .await
                .expect("a stream gets its bytes")
                .unwrap();
            let by_stream = t0.elapsed();
            let after_stream = joined(&l);
            assert!(after_stream > 0, "connected for the stream");
            drop(stream);
            let let_go = until("let go", HANG, || !l.is_open()).await;
            tokio::time::sleep(Duration::from_secs(10)).await;
            assert_eq!(joined(&l), after_stream, "not connected while not needed");
            let t1 = Clock::now();
            get.update_only_files(&h, &HashSet::from([0]))
                .await
                .unwrap();
            until("joined for a selection", HANG, || {
                joined(&l) == after_stream + 1
            })
            .await;
            let by_select = t1.elapsed();
            until("whole", HANG, || count(&get, &h) == 64).await;
            eprintln!(
                "relay_proof g: a stream had 64 KiB in {by_stream:?}; let go {let_go:?} after it \
                 closed; joined again for a selection in {by_select:?}"
            );
            get.stop().await;
            let _ = std::fs::remove_dir_all(&d);
        }

        /// (j) librqbit itself refuses a lender for a private torrent, and takes one away at once.
        #[tokio::test(flavor = "multi_thread")]
        async fn relay_proof_j_a_private_torrent_takes_no_lender() {
            let d = dir("j");
            let get = getter(&d).await;
            for (private, name) in [(true, "p"), (false, "q")] {
                let d = d.join(name);
                std::fs::create_dir_all(&d).unwrap();
                let t = torrent_of(name, &[("a.bin", 400 * 16384)], private);
                let fake = Fake::new(t.data.clone(), t.g.clone(), true);
                fake.set_all(Mode::Slow(100));
                let l = lender(&t, &fake);
                let h = add(&get, &d, &t, vec![], false, None).await;
                assert_eq!(h.set_local_peer(Some(l.clone())).is_err(), private);
                if private {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                    assert_eq!(joined(&l), 0);
                    continue;
                }
                until("joined", Duration::from_secs(10), || l.is_open()).await;
                h.set_local_peer(None).unwrap();
                until("let go", Duration::from_secs(5), || !l.is_open()).await;
                assert!(count(&get, &h) < 400);
            }
            get.stop().await;
            let _ = std::fs::remove_dir_all(&d);
        }

        #[cfg(not(windows))]
        mod seeded {
            use super::*;
            use librqbit::limits::LimitsConfig;
            use librqbit::{ListenerMode, ListenerOptions, SessionOptions};
            use std::net::Ipv4Addr;
            use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};
            use tokio::net::{TcpListener, TcpStream};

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
                let get = getter(&gd).await;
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

            /// The way to `to`, open once `open` says so: a connection before then waits.
            async fn gate(
                to: SocketAddr,
                open: watch::Receiver<bool>,
            ) -> (SocketAddr, JoinSet<()>) {
                let on = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
                let at = on.local_addr().unwrap();
                let mut task = JoinSet::new();
                task.spawn(async move {
                    let mut ways = JoinSet::new();
                    while let Ok((mut from, _)) = on.accept().await {
                        let mut open = open.clone();
                        ways.spawn(async move {
                            open.wait_for(|o| *o).await.ok()?;
                            let mut on = TcpStream::connect(to).await.ok()?;
                            tokio::io::copy_bidirectional(&mut from, &mut on).await.ok()
                        });
                    }
                });
                (at, task)
            }

            /// (c) A lender that fails: the connection closes, a player that waits for the piece has it
            /// from a second (slow, real) seed, and set again the lender is back at once. Whichever
            /// came first: a lender beside a seed that already gives gets the last free piece, which
            /// the seed alone would reach only at the end.
            #[tokio::test(flavor = "multi_thread")]
            async fn relay_proof_c_a_failing_lender_leaves_the_piece_to_the_swarm() {
                use tokio::io::AsyncSeekExt;
                // the seed alone would take 200 s; librqbit's limiter needs a rate of at least one
                // 16 KiB chunk a second, or it never sends one
                const BPS: u32 = 128 * 1024;
                // librqbit asks a peer for at most 128 chunks at once: those come first (16 s), and what
                // nothing wakes is looked at every 5 s
                let bound = Duration::from_secs(128 * 16384 / u64::from(BPS) + 5);
                for seed_first in [false, true] {
                    let d = dir(if seed_first { "c-seed" } else { "c-lender" });
                    let (sd, gd) = (d.join("seed"), d.join("get"));
                    std::fs::create_dir_all(&sd).unwrap();
                    std::fs::create_dir_all(&gd).unwrap();
                    let t = torrent(&[("a.bin", 1600 * 16384)]);
                    let (seed, seed_at) = seeder(&sd, &t, Some(BPS)).await;
                    let (open, opened) = watch::channel(seed_first);
                    let (at, _way) = gate(seed_at, opened).await;
                    let fake = Fake::new(t.data.clone(), t.g.clone(), true);
                    fake.failing.store(true, Ordering::SeqCst);
                    let l = lender(&t, &fake);
                    let get = getter(&gd).await;
                    let h = add(&get, &gd, &t, vec![at], false, None).await;
                    if seed_first {
                        until("the seed gives", Duration::from_secs(30), || {
                            count(&get, &h) >= 1
                        })
                        .await;
                        assert!(crate::peers::any(&get));
                    }
                    h.set_local_peer(Some(l.clone())).unwrap();
                    until("the failure", Duration::from_secs(30), || {
                        n(&stats(&l).failed) >= 1
                    })
                    .await;
                    let failed = fake.fetched()[0] as usize;
                    open.send_replace(true);
                    let t0 = Clock::now();
                    let mut player = open_stream(h.clone(), 0).await.unwrap();
                    let at = failed * 16384;
                    player
                        .seek(std::io::SeekFrom::Start(at as u64))
                        .await
                        .unwrap();
                    let mut b = vec![0u8; 16384];
                    let got = timeout(bound, player.read_exact(&mut b)).await;
                    let waited = t0.elapsed();
                    assert!(
                        matches!(got, Ok(Ok(_))),
                        "piece {failed} not read in {bound:?}: {} others are here, the lender was \
                         asked for {:?} and failed {} times",
                        count(&get, &h),
                        fake.fetched(),
                        n(&stats(&l).failed)
                    );
                    assert!(b == t.data[at..at + 16384]);
                    drop(player);
                    assert_eq!(n(&stats(&l).pieces), 0, "none of it from the lender");
                    fake.failing.store(false, Ordering::SeqCst);
                    until("closed", Duration::from_secs(5), || !l.is_open()).await;
                    h.set_local_peer(Some(l.clone())).unwrap();
                    let back = until("back", Duration::from_secs(5), || l.is_open()).await;
                    let whole = until("whole", Duration::from_secs(120), || {
                        count(&get, &h) == t.g.pieces() as usize
                    })
                    .await;
                    let (_, used) = crate::peers::lender_bytes(&h).unwrap();
                    eprintln!(
                        "relay_proof c: seed first {seed_first}: a player had the failed piece {failed} \
                         from the seed in {waited:?}; set again the lender was back in {back:?}, whole \
                         {whole:?} later, {used} of {} bytes from it",
                        t.data.len()
                    );
                    assert!(used > 0 && used < t.data.len() as u64, "both gave: {used}");
                    get.stop().await;
                    seed.stop().await;
                    let _ = std::fs::remove_dir_all(&d);
                }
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

            /// (f) A stream whose one peer was asked for its head and never brings it: a lender set
            /// then, on the running torrent, brings the head, and soon.
            #[tokio::test(flavor = "multi_thread")]
            async fn relay_proof_f_a_lender_set_mid_play_brings_what_a_peer_holds_up() {
                const HEAD: u32 = 16;
                let d = dir("f");
                let (sd, gd) = (d.join("seed"), d.join("get"));
                std::fs::create_dir_all(&sd).unwrap();
                std::fs::create_dir_all(&gd).unwrap();
                let t = torrent(&[("a.bin", 256 * 16384)]);
                let (seed, seed_at) = seeder(&sd, &t, None).await;
                let slow = far(seed_at).await;
                let fake = Fake::new(t.data.clone(), t.g.clone(), true);
                let l = lender(&t, &fake);
                let get = getter(&gd).await;
                // as the bridge pre-rolls: added paused with nothing selected, started, then the stream
                let h = add(&get, &gd, &t, vec![slow.at], true, Some(vec![])).await;
                get.unpause(&h).await.unwrap();
                let mut stream = open_stream(h.clone(), 0).await.unwrap();
                let mut sent = slow.sent_head.clone();
                timeout(Duration::from_secs(30), sent.wait_for(Option::is_some))
                    .await
                    .expect("the seed is asked for piece 0 and sends it")
                    .unwrap();
                let t0 = Clock::now();
                h.set_local_peer(Some(l.clone())).unwrap();
                let mut head = vec![0u8; HEAD as usize * 16384];
                timeout(Duration::from_secs(30), stream.read_exact(&mut head))
                    .await
                    .expect("the lender joined")
                    .unwrap();
                let head_at = t0.elapsed();
                assert_eq!(head, t.data[..HEAD as usize * 16384]);
                let fetched = fake.fetched();
                eprintln!("relay_proof f: the first 256 KiB {head_at:?} after the lender was set");
                assert!(head_at < Duration::from_secs(5), "{head_at:?}");
                assert!(
                    (0..HEAD).all(|i| fetched.contains(&i)),
                    "the head from the lender: {fetched:?}"
                );
                drop(stream);
                get.stop().await;
                seed.stop().await;
                let _ = std::fs::remove_dir_all(&d);
            }
        }
    }
}
