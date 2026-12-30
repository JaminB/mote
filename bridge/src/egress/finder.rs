// Is there a SOCKS5 proxy at this address, and what is it worth? A plugin has addresses from public lists and may open
// no connection (#278), so the bridge tries them and answers with a word and a time, never with a byte that came back.
// That is no wall between the plugin and a stranger who is at such an address: which address and port are tried tells
// him something, and the word and the milliseconds tell the plugin something. It cannot be closed here, only kept small.
//
// The addresses belong to strangers, and many of them are no proxy at all. So what is no proxy is left alone for a day,
// and nobody can walk the ports of a computer with this. Only what a test really found counts against an address: a
// test that ended because the gate closed, the network was gone or the computer slept leaves no mark.

use super::clock::{self, Moment};
use super::gate::Gate;
use super::socks::{self, SocksErr};
use super::stream::{Dest, Never, NoStream, Stream};
use super::tamper::{self, Dull, Fetched, Outcome, Target, TARGETS};
use super::way::Purpose;
use crate::nearby::Iface;
use crate::netguard::{local_or_on_link, port_ok, v4_public};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::io::ErrorKind;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::Semaphore;
use tokio::time::timeout;

pub const BODY_LIMIT: usize = 4096;
/// How many are tried at once.
const AT_ONCE: usize = 8;
/// From the first packet to the end of the greeting. Of the proxies on the public lists none took longer than 3.8 s.
const GREET: Duration = Duration::from_secs(5);
/// No test takes this long. One that did ran through a sleep of the computer.
const SLEPT: u64 = 120_000;

const MINUTE: u64 = 60_000;
const DAY: u64 = 24 * 60 * MINUTE;
/// Between two tests of the same kind at one address.
const PAUSE: u64 = 5 * MINUTE;
/// Nobody at all answered in this call: more likely this computer's own network than all of them.
const PERHAPS_US: u64 = 10 * MINUTE;
/// For one that was caught tampering.
const CAUGHT: u64 = 30 * DAY;
/// Different addresses in 24 hours.
const A_DAY: usize = 2000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Step {
    /// Does it speak SOCKS5, without a login?
    Greet,
    /// Are the certificates of the bridge's sites still their own through it?
    Check,
    /// How fast is it?
    Rate,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Well {
    /// Until it had greeted, a certificate was proved, or the file began to come.
    ms: u64,
    /// How many sites were reached and showed their own certificate. Which is not said.
    sites: Option<u8>,
    /// At least so many kbit/s, in steps.
    kbit: Option<u64>,
}

/// What came of one address.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Is {
    Ok(Well),
    NoAnswer,
    NotSocks5,
    NeedsLogin,
    NoRoute,
    Swapped,
    Changed,
    Short,
    Unknown,
    /// Not a public address, a port that is not for this, or this computer's own network.
    NotAllowed,
    /// Tried already. Milliseconds until it may be tried again.
    Rests(u64),
    /// Twice in one call.
    Busy,
    /// `Check` and `Rate` go only where a proxy answered in the last 24 hours. Nothing was sent.
    GreetFirst,
    /// The gate lets no test out, or it changed meanwhile.
    Held,
    /// Nothing to do with the address: no network, no clock, or nobody can say whether it is this computer.
    NotNow,
}

impl Step {
    /// Addresses in one call, so that none lasts longer than a minute. The speed of one is measured while no other is.
    fn most(self) -> usize {
        match self {
            Step::Greet => 32,
            Step::Check => AT_ONCE,
            Step::Rate => 1,
        }
    }
}

impl Is {
    pub fn to_json(self) -> Value {
        let word = match self {
            Is::Ok(_) => "ok",
            Is::NoAnswer => "no-answer",
            Is::NotSocks5 => "not-socks5",
            Is::NeedsLogin => "needs-login",
            Is::NoRoute => "no-route",
            Is::Swapped => "swapped",
            Is::Changed => "changed",
            Is::Short => "short",
            Is::Unknown => "unknown",
            Is::NotAllowed => "not-allowed",
            Is::Rests(_) => "rests",
            Is::Busy => "busy",
            Is::GreetFirst => "greet-first",
            Is::Held => "held",
            Is::NotNow => "not-now",
        };
        match self {
            // no finer: nobody needs it
            Is::Ok(w) => {
                let mut v = json!({ "is": word, "ms": w.ms.div_ceil(50) * 50 });
                if let Some(n) = w.sites {
                    v["sites"] = n.into();
                }
                if let Some(n) = w.kbit {
                    v["kbit"] = n.into();
                }
                v
            }
            Is::Rests(ms) => json!({ "is": word, "again": ms.div_ceil(1000) }),
            _ => json!({ "is": word }),
        }
    }
}

// ---- what is asked ----

#[derive(Debug, PartialEq, Eq)]
pub struct Wanted {
    pub step: Step,
    /// `None`: no IPv4 address in numbers.
    list: Vec<(Option<Ipv4Addr>, u16)>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Body {
    step: Step,
    list: Vec<One>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct One {
    host: String,
    port: u16,
}

pub fn parse(body: &[u8]) -> Option<Wanted> {
    // serde would take a list for the fields in their order
    if body.len() > BODY_LIMIT || body.trim_ascii_start().first() != Some(&b'{') {
        return None;
    }
    let b: Body = serde_json::from_slice(body).ok()?;
    let list = b.list.iter().map(|o| (o.host.parse().ok(), o.port));
    (1..=b.step.most()).contains(&b.list.len()).then(|| Wanted {
        step: b.step,
        list: list.collect(),
    })
}

/// May a plugin have this address tried? `own`: this computer's adapters, `toward`: the address it would send from.
/// When either cannot be had nobody knows whether it is this computer, and then it is not tried.
fn allowed(
    ip: Ipv4Addr,
    port: u16,
    own: Option<&[Iface]>,
    toward: Option<IpAddr>,
) -> Result<(), Is> {
    // the low ports are those of a computer's own services
    if !v4_public(ip) || port < 1024 || !port_ok(port) {
        return Err(Is::NotAllowed);
    }
    let (Some(own), Some(toward)) = (own.filter(|o| !o.is_empty()), toward) else {
        return Err(Is::NotNow);
    };
    let near = |i: &Iface| {
        let mask = u32::from(i.mask);
        i.ip == ip || (mask != 0 && u32::from(i.ip) & mask == u32::from(ip) & mask)
    };
    match own.iter().any(near) || local_or_on_link(ip.into(), Some(toward)) {
        true => Err(Is::NotAllowed),
        false => Ok(()),
    }
}

// ---- what is remembered ----

struct Seen {
    port: u16,
    /// When this port was first tried.
    at: Moment,
    /// The last whole test of each kind.
    steps: [Option<Moment>; 3],
    /// When it last answered as a proxy.
    good: Option<Moment>,
    /// Left alone: since when, and how long.
    rest: Option<(Moment, u64)>,
}

/// The one book of a run. Whoever takes it out runs the only call there is.
#[derive(Clone)]
pub struct Shelf(Arc<Mutex<Option<Book>>>);

impl Default for Shelf {
    fn default() -> Shelf {
        Shelf(Arc::new(Mutex::new(Some(Book::default()))))
    }
}

impl Shelf {
    /// `None` while another call has it.
    pub fn take(&self) -> Option<Taken> {
        let book = self.0.lock().unwrap().take()?;
        Some(Taken(self.clone(), book))
    }
}

/// Goes back by itself, whatever the call came to.
pub struct Taken(Shelf, pub Book);

impl Drop for Taken {
    fn drop(&mut self) {
        *self.0 .0.lock().unwrap() = Some(std::mem::take(&mut self.1));
    }
}

/// Which addresses were tried, in memory only and in no log.
#[derive(Default)]
pub struct Book(HashMap<Ipv4Addr, Seen>);

/// How much is left of so long a time. A clock that went back says nothing has passed.
fn left(since: Moment, long: u64, now: Moment) -> u64 {
    long.saturating_sub(since.until(now).unwrap_or(0))
}

impl Seen {
    fn left(&self, step: Option<Step>, now: Moment) -> u64 {
        let rest = self.rest.map_or(0, |(since, long)| left(since, long, now));
        let last = step.and_then(|s| self.steps[s as usize]);
        rest.max(last.map_or(0, |t| left(t, PAUSE, now)))
    }
}

impl Book {
    /// How long it must still be left alone, 0: not at all. `more`: so many others are tried in the same call.
    fn rests(&self, ip: Ipv4Addr, port: u16, step: Step, now: Moment, more: usize) -> u64 {
        let today = |s: &Seen| left(s.at, DAY, now);
        match self.0.get(&ip) {
            Some(s) if today(s) > 0 => match s.port == port {
                true => s.left(Some(step), now),
                // one port of a computer in a day
                false => s.left(None, now).max(today(s)),
            },
            old => {
                let rest = old.map_or(0, |s| s.left(None, now));
                let days = || self.0.values().map(today).filter(|l| *l > 0);
                match days().count() + more >= A_DAY {
                    true => rest.max(days().min().unwrap_or(DAY)),
                    false => rest,
                }
            }
        }
    }

    /// Was there a proxy at this port in the last 24 hours?
    fn greeted(&self, ip: Ipv4Addr, port: u16, now: Moment) -> bool {
        let good = |s: &Seen| s.port == port && s.good.is_some_and(|t| left(t, DAY, now) > 0);
        self.0.get(&ip).is_some_and(good)
    }

    /// Something was sent there.
    fn tried(&mut self, ip: Ipv4Addr, port: u16, now: Moment) -> &mut Seen {
        let new = || Seen {
            port,
            at: now,
            steps: [None; 3],
            good: None,
            rest: None,
        };
        let s = self.0.entry(ip).or_insert_with(new);
        if left(s.at, DAY, now) == 0 {
            let good = s.good;
            *s = Seen { good, ..new() };
        }
        s
    }

    /// `anybody`: somebody answered in this call, so the network was there.
    fn found(
        &mut self,
        (ip, port): (Ipv4Addr, u16),
        step: Step,
        is: Is,
        anybody: bool,
        now: Moment,
    ) {
        let s = self.tried(ip, port, now);
        let was_good = s.good.is_some_and(|t| left(t, DAY, now) > 0);
        let rest = match is {
            // these say nothing about the address
            Is::Held | Is::NotNow | Is::Busy | Is::GreetFirst | Is::NotAllowed | Is::Rests(_) => {
                return
            }
            Is::Ok(_) => {
                s.good = Some(now);
                None
            }
            Is::Swapped | Is::Changed => Some(CAUGHT),
            // one that was a proxy today is asked again soon: some come back
            Is::NoAnswer | Is::NotSocks5 | Is::NeedsLogin if was_good => None,
            Is::NoAnswer if !anybody => Some(PERHAPS_US),
            Is::NoAnswer | Is::NotSocks5 | Is::NeedsLogin => Some(DAY),
            Is::NoRoute | Is::Short | Is::Unknown => None,
        };
        s.steps[step as usize] = Some(now);
        s.rest = rest.map(|long| (now, long));
    }

    fn forget(&mut self, now: Moment) {
        self.0
            .retain(|_, s| left(s.at, DAY, now) > 0 || s.left(None, now) > 0);
    }
}

// ---- the tests ----

/// What the tests need of this computer, so that a test of theirs can be one.
pub trait World: Send + Sync + 'static {
    fn now(&self) -> Option<Moment>;
    fn adapters(&self) -> Option<Vec<Iface>>;
    fn toward(&self, a: SocketAddr) -> Option<IpAddr>;
    fn dest(&self, a: SocketAddr) -> Dest;
}

pub struct Here;

impl World for Here {
    fn now(&self) -> Option<Moment> {
        clock::now()
    }
    fn adapters(&self) -> Option<Vec<Iface>> {
        crate::nearby::own_addresses()
    }
    fn toward(&self, a: SocketAddr) -> Option<IpAddr> {
        crate::tickets::local_ip_toward(a)
    }
    fn dest(&self, a: SocketAddr) -> Dest {
        Dest::Heard(a)
    }
}

/// `Check` and `Rate` ask a site through the proxy.
pub trait Sites: Send + Sync + 'static {
    /// `dial` opens a new connection to the proxy.
    fn ask<D, F>(&self, step: Step, dial: D) -> impl Future<Output = Is> + Send
    where
        D: Fn() -> F + Send + Sync,
        F: Future<Output = Result<Stream, NoStream>> + Send;
}

/// The bridge's own two, by their names, which only the proxy looks up. The owner has said yes to these (#278); another
/// one is another question to them.
pub struct Ours;

impl Sites for Ours {
    async fn ask<D, F>(&self, step: Step, dial: D) -> Is
    where
        D: Fn() -> F + Send + Sync,
        F: Future<Output = Result<Stream, NoStream>> + Send,
    {
        // why it was no proxy this time: no connection, or not the greeting of one. What comes after is about the way on
        let missed = Mutex::new(None);
        let (missed, dial) = (&missed, &dial);
        let through = |t: &'static Target| async move {
            let miss = |is| *missed.lock().unwrap() = Some(is);
            let s = dial().await.map_err(|e| {
                miss(no_stream(&e));
                SocksErr::Silent
            })?;
            let s = socks::greeted(s, None).await.inspect_err(|e| {
                miss(no_greeting(*e));
            })?;
            socks::onward(s, t.to()).await
        };
        let mut seen = vec![];
        if step == Step::Rate {
            let got = tamper::fetch(through(&TARGETS[0]), &tamper::SPEED).await;
            return missed.lock().unwrap().unwrap_or_else(|| speed(got));
        }
        // now this one first, now the other
        let turn = usize::from(rand::random::<bool>());
        for i in 0..TARGETS.len() {
            let t = &TARGETS[(turn + i) % TARGETS.len()];
            let from = clock::now();
            let o = tamper::check(through(t), t).await;
            seen.push((o, clock::gone(from)));
            // the second is a second connection as well, which some do not give: that is no miss
            let none = *missed.lock().unwrap();
            match none {
                Some(is) if i == 0 => return is,
                Some(_) => break,
                None => {}
            }
            if matches!(o, Outcome::Failed(_)) {
                break;
            }
        }
        proved(&seen)
    }
}

fn ms(d: Duration) -> u64 {
    d.as_millis() as u64
}

/// One site that says "swapped" is enough here: it costs a free proxy its place and nobody anything.
fn proved(seen: &[(Outcome, Duration)]) -> Is {
    let any = |f: fn(&Outcome) -> bool| seen.iter().any(|(o, _)| f(o));
    if any(|o| matches!(o, Outcome::Failed(_))) {
        return Is::Swapped;
    }
    let good: Vec<u64> = (seen.iter().filter(|(o, _)| *o == Outcome::Pass))
        .map(|(_, d)| ms(*d))
        .collect();
    match good.iter().max() {
        Some(ms) => Is::Ok(Well {
            ms: *ms,
            sites: Some(good.len() as u8),
            kbit: None,
        }),
        None if any(|o| matches!(o, Outcome::Unknown(Dull::Dates | Dull::Certificate))) => {
            Is::Unknown
        }
        None => Is::NoRoute,
    }
}

fn speed(got: Fetched) -> Is {
    match got {
        Fetched::Whole(began, took) => {
            // bits in a millisecond are kbit in a second
            let kbit = (tamper::SPEED.len() * 8) as u64 / ms(took).max(1);
            const STEPS: [u64; 7] = [4000, 2500, 1500, 1000, 500, 250, 0];
            Is::Ok(Well {
                ms: ms(began),
                sites: None,
                kbit: STEPS.into_iter().find(|s| *s <= kbit),
            })
        }
        Fetched::Short => Is::Short,
        Fetched::Changed => Is::Changed,
        Fetched::Site => Is::Unknown,
        Fetched::Not(o) => proved(&[(o, Duration::ZERO)]),
    }
}

/// Only straight out. Through a proxy that is set, a swapped certificate could be the doing of either, and the one in
/// use would be used to try hundreds of others; around it nothing goes. Through a held VPN `Gate::connect` takes only
/// networks.
fn may(gate: &Gate) -> bool {
    gate.streams(Purpose::Plugin) == (true, "direct")
}

/// A miss is what the other side did. Every other error is this computer's.
fn no_stream(e: &NoStream) -> Is {
    use ErrorKind::*;
    match e {
        NoStream::Gate(_) => Is::Held,
        NoStream::Refused | NoStream::Home => Is::NotAllowed,
        NoStream::Timeout => Is::NoAnswer,
        NoStream::Io(TimedOut | ConnectionRefused | ConnectionReset | HostUnreachable) => {
            Is::NoAnswer
        }
        NoStream::Io(_) => Is::NotNow,
    }
}

fn no_greeting(e: SocksErr) -> Is {
    match e {
        SocksErr::Silent | SocksErr::Cut => Is::NoAnswer,
        SocksErr::NeedsLogin | SocksErr::Refused => Is::NeedsLogin,
        _ => Is::NotSocks5,
    }
}

struct Got {
    is: Is,
    /// Something was sent.
    sent: bool,
    /// Somebody answered, if only to refuse.
    somebody: bool,
}

/// `n`: the number of the way under which the call began. What was found under two ways is nothing.
async fn one<W: World, S: Sites>(
    w: &W,
    sites: &S,
    gate: &Gate,
    n: u64,
    step: Step,
    a: SocketAddr,
) -> Got {
    let nothing = |is| Got {
        is,
        sent: false,
        somebody: false,
    };
    if gate.now().n != n || !may(gate) {
        return nothing(Is::Held);
    }
    let Some(before) = w.now() else {
        return nothing(Is::NotNow);
    };
    let never = Never::default();
    let to = w.dest(a);
    let met = std::sync::atomic::AtomicBool::new(false);
    let dial = || async {
        let r = gate.connect(&to, Purpose::Plugin, &never).await;
        if matches!(&r, Ok(_) | Err(NoStream::Io(ErrorKind::ConnectionRefused))) {
            met.store(true, std::sync::atomic::Ordering::Relaxed);
        }
        r
    };
    let from = clock::now();
    let is = match step {
        Step::Greet => {
            let all = async {
                let s = dial().await.map_err(|e| no_stream(&e))?;
                socks::greet(s, None).await.map_err(no_greeting)
            };
            match timeout(GREET, all).await {
                Ok(Ok(())) => Is::Ok(Well {
                    ms: ms(clock::gone(from)),
                    ..Well::default()
                }),
                Ok(Err(is)) => is,
                Err(_) => Is::NoAnswer,
            }
        }
        Step::Check | Step::Rate => sites.ask(step, dial).await,
    };
    let whole = w
        .now()
        .and_then(|t| before.until(t))
        .is_some_and(|ms| ms < SLEPT);
    Got {
        // a connection that the gate cut looks like one that the other side ended
        is: match (gate.now().n == n, whole) {
            (false, _) => Is::Held,
            (_, false) => Is::NotNow,
            _ => is,
        },
        sent: is != Is::NotAllowed,
        somebody: met.into_inner(),
    }
}

/// The answers in the order of the list.
pub async fn run<W: World, S: Sites>(
    w: Arc<W>,
    sites: Arc<S>,
    gate: &Gate,
    book: &mut Book,
    ask: Wanted,
) -> Vec<Is> {
    let step = ask.step;
    let mut out = vec![Is::Held; ask.list.len()];
    let n = gate.now().n;
    if !may(gate) {
        return out;
    }
    let Some(now) = w.now() else {
        return vec![Is::NotNow; ask.list.len()];
    };
    book.forget(now);
    let own = w.adapters();
    let mut go: Vec<(usize, Ipv4Addr, u16)> = vec![];
    let mut seen = HashSet::new();
    for (i, (ip, port)) in ask.list.into_iter().enumerate() {
        let Some(ip) = ip else {
            out[i] = Is::NotAllowed;
            continue;
        };
        let toward = w.toward((ip, port).into());
        if let Err(no) = allowed(ip, port, own.as_deref(), toward) {
            out[i] = no;
        } else if !seen.insert(ip) {
            out[i] = Is::Busy;
        } else {
            match book.rests(ip, port, step, now, go.len()) {
                0 if step != Step::Greet && !book.greeted(ip, port, now) => {
                    out[i] = Is::GreetFirst;
                }
                0 => go.push((i, ip, port)),
                ms => out[i] = Is::Rests(ms),
            }
        }
    }
    let places = Arc::new(Semaphore::new(AT_ONCE));
    let mut all = tokio::task::JoinSet::new();
    for &(i, ip, port) in &go {
        let (w, sites, gate, places) = (w.clone(), sites.clone(), gate.clone(), places.clone());
        all.spawn(async move {
            let _place = places.acquire_owned().await;
            let r = one(&*w, &*sites, &gate, n, step, (ip, port).into()).await;
            (i, r)
        });
    }
    let mut got: HashMap<usize, Got> = HashMap::new();
    while let Some(r) = all.join_next().await {
        got.extend(r.ok());
    }
    let anybody = got.values().any(|r| r.somebody);
    let now = w.now().unwrap_or(now);
    for (i, ip, port) in go {
        // without a result the task itself broke
        let Some(r) = got.get(&i) else {
            out[i] = Is::NotNow;
            continue;
        };
        out[i] = r.is;
        if r.sent {
            book.found((ip, port), step, r.is, anybody, now);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::super::record::{by_ok, host_ok, Hold, Loaded, Proxy, Record};
    use super::super::testkit::{At, Does, FakeProxy, Heard, Manners};
    use super::*;
    use crate::settings::Settings;
    use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering::SeqCst};

    const MS: u64 = 1000;
    const OK: Is = Is::Ok(Well {
        ms: 1,
        sites: None,
        kbit: None,
    });

    /// For the tests that only greet.
    struct NoSites;
    impl Sites for NoSites {
        async fn ask<D, F>(&self, _: Step, _: D) -> Is
        where
            D: Fn() -> F + Send + Sync,
            F: Future<Output = Result<Stream, NoStream>> + Send,
        {
            panic!("no site is asked for a greeting")
        }
    }

    fn ip(n: u8) -> Ipv4Addr {
        Ipv4Addr::new(8, 8, 8, n)
    }
    fn iface(ip: [u8; 4], mask: [u8; 4]) -> Iface {
        Iface {
            name: "x".into(),
            ip: ip.into(),
            mask: mask.into(),
            internal: false,
            mac: None,
        }
    }
    fn home() -> Vec<Iface> {
        vec![iface([192, 168, 0, 7], [255, 255, 255, 0])]
    }

    /// Public addresses that are all on this computer. An unknown one leads to a port where nobody is.
    struct Fake {
        at: HashMap<Ipv4Addr, SocketAddr>,
        /// What the clock says, and by how much it goes on each time it is read.
        clock: (AtomicU64, u64),
        adapters: Option<Vec<Iface>>,
        dialled: Mutex<Vec<SocketAddr>>,
    }

    impl World for Fake {
        fn now(&self) -> Option<Moment> {
            Some(Moment::at(self.clock.0.fetch_add(self.clock.1, SeqCst)))
        }
        fn adapters(&self) -> Option<Vec<Iface>> {
            self.adapters.clone()
        }
        fn toward(&self, _: SocketAddr) -> Option<IpAddr> {
            Some([192, 168, 0, 7].into())
        }
        fn dest(&self, a: SocketAddr) -> Dest {
            self.dialled.lock().unwrap().push(a);
            let IpAddr::V4(ip) = a.ip() else { panic!() };
            let nobody = ([127, 0, 0, 1], 1).into();
            Dest::Here(self.at.get(&ip).copied().unwrap_or(nobody))
        }
    }

    fn world(at: &[(u8, &FakeProxy)]) -> Fake {
        Fake {
            at: at.iter().map(|(n, f)| (ip(*n), f.addr)).collect(),
            clock: (AtomicU64::new(DAY), 0),
            adapters: Some(home()),
            dialled: Mutex::default(),
        }
    }
    fn gate() -> Gate {
        Gate::direct(&Settings::default())
    }
    fn want(step: Step, list: &[(u8, u16)]) -> Wanted {
        Wanted {
            step,
            list: list.iter().map(|(n, p)| (Some(ip(*n)), *p)).collect(),
        }
    }
    async fn greet(w: &Arc<Fake>, g: &Gate, b: &mut Book, list: &[(u8, u16)]) -> Vec<Is> {
        run(w.clone(), Arc::new(NoSites), g, b, want(Step::Greet, list)).await
    }
    /// A book in which these were proxies an hour ago.
    fn greeted(list: &[(u8, u16)]) -> Book {
        let mut b = Book::default();
        for (n, port) in list {
            let then = Moment::at(DAY - 60 * MINUTE);
            b.found((ip(*n), *port), Step::Greet, OK, true, then);
        }
        b
    }
    async fn proxy(instead: Option<Does>) -> FakeProxy {
        let instead = instead.map(|d| (At::Greeting, d)).into_iter().collect();
        FakeProxy::start(Manners {
            instead,
            ..Default::default()
        })
        .await
    }

    #[test]
    fn what_is_asked_is_read_strictly() {
        let one = r#"{"host":"8.8.8.1","port":1080}"#;
        let body = |step: &str, list: &str| format!(r#"{{"step":"{step}","list":[{list}]}}"#);
        let many = |n: usize| vec![one; n].join(",");
        for (step, is) in [
            ("greet", Step::Greet),
            ("check", Step::Check),
            ("rate", Step::Rate),
        ] {
            let got = parse(body(step, one).as_bytes()).unwrap();
            assert_eq!((got.step, got.list), (is, vec![(Some(ip(1)), 1080)]));
            let len = |n| parse(body(step, &many(n)).as_bytes()).is_some();
            assert!(len(is.most()) && !len(is.most() + 1), "{step}");
        }
        for bad in [
            body("greet", ""),
            body("udp", one),
            body("greet", r#"{"host":"8.8.8.1"}"#),
            body("greet", r#"{"host":"8.8.8.1","port":65536}"#),
            body("greet", r#"{"host":"8.8.8.1","port":1080,"user":"x"}"#),
            format!(r#"{{"step":"greet","list":[{one}],"site":"a.example"}}"#),
            format!(r#"["greet",[{one}]]"#),
            String::new(),
        ] {
            assert_eq!(parse(bad.as_bytes()), None, "{bad}");
        }
        let long = body("greet", one) + &" ".repeat(BODY_LIMIT);
        assert_eq!(parse(long.as_bytes()), None);
        // a name, IPv6 and every other way to write an address is none
        for host in [
            "proxy.example",
            "::1",
            "::ffff:8.8.8.1",
            "134744065",
            "0x8.8.8.1",
            "8.8.8",
            "8.8.8.1:1080",
            " 8.8.8.1",
            "08.8.8.1",
            "",
        ] {
            let b = body("greet", &format!(r#"{{"host":"{host}","port":1080}}"#));
            assert_eq!(parse(b.as_bytes()).unwrap().list, [(None, 1080)], "{host}");
        }
    }

    #[test]
    fn only_public_addresses_that_are_not_ours() {
        let toward = Some(IpAddr::from([192, 168, 0, 7]));
        let ask = |a: [u8; 4], p| allowed(a.into(), p, Some(&home()), toward);
        for p in [1024, 1080, 4145, 65535] {
            assert_eq!(ask([8, 8, 8, 1], p), Ok(()), "{p}");
        }
        for p in [0, 22, 25, 80, 443, 1023, 2049, 5060, 6667] {
            assert_eq!(ask([8, 8, 8, 1], p), Err(Is::NotAllowed), "{p}");
        }
        for a in [
            [0, 0, 0, 0],
            [10, 0, 0, 1],
            [100, 64, 0, 1],
            [127, 0, 0, 1],
            [169, 254, 1, 1],
            [172, 16, 0, 1],
            [192, 0, 2, 1],
            [192, 168, 0, 1],
            [198, 18, 0, 1],
            [198, 51, 100, 1],
            [203, 0, 113, 1],
            [224, 0, 0, 1],
            [240, 0, 0, 1],
            [255, 255, 255, 255],
        ] {
            assert_eq!(ask(a, 1080), Err(Is::NotAllowed), "{a:?}");
        }
        // a public address of this computer's own, and those beside it
        let own = [
            iface([8, 8, 8, 9], [255, 255, 255, 0]),
            iface([9, 9, 9, 9], [0; 4]),
        ];
        let at = |a: [u8; 4], own, toward| allowed(a.into(), 1080, own, toward);
        for a in [[8, 8, 8, 9], [8, 8, 8, 200], [9, 9, 9, 9]] {
            assert_eq!(at(a, Some(&own), toward), Err(Is::NotAllowed), "{a:?}");
        }
        assert_eq!(at([8, 8, 4, 4], Some(&own), toward), Ok(()));
        let me = Some(IpAddr::from([8, 8, 8, 1]));
        let same = allowed(ip(1), 1080, Some(&home()), me);
        assert_eq!(same, Err(Is::NotAllowed));
        // nobody can say whether it is this computer
        for (own, toward) in [
            (None, toward),
            (Some(&[][..]), toward),
            (Some(&own[..]), None),
        ] {
            assert_eq!(at([8, 8, 4, 4], own, toward), Err(Is::NotNow));
        }
    }

    #[test]
    fn rests_by_what_was_found() {
        let a = (ip(1), 1080);
        let t = |ms| Moment::at(DAY + ms);
        // what was found, whether anybody answered -> how long until the next greeting
        for (is, anybody, long) in [
            (OK, true, PAUSE),
            (Is::NoAnswer, true, DAY),
            (Is::NoAnswer, false, PERHAPS_US),
            (Is::NotSocks5, true, DAY),
            (Is::NeedsLogin, true, DAY),
            (Is::NoRoute, true, PAUSE),
            (Is::Short, true, PAUSE),
            (Is::Unknown, true, PAUSE),
            (Is::Swapped, true, CAUGHT),
            (Is::Changed, true, CAUGHT),
            (Is::Held, true, 0),
            (Is::NotNow, true, 0),
            (Is::GreetFirst, true, 0),
        ] {
            let mut b = Book::default();
            b.found(a, Step::Greet, is, anybody, t(0));
            let rests = |ms| b.rests(a.0, a.1, Step::Greet, t(ms), 0);
            assert_eq!(rests(0), long, "{is:?}");
            assert_eq!(rests(long), 0, "{is:?}");
            // it is a mark for as long as it counts, and then none
            b.forget(t(DAY.max(long) - 1));
            assert_eq!(b.0.len(), 1, "{is:?}");
            b.forget(t(DAY.max(long)));
            assert_eq!(b.0.len(), 0, "{is:?}");
        }
    }

    #[test]
    fn one_that_was_a_proxy_today_is_asked_again_soon() {
        let a = (ip(1), 1080);
        let t = |ms| Moment::at(DAY + ms);
        let mut b = Book::default();
        b.found(a, Step::Greet, OK, true, t(0));
        // another kind of test may follow at once
        assert_eq!(b.rests(a.0, a.1, Step::Check, t(0), 0), 0);
        b.found(a, Step::Greet, Is::NoAnswer, true, t(PAUSE));
        assert_eq!(b.rests(a.0, a.1, Step::Greet, t(PAUSE), 0), PAUSE);
        // not for ever: a day after its last good answer it is one like the others
        b.found(a, Step::Greet, Is::NoAnswer, true, t(DAY));
        assert_eq!(b.rests(a.0, a.1, Step::Check, t(DAY), 0), DAY);
        // and one that goes on answering keeps its good name over the day's end
        let mut b = Book::default();
        for h in [0, 23] {
            b.found(a, Step::Greet, OK, true, t(h * 60 * MINUTE));
        }
        b.found(a, Step::Greet, Is::NoAnswer, true, t(DAY + 1));
        assert_eq!(b.rests(a.0, a.1, Step::Check, t(DAY + 1), 0), 0);
    }

    #[test]
    fn one_port_of_a_computer_in_a_day_and_so_many_computers() {
        let t = |ms| Moment::at(DAY + ms);
        let mut b = Book::default();
        // also when the test was cut short: something was sent there
        b.found((ip(1), 1080), Step::Greet, Is::Held, true, t(0));
        let ask = |b: &Book, n, port, ms, more| b.rests(ip(n), port, Step::Greet, t(ms), more);
        assert_eq!(ask(&b, 1, 1080, 0, 0), 0);
        assert_eq!(ask(&b, 1, 1081, 0, 0), DAY);
        assert_eq!(ask(&b, 1, 1081, DAY, 0), 0);
        // a clock that went back frees nothing
        assert_eq!(b.rests(ip(1), 1081, Step::Greet, Moment::at(0), 0), DAY);

        for n in 1..A_DAY as u32 {
            let a = Ipv4Addr::from(0x0909_0000 + n);
            b.found((a, 1080), Step::Greet, OK, true, t(MS));
        }
        assert_eq!(b.0.len(), A_DAY);
        assert_eq!(ask(&b, 2, 1080, MS, 0), DAY - MS);
        assert_eq!(ask(&b, 1, 1080, MS, 0), 0, "one of them already");
        assert_eq!(ask(&b, 2, 1080, DAY, 0), 0);
        assert_eq!(ask(&b, 2, 1080, DAY, 1), MS, "with those of this call");
    }

    #[test]
    fn only_the_other_sides_doing_is_a_miss() {
        use super::super::way::Why;
        use super::super::GateErr;
        for (e, is) in [
            (NoStream::Gate(GateErr::Changed), Is::Held),
            (NoStream::Gate(GateErr::Closed(Why::Stopped)), Is::Held),
            (NoStream::Gate(GateErr::NoWay), Is::Held),
            (NoStream::Timeout, Is::NoAnswer),
            (NoStream::Io(ErrorKind::ConnectionRefused), Is::NoAnswer),
            (NoStream::Io(ErrorKind::NetworkUnreachable), Is::NotNow),
            (NoStream::Io(ErrorKind::NetworkDown), Is::NotNow),
            (NoStream::Io(ErrorKind::PermissionDenied), Is::NotNow),
            (NoStream::Io(ErrorKind::Other), Is::NotNow),
        ] {
            assert_eq!(no_stream(&e), is, "{e:?}");
        }
    }

    #[test]
    fn the_answers_say_no_more_than_a_word_and_a_time() {
        for (is, json) in [
            (
                Is::Ok(Well {
                    ms: 801,
                    ..Well::default()
                }),
                json!({"is": "ok", "ms": 850}),
            ),
            (
                Is::Ok(Well {
                    ms: 0,
                    sites: Some(2),
                    kbit: None,
                }),
                json!({"is": "ok", "ms": 0, "sites": 2}),
            ),
            (
                Is::Ok(Well {
                    ms: 50,
                    sites: None,
                    kbit: Some(0),
                }),
                json!({"is": "ok", "ms": 50, "kbit": 0}),
            ),
            (Is::Rests(60_001), json!({"is": "rests", "again": 61})),
            (Is::NotSocks5, json!({"is": "not-socks5"})),
            (Is::GreetFirst, json!({"is": "greet-first"})),
        ] {
            assert_eq!(is.to_json(), json);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn greets_and_says_what_it_met() {
        let good = proxy(None).await;
        let web = proxy(Some(Does::Says(b"HTTP/1.1 400 Bad Request".to_vec()))).await;
        let silent = proxy(Some(Does::Nothing)).await;
        let slow = proxy(Some(Does::Drips(vec![5, 0], Duration::from_secs(9)))).await;
        let closes = proxy(Some(Does::Closes)).await;
        let login = FakeProxy::start(Manners {
            login: Some(("x", "y")),
            ..Default::default()
        })
        .await;
        let all = [&good, &web, &silent, &slow, &closes, &login];
        let at: Vec<(u8, &FakeProxy)> = (1..).zip(all).collect();
        let (w, g, mut b) = (Arc::new(world(&at)), gate(), Book::default());
        let list: Vec<(u8, u16)> = (1..=7).map(|n| (n, 1080)).collect();
        let got = greet(&w, &g, &mut b, &list).await;
        assert!(matches!(got[0], Is::Ok(_)));
        assert_eq!(
            got[1..],
            [
                Is::NotSocks5,
                Is::NoAnswer,
                Is::NoAnswer,
                Is::NoAnswer,
                Is::NeedsLogin,
                Is::NoAnswer
            ]
        );
        // only the greeting without a login, and it was asked for nothing else
        for f in [&good, &login] {
            assert_eq!(f.heard(), [Heard::Greeting(vec![0])]);
        }
        // nobody is asked again
        let again = greet(&w, &g, &mut b, &list).await;
        assert_eq!(again[0], Is::Rests(PAUSE));
        assert!(again[1..].iter().all(|i| *i == Is::Rests(DAY)), "{again:?}");
        assert_eq!(w.dialled.lock().unwrap().len(), 7);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn what_is_not_to_be_tried_is_not_dialled() {
        let f = proxy(None).await;
        let mut w = world(&[(1, &f)]);
        let mut b = Book::default();
        let list = [(1, 1080), (1, 1080), (1, 1081), (2, 80)];
        w.adapters = None;
        let w0 = Arc::new(w);
        let got = greet(&w0, &gate(), &mut b, &list).await;
        assert_eq!(got, [Is::NotNow, Is::NotNow, Is::NotNow, Is::NotAllowed]);
        assert!(f.heard().is_empty() && b.0.is_empty());

        let w = Arc::new(world(&[(1, &f)]));
        let got = greet(&w, &gate(), &mut b, &list).await;
        assert!(matches!(got[0], Is::Ok(_)));
        assert_eq!(got[1..], [Is::Busy, Is::Busy, Is::NotAllowed]);
        assert_eq!(w.dialled.lock().unwrap().len(), 1);
    }

    #[test]
    fn one_call_has_the_book_and_gives_it_back() {
        let s = Shelf::default();
        let mut t = s.take().unwrap();
        assert!(s.take().is_none());
        t.1.found((ip(1), 1080), Step::Greet, OK, true, Moment::at(0));
        drop(t);
        assert_eq!(s.take().unwrap().1 .0.len(), 1);
        assert!(s.take().is_some());
    }

    /// All of them silent is more likely this computer's own trouble, and must not put a whole list to rest for a day.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_dead_network_is_no_word_about_the_addresses() {
        let f = proxy(Some(Does::Closes)).await;
        let w = Arc::new(world(&[(1, &f)]));
        let mut b = Book::default();
        let a = (ip(1), 1080);
        b.found(a, Step::Greet, Is::NoAnswer, false, Moment::at(DAY));
        assert_eq!(
            b.rests(a.0, a.1, Step::Greet, Moment::at(DAY), 0),
            10 * MINUTE
        );
        // one that takes the connection shows that the network is there
        let mut b = Book::default();
        assert_eq!(
            greet(&w, &gate(), &mut b, &[(1, 1080)]).await,
            [Is::NoAnswer]
        );
        assert_eq!(b.rests(a.0, a.1, Step::Greet, Moment::at(DAY), 0), DAY);
    }

    fn proxied() -> Loaded {
        Loaded::Set(Record {
            ask: false,
            stop: false,
            hold: Hold::Proxy(Proxy {
                host: host_ok("9.9.9.9").unwrap(),
                port: 1080,
                login: None,
                by: by_ok("owner").unwrap(),
                tampered: None,
                suspect: None,
            }),
        })
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn no_test_goes_out_unless_the_way_is_plain() {
        let f = proxy(None).await;
        let w = Arc::new(world(&[(1, &f)]));
        let s = Settings::default();
        let stopped = gate();
        stopped.stop(true);
        let nowhere = || super::super::gate::Place {
            dir: None,
            mine: false,
        };
        let vpn = Gate::vpn_set(nowhere());
        vpn.vpn_there(true);
        assert!(!vpn.closed());
        // a plugin's other requests may go out meanwhile, a test not
        let unchosen = Loaded::Set(Record {
            ask: true,
            stop: false,
            hold: Hold::Off,
        });
        for (name, g) in [
            ("stopped", stopped),
            ("a VPN that is not there", Gate::vpn_set(nowhere())),
            ("a VPN that is there", vpn),
            ("nothing is chosen yet", Gate::with(unchosen, &s)),
            ("a proxy that is not proved", Gate::with(proxied(), &s)),
            ("a proxy that works", Gate::behind(f.addr, None, &s)),
        ] {
            let open = matches!(g.now().way, super::super::way::Way::Proxied(..));
            assert_eq!(open, name == "a proxy that works");
            let mut b = Book::default();
            let got = greet(&w, &g, &mut b, &[(1, 1080), (2, 1080)]).await;
            assert_eq!(got, [Is::Held, Is::Held], "{name}");
            assert!(b.0.is_empty(), "{name}");
            for step in [Step::Check, Step::Rate] {
                let (w, mut b) = (w.clone(), greeted(&[(1, 1080)]));
                let got = run(w, Arc::new(Ours), &g, &mut b, want(step, &[(1, 1080)])).await;
                assert_eq!(got, [Is::Held], "{name}, {step:?}");
            }
        }
        assert!(f.heard().is_empty() && w.dialled.lock().unwrap().is_empty());
    }

    /// Some proxies answered, one is being asked, others wait for their turn: none of the last two may count as a miss.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_gate_that_closes_meanwhile_leaves_no_mark() {
        let silent = proxy(Some(Does::Nothing)).await;
        let at: Vec<(u8, &FakeProxy)> = (1..=20).map(|n| (n, &silent)).collect();
        let (w, g) = (Arc::new(world(&at)), gate());
        let list: Vec<(u8, u16)> = (1..=20).map(|n| (n, 1080)).collect();
        for opens_again in [false, true] {
            let mut b = Book::default();
            silent.notes.lock().unwrap().clear();
            let stop = async {
                while silent.heard().len() < AT_ONCE {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
                g.stop(true);
                if opens_again {
                    g.stop(false);
                }
            };
            let (got, ()) = tokio::join!(greet(&w, &g, &mut b, &list), stop);
            assert_eq!(got, [Is::Held; 20]);
            // those that waited were left alone, and all may be asked again at once
            assert_eq!(silent.heard().len(), AT_ONCE);
            let now = Moment::at(DAY);
            let free = |n| b.rests(ip(n), 1080, Step::Greet, now, 0) == 0;
            assert!((1..=20).all(free));
            g.stop(false);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_test_over_a_sleep_of_the_computer_says_nothing() {
        let f = proxy(Some(Does::Closes)).await;
        let mut w = world(&[(1, &f)]);
        w.clock.1 = SLEPT;
        let mut b = Book::default();
        let got = greet(&Arc::new(w), &gate(), &mut b, &[(1, 1080)]).await;
        assert_eq!(got, [Is::NotNow]);
        assert!(b.0[&ip(1)].rest.is_none());
    }

    /// In place of the sites: says what it is told, and counts who is there at once.
    struct Says(Is, AtomicUsize, AtomicUsize);

    impl Sites for Says {
        async fn ask<D, F>(&self, _: Step, dial: D) -> Is
        where
            D: Fn() -> F + Send + Sync,
            F: Future<Output = Result<Stream, NoStream>> + Send,
        {
            let s = dial().await;
            self.2.fetch_max(self.1.fetch_add(1, SeqCst) + 1, SeqCst);
            tokio::time::sleep(Duration::from_millis(100)).await;
            self.1.fetch_sub(1, SeqCst);
            s.map_or_else(|e| no_stream(&e), |_| self.0)
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn one_that_was_caught_is_left_alone_for_a_month() {
        let f = proxy(None).await;
        let at: Vec<(u8, &FakeProxy)> = (1..=20).map(|n| (n, &f)).collect();
        let list: Vec<(u8, u16)> = (1..=20).map(|n| (n, 1080)).collect();
        let (w, g, mut b) = (Arc::new(world(&at)), gate(), greeted(&list));
        let says = Arc::new(Says(Is::Swapped, 0.into(), 0.into()));
        let ask = || want(Step::Check, &list);
        let got = run(w.clone(), says.clone(), &g, &mut b, ask()).await;
        assert_eq!(got, [Is::Swapped; 20]);
        assert_eq!(says.2.load(SeqCst), AT_ONCE);
        // caught: not even greeted for a month
        let got = greet(&w, &g, &mut b, &list).await;
        assert_eq!(got, [Is::Rests(CAUGHT); 20]);

        // a swap that was seen while the way changed is none
        let (mut b, fresh) = (greeted(&list), Arc::new(world(&at)));
        let stop = async {
            while says.1.load(SeqCst) == 0 {
                tokio::task::yield_now().await;
            }
            g.stop(true);
        };
        let (got, ()) = tokio::join!(run(fresh, says.clone(), &g, &mut b, ask()), stop);
        assert_eq!(got, [Is::Held; 20]);
        assert!(b.0.values().all(|s| s.rest.is_none()));
    }

    /// #393's review: a plugin that never greets came back every 5 minutes to a computer that is no proxy.
    #[tokio::test(flavor = "multi_thread")]
    async fn what_is_no_proxy_is_left_alone_whatever_step_asks() {
        let login = Manners {
            login: Some(("x", "y")),
            ..Default::default()
        };
        let web = Does::Says(b"HTTP/1.1 400 Bad Request".to_vec());
        for (name, f, is) in [
            ("a web server", proxy(Some(web)).await, Is::NotSocks5),
            ("a login", FakeProxy::start(login).await, Is::NeedsLogin),
            ("closes", proxy(Some(Does::Closes)).await, Is::NoAnswer),
        ] {
            for step in [Step::Check, Step::Rate] {
                let w = Arc::new(world(&[(1, &f)]));
                let dialled = || w.dialled.lock().unwrap().len();
                let ask = async |b: &mut Book, step| {
                    run(
                        w.clone(),
                        Arc::new(Ours),
                        &gate(),
                        b,
                        want(step, &[(1, 1080)]),
                    )
                    .await
                };
                // nobody was ever a proxy there: not one connection, and no mark
                let mut b = Book::default();
                assert_eq!(ask(&mut b, step).await, [Is::GreetFirst], "{name}");
                assert_eq!((dialled(), b.0.len()), (0, 0), "{name}");
                // greeted: one connection, and a day of rest for every step
                assert_eq!(ask(&mut b, Step::Greet).await, [is], "{name}");
                for step in [Step::Greet, Step::Check, Step::Rate] {
                    assert_eq!(ask(&mut b, step).await, [Is::Rests(DAY)], "{name}");
                }
                assert_eq!(dialled(), 1, "{name}");
                // it was a proxy an hour ago and is none now: the step says so itself, with one connection
                let mut b = greeted(&[(1, 1080)]);
                assert_eq!(ask(&mut b, step).await, [is], "{name}, {step:?}");
                assert_eq!(dialled(), 2, "{name}, {step:?}");
                // another port of it, or a day later: not without a greeting
                assert!(!b.greeted(ip(1), 1081, Moment::at(DAY)));
                assert!(b.greeted(ip(1), 1080, Moment::at(2 * DAY - 60 * MINUTE - 1)));
                assert!(!b.greeted(ip(1), 1080, Moment::at(2 * DAY - 60 * MINUTE)));
            }
        }
    }

    #[test]
    fn what_the_sites_said_together() {
        use super::super::tamper::Bad;
        const PASS: Outcome = Outcome::Pass;
        const BAD: Outcome = Outcome::Failed(Bad::Issuer);
        let dull = Outcome::Unknown;
        let ok = |ms, n| {
            Is::Ok(Well {
                ms,
                sites: Some(n),
                kbit: None,
            })
        };
        for (seen, is) in [
            (vec![PASS, PASS], ok(20, 2)),
            (vec![PASS, dull(Dull::Refused)], ok(10, 1)),
            (vec![dull(Dull::Dates), PASS], ok(20, 1)),
            (vec![PASS, BAD], Is::Swapped),
            (vec![BAD], Is::Swapped),
            (vec![dull(Dull::NoAnswer), dull(Dull::Cut)], Is::NoRoute),
            (vec![dull(Dull::Refused), dull(Dull::Dates)], Is::Unknown),
            (vec![dull(Dull::Certificate)], Is::Unknown),
        ] {
            let times = [10, 20].map(Duration::from_millis);
            let seen: Vec<_> = seen.into_iter().zip(times).collect();
            assert_eq!(proved(&seen), is, "{seen:?}");
        }
    }

    #[test]
    fn the_speed_is_said_in_steps() {
        let of = |took| match speed(Fetched::Whole(Duration::from_millis(80), took)) {
            Is::Ok(w) => (w.ms, w.sites, w.kbit.unwrap()),
            is => panic!("{is:?}"),
        };
        // 256 KiB are 2,097 kbit
        for (ms, kbit) in [
            (0, 4000),
            (500, 4000),
            (600, 2500),
            (1_000, 1500),
            (2_000, 1000),
            (4_000, 500),
            (5_000, 250),
            (9_000, 0),
        ] {
            assert_eq!(of(Duration::from_millis(ms)), (80, None, kbit), "{ms}");
        }
        for (got, is) in [
            (Fetched::Short, Is::Short),
            (Fetched::Changed, Is::Changed),
            (Fetched::Site, Is::Unknown),
            (Fetched::Not(Outcome::Unknown(Dull::Refused)), Is::NoRoute),
        ] {
            assert_eq!(speed(got), is);
        }
    }

    /// The real sites are named to the proxy and to nobody else, and this proxy leads nowhere, or to a false one here.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_sites_are_asked_only_through_the_proxy() {
        use super::super::tamper::tests::swapper;
        let ours = async |f: &FakeProxy, step| {
            let (w, mut b) = (Arc::new(world(&[(1, f)])), greeted(&[(1, 1080)]));
            let ask = want(step, &[(1, 1080)]);
            run(w, Arc::new(Ours), &gate(), &mut b, ask).await
        };
        let names = |f: &FakeProxy| -> Vec<String> {
            let one = |h| match h {
                Heard::ToName(1, name, 443) => Some(name),
                Heard::Greeting(g) => {
                    assert_eq!(g, [0]);
                    None
                }
                h => panic!("{h:?}"),
            };
            let mut l: Vec<_> = f.heard().into_iter().filter_map(one).collect();
            l.sort();
            l
        };
        let refuses = proxy(None).await;
        assert_eq!(ours(&refuses, Step::Check).await, [Is::NoRoute]);
        assert_eq!(names(&refuses), ["mote.watch", "one.one.one.one"]);
        let refuses = proxy(None).await;
        assert_eq!(ours(&refuses, Step::Rate).await, [Is::NoRoute]);
        assert_eq!(names(&refuses), ["mote.watch"]);

        for step in [Step::Check, Step::Rate] {
            let swaps = FakeProxy::start(Manners {
                leads_to: Some(swapper()),
                ..Default::default()
            })
            .await;
            assert_eq!(ours(&swaps, step).await, [Is::Swapped]);
            assert_eq!(names(&swaps).len(), 1, "it is not asked again");
        }
    }
}
