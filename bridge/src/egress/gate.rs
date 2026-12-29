// The gate: the one way that holds at a moment, its number, and what is given out under it.

use super::ask::{self, Ask, No};
use super::proxied::{self, Here, Told, Tried};
use super::record::{self, Bad, Hold, Loaded, Proxy, Record};
use super::watch::{Adapter, Look, Verdict};
use super::way::{
    self, Asked, Can, EngineOpts, Facts, Pass, ProxyNow, ProxyUse, Purpose, Route, Tie, Way, Why,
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
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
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
    /// The proxy to watch: the one in the record, and none while the owner has stopped everything.
    proxy: tokio::sync::watch::Sender<Option<Watched>>,
    /// The number of the last one.
    proxies: AtomicU64,
    /// A plugin wanted to use it since this was last asked.
    used: AtomicBool,
    again: Arc<tokio::sync::Notify>,
    doubt: Arc<tokio::sync::Notify>,
    /// When a proxy was tried out last.
    tries: tokio::sync::Mutex<Vec<super::clock::Moment>>,
}

/// So many proxies may be tried out in a minute.
const TRIES: usize = 6;

/// A proxy to watch, and which one it is since the start: the same set anew is another.
#[derive(Clone)]
pub struct Watched {
    n: u64,
    pub proxy: Proxy,
    /// The owner set it just now: if it was caught before, it is asked again without a press. It goes with the proxy and
    /// not through `again`, which the watch before this one could still take for itself.
    pub ask: bool,
}

impl Watched {
    /// Is it the one that the session was made for? Only then is the session's address its own.
    pub fn at_start(&self) -> bool {
        self.n == 1
    }
}

struct Now {
    record: Loaded,
    /// This run has seen a hold or a stop. From then on "no record" does not count: it ends by the owner's word only.
    held: bool,
    /// What the watch over the proxy in this record last said.
    proxy: Option<Told>,
    /// Rises with everything of the gate that a page shows, where the number of the way does not.
    rev: u64,
    /// The record on the disk says what stands here.
    saved: bool,
    /// So many proxies are being tried out to be stored.
    trying: usize,
    /// The witness on the disk is that of a stop of this run whose record could not be written.
    witness: bool,
    /// Stops that were pressed and wait for the file. Each holds already, whatever the change before it ends with.
    stops: usize,
    /// How many times the owner asked for something, and which of them was the last stop.
    presses: u64,
    last_stop: u64,
    last_off: u64,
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

/// A proxy is being tried out, to be stored if it is good: said to every page for as long as this is held. The page that
/// asked may be gone.
pub struct Trying(Gate);

impl Drop for Trying {
    fn drop(&mut self) {
        let mut now = self.0 .0.now.lock().unwrap();
        self.0.show(&mut now, |now| now.trying -= 1);
    }
}

/// What a page is told of the proxy: how it stands, what the checks said, and whether it may be the login. One that the
/// record calls caught is that whatever the watch says or does not say: nobody watches while all is stopped, and after
/// a start nobody has looked yet.
fn words(now: &Now) -> Option<(&'static str, &'static str, bool)> {
    let p = proxy_of(&now.record)?;
    let (state, check, maybe) = now.proxy.unwrap_or(Told::NOTHING).words();
    let caught = match state {
        "suspect" | "tampered" => Some(state),
        _ if p.tampered.is_some() => Some("tampered"),
        _ => p.suspect.map(|_| "suspect"),
    };
    Some(caught.map_or((state, check, maybe), |c| (c, "caught", false)))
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
fn watched(l: &Loaded) -> Option<&Proxy> {
    let stopped = matches!(l, Loaded::Set(r) if r.stop);
    proxy_of(l).filter(|_| !stopped)
}

/// `p` with what was found of it, if it is the one in the record: a try that got no answer from the sites lets a proxy be
/// stored, and one that was caught could be silent to that. Another login makes no other proxy of it.
fn with_marks_of(p: &Proxy, l: &Loaded) -> Proxy {
    let old = proxy_of(l).filter(|o| (&o.host, o.port) == (&p.host, p.port));
    Proxy {
        tampered: old.and_then(|o| o.tampered),
        suspect: old.and_then(|o| o.suspect),
        ..p.clone()
    }
}

/// The record with what was found of its proxy, when it says something else or is not on the disk. "Not caught" is
/// said only by an open watch, and one that was caught opens only by the good word that this needs.
fn marked(now: &Now) -> Option<Record> {
    let Loaded::Set(r) = &now.record else {
        return None;
    };
    let Hold::Proxy(p) = &r.hold else {
        return None;
    };
    // the watch may have begun anew since it was found: what is still to be written stands in the record here
    let told = now.proxy.unwrap_or(Told::NOTHING);
    let (tampered, suspect) = match told.now {
        ProxyNow::Tampered => (p.tampered.or_else(|| Some(crate::api::now())), None),
        ProxyNow::Suspect => (None, told.suspect),
        ProxyNow::Ok(_) => (None, None),
        _ => (p.tampered, p.suspect),
    };
    let same = (tampered, suspect) == (p.tampered, p.suspect);
    (!same || !now.saved).then(|| Record {
        hold: Hold::Proxy(Proxy {
            tampered,
            suspect,
            ..p.clone()
        }),
        stop: r.stop,
    })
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
        let told = place.mine && place.dir.as_deref().is_some_and(ask::told);
        Gate(Arc::new(Inner {
            place,
            can,
            settings: s.clone(),
            made: Made { opts, way_out },
            proxy: tokio::sync::watch::Sender::new(watched(&loaded).map(|p| Watched {
                n: 1,
                proxy: p.clone(),
                ask: false,
            })),
            tries: Default::default(),
            doubt: Default::default(),
            proxies: AtomicU64::new(1),
            used: AtomicBool::new(false),
            again: Default::default(),
            now: Mutex::new(Now {
                held: holds(&loaded),
                none: loaded == Loaded::None,
                record: loaded,
                proxy: None,
                rev: 1,
                saved: true,
                trying: 0,
                witness: false,
                stops: 0,
                presses: 0,
                last_stop: 0,
                last_off: 0,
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

    /// Is a proxy set, whether it can be used now or not?
    pub fn proxied(&self) -> bool {
        proxy_of(&self.0.now.lock().unwrap().record).is_some()
    }

    pub fn proxy(&self) -> tokio::sync::watch::Receiver<Option<Watched>> {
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

    /// What the watch over `w` says. It counts for that one only: what was found of one before it, or of the same before
    /// the owner set it anew, would open or close the way for a proxy that nobody has asked.
    pub fn learned(&self, w: &Watched, told: Told) {
        let mut now = self.0.now.lock().unwrap();
        if self.0.proxy.borrow().as_ref().is_some_and(|p| p.n == w.n) {
            self.show(&mut now, |now| {
                now.proxy = Some(told);
                // at once, and written later (`mark`): whoever has the file first takes the record from here
                if let (Some(r), true) = (marked(now), self.own().is_some()) {
                    now.record = Loaded::Set(r);
                    now.saved = false;
                }
                self.turn(now);
            });
        }
    }

    /// Is what the watch found of the proxy not in the record yet?
    pub fn unmarked(&self) -> bool {
        self.own().is_some() && marked(&self.0.now.lock().unwrap()).is_some()
    }

    /// Writes it there, so that a restart does not forget it. It writes a file: not on the runtime's threads.
    pub fn mark(&self) {
        let _file = self.file();
        let Some(dir) = self.own() else { return };
        let new = marked(&self.0.now.lock().unwrap());
        if let Some(r) = new {
            // it counts here whether the disk takes it or not
            let _ = self.keep(dir, r, true, 0);
        }
    }

    /// Tries a proxy out (`proxied::try_out`), one at a time and only so often: `None` when it is not its turn. Each may
    /// leave a lookup behind that hangs, and nobody is to search the network with this.
    pub async fn prove(&self, p: &Proxy, own_ports: &[u16]) -> Option<Tried> {
        let mut last = self.0.tries.try_lock().ok()?;
        let now = super::clock::now()?;
        last.retain(|t| t.until(now).is_some_and(|ms| ms < 60_000));
        if last.len() >= TRIES {
            return None;
        }
        last.push(now);
        let t = proxied::try_out(&Here::TRY, p, own_ports).await;
        self.tried(p, &t);
        Some(t)
    }

    /// A try that caught the proxy in use: its watch asks both sites now, and not when the next check is due. The try
    /// alone closes nothing, since a wrong login or the owner's own test is no word about what runs.
    fn tried(&self, p: &Proxy, t: &Tried) {
        let now = self.0.now.lock().unwrap();
        let used = watched(&now.record).is_some_and(|o| (&o.host, o.port) == (&p.host, p.port));
        if used && t.caught() {
            self.0.doubt.notify_one();
        }
    }

    /// Something else than the watch caught the proxy in use.
    pub fn doubt(&self) -> Arc<tokio::sync::Notify> {
        self.0.doubt.clone()
    }

    /// From before `prove` until it is stored or refused.
    pub fn trying(&self) -> Trying {
        let mut now = self.0.now.lock().unwrap();
        self.show(&mut now, |now| now.trying += 1);
        Trying(self.clone())
    }

    /// Does this run write the record?
    pub fn keeps(&self) -> bool {
        self.own().is_some()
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
            // one that was stopped meanwhile is proved anew as well: nobody watched it. A mark alone is the watch's own
            // word, and does not start it again
            let same = match (watched(&record), &*self.0.proxy.borrow()) {
                (Some(new), Some(old)) => new.is(&old.proxy),
                (new, old) => new.is_none() && old.is_none(),
            };
            now.none |= record == Loaded::None;
            now.record = record;
            match same {
                true => self.turn(now),
                false => self.anew(now, false),
            }
        });
    }

    /// The proxy in the record has to prove itself from the start.
    fn anew(&self, now: &mut Now, ask: bool) {
        now.proxy = None;
        self.turn(now);
        self.0.proxy.send_modify(|p| {
            let n = self.0.proxies.fetch_add(1, Ordering::SeqCst) + 1;
            *p = watched(&now.record).map(|p| Watched {
                n,
                proxy: p.clone(),
                ask,
            });
        });
    }

    /// Every change of what a page shows goes through here.
    fn show(&self, now: &mut Now, change: impl FnOnce(&mut Now)) {
        let shown = |now: &Now| {
            (
                self.now().n,
                now.counts(),
                now.safe(),
                now.proxy.map(|t| t.checks),
                words(now),
                now.trying > 0,
            )
        };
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
        if *ask == Ask::Off {
            now.last_off = n;
        }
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
            let after = match ask {
                Ask::Stop(true) | Ask::Told => 0,
                // it opens nothing under a stop, and is kept there
                Ask::Proxy(_) => now.last_off,
                _ => now.last_stop,
            };
            if n < after {
                return Err(No::Overtaken);
            }
            if let (Ask::Stop(stop), true) = (ask, now.record == failed) {
                now.owed = *stop;
            }
            (now.record.clone(), now.witness)
        };
        let new = match (ask, &was) {
            (Ask::Vpn(_), _) => return Err(No::NotYet),
            (Ask::Again, _) => {
                if watched(&was).is_none() {
                    return Err(No::Proxyless);
                }
                self.0.again.notify_one();
                return Ok(());
            }
            (Ask::Told, _) => {
                ask::tell(dir).map_err(|e| not_saved(&e.kind().to_string()))?;
                self.0.told.store(true, Ordering::SeqCst);
                return Ok(());
            }
            (Ask::Stop(_) | Ask::Proxy(_), Loaded::Unreadable(_)) => return Err(No::Unreadable),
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
            // whoever sets it has tried it out (`prove`)
            (Ask::Proxy(p), l) => Record {
                stop: matches!(l, Loaded::Set(r) if r.stop),
                hold: Hold::Proxy(with_marks_of(p, l)),
            },
        };
        // a stop pressed after a proxy keeps it closed and takes nothing from it
        let n = if matches!(ask, Ask::Proxy(_)) {
            u64::MAX
        } else {
            n
        };
        self.keep(dir, new, *ask == Ask::Stop(true), n)?;
        if matches!(ask, Ask::Proxy(_)) {
            // it proves itself from the start; one that was caught before is asked again without a press
            let mut now = self.0.now.lock().unwrap();
            self.show(&mut now, |now| self.anew(now, true));
        }
        Ok(())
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
                // a stop over a hold stands on the disk beside the record
                return if closes && same { Ok(()) } else { Err(no) };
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
        // the watch may have found something while it was written, which the file does not say
        let mut counts = new.clone();
        if let Hold::Proxy(p) = &new.hold {
            counts.hold = Hold::Proxy(with_marks_of(p, &now.record));
        }
        let saved = saved && counts == new;
        self.show(&mut now, |now| now.saved = saved);
        if !closes {
            self.0.pressed.store(true, Ordering::SeqCst);
            now.owed = false;
            self.set(&mut now, Loaded::Set(counts));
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
        v["can"] = json!({ "stop": true, "vpn": false, "proxy": true, "test": true, "ask": false, "why": android });
        v["editable"] = json!(own && keeps);
        v["saved"] = json!(now.safe());
        v["names"] = json!(if v["proxy"].is_null() {
            "system"
        } else {
            "proxy"
        });
        v["trying"] = json!(now.trying > 0);
        if let (Some(p), Some((state, check, maybe))) = (v["proxy"].as_object_mut(), words(&now)) {
            let t = now.proxy.unwrap_or(Told::NOTHING);
            p.insert("state".into(), state.into());
            p.insert("check".into(), check.into());
            p.insert("maybeLogin".into(), maybe.into());
            p.insert("checkedAgo".into(), t.checked_ago().into());
        }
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
            proxy: now.proxy.map_or(ProxyNow::Unproven, |t| t.now),
            asked: Asked::Nothing,
            fits: true,
        });
        let want = opts(&way, &record, None, None, &self.0.settings);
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
        let hold = Hold::Proxy(p);
        let g = Gate::with(Loaded::Set(record::Record { stop: false, hold }), s);
        g.told(ProxyNow::Ok(at));
        g
    }

    /// The watch says this of the proxy that is set now.
    pub fn told(&self, now: ProxyNow) {
        let w = self.proxy().borrow().clone().unwrap();
        self.learned(&w, Told::now(now));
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
        self.told(ProxyNow::Down);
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
        let first = g.proxy().borrow().clone().unwrap();
        let other = Proxy {
            port: 1081,
            ..p.clone()
        };
        g.told(ProxyNow::Ok(at));
        assert!(matches!(g.now().way, Way::Proxied(_)) && e.way_out.is_open());
        for now in [
            ProxyNow::Down,
            ProxyNow::Refused,
            ProxyNow::Suspect,
            ProxyNow::Tampered,
        ] {
            g.told(now);
            assert!(g.closed() && !e.way_out.is_open(), "{now:?}");
            g.told(ProxyNow::Ok(at));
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
        g.learned(&first, Told::now(ProxyNow::Ok(at)));
        assert!(why(&g) == Some(Why::Starting), "a word about another proxy");
        g.told(ProxyNow::Ok(([10, 1, 0, 9], 1081).into()));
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
        g.told(ProxyNow::Ok(at));
        assert!(!g.closed() && g.engine().way_out.is_open());
        // it lives elsewhere now: the session is not led there but made again
        g.told(ProxyNow::Ok(([10, 1, 0, 5], 1080).into()));
        assert!(why(&g) == Some(Why::Retie) && !g.engine().way_out.is_open());
        // made without an address it can never send
        let g = start(None);
        assert_eq!(g.engine().way_out.tie(), librqbit::Tie::Pending);
        g.told(ProxyNow::Ok(at));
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
        g.told(ProxyNow::Ok(f.addr));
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
        Gate::start(place.load(1), place, CAN, None, None, &Settings::default())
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
            Gate::start(place.load(1), place, CAN, None, None, &Settings::default())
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
        let second = Gate::start(Loaded::None, place, CAN, None, None, &Default::default());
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
        assert!(["stop", "proxy", "test"]
            .iter()
            .all(|k| v["can"][k] == true));
        assert!(["vpn", "ask"].iter().all(|k| v["can"][k] == false));
        assert_eq!(v["proxy"]["state"], "unproven");
        assert_eq!(v["proxy"]["check"], "never");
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

    use crate::egress::socks::testkit::{FakeProxy, Heard, Manners};

    fn at_fake(f: &FakeProxy, pass: &str) -> Proxy {
        Proxy {
            host: host_ok("127.0.0.1").unwrap(),
            port: f.addr.port(),
            login: login_ok("Tt-user-7", pass),
            by: By::Owner,
            tampered: None,
            suspect: None,
        }
    }

    async fn fake() -> FakeProxy {
        FakeProxy::start(Manners {
            login: Some(("Tt-user-7", "Tt-pass-7")),
            ..Default::default()
        })
        .await
    }

    #[tokio::test]
    async fn a_try_stores_nothing_and_there_are_six_a_minute() {
        let f = fake().await;
        let d = Tmp::new("try");
        let g = at(&d);
        let t = g.prove(&at_fake(&f, "Tt-pass-7"), &[]).await.unwrap();
        // it leads nowhere, so the check says nothing
        assert_eq!(
            (t.answers, t.login, t.check, t.may_be_stored()),
            ("yes", "ok", "unknown", true)
        );
        let names = f.heard().iter().any(|h| matches!(h, Heard::ToName(1, ..)));
        assert!(names, "both sites are asked by name");
        let t = g.prove(&at_fake(&f, "wrong"), &[]).await.unwrap();
        assert_eq!((t.login, t.may_be_stored()), ("refused", false));
        assert!(!format!("{t:?}{}", t.says()).contains("Tt-"));
        let own = [f.addr.port()];
        let heard = f.heard().len();
        let t = g.prove(&at_fake(&f, "Tt-pass-7"), &own).await.unwrap();
        assert_eq!((t.answers, f.heard().len()), ("not-allowed", heard));
        let theirs = Proxy {
            by: By::Plugin("some.plugin".into()),
            ..at_fake(&f, "Tt-pass-7")
        };
        let t = g.prove(&theirs, &[]).await.unwrap();
        assert_eq!((t.answers, f.heard().len()), ("not-allowed", heard));
        for n in 5..=7 {
            let t = g.prove(&theirs, &[]).await;
            assert_eq!(t.is_some(), n <= TRIES, "{n}");
        }
        assert!(!g.closed() && std::fs::read_dir(&d.0).unwrap().count() == 0);
    }

    #[tokio::test]
    async fn one_try_at_a_time() {
        let f = fake().await;
        let g = direct();
        let p = at_fake(&f, "Tt-pass-7");
        let (a, b) = tokio::join!(g.prove(&p, &[]), g.prove(&p, &[]));
        assert!(a.is_some() && b.is_none());
    }

    #[test]
    fn a_proxy_set_closes_and_only_off_leads_back_to_direct() {
        let d = Tmp::new("set-proxy");
        let g = at(&d);
        let Hold::Proxy(p) = proxy() else { panic!() };
        g.change(&Ask::Proxy(p.clone())).unwrap();
        assert!(why(&g) == Some(Why::Starting) && !g.made().way_out.is_open());
        assert!(record::read(&d.0) == set(false, proxy()));
        let to = SocketAddr::from(([10, 1, 0, 9], 1080));
        g.told(ProxyNow::Ok(to));
        assert_eq!(why(&g), Some(Why::Retie), "made for a direct way");
        assert!(g.0.pressed.load(Ordering::SeqCst));

        let g = at(&d);
        assert!(g.closed());
        g.told(ProxyNow::Ok(to));
        let v = g.full(true);
        assert_eq!((&v["way"], &v["names"]), (&json!("proxy"), &json!("proxy")));
        assert_eq!(v["proxy"]["state"], "ok");
        for now in [ProxyNow::Down, ProxyNow::Refused] {
            g.told(now);
            assert!(g.closed() && at(&d).closed());
        }
        assert_eq!(g.full(true)["proxy"]["state"], "refused");
        g.change(&Ask::Stop(true)).unwrap();
        assert_eq!(g.change(&Ask::Again), Err(No::Proxyless), "nobody watches");
        g.change(&Ask::Stop(false)).unwrap();
        g.change(&Ask::Again).unwrap();
        g.change(&Ask::Off).unwrap();
        assert_eq!(why(&g), Some(Why::Retie));
        assert_eq!(g.change(&Ask::Again), Err(No::Proxyless));
        assert!(!at(&d).closed());
        // what could not be written leaves all as it was
        let g = at(&d);
        std::fs::create_dir(d.0.join("gate.json.tmp")).unwrap();
        assert_eq!(g.change(&Ask::Proxy(p)), Err(No::NotSaved));
        assert!(!g.closed() && !g.proxied());
    }

    /// A proxy that was caught, and is silent to the try, would else be opened by being set once more.
    #[test]
    fn one_that_was_caught_keeps_its_mark_when_it_is_set_again() {
        let Hold::Proxy(p) = proxy() else { panic!() };
        let other_login = Proxy {
            login: None,
            ..p.clone()
        };
        let other = Proxy {
            port: p.port + 1,
            ..p.clone()
        };
        for (n, (tampered, suspect)) in [(Some(7), None), (None, Some(1))].into_iter().enumerate() {
            let d = Tmp::new(&format!("marked-again-{n}"));
            let caught = Proxy {
                tampered,
                suspect,
                ..p.clone()
            };
            let Loaded::Set(r) = set(false, Hold::Proxy(caught)) else {
                panic!()
            };
            record::save(&d.0, &r).unwrap();
            let g = at(&d);
            let marks = || match record::read(&d.0) {
                Loaded::Set(Record {
                    hold: Hold::Proxy(p),
                    ..
                }) => (p.tampered, p.suspect),
                _ => panic!(),
            };
            for same in [&p, &other_login] {
                g.change(&Ask::Proxy(same.clone())).unwrap();
                assert!(marks() == (tampered, suspect) && g.closed());
                // and its watch is to ask it again
                assert!(g.proxy().borrow().as_ref().is_some_and(|w| w.ask));
            }
            g.change(&Ask::Proxy(other.clone())).unwrap();
            assert_eq!(marks(), (None, None));
        }
    }

    #[test]
    fn a_stop_over_a_proxy_that_cannot_be_written_lasts_and_can_be_lifted() {
        let d = Tmp::new("stop-over");
        let g = at(&d);
        let Hold::Proxy(p) = proxy() else { panic!() };
        g.change(&Ask::Proxy(p)).unwrap();
        let mark = d.0.join(record::STOP);
        let blocks = d.0.join("gate.json.tmp");
        std::fs::create_dir(&blocks).unwrap();
        g.change(&Ask::Stop(true)).unwrap();
        assert!(mark.exists() && record::read(&d.0) == set(true, proxy()));
        assert_eq!(why(&at(&d)), Some(Why::Stopped), "the next start");
        assert_eq!(g.full(true)["saved"], true);
        // nothing can be written yet, and nothing needs to be
        g.change(&Ask::Stop(false)).unwrap();
        assert!(!mark.exists() && record::read(&d.0) == set(false, proxy()));
        // another run did not make it, so it writes
        g.change(&Ask::Stop(true)).unwrap();
        let g = at(&d);
        assert_eq!(g.change(&Ask::Stop(false)), Err(No::NotSaved));
        assert!(mark.exists() && why(&g) == Some(Why::Stopped));
        std::fs::remove_dir(&blocks).unwrap();
        g.change(&Ask::Stop(false)).unwrap();
        assert!(!mark.exists() && record::read(&d.0) == set(false, proxy()));
        // over no hold, or over no record, it is one that came back
        for hold in [Some(Hold::Off), None] {
            let d = Tmp::new("stop-alone");
            if let Some(hold) = hold {
                record::save(&d.0, &Record { stop: false, hold }).unwrap();
            }
            std::fs::write(d.0.join(record::STOP), b"").unwrap();
            let g = at(&d);
            assert_eq!(why(&g), Some(Why::Unreadable));
            g.change(&Ask::Off).unwrap();
            assert!(!at(&d).closed());
        }
    }

    #[test]
    fn the_revision_rises_with_what_the_watch_says() {
        let g = Gate::with(set(false, proxy()), &Settings::default());
        let rev = || g.short()["rev"].as_u64().unwrap();
        let first = rev();
        g.told(ProxyNow::Down);
        let down = rev();
        assert!(down > first);
        g.told(ProxyNow::Down);
        assert_eq!(rev(), down);
        let w = g.proxy().borrow().clone().unwrap();
        let unchecked = Told {
            cannot_be_checked: true,
            ..Told::now(ProxyNow::Down)
        };
        g.learned(&w, unchecked);
        assert_eq!(rev(), down + 1);
        assert_eq!(g.full(true)["proxy"]["check"], "unknown");
        // a check has ended and found what the last one did
        let once_more = Told {
            checks: 1,
            ..unchecked
        };
        g.learned(&w, once_more);
        assert_eq!(rev(), down + 2);
    }

    #[test]
    fn one_the_record_calls_caught_is_said_to_be_whatever_else_holds() {
        let Hold::Proxy(p) = proxy() else { panic!() };
        for (tampered, suspect, word) in [(Some(7), None, "tampered"), (None, Some(1), "suspect")] {
            let hold = Hold::Proxy(Proxy {
                tampered,
                suspect,
                ..p.clone()
            });
            for stop in [false, true] {
                let g = Gate::with(set(stop, hold.clone()), &Settings::default());
                let said = || {
                    let v = g.full(true);
                    (v["proxy"]["state"].clone(), v["proxy"]["check"].clone())
                };
                // nobody has looked yet, or nobody looks
                assert_eq!(said(), (json!(word), json!("caught")), "stop: {stop}");
                if !stop {
                    g.told(ProxyNow::Down);
                    assert_eq!(said(), (json!(word), json!("caught")));
                }
            }
        }
        let g = Gate::with(set(false, proxy()), &Settings::default());
        g.told(ProxyNow::Suspect);
        assert_eq!(g.full(true)["proxy"]["check"], "caught", "not written yet");
    }

    #[test]
    fn a_finding_not_written_yet_survives_a_new_set_and_a_stop() {
        let Hold::Proxy(p) = proxy() else { panic!() };
        let caught = Told {
            suspect: Some(1),
            ..Told::now(ProxyNow::Suspect)
        };
        let marks = |d: &Tmp| match record::read(&d.0) {
            Loaded::Set(Record {
                hold: Hold::Proxy(p),
                ..
            }) => p.suspect,
            _ => panic!(),
        };
        for stop in [false, true] {
            let d = Tmp::new(&format!("late-mark-{stop}"));
            let g = at(&d);
            g.change(&Ask::Proxy(p.clone())).unwrap();
            let w = g.proxy().borrow().clone().unwrap();
            g.learned(&w, caught);
            // this one gets the file before `mark`
            if stop {
                g.change(&Ask::Stop(true)).unwrap();
            } else {
                g.change(&Ask::Proxy(p.clone())).unwrap();
            }
            g.mark();
            if stop {
                g.change(&Ask::Stop(false)).unwrap();
            }
            assert_eq!(marks(&d), Some(1), "stop: {stop}");
        }
        // found while a record without it was being written, by a stop as by a new set
        for closes in [false, true] {
            let d = Tmp::new(&format!("mark-under-{closes}"));
            let g = at(&d);
            g.change(&Ask::Proxy(p.clone())).unwrap();
            let before = Record {
                stop: false,
                hold: Hold::Proxy(p.clone()),
            };
            let w = g.proxy().borrow().clone().unwrap();
            if closes {
                // as in `keep`: it counts, is written, and then this comes
                record::save(&d.0, &before).unwrap();
                g.learned(&w, caught);
            } else {
                g.learned(&w, caught);
                g.keep(&d.0, before, false, u64::MAX).unwrap();
                g.anew(&mut g.0.now.lock().unwrap(), true);
            }
            assert!(marks(&d).is_none() && g.full(true)["saved"] == false);
            assert!(g.unmarked() && g.closed());
            g.mark();
            assert!(marks(&d) == Some(1) && g.full(true)["saved"] == true && !g.unmarked());
        }
    }

    /// The watch is asked, not told: it closes by what it finds itself.
    #[tokio::test]
    async fn a_try_that_catches_the_proxy_in_use_makes_its_watch_look() {
        let Hold::Proxy(p) = proxy() else { panic!() };
        let g = Gate::with(set(false, proxy()), &Settings::default());
        let tried = |check| Tried {
            answers: "yes",
            login: "ok",
            check,
            at: None,
        };
        let other_login = Proxy {
            login: None,
            ..p.clone()
        };
        let other = Proxy {
            port: p.port + 1,
            ..p.clone()
        };
        for (of, check, asked) in [
            (&p, "failed", true),
            (&other_login, "one-failed", true),
            (&p, "pass", false),
            (&p, "unknown", false),
            (&other, "failed", false),
        ] {
            g.tried(of, &tried(check));
            let doubt = g.doubt();
            let got = tokio::time::timeout(Duration::ZERO, doubt.notified()).await;
            assert_eq!(got.is_ok(), asked, "{check}");
        }
    }

    #[test]
    fn a_try_is_said_while_it_runs_and_off_is_the_last_word() {
        let d = Tmp::new("trying");
        let g = at(&d);
        let said = || {
            let v = g.full(true);
            (v["trying"].as_bool().unwrap(), v["rev"].as_u64().unwrap())
        };
        let (none, first) = said();
        assert!(!none);
        let one = g.trying();
        assert_eq!(said(), (true, first + 1));
        drop(one);
        assert_eq!(said(), (false, first + 2));

        let Hold::Proxy(p) = proxy() else { panic!() };
        let ask = Ask::Proxy(p);
        let early = g.press(&ask);
        g.change(&Ask::Off).unwrap();
        assert_eq!(g.carry_out(&ask, early), Err(No::Overtaken));
        assert!(!g.proxied() && !at(&d).closed());
        // "off" waits for the file still: it was pressed all the same
        let early = g.press(&ask);
        let off = g.press(&Ask::Off);
        assert_eq!(g.carry_out(&ask, early), Err(No::Overtaken));
        g.carry_out(&Ask::Off, off).unwrap();
        // a stop pressed after it, carried out before it or after: the proxy is there, and closed
        for stop_first in [true, false] {
            let d = Tmp::new("trying-stop");
            let g = at(&d);
            let (one, two) = (g.press(&ask), g.press(&Ask::Stop(true)));
            if stop_first {
                g.carry_out(&Ask::Stop(true), two).unwrap();
            }
            g.carry_out(&ask, one).unwrap();
            assert_eq!(why(&g), Some(Why::Stopped));
            if !stop_first {
                g.carry_out(&Ask::Stop(true), two).unwrap();
            }
            assert!(why(&g) == Some(Why::Stopped) && g.full(true)["saved"] == true);
            assert!(record::read(&d.0) == set(true, proxy()));
        }
        // and pressed after "off" it counts
        g.change(&ask).unwrap();
        assert!(g.proxied());
    }
}
