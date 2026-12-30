// A plain TCP stream through the gate, for a network beside BitTorrent (#293): one function, which goes the way that
// holds and no other, and a stream that ends with that way.
//
// There is no `listen` yet. What a driver loses without it: nobody can connect to this bridge, so of two people who
// both cannot be reached neither can fetch from the other, and a network whose server only tells people to come to us
// gives nothing. A driver has to live with dialling out alone; it does so behind a proxy too, where a listener never
// comes, because it would give away the address the proxy hides.
#![cfg_attr(not(test), allow(dead_code))] // until a released build has a driver (net/)

use super::gate::{Gate, GateErr};
use super::way::{self, Pass, Purpose, Route, Way};
use crate::netguard::{ip_public, port_ok, v4_private};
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
    /// Closed, changed meanwhile, or a way this cannot take yet. Never tried another way.
    Gate(GateErr),
    /// The place may not be dialled.
    Refused,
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
        let mut state = self.state();
        let pass = state.borrow_and_update().clone();
        may(who, &pass.way)?;
        let made = tokio::select! {
            biased;
            _ = state.changed() => return Err(NoStream::Gate(GateErr::Changed)),
            r = tokio::time::timeout(DIAL, self.dial(to, who, never)) => {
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
            Way::Proxied(_) => "proxy",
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

    /// Without a hold: straight to a checked address.
    async fn dial(&self, to: &Dest, who: Purpose, never: &Never) -> Result<TcpStream, NoStream> {
        let mut last = NoStream::Refused;
        for a in self.addrs(to, who, never).await? {
            match tokio::time::timeout(DIAL_ONE, TcpStream::connect(a)).await {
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

    /// Every address of the place, all of them allowed. Asked for once: what is dialled is what was checked.
    async fn addrs(
        &self,
        to: &Dest,
        who: Purpose,
        never: &Never,
    ) -> Result<Vec<SocketAddr>, NoStream> {
        let (name, port) = match to {
            Dest::Fixed(n, p) => (*n, *p),
            Dest::Typed { host, port, .. } | Dest::HeardName(host, port) => (host.as_str(), *port),
            Dest::Heard(a) => return checked(to, vec![*a], never),
            #[cfg(any(test, feature = "test-drivers"))]
            Dest::Here(a) => return Ok(vec![*a]),
        };
        // nothing is asked for a port that is refused anyway
        if !port_allowed(to, port, never) {
            return Err(NoStream::Refused);
        }
        let bare = name.trim_start_matches('[').trim_end_matches(']');
        if let Ok(ip) = bare.parse::<IpAddr>() {
            return checked(to, vec![SocketAddr::new(ip, port)], never);
        }
        static PLACES: LazyLock<Arc<Semaphore>> = LazyLock::new(|| Arc::new(Semaphore::new(NAMES)));
        let place = PLACES.clone().acquire_owned().await;
        let place = place.map_err(|_| NoStream::Timeout)?;
        let got = self.lookup(place, name, port, who).await;
        checked(to, got.map_err(NoStream::Gate)?, never)
    }
}

/// Not yet: tied (G11, `bound.rs`) and by the proxy (G13, `socks.rs`). Refused, never sent directly.
fn may(who: Purpose, way: &Way) -> Result<(), NoStream> {
    match way::policy(who, way) {
        Route::Plain => Ok(()),
        Route::Refuse(why) => Err(NoStream::Gate(GateErr::Closed(why))),
        Route::Through => Err(NoStream::Gate(GateErr::NoWay)),
    }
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

/// All, or none: one address of a name that is not allowed refuses the name.
fn checked(to: &Dest, addrs: Vec<SocketAddr>, never: &Never) -> Result<Vec<SocketAddr>, NoStream> {
    let home = matches!(to, Dest::Typed { home: true, .. });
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

fn cut() -> io::Error {
    io::Error::new(io::ErrorKind::ConnectionAborted, "the way out changed")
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
        // the task may not have been dropped yet, and holds the socket too
        locked(&self.io).socket.take();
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
    use super::super::record::{host_ok, By, Hold, Loaded, Proxy, Record};
    use super::super::way::{ProxyUse, Why};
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

    #[tokio::test]
    async fn a_way_it_cannot_take_yet_is_refused_and_never_direct() {
        let (l, to) = here().await;
        let hold = Hold::Proxy(Proxy {
            host: host_ok("proxy.example").unwrap(),
            port: 1080,
            login: None,
            by: By::Owner,
            tampered: None,
            suspect: None,
        });
        let g = Gate::with(
            Loaded::Set(Record {
                stop: false,
                hold,
                ask: false,
            }),
            &Settings::default(),
        );
        assert!(matches!(go(&g, &to).await, Err(NoStream::Gate(_))));
        nobody(&l).await;
        let proxy = Way::Proxied(ProxyUse {
            addr: "192.0.2.1:1080".parse().unwrap(),
            login: None,
        });
        assert_eq!(
            may(Purpose::Net, &proxy),
            Err(NoStream::Gate(GateErr::NoWay))
        );
        assert_eq!(may(Purpose::Net, &Way::Direct), Ok(()));
    }

    /// Open for torrents, which are tied to it; a stream here is not yet, so there is none.
    #[tokio::test]
    async fn an_open_vpn_hold_is_refused_and_never_direct() {
        let (l, to) = here().await;
        let g = Gate::vpn_set(Place {
            dir: None,
            mine: false,
        });
        assert_eq!(g.streams(Purpose::Net), (false, "closed"));
        g.vpn_there(true);
        assert!(!g.closed());
        assert_eq!(g.streams(Purpose::Net), (false, "vpn"));
        let e = go(&g, &to).await.err();
        assert_eq!(e, Some(NoStream::Gate(GateErr::NoWay)));
        g.vpn_there(false);
        assert!(matches!(go(&g, &to).await, Err(NoStream::Gate(_))));
        nobody(&l).await;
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
            checked(to, addrs, &never).is_ok()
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
