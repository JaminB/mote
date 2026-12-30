// A plain TCP stream through the gate, for a network beside BitTorrent (#293): one function, which goes the way that
// holds and no other, and a stream that ends with that way: straight out, tied to the VPN the owner holds to, or by
// CONNECT through the proxy he set. The search for free proxies uses it too, straight out alone.
//
// There is no `listen` yet. What a driver loses without it: nobody can connect to this bridge, so of two people who
// both cannot be reached neither can fetch from the other, and a network whose server only tells people to come to us
// gives nothing. A driver has to live with dialling out alone, behind a VPN too. Behind a proxy a listener never comes,
// because it would give away the address the proxy hides.
#![cfg_attr(not(test), allow(dead_code))] // until a released build has a driver (net/)

use super::gate::{by, By, Gate, GateErr};
use super::way::{Pass, ProxyUse, Purpose, Way};
use super::{bound, proxied, socks};
use crate::netguard::{ip_public, port_ok, public_name, v4_private};
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::pin::Pin;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::task::{Context, Poll, Waker};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpStream;
use tokio::sync::{watch, Semaphore};

/// From the question for a name to an open stream.
pub const DIAL: Duration = Duration::from_secs(20);
/// One address of several.
const DIAL_ONE: Duration = Duration::from_secs(8);
/// Lookups at once, for all networks together. Apart from those of trackers and plugins.
const NAMES: usize = 8;

/// Where to. Who named the place decides what is allowed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Dest {
    /// A constant of the driver.
    Fixed(&'static str, u16),
    /// What the owner typed. `home`: it was an address at home, or a name that led to one, when he typed it.
    Typed { host: String, port: u16, home: bool },
    /// An address that a server or a person named.
    Heard(SocketAddr),
    /// A name that a server or a person named.
    HeardName(String, u16),
    /// A scripted server in this process.
    #[cfg(any(test, feature = "test-drivers"))]
    Here(SocketAddr),
}

/// What must never be dialled, whoever named it.
#[derive(Clone, Debug, Default)]
pub struct Never {
    /// The bridge's own ports.
    pub ports: Vec<u16>,
    /// This computer's addresses, and the one the network says we come from.
    pub ips: Vec<IpAddr>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NoStream {
    /// Closed, changed meanwhile, or a way this traffic may not take. Never tried another way.
    Gate(GateErr),
    /// The place may not be dialled.
    Refused,
    /// It is at the owner's home, and all is held to a VPN or a proxy.
    Home,
    Timeout,
    Io(io::ErrorKind),
}

impl Gate {
    /// A TCP stream by the way that holds now, or none. It ends as soon as that way does: see `Stream`.
    pub async fn connect(
        &self,
        to: &Dest,
        who: Purpose,
        never: &Never,
    ) -> Result<Stream, NoStream> {
        self.connect_under(None, to, who, never).await
    }

    /// `n`: only while this is the number of the way. What was begun under another does not go on under this one.
    pub async fn connect_under(
        &self,
        n: Option<u64>,
        to: &Dest,
        who: Purpose,
        never: &Never,
    ) -> Result<Stream, NoStream> {
        let mut state = self.state();
        let pass = state.borrow_and_update().clone();
        if n.is_some_and(|n| n != pass.n) {
            return Err(NoStream::Gate(GateErr::Changed));
        }
        let by = may(who, &pass.way)?;
        // its name is not told to the VPN's name server or the proxy either
        if !matches!(by, By::Here(None)) && matches!(to, Dest::Typed { home: true, .. }) {
            return Err(NoStream::Home);
        }
        let made = tokio::select! {
            biased;
            _ = state.changed() => return Err(NoStream::Gate(GateErr::Changed)),
            r = tokio::time::timeout(DIAL, self.dial(by, to, who, never)) => {
                r.unwrap_or(Err(NoStream::Timeout))?
            }
        };
        Stream::new(made, pass.n, state).ok_or(NoStream::Gate(GateErr::Changed))
    }

    /// Would `connect` try now? With the way's name for the owner's screen.
    pub fn streams(&self, who: Purpose) -> (bool, &'static str) {
        let way = self.now().way;
        let via = match way {
            Way::Direct => "direct",
            Way::Bound(_) => "vpn",
            Way::Proxied(..) => "proxy",
            Way::Closed(_) => "closed",
        };
        (may(who, &way).is_ok(), via)
    }

    /// Why it is closed, as a word for the page.
    pub fn why(&self) -> Option<&'static str> {
        match self.now().way {
            Way::Closed(why) => Some(why.word()),
            _ => None,
        }
    }

    async fn dial(
        &self,
        by: By,
        to: &Dest,
        who: Purpose,
        never: &Never,
    ) -> Result<TcpStream, NoStream> {
        let on = match by {
            By::Here(on) => on,
            By::Proxy(p) => return through(&p, to, never).await,
        };
        let mut last = NoStream::Refused;
        for a in self.addrs(to, who, never, on.is_none()).await? {
            let one = async {
                match &on {
                    None => TcpStream::connect(a).await,
                    Some(on) => bound::tcp(on, a).await,
                }
            };
            if on.is_some() && a.is_ipv6() {
                last = NoStream::Gate(GateErr::NoV6);
                continue;
            }
            match tokio::time::timeout(DIAL_ONE, one).await {
                Ok(Ok(s)) => {
                    let _ = s.set_nodelay(true);
                    return Ok(s);
                }
                Ok(Err(e)) => last = NoStream::Io(e.kind()),
                Err(_) => last = NoStream::Timeout,
            }
        }
        Err(last)
    }

    /// Every address of the place, all of them allowed. Asked for once: what is dialled is what was checked. `plain`:
    /// nothing is held, so that an address at home is one there and not somewhere behind the VPN.
    async fn addrs(
        &self,
        to: &Dest,
        who: Purpose,
        never: &Never,
        plain: bool,
    ) -> Result<Vec<SocketAddr>, NoStream> {
        let (name, port) = match to {
            Dest::Fixed(n, p) => (*n, *p),
            Dest::Typed { host, port, .. } | Dest::HeardName(host, port) => (host.as_str(), *port),
            Dest::Heard(a) => return checked(to, vec![*a], never, plain),
            #[cfg(any(test, feature = "test-drivers"))]
            Dest::Here(a) => return Ok(vec![*a]),
        };
        // nothing is asked for a port that is refused anyway
        if !port_allowed(to, port, never) {
            return Err(NoStream::Refused);
        }
        if let Some(ip) = number(name) {
            return checked(to, vec![SocketAddr::new(ip, port)], never, plain);
        }
        // nor is a name that only a home knows
        if !plain && !public_name(name) {
            return Err(NoStream::Refused);
        }
        static PLACES: LazyLock<Arc<Semaphore>> = LazyLock::new(|| Arc::new(Semaphore::new(NAMES)));
        let place = PLACES.clone().acquire_owned().await;
        let place = place.map_err(|_| NoStream::Timeout)?;
        let got = self.lookup(place, name, port, who).await;
        checked(to, got.map_err(NoStream::Gate)?, never, plain)
    }
}

/// By the proxy, which is asked once. It looks names up, so nobody here can check where one leads: only a name of the
/// driver or of the owner goes there, never one that a stranger said.
async fn through(p: &ProxyUse, to: &Dest, never: &Never) -> Result<TcpStream, NoStream> {
    let to = at_proxy(to, never)?;
    let s = TcpStream::connect(p.addr).await;
    let s = s.map_err(|e| NoStream::Io(e.kind()))?;
    let _ = s.set_nodelay(true);
    let got = socks::connect(s, p.login.as_ref().map(proxied::as_sent), to).await;
    got.map_err(|e| match e {
        socks::SocksErr::Unsendable => NoStream::Refused,
        socks::SocksErr::Silent => NoStream::Timeout,
        socks::SocksErr::Reply(_) => NoStream::Io(io::ErrorKind::HostUnreachable),
        _ => NoStream::Io(io::ErrorKind::ConnectionRefused),
    })
}

/// What the proxy is asked for.
fn at_proxy<'a>(to: &'a Dest, never: &Never) -> Result<socks::To<'a>, NoStream> {
    let one = |a| checked(to, vec![a], never, false).map(|a| socks::To::Addr(a[0]));
    let (name, port, ours) = match to {
        Dest::Fixed(n, p) => (*n, *p, true),
        // a name that led home when he typed it would lead to the proxy's home
        Dest::Typed { host, port, home } => (host.as_str(), *port, !home),
        Dest::HeardName(host, port) => (host.as_str(), *port, false),
        Dest::Heard(a) => return one(*a),
        #[cfg(any(test, feature = "test-drivers"))]
        Dest::Here(a) => return Ok(socks::To::Addr(*a)),
    };
    if let Some(ip) = number(name) {
        return one(SocketAddr::new(ip, port));
    }
    match ours && port_allowed(to, port, never) && public_name(name) {
        true => Ok(socks::To::Name(name, port)),
        false => Err(NoStream::Refused),
    }
}

/// The way for this traffic. Tied or through the proxy goes a network alone: who tries free proxies out wants to go
/// straight out or not at all (`finder.rs`).
fn may(who: Purpose, way: &Way) -> Result<By, NoStream> {
    match by(who, way).map_err(NoStream::Gate)? {
        By::Here(None) => Ok(By::Here(None)),
        by if who == Purpose::Net => Ok(by),
        _ => Err(NoStream::Gate(GateErr::NoWay)),
    }
}

/// An address that was written as a name.
fn number(name: &str) -> Option<IpAddr> {
    let bare = name.trim_start_matches('[').trim_end_matches(']');
    bare.parse().ok()
}

fn port_allowed(to: &Dest, port: u16, never: &Never) -> bool {
    let heard = matches!(to, Dest::Heard(_) | Dest::HeardName(..));
    port_ok(port) && !never.ports.contains(&port) && (!heard || port >= 1024)
}

/// The IPv4 address inside a mapped one, so that no rule is passed by writing an address another way.
fn plain_ip(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v) => v.to_ipv4_mapped().map_or(ip, IpAddr::V4),
        _ => ip,
    }
}

/// All, or none: one address of a name that is not allowed refuses the name. An address at home only when nothing is held
/// (`plain`): it would be looked for behind the VPN or at the proxy.
fn checked(
    to: &Dest,
    addrs: Vec<SocketAddr>,
    never: &Never,
    plain: bool,
) -> Result<Vec<SocketAddr>, NoStream> {
    let home = plain && matches!(to, Dest::Typed { home: true, .. });
    let ok = |a: &SocketAddr| {
        let ip = plain_ip(a.ip());
        let at_home = home && matches!(ip, IpAddr::V4(v) if v4_private(v));
        port_allowed(to, a.port(), never)
            && !never.ips.iter().any(|n| plain_ip(*n) == ip)
            && (ip_public(ip) || at_home)
    };
    match !addrs.is_empty() && addrs.iter().all(ok) {
        true => Ok(addrs),
        false => Err(NoStream::Refused),
    }
}

/// An open stream of one way. When the way changes, whatever it changes to, the socket is cut (nothing that still
/// waits to be sent goes out), a read or write under way ends with an error, and so does every later one.
pub struct Stream {
    io: Arc<Mutex<Io>>,
    /// Its way's number, and the number that holds.
    n: u64,
    state: watch::Receiver<Pass>,
    ends: tokio::task::JoinHandle<()>,
}

struct Io {
    socket: Option<TcpStream>,
    reads: Option<Waker>,
    writes: Option<Waker>,
}

fn locked(io: &Mutex<Io>) -> MutexGuard<'_, Io> {
    io.lock().unwrap_or_else(|e| e.into_inner())
}

/// Inside the error of a stream that ended with its way, or with what it was made for. The system has the same kind of
/// error for reasons of its own (Windows, 10053), and those say nothing about the gate.
#[derive(Debug)]
pub struct Cut;

impl std::fmt::Display for Cut {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("the way out changed")
    }
}

impl std::error::Error for Cut {}

pub fn cut() -> io::Error {
    io::Error::new(io::ErrorKind::ConnectionAborted, Cut)
}

impl Stream {
    /// `state` has seen the number `n` and nothing after it.
    fn new(socket: TcpStream, n: u64, state: watch::Receiver<Pass>) -> Option<Stream> {
        let io = Arc::new(Mutex::new(Io {
            socket: Some(socket),
            reads: None,
            writes: None,
        }));
        let (theirs, mut changes) = (io.clone(), state.clone());
        let ends = tokio::spawn(async move {
            // an error: the gate is gone, and nothing says any more that this may go on
            let _ = changes.changed().await;
            let mut io = locked(&theirs);
            if let Some(s) = io.socket.take() {
                let _ = s.set_zero_linger();
            }
            for w in [io.reads.take(), io.writes.take()].into_iter().flatten() {
                w.wake();
            }
        });
        let s = Stream { io, n, state, ends };
        s.holds().then_some(s)
    }

    /// Ends it at once: what was written and still waits here to be sent does not go out. A plain drop sends it.
    #[cfg(feature = "networks")]
    pub fn reset(self) {
        if let Some(s) = locked(&self.io).socket.take() {
            let _ = s.set_zero_linger();
        }
    }

    fn holds(&self) -> bool {
        let p = self.state.borrow();
        p.n == self.n && !matches!(p.way, Way::Closed(_)) && self.state.has_changed().is_ok()
    }

    fn with<T>(
        &self,
        cx: &mut Context<'_>,
        reads: bool,
        f: impl FnOnce(Pin<&mut TcpStream>, &mut Context<'_>) -> Poll<io::Result<T>>,
    ) -> Poll<io::Result<T>> {
        let mut io = locked(&self.io);
        // asked at each use: the task above may be a moment behind the change
        if !self.holds() {
            return Poll::Ready(Err(cut()));
        }
        let Some(s) = io.socket.as_mut() else {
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

impl Drop for Stream {
    fn drop(&mut self) {
        self.ends.abort();
        // the task may not have been dropped yet, and holds the socket too. When the way is over already, it had no turn
        // to cut it, and a plain close would still send what waits
        if let Some(s) = locked(&self.io).socket.take() {
            if !self.holds() {
                let _ = s.set_zero_linger();
            }
        }
    }
}

impl AsyncRead for Stream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        self.with(cx, true, |s, cx| s.poll_read(cx, buf))
    }
}

impl AsyncWrite for Stream {
    fn poll_write(self: Pin<&mut Self>, cx: &mut Context<'_>, b: &[u8]) -> Poll<io::Result<usize>> {
        self.with(cx, false, |s, cx| s.poll_write(cx, b))
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.with(cx, false, |s, cx| s.poll_flush(cx))
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.with(cx, false, |s, cx| s.poll_shutdown(cx))
    }
}

#[cfg(test)]
mod tests {
    use super::super::gate::Place;
    use super::super::record;
    use super::super::way::Why;
    use super::socks::testkit::{At, Does, FakeProxy, Heard, Manners};
    use super::*;
    use crate::settings::Settings;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn gate() -> Gate {
        Gate::direct(&Settings::default())
    }
    async fn here() -> (TcpListener, Dest) {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let a = l.local_addr().unwrap();
        (l, Dest::Here(a))
    }
    async fn go(g: &Gate, to: &Dest) -> Result<Stream, NoStream> {
        g.connect(to, Purpose::Net, &Never::default()).await
    }
    /// Nobody came: what did would be waiting already.
    async fn nobody(l: &TcpListener) {
        let r = tokio::time::timeout(Duration::from_millis(200), l.accept()).await;
        assert!(r.is_err());
    }
    fn typed(host: &str, port: u16, home: bool) -> Dest {
        let host = host.into();
        Dest::Typed { host, port, home }
    }

    #[tokio::test]
    async fn goes_both_ways_while_the_way_holds() {
        let (g, (l, to)) = (gate(), here().await);
        let mut s = go(&g, &to).await.unwrap();
        let (mut p, _) = l.accept().await.unwrap();
        s.write_all(b"ping").await.unwrap();
        let mut b = [0; 4];
        p.read_exact(&mut b).await.unwrap();
        p.write_all(b"pong").await.unwrap();
        s.read_exact(&mut b).await.unwrap();
        assert_eq!(&b, b"pong");
        drop(s);
        assert_eq!(p.read(&mut b).await.unwrap_or(0), 0);
    }

    #[tokio::test]
    async fn nothing_is_dialled_while_the_gate_is_closed() {
        let (g, (l, to)) = (gate(), here().await);
        g.stop(true);
        let e = go(&g, &to).await.err();
        assert_eq!(e, Some(NoStream::Gate(GateErr::Closed(Why::Stopped))));
        nobody(&l).await;
        g.stop(false);
        assert!(go(&g, &to).await.is_ok());
    }

    const LOGIN: (&str, &str) = ("Nn-user-5", "Nn-pass-5");

    /// A proxy that leads to `l`, whatever it is asked for, or nowhere, and a gate behind it.
    async fn behind(l: Option<&TcpListener>, instead: Vec<(At, Does)>) -> (FakeProxy, Gate) {
        let p = FakeProxy::start(Manners {
            login: Some(LOGIN),
            leads_to: l.map(|l| l.local_addr().unwrap()),
            instead,
        })
        .await;
        let g = Gate::behind(p.addr, Some(LOGIN), &Settings::default());
        (p, g)
    }

    #[tokio::test]
    async fn through_the_owners_proxy_and_cut_with_it() {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (proxy, g) = behind(Some(&l), vec![]).await;
        assert_eq!(g.streams(Purpose::Net), (true, "proxy"));
        // nobody is there: only the proxy can lead to `l`
        let to = Dest::Heard("8.8.8.8:5000".parse().unwrap());
        let mut s = go(&g, &to).await.unwrap();
        let (mut p, _) = l.accept().await.unwrap();
        s.write_all(b"ping").await.unwrap();
        let mut b = [0; 4];
        p.read_exact(&mut b).await.unwrap();
        p.write_all(b"pong").await.unwrap();
        s.read_exact(&mut b).await.unwrap();
        assert_eq!(&b, b"pong");
        let one = |last| {
            let login = Heard::Login(LOGIN.0.into(), LOGIN.1.into());
            vec![Heard::Greeting(vec![2]), login, last]
        };
        let first = one(Heard::ToAddr(1, "8.8.8.8:5000".parse().unwrap()));
        assert_eq!(proxy.heard(), first);
        // the watch says that it is gone
        g.told(super::super::way::ProxyNow::Down);
        let gone = io::ErrorKind::ConnectionAborted;
        assert_eq!(s.read_u8().await.unwrap_err().kind(), gone);
        let t = Duration::from_secs(5);
        let end = tokio::time::timeout(t, p.read(&mut b)).await.unwrap();
        assert_eq!(end.unwrap_or(0), 0, "cut on the other side too");
        let e = go(&g, &to).await.err();
        assert_eq!(e, Some(NoStream::Gate(GateErr::Closed(Why::ProxyDown))));
        assert_eq!(proxy.heard(), first);
        nobody(&l).await;
        // back: a name goes there as it is
        g.told(super::super::way::ProxyNow::Ok(proxy.addr));
        assert_eq!(s.write_all(b"x").await.unwrap_err().kind(), gone);
        go(&g, &Dest::Fixed("server.example", 443)).await.unwrap();
        let named = one(Heard::ToName(1, "server.example".into(), 443));
        assert_eq!(proxy.heard()[3..], named);
        let e = go(&g, &typed("nas.example", 5000, true)).await.err();
        assert_eq!((e, proxy.heard().len()), (Some(NoStream::Home), 6));
    }

    #[tokio::test]
    async fn a_proxy_that_fails_is_no_closed_gate_and_nothing_goes_beside_it() {
        // as long as it answers wrong the watch has not seen it yet. "Closed" would be tried again at once
        for (instead, want) in [
            (
                vec![(At::Greeting, Does::Closes)],
                io::ErrorKind::ConnectionRefused,
            ),
            (
                vec![(At::Login, Does::Says(vec![1, 1]))],
                io::ErrorKind::ConnectionRefused,
            ),
            (vec![], io::ErrorKind::HostUnreachable),
        ] {
            let (l, to) = here().await;
            let (_proxy, g) = behind(None, instead).await;
            assert_eq!(go(&g, &to).await.err(), Some(NoStream::Io(want)));
            nobody(&l).await;
        }
    }

    #[test]
    fn what_a_proxy_is_asked_for() {
        let never = Never {
            ports: vec![6680],
            ips: vec!["93.184.215.14".parse().unwrap()],
        };
        let name = |to: &Dest| match at_proxy(to, &never) {
            Ok(socks::To::Name(n, p)) => format!("{n}:{p}"),
            Ok(socks::To::Addr(a)) => a.to_string(),
            Err(e) => format!("{e:?}"),
        };
        let heard = |a: &str| Dest::Heard(a.parse().unwrap());
        for (to, want) in [
            (Dest::Fixed("server.example", 443), "server.example:443"),
            (typed("files.example", 5000, false), "files.example:5000"),
            (typed("8.8.8.8", 5000, false), "8.8.8.8:5000"),
            (heard("8.8.8.8:5000"), "8.8.8.8:5000"),
            (heard("[2606:4700::1111]:5000"), "[2606:4700::1111]:5000"),
            (Dest::HeardName("8.8.8.8".into(), 5000), "8.8.8.8:5000"),
        ] {
            assert_eq!(name(&to), want);
        }
        for to in [
            // nobody could check where it leads
            Dest::HeardName("someone.example".into(), 5000),
            // home, and that is where the proxy stands
            typed("nas.example", 5000, true),
            typed("nas.lan", 5000, false),
            typed("localhost", 5000, false),
            typed("192.168.1.2", 5000, true),
            typed("[::1]", 5000, true),
            typed("2130706433", 5000, false),
            heard("192.168.1.2:5000"),
            heard("127.0.0.1:5000"),
            heard("93.184.215.14:5000"),
            heard("8.8.8.8:443"),
            heard("8.8.8.8:6680"),
            Dest::Fixed("server.example", 6680),
        ] {
            assert_eq!(name(&to), "Refused", "{to:?}");
        }
    }

    #[tokio::test]
    async fn a_proxy_that_a_plugin_found_carries_no_network() {
        let at = "8.8.8.8:1080".parse().unwrap();
        let by = |by| Gate::behind_by(by, at, Some(LOGIN), &Settings::default());
        assert_eq!(by(record::By::Owner).streams(Purpose::Net), (true, "proxy"));
        let g = by(record::By::Plugin("some.plugin".into()));
        assert!(!g.closed());
        assert_eq!(g.streams(Purpose::Net), (false, "proxy"));
        let (l, to) = here().await;
        let e = go(&g, &to).await.err();
        assert_eq!(e, Some(NoStream::Gate(GateErr::NoWay)));
        nobody(&l).await;
    }

    /// The real adapter that every computer has, as the chosen one.
    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    #[tokio::test]
    async fn under_a_hold_it_is_tied_and_cut_with_it() {
        let (g, (l, to)) = (Gate::tied_here(), here().await);
        assert_eq!(g.streams(Purpose::Net), (true, "vpn"));
        let mut s = go(&g, &to).await.unwrap();
        let (mut p, _) = l.accept().await.unwrap();
        s.write_all(b"x").await.unwrap();
        assert_eq!(p.read_u8().await.unwrap(), b'x');
        // no IPv6 there, nothing at home, and no name of the home asked for
        let v6 = Dest::Heard("[2606:4700::1111]:5000".parse().unwrap());
        let e = go(&g, &v6).await.err();
        assert_eq!(e, Some(NoStream::Gate(GateErr::NoV6)));
        for (to, no) in [
            (typed("192.168.1.2", 5000, true), NoStream::Home),
            (typed("nas.example", 5000, true), NoStream::Home),
            (typed("nas.lan", 5000, false), NoStream::Refused),
        ] {
            assert_eq!(go(&g, &to).await.err(), Some(no), "{to:?}");
        }
        g.stop(true);
        assert!(s.write_all(b"x").await.is_err());
        let t = Duration::from_secs(5);
        let end = tokio::time::timeout(t, p.read_u8()).await.unwrap();
        assert!(end.is_err());
        assert!(matches!(go(&g, &to).await, Err(NoStream::Gate(_))));
        nobody(&l).await;
    }

    /// The gate has not heard of it yet.
    #[tokio::test]
    async fn without_the_held_adapter_nothing_goes_another_way() {
        let (l, to) = here().await;
        let g = Gate::vpn_set(Place {
            dir: None,
            mine: false,
        });
        assert_eq!(g.streams(Purpose::Net), (false, "closed"));
        g.vpn_there(true);
        let e = go(&g, &to).await.err();
        assert_eq!(e, Some(NoStream::Io(io::ErrorKind::NotConnected)));
        g.vpn_there(false);
        assert!(matches!(go(&g, &to).await, Err(NoStream::Gate(_))));
        nobody(&l).await;
    }

    /// Who tries free proxies out goes straight out or not at all.
    #[tokio::test]
    async fn only_a_network_goes_by_a_hold() {
        let (l, to) = here().await;
        let (proxy, behind) = behind(Some(&l), vec![]).await;
        let held = Gate::vpn_set(Place {
            dir: None,
            mine: false,
        });
        held.vpn_there(true);
        for (g, via) in [(&behind, "proxy"), (&held, "vpn")] {
            assert_eq!(g.streams(Purpose::Plugin), (false, via));
            let r = g.connect(&to, Purpose::Plugin, &Never::default()).await;
            assert_eq!(r.err(), Some(NoStream::Gate(GateErr::NoWay)));
        }
        assert!(proxy.heard().is_empty());
        nobody(&l).await;
        assert_eq!(gate().streams(Purpose::Plugin), (true, "direct"));
    }

    #[tokio::test]
    async fn under_another_number_nothing_is_dialled() {
        let (g, (l, to)) = (gate(), here().await);
        let n = g.now().n;
        let under = |n| {
            let (g, to) = (g.clone(), to.clone());
            async move {
                let never = Never::default();
                g.connect_under(Some(n), &to, Purpose::Net, &never).await
            }
        };
        assert!(under(n).await.is_ok());
        l.accept().await.unwrap();
        g.stop(true);
        g.stop(false);
        let e = under(n).await.err();
        assert_eq!(e, Some(NoStream::Gate(GateErr::Changed)));
        nobody(&l).await;
        assert!(under(g.now().n).await.is_ok());
    }

    #[tokio::test]
    async fn in_a_new_installation_it_waits_for_the_choice() {
        let (l, to) = here().await;
        let g = Gate::unasked();
        assert_eq!(g.streams(Purpose::Net), (false, "closed"));
        assert!(matches!(go(&g, &to).await, Err(NoStream::Gate(_))));
        nobody(&l).await;
        // as good as "go on without" here
        g.stop(false);
        assert!(go(&g, &to).await.is_ok());
    }

    #[tokio::test]
    async fn a_change_ends_open_streams_and_waiting_reads() {
        let (g, (l, to)) = (gate(), here().await);
        let s = go(&g, &to).await.unwrap();
        let idle = go(&g, &to).await.unwrap();
        let (mut p, _) = l.accept().await.unwrap();
        let (mut q, _) = l.accept().await.unwrap();
        let (mut r, mut w) = tokio::io::split(s);
        let reads = tokio::spawn(async move { r.read_u8().await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        // what came before the change is not read after it either
        q.write_all(b"late").await.unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        g.stop(true);
        let mut idle = idle;
        let gone = io::ErrorKind::ConnectionAborted;
        assert_eq!(idle.read_u8().await.unwrap_err().kind(), gone);
        let t = Duration::from_secs(1);
        let r = tokio::time::timeout(t, reads).await.unwrap().unwrap();
        assert_eq!(r.unwrap_err().kind(), gone);
        assert_eq!(w.write_all(b"x").await.unwrap_err().kind(), gone);
        // the other side sees it at once, though nobody has dropped the stream
        let end = tokio::time::timeout(t, p.read_u8()).await.unwrap();
        assert!(end.is_err());
        // and it does not come back with the way
        g.stop(false);
        assert_eq!(w.write_all(b"x").await.unwrap_err().kind(), gone);
        assert!(go(&g, &to).await.is_ok());
    }

    #[tokio::test]
    async fn what_waits_is_not_sent_when_it_is_dropped_right_after_the_change() {
        let (g, (l, to)) = (gate(), here().await);
        for closes in [true, false] {
            let mut s = go(&g, &to).await.unwrap();
            let (mut p, _) = l.accept().await.unwrap();
            // until the system takes no more
            let full = async { while s.write(&[7; 65536]).await.is_ok() {} };
            let _ = tokio::time::timeout(Duration::from_millis(300), full).await;
            // nothing is awaited between these two, so the task that cuts has no turn
            if closes {
                g.stop(true);
            }
            drop(s);
            let mut b = vec![0; 65536];
            let end = loop {
                let one = tokio::time::timeout(Duration::from_secs(5), p.read(&mut b));
                match one.await.unwrap() {
                    Ok(0) => break true,
                    Ok(_) => {}
                    Err(_) => break false,
                }
            };
            assert_eq!(end, !closes, "a whole end only while the way holds");
            g.stop(false);
        }
    }

    #[tokio::test]
    async fn a_change_while_it_dials_ends_the_dial() {
        let g = gate();
        // a name whose lookup hangs
        let _stuck = super::super::names::tests::Stuck::new(super::super::names::tests::ASKED);
        let to = Dest::Fixed("server.asked.example", 5000);
        let (r, ()) = tokio::join!(go(&g, &to), async {
            tokio::time::sleep(Duration::from_millis(100)).await;
            g.stop(true);
        });
        assert_eq!(r.err(), Some(NoStream::Gate(GateErr::Changed)));
    }

    #[test]
    fn only_allowed_addresses_and_ports() {
        let never = Never {
            ports: vec![6680],
            ips: vec!["93.184.215.14".parse().unwrap()],
        };
        let ok = |to: &Dest, a: &[&str]| {
            let addrs = a.iter().map(|a| a.parse().unwrap()).collect();
            checked(to, addrs, &never, true).is_ok()
        };
        let heard = Dest::Heard("8.8.8.8:5000".parse().unwrap());
        let name = Dest::HeardName("someone.example".into(), 5000);
        let fixed = Dest::Fixed("server.example", 443);
        for to in [&heard, &name] {
            assert!(ok(to, &["8.8.8.8:5000"]));
            assert!(ok(to, &["[2606:4700::1111]:5000"]));
            for bad in [
                "8.8.8.8:443", // under 1024
                "8.8.8.8:6667",
                "8.8.8.8:6680",       // our own port
                "93.184.215.14:5000", // our own address, in both forms
                "[::ffff:93.184.215.14]:5000",
                "127.0.0.1:5000",
                "[::1]:5000",
                "[::ffff:127.0.0.1]:5000",
                "192.168.1.2:5000",
                "169.254.1.2:5000",
                "100.64.1.2:5000",
                "224.0.0.1:5000",
                "[fe80::1]:5000",
            ] {
                assert!(!ok(to, &[bad]), "{bad}");
            }
        }
        assert!(ok(&fixed, &["8.8.8.8:443"]));
        // one address at home refuses the whole name, and so does an empty answer
        assert!(!ok(&fixed, &["8.8.8.8:443", "192.168.1.2:443"]));
        assert!(!ok(&fixed, &[]));
        let (home, away) = (
            typed("nas.example", 5000, true),
            typed("nas.example", 5000, false),
        );
        assert!(ok(&home, &["192.168.1.2:5000"]) && !ok(&away, &["192.168.1.2:5000"]));
        assert!(ok(&home, &["8.8.8.8:5000"]) && ok(&away, &["8.8.8.8:5000"]));
        assert!(!ok(&home, &["127.0.0.1:5000"]) && !ok(&home, &["192.168.1.2:6680"]));
        // at home only while nothing is held
        let held = |a: &str| checked(&home, vec![a.parse().unwrap()], &never, false).is_ok();
        assert!(!held("192.168.1.2:5000") && held("8.8.8.8:5000"));
    }

    #[tokio::test]
    async fn a_refused_place_is_not_dialled() {
        let (g, (l, _)) = (gate(), here().await);
        let a = l.local_addr().unwrap();
        let at = a.port();
        for to in [
            Dest::Heard(a),
            Dest::HeardName("localhost".into(), at),
            Dest::Fixed("localhost", at),
            typed("127.0.0.1", at, true),
            typed("localhost", at, true),
        ] {
            assert_eq!(go(&g, &to).await.err(), Some(NoStream::Refused), "{to:?}");
        }
        nobody(&l).await;
    }
}
