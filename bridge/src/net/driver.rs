// What a network's driver is to the layer, and what the layer gives it: a gate for its sockets, a place to put rows, and somebody to
// tell how it goes. A driver opens no socket, looks up no name and touches no disk by itself (a test over its sources).

use super::facts::{Facts, Sources};
use super::rules::Audio;
use super::Remote;
use crate::egress::{Dest, Gate, GateErr, Never, NoStream, Purpose, Stream};
use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::net::IpAddr;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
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
}

impl NetErr {
    pub fn word(self) -> &'static str {
        match self {
            NetErr::Offline => "offline",
            NetErr::Refused => "refused",
            NetErr::Full => "full",
            NetErr::Gone => "gone",
            NetErr::Unreachable => "unreachable",
            NetErr::Changed => "changed",
            NetErr::Timeout => "slow",
            NetErr::Closed => "gate",
            NetErr::Limit => "limit",
            NetErr::Protocol => "cut",
        }
    }

    /// Is it asked again by itself, later?
    pub fn again(self) -> bool {
        !matches!(self, NetErr::Refused | NetErr::Gone | NetErr::Changed)
    }
}

impl From<std::io::Error> for NetErr {
    fn from(e: std::io::Error) -> NetErr {
        match e.kind() {
            std::io::ErrorKind::ConnectionAborted => NetErr::Closed,
            std::io::ErrorKind::TimedOut => NetErr::Timeout,
            _ => NetErr::Protocol,
        }
    }
}

/// How a driver signs in. It never learns which kind of account it is. No `Debug`: a password must not reach a line.
#[derive(Clone)]
pub struct Login {
    pub user: String,
    pub pass: String,
    pub url: Option<String>,
}

pub struct Query {
    pub text: String,
    /// Only sound files are wanted. The layer drops others anyway.
    pub audio: bool,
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
    Connecting,
    /// Our name there, as the network writes it: rows from it are our own files.
    Me(String),
    /// The address the network sees us at. Never dialled.
    SeenAt(IpAddr),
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

    fn search(&self, _q: &Query, _out: Rows<Found>) -> BoxFut<'_, Result<(), NetErr>> {
        Box::pin(async { Err(NetErr::Refused) })
    }

    fn browse(&self, at: &Place, out: Rows<Entry>) -> BoxFut<'_, Result<(), NetErr>>;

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
const WAIT: Duration = Duration::from_secs(30);

/// The gate as one network may use it. A driver gets nothing else to open a socket with.
#[derive(Clone)]
pub struct NetGate {
    gate: Gate,
    never: Arc<Mutex<Never>>,
    people: Arc<Semaphore>,
    each: Arc<Mutex<HashMap<String, Arc<Semaphore>>>>,
    lately: Arc<Mutex<VecDeque<Instant>>>,
}

impl NetGate {
    pub(super) fn new(gate: Gate, never: Never) -> NetGate {
        NetGate {
            gate,
            never: Arc::new(Mutex::new(never)),
            people: Arc::new(Semaphore::new(PEOPLE)),
            each: Default::default(),
            lately: Default::default(),
        }
    }

    pub(super) fn never_dial(&self, ip: IpAddr) {
        let mut n = self.never.lock().unwrap();
        if !n.ips.contains(&ip) {
            n.ips.push(ip);
        }
    }

    async fn dial(&self, to: &Dest) -> Result<Stream, NetErr> {
        let never = self.never.lock().unwrap().clone();
        let r = self.gate.connect(to, Purpose::Net, &never).await;
        r.map_err(|e| match e {
            NoStream::Gate(GateErr::Io(_)) | NoStream::Io(_) | NoStream::Refused => {
                NetErr::Unreachable
            }
            NoStream::Gate(_) => NetErr::Closed,
            NoStream::Timeout => NetErr::Timeout,
        })
    }

    /// To the network's own server.
    pub async fn server(&self, to: &Dest) -> Result<Link, NetErr> {
        let stream = self.dial(to).await?;
        Ok(Link { stream, _of: None })
    }

    /// To a source, within the limits on those.
    pub async fn source(&self, who: &str, to: &Dest) -> Result<Link, NetErr> {
        let all = async {
            let one = {
                let mut each = self.each.lock().unwrap();
                each.retain(|_, s| Arc::strong_count(s) > 1 || s.available_permits() < ONE_PERSON);
                let fresh = || Arc::new(Semaphore::new(ONE_PERSON));
                each.entry(who.to_lowercase()).or_insert_with(fresh).clone()
            };
            let one = one.acquire_owned().await.ok()?;
            let any = self.people.clone().acquire_owned().await.ok()?;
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
                    if l.len() < NEW_A_SECOND {
                        l.push_back(now);
                        break;
                    }
                    Duration::from_secs(1) - (now - l[0])
                };
                tokio::time::sleep(wait).await;
            }
            Some((one, any))
        };
        let places = tokio::time::timeout(WAIT, all).await;
        let places = places.map_err(|_| NetErr::Limit)?.ok_or(NetErr::Limit)?;
        let stream = self.dial(to).await?;
        let _of = Some(places);
        Ok(Link { stream, _of })
    }
}

/// An open stream, which gives its place back when it is dropped.
pub struct Link {
    stream: Stream,
    _of: Option<(OwnedSemaphorePermit, OwnedSemaphorePermit)>,
}

impl AsyncRead for Link {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stream).poll_read(cx, buf)
    }
}

impl AsyncWrite for Link {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        b: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.stream).poll_write(cx, b)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stream).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.stream).poll_shutdown(cx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::Settings;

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

    #[test]
    fn what_is_asked_again() {
        use NetErr::*;
        for e in [Offline, Full, Unreachable, Timeout, Closed, Limit, Protocol] {
            assert!(e.again(), "{e:?}");
        }
        for e in [Refused, Gone, Changed] {
            assert!(!e.again(), "{e:?}");
        }
    }
}
