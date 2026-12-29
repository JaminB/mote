// The gate: the one way that holds at a moment, its number, and what is given out under it.

use super::proxied::{self, Told};
use super::record::{self, Bad, Hold, Loaded, Proxy};
use super::watch::{Adapter, Look, Verdict};
use super::way::{
    self, Asked, Can, EngineOpts, Facts, Pass, ProxyNow, ProxyUse, Purpose, Route, Tie, Way, Why,
};
use super::{http, names};
use crate::log;
use crate::settings::Settings;
use librqbit::WayOut;
use std::future::Future;
use std::io;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// No VPN hold before the connections are watched (G11): one opened by the first look alone would close again as soon
/// as that look is old.
pub const CAN: Can = Can { tie: false };

/// A record that this run does not write itself, or could not read, is read again this often.
const REREAD: Duration = Duration::from_secs(30);

/// Where the record lies that counts for this run.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Place {
    /// `None`: there is no installation whose record could count.
    pub dir: Option<PathBuf>,
    /// This run holds that directory's lock. Any other only reads there.
    pub mine: bool,
}

impl Place {
    /// At the start.
    pub fn load(&self, now: u64) -> Loaded {
        match &self.dir {
            None => Loaded::None,
            Some(d) if self.mine => record::load(d, now),
            Some(d) => record::read(d),
        }
    }
}

/// What the engine's session is made with. Only the gate shuts and opens the handle.
#[cfg_attr(test, derive(Clone))]
pub struct Made {
    pub opts: EngineOpts,
    pub way_out: WayOut,
}

#[derive(Clone)]
pub struct Gate(Arc<Inner>);

struct Inner {
    place: Place,
    can: Can,
    /// The settings the session was made with; one changed later waits for the restart, here too.
    settings: Settings,
    made: Made,
    now: Mutex<Now>,
    says: tokio::sync::watch::Sender<Pass>,
    /// The proxy to watch: the one in the record, and none while the owner has stopped everything.
    proxy: tokio::sync::watch::Sender<Option<Proxy>>,
    /// A plugin wanted to use it since this was last asked.
    used: AtomicBool,
    again: Arc<tokio::sync::Notify>,
}

struct Now {
    record: Loaded,
    /// This run has seen a hold or a stop. From then on "no record" does not count: it ends by the owner's word only.
    held: bool,
    /// What the watch over the proxy in this record last said.
    proxy: Option<Told>,
}

fn proxy_of(l: &Loaded) -> Option<&Proxy> {
    match l {
        Loaded::Set(r) => match &r.hold {
            Hold::Proxy(p) => Some(p),
            _ => None,
        },
        _ => None,
    }
}

/// The one to watch: nothing goes to a proxy while everything is stopped by hand.
fn watched(l: &Loaded) -> Option<Proxy> {
    let stopped = matches!(l, Loaded::Set(r) if r.stop);
    proxy_of(l).filter(|_| !stopped).cloned()
}

fn holds(l: &Loaded) -> bool {
    matches!(l, Loaded::Set(r) if r.stop || r.hold != Hold::Off)
}

impl Gate {
    /// Before the engine's session exists. `first`: the first look at the chosen connection. `pin`: where a proxy with a
    /// name is, for the session to be made with (`proxied::pin_of`).
    pub fn start(
        loaded: Loaded,
        place: Place,
        can: Can,
        first: Option<Look>,
        pin: Option<SocketAddr>,
        s: &Settings,
    ) -> Gate {
        let way = way::decide(&Facts {
            record: &loaded,
            can,
            was: &Way::Closed(Why::Starting),
            first: true,
            look: first,
            proxy: ProxyNow::Unproven,
            asked: Asked::Nothing,
            fits: true,
        });
        let found = match first.map(|l| l.verdict) {
            Some(Verdict::Through(a)) => Some(a),
            _ => None,
        };
        let opts = opts(&way, &loaded, found, pin, s);
        let way_out = match opts.open {
            true => WayOut::open(tie(&opts.tie)),
            false => WayOut::shut(tie(&opts.tie)),
        };
        Gate(Arc::new(Inner {
            place,
            can,
            settings: s.clone(),
            made: Made { opts, way_out },
            proxy: tokio::sync::watch::Sender::new(watched(&loaded)),
            used: AtomicBool::new(false),
            again: Default::default(),
            now: Mutex::new(Now {
                held: holds(&loaded),
                record: loaded,
                proxy: None,
            }),
            says: tokio::sync::watch::Sender::new(Pass { n: 1, way }),
        }))
    }

    pub fn state(&self) -> tokio::sync::watch::Receiver<Pass> {
        self.0.says.subscribe()
    }

    pub fn now(&self) -> Pass {
        self.0.says.borrow().clone()
    }

    pub fn closed(&self) -> bool {
        matches!(self.0.says.borrow().way, Way::Closed(_))
    }

    /// Is a proxy set, whether it can be used now or not?
    pub fn proxied(&self) -> bool {
        proxy_of(&self.0.now.lock().unwrap().record).is_some()
    }

    pub fn proxy(&self) -> tokio::sync::watch::Receiver<Option<Proxy>> {
        self.0.proxy.subscribe()
    }

    /// The owner's **check again** of a proxy that was caught.
    pub fn again(&self) -> Arc<tokio::sync::Notify> {
        self.0.again.clone()
    }

    /// Has a plugin asked for something since the last call? Refused ones count: a proxy that nobody has proved yet is
    /// proved because somebody wants it.
    pub fn used(&self) -> bool {
        self.0.used.swap(false, Ordering::Relaxed)
    }

    /// What the watch over `p` says. It counts for that very proxy only: what was found of one before this one would
    /// open the way to a proxy that nobody has checked.
    pub fn learned(&self, p: &Proxy, told: Told) {
        let mut now = self.0.now.lock().unwrap();
        if proxy_of(&now.record).is_some_and(|q| q.is(p)) {
            now.proxy = Some(told);
            self.turn(&now);
        }
    }

    /// What the session is made with.
    pub fn engine(&self) -> &Made {
        &self.0.made
    }

    /// Does somebody else write the record, or could it not be read?
    fn rereads(&self) -> bool {
        let place = &self.0.place;
        let bad = || matches!(self.0.now.lock().unwrap().record, Loaded::Unreadable(_));
        place.dir.is_some() && (!place.mine || bad())
    }

    /// The record as it was just read again.
    fn reread(&self, got: Loaded) {
        let mut now = self.0.now.lock().unwrap();
        // gone is not "off": only where a bad moment was all there ever was does it say that nothing is set
        let bad_moment = now.record == Loaded::Unreadable(Bad::ReadFailed) && !now.held;
        if got == Loaded::None && !bad_moment {
            return;
        }
        self.set(&mut now, got);
    }

    fn set(&self, now: &mut Now, record: Loaded) {
        now.held |= holds(&record);
        let watched = watched(&record);
        // one that was stopped meanwhile is proved anew as well: nobody watched it
        let other = match (&watched, &*self.0.proxy.borrow()) {
            (Some(new), Some(old)) => !new.is(old),
            (new, old) => new.is_some() != old.is_some(),
        };
        if other {
            now.proxy = None;
        }
        now.record = record;
        self.turn(now);
        // a mark alone is the watch's own word, and does not start it again
        if other {
            self.0.proxy.send_replace(watched);
        }
    }

    /// Decide again, under the lock, so that two changes cannot cross. The engine is shut or opened first; then
    /// whoever goes by the old number is told.
    fn turn(&self, now: &Now) {
        let was = self.now();
        let mut way = way::decide(&Facts {
            record: &now.record,
            can: self.0.can,
            was: &was.way,
            first: false,
            look: None,
            proxy: now.proxy.map_or(ProxyNow::Unproven, |t| t.now),
            asked: Asked::Nothing,
            fits: true,
        });
        let want = opts(&way, &now.record, None, None, &self.0.settings);
        if want.open && !carries(&self.0.made.opts, &want) {
            way = Way::Closed(Why::Retie);
        }
        if way == was.way {
            return;
        }
        match way {
            Way::Closed(_) => self.0.made.way_out.set_shut(),
            _ => self.0.made.way_out.set_open(tie(&want.tie)),
        }
        log::line(log::Level::Info, said(&way));
        self.0.says.send_replace(Pass { n: was.n + 1, way });
    }
}

/// Why the gate gave nothing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GateErr {
    Closed(Why),
    /// The way changed meanwhile. Whatever was begun under the old one has ended.
    Changed,
    /// The way that holds is one this kind of request cannot take: a lookup or UDP behind a proxy, and anything under a
    /// VPN hold yet (G11).
    NoWay,
    /// The system's own error.
    Io(io::ErrorKind),
    /// No HTTP client could be made.
    Setup(String),
}

/// How this traffic goes.
enum By {
    Here,
    Proxy(ProxyUse),
}

/// What torrents and plugins may use in place of sockets of their own. Each asks for whom it is; `way::policy` has the
/// rule.
impl Gate {
    /// The number of the way that holds, if this traffic may go now.
    fn pass(&self, who: Purpose) -> Result<(u64, By), GateErr> {
        let p = self.now();
        by(who, &p.way).map(|by| (p.n, by))
    }

    /// Is it the proxy that looks names up for this traffic? Then nobody here may.
    pub fn names_at_proxy(&self, who: Purpose) -> bool {
        matches!(self.pass(who), Ok((_, By::Proxy(_))))
    }

    /// `work`, which ends at the next change of the way unless the gate does not hold such traffic.
    pub async fn run<T>(&self, who: Purpose, work: impl Future<Output = T>) -> Result<T, GateErr> {
        self.run_as(who, |w| by(who, w).map(|_| ()), work).await
    }

    async fn run_as<T>(
        &self,
        who: Purpose,
        may: impl Fn(&Way) -> Result<(), GateErr>,
        work: impl Future<Output = T>,
    ) -> Result<T, GateErr> {
        if who == Purpose::Plugin {
            self.0.used.store(true, Ordering::Relaxed);
        }
        let mut state = self.state();
        may(&state.borrow_and_update().way)?;
        let free = way::policy(who, &Way::Closed(Why::Starting)) == Route::Plain;
        let ended = async {
            // the other end is in `self`
            while state.changed().await.is_ok() {
                if !free {
                    return GateErr::Changed;
                }
                if let Err(e) = may(&state.borrow_and_update().way) {
                    return e;
                }
            }
            std::future::pending().await
        };
        tokio::select! {
            biased;
            e = ended => Err(e),
            r = work => Ok(r),
        }
    }

    /// The addresses of `name`. While the gate is closed the system is not asked: the question itself would go out. Nor
    /// behind a proxy, which is told the names.
    pub async fn lookup(
        &self,
        place: tokio::sync::OwnedSemaphorePermit,
        name: &str,
        port: u16,
        who: Purpose,
    ) -> Result<Vec<SocketAddr>, GateErr> {
        let asked = names::lookup(place, name, port);
        let got = self.run_as(who, |w| here(who, w), asked).await?;
        got.map_err(|e| GateErr::Io(e.kind()))
    }

    /// A UDP socket and the number it was made under: it is not to be used under another.
    pub async fn udp(
        &self,
        at: SocketAddr,
        who: Purpose,
    ) -> Result<(u64, tokio::net::UdpSocket), GateErr> {
        let p = self.now();
        here(who, &p.way)?;
        let n = p.n;
        let s = tokio::net::UdpSocket::bind(at).await;
        Ok((n, s.map_err(|e| GateErr::Io(e.kind()))?))
    }

    /// A client for one request to checked addresses, or through the proxy, which is given the name in the URL. The
    /// request itself goes into `run`.
    pub fn http(
        &self,
        who: Purpose,
        name: Option<&str>,
        addrs: &[SocketAddr],
    ) -> Result<reqwest::Client, GateErr> {
        match self.pass(who)?.1 {
            By::Here => http::client(name, addrs),
            By::Proxy(p) => http::client_through(&proxied::url(&p)),
        }
        .map_err(GateErr::Setup)
    }
}

fn by(who: Purpose, way: &Way) -> Result<By, GateErr> {
    match (way::policy(who, way), way) {
        (Route::Plain, _) => Ok(By::Here),
        (Route::Through, Way::Proxied(p)) => Ok(By::Proxy(p.clone())),
        (Route::Through, _) => Err(GateErr::NoWay),
        (Route::Refuse(why), _) => Err(GateErr::Closed(why)),
    }
}

fn here(who: Purpose, way: &Way) -> Result<(), GateErr> {
    match by(who, way)? {
        By::Here => Ok(()),
        By::Proxy(_) => Err(GateErr::NoWay),
    }
}

/// Returns when the way changes to one that is not closed.
pub async fn opens(state: &mut tokio::sync::watch::Receiver<Pass>) {
    while state.changed().await.is_ok() {
        if !matches!(state.borrow_and_update().way, Way::Closed(_)) {
            return;
        }
    }
    std::future::pending().await
}

/// Can a session made so be opened as this one? Its sockets keep the tie they were made with, and what it was made
/// without does not come later.
fn carries(made: &EngineOpts, want: &EngineOpts) -> bool {
    let mut made = made.clone();
    made.open = want.open;
    made == *want
}

fn opts(
    way: &Way,
    record: &Loaded,
    found: Option<&Adapter>,
    pin: Option<SocketAddr>,
    s: &Settings,
) -> EngineOpts {
    let hold = match record {
        Loaded::Set(r) => &r.hold,
        _ => &Hold::Off,
    };
    way::engine_opts(way, hold, found, pin, s)
}

fn tie(t: &Tie) -> librqbit::Tie {
    match t {
        Tie::None => librqbit::Tie::None,
        Tie::Pending => librqbit::Tie::Pending,
        Tie::Device { name, v4, seen } => librqbit::Tie::Device {
            name: name.clone(),
            v4: *v4,
            v6: None,
            seen: *seen,
        },
    }
}

/// For the log: never an address or a name.
pub fn said(way: &Way) -> &'static str {
    match way {
        Way::Direct => "Torrent traffic: open",
        Way::Bound(_) => "Torrent traffic: open, only through the chosen connection",
        Way::Proxied(_) => "Torrent traffic: open, only through the proxy",
        Way::Closed(why) => match why {
            Why::Stopped => "Torrent traffic: stopped by the owner",
            Why::Unreadable => "Torrent traffic: stopped, what was set cannot be read",
            Why::Starting => "Torrent traffic: stopped until the way out is certain",
            Why::VpnGone => "Torrent traffic: stopped, the chosen connection is not there",
            Why::VpnAside => {
                "Torrent traffic: stopped, the system sends past the chosen connection"
            }
            Why::Retie => "Torrent traffic: stopped until the bridge has started again",
            Why::Unsupported => "Torrent traffic: stopped, this bridge cannot hold to a connection",
            Why::ProxyDown => "Torrent traffic: stopped, the proxy does not answer",
            Why::ProxyRefused => "Torrent traffic: stopped, the proxy refuses",
            Why::ProxyTampered => "Torrent traffic: stopped, the proxy may change what passes",
        },
    }
}

/// May this run start the bridge again for a session that cannot be opened as it is? A run that itself came from a
/// restart waits, so that a file that comes and goes makes no loop.
fn may_restart(resumed: bool, up: Duration) -> bool {
    !resumed || up >= super::rules::RETIE_RESTART_EVERY
}

/// For the whole run: reads the record again where that is needed, ends the resolves under way when the gate closes,
/// and starts the bridge again for a session that cannot be opened. `resumed`: this run itself came from a restart.
pub async fn follow(app: Arc<crate::App>, resumed: bool) {
    let gate = app.gate.clone();
    let mut state = gate.state();
    // the way that holds now is not passed over
    state.mark_changed();
    let mut tick = tokio::time::interval(REREAD);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut asked = false;
    loop {
        tokio::select! {
            _ = state.changed() => {
                if gate.closed() {
                    app.stop_resolves.notify_waiters();
                }
            }
            _ = tick.tick() => {
                if gate.rereads() {
                    let place = gate.0.place.clone();
                    let read = move || place.dir.as_deref().map(record::read);
                    if let Ok(Some(got)) = tokio::task::spawn_blocking(read).await {
                        gate.reread(got);
                    }
                }
            }
        }
        let retie = gate.now().way == Way::Closed(Why::Retie);
        if retie && !asked && may_restart(resumed, app.clock.elapsed()) {
            asked = true;
            app.restart.notify_one();
        }
    }
}

#[cfg(test)]
impl Gate {
    /// Nothing was asked for: as a bridge without a gate.
    pub fn direct(s: &Settings) -> Gate {
        Gate::with(Loaded::None, s)
    }

    pub fn with(loaded: Loaded, s: &Settings) -> Gate {
        let place = Place {
            dir: None,
            mine: false,
        };
        Gate::start(loaded, place, CAN, None, None, s)
    }

    /// Behind the proxy at this address of this computer, as if the watch had just found it good.
    pub fn behind(at: SocketAddr, login: Option<(&str, &str)>, s: &Settings) -> Gate {
        let p = Proxy {
            host: record::host_ok(&at.ip().to_string()).unwrap(),
            port: at.port(),
            login: login.and_then(|(u, p)| record::login_ok(u, p)),
            by: record::By::Owner,
            tampered: None,
            suspect: None,
        };
        let hold = Hold::Proxy(p.clone());
        let g = Gate::with(Loaded::Set(record::Record { stop: false, hold }), s);
        g.learned(&p, Told::now(ProxyNow::Ok(at)));
        g
    }

    pub fn pinned(r: Loaded, pin: SocketAddr) -> Gate {
        let place = Place {
            dir: None,
            mine: false,
        };
        Gate::start(r, place, CAN, None, Some(pin), &Settings::default())
    }

    /// Another record was written.
    pub fn put(&self, r: Loaded) {
        self.set(&mut self.0.now.lock().unwrap(), r);
    }

    /// The watch says that it is gone.
    pub fn proxy_down(&self) {
        let p = self.proxy().borrow().clone().unwrap();
        self.learned(&p, Told::now(ProxyNow::Down));
    }

    pub fn made(&self) -> Made {
        self.0.made.clone()
    }

    /// The owner's stop, set or lifted.
    pub fn stop(&self, stop: bool) {
        let hold = Hold::Off;
        let r = Loaded::Set(record::Record { stop, hold });
        self.set(&mut self.0.now.lock().unwrap(), r);
    }
}

#[cfg(test)]
mod tests {
    use super::super::record::{host_ok, login_ok, By, Proxy, Record};
    use super::super::rules;
    use super::super::watch::{AdapterId, Kind};
    use super::*;

    fn set(stop: bool, hold: Hold) -> Loaded {
        Loaded::Set(Record { stop, hold })
    }

    fn vpn() -> AdapterId {
        AdapterId {
            id: None,
            name: "Example VPN".into(),
            descr: None,
            kind: Kind::Tunnel,
        }
    }

    fn proxy() -> Hold {
        Hold::Proxy(Proxy {
            host: host_ok("10.1.0.9").unwrap(),
            port: 1080,
            login: login_ok("Tt-user-7", "Tt-pass-7"),
            by: By::Owner,
            tampered: None,
            suspect: None,
        })
    }

    fn why(g: &Gate) -> Option<Why> {
        match g.now().way {
            Way::Closed(w) => Some(w),
            _ => None,
        }
    }

    const CAN_TIE: Can = Can { tie: true };

    /// A start under a VPN hold, with this first look.
    fn held(v: Option<&Verdict>) -> Gate {
        let id = vpn();
        let look = v.map(|verdict| Look {
            chosen: &id,
            verdict,
            age_ms: 0,
            good_ms: 0,
        });
        let place = Place {
            dir: None,
            mine: false,
        };
        let r = set(false, Hold::Vpn(id.clone()));
        Gate::start(r, place, CAN_TIE, look, None, &Settings::default())
    }

    #[test]
    fn a_start_with_the_vpn_up_is_open_and_tied_at_once() {
        let a = Adapter {
            id: vpn(),
            v4: [198, 51, 100, 7].into(),
            seen: 1,
        };
        let g = held(Some(&Verdict::Through(a.clone())));
        assert!(g.now().way == Way::Bound(a));
        let e = g.engine();
        assert!(e.opts.open && e.way_out.is_open() && e.opts.ipv4_only && !e.opts.listen);
        let want = librqbit::Tie::Device {
            name: "Example VPN".into(),
            v4: [198, 51, 100, 7].into(),
            v6: None,
            seen: 1,
        };
        assert_eq!(e.way_out.tie(), want);
    }

    #[test]
    fn a_start_with_the_vpn_away_is_shut_and_pending() {
        for v in [None, Some(&Verdict::Gone), Some(&Verdict::Unclear)] {
            let g = held(v);
            let e = g.engine();
            assert!(g.closed() && !e.opts.open && !e.way_out.is_open());
            assert_eq!(e.way_out.tie(), librqbit::Tie::Pending);
        }
    }

    /// Nothing can be tied yet, so a record of a VPN keeps everything shut.
    #[test]
    fn this_build_opens_no_vpn_hold() {
        let g = Gate::with(set(false, Hold::Vpn(vpn())), &Settings::default());
        assert!(why(&g) == Some(Why::Unsupported) && !g.engine().way_out.is_open());
    }

    #[test]
    fn a_proxy_opens_once_it_is_proved_and_shuts_when_it_is_not() {
        let Hold::Proxy(p) = proxy() else { panic!() };
        let g = Gate::with(set(false, proxy()), &Settings::default());
        let e = g.engine();
        assert!(why(&g) == Some(Why::Starting) && !e.way_out.is_open() && g.proxied());
        assert!(e.opts.proxy.is_some() && !e.opts.dht && !e.opts.listen && !e.opts.udp_trackers);
        let at = SocketAddr::from(([10, 1, 0, 9], 1080));
        let learned = |p: &Proxy, now| g.learned(p, Told::now(now));
        let other = Proxy {
            port: 1081,
            ..p.clone()
        };
        learned(&other, ProxyNow::Ok(at));
        assert!(g.closed(), "of another proxy");
        learned(&p, ProxyNow::Ok(at));
        assert!(matches!(g.now().way, Way::Proxied(_)) && e.way_out.is_open());
        for now in [
            ProxyNow::Down,
            ProxyNow::Refused,
            ProxyNow::Suspect,
            ProxyNow::Tampered,
        ] {
            learned(&p, now);
            assert!(g.closed() && !e.way_out.is_open(), "{now:?}");
            learned(&p, ProxyNow::Ok(at));
            assert!(!g.closed());
        }
        // stopped and gone on: nobody watched it meanwhile
        let put = |r| g.set(&mut g.0.now.lock().unwrap(), r);
        put(set(true, proxy()));
        assert!(why(&g) == Some(Why::Stopped) && g.proxy().borrow().is_none());
        put(set(false, proxy()));
        assert!(why(&g) == Some(Why::Starting) && g.proxy().borrow().is_some());
        // another one needs another session, and so does none at all
        put(set(false, Hold::Proxy(other.clone())));
        assert!(why(&g) == Some(Why::Starting));
        learned(&other, ProxyNow::Ok(([10, 1, 0, 9], 1081).into()));
        assert!(why(&g) == Some(Why::Retie) && !e.way_out.is_open());
        put(set(false, Hold::Off));
        assert!(g.closed() && !e.way_out.is_open(), "never direct in place");
    }

    #[test]
    fn the_engine_gets_an_address_not_a_name() {
        let Hold::Proxy(p) = proxy() else { panic!() };
        let p = Proxy {
            host: host_ok("proxy.example.org").unwrap(),
            ..p
        };
        let start = |pin| {
            let place = Place {
                dir: None,
                mine: false,
            };
            let r = set(false, Hold::Proxy(p.clone()));
            Gate::start(r, place, CAN, None, pin, &Settings::default())
        };
        let at = SocketAddr::from(([10, 1, 0, 4], 1080));
        let g = start(Some(at));
        assert!(g.closed() && g.engine().opts.proxy.as_ref().unwrap().addr == at);
        g.learned(&p, Told::now(ProxyNow::Ok(at)));
        assert!(!g.closed() && g.engine().way_out.is_open());
        // it lives elsewhere now: the session is not led there but made again
        g.learned(&p, Told::now(ProxyNow::Ok(([10, 1, 0, 5], 1080).into())));
        assert!(why(&g) == Some(Why::Retie) && !g.engine().way_out.is_open());
        // made without an address it can never send
        let g = start(None);
        assert_eq!(g.engine().way_out.tie(), librqbit::Tie::Pending);
        g.learned(&p, Told::now(ProxyNow::Ok(at)));
        assert!(why(&g) == Some(Why::Retie) && !g.engine().way_out.is_open());
    }

    #[tokio::test]
    async fn behind_a_proxy_nothing_is_looked_up_and_no_udp_is_sent() {
        let any = SocketAddr::from(([127, 0, 0, 1], 0));
        let g = Gate::behind(
            ([127, 0, 0, 1], 9).into(),
            Some(("Tt-user-7", "Tt-pass-7")),
            &Settings::default(),
        );
        let place = async || names::places().acquire_owned().await.unwrap();
        for who in [Purpose::Torrent, Purpose::Plugin] {
            assert!(g.names_at_proxy(who));
            assert_eq!(g.udp(any, who).await.unwrap_err(), GateErr::NoWay);
            let got = g.lookup(place().await, "localhost", 7, who).await;
            assert_eq!(got.unwrap_err(), GateErr::NoWay);
            let c = g.http(who, None, &[]).unwrap();
            assert!(!format!("{c:?}").contains("Tt-"), "{c:?}");
        }
        for who in [Purpose::Own, Purpose::Upkeep] {
            assert!(!g.names_at_proxy(who) && g.udp(any, who).await.is_ok());
        }
        g.used();
        assert!(!g.used());
        g.proxy_down();
        assert!(g.run(Purpose::Plugin, async {}).await.is_err());
        assert!(g.used() && !g.used(), "a refused one wakes the watch");
    }

    /// `peers_only_through_the_proxy`: a real session, its peer at an address of the documentation.
    #[tokio::test]
    async fn the_engine_reaches_its_peers_through_the_proxy_only() {
        use crate::egress::socks::testkit::{FakeProxy, Heard, Manners};
        use librqbit::{AddTorrent, AddTorrentOptions};
        let d = Tmp::new("proxied");
        // all that goes beside a proxy is asked for: the gate takes it away, or the engine would refuse to start
        let s = Settings {
            dht: true,
            local_discovery: true,
            incoming: true,
            ..Default::default()
        };
        let f = FakeProxy::start(Manners {
            login: Some(("Tt-user-7", "Tt-pass-7")),
            ..Default::default()
        })
        .await;
        let g = Gate::behind(f.addr, Some(("Tt-user-7", "Tt-pass-7")), &s);
        g.proxy_down();
        let at = (d.0.as_path(), d.0.as_path());
        let listen = crate::listen_opts(&s, std::net::IpAddr::from([127, 0, 0, 1]));
        let session = crate::start_session(at, false, None, &s, g.engine(), 5, listen).await;
        let session = session.unwrap().0;
        let made = d.0.join("made");
        std::fs::create_dir(&made).unwrap();
        let info = crate::store::test_support::test_torrent(&made, &[("a", vec![3; 50_000])]);
        std::fs::remove_file(made.join("a")).unwrap();
        let peer = SocketAddr::from(([192, 0, 2, 55], 6881));
        let opts = AddTorrentOptions {
            overwrite: true,
            output_folder: Some(made.to_str().unwrap().into()),
            initial_peers: Some(vec![peer]),
            ..Default::default()
        };
        let file = [b"d4:info", info.as_slice(), b"e"].concat();
        let add = AddTorrent::TorrentFileBytes(file.into());
        session.add_torrent(add, Some(opts)).await.unwrap();
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert!(f.heard().is_empty(), "nothing while it is closed");
        let p = g.proxy().borrow().clone().unwrap();
        g.learned(&p, Told::now(ProxyNow::Ok(f.addr)));
        let asked = Heard::ToAddr(1, peer);
        let mut left = 200;
        while !f.heard().contains(&asked) {
            left -= 1;
            assert!(left > 0, "{:?}", f.heard());
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        session.stop().await;
    }

    #[test]
    fn a_hold_at_the_start_makes_a_shut_session() {
        let s = Settings::default();
        let g = Gate::with(set(true, Hold::Off), &s);
        assert!(why(&g) == Some(Why::Stopped));
        let e = g.engine();
        // made as it will be once the owner goes on
        assert!(!e.way_out.is_open() && e.opts.dht == s.dht && e.opts.udp_trackers);
        assert_eq!(e.way_out.tie(), librqbit::Tie::None);
        let n = g.now().n;
        g.stop(false);
        assert!(g.now().way == Way::Direct && g.now().n == n + 1);
        assert!(e.way_out.is_open(), "opened in place");
        g.stop(false);
        assert_eq!(g.now().n, n + 1, "the same way, the same number");
        g.stop(true);
        assert!(why(&g) == Some(Why::Stopped) && !e.way_out.is_open());
        assert_eq!(g.now().n, n + 2);
    }

    #[test]
    fn an_unreadable_record_makes_a_shut_session_with_nothing_on() {
        for b in [Bad::NotARecord, Bad::ReadFailed, Bad::Newer, Bad::Lost] {
            let g = Gate::with(Loaded::Unreadable(b), &Settings::default());
            let e = g.engine();
            assert!(why(&g) == Some(Why::Unreadable) && !e.way_out.is_open());
            let o = &e.opts;
            assert!(!o.dht && !o.lsd && !o.listen && !o.udp_trackers && o.ipv4_only);
            assert_eq!(e.way_out.tie(), librqbit::Tie::Pending);
        }
    }

    #[test]
    fn a_session_made_with_nothing_on_is_not_opened_but_made_again() {
        let s = Settings::default();
        let g = Gate::with(Loaded::Unreadable(Bad::ReadFailed), &s);
        g.reread(set(false, Hold::Off));
        assert!(why(&g) == Some(Why::Retie) && !g.engine().way_out.is_open());
        g.reread(set(true, Hold::Off));
        assert!(why(&g) == Some(Why::Stopped));
    }

    #[test]
    fn a_reread_without_a_record_ends_no_hold() {
        let s = Settings::default();
        for r in [
            set(true, Hold::Off),
            Loaded::Unreadable(Bad::Lost),
            Loaded::Unreadable(Bad::NotARecord),
            Loaded::Unreadable(Bad::Newer),
        ] {
            let g = Gate::with(r, &s);
            let was = g.now();
            g.reread(Loaded::None);
            assert!(g.now() == was);
        }
        // a stop, then a bad moment, then nothing: the stop may still be meant
        let g = Gate::with(set(true, Hold::Off), &s);
        g.reread(Loaded::Unreadable(Bad::ReadFailed));
        g.reread(Loaded::None);
        assert!(why(&g) == Some(Why::Unreadable));
        // "off", said by the owner, does end it
        g.reread(set(false, Hold::Off));
        assert!(g.now().way == Way::Direct);
        // one bad moment with nothing before it
        let g = Gate::direct(&s);
        g.reread(Loaded::Unreadable(Bad::ReadFailed));
        assert!(why(&g) == Some(Why::Unreadable));
        g.reread(Loaded::None);
        assert!(g.now().way == Way::Direct);
    }

    struct Tmp(PathBuf);

    impl Tmp {
        fn new(name: &str) -> Tmp {
            let d = std::env::temp_dir().join(format!("mote-way-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&d);
            std::fs::create_dir_all(&d).unwrap();
            Tmp(d)
        }

        fn files(&self) -> usize {
            std::fs::read_dir(&self.0).unwrap().count()
        }

        fn gate(&self, mine: bool) -> Gate {
            let place = Place {
                dir: Some(self.0.clone()),
                mine,
            };
            Gate::start(place.load(7), place, CAN, None, None, &Settings::default())
        }
    }

    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn no_record_writes_nothing() {
        let d = Tmp::new("none");
        for mine in [true, false] {
            let g = d.gate(mine);
            assert!(g.now().way == Way::Direct && g.engine().way_out.is_open());
            assert_eq!(
                g.rereads(),
                !mine,
                "only another bridge's record can still come"
            );
        }
        assert_eq!(d.files(), 0);
    }

    #[test]
    fn a_second_bridge_obeys_the_first_ones_record() {
        let d = Tmp::new("second");
        let stopped = |stop| Record {
            stop,
            hold: Hold::Off,
        };
        let g = d.gate(false);
        let again = || g.reread(record::read(&d.0));
        record::save(&d.0, &stopped(true)).unwrap();
        again();
        assert!(why(&g) == Some(Why::Stopped));
        record::save(&d.0, &stopped(false)).unwrap();
        again();
        assert!(g.now().way == Way::Direct);
        // it only reads: a file that is no record stays where it is
        std::fs::write(d.0.join("gate.json"), b"{").unwrap();
        let n = d.files();
        assert!(why(&d.gate(false)) == Some(Why::Unreadable));
        assert_eq!(d.files(), n);
        assert!(why(&d.gate(true)) == Some(Why::Unreadable));
        assert!(d.files() > n, "its owner sets it aside");
    }

    /// The real session: a torrent that was running at the end of the last run, a tracker that hears every packet, and
    /// a file that is whole.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn restored_running_torrents_send_nothing_when_shut() {
        use librqbit::{AddTorrent, AddTorrentOptions};
        use tokio::io::AsyncReadExt;
        let d = Tmp::new("session");
        let s = Settings {
            dht: false,
            local_discovery: false,
            ..Default::default()
        };
        let start = async |g: &Gate| {
            let at = (d.0.as_path(), d.0.as_path());
            let r = crate::start_session(at, true, None, &s, g.engine(), 5, None).await;
            r.unwrap().0
        };
        let udp = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let url = format!("udp://{}/announce", udp.local_addr().unwrap());
        let hears = async |secs: u64| {
            let mut b = [0; 2048];
            let got = udp.recv_from(&mut b);
            tokio::time::timeout(Duration::from_secs(secs), got)
                .await
                .is_ok()
        };
        // what was on its way
        let settle = async || while hears(1).await {};

        let made = d.0.join("made");
        std::fs::create_dir(&made).unwrap();
        let data: Vec<u8> = (0..50_000u32).map(|i| i as u8).collect();
        let info = crate::store::test_support::test_torrent(
            &made,
            &[("whole", data.clone()), ("missing", vec![3; 50_000])],
        );
        std::fs::remove_file(made.join("missing")).unwrap();
        let file = [b"d4:info", info.as_slice(), b"e"].concat();

        let g = Gate::direct(&s);
        let first = start(&g).await;
        let opts = AddTorrentOptions {
            overwrite: true,
            output_folder: Some(made.to_str().unwrap().into()),
            trackers: Some(vec![url]),
            ..Default::default()
        };
        let add = AddTorrent::TorrentFileBytes(file.into());
        first.add_torrent(add, Some(opts)).await.unwrap();
        assert!(hears(20).await, "it is asked in an open session");
        first.stop().await;
        drop(first);
        settle().await;

        let g = Gate::with(set(true, Hold::Off), &s);
        let session = start(&g).await;
        let h = session.with_torrents(|it| it.next().unwrap().1.clone());
        h.wait_until_initialized().await.unwrap();
        assert!(!h.is_paused(), "it is running");
        assert!(!hears(3).await, "and sends nothing");
        // `a_present_range_of_a_held_torrent_still_reads`
        let mut got = vec![0; data.len()];
        let mut file = h.clone().stream(0).await.unwrap();
        file.read_exact(&mut got).await.unwrap();
        assert!(got == data);

        g.stop(false);
        assert!(hears(20).await, "opened in place");
        g.stop(true);
        settle().await;
        assert!(!hears(3).await);
        session.stop().await;
    }

    #[test]
    fn a_restart_for_the_session_makes_no_loop() {
        let every = rules::RETIE_RESTART_EVERY;
        assert!(may_restart(false, Duration::ZERO));
        assert!(!may_restart(true, every - Duration::from_secs(1)));
        assert!(may_restart(true, every));
    }

    #[test]
    fn the_log_has_words_of_its_own_for_every_reason() {
        use Why::*;
        let mut ways = vec![Way::Direct];
        ways.extend(
            [
                Stopped,
                Unreadable,
                Starting,
                VpnGone,
                VpnAside,
                Retie,
                Unsupported,
                ProxyDown,
                ProxyRefused,
                ProxyTampered,
            ]
            .map(Way::Closed),
        );
        let all: std::collections::HashSet<_> = ways.iter().map(said).collect();
        assert_eq!(all.len(), ways.len());
        for w in &ways {
            assert_eq!(said(w).contains("stopped"), *w != Way::Direct);
        }
    }

    fn direct() -> Gate {
        Gate::direct(&Default::default())
    }

    #[tokio::test]
    async fn direct_gives_plain_sockets_and_closed_gives_none() {
        let g = direct();
        let at = SocketAddr::from(([127, 0, 0, 1], 0));
        let place = async || names::places().acquire_owned().await.unwrap();
        for who in [Purpose::Torrent, Purpose::Plugin] {
            let (n, s) = g.udp(at, who).await.unwrap();
            assert_eq!(n, g.now().n);
            assert!(s.local_addr().unwrap().ip().is_loopback());
            assert!(g.http(who, None, &[]).is_ok());
            assert!(g.lookup(place().await, "localhost", 7, who).await.is_ok());
            g.stop(true);
            let no = GateErr::Closed(Why::Stopped);
            assert_eq!(g.udp(at, who).await.unwrap_err(), no);
            assert_eq!(g.http(who, None, &[]).unwrap_err(), no);
            let got = g.lookup(place().await, "localhost", 7, who).await;
            assert_eq!(got.unwrap_err(), no);
            assert_eq!(g.run(who, async {}).await, Err(no));
            g.stop(false);
        }
        g.stop(true);
        for who in [Purpose::Own, Purpose::Upkeep] {
            assert!(g.udp(at, who).await.is_ok() && g.http(who, None, &[]).is_ok());
            assert!(g.lookup(place().await, "localhost", 7, who).await.is_ok());
        }
    }

    #[tokio::test]
    async fn what_is_under_way_ends_at_a_change_unless_the_gate_does_not_hold_it() {
        let g = direct();
        let long = || tokio::time::sleep(Duration::from_millis(200));
        let stop = async {
            tokio::task::yield_now().await;
            g.stop(true);
        };
        let (torrent, plugin, own, upkeep, ()) = tokio::join!(
            g.run(Purpose::Torrent, long()),
            g.run(Purpose::Plugin, long()),
            g.run(Purpose::Own, long()),
            g.run(Purpose::Upkeep, long()),
            stop
        );
        assert_eq!(
            (torrent, plugin),
            (Err(GateErr::Changed), Err(GateErr::Changed))
        );
        assert_eq!((own, upkeep), (Ok(()), Ok(())));
        // opened again within one turn of the loop: the request began under another number
        let blink = async {
            tokio::task::yield_now().await;
            g.stop(true);
            g.stop(false);
        };
        g.stop(false);
        let (cut, ()) = tokio::join!(g.run(Purpose::Plugin, long()), blink);
        assert_eq!(cut, Err(GateErr::Changed));
    }

    #[tokio::test]
    async fn only_an_opening_wakes_who_waits_for_one() {
        let g = direct();
        let mut state = g.state();
        let wait = Duration::from_millis(50);
        g.stop(true);
        assert!(tokio::time::timeout(wait, opens(&mut state)).await.is_err());
        g.stop(false);
        assert!(tokio::time::timeout(wait, opens(&mut state)).await.is_ok());
        assert!(tokio::time::timeout(wait, opens(&mut state)).await.is_err());
    }
}
