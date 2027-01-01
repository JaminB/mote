//! The network side of the notes between linked Motes (#422): looks an item up in the BitTorrent DHT and stores one there,
//! as a node that only asks (BEP 43). One UDP socket, which the gate makes for `Purpose::Note`: through a held VPN and no
//! other way, and not at all while that is gone. It is asked again before every packet, and a change of the way ends what
//! is under way.
//!
//! Nothing runs between two calls, no name is looked up, and every call has its bounds: nodes, packets, time, memory.
//! No part of a running bridge calls this yet (a test in `egress/sources.rs`).

use crate::dhtwire::{self, Answer, Id, Item, Outside, Tx, Votes, What};
use crate::egress::{Gate, GateErr, Purpose};
use crate::nearby::random;
use std::{
    collections::HashSet,
    net::{SocketAddr, SocketAddrV4},
    time::Duration,
};
use tokio::{
    net::UdpSocket,
    sync::Mutex,
    time::{timeout_at, Instant},
};

/// An item is kept by so many nodes, those closest to its place.
const KEEPERS: usize = 8;
/// Questions on their way at once.
const AT_ONCE: usize = 4;
/// Nodes asked by one search. With the `KEEPERS` this is the most packets of a call: no packet is sent twice.
const ASK_MAX: usize = 48;
/// First nodes taken from the caller.
const FIRST_MAX: usize = 16;
/// Nodes remembered in one search.
const KNOWN_MAX: usize = 128;

/// Which nodes may be asked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Scope {
    /// Public addresses that are not this computer's, each of them once.
    Public,
    /// Tests only: nodes on 127.0.0.1, told apart by their ports. It does not exist in a non-test build.
    #[cfg(test)]
    TestLoopback,
}

impl Scope {
    fn bind(self) -> SocketAddr {
        match self {
            Scope::Public => ([0, 0, 0, 0], 0).into(),
            #[cfg(test)]
            Scope::TestLoopback => ([127, 0, 0, 1], 0).into(),
        }
    }

    /// No port below 1024: a stranger could name other people's servers there.
    fn may(self, a: &SocketAddrV4) -> bool {
        a.port() >= 1024
            && match self {
                Scope::Public => crate::netguard::v4_public(*a.ip()),
                #[cfg(test)]
                Scope::TestLoopback => a.ip().is_loopback(),
            }
    }

    /// Asks the system, so only of a node that is about to be asked.
    fn is_self(self, a: &SocketAddrV4) -> bool {
        match self {
            Scope::Public => crate::trackers::is_self(&(*a).into()),
            #[cfg(test)]
            Scope::TestLoopback => false,
        }
    }

    /// Whoever has one address is one node, however many ports it names.
    fn who(self, a: &SocketAddrV4) -> SocketAddrV4 {
        match self {
            Scope::Public => SocketAddrV4::new(*a.ip(), 0),
            #[cfg(test)]
            Scope::TestLoopback => *a,
        }
    }
}

// ---- who is asked next ----

#[derive(Clone, Debug, PartialEq, Eq)]
enum State {
    New,
    Asked,
    /// With the token for a `put`.
    Answered(Option<Vec<u8>>),
    Failed,
}

struct Node {
    /// `None`: a first node, which has not said it yet.
    id: Option<Id>,
    at: SocketAddrV4,
    state: State,
}

/// One search for the nodes closest to a place. Pure.
struct Search {
    target: Id,
    scope: Scope,
    /// The closest first; those without an id last.
    nodes: Vec<Node>,
    asked: HashSet<SocketAddrV4>,
}

impl Search {
    fn new(target: Id, scope: Scope, first: &[SocketAddrV4]) -> Search {
        let mut s = Search {
            target,
            scope,
            nodes: vec![],
            asked: HashSet::new(),
        };
        for a in first.iter().filter(|a| scope.may(a)).take(FIRST_MAX) {
            s.hear(None, *a);
        }
        s
    }

    fn hear(&mut self, id: Option<Id>, at: SocketAddrV4) {
        let had = |n: &Node| n.at == at && (n.id == id || n.state != State::New);
        if self.scope.may(&at) && !self.nodes.iter().any(had) {
            let state = State::New;
            self.nodes.push(Node { id, at, state });
        }
    }

    fn sort(&mut self) {
        let target = self.target;
        let far = |id: Id| -> Id { std::array::from_fn(|i| id[i] ^ target[i]) };
        self.nodes
            .sort_by_key(|n| n.id.map_or((true, [0; 20]), |id| (false, far(id))));
        self.nodes.truncate(KNOWN_MAX);
    }

    /// `None`: nobody, until another answer comes; and when none is awaited the search is over.
    fn next(&mut self) -> Option<SocketAddrV4> {
        let mut closer = 0;
        for n in &mut self.nodes {
            match n.state {
                State::Failed => continue,
                State::New => {}
                _ => {
                    closer += 1;
                    continue;
                }
            }
            if closer >= KEEPERS || self.asked.len() >= ASK_MAX {
                return None;
            }
            if self.asked.insert(self.scope.who(&n.at)) {
                n.state = State::Asked;
                return Some(n.at);
            }
            n.state = State::Failed;
        }
        None
    }

    fn failed(&mut self, at: SocketAddrV4) {
        let its = |n: &&mut Node| n.at == at && n.state == State::Asked;
        if let Some(n) = self.nodes.iter_mut().find(its) {
            n.state = State::Failed;
        }
    }

    /// `id`: its own word, which counts, and not what another said of it.
    fn answered(&mut self, at: SocketAddrV4, r: dhtwire::Reply) {
        let is = |n: &Node| matches!(n.state, State::Answered(_));
        if self.nodes.iter().any(|n| is(n) && n.id == Some(r.id)) {
            return self.failed(at); // two of one id
        }
        let its = |n: &&mut Node| n.at == at && n.state == State::Asked;
        if let Some(n) = self.nodes.iter_mut().find(its) {
            (n.id, n.state) = (Some(r.id), State::Answered(r.token));
        }
        for (id, at) in r.nodes {
            self.hear(Some(id), at);
        }
        self.sort();
    }

    /// The closest ones that answered and may be given an item, with their tokens.
    fn keepers(&self) -> Vec<(SocketAddrV4, Vec<u8>)> {
        let may = |n: &Node| match &n.state {
            State::Answered(Some(t)) => Some((n.at, t.clone())),
            _ => None,
        };
        self.nodes.iter().filter_map(may).take(KEEPERS).collect()
    }

    fn answers(&self) -> usize {
        let is = |n: &&Node| matches!(n.state, State::Answered(_));
        self.nodes.iter().filter(is).count()
    }
}

// ---- the socket ----

/// Why there is no answer.
#[derive(Debug, PartialEq, Eq)]
pub enum No {
    /// No way for a note now, or it changed meanwhile.
    Gate(GateErr),
    /// No node answered, or none takes an item.
    Nobody,
    /// A node has one with this number, which is not below ours: the next one goes above it.
    Newer(i64),
    /// Not a signed item, or no random numbers.
    Bad,
}

impl From<GateErr> for No {
    fn from(e: GateErr) -> No {
        No::Gate(e)
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct Found {
    /// The newest one of all nodes, signed by the key asked for.
    pub item: Option<Item>,
    /// Nodes that answered.
    pub answers: usize,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Stored {
    /// Nodes that took it, of those it was given to.
    pub on: usize,
    pub of: usize,
}

#[derive(Clone, Copy)]
struct Times {
    /// For one answer.
    answer: Duration,
    /// For a search.
    search: Duration,
}

const TIMES: Times = Times {
    answer: Duration::from_secs(2),
    search: Duration::from_secs(15),
};

/// All that is known under one number of the gate. Another way gets a new socket and a new id, so that no node can put the
/// two addresses together by them.
struct Live {
    n: u64,
    sock: UdpSocket,
    id: Id,
    scope: Scope,
    votes: Votes,
}

/// A question on its way.
struct Asked {
    tx: Tx,
    to: SocketAddrV4,
    due: Instant,
}

enum Heard {
    Answer(SocketAddrV4, Box<Answer>),
    Silent(SocketAddrV4),
    /// Nothing is awaited any more, or the time is up.
    Over,
}

impl Live {
    /// `false`: the system did not take it.
    async fn say(&self, gate: &Gate, packet: &[u8], to: SocketAddrV4) -> Result<bool, No> {
        if gate.now().n != self.n {
            return Err(GateErr::Changed.into());
        }
        Ok(self.sock.send_to(packet, to).await.is_ok())
    }

    /// An answer counts from the address that was asked, and once.
    async fn hear(&mut self, asked: &mut Vec<Asked>, until: Instant, key: &[u8; 32]) -> Heard {
        let mut buf = [0u8; dhtwire::PACKET_MAX + 1];
        loop {
            let now = Instant::now();
            let first = (0..asked.len()).min_by_key(|i| asked[*i].due);
            let Some(first) = first.filter(|_| now < until) else {
                return Heard::Over;
            };
            let due = asked[first].due;
            if now >= due {
                return Heard::Silent(asked.swap_remove(first).to);
            }
            let (n, from) = match timeout_at(due.min(until), self.sock.recv_from(&mut buf)).await {
                Err(_) => continue,
                Ok(Ok((n, SocketAddr::V4(from)))) => (n, from),
                Ok(Ok(_)) => continue,
                // Windows says here that an earlier packet reached no port
                Ok(Err(e)) if e.kind() == std::io::ErrorKind::ConnectionReset => continue,
                Ok(Err(_)) => {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                    continue;
                }
            };
            let Some(i) = asked.iter().position(|a| a.to == from) else {
                continue;
            };
            if let Some(a) = dhtwire::read(&buf[..n], &asked[i].tx, key) {
                asked.swap_remove(i);
                if let Some(seen) = a.seen {
                    self.votes.add(self.scope.who(&from), seen);
                }
                return Heard::Answer(from, Box::new(a));
            }
        }
    }
}

pub struct Dht {
    gate: Gate,
    scope: Scope,
    times: Times,
    /// Held for a whole call: one at a time.
    live: Mutex<Option<Live>>,
}

impl Dht {
    /// Opens nothing yet.
    pub fn new(gate: Gate) -> Dht {
        Dht {
            gate,
            scope: Scope::Public,
            times: TIMES,
            live: Mutex::default(),
        }
    }

    /// Where the nodes see the socket, when enough of them have said the same. Behind a VPN this is the VPN's address: there
    /// is no other way to them.
    pub async fn outside(&self) -> Option<Outside> {
        let live = self.live.lock().await;
        let now = |l: &&Live| l.n == self.gate.now().n;
        live.as_ref().filter(now)?.votes.outside()
    }

    /// The newest item of `key`. `first`: nodes to begin with, such as the engine knows.
    pub async fn get(&self, key: &[u8; 32], first: &[SocketAddrV4]) -> Result<Found, No> {
        let work = async {
            let mut live = self.live.lock().await;
            let live = self.ready(&mut live).await?;
            let (s, item) = self.search(live, key, first).await?;
            match s.answers() {
                0 => Err(No::Nobody),
                answers => Ok(Found { item, answers }),
            }
        };
        self.gate.run(Purpose::Note, work).await?
    }

    /// Stores it at the nodes closest to its place. The same item once more keeps it there; another one needs a higher number
    /// than any node has, else nothing is sent to be stored.
    pub async fn put(&self, item: &Item, first: &[SocketAddrV4]) -> Result<Stored, No> {
        if !item.good() {
            return Err(No::Bad);
        }
        let work = async {
            let mut live = self.live.lock().await;
            let live = self.ready(&mut live).await?;
            let (s, had) = self.search(live, &item.k, first).await?;
            if let Some(h) = had.filter(|h| h.seq > item.seq || (h.seq == item.seq && h != item)) {
                return Err(No::Newer(h.seq));
            }
            self.store(live, item, s.keepers()).await
        };
        self.gate.run(Purpose::Note, work).await?
    }

    /// The socket of the way that holds now, with an id that fits the address the nodes see.
    async fn ready<'a>(&self, live: &'a mut Option<Live>) -> Result<&'a mut Live, No> {
        let bits = || random::<20>().map_err(|_| No::Bad);
        let now = self.gate.now().n;
        let l = match live.take().filter(|l| l.n == now) {
            Some(l) => live.insert(l),
            None => {
                let (n, sock) = self.gate.udp(self.scope.bind(), Purpose::Note).await?;
                live.insert(Live {
                    n,
                    sock,
                    id: bits()?,
                    scope: self.scope,
                    votes: Votes::default(),
                })
            }
        };
        if let Some(o) = l.votes.outside() {
            if !dhtwire::id_fits(&l.id, o.ip) {
                l.id = dhtwire::id_for(o.ip, bits()?);
            }
        }
        Ok(l)
    }

    async fn search(
        &self,
        live: &mut Live,
        key: &[u8; 32],
        first: &[SocketAddrV4],
    ) -> Result<(Search, Option<Item>), No> {
        let until = Instant::now() + self.times.search;
        let target = dhtwire::sha1(key);
        let mut s = Search::new(target, self.scope, first);
        let mut newest: Option<Item> = None;
        let mut asked = vec![];
        loop {
            while asked.len() < AT_ONCE {
                let Some(to) = s.next() else { break };
                let tx: Tx = random().map_err(|_| No::Bad)?;
                let packet = dhtwire::get(&live.id, &target, &tx);
                if self.scope.is_self(&to) || !live.say(&self.gate, &packet, to).await? {
                    s.failed(to);
                    continue;
                }
                let due = Instant::now() + self.times.answer;
                asked.push(Asked { tx, to, due });
            }
            match live.hear(&mut asked, until, key).await {
                Heard::Over => return Ok((s, newest)),
                Heard::Silent(to) => s.failed(to),
                Heard::Answer(from, a) => match a.what {
                    What::Error(_) => s.failed(from),
                    What::Reply(mut r) => {
                        let seq = newest.as_ref().map_or(-1, |i| i.seq);
                        newest = r.item.take().filter(|i| i.seq > seq).or(newest);
                        s.answered(from, r);
                    }
                },
            }
        }
    }

    async fn store(
        &self,
        live: &mut Live,
        item: &Item,
        to: Vec<(SocketAddrV4, Vec<u8>)>,
    ) -> Result<Stored, No> {
        let due = Instant::now() + self.times.answer;
        let (of, mut on) = (to.len(), 0);
        let mut asked = vec![];
        for (to, token) in to {
            let tx: Tx = random().map_err(|_| No::Bad)?;
            let packet = dhtwire::put(&live.id, item, &token, &tx);
            if live.say(&self.gate, &packet, to).await? {
                asked.push(Asked { tx, to, due });
            }
        }
        let mut older = false;
        loop {
            match live.hear(&mut asked, due, &item.k).await {
                Heard::Over => break,
                Heard::Silent(_) => {}
                Heard::Answer(_, a) => match a.what {
                    What::Reply(_) => on += 1,
                    What::Error(e) => older |= e == dhtwire::OLDER,
                },
            }
        }
        match on {
            // its number is not told; the next search finds it
            0 if older => Err(No::Newer(item.seq)),
            0 => Err(No::Nobody),
            on => Ok(Stored { on, of }),
        }
    }
}

#[cfg(all(test, any(windows, target_os = "linux", target_os = "macos")))]
mod tests {
    //! Against nodes made here on 127.0.0.1 (`Scope::TestLoopback`), with a gate that is held to the loopback adapter as
    //! to a VPN. Never the real DHT.
    use super::*;
    use crate::dhtnote::{self, Body, Have, Keys, Note, Side, Slot};
    use crate::dhtwire::{sha1, written};
    use crate::egress::Place;
    use aws_lc_rs::signature::Ed25519KeyPair;
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex as Plain};

    fn at(s: &str) -> SocketAddrV4 {
        s.parse().unwrap()
    }

    fn reply(id: u8, token: Option<&[u8]>, nodes: &[(u8, &str)]) -> dhtwire::Reply {
        dhtwire::Reply {
            id: [id; 20],
            token: token.map(<[u8]>::to_vec),
            nodes: nodes.iter().map(|(n, a)| ([*n; 20], at(a))).collect(),
            item: None,
        }
    }

    // ---- who is asked ----

    #[test]
    fn only_public_nodes_at_usual_ports_are_asked() {
        let first = [
            "96.0.0.1:6881",
            "96.0.0.2:1024",
            "96.0.0.3:1023",
            "96.0.0.4:53",
            "192.168.1.2:6881",
            "10.0.0.2:6881",
            "127.0.0.1:6881",
            "100.64.0.2:6881",
            "169.254.0.2:6881",
            "224.0.0.2:6881",
            "0.0.0.0:6881",
        ];
        let mut s = Search::new([0; 20], Scope::Public, &first.map(at));
        assert_eq!(s.next(), Some(at(first[0])));
        // the same rule for those that a node names
        let named = [(1, first[1]), (2, first[2]), (3, first[4]), (4, first[6])];
        s.answered(at(first[0]), reply(9, None, &named));
        assert_eq!((s.next(), s.next()), (Some(at(first[1])), None));
    }

    #[test]
    fn one_address_is_asked_once_and_an_id_counts_once() {
        let first = ["96.0.0.1:2000", "96.0.0.1:3000", "96.0.0.2:2000"];
        let mut s = Search::new([0; 20], Scope::Public, &first.map(at));
        assert_eq!(s.next(), Some(at(first[0])));
        assert_eq!((s.next(), s.next()), (Some(at(first[2])), None));
        s.answered(at(first[0]), reply(5, Some(b"a"), &[]));
        s.answered(at(first[2]), reply(5, Some(b"b"), &[]));
        assert_eq!(s.keepers(), [(at(first[0]), b"a".to_vec())]);
        assert_eq!(s.answers(), 1);
    }

    #[test]
    fn the_search_goes_closer_and_ends_when_the_closest_have_answered() {
        let near = |n: u8| format!("96.0.1.{n}:2000");
        let mut s = Search::new([0; 20], Scope::Public, &[at("96.0.0.1:2000")]);
        let to = s.next().unwrap();
        // told out of order, twenty of them
        let names: Vec<String> = (1..=16).rev().map(near).collect();
        let nodes: Vec<(u8, &str)> = (1..=16).rev().zip(names.iter().map(|s| &s[..])).collect();
        s.answered(to, reply(200, Some(b"far"), &nodes));
        for n in 1..=8 {
            let to = s.next().unwrap();
            assert_eq!(to, at(&near(n)), "the closest first");
            s.answered(to, reply(n, (n != 3).then_some(b"t"), &[]));
        }
        assert_eq!(s.next(), None, "eight closest answered");
        // one without a token keeps nothing: the next one that answered does
        let keepers: Vec<_> = s.keepers().into_iter().map(|k| k.0).collect();
        let want = [1, 2, 4, 5, 6, 7, 8].map(|n| at(&near(n)));
        assert_eq!(keepers[..7], want);
        assert_eq!(keepers[7], at("96.0.0.1:2000"));
        // one that is silent makes room for the next
        let mut s = Search::new([0; 20], Scope::Public, &[to]);
        s.next();
        s.answered(to, reply(200, None, &nodes));
        let all: Vec<_> = (0..8).map(|_| s.next().unwrap()).collect();
        assert_eq!(s.next(), None);
        s.failed(all[0]);
        assert_eq!((s.next(), s.next()), (Some(at(&near(9))), None));
    }

    /// Nodes that each name new ones, ever closer, for ever.
    #[test]
    fn a_search_that_is_led_on_ends() {
        let mut s = Search::new([0; 20], Scope::Public, &[at("96.0.0.1:2000")]);
        let mut asked = 0u32;
        while let Some(to) = s.next() {
            asked += 1;
            let mut id = [0u8; 20];
            id[..4].copy_from_slice(&(u32::MAX - asked * 100).to_be_bytes());
            let nodes = (1..=16u32).map(|i| {
                let mut id = id;
                id[..4].copy_from_slice(&(u32::MAX - asked * 100 - i).to_be_bytes());
                let ip = [96, 1, asked as u8, i as u8];
                (id, SocketAddrV4::new(ip.into(), 2000))
            });
            let r = dhtwire::Reply {
                id,
                token: None,
                nodes: nodes.collect(),
                item: None,
            };
            s.answered(to, r);
            assert!(s.nodes.len() <= KNOWN_MAX);
        }
        assert_eq!(asked as usize, ASK_MAX);
    }

    #[test]
    fn so_many_first_nodes_and_no_more() {
        let first: Vec<_> = (0..40).map(|n| at(&format!("96.0.0.{n}:2000"))).collect();
        let s = Search::new([0; 20], Scope::Public, &first);
        assert_eq!(s.nodes.len(), FIRST_MAX);
    }

    // ---- a small DHT ----

    #[derive(Clone, Copy, Debug, PartialEq)]
    enum Act {
        Good,
        Silent,
        WrongTx,
        /// Answers from another port.
        Elsewhere,
        /// An item that somebody changed.
        Forged,
        /// More than a packet may have.
        Huge,
        NoToken,
        /// "An older one than I have."
        Refuses,
    }

    struct Fake {
        at: SocketAddrV4,
        id: Id,
        act: Plain<Act>,
        item: Plain<Option<Item>>,
        /// Every packet, and where it came from.
        heard: Plain<Vec<(Vec<u8>, SocketAddr)>>,
        /// What it says in `ip`.
        says: Plain<SocketAddrV4>,
        knows: Plain<Vec<(Id, SocketAddrV4)>>,
    }

    struct Net(Vec<Arc<Fake>>);

    const SEEN: &str = "96.0.0.9:7000";

    impl Net {
        async fn new(n: u8) -> Net {
            let mut all = vec![];
            for i in 0..n {
                let sock = UdpSocket::bind("127.0.0.1:0").await.unwrap();
                let other = UdpSocket::bind("127.0.0.1:0").await.unwrap();
                let SocketAddr::V4(at) = sock.local_addr().unwrap() else {
                    unreachable!()
                };
                let f = Arc::new(Fake {
                    at,
                    id: sha1(&[i]),
                    act: Plain::new(Act::Good),
                    item: Plain::default(),
                    heard: Plain::default(),
                    says: Plain::new(self::at(SEEN)),
                    knows: Plain::default(),
                });
                all.push(f.clone());
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    while let Ok((n, from)) = sock.recv_from(&mut buf).await {
                        f.heard.lock().unwrap().push((buf[..n].to_vec(), from));
                        let act = *f.act.lock().unwrap();
                        let Some(a) = f.answer(&buf[..n], act) else {
                            continue;
                        };
                        let by = if act == Act::Elsewhere { &other } else { &sock };
                        by.send_to(&a, from).await.unwrap();
                    }
                });
            }
            let net = Net(all);
            let all: Vec<_> = net.0.iter().map(|f| (f.id, f.at)).collect();
            for f in &net.0 {
                *f.knows.lock().unwrap() = all.clone();
            }
            net
        }

        fn first(&self) -> Vec<SocketAddrV4> {
            vec![self.0[0].at]
        }

        fn packets(&self) -> usize {
            self.0.iter().map(|f| f.heard.lock().unwrap().len()).sum()
        }

        fn act(&self, act: Act) {
            for f in &self.0 {
                *f.act.lock().unwrap() = act;
            }
        }

        fn have(&self, item: &Item) -> usize {
            let has = |f: &&Arc<Fake>| f.item.lock().unwrap().as_ref() == Some(item);
            self.0.iter().filter(has).count()
        }

        /// The ids it was asked by.
        fn ids(&self) -> HashSet<Id> {
            let heard = |f: &Arc<Fake>| f.heard.lock().unwrap().clone();
            let all = self.0.iter().flat_map(heard);
            all.map(|(p, _)| p[12..32].try_into().unwrap()).collect()
        }

        fn forget(&self) {
            for f in &self.0 {
                f.heard.lock().unwrap().clear();
            }
        }
    }

    /// What stands behind this name in a packet of ours, `n` bytes of it.
    fn after<'a>(p: &'a [u8], name: &[u8], n: usize) -> Option<&'a [u8]> {
        let i = p.windows(name.len()).position(|w| w == name)? + name.len();
        p.get(i..i + n)
    }

    impl Fake {
        fn answer(&self, p: &[u8], act: Act) -> Option<Vec<u8>> {
            let ours = p.ends_with(b"1:y1:qe") && after(p, b"2:ro", 3) == Some(b"i1e");
            assert!(ours, "a question of one that only reads");
            let mut tx = p[p.len() - 11..p.len() - 7].to_vec();
            let mut r = [b"2:id20:", &self.id[..]].concat();
            match act {
                Act::Silent => return None,
                Act::WrongTx => tx[0] ^= 1,
                _ => {}
            }
            let put = after(p, b"1:q3:", 3) == Some(b"put");
            if put && act == Act::Refuses {
                return Some([b"d1:eli302e5:oldere1:t4:", &tx[..], b"1:y1:ee"].concat());
            }
            if put {
                let token = after(p, b"5:token3:", 3).unwrap();
                assert_eq!(token, &self.id[..3], "the token this node gave");
                let seq = after(p, b"3:seqi", 20).unwrap();
                let seq = seq.split(|c| *c == b'e').next().unwrap();
                let v = after(p, b"1:v", 1000).unwrap_or_else(|| {
                    let i = p.windows(3).position(|w| w == b"1:v").unwrap() + 3;
                    &p[i..p.len() - 1 - b"1:q3:put2:roi1e1:t4:abcd1:y1:qe".len()]
                });
                let item = Item {
                    k: after(p, b"1:k32:", 32).unwrap().try_into().unwrap(),
                    seq: std::str::from_utf8(seq).unwrap().parse().unwrap(),
                    sig: after(p, b"3:sig64:", 64).unwrap().try_into().unwrap(),
                    v: v.to_vec(),
                };
                assert!(item.good());
                *self.item.lock().unwrap() = Some(item);
            } else {
                let mut item = self.item.lock().unwrap().clone();
                if let Some(i) = item.as_mut().filter(|_| act == Act::Forged) {
                    i.seq += 1;
                }
                if let Some(i) = &item {
                    r.extend([b"1:k32:", &i.k[..]].concat());
                }
                let mut nodes = vec![];
                let target: Id = after(p, b"6:target20:", 20).unwrap().try_into().unwrap();
                let mut knows = self.knows.lock().unwrap().clone();
                knows.sort_by_key(|(id, _)| -> Id { std::array::from_fn(|n| id[n] ^ target[n]) });
                for (id, at) in knows.iter().take(8) {
                    nodes.extend([&id[..], &at.ip().octets(), &at.port().to_be_bytes()].concat());
                }
                r.extend([b"5:nodes", &written(&nodes)[..]].concat());
                if let Some(i) = &item {
                    r.extend(format!("3:seqi{}e3:sig64:", i.seq).as_bytes());
                    r.extend(i.sig);
                }
                if act != Act::NoToken {
                    r.extend([b"5:token3:", &self.id[..3]].concat());
                }
                if let Some(i) = &item {
                    r.extend([b"1:v", &i.v[..]].concat());
                }
                if act == Act::Huge {
                    r.extend([b"1:x", &written(&[0; 2100])[..]].concat());
                }
            }
            let says = *self.says.lock().unwrap();
            let ip = [&says.ip().octets()[..], &says.port().to_be_bytes()].concat();
            let parts: [&[u8]; 6] = [b"d2:ip6:", &ip, b"1:rd", &r, b"e1:t4:", &tx];
            Some([&parts.concat()[..], b"1:y1:re"].concat())
        }
    }

    const FAST: Times = Times {
        answer: Duration::from_millis(300),
        search: Duration::from_secs(10),
    };

    fn dht(gate: Gate) -> Dht {
        Dht {
            scope: Scope::TestLoopback,
            times: FAST,
            ..Dht::new(gate)
        }
    }

    fn item(seq: i64, text: &[u8]) -> Item {
        let by = Ed25519KeyPair::from_seed_unchecked(&[7; 32]).unwrap();
        Item::sign(&by, seq, written(text)).unwrap()
    }

    #[tokio::test]
    async fn an_item_is_stored_and_found_again() {
        let net = Net::new(20).await;
        let d = dht(Gate::tied_here());
        let i = item(5, b"one");
        let none = d.get(&i.k, &net.first()).await.unwrap();
        assert!(none.item.is_none() && none.answers >= KEEPERS);
        let done = d.put(&i, &net.first()).await.unwrap();
        assert_eq!(done, Stored { on: 8, of: 8 });
        // on those closest to its place
        let target = sha1(&i.k);
        let mut all: Vec<_> = net.0.iter().collect();
        all.sort_by_key(|f| -> Id { std::array::from_fn(|n| f.id[n] ^ target[n]) });
        let has = |f: &&Arc<Fake>| f.item.lock().unwrap().is_some();
        assert!(all[..8].iter().all(has) && !all[8..].iter().any(has));
        // another Mote, which begins elsewhere
        let d = dht(Gate::tied_here());
        let found = d.get(&i.k, &[net.0[13].at]).await.unwrap();
        assert_eq!(found.item, Some(i));
    }

    #[tokio::test]
    async fn the_newest_signed_one_of_all_nodes_counts() {
        let net = Net::new(8).await;
        for (f, seq) in net.0.iter().zip([3, 9, 4]) {
            *f.item.lock().unwrap() = Some(item(seq, b"x"));
        }
        let d = dht(Gate::tied_here());
        let k = item(0, b"").k;
        let got = async || {
            let f = d.get(&k, &net.first()).await.unwrap();
            f.item.map(|i| i.seq)
        };
        assert_eq!(got().await, Some(9));
        // it says 10 and is not signed so
        *net.0[1].act.lock().unwrap() = Act::Forged;
        assert_eq!(got().await, Some(4));
    }

    #[tokio::test]
    async fn a_number_that_does_not_grow_stores_nothing() {
        let net = Net::new(8).await;
        let d = dht(Gate::tied_here());
        let i = item(5, b"one");
        d.put(&i, &net.first()).await.unwrap();
        for (bad, no) in [(item(4, b"two"), 5), (item(5, b"two"), 5)] {
            assert_eq!(d.put(&bad, &net.first()).await, Err(No::Newer(no)));
            assert_eq!(net.have(&i), 8);
        }
        // the very same again, so that it does not fade; and a higher one
        assert_eq!(d.put(&i, &net.first()).await.unwrap().on, 8);
        let next = item(6, b"two");
        assert_eq!(d.put(&next, &net.first()).await.unwrap().on, 8);
        assert_eq!(net.have(&next), 8);
        net.act(Act::Refuses);
        let no = d.put(&item(7, b"x"), &net.first()).await;
        assert_eq!(no, Err(No::Newer(7)));
        // one that is not signed goes nowhere
        net.forget();
        let mut bad = item(8, b"x");
        bad.sig[0] ^= 1;
        assert_eq!(d.put(&bad, &net.first()).await, Err(No::Bad));
        assert_eq!(net.packets(), 0);
    }

    #[tokio::test]
    async fn an_answer_that_is_none_counts_as_silence() {
        for act in [Act::Silent, Act::WrongTx, Act::Elsewhere, Act::Huge] {
            let net = Net::new(1).await;
            net.act(act);
            *net.0[0].item.lock().unwrap() = Some(item(1, b"x"));
            let d = dht(Gate::tied_here());
            let got = d.get(&item(1, b"x").k, &net.first()).await;
            assert_eq!((got, net.packets()), (Err(No::Nobody), 1), "{act:?}");
        }
        // the others carry it
        let net = Net::new(8).await;
        *net.0[2].act.lock().unwrap() = Act::Silent;
        let d = dht(Gate::tied_here());
        assert_eq!(d.put(&item(1, b"x"), &net.first()).await.unwrap().on, 7);
        // whoever gives no token is given nothing
        let net = Net::new(3).await;
        net.act(Act::NoToken);
        let none = d.put(&item(1, b"x"), &net.first()).await;
        assert_eq!((none, net.have(&item(1, b"x"))), (Err(No::Nobody), 0));
        assert_eq!(d.get(&item(1, b"x").k, &[]).await, Err(No::Nobody));
    }

    #[tokio::test]
    async fn a_call_has_an_end_in_time_and_in_packets() {
        let net = Net::new(21).await;
        // twenty more nodes, none of which answers
        net.act(Act::Silent);
        *net.0[0].act.lock().unwrap() = Act::Good;
        net.0[0].knows.lock().unwrap().remove(0);
        let mut d = dht(Gate::tied_here());
        d.times.answer = Duration::from_millis(200);
        let found = d.get(&item(1, b"x").k, &net.first()).await.unwrap();
        assert_eq!(found.answers, 1);
        assert_eq!(net.packets(), 1 + 8, "each once");
        net.act(Act::Silent);
        d.times = Times {
            answer: Duration::from_secs(60),
            search: Duration::from_millis(200),
        };
        let from = Instant::now();
        assert_eq!(d.get(&[1; 32], &net.first()).await, Err(No::Nobody));
        assert!(from.elapsed() < Duration::from_secs(20));
    }

    /// What nodes say of the address decides the id, never the system. Before they said it the id is a random one.
    #[tokio::test]
    async fn the_id_fits_the_address_that_the_nodes_see() {
        let net = Net::new(8).await;
        let d = dht(Gate::tied_here());
        assert_eq!(d.outside().await, None);
        let k = item(1, b"x").k;
        d.get(&k, &net.first()).await.unwrap();
        let seen = at(SEEN);
        let want = Outside {
            ip: *seen.ip(),
            port: Some(seen.port()),
        };
        assert_eq!(d.outside().await, Some(want));
        assert_eq!(net.ids().len(), 1);
        net.forget();
        d.get(&k, &net.first()).await.unwrap();
        d.get(&k, &net.first()).await.unwrap();
        let ids = net.ids();
        assert!(ids.len() == 1 && ids.iter().all(|i| dhtwire::id_fits(i, want.ip)));
        // another exit of the same VPN
        for f in &net.0 {
            *f.says.lock().unwrap() = at("96.0.0.10:7000");
        }
        d.get(&k, &net.first()).await.unwrap();
        net.forget();
        d.get(&k, &net.first()).await.unwrap();
        assert!(net.ids().is_disjoint(&ids));
    }

    // ---- by which way ----

    /// Nothing leaves but by a held VPN that is there: neither the usual way nor another adapter stands in for it.
    #[tokio::test]
    async fn without_a_held_vpn_no_packet_is_sent() {
        let net = Net::new(3).await;
        let nowhere = || Place {
            dir: None,
            mine: false,
        };
        let stopped = Gate::tied_here();
        stopped.stop(true);
        let gone = Gate::vpn_set(nowhere());
        gone.vpn_there(true);
        gone.vpn_there(false);
        // it is there by what the gate knows, but no adapter of this computer has its address
        let absent = Gate::vpn_set(nowhere());
        absent.vpn_there(true);
        let proxy = Gate::behind(([127, 0, 0, 1], 9).into(), None, &Default::default());
        for (gate, what) in [
            (Gate::direct(&Default::default()), "nothing held"),
            (proxy, "a proxy"),
            (Gate::unasked(), "not chosen yet"),
            (stopped, "stopped"),
            (Gate::vpn_set(nowhere()), "no look yet"),
            (gone, "the VPN gone"),
            (absent, "no such adapter"),
        ] {
            let d = dht(gate);
            let i = item(1, b"x");
            let (get, put) = (
                d.get(&i.k, &net.first()).await,
                d.put(&i, &net.first()).await,
            );
            assert!(matches!(get, Err(No::Gate(_))), "{what}: {get:?}");
            assert!(matches!(put, Err(No::Gate(_))), "{what}: {put:?}");
            assert_eq!(d.outside().await, None, "{what}");
        }
        assert_eq!(net.packets(), 0);
    }

    #[tokio::test]
    async fn a_change_of_the_way_ends_a_call_and_no_packet_follows() {
        let net = Net::new(30).await;
        net.act(Act::Silent);
        let gate = Gate::tied_here();
        let mut d = dht(gate.clone());
        d.times.answer = Duration::from_secs(30);
        let first: Vec<_> = net.0.iter().map(|f| f.at).collect();
        let i = item(1, b"x");
        let stop = async {
            while net.packets() < AT_ONCE {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            gate.stop(true);
        };
        let (got, ()) = tokio::join!(d.get(&i.k, &first), stop);
        assert_eq!(got, Err(No::Gate(GateErr::Changed)));
        net.act(Act::Good);
        assert!(matches!(d.put(&i, &first).await, Err(No::Gate(_))));
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(net.packets(), AT_ONCE);
        // a socket of an earlier way sends nothing, whoever has it still
        let (n, sock) = (d.live.lock().await.take()).map(|l| (l.n, l)).unwrap();
        assert_ne!(n, gate.now().n);
        let late = sock.say(&gate, b"x", first[0]).await;
        assert_eq!(late, Err(No::Gate(GateErr::Changed)));
    }

    /// A note with this Mote's own address in it goes out, and comes back to the other one. In what the nodes and everybody
    /// on the way can read, the address is not there.
    #[tokio::test]
    async fn the_real_address_is_in_no_byte_that_can_be_read() {
        const NOW: u64 = 1_800_000_000;
        let real = at("96.0.0.55:5123");
        let slot = Slot {
            writer: Side::Host,
            day: NOW / dhtnote::DAY,
            n: 0,
        };
        let keys = || Keys::of(&[3; 32], slot).unwrap();
        let note = Note {
            at: NOW,
            batch: 0,
            body: Body::Head {
                addrs: vec![real],
                have: Have::default(),
                count: 0,
            },
        };
        let i = dhtnote::seal(&keys(), NOW, &note).unwrap();
        let net = Net::new(12).await;
        let d = dht(Gate::tied_here());
        assert_eq!(d.put(&i, &net.first()).await.unwrap().on, 8);
        let found = d.get(&i.k, &net.first()).await.unwrap().item.unwrap();
        let (_, got) = dhtnote::open(&keys(), &found, NOW + 60, &[]).unwrap();
        assert_eq!(got, note);
        let d = d.live.lock().await;
        let own = d.as_ref().unwrap().sock.local_addr().unwrap();
        let mut kinds: HashMap<bool, usize> = HashMap::new();
        for f in &net.0 {
            for (p, from) in f.heard.lock().unwrap().iter() {
                assert_eq!(*from, own, "by the one socket of the adapter held to");
                let ip = real.ip().octets();
                let text = real.ip().to_string();
                let port = written(&real.port().to_be_bytes());
                for no in [&ip[..], text.as_bytes(), &port] {
                    assert!(!p.windows(no.len()).any(|w| w == no));
                }
                *kinds.entry(p.len() > 1000).or_default() += 1;
            }
        }
        assert!(kinds[&true] == 8 && kinds[&false] >= 8, "{kinds:?}");
    }
}
