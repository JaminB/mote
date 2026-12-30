// The watch over the proxy in use: does it answer, does it take the login, and was it caught opening connections? It
// decides what `way::decide` is told (`ProxyNow`). First the decisions, pure, with the times given to them; then what
// asks the proxy. Nothing here ever goes around the proxy, and nobody else than the proxy looks the check's sites up.

use super::reach::{self, Asked, Knock, Reach, Sites};
use super::record::{addr_allowed, Hold, Host, Loaded, Login, Proxy};
use super::rules::{PROXY_GREET_EVERY, PROXY_MISSES, TAMPER_EVERY, TAMPER_START_WAIT};
use super::socks::{self, SocksErr};
use super::tamper::{self, Outcome, Target, TARGETS};
use super::way::{ProxyNow, ProxyUse};
use super::Gate;
use std::collections::VecDeque;
use std::future::Future;
use std::net::SocketAddr;
use std::sync::{Arc, LazyLock};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{watch, Notify, Semaphore};
use tokio::time::timeout;

/// The pause after so many tries in a row that led nowhere, while the way is closed.
const PAUSES: [Duration; 5] = [
    Duration::from_secs(30),
    Duration::from_secs(60),
    Duration::from_secs(120),
    Duration::from_secs(240),
    Duration::from_secs(300),
];

/// So many checks in a row without a verdict, and the page says that the proxy could not be checked.
const UNKNOWN_MOST: u32 = 3;

// a proxy is written down only when two sites say the same
const _: () = assert!(TARGETS.len() == 2);

/// What one greeting told.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Heard {
    Took,
    /// It does not take this login, takes none, or wants one.
    Refused,
    /// It closed the connection, with a login to send.
    Cut,
    /// Nobody there, silence, or something that is no SOCKS5: a sign-in page of a hotel answers so too.
    Missed,
}

pub fn heard(r: Result<(), SocksErr>, login: bool) -> Heard {
    match r {
        Ok(()) => Heard::Took,
        Err(SocksErr::Refused | SocksErr::NeedsLogin) => Heard::Refused,
        Err(SocksErr::Cut) if login => Heard::Cut,
        Err(_) => Heard::Missed,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    /// Not greeted yet, or greeted and in its first checks.
    Starting,
    Ok,
    Down,
    Refused,
    /// This site says so, by its place in `TARGETS`. Opens again only when that very site says it is well.
    Suspect(usize),
    /// Both do. It stays so over restarts.
    Tampered,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    Greet,
    Check(usize),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Next {
    Now(Step),
    /// Nothing before this time.
    At(u64),
    Never,
}

/// All times are milliseconds since the watch began, from a clock that counts sleep.
#[derive(Clone, Debug)]
pub struct Watch {
    state: State,
    /// Its first checks of this run are behind it.
    begun: bool,
    /// It took the greeting while `Starting`.
    greeted: Option<u64>,
    greet_at: u64,
    /// Greetings in a row that led nowhere; and those of them that were cut with a login to send.
    misses: u32,
    cuts: u32,
    /// Checks to make at once, and when the next one is due.
    due: VecDeque<usize>,
    check_at: u64,
    /// The site to ask then.
    turn: usize,
    /// The owner asked for another check of a proxy that was caught: which sites said since then that it is well.
    again: Option<[bool; 2]>,
    passed: Option<u64>,
    unknown: u32,
    /// What the last check of each site said.
    sites: Sites,
    /// So many rounds of checks have ended, whatever they found.
    ended: u64,
    /// Somebody else caught it while it was down: both sites are due once it is back.
    doubted: bool,
    /// Checked since it last rested or was gone, and not caught: "unknown" is a check too, as at the start. What sends a
    /// login in clear text waits for this.
    fresh: bool,
}

impl Watch {
    /// `tampered`: the record says so.
    pub fn new(tampered: bool) -> Watch {
        Watch {
            state: if tampered {
                State::Tampered
            } else {
                State::Starting
            },
            begun: false,
            greeted: None,
            greet_at: 0,
            misses: 0,
            cuts: 0,
            due: VecDeque::new(),
            check_at: 0,
            turn: 0,
            again: None,
            passed: None,
            unknown: 0,
            sites: [None; 2],
            ended: 0,
            doubted: false,
            fresh: false,
        }
    }

    /// As the record has it. One that a single site had caught is asked again by itself, and that site has to be content.
    pub fn of(p: &Proxy) -> Watch {
        let mut w = Watch::new(p.tampered.is_some());
        if let (None, Some(by)) = (p.tampered, p.suspect) {
            w.state = State::Suspect(by);
            w.check_again();
        }
        w
    }

    pub fn state(&self) -> State {
        self.state
    }

    /// When a check last found nothing wrong. "Unknown" is none.
    pub fn passed(&self) -> Option<u64> {
        self.passed
    }

    pub fn cannot_be_checked(&self) -> bool {
        self.unknown >= UNKNOWN_MOST
    }

    /// Some proxies close the connection in place of refusing a login.
    pub fn perhaps_the_login(&self) -> bool {
        self.cuts >= PROXY_MISSES && self.cuts == self.misses
    }

    /// What to do. `running`: something goes through it, or would. A proxy that nothing uses is left alone, but one
    /// that is down is asked, else nothing would ever go on.
    pub fn next(&self, now: u64, running: bool) -> Next {
        let checks = self.due.front().map(|t| Next::Now(Step::Check(*t)));
        let greet = match now >= self.greet_at {
            true => Next::Now(Step::Greet),
            false => Next::At(self.greet_at),
        };
        match self.state {
            // without an answer (no network yet, say) the question stands
            State::Suspect(by) if checks.is_none() && self.again.is_some() && running => {
                match now >= self.check_at {
                    true => Next::Now(Step::Check(by)),
                    false => Next::At(self.check_at),
                }
            }
            State::Suspect(_) | State::Tampered => checks.unwrap_or(Next::Never),
            State::Down | State::Refused => greet,
            State::Starting if self.greeted.is_some() => checks.unwrap_or(Next::Never),
            State::Starting => greet,
            State::Ok => match (checks, greet) {
                (Some(c), _) => c,
                _ if !running => Next::Never,
                (_, Next::Now(s)) => Next::Now(s),
                _ if now >= self.check_at => Next::Now(Step::Check(self.turn)),
                _ => Next::At(self.greet_at.min(self.check_at)),
            },
        }
    }

    /// Nothing goes through it: nobody looks at it, and what was found says less with each minute. Greeted and checked
    /// anew once something does.
    pub fn rest(&mut self) {
        if self.state == State::Ok && self.due.is_empty() {
            (self.fresh, self.greet_at) = (false, 0);
        }
    }

    pub fn fresh(&self) -> bool {
        self.fresh && self.state == State::Ok
    }

    /// Until when the first checks may hold up the start.
    pub fn start_ends(&self) -> Option<u64> {
        let since = self.greeted.filter(|_| self.state == State::Starting)?;
        Some(since + ms(TAMPER_START_WAIT))
    }

    /// The start does not wait longer for its checks. They go on.
    pub fn tick(&mut self, now: u64) {
        if self.start_ends().is_some_and(|t| now >= t) {
            self.open();
        }
    }

    pub fn greeted(&mut self, now: u64, h: Heard) {
        // one that was caught is not opened by its good manners
        if matches!(self.state, State::Suspect(_) | State::Tampered) {
            return;
        }
        if h == Heard::Took {
            (self.misses, self.cuts) = (0, 0);
            self.greet_at = now + ms(PROXY_GREET_EVERY);
            match self.state {
                State::Starting if self.greeted.is_some() => {}
                _ if !self.begun => {
                    self.state = State::Starting;
                    self.greeted = Some(now);
                    self.due = [0, 1].into();
                }
                State::Down | State::Refused => {
                    self.state = State::Ok;
                    self.due = match std::mem::take(&mut self.doubted) {
                        true => [0, 1].into(),
                        false => [self.turn].into(),
                    };
                }
                State::Ok if !self.fresh && self.due.is_empty() => {
                    self.due = [self.turn].into();
                }
                _ => {}
            }
            return;
        }
        self.misses = self.misses.saturating_add(1);
        self.cuts = match h {
            Heard::Cut => self.cuts.saturating_add(1),
            _ => 0,
        };
        let was = self.state;
        self.state = match h {
            Heard::Refused => State::Refused,
            // one lost answer is no reason to stop what runs. At the start nothing runs
            _ if was == State::Ok && self.misses < PROXY_MISSES => State::Ok,
            _ => State::Down,
        };
        if self.state == State::Ok {
            self.greet_at = now + ms(PROXY_GREET_EVERY);
            return;
        }
        self.fresh = false;
        if was == State::Ok || was == State::Starting {
            self.greeted = None;
            self.due.clear();
        }
        let closed = self.misses.saturating_sub(match h {
            Heard::Refused => 1,
            _ if self.begun => PROXY_MISSES,
            _ => 1,
        });
        let n = (closed as usize).min(PAUSES.len() - 1);
        self.greet_at = now + ms(PAUSES[n]);
    }

    /// `draw`: any number, drawn anew each time, so that the checks are no beat a proxy could learn.
    pub fn checked(&mut self, now: u64, target: usize, o: Outcome, draw: u64) {
        self.due.retain(|t| *t != target);
        self.turn = 1 - target;
        self.sites[target] = Some(o);
        let (from, to) = (ms(TAMPER_EVERY.0), ms(TAMPER_EVERY.1));
        self.check_at = now + from + draw % (to - from + 1);
        match o {
            Outcome::Pass => (self.passed, self.unknown) = (Some(now), 0),
            Outcome::Failed(_) => {}
            Outcome::Unknown(_) => self.unknown = self.unknown.saturating_add(1),
        }
        let failed = matches!(o, Outcome::Failed(_));
        match self.state {
            State::Tampered => self.cleared(target, o),
            State::Suspect(by) if failed && by != target => {
                self.state = State::Tampered;
                self.again = None;
                self.due.clear();
            }
            State::Suspect(_) => self.cleared(target, o),
            _ if failed => {
                self.state = State::Suspect(target);
                self.again = None;
                self.due = [1 - target].into();
            }
            // its first good word opens; without any, both must have been asked
            State::Starting if o == Outcome::Pass || self.due.is_empty() => self.open(),
            _ => {}
        }
        self.fresh = !failed && self.state == State::Ok;
        self.ended += u64::from(self.due.is_empty());
    }

    /// The owner's **check again**. Only for one that was caught.
    pub fn check_again(&mut self) {
        if matches!(self.state, State::Suspect(_) | State::Tampered) {
            self.again = Some([false; 2]);
            self.due = [0, 1].into();
        }
    }

    /// A try caught it: both sites are asked now. One that is in its start or was caught is asked already.
    pub fn doubt(&mut self) {
        match self.state {
            State::Ok => (self.fresh, self.due) = (false, [0, 1].into()),
            State::Down | State::Refused => self.doubted = true,
            _ => {}
        }
    }

    fn caught(&self) -> bool {
        matches!(self.state, State::Suspect(_) | State::Tampered)
    }

    /// Silence clears nothing: a proxy that was caught could else be silent to the next check. One site's word needs
    /// that site's own, and the word of both needs both.
    fn cleared(&mut self, target: usize, o: Outcome) {
        let Some(well) = &mut self.again else {
            return;
        };
        well[target] = o == Outcome::Pass;
        if matches!(o, Outcome::Failed(_)) {
            self.again = None;
            self.due.clear();
            return;
        }
        let well = *well;
        let good = match self.state {
            State::Suspect(by) => well[by] && self.due.is_empty(),
            _ => well == [true; 2],
        };
        if good {
            self.again = None;
            self.open();
        }
    }

    /// Its name leads to another computer now, which has to prove itself like a new one.
    fn moved(&mut self) {
        (self.begun, self.fresh) = (false, false);
        // what was found of the old one says nothing about it
        (self.passed, self.unknown) = (None, 0);
        self.sites = [None; 2];
    }

    fn open(&mut self) {
        self.state = State::Ok;
        self.begun = true;
        self.greeted = None;
    }
}

fn ms(d: Duration) -> u64 {
    d.as_millis() as u64
}

/// The proxy's address: the one in use stays while its name still leads there, so that a name with many addresses
/// changes nothing. `ok`: may the bridge speak to it?
pub fn pin(
    now: Option<SocketAddr>,
    answers: &[SocketAddr],
    ok: impl Fn(&SocketAddr) -> bool,
) -> Option<SocketAddr> {
    let mut good = answers.iter().filter(|a| ok(a)).copied();
    match now.filter(|n| answers.contains(n) && ok(n)) {
        Some(n) => Some(n),
        None => good.next(),
    }
}

// ---- asking the proxy ----

const LOOK_WAIT: Duration = Duration::from_secs(10);
const DIAL_WAIT: Duration = Duration::from_secs(10);

/// No single sleep is longer: a timer can stand still while the computer sleeps, and the clock here does not.
const NAP: Duration = Duration::from_secs(30);

/// What the watch needs of the world, so that a test can be one.
pub trait World {
    type S: AsyncRead + AsyncWrite + Unpin + Send;

    /// Milliseconds, from a clock that counts sleep.
    fn now(&self) -> Option<u64>;

    fn look(
        &self,
        name: &str,
        port: u16,
    ) -> impl Future<Output = std::io::Result<Vec<SocketAddr>>> + Send;

    fn dial(&self, to: SocketAddr) -> impl Future<Output = std::io::Result<Self::S>> + Send;

    /// One tampering check through the proxy at `at`.
    fn check(
        &self,
        at: SocketAddr,
        login: Option<&Login>,
        t: &Target,
    ) -> impl Future<Output = Outcome> + Send
    where
        Self: Sync,
    {
        async move {
            let through = async {
                let s = reach(self, at).await?;
                socks::connect(s, login.map(as_sent), t.to()).await
            };
            tamper::check(through, t).await
        }
    }

    /// One CONNECT to `to` through the proxy at `at`, and no more.
    fn knock(
        &self,
        at: SocketAddr,
        login: Option<&Login>,
        to: socks::To<'_>,
    ) -> impl Future<Output = Knock> + Send
    where
        Self: Sync,
    {
        async move { knock_by(self, at, login, to).await }
    }
}

/// The real one.
pub struct Here(usize);

impl Here {
    pub const WATCH: Here = Here(0);
    /// Its lookups have places of their own: some that hang do not keep the watch from asking.
    pub const TRY: Here = Here(1);
}

impl World for Here {
    type S = tokio::net::TcpStream;

    fn now(&self) -> Option<u64> {
        static FROM: LazyLock<Option<super::clock::Moment>> = LazyLock::new(super::clock::now);
        // read first: the other way round the first answer would lie before the beginning
        let from = (*FROM)?;
        from.until(super::clock::now()?)
    }

    async fn look(&self, name: &str, port: u16) -> std::io::Result<Vec<SocketAddr>> {
        // not those of the trackers, so that a hundred silent ones do not keep the proxy waiting
        static PLACES: LazyLock<[Arc<Semaphore>; 2]> =
            LazyLock::new(|| [(); 2].map(|()| Arc::new(Semaphore::new(4))));
        let place = PLACES[self.0].clone().acquire_owned().await;
        let place = place.map_err(std::io::Error::other)?;
        super::names::lookup(place, name, port).await
    }

    async fn dial(&self, to: SocketAddr) -> std::io::Result<Self::S> {
        tokio::net::TcpStream::connect(to).await
    }
}

pub(super) fn as_sent(l: &Login) -> socks::Login<'_> {
    socks::Login {
        name: l.user(),
        password: l.pass(),
    }
}

/// The dial and the greeting have limits of their own: only silence after them is one about `to`.
async fn knock_by<W: World + ?Sized>(
    w: &W,
    at: SocketAddr,
    login: Option<&Login>,
    to: socks::To<'_>,
) -> Knock {
    let greeted = async { socks::greeted(reach(w, at).await?, login.map(as_sent)).await };
    match greeted.await {
        // whatever it was, it was not about `to`
        Err(_) => Knock::NotAsked,
        Ok(s) => match timeout(reach::KNOCK_WAIT, socks::onward(s, to)).await {
            Ok(r) => Knock::of(r.map(drop)),
            Err(_) => Knock::Silent,
        },
    }
}

/// Nobody there reads like silence: which of the two it is says nothing about the proxy.
async fn reach<W: World + ?Sized>(w: &W, at: SocketAddr) -> Result<W::S, SocksErr> {
    match timeout(DIAL_WAIT, w.dial(at)).await {
        Ok(Ok(s)) => Ok(s),
        _ => Err(SocksErr::Silent),
    }
}

async fn greet<W: World>(w: &W, at: SocketAddr, login: Option<&Login>) -> Result<(), SocksErr> {
    let s = reach(w, at).await?;
    socks::greet(s, login.map(as_sent)).await
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoAddr {
    /// The name has no address, or none came in time.
    NoName,
    /// It has, and the bridge may speak to none of them (`addr_allowed`).
    NotAllowed,
}

/// Where the proxy is. `own_ports`: the bridge's.
async fn find<W: World>(
    w: &W,
    p: &Proxy,
    pinned: Option<SocketAddr>,
    own_ports: &[u16],
) -> Result<SocketAddr, NoAddr> {
    let all = match &p.host {
        Host::V4(a) => vec![SocketAddr::from((*a, p.port))],
        Host::Name(n) => match timeout(LOOK_WAIT, w.look(n, p.port)).await {
            Ok(Ok(l)) if !l.is_empty() => l,
            _ => return Err(NoAddr::NoName),
        },
    };
    pin(pinned, &all, |a| addr_allowed(*a, &p.by, own_ports)).ok_or(NoAddr::NotAllowed)
}

/// What the watch says, at each change.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Told {
    pub now: ProxyNow,
    /// The site that alone caught it. Like `Tampered` this goes into the record.
    pub suspect: Option<usize>,
    /// When a check last found nothing wrong, by the clock of `World`.
    pub passed: Option<u64>,
    pub cannot_be_checked: bool,
    pub perhaps_the_login: bool,
    /// Rises when a round of checks has ended: a page that asked for one waits for it, also when nothing else changes.
    pub checks: u64,
    /// What the last check of each site said.
    pub sites: Sites,
    /// `Watch::fresh`.
    pub fresh: bool,
}

impl Told {
    pub const NOTHING: Told = Told {
        now: ProxyNow::Unproven,
        suspect: None,
        passed: None,
        cannot_be_checked: false,
        perhaps_the_login: false,
        checks: 0,
        sites: [None; 2],
        fresh: false,
    };

    /// For the page: how it stands, what the checks said, and whether it may be the login that it does not take.
    pub fn words(&self) -> (&'static str, &'static str, bool) {
        let state = match self.now {
            ProxyNow::Unproven => "unproven",
            ProxyNow::Ok(_) => "ok",
            ProxyNow::Down => "down",
            ProxyNow::Refused => "refused",
            ProxyNow::Suspect => "suspect",
            ProxyNow::Tampered => "tampered",
        };
        let check = match self.passed {
            _ if self.cannot_be_checked => "unknown",
            Some(_) => "pass",
            None => "never",
        };
        (state, check, self.perhaps_the_login)
    }

    /// Seconds since a check last found nothing wrong.
    pub fn checked_ago(&self) -> Option<u64> {
        let ms = Here::WATCH.now()?.checked_sub(self.passed?)?;
        Some(ms / 1000)
    }

    #[cfg(test)]
    pub fn now(now: ProxyNow) -> Told {
        Told {
            now,
            fresh: matches!(now, ProxyNow::Ok(_)),
            ..Told::NOTHING
        }
    }
}

/// How the gate speaks to a running watch.
pub struct Ties {
    /// Where the engine's session goes. Of several addresses of a name it is this one, or each start would end in
    /// another.
    pub first: Option<SocketAddr>,
    /// The session was made for this very proxy, so `first` is where it is.
    pub same: bool,
    /// Something goes through the proxy, or would.
    pub running: watch::Receiver<bool>,
    /// The owner's **check again**, with `notify_one`, which is kept until the watch looks.
    pub again: Arc<Notify>,
    /// The same from the start.
    pub ask: bool,
    /// Somebody else caught it (`Watch::doubt`).
    pub doubt: Arc<Notify>,
    pub told: watch::Sender<Told>,
}

/// The watch over `p`, for as long as it is in the record. Never returns; whoever changes the record drops it.
pub async fn run<W: World + Sync>(
    w: &W,
    p: &Proxy,
    own_ports: impl Fn() -> Vec<u16>,
    mut ties: Ties,
) {
    let mut watch = Watch::of(p);
    if ties.ask {
        watch.check_again();
    }
    let mut at: Option<SocketAddr> = None;
    // where it was before the owner asked for another check
    let mut was: Option<SocketAddr> = None;
    let mut first = ties.first.filter(|_| ties.same);
    let login = p.login.as_ref();
    let mut said: Sites = [None; 2];
    loop {
        let Some(now) = w.now() else {
            // no clock: nothing can be said to be fresh
            tell(&ties.told, &Watch::of(p), None);
            tokio::time::sleep(NAP).await;
            continue;
        };
        watch.tick(now);
        let running = *ties.running.borrow_and_update();
        if !running {
            watch.rest();
        }
        tell(&ties.told, &watch, at);
        match (watch.next(now, running), at) {
            (Next::Now(Step::Greet), _) => {
                // where the session goes already. A name that gives one address at a time, in turn, would else lead
                // from one start into the next
                let first = first
                    .take()
                    .filter(|a| addr_allowed(*a, &p.by, &own_ports()));
                if let (Some(a), None) = (first, at) {
                    let heard = heard(greet(w, a, login).await, login.is_some());
                    if heard != Heard::Missed {
                        at = Some(a);
                        watch.greeted(w.now().unwrap_or(now), heard);
                        continue;
                    }
                }
                // one that works is not looked up again: its address stays while it answers
                if at.is_none() || watch.state() != State::Ok {
                    let new = find(w, p, at.or(ties.first), &own_ports()).await;
                    // a name nobody can look up now says nothing against the address it had
                    let new = new.or(at.filter(|_| new == Err(NoAddr::NoName)).ok_or(()));
                    if at.is_some() && new.ok() != at {
                        watch.moved();
                    }
                    at = new.ok();
                }
                let heard = match at {
                    Some(a) => heard(greet(w, a, login).await, login.is_some()),
                    None => Heard::Missed,
                };
                watch.greeted(w.now().unwrap_or(now), heard);
            }
            (Next::Now(Step::Check(t)), Some(a)) => {
                let check = w.check(a, login, &TARGETS[t]);
                let mut check = std::pin::pin!(check);
                let o = loop {
                    // the start goes on when its time is over, while the check does too
                    let left = watch.start_ends().map(|e| e.saturating_sub(now));
                    let wait = left.map_or(NAP, Duration::from_millis);
                    match timeout(wait, &mut check).await {
                        Ok(o) => break o,
                        Err(_) => {
                            watch.tick(now + ms(wait));
                            tell(&ties.told, &watch, at);
                        }
                    }
                };
                if said[t].replace(o) != Some(o) {
                    let (site, how) = (TARGETS[t].host, reach::check_says(o));
                    let l = format!("Torrent traffic: the check of the proxy at {site}: {how}");
                    crate::log::line(crate::log::Level::Info, &l);
                }
                watch.checked(w.now().unwrap_or(now), t, o, rand::random());
            }
            // caught in an earlier run, and now to be checked again: it has no address yet
            (Next::Now(Step::Check(t)), None) => {
                match find(w, p, was.or(ties.first), &own_ports()).await {
                    Ok(a) => {
                        if was.take().is_some_and(|b| b != a) {
                            watch.moved();
                        }
                        at = Some(a);
                    }
                    Err(NoAddr::NoName) if was.is_some() => at = was.take(),
                    Err(_) => {
                        let none = Outcome::Unknown(tamper::Dull::NoAnswer);
                        watch.checked(now, t, none, rand::random());
                    }
                }
            }
            (next, _) => {
                let nap = match next {
                    Next::At(t) => Duration::from_millis(t.saturating_sub(now)).min(NAP),
                    _ => NAP,
                };
                tokio::select! {
                    _ = tokio::time::sleep(nap) => {}
                    r = ties.running.changed() => if r.is_err() {
                        // the gate is gone, and with it whoever wants to know
                        return;
                    },
                    _ = ties.again.notified() => {
                        watch.check_again();
                        // nobody greets one that was caught, so its name is looked up here: it may lead elsewhere now
                        if watch.caught() {
                            was = at.take().or(was);
                        }
                    }
                    _ = ties.doubt.notified() => watch.doubt(),
                }
            }
        }
    }
}

fn tell(to: &watch::Sender<Told>, w: &Watch, at: Option<SocketAddr>) {
    let now = match (w.state(), at) {
        (State::Ok, Some(a)) => ProxyNow::Ok(a),
        (State::Starting | State::Ok, _) => ProxyNow::Unproven,
        (State::Down, _) => ProxyNow::Down,
        (State::Refused, _) => ProxyNow::Refused,
        (State::Suspect(_), _) => ProxyNow::Suspect,
        (State::Tampered, _) => ProxyNow::Tampered,
    };
    let new = Told {
        now,
        suspect: match w.state() {
            State::Suspect(by) => Some(by),
            _ => None,
        },
        passed: w.passed(),
        cannot_be_checked: w.cannot_be_checked(),
        perhaps_the_login: w.perhaps_the_login(),
        checks: w.ended,
        sites: w.sites,
        fresh: w.fresh(),
    };
    to.send_if_modified(|t| std::mem::replace(t, new) != new);
}

/// The proxy as `reqwest` and the engine take it. `socks5h`: the names go to it as names. The login is in the text, so
/// this is made where it is handed over, and never kept or printed.
pub fn url(p: &ProxyUse) -> String {
    let part = |s: &str| -> String {
        let one = |b: u8| match b.is_ascii_alphanumeric() {
            true => char::from(b).to_string(),
            // one of the forms that `log::hide` knows
            false => format!("%{b:02X}"),
        };
        s.bytes().map(one).collect()
    };
    let login = p.login.as_ref();
    let login = login.map_or(String::new(), |l| {
        format!("{}:{}@", part(l.user()), part(l.pass()))
    });
    format!("socks5h://{login}{}", p.addr)
}

// ---- under the gate ----

/// How long the start of the bridge waits for the proxy's name.
const PIN_WAIT: Duration = Duration::from_secs(5);

/// Where the proxy in the record is, for the session to be made with. Without an answer it is made without one and
/// never sends; once the watch finds the proxy, the bridge starts again.
pub async fn pin_of(record: &Loaded) -> Option<SocketAddr> {
    let Loaded::Set(r) = record else { return None };
    let Hold::Proxy(p) = &r.hold else { return None };
    // the ports are not known yet. This opens nothing: the watch asks again before it does
    let found = timeout(PIN_WAIT, find(&Here::WATCH, p, None, &[])).await;
    found.ok()?.ok()
}

/// How often it is asked whether anything goes through the proxy.
const BUSY_EVERY: Duration = Duration::from_secs(5);

/// For so long after it was set, or after a start, a proxy is looked at whether anything runs or not: else the first
/// request of a plugin would always be refused.
const PROVED_FIRST: Duration = Duration::from_secs(60);

/// For the whole run: watches the proxy that is in the record, and tells the gate.
pub async fn keep(app: Arc<crate::App>) {
    let busy = || {
        let any = app.session.with_torrents(|it| {
            let mut runs = false;
            it.for_each(|(_, h)| runs |= !h.is_paused());
            runs
        });
        // a network that is signed in may send at any time, and one that waits is woken by nothing but this watch
        #[cfg(feature = "networks")]
        let any = any || app.net.wants_out();
        // both are asked: the first forgets by being asked
        app.gate.used() | any
    };
    let met = || crate::peers::any(&app.session);
    keep_by(
        &Here::WATCH,
        &app.gate,
        || crate::own_ports(&app),
        busy,
        met,
    )
    .await
}

async fn keep_by<W: World + Sync>(
    w: &W,
    gate: &Gate,
    own_ports: impl Fn() -> Vec<u16>,
    busy: impl Fn() -> bool,
    met: impl Fn() -> bool,
) {
    let mut record = gate.proxy();
    loop {
        let p = record.borrow_and_update().clone();
        let Some(one) = p else {
            if record.changed().await.is_err() {
                return;
            }
            continue;
        };
        let (running, r) = watch::channel(true);
        let (told, mut heard) = watch::channel(Told::NOTHING);
        let (runs, open) = (r.clone(), heard.clone());
        let ties = Ties {
            first: gate.engine().opts.proxy.as_ref().map(|p| p.addr),
            same: one.at_start(),
            running: r,
            again: gate.again(),
            ask: one.ask,
            doubt: gate.doubt(),
            told,
        };
        let asks = async {
            tokio::time::sleep(PROVED_FIRST).await;
            loop {
                tokio::time::sleep(BUSY_EVERY).await;
                running.send_if_modified(|was| std::mem::replace(was, busy()) != *was);
            }
        };
        let tells = async {
            while heard.changed().await.is_ok() {
                let t = *heard.borrow_and_update();
                gate.learned(&one, t);
                if gate.unmarked() {
                    let gate = gate.clone();
                    // to its end, even when this watch is over meanwhile
                    let _ = tokio::task::spawn_blocking(move || gate.mark()).await;
                }
            }
            std::future::pending().await
        };
        let login = one.proxy.login.as_ref();
        // the engine's peers are those of the proxy it was made with
        let pinned = gate.engine().opts.proxy.as_ref().map(|p| p.addr);
        let met = |at| pinned == Some(at) && met();
        let leads = reach::keep(w, login, open, runs, met, |news| gate.reached(&one, news));
        tokio::select! {
            r = record.changed() => if r.is_err() {
                return;
            },
            () = run(w, &one.proxy, &own_ports, ties) => {}
            () = asks => {}
            () = tells => {}
            () = leads => {}
        }
    }
}

// ---- trying one out, before it is stored ----

/// The whole of a try: the lookup, the greeting and the checks.
const TRY_WAIT: Duration = Duration::from_secs(45);

/// Each a word of a fixed set, or a number of the proxy's. Nothing else the other side sent is in it, nor what the system
/// said.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tried {
    /// `yes`, `no`, `not-socks5`, `no-name`, `not-allowed`.
    pub answers: &'static str,
    /// `ok` (or none was wanted), `refused`, `needed`, `maybe` (it hung up at a login), `unknown`.
    pub login: &'static str,
    /// `pass`, `one-failed`, `failed`, `unknown`.
    pub check: &'static str,
    /// Where it answered and took the login.
    pub at: Option<SocketAddr>,
    pub sites: Sites,
    pub trackers: Asked,
}

impl Tried {
    /// May it be stored? It answered, took the login, and no site caught it.
    pub fn may_be_stored(&self) -> bool {
        self.at.is_some() && !self.caught()
    }

    pub fn caught(&self) -> bool {
        matches!(self.check, "one-failed" | "failed")
    }

    pub fn reach(&self) -> Reach {
        reach::reach(&self.sites, &self.trackers)
    }

    /// Each answer of the proxy, for the page (`reach::to_json`).
    pub fn asked(&self) -> serde_json::Value {
        reach::to_json(&self.sites, &self.trackers)
    }

    /// The same in a sentence. Of a proxy that passed no more can be said than this: one that knows the check can let
    /// just that through.
    pub fn says(&self) -> &'static str {
        match (self.answers, self.login, self.check) {
            ("no-name", ..) => "This name has no address.",
            ("not-allowed", ..) => "Mote does not connect to this address.",
            ("not-socks5", ..) => "What answers there is no SOCKS5 proxy.",
            ("no", ..) => "Nothing answers there.",
            (_, "refused", _) => "The proxy did not take this login.",
            (_, "needed", _) => "The proxy wants a login.",
            (_, "maybe", _) => "The proxy closed the connection. It may not take this login.",
            (.., "failed") => "Secure connections through this proxy did not reach the real sites. The proxy, or a network or program on the way, opens them.",
            (.., "one-failed") => "The check of this proxy failed at one site.",
            (.., "pass") if self.reach() == Reach::Web => "The proxy answers, and was not caught tampering. Mote's own trackers can't be reached through it.",
            (.., "unknown") if self.reach() == Reach::Nothing => "The proxy answers, but connected to nothing that Mote tried.",
            (.., "pass") => "The proxy answers, and was not caught tampering.",
            _ => "The proxy answers, but could not be checked.",
        }
    }
}
pub async fn try_out<W: World + Sync>(w: &W, p: &Proxy, own_ports: &[u16]) -> Tried {
    let mut got = Tried {
        answers: "no",
        login: "unknown",
        check: "unknown",
        at: None,
        sites: [None; 2],
        trackers: vec![],
    };
    let _ = timeout(TRY_WAIT, try_into(w, p, own_ports, &mut got)).await;
    got
}
async fn try_into<W: World + Sync>(w: &W, p: &Proxy, own_ports: &[u16], got: &mut Tried) {
    let login = p.login.as_ref();
    let at = match find(w, p, None, own_ports).await {
        Ok(a) => a,
        Err(e) => {
            got.answers = match e {
                NoAddr::NoName => "no-name",
                NoAddr::NotAllowed => "not-allowed",
            };
            return;
        }
    };
    (got.answers, got.login) = match greet(w, at, login).await {
        Ok(()) => ("yes", "ok"),
        Err(SocksErr::Refused) => ("yes", "refused"),
        Err(SocksErr::NeedsLogin) => ("yes", "needed"),
        Err(SocksErr::Cut) if login.is_some() => ("yes", "maybe"),
        Err(SocksErr::NotSocks5) => ("not-socks5", "unknown"),
        Err(_) => ("no", "unknown"),
    };
    if got.login != "ok" {
        return;
    }
    got.at = Some(at);
    // both are always asked: a proxy can leave one of them alone. What the first said is kept if the time runs out
    for (n, t) in TARGETS.iter().enumerate() {
        let o = w.check(at, login, t).await;
        got.sites[n] = Some(o);
        got.check = match (o, got.check) {
            (Outcome::Failed(_), "one-failed") => "failed",
            (Outcome::Failed(_), _) => "one-failed",
            (Outcome::Pass, "unknown") => "pass",
            (_, before) => before,
        };
    }
    if !got.caught() {
        reach::ask(w, at, login, &mut got.trackers).await;
    }
}

#[cfg(test)]
mod tests {
    use super::super::tamper::{Bad, Dull};
    use super::*;

    const PASS: Outcome = Outcome::Pass;
    const FAIL: Outcome = Outcome::Failed(Bad::Issuer);
    const DULL: Outcome = Outcome::Unknown(Dull::Cut);
    const S: u64 = 1000;

    /// Greeted at 0, both checks passed.
    fn open() -> Watch {
        let mut w = Watch::new(false);
        w.greeted(0, Heard::Took);
        w.checked(0, 0, PASS, 0);
        w.checked(0, 1, PASS, 0);
        assert_eq!(w.state(), State::Ok);
        w
    }

    #[test]
    fn it_is_fresh_after_a_greeting_and_a_check_since_it_rested_or_was_gone() {
        for (o, fresh) in [(PASS, true), (DULL, true), (FAIL, false)] {
            // it rested
            let mut w = open();
            assert!(w.fresh());
            w.rest();
            assert!(!w.fresh() && w.next(S, false) == Next::Never);
            assert_eq!(w.next(S, true), Next::Now(Step::Greet));
            w.greeted(S, Heard::Took);
            assert!(!w.fresh());
            let Next::Now(Step::Check(t)) = w.next(S, true) else {
                panic!("no check")
            };
            w.checked(S, t, o, 0);
            assert_eq!(w.fresh(), fresh, "{o:?}");
            // it was gone
            let mut w = open();
            for _ in 0..PROXY_MISSES {
                w.greeted(S, Heard::Missed);
            }
            assert!(w.state() == State::Down && !w.fresh());
            w.greeted(S, Heard::Took);
            assert!(w.state() == State::Ok && !w.fresh());
            let Next::Now(Step::Check(t)) = w.next(S, true) else {
                panic!("no check")
            };
            w.checked(S, t, o, 0);
            assert_eq!(w.fresh(), fresh, "{o:?}");
        }
    }

    #[test]
    fn what_a_greeting_told() {
        for (r, login, want) in [
            (Ok(()), true, Heard::Took),
            (Err(SocksErr::Refused), true, Heard::Refused),
            (Err(SocksErr::NeedsLogin), false, Heard::Refused),
            (Err(SocksErr::Cut), true, Heard::Cut),
            (Err(SocksErr::Cut), false, Heard::Missed),
            (Err(SocksErr::Silent), true, Heard::Missed),
            (Err(SocksErr::NotSocks5), true, Heard::Missed),
        ] {
            assert_eq!(heard(r, login), want, "{r:?}");
        }
    }

    #[test]
    fn starting_until_a_verdict_or_the_limit() {
        let mut w = Watch::new(false);
        assert_eq!(w.next(0, false), Next::Now(Step::Greet), "used or not");
        w.greeted(0, Heard::Took);
        assert_eq!(w.state(), State::Starting);
        assert_eq!(w.next(0, false), Next::Now(Step::Check(0)));
        // a verdict opens, and the other site is asked all the same
        let mut a = w.clone();
        a.checked(S, 0, PASS, 0);
        assert_eq!(a.state(), State::Ok);
        assert_eq!(a.next(S, false), Next::Now(Step::Check(1)));
        // none from the first: the other is waited for
        let mut b = w.clone();
        b.checked(S, 0, DULL, 0);
        assert_eq!(b.state(), State::Starting);
        assert_eq!(b.next(S, false), Next::Now(Step::Check(1)));
        b.checked(2 * S, 1, DULL, 0);
        assert_eq!((b.state(), b.passed()), (State::Ok, None));
        // the limit
        assert_eq!(w.start_ends(), Some(20 * S));
        w.tick(20 * S - 1);
        assert_eq!(w.state(), State::Starting);
        w.tick(20 * S);
        assert_eq!(w.state(), State::Ok);
        assert_eq!(w.next(20 * S, false), Next::Now(Step::Check(0)));
    }

    #[test]
    fn three_misses_close() {
        for miss in [Heard::Missed, Heard::Cut] {
            let mut w = open();
            for (n, want) in [(1, State::Ok), (2, State::Ok), (3, State::Down)] {
                w.greeted(n * 30 * S, miss);
                assert_eq!(w.state(), want);
            }
            // one answer in between and it begins anew
            let mut w = open();
            for h in [miss, miss, Heard::Took, miss, miss] {
                w.greeted(30 * S, h);
                assert_eq!(w.state(), State::Ok);
            }
        }
    }

    #[test]
    fn one_answer_opens() {
        let mut w = open();
        for n in 1..=3 {
            w.greeted(n * 30 * S, Heard::Missed);
        }
        w.greeted(200 * S, Heard::Took);
        assert_eq!(w.state(), State::Ok);
        let Next::Now(Step::Check(_)) = w.next(200 * S, false) else {
            panic!("it is checked after a return");
        };
    }

    /// At the start it opens nothing before its checks.
    #[test]
    fn one_that_comes_late_is_checked_first() {
        for h in [Heard::Missed, Heard::Refused] {
            let mut w = Watch::new(false);
            w.greeted(0, h);
            assert_ne!(w.state(), State::Starting, "its reason is said at once");
            w.greeted(30 * S, Heard::Took);
            assert_eq!(w.state(), State::Starting);
            assert_eq!(w.next(30 * S, true), Next::Now(Step::Check(0)));
            assert_eq!(w.start_ends(), Some(50 * S));
        }
    }

    #[test]
    fn a_refused_login_closes_at_once() {
        let mut w = open();
        w.greeted(30 * S, Heard::Refused);
        assert_eq!(w.state(), State::Refused);
        // and is tried again: an honest proxy says so too when too many are connected
        assert_eq!(w.next(30 * S, false), Next::At(60 * S));
        w.greeted(60 * S, Heard::Took);
        assert_eq!(w.state(), State::Ok);
    }

    #[test]
    fn the_pauses_grow() {
        for (first, h) in [(2, Heard::Missed), (0, Heard::Refused)] {
            let mut w = open();
            for _ in 0..first {
                w.greeted(0, h);
            }
            let (mut now, mut got) = (0, vec![]);
            for _ in 0..7 {
                w.greeted(now, h);
                let Next::At(t) = w.next(now, true) else {
                    panic!()
                };
                got.push((t - now) / S);
                now = t;
            }
            assert_eq!(got, [30, 60, 120, 240, 300, 300, 300]);
        }
    }

    #[test]
    fn no_greeting_while_nothing_runs() {
        let mut w = open();
        assert_eq!(w.next(10_000 * S, false), Next::Never);
        assert_eq!(w.next(10_000 * S, true), Next::Now(Step::Greet));
        assert_eq!(w.next(S, true), Next::At(30 * S));
        // one that is down is asked, or it would stay so
        w.greeted(0, Heard::Refused);
        assert_eq!(w.next(30 * S, false), Next::Now(Step::Greet));
    }

    #[test]
    fn a_proxy_that_only_hangs_up_may_not_take_the_login() {
        let mut w = open();
        for n in 1..=3 {
            assert!(!w.perhaps_the_login());
            w.greeted(n, Heard::Cut);
        }
        assert!(w.perhaps_the_login());
        w.greeted(4, Heard::Missed);
        assert!(!w.perhaps_the_login());
        let mut w = open();
        for h in [Heard::Missed, Heard::Cut, Heard::Cut, Heard::Cut] {
            w.greeted(1, h);
        }
        assert!(!w.perhaps_the_login(), "it was away as well");
    }

    #[test]
    fn the_other_target_is_asked_at_once() {
        for t in [0, 1] {
            let mut w = open();
            w.checked(S, t, FAIL, 0);
            assert_eq!(w.state(), State::Suspect(t));
            assert_eq!(w.next(S, false), Next::Now(Step::Check(1 - t)));
        }
    }

    #[test]
    fn one_target_failing_closes_this_run_and_writes_nothing() {
        for other in [PASS, DULL] {
            let mut w = open();
            w.checked(S, 0, FAIL, 0);
            w.checked(2 * S, 1, other, 0);
            assert_eq!(w.state(), State::Suspect(0));
            assert_eq!(w.next(99_999 * S, true), Next::Never);
            for h in [Heard::Took, Heard::Missed, Heard::Refused] {
                w.greeted(3 * S, h);
                w.tick(99_999 * S);
                assert_eq!(w.state(), State::Suspect(0));
            }
        }
    }

    #[test]
    fn both_targets_failing_is_tampered_and_stays_so_at_the_next_start() {
        let mut w = Watch::new(false);
        w.greeted(0, Heard::Took);
        w.checked(S, 0, FAIL, 0);
        w.checked(2 * S, 1, FAIL, 0);
        assert_eq!(w.state(), State::Tampered);
        for mut w in [w, Watch::new(true)] {
            assert_eq!(w.next(9_999 * S, true), Next::Never);
            w.greeted(9_999 * S, Heard::Took);
            w.checked(9_999 * S, 0, PASS, 0);
            w.checked(9_999 * S, 1, PASS, 0);
            w.tick(99_999 * S);
            assert_eq!(w.state(), State::Tampered, "nobody asked for a check");
        }
    }

    /// Of all the answers to the owner's **check again** only these open.
    #[test]
    fn only_a_good_word_clears() {
        let again = |mut w: Watch, a, b| {
            w.check_again();
            assert_eq!(w.next(0, false), Next::Now(Step::Check(0)));
            w.checked(S, 0, a, 0);
            w.checked(S, 1, b, 0);
            w.state()
        };
        let mut suspect = open();
        suspect.checked(S, 0, FAIL, 0);
        suspect.checked(S, 1, PASS, 0);
        for a in [PASS, DULL, FAIL] {
            for b in [PASS, DULL, FAIL] {
                let s = again(suspect.clone(), a, b);
                assert_eq!(s == State::Ok, a == PASS && b != FAIL, "{a:?} {b:?}");
                let t = again(Watch::new(true), a, b);
                assert_eq!(t == State::Ok, a == PASS && b == PASS, "{a:?} {b:?}");
            }
        }
        let mut w = open();
        w.check_again();
        assert!(w.due.is_empty(), "nothing to clear");
    }

    #[test]
    fn honest_first_then_swapping_is_caught() {
        let mut w = open();
        let at = 15 * 60 * S;
        w.greeted(at, Heard::Took);
        assert_eq!(w.next(at, true), Next::Now(Step::Check(0)));
        w.checked(at, 0, PASS, 0);
        w.greeted(2 * at, Heard::Took);
        assert_eq!(w.next(2 * at, true), Next::Now(Step::Check(1)), "in turn");
        w.checked(2 * at, 1, FAIL, 0);
        w.checked(2 * at, 0, FAIL, 0);
        assert_eq!(w.state(), State::Tampered);
    }

    #[test]
    fn unknown_stops_nothing() {
        let mut w = open();
        for n in 1..=3 {
            assert!(!w.cannot_be_checked());
            w.checked(n * S, 0, DULL, 0);
            assert_eq!(w.state(), State::Ok);
        }
        assert!(w.cannot_be_checked());
        assert_eq!(w.passed(), Some(0), "the time of the last good word stays");
        w.checked(9 * S, 1, PASS, 0);
        assert!(!w.cannot_be_checked());
        assert_eq!(w.passed(), Some(9 * S));
    }

    /// Another computer has nothing of the good name of the one before.
    #[test]
    fn a_new_address_inherits_no_check() {
        let mut w = open();
        w.checked(S, 0, DULL, 0);
        for n in 2..=4 {
            w.greeted(n * S, Heard::Missed);
        }
        assert_eq!((w.state(), w.passed()), (State::Down, Some(0)));
        w.moved();
        assert_eq!((w.passed(), w.unknown), (None, 0));
        w.greeted(9 * S, Heard::Took);
        w.checked(9 * S, 0, DULL, 0);
        assert_eq!(w.state(), State::Starting);
        w.checked(9 * S, 1, DULL, 0);
        assert_eq!((w.state(), w.passed()), (State::Ok, None));
        assert!(!w.cannot_be_checked());
    }

    #[test]
    fn the_times_are_not_a_beat() {
        let mut w = open();
        for (draw, want) in [
            (0, 900),
            (900 * S, 1800),
            (900 * S + 1, 900),
            (450 * S, 1350),
        ] {
            w.checked(0, 0, PASS, draw);
            assert_eq!(w.check_at, want * S);
        }
        w.checked(0, 0, PASS, u64::MAX);
        assert!((900 * S..=1800 * S).contains(&w.check_at));
    }

    #[test]
    fn the_pin_stays_while_it_is_among_the_answers() {
        let a = |n: u8| SocketAddr::from(([10, 1, 0, n], 1080));
        let any = |_: &SocketAddr| true;
        assert_eq!(pin(None, &[a(1), a(2)], any), Some(a(1)));
        assert_eq!(pin(Some(a(2)), &[a(1), a(2)], any), Some(a(2)));
        // a new one only when the old is gone, or may not be spoken to any more
        assert_eq!(pin(Some(a(3)), &[a(1), a(2)], any), Some(a(1)));
        assert_eq!(pin(Some(a(1)), &[a(1), a(2)], |x| *x != a(1)), Some(a(2)));
        assert_eq!(pin(Some(a(1)), &[], any), None);
        assert_eq!(pin(None, &[a(1)], |_| false), None);
    }

    // ---- against the fake proxy, in paused time ----

    use super::super::record::{host_ok, login_ok, By};
    use super::super::socks::testkit::{serve, At, Does, Manners, Notes};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Mutex;
    use tokio::time::Instant;

    fn at(n: u8) -> SocketAddr {
        SocketAddr::from(([10, 1, 0, n], 1080))
    }

    /// Its proxies are in this process, its names in a list, its sites say what the test wants.
    struct Stage {
        from: Instant,
        manners: Mutex<Option<Manners>>,
        names: Mutex<Vec<SocketAddr>>,
        says: Mutex<[Outcome; 2]>,
        check_takes: Mutex<Duration>,
        dialled: Mutex<Vec<SocketAddr>>,
        looked_up: AtomicUsize,
        checked: Mutex<Vec<(usize, SocketAddr)>>,
        /// To every tracker (`None`: as `manners` has it), after how long, and how often it was asked for one.
        leads: Mutex<Option<Knock>>,
        knock_takes: Mutex<Duration>,
        knocked: AtomicUsize,
        notes: Notes,
    }

    impl Stage {
        fn new() -> Arc<Stage> {
            Arc::new(Stage {
                from: Instant::now(),
                manners: Mutex::new(Some(Manners::default())),
                names: Mutex::new(vec![at(1)]),
                says: Mutex::new([PASS; 2]),
                check_takes: Mutex::new(Duration::ZERO),
                dialled: Mutex::default(),
                looked_up: AtomicUsize::new(0),
                checked: Mutex::default(),
                leads: Mutex::new(Some(Knock::Open)),
                knock_takes: Mutex::new(Duration::ZERO),
                knocked: AtomicUsize::new(0),
                notes: Notes::default(),
            })
        }

        /// `None`: nobody there.
        fn manners(&self, m: Option<Manners>) {
            *self.manners.lock().unwrap() = m;
        }

        fn says(&self, a: Outcome, b: Outcome) {
            *self.says.lock().unwrap() = [a, b];
        }
    }

    impl World for Arc<Stage> {
        type S = tokio::io::DuplexStream;

        fn now(&self) -> Option<u64> {
            Some(self.from.elapsed().as_millis() as u64)
        }

        async fn look(&self, _: &str, _: u16) -> std::io::Result<Vec<SocketAddr>> {
            self.looked_up.fetch_add(1, Ordering::SeqCst);
            Ok(self.names.lock().unwrap().clone())
        }

        async fn dial(&self, to: SocketAddr) -> std::io::Result<Self::S> {
            self.dialled.lock().unwrap().push(to);
            let m = self.manners.lock().unwrap().clone();
            let m = m.ok_or(std::io::ErrorKind::ConnectionRefused)?;
            let (a, b) = tokio::io::duplex(1024);
            tokio::spawn(serve(b, m, self.notes.clone()));
            Ok(a)
        }

        async fn check(&self, a: SocketAddr, _: Option<&Login>, t: &Target) -> Outcome {
            let n = TARGETS.iter().position(|x| x.host == t.host).unwrap();
            self.checked.lock().unwrap().push((n, a));
            let takes = *self.check_takes.lock().unwrap();
            tokio::time::sleep(takes).await;
            self.says.lock().unwrap()[n]
        }

        async fn knock(&self, a: SocketAddr, l: Option<&Login>, to: socks::To<'_>) -> Knock {
            self.knocked.fetch_add(1, Ordering::SeqCst);
            let (leads, takes) = (
                *self.leads.lock().unwrap(),
                *self.knock_takes.lock().unwrap(),
            );
            tokio::time::sleep(takes).await;
            match leads {
                Some(k) => k,
                None => knock_by(self, a, l, to).await,
            }
        }
    }

    fn proxy(host: &str) -> Proxy {
        Proxy {
            host: host_ok(host).unwrap(),
            port: 1080,
            login: None,
            by: By::Owner,
            tampered: None,
            suspect: None,
        }
    }

    struct Watched {
        told: watch::Receiver<Told>,
        running: watch::Sender<bool>,
        again: Arc<Notify>,
        doubt: Arc<Notify>,
        task: tokio::task::JoinHandle<()>,
    }

    impl Drop for Watched {
        fn drop(&mut self) {
            self.task.abort();
        }
    }

    impl Watched {
        fn over(s: &Arc<Stage>, p: Proxy) -> Watched {
            Watched::made_for(s, p, None, false)
        }

        fn made_for(s: &Arc<Stage>, p: Proxy, first: Option<SocketAddr>, same: bool) -> Watched {
            let (told, t) = watch::channel(Told::NOTHING);
            let (running, r) = watch::channel(true);
            let (again, doubt) = (Arc::new(Notify::new()), Arc::new(Notify::new()));
            let ties = Ties {
                first,
                same,
                doubt: doubt.clone(),
                ask: false,
                running: r,
                again: again.clone(),
                told,
            };
            let s = s.clone();
            let task = tokio::spawn(async move { run(&s, &p, || vec![6680], ties).await });
            Watched {
                told: t,
                running,
                again,
                doubt,
                task,
            }
        }

        async fn after(&self, secs: u64) -> ProxyNow {
            tokio::time::sleep(Duration::from_secs(secs)).await;
            self.told.borrow().now
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_whole_life() {
        let s = Stage::new();
        let w = Watched::over(&s, proxy("proxy.example.org"));
        assert_eq!(w.after(1).await, ProxyNow::Ok(at(1)));
        assert_eq!(*s.checked.lock().unwrap(), [(0, at(1)), (1, at(1))]);
        // it goes: open at the first misses, then not
        s.manners(None);
        assert_eq!(w.after(60).await, ProxyNow::Ok(at(1)));
        assert_eq!(w.after(35).await, ProxyNow::Down);
        // and comes back
        s.manners(Some(Manners::default()));
        assert_eq!(w.after(61).await, ProxyNow::Ok(at(1)));
        // caught by one site, then by nobody: closed for good
        s.says(FAIL, FAIL);
        assert_eq!(w.after(2 * 1800).await, ProxyNow::Tampered);
        s.says(PASS, PASS);
        assert_eq!(w.after(3 * 1800).await, ProxyNow::Tampered);
        w.again.notify_one();
        assert_eq!(w.after(1).await, ProxyNow::Ok(at(1)));
    }

    #[tokio::test(start_paused = true)]
    async fn a_doubt_asks_both_sites_at_once_also_after_a_silence() {
        for (a, b, ends) in [
            (FAIL, FAIL, ProxyNow::Tampered),
            (PASS, FAIL, ProxyNow::Suspect),
            (PASS, PASS, ProxyNow::Ok(at(1))),
        ] {
            let s = Stage::new();
            let w = Watched::over(&s, proxy("10.1.0.1"));
            assert_eq!(w.after(1).await, ProxyNow::Ok(at(1)));
            s.says(a, b);
            // also with nothing that runs
            w.running.send_replace(false);
            assert_eq!(w.after(1).await, ProxyNow::Ok(at(1)));
            w.doubt.notify_one();
            assert_eq!(w.after(1).await, ends);
            assert!(s.checked.lock().unwrap().len() >= 4);
            // caught while it was down
            let s = Stage::new();
            let w = Watched::over(&s, proxy("10.1.0.1"));
            w.after(1).await;
            s.manners(None);
            assert_eq!(w.after(100).await, ProxyNow::Down);
            w.doubt.notify_one();
            s.says(a, b);
            s.manners(Some(Manners::default()));
            assert_eq!(w.after(301).await, ends);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn check_again_looks_the_name_up_and_keeps_the_address_without_one() {
        for names in [vec![at(2)], vec![at(2), at(1)], vec![]] {
            let s = Stage::new();
            s.says(FAIL, FAIL);
            let w = Watched::over(&s, proxy("proxy.example.org"));
            assert_eq!(w.after(1).await, ProxyNow::Tampered);
            assert!(s.checked.lock().unwrap().iter().all(|c| c.1 == at(1)));
            s.checked.lock().unwrap().clear();
            s.says(PASS, PASS);
            let now = if names == [at(2)] { at(2) } else { at(1) };
            *s.names.lock().unwrap() = names;
            w.again.notify_one();
            assert_eq!(w.after(1).await, ProxyNow::Ok(now));
            assert_eq!(*s.checked.lock().unwrap(), [(0, now), (1, now)]);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn the_address_of_the_session_is_asked_before_the_name() {
        let named = || proxy("proxy.example.org");
        let own = SocketAddr::from(([10, 1, 0, 1], 6680));
        for (first, same, looks, ends) in [
            (at(1), true, false, at(1)),
            // made for another proxy: that one is not to hear this login
            (at(1), false, true, at(2)),
            // the bridge's own port
            (own, true, true, at(2)),
        ] {
            let s = Stage::new();
            *s.names.lock().unwrap() = vec![at(2)];
            let w = Watched::made_for(&s, named(), Some(first), same);
            assert_eq!(w.after(1).await, ProxyNow::Ok(ends));
            assert_eq!(s.looked_up.load(Ordering::SeqCst) > 0, looks);
            assert!(s.dialled.lock().unwrap().iter().all(|a| *a == ends));
        }
        // nobody there: the name is asked in the same breath
        let s = Stage::new();
        *s.names.lock().unwrap() = vec![at(2)];
        s.manners(None);
        let _w = Watched::made_for(&s, named(), Some(at(1)), true);
        tokio::time::sleep(Duration::from_secs(1)).await;
        assert_eq!(*s.dialled.lock().unwrap(), [at(1), at(2)]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_new_pin_only_when_the_old_is_gone() {
        let s = Stage::new();
        let w = Watched::over(&s, proxy("proxy.example.org"));
        w.after(1).await;
        // the name leads elsewhere too, or only elsewhere: while the old one answers nobody even asks
        *s.names.lock().unwrap() = vec![at(2), at(1)];
        assert_eq!(w.after(600).await, ProxyNow::Ok(at(1)));
        assert_eq!(s.looked_up.load(Ordering::SeqCst), 1);
        s.manners(None);
        assert_eq!(w.after(100).await, ProxyNow::Down);
        s.manners(Some(Manners::default()));
        assert_eq!(w.after(301).await, ProxyNow::Ok(at(1)), "still named");
        s.manners(None);
        w.after(100).await;
        *s.names.lock().unwrap() = vec![at(2)];
        s.manners(Some(Manners::default()));
        s.checked.lock().unwrap().clear();
        assert_eq!(w.after(301).await, ProxyNow::Ok(at(2)));
        let first = s.checked.lock().unwrap()[..2].to_vec();
        assert_eq!(first, [(0, at(2)), (1, at(2))], "checked like a new one");
    }

    #[tokio::test(start_paused = true)]
    async fn a_check_that_hangs_holds_the_start_for_its_time_only() {
        let s = Stage::new();
        *s.check_takes.lock().unwrap() = Duration::from_secs(60);
        let w = Watched::over(&s, proxy("10.1.0.1"));
        assert_eq!(w.after(19).await, ProxyNow::Unproven);
        assert_eq!(w.after(2).await, ProxyNow::Ok(at(1)));
        assert_eq!(
            s.looked_up.load(Ordering::SeqCst),
            0,
            "an address has no lookup"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn nothing_is_sent_while_nothing_runs() {
        let s = Stage::new();
        let w = Watched::over(&s, proxy("10.1.0.1"));
        w.after(1).await;
        w.running.send(false).unwrap();
        let before = s.dialled.lock().unwrap().len();
        w.after(7200).await;
        assert_eq!(s.dialled.lock().unwrap().len(), before);
        assert_eq!(s.checked.lock().unwrap().len(), 2);
        assert!(!w.told.borrow().fresh, "open, and nobody has looked");
        w.running.send(true).unwrap();
        w.after(1).await;
        assert_eq!(s.dialled.lock().unwrap().len(), before + 1, "at once");
        assert_eq!(s.checked.lock().unwrap().len(), 3);
        assert!(w.told.borrow().fresh);
    }

    /// One marked in the record is not even greeted before the owner asks.
    #[tokio::test(start_paused = true)]
    async fn one_caught_before_stays_closed_over_a_restart() {
        let s = Stage::new();
        let p = Proxy {
            tampered: Some(1),
            ..proxy("10.1.0.1")
        };
        let w = Watched::over(&s, p);
        assert_eq!(w.after(9999).await, ProxyNow::Tampered);
        assert!(s.dialled.lock().unwrap().is_empty() && s.checked.lock().unwrap().is_empty());
        s.says(PASS, DULL);
        w.again.notify_one();
        assert_eq!(w.after(1).await, ProxyNow::Tampered, "both have to say so");
        s.says(PASS, PASS);
        w.again.notify_one();
        assert_eq!(w.after(1).await, ProxyNow::Ok(at(1)));
    }

    /// P2 of the review: what one site found is not forgotten by a restart, and silence does not clear it.
    #[tokio::test(start_paused = true)]
    async fn one_suspected_before_is_opened_only_by_that_site() {
        let p = Proxy {
            suspect: Some(1),
            ..proxy("10.1.0.1")
        };
        for (a, b, want) in [
            (PASS, PASS, ProxyNow::Ok(at(1))),
            (DULL, PASS, ProxyNow::Ok(at(1))),
            (PASS, DULL, ProxyNow::Suspect),
            (DULL, DULL, ProxyNow::Suspect),
            (PASS, FAIL, ProxyNow::Suspect),
            (FAIL, PASS, ProxyNow::Tampered),
        ] {
            let s = Stage::new();
            s.says(a, b);
            let w = Watched::over(&s, p.clone());
            assert_eq!(w.after(1).await, want, "{a:?} {b:?}");
            let site = (want == ProxyNow::Suspect).then_some(1);
            assert_eq!(w.told.borrow().suspect, site);
        }
        // no network at the start: asked again by itself
        let s = Stage::new();
        s.says(DULL, DULL);
        let w = Watched::over(&s, p);
        assert_eq!(w.after(1).await, ProxyNow::Suspect);
        s.says(PASS, PASS);
        assert_eq!(w.after(1800).await, ProxyNow::Ok(at(1)));
        assert_eq!(w.told.borrow().suspect, None);
    }

    #[tokio::test(start_paused = true)]
    async fn check_again_during_a_check_is_not_lost() {
        let s = Stage::new();
        *s.check_takes.lock().unwrap() = Duration::from_secs(10);
        s.says(DULL, DULL);
        let p = Proxy {
            tampered: Some(1),
            ..proxy("10.1.0.1")
        };
        let w = Watched::over(&s, p);
        w.after(1).await;
        w.again.notify_one();
        w.after(5).await;
        assert_eq!(s.checked.lock().unwrap().len(), 1, "in the middle of one");
        w.again.notify_one();
        assert_eq!(w.after(17).await, ProxyNow::Tampered);
        s.says(PASS, PASS);
        assert_eq!(w.after(20).await, ProxyNow::Ok(at(1)));
    }

    #[tokio::test(start_paused = true)]
    async fn a_name_that_leads_to_an_own_port_is_refused_after_the_lookup() {
        let own = SocketAddr::from(([127, 0, 0, 1], 6680));
        let p = Proxy {
            port: 6680,
            ..proxy("proxy.example.org")
        };
        let s = Stage::new();
        *s.names.lock().unwrap() = vec![own];
        let w = Watched::over(&s, p.clone());
        assert_eq!(w.after(600).await, ProxyNow::Down);
        let t = try_out(&s, &p, &[6680]).await;
        assert_eq!((t.answers, t.at), ("not-allowed", None));
        assert!(s.dialled.lock().unwrap().is_empty());
        // another port there is the owner's own proxy, and never a plugin's
        assert_eq!(try_out(&s, &p, &[]).await.answers, "yes");
        let theirs = Proxy {
            by: By::Plugin("some.plugin".into()),
            ..p
        };
        assert_eq!(try_out(&s, &theirs, &[]).await.answers, "not-allowed");
    }

    #[tokio::test(start_paused = true)]
    async fn the_answer_is_one_of_the_fixed_words() {
        let says = |at, b: &[u8]| {
            Some(Manners {
                instead: vec![(at, Does::Says(b.to_vec()))],
                ..Default::default()
            })
        };
        let wants = Some(Manners {
            login: Some(("anna", "right")),
            ..Default::default()
        });
        let hangs_up = Some(Manners {
            instead: vec![(At::Greeting, Does::Closes)],
            ..Default::default()
        });
        let silent = Some(Manners {
            instead: vec![(At::Greeting, Does::Nothing)],
            ..Default::default()
        });
        let with = |pass| Proxy {
            login: login_ok("anna", pass),
            ..proxy("10.1.0.1")
        };
        let none = proxy("10.1.0.1");
        for (m, p, answers, login) in [
            (Some(Manners::default()), &none, "yes", "ok"),
            (wants.clone(), &with("right"), "yes", "ok"),
            (wants.clone(), &with("wrong"), "yes", "refused"),
            (wants, &none, "yes", "needed"),
            (hangs_up.clone(), &with("right"), "yes", "maybe"),
            (hangs_up, &none, "no", "unknown"),
            (
                says(At::Greeting, b"HTTP/1.1 400 Bad"),
                &none,
                "not-socks5",
                "unknown",
            ),
            (silent, &none, "no", "unknown"),
            (None, &none, "no", "unknown"),
        ] {
            let s = Stage::new();
            s.manners(m);
            let t = try_out(&s, p, &[]).await;
            assert_eq!((t.answers, t.login), (answers, login));
            let good = login == "ok";
            assert_eq!(t.at.is_some(), good);
            assert_eq!(t.may_be_stored(), good);
            assert_eq!(!s.checked.lock().unwrap().is_empty(), good);
        }
        for (a, b, want) in [
            (PASS, PASS, "pass"),
            (PASS, FAIL, "one-failed"),
            (PASS, DULL, "pass"),
            (DULL, PASS, "pass"),
            (DULL, DULL, "unknown"),
            (DULL, FAIL, "one-failed"),
            (FAIL, PASS, "one-failed"),
            (FAIL, DULL, "one-failed"),
            (FAIL, FAIL, "failed"),
        ] {
            let s = Stage::new();
            s.says(a, b);
            let t = try_out(&s, &none, &[]).await;
            assert_eq!(t.check, want, "{a:?} {b:?}");
            let caught = [a, b].contains(&FAIL);
            assert_eq!(t.may_be_stored(), !caught, "{a:?} {b:?}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_try_has_a_limit() {
        let s = Stage::new();
        *s.check_takes.lock().unwrap() = Duration::from_secs(3600);
        let from = Instant::now();
        let t = try_out(&s, &proxy("10.1.0.1"), &[]).await;
        assert_eq!(from.elapsed(), TRY_WAIT);
        assert_eq!((t.answers, t.login, t.check), ("yes", "ok", "unknown"));
        // one that is caught at the first site and then keeps the second waiting
        *s.check_takes.lock().unwrap() = Duration::from_secs(30);
        s.says(FAIL, FAIL);
        let t = try_out(&s, &proxy("10.1.0.1"), &[]).await;
        assert_eq!((t.check, t.may_be_stored()), ("one-failed", false));
    }

    #[tokio::test(start_paused = true)]
    async fn a_name_without_an_address() {
        let s = Stage::new();
        s.names.lock().unwrap().clear();
        let p = proxy("proxy.example.org");
        assert_eq!(try_out(&s, &p, &[]).await.answers, "no-name");
        let w = Watched::over(&s, p);
        assert_eq!(w.after(10).await, ProxyNow::Down);
        s.names.lock().unwrap().push(at(1));
        assert_eq!(w.after(30).await, ProxyNow::Ok(at(1)));
        // later it is no reason to forget the address
        s.names.lock().unwrap().clear();
        s.manners(None);
        w.after(100).await;
        s.manners(Some(Manners::default()));
        assert_eq!(w.after(301).await, ProxyNow::Ok(at(1)));
    }

    /// By the very client that will use it, against a proxy on this computer that leads nowhere.
    #[tokio::test]
    async fn the_proxy_gets_the_login_as_it_is_and_the_name_as_a_name() {
        use super::super::socks::testkit::{FakeProxy, Heard as Told};
        const USER: &str = "a:b@c/d%41 \u{e9}#?";
        const PASS: &str = "p@ss:w%2Ford\\[]\u{4e2d}&";
        let f = FakeProxy::start(Manners {
            login: Some((USER, PASS)),
            ..Default::default()
        })
        .await;
        let to = ProxyUse {
            addr: f.addr,
            login: login_ok(USER, PASS),
        };
        let text = url(&to);
        assert!(
            !crate::log::redact(&text).contains("%2Ford"),
            "hidden in the log"
        );
        let c = reqwest::Client::builder()
            .proxy(reqwest::Proxy::all(text).unwrap())
            .build()
            .unwrap();
        // the fake one refuses every CONNECT
        assert!(c.get("http://site.example/").send().await.is_err());
        let want = [
            Told::Login(USER.into(), PASS.into()),
            Told::ToName(1, "site.example".into(), 80),
        ];
        let heard = f.heard();
        assert!(want.iter().all(|w| heard.contains(w)), "{heard:?}");
        let v6 = ProxyUse {
            addr: "[2001:db8::1]:1080".parse().unwrap(),
            login: None,
        };
        assert_eq!(url(&v6), "socks5h://[2001:db8::1]:1080");
    }

    /// The gate and the watch together: proved, gone, back, stopped by hand, another one, none.
    #[tokio::test(start_paused = true)]
    async fn the_gate_goes_by_the_watch() {
        use super::super::record::Record;
        let s = Stage::new();
        let named = proxy("proxy.example.org");
        let set = |stop, hold| {
            Loaded::Set(Record {
                stop,
                hold,
                ask: false,
            })
        };
        let of = |p: &Proxy| Hold::Proxy(p.clone());
        let gate = Gate::pinned(set(false, of(&named)), at(1));
        // the name has two, in any order
        *s.names.lock().unwrap() = vec![at(2), at(1)];
        let busy = std::sync::atomic::AtomicBool::new(true);
        let all = keep_by(
            &s,
            &gate,
            || vec![6680],
            || gate.used() | busy.load(Ordering::SeqCst),
            || false,
        );
        let after = |secs| tokio::time::sleep(Duration::from_secs(secs));
        let open = || !gate.closed() && gate.engine().way_out.is_open();
        let test = async {
            assert!(gate.closed());
            after(1).await;
            assert!(open());
            s.manners(None);
            after(100).await;
            assert!(gate.closed());
            s.manners(Some(Manners::default()));
            after(301).await;
            assert!(open());
            // nothing runs: it is left alone, and stays as it was
            busy.store(false, Ordering::SeqCst);
            after(10).await;
            let n = || s.dialled.lock().unwrap().len();
            let before = n();
            after(7200).await;
            assert!(n() == before && open());
            // a plugin's request is reason enough
            gate.run(super::super::Purpose::Plugin, async {})
                .await
                .unwrap();
            after(6).await;
            assert_eq!(n(), before + 1);
            gate.put(set(true, of(&named)));
            busy.store(true, Ordering::SeqCst);
            let before = n();
            after(7200).await;
            assert!(n() == before && gate.closed(), "stopped by hand");
            gate.put(set(false, of(&named)));
            after(1).await;
            assert!(open(), "and proved anew");
            assert!(n() > before);
            gate.put(set(false, Hold::Off));
            let before = n();
            after(7200).await;
            assert!(n() == before && gate.closed());
        };
        tokio::select! {
            () = all => panic!("it ended"),
            () = test => {}
        }
    }

    /// The mark goes through the file: caught, started again, asked again, set anew.
    #[tokio::test(start_paused = true)]
    async fn both_targets_failing_is_written_and_stays_over_a_restart() {
        use super::super::ask::Ask;
        use super::super::gate::Place;
        use super::super::record::{self, Record};
        let d = std::env::temp_dir().join(format!("mote-gate-marks-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let p = proxy("10.1.0.1");
        let hold = Hold::Proxy(p.clone());
        record::save(
            &d,
            &Record {
                stop: false,
                hold,
                ask: false,
            },
        )
        .unwrap();
        let marks = || match record::read(&d) {
            Loaded::Set(Record {
                hold: Hold::Proxy(p),
                ..
            }) => (p.tampered.is_some(), p.suspect),
            _ => panic!("no proxy"),
        };
        let start = || {
            let place = Place {
                dir: Some(d.clone()),
                mine: true,
            };
            Gate::at(place)
        };
        let after = |secs| tokio::time::sleep(Duration::from_secs(secs));
        // one run of the bridge, with sites that say this
        let run = async |a, b, test: &dyn Fn(&Gate, &Arc<Stage>), secs: u64| {
            let (s, gate) = (Stage::new(), start());
            s.says(a, b);
            let all = keep_by(&s, &gate, Vec::new, || true, || false);
            let test = async {
                after(1).await;
                test(&gate, &s);
                after(secs).await;
                (!gate.closed(), s.dialled.lock().unwrap().len())
            };
            tokio::select! {
                () = all => panic!("it ended"),
                got = test => got,
            }
        };
        let nothing = |_: &Gate, _: &Arc<Stage>| {};
        assert!(run(PASS, PASS, &nothing, 1).await.0);
        assert_eq!(marks(), (false, None));
        // one site alone is remembered as that
        assert!(!run(PASS, FAIL, &nothing, 1).await.0);
        assert_eq!(marks(), (false, Some(1)));
        assert!(
            !run(DULL, DULL, &nothing, 1).await.0,
            "silence opens nothing"
        );
        assert_eq!(marks(), (false, Some(1)));
        assert!(run(PASS, PASS, &nothing, 1).await.0);
        assert_eq!(marks(), (false, None));
        // both
        assert!(!run(FAIL, FAIL, &nothing, 1).await.0);
        assert_eq!(marks(), (true, None));
        assert_eq!(run(PASS, PASS, &nothing, 9999).await, (false, 0));
        assert_eq!(marks(), (true, None));
        let again = |g: &Gate, _: &Arc<Stage>| g.change(&Ask::Again).unwrap();
        assert!(!run(PASS, DULL, &again, 60).await.0);
        assert_eq!(marks(), (true, None));
        assert!(run(PASS, PASS, &again, 60).await.0);
        assert_eq!(marks(), (false, None));
        // the owner sets the same one anew, which was tried out before: it is watched from the start
        // (many times: which of the watch's ends is looked at first is drawn)
        let anew = |g: &Gate, _: &Arc<Stage>| g.change(&Ask::Proxy(p.clone())).unwrap();
        for _ in 0..20 {
            assert!(!run(FAIL, FAIL, &nothing, 1).await.0);
            assert!(!run(DULL, DULL, &anew, 60).await.0, "silent to the check");
            assert_eq!(marks(), (true, None));
            assert!(run(PASS, PASS, &anew, 60).await.0);
            assert_eq!(marks(), (false, None));
        }
        let _ = std::fs::remove_dir_all(&d);
    }

    /// The gate over a pinned proxy, with what goes on around it.
    struct Kept {
        s: Arc<Stage>,
        gate: Gate,
        busy: std::sync::atomic::AtomicBool,
        met: std::sync::atomic::AtomicBool,
    }

    impl Kept {
        fn over(host: &str) -> Kept {
            let hold = Hold::Proxy(proxy(host));
            let r = super::super::record::Record {
                stop: false,
                hold,
                ask: false,
            };
            Kept {
                s: Stage::new(),
                gate: Gate::pinned(Loaded::Set(r), at(1)),
                busy: true.into(),
                met: false.into(),
            }
        }

        fn leads(&self, k: Knock) {
            *self.s.leads.lock().unwrap() = Some(k);
        }

        fn n(&self) -> usize {
            self.s.knocked.load(Ordering::SeqCst)
        }

        fn word(&self) -> String {
            let v = self.gate.full(true);
            v["proxy"]["reach"].as_str().unwrap().to_string()
        }

        async fn caught(&self) {
            self.s.says(FAIL, FAIL);
            self.gate.doubt().notify_one();
            after(1).await;
            let v = self.gate.full(true);
            assert_eq!(v["proxy"]["state"], "tampered");
        }

        /// To another address, which is proved with the owner's check again.
        async fn moves(&self) {
            self.caught().await;
            *self.s.names.lock().unwrap() = vec![at(2)];
            self.s.says(PASS, PASS);
            self.gate.again().notify_one();
        }

        async fn during(&self, test: impl std::future::Future<Output = ()>) {
            let busy = || self.busy.load(Ordering::SeqCst);
            let met = || self.met.load(Ordering::SeqCst);
            tokio::select! {
                () = keep_by(&self.s, &self.gate, Vec::new, busy, met) => panic!("it ended"),
                () = test => {}
            }
        }
    }

    async fn after(secs: u64) {
        tokio::time::sleep(Duration::from_secs(secs)).await;
    }

    /// What the page is told, from the watch to the state: asked until one is reached, and again after the proxy was gone.
    #[tokio::test(start_paused = true)]
    async fn the_gate_says_where_the_proxy_leads() {
        let k = Kept::over("10.1.0.1");
        k.leads(Knock::Reply(2));
        k.during(async {
            assert_eq!(k.word(), "unknown");
            after(1).await;
            let v = k.gate.full(true);
            assert_eq!((&v["way"], k.word()), (&"proxy".into(), "web".into()));
            let asked = v["proxy"]["asked"].as_array().unwrap();
            assert_eq!((asked.len(), &asked[0]["got"]), (7, &"open".into()));
            assert_eq!(asked[2]["got"], "reply-2");
            assert_eq!(k.n(), 5);
            // nothing runs: nobody is asked
            k.busy.store(false, Ordering::SeqCst);
            after(120).await;
            after(7200).await;
            assert_eq!(k.n(), 5);
            k.busy.store(true, Ordering::SeqCst);
            k.leads(Knock::Open);
            after(6).await;
            assert_eq!(k.word(), "trackers");
            let n = k.n();
            after(7200).await;
            assert_eq!(k.n(), n, "one that was reached is not asked again");
            k.s.manners(None);
            after(100).await;
            assert_eq!(k.word(), "unknown", "it is gone");
            k.s.manners(Some(Manners::default()));
            after(301).await;
            assert!(k.n() > n);
            assert_eq!(k.word(), "trackers");
        })
        .await;
    }

    #[tokio::test(start_paused = true)]
    async fn one_that_is_caught_in_a_round_is_asked_for_nothing_more() {
        let k = Kept::over("10.1.0.1");
        k.leads(Knock::Reply(2));
        *k.s.knock_takes.lock().unwrap() = Duration::from_secs(9);
        k.during(async {
            after(1).await;
            assert_eq!(k.n(), 2, "one of each port");
            k.caught().await;
            after(600).await;
            assert_eq!((k.n(), k.word()), (2, "unknown".into()));
        })
        .await;
    }

    /// Only plugins ask, a moment each, and the proxy is silent.
    #[tokio::test(start_paused = true)]
    async fn short_uses_do_not_begin_round_after_round() {
        let k = Kept::over("10.1.0.1");
        k.leads(Knock::Reply(2));
        *k.s.knock_takes.lock().unwrap() = Duration::from_secs(9);
        k.during(async {
            after(30).await;
            assert_eq!(k.n(), 5, "the first round, to its end");
            k.busy.store(false, Ordering::SeqCst);
            after(400).await;
            for _ in 0..12 {
                k.busy.store(true, Ordering::SeqCst);
                after(6).await;
                k.busy.store(false, Ordering::SeqCst);
                after(6).await;
            }
            let more = k.n() - 5;
            assert!((2..=16).contains(&more), "{more} in 144 seconds");
        })
        .await;
    }

    #[tokio::test(start_paused = true)]
    async fn what_was_found_at_one_address_says_nothing_of_the_next() {
        let k = Kept::over("proxy.example.org");
        k.leads(Knock::Reply(2));
        k.during(async {
            after(1).await;
            assert_eq!((k.n(), k.word()), (5, "web".into()));
            *k.s.knock_takes.lock().unwrap() = Duration::from_secs(9);
            k.moves().await;
            after(1).await;
            assert_eq!(
                (k.n(), k.word()),
                (7, "unknown".into()),
                "asked anew at once"
            );
            after(20).await;
            assert_eq!((k.n(), k.word()), (10, "web".into()));
        })
        .await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_round_ends_when_nothing_runs() {
        let k = Kept::over("10.1.0.1");
        k.leads(Knock::Reply(2));
        *k.s.knock_takes.lock().unwrap() = Duration::from_secs(60);
        k.during(async {
            // the watch asks what runs only from the first minute on
            after(50).await;
            k.busy.store(false, Ordering::SeqCst);
            after(600).await;
            let n = k.n();
            assert!(n <= 5 && k.word() == "unknown", "{n}");
            k.busy.store(true, Ordering::SeqCst);
            after(6).await;
            assert_eq!(k.n(), n + 2, "from the beginning");
        })
        .await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_round_without_a_greeting_keeps_the_last_answers_and_is_soon_repeated() {
        let k = Kept::over("10.1.0.1");
        k.leads(Knock::Reply(2));
        k.during(async {
            after(1).await;
            k.leads(Knock::NotAsked);
            after(302).await;
            let n = k.n();
            assert_eq!(k.word(), "web");
            assert!(n > 5);
            k.leads(Knock::Open);
            after(31).await;
            assert_eq!(k.word(), "trackers");
        })
        .await;
    }

    #[tokio::test(start_paused = true)]
    async fn a_peer_through_the_proxy_ends_the_question() {
        let k = Kept::over("10.1.0.1");
        k.leads(Knock::Reply(2));
        k.during(async {
            after(1).await;
            assert_eq!(k.word(), "web");
            let rev = k.gate.full(true)["rev"].clone();
            k.met.store(true, Ordering::SeqCst);
            after(6).await;
            assert_eq!(k.word(), "peers");
            assert_ne!(k.gate.full(true)["rev"], rev, "a page hears of it");
            // it left again: that does not make the proxy a worse one
            k.met.store(false, Ordering::SeqCst);
            after(3600).await;
            assert_eq!((k.n(), k.word()), (5, "peers".into()));
        })
        .await;
        let k = Kept::over("proxy.example.org");
        k.leads(Knock::Reply(2));
        k.met.store(true, Ordering::SeqCst);
        k.during(async {
            after(1).await;
            assert_eq!(k.word(), "peers");
            // those of an engine that was made for another address do not count
            k.moves().await;
            after(1).await;
            assert_eq!(k.word(), "web");
        })
        .await;
    }

    #[tokio::test(start_paused = true)]
    async fn silence_at_the_greeting_is_no_word_about_a_tracker() {
        use super::super::socks::testkit::{At, Does};
        let s = Stage::new();
        *s.leads.lock().unwrap() = None;
        let with = |at, does| {
            s.manners(Some(Manners {
                instead: vec![(at, does)],
                ..Default::default()
            }));
        };
        let to = socks::To::Name("tracker.example.org", 1337);
        with(At::Greeting, Does::Nothing);
        assert_eq!(s.knock(at(1), None, to).await, Knock::NotAsked);
        // each half has its own limit: a slow greeting takes nothing from the CONNECT
        with(At::Greeting, Does::Waits(Duration::from_secs(9)));
        assert_eq!(s.knock(at(1), None, to).await, Knock::Reply(5));
        with(At::Request, Does::Nothing);
        let from = Instant::now();
        assert_eq!(s.knock(at(1), None, to).await, Knock::Silent);
        assert_eq!(from.elapsed().as_secs(), reach::KNOCK_WAIT.as_secs());
    }

    /// Five that are silent, one after the other, would take longer than a try may.
    #[tokio::test(start_paused = true)]
    async fn a_try_says_it_of_a_proxy_that_drops_what_it_does_not_let_through() {
        let s = Stage::new();
        *s.leads.lock().unwrap() = Some(Knock::Silent);
        *s.knock_takes.lock().unwrap() = reach::KNOCK_WAIT;
        let t = try_out(&s, &proxy("10.1.0.1"), &[]).await;
        assert_eq!((t.reach(), t.trackers.len()), (Reach::Web, 5));
        // the time runs out: what came until then is said
        *s.check_takes.lock().unwrap() = Duration::from_secs(15);
        let t = try_out(&s, &proxy("10.1.0.1"), &[]).await;
        assert_eq!((t.reach(), t.trackers.len()), (Reach::Web, 2));
    }

    #[tokio::test(start_paused = true)]
    async fn a_try_says_that_the_trackers_are_not_reached_and_the_proxy_may_be_used() {
        for (leads, sites, reach) in [
            (Knock::Reply(2), PASS, Reach::Web),
            (
                Knock::Closed,
                Outcome::Unknown(Dull::Closed),
                Reach::Nothing,
            ),
            (Knock::Open, PASS, Reach::Trackers),
        ] {
            let s = Stage::new();
            s.says(sites, sites);
            *s.leads.lock().unwrap() = Some(leads);
            let t = try_out(&s, &proxy("10.1.0.1"), &[]).await;
            assert_eq!((t.reach(), t.may_be_stored()), (reach, true));
        }
        // one that was caught is asked for nothing more
        let s = Stage::new();
        s.says(FAIL, FAIL);
        try_out(&s, &proxy("10.1.0.1"), &[]).await;
        assert_eq!(s.knocked.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn each_answer_has_its_sentence() {
        let t = |answers, login, check| Tried {
            answers,
            login,
            check,
            at: None,
            sites: [None; 2],
            trackers: vec![],
        };
        let mut all = std::collections::HashSet::new();
        for t in [
            t("no-name", "unknown", "unknown"),
            t("not-allowed", "unknown", "unknown"),
            t("not-socks5", "unknown", "unknown"),
            t("no", "unknown", "unknown"),
            t("yes", "refused", "unknown"),
            t("yes", "needed", "unknown"),
            t("yes", "maybe", "unknown"),
            t("yes", "ok", "failed"),
            t("yes", "ok", "one-failed"),
            t("yes", "ok", "pass"),
            t("yes", "ok", "unknown"),
            Tried {
                sites: [Some(PASS); 2],
                trackers: vec![("a.example:1".into(), Knock::Reply(2))],
                ..t("yes", "ok", "pass")
            },
            Tried {
                sites: [Some(Outcome::Unknown(Dull::Closed)); 2],
                trackers: vec![("a.example:1".into(), Knock::Closed)],
                ..t("yes", "ok", "unknown")
            },
        ] {
            assert!(all.insert(t.says()), "{t:?}");
        }
    }
}
