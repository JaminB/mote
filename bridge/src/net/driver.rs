// What a network's driver is to the layer, and what the layer gives it: a gate for its sockets, a place to put rows, and somebody to
// tell how it goes. A driver opens no socket, looks up no name and touches no disk by itself (a test over its sources).

use super::facts::{Facts, Sources};
use super::link::Linked;
use super::rules::Audio;
use super::send::Shelf;
use super::Remote;
use crate::egress::{cut, Cut, Dest, Gate, GateErr, Never, NoStream, Purpose, Stream};
use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::net::IpAddr;
use std::pin::Pin;
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::task::{Context, Poll, Waker};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::sync::{watch, OwnedSemaphorePermit, Semaphore};
use tokio::time::Instant;

pub type BoxFut<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Why something did not work, in the few words a page or a plugin may see. Never text of the other side.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NetErr {
    Offline,
    Refused,
    /// Their line is full.
    Full,
    Gone,
    Unreachable,
    /// Not what the list said.
    Changed,
    Timeout,
    /// The gate.
    Closed,
    Limit,
    /// It broke off, or what came made no sense.
    Protocol,
    /// Of a sign-in only: this name signed in somewhere else and took its place.
    Elsewhere,
    /// Of a sign-in only: they take no name of this form.
    BadName,
    /// Of a sign-in only: somebody has this name, with another password. A driver says it only when the network said just that; anything
    /// else, a ban too, is `Refused`, after which the bridge makes no other name by itself.
    Taken,
    /// Of a sign-in only: they took the connection and said nothing.
    Silent,
    /// Of a sign-in only: the server is at the owner's home, and all is held to a VPN or a proxy.
    Home,
}

impl NetErr {
    pub fn word(self) -> &'static str {
        match self {
            NetErr::Offline => "offline",
            NetErr::Refused | NetErr::Elsewhere | NetErr::BadName | NetErr::Taken => "refused",
            NetErr::Full => "full",
            NetErr::Gone => "gone",
            NetErr::Unreachable | NetErr::Home => "unreachable",
            NetErr::Changed => "changed",
            NetErr::Timeout | NetErr::Silent => "slow",
            NetErr::Closed => "gate",
            NetErr::Limit => "limit",
            NetErr::Protocol => "cut",
        }
    }
}

impl From<std::io::Error> for NetErr {
    fn from(e: std::io::Error) -> NetErr {
        match e.kind() {
            // by kind alone it could be the system's own word for a connection that broke
            _ if e.get_ref().is_some_and(|i| i.is::<Cut>()) => NetErr::Closed,
            std::io::ErrorKind::TimedOut => NetErr::Timeout,
            _ => NetErr::Protocol,
        }
    }
}

/// How a driver signs in. It never learns which kind of account it is. No `Debug`: a password must not reach a line, and while one of
/// these lives `log::redact` takes both parts out of every line.
#[derive(Clone)]
pub struct Login {
    user: Arc<str>,
    pass: Arc<str>,
    _hidden: [crate::log::Hidden; 2],
}

impl Login {
    pub(super) fn new(user: &str, pass: &str) -> Login {
        Login {
            user: user.into(),
            pass: pass.into(),
            _hidden: [crate::log::hide_name(user), crate::log::hide(pass)],
        }
    }
    pub fn user(&self) -> &str {
        &self.user
    }
    pub fn pass(&self) -> &str {
        &self.pass
    }
}

pub struct Query {
    pub text: String,
    /// Only sound files are wanted. The layer drops others anyway.
    pub audio: bool,
    /// Nobody pressed for it: the bridge looks for a copy by itself, or once more for what the owner keeps looking for.
    pub itself: bool,
}

/// Where to look: a folder of a source, a source, or the network's own top.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Place {
    Top,
    Source(String),
    Folder { source: String, folder: String },
}

/// A row as the network gives it.
#[derive(Clone, Debug)]
pub struct Found {
    pub file: Remote,
    pub audio: Audio,
    pub free: Option<bool>,
    pub speed: Option<u64>,
    pub queue: Option<u64>,
}

pub enum Entry {
    File(Found),
    Folder {
        source: String,
        folder: String,
        files: Option<u32>,
    },
}

/// What became of a row. After `Full` or `Closed` a driver stops.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Push {
    Taken,
    Dropped,
    Full,
    Closed,
}

/// Where a driver puts rows. Every limit is checked on the other side of it.
pub struct Rows<T>(pub(super) Box<dyn Fn(T) -> Push + Send + Sync>);

impl<T> Rows<T> {
    pub fn push(&self, row: T) -> Push {
        (self.0)(row)
    }
}

pub enum Turn {
    /// The question about it went out: from now on an answer is waited for.
    Asked,
    /// In their line, at this place when they say it.
    Queued(Option<u32>),
    Started,
}

/// How a file's asking goes.
pub struct Events(pub(super) Box<dyn Fn(Turn) + Send + Sync>);

impl Events {
    pub fn say(&self, t: Turn) {
        (self.0)(t)
    }
}

pub struct Incoming {
    /// Of the whole file, as the source says it now.
    pub size: u64,
    pub body: Box<dyn AsyncRead + Send + Unpin>,
}

pub enum Said {
    Ready,
    /// Signing in again after a break.
    #[allow(dead_code)] // the test driver never signs in anew by itself
    Connecting,
    /// Our name there, as the network writes it: rows from it are our own files.
    Me(String),
    /// The address the network sees us at. Never dialled.
    SeenAt(IpAddr),
    /// Somebody wrote to us, where `facts.messages`. `at`: Unix seconds, when the network says. The layer cuts and cleans.
    Wrote {
        source: String,
        text: String,
        at: Option<u64>,
    },
}

pub struct Up(pub(super) Box<dyn Fn(Said) + Send + Sync>);

impl Up {
    pub fn say(&self, s: Said) {
        (self.0)(s)
    }
}

/// One network's driver.
pub trait Driver: Send + Sync + 'static {
    fn facts(&self) -> &'static Facts;

    /// Signs in and stays signed in; returns only when that ended, with why. The layer drops the future to stop it.
    fn start(&self, account: Option<Login>, gate: NetGate, up: Up) -> BoxFut<'_, NetErr>;

    /// After `start` was dropped: whatever it kept for this sign-in goes.
    fn stop(&self) {}

    /// Given once, before the first `start`, where `facts.can` has `Share`. The driver keeps it, and asks it whenever somebody wants to
    /// know or have something.
    fn share(&self, _shelf: Shelf) {}

    fn search(&self, _q: &Query, _out: Rows<Found>) -> BoxFut<'_, Result<(), NetErr>> {
        Box::pin(async { Err(NetErr::Refused) })
    }

    /// May a search that nobody pressed for (`Query::itself`) go out now? Until then it waits, and none is lost.
    fn may_look(&self) -> bool {
        true
    }

    fn browse(&self, at: &Place, out: Rows<Entry>) -> BoxFut<'_, Result<(), NetErr>>;

    /// What a source wrote about himself, where `facts.profile`. Only ever for a press of the owner's.
    fn about(&self, _source: &str) -> BoxFut<'_, Result<String, NetErr>> {
        Box::pin(async { Err(NetErr::Refused) })
    }

    /// The bytes of a file from `offset` on. Dropping what it gives ends the transfer.
    fn open(&self, file: &Remote, offset: u64, ev: Events) -> BoxFut<'_, Result<Incoming, NetErr>>;

    /// The names of a folder's path, from the top.
    fn parts(&self, folder: &str) -> Vec<String> {
        folder
            .split(['/', '\\'])
            .filter(|p| !p.is_empty())
            .map(str::to_string)
            .collect()
    }

    /// What a link of this network says, from what stands behind `scheme://`. Pure, as `write_link`: nobody is asked. The layer has
    /// checked its length and that nothing hidden is in it, and checks what is said; that no part of a path has a separator in it is
    /// the driver's to see.
    fn read_link(&self, _rest: &str) -> Option<Linked> {
        None
    }

    /// The same the other way round: one form for one thing, in ASCII.
    fn write_link(&self, _what: &Linked) -> Option<String> {
        None
    }

    /// Two names of one source?
    fn same_source(&self, a: &str, b: &str) -> bool {
        a.eq_ignore_ascii_case(b)
    }

    /// Has the network a top of its own, beside the lists of its sources?
    fn top(&self) -> bool {
        self.facts().sources == Sources::Servers
    }
}

/// Connections to people: at once, to one person, and new ones a second. The rest wait, at most `WAIT`.
const PEOPLE: usize = 32;
const ONE_PERSON: usize = 2;
const NEW_A_SECOND: usize = 8;
/// The same for those who want something from here: apart, so that they never hold up what the owner fetches.
const ASKERS: usize = 32;
const ASKERS_A_SECOND: usize = 5;
const WAIT: Duration = Duration::from_secs(30);

/// The gate as one network may use it, for one sign-in and the way that held as it began: when either ends nothing goes out by it any
/// more, and every link it made is cut. A driver gets nothing else to open a socket with.
#[derive(Clone)]
pub struct NetGate {
    gate: Gate,
    /// The number of that way, and whether it is a proxy.
    n: u64,
    proxied: bool,
    never: Arc<Mutex<Never>>,
    sources: Arc<Budget>,
    askers: Arc<Budget>,
    over: Arc<watch::Sender<bool>>,
    links: Arc<Mutex<Vec<Weak<Mutex<Io>>>>>,
}

struct Budget {
    all: Arc<Semaphore>,
    each: Mutex<HashMap<String, Arc<Semaphore>>>,
    lately: Mutex<VecDeque<Instant>>,
    a_second: usize,
}

impl Budget {
    fn new(all: usize, a_second: usize) -> Arc<Budget> {
        Arc::new(Budget {
            all: Arc::new(Semaphore::new(all)),
            each: Mutex::default(),
            lately: Mutex::default(),
            a_second,
        })
    }

    async fn place(&self, who: &str) -> Option<(OwnedSemaphorePermit, OwnedSemaphorePermit)> {
        let one = {
            let mut each = self.each.lock().unwrap();
            each.retain(|_, s| Arc::strong_count(s) > 1 || s.available_permits() < ONE_PERSON);
            let fresh = || Arc::new(Semaphore::new(ONE_PERSON));
            each.entry(who.to_lowercase()).or_insert_with(fresh).clone()
        };
        let one = one.acquire_owned().await.ok()?;
        let any = self.all.clone().acquire_owned().await.ok()?;
        loop {
            let wait = {
                let mut l = self.lately.lock().unwrap();
                let now = Instant::now();
                while l
                    .front()
                    .is_some_and(|t| now - *t >= Duration::from_secs(1))
                {
                    l.pop_front();
                }
                if l.len() < self.a_second {
                    l.push_back(now);
                    break;
                }
                Duration::from_secs(1) - (now - l[0])
            };
            tokio::time::sleep(wait).await;
        }
        Some((one, any))
    }
}

impl NetGate {
    pub(super) fn new(gate: Gate, never: Never) -> NetGate {
        NetGate {
            n: gate.now().n,
            proxied: gate.streams(Purpose::Net).1 == "proxy",
            gate,
            never: Arc::new(Mutex::new(never)),
            sources: Budget::new(PEOPLE, NEW_A_SECOND),
            askers: Budget::new(ASKERS, ASKERS_A_SECOND),
            over: Arc::new(watch::Sender::new(false)),
            links: Default::default(),
        }
    }

    /// The sign-in it was made for is over.
    pub(super) fn end(&self) {
        self.over.send_replace(true);
        let links = std::mem::take(&mut *self.links.lock().unwrap());
        for l in links.iter().filter_map(Weak::upgrade) {
            locked(&l).cut();
        }
    }

    pub(super) fn is_over(&self) -> bool {
        *self.over.borrow()
    }

    /// Was it made under a way before this one?
    pub(super) fn is_before(&self, n: u64) -> bool {
        self.n < n
    }

    pub(super) fn is_proxied(&self) -> bool {
        self.proxied
    }

    /// `f`, unless the sign-in ends first.
    pub(super) async fn within<T>(&self, f: impl Future<Output = T>) -> Result<T, NetErr> {
        let mut over = self.over.subscribe();
        tokio::select! {
            biased;
            _ = over.wait_for(|o| *o) => Err(NetErr::Closed),
            r = f => Ok(r),
        }
    }

    fn link(
        &self,
        stream: Stream,
        of: Option<(OwnedSemaphorePermit, OwnedSemaphorePermit)>,
    ) -> Result<Link, NetErr> {
        let io = Arc::new(Mutex::new(Io {
            stream: Some(stream),
            reads: None,
            writes: None,
        }));
        let mut all = self.links.lock().unwrap();
        // asked under the lock: `end` cuts what stands here, and says that it is over before
        if self.is_over() {
            return Err(NetErr::Closed);
        }
        all.retain(|l| l.strong_count() > 0);
        all.push(Arc::downgrade(&io));
        Ok(Link { io, _of: of })
    }

    pub(super) fn never_dial(&self, ip: IpAddr) {
        let mut n = self.never.lock().unwrap();
        if !n.ips.contains(&ip) {
            n.ips.push(ip);
        }
    }

    async fn dial(&self, to: &Dest) -> Result<Stream, NetErr> {
        let never = self.never.lock().unwrap().clone();
        let dial = (self.gate).connect_under(Some(self.n), to, Purpose::Net, &never);
        let r = self.within(dial).await?;
        r.map_err(|e| match e {
            NoStream::Gate(GateErr::Io(_) | GateErr::NoV6)
            | NoStream::Io(_)
            | NoStream::Refused => NetErr::Unreachable,
            NoStream::Gate(_) => NetErr::Closed,
            NoStream::Timeout => NetErr::Timeout,
            NoStream::Home => NetErr::Home,
        })
    }

    /// To the network's own server.
    pub async fn server(&self, to: &Dest) -> Result<Link, NetErr> {
        let stream = self.dial(to).await?;
        self.link(stream, None)
    }

    /// To somebody who asked for something here, within limits of their own.
    pub async fn asker(&self, who: &str, to: &Dest) -> Result<Link, NetErr> {
        self.person(&self.askers, who, to).await
    }

    /// To a source, within the limits on those.
    pub async fn source(&self, who: &str, to: &Dest) -> Result<Link, NetErr> {
        self.person(&self.sources, who, to).await
    }

    async fn person(&self, of: &Budget, who: &str, to: &Dest) -> Result<Link, NetErr> {
        let all = of.place(who);
        let places = self.within(tokio::time::timeout(WAIT, all)).await?;
        let places = places.map_err(|_| NetErr::Limit)?.ok_or(NetErr::Limit)?;
        let stream = self.dial(to).await?;
        self.link(stream, Some(places))
    }
}

/// An open stream, which gives its place back when it is dropped and is cut when its sign-in ends.
pub struct Link {
    io: Arc<Mutex<Io>>,
    _of: Option<(OwnedSemaphorePermit, OwnedSemaphorePermit)>,
}

struct Io {
    /// `None`: cut.
    stream: Option<Stream>,
    reads: Option<Waker>,
    writes: Option<Waker>,
}

impl Io {
    fn cut(&mut self) {
        if let Some(s) = self.stream.take() {
            s.reset();
        }
        for w in [self.reads.take(), self.writes.take()]
            .into_iter()
            .flatten()
        {
            w.wake();
        }
    }
}

/// Cuts one link, whoever holds it. What waits in the system to be sent is dropped too.
pub(super) struct Cutter(Weak<Mutex<Io>>);

impl Cutter {
    pub(super) fn cut(&self) {
        if let Some(l) = self.0.upgrade() {
            locked(&l).cut();
        }
    }
}

fn locked(io: &Mutex<Io>) -> MutexGuard<'_, Io> {
    io.lock().unwrap_or_else(|e| e.into_inner())
}

impl Link {
    pub(super) fn cutter(&self) -> Cutter {
        Cutter(Arc::downgrade(&self.io))
    }

    fn with<T>(
        &self,
        cx: &mut Context<'_>,
        reads: bool,
        f: impl FnOnce(Pin<&mut Stream>, &mut Context<'_>) -> Poll<std::io::Result<T>>,
    ) -> Poll<std::io::Result<T>> {
        let mut io = locked(&self.io);
        let Some(s) = io.stream.as_mut() else {
            return Poll::Ready(Err(cut()));
        };
        let r = f(Pin::new(s), cx);
        if r.is_pending() {
            let waits = if reads { &mut io.reads } else { &mut io.writes };
            *waits = Some(cx.waker().clone());
        }
        r
    }
}

impl AsyncRead for Link {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        self.with(cx, true, |s, cx| s.poll_read(cx, buf))
    }
}

impl AsyncWrite for Link {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        b: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        self.with(cx, false, |s, cx| s.poll_write(cx, b))
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        self.with(cx, false, |s, cx| s.poll_flush(cx))
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        self.with(cx, false, |s, cx| s.poll_shutdown(cx))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::Settings;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[tokio::test]
    async fn one_source_gets_two_connections_and_a_place_comes_back() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let to = Dest::Here(l.local_addr().unwrap());
        let g = NetGate::new(Gate::direct(&Settings::default()), Never::default());
        let a = g.source("One", &to).await.unwrap();
        let _b = g.source("one", &to).await.unwrap();
        let soon = Duration::from_millis(200);
        let third = tokio::time::timeout(soon, g.source("ONE", &to)).await;
        assert!(third.is_err());
        assert!(g.source("two", &to).await.is_ok());
        drop(a);
        let third = tokio::time::timeout(soon, g.source("one", &to)).await;
        assert!(third.unwrap().is_ok());
    }

    #[tokio::test]
    async fn it_ends_with_the_way_it_was_made_under() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let to = Dest::Here(l.local_addr().unwrap());
        let gate = Gate::direct(&Settings::default());
        let g = NetGate::new(gate.clone(), Never::default());
        g.server(&to).await.unwrap();
        l.accept().await.unwrap();
        gate.stop(true);
        gate.stop(false);
        assert!(g.is_before(gate.now().n));
        // open again, and still not for this one
        assert_eq!(g.server(&to).await.map(drop), Err(NetErr::Closed));
        assert_eq!(g.source("one", &to).await.map(drop), Err(NetErr::Closed));
        let more = tokio::time::timeout(Duration::from_millis(200), l.accept()).await;
        assert!(more.is_err());
        let next = NetGate::new(gate.clone(), Never::default());
        assert!(!next.is_before(gate.now().n) && next.server(&to).await.is_ok());
    }

    #[test]
    fn a_connection_that_the_system_aborted_is_no_closed_gate() {
        use std::io::{Error, ErrorKind};
        assert_eq!(NetErr::from(cut()), NetErr::Closed);
        for e in [
            Error::from(ErrorKind::ConnectionAborted),
            Error::new(ErrorKind::ConnectionAborted, "the way out changed"),
        ] {
            assert_eq!(NetErr::from(e), NetErr::Protocol);
        }
    }

    #[tokio::test]
    async fn at_most_eight_new_ones_a_second() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let to = Dest::Here(l.local_addr().unwrap());
        let g = NetGate::new(Gate::direct(&Settings::default()), Never::default());
        let t = Instant::now();
        for i in 0..NEW_A_SECOND {
            g.source(&i.to_string(), &to).await.unwrap();
        }
        assert!(t.elapsed() < Duration::from_millis(900));
        g.source("ninth", &to).await.unwrap();
        assert!(t.elapsed() >= Duration::from_millis(990));
    }

    #[tokio::test]
    async fn the_end_of_a_sign_in_cuts_its_links_and_lets_nothing_more_out() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let to = Dest::Here(l.local_addr().unwrap());
        let g = NetGate::new(Gate::direct(&Settings::default()), Never::default());
        let mut a = g.source("one", &to).await.unwrap();
        let _b = g.source("one", &to).await.unwrap();
        let (mut theirs, _) = l.accept().await.unwrap();
        l.accept().await.unwrap();
        // one reads and one waits for its place
        let read = tokio::spawn(async move { (a.read_u8().await.map_err(|e| e.kind()), a) });
        let (g2, to2) = (g.clone(), to.clone());
        let third = tokio::spawn(async move { g2.source("one", &to2).await.map(drop) });
        tokio::time::sleep(Duration::from_millis(100)).await;
        g.end();
        let soon = Duration::from_secs(5);
        let (r, a) = tokio::time::timeout(soon, read).await.unwrap().unwrap();
        assert_eq!(r, Err(std::io::ErrorKind::ConnectionAborted));
        // cut there too, while the driver still holds it
        let end = tokio::time::timeout(soon, theirs.read_u8()).await.unwrap();
        assert!(end.is_err());
        let third = tokio::time::timeout(soon, third).await.unwrap().unwrap();
        assert_eq!(third, Err(NetErr::Closed));
        drop(a);
        assert_eq!(g.server(&to).await.map(drop), Err(NetErr::Closed));
        assert_eq!(g.source("two", &to).await.map(drop), Err(NetErr::Closed));
        let more = tokio::time::timeout(Duration::from_millis(200), l.accept()).await;
        assert!(more.is_err(), "nothing more goes out");
    }

    #[tokio::test]
    async fn a_cut_drops_what_waits_to_be_sent() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let to = Dest::Here(l.local_addr().unwrap());
        let g = NetGate::new(Gate::direct(&Settings::default()), Never::default());
        for hard in [true, false] {
            let mut a = g.source("one", &to).await.unwrap();
            let (mut theirs, _) = l.accept().await.unwrap();
            // until nothing more fits into the two sockets
            let (mut sent, piece) = (0, vec![7; 1 << 16]);
            let soon = Duration::from_millis(300);
            while let Ok(n) = tokio::time::timeout(soon, a.write(&piece)).await {
                sent += n.unwrap();
            }
            match hard {
                true => a.cutter().cut(),
                false => drop(a),
            }
            let mut b = Vec::new();
            let r = theirs.read_to_end(&mut b).await;
            assert_eq!((r.is_err(), b.len() < sent), (hard, hard));
        }
    }
}
