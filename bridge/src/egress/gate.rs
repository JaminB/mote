// The gate: the one way that holds at a moment, its number, and what is given out under it.

use super::ask::{self, Ask, Hint, No};
use super::bound::{self, First, Said};
use super::clock::{self, Moment};
use super::dns::{Dns, Resolver};
use super::record::{self, Bad, Hold, Loaded, Record};
use super::remind::{self, Times};
use super::watch::{self, Adapter, AdapterId, Looks, Sample, Verdict};
use super::way::{
    self, Asked, Can, EngineOpts, Facts, Pass, ProxyNow, Purpose, Route, Tie, Way, Why,
};
use super::{http, names};
use crate::log;
use crate::settings::Settings;
use librqbit::WayOut;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::future::Future;
use std::io;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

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
    /// Under a hold, where the system must not be asked for names. `None`: the system's.
    pub resolver: librqbit::Resolver,
    /// The connection it was held to, up or not. Another one gets a session of its own, with another identity.
    pub held_to: Option<AdapterId>,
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
    /// When the page may remind of a VPN or a proxy.
    times: Mutex<ask::Kept>,
    /// The owner asked for a way that this session cannot take: the restart for it does not wait.
    pressed: AtomicBool,
    /// The record is being written: no restart now.
    writing: AtomicBool,
    /// So many answers to a choice wait for a name: no restart now either, which would cut them off.
    naming: AtomicUsize,
    /// Something of the above has changed that the number of the way does not show.
    news: tokio::sync::Notify,
    says: tokio::sync::watch::Sender<Pass>,
    /// The connection to look at, also while the stop stands over it.
    held: tokio::sync::watch::Sender<Option<AdapterId>>,
    dns: Arc<Dns>,
    /// This computer seems to send through a VPN, by the newest look.
    vpn: AtomicBool,
    /// What this run has offered to hold to. The page gets the place in here as its id, never the system's own.
    offered: Mutex<Vec<AdapterId>>,
}

struct Now {
    record: Loaded,
    /// This run has seen a hold or a stop. From then on "no record" does not count: it ends by the owner's word only.
    held: bool,
    /// Rises with everything of the gate that a page shows, where the number of the way does not.
    rev: u64,
    /// The record on the disk says what stands here.
    saved: bool,
    /// What the watch saw of the chosen connection.
    looks: Looks,
    /// The witness on the disk is that of a stop of this run whose record could not be written.
    witness: bool,
    /// Stops that were pressed and wait for the file. Each holds already, whatever the change before it ends with.
    stops: usize,
    /// How many times the owner asked for something, and which of them was the last stop.
    presses: u64,
    last_stop: u64,
    /// Which of them were choices of a way (a VPN, or neither), without those that came to nothing: the newest one
    /// counts, also when an older one is done after it.
    choices: BTreeSet<u64>,
    /// A stop was pressed while the record could not be read: it is written once that can be.
    owed: bool,
    /// This run has read that nothing was ever set.
    none: bool,
}

impl Now {
    /// Has the owner chosen something else after press `n`?
    fn chosen_after(&self, n: u64) -> bool {
        self.choices.last().is_some_and(|c| n < *c)
    }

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
                ask: matches!(r, Loaded::Set(r) if r.ask),
            }),
        }
    }
}

fn holds(l: &Loaded) -> bool {
    matches!(l, Loaded::Set(r) if r.stop || r.hold != Hold::Off)
}

fn chosen(l: &Loaded) -> Option<AdapterId> {
    match l {
        Loaded::Set(Record {
            hold: Hold::Vpn(id),
            ..
        }) => Some(id.clone()),
        _ => None,
    }
}

impl Gate {
    /// Before the engine's session exists.
    pub fn start(loaded: Loaded, place: Place, first: First, s: &Settings) -> Gate {
        let First { can, looks, vpn } = first;
        let look = looks.newest(clock::now());
        let way = way::decide(&Facts {
            record: &loaded,
            can,
            was: &Way::Closed(Why::Starting),
            first: true,
            look,
            proxy: ProxyNow::Unproven,
            asked: Asked::Nothing,
            fits: true,
        });
        let found = match look.map(|l| l.verdict) {
            Some(Verdict::Through(a)) => Some(a),
            _ => None,
        };
        let opts = opts(&way, &loaded, found, s);
        let way_out = match opts.open {
            true => WayOut::open(tie(&opts.tie)),
            false => WayOut::shut(tie(&opts.tie)),
        };
        let says = tokio::sync::watch::Sender::new(Pass { n: 1, way });
        let dns = Arc::new(Dns::default());
        // a session that is not made for a hold is never opened to one
        let resolver = (opts.tie != Tie::None).then(|| {
            Arc::new(Resolver::new(says.subscribe(), dns.clone())) as Arc<dyn librqbit::Resolve>
        });
        let now = crate::api::now();
        let times = match &place.dir {
            Some(d) if place.mine => ask::times(d, now),
            _ => ask::Kept::none(now),
        };
        Gate(Arc::new(Inner {
            place,
            can,
            settings: s.clone(),
            made: Made {
                opts,
                way_out,
                resolver,
                held_to: chosen(&loaded),
            },
            held: tokio::sync::watch::Sender::new(chosen(&loaded)),
            now: Mutex::new(Now {
                held: holds(&loaded),
                none: loaded == Loaded::None,
                record: loaded,
                rev: 1,
                saved: true,
                looks,
                witness: false,
                stops: 0,
                presses: 0,
                last_stop: 0,
                choices: BTreeSet::new(),
                owed: false,
            }),
            file: Mutex::new(()),
            times: Mutex::new(times),
            pressed: AtomicBool::new(false),
            writing: AtomicBool::new(false),
            naming: AtomicUsize::new(0),
            news: tokio::sync::Notify::new(),
            says,
            dns,
            vpn: AtomicBool::new(vpn),
            offered: Mutex::default(),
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
            let to = chosen(&record);
            // the owner's word, also where only another bridge heard it. Read badly for a moment is none
            let word = |l: &Loaded| matches!(l, Loaded::Set(_));
            if now.record != record && word(&now.record) && word(&record) {
                now.looks.forgive();
            }
            now.none |= record == Loaded::None;
            now.record = record;
            self.turn(now, clock::now());
            // the watch begins, ends or looks at another one
            self.0.held.send_if_modified(|held| {
                let other = *held != to;
                *held = to;
                other
            });
        });
    }

    /// Every change of what a page shows goes through here.
    fn show(&self, now: &mut Now, change: impl FnOnce(&mut Now)) {
        let shown = |now: &Now| {
            let there = now.looks.number().is_some();
            (self.now().n, now.counts(), now.safe(), there)
        };
        let was = shown(now);
        change(now);
        now.rev += u64::from(shown(now) != was);
    }

    /// All that counts is on the disk, and nothing is on its way there.
    fn kept(&self) -> bool {
        let now = self.0.now.lock().unwrap();
        let naming = self.0.naming.load(Ordering::SeqCst) > 0;
        now.safe() && now.stops == 0 && !naming && !self.0.writing.load(Ordering::SeqCst)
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
        // one that cannot be had takes the place of none
        let chooses = match ask {
            Ask::Vpn(id) => self.may_hold(id).is_ok(),
            Ask::Off => self.own().is_some(),
            _ => false,
        };
        let mut now = self.0.now.lock().unwrap();
        now.presses += 1;
        let n = now.presses;
        if chooses {
            now.choices.insert(n);
        }
        if *ask == Ask::Stop(true) && self.own().is_some() {
            now.last_stop = n;
            self.show(&mut now, |now| {
                now.stops += 1;
                self.turn(now, clock::now());
            });
        }
        n
    }

    /// What was asked for as number `n`, on the disk when this returns `Ok`; once for each `press`. It writes a file:
    /// not on the runtime's threads.
    pub fn carry_out(&self, ask: &Ask, n: u64) -> Result<(), No> {
        let done = self.asked(ask, n);
        if *ask == Ask::Off {
            self.chose(n, done.is_ok());
        }
        if *ask == Ask::Stop(true) && self.own().is_some() {
            let mut now = self.0.now.lock().unwrap();
            self.show(&mut now, |now| {
                now.stops -= 1;
                self.turn(now, clock::now());
            });
        }
        done
    }

    /// The choice of press `n` is done, or came to nothing: then the one before it counts again.
    fn chose(&self, n: u64, done: bool) {
        let mut now = self.0.now.lock().unwrap();
        if done {
            now.choices.retain(|c| *c >= n);
        } else {
            now.choices.remove(&n);
        }
    }

    fn asked(&self, ask: &Ask, n: u64) -> Result<(), No> {
        let _file = self.file();
        let dir = self.own().ok_or(No::NotHere)?;
        let failed = Loaded::Unreadable(Bad::ReadFailed);
        if *ask == Ask::Stop(true) && self.0.now.lock().unwrap().record == failed {
            // it may be readable again by now
            self.reread(record::read(dir));
        }
        let (was, witness) = {
            let mut now = self.0.now.lock().unwrap();
            let opens = !matches!(ask, Ask::Stop(true) | Ask::Hint(_));
            if opens && n < now.last_stop || *ask == Ask::Off && now.chosen_after(n) {
                return Err(No::Overtaken);
            }
            if let (Ask::Stop(stop), true) = (ask, now.record == failed) {
                now.owed = *stop;
            }
            (now.record.clone(), now.witness)
        };
        let new = match (ask, &was) {
            (Ask::Vpn(_) | Ask::Proxy(_), _) => return Err(No::NotYet),
            (Ask::Hint(h), _) => {
                let to = match h {
                    Hint::Later => remind::answered,
                    Hint::Never => remind::never,
                    Hint::Again => remind::again,
                };
                let kept = self.keep_times(dir, to);
                return kept.map_err(|e| not_saved(&e.kind().to_string()));
            }
            (Ask::Stop(_), Loaded::Unreadable(_)) => return Err(No::Unreadable),
            // what is off already needs no file
            (Ask::Stop(false), Loaded::None) if !witness => return Ok(()),
            (Ask::Off, Loaded::None) if !witness => {
                self.chosen_now(dir);
                return Ok(());
            }
            (Ask::Stop(stop), Loaded::None) => Record {
                stop: *stop,
                hold: Hold::Off,
                ask: false,
            },
            (Ask::Stop(stop), Loaded::Set(r)) => Record {
                stop: *stop,
                hold: r.hold.clone(),
                ask: r.ask,
            },
            (Ask::Off, l) => Record {
                stop: matches!(l, Loaded::Set(r) if r.stop),
                hold: Hold::Off,
                ask: false,
            },
        };
        self.keep(dir, new, *ask == Ask::Stop(true), n)?;
        if *ask == Ask::Off {
            self.chosen_now(dir);
        }
        Ok(())
    }

    /// The owner has chosen a way: no reminder for a while.
    fn chosen_now(&self, dir: &std::path::Path) {
        // one that cannot be written counts for this run
        let _ = self.keep_times(dir, remind::chose);
    }

    /// With `file` held.
    fn keep_times(
        &self,
        dir: &std::path::Path,
        to: impl FnOnce(Times, u64) -> Times,
    ) -> io::Result<()> {
        // only under `file` does anything change it
        let was = *self.0.times.lock().unwrap();
        let (new, done) = ask::change_times(dir, was, crate::api::now(), to);
        *self.0.times.lock().unwrap() = new;
        done
    }

    /// The clock was set back, or was not set at the start: the wait begins now, also for the next run.
    async fn mend_times(&self) {
        let t = self.0.times.lock().unwrap().t;
        let wrong = remind::mend(t, crate::api::now()).1;
        if !wrong || self.own().is_none() {
            return;
        }
        let gate = self.clone();
        let work = move || {
            let _file = gate.file();
            if let Some(dir) = gate.own() {
                let _ = gate.keep_times(dir, |t, now| remind::mend(t, now).0);
            }
        };
        let _ = tokio::task::spawn_blocking(work).await;
    }

    /// With `file` held. `closes`: it counts before it is written, and still does if that fails. Anything else
    /// counts only once it is written, or where the disk holds back nothing that it would lift, and not if a stop
    /// was pressed after it (`n`: when it was).
    fn keep(&self, dir: &std::path::Path, new: Record, closes: bool, n: u64) -> Result<(), No> {
        self.0.writing.store(true, Ordering::SeqCst);
        let kept = self.write(dir, new, closes, n);
        self.0.writing.store(false, Ordering::SeqCst);
        self.0.news.notify_one();
        kept
    }

    fn write(&self, dir: &std::path::Path, new: Record, closes: bool, n: u64) -> Result<(), No> {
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
        if !closes || matches!(new.hold, Hold::Vpn(_)) {
            self.0.pressed.store(true, Ordering::SeqCst);
        }
        if !closes {
            now.owed = false;
            now.looks.forgive();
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
                ask: false,
            },
        };
        let what = record::to_json(&r);
        for k in ["stop", "hold", "proxy"] {
            v[k] = what[k].clone();
        }
        if let Hold::Vpn(id) = &r.hold {
            // as in `offer`: the page goes on saying that it looks like the normal connection
            v["hold"]["kind"] = json!(id.kind.word());
            v["hold"]["there"] = json!(now.looks.number().is_some());
            v["hold"]["v6"] = json!(super::rules::BOUND_V6);
        }
        let keeps = self.own().is_some();
        let vpn = self.0.can.tie;
        let why = match vpn {
            true => None,
            false if cfg!(target_os = "android") => Some("android"),
            false => Some("unsupported"),
        };
        v["v"] = json!(1);
        v["can"] = json!({ "stop": true, "vpn": vpn, "proxy": false, "ask": false, "look": bound::CAN_LOOK, "why": why });
        v["editable"] = json!(own && keeps);
        v["saved"] = json!(now.safe());
        v["names"] = match r.hold {
            // null: nothing was asked for yet
            Hold::Vpn(_) => json!(self.0.dns.found().map(|n| n.word())),
            _ => json!("system"),
        };
        v["vpn"] = json!(match self.0.vpn.load(Ordering::SeqCst) {
            true => "likely",
            false => "unknown",
        });
        let t = self.0.times.lock().unwrap().t;
        v["remind"] = match own && keeps {
            true => remind::to_json(&t, crate::api::now()),
            false => Value::Null,
        };
        // for a page from before the reminder
        v["hint"] = json!(keeps && t.n == 0 && !t.never);
        v
    }

    /// Decide again, under the lock, so that two changes cannot cross. The engine is shut or opened first; then
    /// whoever goes by the old number is told.
    fn turn(&self, now: &Now, at: Option<Moment>) {
        let was = self.now();
        let record = now.counts();
        let look = now.looks.newest(at);
        let settings = &self.0.settings;
        // asked before the way is open: what needs a restart need not wait for the connection to settle
        let fits = match look.map(|l| l.verdict) {
            Some(Verdict::Through(a)) => {
                let want = opts(&Way::Bound(a.clone()), &record, None, settings);
                self.carries(&want, &record)
            }
            _ => true,
        };
        let mut way = way::decide(&Facts {
            record: &record,
            can: self.0.can,
            was: &was.way,
            first: false,
            look,
            proxy: ProxyNow::Unproven,
            asked: Asked::Nothing,
            fits,
        });
        let want = opts(&way, &record, None, settings);
        if want.open && !self.carries(&want, &record) {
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

/// Under a VPN hold.
impl Gate {
    pub fn can_tie(&self) -> bool {
        self.0.can.tie
    }

    /// The connection to look at.
    pub fn held(&self) -> tokio::sync::watch::Receiver<Option<AdapterId>> {
        self.0.held.subscribe()
    }

    /// The chosen adapter's, by the newest look.
    pub fn number(&self) -> Option<u32> {
        self.0.now.lock().unwrap().looks.number()
    }

    /// The watch looked. `got`: `None` when it could not.
    pub fn looked(&self, id: &AdapterId, got: Option<&Sample>, said: Said, at: Option<Moment>) {
        if let Some(s) = got {
            let vpn = watch::likely(s).is_some();
            self.0.vpn.store(vpn, Ordering::SeqCst);
        }
        let mut now = self.0.now.lock().unwrap();
        self.show(&mut now, |now| {
            if said.went {
                now.looks.went();
            }
            if said.aside {
                now.looks.turned(id);
            }
            bound::add(&mut now.looks, id, got, at);
            self.turn(now, at);
        });
    }

    /// Nothing new but the time: a look that is too old closes.
    pub fn again(&self, at: Option<Moment>) {
        let mut now = self.0.now.lock().unwrap();
        self.show(&mut now, |now| self.turn(now, at));
    }

    /// The same tie once more, for sockets of the engine that could not take it.
    pub fn tie_again(&self) {
        let _now = self.0.now.lock().unwrap();
        if let Way::Bound(a) = self.now().way {
            self.0.made.way_out.set_open(tie(&Tie::to(&a)));
        }
    }

    pub fn say_untied(&self) {
        let l =
            "Torrent traffic: some connections cannot be held to the chosen one and stay silent";
        log::line(log::Level::Warn, l);
    }

    /// `full`, with a look of this moment: whether there is a VPN, and what can be held to.
    pub async fn full_now(&self, own: bool) -> Value {
        let got = bound::plain_look().await;
        if let Some(s) = &got {
            let vpn = watch::likely(s).is_some();
            self.0.vpn.store(vpn, Ordering::SeqCst);
        }
        self.mend_times().await;
        let mut v = self.full(own);
        if let (true, true, Some(s)) = (v["editable"] == true, self.0.can.tie, got) {
            v["offer"] = watch::offer(&s).iter().map(|o| self.offer(o)).collect();
        }
        v
    }

    fn offer(&self, o: &watch::Offer) -> Value {
        let mut all = self.0.offered.lock().unwrap();
        let at = all.iter().position(|a| *a == o.who).unwrap_or(all.len());
        if at == all.len() {
            all.push(o.who.clone());
        }
        let reason = o.no.map(|watch::NoUse::Ipv6Only| No::Ipv6Only.word());
        json!({
            "id": format!("a{}", at + 1), "name": o.who.name, "kind": o.who.kind.word(),
            "usable": reason.is_none(), "reason": reason,
        })
    }

    /// The owner chose the connection offered as `id`, with press number `n`. It is looked at first; then it counts, and
    /// then it is written. Last a name is looked up through it, so that the answer can say whether names are found there;
    /// it is held to all the same if none is.
    pub async fn hold(&self, id: &str, n: u64) -> Result<(), No> {
        let done = self.held_to(id, n).await;
        // one that could not be saved counts for this run
        self.chose(n, matches!(done, Ok(()) | Err(No::NotSaved)));
        done
    }

    async fn held_to(&self, id: &str, n: u64) -> Result<(), No> {
        let chosen = self.may_hold(id)?;
        let got = bound::look_now(&chosen).await;
        let s = got.as_ref().ok_or(No::VpnOff)?;
        let v6 = |o: &watch::Offer| o.who == chosen && o.no.is_some();
        let a = match watch::judge(&chosen, s, bound::OS) {
            Verdict::Through(a) => a,
            Verdict::Twice => return Err(No::VpnTwice),
            _ if watch::offer(s).iter().any(v6) => return Err(No::Ipv6Only),
            _ => return Err(No::VpnOff),
        };
        let gate = self.clone();
        let _naming = Naming::of(self);
        let kept = tokio::task::spawn_blocking(move || {
            let _file = gate.file();
            // asked again under the lock
            gate.may_hold_now()?;
            gate.take_hold(chosen, got.as_ref(), n)
        });
        kept.await.unwrap_or(Err(No::NotSaved))?;
        self.try_a_name(&a).await;
        Ok(())
    }

    fn may_hold(&self, id: &str) -> Result<AdapterId, No> {
        self.may_hold_now()?;
        let n = id.strip_prefix('a').and_then(|n| n.parse::<usize>().ok());
        let all = self.0.offered.lock().unwrap();
        let its = n.and_then(|n| all.get(n.checked_sub(1)?));
        its.cloned().ok_or(No::NotOffered)
    }

    fn may_hold_now(&self) -> Result<(), No> {
        self.own().ok_or(No::NotHere)?;
        if !self.0.can.tie {
            return Err(No::NotYet);
        }
        // a tied socket does not reach a proxy on this computer
        match &self.0.now.lock().unwrap().record {
            Loaded::Set(r) if matches!(r.hold, Hold::Proxy(_)) => Err(No::HoldAndProxy),
            _ => Ok(()),
        }
    }

    /// The tracker list's host, which this bridge asks for in any case.
    async fn try_a_name(&self, a: &Adapter) {
        let name = crate::tracklist::HOSTS[0];
        if let Ok(place) = names::places().try_acquire_owned() {
            // the outcome stands in `dns`
            let _ = self.0.dns.lookup(place, a, name).await;
        }
    }

    /// With `file` held.
    fn take_hold(&self, id: AdapterId, got: Option<&Sample>, n: u64) -> Result<(), No> {
        let dir = self.own().ok_or(No::NotHere)?;
        let stop = {
            let mut now = self.0.now.lock().unwrap();
            if now.chosen_after(n) {
                return Err(No::Overtaken);
            }
            // what was found of another one says nothing about this one
            self.0.dns.forget();
            now.looks.forgive();
            bound::add(&mut now.looks, &id, got, clock::now());
            // one that is still to be written too
            let owed = std::mem::take(&mut now.owed);
            owed || matches!(now.counts(), Loaded::Set(r) if r.stop)
        };
        let hold = Hold::Vpn(id);
        // it opens nothing, so a later stop does not call it off: both stand then
        let new = Record {
            stop,
            hold,
            ask: false,
        };
        self.keep(dir, new, true, 0)?;
        self.chosen_now(dir);
        Ok(())
    }
}

/// While this lives the bridge does not start again by itself.
struct Naming(Gate);

impl Naming {
    fn of(gate: &Gate) -> Naming {
        gate.0.naming.fetch_add(1, Ordering::SeqCst);
        Naming(gate.clone())
    }
}

impl Drop for Naming {
    fn drop(&mut self) {
        self.0 .0.naming.fetch_sub(1, Ordering::SeqCst);
        self.0 .0.news.notify_one();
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
    /// The way that holds is one this kind of request cannot take yet (G14: through the proxy).
    NoWay,
    /// Under a VPN hold there is no IPv6.
    NoV6,
    /// The system's own error.
    Io(io::ErrorKind),
    /// No HTTP client could be made.
    Setup(String),
}

/// What torrents and plugins may use in place of sockets of their own. Each asks for whom it is; `way::policy` has the
/// rule.
impl Gate {
    /// The number of the way that holds, if this traffic may go now, and the adapter it is held to.
    fn pass(&self, who: Purpose) -> Result<(u64, Option<Adapter>), GateErr> {
        let p = self.now();
        leaves(who, &p.way).map(|on| (p.n, on))
    }

    /// `work`, which ends at the next change of the way unless the gate does not hold such traffic. Only a choice to go
    /// on without a hold leaves a plugin's request alone.
    pub async fn run<T>(&self, who: Purpose, work: impl Future<Output = T>) -> Result<T, GateErr> {
        let mut state = self.state();
        let mut was = state.borrow_and_update().clone();
        leaves(who, &was.way)?;
        let free = way::policy(who, &Way::Closed(Why::Starting)) == Route::Plain;
        let ended = async {
            // the other end is in `self`
            while state.changed().await.is_ok() {
                let now = state.borrow_and_update().clone();
                // "go on without": it was under way before the choice, and may go on just so. With nothing in between:
                // what a stop ended stays ended
                let went_on = was.way == Way::Closed(Why::Choose) && now.way == Way::Direct;
                if !free && !(went_on && now.n == was.n + 1) {
                    return GateErr::Changed;
                }
                if let Err(e) = leaves(who, &now.way) {
                    return e;
                }
                was = now;
            }
            std::future::pending().await
        };
        tokio::select! {
            biased;
            e = ended => Err(e),
            r = work => Ok(r),
        }
    }

    /// The addresses of `name`. While the gate is closed, and under a VPN hold, the system is not asked: the question
    /// itself would go out by any adapter.
    pub async fn lookup(
        &self,
        place: tokio::sync::OwnedSemaphorePermit,
        name: &str,
        port: u16,
        who: Purpose,
    ) -> Result<Vec<SocketAddr>, GateErr> {
        let on = self.pass(who)?.1;
        let asked = async {
            let Some(a) = on else {
                return names::lookup(place, name, port).await;
            };
            let all = self.0.dns.lookup(place, &a, name).await?;
            Ok(all.into_iter().map(|a| (a, port).into()).collect())
        };
        let got = self.run(who, asked).await?;
        got.map_err(|e| GateErr::Io(e.kind()))
    }

    /// A UDP socket and the number it was made under: it is not to be used under another.
    pub async fn udp(
        &self,
        at: SocketAddr,
        who: Purpose,
    ) -> Result<(u64, tokio::net::UdpSocket), GateErr> {
        let (n, on) = self.pass(who)?;
        let s = match on {
            Some(_) if at.is_ipv6() => return Err(GateErr::NoV6),
            Some(a) => bound::udp(&a).await,
            None => tokio::net::UdpSocket::bind(at).await,
        };
        Ok((n, s.map_err(|e| GateErr::Io(e.kind()))?))
    }

    /// A client for one request to checked addresses. The request itself goes into `run`.
    pub fn http(
        &self,
        who: Purpose,
        name: Option<&str>,
        addrs: &[SocketAddr],
    ) -> Result<reqwest::Client, GateErr> {
        let (_, on) = self.pass(who)?;
        let v4 = |a: &&SocketAddr| on.is_none() || a.is_ipv4();
        let to: Vec<SocketAddr> = addrs.iter().filter(v4).copied().collect();
        if to.is_empty() && !addrs.is_empty() {
            return Err(GateErr::NoV6);
        }
        http::client(name, &to, on.as_ref()).map_err(GateErr::Setup)
    }

    /// Asked for each answer to a request of `http`: under a VPN hold it must have gone out from the VPN's address. One that
    /// did not has gone out already; its answer is not used, and the watch closes the gate.
    pub fn sent(&self, who: Purpose, r: &reqwest::Response) -> Result<(), GateErr> {
        let Some(a) = self.pass(who)?.1 else {
            return Ok(());
        };
        let from = http::sent_from(r).ok_or(GateErr::NoWay)?;
        bound::from(&a, from).map_err(|e| GateErr::Io(e.kind()))
    }

    /// Can the live session be opened as `want`, for this record?
    fn carries(&self, want: &EngineOpts, record: &Loaded) -> bool {
        let made = &self.0.made;
        let other = chosen(record).is_some_and(|id| made.held_to != Some(id));
        !other && carries(&made.opts, want)
    }
}

/// The adapter it is held to, or `None` for any.
fn leaves(who: Purpose, way: &Way) -> Result<Option<Adapter>, GateErr> {
    match (way::policy(who, way), way) {
        (Route::Plain, _) => Ok(None),
        (Route::Through, Way::Bound(a)) => Ok(Some(a.clone())),
        (Route::Through, _) => Err(GateErr::NoWay),
        (Route::Refuse(why), _) => Err(GateErr::Closed(why)),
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

/// Can a session made so be opened as this one? What it was made without does not come later, and one made for no hold
/// takes none, nor the other way round: it gets a new identity, so that no tracker and no node can put the two
/// addresses together. For the same connection with a new address the engine makes its sockets anew.
fn carries(made: &EngineOpts, want: &EngineOpts) -> bool {
    let mut made = made.clone();
    made.open = want.open;
    if made.tie != Tie::None && want.tie != Tie::None {
        made.tie = want.tie.clone();
    }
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
            Why::Choose => "Torrent traffic: stopped until it is chosen how torrents connect",
            Why::Starting => "Torrent traffic: stopped until the way out is certain",
            Why::VpnGone => "Torrent traffic: stopped, the chosen connection is not there",
            Why::VpnAside => {
                "Torrent traffic: stopped, the system sends past the chosen connection"
            }
            Why::VpnTurned => {
                "Torrent traffic: stopped, a connection was sent past the chosen connection"
            }
            Why::VpnTwice => {
                "Torrent traffic: stopped, two connections of this computer have the same address"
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
            _ = gate.0.news.notified() => {}
            _ = tick.tick() => {
                if gate.rereads() {
                    let gate = gate.clone();
                    let _ = tokio::task::spawn_blocking(move || gate.look_again()).await;
                }
            }
        }
        // what is not on the disk would be forgotten by the restart, and with it the hold
        let retie = gate.kept() && gate.now().way == Way::Closed(Why::Retie);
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

    /// By the record that lies there. No connection can be held to.
    pub fn at(place: Place) -> Gate {
        let s = Settings::default();
        Gate::start(place.load(1), place, First::default(), &s)
    }

    pub fn with(loaded: Loaded, s: &Settings) -> Gate {
        let place = Place {
            dir: None,
            mine: false,
        };
        Gate::start(loaded, place, First::default(), s)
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
        let r = Loaded::Set(record::Record {
            stop,
            hold,
            ask: false,
        });
        self.set(&mut self.0.now.lock().unwrap(), r);
    }
}

#[cfg(test)]
mod tests {
    use super::super::record::{host_ok, login_ok, By, Proxy, Record};
    use super::super::rules;
    use super::super::watch::Kind;
    use super::*;
    use std::net::Ipv4Addr;

    fn set(stop: bool, hold: Hold) -> Loaded {
        Loaded::Set(Record {
            stop,
            hold,
            ask: false,
        })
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
        let mut looks = Looks::default();
        if let Some(v) = v {
            let there = matches!(v, Verdict::Through(_)).then_some(7);
            looks.add(&id, v.clone(), there, clock::now().unwrap());
        }
        let first = First {
            can: CAN_TIE,
            looks,
            vpn: false,
        };
        let place = Place {
            dir: None,
            mine: false,
        };
        let r = set(false, Hold::Vpn(id.clone()));
        Gate::start(r, place, first, &Settings::default())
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

    fn up(last: u8) -> Verdict {
        Verdict::Through(Adapter {
            id: vpn(),
            v4: [198, 51, 100, last].into(),
            seen: 0,
        })
    }

    /// A run under a hold, and looks one after another: seconds from now, so that the real clock is always before.
    struct Run {
        g: Gate,
        s: u64,
    }

    impl Run {
        fn new() -> Run {
            Run {
                g: held(Some(&up(7))),
                s: 1_000_000_000,
            }
        }

        /// One second later; the adapter's number, or that it is away.
        fn look(&mut self, v: Verdict, number: Option<u32>) -> &mut Run {
            self.s += 1000;
            let at = Moment::at(self.s);
            let mut now = self.g.0.now.lock().unwrap();
            self.g.show(&mut now, |now| {
                now.looks.add(&vpn(), v, number, at);
                self.g.turn(now, Some(at));
            });
            drop(now);
            self
        }

        fn up(&mut self, last: u8) -> &mut Run {
            self.look(up(last), Some(7))
        }

        /// Looks that all find it, until it is open: how many that took.
        fn until_open(&mut self, last: u8) -> usize {
            for n in 1..20 {
                if !self.up(last).g.closed() {
                    return n;
                }
            }
            panic!("it never opens")
        }

        fn open(&self) -> bool {
            let engine = self.g.engine().way_out.is_open();
            assert_eq!(engine, !self.g.closed(), "the engine as the gate");
            engine
        }

        fn tie(&self) -> (Ipv4Addr, u64) {
            match self.g.engine().way_out.tie() {
                librqbit::Tie::Device { v4, seen, .. } => (v4, seen),
                t => panic!("{t:?}"),
            }
        }
    }

    #[test]
    fn gone_closes_at_once_and_back_opens_after_settle_without_a_restart() {
        let mut r = Run::new();
        r.until_open(7);
        let before = r.tie();
        r.look(Verdict::Gone, None);
        assert!(!r.open() && why(&r.g) == Some(Why::VpnGone));
        r.up(7);
        assert!(!r.open() && why(&r.g) == Some(Why::Starting));
        assert!(r.until_open(7) >= 3 && r.open());
        // the same address and number: what was tied before is not used again
        assert_eq!(r.tie(), (before.0, before.1 + 1));
        assert_ne!(why(&r.g), Some(Why::Retie));
    }

    #[test]
    fn a_new_address_sets_the_tie_anew() {
        let mut r = Run::new();
        r.until_open(7);
        r.up(8);
        assert!(!r.open(), "never from one to the other");
        r.until_open(8);
        assert_eq!(r.tie().0, Ipv4Addr::new(198, 51, 100, 8));
    }

    #[test]
    fn flicker_does_not_open() {
        let mut r = Run::new();
        r.until_open(7);
        for _ in 0..20 {
            r.look(Verdict::Gone, None);
            assert!(!r.open());
            r.up(7).up(7);
            assert!(!r.open());
        }
    }

    #[test]
    fn whatever_is_not_through_closes() {
        for (v, want) in [
            (Verdict::Aside { by: None }, Why::VpnAside),
            (Verdict::Twice, Why::VpnTwice),
            (Verdict::Unclear, Why::Starting),
            (Verdict::Gone, Why::VpnGone),
        ] {
            let mut r = Run::new();
            r.until_open(7);
            r.look(v, Some(7));
            assert!(!r.open() && why(&r.g) == Some(want));
        }
    }

    #[test]
    fn a_silent_watch_closes_and_a_late_look_is_a_wake() {
        let mut r = Run::new();
        r.until_open(7);
        let fresh = rules::FRESH.as_millis() as u64;
        r.g.again(Some(Moment::at(r.s + fresh)));
        assert!(r.open());
        r.g.again(Some(Moment::at(r.s + fresh + 1)));
        assert!(!r.open() && why(&r.g) == Some(Why::Starting));
        let mut r = Run::new();
        r.until_open(7);
        r.g.again(None);
        assert!(!r.open(), "no clock");
        // a sleep, and the first look after it finds all as it was
        let mut r = Run::new();
        r.until_open(7);
        r.s += 3_600_000;
        r.up(7);
        assert!(!r.open());
        assert!(r.until_open(7) >= 3);
    }

    /// A look with what was heard beside it.
    #[test]
    fn a_going_that_no_look_saw_closes_and_so_does_a_failed_look() {
        let gone = Said {
            went: true,
            aside: false,
        };
        for (said, want) in [(gone, Why::Starting), (Said::default(), Why::Starting)] {
            let mut r = Run::new();
            r.until_open(7);
            r.s += 1000;
            r.g.looked(&vpn(), None, said, Some(Moment::at(r.s)));
            assert!(!r.open() && why(&r.g) == Some(want));
        }
    }

    const ASIDE: Said = Said {
        went: false,
        aside: true,
    };

    impl Run {
        /// Looks that say all is well, for a minute.
        fn stays_shut(&mut self) {
            for _ in 0..60 {
                self.up(7);
                assert!(!self.open());
                assert_eq!(why(&self.g), Some(Why::VpnTurned));
            }
        }

        fn turned(record: Loaded, d: Option<&Tmp>) -> Run {
            let mut r = Run::new();
            if let Some(d) = d {
                let place = Place {
                    dir: Some(d.0.clone()),
                    mine: true,
                };
                let first = First {
                    can: CAN_TIE,
                    ..First::default()
                };
                r.g = Gate::start(record, place, first, &Settings::default());
            }
            r.until_open(7);
            r.s += 1000;
            r.g.looked(&vpn(), None, ASIDE, Some(Moment::at(r.s)));
            r.stays_shut();
            r
        }
    }

    #[test]
    fn a_redirected_connection_does_not_open_again_by_itself() {
        let hold = || set(false, Hold::Vpn(vpn()));
        // neither do a look that failed, one that says little, or a sleep
        let mut r = Run::turned(hold(), None);
        r.g.looked(&vpn(), None, Said::default(), Some(Moment::at(r.s + 1)));
        r.stays_shut();
        r.look(Verdict::Unclear, None).look(Verdict::Gone, Some(7));
        r.s += 3_600_000;
        r.stays_shut();
        // nor a moment in which another bridge's record could not be read
        r.g.reread(Loaded::Unreadable(Bad::ReadFailed));
        r.g.reread(hold());
        r.stays_shut();
        // another address is no going
        r.look(up(8), Some(7));
        assert_eq!(why(&r.g), Some(Why::VpnTurned));
        // it went and came back
        r.look(Verdict::Gone, None);
        assert_eq!(why(&r.g), Some(Why::VpnGone));
        assert!(r.until_open(7) >= 3);
        // from the second time on nothing but the owner opens it, and it is never said to be only gone
        let turn = |r: &mut Run| {
            r.s += 1000;
            r.g.looked(&vpn(), None, ASIDE, Some(Moment::at(r.s)));
        };
        turn(&mut r);
        for _ in 0..3 {
            r.look(Verdict::Gone, None);
            assert_eq!(why(&r.g), Some(Why::VpnTurned));
            r.stays_shut();
        }
        r.g.0.now.lock().unwrap().looks.forgive();
        r.until_open(7);
        turn(&mut r);
        r.look(Verdict::Gone, None);
        r.stays_shut();
        // several at once are one time
        let mut r = Run::turned(hold(), None);
        turn(&mut r);
        r.look(Verdict::Gone, None);
        r.until_open(7);
        // the same where only the system told of it
        let mut r = Run::turned(hold(), None);
        r.s += 1000;
        let went = Said {
            went: true,
            aside: false,
        };
        r.g.looked(&vpn(), None, went, Some(Moment::at(r.s)));
        r.until_open(7);
        // turned round and gone by the time of the look
        let mut r = Run::new();
        r.until_open(7);
        r.s += 1000;
        let empty = Sample {
            at: Moment::at(r.s),
            ifaces: vec![],
            routes: vec![],
            tied: vec![],
        };
        r.g.looked(&vpn(), Some(&empty), ASIDE, Some(Moment::at(r.s)));
        assert_eq!(why(&r.g), Some(Why::VpnGone));
        r.until_open(7);
    }

    #[test]
    fn the_owner_opens_again_after_a_redirected_connection() {
        let hold = || set(false, Hold::Vpn(vpn()));
        let d = Tmp::new("turned");
        let Loaded::Set(r) = hold() else { panic!() };
        record::save(&d.0, &r).unwrap();
        // "go on", though nothing was stopped
        let mut r = Run::turned(hold(), Some(&d));
        r.g.change(&Ask::Stop(false)).unwrap();
        r.until_open(7);
        // the same one chosen again
        let mut r = Run::turned(hold(), Some(&d));
        take(&r.g, vpn()).unwrap();
        r.until_open(7);
        // a stop and "go on"
        let mut r = Run::turned(hold(), Some(&d));
        r.g.change(&Ask::Stop(true)).unwrap();
        r.up(7);
        assert_eq!(why(&r.g), Some(Why::Stopped));
        r.g.change(&Ask::Stop(false)).unwrap();
        r.until_open(7);
        // one that a later stop overtook, and the advice: neither is a word about it
        let r = Run::turned(hold(), Some(&d));
        let n = r.g.press(&Ask::Stop(false));
        r.g.change(&Ask::Hint(Hint::Later)).unwrap();
        assert_eq!(why(&r.g), Some(Why::VpnTurned));
        r.g.press(&Ask::Stop(true));
        assert_eq!(r.g.carry_out(&Ask::Stop(false), n), Err(No::Overtaken));
        assert!(r
            .g
            .0
            .now
            .lock()
            .unwrap()
            .looks
            .newest(None)
            .unwrap()
            .turned
            .is_some());
    }

    #[test]
    fn the_same_tie_again_changes_nothing_of_the_gate_and_opens_nothing() {
        let mut r = Run::new();
        r.until_open(7);
        let way = &r.g.engine().way_out;
        let (n, engine, tie) = (r.g.now().n, way.number(), way.tie());
        r.g.tie_again();
        assert_eq!((r.g.now().n, way.tie()), (n, tie));
        assert_eq!(way.number(), engine + 1);
        r.g.stop(true);
        let engine = r.g.engine().way_out.number();
        r.g.tie_again();
        assert_eq!(r.g.engine().way_out.number(), engine);
    }

    #[test]
    fn a_hold_turned_on_or_off_makes_the_session_anew() {
        let mut r = Run::new();
        r.until_open(7);
        let put = |g: &Gate, hold| g.set(&mut g.0.now.lock().unwrap(), set(false, hold));
        put(&r.g, Hold::Off);
        assert!(why(&r.g) == Some(Why::Retie) && !r.g.engine().way_out.is_open());
        assert!(r.g.held().borrow().is_none(), "nothing to look at");
        // a session made without one, the VPN found at once
        let first = First {
            can: CAN_TIE,
            ..First::default()
        };
        let place = Place {
            dir: None,
            mine: false,
        };
        let g = Gate::start(Loaded::None, place, first, &Settings::default());
        assert!(g.engine().resolver.is_none());
        let now = clock::now().unwrap();
        g.0.now
            .lock()
            .unwrap()
            .looks
            .add(&vpn(), up(7), Some(7), now);
        put(&g, Hold::Vpn(vpn()));
        assert!(why(&g) == Some(Why::Retie) && !g.engine().way_out.is_open());
        assert!(g.held().borrow().as_ref() == Some(&vpn()));
    }

    #[test]
    fn another_vpn_makes_the_session_anew_and_the_same_one_does_not() {
        let mut r = Run::new();
        r.until_open(7);
        let put = |g: &Gate, id| {
            let now = &mut g.0.now.lock().unwrap();
            g.set(now, set(false, Hold::Vpn(id)));
        };
        put(&r.g, other());
        r.s += 1000;
        let there = |s| {
            let v = Verdict::Through(Adapter {
                id: other(),
                v4: [198, 51, 100, 7].into(),
                seen: 0,
            });
            let mut now = r.g.0.now.lock().unwrap();
            now.looks.add(&other(), v, Some(8), Moment::at(s));
            r.g.turn(&now, Some(Moment::at(s)));
        };
        there(r.s);
        assert!(why(&r.g) == Some(Why::Retie) && !r.g.engine().way_out.is_open());
        // back to the one it was made for: nothing has gone out for the other
        put(&r.g, vpn());
        r.until_open(7);
    }

    #[test]
    fn the_engine_is_made_for_ipv4_and_with_a_resolver_of_ours_under_a_hold() {
        for v in [Some(up(7)), Some(Verdict::Gone), None] {
            let g = held(v.as_ref());
            assert!(g.engine().opts.ipv4_only && g.engine().resolver.is_some());
        }
        assert!(Gate::direct(&Settings::default())
            .engine()
            .resolver
            .is_none());
    }

    /// The adapter is none of this computer, so nothing can be asked through it. The system is not asked instead.
    #[tokio::test]
    async fn under_a_hold_the_systems_resolver_is_never_asked() {
        use names::tests::{Stuck, HELD};
        let asked = Stuck::new(HELD);
        let name = format!("tracker{HELD}");
        let g = held(Some(&up(7)));
        assert!(!g.closed());
        for who in [Purpose::Torrent, Purpose::Plugin] {
            let place = names::places().acquire_owned().await.unwrap();
            assert!(g.lookup(place, &name, 7, who).await.is_err());
        }
        let engine = g.engine().resolver.clone().unwrap();
        assert!(engine.resolve(&name).await.is_err());
        g.stop(true);
        assert!(engine.resolve(&name).await.is_err());
        assert_eq!(asked.count(), 0);
        assert!(g
            .udp(([127, 0, 0, 1], 0).into(), Purpose::Torrent)
            .await
            .is_err());
    }

    #[tokio::test]
    async fn no_ipv6_under_a_hold_whatever_the_adapter_has() {
        let g = held(Some(&up(7)));
        let (v4, v6) = ("192.0.2.1:80", "[2001:db8::1]:80");
        let (v4, v6): (SocketAddr, SocketAddr) = (v4.parse().unwrap(), v6.parse().unwrap());
        for who in [Purpose::Torrent, Purpose::Plugin] {
            assert_eq!(g.http(who, None, &[v6]).unwrap_err(), GateErr::NoV6);
            assert!(g.http(who, Some("a.example"), &[v6, v4]).is_ok());
            assert_eq!(g.udp(v6, who).await.unwrap_err(), GateErr::NoV6);
        }
        // what the gate does not hold has it
        assert!(g.http(Purpose::Upkeep, None, &[v6]).is_ok());
    }

    /// The real adapter that every computer has, as the chosen one.
    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    #[tokio::test]
    async fn sockets_under_a_hold_are_the_adapters() {
        let a = bound::tests::loopback();
        let mut looks = Looks::default();
        let v = Verdict::Through(a.clone());
        looks.add(&a.id, v, Some(1), clock::now().unwrap());
        let first = First {
            can: CAN_TIE,
            looks,
            vpn: false,
        };
        let place = Place {
            dir: None,
            mine: false,
        };
        let r = set(false, Hold::Vpn(a.id.clone()));
        let g = Gate::start(r, place, first, &Settings::default());
        let any = SocketAddr::from(([0, 0, 0, 0], 0));
        let (n, s) = g.udp(any, Purpose::Torrent).await.unwrap();
        assert_eq!((n, s.local_addr().unwrap().ip()), (g.now().n, a.v4.into()));
        // an HTTP client reaches what is there, from that address
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let to = l.local_addr().unwrap();
        let c = g.http(Purpose::Plugin, None, &[to]).unwrap();
        let url = format!("http://{to}/");
        let ask = tokio::spawn(async move { c.get(url).send().await.is_ok() });
        let (_s, from) = l.accept().await.unwrap();
        assert_eq!(from.ip(), a.v4);
        ask.abort();
        // the address an answer came to is looked at
        let serve = async {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            for _ in 0..2 {
                let (mut s, _) = l.accept().await.unwrap();
                assert!(s.read(&mut [0; 1024]).await.unwrap() > 0);
                let ok = b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n";
                s.write_all(ok).await.unwrap();
            }
        };
        let asks = async {
            let c = g.http(Purpose::Plugin, None, &[to]).unwrap();
            let r = c.get(format!("http://{to}/")).send().await.unwrap();
            g.sent(Purpose::Plugin, &r).unwrap();
            // as if another program had sent it past a VPN
            let g = held(Some(&up(7)));
            let r = http::client(None, &[], None).unwrap();
            let r = r.get(format!("http://{to}/")).send().await.unwrap();
            let e = GateErr::Io(io::ErrorKind::ConnectionAborted);
            assert_eq!(g.sent(Purpose::Plugin, &r), Err(e));
            g.sent(Purpose::Upkeep, &r).unwrap();
        };
        tokio::join!(serve, asks);
    }

    /// The owner chooses it, from the press to the file.
    fn take(g: &Gate, id: AdapterId) -> Result<(), No> {
        let n = g.press(&Ask::Vpn("a1".into()));
        g.take_hold(id, None, n)
    }

    fn other() -> AdapterId {
        AdapterId {
            name: "Other VPN".into(),
            ..vpn()
        }
    }

    fn own(d: &Tmp, tie: bool) -> Gate {
        let place = Place {
            dir: Some(d.0.clone()),
            mine: true,
        };
        let first = First {
            can: Can { tie },
            ..First::default()
        };
        Gate::start(place.load(1), place, first, &Settings::default())
    }

    fn offer(name: &str, no: Option<watch::NoUse>) -> watch::Offer {
        let who = AdapterId {
            name: name.into(),
            ..vpn()
        };
        watch::Offer { who, no }
    }

    #[test]
    fn only_what_this_run_offered_can_be_chosen() {
        let d = Tmp::new("offer");
        let g = own(&d, true);
        assert_eq!(g.may_hold("a1"), Err(No::NotOffered));
        let v = g.offer(&offer("Example VPN", None));
        assert_eq!(
            v,
            json!({ "id": "a1", "name": "Example VPN", "kind": "tunnel", "usable": true, "reason": null })
        );
        let v = g.offer(&offer("Other VPN", Some(watch::NoUse::Ipv6Only)));
        assert_eq!(
            (&v["id"], &v["usable"], &v["reason"]),
            (&json!("a2"), &json!(false), &json!("ipv6-only"))
        );
        assert_eq!(
            g.offer(&offer("Example VPN", None))["id"],
            "a1",
            "it keeps its id"
        );
        assert_eq!(g.may_hold("a1"), Ok(vpn()));
        for id in ["a0", "a3", "1", "a", "", "a-1", "Example VPN"] {
            assert_eq!(g.may_hold(id), Err(No::NotOffered), "{id}");
        }
        assert_eq!(
            own(&d, true).may_hold("a1"),
            Err(No::NotOffered),
            "of the last run"
        );
        let g = own(&d, false);
        g.offer(&offer("Example VPN", None));
        assert_eq!(g.may_hold("a1"), Err(No::NotYet), "no tie, no hold");
    }

    #[test]
    fn a_hold_and_a_proxy_are_one_or_the_other() {
        let d = Tmp::new("one");
        let r = Record {
            stop: false,
            hold: proxy(),
            ask: false,
        };
        record::save(&d.0, &r).unwrap();
        let g = own(&d, true);
        g.offer(&offer("Example VPN", None));
        assert_eq!(g.may_hold("a1"), Err(No::HoldAndProxy));
        g.change(&Ask::Off).unwrap();
        assert_eq!(g.may_hold("a1"), Ok(vpn()));
    }

    #[test]
    fn a_hold_counts_before_it_is_written_and_restarts_only_once_it_is() {
        let d = Tmp::new("before");
        let g = own(&d, true);
        for name in ["gate.json.tmp", "gate.held.tmp"] {
            std::fs::create_dir(d.0.join(name)).unwrap();
        }
        assert_eq!(take(&g, vpn()), Err(No::NotSaved));
        assert!(g.closed(), "for this run");
        let v = g.full(true);
        assert_eq!(
            (&v["saved"], &v["hold"]["there"]),
            (&json!(false), &json!(false))
        );
        assert!(!g.0.pressed.load(Ordering::SeqCst));
        for name in ["gate.json.tmp", "gate.held.tmp"] {
            std::fs::remove_dir(d.0.join(name)).unwrap();
        }
        take(&g, vpn()).unwrap();
        assert!(g.0.pressed.load(Ordering::SeqCst) && !g.0.writing.load(Ordering::SeqCst));
        assert!(record::read(&d.0) == set(false, Hold::Vpn(vpn())));
        assert!(own(&d, true).closed());
        // the stop beneath it stays
        g.change(&Ask::Stop(true)).unwrap();
        take(&g, vpn()).unwrap();
        assert!(record::read(&d.0) == set(true, Hold::Vpn(vpn())));
    }

    #[test]
    fn the_later_choice_stands() {
        let d = Tmp::new("later");
        let g = own(&d, true);
        let a = |n: u8| Ask::Vpn(format!("a{n}"));
        for name in ["Example VPN", "Other VPN"] {
            g.offer(&offer(name, None));
        }
        let first = g.press(&a(1));
        let second = g.press(&a(2));
        g.take_hold(other(), None, second).unwrap();
        assert_eq!(g.take_hold(vpn(), None, first), Err(No::Overtaken));
        assert!(record::read(&d.0) == set(false, Hold::Vpn(other())));
        let n = g.press(&a(1));
        g.change(&Ask::Off).unwrap();
        assert_eq!(g.take_hold(vpn(), None, n), Err(No::Overtaken));
        assert!(record::read(&d.0) == set(false, Hold::Off));
        // "off" is a choice as well, and its thread may come last
        let off = g.press(&Ask::Off);
        take(&g, vpn()).unwrap();
        assert_eq!(g.carry_out(&Ask::Off, off), Err(No::Overtaken));
        assert!(record::read(&d.0) == set(false, Hold::Vpn(vpn())));
        // a stop, "go on", the advice and what cannot be had choose nothing
        let n = g.press(&a(2));
        g.press(&a(3));
        g.press(&Ask::Vpn("x".into()));
        for ask in [
            Ask::Stop(true),
            Ask::Stop(false),
            Ask::Hint(Hint::Later),
            Ask::Stop(true),
        ] {
            g.change(&ask).unwrap();
        }
        g.take_hold(other(), None, n).unwrap();
        assert!(record::read(&d.0) == set(true, Hold::Vpn(other())));
    }

    #[tokio::test]
    async fn a_choice_that_comes_to_nothing_puts_the_one_before_it_back() {
        let d = Tmp::new("nothing");
        let g = own(&d, true);
        g.offer(&offer("Example VPN", None));
        g.offer(&offer("no such adapter", None));
        let a = |id: &str| Ask::Vpn(id.into());
        let good = g.press(&a("a1"));
        let bad = g.press(&a("a99"));
        assert_eq!(g.hold("a99", bad).await, Err(No::NotOffered));
        // one that was there, and is not when it is looked at
        let gone = g.press(&a("a2"));
        assert_eq!(g.hold("a2", gone).await, Err(No::VpnOff));
        g.take_hold(vpn(), None, good).unwrap();
        // it puts nothing back where a newer one came
        let old = g.press(&a("a1"));
        let gone = g.press(&a("a2"));
        g.change(&Ask::Off).unwrap();
        assert_eq!(g.hold("a2", gone).await, Err(No::VpnOff));
        assert_eq!(g.take_hold(vpn(), None, old), Err(No::Overtaken));
        assert!(record::read(&d.0) == set(false, Hold::Off));
        assert_eq!(g.0.now.lock().unwrap().choices.len(), 1);
    }

    /// The gate of a new installation, and what stands on its disk.
    fn new_one(d: &Tmp) -> Gate {
        record::ask_first(&d.0);
        own(d, true)
    }

    fn asks(d: &Tmp) -> bool {
        matches!(record::read(&d.0), Loaded::Set(r) if r.ask)
    }

    #[tokio::test]
    async fn off_and_a_vpn_each_end_the_question_and_a_stop_does_not() {
        let d = Tmp::new("choose");
        let g = new_one(&d);
        assert_eq!(why(&g), Some(Why::Choose));
        let v = g.full(true);
        assert_eq!((&v["why"], &v["set"]), (&json!("choose"), &json!(true)));
        // plugins may ask, torrents not
        let done = async |who| g.run(who, async {}).await;
        assert_eq!(done(Purpose::Plugin).await, Ok(()));
        let no = Err(GateErr::Closed(Why::Choose));
        assert_eq!(done(Purpose::Torrent).await, no);
        for (ask, now) in [
            (Ask::Stop(true), Why::Stopped),
            (Ask::Stop(false), Why::Choose),
            (Ask::Hint(Hint::Never), Why::Choose),
        ] {
            g.change(&ask).unwrap();
            assert!(asks(&d) && why(&g) == Some(now), "{now:?}");
        }
        // what comes to nothing is no choice
        assert_eq!(g.hold("a9", g.press(&Ask::Off)).await, Err(No::NotOffered));
        let proxy = br#"{"proxy":{"host":"192.0.2.1","port":1080},"by":"owner"}"#;
        assert_eq!(g.change(&ask::parse_ask(proxy).unwrap()), Err(No::NotYet));
        assert!(asks(&d) && why(&g) == Some(Why::Choose));

        g.change(&Ask::Off).unwrap();
        assert!(!g.closed() && record::read(&d.0) == set(false, Hold::Off));
        assert!(own(&d, true).now().way == Way::Direct, "never asked again");

        let d = Tmp::new("choose-vpn");
        let g = new_one(&d);
        take(&g, vpn()).unwrap();
        assert!(record::read(&d.0) == set(false, Hold::Vpn(vpn())));
        assert!(g.closed());
    }

    #[tokio::test]
    async fn a_plugins_request_goes_on_over_go_on_without_alone() {
        let ends = async |asks: &[Ask], vpn_too: bool| {
            let d = Tmp::new("choose-running");
            let g = new_one(&d);
            let (go, wait) = tokio::sync::oneshot::channel::<()>();
            let gate = g.clone();
            let (up, begun) = tokio::sync::oneshot::channel();
            let run = tokio::spawn(async move {
                let work = async {
                    let _ = up.send(());
                    let _ = wait.await;
                };
                gate.run(Purpose::Plugin, work).await
            });
            begun.await.unwrap();
            for ask in asks {
                g.change(ask).unwrap();
                // each change is seen by itself, or two at once
                if !vpn_too {
                    tokio::task::yield_now().await;
                }
            }
            if vpn_too {
                take(&g, vpn()).unwrap();
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
            let _ = go.send(());
            run.await.unwrap()
        };
        assert_eq!(ends(&[Ask::Off], false).await, Ok(()));
        assert!(ends(&[], true).await.is_err(), "a VPN");
        assert!(ends(&[Ask::Off], true).await.is_err());
        assert!(ends(&[Ask::Stop(true)], false).await.is_err());
        assert!(ends(&[Ask::Off, Ask::Stop(true)], false).await.is_err());
        let stopped = [Ask::Stop(true), Ask::Off, Ask::Stop(false)];
        assert!(ends(&stopped, false).await.is_err());
    }

    /// Off beside a stop: it is chosen, and stays stopped.
    #[test]
    fn a_choice_under_a_stop_is_kept() {
        let d = Tmp::new("choose-stop");
        let g = new_one(&d);
        g.change(&Ask::Stop(true)).unwrap();
        g.change(&Ask::Off).unwrap();
        assert_eq!(why(&g), Some(Why::Stopped));
        g.change(&Ask::Stop(false)).unwrap();
        assert!(!g.closed() && !asks(&d));
    }

    #[test]
    fn a_choice_that_cannot_be_saved_opens_nothing() {
        let d = Tmp::new("choose-full");
        let g = new_one(&d);
        // in the way of its temp file
        std::fs::create_dir(d.0.join("gate.json.tmp")).unwrap();
        assert_eq!(g.change(&Ask::Off), Err(No::NotSaved));
        assert_eq!(why(&g), Some(Why::Choose));
        // a stop that cannot be saved either, and its end
        assert_eq!(g.change(&Ask::Stop(true)), Err(No::NotSaved));
        assert_eq!(why(&g), Some(Why::Stopped));
        g.change(&Ask::Stop(false)).unwrap();
        assert_eq!(why(&g), Some(Why::Choose));
        std::fs::remove_dir(d.0.join("gate.json.tmp")).unwrap();
        g.change(&Ask::Off).unwrap();
        assert!(!g.closed());
    }

    /// It waits with the one whose directory it is, and cannot answer for it.
    #[test]
    fn a_second_bridge_waits_for_the_choice_too() {
        let d = Tmp::new("choose-second");
        let first = new_one(&d);
        let place = Place {
            dir: Some(d.0.clone()),
            mine: false,
        };
        let second = Gate::at(place);
        assert_eq!(why(&second), Some(Why::Choose));
        assert_eq!(second.full(true)["editable"], false);
        assert_eq!(second.change(&Ask::Off), Err(No::NotHere));
        first.change(&Ask::Off).unwrap();
        second.look_again();
        assert!(!second.closed());
    }

    #[tokio::test]
    async fn the_page_learns_how_long_ago_the_owner_was_asked() {
        let d = Tmp::new("remind");
        let g = own(&d, true);
        let remind = |g: &Gate| g.full(true)["remind"].clone();
        let of = |g: &Gate| (remind(g)["n"].clone(), remind(g)["never"].clone());
        let old = |g: &Gate, by: i64| {
            let mut k = g.0.times.lock().unwrap();
            k.t.at = crate::api::now().saturating_add_signed(by);
        };
        assert_eq!(of(&g), (json!(0), json!(false)));
        old(&g, -700_000);
        assert!(remind(&g)["age"].as_u64().unwrap() >= 700_000);
        // answered, never, again, and a choice; each begins anew and is there after a restart
        for (ask, n, never) in [
            (Ask::Hint(Hint::Later), 1, false),
            (Ask::Hint(Hint::Never), 2, true),
            (Ask::Off, 0, true),
            (Ask::Hint(Hint::Later), 1, true),
            (Ask::Hint(Hint::Again), 1, false),
            (Ask::Off, 0, false),
        ] {
            old(&g, -700_000);
            g.change(&ask).unwrap();
            for g in [&g, &own(&d, true)] {
                assert_eq!(of(g), (json!(n), json!(never)));
                assert!(remind(g)["age"].as_u64().unwrap() < 600);
                assert_eq!(g.full(true)["hint"], n == 0 && !never);
            }
        }
        old(&g, -700_000);
        take(&g, vpn()).unwrap();
        assert!(remind(&g)["age"].as_u64().unwrap() < 600);
        // the clock was set back: written, so that the wait does not begin at each start
        old(&g, 700_000);
        assert_eq!(remind(&g)["age"], 0);
        g.mend_times().await;
        assert!(g.0.times.lock().unwrap().t.at <= crate::api::now());
        let file = std::fs::read(d.0.join("gate.hint")).unwrap();
        let file: Value = serde_json::from_slice(&file).unwrap();
        assert!(file["at"].as_u64().unwrap() <= crate::api::now());
        // only for a page that may answer
        assert_eq!(g.full(false)["remind"], Value::Null);
        assert_eq!(direct().full(true)["remind"], Value::Null);
        assert_eq!(g.full(true)["can"]["look"], !cfg!(target_os = "android"));
    }

    /// The restart for the hold would cut off the answer that says whether names are found.
    #[test]
    fn no_restart_while_a_name_is_looked_up_for_the_answer() {
        let d = Tmp::new("naming");
        let g = own(&d, true);
        let naming = Naming::of(&g);
        take(&g, vpn()).unwrap();
        assert!(!g.kept() && g.closed());
        drop(naming);
        assert!(g.kept());
    }

    #[test]
    fn a_hold_keeps_a_stop_that_is_still_to_be_written() {
        let d = Tmp::new("hold-stop");
        let g = own(&d, true);
        let n = g.press(&Ask::Stop(true));
        take(&g, vpn()).unwrap();
        assert!(record::read(&d.0) == set(true, Hold::Vpn(vpn())));
        g.carry_out(&Ask::Stop(true), n).unwrap();
        assert!(record::read(&d.0) == set(true, Hold::Vpn(vpn())));
        // one pressed while the record could not be read
        let d = Tmp::new("hold-owed");
        std::fs::create_dir(d.0.join("gate.json")).unwrap();
        let g = own(&d, true);
        assert_eq!(g.change(&Ask::Stop(true)), Err(No::Unreadable));
        std::fs::remove_dir(d.0.join("gate.json")).unwrap();
        take(&g, vpn()).unwrap();
        assert!(record::read(&d.0) == set(true, Hold::Vpn(vpn())));
        g.change(&Ask::Stop(false)).unwrap();
        assert!(why(&g) != Some(Why::Stopped));
    }

    #[test]
    fn the_answer_under_a_hold() {
        let mut r = Run::new();
        r.until_open(7);
        let v = r.g.full(true);
        assert_eq!((&v["way"], &v["can"]["vpn"]), (&json!("vpn"), &json!(true)));
        let want = json!({ "kind": "tunnel", "name": "Example VPN", "there": true, "v6": false });
        assert_eq!(v["hold"], want);
        assert_eq!(v["names"], Value::Null, "nothing was asked for yet");
        assert!(!v.to_string().contains("198.51.100"), "no address");
        // that it went is news also while the stop stands over it
        r.g.stop(true);
        let g = held(Some(&up(7)));
        g.set(&mut g.0.now.lock().unwrap(), set(true, Hold::Vpn(vpn())));
        let mut r = Run { g, s: r.s };
        r.up(7);
        let rev = |r: &Run| (r.g.now().n, r.g.short()["rev"].as_u64().unwrap());
        let (n, before) = rev(&r);
        r.look(Verdict::Gone, None);
        assert_eq!(rev(&r), (n, before + 1));
    }

    /// Without a tie a record of a VPN keeps everything shut, and so does one of a proxy.
    #[test]
    fn without_a_tie_no_hold_opens_and_no_proxy_yet() {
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
            Gate::start(place.load(7), place, First::default(), &Settings::default())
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
        assert!(
            d.0.join("gate.hint").exists(),
            "when the owner was last asked"
        );
        assert_eq!(d.files(), 1, "and nothing of the gate");
    }

    #[test]
    fn a_second_bridge_obeys_the_first_ones_record() {
        let d = Tmp::new("second");
        let stopped = |stop| Record {
            stop,
            hold: Hold::Off,
            ask: false,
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
        drop(session);

        // `a_new_installation_sends_nothing_for_torrents`: neither for one that is there, nor for one added by whomever
        let c = Tmp::new("session-choose");
        record::ask_first(&c.0);
        let g = own(&c, false);
        let session = start(&g).await;
        assert_eq!(session.with_torrents(|it| it.count()), 1);
        let peer = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let info = crate::store::test_support::test_torrent(&made, &[("other", vec![4; 50_000])]);
        std::fs::remove_file(made.join("other")).unwrap();
        let opts = AddTorrentOptions {
            overwrite: true,
            output_folder: Some(made.to_str().unwrap().into()),
            trackers: Some(vec![url.clone()]),
            initial_peers: Some(vec![peer.local_addr().unwrap()]),
            ..Default::default()
        };
        let file = [b"d4:info", info.as_slice(), b"e"].concat();
        let add = AddTorrent::TorrentFileBytes(file.into());
        session.add_torrent(add, Some(opts)).await.unwrap();
        assert!(!hears(5).await, "no tracker");
        let calls = async |secs| {
            let call = tokio::time::timeout(Duration::from_secs(secs), peer.accept());
            call.await.is_ok()
        };
        assert!(!calls(1).await, "no peer");
        // `go_on_without_opens_in_place`
        g.change(&Ask::Off).unwrap();
        assert!(hears(20).await && calls(20).await);
        session.stop().await;
    }

    /// The whole of it with real adapters, as `scripts/gate-adapters.sh` sets them up on a runner of GitHub's, which
    /// also listens on every adapter: a running torrent, a plugin's request and stream health, while the VPN is up,
    /// away, and back with another address.
    #[cfg(target_os = "linux")]
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "changes the network of this computer: only by scripts/gate-adapters.sh"]
    async fn a_hold_with_real_adapters() {
        use librqbit::{AddTorrent, AddTorrentOptions};
        let root = |args: &str| {
            let mut c = std::process::Command::new("sudo");
            let done = c.args(args.split(' ')).status().unwrap();
            assert!(done.success(), "{args}");
        };
        let vpn_up = |last: u8| {
            root("ip link add mote0 type dummy");
            root(&format!("ip addr add 10.77.0.{last}/24 dev mote0"));
            root("ip link set mote0 up");
            for net in ["96.0.0.0/8", "160.0.0.0/8"] {
                root(&format!("ip route add {net} dev mote0"));
            }
        };
        let wait = async |g: &Gate, open: bool| {
            for _ in 0..200 {
                if g.closed() != open {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            panic!("still {:?}", why(g));
        };
        let d = Tmp::new("adapters");
        let id = AdapterId {
            id: None,
            name: "mote0".into(),
            descr: None,
            kind: Kind::Other,
        };
        let r = Record {
            stop: false,
            hold: Hold::Vpn(id),
            ask: false,
        };
        record::save(&d.0, &r).unwrap();
        let s = Settings {
            incoming: true,
            local_discovery: true,
            ..Default::default()
        };
        vpn_up(2);
        let place = Place {
            dir: Some(d.0.clone()),
            mine: true,
        };
        let set = place.load(1);
        let first = bound::first(&set, true).await;
        assert!(first.can.tie, "a kernel that lets a user tie");
        let g = Gate::start(set, place, first, &s);
        assert!(!g.closed(), "the first look opens: {:?}", why(&g));
        bound::watch(&g);
        // one node, for a DHT that has no answer from its first ones
        let node = json!({ "id": "22".repeat(20), "addr": "192.0.2.6:7008" });
        let of = |nodes: Value| {
            let leaf = json!({ "bits": 160, "start": "00".repeat(20), "end_inclusive": "ff".repeat(20),
                "data": { "Leaf": { "nodes": nodes } } });
            let n = nodes.as_array().unwrap().len();
            json!({ "id": "11".repeat(20), "size": n, "buckets": { "data": [leaf], "size": n, "max_size": 512 } })
        };
        let table =
            json!({ "addr": "0.0.0.0:0", "table": of(json!([node])), "table_v6": of(json!([])) });
        std::fs::write(d.0.join("dht.json"), table.to_string()).unwrap();
        let table = Some(d.0.join("dht.json"));
        let at = (d.0.as_path(), d.0.as_path());
        let session = crate::start_session(at, true, table, &s, g.engine(), 5, None).await;
        let (session, fallback) = session.unwrap();
        assert_eq!(fallback, None, "with its DHT");

        let info = crate::store::test_support::test_torrent(&d.0, &[("missing", vec![3; 50_000])]);
        std::fs::remove_file(d.0.join("missing")).unwrap();
        let file = [b"d4:info", info.as_slice(), b"e"].concat();
        let opts = AddTorrentOptions {
            overwrite: true,
            trackers: Some(vec![
                "udp://192.0.2.1:7001/announce".into(),
                "http://192.0.2.2:7002/announce".into(),
                "udp://tracker.mote-gate.example:7003/announce".into(),
                "http://web.mote-gate.example:7004/announce".into(),
                "udp://[2001:db8::1]:7001/announce".into(),
                "http://[2001:db8::2]:7002/announce".into(),
            ]),
            initial_peers: Some(vec![
                "192.0.2.3:7005".parse().unwrap(),
                "[2001:db8::3]:7005".parse().unwrap(),
            ]),
            ..Default::default()
        };
        let add = AddTorrent::TorrentFileBytes(file.into());
        session.add_torrent(add, Some(opts)).await.unwrap();
        // what the gate itself gives out, tried over and over in every state
        let (gate, own) = (g.clone(), Arc::new(AtomicBool::new(true)));
        let on = own.clone();
        let tries = tokio::spawn(async move {
            let to: SocketAddr = "192.0.2.4:7006".parse().unwrap();
            while on.load(Ordering::SeqCst) {
                if let Ok(c) = gate.http(Purpose::Plugin, None, &[to]) {
                    let ask = c.get(format!("http://{to}/")).send();
                    let _ = tokio::time::timeout(Duration::from_millis(300), ask).await;
                }
                if let Ok((_, s)) = gate.udp(([0, 0, 0, 0], 0).into(), Purpose::Torrent).await {
                    let _ = s.send_to(b"x", "192.0.2.5:7007").await;
                }
                if let Ok(place) = names::places().try_acquire_owned() {
                    let ask = gate.lookup(place, "health.mote-gate.example", 1, Purpose::Torrent);
                    let _ = tokio::time::timeout(Duration::from_millis(300), ask).await;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        });
        let long = Duration::from_secs(20);
        tokio::time::sleep(long).await;
        assert!(!g.closed(), "{:?}", why(&g));
        for last in [3, 4] {
            root("ip link del mote0");
            wait(&g, false).await;
            tokio::time::sleep(Duration::from_secs(8)).await;
            assert!(why(&g) == Some(Why::VpnGone), "{:?}", why(&g));
            vpn_up(last);
            wait(&g, true).await;
            let want = Ipv4Addr::new(10, 77, 0, last);
            assert!(matches!(g.now().way, Way::Bound(a) if a.v4 == want));
            tokio::time::sleep(long).await;
        }
        // switched off: it keeps its name, its number and here even its address
        root("ip link set mote0 down");
        wait(&g, false).await;
        tokio::time::sleep(Duration::from_secs(5)).await;
        assert!(why(&g) == Some(Why::VpnGone), "{:?}", why(&g));
        root("ip link set mote0 up");
        for net in ["96.0.0.0/8", "160.0.0.0/8"] {
            root(&format!("ip route add {net} dev mote0"));
        }
        wait(&g, true).await;
        // up, and the system sends another way
        root("ip route del 96.0.0.0/8 dev mote0");
        wait(&g, false).await;
        tokio::time::sleep(Duration::from_secs(3)).await;
        assert!(why(&g) == Some(Why::VpnAside), "{:?}", why(&g));
        own.store(false, Ordering::SeqCst);
        tries.await.unwrap();
        session.stop().await;
        root("ip link del mote0");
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
                VpnTurned,
                VpnTwice,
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
        Gate::at(place)
    }

    #[test]
    fn stop_survives_a_restart_and_go_on_lifts_it() {
        let d = Tmp::new("stop");
        let g = at(&d);
        assert_eq!(g.full(true)["set"], false);
        // nothing was held: no file for it
        g.change(&Ask::Stop(false)).unwrap();
        g.change(&Ask::Off).unwrap();
        assert!(record::read(&d.0) == Loaded::None);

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
                ask: false,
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
            ask: false,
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
            ask: false,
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
            ask: false,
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
            ask: false,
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
        assert!(!g.kept(), "no restart before it is written");
        assert_eq!(g.full(true)["saved"], false, "not yet");
        // a change that was begun before the stop comes to its end now
        let r = Record {
            stop: false,
            hold: Hold::Off,
            ask: false,
        };
        assert_eq!(g.keep(&d.0, r, false, begun), Err(No::Overtaken));
        assert!(g.closed() && !g.made().way_out.is_open());
        drop(file);
        stop.join().unwrap().unwrap();
        assert!(g.closed() && at(&d).closed());
        assert!(g.kept() && g.full(true)["saved"] == true);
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
            Gate::start(place.load(1), place, First::default(), &Settings::default())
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
            ask: false,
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
        let second = Gate::start(Loaded::None, place, First::default(), &Default::default());
        for g in [second, direct()] {
            for ask in [
                Ask::Stop(true),
                Ask::Stop(false),
                Ask::Off,
                Ask::Hint(Hint::Later),
            ] {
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
                ask: false,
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
        g.change(&Ask::Hint(Hint::Later)).unwrap();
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
        g.change(&Ask::Hint(Hint::Later)).unwrap();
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
            ask: false,
        };
        g.set(&mut g.0.now.lock().unwrap(), Loaded::Set(r));
        assert_eq!(now(), (first.0 + 1, first.1 + 3));
    }
}
