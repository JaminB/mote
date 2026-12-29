// Names under a VPN hold: asked by Mote itself, through the chosen connection and nowhere else. The system's own lookup
// goes by any adapter it likes, whatever a socket is tied to.
//
// IPv4 addresses only, as everything under a hold.

use super::bound;
use super::sample_poll;
use super::watch::Adapter;
use super::way::{Pass, Way};
use crate::netguard::v4_public;
use std::future::Future;
use std::io::{Error, ErrorKind, Result};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{watch, OwnedSemaphorePermit};

/// How long one server has for its answer.
const TRY: Duration = Duration::from_secs(2);
/// And all of them together, each asked twice. The engine waits for as long as this takes.
const ALL: Duration = Duration::from_secs(10);
/// So many addresses of a name are used.
const MOST: usize = 16;

/// Who answers for names through the connection.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Names {
    /// The servers the system has for this very connection.
    Adapter,
    /// Another one the system knows, reached through it.
    SystemThroughIt,
    None,
}

impl Names {
    pub fn word(self) -> &'static str {
        match self {
            Names::Adapter => "adapter",
            Names::SystemThroughIt => "system-through-it",
            Names::None => "none",
        }
    }
}

/// What is known of the servers. One for the gate and the engine.
#[derive(Debug, Default)]
pub struct Dns(Mutex<Last>);

#[derive(Debug, Default)]
struct Last {
    /// Asked first the next time: others may never answer, and each of them costs `TRY`.
    good: Option<Ipv4Addr>,
    /// `None` before the first lookup.
    found: Option<Names>,
}

impl Dns {
    pub fn found(&self) -> Option<Names> {
        self.0.lock().unwrap().found
    }

    /// The IPv4 addresses of `name`, unchecked. Never an answer of the system's own lookup.
    pub async fn lookup(
        &self,
        _place: OwnedSemaphorePermit,
        a: &Adapter,
        name: &str,
    ) -> Result<Vec<Ipv4Addr>> {
        let q = question(rand::random(), name).ok_or(ErrorKind::InvalidInput)?;
        // read at each lookup: VPN programs change them as they connect
        let known = bound::on_thread(sample_poll::name_servers).await;
        let index = bound::here(a).await?.index;
        let good = self.0.lock().unwrap().good;
        let servers = order(&known.unwrap_or_default(), index, good);
        let asked = async {
            for (server, own) in servers.iter().chain(&servers) {
                match ask(a, SocketAddr::new((*server).into(), 53), &q).await {
                    Ok(got) => return Some((*server, *own, got)),
                    Err(_) => continue,
                }
            }
            None
        };
        let got = tokio::time::timeout(ALL, asked).await.ok().flatten();
        let mut last = self.0.lock().unwrap();
        let Some((server, own, addrs)) = got else {
            (last.good, last.found) = (None, Some(Names::None));
            return Err(ErrorKind::TimedOut.into());
        };
        last.good = Some(server);
        last.found = Some(if own {
            Names::Adapter
        } else {
            Names::SystemThroughIt
        });
        match addrs.is_empty() {
            true => Err(ErrorKind::NotFound.into()),
            false => Ok(addrs),
        }
    }
}

/// Whom to ask, and whether it is the connection's own: `good` first, then its own servers, then the others. Never one
/// on this computer: that is the system's lookup again, and a tied socket does not reach it. `known`: with the number
/// of its adapter, 0 when the system does not say.
fn order(known: &[(u32, Ipv4Addr)], index: u32, good: Option<Ipv4Addr>) -> Vec<(Ipv4Addr, bool)> {
    let own = |a: Ipv4Addr| known.iter().any(|(i, k)| *i == index && *k == a);
    let mut out: Vec<(Ipv4Addr, bool)> = vec![];
    for (_, a) in known {
        let usable = !a.is_loopback() && !a.is_unspecified() && !a.is_multicast();
        if usable && !a.is_broadcast() && !out.iter().any(|(o, _)| o == a) {
            out.push((*a, own(*a)));
        }
    }
    out.sort_by_key(|(a, own)| (Some(*a) != good, !own));
    out
}

/// One server, by UDP, and by TCP when the answer did not fit. No addresses: it says that the name has none.
async fn ask(a: &Adapter, server: SocketAddr, q: &[u8]) -> Result<Vec<Ipv4Addr>> {
    let said = tokio::time::timeout(TRY, by_udp(a, server, q)).await??;
    let said = match said {
        Said::Short => tokio::time::timeout(TRY, by_tcp(a, server, q)).await??,
        s => s,
    };
    match said {
        Said::Addrs(v) => Ok(v),
        Said::Short | Said::Refused => Err(ErrorKind::ConnectionRefused.into()),
    }
}

async fn by_udp(a: &Adapter, server: SocketAddr, q: &[u8]) -> Result<Said> {
    let s = bound::udp(a).await?;
    // so nobody else's datagram is taken
    s.connect(server).await?;
    s.send(q).await?;
    let mut buf = [0; 1500];
    loop {
        let n = s.recv(&mut buf).await?;
        if let Some(said) = answer(q, &buf[..n]) {
            return Ok(said);
        }
    }
}

async fn by_tcp(a: &Adapter, server: SocketAddr, q: &[u8]) -> Result<Said> {
    let mut s = bound::tcp(a, server).await?;
    let mut m = (q.len() as u16).to_be_bytes().to_vec();
    m.extend(q);
    s.write_all(&m).await?;
    let mut buf = vec![0; s.read_u16().await?.into()];
    s.read_exact(&mut buf).await?;
    answer(q, &buf).ok_or(Error::from(ErrorKind::InvalidData))
}

// ---- the messages ----

/// For the IPv4 addresses of `name`. `None`: it is no name.
fn question(id: u16, name: &str) -> Option<Vec<u8>> {
    let name = name.strip_suffix('.').unwrap_or(name);
    if name.len() > 253 {
        return None;
    }
    let [a, b] = id.to_be_bytes();
    // one question, and the server is to ask further itself
    let mut q = vec![a, b, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0];
    for label in name.split('.') {
        let ok = (1..=63).contains(&label.len()) && label.bytes().all(|b| b.is_ascii_graphic());
        q.push(ok.then_some(label.len() as u8)?);
        q.extend(label.as_bytes());
    }
    q.extend([0, 0, 1, 0, 1]);
    Some(q)
}

#[derive(Debug, PartialEq)]
enum Said {
    /// None of them: the name has none.
    Addrs(Vec<Ipv4Addr>),
    /// The rest did not fit.
    Short,
    /// Another server may know.
    Refused,
}

/// `None`: no answer to this question, so the wait goes on.
///
/// Whose address a record gives is not read: a server that would lie can as well lie about the name itself. So no name
/// in it is ever followed, only stepped over.
fn answer(q: &[u8], r: &[u8]) -> Option<Said> {
    let same = r.get(12..q.len())?.eq_ignore_ascii_case(&q[12..]);
    let is_answer = r[2] & 0xf8 == 0x80;
    if !same || r[..2] != q[..2] || !is_answer || r[4..6] != [0, 1] {
        return None;
    }
    if r[2] & 2 != 0 {
        return Some(Said::Short);
    }
    Some(match r[3] & 15 {
        0 => records(r, q.len()).map_or(Said::Refused, Said::Addrs),
        3 => Said::Addrs(vec![]),
        _ => Said::Refused,
    })
}

/// `at`: behind the question. `None`: it is broken.
fn records(r: &[u8], mut at: usize) -> Option<Vec<Ipv4Addr>> {
    let mut out = vec![];
    for _ in 0..u16::from_be_bytes([r[6], r[7]]) {
        at = behind_name(r, at)?;
        let head = r.get(at..at + 10)?;
        let len = usize::from(u16::from_be_bytes([head[8], head[9]]));
        let data = r.get(at + 10..at + 10 + len)?;
        if let ([0, 1, 0, 1], Ok(a)) = (&head[..4], <[u8; 4]>::try_from(data)) {
            if out.len() < MOST {
                out.push(a.into());
            }
        }
        at += 10 + len;
    }
    Some(out)
}

fn behind_name(r: &[u8], mut at: usize) -> Option<usize> {
    loop {
        match *r.get(at)? {
            0 => return Some(at + 1),
            // the rest of it stands elsewhere
            n if n & 0xc0 == 0xc0 => return Some(at + 2),
            n if n & 0xc0 == 0 => at += 1 + usize::from(n),
            _ => return None,
        }
    }
}

// ---- for the engine ----

/// The engine's own names (trackers, the DHT's first nodes), under the way that holds.
#[derive(Debug)]
pub struct Resolver {
    state: Watched,
    dns: Arc<Dns>,
}

/// A way has no `Debug`, and the engine wants one of its resolver.
struct Watched(watch::Receiver<Pass>);

impl std::fmt::Debug for Watched {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("the gate")
    }
}

impl Resolver {
    pub fn new(state: watch::Receiver<Pass>, dns: Arc<Dns>) -> Resolver {
        Resolver {
            state: Watched(state),
            dns,
        }
    }
}

/// What the engine may be told of a name: it uses the addresses as they are.
fn usable(all: Vec<Ipv4Addr>) -> Vec<IpAddr> {
    all.into_iter()
        .filter(|a| v4_public(*a))
        .map(IpAddr::V4)
        .collect()
}

impl librqbit::Resolve for Resolver {
    fn resolve(
        &self,
        name: &str,
    ) -> std::pin::Pin<Box<dyn Future<Output = Result<Vec<IpAddr>>> + Send>> {
        let (mut state, dns, name) = (self.state.0.clone(), self.dns.clone(), name.to_string());
        Box::pin(async move {
            let way = state.borrow_and_update().way.clone();
            // no other session is given this resolver
            let Way::Bound(a) = way else {
                return Err(ErrorKind::NotConnected.into());
            };
            let asked = async {
                let place = super::names::places().acquire_owned().await;
                let place = place.map_err(|_| ErrorKind::NotConnected)?;
                dns.lookup(place, &a, &name).await
            };
            let got = tokio::select! {
                biased;
                _ = state.changed() => Err(ErrorKind::NotConnected.into()),
                r = asked => r,
            };
            let got = usable(got?);
            match got.is_empty() {
                true => Err(ErrorKind::NotFound.into()),
                false => Ok(got),
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An answer to `q`, with these records.
    fn reply(q: &[u8], flags: [u8; 2], records: &[&[u8]]) -> Vec<u8> {
        let mut r = q.to_vec();
        (r[2], r[3]) = (0x80 | flags[0], flags[1]);
        r[7] = records.len() as u8;
        r.extend(records.concat());
        r
    }

    /// Named by a pointer to the question, as servers do.
    fn a(ip: [u8; 4]) -> Vec<u8> {
        let mut r = vec![0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4];
        r.extend(ip);
        r
    }

    const CNAME: &[u8] = &[0xc0, 12, 0, 5, 0, 1, 0, 0, 0, 60, 0, 3, 1, b'b', 0];

    fn q() -> Vec<u8> {
        question(0x1234, "tracker.example").unwrap()
    }

    #[test]
    fn a_question_is_built_and_only_for_a_name() {
        let mut want = vec![0x12, 0x34, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0];
        want.extend(b"\x07tracker\x07example\0\0\x01\0\x01");
        assert_eq!(q(), want);
        assert_eq!(question(0x1234, "tracker.example."), Some(want));
        assert!(question(1, &"a".repeat(63)).is_some());
        let long = [&"a".repeat(63)[..]; 4].join(".");
        for bad in [
            "",
            ".",
            "a..b",
            ".a",
            "a b",
            "\u{e4}.example",
            &"a".repeat(64),
            &long,
        ] {
            assert_eq!(question(1, bad), None, "{bad}");
        }
    }

    #[test]
    fn addresses_are_read_past_other_records() {
        let q = q();
        let got = answer(
            &q,
            &reply(&q, [1, 0], &[CNAME, &a([192, 0, 2, 1]), &a([192, 0, 2, 2])]),
        );
        let want = vec![Ipv4Addr::new(192, 0, 2, 1), Ipv4Addr::new(192, 0, 2, 2)];
        assert_eq!(got, Some(Said::Addrs(want)));
        // a server may write the name in other letters
        let mut r = reply(&q, [0, 0], &[&a([192, 0, 2, 1])]);
        r[13] = b'T';
        assert!(matches!(answer(&q, &r), Some(Said::Addrs(v)) if v.len() == 1));
        let many = vec![a([192, 0, 2, 1]); 40];
        let many: Vec<&[u8]> = many.iter().map(|r| &r[..]).collect();
        assert!(
            matches!(answer(&q, &reply(&q, [0, 0], &many)), Some(Said::Addrs(v)) if v.len() == MOST)
        );
    }

    #[test]
    fn an_answer_that_says_no_is_told_from_one_that_does_not_know() {
        let q = q();
        let said = |flags| answer(&q, &reply(&q, flags, &[]));
        assert_eq!(said([0, 3]), Some(Said::Addrs(vec![])), "no such name");
        assert_eq!(said([0, 0]), Some(Said::Addrs(vec![])), "none of IPv4");
        assert_eq!(said([2, 0]), Some(Said::Short));
        for code in [1, 2, 4, 5] {
            assert_eq!(said([0, code]), Some(Said::Refused));
        }
    }

    #[test]
    fn what_answers_another_question_is_not_taken() {
        let q = q();
        let good = reply(&q, [0, 0], &[&a([192, 0, 2, 1])]);
        assert!(answer(&q, &good).is_some());
        // the id, not an answer, another kind, no question in it, another name, another type
        for (at, b) in [
            (0, 9),
            (2, 0),
            (2, 0x88),
            (5, 0),
            (14, b'x'),
            (q.len() - 3, 28),
        ] {
            let mut r = good.clone();
            r[at] = b;
            assert_eq!(answer(&q, &r), None, "{at}");
        }
        for n in 0..q.len() {
            assert_eq!(answer(&q, &good[..n]), None, "{n}");
        }
    }

    #[test]
    fn a_broken_answer_is_refused_and_never_followed() {
        let q = q();
        let good = reply(&q, [0, 0], &[CNAME, &a([192, 0, 2, 1])]);
        for n in q.len()..good.len() {
            assert_eq!(answer(&q, &good[..n]), Some(Said::Refused), "{n}");
        }
        // a name that points at itself, one with a length no name has, a length past the end
        let itself = [0xc0, q.len() as u8, 0, 5, 0, 1, 0, 0, 0, 0, 0, 0];
        assert_eq!(
            answer(&q, &reply(&q, [0, 0], &[&itself])),
            Some(Said::Addrs(vec![]))
        );
        for bad in [
            &[0x80, 0][..],
            &[63, 1],
            &[0, 0, 1, 0, 1, 0, 0, 0, 0, 0xff, 0xff, 1],
        ] {
            assert_eq!(answer(&q, &reply(&q, [0, 0], &[bad])), Some(Said::Refused));
        }
        // more records than it has
        let mut r = good.clone();
        r[6] = 0xff;
        assert_eq!(answer(&q, &r), Some(Said::Refused));
        // an address of another length, or of another class
        let odd = [0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 0, 0, 2, 1, 2];
        let class = [0xc0, 12, 0, 1, 0, 3, 0, 0, 0, 0, 0, 4, 1, 2, 3, 4];
        for r in [&odd[..], &class] {
            assert_eq!(
                answer(&q, &reply(&q, [0, 0], &[r])),
                Some(Said::Addrs(vec![]))
            );
        }
    }

    #[test]
    fn the_adapters_resolver_is_asked_first_and_a_loopback_one_never() {
        let ip = |n| Ipv4Addr::new(192, 0, 2, n);
        let known = [
            (0, Ipv4Addr::new(127, 0, 0, 53)),
            (3, ip(1)),
            (7, ip(2)),
            (7, Ipv4Addr::UNSPECIFIED),
            (3, ip(2)),
            (3, ip(3)),
        ];
        let of = |good| order(&known, 7, good);
        assert_eq!(of(None), [(ip(2), true), (ip(1), false), (ip(3), false)]);
        assert_eq!(of(Some(ip(3)))[0], (ip(3), false), "the one that answered");
        assert_eq!(of(Some(ip(9))), of(None), "one that is gone");
        assert!(order(&known[..1], 7, None).is_empty());
        assert!(order(&[], 7, Some(ip(1))).is_empty());
    }

    #[test]
    fn the_engine_is_told_of_public_addresses_only() {
        let ip = Ipv4Addr::new;
        let all = vec![
            ip(10, 0, 0, 1),
            ip(127, 0, 0, 1),
            ip(9, 9, 9, 9),
            ip(192, 168, 1, 1),
        ];
        assert_eq!(usable(all), [IpAddr::V4(ip(9, 9, 9, 9))]);
    }

    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    #[tokio::test]
    async fn a_question_leaves_tied_and_by_tcp_when_the_answer_was_cut_short() {
        use tokio::net::{TcpListener, UdpSocket};
        let on = bound::tests::loopback();
        let tcp = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = tcp.local_addr().unwrap();
        let Ok(udp) = UdpSocket::bind(at).await else {
            return; // another program has that port for UDP
        };
        let q = q();
        let serve = async {
            let mut b = [0; 512];
            // first one that is not meant, then the answer
            let (n, from) = udp.recv_from(&mut b).await.unwrap();
            assert_eq!((&b[..n], from.ip()), (&q[..], on.v4.into()));
            let mut wrong = reply(&q, [0, 0], &[&a([192, 0, 2, 9])]);
            wrong[0] ^= 1;
            udp.send_to(&wrong, from).await.unwrap();
            let r = reply(&q, [0, 0], &[&a([192, 0, 2, 1])]);
            udp.send_to(&r, from).await.unwrap();
            // cut short: asked again by TCP
            let (_, from) = udp.recv_from(&mut b).await.unwrap();
            udp.send_to(&reply(&q, [2, 0], &[]), from).await.unwrap();
            let (mut s, _) = tcp.accept().await.unwrap();
            let n = usize::from(s.read_u16().await.unwrap());
            s.read_exact(&mut b[..n]).await.unwrap();
            assert_eq!(&b[..n], &q[..]);
            let r = reply(&q, [0, 0], &[&a([192, 0, 2, 2])]);
            s.write_u16(r.len() as u16).await.unwrap();
            s.write_all(&r).await.unwrap();
        };
        let asks = async {
            let one = ask(&on, at, &q).await.unwrap();
            (one, ask(&on, at, &q).await.unwrap())
        };
        let ((), (one, two)) = tokio::join!(serve, asks);
        assert_eq!(one, [Ipv4Addr::new(192, 0, 2, 1)]);
        assert_eq!(two, [Ipv4Addr::new(192, 0, 2, 2)]);
    }
}
