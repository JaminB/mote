// Under a VPN hold: the watch over the chosen connection, and sockets that leave by it alone.

use super::clock::{self, Moment};
use super::gate::Gate;
use super::record::{Hold, Loaded};
use super::rules::{FRESH, WATCH_POLL};
use super::sample_poll::{self, Changes};
use super::tie;
use super::watch::{self, Adapter, AdapterId, IfaceNow, Looks, Os, Sample, Verdict};
use super::way::Can;
use std::collections::BTreeMap;
use std::io::{ErrorKind, Result};
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::net::{TcpSocket, TcpStream, UdpSocket};

pub const OS: Os = if cfg!(windows) {
    Os::Windows
} else if cfg!(target_os = "macos") {
    Os::Mac
} else {
    Os::Linux
};

/// The system tells of one change in many pieces: a short wait takes them together.
const BURST: Duration = Duration::from_millis(100);

/// Asking the system can take as long as it likes. A thread of its own holds up neither the runtime nor its end.
pub async fn on_thread<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let work = move || {
        let _ = tx.send(work());
    };
    let name = "mote-watch".to_string();
    std::thread::Builder::new().name(name).spawn(work).ok()?;
    rx.await.ok()
}

/// One look at the chosen connection: what a socket can be tied to is only known after a first one. `None` is no look.
fn look(chosen: &AdapterId) -> Option<Sample> {
    let s = sample_poll::look(None)?;
    match watch::to_tie(chosen, &s, OS) {
        Some(a) => sample_poll::look(Some(&a)),
        None => Some(s),
    }
}

/// `look`, within the time after which it would be too old.
pub async fn look_now(chosen: &AdapterId) -> Option<Sample> {
    let id = chosen.clone();
    let got = tokio::time::timeout(FRESH, on_thread(move || look(&id))).await;
    got.ok()??
}

/// The way every socket goes that nothing holds.
pub async fn plain_look() -> Option<Sample> {
    let got = tokio::time::timeout(FRESH, on_thread(|| sample_poll::look(None))).await;
    got.ok()??
}

/// Does this system let the bridge see its connections? Android lets no app.
pub const CAN_LOOK: bool = cfg!(any(windows, target_os = "linux", target_os = "macos"));

/// `now`: for a look that failed, which never leaves the last one in place.
pub fn add(looks: &mut Looks, chosen: &AdapterId, got: Option<&Sample>, now: Option<Moment>) {
    match (got, now) {
        (Some(s), _) => {
            let number = watch::number(chosen, s, OS);
            looks.add(chosen, watch::judge(chosen, s, OS), number, s.at);
        }
        (None, Some(at)) => looks.add(chosen, Verdict::Unclear, None, at),
        // without a clock the last one is too old for everybody
        (None, None) => {}
    }
}

/// What the gate knows at its start.
#[derive(Default)]
pub struct First {
    pub can: Can,
    pub looks: Looks,
    /// This computer seems to send through a VPN.
    pub vpn: bool,
}

/// May a VPN be chosen? One for each system, since each ties its sockets in its own way: it is turned on once this was
/// tried by hand with a real VPN there, and says nothing of the others. Until then a record that holds to one, as a
/// test build may have left it, stays closed. Windows: with one VPN program over OpenVPN; docs/bridge.md says what was
/// not tried.
pub const HOLD_WINDOWS: bool = true;
pub const HOLD_LINUX: bool = false;
pub const HOLD_MACOS: bool = false;

/// The one of the system this is built for.
pub const HOLD: bool = own(HOLD_WINDOWS, HOLD_LINUX, HOLD_MACOS);

/// Android is none of the three, though it is a Linux: it lets no app see the connections.
const fn own(windows: bool, linux: bool, macos: bool) -> bool {
    if cfg!(windows) {
        windows
    } else if cfg!(target_os = "linux") {
        linux
    } else if cfg!(target_os = "macos") {
        macos
    } else {
        false
    }
}

/// Before the session is made: under a hold with the VPN up it is then made open. `may`: `HOLD`.
pub async fn first(record: &Loaded, may: bool) -> First {
    let tie = tokio::time::timeout(FRESH, on_thread(tie::can)).await;
    let mut out = First {
        can: Can {
            tie: may && matches!(tie, Ok(Some(true))),
        },
        ..First::default()
    };
    let got = match record {
        Loaded::Set(r) => match &r.hold {
            Hold::Vpn(id) if out.can.tie => {
                let got = look_now(id).await;
                add(&mut out.looks, id, got.as_ref(), clock::now());
                got
            }
            _ => plain_look().await,
        },
        _ => plain_look().await,
    };
    out.vpn = got.is_some_and(|s| watch::likely(&s).is_some());
    out
}

// ---- for the whole run ----

/// Nothing is looked at while nothing is held.
pub fn watch(gate: &Gate) {
    if gate.can_tie() {
        tokio::spawn(looks(gate.clone()));
        tokio::spawn(ages(gate.clone()));
    }
}

/// A look that hangs, or the other task gone: the last look grows too old, and that closes.
async fn ages(gate: Gate) {
    let mut held = gate.held();
    while held.wait_for(Option::is_some).await.is_ok() {
        tokio::time::sleep(WATCH_POLL).await;
        gate.look_old(clock::now());
    }
}

/// What tells, beside a look, that the adapter was away: counters that only rise.
#[derive(Clone, Default)]
struct Signs {
    taken: BTreeMap<u32, u64>,
    gone: u64,
    aside: u64,
}

impl Signs {
    /// Read before the look, so that nothing falls between the two.
    fn now(gate: &Gate) -> Signs {
        let w = &gate.engine().way_out;
        Signs {
            taken: Changes::taken_away(),
            gone: w.gone(),
            aside: w.aside() + ASIDE.load(Ordering::SeqCst),
        }
    }

    /// `number`: the chosen adapter's. Any other may come and go.
    fn went(&self, before: &Signs, number: Option<u32>) -> bool {
        let taken = |s: &Signs| number.and_then(|n| s.taken.get(&n).copied());
        self.gone != before.gone || taken(self) != taken(before)
    }
}

async fn looks(gate: Gate) {
    let mut held = gate.held();
    let mut changes: Option<Changes> = None;
    let mut before = Signs::default();
    let mut last = None;
    let mut untied = Untied::default();
    loop {
        let id = match held.wait_for(Option::is_some).await {
            Ok(id) => id.clone(),
            Err(_) => return,
        };
        let Some(id) = id else { continue };
        let heard = changes.get_or_insert_with(Changes::listen);
        let signs = Signs::now(&gate);
        // what was turned round before this one was chosen says nothing about it
        if last.replace(id.clone()).is_some_and(|l| l != id) {
            before = signs.clone();
        }
        let chosen = id.clone();
        let got = on_thread(move || look(&chosen)).await.flatten();
        let said = Said {
            went: signs.went(&before, gate.number()),
            aside: signs.aside != before.aside,
        };
        gate.looked(&id, got.as_ref(), said, clock::now());
        before = signs;
        match untied.step(gate.engine().way_out.not_held(), gate.now().n, clock::now()) {
            Step::Nothing => {}
            Step::Again => gate.tie_again(),
            Step::Say => gate.say_untied(),
        }
        tokio::select! {
            _ = tokio::time::sleep(WATCH_POLL) => {}
            _ = held.changed() => {}
            _ = heard.next() => tokio::time::sleep(BURST).await,
        }
    }
}

/// What the watch heard beside a look.
#[derive(Clone, Copy, Default)]
pub struct Said {
    /// The adapter was away since the last one.
    pub went: bool,
    /// Another program turned a real connection round, past the adapter.
    pub aside: bool,
}

/// Sockets of the engine that could not be tied. An address may refuse them for a moment after its adapter came up, and
/// they stay mute until the next change. So the same tie is set again, a few times for each way and never at every
/// look: where the system lets no socket be tied it would go on for ever, and each time ends all live peers.
#[derive(Default)]
struct Untied {
    /// `WayOut::not_held`, as last seen.
    count: u64,
    /// The gate's number, and what was done under it.
    n: u64,
    tries: usize,
    due: Option<Moment>,
}

const AGAIN: [u64; 3] = [1_000, 5_000, 30_000];

#[derive(Debug, PartialEq)]
enum Step {
    Nothing,
    Again,
    Say,
}

impl Untied {
    fn step(&mut self, count: u64, n: u64, now: Option<Moment>) -> Step {
        let rose = count != std::mem::replace(&mut self.count, count);
        if n != self.n {
            (self.n, self.tries, self.due) = (n, 0, None);
        }
        if rose && self.due.is_none() {
            match self.tries.cmp(&AGAIN.len()) {
                std::cmp::Ordering::Less => self.due = now,
                std::cmp::Ordering::Equal => {
                    self.tries += 1;
                    return Step::Say;
                }
                std::cmp::Ordering::Greater => {}
            }
        }
        let waited = self.due.and_then(|d| d.until(now?));
        if waited.is_some_and(|ms| ms >= AGAIN[self.tries]) {
            self.tries += 1;
            self.due = None;
            return Step::Again;
        }
        Step::Nothing
    }
}

// ---- sockets of the gate's own ----

/// The adapter of the way that holds, as it is at this moment: its number is never kept.
pub async fn here(a: &Adapter) -> Result<IfaceNow> {
    let all = on_thread(sample_poll::ifaces).await.flatten();
    let its = |i: &IfaceNow| i.up && i.who() == a.id && i.v4.contains(&a.v4);
    let found = all.into_iter().flatten().find(its);
    found.ok_or(ErrorKind::NotConnected.into())
}

pub async fn udp(a: &Adapter) -> Result<UdpSocket> {
    let i = here(a).await?;
    let s = std::net::UdpSocket::bind((a.v4, 0))?;
    tie::tie(&s, &i.name, i.index)?;
    s.set_nonblocking(true)?;
    UdpSocket::from_std(s)
}

pub async fn tcp(a: &Adapter, to: SocketAddr) -> Result<TcpStream> {
    let i = here(a).await?;
    let s = TcpSocket::new_v4()?;
    tie::tie(&s, &i.name, i.index)?;
    s.bind((a.v4, 0).into())?;
    let s = s.connect(to).await?;
    from(a, s.local_addr()?.ip())?;
    Ok(s)
}

/// How often a connection of the gate's own left by another way. The engine counts its own.
static ASIDE: AtomicU64 = AtomicU64::new(0);

/// `ip`: where a connection held to `a` really left from. Another program can turn it round though it is tied; the watch
/// then closes the gate.
pub fn from(a: &Adapter, ip: IpAddr) -> Result<()> {
    if ip == a.v4 {
        return Ok(());
    }
    ASIDE.fetch_add(1, Ordering::SeqCst);
    Err(ErrorKind::ConnectionAborted.into())
}

#[cfg(test)]
pub mod tests {
    use super::*;

    #[test]
    fn a_tie_that_failed_is_set_again_a_few_times_and_then_said() {
        let mut u = Untied::default();
        let mut at = |count, n, ms| u.step(count, n, Some(Moment::at(ms)));
        assert_eq!(at(0, 1, 0), Step::Nothing);
        assert_eq!(at(0, 1, 90_000), Step::Nothing, "nothing failed");
        // each wait from when it was seen
        assert_eq!(at(2, 1, 100_000), Step::Nothing);
        assert_eq!(at(2, 1, 100_999), Step::Nothing);
        assert_eq!(at(2, 1, 101_000), Step::Again);
        assert_eq!(at(2, 1, 130_000), Step::Nothing, "it helped");
        assert_eq!(at(4, 1, 131_000), Step::Nothing);
        assert_eq!(at(4, 1, 135_999), Step::Nothing);
        assert_eq!(at(4, 1, 136_000), Step::Again);
        assert_eq!(at(5, 1, 137_000), Step::Nothing);
        assert_eq!(at(5, 1, 167_000), Step::Again);
        assert_eq!(at(6, 1, 168_000), Step::Say);
        for ms in [169_000, 999_000] {
            assert_eq!(at(ms, 1, ms), Step::Nothing, "once is enough");
        }
        // another way has its own
        assert_eq!(at(999_001, 2, 1_000_000), Step::Nothing);
        assert_eq!(at(999_001, 2, 1_001_000), Step::Again);
    }

    #[test]
    fn a_change_of_way_forgets_the_wait_and_no_clock_waits_on() {
        let mut u = Untied::default();
        let t = |ms| Some(Moment::at(ms));
        assert_eq!(u.step(1, 1, t(0)), Step::Nothing);
        assert_eq!(u.step(1, 2, t(9_000)), Step::Nothing);
        assert_eq!(u.step(1, 2, t(99_000)), Step::Nothing);
        assert_eq!(u.step(2, 2, None), Step::Nothing);
        assert_eq!(u.step(2, 2, None), Step::Nothing);
    }

    #[test]
    fn only_the_chosen_adapters_going_counts() {
        let of = |taken: &[(u32, u64)], gone| Signs {
            taken: taken.iter().copied().collect(),
            gone,
            aside: 0,
        };
        let before = of(&[(7, 1)], 0);
        assert!(!of(&[(7, 1)], 0).went(&before, Some(7)));
        assert!(of(&[(7, 2)], 0).went(&before, Some(7)));
        assert!(!of(&[(7, 1), (8, 1)], 0).went(&before, Some(7)), "a dock");
        assert!(of(&[(7, 1), (8, 1)], 0).went(&before, Some(8)));
        assert!(!of(&[(7, 2)], 0).went(&before, None), "none to lose");
        assert!(of(&[(7, 1)], 1).went(&before, Some(7)), "a socket saw it");
    }

    #[test]
    fn a_connection_from_another_address_is_refused_and_counted() {
        let a = Adapter {
            id: AdapterId {
                id: None,
                name: "tun0".into(),
                descr: None,
                kind: watch::Kind::Tunnel,
            },
            v4: [198, 51, 100, 7].into(),
            seen: 1,
        };
        let count = || ASIDE.load(Ordering::SeqCst);
        from(&a, a.v4.into()).unwrap();
        let before = count();
        for ip in ["192.0.2.10", "2001:db8::1"] {
            let e = from(&a, ip.parse().unwrap()).unwrap_err();
            assert_eq!(e.kind(), ErrorKind::ConnectionAborted);
        }
        assert!(count() >= before + 2);
    }

    #[tokio::test]
    async fn a_look_that_breaks_is_no_look() {
        assert_eq!(on_thread(|| 7).await, Some(7));
        assert_eq!(on_thread(|| -> u8 { panic!("as meant") }).await, None);
    }

    /// The adapter every computer has.
    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    pub fn loopback() -> Adapter {
        let v4 = std::net::Ipv4Addr::LOCALHOST;
        let all = sample_poll::ifaces().unwrap();
        let i = all.iter().find(|i| i.v4.contains(&v4)).unwrap();
        Adapter {
            id: i.who(),
            v4,
            seen: 1,
        }
    }

    /// Turning it on for one system turns it on nowhere else.
    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    #[tokio::test]
    async fn a_vpn_can_be_chosen_only_where_its_own_system_is_on() {
        let place = || super::super::gate::Place {
            dir: None,
            mine: false,
        };
        let s = crate::settings::Settings::default();
        let systems = [
            ((true, false, false), cfg!(windows)),
            ((false, true, false), cfg!(target_os = "linux")),
            ((false, false, true), cfg!(target_os = "macos")),
            ((false, false, false), false),
        ];
        for ((windows, linux, macos), here) in systems {
            let on = own(windows, linux, macos);
            let first = first(&Loaded::None, on).await;
            let g = Gate::start(Loaded::None, place(), first, None, &s);
            let can = &g.full(true)["can"];
            assert_eq!(can["vpn"], here, "{windows} {linux} {macos}");
            assert_eq!(can["why"].is_null(), here);
        }
        // tried with a real VPN on Windows only
        let all = [HOLD_WINDOWS, HOLD_LINUX, HOLD_MACOS];
        assert_eq!((all, HOLD), ([true, false, false], cfg!(windows)));
    }

    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    #[tokio::test]
    async fn a_socket_of_the_gate_leaves_by_the_adapter_or_is_not_made() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let to = l.local_addr().unwrap();
        let a = loopback();
        assert_eq!(udp(&a).await.unwrap().local_addr().unwrap().ip(), a.v4);
        assert_eq!(tcp(&a, to).await.unwrap().peer_addr().unwrap(), to);
        let mut others = [a.clone(), a.clone()];
        others[0].id.name = "none such".into();
        others[1].v4 = [192, 0, 2, 1].into();
        for a in others {
            assert_eq!(udp(&a).await.unwrap_err().kind(), ErrorKind::NotConnected);
            let e = tcp(&a, to).await.unwrap_err();
            assert_eq!(e.kind(), ErrorKind::NotConnected);
        }
    }
}
