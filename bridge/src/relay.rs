//! Mote-to-Mote streaming ("relay"): the pure decisions and the wire, shared by the bridge that
//! lends pieces (`relay_host.rs`) and the one that plays them (`relay_pull.rs`, as one more
//! peer of its own librqbit: `relay_peer.rs`).

use crate::nearby::{hex, mac, mac_ok, pid_ok, unhex};
use aws_lc_rs::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};
use librqbit::dht::Id20;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

/// The largest piece ever lent or relayed: a bigger one is fetched from the swarm only.
pub const MAX_PIECE: u64 = 64 << 20;
/// The largest piece a bridge from before 0.11.3 lends, whose list does not say (`list_piece`). A larger
/// one (`large`) has a time limit, a place in memory and a turn of its own; nothing changes for the others.
pub const SMALL_PIECE: u64 = 16 << 20;
/// What the large pieces may take in memory at once, over every torrent and pair: on the lending side and
/// again on the asking side (`Room`).
pub const LARGE_ROOM: u64 = if cfg!(target_os = "android") { 64 } else { 128 } << 20;
const _: () = assert!(LARGE_ROOM >= MAX_PIECE);

/// A piece over `SMALL_PIECE`.
pub fn large(len: u64) -> bool {
    len > SMALL_PIECE
}

/// What a list that lends says of the largest piece its bridge lends (`relayPiece`), never more than this
/// bridge takes: `SMALL_PIECE` when it says nothing, or nothing that makes sense.
pub fn list_piece(said: Option<&serde_json::Value>) -> u64 {
    said.and_then(serde_json::Value::as_u64)
        .map_or(SMALL_PIECE, |n| n.clamp(SMALL_PIECE, MAX_PIECE))
}

/// The bytes of large pieces in memory. One takes its length, and at least half of all: so never more
/// than two are under way, and two of the four places for pieces stay for the small ones.
#[derive(Clone)]
pub struct Room {
    free: Arc<Semaphore>,
    /// KiB
    all: u32,
}

/// Room taken, given back when dropped; `None` in it: a small piece takes none.
pub type Hold = Option<OwnedSemaphorePermit>;

impl Default for Room {
    fn default() -> Room {
        Room::new(LARGE_ROOM)
    }
}

impl Room {
    pub fn new(bytes: u64) -> Room {
        let all = (bytes >> 10) as u32;
        Room {
            free: Arc::new(Semaphore::new(all as usize)),
            all,
        }
    }

    fn charge(&self, len: u64) -> Option<u32> {
        large(len).then(|| (len.div_ceil(1024) as u32).max(self.all / 2))
    }

    /// `None`: a large piece, and no room for it now.
    pub fn try_take(&self, len: u64) -> Option<Hold> {
        match self.charge(len) {
            None => Some(None),
            Some(n) => self.free.clone().try_acquire_many_owned(n).ok().map(Some),
        }
    }

    /// Waits for it.
    pub async fn take(&self, len: u64) -> Hold {
        let n = self.charge(len)?;
        self.free.clone().acquire_many_owned(n).await.ok()
    }
}

/// A torrent's pieces as its own info dict gives them: the only thing a relayed piece is checked
/// against.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Geometry {
    piece_len: u64,
    pub total: u64,
    hashes: Vec<u8>,
}

impl Geometry {
    /// `hashes`: the info dict's `pieces`, 20 bytes per piece, exactly as many as the length needs.
    pub fn new(piece_len: u64, total: u64, hashes: &[u8]) -> Option<Geometry> {
        if piece_len == 0 || total == 0 || !hashes.len().is_multiple_of(20) {
            return None;
        }
        let count = total.div_ceil(piece_len);
        if count > u64::from(u32::MAX) || hashes.len() as u64 != count * 20 {
            return None;
        }
        Some(Geometry {
            piece_len,
            total,
            hashes: hashes.to_vec(),
        })
    }

    pub fn pieces(&self) -> u32 {
        (self.hashes.len() / 20) as u32
    }

    pub fn piece_len(&self) -> u64 {
        self.piece_len
    }

    /// Bytes in piece `i`: the last one may be short.
    pub fn len_of(&self, i: u32) -> Option<u64> {
        let start = u64::from(i).checked_mul(self.piece_len)?;
        (i < self.pieces()).then(|| (self.total - start).min(self.piece_len))
    }

    /// Bytes in a BitTorrent bitfield of this torrent.
    pub fn bitfield_bytes(&self) -> usize {
        (self.pieces() as usize).div_ceil(8)
    }

    /// Pieces small enough to lend.
    pub fn lendable(&self) -> bool {
        self.piece_len <= MAX_PIECE
    }
}

/// A whole piece, exactly as long as the torrent says (the last one short) and with the SHA-1 the
/// torrent's own info dict names: the only bytes a lender ever hands librqbit.
pub fn piece_ok(bytes: &[u8], index: u32, g: &Geometry) -> bool {
    let Some(len) = g.len_of(index) else {
        return false;
    };
    let i = index as usize * 20;
    bytes.len() as u64 == len
        && digest(&SHA1_FOR_LEGACY_USE_ONLY, bytes).as_ref() == &g.hashes[i..i + 20]
}

/// The least time one piece is given on its way.
pub const PIECE_TIMEOUT: Duration = Duration::from_secs(8);
/// The slowest path a whole piece is waited for: 2 Mbit/s (a Tailscale relay is slower than
/// 2 MB/s, where 8 s would fail every 16 MiB piece).
pub const SLOWEST_BPS: u64 = 256 * 1024;

/// What a large piece is given, whatever its size: with the read before it (`relay_host::READ_TIMEOUT`)
/// all that the lender's cut of every connection leaves (`relay_host::CONN_DEADLINE`).
pub const LARGE_TIMEOUT: Duration = Duration::from_secs(80);

/// How long one piece is given to be sent, and at most to come: `PIECE_TIMEOUT`, or the piece at
/// `SLOWEST_BPS`, whichever is longer; a large one `LARGE_TIMEOUT`, so it needs a faster path.
pub fn piece_timeout(len: u64) -> Duration {
    if large(len) {
        return LARGE_TIMEOUT;
    }
    let at_slowest = Duration::from_millis(len * 1000 / SLOWEST_BPS);
    at_slowest.max(PIECE_TIMEOUT)
}

/// Bit `i` of a BitTorrent bitfield (high bit first).
pub fn bit(bits: &[u8], i: u32) -> bool {
    bits.get(i as usize / 8)
        .is_some_and(|b| b & (0x80 >> (i % 8)) != 0)
}

/// A bitfield of `g`'s length, or `None` for any other length or a set spare bit after the last
/// piece.
pub fn bitfield_ok(bits: &[u8], g: &Geometry) -> bool {
    if bits.len() != g.bitfield_bytes() {
        return false;
    }
    let spare = g.bitfield_bytes() * 8 - g.pieces() as usize;
    spare == 0 || bits.last().is_some_and(|b| b & ((1u8 << spare) - 1) == 0)
}

/// What a lending bridge said it holds.
#[derive(Debug, PartialEq, Eq)]
pub struct Have {
    pub bits: Vec<u8>,
    pub epoch: [u8; 8],
}

/// The largest `have` answer worth reading for `g`: its keys and numbers plus the bitfield in
/// base64.
pub fn have_cap(g: &Geometry) -> usize {
    256 + 4 * g.bitfield_bytes().div_ceil(3)
}

/// A `have` answer, opened: exactly `{"v":1,"pieces","pieceLen","have","epoch"}`, the piece count
/// and length this bridge's own info dict gives, a bitfield of that length.
pub fn have_ok(answer: &[u8], own: &Geometry) -> Option<Have> {
    if answer.len() > have_cap(own) {
        return None;
    }
    let v: serde_json::Value = serde_json::from_slice(answer).ok()?;
    let o = v.as_object()?;
    if o.len() != 5
        || o.get("v")?.as_u64()? != 1
        || o.get("pieces")?.as_u64()? != u64::from(own.pieces())
        || o.get("pieceLen")?.as_u64()? != own.piece_len
    {
        return None;
    }
    let bits = b64_decode(o.get("have")?.as_str()?)?;
    let epoch = unhex::<8>(o.get("epoch")?.as_str()?)?;
    bitfield_ok(&bits, own).then_some(Have { bits, epoch })
}

/// Whether this bridge asks another for a torrent's pieces at all: never a private torrent, only
/// of a bridge whose list said it lends (`level` >= 1) and named the hash, and only while the
/// owner's `fromMotes` is on.
pub fn wanted(private: bool, level: u32, listed: bool, setting: bool) -> bool {
    !private && level >= 1 && listed && setting
}

/// B's anti-replay window, per pair: counters within the last 64 of the highest seen, each once,
/// under B's epoch for this run.
#[derive(Debug)]
pub struct Window64 {
    epoch: [u8; 8],
    top: Option<u64>,
    seen: u64,
}

impl Window64 {
    pub fn new(epoch: [u8; 8]) -> Window64 {
        Window64 {
            epoch,
            top: None,
            seen: 0,
        }
    }

    /// The lowest counter that is a new highest: what a refused asker should use next.
    pub fn next(&self) -> u64 {
        self.top.map_or(0, |t| t.saturating_add(1))
    }

    /// True once per counter: a new highest, or an unseen one within the window.
    pub fn admit(&mut self, epoch: &[u8; 8], c: u64) -> bool {
        // the last counter is never taken: past it the window could not move on
        if epoch != &self.epoch || c == u64::MAX {
            return false;
        }
        let Some(top) = self.top else {
            (self.top, self.seen) = (Some(c), 1);
            return true;
        };
        if c > top {
            let shift = c - top;
            self.seen = if shift >= 64 { 0 } else { self.seen << shift } | 1;
            self.top = Some(c);
            return true;
        }
        let back = top - c;
        if back >= 64 || self.seen & (1 << back) != 0 {
            return false;
        }
        self.seen |= 1 << back;
        true
    }
}

/// What a request asks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ask {
    Have,
    Piece(u32),
}

/// A pair's id as `nearby` makes one: `p` + 7 lowercase hex (`nearby::pid_ok`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Pid([u8; 8]);

impl Pid {
    pub fn parse(s: &str) -> Option<Pid> {
        pid_ok(s).then(|| Pid(s.as_bytes().try_into().unwrap()))
    }

    pub fn as_str(&self) -> &str {
        // only ever made from a string `pid_ok` passed: ASCII
        std::str::from_utf8(&self.0).unwrap_or_default()
    }
}

/// One request to a lending bridge, as both sides spell it for the MAC (and, later, the answer's
/// sealing). Typed: every field has one fixed spelling with no newline in it, so no two requests
/// share a message.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Request {
    pub ask: Ask,
    pub pid: Pid,
    pub epoch: [u8; 8],
    pub c: u64,
    pub n: [u8; 12],
    /// The torrent as the path names it: the pair's `tid`, never the info-hash (MAC'd as sent;
    /// being a keyed hash of the info-hash under the pair's secret, it binds that too).
    pub tid: [u8; 20],
}

/// A decimal number as written by `to_string`: digits only, no sign, no leading zero.
pub(crate) fn number<T: std::str::FromStr>(s: &str) -> Option<T> {
    let canonical =
        !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()) && (s == "0" || !s.starts_with('0'));
    canonical.then(|| s.parse().ok()).flatten()
}

impl Request {
    /// From the strings of a request's path and query (`index` only for a piece; `tid` the path's
    /// torrent id).
    pub fn parse(
        kind: &str,
        pid: &str,
        epoch: &str,
        c: &str,
        n: &str,
        tid: &str,
        index: Option<&str>,
    ) -> Option<Request> {
        let ask = match (kind, index) {
            ("have", None) => Ask::Have,
            ("piece", Some(i)) => Ask::Piece(number(i)?),
            _ => return None,
        };
        Some(Request {
            ask,
            pid: Pid::parse(pid)?,
            epoch: unhex::<8>(epoch)?,
            c: number(c)?,
            n: unhex::<12>(n)?,
            tid: unhex::<20>(tid)?,
        })
    }

    /// `have|piece\n{pid}\n{epoch}\n{c}\n{n}\n{tid}\n{index}` (no index for `have`).
    pub fn msg(&self) -> Vec<u8> {
        let (kind, index) = match self.ask {
            Ask::Have => ("have", String::new()),
            Ask::Piece(i) => ("piece", i.to_string()),
        };
        format!(
            "{kind}\n{}\n{}\n{}\n{}\n{}\n{index}",
            self.pid.as_str(),
            hex(&self.epoch),
            self.c,
            hex(&self.n),
            hex(&self.tid),
        )
        .into_bytes()
    }

    /// An answer's AAD: its status and the request, so a refusal cannot be passed off as a
    /// piece, nor an answer as another request's.
    pub fn aad(&self, status: u16) -> Vec<u8> {
        let mut a = format!("{status}\n").into_bytes();
        a.extend(self.msg());
        a
    }

    /// Under a key of its own, never the list route's.
    pub fn tag(&self, secret: &[u8; 32]) -> [u8; 32] {
        mac(&mac(secret, b"relay"), &self.msg())
    }

    pub fn tag_ok(&self, secret: &[u8; 32], tag: &[u8]) -> bool {
        mac_ok(&mac(secret, b"relay"), &self.msg(), tag)
    }
}

/// How a pair names a torrent in a lending path (`tid`): 20 bytes of `HMAC(HMAC(S, "tid"), hash)`,
/// so someone who sees the request (plain HTTP on the home network) does not learn which torrent it
/// is.
pub fn tid(secret: &[u8; 32], hash: &Id20) -> [u8; 20] {
    tid_with(&tid_key(secret), hash)
}

/// `HMAC(S, "tid")`: made once for a whole index (`tid_with`).
pub fn tid_key(secret: &[u8; 32]) -> [u8; 32] {
    mac(secret, b"tid")
}

pub fn tid_with(key: &[u8; 32], hash: &Id20) -> [u8; 20] {
    let t = mac(key, &hash.0);
    let mut out = [0u8; 20];
    out.copy_from_slice(&t[..20]);
    out
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard base64 with padding.
pub fn b64_encode(b: &[u8]) -> String {
    let mut out = String::with_capacity(b.len().div_ceil(3) * 4);
    for c in b.chunks(3) {
        let n = (u32::from(c[0]) << 16)
            | (u32::from(*c.get(1).unwrap_or(&0)) << 8)
            | u32::from(*c.get(2).unwrap_or(&0));
        for k in 0..4 {
            if k <= c.len() {
                out.push(B64[(n >> (18 - 6 * k)) as usize & 63] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// Strict: canonical padding and zero spare bits only, so one bitfield has one spelling.
pub fn b64_decode(s: &str) -> Option<Vec<u8>> {
    let s = s.as_bytes();
    if !s.len().is_multiple_of(4) {
        return None;
    }
    let val = |c: u8| B64.iter().position(|&x| x == c).map(|p| p as u32);
    let mut out = Vec::with_capacity(s.len() / 4 * 3);
    for (q, quad) in s.chunks(4).enumerate() {
        let last = q == s.len() / 4 - 1;
        let pad = quad.iter().rev().take_while(|&&c| c == b'=').count();
        if pad > 2 || (pad > 0 && !last) {
            return None;
        }
        let mut n = 0u32;
        for &c in &quad[..4 - pad] {
            n = (n << 6) | val(c)?;
        }
        n <<= 6 * pad as u32;
        let bytes = [(n >> 16) as u8, (n >> 8) as u8, n as u8];
        if bytes[3 - pad..].iter().any(|&b| b != 0) {
            return None;
        }
        out.extend_from_slice(&bytes[..3 - pad]);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Three pieces of 8 bytes, the last 4 long.
    fn geo() -> (Geometry, Vec<u8>) {
        let data: Vec<u8> = (0u8..20).collect();
        let mut hashes = Vec::new();
        for p in data.chunks(8) {
            hashes.extend(digest(&SHA1_FOR_LEGACY_USE_ONLY, p).as_ref());
        }
        (Geometry::new(8, 20, &hashes).unwrap(), data)
    }

    #[test]
    fn geometry_needs_one_hash_per_piece() {
        let (g, _) = geo();
        assert_eq!(g.pieces(), 3);
        assert_eq!(
            (g.len_of(0), g.len_of(2), g.len_of(3)),
            (Some(8), Some(4), None)
        );
        assert_eq!(g.bitfield_bytes(), 1);
        assert!(g.lendable());
        for (len, total, n) in [
            (0, 20, 60),
            (8, 0, 0),
            (8, 20, 40),
            (8, 20, 80),
            (8, 20, 59),
        ] {
            assert_eq!(
                Geometry::new(len, total, &vec![0; n]),
                None,
                "{len} {total} {n}"
            );
        }
        assert!(Geometry::new(8, 16, &[0; 40]).is_some(), "no short piece");
        let big = Geometry::new(MAX_PIECE * 2, MAX_PIECE * 2, &[0; 20]).unwrap();
        assert!(!big.lendable());
        assert!(Geometry::new(MAX_PIECE, MAX_PIECE, &[0; 20])
            .unwrap()
            .lendable());
    }

    #[test]
    fn a_piece_passes_only_whole_and_with_its_own_hash() {
        let (g, d) = geo();
        assert!(piece_ok(&d[0..8], 0, &g));
        assert!(piece_ok(&d[8..16], 1, &g));
        assert!(piece_ok(&d[16..20], 2, &g), "the short last piece");
        assert!(!piece_ok(&d[0..7], 0, &g), "short");
        assert!(!piece_ok(&d[0..9], 0, &g), "long");
        assert!(!piece_ok(&d[16..20], 2 + 1, &g), "no such piece");
        assert!(!piece_ok(&d[8..16], 0, &g), "another piece's bytes");
        assert!(
            !piece_ok(&d[12..20], 2, &g),
            "the last piece padded to full length"
        );
        let mut bad = d[0..8].to_vec();
        bad[3] ^= 1;
        assert!(!piece_ok(&bad, 0, &g), "wrong hash");
    }

    /// The length is checked on its own: a hash slot holding the SHA-1 of a shorter or a longer
    /// string does not let that string pass for the piece.
    #[test]
    fn a_piece_of_another_length_fails_even_when_its_hash_matches() {
        let d: Vec<u8> = (0u8..12).collect();
        for (bytes, why) in [(&d[..5], "shorter"), (&d[..12], "longer")] {
            let mut hashes = digest(&SHA1_FOR_LEGACY_USE_ONLY, bytes).as_ref().to_vec();
            hashes.extend([0u8; 20]);
            let g = Geometry::new(8, 16, &hashes).unwrap();
            assert_eq!(g.len_of(0), Some(8));
            assert!(!piece_ok(bytes, 0, &g), "{why}");
        }
    }

    #[test]
    fn bitfields_have_the_torrents_length_and_no_spare_bits() {
        let (g, _) = geo();
        assert!(bitfield_ok(&[0b1110_0000], &g));
        assert!(bitfield_ok(&[0], &g));
        assert!(!bitfield_ok(&[0b1111_0000], &g), "a spare bit");
        assert!(!bitfield_ok(&[0, 0], &g));
        assert!(!bitfield_ok(&[], &g));
        assert!(bit(&[0b0100_0000], 1) && !bit(&[0b0100_0000], 0) && !bit(&[0xff], 8));
        let eight = Geometry::new(1, 8, &[0; 160]).unwrap();
        assert!(bitfield_ok(&[0xff], &eight), "no spare bits at all");
    }

    fn answer(pieces: u64, len: u64, have: &str, epoch: &str) -> Vec<u8> {
        serde_json::json!({"v":1,"pieces":pieces,"pieceLen":len,"have":have,"epoch":epoch})
            .to_string()
            .into_bytes()
    }

    #[test]
    fn a_have_answer_must_match_this_bridges_own_info() {
        let (g, _) = geo();
        let e = "0011223344556677";
        let got = have_ok(&answer(3, 8, &b64_encode(&[0b1010_0000]), e), &g).unwrap();
        assert_eq!(got.bits, vec![0b1010_0000]);
        assert_eq!(hex(&got.epoch), e);
        for (bad, why) in [
            (answer(4, 8, "oA==", e), "piece count"),
            (answer(3, 16, "oA==", e), "piece length"),
            (answer(3, 8, &b64_encode(&[0, 0]), e), "bitfield length"),
            (answer(3, 8, &b64_encode(&[0xf0]), e), "spare bit"),
            (answer(3, 8, "oA=", e), "bad base64"),
            (answer(3, 8, "oA==", "00112233"), "short epoch"),
            (answer(3, 8, "oA==", "001122334455667G"), "bad epoch"),
            (
                br#"{"v":2,"pieces":3,"pieceLen":8,"have":"oA==","epoch":"0011223344556677"}"#
                    .to_vec(),
                "version",
            ),
            (
                br#"{"v":1,"pieces":3,"pieceLen":8,"have":"oA==","epoch":"0011223344556677","x":1}"#
                    .to_vec(),
                "an extra key",
            ),
            (b"[1]".to_vec(), "not an object"),
        ] {
            assert_eq!(have_ok(&bad, &g), None, "{why}");
        }
        let mut long = answer(3, 8, "oA==", e);
        long.truncate(long.len() - 1);
        long.extend(vec![b' '; have_cap(&g)]);
        long.push(b'}');
        assert_eq!(have_ok(&long, &g), None, "oversized");
    }

    #[test]
    fn wanted_needs_every_condition() {
        assert!(wanted(false, 1, true, true));
        assert!(wanted(false, 2, true, true), "a later level still lends");
        assert!(!wanted(true, 1, true, true), "private");
        assert!(!wanted(false, 0, true, true), "the host does not lend");
        assert!(
            !wanted(false, 1, false, true),
            "its list did not name the hash"
        );
        assert!(!wanted(false, 1, true, false), "fromMotes off");
    }

    #[test]
    fn the_window_admits_each_counter_once() {
        let e = [7u8; 8];
        let mut w = Window64::new(e);
        assert!(w.admit(&e, 10), "first");
        assert!(!w.admit(&e, 10), "repeat");
        assert!(w.admit(&e, 12), "new highest");
        assert!(w.admit(&e, 11), "unseen within the window");
        assert!(!w.admit(&e, 11), "repeat within the window");
        assert!(w.admit(&e, 75), "a jump");
        assert!(
            !w.admit(&e, 12),
            "63 back: inside, and seen before the jump"
        );
        assert!(w.admit(&e, 13), "62 back: inside, unseen");
        assert!(!w.admit(&e, 11), "64 back: outside");
        assert!(!w.admit(&[8u8; 8], 76), "another epoch");
        assert!(w.admit(&e, 76));
        assert!(w.admit(&e, 1000), "far ahead clears the window");
        assert!(!w.admit(&e, 76), "now too old");
        assert!(w.admit(&e, 999));
        assert!(w.admit(&e, u64::MAX - 1));
        assert!(!w.admit(&e, u64::MAX - 1));
        // from 100, a jump of exactly 63, 64 and 65: what stays inside the 64 counters below the top
        for (jump, c100, c101, c102) in [
            (63u64, false, true, true), // 100 inside and seen, 101 and 102 inside unseen
            (64, false, true, true),    // 100 now out, 101 the oldest inside
            (65, false, false, true),   // 101 out too
        ] {
            let mut w = Window64::new(e);
            assert!(w.admit(&e, 100) && w.admit(&e, 100 + jump), "{jump}");
            assert_eq!(
                (w.admit(&e, 100), w.admit(&e, 101), w.admit(&e, 102)),
                (c100, c101, c102),
                "{jump}"
            );
            assert!(!w.admit(&e, 100 + jump), "{jump}: the top, again");
        }
        let mut z = Window64::new(e);
        assert!(z.admit(&e, 0) && !z.admit(&e, 0) && z.admit(&e, 1));
        // the last counter would leave the window nowhere to go: refused, and the one before is not
        let mut m = Window64::new(e);
        assert!(!m.admit(&e, u64::MAX));
        assert_eq!(m.next(), 0, "a refused counter moves nothing");
        assert!(m.admit(&e, u64::MAX - 1) && !m.admit(&e, u64::MAX));
    }

    #[test]
    fn a_torrent_id_is_the_pairs_own_and_not_its_hash() {
        let h = Id20::new([7; 20]);
        let t = tid(&[1; 32], &h);
        assert_ne!(t, h.0, "not the info-hash");
        assert_eq!(t, tid(&[1; 32], &h), "the same for one pair");
        assert_ne!(t, tid(&[2; 32], &h), "another pair's differs");
        assert_ne!(
            t,
            tid(&[1; 32], &Id20::new([8; 20])),
            "another torrent's differs"
        );
        assert_eq!(t[..], mac(&mac(&[1; 32], b"tid"), &h.0)[..20]);
        assert_ne!(
            t[..],
            mac(&mac(&[1; 32], b"relay"), &h.0)[..20],
            "its own key"
        );
    }

    #[test]
    fn an_answer_is_bound_to_its_status_and_request() {
        let r = req();
        assert_eq!(r.aad(200), [b"200\n".as_slice(), &r.msg()].concat());
        assert_ne!(r.aad(200), r.aad(409));
    }

    const HASH: &str = "08ada5a7a6183aae1e09d831df6748d566095a10";

    fn req() -> Request {
        Request::parse(
            "piece",
            "p1234abc",
            "0011223344556677",
            "5",
            "aaaaaaaaaaaaaaaaaaaaaaaa",
            HASH,
            Some("4"),
        )
        .unwrap()
    }

    #[test]
    fn a_request_mac_covers_every_field_and_only_this_route() {
        let s = [9u8; 32];
        let r = req();
        assert_eq!(
            r.msg(),
            format!("piece\np1234abc\n0011223344556677\n5\naaaaaaaaaaaaaaaaaaaaaaaa\n{HASH}\n4")
                .into_bytes()
        );
        let have = Request {
            ask: Ask::Have,
            ..r
        };
        assert!(have.msg().ends_with(b"a10\n"), "no index");
        assert!(have.msg().starts_with(b"have\n"));
        let t = r.tag(&s);
        assert!(r.tag_ok(&s, &t));
        assert!(!r.tag_ok(&[8u8; 32], &t), "another pair's secret");
        assert!(!r.tag_ok(&s, &t[..31]), "short");
        let mut epoch = r.epoch;
        epoch[7] ^= 1;
        let mut n = r.n;
        n[0] ^= 1;
        let mut other_tid = r.tid;
        other_tid[0] ^= 0x10;
        for (o, why) in [
            (
                Request {
                    ask: Ask::Piece(5),
                    ..r
                },
                "another index",
            ),
            (have, "have, not piece"),
            (
                Request {
                    pid: Pid::parse("p1234abd").unwrap(),
                    ..r
                },
                "another pair",
            ),
            (Request { epoch, ..r }, "another epoch"),
            (Request { c: 6, ..r }, "another counter"),
            (Request { n, ..r }, "another nonce"),
            (
                Request {
                    tid: other_tid,
                    ..r
                },
                "another torrent id",
            ),
        ] {
            assert!(!o.tag_ok(&s, &t), "{why}");
        }
        // a MAC made for the list route (its own key, its own message) is not one for this route
        let list = mac(
            &mac(&s, b"req"),
            b"list\np1234abc\naaaaaaaaaaaaaaaaaaaaaaaa\n",
        );
        assert!(!r.tag_ok(&s, &list));
        assert!(
            !r.tag_ok(&s, &mac(&mac(&s, b"req"), &r.msg())),
            "the list key"
        );
    }

    /// The old string fields let `n = "a\nb", hash = "c"` and `n = "a", hash = "b\nc"` spell one
    /// message. Now a field is parsed into its type or refused, and every message is seven
    /// fields that read back as the request that wrote them.
    #[test]
    fn a_request_has_one_spelling_and_none_is_shared() {
        let r = req();
        let ok = Request::parse;
        let (p, e, n) = ("p1234abc", "0011223344556677", "aaaaaaaaaaaaaaaaaaaaaaaa");
        for (bad, why) in [
            (
                ok(
                    "piece",
                    p,
                    e,
                    "5",
                    "aaaaaaaaaaaa\naaaaaaaaaaa",
                    HASH,
                    Some("4"),
                ),
                "newline in the nonce",
            ),
            (
                ok(
                    "piece",
                    p,
                    e,
                    "5",
                    n,
                    &format!("{}\n", &HASH[..39]),
                    Some("4"),
                ),
                "newline in the hash",
            ),
            (
                ok("piece", "p1234ab\n", e, "5", n, HASH, Some("4")),
                "newline in the pair id",
            ),
            (
                ok("piece", "q1234abc", e, "5", n, HASH, Some("4")),
                "pair id",
            ),
            (
                ok("piece", "p1234ABC", e, "5", n, HASH, Some("4")),
                "upper case",
            ),
            (
                ok("piece", p, &e[..14], "5", n, HASH, Some("4")),
                "short epoch",
            ),
            (
                ok("piece", p, e, "5", &n[..22], HASH, Some("4")),
                "short nonce",
            ),
            (
                ok("piece", p, e, "5", n, &HASH[..38], Some("4")),
                "short hash",
            ),
            (ok("piece", p, e, "05", n, HASH, Some("4")), "leading zero"),
            (ok("piece", p, e, "+5", n, HASH, Some("4")), "sign"),
            (ok("piece", p, e, "", n, HASH, Some("4")), "empty counter"),
            (
                ok("piece", p, e, "18446744073709551616", n, HASH, Some("4")),
                "counter overflow",
            ),
            (
                ok("piece", p, e, "5", n, HASH, Some("4294967296")),
                "index overflow",
            ),
            (ok("piece", p, e, "5", n, HASH, None), "piece without index"),
            (ok("have", p, e, "5", n, HASH, Some("4")), "have with index"),
            (ok("list", p, e, "5", n, HASH, None), "another route"),
        ] {
            assert_eq!(bad, None, "{why}");
        }
        assert!(ok("have", p, e, "0", n, HASH, None).is_some());
        assert!(ok("piece", p, e, "18446744073709551615", n, HASH, Some("0")).is_some());
        for q in [
            r,
            Request {
                ask: Ask::Have,
                ..r
            },
            Request { c: u64::MAX, ..r },
        ] {
            let m = String::from_utf8(q.msg()).unwrap();
            let f: Vec<&str> = m.split('\n').collect();
            assert_eq!(f.len(), 7, "{m}");
            let index = (!f[6].is_empty()).then_some(f[6]);
            assert_eq!(
                ok(f[0], f[1], f[2], f[3], f[4], f[5], index),
                Some(q),
                "{m}"
            );
        }
    }

    #[test]
    fn base64_round_trips_and_has_one_spelling() {
        for b in [
            &b""[..],
            b"f",
            b"fo",
            b"foo",
            b"foob",
            b"fooba",
            b"foobar",
            &[0xff, 0, 0xfe],
        ] {
            assert_eq!(b64_decode(&b64_encode(b)).unwrap(), b, "{b:?}");
        }
        assert_eq!(b64_encode(b"foobar"), "Zm9vYmFy");
        assert_eq!(b64_encode(b"fo"), "Zm8=");
        assert_eq!(b64_encode(&[0xfb, 0xff]), "+/8=");
        for bad in [
            "Zm8", "Zm9=", "Z===", "A===", "====", "Zm=8", "Zg==Zg==", "Zm8*", "Zh==",
        ] {
            assert_eq!(b64_decode(bad), None, "{bad}");
        }
    }

    /// Rule 9, `list_piece`: 16 MiB from a list that says nothing, or anything odd; never over our own.
    #[test]
    fn a_list_that_names_no_largest_piece_lends_16_mib() {
        for (said, want) in [
            (None, SMALL_PIECE),
            (Some(serde_json::json!(64 << 20)), 64 << 20),
            (Some(serde_json::json!(32 << 20)), 32 << 20),
            (Some(serde_json::json!(u64::MAX)), MAX_PIECE),
            (Some(serde_json::json!(1)), SMALL_PIECE),
            (Some(serde_json::json!(-1)), SMALL_PIECE),
            (Some(serde_json::json!("67108864")), SMALL_PIECE),
            (Some(serde_json::json!(null)), SMALL_PIECE),
            (Some(serde_json::json!(3.5e7)), SMALL_PIECE),
        ] {
            assert_eq!(list_piece(said.as_ref()), want, "{said:?}");
        }
    }

    /// The bound in bytes: never more than the room, never more than two large pieces; a small one
    /// takes nothing, whatever is taken.
    #[tokio::test]
    async fn large_pieces_share_a_room_and_small_ones_take_none() {
        let mib = |n: u64| n << 20;
        for (room, len, fit) in [
            (128, 64, 2),
            (128, 17, 2),
            (64, 64, 1),
            (64, 32, 2),
            (64, 33, 1),
        ] {
            let r = Room::new(mib(room));
            let held: Vec<Hold> = std::iter::from_fn(|| r.try_take(mib(len))).collect();
            assert_eq!(held.len(), fit, "{len} in {room}");
            assert!(held.len() as u64 * len <= room);
            assert!(held.iter().all(Option::is_some));
            assert!(matches!(r.try_take(SMALL_PIECE), Some(None)), "small");
            assert!(r.take(SMALL_PIECE).await.is_none());
            let (r2, n) = (r.clone(), mib(len));
            let waits = tokio::spawn(async move { r2.take(n).await.is_some() });
            tokio::task::yield_now().await;
            assert!(!waits.is_finished());
            drop(held);
            assert!(waits.await.unwrap());
        }
        assert!(!large(SMALL_PIECE) && large(SMALL_PIECE + 1));
    }

    #[test]
    fn a_bigger_piece_is_given_longer() {
        let s = |n: u64| Duration::from_secs(n);
        for (len, want) in [
            (0, s(8)),
            (16384, s(8)),
            (2 << 20, s(8)),
            ((2 << 20) + 262_144, s(9)),
            (4 << 20, s(16)),
            (16 << 20, s(64)),
            ((16 << 20) + 1, s(80)),
            (64 << 20, s(80)),
            (u64::MAX, s(80)),
        ] {
            assert_eq!(piece_timeout(len), want, "{len}");
        }
    }
}
