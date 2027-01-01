//! The notes two linked Motes leave each other in the BitTorrent DHT (#422): where each one lies and its keys, its fixed
//! size and layout, sealing, and what is refused. Pure: the time and this Mote's own addresses are passed in, and nothing
//! here opens a socket (`dhtnet.rs`) or knows what a record says (`instep.rs`).
//!
//! A pair has nine slots for each direction and UTC day: 0 is the head (where I am, what of yours I have, what of mine is
//! there to fetch), 1 to 8 are data. Each has keys of its own from the pair's secret, so that nobody else can find one,
//! read one, or tell that two belong together. All are 996 bytes, whatever is in them.
//!
//! A note, before it is sealed (968 bytes, numbers with the high byte first):
//!
//! ```text
//! 0   1  version, 1
//! 1   1  kind: 0 head, 1 data
//! 2   8  when it was written, Unix seconds
//! 10  8  batch: of a head the one that is there to fetch (0: none), of data its own
//! 18  1  index of this note in its batch, from 0 (of a head 0)
//! 19  1  notes in the batch
//! 20  2  length of the content, then the content, then zeros
//! ```
//!
//! Content of a head: the number of addresses (1), each as 4 bytes and a port (6), and of the other side's notes the batch
//! (8) and which of it are here, a bit for each index (1). Content of data: records, deflated, each note by itself, so that
//! a lost one spoils no other.

use crate::dhtwire::{text_of, written, Item};
use crate::nearby::random;
use aws_lc_rs::{
    aead, hkdf,
    signature::{Ed25519KeyPair, KeyPair},
};
use miniz_oxide::inflate::{
    core::{decompress, inflate_flags, DecompressorOxide},
    TINFLStatus,
};
use std::net::{Ipv4Addr, SocketAddrV4};

pub const DAY: u64 = 86_400;
const LABEL: &[u8] = b"mote-note-1";
/// Of every note. With its `996:` in front this is the 1000 bytes that BEP 44 allows.
pub const SIZE: usize = 996;
const NONCE: usize = 12;
const PLAIN: usize = SIZE - NONCE - 16;
const HEADER: usize = 22;
/// The most content, which for data is deflated.
pub const CONTENT: usize = PLAIN - HEADER;
const VERSION: u8 = 1;
/// Data notes of one batch, one in each slot after the head's.
pub const PARTS: u8 = 8;
const ADDRS: usize = 4;
/// What the records of one note may come to, however small they are packed.
pub const RECORDS_MAX: usize = 64 << 10;

// ---- where a note lies, and its keys ----

/// Who writes it. Of a pair in `nearby.json` the host is the Mote that allowed the other one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Host,
    Guest,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Slot {
    pub writer: Side,
    /// Days since 1970, UTC.
    pub day: u64,
    /// 0: the head.
    pub n: u8,
}

impl Slot {
    fn bytes(&self) -> [u8; 10] {
        let mut b = [0; 10];
        b[0] = match self.writer {
            Side::Host => 0,
            Side::Guest => 1,
        };
        b[1..9].copy_from_slice(&self.day.to_be_bytes());
        b[9] = self.n;
        b
    }
}

/// The days whose notes count, the likeliest first: one of yesterday may still lie there, and the other clock may be ahead.
pub fn days(now: u64) -> [u64; 3] {
    let today = now / DAY;
    [today, today.saturating_sub(1), today + 1]
}

/// No `Debug`: they open and forge the notes of a slot.
pub struct Keys {
    slot: Slot,
    sign: Ed25519KeyPair,
    seal: aead::LessSafeKey,
}

impl Keys {
    /// `secret`: the pair's.
    pub fn of(secret: &[u8; 32], slot: Slot) -> Option<Keys> {
        if slot.n > PARTS {
            return None;
        }
        let prk = hkdf::Salt::new(hkdf::HKDF_SHA256, LABEL).extract(secret);
        let key = |what: &[u8]| -> Option<[u8; 32]> {
            let info = [what, &slot.bytes()].concat();
            let mut out = [0; 32];
            let info = [&info[..]];
            let okm = prk.expand(&info, hkdf::HKDF_SHA256).ok()?;
            okm.fill(&mut out).ok().map(|()| out)
        };
        let seal = aead::UnboundKey::new(&aead::CHACHA20_POLY1305, &key(b"seal")?).ok()?;
        Some(Keys {
            slot,
            sign: Ed25519KeyPair::from_seed_unchecked(&key(b"sign")?).ok()?,
            seal: aead::LessSafeKey::new(seal),
        })
    }

    /// What it is looked up by.
    pub fn public(&self) -> Option<[u8; 32]> {
        self.sign.public_key().as_ref().try_into().ok()
    }

    /// What a sealed note is bound to beside its key: one of another slot or with another number does not open.
    fn aad(&self, seq: u64) -> Vec<u8> {
        [LABEL, &self.slot.bytes(), &seq.to_be_bytes()].concat()
    }
}

/// The number after `last`, for an item and for a batch: the time, so that it goes on growing when what was kept of it is
/// lost, and always above `last`. One that is more than a day ahead comes from a clock that was wrong: nobody took it.
pub fn next(now: u64, last: u64) -> u64 {
    if last > now + DAY {
        return now;
    }
    now.max(last + 1)
}

// ---- a note ----

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Note {
    /// When it was written, Unix seconds.
    pub at: u64,
    pub batch: u64,
    pub body: Body,
}

/// Which notes of the other side's batch are here: a bit for each index.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Have {
    pub batch: u64,
    pub bits: u8,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Body {
    Head {
        /// At most 4. Of a note that was read: only those that may be tried. Nothing is known of them yet but that
        /// the other Mote wrote them.
        addrs: Vec<SocketAddrV4>,
        have: Have,
        /// Notes in the batch that is there to fetch.
        count: u8,
    },
    Data {
        index: u8,
        count: u8,
        records: Vec<u8>,
    },
}

/// Why a note is none.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Bad {
    /// Not signed by the key of this slot.
    Key,
    Size,
    /// Of a day whose notes do not count now.
    Day,
    /// It does not open: another secret, slot or number, or changed.
    Seal,
    Version,
    /// A head among the data, or the other way round, or neither.
    Kind,
    /// Written on another day than its keys are for.
    Time,
    Seq,
    Batch,
    Count,
    Index,
    Length,
    /// Something behind the content.
    Rest,
    /// Too large once it is unpacked, or not packed right.
    Packed,
    /// An address that no Mote writes (only when writing).
    Addr,
}

/// May an address of a head be tried? An own one is left out too: it leads back here, or to this Mote's own VPN. Addresses
/// at home and of Tailscale go by other rules (`remotes.rs`), never by a note.
pub fn addr_ok(a: &SocketAddrV4, own: &[Ipv4Addr]) -> bool {
    a.port() >= 1024 && crate::netguard::v4_public(*a.ip()) && !own.contains(a.ip())
}

/// What holds for a note that is written and for one that is read.
fn fits(n: &Note, slot: &Slot, seq: u64) -> Result<(), Bad> {
    if n.at / DAY != slot.day {
        return Err(Bad::Time);
    }
    let ahead = n.at.saturating_add(DAY);
    if seq < n.at || seq > ahead {
        return Err(Bad::Seq);
    }
    // a number far ahead would shut out all that follow
    if n.batch > ahead {
        return Err(Bad::Batch);
    }
    match &n.body {
        Body::Head { addrs, have, count } => {
            if slot.n != 0 {
                return Err(Bad::Kind);
            }
            if *count > PARTS || (*count == 0) != (n.batch == 0) {
                return Err(Bad::Count);
            }
            if addrs.len() > ADDRS {
                return Err(Bad::Length);
            }
            if have.batch == 0 && have.bits != 0 {
                return Err(Bad::Batch);
            }
        }
        Body::Data {
            index,
            count,
            records,
        } => {
            if slot.n == 0 {
                return Err(Bad::Kind);
            }
            if n.batch == 0 {
                return Err(Bad::Batch);
            }
            if *count == 0 || *count > PARTS {
                return Err(Bad::Count);
            }
            if index >= count || index + 1 != slot.n {
                return Err(Bad::Index);
            }
            if records.is_empty() || records.len() > RECORDS_MAX {
                return Err(Bad::Packed);
            }
        }
    }
    Ok(())
}

/// Records as they are in a note. `None`: they do not fit into one.
pub fn pack(records: &[u8]) -> Option<Vec<u8>> {
    if records.is_empty() || records.len() > RECORDS_MAX {
        return None;
    }
    let b = miniz_oxide::deflate::compress_to_vec(records, 9);
    (b.len() <= CONTENT).then_some(b)
}

/// Stops at `RECORDS_MAX`, whatever it was packed from. All of `b` is used, or it is none.
fn unpack(b: &[u8]) -> Option<Vec<u8>> {
    let mut out = vec![0; RECORDS_MAX];
    let flat = inflate_flags::TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF;
    let mut state = Box::<DecompressorOxide>::default();
    let (status, read, len) = decompress(&mut state, b, &mut out, 0, flat);
    out.truncate(len);
    (status == TINFLStatus::Done && read == b.len() && len > 0).then_some(out)
}

/// The item to store, with this number (`next`).
pub fn seal(keys: &Keys, seq: u64, n: &Note) -> Result<Item, Bad> {
    fits(n, &keys.slot, seq)?;
    let (kind, index, count, content) = match &n.body {
        Body::Head { addrs, have, count } => {
            if !addrs.iter().all(|a| addr_ok(a, &[])) {
                return Err(Bad::Addr);
            }
            let mut c = vec![addrs.len() as u8];
            for a in addrs {
                c.extend(a.ip().octets());
                c.extend(a.port().to_be_bytes());
            }
            c.extend(have.batch.to_be_bytes());
            c.push(have.bits);
            (0, 0, *count, c)
        }
        Body::Data {
            index,
            count,
            records,
        } => (1, *index, *count, pack(records).ok_or(Bad::Packed)?),
    };
    let mut b = Vec::with_capacity(SIZE);
    b.extend([VERSION, kind]);
    b.extend(n.at.to_be_bytes());
    b.extend(n.batch.to_be_bytes());
    b.extend([index, count]);
    b.extend((content.len() as u16).to_be_bytes());
    b.extend(content);
    b.resize(PLAIN, 0);
    close(keys, seq, b)
}

/// Seals and signs what is written.
fn close(keys: &Keys, seq: u64, mut plain: Vec<u8>) -> Result<Item, Bad> {
    let nonce: [u8; NONCE] = random().map_err(|_| Bad::Seal)?;
    let once = aead::Nonce::assume_unique_for_key(nonce);
    let aad = aead::Aad::from(keys.aad(seq));
    let done = keys.seal.seal_in_place_append_tag(once, aad, &mut plain);
    done.map_err(|_| Bad::Seal)?;
    plain.splice(0..0, nonce);
    let seq = i64::try_from(seq).map_err(|_| Bad::Seq)?;
    Item::sign(&keys.sign, seq, written(&plain)).ok_or(Bad::Size)
}

/// Takes the next `N` bytes.
fn cut<const N: usize>(b: &mut &[u8]) -> Option<[u8; N]> {
    let (a, rest) = b.split_first_chunk::<N>()?;
    *b = rest;
    Some(*a)
}

/// The number and the note of an item. `own`: this Mote's addresses, the outside one too.
pub fn open(keys: &Keys, item: &Item, now: u64, own: &[Ipv4Addr]) -> Result<(u64, Note), Bad> {
    if !days(now).contains(&keys.slot.day) {
        return Err(Bad::Day);
    }
    if keys.public() != Some(item.k) || !item.good() {
        return Err(Bad::Key);
    }
    let v = text_of(&item.v).filter(|v| v.len() == SIZE);
    let (nonce, sealed) = v.and_then(|v| v.split_first_chunk()).ok_or(Bad::Size)?;
    let seq = u64::try_from(item.seq).map_err(|_| Bad::Seq)?;
    let mut sealed = sealed.to_vec();
    let once = aead::Nonce::assume_unique_for_key(*nonce);
    let aad = aead::Aad::from(keys.aad(seq));
    let plain = keys.seal.open_in_place(once, aad, &mut sealed);
    let note = parse(plain.map_err(|_| Bad::Seal)?, own)?;
    fits(&note, &keys.slot, seq)?;
    Ok((seq, note))
}

/// The layout alone; `fits` has the rest.
fn parse(mut b: &[u8], own: &[Ipv4Addr]) -> Result<Note, Bad> {
    let b = &mut b;
    let [version, kind] = cut(b).ok_or(Bad::Length)?;
    if version != VERSION {
        return Err(Bad::Version);
    }
    let at = u64::from_be_bytes(cut(b).ok_or(Bad::Length)?);
    let batch = u64::from_be_bytes(cut(b).ok_or(Bad::Length)?);
    let [index, count] = cut(b).ok_or(Bad::Length)?;
    let len = u16::from_be_bytes(cut(b).ok_or(Bad::Length)?).into();
    let (mut c, rest) = b.split_at_checked(len).ok_or(Bad::Length)?;
    if rest.iter().any(|x| *x != 0) {
        return Err(Bad::Rest);
    }
    let body = match kind {
        0 if index != 0 => return Err(Bad::Index),
        0 => {
            let c = &mut c;
            let [n] = cut(c).ok_or(Bad::Length)?;
            if usize::from(n) > ADDRS {
                return Err(Bad::Length);
            }
            let mut addrs = vec![];
            for _ in 0..n {
                let [a, b, d, e, p, q] = cut(c).ok_or(Bad::Length)?;
                let ip = Ipv4Addr::new(a, b, d, e);
                let a = SocketAddrV4::new(ip, u16::from_be_bytes([p, q]));
                // left out and not the whole note with it: both may be behind one VPN, and share its address
                if addr_ok(&a, own) && !addrs.contains(&a) {
                    addrs.push(a);
                }
            }
            let batch = u64::from_be_bytes(cut(c).ok_or(Bad::Length)?);
            let [bits] = cut(c).ok_or(Bad::Length)?;
            if !c.is_empty() {
                return Err(Bad::Length);
            }
            let have = Have { batch, bits };
            Body::Head { addrs, have, count }
        }
        1 => Body::Data {
            index,
            count,
            records: unpack(c).ok_or(Bad::Packed)?,
        },
        _ => return Err(Bad::Kind),
    };
    Ok(Note { at, batch, body })
}

// ---- what was read already ----

/// How far this Mote is with the notes of another one. Kept on disk by who reads them, and the same for all days, so that
/// an old note put back says nothing.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Read {
    /// The number of the last head.
    head: u64,
    /// The last batch of which all is here.
    done: u64,
    /// The one of which some is, its size, and which notes.
    now: Have,
    count: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Take {
    /// Its records are new.
    New,
    /// This very note was taken before.
    Had,
    /// Of an earlier batch, or an earlier head.
    Old,
    /// It says another size than the rest of its batch.
    Odd,
}

/// The highest number that `open` lets through now.
fn most(now: u64) -> u64 {
    (now / DAY + 3) * DAY
}

impl Read {
    /// `now`: a number beyond all that can come now was taken under a clock that was wrong, and would shut out the rest.
    pub fn take(&mut self, seq: u64, n: &Note, now: u64) -> Take {
        for last in [&mut self.head, &mut self.done, &mut self.now.batch] {
            if *last > most(now) {
                *last = 0;
            }
        }
        match n.body {
            Body::Head { .. } => match seq.cmp(&self.head) {
                std::cmp::Ordering::Less => Take::Old,
                std::cmp::Ordering::Equal => Take::Had,
                std::cmp::Ordering::Greater => {
                    self.head = seq;
                    Take::New
                }
            },
            Body::Data { index, count, .. } => {
                if n.batch == self.done && self.now.batch == n.batch {
                    return Take::Had;
                }
                if n.batch <= self.done || n.batch < self.now.batch {
                    return Take::Old;
                }
                if n.batch > self.now.batch {
                    let batch = n.batch;
                    self.now = Have { batch, bits: 0 };
                    self.count = count;
                }
                if count != self.count || count > PARTS || index >= count {
                    return Take::Odd;
                }
                let bit = 1u8 << index;
                if self.now.bits & bit != 0 {
                    return Take::Had;
                }
                self.now.bits |= bit;
                if self.now.bits == u8::MAX >> (8 - count) {
                    self.done = n.batch;
                }
                Take::New
            }
        }
    }

    /// For the own head: what of the other side's notes is here.
    pub fn have(&self) -> Have {
        self.now
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nearby::hex;

    const NOW: u64 = 1_800_000_000;
    const SECRET: [u8; 32] = [3; 32];

    fn slot(n: u8) -> Slot {
        Slot {
            writer: Side::Host,
            day: NOW / DAY,
            n,
        }
    }

    fn keys(n: u8) -> Keys {
        Keys::of(&SECRET, slot(n)).unwrap()
    }

    fn at(s: &str) -> SocketAddrV4 {
        s.parse().unwrap()
    }

    fn head(addrs: &[&str]) -> Note {
        Note {
            at: NOW,
            batch: 0,
            body: Body::Head {
                addrs: addrs.iter().map(|a| at(a)).collect(),
                have: Have::default(),
                count: 0,
            },
        }
    }

    fn data(batch: u64, index: u8, count: u8) -> Note {
        Note {
            at: NOW,
            batch,
            body: Body::Data {
                index,
                count,
                records: b"some records".to_vec(),
            },
        }
    }

    /// Opens what is laid out so by somebody who has the pair's secret.
    fn laid(n: u8, seq: u64, plain: Vec<u8>) -> Result<Note, Bad> {
        let item = close(&keys(n), seq, plain)?;
        open(&keys(n), &item, NOW, &[]).map(|(_, n)| n)
    }

    /// The layout by hand.
    fn plain(kind: u8, batch: u64, index: u8, count: u8, content: &[u8]) -> Vec<u8> {
        let mut b = vec![1, kind];
        b.extend(NOW.to_be_bytes());
        b.extend(batch.to_be_bytes());
        b.extend([index, count]);
        b.extend((content.len() as u16).to_be_bytes());
        b.extend(content);
        b.resize(PLAIN, 0);
        b
    }

    /// Worked out apart from this code (RFC 5869, RFC 8032). Two Motes of different versions must agree for ever.
    #[test]
    fn the_keys_stay_the_same() {
        let of = |writer, day, n| {
            let k = Keys::of(&SECRET, Slot { writer, day, n }).unwrap();
            hex(&k.public().unwrap())
        };
        assert_eq!(
            of(Side::Host, 20_833, 0),
            "19ae349d88fae5393c60ca23620a7362b105e0b1ab66c1363daf1c2b94d6be2c"
        );
        assert_eq!(
            of(Side::Guest, 20_834, 8),
            "ab67d2d013776e626ff7c3a672b4bb31bdc184b81e53d225a4a1c409c5ff1cde"
        );
    }

    #[test]
    fn every_slot_has_keys_of_its_own() {
        let mut all = std::collections::HashSet::new();
        for writer in [Side::Host, Side::Guest] {
            for day in days(NOW) {
                for n in 0..=PARTS {
                    let slot = Slot { writer, day, n };
                    for secret in [SECRET, [4; 32]] {
                        all.insert(Keys::of(&secret, slot).unwrap().public().unwrap());
                    }
                }
            }
        }
        assert_eq!(all.len(), 2 * 3 * 9 * 2);
        assert!(Keys::of(&SECRET, slot(PARTS + 1)).is_none());
    }

    #[test]
    fn a_note_goes_there_and_back() {
        let full = Note {
            at: NOW,
            batch: NOW - 5,
            body: Body::Head {
                addrs: [
                    "96.0.0.1:1024",
                    "96.0.0.2:5000",
                    "96.0.0.3:5000",
                    "96.0.0.3:65535",
                ]
                .map(at)
                .to_vec(),
                have: Have {
                    batch: NOW - 9,
                    bits: 0b101,
                },
                count: 8,
            },
        };
        for (n, note) in [
            (0, head(&[])),
            (0, full),
            (1, data(NOW, 0, 1)),
            (8, data(7, 7, 8)),
        ] {
            let item = seal(&keys(n), NOW + 3, &note).unwrap();
            assert_eq!(open(&keys(n), &item, NOW, &[]), Ok((NOW + 3, note)));
        }
    }

    #[test]
    fn all_notes_have_one_size_and_none_is_like_another() {
        let size = |n, note: &Note| seal(&keys(n), NOW, note).unwrap().v.len();
        assert_eq!(size(0, &head(&[])), 1000);
        assert_eq!(size(0, &head(&["96.0.0.1:5000"; 1])), 1000);
        assert_eq!(size(1, &data(1, 0, 1)), 1000);
        let twice = [(); 2].map(|()| seal(&keys(0), NOW, &head(&[])).unwrap());
        assert_ne!(twice[0].v, twice[1].v);
    }

    #[test]
    fn a_note_opens_in_its_own_place_only() {
        let item = seal(&keys(1), NOW, &data(5, 0, 1)).unwrap();
        let with = |secret: &[u8; 32], slot, item: &Item| {
            open(&Keys::of(secret, slot).unwrap(), item, NOW, &[]).map(|_| ())
        };
        assert_eq!(with(&SECRET, slot(1), &item), Ok(()));
        assert_eq!(with(&[4; 32], slot(1), &item), Err(Bad::Key));
        assert_eq!(with(&SECRET, slot(2), &item), Err(Bad::Key));
        let mut other = slot(1);
        other.writer = Side::Guest;
        assert_eq!(with(&SECRET, other, &item), Err(Bad::Key));
        // signed anew, as only a holder of the secret can: what is sealed is still bound to its slot and its number
        let sign = |n, seq, v: &[u8]| Item::sign(&keys(n).sign, seq, v.to_vec()).unwrap();
        let seq = NOW as i64;
        assert_eq!(with(&SECRET, slot(1), &sign(1, seq, &item.v)), Ok(()));
        assert_eq!(
            with(&SECRET, slot(2), &sign(2, seq, &item.v)),
            Err(Bad::Seal)
        );
        assert_eq!(
            with(&SECRET, slot(1), &sign(1, seq + 1, &item.v)),
            Err(Bad::Seal)
        );
        let mut v = item.v.clone();
        *v.last_mut().unwrap() ^= 1;
        assert_eq!(with(&SECRET, slot(1), &sign(1, seq, &v)), Err(Bad::Seal));
        // not signed anew
        let changed = Item { v, ..item.clone() };
        assert_eq!(with(&SECRET, slot(1), &changed), Err(Bad::Key));
        // another size, and no text at all
        for v in [written(&[7; 995]), written(&[]), b"i1e".to_vec()] {
            assert_eq!(with(&SECRET, slot(1), &sign(1, seq, &v)), Err(Bad::Size));
        }
    }

    #[test]
    fn notes_of_yesterday_and_tomorrow_count_and_no_others() {
        let item = seal(&keys(0), NOW, &head(&[])).unwrap();
        let on = |now| open(&keys(0), &item, now, &[]).map(|_| ());
        for now in [NOW - DAY, NOW, NOW + DAY] {
            assert_eq!(on(now), Ok(()));
        }
        for now in [0, NOW - 2 * DAY, NOW + 2 * DAY] {
            assert_eq!(on(now), Err(Bad::Day));
        }
        let today = NOW / DAY;
        assert_eq!(days(NOW), [today, today - 1, today + 1]);
    }

    #[test]
    fn times_and_numbers_that_cannot_be_are_refused_by_both_sides() {
        let both = |seq, note: Note, want| {
            assert_eq!(seal(&keys(1), seq, &note).map(|_| ()), want);
            let mut b = plain(1, note.batch, 0, 1, &pack(b"x").unwrap());
            b[2..10].copy_from_slice(&note.at.to_be_bytes());
            assert_eq!(laid(1, seq, b).map(|_| ()), want);
        };
        let note = |at, batch| Note {
            at,
            ..data(batch, 0, 1)
        };
        both(NOW, note(NOW, 1), Ok(()));
        both(NOW + DAY, note(NOW, NOW + DAY), Ok(()));
        both(NOW - 1, note(NOW, 1), Err(Bad::Seq));
        both(NOW + DAY + 1, note(NOW, 1), Err(Bad::Seq));
        both(i64::MAX as u64, note(NOW, 1), Err(Bad::Seq));
        both(NOW, note(NOW - DAY, 1), Err(Bad::Time));
        both(NOW + DAY, note(NOW + DAY, 1), Err(Bad::Time));
        both(NOW, note(NOW, NOW + DAY + 1), Err(Bad::Batch));
        both(NOW, note(NOW, 0), Err(Bad::Batch));
        let mut far = data(1, 0, 1);
        far.at = u64::MAX;
        assert!(seal(&keys(1), NOW, &far).is_err());
    }

    #[test]
    fn the_layout_is_strict() {
        // no address, no batch, no bits
        let empty = [0u8; 10];
        assert_eq!(laid(0, NOW, plain(0, 0, 0, 0, &empty)), Ok(head(&[])));
        let bad = |n, b: Vec<u8>, why| assert_eq!(laid(n, NOW, b), Err(why), "{why:?}");
        let changed = |i: usize, to: u8| {
            let mut b = plain(0, 0, 0, 0, &empty);
            b[i] = to;
            b
        };
        bad(0, changed(0, 0), Bad::Version);
        bad(0, changed(0, 2), Bad::Version);
        bad(0, changed(1, 2), Bad::Kind);
        bad(0, changed(18, 1), Bad::Index);
        bad(0, changed(20, 0xff), Bad::Length);
        bad(0, changed(21, 9), Bad::Length);
        bad(0, changed(21, 11), Bad::Length);
        bad(0, changed(PLAIN - 1, 1), Bad::Rest);
        bad(0, changed(HEADER + 10, 1), Bad::Rest);
        // addresses: more than four, and fewer than it says
        bad(0, changed(HEADER, 1), Bad::Length);
        bad(0, changed(HEADER, 5), Bad::Length);
        let five = [&[5u8][..], &[96, 0, 0, 1, 20, 0].repeat(5), &[0; 9]].concat();
        bad(0, plain(0, 0, 0, 0, &five), Bad::Length);
        // bits of no batch; a batch without notes, notes without a batch, and too many
        bad(0, changed(HEADER + 9, 1), Bad::Batch);
        bad(0, plain(0, 5, 0, 0, &empty), Bad::Count);
        bad(0, plain(0, 0, 0, 1, &empty), Bad::Count);
        bad(0, plain(0, 5, 0, 9, &empty), Bad::Count);
        assert!(laid(0, NOW, plain(0, 5, 0, 8, &empty)).is_ok());
        // a head has the first slot, data the one of its index
        let x = pack(b"x").unwrap();
        bad(1, plain(0, 0, 0, 0, &empty), Bad::Kind);
        bad(0, plain(1, 5, 0, 1, &x), Bad::Kind);
        assert!(laid(2, NOW, plain(1, 5, 1, 2, &x)).is_ok());
        bad(1, plain(1, 5, 1, 2, &x), Bad::Index);
        bad(2, plain(1, 5, 1, 1, &x), Bad::Index);
        bad(1, plain(1, 5, 0, 0, &x), Bad::Count);
        bad(1, plain(1, 5, 0, 9, &x), Bad::Count);
        // a note that is not all there
        bad(0, vec![1; PLAIN - 1], Bad::Size);
    }

    #[test]
    fn a_head_gives_only_addresses_that_may_be_tried() {
        let read = |addrs: &[&str], own: &[Ipv4Addr]| {
            let mut c = vec![addrs.len() as u8];
            for a in addrs.iter().map(|a| at(a)) {
                c.extend(a.ip().octets());
                c.extend(a.port().to_be_bytes());
            }
            c.extend([0; 9]);
            let item = close(&keys(0), NOW, plain(0, 0, 0, 0, &c)).unwrap();
            match open(&keys(0), &item, NOW, own).unwrap().1.body {
                Body::Head { addrs, .. } => addrs,
                Body::Data { .. } => unreachable!(),
            }
        };
        let good = "96.0.0.1:1024";
        assert_eq!(read(&[good], &[]), [at(good)]);
        for no in [
            "192.168.1.5:5000",
            "10.0.0.5:5000",
            "172.16.0.5:5000",
            "100.64.0.5:5000",
            "127.0.0.1:5000",
            "169.254.1.5:5000",
            "224.0.0.5:5000",
            "239.1.1.1:5000",
            "0.0.0.0:5000",
            "0.1.2.3:5000",
            "240.0.0.5:5000",
            "255.255.255.255:5000",
            "96.0.0.1:1023",
            "96.0.0.1:0",
        ] {
            assert_eq!(read(&[no, good], &[]), [at(good)], "{no}");
            let wrote = seal(&keys(0), NOW, &head(&[no]));
            assert_eq!(wrote, Err(Bad::Addr), "{no}");
        }
        // this Mote's own, also at another port, and the same one twice
        let own = [[96, 0, 0, 2].into()];
        assert_eq!(read(&[good, "96.0.0.2:5000", good], &own), [at(good)]);
        let five = head(&["96.0.0.1:5000"; 5]);
        assert_eq!(seal(&keys(0), NOW, &five), Err(Bad::Length));
    }

    #[test]
    fn records_are_packed_and_unpacked_within_their_bounds() {
        let most = vec![7; RECORDS_MAX];
        assert_eq!(unpack(&pack(&most).unwrap()), Some(most));
        assert!(pack(&vec![7; RECORDS_MAX + 1]).is_none() && pack(&[]).is_none());
        // what does not get smaller: its blocks add a few bytes
        let noise: Vec<u8> = (0..40u8).flat_map(|i| crate::dhtwire::sha1(&[i])).collect();
        assert!(pack(&noise).is_some());
        let more: Vec<u8> = (0..60u8).flat_map(|i| crate::dhtwire::sha1(&[i])).collect();
        assert!(pack(&more).is_none(), "1200 bytes do not fit");
        let mut note = data(1, 0, 1);
        if let Body::Data { records, .. } = &mut note.body {
            *records = more;
        }
        assert_eq!(seal(&keys(1), NOW, &note), Err(Bad::Packed));
        let squeeze = |b: &[u8]| miniz_oxide::deflate::compress_to_vec(b, 9);
        let bad = |c: &[u8]| {
            assert!(c.len() <= CONTENT);
            assert_eq!(laid(1, NOW, plain(1, 5, 0, 1, c)), Err(Bad::Packed));
        };
        // a few hundred bytes that would become more than may be, and far more
        bad(&squeeze(&vec![0; RECORDS_MAX + 1]));
        bad(&squeeze(&vec![0; 900_000]));
        let good = pack(b"x").unwrap();
        bad(&[]);
        bad(&good[..good.len() - 1]);
        bad(&[&good[..], &[0]].concat());
        bad(&squeeze(&[]));
        bad(&[0xff; 20]);
    }

    #[test]
    fn numbers_grow_whatever_the_clock_does() {
        assert_eq!(next(NOW, 0), NOW);
        assert_eq!(next(NOW, NOW - 1), NOW);
        assert_eq!(next(NOW, NOW), NOW + 1);
        assert_eq!(next(NOW, NOW + 100), NOW + 101, "the clock went back");
        assert_eq!(next(NOW, NOW + DAY), NOW + DAY + 1);
        assert_eq!(next(NOW, NOW + DAY + 1), NOW, "it was wrong before");
        assert_eq!(next(NOW, u64::MAX), NOW);
    }

    #[test]
    fn an_old_note_says_nothing_again() {
        let mut r = Read::default();
        let mut take = |seq, n: &Note| r.take(seq, n, NOW);
        let h = head(&[]);
        assert_eq!(take(NOW, &h), Take::New);
        assert_eq!(take(NOW, &h), Take::Had);
        assert_eq!(take(NOW - 1, &h), Take::Old);
        assert_eq!(take(NOW + 1, &h), Take::New);
        // a batch of three, in any order; its number counts, not that of the item
        assert_eq!(take(1, &data(10, 2, 3)), Take::New);
        assert_eq!(take(9, &data(10, 2, 3)), Take::Had);
        assert_eq!(take(1, &data(10, 0, 4)), Take::Odd);
        assert_eq!(take(1, &data(10, 3, 3)), Take::Odd);
        assert_eq!(take(1, &data(10, 0, 3)), Take::New);
        assert_eq!(take(1, &data(9, 0, 1)), Take::Old);
        assert_eq!(
            r.have(),
            Have {
                batch: 10,
                bits: 0b101
            }
        );
        assert_eq!(r.take(1, &data(10, 1, 3), NOW), Take::New);
        assert_eq!(r.take(1, &data(10, 1, 3), NOW), Take::Had);
        assert_eq!(
            r.have(),
            Have {
                batch: 10,
                bits: 0b111
            }
        );
        // the next one takes the place of one that was never whole
        assert_eq!(r.take(1, &data(20, 0, 2), NOW), Take::New);
        assert_eq!(r.take(1, &data(30, 7, 8), NOW), Take::New);
        assert_eq!(r.take(1, &data(20, 1, 2), NOW), Take::Old);
        assert_eq!(r.take(1, &data(10, 1, 3), NOW), Take::Old);
        for i in 0..7 {
            assert_eq!(r.take(1, &data(30, i, 8), NOW), Take::New);
        }
        assert_eq!(r.done, 30);
        assert_eq!(r.take(1, &data(29, 0, 1), NOW), Take::Old);
    }

    #[test]
    fn what_was_read_under_a_wrong_clock_does_not_shut_out_the_rest() {
        let (year, mut r) = (NOW + 365 * DAY, Read::default());
        assert_eq!(r.take(year, &head(&[]), year), Take::New);
        assert_eq!(r.take(1, &data(year, 0, 1), year), Take::New);
        assert_eq!(r.take(NOW, &head(&[]), NOW), Take::New);
        assert_eq!(r.take(1, &data(NOW, 0, 1), NOW), Take::New);
        // within what can be, the higher one stands
        let mut r = Read::default();
        r.take(NOW + DAY, &head(&[]), NOW);
        assert_eq!(r.take(NOW, &head(&[]), NOW), Take::Old);
    }
}
