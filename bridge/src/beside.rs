//! A linked Mote at home beside a VPN (#421). A VPN program can take the way to the home network over. So a request to
//! a Mote that let this one in goes the usual way first, and when no connection comes about that way, once more from the
//! home network card (cable or Wi-Fi), tied to it as the VPN hold ties its sockets to the VPN's adapter.
//!
//! What may go so is decided here and nowhere else: `send` takes a stored pair (`nearby::Host`) and one of its own
//! addresses, private and on the subnet of a card that is no VPN's, virtual switch's or Tailscale's (`card`). A `Card`
//! is made in this file alone, and the client for one (`remotes::client_on`) is asked for in this file alone
//! (`egress/sources.rs` holds both). Nothing of torrents, trackers, plugins, networks or name lookups has a pair to give.
//! Nothing is changed in the VPN program, the routes or a firewall: where those block it, it fails as before.

use crate::nearby::{asked_nets, on_link, vpn_there, Host, Iface};
use crate::netguard::v4_private;
use crate::remotes::{client, client_on, transport, RelayErr, Scope};
use std::future::Future;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// After the usual way led nowhere the card goes first for this long. Every piece has a connection of its own, and each
/// would wait `remotes::CONNECT_TIMEOUT` for the usual way again.
const CARD_FIRST: Duration = Duration::from_secs(300);
/// Far more than there can be bridges that let this one in (`remotes::MAX_REMOTES`), with two addresses each.
const KEPT: usize = 256;

/// This computer's address on a home network and the name of the card that has it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Card {
    ip: Ipv4Addr,
    name: String,
}

impl Card {
    pub fn ip(&self) -> Ipv4Addr {
        self.ip
    }
    pub fn name(&self) -> &str {
        &self.name
    }
}

/// The card on whose own subnet `ip` is, if `ip` is an address `h` is stored with, private, and nobody's here.
fn card(ifaces: &[Iface], h: &Host, ip: Ipv4Addr) -> Option<Card> {
    let stored = ip == h.ip || h.alt == Some(ip);
    if !stored || !v4_private(ip) || ifaces.iter().any(|i| i.ip == ip) {
        return None;
    }
    let net = on_link(&asked_nets(ifaces), ip)?;
    let its = |i: &&Iface| i.ip == net.ip && i.mask == net.mask;
    ifaces.iter().find(its).map(|i| Card {
        ip: i.ip,
        name: i.name.clone(),
    })
}

/// Would the card be another way than the usual one? `route`: the address the system sends from. Without a VPN it is
/// the card's own, and a Mote that is off is not waited for twice.
fn differs(ifaces: &[Iface], c: &Card, route: Option<IpAddr>) -> bool {
    vpn_there(ifaces) || route != Some(IpAddr::V4(c.ip))
}

/// Android has a VPN program say whether apps may go beside it, and most do not: nothing is tried there.
const OFFERED: bool = cfg!(any(windows, target_os = "linux", target_os = "macos"));

async fn card_now(scope: Scope, h: &Host, ip: Ipv4Addr) -> Option<Card> {
    match scope {
        Scope::Lan if OFFERED => {
            let ifaces = tokio::task::spawn_blocking(crate::nearby::ifaces);
            let ifaces = ifaces.await.ok()??;
            let c = card(&ifaces, h, ip)?;
            let route = crate::tickets::local_ip_toward(SocketAddr::from((ip, h.port)));
            differs(&ifaces, &c, route).then_some(c)
        }
        Scope::Lan => None,
        #[cfg(test)]
        Scope::TestLoopback => None,
        #[cfg(test)]
        Scope::TestBeside => tests::loopback(),
    }
}

/// The client of the usual way, as for a bridge known by a link.
pub fn usual(scope: Scope) -> Result<reqwest::Client, RelayErr> {
    match scope {
        #[cfg(test)]
        Scope::TestBeside => tests::nowhere(),
        _ => client(),
    }
}

/// One request to a pair's bridge at `ip`, one of its stored addresses that `remotes::dest_allowed` passed. `still`: is it
/// wanted yet, asked before a second try, which comes seconds after the first.
pub async fn send(
    scope: Scope,
    h: &Host,
    ip: Ipv4Addr,
    make: impl Fn(reqwest::Client) -> reqwest::RequestBuilder,
    still: impl Fn() -> bool,
) -> Result<reqwest::Response, RelayErr> {
    let by_card = || async { client_on(&card_now(scope, h, ip).await?).ok() };
    let card_first = memory().card_first(h, ip, Instant::now());
    let first = match card_first {
        true => by_card().await,
        false => None,
    };
    let got = match first {
        Some(c) => {
            let second = async { still().then(|| usual(scope).ok()).flatten() };
            let got = either(c, second, make).await;
            got.map(|(r, second)| (r, !second))
        }
        None => {
            let second = async {
                let c = by_card().await;
                c.filter(|_| still())
            };
            either(usual(scope)?, second, make).await
        }
    };
    match got {
        Ok((r, beside)) => {
            let word = memory().note(h, ip, beside, Instant::now());
            if let Some(w) = word {
                logln!("Motes: a linked one is reached {w}");
            }
            Ok(r)
        }
        Err(e) => {
            if e.is_connect() {
                memory().usual_first(h, ip);
            }
            Err(transport(&e))
        }
    }
}

/// The request by the first client, and by the second only when no connection came about: once it may have arrived it
/// is never sent again. -> the answer, and was it the second?
async fn either(
    first: reqwest::Client,
    second: impl Future<Output = Option<reqwest::Client>>,
    make: impl Fn(reqwest::Client) -> reqwest::RequestBuilder,
) -> reqwest::Result<(reqwest::Response, bool)> {
    match make(first).send().await {
        Err(e) if e.is_connect() => match second.await {
            Some(c) => make(c).send().await.map(|r| (r, true)),
            None => Err(e),
        },
        r => r.map(|r| (r, false)),
    }
}

// ---- which way each was reached, for this run and never on disk ----

struct Reached {
    pid: String,
    ip: Ipv4Addr,
    port: u16,
    beside: bool,
    /// Until when the card goes first.
    until: Option<Instant>,
}

impl Reached {
    fn is(&self, h: &Host, ip: Ipv4Addr) -> bool {
        self.pid == h.pid && self.port == h.port && self.ip == ip
    }
}

/// The latest is last.
struct Memory(Vec<Reached>);

static MEMORY: Mutex<Memory> = Mutex::new(Memory(Vec::new()));

fn memory() -> MutexGuard<'static, Memory> {
    MEMORY.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Memory {
    /// -> what to log, when it is another way than before.
    fn note(&mut self, h: &Host, ip: Ipv4Addr, beside: bool, now: Instant) -> Option<&'static str> {
        let before = self.way(h);
        let old = self.0.iter().position(|r| r.is(h, ip));
        let until = old.and_then(|i| self.0.remove(i).until);
        // counted from when the usual way led nowhere, not from the last use: so that one is tried again
        let until = until.filter(|u| now < *u).unwrap_or(now + CARD_FIRST);
        if self.0.len() >= KEPT {
            self.0.remove(0);
        }
        self.0.push(Reached {
            pid: h.pid.clone(),
            ip,
            port: h.port,
            beside,
            until: beside.then_some(until),
        });
        match (before, beside) {
            (None | Some(USUAL), true) => Some("by the home network card, beside the usual way"),
            (Some(BESIDE), false) => Some("the usual way again"),
            _ => None,
        }
    }

    /// Nobody was there by the card either. Which way it was reached last stays said.
    fn usual_first(&mut self, h: &Host, ip: Ipv4Addr) {
        for r in self.0.iter_mut().filter(|r| r.is(h, ip)) {
            r.until = None;
        }
    }

    fn card_first(&self, h: &Host, ip: Ipv4Addr, now: Instant) -> bool {
        let mut its = self.0.iter().filter(|r| r.is(h, ip));
        its.any(|r| r.until.is_some_and(|u| now < u))
    }

    fn way(&self, h: &Host) -> Option<&'static str> {
        let its = |r: &&Reached| r.is(h, h.ip) || h.alt.is_some_and(|a| r.is(h, a));
        let last = self.0.iter().rev().find(its)?;
        Some(if last.beside { BESIDE } else { USUAL })
    }
}

const USUAL: &str = "usual";
const BESIDE: &str = "beside";

/// Which way this Mote was reached last in this run: `usual` or `beside`. Never an address.
pub fn way(h: &Host) -> Option<&'static str> {
    memory().way(h)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::want_ask::tests::host_at;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// This computer's loopback in place of a card.
    pub fn loopback() -> Option<Card> {
        let all = crate::nearby::ifaces()?;
        let lo = all.into_iter().find(|i| i.ip == Ipv4Addr::LOCALHOST)?;
        Some(Card {
            ip: lo.ip,
            name: lo.name,
        })
    }

    /// No connection comes about in time, as when a VPN took the way: it would go by a proxy that is not there.
    pub fn nowhere() -> Result<reqwest::Client, RelayErr> {
        let nobody = reqwest::Proxy::all("http://127.0.0.1:1").unwrap();
        let b = reqwest::Client::builder().proxy(nobody);
        let b = b.connect_timeout(Duration::from_millis(100));
        b.tls_backend_preconfigured(crate::egress::tls())
            .build()
            .map_err(|_| RelayErr::BadAnswer)
    }

    fn ip(s: &str) -> Ipv4Addr {
        s.parse().unwrap()
    }

    fn iface(name: &str, a: &str, mask: &str, mac: Option<&str>) -> Iface {
        Iface {
            name: name.into(),
            ip: ip(a),
            mask: ip(mask),
            internal: false,
            mac: mac.map(Into::into),
        }
    }

    const MAC: Option<&str> = Some("a4b1c2d3e4f5");

    /// Wi-Fi at home, a VPN with a home's numbers, Tailscale and a virtual switch.
    fn computer() -> Vec<Iface> {
        vec![
            iface("Wi-Fi", "192.168.1.20", "255.255.255.0", MAC),
            iface("tun0", "10.8.0.2", "255.255.255.0", None),
            iface("Tailscale", "100.101.102.103", "255.255.255.255", None),
            iface(
                "vEthernet (WSL)",
                "172.20.0.1",
                "255.255.240.0",
                Some("00155d010203"),
            ),
        ]
    }

    fn at(a: &str, alt: Option<&str>) -> Host {
        Host {
            ip: ip(a),
            alt: alt.map(ip),
            ..host_at(6683, [7; 32], "p0000001")
        }
    }

    #[test]
    fn a_stored_address_on_the_cards_own_subnet_may_go_beside() {
        let wifi = Card {
            ip: ip("192.168.1.20"),
            name: "Wi-Fi".into(),
        };
        let h = at("192.168.1.33", None);
        assert_eq!(card(&computer(), &h, h.ip), Some(wifi.clone()));
        // the second stored one too, and with two cards the one whose subnet it is
        let h = at("100.64.0.9", Some("192.168.1.33"));
        assert_eq!(card(&computer(), &h, ip("192.168.1.33")), Some(wifi));
        let mut two = computer();
        two.push(iface("Ethernet", "10.0.0.5", "255.255.255.0", MAC));
        let h = at("10.0.0.9", None);
        assert_eq!(card(&two, &h, h.ip).unwrap().name(), "Ethernet");
    }

    #[test]
    fn nothing_else_may() {
        for (a, why) in [
            ("192.168.2.33", "another subnet"),
            ("10.8.0.9", "the VPN's own subnet"),
            ("172.20.0.9", "a virtual switch's"),
            ("100.101.102.104", "Tailscale's"),
            ("93.184.216.34", "public"),
            ("127.0.0.1", "loopback"),
            ("169.254.3.4", "link-local"),
            ("192.168.1.20", "this computer"),
            ("192.168.1.255", "the broadcast address"),
            ("192.168.1.0", "the network's address"),
            ("239.255.255.250", "multicast"),
        ] {
            let h = at(a, None);
            assert_eq!(card(&computer(), &h, h.ip), None, "{why}");
        }
        // on the card's subnet, but not an address of this Mote
        let h = at("192.168.1.33", Some("100.64.0.9"));
        assert_eq!(card(&computer(), &h, ip("192.168.1.34")), None);
        // a public subnet on a real card, no home network
        let public = [iface("eth0", "203.0.113.5", "255.255.255.0", MAC)];
        let h = at("203.0.113.9", None);
        assert_eq!(card(&public, &h, h.ip), None);
        // a VPN that gave this computer the card's very address: which is which is not known
        let mut same = computer();
        same.push(iface("tun1", "192.168.1.20", "255.255.255.0", None));
        let h = at("192.168.1.33", None);
        assert_eq!(card(&same, &h, h.ip), None);
        assert_eq!(card(&[], &h, h.ip), None);
    }

    #[test]
    fn without_a_vpn_a_mote_that_is_off_is_not_waited_for_twice() {
        let all = computer();
        let c = card(&all, &at("192.168.1.33", None), ip("192.168.1.33")).unwrap();
        let own = Some(IpAddr::V4(c.ip()));
        assert!(!differs(&all[..1], &c, own));
        assert!(differs(&all[..1], &c, Some(ip("10.8.0.2").into())));
        assert!(differs(&all[..1], &c, None));
        assert!(differs(&all, &c, own), "a VPN is on");
    }

    /// Answers every connection with 200 and tells what it read.
    async fn server() -> (u16, std::sync::Arc<Mutex<Vec<String>>>) {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        let seen = std::sync::Arc::new(Mutex::new(vec![]));
        let to = seen.clone();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = l.accept().await {
                let mut b = [0; 2048];
                let n = s.read(&mut b).await.unwrap_or(0);
                let said = String::from_utf8_lossy(&b[..n]).into_owned();
                to.lock().unwrap().push(said);
                let ok = b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\nconnection: close\r\n\r\n";
                let _ = s.write_all(ok).await;
            }
        });
        (port, seen)
    }

    async fn go(scope: Scope, h: &Host) -> Result<u16, RelayErr> {
        let url = format!("http://{}:{}/x", h.ip, h.port);
        let r = send(scope, h, h.ip, |c| c.get(&url), || true).await;
        r.map(|r| r.status().as_u16())
    }

    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    #[tokio::test]
    async fn the_usual_way_first_and_the_card_when_it_leads_nowhere() {
        let (port, seen) = server().await;
        let h = host_at(port, [7; 32], "pbeside1");
        assert_eq!(way(&h), None);
        assert_eq!(go(Scope::TestLoopback, &h).await, Ok(200));
        assert_eq!(way(&h), Some("usual"));
        assert!(!memory().card_first(&h, h.ip, Instant::now()));
        assert_eq!(go(Scope::TestBeside, &h).await, Ok(200));
        assert_eq!(way(&h), Some("beside"));
        assert!(memory().card_first(&h, h.ip, Instant::now()));
        assert_eq!(go(Scope::TestBeside, &h).await, Ok(200));
        assert_eq!(seen.lock().unwrap().len(), 3, "once for each request");
        // no card any more: the usual way after all
        assert_eq!(go(Scope::TestLoopback, &h).await, Ok(200));
        assert_eq!(way(&h), Some("usual"));
    }

    #[tokio::test]
    async fn nobody_there_either_way_is_unreachable() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let h = host_at(l.local_addr().unwrap().port(), [7; 32], "pbeside2");
        drop(l);
        for scope in [Scope::TestLoopback, Scope::TestBeside] {
            assert_eq!(go(scope, &h).await, Err(RelayErr::Unreachable));
        }
        assert_eq!(way(&h), None);
        // it was reached beside, and is gone: the usual way is first again
        memory().note(&h, h.ip, true, Instant::now());
        assert_eq!(go(Scope::TestBeside, &h).await, Err(RelayErr::Unreachable));
        assert!(!memory().card_first(&h, h.ip, Instant::now()));
    }

    /// The lender was taken away, or the setting turned off, while the first try waited.
    #[tokio::test]
    async fn no_second_try_for_what_is_not_wanted_any_more() {
        let (port, seen) = server().await;
        let h = host_at(port, [7; 32], "pbeside3");
        let url = format!("http://{}:{port}/x", h.ip);
        let r = send(Scope::TestBeside, &h, h.ip, |c| c.get(&url), || false).await;
        assert!(matches!(r, Err(RelayErr::Unreachable)));
        // the card first, where there is none any more
        memory().note(&h, h.ip, true, Instant::now());
        let r = send(
            Scope::TestBeside,
            &h,
            h.ip,
            |c| c.get("http://127.0.0.1:1/x"),
            || false,
        )
        .await;
        assert!(matches!(r, Err(RelayErr::Unreachable)));
        assert!(seen.lock().unwrap().is_empty());
    }

    /// One that took the connection may have the request.
    #[tokio::test]
    async fn a_request_that_may_have_arrived_is_never_sent_again() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let bad = l.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((c, _)) = l.accept().await {
                drop(c);
            }
        });
        let made = std::sync::atomic::AtomicUsize::new(0);
        let make = |c: reqwest::Client| {
            made.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            c.get(format!("http://127.0.0.1:{bad}/x"))
        };
        let e = either(client().unwrap(), async { client().ok() }, make).await;
        assert!(!e.unwrap_err().is_connect());
        assert_eq!(made.into_inner(), 1);
    }

    #[test]
    fn the_card_goes_first_for_a_while_and_the_memory_stays_small() {
        let mut m = Memory(vec![]);
        let h = at("192.168.1.33", Some("100.64.0.9"));
        let (now, half) = (Instant::now(), CARD_FIRST / 2);
        assert!(m.note(&h, h.ip, true, now).is_some());
        assert_eq!(m.note(&h, h.ip, true, now + half), None, "said once");
        assert!(m.card_first(&h, h.ip, now + half));
        assert!(!m.card_first(&h, h.ip, now + CARD_FIRST), "not by use");
        assert!(!m.card_first(&h, ip("100.64.0.9"), now), "each address");
        // its other address, the usual way, was the last
        assert!(m.note(&h, ip("100.64.0.9"), false, now).is_some());
        assert_eq!(m.way(&h), Some("usual"));
        assert!(m.card_first(&h, h.ip, now));
        // another pair, or the same with a new address, starts again
        assert_eq!(m.way(&at("192.168.1.34", None)), None);
        for port in 0..=KEPT as u16 {
            let h = host_at(2000 + port, [7; 32], "p0000002");
            m.note(&h, h.ip, false, now);
        }
        assert_eq!((m.0.len(), m.way(&h)), (KEPT, None));
    }
}
