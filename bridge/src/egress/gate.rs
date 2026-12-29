// The gate: the one way that holds at a moment, its number, and what is given out under it.

use super::ask::{self, Ask, No};
use super::record::{self, Bad, Hold, Loaded, Record};
use super::watch::{Adapter, Look, Verdict};
use super::way::{
    self, Asked, Can, EngineOpts, Facts, Pass, ProxyNow, Purpose, Route, Tie, Way, Why,
};
use super::{http, names};
use crate::log;
use crate::settings::Settings;
use librqbit::WayOut;
use serde_json::{json, Value};
use std::future::Future;
use std::io;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

/// No VPN hold before the connections are watched (G11): one opened by the first look alone would close again as soon
/// as that look is old.
pub const CAN: Can = Can { tie: false };

/// A record that this run could not read is read again this often.
const REREAD: Duration = Duration::from_secs(30);

/// One that another bridge writes: a stop pressed there is to hold here too, and nobody can press it here. Two tiny
/// files.
const REREAD_OTHERS: Duration = Duration::from_secs(2);

/// Where the record lies that counts for this run.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Place {
    /// `None`: there is no installation whose record could count.
    pub dir: Option<PathBuf>,
    /// This run holds that directory's lock. Any other only reads there.
    pub mine: bool,
}

impl Place {
    fn reread_every(&self) -> Duration {
        if self.mine {
            REREAD
        } else {
            REREAD_OTHERS
        }
    }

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
    /// Held over the file and what follows from it: neither two changes nor one and a reading may cross.
    file: Mutex<()>,
    /// The advice was answered.
    told: AtomicBool,
    /// The owner asked for a way that this session cannot take: the restart for it does not wait.
    pressed: AtomicBool,
    says: tokio::sync::watch::Sender<Pass>,
}

struct Now {
    record: Loaded,
    /// This run has seen a hold or a stop. From then on "no record" does not count: it ends by the owner's word only.
    held: bool,
    /// Rises with everything of the gate that a page shows, where the number of the way does not.
    rev: u64,
    /// The record on the disk says what stands here.
    saved: bool,
    /// The witness on the disk is that of a stop of this run whose record could not be written.
    witness: bool,
    /// Stops that were pressed and wait for the file. Each holds already, whatever the change before it ends with.
    stops: usize,
    /// How many times the owner asked for something, and which of them was the last stop.
    presses: u64,
    last_stop: u64,
    /// A stop was pressed while the record could not be read: it is written once that can be.
    owed: bool,
    /// This run has read that nothing was ever set.
    none: bool,
}

impl Now {
    /// Is what counts on the disk?
    fn safe(&self) -> bool {
        self.saved && self.counts() == self.record
    }

    /// What counts: the record, or the stop that is still to be written into it.
    fn counts(&self) -> Loaded {
        match &self.record {
            Loaded::Unreadable(_) => self.record.clone(),
            r if self.stops == 0 && !self.owed => r.clone(),
            r => Loaded::Set(Record {
                stop: true,
                hold: match r {
                    Loaded::Set(r) => r.hold.clone(),
                    _ => Hold::Off,
                },
            }),
        }
    }
}

fn holds(l: &Loaded) -> bool {
    matches!(l, Loaded::Set(r) if r.stop || r.hold != Hold::Off)
}

impl Gate {
    /// Before the engine's session exists. `first`: the first look at the chosen connection.
    pub fn start(
        loaded: Loaded,
        place: Place,
        can: Can,
        first: Option<Look>,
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
        let opts = opts(&way, &loaded, found, s);
        let way_out = match opts.open {
            true => WayOut::open(tie(&opts.tie)),
            false => WayOut::shut(tie(&opts.tie)),
        };
        let told = place.mine && place.dir.as_deref().is_some_and(ask::told);
        Gate(Arc::new(Inner {
            place,
            can,
            settings: s.clone(),
            made: Made { opts, way_out },
            now: Mutex::new(Now {
                held: holds(&loaded),
                none: loaded == Loaded::None,
                record: loaded,
                rev: 1,
                saved: true,
                witness: false,
                stops: 0,
                presses: 0,
                last_stop: 0,
                owed: false,
            }),
            file: Mutex::new(()),
            told: AtomicBool::new(told),
            pressed: AtomicBool::new(false),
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
        let bad_moment = !now.held
            && match now.record {
                Loaded::Unreadable(Bad::ReadFailed) => true,
                // the bridge that writes here had a stop that it could not save, and has lifted it
                Loaded::Unreadable(Bad::Lost) => now.none && !self.0.place.mine,
                _ => false,
            };
        if got == Loaded::None && !bad_moment {
            return;
        }
        self.set(&mut now, got);
    }

    /// Reads the record again where that is needed. It reads and may write files.
    fn look_again(&self) {
        let _file = self.file();
        // asked under the lock: the owner may have set it meanwhile
        let (true, Some(dir)) = (self.rereads(), &self.0.place.dir) else {
            return;
        };
        self.reread(record::read(dir));
        let (owed, counts) = {
            let now = self.0.now.lock().unwrap();
            (now.owed, now.counts())
        };
        if let (true, Loaded::Set(r)) = (owed, counts) {
            // a failure is logged, and the stop counts all the same
            let _ = self.keep(dir, r, true, 0);
            self.0.now.lock().unwrap().owed = false;
        }
    }

    fn set(&self, now: &mut Now, record: Loaded) {
        self.show(now, |now| {
            now.held |= holds(&record);
            now.none |= record == Loaded::None;
            now.record = record;
            self.turn(now);
        });
    }

    /// Every change of what a page shows goes through here.
    fn show(&self, now: &mut Now, change: impl FnOnce(&mut Now)) {
        let shown = |now: &Now| (self.now().n, now.counts(), now.safe());
        let was = shown(now);
        change(now);
        now.rev += u64::from(shown(now) != was);
    }

    fn file(&self) -> MutexGuard<'_, ()> {
        self.0.file.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The directory whose record this run writes.
    fn own(&self) -> Option<&std::path::Path> {
        self.0.place.dir.as_deref().filter(|_| self.0.place.mine)
    }

    /// The owner asks. The number says when, and goes into `carry_out`: which thread gets the file first says nothing
    /// of that. A stop holds from here on, before it waits for a file that a slow disk may keep for long.
    pub fn press(&self, ask: &Ask) -> u64 {
        let mut now = self.0.now.lock().unwrap();
        now.presses += 1;
        let n = now.presses;
        if *ask == Ask::Stop(true) && self.own().is_some() {
            now.last_stop = n;
            self.show(&mut now, |now| {
                now.stops += 1;
                self.turn(now);
            });
        }
        n
    }

    /// What was asked for as number `n`, on the disk when this returns `Ok`; once for each `press`. It writes a file:
    /// not on the runtime's threads.
    pub fn carry_out(&self, ask: &Ask, n: u64) -> Result<(), No> {
        let done = self.write(ask, n);
        if *ask == Ask::Stop(true) && self.own().is_some() {
            let mut now = self.0.now.lock().unwrap();
            self.show(&mut now, |now| {
                now.stops -= 1;
                self.turn(now);
            });
        }
        done
    }

    fn write(&self, ask: &Ask, n: u64) -> Result<(), No> {
        let _file = self.file();
        let dir = self.own().ok_or(No::NotHere)?;
        let failed = Loaded::Unreadable(Bad::ReadFailed);
        if *ask == Ask::Stop(true) && self.0.now.lock().unwrap().record == failed {
            // it may be readable again by now
            self.reread(record::read(dir));
        }
        let (was, witness) = {
            let mut now = self.0.now.lock().unwrap();
            let opens = !matches!(ask, Ask::Stop(true) | Ask::Told);
            if opens && n < now.last_stop {
                return Err(No::Overtaken);
            }
            if let (Ask::Stop(stop), true) = (ask, now.record == failed) {
                now.owed = *stop;
            }
            (now.record.clone(), now.witness)
        };
        let new = match (ask, &was) {
            (Ask::Vpn(_) | Ask::Proxy(_), _) => return Err(No::NotYet),
            (Ask::Told, _) => {
                ask::tell(dir).map_err(|e| not_saved(&e.kind().to_string()))?;
                self.0.told.store(true, Ordering::SeqCst);
                return Ok(());
            }
            (Ask::Stop(_), Loaded::Unreadable(_)) => return Err(No::Unreadable),
            // what is off already needs no file
            (Ask::Stop(false) | Ask::Off, Loaded::None) if !witness => return Ok(()),
            (Ask::Stop(stop), Loaded::None) => Record {
                stop: *stop,
                hold: Hold::Off,
            },
            (Ask::Stop(stop), Loaded::Set(r)) => Record {
                stop: *stop,
                hold: r.hold.clone(),
            },
            (Ask::Off, l) => Record {
                stop: matches!(l, Loaded::Set(r) if r.stop),
                hold: Hold::Off,
            },
        };
        self.keep(dir, new, *ask == Ask::Stop(true), n)
    }

    /// With `file` held. `closes`: it counts before it is written, and still does if that fails. Anything else
    /// counts only once it is written, or where the disk holds back nothing that it would lift, and not if a stop
    /// was pressed after it (`n`: when it was).
    fn keep(&self, dir: &std::path::Path, new: Record, closes: bool, n: u64) -> Result<(), No> {
        let now = || self.0.now.lock().unwrap();
        if closes {
            let mut now = now();
            let new = Loaded::Set(new.clone());
            self.show(&mut now, |now| now.saved &= now.record == new);
            self.set(&mut now, new);
        }
        let mut saved = true;
        if let Err(e) = record::save(dir, &new) {
            let mut now = now();
            now.witness |= e.witness;
            let no = not_saved(&e.why);
            // the stop it lifts may never have come to the disk either
            let already = if closes {
                None
            } else {
                record::already(dir, &new, now.witness)
            };
            let Some(gone) = already else {
                // a write that broke off may have left the old one, or neither
                let same = record::read(dir) == now.record;
                self.show(&mut now, |now| now.saved = same);
                return Err(no);
            };
            saved = gone;
        }
        let mut now = now();
        now.witness &= !saved;
        if !closes && n < now.last_stop {
            // that stop waits for the file, and writes over this
            now.saved = false;
            return Err(No::Overtaken);
        }
        self.show(&mut now, |now| now.saved = saved);
        if !closes {
            self.0.pressed.store(true, Ordering::SeqCst);
            now.owed = false;
            self.set(&mut now, Loaded::Set(new));
        }
        Ok(())
    }

    /// For `/state` and each message of `/events`.
    pub fn short(&self) -> Value {
        self.json_of(&self.0.now.lock().unwrap())
    }

    fn json_of(&self, now: &Now) -> Value {
        let p = self.now();
        let (way, why) = match &p.way {
            Way::Direct => ("direct", None),
            Way::Bound(_) => ("vpn", None),
            Way::Proxied(_) => ("proxy", None),
            Way::Closed(why) => ("closed", Some(why.word())),
        };
        json!({ "way": way, "why": why, "n": p.n, "rev": now.rev, "set": now.counts() != Loaded::None })
    }

    /// For the page, never with a login. `own`: it is on this computer (`ask::own_computer`).
    pub fn full(&self, own: bool) -> Value {
        let now = self.0.now.lock().unwrap();
        let mut v = self.json_of(&now);
        let r = match now.counts() {
            Loaded::Set(r) => r,
            _ => Record {
                stop: false,
                hold: Hold::Off,
            },
        };
        let what = record::to_json(&r);
        for k in ["stop", "hold", "proxy"] {
            v[k] = what[k].clone();
        }
        let keeps = self.own().is_some();
        let android = cfg!(target_os = "android").then_some("android");
        v["v"] = json!(1);
        v["can"] =
            json!({ "stop": true, "vpn": false, "proxy": false, "ask": false, "why": android });
        v["editable"] = json!(own && keeps);
        v["saved"] = json!(now.safe());
        v["names"] = json!("system");
        v["vpn"] = json!("unknown");
        v["hint"] = json!(keeps && !self.0.told.load(Ordering::SeqCst));
        v
    }

    /// Decide again, under the lock, so that two changes cannot cross. The engine is shut or opened first; then
    /// whoever goes by the old number is told.
    fn turn(&self, now: &Now) {
        let was = self.now();
        let record = now.counts();
        let mut way = way::decide(&Facts {
            record: &record,
            can: self.0.can,
            was: &was.way,
            first: false,
            look: None,
            proxy: ProxyNow::Unproven,
            asked: Asked::Nothing,
            fits: true,
        });
        let want = opts(&way, &record, None, &self.0.settings);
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

fn not_saved(why: &str) -> No {
    log::line(log::Level::Error, &format!("gate: {why}"));
    No::NotSaved
}

/// Why the gate gave nothing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GateErr {
    Closed(Why),
    /// The way changed meanwhile. Whatever was begun under the old one has ended.
    Changed,
    /// The way that holds is one this kind of request cannot take yet (G11: tied, G14: through the proxy).
    NoWay,
    /// The system's own error.
    Io(io::ErrorKind),
    /// No HTTP client could be made.
    Setup(String),
}

/// What torrents and plugins may use in place of sockets of their own. Each asks for whom it is; `way::policy` has the
/// rule.
impl Gate {
    /// The number of the way that holds, if this traffic may go now.
    fn pass(&self, who: Purpose) -> Result<u64, GateErr> {
        let p = self.now();
        plain(who, &p.way).map(|()| p.n)
    }

    /// `work`, which ends at the next change of the way unless the gate does not hold such traffic.
    pub async fn run<T>(&self, who: Purpose, work: impl Future<Output = T>) -> Result<T, GateErr> {
        let mut state = self.state();
        plain(who, &state.borrow_and_update().way)?;
        let free = way::policy(who, &Way::Closed(Why::Starting)) == Route::Plain;
        let ended = async {
            // the other end is in `self`
            while state.changed().await.is_ok() {
                if !free {
                    return GateErr::Changed;
                }
                if let Err(e) = plain(who, &state.borrow_and_update().way) {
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

    /// The addresses of `name`. While the gate is closed the system is not asked: the question itself would go out.
    pub async fn lookup(
        &self,
        place: tokio::sync::OwnedSemaphorePermit,
        name: &str,
        port: u16,
        who: Purpose,
    ) -> Result<Vec<SocketAddr>, GateErr> {
        let got = self.run(who, names::lookup(place, name, port)).await?;
        got.map_err(|e| GateErr::Io(e.kind()))
    }

    /// A UDP socket and the number it was made under: it is not to be used under another.
    pub async fn udp(
        &self,
        at: SocketAddr,
        who: Purpose,
    ) -> Result<(u64, tokio::net::UdpSocket), GateErr> {
        let n = self.pass(who)?;
        let s = tokio::net::UdpSocket::bind(at).await;
        Ok((n, s.map_err(|e| GateErr::Io(e.kind()))?))
    }

    /// A client for one request to checked addresses. The request itself goes into `run`.
    pub fn http(
        &self,
        who: Purpose,
        name: Option<&str>,
        addrs: &[SocketAddr],
    ) -> Result<reqwest::Client, GateErr> {
        self.pass(who)?;
        http::client(name, addrs).map_err(GateErr::Setup)
    }
}

fn plain(who: Purpose, way: &Way) -> Result<(), GateErr> {
    match way::policy(who, way) {
        Route::Plain => Ok(()),
        Route::Through => Err(GateErr::NoWay),
        Route::Refuse(why) => Err(GateErr::Closed(why)),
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

fn opts(way: &Way, record: &Loaded, found: Option<&Adapter>, s: &Settings) -> EngineOpts {
    let hold = match record {
        Loaded::Set(r) => &r.hold,
        _ => &Hold::Off,
    };
    let mut o = way::engine_opts(way, hold, found, None, s);
    // the engine is not given its proxy yet (G13), and a session without it must never send
    if o.proxy.is_some() {
        (o.open, o.tie) = (false, Tie::Pending);
    }
    o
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
    let mut tick = tokio::time::interval(gate.0.place.reread_every());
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
                    let gate = gate.clone();
                    let _ = tokio::task::spawn_blocking(move || gate.look_again()).await;
                }
            }
        }
        let retie = gate.now().way == Way::Closed(Why::Retie);
        let pressed = gate.0.pressed.load(Ordering::SeqCst);
        if retie && !asked && (pressed || may_restart(resumed, app.clock.elapsed())) {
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
        Gate::start(loaded, place, CAN, None, s)
    }

    pub fn made(&self) -> Made {
        self.0.made.clone()
    }

    pub fn change(&self, ask: &Ask) -> Result<(), No> {
        self.carry_out(ask, self.press(ask))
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
            host: host_ok("192.0.2.9").unwrap(),
            port: 1080,
            login: login_ok("Tt-user-7", "Tt-pass-7"),
            by: By::Owner,
            tampered: None,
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
        Gate::start(r, place, CAN_TIE, look, &Settings::default())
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

    /// Nothing can be tied yet, so a record of a VPN or a proxy keeps everything shut.
    #[test]
    fn this_build_opens_no_vpn_hold_and_no_proxy() {
        let g = Gate::with(set(false, Hold::Vpn(vpn())), &Settings::default());
        assert!(why(&g) == Some(Why::Unsupported) && !g.engine().way_out.is_open());
        let g = Gate::with(set(false, proxy()), &Settings::default());
        assert!(why(&g) == Some(Why::Starting) && !g.engine().way_out.is_open());
        assert_eq!(g.engine().way_out.tie(), librqbit::Tie::Pending);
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
            Gate::start(place.load(7), place, CAN, None, &Settings::default())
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
        // whole pieces, so that this file needs nothing of the one that is missing
        let data: Vec<u8> = (0..3 * 16384u32).map(|i| i as u8).collect();
        let info = crate::store::test_support::test_torrent(
            &made,
            &[("whole", data.clone()), ("missing", vec![3; 50_000])],
        );
        std::fs::remove_file(made.join("missing")).unwrap();
        // the tracker in the file, as the bridge gives it: the engine keeps no other over a restart
        let head = format!("d8:announce{}:{url}4:info", url.len());
        let file = [head.as_bytes(), info.as_slice(), b"e"].concat();

        let g = Gate::direct(&s);
        let first = start(&g).await;
        let opts = AddTorrentOptions {
            overwrite: true,
            output_folder: Some(made.to_str().unwrap().into()),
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
        let soon = Duration::from_secs(20);
        let whole = tokio::time::timeout(soon, h.wait_until_initialized());
        whole.await.expect("it is checked").unwrap();
        assert!(!h.is_paused(), "it is running");
        assert_eq!(h.shared().trackers.len(), 1, "with its tracker");
        assert!(!hears(3).await, "and sends nothing");
        // `a_present_range_of_a_held_torrent_still_reads`
        let mut got = vec![0; data.len()];
        let mut file = h.clone().stream(0).await.unwrap();
        let read = tokio::time::timeout(soon, file.read_exact(&mut got));
        read.await.expect("it is on the disk").unwrap();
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

    fn at(d: &Tmp) -> Gate {
        let place = Place {
            dir: Some(d.0.clone()),
            mine: true,
        };
        Gate::start(place.load(1), place, CAN, None, &Settings::default())
    }

    #[test]
    fn stop_survives_a_restart_and_go_on_lifts_it() {
        let d = Tmp::new("stop");
        let g = at(&d);
        assert_eq!(g.full(true)["set"], false);
        // nothing was held: no file for it
        g.change(&Ask::Stop(false)).unwrap();
        g.change(&Ask::Off).unwrap();
        assert_eq!(std::fs::read_dir(&d.0).unwrap().count(), 0);

        g.change(&Ask::Stop(true)).unwrap();
        assert!(g.closed() && !g.made().way_out.is_open());
        let g = at(&d);
        let v = g.full(true);
        assert_eq!(
            (&v["way"], &v["why"]),
            (&json!("closed"), &json!("stopped"))
        );
        assert_eq!((&v["stop"], &v["set"]), (&json!(true), &json!(true)));
        // "without a VPN" is no "go on"
        g.change(&Ask::Off).unwrap();
        assert!(g.closed() && at(&d).closed());

        g.change(&Ask::Stop(false)).unwrap();
        assert!(!g.closed() && g.made().way_out.is_open());
        for g in [g, at(&d)] {
            let v = g.full(true);
            assert_eq!((&v["way"], &v["why"]), (&json!("direct"), &Value::Null));
            assert_eq!((&v["stop"], &v["set"]), (&json!(false), &json!(true)));
        }
    }

    #[test]
    fn go_on_lifts_only_the_stop() {
        let d = Tmp::new("go-on");
        record::save(
            &d.0,
            &Record {
                stop: true,
                hold: proxy(),
            },
        )
        .unwrap();
        let g = at(&d);
        assert_eq!(g.full(true)["why"], "stopped");
        g.change(&Ask::Stop(false)).unwrap();
        assert!(g.closed() && !g.made().way_out.is_open());
        assert_ne!(g.full(true)["why"], "stopped");
        let kept = Loaded::Set(Record {
            stop: false,
            hold: proxy(),
        });
        assert!(record::read(&d.0) == kept);
        // and what the session was not made for needs the restart
        g.change(&Ask::Off).unwrap();
        assert_eq!(g.full(true)["why"], "retie");
        assert!(g.0.pressed.load(Ordering::SeqCst));
        assert!(!at(&d).closed());
    }

    #[test]
    fn a_record_that_cannot_be_read_is_left_only_by_off() {
        let d = Tmp::new("newer");
        let newer = br#"{"v":9}"#;
        std::fs::write(d.0.join("gate.json"), newer).unwrap();
        let g = at(&d);
        for stop in [true, false] {
            assert_eq!(g.change(&Ask::Stop(stop)), Err(No::Unreadable));
        }
        assert_eq!(std::fs::read(d.0.join("gate.json")).unwrap(), newer);
        let v = g.full(true);
        assert_eq!((&v["why"], &v["set"]), (&json!("unreadable"), &json!(true)));
        g.change(&Ask::Off).unwrap();
        assert_eq!(g.full(true)["why"], "retie");
        assert!(!at(&d).closed());
    }

    #[test]
    fn what_could_not_be_saved_stops_and_never_opens() {
        let d = Tmp::new("unsaved");
        let g = at(&d);
        let block = |name: &str| std::fs::create_dir(d.0.join(name)).unwrap();
        // the temp file's name is taken by a directory
        block("gate.json.tmp");
        block("gate.held.tmp");
        assert_eq!(g.change(&Ask::Stop(true)), Err(No::NotSaved));
        assert!(g.closed(), "for this run");
        let v = g.full(true);
        assert_eq!((&v["stop"], &v["saved"]), (&json!(true), &json!(false)));
        // no file says stop, so the next start would be open too: nothing has to be written to go on
        g.change(&Ask::Stop(false)).unwrap();
        assert!(!g.closed() && !at(&d).closed());
        let v = g.full(true);
        assert_eq!((&v["stop"], &v["saved"]), (&json!(false), &json!(true)));
        assert_eq!(g.change(&Ask::Stop(true)), Err(No::NotSaved));
        for name in ["gate.json.tmp", "gate.held.tmp"] {
            std::fs::remove_dir(d.0.join(name)).unwrap();
        }
        // pressed once more, now it is written
        let rev = || g.full(true)["rev"].as_u64().unwrap();
        let before = rev();
        g.change(&Ask::Stop(true)).unwrap();
        assert_eq!((rev(), &g.full(true)["saved"]), (before + 1, &json!(true)));
        assert!(at(&d).closed());
        g.change(&Ask::Stop(false)).unwrap();
        assert!(!g.closed() && !at(&d).closed());
    }

    #[test]
    fn a_stop_or_a_hold_on_the_disk_is_not_lifted_without_writing() {
        let d = Tmp::new("blocked");
        let block = |on: bool| {
            for name in ["gate.json.tmp", "gate.held.tmp"] {
                match on {
                    true => std::fs::create_dir(d.0.join(name)).unwrap(),
                    false => std::fs::remove_dir(d.0.join(name)).unwrap(),
                }
            }
        };
        let g = at(&d);
        g.change(&Ask::Stop(true)).unwrap();
        block(true);
        assert_eq!(g.change(&Ask::Stop(false)), Err(No::NotSaved));
        assert!(g.closed() && at(&d).closed());
        // nor when the disk cannot tell
        std::fs::write(d.0.join("gate.json"), br#"{"v":9}"#).unwrap();
        assert_eq!(g.change(&Ask::Stop(false)), Err(No::NotSaved));
        assert!(g.closed());
        block(false);
        // it says already what is asked for: the stop after it was never written
        std::fs::remove_file(d.0.join("gate.json")).unwrap();
        std::fs::remove_file(d.0.join("gate.held")).unwrap();
        let off = Record {
            stop: false,
            hold: Hold::Off,
        };
        record::save(&d.0, &off).unwrap();
        let g = at(&d);
        block(true);
        assert_eq!(g.change(&Ask::Stop(true)), Err(No::NotSaved));
        g.change(&Ask::Stop(false)).unwrap();
        assert!(!g.closed() && g.full(true)["saved"] == true);
        // a proxy that was set and is on the disk
        block(false);
        let r = Record {
            stop: false,
            hold: proxy(),
        };
        record::save(&d.0, &r).unwrap();
        let g = at(&d);
        block(true);
        assert_eq!(g.change(&Ask::Off), Err(No::NotSaved));
        assert!(g.closed());
    }

    /// Only the record cannot be written: the witness still can.
    #[test]
    fn a_stop_that_was_not_saved_is_still_closed_at_the_next_start() {
        let d = Tmp::new("witness");
        let off = Record {
            stop: false,
            hold: Hold::Off,
        };
        for before in [None, Some(off)] {
            if let Some(r) = &before {
                record::save(&d.0, r).unwrap();
            }
            let g = at(&d);
            std::fs::create_dir(d.0.join("gate.json.tmp")).unwrap();
            assert_eq!(g.change(&Ask::Stop(true)), Err(No::NotSaved));
            assert!(g.closed() && g.full(true)["saved"] == false);
            // a restart, an update, a crash
            let next = at(&d);
            assert!(why(&next) == Some(Why::Unreadable));
            // whose witness it is that run does not know: it is not lifted without writing
            assert_eq!(next.change(&Ask::Off), Err(No::NotSaved));
            assert!(next.closed());
            // the run that left it does
            g.change(&Ask::Stop(false)).unwrap();
            assert!(!g.closed() && g.full(true)["saved"] == true);
            assert!(!d.0.join("gate.held").exists() && !at(&d).closed());
            std::fs::remove_dir(d.0.join("gate.json.tmp")).unwrap();
        }
    }

    #[test]
    fn a_witness_that_cannot_be_taken_away_opens_this_run_alone() {
        let d = Tmp::new("stuck-witness");
        let g = at(&d);
        std::fs::create_dir(d.0.join("gate.json.tmp")).unwrap();
        assert_eq!(g.change(&Ask::Stop(true)), Err(No::NotSaved));
        // something in the place it is moved to, which no file replaces
        let blocks = d.0.join("gate.held.tmp");
        std::fs::create_dir(&blocks).unwrap();
        std::fs::write(blocks.join("x"), b"").unwrap();
        g.change(&Ask::Stop(false)).unwrap();
        assert!(!g.closed() && g.full(true)["saved"] == false);
        assert!(at(&d).closed());
    }

    #[test]
    fn a_stop_shuts_before_it_waits_for_the_file_and_an_earlier_go_on_does_not_open_again() {
        let d = Tmp::new("waits");
        let g = at(&d);
        g.change(&Ask::Stop(true)).unwrap();
        g.change(&Ask::Stop(false)).unwrap();
        let file = g.file();
        let begun = g.press(&Ask::Stop(false));
        let (g2, soon) = (g.clone(), std::time::Instant::now());
        let stop = std::thread::spawn(move || g2.change(&Ask::Stop(true)));
        while !g.closed() {
            assert!(soon.elapsed() < Duration::from_secs(5), "it waits");
            std::thread::yield_now();
        }
        assert!(!g.made().way_out.is_open());
        assert_eq!(g.full(true)["saved"], false, "not yet");
        // a change that was begun before the stop comes to its end now
        let r = Record {
            stop: false,
            hold: Hold::Off,
        };
        assert_eq!(g.keep(&d.0, r, false, begun), Err(No::Overtaken));
        assert!(g.closed() && !g.made().way_out.is_open());
        drop(file);
        stop.join().unwrap().unwrap();
        assert!(g.closed() && at(&d).closed() && g.full(true)["saved"] == true);
        // and the owner's next word counts
        g.change(&Ask::Stop(false)).unwrap();
        assert!(!g.closed() && !at(&d).closed());
    }

    #[test]
    fn what_opens_does_nothing_once_a_later_stop_was_carried_out() {
        let d = Tmp::new("order");
        let g = at(&d);
        g.change(&Ask::Stop(true)).unwrap();
        for ask in [Ask::Stop(false), Ask::Off] {
            let early = g.press(&ask);
            g.change(&Ask::Stop(true)).unwrap();
            assert_eq!(g.carry_out(&ask, early), Err(No::Overtaken));
            assert!(g.closed() && g.full(true)["stop"] == true);
            assert!(record::read(&d.0) == set(true, Hold::Off));
        }
        // the first stop of all, where "go on" needs no file
        let d = Tmp::new("order-none");
        let g = at(&d);
        let early = g.press(&Ask::Stop(false));
        g.change(&Ask::Stop(true)).unwrap();
        assert_eq!(g.carry_out(&Ask::Stop(false), early), Err(No::Overtaken));
        assert!(g.closed() && at(&d).closed());
        // pressed after it, it opens
        g.change(&Ask::Stop(false)).unwrap();
        assert!(!g.closed() && !at(&d).closed());
    }

    #[test]
    fn a_stop_pressed_while_the_record_cannot_be_read_counts_and_is_saved_then() {
        let file = |d: &Tmp| d.0.join("gate.json");
        let unread = |name: &str| {
            let d = Tmp::new(name);
            // there, and no file: nothing can be read
            std::fs::create_dir(file(&d)).unwrap();
            let g = at(&d);
            assert!(why(&g) == Some(Why::Unreadable));
            (d, g)
        };
        let (d, g) = unread("owed");
        assert_eq!(g.change(&Ask::Stop(true)), Err(No::Unreadable));
        g.look_again();
        assert!(why(&g) == Some(Why::Unreadable));
        std::fs::remove_dir(file(&d)).unwrap();
        g.look_again();
        assert!(why(&g) == Some(Why::Stopped) && g.full(true)["saved"] == true);
        assert!(record::read(&d.0) == set(true, Hold::Off));
        // the last word counts, also when it could not be done
        let (d, g) = unread("owed-go");
        for stop in [true, false] {
            assert_eq!(g.change(&Ask::Stop(stop)), Err(No::Unreadable));
        }
        std::fs::remove_dir(file(&d)).unwrap();
        g.look_again();
        assert!(why(&g) != Some(Why::Stopped) && record::read(&d.0) == Loaded::None);
        // readable again at the press itself
        let (d, g) = unread("owed-now");
        std::fs::remove_dir(file(&d)).unwrap();
        g.change(&Ask::Stop(true)).unwrap();
        assert!(why(&g) == Some(Why::Stopped));
        assert!(record::read(&d.0) == set(true, Hold::Off));
    }

    /// The first bridge's stop could not be saved but for its witness, and was lifted.
    #[test]
    fn a_second_bridge_follows_an_unsaved_stop_there_and_back() {
        let d = Tmp::new("second-back");
        let second = |d: &Tmp| {
            let place = Place {
                dir: Some(d.0.clone()),
                mine: false,
            };
            Gate::start(place.load(1), place, CAN, None, &Settings::default())
        };
        let witness = d.0.join("gate.held");
        let g = second(&d);
        assert!(!g.closed());
        std::fs::write(&witness, b"").unwrap();
        g.look_again();
        assert!(why(&g) == Some(Why::Unreadable));
        // one that never read "nothing" does not know what the witness stood for
        let late = second(&d);
        std::fs::remove_file(&witness).unwrap();
        for g in [&g, &late] {
            g.look_again();
        }
        assert!(!g.closed() && late.closed());
        // nor one that has seen a hold
        let r = Record {
            stop: true,
            hold: Hold::Off,
        };
        record::save(&d.0, &r).unwrap();
        g.look_again();
        std::fs::remove_file(d.0.join("gate.json")).unwrap();
        g.look_again();
        std::fs::remove_file(&witness).unwrap();
        g.look_again();
        assert!(g.closed());
    }

    #[test]
    fn another_bridges_record_is_read_often_ones_own_seldom() {
        let every = |mine| Place { dir: None, mine }.reread_every();
        assert_eq!(every(false), Duration::from_secs(2));
        assert_eq!(every(true), Duration::from_secs(30));
    }

    #[test]
    fn a_run_that_keeps_nothing_refuses() {
        let d = Tmp::new("not-mine");
        let place = Place {
            dir: Some(d.0.clone()),
            mine: false,
        };
        let second = Gate::start(Loaded::None, place, CAN, None, &Default::default());
        for g in [second, direct()] {
            for ask in [Ask::Stop(true), Ask::Stop(false), Ask::Off, Ask::Told] {
                assert_eq!(g.change(&ask), Err(No::NotHere));
            }
            let v = g.full(true);
            assert_eq!((&v["editable"], &v["hint"]), (&json!(false), &json!(false)));
            assert!(!g.closed());
        }
        assert_eq!(std::fs::read_dir(&d.0).unwrap().count(), 0);
    }

    #[test]
    fn the_answer_tells_what_a_page_needs_and_no_login() {
        let d = Tmp::new("answer");
        record::save(
            &d.0,
            &Record {
                stop: false,
                hold: proxy(),
            },
        )
        .unwrap();
        let g = at(&d);
        let v = g.full(true);
        let text = v.to_string();
        let Hold::Proxy(p) = proxy() else { panic!() };
        let l = p.login.unwrap();
        assert_eq!(v["proxy"]["auth"], true);
        assert!(
            !text.contains(l.pass()) && !text.contains("login"),
            "{text}"
        );
        for k in [
            "v", "can", "editable", "way", "why", "n", "rev", "set", "stop", "saved", "hint",
        ] {
            assert!(v.get(k).is_some(), "{k}");
        }
        assert_eq!(v["can"]["stop"], true);
        assert!(["vpn", "proxy", "ask"].iter().all(|k| v["can"][k] == false));
        assert_eq!(
            (&v["editable"], &g.full(false)["editable"]),
            (&json!(true), &json!(false))
        );
        // the short form says the same of what it has
        let short = g.short();
        assert_eq!(short.as_object().unwrap().len(), 5);
        assert!(short.as_object().unwrap().iter().all(|(k, s)| v[k] == *s));
        // the advice
        assert_eq!(v["hint"], true);
        g.change(&Ask::Told).unwrap();
        assert_eq!(
            (&g.full(true)["hint"], &at(&d).full(true)["hint"]),
            (&json!(false), &json!(false))
        );
        assert_eq!(g.change(&Ask::Vpn("a1".into())), Err(No::NotYet));
    }

    #[test]
    fn the_revision_rises_where_the_number_must_not() {
        let d = Tmp::new("rev");
        let g = at(&d);
        let now = || {
            let v = g.short();
            (v["n"].as_u64().unwrap(), v["rev"].as_u64().unwrap())
        };
        let first = now();
        g.change(&Ask::Told).unwrap();
        g.change(&Ask::Off).unwrap();
        assert_eq!(now(), first);
        g.change(&Ask::Stop(true)).unwrap();
        assert_eq!(now(), (first.0 + 1, first.1 + 2), "stopped, then saved");
        g.change(&Ask::Stop(true)).unwrap();
        assert_eq!(now(), (first.0 + 1, first.1 + 2), "nothing new");
        // the hold beneath the stop
        let r = Record {
            stop: true,
            hold: proxy(),
        };
        g.set(&mut g.0.now.lock().unwrap(), Loaded::Set(r));
        assert_eq!(now(), (first.0 + 1, first.1 + 3));
    }
}
