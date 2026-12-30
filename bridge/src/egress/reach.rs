// Where does the proxy lead? Its answers to CONNECT, for Mote's own trackers and for the two sites of the check, so
// that "nobody was found" and "this proxy lets no tracker through" can be told apart. A tracker is only connected to:
// nothing is sent to it, and the connection ends at once. It says nothing of a torrent's own trackers, nor of peers.

use super::proxied::{Told, World};
use super::record::Login;
use super::socks::{SocksErr, To};
use super::tamper::{Dull, Outcome, TARGETS};
use super::way::ProxyNow;
use crate::log;
use crate::netguard::{tracker_target, TrackerTarget};
use crate::trackers::PUBLIC_WEB;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::future::{poll_fn, Future};
use std::net::SocketAddr;
use std::task::Poll;
use std::time::Duration;
use tokio::sync::watch;
use tokio::time::sleep;

/// How long the proxy may take to connect to one tracker, once it took the greeting.
pub const KNOCK_WAIT: Duration = Duration::from_secs(10);

/// While none was reached and something runs, they are asked again this often.
const AGAIN: Duration = Duration::from_secs(5 * 60);

/// The same after a round in which the proxy did not take a greeting.
const SOONER: Duration = Duration::from_secs(30);

/// How often it is looked in between whether a peer is there.
const LOOK_EVERY: Duration = Duration::from_secs(5);

/// What became of one CONNECT.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Knock {
    Open,
    /// The proxy's own number for "no".
    Reply(u8),
    /// It closed the connection and gave no answer.
    Closed,
    Silent,
    /// An answer that is no SOCKS5.
    Odd,
    /// The proxy did not even take the greeting: no word about where it leads.
    NotAsked,
}

impl Knock {
    pub fn of(r: Result<(), SocksErr>) -> Knock {
        match r {
            Ok(()) => Knock::Open,
            Err(SocksErr::Reply(n)) => Knock::Reply(n),
            Err(SocksErr::Cut) => Knock::Closed,
            Err(SocksErr::Silent) => Knock::Silent,
            Err(SocksErr::NotSocks5) => Knock::Odd,
            Err(SocksErr::NeedsLogin | SocksErr::Refused | SocksErr::Unsendable) => Knock::NotAsked,
        }
    }

    /// What a check of a site says about the way there. Once TLS began, the proxy had connected.
    fn site(o: Outcome) -> Knock {
        match o {
            Outcome::Pass | Outcome::Failed(_) => Knock::Open,
            Outcome::Unknown(d) => match d {
                Dull::Cut | Dull::Dates | Dull::Certificate => Knock::Open,
                Dull::Reply(n) => Knock::Reply(n),
                Dull::Closed => Knock::Closed,
                Dull::NoAnswer => Knock::Silent,
                Dull::Refused => Knock::NotAsked,
            },
        }
    }

    /// For the state: `reply-` and the number, or a word.
    fn word(self) -> String {
        match self {
            Knock::Open => "open".into(),
            Knock::Reply(n) => format!("reply-{n}"),
            Knock::Closed => "closed".into(),
            Knock::Silent => "silent".into(),
            Knock::Odd => "odd".into(),
            Knock::NotAsked => "not-asked".into(),
        }
    }

    /// For the log.
    fn says(self) -> String {
        match self {
            Knock::Open => "connected".into(),
            Knock::Reply(n) => reply(n),
            Knock::Closed => "it closed the connection without a reply".into(),
            Knock::Silent => "no answer in time".into(),
            Knock::Odd => "its answer is no SOCKS5".into(),
            Knock::NotAsked => "it did not take the greeting".into(),
        }
    }
}

/// RFC 1928, 6. The words are ours; of the proxy there is only the number.
fn reply(n: u8) -> String {
    let what = match n {
        1 => "general failure",
        2 => "not allowed by its rules",
        3 => "network unreachable",
        4 => "host unreachable",
        5 => "connection refused",
        6 => "time ran out on the way",
        7 => "it does not connect at all",
        8 => "it takes no such address",
        _ => "for a reason of its own",
    };
    format!("{what} (reply {n})")
}

/// A site's check in words, for the log.
pub fn check_says(o: Outcome) -> String {
    match o {
        Outcome::Pass => "passed".into(),
        Outcome::Failed(_) => "failed, the certificate is not the site's".into(),
        Outcome::Unknown(d) => {
            let why = match d {
                Dull::Cut => "connected, then the connection ended early".into(),
                Dull::Dates => "the certificate's dates do not fit this computer's clock".into(),
                Dull::Certificate => "the certificate cannot be judged".into(),
                Dull::Refused => "the proxy did not take the greeting".into(),
                Dull::NoAnswer | Dull::Reply(_) | Dull::Closed => Knock::site(o).says(),
            };
            format!("not known: {why}")
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Reach {
    /// Not asked yet, or not to be told.
    #[default]
    Unknown,
    /// One of Mote's own trackers was reached.
    Trackers,
    /// None of them, but a site on port 443 was.
    Web,
    /// Neither: then it is not the trackers' ports.
    Nothing,
    /// A peer came through it, whatever became of the trackers.
    Peers,
}

impl Reach {
    pub fn word(self) -> &'static str {
        match self {
            Reach::Unknown => "unknown",
            Reach::Trackers => "trackers",
            Reach::Web => "web",
            Reach::Nothing => "nothing",
            Reach::Peers => "peers",
        }
    }
}

/// What the last check of each site said, by its place in `TARGETS`.
pub type Sites = [Option<Outcome>; 2];

/// Each tracker that was asked, as `host:port`.
pub type Asked = Vec<(String, Knock)>;

pub fn reach(sites: &Sites, trackers: &Asked) -> Reach {
    let is = |k: Knock| trackers.iter().any(|(_, t)| *t == k);
    let site = |o: &Option<Outcome>| o.map(Knock::site);
    if is(Knock::Open) {
        return Reach::Trackers;
    }
    if trackers.is_empty() || is(Knock::NotAsked) {
        return Reach::Unknown;
    }
    if sites.iter().any(|o| site(o) == Some(Knock::Open)) {
        return Reach::Web;
    }
    match sites
        .iter()
        .all(|o| !matches!(site(o), None | Some(Knock::NotAsked)))
    {
        true => Reach::Nothing,
        false => Reach::Unknown,
    }
}

/// `[{"to": "mote.watch:443", "got": "open"}]`: the sites, then the trackers.
pub fn to_json(sites: &Sites, trackers: &Asked) -> Value {
    let one = |to: &str, k: Knock| json!({ "to": to, "got": k.word() });
    let sites = TARGETS.iter().zip(sites);
    let sites =
        sites.filter_map(|(t, o)| Some(one(&format!("{}:443", t.host), Knock::site((*o)?))));
    let trackers = trackers.iter().map(|(to, k)| one(to, *k));
    sites.chain(trackers).collect()
}

/// The built-in trackers, which a run behind a proxy asks anyway for torrents that are not private: first one for each
/// port they have, then the others.
fn trackers() -> [Vec<(String, u16)>; 2] {
    let mut first: Vec<(String, u16)> = vec![];
    let mut others = vec![];
    for t in PUBLIC_WEB {
        if let Ok(TrackerTarget::Name(host, port)) = tracker_target(t) {
            match first.iter().any(|f| f.1 == port) {
                true => others.push((host, port)),
                false => first.push((host, port)),
            }
        }
    }
    [first, others]
}

/// Asks the proxy at `at` for one of each port at once, then for the others, until one is reached or the proxy itself is
/// not there. Each answer is in `asked` as soon as it came: who drops this keeps those.
pub async fn ask<W: World + Sync>(w: &W, at: SocketAddr, login: Option<&Login>, asked: &mut Asked) {
    for some in trackers() {
        let mut open: Vec<_> = some
            .iter()
            .map(|(host, port)| Box::pin(w.knock(at, login, To::Name(host, *port))))
            .collect();
        let mut names: Vec<String> = some.iter().map(|(h, p)| format!("{h}:{p}")).collect();
        while !open.is_empty() {
            let (n, k) = poll_fn(|cx| {
                for (n, one) in open.iter_mut().enumerate() {
                    if let Poll::Ready(k) = one.as_mut().poll(cx) {
                        return Poll::Ready((n, k));
                    }
                }
                Poll::Pending
            })
            .await;
            drop(open.remove(n));
            asked.push((names.remove(n), k));
            if matches!(k, Knock::Open | Knock::NotAsked) {
                return;
            }
        }
    }
}

/// What the log says of a round: only what is another answer than the last one from there.
fn lines(last: &mut HashMap<String, Knock>, asked: &Asked) -> Vec<String> {
    let mut out = vec![];
    for (to, k) in asked {
        // a proxy that is gone is said by the gate
        if *k == Knock::NotAsked {
            continue;
        }
        let was = last.insert(to.clone(), *k);
        match (was, k) {
            (Some(was), k) if was == *k => {}
            (None, Knock::Open) => {}
            (_, Knock::Open) => out.push(format!("the proxy connects to {to} now")),
            _ => out.push(format!("the proxy did not connect to {to}: {}", k.says())),
        }
    }
    out
}

/// What is found of the proxy while it is watched.
pub enum News {
    /// A round's answers; none once the proxy is gone, was caught or is at another address.
    Asked(Asked),
    /// A peer is connected through it.
    Met,
}

/// For as long as the proxy is watched: `rounds` for each time that it is open at one address. What was found is
/// forgotten when that ends, also in the middle of a round.
pub async fn keep<W: World + Sync>(
    w: &W,
    login: Option<&Login>,
    mut told: watch::Receiver<Told>,
    mut running: watch::Receiver<bool>,
    met: impl Fn(SocketAddr) -> bool,
    tell: impl Fn(News),
) {
    let mut last = HashMap::new();
    loop {
        let now = told.borrow_and_update().now;
        let ProxyNow::Ok(at) = now else {
            if told.changed().await.is_err() {
                return std::future::pending().await;
            }
            continue;
        };
        tokio::select! {
            // first: an answer that comes with the news that the proxy was caught does not count
            biased;
            r = async { told.wait_for(|t| t.now != now).await.is_err() } => if r {
                return std::future::pending().await;
            },
            () = rounds(w, login, at, &mut running, &met, &tell, &mut last) => {}
        }
        tell(News::Asked(vec![]));
    }
}

/// Asks while something runs, until a tracker is reached or a peer is there. A round ends when nothing runs any more.
async fn rounds<W: World + Sync>(
    w: &W,
    login: Option<&Login>,
    at: SocketAddr,
    running: &mut watch::Receiver<bool>,
    met: &impl Fn(SocketAddr) -> bool,
    tell: &impl Fn(News),
    last: &mut HashMap<String, Knock>,
) {
    let mut rest = Duration::ZERO;
    loop {
        // a round begins only where it was just seen that something runs
        let due = rest.is_zero();
        if !due {
            sleep(LOOK_EVERY).await;
            rest = rest.saturating_sub(LOOK_EVERY);
        } else if running.wait_for(|r| *r).await.is_err() {
            return std::future::pending().await;
        }
        if met(at) {
            tell(News::Met);
            return std::future::pending().await;
        }
        if !due {
            continue;
        }
        let mut asked = vec![];
        tokio::select! {
            biased;
            _ = running.wait_for(|r| !*r) => {
                // else each short request of a plugin would begin one anew
                rest = SOONER;
                continue;
            }
            () = ask(w, at, login, &mut asked) => {}
        }
        for l in lines(last, &asked) {
            log::line(log::Level::Info, &format!("Torrent traffic: {l}"));
        }
        let is = |k: Knock| asked.iter().any(|(_, t)| *t == k);
        let (open, cut_short) = (is(Knock::Open), is(Knock::NotAsked));
        // cut short it says nothing of where the proxy leads: what was known stays
        if !cut_short {
            tell(News::Asked(asked));
        }
        if open {
            return std::future::pending().await;
        }
        rest = if cut_short { SOONER } else { AGAIN };
    }
}

#[cfg(test)]
mod tests {
    use super::super::proxied::Here;
    use super::super::record::login_ok;
    use super::super::socks::testkit::{Does, FakeProxy, Heard, Manners};
    use super::super::tamper::Bad;
    use super::*;

    const YES: &[u8] = &[5, 0, 0, 1, 0, 0, 0, 0, 0, 0];
    const NOT_ALLOWED: &[u8] = &[5, 2, 0, 1, 0, 0, 0, 0, 0, 0];

    fn says(b: &[u8]) -> Does {
        Does::Says(b.to_vec())
    }

    async fn asked(by_name: fn(&str, u16) -> Does) -> (Asked, Vec<Heard>) {
        let f = FakeProxy::start(Manners {
            login: Some(("Tt-user-7", "Tt-pass-7")),
            by_name: Some(by_name),
            ..Default::default()
        })
        .await;
        let login = login_ok("Tt-user-7", "Tt-pass-7");
        let mut got = vec![];
        ask(&Here::TRY, f.addr, login.as_ref(), &mut got).await;
        (got, f.heard())
    }

    const PASS: Sites = [Some(Outcome::Pass); 2];
    const NO_WEB: Sites = [Some(Outcome::Unknown(Dull::Reply(2))); 2];

    #[tokio::test]
    async fn ports_refused_and_443_open() {
        let (got, heard) = asked(|_, port| match port {
            443 => says(YES),
            _ => says(NOT_ALLOWED),
        })
        .await;
        assert_eq!(got.len(), PUBLIC_WEB.len());
        assert!(got.iter().all(|(_, k)| *k == Knock::Reply(2)), "{got:?}");
        assert_eq!(reach(&PASS, &got), Reach::Web);
        // one of each port first, and nothing is sent once the proxy has answered
        let ports: Vec<u16> = heard
            .iter()
            .filter_map(|h| match h {
                Heard::ToName(1, _, port) => Some(*port),
                _ => None,
            })
            .collect();
        assert_eq!(ports.len(), PUBLIC_WEB.len());
        assert_ne!(ports[0], ports[1]);
        assert!(!heard.iter().any(|h| matches!(h, Heard::After(_))));
        let said = lines(&mut HashMap::new(), &got).join("\n");
        assert!(
            said.contains("tracker.opentrackr.org:1337: not allowed by its rules (reply 2)"),
            "{said}"
        );
        assert!(!said.contains("Tt-"));
        assert_eq!(crate::log::redact(&said), said, "the log leaves it whole");
    }

    #[tokio::test]
    async fn everything_refused_is_not_blamed_on_the_trackers() {
        let (got, _) = asked(|_, _| says(NOT_ALLOWED)).await;
        assert_eq!(reach(&NO_WEB, &got), Reach::Nothing);
    }

    #[tokio::test]
    async fn closed_without_a_reply_is_a_case_of_its_own() {
        let (got, _) = asked(|_, _| Does::Closes).await;
        assert!(got.iter().all(|(_, k)| *k == Knock::Closed), "{got:?}");
        let said = lines(&mut HashMap::new(), &got).join("\n");
        assert!(said.contains("closed the connection without a reply"));
        assert!(!said.contains("(reply"));
        assert_eq!(to_json(&[None; 2], &got)[0]["got"], "closed");
    }

    #[tokio::test]
    async fn one_that_is_reached_is_enough() {
        let (got, _) = asked(|host, _| match host {
            "tracker.dler.org" => says(YES),
            _ => says(NOT_ALLOWED),
        })
        .await;
        assert_eq!(got.last().unwrap().1, Knock::Open);
        for sites in [PASS, NO_WEB, [None; 2]] {
            assert_eq!(reach(&sites, &got), Reach::Trackers);
        }
    }

    #[tokio::test]
    async fn a_proxy_that_does_not_take_the_greeting_says_nothing_of_them() {
        let f = FakeProxy::start(Manners {
            login: Some(("Tt-user-7", "Tt-pass-7")),
            ..Default::default()
        })
        .await;
        let mut got = vec![];
        ask(&Here::TRY, f.addr, None, &mut got).await;
        assert_eq!((got.len(), got[0].1), (1, Knock::NotAsked));
        assert_eq!(reach(&PASS, &got), Reach::Unknown);
        assert!(lines(&mut HashMap::new(), &got).is_empty());
    }

    #[test]
    fn what_is_not_known_yet_is_not_said() {
        let no = vec![("a.example:1".to_string(), Knock::Reply(2))];
        let refused = NO_WEB[0];
        for (sites, want) in [
            ([None, None], Reach::Unknown),
            ([refused, None], Reach::Unknown),
            (
                [refused, Some(Outcome::Unknown(Dull::Refused))],
                Reach::Unknown,
            ),
            (
                [refused, Some(Outcome::Unknown(Dull::NoAnswer))],
                Reach::Nothing,
            ),
            // it did connect
            ([refused, Some(Outcome::Unknown(Dull::Dates))], Reach::Web),
            ([None, Some(Outcome::Failed(Bad::Name))], Reach::Web),
        ] {
            assert_eq!(reach(&sites, &no), want, "{sites:?}");
        }
        assert_eq!(reach(&PASS, &vec![]), Reach::Unknown);
    }

    #[test]
    fn the_log_has_one_line_per_change() {
        let mut last = HashMap::new();
        let mut round = |k| lines(&mut last, &vec![("a.example:1".to_string(), k)]).len();
        let all = [
            (Knock::Open, 0),
            (Knock::Reply(2), 1),
            (Knock::Reply(2), 0),
            (Knock::NotAsked, 0),
            (Knock::Reply(2), 0),
            (Knock::Closed, 1),
            (Knock::Open, 1),
            (Knock::Open, 0),
        ];
        for (n, (k, want)) in all.into_iter().enumerate() {
            assert_eq!(round(k), want, "{n}");
        }
    }

    #[test]
    fn the_check_is_said_with_the_proxys_answer() {
        let of = |d| check_says(Outcome::Unknown(d));
        assert_eq!(check_says(Outcome::Pass), "passed");
        assert!(of(Dull::Reply(2)).ends_with("not allowed by its rules (reply 2)"));
        assert!(of(Dull::Closed).ends_with("without a reply"));
        assert!(of(Dull::Reply(99)).ends_with("(reply 99)"));
    }

    #[test]
    fn all_five_are_asked_by_name() {
        assert_eq!(trackers().concat().len(), PUBLIC_WEB.len());
    }
}
