//! What is said to the nodes of the BitTorrent DHT and what they answer, for the notes between linked Motes (#422):
//! `get` and `put` of signed items (BEP 44), always as a node that answers nobody (BEP 43), the address the nodes see
//! (`ip`) and an own id that fits it (BEP 42). Decisions only: nothing here opens a socket (`dhtnet.rs` does).
//! Written from the public BEPs. Every byte read here is a stranger's.

use aws_lc_rs::digest::{digest, SHA1_FOR_LEGACY_USE_ONLY};
use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair, UnparsedPublicKey, ED25519};
use std::net::{Ipv4Addr, SocketAddrV4};

/// A node's id, and the place of an item.
pub type Id = [u8; 20];
/// What an answer is told by, beside its address.
pub type Tx = [u8; 4];

/// The longest packet read. A longer one is none.
pub const PACKET_MAX: usize = 2048;
/// The longest value, as it is written in bencode; a node may refuse a longer one.
pub const VALUE_MAX: usize = 1000;
const TOKEN_MAX: usize = 128;
/// Nodes taken from one answer; BEP 5 gives 8.
const NODES_MAX: usize = 16;
/// Lists and dictionaries in one another.
const DEEP: usize = 8;
const ENTRIES: usize = 64;

pub fn sha1(b: &[u8]) -> Id {
    let mut out = [0u8; 20];
    out.copy_from_slice(digest(&SHA1_FOR_LEGACY_USE_ONLY, b).as_ref());
    out
}

// ---- bencode ----

/// The text at `i`, and where it ends.
fn text(b: &[u8], i: usize) -> Option<(&[u8], usize)> {
    let digits = b.get(i..)?.iter().take(5);
    let len = digits.take_while(|c| c.is_ascii_digit()).count();
    let digits = &b[i..i + len];
    if (len > 1 && digits[0] == b'0') || *b.get(i + len)? != b':' {
        return None;
    }
    let n: usize = std::str::from_utf8(digits).ok()?.parse().ok()?;
    let from = i + len + 1;
    Some((b.get(from..from + n)?, from + n))
}

/// The number at `i`, and where it ends.
fn int(b: &[u8], i: usize) -> Option<(i64, usize)> {
    let b = b.get(i..)?.strip_prefix(b"i")?;
    let len = b.iter().take(21).position(|c| *c == b'e')?;
    let s = std::str::from_utf8(&b[..len]).ok()?;
    let n: i64 = s.parse().ok()?;
    // only as it is written: no `+`, no `-0`, no zero in front
    (n.to_string() == s).then_some((n, i + len + 2))
}

/// Where the value ends that begins at `i`.
fn end(b: &[u8], i: usize, deep: usize) -> Option<usize> {
    match *b.get(i)? {
        b'i' => int(b, i).map(|(_, e)| e),
        open @ (b'l' | b'd') if deep > 0 => {
            let mut i = i + 1;
            while *b.get(i)? != b'e' {
                if open == b'd' {
                    i = text(b, i)?.1;
                }
                i = end(b, i, deep - 1)?;
            }
            Some(i + 1)
        }
        _ => text(b, i).map(|(_, e)| e),
    }
}

/// The names and values of a dictionary that is all of `b`; the values as they came. Nodes that do not sort them are
/// understood; a name that stands there twice is not.
struct Dict<'a>(Vec<(&'a [u8], &'a [u8])>);

impl<'a> Dict<'a> {
    fn read(b: &'a [u8]) -> Option<Dict<'a>> {
        if *b.first()? != b'd' {
            return None;
        }
        let (mut out, mut i) = (Dict(vec![]), 1);
        while *b.get(i)? != b'e' {
            let (name, from) = text(b, i)?;
            i = end(b, from, DEEP)?;
            if out.0.len() == ENTRIES || out.raw(name).is_some() {
                return None;
            }
            out.0.push((name, &b[from..i]));
        }
        (i + 1 == b.len()).then_some(out)
    }

    fn raw(&self, name: &[u8]) -> Option<&'a [u8]> {
        self.0.iter().find(|(n, _)| *n == name).map(|(_, v)| *v)
    }

    fn text(&self, name: &[u8]) -> Option<&'a [u8]> {
        Some(text(self.raw(name)?, 0)?.0)
    }

    fn of<const N: usize>(&self, name: &[u8]) -> Option<[u8; N]> {
        self.text(name)?.try_into().ok()
    }
}

/// A text in bencode.
pub fn written(s: &[u8]) -> Vec<u8> {
    [format!("{}:", s.len()).as_bytes(), s].concat()
}

/// The text that is all of `b`.
pub fn text_of(b: &[u8]) -> Option<&[u8]> {
    text(b, 0)
        .filter(|(_, end)| *end == b.len())
        .map(|(s, _)| s)
}

// ---- items ----

/// A signed item that its writer can change. Without a salt: one key has one item.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Item {
    pub k: [u8; 32],
    pub seq: i64,
    pub sig: [u8; 64],
    /// In bencode, as it came.
    pub v: Vec<u8>,
}

/// What is signed.
fn signed(seq: i64, v: &[u8]) -> Vec<u8> {
    [format!("3:seqi{seq}e1:v").as_bytes(), v].concat()
}

/// One whole value, not too long, and no number below 0.
fn may_be(seq: i64, v: &[u8]) -> bool {
    seq >= 0 && v.len() <= VALUE_MAX && end(v, 0, DEEP) == Some(v.len())
}

impl Item {
    /// `v` in bencode.
    pub fn sign(by: &Ed25519KeyPair, seq: i64, v: Vec<u8>) -> Option<Item> {
        if !may_be(seq, &v) {
            return None;
        }
        Some(Item {
            k: by.public_key().as_ref().try_into().ok()?,
            seq,
            sig: by.sign(&signed(seq, &v)).as_ref().try_into().ok()?,
            v,
        })
    }

    /// Did the owner of its key write it?
    pub fn good(&self) -> bool {
        may_be(self.seq, &self.v)
            && UnparsedPublicKey::new(&ED25519, &self.k)
                .verify(&signed(self.seq, &self.v), &self.sig)
                .is_ok()
    }

    /// The item of `key` in an answer. Anything less than a whole one that is signed by it is none.
    fn read(r: &Dict, key: &[u8; 32]) -> Option<Item> {
        let (seq, _) = int(r.raw(b"seq")?, 0)?;
        let item = Item {
            k: r.of(b"k")?,
            seq,
            sig: r.of(b"sig")?,
            v: r.raw(b"v")?.to_vec(),
        };
        (item.k == *key && item.good()).then_some(item)
    }
}

// ---- asking ----

/// For the item at `target`, and for the nodes next to it.
pub fn get(id: &Id, target: &Id, tx: &Tx) -> Vec<u8> {
    let parts: [&[u8]; 7] = [
        b"d1:ad2:id20:",
        id,
        b"6:target20:",
        target,
        b"e1:q3:get2:roi1e1:t4:",
        tx,
        b"1:y1:qe",
    ];
    parts.concat()
}

/// To store it at the node that gave this token.
pub fn put(id: &Id, item: &Item, token: &[u8], tx: &Tx) -> Vec<u8> {
    let seq = format!("3:seqi{}e", item.seq);
    let parts: [&[u8]; 13] = [
        b"d1:ad2:id20:",
        id,
        b"1:k32:",
        &item.k,
        seq.as_bytes(),
        b"3:sig64:",
        &item.sig,
        b"5:token",
        &written(token),
        b"1:v",
        &item.v,
        b"e1:q3:put2:roi1e1:t4:",
        &[&tx[..], b"1:y1:qe"].concat(),
    ];
    parts.concat()
}

// ---- answers ----

/// To one question.
#[derive(Debug, PartialEq, Eq)]
pub struct Answer {
    /// The address and port this node says it was asked from.
    pub seen: Option<SocketAddrV4>,
    pub what: What,
}

#[derive(Debug, PartialEq, Eq)]
pub enum What {
    Reply(Reply),
    /// Its number; the text is never read.
    Error(i64),
}

#[derive(Debug, PartialEq, Eq)]
pub struct Reply {
    pub id: Id,
    pub token: Option<Vec<u8>>,
    /// Strangers' word: who may be asked is decided by `dhtnet.rs`.
    pub nodes: Vec<(Id, SocketAddrV4)>,
    /// Signed by the key that was asked for.
    pub item: Option<Item>,
}

/// An older item than the one the node has.
pub const OLDER: i64 = 302;

fn address(b: &[u8]) -> Option<SocketAddrV4> {
    let b: [u8; 6] = b.try_into().ok()?;
    let ip = Ipv4Addr::new(b[0], b[1], b[2], b[3]);
    Some(SocketAddrV4::new(ip, u16::from_be_bytes([b[4], b[5]])))
}

/// The answer to the question `tx` for the item of `key`. A question from another node is none: a node that is there to
/// read only answers nobody.
pub fn read(b: &[u8], tx: &Tx, key: &[u8; 32]) -> Option<Answer> {
    if b.len() > PACKET_MAX {
        return None;
    }
    let d = Dict::read(b)?;
    if d.text(b"t")? != tx {
        return None;
    }
    let what = match d.text(b"y")? {
        b"r" => {
            let r = Dict::read(d.raw(b"r")?)?;
            let nodes = match r.raw(b"nodes") {
                Some(_) => r.text(b"nodes")?,
                None => &[],
            };
            if nodes.len() % 26 != 0 {
                return None;
            }
            let nodes = nodes.as_chunks::<26>().0.iter().take(NODES_MAX);
            let token = r.text(b"token").filter(|t| !t.is_empty());
            What::Reply(Reply {
                id: r.of(b"id")?,
                token: token.filter(|t| t.len() <= TOKEN_MAX).map(<[u8]>::to_vec),
                nodes: nodes
                    .filter_map(|n| Some((n[..20].try_into().ok()?, address(&n[20..])?)))
                    .collect(),
                item: Item::read(&r, key),
            })
        }
        b"e" => {
            let e = d.raw(b"e")?;
            What::Error(int(e.strip_prefix(b"l")?, 0)?.0)
        }
        _ => return None,
    };
    Some(Answer {
        seen: d.text(b"ip").and_then(address),
        what,
    })
}

// ---- BEP 42 ----

/// CRC-32C. `crc32fast` has the other one.
fn crc32c(b: &[u8]) -> u32 {
    let mut c = !0u32;
    for x in b {
        c ^= u32::from(*x);
        for _ in 0..8 {
            c = (c >> 1) ^ (0x82F6_3B78 & (c & 1).wrapping_neg());
        }
    }
    !c
}

/// An id that fits this address, made from a random one.
pub fn id_for(ip: Ipv4Addr, random: Id) -> Id {
    let mask = [0x03, 0x0f, 0x3f, 0xff];
    let mut ip = ip.octets();
    for (o, m) in ip.iter_mut().zip(mask) {
        *o &= m;
    }
    ip[0] |= (random[19] & 7) << 5;
    let c = crc32c(&ip).to_be_bytes();
    let mut id = random;
    id[0] = c[0];
    id[1] = c[1];
    id[2] = (c[2] & 0xf8) | (random[2] & 7);
    id
}

pub fn id_fits(id: &Id, ip: Ipv4Addr) -> bool {
    id_for(ip, *id) == *id
}

/// Where the nodes see this Mote's socket.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Outside {
    pub ip: Ipv4Addr,
    /// `None`: they name different ones, so it depends on who is asked.
    pub port: Option<u16>,
}

/// What each node said last, and who it was.
#[derive(Default)]
pub struct Votes(Vec<(SocketAddrV4, SocketAddrV4)>);

const VOTES_MAX: usize = 32;
/// One node alone is not believed, nor are two.
const VOTES_MIN: usize = 3;

impl Votes {
    /// `who`: one voice, however often it speaks. Only a public address can be the outside one.
    pub fn add(&mut self, who: SocketAddrV4, said: SocketAddrV4) {
        if !crate::netguard::v4_public(*said.ip()) || said.port() == 0 {
            return;
        }
        self.0.retain(|(w, _)| *w != who);
        if self.0.len() == VOTES_MAX {
            self.0.remove(0);
        }
        self.0.push((who, said));
    }

    /// What more than half of them say, and at least three.
    pub fn outside(&self) -> Option<Outside> {
        fn most<T: Copy + PartialEq>(all: &[T]) -> Option<T> {
            let count = |x: &T| all.iter().filter(|y| *y == x).count();
            let n = |x: &&T| count(x) >= VOTES_MIN && count(x) * 2 > all.len();
            all.iter().find(n).copied()
        }
        let ips: Vec<Ipv4Addr> = self.0.iter().map(|(_, s)| *s.ip()).collect();
        let ip = most(&ips)?;
        let its = self.0.iter().filter(|(_, s)| *s.ip() == ip);
        let ports: Vec<u16> = its.map(|(_, s)| s.port()).collect();
        Some(Outside {
            ip,
            port: most(&ports),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::nearby::unhex;

    const TX: Tx = *b"abcd";
    const ID: Id = *b"AAAAAAAAAAAAAAAAAAAA";

    fn pair(n: u8) -> Ed25519KeyPair {
        Ed25519KeyPair::from_seed_unchecked(&[n; 32]).unwrap()
    }

    fn item(seq: i64) -> Item {
        Item::sign(&pair(1), seq, written(b"hello")).unwrap()
    }

    /// The first test vector of BEP 44.
    fn vector() -> Item {
        let sig = "305ac8aeb6c9c151fa120f120ea2cfb923564e11552d06a5d856091e5e853cff\
                   1260d3f39e4999684aa92eb73ffd136e6f4f3ecbfda0ce53a1608ecd7ae21f01";
        let k = "77ff84905a91936367c01360803104f92432fcd904a43511876df5cdf3e7e548";
        Item {
            k: unhex(k).unwrap(),
            seq: 1,
            sig: unhex(sig).unwrap(),
            v: b"12:Hello World!".to_vec(),
        }
    }

    #[test]
    fn the_item_of_the_bep_is_good_and_each_change_to_it_is_not() {
        let good = vector();
        assert!(good.good());
        let target = unhex::<20>("4a533d47ec9c7d95b1ad75f576cffc641853b750").unwrap();
        assert_eq!(sha1(&good.k), target);
        assert_eq!(signed(1, &good.v), b"3:seqi1e1:v12:Hello World!");
        let bad = |change: fn(&mut Item)| {
            let mut i = vector();
            change(&mut i);
            assert!(!i.good());
        };
        bad(|i| i.k[0] ^= 1);
        bad(|i| i.seq = 2);
        bad(|i| i.seq = -1);
        bad(|i| i.sig[0] ^= 1);
        bad(|i| i.v[3] ^= 1);
        bad(|i| i.v.push(b'x'));
    }

    #[test]
    fn what_may_be_signed() {
        let sign = |seq, v: &[u8]| Item::sign(&pair(1), seq, v.to_vec());
        assert!(sign(i64::MAX, b"1:a").unwrap().good());
        assert!(sign(0, &written(&[7; 996])).unwrap().good());
        assert!(sign(0, &written(&[7; 997])).is_none(), "1001 bytes");
        assert!(sign(-1, b"1:a").is_none());
        for v in [&b""[..], b"a", b"1:ab", b"2:a", b"i1e1:a"] {
            assert!(sign(1, v).is_none(), "{v:?}");
        }
    }

    #[test]
    fn bencode_is_read_as_it_is_written_and_no_other_way() {
        let whole = |b: &[u8]| end(b, 0, DEEP) == Some(b.len());
        for good in [
            &b"0:"[..],
            b"3:abc",
            b"i0e",
            b"i-7e",
            b"i9223372036854775807e",
            b"le",
            b"de",
            b"l1:ai1ee",
            b"d1:al1:bee",
        ] {
            assert!(whole(good), "{good:?}");
        }
        for bad in [
            &b""[..],
            b"3:ab",
            b"03:abc",
            b"99999:a",
            b"100000:a",
            b":a",
            b"3abc",
            b"-1:a",
            b"ie",
            b"i-0e",
            b"i01e",
            b"i+1e",
            b"i1",
            b"i9223372036854775808e",
            b"l",
            b"l1:a",
            b"d1:ae",
            b"di1e1:ae",
            b"x",
            b"e",
        ] {
            assert!(!whole(bad), "{bad:?}");
        }
        let nested = |n: usize| [vec![b'l'; n], vec![b'e'; n]].concat();
        assert!(whole(&nested(DEEP)) && !whole(&nested(DEEP + 1)));
        assert!(!whole(&nested(1000)));
    }

    #[test]
    fn a_dictionary_is_whole_and_names_each_thing_once() {
        let d = Dict::read(b"d1:b1:x1:ai5ee").unwrap();
        assert_eq!(
            (d.raw(b"a"), d.text(b"b")),
            (Some(&b"i5e"[..]), Some(&b"x"[..]))
        );
        assert_eq!((d.raw(b"c"), d.text(b"a")), (None, None));
        for bad in [
            &b"d1:a1:x1:a1:ye"[..],
            b"d1:a1:xe1:z",
            b"d1:a1:x",
            b"le",
            b"",
        ] {
            assert!(Dict::read(bad).is_none(), "{bad:?}");
        }
        let many = |n: usize| {
            let all: String = (0..n).map(|i| format!("3:{i:03}0:")).collect();
            Dict::read(format!("d{all}e").as_bytes()).is_some()
        };
        assert!(many(ENTRIES) && !many(ENTRIES + 1));
        assert_eq!(text_of(&written(b"ab")), Some(&b"ab"[..]));
        assert!(text_of(b"2:abc").is_none() && text_of(b"i1e").is_none());
    }

    /// Byte for byte, with the names in the order bencode wants, and always as one that only reads.
    #[test]
    fn the_questions() {
        let target = *b"BBBBBBBBBBBBBBBBBBBB";
        assert_eq!(
            get(&ID, &target, &TX),
            b"d1:ad2:id20:AAAAAAAAAAAAAAAAAAAA6:target20:BBBBBBBBBBBBBBBBBBBBe1:q3:get2:roi1e1:t4:abcd1:y1:qe"
        );
        let i = item(7);
        let p = put(&ID, &i, b"tok", &TX);
        let d = Dict::read(&p).unwrap();
        let names = |d: &Dict| d.0.iter().map(|(n, _)| n.to_vec()).collect::<Vec<_>>();
        assert_eq!(names(&d), [&b"a"[..], b"q", b"ro", b"t", b"y"]);
        assert_eq!(
            (d.text(b"q"), d.raw(b"ro")),
            (Some(&b"put"[..]), Some(&b"i1e"[..]))
        );
        let a = Dict::read(d.raw(b"a").unwrap()).unwrap();
        assert_eq!(
            names(&a),
            [&b"id"[..], b"k", b"seq", b"sig", b"token", b"v"]
        );
        assert_eq!(
            (a.of(b"id"), a.text(b"token")),
            (Some(ID), Some(&b"tok"[..]))
        );
        assert_eq!(Item::read(&a, &i.k), Some(i));
        // the largest one is no packet that has to be cut up on its way
        let large = Item::sign(&pair(1), 9_999_999_999, written(&[7; 996])).unwrap();
        assert!(put(&ID, &large, &[1; 20], &TX).len() <= 1232);
    }

    /// An answer with these parts in `r`.
    fn reply(parts: &[(&[u8], Vec<u8>)]) -> Vec<u8> {
        let mut r = b"d2:ip6:\x60\x00\x00\x09\x1a\xe11:rd".to_vec();
        for (n, v) in parts {
            r.extend(written(n));
            r.extend(v);
        }
        r.extend(b"e1:t4:abcd1:y1:re");
        r
    }

    fn node(n: u8) -> Vec<u8> {
        [&[n; 20][..], &[96, 0, 0, n, 0x1a, 0xe1]].concat()
    }

    fn of(parts: &[(&[u8], Vec<u8>)]) -> Option<Reply> {
        match read(&reply(parts), &TX, &item(7).k)?.what {
            What::Reply(r) => Some(r),
            What::Error(_) => None,
        }
    }

    fn id() -> (&'static [u8], Vec<u8>) {
        (b"id", written(&ID))
    }

    fn with(i: &Item) -> Vec<(&'static [u8], Vec<u8>)> {
        vec![
            id(),
            (b"k", written(&i.k)),
            (b"seq", format!("i{}e", i.seq).into_bytes()),
            (b"sig", written(&i.sig)),
            (b"v", i.v.clone()),
        ]
    }

    #[test]
    fn a_whole_answer() {
        let i = item(7);
        let mut parts = with(&i);
        parts.push((b"nodes", written(&[node(1), node(2)].concat())));
        parts.push((b"token", written(b"tok")));
        let a = read(&reply(&parts), &TX, &i.k).unwrap();
        let at = |n| SocketAddrV4::new([96, 0, 0, n].into(), 6881);
        assert_eq!(a.seen, Some(at(9)));
        let want = Reply {
            id: ID,
            token: Some(b"tok".to_vec()),
            nodes: vec![([1; 20], at(1)), ([2; 20], at(2))],
            item: Some(i),
        };
        assert_eq!(a.what, What::Reply(want));
    }

    #[test]
    fn an_item_that_is_not_the_keys_own_is_none() {
        let i = item(7);
        let got = |parts: Vec<_>| of(&parts).unwrap().item;
        assert!(got(with(&i)).is_some());
        // signed, but by another
        let other = Item::sign(&pair(2), 7, i.v.clone()).unwrap();
        assert!(got(with(&other)).is_none());
        let changed = |change: fn(&mut Item)| {
            let mut i = item(7);
            change(&mut i);
            assert!(got(with(&i)).is_none());
        };
        changed(|i| i.seq = 8);
        changed(|i| i.seq = -7);
        changed(|i| i.sig[9] ^= 1);
        changed(|i| i.v = written(b"other"));
        for n in 1..5 {
            let mut parts = with(&i);
            parts.remove(n);
            assert!(got(parts).is_none(), "without part {n}");
        }
    }

    #[test]
    fn an_answer_has_its_bounds() {
        assert!(of(&[id()]).is_some());
        assert!(of(&[]).is_none(), "no id");
        assert!(of(&[(b"id", written(&ID[1..]))]).is_none());
        let token = |n| of(&[id(), (b"token", written(&vec![1; n]))]).unwrap().token;
        assert!(token(0).is_none() && token(1).is_some());
        assert!(token(TOKEN_MAX).is_some() && token(TOKEN_MAX + 1).is_none());
        let nodes = |b: &[u8]| Some(of(&[id(), (b"nodes", written(b))])?.nodes.len());
        assert_eq!(nodes(&[]), Some(0));
        assert_eq!(nodes(&node(1)[1..]), None, "half a node");
        assert_eq!(nodes(&node(1).repeat(40)), Some(NODES_MAX));
        assert!(of(&[id(), (b"nodes", b"i1e".to_vec())]).is_none());
    }

    #[test]
    fn only_an_answer_to_this_question_is_one() {
        let k = item(7).k;
        let good = reply(&[id()]);
        assert!(read(&good, &TX, &k).is_some());
        assert!(read(&good, b"abce", &k).is_none());
        for n in 0..good.len() {
            assert!(read(&good[..n], &TX, &k).is_none(), "cut at {n}");
        }
        assert!(read(&[&good[..], b"x"].concat(), &TX, &k).is_none());
        assert!(read(&get(&ID, &ID, &TX), &TX, &k).is_none(), "a question");
        let error = |e: &str| read(format!("d1:e{e}1:t4:abcd1:y1:ee").as_bytes(), &TX, &k);
        let older = error("li302e3:olde").unwrap();
        assert_eq!((older.seen, older.what), (None, What::Error(OLDER)));
        for bad in ["le", "l3:olde", "i302e"] {
            assert!(error(bad).is_none(), "{bad}");
        }
        // as long as may be, and one byte more
        let long = |n: usize| {
            let rest = reply(&[id(), (b"x", written(&vec![0; 1000]))]).len() - 1000;
            reply(&[id(), (b"x", written(&vec![0; n - rest]))])
        };
        let (may, not) = (long(PACKET_MAX), long(PACKET_MAX + 1));
        assert_eq!((may.len(), not.len()), (PACKET_MAX, PACKET_MAX + 1));
        assert!(read(&may, &TX, &k).is_some() && read(&not, &TX, &k).is_none());
        // `ip` in another form says nothing, and spoils nothing
        let v6 = b"d2:ip3:abc1:rd2:id20:AAAAAAAAAAAAAAAAAAAAe1:t4:abcd1:y1:re";
        assert_eq!(read(v6, &TX, &k).unwrap().seen, None);
    }

    /// The table of BEP 42: an address, the random last byte, and the first bytes of its ids.
    #[test]
    fn ids_fit_their_address() {
        assert_eq!(crc32c(b"123456789"), 0xE306_9283);
        for (ip, last, want) in [
            ([124, 31, 75, 21], 1, [0x5f, 0xbf, 0xbf]),
            ([21, 75, 31, 124], 86, [0x5a, 0x3c, 0xe9]),
            ([65, 23, 51, 170], 22, [0xa5, 0xd4, 0x32]),
            ([84, 124, 73, 14], 65, [0x1b, 0x03, 0x21]),
            ([43, 213, 53, 83], 90, [0xe5, 0x6f, 0x6c]),
        ] {
            let mut random = [0xffu8; 20];
            (random[2], random[19]) = (want[2], last);
            let id = id_for(ip.into(), random);
            assert_eq!((&id[..3], id[19]), (&want[..], last), "{ip:?}");
            assert!(id_fits(&id, ip.into()) && !id_fits(&id, [96, 0, 0, 1].into()));
            assert_eq!(id[3..], random[3..]);
        }
    }

    #[test]
    fn the_outside_address_is_what_most_nodes_say_and_at_least_three() {
        let at = |s: &str| s.parse::<SocketAddrV4>().unwrap();
        let of = |said: &[&str]| {
            let mut v = Votes::default();
            for (i, s) in said.iter().enumerate() {
                v.add(SocketAddrV4::new([96, 0, 1, i as u8].into(), 1), at(s));
            }
            v.outside()
        };
        let (a, b) = ("96.0.0.9:5000", "96.0.0.8:5000");
        let is = |port| {
            Some(Outside {
                ip: [96, 0, 0, 9].into(),
                port,
            })
        };
        assert_eq!(of(&[a, a]), None);
        assert_eq!(of(&[a, a, a]), is(Some(5000)));
        assert_eq!(of(&[a, a, a, b, b]), is(Some(5000)));
        assert_eq!(of(&[a, a, a, b, b, b]), None, "half is not most");
        // a port for each that is asked
        assert_eq!(of(&["96.0.0.9:1", "96.0.0.9:2", "96.0.0.9:3"]), is(None));
        // never one that cannot be seen from outside
        for no in [
            "192.168.1.9:5000",
            "127.0.0.1:5000",
            "100.64.0.9:5000",
            "96.0.0.9:0",
        ] {
            assert_eq!(of(&[no, no, no]), None, "{no}");
        }
        // one voice for each, and the newest ones count
        let mut v = Votes::default();
        for _ in 0..5 {
            v.add(at("96.0.1.1:1"), at(a));
        }
        assert_eq!(v.outside(), None);
        for i in 0..VOTES_MAX as u8 {
            v.add(SocketAddrV4::new([96, 0, 2, i].into(), 1), at(b));
        }
        assert_eq!(
            (v.0.len(), v.outside().unwrap().ip),
            (VOTES_MAX, *at(b).ip())
        );
    }
}
