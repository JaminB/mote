// The plain look, on every system: which way would the system send a public address now? Sends nothing.
//
// It is asked of a socket of this process and not of the table of routes: a VPN program that sends some programs past
// its tunnel does it to their sockets, and the table does not show it.

use super::clock::{self, Moment};
use super::rules::{PROBES_V4, PROBES_V6};
use super::watch::{Adapter, Got, IfaceNow, Probe, Sample};
use std::collections::BTreeMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, UdpSocket};

/// Any. Connecting sends nothing, but a socket cannot be connected to port 0.
const PORT: u16 = 443;

/// `tie`: the chosen adapter, from `watch::to_tie`. `None`: this system does not say what adapters there are, or did
/// not this time, or has no clock. That is no look, and never one that found nothing. It is decided on at once as
/// `Verdict::Unclear`, and never leaves the last look in place.
///
/// It can hang as long as the system does, so not on a thread that others wait for.
pub fn look(tie: Option<&Adapter>) -> Option<Sample> {
    let at = clock::now()?;
    look_with(at, ifaces()?, tie)
}

fn look_with(at: Moment, ifaces: Vec<IfaceNow>, tie: Option<&Adapter>) -> Option<Sample> {
    // even a computer on no network has its loopback
    if ifaces.is_empty() {
        return None;
    }
    let all = PROBES_V4.map(IpAddr::V4).into_iter();
    let routes = all.chain(PROBES_V6.map(IpAddr::V6)).map(|to| Probe {
        to,
        got: plain(SocketAddr::new(to, PORT), &ifaces),
    });
    // IPv4 only: under a hold Mote sends no IPv6
    let tied = tie.into_iter().flat_map(|a| {
        PROBES_V4.map(|to| Probe {
            to: to.into(),
            got: tied(SocketAddr::new(to.into(), PORT), a, &ifaces),
        })
    });
    Some(Sample {
        at,
        routes: routes.collect(),
        tied: tied.collect(),
        ifaces,
    })
}

#[cfg(target_os = "linux")]
use super::sample_linux as system;
#[cfg(target_os = "macos")]
use super::sample_macos as system;
#[cfg(windows)]
use super::sample_windows as system;

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
pub fn ifaces() -> Option<Vec<IfaceNow>> {
    system::ifaces()
}

/// The name servers the system knows, with the number of the adapter each belongs to: 0 where it does not say.
pub fn name_servers() -> Vec<(u32, Ipv4Addr)> {
    #[cfg(windows)]
    return system::name_servers();
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    return super::sample_unix::name_servers()
        .into_iter()
        .map(|a| (0, a))
        .collect();
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    vec![]
}

/// Android lets no app read them.
#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
pub fn ifaces() -> Option<Vec<IfaceNow>> {
    None
}

fn plain(to: SocketAddr, ifaces: &[IfaceNow]) -> Got {
    let any: IpAddr = match to {
        SocketAddr::V4(_) => Ipv4Addr::UNSPECIFIED.into(),
        SocketAddr::V6(_) => Ipv6Addr::UNSPECIFIED.into(),
    };
    let local = UdpSocket::bind((any, 0)).and_then(|s| toward(&s, to));
    got(local, || route_index(to), ifaces)
}

/// A socket tied as the engine's are: to the adapter, and to its address.
fn tied(to: SocketAddr, a: &Adapter, ifaces: &[IfaceNow]) -> Got {
    // its number as it is now. One from an earlier look can be another adapter's by now
    let Some(now) = ifaces.iter().find(|i| i.who() == a.id) else {
        return Got::NoAnswer;
    };
    let local = UdpSocket::bind((a.v4, 0)).and_then(|s| {
        super::tie::tie(&s, &now.name, now.index)?;
        toward(&s, to)
    });
    got(local, || now.index, ifaces)
}

fn toward(s: &UdpSocket, to: SocketAddr) -> std::io::Result<IpAddr> {
    s.connect(to)?;
    Ok(s.local_addr()?.ip())
}

/// `index` counts only if that adapter has the address: else the socket went another way than the number says.
fn got(local: std::io::Result<IpAddr>, index: impl Fn() -> u32, ifaces: &[IfaceNow]) -> Got {
    let Ok(local) = local else {
        return Got::NoAnswer;
    };
    let index = index();
    let has = |i: &IfaceNow| match local {
        IpAddr::V4(a) => i.v4.contains(&a),
        IpAddr::V6(a) => i.v6.contains(&a),
    };
    let fits = ifaces.iter().any(|i| i.index == index && has(i));
    Got::Left {
        local,
        index: if fits { index } else { 0 },
    }
}

/// Which adapter the system's own table names, for two that have the same address. 0: not said. Only Windows is asked:
/// elsewhere two such adapters stay "cannot tell", which is closed.
fn route_index(_to: SocketAddr) -> u32 {
    #[cfg(windows)]
    return system::route_index(_to);
    #[cfg(not(windows))]
    0
}

/// Wakes when the system says that an adapter, an address or a route changed. It may miss one, so whoever waits also
/// looks every `WATCH_POLL`; and it may wake for nothing.
pub struct Changes {
    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    heard: Option<system::Changes>,
}

impl Changes {
    /// Within a tokio runtime. A system that refuses is one that never wakes.
    pub fn listen() -> Changes {
        Changes {
            #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
            heard: system::Changes::listen(),
        }
    }

    /// By its number, how often each adapter was taken away, however short. A rise for the chosen one since the look
    /// before is `Looks::went`: one that comes back between two looks with the same id, address and number looks as if
    /// it had never left, and the sockets of before are dead. Read it before the look. Only Windows tells.
    pub fn taken_away() -> BTreeMap<u32, u64> {
        #[cfg(windows)]
        return system::taken_away();
        #[cfg(not(windows))]
        BTreeMap::new()
    }

    /// One call may stand for many changes.
    pub async fn next(&mut self) {
        #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
        if let Some(h) = &mut self.heard {
            if h.next().await.is_some() {
                return;
            }
            self.heard = None;
        }
        std::future::pending().await
    }
}

#[cfg(test)]
mod tests {
    use super::super::watch::{AdapterId, Kind};
    use super::*;

    const HOME: Ipv4Addr = Ipv4Addr::LOCALHOST;

    fn iface(name: &str, index: u32, v4: Ipv4Addr) -> IfaceNow {
        IfaceNow {
            id: None,
            name: name.into(),
            descr: None,
            index,
            kind: Kind::Other,
            up: true,
            v4: vec![v4],
            v6: vec![],
        }
    }

    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    fn loopback() -> IfaceNow {
        let all = ifaces().expect("this system says what adapters there are");
        let mut its = all.into_iter().filter(|i| i.v4.contains(&HOME));
        its.next().expect("one of them is loopback")
    }

    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    #[test]
    fn a_look_lists_loopback() {
        let lo = loopback();
        assert!(lo.up && lo.index > 0 && !lo.name.is_empty(), "{lo:?}");
        assert_eq!(lo.kind, Kind::Other);
        let s = look(None).unwrap();
        assert!(s.ifaces.contains(&lo));
        assert!(s.tied.is_empty());
        let asked: Vec<_> = s.routes.iter().map(|p| p.to).collect();
        let v4 = PROBES_V4.map(IpAddr::V4).into_iter();
        let all: Vec<_> = v4.chain(PROBES_V6.map(IpAddr::V6)).collect();
        assert_eq!(asked, all, "one that got no answer is there too");
    }

    /// The tie as the engine's, tried with the one adapter every computer has.
    #[cfg(any(windows, target_os = "linux", target_os = "macos"))]
    #[test]
    fn a_tied_socket_leaves_by_its_adapter_or_not_at_all() {
        let lo = loopback();
        let all = [lo.clone()];
        let to = SocketAddr::from((HOME, PORT));
        let a = Adapter {
            id: lo.who(),
            v4: HOME,
            seen: 0,
        };
        let want = Got::Left {
            local: HOME.into(),
            index: lo.index,
        };
        assert_eq!(tied(to, &a, &all), want);
        // an address that is not this computer's
        let other = Adapter {
            v4: Ipv4Addr::new(192, 0, 2, 1),
            ..a.clone()
        };
        assert_eq!(tied(to, &other, &all), Got::NoAnswer);
        // an adapter that is gone by now
        let gone = Adapter {
            id: AdapterId {
                name: "none such".into(),
                ..a.id.clone()
            },
            ..a.clone()
        };
        assert_eq!(tied(to, &gone, &all), Got::NoAnswer);
        // a look has the tied ones for IPv4 only, answered or not
        let s = look(Some(&a)).unwrap();
        let asked: Vec<_> = s.tied.iter().map(|p| p.to).collect();
        assert_eq!(asked, PROBES_V4.map(IpAddr::V4));
    }

    #[test]
    fn a_look_sends_nothing() {
        let l = UdpSocket::bind((HOME, 0)).unwrap();
        l.set_nonblocking(true).unwrap();
        let to = l.local_addr().unwrap();
        for _ in 0..3 {
            let want = Got::Left {
                local: HOME.into(),
                index: 0,
            };
            assert_eq!(plain(to, &[]), want);
        }
        let e = l.recv_from(&mut [0; 16]).unwrap_err();
        assert_eq!(e.kind(), std::io::ErrorKind::WouldBlock);
        // and it could have heard: a datagram to this computer is there at once
        let s = UdpSocket::bind((HOME, 0)).unwrap();
        s.send_to(b"x", to).unwrap();
        l.set_nonblocking(false).unwrap();
        assert_eq!(l.recv_from(&mut [0; 16]).unwrap().0, 1);
        // no code of the look can send
        for code in [
            include_str!("sample_poll.rs"),
            include_str!("tie.rs"),
            include_str!("sample_windows.rs"),
            include_str!("sample_unix.rs"),
            include_str!("sample_linux.rs"),
            include_str!("sample_macos.rs"),
        ] {
            let code = code.split("#[cfg(test)]").next().unwrap();
            let lines = code.lines().map(|l| l.split("//").next().unwrap());
            let code = lines.collect::<Vec<_>>().join("\n");
            for word in ["send", "write"] {
                let mut words = code.split(|c: char| !c.is_alphanumeric() && c != '_');
                // that one is a counter's
                let calls = |w: &str| w.starts_with(word) && w != "send_modify";
                assert!(!words.any(calls), "{word}");
            }
        }
    }

    #[test]
    fn a_probe_that_cannot_connect_is_no_answer() {
        // a plain socket may not point at everybody; elsewhere the system says so only when something is sent
        if cfg!(target_os = "linux") {
            let all = SocketAddr::from((Ipv4Addr::BROADCAST, PORT));
            assert_eq!(plain(all, &[]), Got::NoAnswer);
        }
        let no = || Err(std::io::ErrorKind::NetworkUnreachable.into());
        assert_eq!(got(no(), || 7, &[iface("a", 7, HOME)]), Got::NoAnswer);
    }

    #[test]
    fn no_adapters_is_no_look() {
        let at = clock::now().unwrap();
        assert_eq!(look_with(at, vec![], None), None);
        let s = look_with(at, vec![iface("a", 7, HOME)], None).unwrap();
        assert_eq!(s.at, at);
    }

    #[test]
    fn a_number_counts_only_with_its_address() {
        let all = [
            iface("a", 7, HOME),
            iface("b", 8, Ipv4Addr::new(192, 0, 2, 1)),
        ];
        for (says, counts) in [(7, 7), (8, 0), (9, 0), (0, 0)] {
            let want = Got::Left {
                local: HOME.into(),
                index: counts,
            };
            assert_eq!(got(Ok(HOME.into()), || says, &all), want);
        }
    }

    #[tokio::test]
    async fn the_change_stream_ends_with_its_owner() {
        // whether the system says anything meanwhile is its own affair
        for _ in 0..3 {
            let t = tokio::spawn(async {
                let mut c = Changes::listen();
                loop {
                    c.next().await;
                }
            });
            tokio::task::yield_now().await;
            t.abort();
            assert!(t.await.unwrap_err().is_cancelled());
        }
    }
}
