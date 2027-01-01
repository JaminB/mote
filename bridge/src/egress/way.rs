// What holds now, made from the record and what the bridge can see, and who is held under it. Pure: no socket, no
// file, no clock. One bad sign closes; only all of them together open.

use super::record::{addr_allowed, By, Hold, Host, Loaded, Login, Proxy};
use super::rules;
use super::watch::{Adapter, AdapterId, Look, Turned, Verdict};
use crate::settings::Settings;
use std::net::{Ipv4Addr, SocketAddr};

/// The one way out for all that is held. No `Debug`: a proxy's login may be in it.
#[derive(Clone, PartialEq, Eq)]
pub enum Way {
    /// Nothing was asked for.
    Direct,
    /// Only through this adapter.
    Bound(Adapter),
    /// And who chose it, beside what is dialled: the engine cares for that alone, and does not start anew for the other.
    Proxied(ProxyUse, By),
    Closed(Why),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    /// The owner's stop.
    Stopped,
    /// The record cannot be read, is newer than this bridge, or is gone while its witness stands.
    Unreadable,
    /// A new installation: how torrents connect is still to be chosen.
    Choose,
    /// Nothing certain yet: no look, an old one, or not enough of them in agreement.
    Starting,
    VpnGone,
    /// It is there, but the system sends another way.
    VpnAside,
    /// Another program sent one of Mote's connections past it. It stays closed until it was gone, or the owner goes on; from
    /// the second time on until the owner does.
    VpnTurned,
    /// Another connection has the same address.
    VpnTwice,
    /// It is back in a form the live sockets cannot take; a restart is due.
    Retie,
    /// A VPN hold on a system that cannot tie a socket.
    Unsupported,
    ProxyDown,
    ProxyRefused,
    ProxyTampered,
}

impl Why {
    /// For the page (`js/gate.js`).
    pub fn word(&self) -> &'static str {
        match self {
            Why::Stopped => "stopped",
            Why::Unreadable => "unreadable",
            Why::Choose => "choose",
            Why::Starting => "starting",
            Why::VpnGone => "vpn-gone",
            Why::VpnAside => "vpn-aside",
            Why::VpnTurned => "vpn-turned",
            Why::VpnTwice => "vpn-twice",
            Why::Retie => "retie",
            Why::Unsupported => "unsupported",
            Why::ProxyDown => "proxy-down",
            Why::ProxyRefused => "proxy-refused",
            Why::ProxyTampered => "proxy-tampered",
        }
    }
}

/// A way and its number, which goes up at every change.
#[derive(Clone, PartialEq, Eq)]
pub struct Pass {
    pub n: u64,
    pub way: Way,
}

/// The proxy as it is dialled: by address, never by a name that something else would look up once more.
#[derive(Clone, PartialEq, Eq)]
pub struct ProxyUse {
    pub addr: SocketAddr,
    pub login: Option<Login>,
}

// ---- the decision ----

/// What this system and this build can do.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Can {
    /// Tie a socket to an adapter.
    pub tie: bool,
}

/// What the proxy watch and the tampering check found for the proxy that is in the record **now**. At every change
/// of the record it starts again at `Unproven`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProxyNow {
    Unproven,
    /// It answered at this address, took the login and was not caught.
    Ok(SocketAddr),
    Down,
    Refused,
    /// One of the two sites says that it changed what went through it.
    Suspect,
    Tampered,
}

/// What the VPN's own program says, where it is asked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Asked {
    Nothing,
    /// Opens nothing: only a second sign beside the look, which alone counts.
    Connected,
    NotConnected,
}

#[derive(Clone, Copy)]
pub struct Facts<'a> {
    pub record: &'a Loaded,
    pub can: Can,
    /// The way that holds now.
    pub was: &'a Way,
    /// No look of this run has been decided on yet.
    pub first: bool,
    pub look: Option<Look<'a>>,
    pub proxy: ProxyNow,
    pub asked: Asked,
    /// The live session's sockets can carry the tie this look asks for.
    pub fits: bool,
}

/// The first line that fits, as in the plan's table.
pub fn decide(f: &Facts) -> Way {
    let record = match f.record {
        Loaded::None => return Way::Direct,
        Loaded::Unreadable(_) => return Way::Closed(Why::Unreadable),
        Loaded::Set(r) => r,
    };
    if record.stop {
        return Way::Closed(Why::Stopped);
    }
    if record.ask {
        return Way::Closed(Why::Choose);
    }
    match &record.hold {
        // nothing else is read here: whoever asked for nothing waits for nothing
        Hold::Off => Way::Direct,
        Hold::Vpn(id) => match through(id, f) {
            Ok(a) => Way::Bound(a.clone()),
            Err(why) => Way::Closed(why),
        },
        Hold::Proxy(p) => match dialled(p, f.proxy) {
            Ok(to) => Way::Proxied(to, p.by.clone()),
            Err(why) => Way::Closed(why),
        },
    }
}

fn through<'a>(id: &AdapterId, f: &Facts<'a>) -> Result<&'a Adapter, Why> {
    if !f.can.tie {
        return Err(Why::Unsupported);
    }
    let look = f.look.ok_or(Why::Starting)?;
    // made for the VPN that was held to before. The adapter it found cannot tell: one made anew may have another id
    if look.chosen != id {
        return Err(Why::Starting);
    }
    if look.age_ms > ms(rules::FRESH) {
        return Err(Why::Starting);
    }
    if f.asked == Asked::NotConnected {
        return Err(Why::VpnGone);
    }
    // also while it is gone: nobody may think that it goes on by itself when it is back
    if look.turned == Some(Turned::Again) {
        return Err(Why::VpnTurned);
    }
    let a = match look.verdict {
        Verdict::Gone => return Err(Why::VpnGone),
        // before all that a look can say: it sees none of that
        _ if look.turned.is_some() => return Err(Why::VpnTurned),
        Verdict::Through(a) => a,
        Verdict::Aside { .. } => return Err(Why::VpnAside),
        Verdict::Twice => return Err(Why::VpnTwice),
        Verdict::Unclear => return Err(Why::Starting),
    };
    if !f.fits {
        return Err(Why::Retie);
    }
    // the first look of a run waits for nothing: no way was open that could have flickered
    let same = matches!(f.was, Way::Bound(b) if b == a);
    if f.first || same || look.good_ms >= ms(rules::SETTLE) {
        return Ok(a);
    }
    Err(Why::Starting)
}

fn dialled(p: &Proxy, now: ProxyNow) -> Result<ProxyUse, Why> {
    if p.tampered.is_some() {
        return Err(Why::ProxyTampered);
    }
    match now {
        ProxyNow::Tampered | ProxyNow::Suspect => Err(Why::ProxyTampered),
        ProxyNow::Refused => Err(Why::ProxyRefused),
        ProxyNow::Down => Err(Why::ProxyDown),
        ProxyNow::Unproven => Err(Why::Starting),
        // a proof of the proxy before this one proves nothing, and would get this one's login
        ProxyNow::Ok(addr) if !leads(p, addr) => Err(Why::Starting),
        ProxyNow::Ok(addr) => Ok(ProxyUse {
            addr,
            login: p.login.clone(),
        }),
    }
}

/// Can `addr` be this proxy's? Of a name only the port and the sort of address can be told.
fn leads(p: &Proxy, addr: SocketAddr) -> bool {
    let named = match p.host {
        Host::V4(a) => addr.ip() == a,
        Host::Name(_) => true,
    };
    named && addr.port() == p.port && addr_allowed(addr, &p.by, &[])
}

fn ms(d: std::time::Duration) -> u64 {
    d.as_millis() as u64
}

// ---- who is held ----

/// The rules of `rules.rs` that `policy` and `engine_opts` read, so that a test can turn each.
#[derive(Clone, Copy)]
struct Rules {
    upkeep_held: bool,
    plugins_held: bool,
    choose_holds_plugins: bool,
    own_motes_held: bool,
    stop_holds_upkeep: bool,
    bound_v6: bool,
    bound_listen: bool,
    bound_lsd: bool,
    notes_by_vpn_alone: bool,
}

const RULES: Rules = Rules {
    upkeep_held: rules::UPKEEP_HELD,
    plugins_held: rules::PLUGINS_HELD,
    choose_holds_plugins: rules::CHOOSE_HOLDS_PLUGINS,
    own_motes_held: rules::OWN_MOTES_HELD,
    stop_holds_upkeep: rules::STOP_HOLDS_UPKEEP,
    bound_v6: rules::BOUND_V6,
    bound_listen: rules::BOUND_LISTEN,
    bound_lsd: rules::BOUND_LSD,
    notes_by_vpn_alone: rules::NOTES_BY_VPN_ALONE,
};

/// Whose traffic it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Purpose {
    Torrent,
    Plugin,
    /// A network beside BitTorrent (#293). Held like torrents.
    Net,
    /// The notes between linked Motes in the DHT (#422).
    Note,
    /// The owner's other Motes, devices at home, the remotes.
    Own,
    /// The bridge's update and the daily tracker list.
    Upkeep,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
    /// As without a gate.
    Plain,
    /// By the way that holds, tied or through the proxy.
    Through,
    /// Open, but not for this traffic.
    Not,
    Refuse(Why),
}

/// The whole rule of who is held.
pub fn policy(who: Purpose, way: &Way) -> Route {
    policy_by(&RULES, who, way)
}

fn policy_by(r: &Rules, who: Purpose, way: &Way) -> Route {
    let held = match who {
        Purpose::Torrent | Purpose::Net | Purpose::Note => true,
        Purpose::Plugin => {
            r.plugins_held && (r.choose_holds_plugins || *way != Way::Closed(Why::Choose))
        }
        Purpose::Own => r.own_motes_held,
        Purpose::Upkeep => {
            r.upkeep_held || (r.stop_holds_upkeep && *way == Way::Closed(Why::Stopped))
        }
    };
    match way {
        Way::Direct if who == Purpose::Note && r.notes_by_vpn_alone => Route::Not,
        // it carries no UDP
        Way::Proxied(..) if who == Purpose::Note => Route::Not,
        Way::Direct => Route::Plain,
        _ if !held => Route::Plain,
        // whoever runs a free proxy could read a login there and change the files. For every network, whatever it says of
        // itself, until the owner decides otherwise
        Way::Proxied(_, By::Plugin(_)) if who == Purpose::Net => Route::Not,
        Way::Bound(_) | Way::Proxied(..) => Route::Through,
        Way::Closed(why) => Route::Refuse(*why),
    }
}

// ---- what the engine is made with ----

/// What the engine's sockets are tied to, as its handle takes it. A socket sends only while the handle has the very
/// tie it was made with.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Tie {
    /// Any adapter.
    None,
    /// A hold whose way is not known: never sends, open or shut.
    Pending,
    /// This adapter and its own address.
    Device {
        name: String,
        v4: Ipv4Addr,
        seen: u64,
    },
}

impl Tie {
    pub fn to(a: &Adapter) -> Tie {
        Tie::Device {
            name: a.id.name.clone(),
            v4: a.v4,
            seen: a.seen,
        }
    }
}

#[derive(Clone, PartialEq, Eq)]
pub struct EngineOpts {
    /// `false`: the handle is made shut, tied as `tie` says.
    pub open: bool,
    pub tie: Tie,
    pub proxy: Option<ProxyUse>,
    pub dht: bool,
    pub lsd: bool,
    pub listen: bool,
    pub udp_trackers: bool,
    pub ipv4_only: bool,
}

/// How a session is made that starts under this way. A closed one is made as its hold wants it, so that it can be
/// opened later. `look`: the chosen adapter, when a look found it. `pin`: the address of a proxy with a name.
///
/// `way` must come from `decide` with this same `hold`: of two VPNs nothing here can tell which one an adapter is. A
/// way of another sort than the hold stays shut: between the two something has changed.
pub fn engine_opts(
    way: &Way,
    hold: &Hold,
    look: Option<&Adapter>,
    pin: Option<SocketAddr>,
    s: &Settings,
) -> EngineOpts {
    engine_opts_by(&RULES, way, hold, look, pin, s)
}

fn engine_opts_by(
    r: &Rules,
    way: &Way,
    hold: &Hold,
    look: Option<&Adapter>,
    pin: Option<SocketAddr>,
    s: &Settings,
) -> EngineOpts {
    let none = EngineOpts {
        open: false,
        tie: Tie::Pending,
        proxy: None,
        dht: false,
        lsd: false,
        listen: false,
        udp_trackers: false,
        ipv4_only: true,
    };
    if *way == Way::Closed(Why::Unreadable) {
        return none;
    }
    match hold {
        Hold::Off => EngineOpts {
            open: *way == Way::Direct,
            tie: Tie::None,
            proxy: None,
            dht: s.dht,
            lsd: s.local_discovery,
            listen: s.incoming,
            udp_trackers: true,
            ipv4_only: false,
        },
        Hold::Vpn(_) => {
            let (open, on) = match way {
                Way::Bound(a) => (true, Some(a)),
                _ => (false, look),
            };
            EngineOpts {
                open,
                tie: on.map_or(Tie::Pending, Tie::to),
                proxy: None,
                dht: s.dht,
                lsd: r.bound_lsd && s.local_discovery,
                listen: r.bound_listen && s.incoming,
                udp_trackers: true,
                ipv4_only: !r.bound_v6,
            }
        }
        Hold::Proxy(p) => {
            let pin = match p.host {
                Host::V4(a) => Some(SocketAddr::from((a, p.port))),
                Host::Name(_) => pin,
            };
            let (open, to) = match way {
                Way::Proxied(to, _) => (true, Some(to.clone())),
                _ => {
                    let addr = pin.filter(|a| leads(p, *a));
                    let login = p.login.clone();
                    (false, addr.map(|addr| ProxyUse { addr, login }))
                }
            };
            EngineOpts {
                open,
                // a session made without its proxy would go direct once it is opened, so it never sends
                tie: if to.is_some() {
                    Tie::None
                } else {
                    Tie::Pending
                },
                proxy: to,
                ipv4_only: false,
                ..none
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::record::{login_ok, Bad, By, Record};
    use super::super::watch::Kind;
    use super::*;
    use std::sync::LazyLock;

    const CAN: Can = Can { tie: true };
    const FRESH: u64 = rules::FRESH.as_millis() as u64;
    const SETTLE: u64 = rules::SETTLE.as_millis() as u64;

    fn adapter(id: &str, name: &str, last: u8, seen: u64) -> Adapter {
        Adapter {
            id: AdapterId {
                id: Some(id.into()),
                name: name.into(),
                descr: None,
                kind: Kind::Tunnel,
            },
            v4: Ipv4Addr::new(10, 0, 0, last),
            seen,
        }
    }

    fn a() -> Adapter {
        adapter("{1}", "Example VPN", 2, 1)
    }

    /// `a` in every way it can come back as another one.
    fn others() -> [Adapter; 4] {
        [
            adapter("{2}", "Example VPN", 2, 1),
            adapter("{1}", "Other VPN", 2, 1),
            adapter("{1}", "Example VPN", 3, 1),
            adapter("{1}", "Example VPN", 2, 2),
        ]
    }

    fn set(stop: bool, hold: Hold) -> Loaded {
        Loaded::Set(Record {
            stop,
            hold,
            ask: false,
        })
    }

    /// A new installation.
    fn asked(stop: bool) -> Loaded {
        Loaded::Set(Record {
            stop,
            hold: Hold::Off,
            ask: true,
        })
    }

    fn vpn() -> Hold {
        Hold::Vpn(a().id)
    }

    fn at(s: &str) -> SocketAddr {
        s.parse().unwrap()
    }

    fn proxy(host: Host, by: By, tampered: Option<u64>) -> Hold {
        Hold::Proxy(Proxy {
            host,
            port: 1080,
            login: login_ok("Ww-user-3", "Ww-pass-3"),
            by,
            tampered,
            suspect: None,
        })
    }

    fn home() -> Hold {
        proxy(Host::V4(Ipv4Addr::LOCALHOST), By::Owner, None)
    }

    fn named(by: By) -> Hold {
        proxy(Host::Name("proxy.example".into()), by, None)
    }

    fn used(addr: &str) -> ProxyUse {
        ProxyUse {
            addr: at(addr),
            login: login_ok("Ww-user-3", "Ww-pass-3"),
        }
    }

    fn word(w: &Way) -> String {
        match w {
            Way::Direct => "Direct".into(),
            Way::Bound(a) => format!("Bound {a:?}"),
            Way::Proxied(p, by) => format!("Proxied {} {by:?}", p.addr),
            Way::Closed(w) => format!("Closed {w:?}"),
        }
    }

    fn is(f: &Facts, want: Way, case: &str) {
        let got = decide(f);
        assert!(got == want, "{case}: {}", word(&got));
    }

    static CHOSEN: LazyLock<AdapterId> = LazyLock::new(|| a().id);
    static OTHER: LazyLock<AdapterId> = LazyLock::new(|| others()[0].id.clone());

    fn through_look(v: &Verdict, age_ms: u64, good_ms: u64) -> Option<Look<'_>> {
        Some(Look {
            chosen: &CHOSEN,
            verdict: v,
            age_ms,
            good_ms,
            turned: None,
        })
    }

    /// Every line of the plan's table, and beside it what must not fit it.
    #[test]
    fn decide_table() {
        use Why::*;
        let shut = Way::Closed(Starting);
        let t = Verdict::Through(a());
        let hold = set(false, vpn());
        let good = Facts {
            record: &hold,
            can: CAN,
            was: &shut,
            first: false,
            look: through_look(&t, 0, SETTLE),
            proxy: ProxyNow::Unproven,
            asked: Asked::Nothing,
            fits: true,
        };
        let closed = |f: Facts, why, case| is(&f, Way::Closed(why), case);
        let bound = |f: Facts, case| is(&f, Way::Bound(a()), case);
        let direct = |f: Facts, case| is(&f, Way::Direct, case);

        direct(
            Facts {
                record: &Loaded::None,
                ..good
            },
            "1",
        );
        for b in [Bad::NotARecord, Bad::ReadFailed, Bad::Newer, Bad::Lost] {
            closed(
                Facts {
                    record: &Loaded::Unreadable(b),
                    ..good
                },
                Unreadable,
                "2",
            );
        }
        for h in [Hold::Off, vpn(), home()] {
            closed(
                Facts {
                    record: &set(true, h),
                    ..good
                },
                Stopped,
                "3",
            );
        }
        direct(
            Facts {
                record: &set(false, Hold::Off),
                ..good
            },
            "4",
        );
        closed(
            Facts {
                can: Can { tie: false },
                ..good
            },
            Unsupported,
            "5",
        );
        bound(good, "5, beside it");
        closed(Facts { look: None, ..good }, Starting, "6");
        let old = through_look(&t, FRESH + 1, SETTLE);
        closed(Facts { look: old, ..good }, Starting, "6");
        bound(
            Facts {
                look: through_look(&t, FRESH, SETTLE),
                ..good
            },
            "6, beside it",
        );
        closed(
            Facts {
                asked: Asked::NotConnected,
                ..good
            },
            VpnGone,
            "7",
        );
        bound(
            Facts {
                asked: Asked::Connected,
                ..good
            },
            "7, beside it",
        );
        for (v, why) in [
            (Verdict::Gone, VpnGone),
            (Verdict::Aside { by: None }, VpnAside),
            (
                Verdict::Aside {
                    by: Some("Wi-Fi".into()),
                },
                VpnAside,
            ),
            (Verdict::Twice, VpnTwice),
            (Verdict::Unclear, Starting),
        ] {
            closed(
                Facts {
                    look: through_look(&v, 0, SETTLE),
                    first: true,
                    ..good
                },
                why,
                "8",
            );
        }
        closed(
            Facts {
                fits: false,
                first: true,
                ..good
            },
            Retie,
            "9",
        );
        let new = through_look(&t, 0, 0);
        bound(
            Facts {
                look: new,
                first: true,
                ..good
            },
            "10",
        );
        closed(Facts { look: new, ..good }, Starting, "10, beside it");
        let was = Way::Bound(a());
        bound(
            Facts {
                look: new,
                was: &was,
                ..good
            },
            "11",
        );
        bound(good, "12");
        closed(
            Facts {
                look: through_look(&t, 0, SETTLE - 1),
                ..good
            },
            Starting,
            "13",
        );

        let p = |r: &Loaded, proxy, want: Way, case| {
            is(
                &Facts {
                    record: r,
                    proxy,
                    ..good
                },
                want,
                case,
            )
        };
        let ok = ProxyNow::Ok(at("127.0.0.1:1080"));
        let (clean, caught) = (
            set(false, home()),
            set(
                false,
                proxy(Host::V4(Ipv4Addr::LOCALHOST), By::Owner, Some(9)),
            ),
        );
        p(&caught, ok, Way::Closed(ProxyTampered), "14");
        p(&clean, ProxyNow::Tampered, Way::Closed(ProxyTampered), "14");
        p(&clean, ProxyNow::Suspect, Way::Closed(ProxyTampered), "15");
        p(&clean, ProxyNow::Refused, Way::Closed(ProxyRefused), "16");
        p(&clean, ProxyNow::Down, Way::Closed(ProxyDown), "16");
        p(&clean, ProxyNow::Unproven, Way::Closed(Starting), "16");
        p(
            &clean,
            ok,
            Way::Proxied(used("127.0.0.1:1080"), By::Owner),
            "17",
        );
    }

    /// All facts there are, in every combination.
    fn walk(mut see: impl FnMut(&Facts)) -> usize {
        let holds = [
            Hold::Off,
            vpn(),
            home(),
            named(By::Owner),
            named(By::Plugin("org.example.x".into())),
            proxy(Host::Name("proxy.example".into()), By::Owner, Some(1)),
        ];
        let mut records = vec![Loaded::None];
        records.extend(
            [Bad::NotARecord, Bad::ReadFailed, Bad::Newer, Bad::Lost].map(Loaded::Unreadable),
        );
        for h in holds {
            records.extend([set(false, h.clone()), set(true, h)]);
        }
        records.extend([asked(false), asked(true)]);
        let mut ways = vec![
            Way::Direct,
            Way::Bound(a()),
            Way::Proxied(used("127.0.0.1:1080"), By::Owner),
        ];
        ways.extend(others().map(Way::Bound));
        ways.extend([Why::Starting, Why::VpnGone, Why::Stopped].map(Way::Closed));
        let mut verdicts = vec![
            Verdict::Through(a()),
            Verdict::Gone,
            Verdict::Aside { by: None },
            Verdict::Twice,
            Verdict::Unclear,
        ];
        verdicts.extend(others().map(Verdict::Through));
        let mut looks = vec![None];
        for v in &verdicts {
            for age in [0, FRESH, FRESH + 1, u64::MAX] {
                for good in [0, SETTLE - 1, SETTLE, u64::MAX] {
                    let look = through_look(v, age, good);
                    let chosen = &*OTHER;
                    looks.extend([look, look.map(|l| Look { chosen, ..l })]);
                    for t in [Turned::Once, Turned::Again] {
                        looks.push(look.map(|l| Look {
                            turned: Some(t),
                            ..l
                        }));
                    }
                }
            }
        }
        let proxies = [
            ProxyNow::Unproven,
            ProxyNow::Down,
            ProxyNow::Refused,
            ProxyNow::Suspect,
            ProxyNow::Tampered,
            ProxyNow::Ok(at("127.0.0.1:1080")),
            ProxyNow::Ok(at("127.0.0.1:1081")),
            ProxyNow::Ok(at("8.8.8.8:1080")),
        ];
        let mut n = 0;
        for record in &records {
            for was in &ways {
                for look in &looks {
                    for proxy in proxies {
                        for asked in [Asked::Nothing, Asked::Connected, Asked::NotConnected] {
                            for bits in 0..8 {
                                n += 1;
                                see(&Facts {
                                    record,
                                    can: Can { tie: bits & 1 == 0 },
                                    was,
                                    first: bits & 2 == 0,
                                    look: *look,
                                    proxy,
                                    asked,
                                    fits: bits & 4 == 0,
                                });
                            }
                        }
                    }
                }
            }
        }
        n
    }

    /// Whatever else is true, also right after a hold was set on a direct way: it opens only to what was asked for,
    /// and only when each sign is there.
    #[test]
    fn no_hold_ever_decides_direct() {
        let mut open = [0; 3];
        let n = walk(|f| {
            let got = decide(f);
            let hold = match f.record {
                Loaded::None => &Hold::Off,
                Loaded::Unreadable(_) => return assert!(got == Way::Closed(Why::Unreadable)),
                Loaded::Set(r) if r.stop => return assert!(got == Way::Closed(Why::Stopped)),
                Loaded::Set(r) if r.ask => return assert!(got == Way::Closed(Why::Choose)),
                Loaded::Set(r) => &r.hold,
            };
            match (&got, hold) {
                (Way::Direct, Hold::Off) => open[0] += 1,
                (Way::Bound(b), Hold::Vpn(id)) => {
                    let l = f.look.expect("a look");
                    assert!(l.chosen == id);
                    assert!(matches!(l.verdict, Verdict::Through(x) if x == b));
                    assert!(f.can.tie && f.fits && f.asked != Asked::NotConnected);
                    assert!(l.age_ms <= FRESH && l.turned.is_none());
                    assert!(f.first || l.good_ms >= SETTLE || *f.was == got);
                    open[1] += 1;
                }
                (Way::Proxied(to, by), Hold::Proxy(p)) => {
                    assert!(*by == p.by);
                    assert!(f.proxy == ProxyNow::Ok(to.addr));
                    assert!(to.addr.port() == p.port && p.tampered.is_none());
                    assert!(p.by == By::Owner || to.addr == at("8.8.8.8:1080"));
                    assert!(
                        p.host != Host::V4(Ipv4Addr::LOCALHOST) || to.addr == at("127.0.0.1:1080")
                    );
                    assert!(to.login == p.login);
                    open[2] += 1;
                }
                (Way::Closed(_), Hold::Vpn(_) | Hold::Proxy(_)) => {}
                _ => panic!("{} under another hold", word(&got)),
            }
        });
        assert!(n > 400_000 && open.iter().all(|o| *o > 100), "{n} {open:?}");
    }

    /// The owner held to `a` until now, and its look is still fresh.
    #[test]
    fn a_look_for_another_vpn_opens_nothing() {
        let t = Verdict::Through(a());
        for was in [Way::Bound(a()), Way::Closed(Why::Starting)] {
            for first in [true, false] {
                let go = |hold: &AdapterId, want: Way| {
                    let f = Facts {
                        record: &set(false, Hold::Vpn(hold.clone())),
                        can: CAN,
                        was: &was,
                        first,
                        look: through_look(&t, 0, u64::MAX),
                        proxy: ProxyNow::Unproven,
                        asked: Asked::Nothing,
                        fits: true,
                    };
                    is(&f, want, "switched");
                };
                go(&OTHER, Way::Closed(Why::Starting));
                go(&CHOSEN, Way::Bound(a()));
            }
        }
    }

    #[test]
    fn loaded_none_is_direct() {
        // and so is a record that holds nothing, with whatever look, proxy and way before: `off_never_waits`
        walk(|f| {
            let off =
                matches!(f.record, Loaded::Set(r) if !r.stop && !r.ask && r.hold == Hold::Off);
            if off || *f.record == Loaded::None {
                assert!(decide(f) == Way::Direct);
            }
        });
    }

    #[test]
    fn closing_needs_one_sign_opening_all() {
        let t = Verdict::Through(a());
        let (hold, was) = (set(false, vpn()), Way::Bound(a()));
        let open = Facts {
            record: &hold,
            can: CAN,
            was: &was,
            first: false,
            look: through_look(&t, 0, u64::MAX),
            proxy: ProxyNow::Unproven,
            asked: Asked::Connected,
            fits: true,
        };
        is(&open, Way::Bound(a()), "all signs");
        let gone = Verdict::Gone;
        for one in [
            Facts {
                record: &set(true, vpn()),
                ..open
            },
            Facts {
                record: &Loaded::Unreadable(Bad::ReadFailed),
                ..open
            },
            Facts {
                can: Can { tie: false },
                ..open
            },
            Facts { look: None, ..open },
            Facts {
                look: through_look(&t, FRESH + 1, u64::MAX),
                ..open
            },
            Facts {
                look: through_look(&gone, 0, u64::MAX),
                ..open
            },
            Facts {
                asked: Asked::NotConnected,
                ..open
            },
            Facts {
                fits: false,
                ..open
            },
        ] {
            assert!(matches!(decide(&one), Way::Closed(_)));
        }
    }

    #[test]
    fn within_settle_only_the_same_bound_stays() {
        let hold = set(false, vpn());
        let go = |was: &Way, now: Adapter, good| {
            decide(&Facts {
                record: &hold,
                can: CAN,
                was,
                first: false,
                look: through_look(&Verdict::Through(now), 0, good),
                proxy: ProxyNow::Unproven,
                asked: Asked::Nothing,
                fits: true,
            })
        };
        let was = Way::Bound(a());
        assert!(go(&was, a(), 0) == was);
        for o in others() {
            assert!(
                go(&was, o.clone(), 0) == Way::Closed(Why::Starting),
                "{o:?}"
            );
            assert!(go(&was, o.clone(), SETTLE) == Way::Bound(o));
        }
        // after any close, and from another way
        for was in [
            Way::Closed(Why::VpnGone),
            Way::Closed(Why::Starting),
            Way::Closed(Why::Stopped),
            Way::Direct,
            Way::Proxied(used("127.0.0.1:1080"), By::Owner),
        ] {
            assert!(go(&was, a(), SETTLE - 1) == Way::Closed(Why::Starting));
            assert!(go(&was, a(), SETTLE) == Way::Bound(a()));
        }
    }

    /// The gate still has the proof of the proxy that was set before.
    #[test]
    fn another_proxys_proof_opens_nothing() {
        let go = |hold: Hold, addr: &str| {
            let was = Way::Direct;
            let got = decide(&Facts {
                record: &set(false, hold),
                can: CAN,
                was: &was,
                first: true,
                look: None,
                proxy: ProxyNow::Ok(at(addr)),
                asked: Asked::Nothing,
                fits: true,
            });
            assert!(matches!(got, Way::Proxied(..)) || got == Way::Closed(Why::Starting));
            matches!(got, Way::Proxied(..))
        };
        let plugin = || By::Plugin("org.example.x".into());
        assert!(go(home(), "127.0.0.1:1080"));
        assert!(!go(home(), "127.0.0.2:1080"));
        assert!(!go(home(), "127.0.0.1:1081"));
        assert!(go(named(By::Owner), "192.168.0.9:1080"));
        assert!(!go(named(By::Owner), "169.254.0.9:1080"));
        assert!(go(named(plugin()), "8.8.8.8:1080"));
        assert!(!go(named(plugin()), "192.168.0.9:1080"));
        assert!(!go(named(plugin()), "8.8.8.8:1081"));
    }

    const WHO: [Purpose; 6] = [
        Purpose::Torrent,
        Purpose::Net,
        Purpose::Note,
        Purpose::Plugin,
        Purpose::Own,
        Purpose::Upkeep,
    ];

    #[test]
    fn choose_refuses_torrents_and_nets_not_plugins() {
        let choose = Way::Closed(Why::Choose);
        let held = Route::Refuse(Why::Choose);
        for who in WHO {
            let peers = matches!(who, Purpose::Torrent | Purpose::Net | Purpose::Note);
            let want = if peers { held } else { Route::Plain };
            assert_eq!(policy(who, &choose), want, "{who:?}");
        }
        let turned = Rules {
            choose_holds_plugins: true,
            ..RULES
        };
        assert_eq!(policy_by(&turned, Purpose::Plugin, &choose), held);
    }

    #[test]
    fn a_proxy_that_a_plugin_found_carries_no_network() {
        let by = |by| Way::Proxied(used("8.8.8.8:1080"), by);
        let theirs = by(By::Plugin("some.plugin".into()));
        for who in WHO {
            let want = match who {
                Purpose::Net | Purpose::Note => Route::Not,
                Purpose::Torrent | Purpose::Plugin => Route::Through,
                Purpose::Own | Purpose::Upkeep => Route::Plain,
            };
            assert_eq!(policy(who, &theirs), want, "{who:?}");
        }
        assert_eq!(policy(Purpose::Net, &by(By::Owner)), Route::Through);
        assert!(
            by(By::Owner) != theirs,
            "another way, so what was open ends"
        );
    }

    /// Made as one that nothing holds, so that "go on without" opens it as it is.
    #[test]
    fn a_session_before_the_choice_is_shut() {
        let (choose, s) = (Way::Closed(Why::Choose), Settings::default());
        let shut = engine_opts(&choose, &Hold::Off, None, None, &s);
        assert!(!shut.open);
        let open = engine_opts(&Way::Direct, &Hold::Off, None, None, &s);
        assert!(open == EngineOpts { open: true, ..shut });
    }

    #[test]
    fn policy_table() {
        use Route::*;
        let bound = Way::Bound(a());
        let proxied = Way::Proxied(used("127.0.0.1:1080"), By::Owner);
        let (gone, stop) = (Way::Closed(Why::VpnGone), Way::Closed(Why::Stopped));
        let ways = [&Way::Direct, &bound, &proxied, &gone, &stop];
        let held = [
            Plain,
            Through,
            Through,
            Refuse(Why::VpnGone),
            Refuse(Why::Stopped),
        ];
        let free = [Plain; 5];
        let note = [Not, Through, Not, held[3], held[4]];
        let row = |r: &Rules, who| ways.map(|w| policy_by(r, who, w));
        for who in WHO {
            let want = match who {
                Purpose::Own | Purpose::Upkeep => free,
                Purpose::Note => note,
                _ => held,
            };
            assert_eq!(ways.map(|w| policy(who, w)), want, "{who:?}");
        }
        // each rule turned moves its own row and no other
        let turned = |r: Rules, moved: Purpose, want: [Route; 5]| {
            for who in WHO {
                let now = if who == moved { want } else { row(&RULES, who) };
                assert_eq!(row(&r, who), now, "{who:?} with {moved:?} turned");
            }
        };
        turned(
            Rules {
                upkeep_held: true,
                ..RULES
            },
            Purpose::Upkeep,
            held,
        );
        turned(
            Rules {
                own_motes_held: true,
                ..RULES
            },
            Purpose::Own,
            held,
        );
        turned(
            Rules {
                plugins_held: false,
                ..RULES
            },
            Purpose::Plugin,
            free,
        );
        let usual_too = [Plain, Through, Not, held[3], held[4]];
        turned(
            Rules {
                notes_by_vpn_alone: false,
                ..RULES
            },
            Purpose::Note,
            usual_too,
        );
        let only_stop = [Plain, Plain, Plain, Plain, Refuse(Why::Stopped)];
        turned(
            Rules {
                stop_holds_upkeep: true,
                ..RULES
            },
            Purpose::Upkeep,
            only_stop,
        );
    }

    /// Everything on that a setting can turn on, or everything off.
    fn settings(on: bool) -> Settings {
        Settings {
            dht: on,
            local_discovery: on,
            incoming: on,
            ..Settings::default()
        }
    }

    /// Short: open, tie, proxy, and the switches that are on.
    fn show(o: &EngineOpts) -> String {
        let mut s = String::from(if o.open { "open" } else { "shut" });
        match &o.tie {
            Tie::None => {}
            Tie::Pending => s += " pending",
            Tie::Device { name, v4, seen } => s += &format!(" [{name} {v4} {seen}]"),
        }
        if let Some(p) = &o.proxy {
            s += &format!(" by {}", p.addr);
        }
        for (on, w) in [
            (o.dht, " dht"),
            (o.lsd, " lsd"),
            (o.listen, " listen"),
            (o.udp_trackers, " udp"),
            (o.ipv4_only, " v4"),
        ] {
            s += if on { w } else { "" };
        }
        s
    }

    #[test]
    fn engine_opts_table() {
        let on = settings(true);
        let go = |way: Way, hold: Hold, look: Option<Adapter>, pin: Option<&str>| {
            let o = engine_opts(&way, &hold, look.as_ref(), pin.map(at), &on);
            // a login goes along with its proxy
            assert!(o
                .proxy
                .iter()
                .all(|p| p.login == login_ok("Ww-user-3", "Ww-pass-3")));
            show(&o)
        };
        let closed = Way::Closed;
        let tied = "[Example VPN 10.0.0.2 1]";
        assert_eq!(
            go(Way::Direct, Hold::Off, None, None),
            "open dht lsd listen udp"
        );
        assert_eq!(
            go(closed(Why::Stopped), Hold::Off, None, None),
            "shut dht lsd listen udp"
        );
        assert_eq!(
            go(Way::Bound(a()), vpn(), None, None),
            format!("open {tied} dht udp v4")
        );
        for why in [
            Why::VpnGone,
            Why::VpnAside,
            Why::Retie,
            Why::Stopped,
            Why::Starting,
        ] {
            assert_eq!(
                go(closed(why), vpn(), None, None),
                "shut pending dht udp v4"
            );
            assert_eq!(
                go(closed(why), vpn(), Some(a()), None),
                format!("shut {tied} dht udp v4")
            );
        }
        let to = || Way::Proxied(used("127.0.0.1:1080"), By::Owner);
        assert_eq!(go(to(), home(), None, None), "open by 127.0.0.1:1080");
        assert_eq!(
            go(closed(Why::ProxyDown), home(), None, None),
            "shut by 127.0.0.1:1080"
        );
        // the address of a name is not known, or not one that this proxy may have
        let name = || named(By::Owner);
        assert_eq!(
            go(closed(Why::Starting), name(), None, None),
            "shut pending"
        );
        assert_eq!(
            go(closed(Why::Starting), name(), None, Some("8.8.8.8:1081")),
            "shut pending"
        );
        assert_eq!(
            go(closed(Why::Starting), name(), None, Some("8.8.8.8:1080")),
            "shut by 8.8.8.8:1080"
        );
        for hold in [Hold::Off, vpn(), home()] {
            assert_eq!(
                go(closed(Why::Unreadable), hold, Some(a()), None),
                "shut pending v4"
            );
        }
        // a way that does not go with the hold
        assert_eq!(
            go(Way::Direct, vpn(), None, None),
            "shut pending dht udp v4"
        );
        assert_eq!(go(Way::Direct, name(), None, None), "shut pending");
        assert_eq!(
            go(Way::Bound(a()), home(), None, None),
            "shut by 127.0.0.1:1080"
        );
        assert!(go(Way::Bound(a()), Hold::Off, None, None).starts_with("shut"));
        assert!(go(to(), vpn(), None, None).starts_with("shut pending"));
    }

    #[test]
    fn engine_opts_go_by_the_settings_and_the_rules() {
        let off = settings(false);
        let of = |r: &Rules, way: Way, hold: Hold, s: &Settings| {
            show(&engine_opts_by(r, &way, &hold, None, None, s))
        };
        assert_eq!(of(&RULES, Way::Direct, Hold::Off, &off), "open udp");
        let b = |r: Rules, s: &Settings| of(&r, Way::Bound(a()), vpn(), s);
        let tied = "open [Example VPN 10.0.0.2 1]";
        assert_eq!(b(RULES, &off), format!("{tied} udp v4"));
        let all = Rules {
            bound_v6: true,
            bound_listen: true,
            bound_lsd: true,
            ..RULES
        };
        assert_eq!(b(all, &off), format!("{tied} udp"));
        let on = settings(true);
        for (r, want) in [
            (
                Rules {
                    bound_v6: true,
                    ..RULES
                },
                "dht udp",
            ),
            (
                Rules {
                    bound_listen: true,
                    ..RULES
                },
                "dht listen udp v4",
            ),
            (
                Rules {
                    bound_lsd: true,
                    ..RULES
                },
                "dht lsd udp v4",
            ),
        ] {
            assert_eq!(b(r, &on), format!("{tied} {want}"));
        }
    }

    #[test]
    fn proxied_has_no_udp_whatever_the_settings_say() {
        let loose = Rules {
            bound_v6: true,
            bound_listen: true,
            bound_lsd: true,
            ..RULES
        };
        for r in [RULES, loose] {
            for s in [settings(true), settings(false)] {
                for way in [
                    Way::Proxied(used("127.0.0.1:1080"), By::Owner),
                    Way::Closed(Why::ProxyDown),
                    Way::Closed(Why::Stopped),
                    Way::Direct,
                ] {
                    let o = engine_opts_by(&r, &way, &home(), None, None, &s);
                    assert!(!(o.dht || o.lsd || o.listen || o.udp_trackers));
                    assert!(o.proxy.is_some());
                }
            }
        }
    }

    /// Between the decision and the engine nothing is lost: it is open exactly when the way is, and an open one has
    /// what its hold asks for.
    #[test]
    fn the_engine_is_open_only_by_an_open_way() {
        let s = settings(true);
        let mut open = 0;
        walk(|f| {
            let Loaded::Set(r) = f.record else { return };
            let way = decide(f);
            let o = engine_opts(&way, &r.hold, None, None, &s);
            assert_eq!(o.open, !matches!(way, Way::Closed(_)));
            let held = match &r.hold {
                Hold::Off => true,
                Hold::Vpn(_) => o.tie != Tie::None,
                Hold::Proxy(_) => o.proxy.is_some() || o.tie == Tie::Pending,
            };
            assert!(held);
            open += usize::from(o.open);
        });
        assert!(open > 100);
    }
}
