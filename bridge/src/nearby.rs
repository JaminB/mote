//! Bridges on the same home network: finding each other, asking for access, and the sealed list an
//! allowed bridge reads. The wire format is in `API.md` ("Bridges nearby").
//!
//! Four things happen here, each only while sharing is on (host side) or the owner looks for other
//! bridges (guest side):
//!
//! * **Find** (UDP 6683): the seeker broadcasts a padded query on its own home subnets, several times,
//!   and sends the same query to the addresses it may ask directly (`direct_targets`: those the system
//!   already knows and those that answered before; and, when that found no Mote, each address around its
//!   own, 256 at most, not more often than every 5 minutes on a network (`Sweeps`). A host that its owner made visible on that subnet answers the sender with its name,
//!   and with its other home addresses when the sender reads that. Nothing is announced unasked, and
//!   an answer is never longer than its question.
//! * **Ask** (`POST /knock` on the share listener): X25519 between a key per host run and a key per
//!   ask. Both sides show a 4-digit code made from the shared secret and from one random value each;
//!   the guest commits to its value before it sees the host's, so neither side, nor anyone between
//!   them, can try keys until a code matches. The owner sees a request only after the reveal.
//! * **Claim** (`POST /knock` with `"v": 2`): a play link's key instead of the four digits
//!   (`playlink.rs`); the host's half is `Nearby::play_knock`.
//! * **Read** (`GET /pair/{pid}/list`): the request carries a MAC and the answer is
//!   ChaCha20-Poly1305 under keys of the pair, so nobody on the network learns a key or the list.
//!
//! The decisions are pure (time and addresses are passed in); the UDP and HTTP parts are thin loops
//! over them. No secret is ever printed or sent to the page.

use crate::{
    home::{self, Home, Mac, Router},
    netguard::v4_private,
    playlink::{yes_msg, Back, Now, SKEW_S},
    remotes::{etag_ok, ipv4_strict, Scope, MAX_REMOTES},
    share::clean_name,
};
use aws_lc_rs::{aead, agreement, constant_time, digest, hkdf, hmac};
use serde_json::{json, Map, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    future::Future,
    net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4},
    sync::{Mutex, PoisonError},
    time::Duration,
};
use tokio::{net::UdpSocket, sync::oneshot};
use tokio_util::sync::CancellationToken;

pub const FILE: &str = "nearby.json";
const VERSION: u64 = 1;
/// The discovery port (UDP), the same number as the share listener's default (TCP).
pub const UDP_PORT: u16 = crate::share::DEFAULT_PORT;
pub const QUERY_LEN: usize = 300;
pub const REPLY_MAX: usize = 300;
/// When a search sends its question, in milliseconds from its start: again at once for a lost packet,
/// later for a device that slept.
const ROUNDS_MS: [u64; 4] = [0, 300, 1000, 2000];
/// How long a search listens after its last question: inside the 3 s in which Windows lets answers to a
/// broadcast in.
const TAIL_MS: u64 = 1000;
/// The round that asks each address: one this often, so that 256 take a little over 3 s.
const SWEEP_EVERY_MS: u64 = 12;
const SWEEP_TAIL_MS: u64 = 1500;
/// The most addresses one run asks directly.
pub const MAX_ASKED: usize = 256;
/// A question's nonce starts with this when its sender reads an answer that names more addresses
/// (0.11.2). A host before that echoes it like any nonce; one since sends the longer answer only then,
/// because a seeker before that takes exactly four fields.
const READS_MORE: &str = "6d6f7465";
/// The most home addresses an answer names, and a seeker reads.
const MAX_NAMED: usize = 4;
const MAX_FOUND: usize = 16;
/// Bridges remembered from this run's searches (the only ones that can be asked).
const MAX_SEEN: usize = 64;

pub const KNOCK_BODY_LIMIT: usize = 512;
/// A request waits this long for the owner.
pub const ASK_TTL_MS: u64 = 600_000;
/// A knock whose commitment is not opened.
const REVEAL_MS: u64 = 15_000;
/// A request whose bridge stopped asking for the answer (cancelled, or gone).
const ABANDONED_MS: u64 = 30_000;
/// How long `yes` is repeated.
const YES_MS: u64 = 60_000;
const POLL_MIN_MS: u64 = 1000;
const COOL_MS: u64 = 600_000;
const HELD_MS: u64 = 120_000;
const MAX_PENDING: usize = 4;
pub const MAX_PAIRS: usize = 16;
const MAX_BLOCKED: usize = 32;
const MAX_NETS: usize = 4;
pub const MAX_OUT: usize = 2;
/// How often the guest asks for the answer.
pub const POLL_EVERY: Duration = Duration::from_secs(2);
const KNOCK_TIMEOUT: Duration = Duration::from_secs(4);
const KNOCK_ANSWER_MAX: usize = 1024;

// ---- small parts ----

pub fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Exactly `N` bytes of lowercase hex.
pub fn unhex<const N: usize>(s: &str) -> Option<[u8; N]> {
    let b = s.as_bytes();
    if b.len() != N * 2 {
        return None;
    }
    let d = |c: u8| match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        _ => None,
    };
    let mut out = [0u8; N];
    for (i, o) in out.iter_mut().enumerate() {
        *o = (d(b[2 * i])? << 4) | d(b[2 * i + 1])?;
    }
    Some(out)
}

pub fn random<const N: usize>() -> Result<[u8; N], String> {
    let mut b = [0u8; N];
    aws_lc_rs::rand::fill(&mut b).map_err(|_| "no random numbers from the system")?;
    Ok(b)
}

/// 16 lowercase hex: a bridge's install id.
pub fn bid_ok(s: &str) -> bool {
    unhex::<8>(s).is_some()
}

/// `p` + 7 lowercase hex: a pair's id.
pub fn pid_ok(s: &str) -> bool {
    s.len() == 8
        && s.starts_with('p')
        && s[1..]
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub(crate) fn text<'a>(m: &'a Map<String, Value>, k: &str) -> Option<&'a str> {
    m.get(k).and_then(Value::as_str)
}

/// A name as another bridge sent it: at most 32 characters, cleaned.
pub(crate) fn sent_name(m: &Map<String, Value>) -> Option<String> {
    text(m, "name")
        .filter(|s| s.chars().count() <= 32)
        .map(clean_name)
}

pub(crate) fn object(b: &[u8]) -> Option<Map<String, Value>> {
    match serde_json::from_slice::<Value>(b) {
        Ok(Value::Object(m)) => Some(m),
        _ => None,
    }
}

// ---- this machine's networks ----

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Iface {
    pub name: String,
    pub ip: Ipv4Addr,
    pub mask: Ipv4Addr,
    pub internal: bool,
    /// Its hardware address in lowercase hex digits. `None`: it has none, or the system does not say.
    pub mac: Option<String>,
}

/// This machine's address on one network.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Net {
    pub ip: Ipv4Addr,
    pub mask: Ipv4Addr,
}

impl Net {
    fn bits(&self) -> u32 {
        u32::from(self.mask)
    }
    fn base(&self) -> u32 {
        u32::from(self.ip) & self.bits()
    }
    /// `192.168.1.0/24`: how a subnet is remembered.
    pub fn cidr(&self) -> String {
        format!(
            "{}/{}",
            Ipv4Addr::from(self.base()),
            self.bits().count_ones()
        )
    }
    pub fn broadcast(&self) -> Ipv4Addr {
        (self.base() | !self.bits()).into()
    }
    /// Another machine's address on this network: not this one's, the network's or the broadcast's.
    pub fn holds(&self, ip: Ipv4Addr) -> bool {
        u32::from(ip) & self.bits() == self.base()
            && ip != self.ip
            && u32::from(ip) != self.base()
            && ip != self.broadcast()
    }
}

fn prefix(mask: Ipv4Addr) -> Option<u32> {
    let m = u32::from(mask);
    (m.leading_ones() == m.count_ones()).then_some(m.count_ones())
}

fn named_tailscale(name: &str) -> bool {
    name.to_ascii_lowercase().starts_with("tailscale")
}

/// The switch a virtual machine or container system puts on this computer (WSL, Hyper-V, Docker, …).
/// A Hyper-V switch joined to a real network ("external") takes the hardware address of the card that leads
/// there, and Windows then has that network's address on the switch: one of Hyper-V's own (00-15-5D) is
/// internal, and so is one that is not said.
fn is_virtual(i: &Iface) -> bool {
    let own = |m: &String| m.starts_with("00155d");
    named_virtual(&i.name)
        && !(i.name.to_ascii_lowercase().starts_with("vethernet")
            && i.mac.as_ref().is_some_and(|m| !own(m)))
}

fn named_virtual(name: &str) -> bool {
    const SWITCHES: [&str; 11] = [
        "vethernet",
        "veth",
        "docker",
        "br-",
        "virbr",
        "vmnet",
        "vmware",
        "vboxnet",
        "virtualbox",
        "podman",
        "lxc",
    ];
    let n = name.to_ascii_lowercase();
    SWITCHES.iter().any(|s| n.starts_with(s))
}

/// A modem or a dial-up line: it has no hardware address either and may hold the default route.
fn named_line(name: &str) -> bool {
    const LINES: [&str; 6] = ["ppp", "wwan", "rmnet", "ccmni", "pdp", "cellular"];
    let n = name.to_ascii_lowercase();
    let n = n.strip_prefix("v4-").unwrap_or(&n); // Android's IPv4 over an IPv6-only line
    LINES.iter().any(|l| n.starts_with(l))
}

/// Is `i` a VPN's, or another way out that is no home network (`named_line`)? Not told by the default route, which a VPN need not take, nor by the address: a VPN may
/// give a /16 or a /24 like a home's. A tunnel has no hardware address, where the system says those of the
/// others (Android says none); OpenVPN's TAP adapter has one that begins with 00-FF; else by the name.
fn is_tunnel(ifaces: &[Iface], i: &Iface) -> bool {
    const BEGIN: [&str; 5] = ["utun", "tun", "tap", "wg", "ipsec"];
    const WITHIN: [&str; 5] = ["vpn", "wintun", "wireguard", "nordlynx", "mullvad"];
    let n = i.name.to_ascii_lowercase();
    named_line(&n)
        || BEGIN.iter().any(|t| n.starts_with(t))
        || WITHIN.iter().any(|t| n.contains(t))
        || match &i.mac {
            Some(m) => m.starts_with("00ff"),
            None => ifaces.iter().any(|o| !o.internal && o.mac.is_some()),
        }
}

/// Does a VPN seem to be on here, whatever it carries (`vpn_on`: the default route too)? One that takes only some of
/// the traffic, or was cut by its own kill switch, can keep devices at home out as well. By its adapter, so one that
/// runs elsewhere (on the router) is not seen, nor one whose adapter has a hardware address and an ordinary name; and
/// somebody's own VPN counts as well. Not Tailscale's, whatever its adapter is called, nor an adapter that only stands
/// ready (169.254/16).
pub fn vpn_there(ifaces: &[Iface]) -> bool {
    let tailscale = tailscale_ip(ifaces);
    ifaces.iter().any(|i| {
        let other = i.internal || i.ip.is_link_local() || Some(i.ip) == tailscale;
        !other
            && !named_tailscale(&i.name)
            && !named_line(&i.name)
            && !is_virtual(i)
            && is_tunnel(ifaces, i)
    })
}

/// The home networks this machine is on: a private (RFC 1918) address with a /16 to /30 mask, on an
/// interface that is neither internal nor Tailscale's. Every address inside such a network is
/// private too, which `on_link` relies on. Real networks come first, then VPNs (`is_tunnel`; the owner's
/// own may be where his other devices are), then virtual switches; within each, last those this machine
/// is the router of (it holds the subnet's first address: Windows' connection sharing always takes
/// `192.168.137.1`, a hotspot does the same): when the default route leads elsewhere (a VPN, an exit
/// node) the first network is taken for the home (`here`).
pub fn home_nets(ifaces: &[Iface]) -> Vec<Net> {
    let mut real: Vec<&Iface> = ifaces
        .iter()
        .filter(|i| {
            !i.internal
                && !named_tailscale(&i.name)
                && v4_private(i.ip)
                && prefix(i.mask).is_some_and(|p| (16..=30).contains(&p))
        })
        .collect();
    let routes = |i: &Iface| u32::from(i.ip) == (u32::from(i.ip) & u32::from(i.mask)) + 1;
    let kind = |i: &Iface| match is_virtual(i) {
        true => 2,
        false => u8::from(is_tunnel(ifaces, i)),
    };
    // name and address last: Linux gives the interfaces in another order each time
    real.sort_by_key(|i| (kind(i), routes(i), i.name.clone(), i.ip));
    real.iter()
        .map(|i| Net {
            ip: i.ip,
            mask: i.mask,
        })
        .collect()
}

/// The home networks whose devices may be asked one by one, and whose addresses an answer names: those
/// of `home_nets` on an adapter that is no VPN's, modem's or virtual switch's.
pub fn asked_nets(ifaces: &[Iface]) -> Vec<Net> {
    home_nets(ifaces)
        .into_iter()
        .filter(|n| {
            ifaces
                .iter()
                .filter(|i| i.ip == n.ip)
                .all(|i| !is_tunnel(ifaces, i) && !is_virtual(i))
        })
        .collect()
}

/// Whom of `candidates` to ask directly, each with this computer's address the question leaves from: an
/// address of another machine on one of `asked`, to which the system would go from that very address
/// (`route`: `local_ip_toward`), so never through a VPN that took the way. At most `MAX_ASKED`, each once.
pub fn direct_targets(
    asked: &[Net],
    candidates: impl IntoIterator<Item = Ipv4Addr>,
    mut route: impl FnMut(Ipv4Addr) -> Option<IpAddr>,
) -> Vec<(Ipv4Addr, Ipv4Addr)> {
    let mut done: HashSet<Ipv4Addr> = HashSet::new();
    let mut out = Vec::new();
    for to in candidates {
        if out.len() >= MAX_ASKED {
            break;
        }
        if !done.insert(to) || links_of(asked, to).next().is_none() {
            continue;
        }
        let from = route(to);
        if let Some(n) = links_of(asked, to).find(|n| from == Some(IpAddr::V4(n.ip))) {
            out.push((n.ip, to));
        }
    }
    out
}

/// The addresses asked one after another on `net` when a search found no Mote: every other machine's of it, and on a larger network
/// only of the 256 around this computer's own.
pub fn sweep_addresses(net: &Net) -> Vec<Ipv4Addr> {
    let (first, last) = (net.base(), u32::from(net.broadcast()));
    let around = MAX_ASKED as u32;
    let start = u32::from(net.ip)
        .saturating_sub(around / 2)
        .clamp(first, last.saturating_sub(around - 1).max(first));
    (start..=last.min(start.saturating_add(around - 1)))
        .map(Ipv4Addr::from)
        .filter(|a| net.holds(*a))
        .collect()
}

/// The home networks another machine's address is on. Two can overlap: a VPN's /24 inside an office's /16.
/// None for an address of this machine's own on any of them.
fn links_of(nets: &[Net], ip: Ipv4Addr) -> impl Iterator<Item = Net> + '_ {
    let own = nets.iter().any(|n| n.ip == ip);
    nets.iter().filter(move |n| !own && n.holds(ip)).copied()
}

/// The home network another machine's address is on, if it is on one: the narrowest, as routes go.
pub fn on_link(nets: &[Net], ip: Ipv4Addr) -> Option<Net> {
    links_of(nets, ip).min_by_key(|n| std::cmp::Reverse(n.bits()))
}

/// This machine's address toward `ip`, when that is on a home network and the OS would go there from this
/// machine's address on it (`route`: `local_ip_toward(ip)`).
pub fn on_route(nets: &[Net], ip: Ipv4Addr, route: Option<IpAddr>) -> Option<Ipv4Addr> {
    links_of(nets, ip)
        .map(|n| n.ip)
        .find(|a| route == Some(IpAddr::V4(*a)))
}

/// This machine's Tailscale address: one in `100.64.0.0/10` on an interface called `tailscale…` or
/// with a /32 mask. Carriers use the same block for the shared space behind their own NAT, but on an
/// interface with a real subnet or with a modem's name.
pub fn tailscale_ip(ifaces: &[Iface]) -> Option<Ipv4Addr> {
    const MODEMS: [&str; 5] = ["rmnet", "ccmni", "wwan", "pdp", "cellular"];
    let candidate = |i: &&Iface| !i.internal && crate::share::v4_cgnat(i.ip);
    ifaces
        .iter()
        .filter(candidate)
        .find(|i| named_tailscale(&i.name))
        .or_else(|| {
            ifaces.iter().filter(candidate).find(|i| {
                let n = i.name.to_ascii_lowercase();
                prefix(i.mask) == Some(32) && !MODEMS.iter().any(|m| n.starts_with(m))
            })
        })
        .map(|i| i.ip)
}

/// An interface's hardware address as `Iface` keeps it; an empty one or all zeros is none (Linux says a
/// tunnel's as an empty text).
fn mac_digits(mac: &str) -> Option<String> {
    let d: String = mac.chars().filter(char::is_ascii_hexdigit).collect();
    d.chars().any(|c| c != '0').then(|| d.to_ascii_lowercase())
}

/// This machine's IPv4 addresses; `None` when the system does not list them.
pub fn ifaces() -> Option<Vec<Iface>> {
    use network_interface::{NetworkInterface, NetworkInterfaceConfig};
    Some(with_masks(NetworkInterface::show().ok()?, None))
}

/// `ifaces`, for one who asks "is this me?": an address whose netmask the system does not say is there too, alone.
pub fn own_addresses() -> Option<Vec<Iface>> {
    use network_interface::{NetworkInterface, NetworkInterfaceConfig};
    let all = NetworkInterface::show().ok()?;
    Some(with_masks(all, Some(Ipv4Addr::BROADCAST)))
}

/// `unsaid`: the netmask of an address that comes without one; `None` leaves it out.
fn with_masks(
    all: Vec<network_interface::NetworkInterface>,
    unsaid: Option<Ipv4Addr>,
) -> Vec<Iface> {
    use network_interface::Addr;
    let mut out = Vec::new();
    for i in all {
        let mac = i.mac_addr.as_deref().and_then(mac_digits);
        for a in &i.addr {
            if let Addr::V4(v) = a {
                let Some(mask) = v.netmask.or(unsaid) else {
                    continue;
                };
                out.push(Iface {
                    name: i.name.clone(),
                    ip: v.ip,
                    mask,
                    internal: i.internal || v.ip.is_loopback(),
                    mac: mac.clone(),
                });
            }
        }
    }
    out
}

/// The home network this machine is on, as the page and nearby.json name it. `default_route`: the
/// address the OS uses toward the internet; a VPN's own does not count.
pub fn home(ifaces: &[Iface], default_route: Option<IpAddr>) -> Option<Net> {
    let dr = default_route.filter(|_| !tunnel_routes(ifaces, default_route));
    here(&home_nets(ifaces), dr)
}

/// Does the default route lead through a VPN, a modem or a dial-up line? Then it does not tell which home
/// network is in use.
pub fn tunnel_routes(ifaces: &[Iface], default_route: Option<IpAddr>) -> bool {
    ifaces
        .iter()
        .any(|i| default_route == Some(IpAddr::V4(i.ip)) && is_tunnel(ifaces, i))
}

/// May a VPN carry this computer's traffic, and keep devices at home out (`vpn` in `GET /share`)?
pub fn vpn_on(ifaces: &[Iface], default_route: Option<IpAddr>) -> bool {
    ifaces.iter().any(|i| {
        default_route == Some(IpAddr::V4(i.ip)) && is_tunnel(ifaces, i) && !named_line(&i.name)
    })
}

/// This machine's address on a VPN that has the default route, when others there could reach it: the VPN
/// may be the owner's own (`vpnAddr` in `GET /share`). A point-to-point address is nobody else's to reach.
pub fn vpn_addr(ifaces: &[Iface], default_route: Option<IpAddr>) -> Option<Ipv4Addr> {
    let Some(IpAddr::V4(dr)) = default_route else {
        return None;
    };
    let near = |i: &&Iface| i.ip == dr && prefix(i.mask).is_some_and(|p| (8..=30).contains(&p));
    (v4_private(dr) && vpn_on(ifaces, default_route) && ifaces.iter().any(|i| near(&i)))
        .then_some(dr)
        .filter(|a| share_addrs_from(Some(ifaces), default_route).lan != Some(*a))
}

/// Is this address of this machine's one on a VPN (`addrVpn` in `GET /share`)? The home address given to others
/// is, when there is no home network.
pub fn on_vpn(ifaces: &[Iface], ip: Ipv4Addr) -> bool {
    ifaces
        .iter()
        .any(|i| i.ip == ip && is_tunnel(ifaces, i) && !named_line(&i.name))
}

/// The home network the default route uses (`lan`), else the first one.
pub fn here(nets: &[Net], lan: Option<IpAddr>) -> Option<Net> {
    nets.iter()
        .find(|n| lan == Some(IpAddr::V4(n.ip)))
        .or(nets.first())
        .copied()
}

/// The addresses another bridge can reach this one at: on the home network and over Tailscale.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ShareAddrs {
    pub lan: Option<Ipv4Addr>,
    pub tailscale: Option<Ipv4Addr>,
}

impl ShareAddrs {
    /// Tailscale first: that way is encrypted, and leads to this machine from anywhere.
    pub fn ordered(&self) -> Vec<Ipv4Addr> {
        [self.tailscale, self.lan].into_iter().flatten().collect()
    }
}

/// Which addresses a link, the console and another bridge are given. `default_route`: the address
/// the OS uses toward the internet, which is a VPN's own (often a /32 nobody else can reach) while one
/// runs. So the home address is, in this order: the home network the default route uses; a private
/// default-route address on a wider network than `home_nets` takes (a `10.0.0.0/8` office), unless it is
/// a point-to-point (/31, /32) or Tailscale's. While a VPN has the default route (`tunnel_routes`) that
/// says nothing, and it is the first real home network, else such a wider one. Else the first of
/// `home_nets`, a VPN's or a virtual switch only when there is nothing better. With no list of interfaces,
/// a private default-route address is all there is.
pub fn share_addrs_from(ifaces: Option<&[Iface]>, default_route: Option<IpAddr>) -> ShareAddrs {
    let dr = match default_route {
        Some(IpAddr::V4(v)) if v4_private(v) => Some(v),
        _ => None,
    };
    let Some(ifs) = ifaces else {
        return ShareAddrs {
            lan: dr,
            tailscale: None,
        };
    };
    let real = |i: &Iface| {
        !i.internal
            && !named_tailscale(&i.name)
            && !is_tunnel(ifs, i)
            && v4_private(i.ip)
            && prefix(i.mask).is_some_and(|p| (8..=30).contains(&p))
    };
    let nets = home_nets(ifs);
    let first = nets.first().map(|n| n.ip);
    let lan = if tunnel_routes(ifs, default_route) {
        let solid = |i: &&Iface| real(i) && !is_virtual(i);
        let is_solid = |a: &Ipv4Addr| ifs.iter().filter(solid).any(|i| i.ip == *a);
        first.filter(is_solid).or(ifs
            .iter()
            .filter(solid)
            .min_by_key(|i| (&i.name, i.ip))
            .map(|i| i.ip))
    } else {
        dr.filter(|d| nets.iter().any(|n| n.ip == *d) || ifs.iter().any(|i| i.ip == *d && real(i)))
    };
    ShareAddrs {
        lan: lan.or(first),
        tailscale: tailscale_ip(ifs),
    }
}

// ---- limits ----

/// At most `each` per address in `each_ms` and `all` in `all_ms`.
#[derive(Debug)]
pub struct Window {
    each: usize,
    each_ms: u64,
    all: usize,
    all_ms: u64,
    hits: VecDeque<(u64, Ipv4Addr)>,
}

impl Window {
    pub fn new(each: usize, each_ms: u64, all: usize, all_ms: u64) -> Window {
        Window {
            each,
            each_ms,
            all,
            all_ms,
            hits: VecDeque::new(),
        }
    }

    fn within(&self, now: u64, ms: u64) -> impl Iterator<Item = &(u64, Ipv4Addr)> {
        self.hits
            .iter()
            .filter(move |(at, _)| now.saturating_sub(*at) < ms)
    }

    /// Is there room for one more from `src`? Then it is counted.
    pub fn take(&mut self, now: u64, src: Ipv4Addr) -> bool {
        let keep = self.each_ms.max(self.all_ms);
        self.hits.retain(|(at, _)| now.saturating_sub(*at) < keep);
        let mine = self
            .within(now, self.each_ms)
            .filter(|(_, s)| *s == src)
            .count();
        let ok = self.within(now, self.all_ms).count() < self.all && mine < self.each;
        if ok {
            self.hits.push_back((now, src));
        }
        ok
    }

    /// Count one whatever the limits say (a knock that turned out to be dishonest).
    pub fn charge(&mut self, now: u64, src: Ipv4Addr) {
        self.hits.push_back((now, src));
    }
}

// ---- discovery ----

/// `MOTE-FIND 1 <nonce>`, padded so that the answer is never longer than the question.
pub fn query(nonce: &str) -> Vec<u8> {
    let mut b = format!("MOTE-FIND 1 {nonce}").into_bytes();
    b.resize(QUERY_LEN - 1, b' ');
    b.push(b'\n');
    b
}

pub fn parse_query(b: &[u8]) -> Option<String> {
    if b.len() != QUERY_LEN || b[QUERY_LEN - 1] != b'\n' {
        return None;
    }
    let s = std::str::from_utf8(&b[..QUERY_LEN - 1]).ok()?;
    let nonce = s.strip_prefix("MOTE-FIND 1 ")?.trim_end_matches(' ');
    bid_ok(nonce).then(|| nonce.to_string())
}

/// A new search's nonce: `READS_MORE` and 8 random hex digits.
pub fn nonce() -> Result<String, String> {
    Ok(format!("{READS_MORE}{}", hex(&random::<4>()?)))
}

/// The answer, at most `REPLY_MAX` bytes (a name that would not fit is cut). `ips`: this computer's home
/// addresses, named when there is more than one.
pub fn reply_for(
    nonce: &str,
    bid: &str,
    name: &str,
    port: u16,
    pk: &[u8; 32],
    ips: &[Ipv4Addr],
) -> Vec<u8> {
    let mut name = clean_name(name);
    loop {
        let mut v = json!({ "bid": bid, "name": name, "port": port, "pk": hex(pk) });
        if ips.len() > 1 {
            let named = ips.iter().take(MAX_NAMED).map(Ipv4Addr::to_string);
            v["ips"] = named.collect::<Vec<_>>().into();
        }
        let b = format!("MOTE-HERE 1 {nonce} {v}").into_bytes();
        if b.len() <= REPLY_MAX || name.pop().is_none() {
            return b;
        }
    }
}

/// A bridge that answered a search.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Found {
    pub bid: String,
    pub name: String,
    pub ip: Ipv4Addr,
    pub port: u16,
    pub pk: [u8; 32],
    /// The home addresses it says it has: its own word, to ask nothing and to store nothing by.
    pub also: Vec<Ipv4Addr>,
}

/// The `ips` of an answer: two to `MAX_NAMED` private addresses, each as text.
fn named_ips(v: &Value) -> Option<Vec<Ipv4Addr>> {
    let a = v
        .as_array()
        .filter(|a| (2..=MAX_NAMED).contains(&a.len()))?;
    a.iter()
        .map(|x| ipv4_strict(x.as_str()?).filter(|ip| v4_private(*ip)))
        .collect()
}

/// An answer is used only if it repeats the nonce, comes from another machine on one of our home
/// networks, and holds exactly the four fields, or those and `ips`. The address is the one it came from, never a field.
pub fn accept_reply(
    b: &[u8],
    nonce: &str,
    src: Ipv4Addr,
    nets: &[Net],
    own_bid: &str,
) -> Option<Found> {
    if b.len() > REPLY_MAX {
        return None;
    }
    on_link(nets, src)?;
    let s = std::str::from_utf8(b)
        .ok()?
        .strip_prefix("MOTE-HERE 1 ")?
        .strip_prefix(nonce)?
        .strip_prefix(' ')?;
    let m = object(s.as_bytes())?;
    let also = match m.get("ips") {
        Some(v) => named_ips(v)?,
        None => Vec::new(),
    };
    if m.len() != 4 + usize::from(!also.is_empty()) {
        return None;
    }
    let bid = text(&m, "bid").filter(|b| bid_ok(b) && *b != own_bid)?;
    let port = u16::try_from(m.get("port")?.as_u64()?)
        .ok()
        .filter(|p| *p >= 1024 && crate::netguard::port_ok(*p))?;
    let name = sent_name(&m)?;
    Some(Found {
        bid: bid.to_string(),
        name: or_ip(&name, src),
        ip: src,
        port,
        pk: unhex(text(&m, "pk")?)?,
        also,
    })
}

fn or_ip(name: &str, ip: Ipv4Addr) -> String {
    if name.is_empty() {
        ip.to_string()
    } else {
        name.to_string()
    }
}

/// One entry per bridge. A bridge on two of our networks answers twice: the address already stored
/// for it wins, so it is not seen to move at every search.
pub fn one_each(all: Vec<Found>, hosts: &[Host]) -> Vec<Found> {
    let mut out: Vec<Found> = Vec::new();
    for f in all {
        let stored = hosts.iter().any(|h| h.bid == f.bid && h.ip == f.ip);
        match out.iter_mut().find(|x| x.bid == f.bid) {
            Some(x) if stored => *x = f,
            Some(_) => {}
            None => out.push(f),
        }
    }
    out.truncate(MAX_FOUND);
    out
}

/// The paired bridge an answer is from. One bridge may be stored twice (a play link beside an older
/// pair): the entry it answered at, else the first with its id.
pub fn known_host<'a>(hosts: &'a [Host], f: &Found) -> Option<&'a Host> {
    let same = |h: &&Host| h.bid == f.bid;
    let here = |h: &&Host| (h.ip, h.port) == (f.ip, f.port);
    let mut all = hosts.iter().filter(same);
    all.clone().find(here).or_else(|| all.next())
}

/// Is the paired bridge `h` still where it is stored, by the answers of a search? Yes when one came from
/// there, or one with its id and port names that address among its own: a second address of one
/// computer is no move. Only a reason to ask nothing elsewhere for now, never to store anything.
pub fn stands(h: &Host, all: &[Found]) -> bool {
    all.iter()
        .filter(|f| f.bid == h.bid && f.port == h.port)
        .any(|f| f.ip == h.ip || f.also.contains(&h.ip))
}

/// A network is asked address by address at most this often, whoever searched.
const SWEEP_AGAIN_MS: u64 = 300_000;

/// The rounds that ask each address: one at a time, each network at most once in `SWEEP_AGAIN_MS`. In
/// memory, this run's: neither a page opened again nor another search starts one sooner.
#[derive(Default)]
pub struct Sweeps {
    last: HashMap<String, u64>,
    running: Option<CancellationToken>,
}

impl Sweeps {
    /// How to stop the round of `net` that starts now; `None`: not now.
    pub fn start(&mut self, now: u64, net: &Net) -> Option<CancellationToken> {
        let at = net.cidr();
        let soon = self
            .last
            .get(&at)
            .is_some_and(|t| now.saturating_sub(*t) < SWEEP_AGAIN_MS);
        if soon || self.running.is_some() {
            return None;
        }
        self.last.insert(at, now);
        let stop = CancellationToken::new();
        self.running = Some(stop.clone());
        Some(stop)
    }

    pub fn end(&mut self) {
        self.running = None;
    }

    /// Discovery was turned off.
    pub fn stop(&self) {
        if let Some(stop) = &self.running {
            stop.cancel();
        }
    }
}

/// Did a search for the paired bridge `h` bring it: an answer from where it is stored, or a new address
/// it proved (`proven`: the ids of those)? A stranger that only says its id brings nothing.
pub fn brought(h: &Host, all: &[Found], proven: &[String]) -> bool {
    proven.contains(&h.id)
        || all
            .iter()
            .any(|f| f.bid == h.bid && (f.ip, f.port) == (h.ip, h.port))
}

/// The network to ask address by address for a bridge stored at `stored`: one of `asked` that address is
/// on, the one in use before another. `None` on any other network.
pub fn net_of(asked: &[Net], lan: Option<IpAddr>, stored: Ipv4Addr) -> Option<Net> {
    let on: Vec<Net> = asked.iter().filter(|n| n.holds(stored)).copied().collect();
    here(&on, lan)
}

/// What of a search under way may be shown: not a paired bridge that answered only away from its stored
/// address, until it has proved itself there. As a stranger it would be offered to be asked anew.
pub fn showable(found: &[Found], hosts: &[Host]) -> Vec<Found> {
    found
        .iter()
        .filter(|f| known_host(hosts, f).is_none_or(|h| stands(h, found)))
        .cloned()
        .collect()
}

/// The answers of a run's searches that are still under way, for the page to show as they come.
#[derive(Default)]
pub struct Hearing {
    running: usize,
    found: Vec<Found>,
}

impl Hearing {
    pub fn start(&mut self) {
        if self.running == 0 {
            self.found.clear();
        }
        self.running += 1;
    }

    pub fn hear(&mut self, f: &Found) {
        let had = |x: &Found| (x.bid == f.bid) && (x.ip == f.ip);
        if self.found.len() < MAX_SEEN && !self.found.iter().any(had) {
            self.found.push(f.clone());
        }
    }

    pub fn end(&mut self) {
        self.running = self.running.saturating_sub(1);
    }

    pub fn running(&self) -> bool {
        self.running > 0
    }

    /// Nothing once no search runs: its own answer says what there was.
    pub fn found(&self) -> &[Found] {
        if self.running > 0 {
            &self.found
        } else {
            &[]
        }
    }
}

/// Where paired bridges may be now: the answers of a search with a stored id at another address than
/// the stored one. None for a bridge that also answered where it is stored; at most 3 places each, one for
/// an address (the first), since anyone who heard an id can answer with it, as often as it likes. Each is proven before it is kept (`api::follow_host`).
pub fn moved(all: &[Found], hosts: &[Host]) -> Vec<(Host, Ipv4Addr, u16)> {
    let mut out = Vec::new();
    for h in hosts {
        let here = |f: &&Found| f.bid == h.bid;
        if all
            .iter()
            .filter(here)
            .any(|f| (f.ip, f.port) == (h.ip, h.port))
        {
            continue;
        }
        let mut places: Vec<&Found> = Vec::new();
        for f in all.iter().filter(here) {
            if places.len() < 3 && places.iter().all(|p| p.ip != f.ip) {
                places.push(f);
            }
        }
        out.extend(places.iter().map(|f| (h.clone(), f.ip, f.port)));
    }
    out
}

/// What one socket of a search does: bound to `from`, it sends the question to each of `sends` at its
/// time (milliseconds from the start) and listens until `until`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Errand {
    pub from: Ipv4Addr,
    pub sends: Vec<(u64, SocketAddrV4)>,
    pub until: u64,
}

/// A search: `ROUNDS_MS` times the question to the broadcast address of each of `nets`, and to whom of
/// `direct` (`direct_targets`) is asked from there.
pub fn usual_errands(nets: &[Net], direct: &[(Ipv4Addr, Ipv4Addr)]) -> Vec<Errand> {
    let last = ROUNDS_MS[ROUNDS_MS.len() - 1];
    nets.iter()
        .map(|n| {
            let mine = direct.iter().filter(|d| d.0 == n.ip).map(|d| d.1);
            let to: Vec<Ipv4Addr> = std::iter::once(n.broadcast()).chain(mine).collect();
            let sends = ROUNDS_MS.iter().flat_map(|at| {
                to.iter()
                    .map(move |ip| (*at, SocketAddrV4::new(*ip, UDP_PORT)))
            });
            Errand {
                from: n.ip,
                sends: sends.collect(),
                until: last + TAIL_MS,
            }
        })
        .collect()
}

/// Each of `direct` once, one after another, and nothing to a broadcast address.
pub fn sweep_errands(direct: &[(Ipv4Addr, Ipv4Addr)]) -> Vec<Errand> {
    let mut out: Vec<Errand> = Vec::new();
    let until = direct.len() as u64 * SWEEP_EVERY_MS + SWEEP_TAIL_MS;
    for (i, (from, to)) in direct.iter().take(MAX_ASKED).enumerate() {
        let send = (i as u64 * SWEEP_EVERY_MS, SocketAddrV4::new(*to, UDP_PORT));
        match out.iter_mut().find(|e| e.from == *from) {
            Some(e) => e.sends.push(send),
            None => out.push(Errand {
                from: *from,
                sends: vec![send],
                until,
            }),
        }
    }
    out
}

/// Run the errands at once and gather what answers, telling `heard` of each answer as it comes. Dropped
/// before its end it sends nothing more.
pub async fn search(
    errands: Vec<Errand>,
    nets: &[Net],
    own_bid: &str,
    mut heard: impl FnMut(&Found),
) -> Result<(), String> {
    let nonce = nonce()?;
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let mut set = tokio::task::JoinSet::new();
    for e in errands {
        let Ok(s) = std::net::UdpSocket::bind((e.from, 0)) else {
            continue;
        };
        if s.set_broadcast(true).is_err() || s.set_nonblocking(true).is_err() {
            continue;
        }
        let Ok(sock) = UdpSocket::from_std(s) else {
            continue;
        };
        let (nets, bid, nonce, tx) = (
            nets.to_vec(),
            own_bid.to_string(),
            nonce.clone(),
            tx.clone(),
        );
        set.spawn(async move { search_on(&sock, &e, &nets, &bid, &nonce, &tx).await });
    }
    drop(tx);
    while let Some(f) = rx.recv().await {
        heard(&f);
    }
    Ok(())
}

/// One socket's errand: the question at its times, and whatever answers until its end, once per address.
/// An address that has answered is not asked again.
async fn search_on(
    sock: &UdpSocket,
    errand: &Errand,
    nets: &[Net],
    own_bid: &str,
    nonce: &str,
    out: &tokio::sync::mpsc::UnboundedSender<Found>,
) {
    let q = query(nonce);
    let start = tokio::time::Instant::now();
    let end = start + Duration::from_millis(errand.until);
    let mut next = errand.sends.iter().peekable();
    let mut answered: Vec<Ipv4Addr> = Vec::new();
    let mut buf = [0u8; REPLY_MAX + 1];
    while answered.len() < MAX_FOUND {
        let now = tokio::time::Instant::now();
        while let Some((_, to)) = next.next_if(|(at, _)| start + Duration::from_millis(*at) <= now)
        {
            if !answered.contains(to.ip()) {
                let _ = sock.send_to(&q, *to).await;
            }
        }
        let wake = next
            .peek()
            .map_or(end, |(at, _)| start + Duration::from_millis(*at));
        if now >= end && next.peek().is_none() {
            break;
        }
        match tokio::time::timeout_at(wake, sock.recv_from(&mut buf)).await {
            Ok(Ok((n, SocketAddr::V4(src)))) => {
                if let Some(f) = accept_reply(&buf[..n], nonce, *src.ip(), nets, own_bid) {
                    if !answered.contains(&f.ip) {
                        answered.push(f.ip);
                        let _ = out.send(f);
                    }
                }
            }
            Ok(Ok(_)) => {}
            // an oversize datagram, or a refusal an earlier one caused (Windows reports both here)
            Ok(Err(_)) => tokio::time::sleep(Duration::from_millis(2)).await,
            Err(_) => {}
        }
    }
}

/// Answer searches and the meeting point's question (`meet.rs`): `answer` decides, from the datagram
/// and its sender. The socket is bound to every address, so the system picks the one an answer leaves
/// from by its route to the sender.
pub async fn respond(
    sock: UdpSocket,
    mut answer: impl FnMut(&[u8], SocketAddrV4) -> Option<Vec<u8>>,
) {
    let mut buf = [0u8; QUERY_LEN + 1];
    loop {
        match sock.recv_from(&mut buf).await {
            Ok((n, SocketAddr::V4(src))) => {
                if let Some(r) = answer(&buf[..n], src) {
                    let _ = sock.send_to(&r, src).await;
                }
            }
            Ok(_) => {}
            Err(_) => tokio::time::sleep(Duration::from_millis(20)).await,
        }
    }
}

// ---- keys ----

const COMMIT_LABEL: &[u8] = b"mote-nearby-commit-1";

pub struct KeyPair {
    key: agreement::PrivateKey,
    pub pk: [u8; 32],
}

impl KeyPair {
    pub fn new() -> Result<KeyPair, String> {
        const BAD: &str = "no key from the system";
        let key = agreement::PrivateKey::generate(&agreement::X25519).map_err(|_| BAD)?;
        let pk = key
            .compute_public_key()
            .ok()
            .and_then(|p| p.as_ref().try_into().ok())
            .ok_or(BAD)?;
        Ok(KeyPair { key, pk })
    }

    /// X25519 with `peer`. A result of all zeroes (a low-order key) is refused.
    fn dh(&self, peer: &[u8; 32]) -> Option<Vec<u8>> {
        let peer = agreement::UnparsedPublicKey::new(&agreement::X25519, &peer[..]);
        agreement::agree(&self.key, peer, (), |s| Ok(s.to_vec()))
            .ok()
            .filter(|s| s.iter().any(|b| *b != 0))
    }
}

/// Who asks whom: both keys and both install ids go into the pair's secret.
#[derive(Clone, Debug)]
pub struct Parties {
    pub gpk: [u8; 32],
    pub hpk: [u8; 32],
    pub gbid: String,
    pub hbid: String,
}

/// The pair's secret. `peer` is the other side's public key.
pub fn derive(own: &KeyPair, peer: &[u8; 32], p: &Parties) -> Option<[u8; 32]> {
    derive_with(own, peer, p, b"pair", b"")
}

/// `derive` under another label, with `more` mixed in (`playlink::LinkKey::secret`).
pub(crate) fn derive_with(
    own: &KeyPair,
    peer: &[u8; 32],
    p: &Parties,
    label: &[u8],
    more: &[u8],
) -> Option<[u8; 32]> {
    let dh = own.dh(peer)?;
    let prk = hkdf::Salt::new(hkdf::HKDF_SHA256, b"mote-nearby-1").extract(&dh);
    let info: [&[u8]; 6] = [
        label,
        &p.gpk,
        &p.hpk,
        p.gbid.as_bytes(),
        p.hbid.as_bytes(),
        more,
    ];
    let mut out = [0u8; 32];
    prk.expand(&info, hkdf::HKDF_SHA256)
        .and_then(|okm| okm.fill(&mut out))
        .ok()?;
    Some(out)
}

pub fn mac(key: &[u8; 32], msg: &[u8]) -> [u8; 32] {
    let t = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, key), msg);
    let mut out = [0u8; 32];
    out.copy_from_slice(t.as_ref());
    out
}

/// Constant time.
pub fn mac_ok(key: &[u8; 32], msg: &[u8], tag: &[u8]) -> bool {
    hmac::verify(&hmac::Key::new(hmac::HMAC_SHA256, key), msg, tag).is_ok()
}

/// What the guest sends before it knows the host's value.
pub fn commitment(gpk: &[u8; 32], gn: &[u8; 16]) -> [u8; 32] {
    let mut c = digest::Context::new(&digest::SHA256);
    c.update(COMMIT_LABEL);
    c.update(gpk);
    c.update(gn);
    let mut out = [0u8; 32];
    out.copy_from_slice(c.finish().as_ref());
    out
}

fn same(a: &[u8], b: &[u8]) -> bool {
    constant_time::verify_slices_are_equal(a, b).is_ok()
}

/// The four digits both people compare.
pub fn code_of(secret: &[u8; 32], gn: &[u8; 16], hn: &[u8; 16]) -> String {
    let m = mac(secret, &[b"code", &gn[..], &hn[..]].concat());
    let n = u32::from_be_bytes([m[0], m[1], m[2], m[3]]);
    format!("{:04}", n % 10_000)
}

pub(crate) fn tag_msg(pid: &str) -> Vec<u8> {
    format!("ok\n{pid}").into_bytes()
}

/// The nonce and the tags of a list; `None`: a bridge before 0.11.3.
fn read_ties(list: &[u8]) -> Option<([u8; 16], Vec<[u8; 32]>)> {
    let v: Value = serde_json::from_slice(list).ok()?;
    let v = v.get("ties")?;
    let t = v.get("t")?.as_array()?.iter().take(TIES);
    let t = t.filter_map(|t| unhex(t.as_str()?));
    Some((unhex(v.get("n")?.as_str()?)?, t.collect()))
}

fn list_msg(pid: &str, n: &str, etag: &str) -> Vec<u8> {
    format!("list\n{pid}\n{n}\n{etag}").into_bytes()
}

fn list_aad(pid: &str, n: &str) -> Vec<u8> {
    format!("list\n{pid}\n{n}").into_bytes()
}

fn list_key(secret: &[u8; 32]) -> Option<aead::LessSafeKey> {
    aead::UnboundKey::new(&aead::CHACHA20_POLY1305, &mac(secret, b"res"))
        .ok()
        .map(aead::LessSafeKey::new)
}

/// What sealing adds: a random 12-byte nonce in front, a 16-byte tag behind.
pub const SEAL_EXTRA: usize = 28;

/// The list for one request (`n`) of one pair.
pub fn seal(secret: &[u8; 32], pid: &str, n: &str, plain: Vec<u8>) -> Option<Vec<u8>> {
    seal_for(secret, &list_aad(pid, n), plain)
}

pub fn open(secret: &[u8; 32], pid: &str, n: &str, sealed: &[u8]) -> Option<Vec<u8>> {
    open_for(secret, &list_aad(pid, n), sealed)
}

/// An answer sealed to the request it answers (`aad`: that request's own message, which no other
/// request shares: `list_aad`, `relay::Request::msg`). The nonce goes in front; `plain` is sealed
/// in place, so a caller that reserved `SEAL_EXTRA` more bytes has it never copied.
pub fn seal_for(secret: &[u8; 32], aad: &[u8], mut plain: Vec<u8>) -> Option<Vec<u8>> {
    let nonce: [u8; 12] = random().ok()?;
    list_key(secret)?
        .seal_in_place_append_tag(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(aad),
            &mut plain,
        )
        .ok()?;
    plain.splice(0..0, nonce);
    Some(plain)
}

pub fn open_for(secret: &[u8; 32], aad: &[u8], sealed: &[u8]) -> Option<Vec<u8>> {
    open_own(secret, aad, sealed.to_vec())
}

/// `open_for` in place: a large answer is never in memory twice.
pub fn open_own(secret: &[u8; 32], aad: &[u8], mut sealed: Vec<u8>) -> Option<Vec<u8>> {
    let (nonce, body) = sealed.split_first_chunk_mut::<12>()?;
    let len = list_key(secret)?
        .open_in_place(
            aead::Nonce::assume_unique_for_key(*nonce),
            aead::Aad::from(aad),
            body,
        )
        .ok()?
        .len();
    sealed.truncate(12 + len);
    sealed.drain(..12);
    Some(sealed)
}

/// How many tags a list carries that show which bridge its sender let in (`Nearby::mark_ties`): always so many, some of
/// them only random, so that they say nothing to anybody else.
const TIES: usize = 4;

/// Two bridges that allowed each other in two knocks have a secret for each direction, and nothing that says that both are
/// one device: a `bid` is only what the other one says. Whoever holds both secrets is. `link`: the secret of the direction
/// the list is read over; the tag is made under that of the other one.
fn tie(other: &[u8; 32], nonce: &[u8; 16], link: &[u8; 32]) -> [u8; 32] {
    let msg = [b"tie\n", &nonce[..], &mac(link, b"tie")[..]].concat();
    mac(&mac(other, b"tie"), &msg)
}

/// The path of one sealed request, with its MAC.
pub fn list_path(secret: &[u8; 32], pid: &str, n: &str, etag: Option<&str>) -> String {
    let e = etag.filter(|e| etag_ok(e)).unwrap_or("");
    let m = hex(&mac(&mac(secret, b"req"), &list_msg(pid, n, e)));
    let e = if e.is_empty() {
        String::new()
    } else {
        format!("&etag={e}")
    };
    format!("/pair/{pid}/list?n={n}{e}&m={m}")
}

// ---- <data>/nearby.json ----

/// Whose a linked device is, as the owner of this bridge said on its own computer. Nothing that comes from the device is ever taken for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Whose {
    Mine,
    Other,
}

impl Whose {
    pub fn word(self) -> &'static str {
        match self {
            Whose::Mine => "mine",
            Whose::Other => "other",
        }
    }
    fn read(v: &Value) -> Option<Whose> {
        [Whose::Mine, Whose::Other]
            .into_iter()
            .find(|w| v == w.word())
    }
}

/// `PUT /nearby/own/{id}`: exactly `{"own": "mine"}` or `{"own": "other"}`.
pub fn parse_own(b: &[u8]) -> Option<Whose> {
    let m = object(b).filter(|m| m.len() == 1)?;
    Whose::read(m.get("own")?)
}

/// A bridge its owner allowed to read this one's list.
#[derive(Clone, PartialEq, Eq)]
pub struct Pair {
    pub pid: String,
    pub secret: [u8; 32],
    pub name: String,
    pub bid: String,
    pub ip: Ipv4Addr,
    pub made: u64,
    /// The owner lets it stream from this bridge too (`relay_host.rs`): off until turned on. A
    /// file without the key (before 0.9) reads as off; a 0.8 bridge ignores it and drops it on its
    /// next save, which turns streaming off, never on.
    pub stream: bool,
    /// The play link that made it (`playlink.rs`): revoking that link takes the pair away.
    pub via: Option<String>,
    /// Made by a play link, or by opening another bridge's (0.11, no `via`), and the owner has not said yet
    /// that they saw it.
    pub new: bool,
    /// The owner lets it ask this bridge to download (`wants.rs`): off until turned on. A file without the
    /// key reads as off; a bridge before 0.11 ignores it and drops it on its next save: off, never on.
    pub fetch: bool,
    /// Each request waits for the owner's yes: off unless the owner wants it.
    pub fetch_ask: bool,
    /// The most bytes its requests may hold here, one of `ROOMS`; `None`: no limit of its own.
    pub fetch_room: Option<u64>,
    /// This Mote and that one keep in step (`instep.rs`): off until the owner turns it on. As with `fetch`, a file
    /// without the key and a bridge that does not know it mean off.
    pub sync: bool,
    /// Its list says which plugins are here (`share::pair_listing`): off until the owner turns it on, as `fetch`.
    pub plugins: bool,
    /// Whose it is; `None`: the owner has not said.
    pub own: Option<Whose>,
    /// Its claim offered the other direction (0.11): this bridge may play from it too, once the owner says it
    /// is theirs (`Nearby::mine`). Kept here and not among `hosts`, so nothing can ask it before, and a bridge
    /// that does not know the field drops it.
    pub back: Option<Back>,
}

const GIB: u64 = 1 << 30;
/// What `fetch_room` may be, beside none.
pub const ROOMS: [u64; 6] = [5 * GIB, 10 * GIB, 20 * GIB, 50 * GIB, 100 * GIB, 200 * GIB];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Blocked {
    pub bid: String,
    pub name: String,
    pub at: u64,
}

impl Pair {
    /// What the owner's answer opens and closes here, the first or another than before. `fetch` as in `Nearby::set_own`.
    fn answer(&mut self, own: Whose, fetch: bool) {
        let mine = own == Whose::Mine;
        self.stream |= mine || self.own.is_none();
        (self.sync, self.plugins, self.fetch) = (mine, mine, mine && fetch);
        self.own = Some(own);
    }
}

/// A bridge that allowed this one.
#[derive(Clone, PartialEq, Eq)]
pub struct Host {
    pub id: String,
    pub pid: String,
    pub secret: [u8; 32],
    pub bid: String,
    pub ip: Ipv4Addr,
    pub port: u16,
    /// Its Tailscale address, as it said itself inside a sealed list.
    pub alt: Option<Ipv4Addr>,
    pub name: String,
    pub added: u64,
    /// The pair here made by the same claim (0.11): the same device, the other way round. It may be gone.
    pub pair: Option<String>,
    /// As `Pair::sync`: this bridge is the one that asks.
    pub sync: bool,
    /// As `Pair::own`, and the same as that of `pair`.
    pub own: Option<Whose>,
    /// It said yes to four digits, and the owner has not said yet that its screen shows them (0.11.4): who it is, nobody knows
    /// (`bothways.rs`). It has no `pair`, no `own` and no `sync` until then.
    pub look: bool,
}

impl Host {
    pub fn addr(&self) -> String {
        format!("{}:{}", self.ip, self.port)
    }
    /// What the page sees: never the secret. `reached`: the address its list last came from in this run.
    pub fn to_json(&self, reached: Option<Ipv4Addr>) -> Value {
        json!({ "id": self.id, "name": self.name, "addr": self.addr(), "added": self.added,
                "via": "nearby", "addrs": crate::remotes::shown_addrs(self.ip, self.alt),
                "reached": reached.map(|r| r.to_string()), "pair": self.pair,
                "own": self.own.map(Whose::word), "look": self.look,
                "way": crate::beside::way(self) })
    }
}

/// Visible on one network until a time, by the owner's press (`PUT /nearby` with `for`). Apart from
/// `visible` and `nets`, so its end changes nothing the owner chose without an end, and a bridge that
/// does not know of it is not visible by it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Brief {
    pub net: String,
    /// Unix seconds: the press, and the end.
    pub from: u64,
    pub until: u64,
    /// The end in this run's milliseconds. Never saved: 0, over, until `Data::settle` counts it from
    /// the times above.
    pub end: u64,
}

/// How long `for` may be, in seconds.
pub const BRIEF_S: std::ops::RangeInclusive<u64> = 60..=600;

impl Brief {
    /// Over by either clock is over, as for a play link: this run's cannot be set back, but on some
    /// systems stands still while the computer sleeps.
    fn over_at(&self, secs: u64) -> bool {
        secs >= self.until || secs + SKEW_S < self.from
    }
}

/// The network a device was linked on: a pair (`Pair::pid`) or a bridge that let this one in (`Host::id`).
#[derive(Clone, PartialEq, Eq)]
pub struct Met {
    pub who: String,
    pub home: Home,
}

/// What `nearby.json` holds. The secrets are why it is written owner-only, and why nothing that
/// carries one derives `Debug`.
#[derive(Clone, PartialEq, Eq)]
pub struct Data {
    pub bid: String,
    pub visible: bool,
    pub asks: bool,
    pub nets: Vec<String>,
    /// Networks to be found on without an end that are known by their router too (`home.rs`). Apart from `visible` and `nets`:
    /// a bridge that does not know of them is not visible by them.
    pub homes: Vec<Home>,
    /// The owner hid this bridge, and has not made it visible without an end since: linking a device keeps no network.
    pub homes_off: bool,
    /// Where a device was linked. It is found there only while that device is the owner's own (`found_at`).
    pub met: Vec<Met>,
    pub brief: Option<Brief>,
    pub pairs: Vec<Pair>,
    pub blocked: Vec<Blocked>,
    pub hosts: Vec<Host>,
}

impl Default for Data {
    fn default() -> Data {
        Data {
            bid: String::new(),
            visible: false,
            asks: true,
            nets: vec![],
            homes: vec![],
            homes_off: false,
            met: vec![],
            brief: None,
            pairs: vec![],
            blocked: vec![],
            hosts: vec![],
        }
    }
}

/// A subnet exactly as `Net::cidr` writes it.
fn cidr_ok(s: &str) -> bool {
    let Some((ip, bits)) = s.split_once('/') else {
        return false;
    };
    let (Some(ip), Ok(bits)) = (ipv4_strict(ip), bits.parse::<u32>()) else {
        return false;
    };
    if !(16..=30).contains(&bits) || !v4_private(ip) {
        return false;
    }
    let mask = (!0u32 << (32 - bits)).into();
    Net { ip, mask }.cidr() == s
}

fn twice<'a>(ids: impl Iterator<Item = &'a String>) -> bool {
    let mut seen = HashSet::new();
    ids.into_iter().any(|i| !seen.insert(i))
}

impl Data {
    pub fn file_bytes(&self) -> Vec<u8> {
        let pairs: Vec<Value> = self
            .pairs
            .iter()
            .map(|p| {
                json!({ "pid": p.pid, "secret": hex(&p.secret), "name": p.name, "bid": p.bid,
                        "ip": p.ip.to_string(), "made": p.made, "stream": p.stream,
                        "via": p.via, "new": p.new, "fetch": p.fetch,
                        "fetchAsk": p.fetch_ask, "fetchRoom": p.fetch_room, "sync": p.sync,
                        "plugins": p.plugins, "own": p.own.map(Whose::word),
                        "back": p.back.as_ref().map(Back::to_json) })
            })
            .collect();
        let blocked: Vec<Value> = self
            .blocked
            .iter()
            .map(|b| json!({ "bid": b.bid, "name": b.name, "at": b.at }))
            .collect();
        let hosts: Vec<Value> = self
            .hosts
            .iter()
            .map(|h| {
                json!({ "id": h.id, "pid": h.pid, "secret": hex(&h.secret), "bid": h.bid,
                        "ip": h.ip.to_string(), "port": h.port,
                        "alt": h.alt.map(|a| a.to_string()), "name": h.name, "added": h.added,
                        "pair": h.pair, "sync": h.sync, "own": h.own.map(Whose::word), "look": h.look })
            })
            .collect();
        let brief = self
            .brief
            .as_ref()
            .map(|b| json!({ "net": b.net, "from": b.from, "until": b.until }));
        let homes: Vec<Value> = self
            .homes
            .iter()
            .map(|h| json!({ "net": h.net, "router": h.router.digits() }))
            .collect();
        let met: Vec<Value> = self
            .met
            .iter()
            .filter(|m| self.may_count(m))
            .map(|m| json!({ "who": m.who, "net": m.home.net, "router": m.home.router.digits() }))
            .collect();
        let v = json!({ "v": VERSION, "bid": self.bid, "visible": self.visible, "asks": self.asks,
                        "nets": self.nets, "homes": homes, "homesOff": self.homes_off,
                        "met": met, "brief": brief, "pairs": pairs, "blocked": blocked, "hosts": hosts });
        serde_json::to_vec_pretty(&v).unwrap_or_default()
    }

    /// Read back a file this module wrote; every entry is checked again.
    pub fn parse_file(bytes: &[u8]) -> Result<Data, String> {
        let m = object(bytes).ok_or("not a JSON object")?;
        if m.get("v") != Some(&Value::from(VERSION)) {
            return Err("written by another version".into());
        }
        let flag = |k: &str| m.get(k).and_then(Value::as_bool).ok_or("bad flag");
        let list = |k: &str| {
            m.get(k)
                .and_then(Value::as_array)
                .ok_or("a list is missing")
        };
        let d = Data {
            bid: text(&m, "bid")
                .filter(|b| bid_ok(b))
                .ok_or("bad id")?
                .to_string(),
            visible: flag("visible")?,
            asks: flag("asks")?,
            nets: list("nets")?
                .iter()
                .map(|n| n.as_str().filter(|n| cidr_ok(n)).map(str::to_string))
                .collect::<Option<_>>()
                .ok_or("bad network")?,
            // none in a file from before; one that cannot be read is none: silent there, and no reason to lose the pairs
            homes: parse_homes(&m),
            homes_off: m.get("homesOff").is_some_and(|v| *v != Value::Bool(false)),
            met: parse_met(&m),
            // none in a file from before 0.11; one that cannot be read is none: hidden, and no reason to lose the pairs
            brief: m.get("brief").and_then(parse_brief),
            pairs: list("pairs")?
                .iter()
                .map(parse_pair)
                .collect::<Option<_>>()
                .ok_or("bad entry in pairs")?,
            blocked: list("blocked")?
                .iter()
                .map(parse_blocked)
                .collect::<Option<_>>()
                .ok_or("bad entry in blocked")?,
            hosts: list("hosts")?
                .iter()
                .map(parse_host)
                .collect::<Option<_>>()
                .ok_or("bad entry in hosts")?,
        };
        if d.nets.len() > MAX_NETS
            || d.pairs.len() > MAX_PAIRS
            || d.blocked.len() > MAX_BLOCKED
            || d.hosts.len() > MAX_REMOTES
            || twice(d.pairs.iter().map(|p| &p.pid))
            || twice(d.hosts.iter().map(|h| &h.id))
        {
            return Err("too many entries, or one twice".into());
        }
        Ok(d)
    }

    /// Findable on `net` from now on, without an end (the 4 networks chosen last are remembered).
    pub fn show_on(&mut self, net: &str) {
        self.visible = true;
        self.brief = None;
        self.homes_off = false;
        self.nets.retain(|n| n != net);
        self.nets.push(net.to_string());
        if self.nets.len() > MAX_NETS {
            self.nets.remove(0);
        }
    }

    /// The owner makes this bridge findable on the network `h` without an end. It takes the place of the same numbers without
    /// a router.
    pub fn show_at_home(&mut self, h: Home) {
        self.brief = None;
        self.homes_off = false;
        self.keep_home(h);
    }

    /// The device `who` is linked on the network `h`. That alone opens nothing: see `found_at`. Not noted where this bridge is
    /// findable by the network's numbers alone: that is the owner's own choice, and only a press changes it. Nor while the
    /// owner has it hidden. -> was anything changed?
    pub fn linked_at(&mut self, who: &str, h: Home) -> bool {
        let by_numbers = self.visible && self.nets.contains(&h.net);
        let known = self.met.iter().any(|m| m.who == who);
        let m = Met {
            who: who.to_string(),
            home: h,
        };
        if self.homes_off || by_numbers || known || !self.may_count(&m) {
            return false;
        }
        self.tidy_met();
        self.met.push(m);
        true
    }

    /// What is the device `who` to the owner, if it is linked?
    fn whose(&self, who: &str) -> Option<Option<Whose>> {
        let pair = self.pairs.iter().find(|p| p.pid == who).map(|p| p.own);
        pair.or_else(|| self.hosts.iter().find(|h| h.id == who).map(|h| h.own))
    }

    /// Is it linked still, and not somebody else's?
    fn may_count(&self, m: &Met) -> bool {
        self.whose(&m.who).is_some_and(|w| w != Some(Whose::Other))
    }

    /// Forgets where a device was linked that is gone or somebody else's now: a later "mine" keeps no network by it.
    fn tidy_met(&mut self) {
        let met = std::mem::take(&mut self.met);
        self.met = met.into_iter().filter(|m| self.may_count(m)).collect();
    }

    /// The same device the other way round was linked at the same place.
    pub(crate) fn met_too(&mut self, who: &str, new: &str) {
        if let Some(m) = self.met.iter().find(|m| m.who == who).cloned() {
            self.linked_at(new, m.home);
        }
    }

    /// The networks this bridge is found on without an end, known by their router: those of the owner's own press, and each
    /// where a device was linked that is the owner's own by his answer here. So it ends when the last of those is unlinked or
    /// becomes somebody else's.
    pub fn found_at(&self) -> Vec<Home> {
        let mut all = self.homes.clone();
        for m in &self.met {
            if self.whose(&m.who) == Some(Some(Whose::Mine)) && !all.contains(&m.home) {
                all.push(m.home.clone());
            }
        }
        all
    }

    /// The 4 chosen last are kept.
    fn keep_home(&mut self, h: Home) {
        self.nets.retain(|n| *n != h.net);
        self.visible &= !self.nets.is_empty();
        self.homes.retain(|x| *x != h);
        self.homes.push(h);
        if self.homes.len() > MAX_NETS {
            self.homes.remove(0);
        }
    }

    /// Findable on `net` for `secs` from now, and nowhere it was not findable before. Where it is findable
    /// without an end already, that stays: this never takes the owner's own choice away.
    pub fn show_for(&mut self, net: &str, secs: u64, (mono, now): Now) {
        if self.visible && self.nets.iter().any(|n| n == net) {
            return;
        }
        self.brief = Some(Brief {
            net: net.to_string(),
            from: now,
            until: now + secs,
            end: mono + secs * 1000,
        });
    }

    /// Drops the time to be visible for once it is over by either clock, for good. After a restart (`fresh`)
    /// what is left of it is counted from the file. -> whether it was dropped: then the file is to be written
    pub fn settle(&mut self, (mono, secs): Now, fresh: bool) -> bool {
        let Some(b) = &mut self.brief else {
            return false;
        };
        if !b.over_at(secs) {
            // at most 660 s: what lies further ahead was over by the line above
            let left = mono + (b.until - secs) * 1000;
            b.end = if fresh { left } else { b.end.min(left) };
            if mono < b.end {
                return false;
            }
        }
        self.brief = None;
        true
    }

    /// Not findable any more, and not on `now`, the networks this machine is on, when it is made findable
    /// again elsewhere: a VPN's, saved by 0.10.0, would otherwise come back with the home network.
    pub fn hide(&mut self, now: &[String]) {
        self.visible = false;
        self.brief = None;
        self.homes.clear();
        self.met.clear();
        self.homes_off = true;
        self.nets.retain(|n| !now.contains(n));
    }

    /// Both directions of the device `who`: a bridge that let this one in (`Host::id`) or a pair (`Pair::pid`).
    fn both_of(&mut self, who: &str) -> (Vec<&mut Host>, Option<&mut Pair>) {
        let host = self.hosts.iter().find(|h| h.id == who);
        let pid = host.map_or(Some(who), |h| h.pair.as_deref());
        let pid = pid.map(str::to_string);
        let pair = self.pairs.iter_mut().find(|p| Some(&p.pid) == pid.as_ref());
        let its = |h: &&mut Host| h.id == who || (pid.is_some() && h.pair == pid);
        let mut hosts: Vec<&mut Host> = self.hosts.iter_mut().filter(its).collect();
        if pair.is_none() {
            // that pair was taken away: from now on it is this direction alone
            hosts.iter_mut().for_each(|h| h.pair = None);
        }
        (hosts, pair)
    }

    /// Store a bridge that allowed this one. The same bridge again keeps its id and place.
    pub fn put_host(&mut self, h: Host) -> Host {
        match self.hosts.iter_mut().find(|x| x.bid == h.bid) {
            Some(x) => {
                let id = x.id.clone();
                *x = Host { id, ..h };
                let new = x.clone();
                self.met.retain(|m| m.who != new.id);
                new
            }
            None => {
                self.hosts.push(h.clone());
                h
            }
        }
    }
}

fn stored_name(e: &Value) -> Option<String> {
    let n = e.get("name")?.as_str()?;
    (!n.is_empty() && clean_name(n) == n).then(|| n.to_string())
}

fn stored_bid(e: &Value) -> Option<String> {
    let b = e.get("bid")?.as_str()?;
    bid_ok(b).then(|| b.to_string())
}

fn stored_pid(e: &Value) -> Option<String> {
    let p = e.get("pid")?.as_str()?;
    pid_ok(p).then(|| p.to_string())
}

fn parse_home(m: &Map<String, Value>) -> Option<Home> {
    Some(Home {
        net: text(m, "net").filter(|n| cidr_ok(n))?.to_string(),
        router: Mac::parse(text(m, "router")?)?,
    })
}

fn parse_homes(m: &Map<String, Value>) -> Vec<Home> {
    let one = |e: &Value| parse_home(e.as_object()?);
    let all = m.get("homes").and_then(Value::as_array);
    let all = all.into_iter().flatten().filter_map(one);
    all.take(MAX_NETS).collect()
}

/// As `homes`: one that cannot be read is none. Of a device that is not there it means nothing (`Data::found_at`).
fn parse_met(m: &Map<String, Value>) -> Vec<Met> {
    let one = |e: &Value| {
        let m = e.as_object()?;
        let who = text(m, "who").filter(|w| pid_ok(w) || crate::remotes::id_ok(w))?;
        Some(Met {
            who: who.to_string(),
            home: parse_home(m)?,
        })
    };
    let all = m.get("met").and_then(Value::as_array);
    let all = all.into_iter().flatten().filter_map(one);
    all.take(MAX_PAIRS + MAX_REMOTES).collect()
}

fn parse_brief(e: &Value) -> Option<Brief> {
    let m = e.as_object()?;
    let (from, until) = (m.get("from")?.as_u64()?, m.get("until")?.as_u64()?);
    BRIEF_S
        .contains(&until.checked_sub(from)?)
        .then_some(Brief {
            net: text(m, "net").filter(|n| cidr_ok(n))?.to_string(),
            from,
            until,
            end: 0,
        })
}

/// `fetch`, `fetchAsk` and `fetchRoom` of a stored pair. One that this version cannot read (a later one's size)
/// turns asking off and costs nothing else: setting the file aside would lose every pair.
fn parse_fetch(e: &Value, new: bool) -> (bool, bool, Option<u64>) {
    let flag = |k: &str| match e.get(k) {
        None => Some(false),
        Some(v) => v.as_bool(),
    };
    let room = match e.get("fetchRoom") {
        None | Some(Value::Null) => Some(None),
        Some(v) => v.as_u64().filter(|r| ROOMS.contains(r)).map(Some),
    };
    match (flag("fetch"), flag("fetchAsk"), room) {
        (Some(on), Some(ask), Some(room)) => (on && !new, ask, room),
        (_, ask, room) => (false, ask.unwrap_or(true), room.flatten()),
    }
}

/// `sync` of a stored entry: only `true` is on.
fn parse_sync(e: &Value) -> bool {
    e.get("sync") == Some(&Value::Bool(true))
}

/// `own` of a stored entry. One that cannot be read is no answer.
fn stored_own(e: &Value) -> Option<Whose> {
    e.get("own").and_then(Whose::read)
}

fn parse_pair(e: &Value) -> Option<Pair> {
    let new = match e.get("new") {
        None => false,
        Some(v) => v.as_bool()?,
    };
    let (fetch, fetch_ask, fetch_room) = parse_fetch(e, new);
    Some(Pair {
        pid: stored_pid(e)?,
        secret: unhex(e.get("secret")?.as_str()?)?,
        name: stored_name(e)?,
        bid: stored_bid(e)?,
        ip: ipv4_strict(e.get("ip")?.as_str()?)?,
        made: e.get("made")?.as_u64()?,
        stream: match e.get("stream") {
            None => false,
            Some(v) => v.as_bool()?,
        },
        via: match e.get("via") {
            None | Some(Value::Null) => None,
            Some(v) => {
                let v = v.as_str().filter(|v| crate::share::link_id_ok(v))?;
                Some(v.to_string())
            }
        },
        new,
        fetch,
        fetch_ask,
        fetch_room,
        sync: parse_sync(e) && !new,
        plugins: e.get("plugins") == Some(&Value::Bool(true)),
        own: stored_own(e),
        // one that cannot be read is none: less access, and no reason to lose the pairs
        back: e.get("back").and_then(Back::parse),
    })
}

fn parse_blocked(e: &Value) -> Option<Blocked> {
    Some(Blocked {
        bid: stored_bid(e)?,
        name: stored_name(e)?,
        at: e.get("at")?.as_u64()?,
    })
}

fn parse_host(e: &Value) -> Option<Host> {
    let port = u16::try_from(e.get("port")?.as_u64()?).ok()?;
    let ip = ipv4_strict(e.get("ip")?.as_str()?)
        .filter(|ip| crate::remotes::remote_dest_ok(*ip, port, None))?;
    let alt = match e.get("alt") {
        None | Some(Value::Null) => None,
        Some(a) => Some(ipv4_strict(a.as_str()?).filter(|a| crate::share::v4_cgnat(*a))?),
    };
    let id = e.get("id")?.as_str().filter(|i| crate::remotes::id_ok(i))?;
    Some(Host {
        id: id.to_string(),
        pid: stored_pid(e)?,
        secret: unhex(e.get("secret")?.as_str()?)?,
        bid: stored_bid(e)?,
        ip,
        port,
        alt,
        name: stored_name(e)?,
        added: e.get("added")?.as_u64()?,
        pair: e
            .get("pair")
            .and_then(Value::as_str)
            .filter(|p| pid_ok(p))
            .map(str::to_string),
        sync: parse_sync(e),
        own: stored_own(e),
        // a file from before has none; what cannot be read is a doubt
        look: e.get("look").is_some_and(|l| *l != Value::Bool(false)),
    })
}

// ---- what the page and other bridges send ----

/// A `POST /knock` body, checked.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Knock {
    pub pk: [u8; 32],
    pub hpk: [u8; 32],
    pub bid: String,
    pub name: String,
    pub c: [u8; 32],
    pub gn: Option<[u8; 16]>,
    /// The other direction, offered (`bothways.rs`).
    pub back: Option<Back>,
}

/// Exactly `v`, `pk`, `hpk`, `bid`, `name`, `c`, and `gn` once it is revealed, then with `both` when it offers the
/// other direction. The name must then be clean as sent: the secret is made with it.
pub fn parse_knock(b: &[u8]) -> Option<Knock> {
    if b.len() > KNOCK_BODY_LIMIT {
        return None;
    }
    let m = object(b)?;
    let gn = match m.get("gn") {
        None => None,
        Some(g) => Some(unhex(g.as_str()?)?),
    };
    let back = match m.get("both") {
        None => None,
        Some(b) if gn.is_some() => Some(Back::parse(b)?),
        Some(_) => return None,
    };
    let fields = 6 + usize::from(gn.is_some()) + usize::from(back.is_some());
    if m.len() != fields || m.get("v") != Some(&json!(1)) {
        return None;
    }
    let name = sent_name(&m)?;
    if back.is_some() && text(&m, "name") != Some(name.as_str()) {
        return None;
    }
    Some(Knock {
        pk: unhex(text(&m, "pk")?)?,
        hpk: unhex(text(&m, "hpk")?)?,
        bid: text(&m, "bid").filter(|b| bid_ok(b))?.to_string(),
        name,
        c: unhex(text(&m, "c")?)?,
        gn,
        back,
    })
}

/// The owner's answer to one request.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Verdict {
    pub rid: String,
    pub allow: bool,
    pub block: bool,
    /// Allowed to stream from this bridge as well (`Pair::stream`).
    pub stream: bool,
    /// And this bridge asks that one too, where it offered that (`bothways.rs`).
    pub back: bool,
}

/// `{"rid", "allow", "block"}` and, with an allow only, `"stream"` and `"both"`; never allow and block at once.
pub fn parse_answer(b: &[u8]) -> Option<Verdict> {
    let more = ["stream", "both"];
    let m = object(b)?;
    if m.len() != 3 + more.iter().filter(|k| m.contains_key(**k)).count() {
        return None;
    }
    let yes = |k: &str| m.get(k).map_or(Some(false), Value::as_bool);
    let rid = text(&m, "rid").filter(|r| crate::remotes::id_ok(r))?;
    let v = Verdict {
        rid: rid.to_string(),
        allow: m.get("allow")?.as_bool()?,
        block: m.get("block")?.as_bool()?,
        stream: yes("stream")?,
        back: yes("both")?,
    };
    (!(v.allow && v.block) && (v.allow || !(v.stream || v.back))).then_some(v)
}

/// What the owner may change about one pair.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PairChange {
    Stream(bool),
    /// The owner saw the new pair.
    Seen,
    /// It may ask this bridge to download; each time with a question; at most so many bytes.
    Fetch(bool),
    FetchAsk(bool),
    FetchRoom(Option<u64>),
    /// Its list says which plugins are here.
    Plugins(bool),
}

/// `PUT /nearby/pairs/{pid}`: exactly one of `{"stream": bool}`, `{"seen": true}`, `{"fetch": bool}`,
/// `{"fetchAsk": bool}`, `{"fetchRoom": one of ROOMS or null}` and `{"plugins": bool}`; the route also takes `seen` with `back` beside it (`seen_change`).
pub fn parse_pair_change(b: &[u8]) -> Option<PairChange> {
    let m = object(b).filter(|m| m.len() == 1)?;
    let (k, v) = m.iter().next()?;
    match (k.as_str(), v) {
        ("stream", v) => v.as_bool().map(PairChange::Stream),
        ("seen", Value::Bool(true)) => Some(PairChange::Seen),
        ("fetch", v) => v.as_bool().map(PairChange::Fetch),
        ("fetchAsk", v) => v.as_bool().map(PairChange::FetchAsk),
        ("plugins", v) => v.as_bool().map(PairChange::Plugins),
        ("fetchRoom", Value::Null) => Some(PairChange::FetchRoom(None)),
        ("fetchRoom", v) => {
            let r = v.as_u64().filter(|r| ROOMS.contains(r))?;
            Some(PairChange::FetchRoom(Some(r)))
        }
        _ => None,
    }
}

/// `PUT /nearby/pairs/{pid}` with exactly `{"seen": true}`: the owner saw the new pair. With `"back": true`
/// beside it: it is theirs, and this bridge plays from it too. -> that `back`
pub fn seen_change(b: &[u8]) -> Option<bool> {
    let yes = Some(&Value::Bool(true));
    let m = object(b).filter(|m| m.get("seen") == yes)?;
    match m.len() {
        1 => Some(false),
        2 if m.get("back") == yes => Some(true),
        _ => None,
    }
}

/// What came of a change to a pair's asking (`Nearby::set_fetch`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FetchSet {
    Done,
    /// No such pair.
    Missing,
    /// A claim made it (a play link's, or this bridge's own of another's) and the owner has not said that they
    /// saw it: it cannot be let ask yet.
    New,
    /// This bridge waits for the word that its screen shows the digits, as `AnswerErr::Held`.
    Held,
    /// No change of this kind.
    Other,
}

/// `{"bid"}` of a bridge a search found, and with `"both": true` that the other direction is offered to it. The page that
/// sends this can show the question that follows (`bothways.rs`).
pub fn parse_ask(b: &[u8]) -> Option<(String, bool)> {
    let m = object(b)?;
    let both = match m.get("both") {
        None => false,
        Some(b) => b.as_bool()?,
    };
    if m.len() != 1 + usize::from(m.contains_key("both")) {
        return None;
    }
    let bid = text(&m, "bid").filter(|b| bid_ok(b))?;
    Some((bid.to_string(), both))
}

/// What `PUT /nearby` may change.
#[derive(Debug, PartialEq, Eq)]
pub enum Change {
    Visible(bool),
    Asks(bool),
    /// Visible on the network this machine is on now.
    Here,
    /// The same, for so many seconds.
    HereFor(u64),
}

/// Exactly one of `{"visible": bool}`, `{"asks": bool}`, `{"here": true}`, or `{"here": true, "for": 60..600}`.
/// A bridge before 0.11 refuses the last one, so it is never taken for "without an end".
pub fn parse_change(b: &[u8]) -> Option<Change> {
    let m = object(b)?;
    if let Some(secs) = m.get("for") {
        let here = m.len() == 2 && m.get("here") == Some(&Value::Bool(true));
        let secs = secs.as_u64().filter(|s| BRIEF_S.contains(s))?;
        return here.then_some(Change::HereFor(secs));
    }
    if m.len() != 1 {
        return None;
    }
    let (k, v) = m.iter().next()?;
    match (k.as_str(), v.as_bool()?) {
        ("visible", on) => Some(Change::Visible(on)),
        ("asks", on) => Some(Change::Asks(on)),
        ("here", true) => Some(Change::Here),
        _ => None,
    }
}

// ---- asking, host side ----

enum AskState {
    /// The commitment is not opened yet: the owner does not see it.
    Closed,
    Waiting {
        code: String,
        secret: [u8; 32],
    },
    Allowed {
        pid: String,
        tag: [u8; 32],
        /// To an offer of the other direction: was it taken up?
        both: Option<bool>,
        until: u64,
    },
}

struct Ask {
    rid: String,
    pk: [u8; 32],
    c: [u8; 32],
    gn: Option<[u8; 16]>,
    hn: [u8; 16],
    bid: String,
    name: String,
    ip: Ipv4Addr,
    at: u64,
    polled: u64,
    back: Option<Back>,
    state: AskState,
}

impl Ask {
    /// Not answered yet.
    fn open(&self) -> bool {
        !matches!(self.state, AskState::Allowed { .. })
    }
    /// The code, once the owner may see the request.
    fn shown(&self) -> Option<&str> {
        match &self.state {
            AskState::Waiting { code, .. } => Some(code),
            _ => None,
        }
    }
    fn left(&self, now: u64) -> u64 {
        (self.at + ASK_TTL_MS).saturating_sub(now) / 1000
    }
}

struct Cool {
    ip: Ipv4Addr,
    bid: String,
    until: u64,
}

/// The device that claimed a play link, for as long as its answer may have to be given again.
struct Won {
    link: String,
    pk: [u8; 32],
    ip: Ipv4Addr,
    pid: String,
    yes: Value,
    until: u64,
}

/// A knock's answer: status and JSON (an empty body when `None`).
pub type Reply = (u16, Option<Value>);

fn nothing() -> Reply {
    (404, None)
}

fn opened(a: &Ask) -> Reply {
    // `both`: an offer of the other direction is understood; a bridge that does not know the word passes over it
    let v = json!({ "v": 1, "state": "open", "hn": hex(&a.hn), "both": true });
    (200, Some(v))
}

#[derive(Debug, PartialEq, Eq)]
pub enum AnswerErr<E> {
    /// The request is gone (it expired, or another page answered it).
    Gone,
    /// 16 bridges are allowed already.
    Full,
    /// This device waits for the press that says that its screen says "linked" (`bothways.rs`): that comes first.
    Held,
    Save(E),
}

// ---- asking, guest side ----

/// What an answer means for the guest.
#[derive(Debug, PartialEq, Eq)]
pub enum Step {
    /// The host is committed to its value: open ours.
    Reveal,
    Wait,
    /// Allowed, and proven by a tag only the host can make.
    Yes(String),
    /// Denied or blocked.
    No,
    /// It takes no requests now (turned off, hidden, or another network): nobody said no.
    Off,
    /// The host restarted: its key is another one.
    Gone,
    Busy,
    /// No usable answer this time.
    Silent,
    /// Not how a bridge answers, or it changed its value: the ask ends.
    Bad,
}

/// One ask in progress. Its key and its value live only as long as it does.
pub struct Asker {
    who: Parties,
    name: String,
    gn: [u8; 16],
    hn: Option<[u8; 16]>,
    secret: [u8; 32],
    /// The other direction, and the pair's secret with it in it (`bothways::secret`).
    offer: Option<(Back, [u8; 32])>,
    /// That bridge understands the offer: it is in the reveal, and every `yes` must fit it.
    offered: bool,
    noted: bool,
}

impl Asker {
    #[cfg(test)]
    pub fn new(f: &Found, own_bid: &str, own_name: &str) -> Result<Asker, String> {
        Asker::with_offer(f, own_bid, own_name, None)
    }

    /// `back`: the pair this bridge would make for the other one, if it offers that.
    pub fn with_offer(
        f: &Found,
        own_bid: &str,
        own_name: &str,
        back: Option<Back>,
    ) -> Result<Asker, String> {
        let key = KeyPair::new()?;
        let who = Parties {
            gpk: key.pk,
            hpk: f.pk,
            gbid: own_bid.to_string(),
            hbid: f.bid.clone(),
        };
        let secret = derive(&key, &f.pk, &who).ok_or("that bridge's key is not usable")?;
        let name = clean_name(own_name);
        let offer = back.and_then(|b| {
            let s = crate::bothways::secret(&key, &f.pk, &who, &b, &name)?;
            Some((b, s))
        });
        Ok(Asker {
            who,
            name,
            gn: random()?,
            hn: None,
            secret,
            offer,
            offered: false,
            noted: false,
        })
    }

    /// The body to post: our value is in it only once the host is committed to its own.
    pub fn body(&self) -> Value {
        let c = commitment(&self.who.gpk, &self.gn);
        let mut v = json!({ "v": 1, "pk": hex(&self.who.gpk), "hpk": hex(&self.who.hpk),
                            "bid": self.who.gbid, "name": self.name, "c": hex(&c) });
        if self.hn.is_some() {
            v["gn"] = hex(&self.gn).into();
            if let Some((b, _)) = self.taken() {
                v["both"] = b.to_json();
            }
        }
        v
    }

    /// The offer, once that bridge said that it understands one.
    fn taken(&self) -> Option<&(Back, [u8; 32])> {
        self.offer.as_ref().filter(|_| self.offered)
    }

    /// The offer, if the `yes` said that it was taken up.
    pub fn noted(&self) -> Option<Back> {
        let (b, _) = self.taken().filter(|_| self.noted)?;
        Some(b.clone())
    }

    /// Computable once the host sent its value. Of the secret without the offer: that is chosen after the host's value is
    /// known, so somebody between could try offers until the digits fit (`bothways.rs`).
    pub fn code(&self) -> Option<String> {
        self.hn.map(|hn| code_of(&self.secret, &self.gn, &hn))
    }

    pub fn secret(&self) -> [u8; 32] {
        self.taken().map_or(self.secret, |(_, s)| *s)
    }

    pub fn step(&mut self, status: u16, v: &Value) -> Step {
        let committed = self.hn.is_some();
        match status {
            200 => {}
            409 => return Step::Gone,
            429 if committed => return Step::Wait,
            429 => return Step::Busy,
            404 if !committed => return Step::Off,
            _ => return Step::Silent,
        }
        if v.get("v") != Some(&json!(1)) {
            return Step::Bad;
        }
        let field = |k: &str| v.get(k).and_then(Value::as_str);
        match field("state") {
            Some("open") => match field("hn").and_then(unhex) {
                Some(hn) if *self.hn.get_or_insert(hn) == hn => {
                    if !committed {
                        self.offered = self.offer.is_some() && v.get("both") == Some(&json!(true));
                    }
                    Step::Reveal
                }
                _ => Step::Bad,
            },
            Some("no") => Step::No,
            Some("wait") if committed => Step::Wait,
            Some("yes") if committed => {
                let pid = field("pid").filter(|p| pid_ok(p));
                let both = v.get("both").and_then(Value::as_bool);
                let both = both.filter(|_| self.taken().is_some());
                match (pid, field("tag").and_then(unhex::<32>)) {
                    // who offered takes no yes to anything else, also not to an ask without the offer
                    (Some(p), Some(t))
                        if both.is_some() == self.taken().is_some()
                            && mac_ok(&self.secret(), &yes_msg(p, both), &t) =>
                    {
                        self.noted = both == Some(true);
                        Step::Yes(p.to_string())
                    }
                    _ => Step::Bad,
                }
            }
            _ => Step::Bad,
        }
    }
}

/// Post the ask's body once and read the answer. The caller passes only an address a search
/// recorded; it must still be one this bridge may call.
pub async fn exchange(scope: Scope, a: &mut Asker, ip: Ipv4Addr, port: u16) -> Step {
    let body = a.body().to_string();
    match post_knock(scope, (ip, port), None, body).await {
        Some((status, v)) => a.step(status, &v),
        None => Step::Silent,
    }
}

/// One `POST /knock` to an address this bridge may call, sent from `from` (one of this machine's own) when
/// given. `None`: no answer, or not an address to call.
pub(crate) async fn post_knock(
    scope: Scope,
    (ip, port): (Ipv4Addr, u16),
    from: Option<Ipv4Addr>,
    body: String,
) -> Option<(u16, Value)> {
    if !crate::remotes::dest_allowed(scope, ip, port) {
        return None;
    }
    let go = async {
        let mut res = crate::remotes::client_from(from)
            .ok()?
            .post(format!("http://{ip}:{port}{}", crate::share::KNOCK))
            .header("content-type", "application/json")
            .body(body)
            .send()
            .await
            .ok()?;
        let status = res.status().as_u16();
        let mut out = Vec::new();
        while let Some(c) = res.chunk().await.ok()? {
            if out.len() + c.len() > KNOCK_ANSWER_MAX {
                return Some((status, Value::Null));
            }
            out.extend_from_slice(&c);
        }
        Some((status, serde_json::from_slice(&out).unwrap_or(Value::Null)))
    };
    tokio::time::timeout(KNOCK_TIMEOUT, go).await.ok().flatten()
}

/// The opening of an ask: commit, then reveal. `Wait` when the owner now sees it. `alive`: the ask was
/// not cancelled; without the reveal its owner never sees it.
pub async fn begin(
    scope: Scope,
    a: &mut Asker,
    ip: Ipv4Addr,
    port: u16,
    alive: impl Fn() -> bool,
) -> Step {
    if !alive() {
        return Step::Silent;
    }
    match exchange(scope, a, ip, port).await {
        Step::Reveal if !alive() => Step::Silent,
        Step::Reveal => match exchange(scope, a, ip, port).await {
            Step::Reveal => Step::Bad,
            s => s,
        },
        // an answer to a value we have not sent
        Step::Wait | Step::Yes(_) => Step::Bad,
        s => s,
    }
}

/// Where an ask stands after one more poll. `missed`: polls in a row without an answer. When the time
/// is up the host has forgotten the request and answers as if it never saw it: a timeout too.
pub fn next_state(step: &Step, missed: &mut u32, waited_ms: u64) -> &'static str {
    if !matches!(step, Step::Silent) {
        *missed = 0;
    }
    match step {
        Step::Yes(_) => "yes",
        Step::No => "no",
        Step::Off => "off",
        Step::Gone => "gone",
        Step::Busy => "busy",
        Step::Bad | Step::Reveal => "bad",
        Step::Silent | Step::Wait if waited_ms >= ASK_TTL_MS => "timeout",
        Step::Silent => {
            *missed += 1;
            if *missed >= 3 {
                "silent"
            } else {
                "wait"
            }
        }
        Step::Wait => "wait",
    }
}

/// How an ask reaches the other bridge, and how it tells the time.
pub struct Line<C> {
    pub scope: Scope,
    /// The other bridge is still on a network this machine is on.
    pub near: bool,
    pub every: Duration,
    /// The clock of `Out::at`.
    pub clock: C,
}

/// However a run ends (an early return, a panic, its task dropped), its ask does not stay "wait" with
/// nobody asking.
struct Ends<'a> {
    cell: &'a Mutex<Nearby>,
    id: &'a str,
}

impl Drop for Ends<'_> {
    fn drop(&mut self) {
        // never a second panic here
        let mut n = self.cell.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(o) = n.waiting(self.id) {
            (o.state, o.code) = ("error", None);
        }
    }
}

/// One ask whose entry is in `out`, from the first knock to its end. `shown` gets the entry once the
/// other owner sees the request or it was not taken; nothing when it was cancelled before that. Then
/// the answer is asked for until there is one, the time is up, or the entry is gone (cancelled). A yes
/// goes to `keep`, which stores the bridge with `Nearby::keep`; its last part is the other direction, if that
/// bridge took the offer up.
pub async fn run_ask<F: Future<Output = ()>>(
    cell: &Mutex<Nearby>,
    id: &str,
    f: &Found,
    mut asker: Asker,
    line: Line<impl Fn() -> u64>,
    shown: oneshot::Sender<Value>,
    keep: impl FnOnce(String, [u8; 32], Option<Back>) -> F,
) {
    let _ends = Ends { cell, id };
    let step = if line.near {
        let alive = || cell.lock().unwrap().waiting(id).is_some();
        begin(line.scope, &mut asker, f.ip, f.port, alive).await
    } else {
        Step::Silent
    };
    let mut missed = 2; // an ask that cannot even begin is not tried again
    let state = next_state(&step, &mut missed, 0);
    {
        let mut n = cell.lock().unwrap();
        let Some(o) = n.waiting(id) else { return };
        o.state = state;
        o.code = asker.code().filter(|_| state == "wait");
        // the page may be gone; the ask goes on without it
        let _ = shown.send(o.to_json((line.clock)()));
    }
    if state != "wait" {
        return;
    }
    let mut missed = 0;
    loop {
        tokio::time::sleep(line.every).await;
        if cell.lock().unwrap().waiting(id).is_none() {
            return;
        }
        let step = exchange(line.scope, &mut asker, f.ip, f.port).await;
        let state = {
            let mut n = cell.lock().unwrap();
            let Some(o) = n.waiting(id) else { return };
            let state = next_state(&step, &mut missed, (line.clock)().saturating_sub(o.at));
            if !matches!(state, "wait" | "yes") {
                (o.state, o.code) = (state, None);
            }
            state
        };
        match step {
            Step::Yes(pid) => return keep(pid, asker.secret(), asker.noted()).await,
            _ if state != "wait" => return,
            _ => {}
        }
    }
}

/// Run an ask on a task of its own and wait for what the page is shown. A page that closes drops only
/// the waiting. `None`: the ask ended before there was anything to show.
pub async fn on_its_own(
    run: impl Future<Output = ()> + Send + 'static,
    shown: oneshot::Receiver<Value>,
) -> Option<Value> {
    tokio::spawn(run);
    shown.await.ok()
}

/// An ask as the page sees it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Out {
    pub id: String,
    pub bid: String,
    pub name: String,
    pub addr: String,
    pub code: Option<String>,
    /// `wait`, `yes`, `no`, `timeout`, `silent`, `gone`, `busy`, `bad`, `full` or `error`.
    pub state: &'static str,
    pub at: u64,
    /// The connected bridge's id once allowed.
    pub remote: Option<String>,
}

impl Out {
    pub fn to_json(&self, now: u64) -> Value {
        let left = (self.at + ASK_TTL_MS).saturating_sub(now) / 1000;
        json!({ "id": self.id, "bid": self.bid, "name": self.name, "addr": self.addr,
                "code": self.code, "state": self.state, "left": left, "remote": self.remote })
    }
}

// ---- everything of this run ----

/// What `GET /nearby` needs to know from outside.
pub struct Facts<'a> {
    pub name: &'a str,
    /// The network this machine is on now.
    pub here: Option<String>,
    /// All of its networks, that one too, as nearby.json names them (`home_nets`).
    pub nets: Vec<String>,
    /// The discovery port is open.
    pub port: bool,
    /// The page that asks is on this bridge's own computer.
    pub own: bool,
}

pub struct Nearby {
    pub data: Data,
    key: KeyPair,
    asks: Vec<Ask>,
    /// What `playlink::host_nonce` is made from, in this run only.
    run: [u8; 32],
    won: Vec<Won>,
    /// Play knocks with a wrong MAC: a limit apart from `knocks`, so neither uses up the other.
    bad: Window,
    knocks: Window,
    replies: Window,
    cool: Vec<Cool>,
    held: Vec<(u64, Ipv4Addr)>,
    listed: HashMap<String, u64>,
    used: HashMap<String, (u64, IpAddr)>,
    seen: Vec<Found>,
    /// The routers of the networks this machine is on, as last read (`neighbours::routers`): each look at who can find
    /// this bridge reads them first.
    pub routers: Vec<Router>,
    pub out: Vec<Out>,
    /// A time to be visible for is over, and the file does not say so yet.
    pub unsaved: bool,
    /// The other direction of a four-digit knock, on either side, until it is settled (`bothways.rs`). In memory only.
    pub(crate) holds: Vec<crate::bothways::Hold>,
    pub(crate) looks: Vec<crate::bothways::Look>,
    pub(crate) returns: Vec<crate::bothways::Return>,
}

impl Nearby {
    /// `data` as loaded; a first start makes the install id (then `true`: save it).
    pub fn new(mut data: Data) -> Result<(Nearby, bool), String> {
        let fresh = data.bid.is_empty();
        if fresh {
            data.bid = hex(&random::<8>()?);
        }
        let n = Nearby {
            data,
            key: KeyPair::new()?,
            asks: vec![],
            run: random()?,
            won: vec![],
            bad: Window::new(5, 600_000, 40, 600_000),
            knocks: Window::new(3, 600_000, 12, 600_000),
            replies: Window::new(1, 1000, 20, 1000),
            cool: vec![],
            held: vec![],
            listed: HashMap::new(),
            used: HashMap::new(),
            seen: vec![],
            routers: vec![],
            out: vec![],
            unsaved: false,
            holds: vec![],
            looks: vec![],
            returns: vec![],
        };
        Ok((n, fresh))
    }

    fn sweep(&mut self, now: u64) {
        self.asks.retain(|a| match a.state {
            AskState::Closed => now < a.at + REVEAL_MS,
            AskState::Waiting { .. } => now < a.at + ASK_TTL_MS && now < a.polled + ABANDONED_MS,
            // never a yes for access that was taken away meanwhile
            AskState::Allowed { until, ref pid, .. } => {
                now < until && self.data.pairs.iter().any(|p| p.pid == *pid)
            }
        });
        self.cool.retain(|c| now < c.until);
        self.held.retain(|(at, _)| now < at + HELD_MS);
    }

    fn hold_back(&mut self, now: u64, src: Ipv4Addr) -> Reply {
        self.held.retain(|(_, s)| *s != src);
        if self.held.len() < 64 {
            self.held.push((now, src));
        }
        (429, None)
    }

    /// Is `src` on a home network the owner made this bridge visible on? Where two overlap its address does
    /// not tell which it is on, so either counts.
    fn shown_on(&self, nets: &[Net], src: Ipv4Addr) -> bool {
        links_of(nets, src).any(|n| self.data.nets.contains(&n.cidr()))
    }

    /// `Data::settle`, before each look at who can find this bridge.
    pub fn settle(&mut self, now: Now) {
        self.unsaved |= self.data.settle(now, false);
        self.settle_both(now);
    }

    /// The network this bridge is visible on for a time, while that time runs.
    fn brief_net(&self, now: u64) -> Option<&Brief> {
        self.data.brief.as_ref().filter(|b| now < b.end)
    }

    /// Is `src` on the network this bridge is visible on for a time?
    fn shown_briefly(&self, now: u64, nets: &[Net], src: Ipv4Addr) -> bool {
        self.brief_net(now)
            .is_some_and(|b| links_of(nets, src).any(|n| n.cidr() == b.net))
    }

    /// May a bridge at `src` find this one now, and start to ask?
    fn findable(&self, now: u64, nets: &[Net], src: Ipv4Addr) -> bool {
        (self.data.visible && self.shown_on(nets, src))
            || self.shown_briefly(now, nets, src)
            || on_link(nets, src).is_some_and(|n| self.at_home(&n.cidr()))
    }

    /// Is `net`, which this machine is on now, one this bridge is found on for good?
    pub fn at_home(&self, net: &str) -> bool {
        home::is_home(&self.data.found_at(), &self.routers, net)
    }

    /// The answer to a search, or silence. `nets`: this machine's home networks; `asked`: those of them
    /// that are no VPN's or virtual switch's (`asked_nets`), whose addresses an answer may name.
    #[allow(clippy::too_many_arguments)]
    pub fn discovery(
        &mut self,
        now: u64,
        b: &[u8],
        src: Ipv4Addr,
        (nets, asked): (&[Net], &[Net]),
        name: &str,
        port: u16,
    ) -> Option<Vec<u8>> {
        let nonce = parse_query(b)?;
        if !self.findable(now, nets, src) || !self.replies.take(now, src) {
            return None;
        }
        let ips = match nonce.starts_with(READS_MORE) {
            true => self.shown_addresses(now, asked),
            false => Vec::new(),
        };
        Some(reply_for(
            &nonce,
            &self.data.bid,
            name,
            port,
            &self.key.pk,
            &ips,
        ))
    }

    /// This computer's addresses on the networks among `asked` that the owner made this bridge visible on.
    fn shown_addresses(&self, now: u64, asked: &[Net]) -> Vec<Ipv4Addr> {
        let brief = self.brief_net(now);
        let shown = |n: &&Net| {
            let c = n.cidr();
            (self.data.visible && self.data.nets.contains(&c))
                || brief.is_some_and(|b| b.net == c)
                || self.at_home(&c)
        };
        let mut out: Vec<Ipv4Addr> = Vec::new();
        for n in asked.iter().filter(shown) {
            if !out.contains(&n.ip) {
                out.push(n.ip);
            }
        }
        out
    }

    /// One `POST /knock`, after the request itself was checked (`share::knock_request_ok`).
    pub fn knock(&mut self, now: u64, src: Ipv4Addr, nets: &[Net], k: &Knock) -> Reply {
        self.sweep(now);
        // a bridge that was just allowed still gets its yes
        let allowed = self.asks.iter().any(|a| a.pk == k.pk && !a.open());
        // hidden since: a request already here goes on, for the address it came from
        let known = self.asks.iter().any(|a| a.pk == k.pk && a.ip == src);
        let findable = self.findable(now, nets, src);
        let reached =
            findable || self.shown_on(nets, src) || (known && on_link(nets, src).is_some());
        if !(self.data.asks || allowed) || !reached {
            return nothing();
        }
        if k.hpk != self.key.pk {
            return (409, Some(json!({ "state": "gone" })));
        }
        if let Some(i) = self.asks.iter().position(|a| a.pk == k.pk) {
            return self.known_knock(now, src, k, i);
        }
        if self.data.blocked.iter().any(|b| b.bid == k.bid)
            || self.cool.iter().any(|c| c.ip == src || c.bid == k.bid)
        {
            return (200, Some(json!({ "v": 1, "state": "no" })));
        }
        // a value without its commitment is an ask that ended here; and while hidden, whoever
        // found this bridge earlier starts nothing new
        if k.gn.is_some() || !findable {
            return nothing();
        }
        // one request per address: a new one takes the place of the last
        let others = self.asks.iter().filter(|a| a.open() && a.ip != src).count();
        if others >= MAX_PENDING || !self.knocks.take(now, src) {
            return self.hold_back(now, src);
        }
        self.asks.retain(|a| !a.open() || a.ip != src);
        let (Ok(hn), Ok(rid)) = (random::<16>(), random::<4>()) else {
            return (500, None);
        };
        let a = Ask {
            rid: hex(&rid),
            pk: k.pk,
            c: k.c,
            gn: None,
            hn,
            bid: k.bid.clone(),
            name: or_ip(&k.name, src),
            ip: src,
            at: now,
            polled: now,
            back: None,
            state: AskState::Closed,
        };
        let r = opened(&a);
        self.asks.push(a);
        r
    }

    /// A knock whose key is known: the reveal, or a poll.
    fn known_knock(&mut self, now: u64, src: Ipv4Addr, k: &Knock, i: usize) -> Reply {
        let a = &mut self.asks[i];
        if a.ip != src {
            return nothing(); // bound to the address that asked first
        }
        let honest = same(&a.c, &k.c)
            && a.bid == k.bid
            && match (&a.gn, &k.gn) {
                (None, Some(gn)) => same(&commitment(&a.pk, gn), &a.c),
                // and the offer it was opened with
                (Some(x), Some(y)) => same(x, y) && a.back == k.back,
                _ => true,
            }
            && (k.back.is_none() || a.name == or_ip(&k.name, src));
        if !honest {
            // another value than the one it committed to: the ask ends, and costs a second knock
            self.asks.remove(i);
            self.knocks.charge(now, src);
            return nothing();
        }
        let Some(gn) = k.gn else {
            // the first knock again (its answer was lost), but never after the reveal
            return if a.gn.is_none() { opened(a) } else { nothing() };
        };
        if a.gn.is_none() {
            let who = Parties {
                gpk: a.pk,
                hpk: self.key.pk,
                gbid: a.bid.clone(),
                hbid: self.data.bid.clone(),
            };
            let Some(secret) = derive(&self.key, &a.pk, &who) else {
                self.asks.remove(i);
                return (400, None);
            };
            // the digits never depend on the offer, and the pair always does
            let code = code_of(&secret, &gn, &a.hn);
            let secret = match &k.back {
                None => Some(secret),
                Some(b) => crate::bothways::secret(&self.key, &a.pk, &who, b, &k.name),
            };
            let Some(secret) = secret else {
                self.asks.remove(i);
                return (400, None);
            };
            a.gn = Some(gn);
            a.back = k.back.clone();
            a.state = AskState::Waiting { code, secret };
        } else if now < a.polled + POLL_MIN_MS {
            return (429, None);
        }
        a.polled = now;
        let v = match &a.state {
            AskState::Allowed { pid, tag, both, .. } => {
                let mut v = json!({ "v": 1, "state": "yes", "pid": pid, "tag": hex(tag) });
                if let Some(b) = both {
                    v["both"] = (*b).into();
                }
                v
            }
            _ => json!({ "v": 1, "state": "wait", "ttl": a.left(now) }),
        };
        (200, Some(v))
    }

    /// A `"v": 2` knock: the claim of a play link. `now`: this run's milliseconds and Unix seconds;
    /// `links`: the play links, as stored, and how many bridges are connected by a link. The MAC is checked before anything else, and a wrong one is
    /// told nothing. The first right reveal uses the link up (`spend`, saved), then adds a pair that may
    /// play from here (`save`), then is answered: a crash or a failed write in between leaves a used link
    /// and no pair. It never replaces a pair, whatever `bid` it claims, and asks neither `visible` nor
    /// `asks`: making the link was the owner's word.
    pub fn play_knock<E>(
        &mut self,
        (now, secs): (u64, u64),
        src: Ipv4Addr,
        (links, linked): (&[crate::playlink::Play], usize),
        k: &crate::playlink::PlayKnock,
        spend: impl FnOnce(&str) -> Result<(), E>,
        save: impl FnOnce(&Data) -> Result<(), E>,
    ) -> Reply {
        use crate::playlink::{ended, host_nonce, opened, yes, LinkKey};
        let who = Parties {
            gpk: k.pk,
            hpk: self.key.pk,
            gbid: k.bid.clone(),
            hbid: self.data.bid.clone(),
        };
        let found = links.iter().find_map(|l| {
            let key = LinkKey::of(&l.key)?;
            let hn = host_nonce(&self.run, &l.id, src, k);
            k.proves(&key, &who, &hn).then_some((l, key, hn))
        });
        let Some((link, key, hn)) = found else {
            return if self.bad.take(now, src) {
                nothing()
            } else {
                (429, None)
            };
        };
        self.won.retain(|w| now < w.until);
        let mine = |w: &&Won| w.link == link.id && w.pk == k.pk && w.ip == src;
        if let Some(w) = self.won.iter().find(mine).filter(|_| k.gn.is_some()) {
            // never a yes for access that was taken away meanwhile
            if self.data.pairs.iter().any(|p| p.pid == w.pid) {
                return (200, Some(w.yes.clone()));
            }
        }
        let mut state = link.stands((now, secs));
        if state == "open" {
            if k.bid == self.data.bid || self.data.blocked.iter().any(|b| b.bid == k.bid) {
                state = "no";
            } else if self.data.pairs.len() >= MAX_PAIRS {
                state = "full";
            }
        }
        if state != "open" {
            return (200, Some(ended(&key, k, state)));
        }
        if k.gn.is_none() {
            return (200, Some(opened(&key, &who, k, &hn)));
        }
        let Some(secret) = key.secret(
            &self.key,
            &k.pk,
            &who,
            k.back.as_ref().map(|b| (b, k.name.as_str())),
        ) else {
            return (400, None);
        };
        let Some(pid) = self.new_pid() else {
            return (500, None);
        };
        // the other direction, if it was offered and there is a place for it among the 8 bridges to ask
        // (an offer the owner saw and did not take up holds none: `mine` counts again)
        let waits = |p: &&Pair| p.new && p.back.is_some();
        let waiting = self.data.pairs.iter().filter(waits).count();
        let room = self.data.hosts.len() + linked + waiting < MAX_REMOTES;
        let back = k.back.clone();
        let back = back.filter(|b| room && crate::remotes::remote_dest_ok(src, b.port, None));
        let answer = yes(&secret, &pid, k.back.as_ref().map(|_| back.is_some()));
        let pair = Pair {
            pid: pid.clone(),
            secret,
            name: or_ip(&k.name, src),
            bid: k.bid.clone(),
            ip: src,
            made: secs,
            stream: link.stream,
            via: Some(link.id.clone()),
            new: true,
            fetch: false,
            fetch_ask: false,
            fetch_room: None,
            sync: false,
            plugins: false,
            own: None,
            back,
        };
        if spend(&link.id).is_err() {
            return (500, None);
        }
        let add = |d: &mut Data| {
            d.pairs.push(pair);
            Ok(())
        };
        if crate::share::commit(&mut self.data, add, save).is_err() {
            return (500, None);
        }
        self.won.push(Won {
            link: link.id.clone(),
            pk: k.pk,
            ip: src,
            pid,
            yes: answer.clone(),
            until: now + YES_MS,
        });
        (200, Some(answer))
    }

    /// An id no pair has.
    pub fn new_pid(&self) -> Option<String> {
        loop {
            let r = random::<4>().ok()?;
            let pid = format!("p{}", &hex(&r)[..7]);
            if !self.data.pairs.iter().any(|p| p.pid == pid) {
                return Some(pid);
            }
        }
    }

    /// Pairs a play link made that the owner has not acknowledged.
    pub fn new_pairs(&self) -> usize {
        self.data.pairs.iter().filter(|p| p.new).count()
    }

    /// The owner saw the new pair. -> false: no such pair
    pub fn seen<E>(
        &mut self,
        pid: &str,
        save: impl FnOnce(&Data) -> Result<(), E>,
    ) -> Result<bool, E> {
        if !self.data.pairs.iter().any(|p| p.pid == pid) {
            return Ok(false);
        }
        let set = |d: &mut Data| {
            for p in d.pairs.iter_mut().filter(|p| p.pid == pid) {
                p.new = false;
            }
            Ok(())
        };
        crate::share::commit(&mut self.data, set, save)?;
        Ok(true)
    }

    /// The owner says that a new pair is theirs. If its claim offered the other direction, that bridge is one to
    /// ask from now on, as entry `id`, in one write with the acknowledgement. `links`: the bridges connected by a
    /// link. Never an entry in place of another. -> false: no such pair
    pub fn mine<E>(
        &mut self,
        pid: &str,
        id: String,
        links: usize,
        secs: u64,
        save: impl FnOnce(&Data) -> Result<(), E>,
    ) -> Result<bool, AnswerErr<E>> {
        if !self.data.pairs.iter().any(|p| p.pid == pid) {
            return Ok(false);
        }
        self.take_up(pid, (id, links, secs), |_| {}, save)?;
        Ok(true)
    }

    /// The owner acknowledges the pair `pid`, if there is one, and what its claim offered is taken up (`mine`); `also` goes with it
    /// in the same write.
    fn take_up<E>(
        &mut self,
        pid: &str,
        (id, links, secs): (String, usize, u64),
        also: impl FnOnce(&mut Data),
        save: impl FnOnce(&Data) -> Result<(), E>,
    ) -> Result<(), AnswerErr<E>> {
        let p = self.data.pairs.iter().find(|p| p.pid == pid).cloned();
        let offer = p.and_then(|mut p| p.back.take().map(|b| (b, p)));
        if offer.is_some() && self.data.hosts.len() + links >= MAX_REMOTES {
            return Err(AnswerErr::Full);
        }
        let new = id.clone();
        let set = |d: &mut Data| {
            for x in d.pairs.iter_mut().filter(|x| x.pid == pid) {
                (x.new, x.back) = (false, None);
            }
            if let Some((b, p)) = offer {
                d.hosts.push(Host {
                    id,
                    pid: b.pid,
                    secret: crate::playlink::back_secret(&p.secret),
                    bid: p.bid,
                    ip: p.ip,
                    port: b.port,
                    alt: None,
                    name: p.name,
                    added: secs,
                    pair: Some(p.pid),
                    sync: false,
                    own: None,
                    look: false,
                });
                d.met_too(pid, &new);
            }
            also(d);
            Ok(())
        };
        crate::share::commit(&mut self.data, set, |d| save(d).map_err(AnswerErr::Save))
    }

    /// The owner says whose the device `who` is (named as for `set_sync`): one answer for both directions, in one write with what it
    /// opens. His own may do everything here; `fetch`: can it be let ask for downloads at all? Another one's may play from here, and the
    /// rest is off, whatever was on. The same answer again changes nothing, and going from "mine" to "other" opens nothing. It acknowledges
    /// a new pair and takes up its offer, as `mine`. The route that calls it must take it only from this bridge's own
    /// computer. -> false: no such device
    pub fn set_own<E>(
        &mut self,
        who: &str,
        own: Whose,
        fetch: bool,
        as_host: (String, usize, u64),
        save: impl FnOnce(&Data) -> Result<(), E>,
    ) -> Result<bool, AnswerErr<E>> {
        let d = &self.data;
        let host = d.hosts.iter().find(|h| h.id == who);
        if host.is_none() && !d.pairs.iter().any(|p| p.pid == who) {
            return Ok(false);
        }
        if self.waits(who) {
            return Err(AnswerErr::Held);
        }
        let pid = host.map_or(Some(who), |h| h.pair.as_deref());
        let pid = pid.unwrap_or_default().to_string();
        let mine = own == Whose::Mine;
        let answer = |d: &mut Data| {
            let (hosts, pair) = d.both_of(who);
            for h in hosts.into_iter().filter(|h| h.own != Some(own)) {
                (h.own, h.sync) = (Some(own), mine);
            }
            if let Some(p) = pair.filter(|p| p.own != Some(own)) {
                p.answer(own, fetch);
            }
            d.tidy_met();
        };
        self.take_up(&pid, as_host, answer, save)?;
        Ok(true)
    }

    /// The owner's switch for telling the pair `pid`, or every one there is, which plugins are here. Saved first.
    /// -> false: no such pair
    pub fn set_plugins<E>(
        &mut self,
        pid: Option<&str>,
        on: bool,
        save: impl FnOnce(&Data) -> Result<(), E>,
    ) -> Result<bool, E> {
        let its = |p: &Pair| pid.is_none_or(|x| x == p.pid);
        if !self.data.pairs.iter().any(its) {
            return Ok(false);
        }
        let set = |d: &mut Data| {
            for p in d.pairs.iter_mut().filter(|p| its(p)) {
                p.plugins = on;
            }
            Ok(())
        };
        crate::share::commit(&mut self.data, set, save)?;
        Ok(true)
    }

    /// Is the pair `pid`, or any, told which plugins are here?
    pub fn tells_plugins(&self, pid: Option<&str>) -> bool {
        let its = |p: &Pair| p.plugins && pid.is_none_or(|x| x == p.pid);
        self.data.pairs.iter().any(its)
    }

    /// Take away what the play link `link` made, before the link itself goes. -> the pairs' ids
    pub fn unpair_link<E>(
        &mut self,
        link: &str,
        save: impl FnOnce(&Data) -> Result<(), E>,
    ) -> Result<Vec<String>, E> {
        let made = |p: &Pair| p.via.as_deref() == Some(link);
        let gone = self.data.pairs.iter().filter(|p| made(p));
        let gone: Vec<String> = gone.map(|p| p.pid.clone()).collect();
        if !gone.is_empty() {
            let without = |d: &mut Data| {
                d.pairs.retain(|p| !made(p));
                Ok(())
            };
            crate::share::commit(&mut self.data, without, save)?;
        }
        Ok(gone)
    }

    /// How many requests the owner can see.
    pub fn asking(&mut self, now: u64) -> usize {
        self.sweep(now);
        self.asks.iter().filter(|a| a.shown().is_some()).count()
    }

    /// The owner's answer. `secs`: Unix time. Saved before anything is granted.
    /// -> the name of the bridge it was about
    pub fn answer<E>(
        &mut self,
        now: u64,
        secs: u64,
        v: &Verdict,
        save: impl FnOnce(&Data) -> Result<(), E>,
    ) -> Result<String, AnswerErr<E>> {
        self.sweep(now);
        let i = self
            .asks
            .iter()
            .position(|a| a.rid == v.rid)
            .ok_or(AnswerErr::Gone)?;
        let pid = self.new_pid().ok_or(AnswerErr::Gone)?;
        let a = &mut self.asks[i];
        let AskState::Waiting { secret, ref code } = a.state else {
            return Err(AnswerErr::Gone);
        };
        let code = code.clone();
        let name = a.name.clone();
        if v.allow {
            let offer = a.back.as_ref();
            let taken = offer.filter(|b| {
                v.back
                    && a.bid != self.data.bid
                    && crate::remotes::remote_dest_ok(a.ip, b.port, None)
            });
            let both = offer.map(|_| taken.is_some());
            let back = taken.map(|b| {
                let who = (a.name.as_str(), a.bid.as_str(), a.ip, code.as_str());
                crate::bothways::Return::new(b, &pid, &secret, who, (now, secs))
            });
            let pair = Pair {
                pid: pid.clone(),
                secret,
                name: a.name.clone(),
                bid: a.bid.clone(),
                ip: a.ip,
                made: secs,
                stream: v.stream,
                via: None,
                new: false,
                fetch: false,
                fetch_ask: false,
                fetch_room: None,
                sync: false,
                plugins: false,
                own: None,
                back: None,
            };
            crate::share::commit(
                &mut self.data,
                |d| {
                    // the same bridge again takes its own place
                    d.pairs.retain(|p| p.bid != pair.bid);
                    if d.pairs.len() >= MAX_PAIRS {
                        return Err(AnswerErr::Full);
                    }
                    d.pairs.push(pair);
                    Ok(())
                },
                |d| save(d).map_err(AnswerErr::Save),
            )?;
            a.state = AskState::Allowed {
                tag: mac(&secret, &yes_msg(&pid, both)),
                pid,
                both,
                until: now + YES_MS,
            };
            self.returns.extend(back);
            return Ok(name);
        }
        if v.block {
            let b = Blocked {
                bid: a.bid.clone(),
                name: a.name.clone(),
                at: secs,
            };
            crate::share::commit(
                &mut self.data,
                |d| {
                    // blocked means the list too, if it was allowed before
                    d.pairs.retain(|p| p.bid != b.bid);
                    d.blocked.retain(|x| x.bid != b.bid);
                    if d.blocked.len() >= MAX_BLOCKED {
                        d.blocked.remove(0);
                    }
                    d.blocked.push(b);
                    Ok(())
                },
                |d| save(d).map_err(AnswerErr::Save),
            )?;
        }
        let a = self.asks.remove(i);
        self.cool.push(Cool {
            ip: a.ip,
            bid: a.bid,
            until: now + COOL_MS,
        });
        Ok(name)
    }

    /// Take a bridge's access away, and any yes still on its way to it. Not saved: nothing changes.
    /// `both`: in the same write what this bridge has of that one, by the same claim.
    pub fn unpair<E>(
        &mut self,
        pid: &str,
        both: bool,
        save: impl FnOnce(&Data) -> Result<(), E>,
    ) -> Result<(), E> {
        let without = |d: &mut Data| {
            d.pairs.retain(|p| p.pid != pid);
            d.hosts.retain(|h| !both || h.pair.as_deref() != Some(pid));
            Ok(())
        };
        crate::share::commit(&mut self.data, without, save)?;
        self.asks
            .retain(|a| !matches!(&a.state, AskState::Allowed { pid: p, .. } if p == pid));
        Ok(())
    }

    /// Unblocked: it can ask again at once.
    pub fn forget_denial(&mut self, bid: &str) {
        self.cool.retain(|c| c.bid != bid);
    }

    /// Sharing stopped, or no more requests are taken: nothing waits any longer. A yes the other bridge
    /// has not fetched yet stays: its pair is stored, and only this tells it so.
    pub fn drop_requests(&mut self) {
        self.asks.retain(|a| !a.open());
        self.held.clear();
    }

    /// A sealed list request: a live pair, a MAC under its key, at most one a second.
    /// -> the pair's secret, or the status to refuse with
    pub fn check_pair(
        &mut self,
        now: u64,
        pid: &str,
        (n, etag, m): (&str, &str, &str),
    ) -> Result<[u8; 32], u16> {
        let p = self
            .data
            .pairs
            .iter()
            .find(|p| p.pid == pid)
            .ok_or(404u16)?;
        let tag = unhex::<32>(m).ok_or(404u16)?;
        if unhex::<12>(n).is_none()
            || !(etag.is_empty() || etag_ok(etag))
            || !mac_ok(&mac(&p.secret, b"req"), &list_msg(pid, n, etag), &tag)
        {
            return Err(404);
        }
        if self.listed.get(pid).is_some_and(|at| now < at + 1000) {
            return Err(429);
        }
        self.listed.insert(pid.to_string(), now);
        Ok(p.secret)
    }

    /// A request for pieces (`relay_host.rs`): a live pair the owner lets stream, and a MAC under
    /// its relay key over the whole request. No rate here: the lender counts its own.
    /// -> the pair's secret, or 404 for every refusal (nothing tells which)
    pub fn check_relay(&self, r: &crate::relay::Request, m: &str) -> Result<[u8; 32], u16> {
        let p = self
            .data
            .pairs
            .iter()
            .find(|p| p.pid == r.pid.as_str() && p.stream)
            .ok_or(404u16)?;
        let tag = unhex::<32>(m).ok_or(404u16)?;
        r.tag_ok(&p.secret, &tag).then_some(p.secret).ok_or(404)
    }

    /// A request to download (`wants.rs`): a live pair the owner lets ask, and a MAC under its key for this over
    /// the whole request, its body included. Nothing of the body is opened before.
    /// -> the pair's secret, or 404 for every refusal (nothing tells which)
    pub fn check_want(&self, r: &crate::wants::Request, m: &str) -> Result<[u8; 32], u16> {
        let may = |p: &&Pair| p.pid == r.pid.as_str() && p.fetch && !p.new;
        let p = self.data.pairs.iter().find(may).ok_or(404u16)?;
        let tag = unhex::<32>(m).ok_or(404u16)?;
        r.tag_ok(&p.secret, &tag).then_some(p.secret).ok_or(404)
    }

    /// A request to keep in step (`instep_run.rs`), as `check_want`: a live pair with that switch on.
    pub fn check_sync(&self, r: &crate::wants::Request, m: &str) -> Result<[u8; 32], u16> {
        let may = |p: &&Pair| p.pid == r.pid.as_str() && p.sync && !p.new;
        let p = self.data.pairs.iter().find(may).ok_or(404u16)?;
        let tag = unhex::<32>(m).ok_or(404u16)?;
        r.tag_ok(&p.secret, &tag).then_some(p.secret).ok_or(404)
    }

    /// "Ask me now" (`nudge.rs`), as `check_want`: a live pair, whatever it may do.
    pub fn check_nudge(&self, r: &crate::wants::Request, m: &str) -> Result<[u8; 32], u16> {
        let may = |p: &&Pair| p.pid == r.pid.as_str() && !p.new;
        let p = self.data.pairs.iter().find(may).ok_or(404u16)?;
        let tag = unhex::<32>(m).ok_or(404u16)?;
        r.tag_ok(&p.secret, &tag).then_some(p.secret).ok_or(404)
    }

    /// The owner's switch for keeping in step with one device, saved first. `who`: a bridge that let this one in
    /// (`Host::id`) or a pair (`Pair::pid`); what the same claim made the other way round goes with it. The route that
    /// calls it must take it only from this bridge's own computer.
    pub fn set_sync<E>(
        &mut self,
        who: &str,
        on: bool,
        save: impl FnOnce(&Data) -> Result<(), E>,
    ) -> Result<FetchSet, E> {
        let host = self.data.hosts.iter().find(|h| h.id == who);
        let pid = host.map_or(Some(who), |h| h.pair.as_deref());
        let its = |p: &&Pair| Some(p.pid.as_str()) == pid;
        let pair = self.data.pairs.iter().find(its);
        if host.is_none() && pair.is_none() {
            return Ok(FetchSet::Missing);
        }
        // neither to one whose screen the owner has still to look at: what is here would go to whoever said yes
        if on && self.waits(who) {
            return Ok(FetchSet::Held);
        }
        if on && pair.is_some_and(|p| p.new) {
            return Ok(FetchSet::New);
        }
        let set = |d: &mut Data| {
            let (hosts, pair) = d.both_of(who);
            hosts.into_iter().for_each(|h| h.sync = on);
            if let Some(p) = pair {
                p.sync = on;
            }
            Ok(())
        };
        crate::share::commit(&mut self.data, set, save)?;
        Ok(FetchSet::Done)
    }

    /// Into the sealed list for the pair `pid`: the same bridge let this one in too, if it did.
    pub fn mark_ties(&self, pid: &str, v: &mut Value) {
        let Some(p) = self.data.pairs.iter().find(|p| p.pid == pid) else {
            return;
        };
        let (Ok(nonce), Ok(blind)) = (random::<16>(), random::<32>()) else {
            return;
        };
        let its = self.data.hosts.iter().rev().filter(|h| h.bid == p.bid);
        let mut t: Vec<[u8; 32]> = its
            .map(|h| tie(&h.secret, &nonce, &p.secret))
            .take(TIES)
            .collect();
        for i in t.len()..TIES {
            t.push(mac(&blind, &[i as u8]));
        }
        let t: Vec<String> = t.iter().map(|t| hex(t)).collect();
        v["ties"] = json!({ "n": hex(&nonce), "t": t });
    }

    /// Is the bridge `h`, which let this one in, one of the pairs? Only where its sealed `list` shows that it holds that
    /// pair's secret. Then both are one device from now on, as if one claim had made them, and keeping in step is on for it
    /// if it was on for one of the two. What the owner said of one of them (`set_own`) holds for the other, as if he had said it there,
    /// and a switch he turned off by himself stays off; if he said different things, he is asked again and nothing opens. The
    /// answer is only ever the one stored here. `fetch` as in `set_own`. Saved first. -> were they joined now?
    pub fn join<E>(
        &mut self,
        h: &Host,
        list: &[u8],
        fetch: bool,
        save: impl FnOnce(&Data) -> Result<(), E>,
    ) -> Result<bool, E> {
        let Some((nonce, tags)) = read_ties(list) else {
            return Ok(false);
        };
        let d = &self.data;
        let Some(x) = d.hosts.iter().find(|x| x.id == h.id) else {
            return Ok(false);
        };
        let live = |pid: &String| d.pairs.iter().any(|p| p.pid == *pid);
        // one in doubt stays apart too: joined, it would take over what was said of the pair
        if x.look || x.secret != h.secret || x.pair.as_ref().is_some_and(live) {
            return Ok(false);
        }
        // one that waits for the owner's word stays apart until then
        let free = |p: &&Pair| {
            let taken = d.hosts.iter().any(|o| o.pair.as_ref() == Some(&p.pid));
            !p.new && p.back.is_none() && !taken
        };
        let shown = |p: &&Pair| {
            let t = tie(&p.secret, &nonce, &x.secret);
            tags.iter().any(|got| same(got, &t))
        };
        let Some(p) = d.pairs.iter().filter(free).find(shown) else {
            return Ok(false);
        };
        let (own, on) = match (p.own, x.own) {
            // of a pair that is gone: its switch went with it
            (None, None) => (None, p.sync || (x.sync && x.pair.is_none())),
            (said, None) => (said, p.sync),
            (None, said) => (said, x.sync),
            (a, b) => (a.filter(|_| a == b), p.sync && x.sync),
        };
        let (id, pid) = (x.id.clone(), p.pid.clone());
        let set = |d: &mut Data| {
            for x in d.hosts.iter_mut().filter(|x| x.id == id) {
                (x.pair, x.sync, x.own) = (Some(pid.clone()), on, own);
            }
            for p in d.pairs.iter_mut().filter(|p| p.pid == pid) {
                if let (None, Some(own)) = (p.own, own) {
                    p.answer(own, fetch);
                }
                (p.sync, p.own) = (on, own);
            }
            d.tidy_met();
            Ok(())
        };
        crate::share::commit(&mut self.data, set, save)?;
        Ok(true)
    }

    /// The pairs that may ask this bridge to download now.
    pub fn fetching(&self) -> Vec<String> {
        let on = self.data.pairs.iter().filter(|p| p.fetch && !p.new);
        on.map(|p| p.pid.clone()).collect()
    }

    /// May this pair ask now? -> whether the owner is asked each time, and the most it may hold here.
    pub fn asks(&self, pid: &str) -> Option<(bool, Option<u64>)> {
        let may = |p: &&Pair| p.pid == pid && p.fetch && !p.new;
        let p = self.data.pairs.iter().find(may)?;
        Some((p.fetch_ask, p.fetch_room))
    }

    /// The owner's three switches for what a pair may ask (`Fetch`, `FetchAsk`, `FetchRoom`). Saved first. The
    /// route that calls it must take them only from this bridge's own computer.
    pub fn set_fetch<E>(
        &mut self,
        pid: &str,
        to: PairChange,
        save: impl FnOnce(&Data) -> Result<(), E>,
    ) -> Result<FetchSet, E> {
        let Some(at) = self.data.pairs.iter().position(|p| p.pid == pid) else {
            return Ok(FetchSet::Missing);
        };
        let mut p = self.data.pairs[at].clone();
        match to {
            PairChange::Fetch(true) if p.new => return Ok(FetchSet::New),
            PairChange::Fetch(on) => p.fetch = on,
            PairChange::FetchAsk(on) => p.fetch_ask = on,
            PairChange::FetchRoom(r) => p.fetch_room = r,
            PairChange::Stream(_) | PairChange::Seen | PairChange::Plugins(_) => {
                return Ok(FetchSet::Other)
            }
        }
        let set = |d: &mut Data| {
            d.pairs[at] = p;
            Ok(())
        };
        crate::share::commit(&mut self.data, set, save)?;
        Ok(FetchSet::Done)
    }

    /// The pairs the owner lets stream now.
    pub fn streaming(&self) -> Vec<String> {
        let on = self.data.pairs.iter().filter(|p| p.stream);
        on.map(|p| p.pid.clone()).collect()
    }

    #[cfg(test)]
    pub fn knocks_counted(&self) -> usize {
        self.knocks.hits.len()
    }

    /// This run's public key, as a search answer carries it.
    pub fn public_key(&self) -> [u8; 32] {
        self.key.pk
    }

    /// Whether the pair `pid` may stream from this bridge (its list then says `"relay": 1`).
    pub fn streams(&self, pid: &str) -> bool {
        self.data.pairs.iter().any(|p| p.pid == pid && p.stream)
    }

    /// `PUT /nearby/pairs/{pid}`: exactly `{"stream": bool}`, then the switch. -> `None`: a bad
    /// body (nothing changed, nothing saved); `Some(Ok(false))`: no such pair. A change to what the pair may ask
    /// is a bad body here: any holder of the token can send this, in lan mode from another device too.
    pub fn put_pair<E>(
        &mut self,
        pid: &str,
        body: &[u8],
        save: impl FnOnce(&Data) -> Result<(), E>,
    ) -> Option<Result<bool, E>> {
        let PairChange::Stream(on) = parse_pair_change(body)? else {
            return None;
        };
        Some(self.set_stream(pid, on, save))
    }

    /// The owner's switch for one pair. Saved first. -> false: no such pair
    pub fn set_stream<E>(
        &mut self,
        pid: &str,
        on: bool,
        save: impl FnOnce(&Data) -> Result<(), E>,
    ) -> Result<bool, E> {
        if !self.data.pairs.iter().any(|p| p.pid == pid) {
            return Ok(false);
        }
        let set = |d: &mut Data| {
            for p in d.pairs.iter_mut().filter(|p| p.pid == pid) {
                p.stream = on;
            }
            Ok(())
        };
        crate::share::commit(&mut self.data, set, save)?;
        Ok(true)
    }

    pub fn note_use(&mut self, pid: &str, secs: u64, from: IpAddr) {
        self.used.insert(pid.to_string(), (secs, from));
    }

    /// The addresses that answered a search of this run: a later one asks them directly too.
    pub fn seen_addresses(&self) -> Vec<Ipv4Addr> {
        self.seen.iter().map(|f| f.ip).collect()
    }

    /// Remember what a search found: the only bridges `POST /nearby/ask` accepts.
    pub fn record(&mut self, found: &[Found]) {
        for f in found {
            self.seen.retain(|x| x.bid != f.bid);
            self.seen.push(f.clone());
        }
        let over = self.seen.len().saturating_sub(MAX_SEEN);
        self.seen.drain(..over);
    }

    /// One answer of a search that had heard `earlier`: a press must ask at the address its row shows,
    /// which is `one_each`'s: the first, or a stored one.
    pub fn record_heard(&mut self, f: &Found, earlier: &[Found]) {
        let stored = self
            .data
            .hosts
            .iter()
            .any(|h| h.bid == f.bid && h.ip == f.ip);
        if stored || !earlier.iter().any(|x| x.bid == f.bid) {
            self.record(std::slice::from_ref(f));
        }
    }

    pub fn found(&self, bid: &str) -> Option<Found> {
        self.seen.iter().find(|f| f.bid == bid).cloned()
    }

    /// Our own ask `id` while it has not ended and was not cancelled.
    fn waiting(&mut self, id: &str) -> Option<&mut Out> {
        self.out
            .iter_mut()
            .find(|o| o.id == id && o.state == "wait")
    }

    /// Store the bridge that allowed our ask `id`, and end the ask. `links`: the bridges connected by
    /// a link, which share the 8 places. A cancelled ask stores nothing: looked up and stored under one
    /// lock.
    pub fn keep<E>(
        &mut self,
        id: &str,
        h: Host,
        links: usize,
        save: impl FnOnce(&Data) -> Result<(), E>,
    ) {
        if self.waiting(id).is_none() {
            return;
        }
        let (state, remote) = if !self.room_for(&h.bid, links) {
            ("full", None)
        } else {
            match crate::share::commit(&mut self.data, |d| Ok(d.put_host(h).id), save) {
                Ok(i) => ("yes", Some(i)),
                Err(_) => ("error", None),
            }
        };
        if let Some(o) = self.waiting(id) {
            (o.state, o.code, o.remote) = (state, None, remote);
        }
    }

    /// Stop our own ask. Cancel wins over a yes that was stored a moment earlier: whoever pressed it
    /// saw an ask that still waited, so that bridge is forgotten again. Not saved: nothing changes.
    pub fn cancel<E>(
        &mut self,
        id: &str,
        save: impl FnOnce(&Data) -> Result<(), E>,
    ) -> Result<(), E> {
        let ask = self.out.iter().find(|o| o.id == id);
        if let Some(r) = ask.and_then(|o| o.remote.clone()) {
            if self.data.hosts.iter().any(|h| h.id == r) {
                let without = |d: &mut Data| {
                    d.hosts.retain(|h| h.id != r);
                    Ok(())
                };
                crate::share::commit(&mut self.data, without, save)?;
            }
        }
        self.out.retain(|o| o.id != id);
        Ok(())
    }

    /// Is there room for the bridge `bid` among the 8 this one remembers, `links` included?
    pub fn room_for(&self, bid: &str, links: usize) -> bool {
        let hosts = &self.data.hosts;
        hosts.iter().any(|h| h.bid == bid) || hosts.len() + links < crate::remotes::MAX_REMOTES
    }

    /// Asks of our own that have not ended.
    pub fn asks_out(&self) -> usize {
        self.out.iter().filter(|o| o.state == "wait").count()
    }

    /// What a network is called towards the page: different in each run, and nothing of its router can be worked out from it.
    fn home_id(&self, net: &str, router: Option<&Mac>) -> String {
        let of = format!("home\n{net}\n{}", router.map_or(String::new(), Mac::digits));
        hex(&mac(&self.run, of.as_bytes())[..4])
    }

    /// The networks this bridge is found on without an end: which devices of the owner's own were linked there, by their names.
    fn homes_json(&self, f: &Facts) -> Vec<Value> {
        let d = &self.data;
        let name = |who: &str| {
            let p = d.pairs.iter().find(|p| p.pid == who).map(|p| &p.name);
            p.or_else(|| d.hosts.iter().find(|h| h.id == who).map(|h| &h.name))
        };
        let of = |h: Home| {
            let its = d.met.iter().filter(|m| m.home == h);
            let its = its.filter(|m| d.whose(&m.who) == Some(Some(Whose::Mine)));
            let mut with: Vec<&String> = its.filter_map(|m| name(&m.who)).collect();
            with.sort();
            with.dedup(); // both directions of one device
            let here = home::is_home(std::slice::from_ref(&h), &self.routers, &h.net);
            json!({ "id": self.home_id(&h.net, Some(&h.router)), "net": h.net, "here": here, "with": with,
                    "pressed": d.homes.contains(&h), "router": true })
        };
        let by_numbers = d.nets.iter().filter(|_| d.visible).map(|n| {
            json!({ "id": self.home_id(n, None), "net": n, "here": f.nets.contains(n), "with": [],
                    "pressed": true, "router": false })
        });
        d.found_at().into_iter().map(of).chain(by_numbers).collect()
    }

    /// The owner takes back one of those networks. Linking another device there, or a press, can bring it again; the devices
    /// linked there until now do not. -> false: no such network
    pub fn forget_home<E>(
        &mut self,
        id: &str,
        save: impl FnOnce(&Data) -> Result<(), E>,
    ) -> Result<bool, E> {
        let all = self.data.found_at();
        let its = |h: &&Home| self.home_id(&h.net, Some(&h.router)) == id;
        let home = all.iter().find(its).cloned();
        let numbers = self.data.nets.iter().filter(|_| self.data.visible);
        let net = numbers
            .clone()
            .find(|n| self.home_id(n, None) == id)
            .cloned();
        let Some(net) = home.as_ref().map(|h| h.net.clone()).or(net) else {
            return Ok(false);
        };
        let set = |d: &mut Data| {
            match &home {
                Some(h) => {
                    d.homes.retain(|x| x != h);
                    d.met.retain(|m| m.home != *h);
                }
                None => d.nets.retain(|n| *n != net),
            }
            d.visible &= !d.nets.is_empty();
            d.brief.take_if(|b| b.net == net);
            Ok(())
        };
        crate::share::commit(&mut self.data, set, save)?;
        Ok(true)
    }

    pub fn view(&mut self, now: u64, f: &Facts) -> Value {
        self.sweep(now);
        self.out.retain(|o| now < o.at + 2 * ASK_TTL_MS);
        let d = &self.data;
        let alike = |a: &str, b: &str| a.to_lowercase() == b.to_lowercase();
        let shown = || self.asks.iter().filter(|a| a.shown().is_some());
        let asking: Vec<Value> = shown()
            .map(|a| {
                let clash = d
                    .pairs
                    .iter()
                    .any(|p| p.bid != a.bid && alike(&p.name, &a.name))
                    || shown().any(|b| b.rid != a.rid && alike(&b.name, &a.name));
                json!({ "rid": a.rid, "name": a.name, "ip": a.ip.to_string(), "code": a.shown(),
                        "left": a.left(now), "clash": clash, "both": a.back.is_some() })
            })
            .collect();
        let pairs: Vec<Value> = d
            .pairs
            .iter()
            .map(|p| {
                let u = self.used.get(&p.pid);
                json!({ "pid": p.pid, "name": p.name, "ip": p.ip.to_string(), "made": p.made,
                        "used": u.map(|x| x.0), "from": u.map(|x| x.1.to_string()),
                        "stream": p.stream, "via": p.via, "new": p.new, "back": p.back.is_some(),
                        "own": p.own.map(Whose::word), "fetch": p.fetch, "fetchAsk": p.fetch_ask,
                        "fetchRoom": p.fetch_room, "plugins": p.plugins })
            })
            .collect();
        let blocked: Vec<Value> = d
            .blocked
            .iter()
            .map(|b| json!({ "bid": b.bid, "name": b.name, "at": b.at }))
            .collect();
        let out: Vec<Value> = self.out.iter().map(|o| o.to_json(now)).collect();
        // for a time, on a network this machine is on now
        let brief = self.brief_net(now).filter(|b| f.nets.contains(&b.net));
        let visible = d.visible || brief.is_some() || !d.found_at().is_empty();
        // networks remembered while hidden count only for a bridge that is not visible at all
        let on = |n: &String| {
            brief.is_some_and(|b| b.net == *n)
                || ((d.visible || !visible) && d.nets.contains(n))
                || self.at_home(n)
        };
        let left = brief
            .filter(|b| !self.at_home(&b.net))
            .map(|b| (b.end - now).div_ceil(1000));
        let allowed = f.here.as_ref().is_some_and(on);
        let kept = f.here.as_ref().is_some_and(|n| self.at_home(n));
        // whether it is known, never what it is
        let router = f.here.as_ref();
        let router = router.is_some_and(|n| home::home_on(&self.routers, n).is_some());
        // whom `shown_on` answers beside: those on a VPN, for one
        let elsewhere = f.nets.iter().any(|n| Some(n) != f.here.as_ref() && on(n));
        json!({ "available": true, "name": f.name, "visible": visible, "left": left, "asks": d.asks,
                "net": { "here": f.here, "allowed": allowed, "elsewhere": elsewhere,
                         "kept": kept, "router": router }, "port": f.port, "pairs": pairs,
                "blocked": blocked, "asking": asking, "out": out, "held": self.held.len(), "homes": self.homes_json(f),
                "lends": true, "bothWays": true, "confirm": self.confirm_json(now, f.own), "returning": self.returns_json(now) })
    }
}

#[cfg(test)]
mod tests {
    //! Pure, or in process on 127.0.0.1 with `Scope::TestLoopback`; nothing here ever broadcasts.
    use super::*;
    use std::sync::Arc;

    const NONCE: &str = "00112233445566ff";
    const BID: &str = "aaaaaaaaaaaaaaaa";
    const GUEST: &str = "bbbbbbbbbbbbbbbb";

    #[test]
    fn an_address_without_a_netmask_is_still_this_computers() {
        use network_interface::{Addr, NetworkInterface, V4IfAddr};
        let of = |ip: [u8; 4], netmask: Option<[u8; 4]>| NetworkInterface {
            name: "x".into(),
            addr: vec![Addr::V4(V4IfAddr {
                ip: ip.into(),
                broadcast: None,
                netmask: netmask.map(Ipv4Addr::from),
            })],
            mac_addr: None,
            index: 1,
            internal: false,
        };
        let all = vec![
            of([192, 168, 0, 7], Some([255, 255, 255, 0])),
            of([8, 8, 8, 9], None),
        ];
        let said = |l: Vec<Iface>| -> Vec<_> { l.iter().map(|i| (i.ip, i.mask)).collect() };
        let home = ([192, 168, 0, 7].into(), [255, 255, 255, 0].into());
        assert_eq!(said(with_masks(all.clone(), None)), [home]);
        let me = ([8, 8, 8, 9].into(), Ipv4Addr::BROADCAST);
        let own = with_masks(all, Some(Ipv4Addr::BROADCAST));
        assert_eq!(said(own), [home, me]);
    }

    fn ip(s: &str) -> Ipv4Addr {
        s.parse().unwrap()
    }

    fn net(i: &str, mask: &str) -> Net {
        Net {
            ip: ip(i),
            mask: ip(mask),
        }
    }

    fn home() -> Vec<Net> {
        vec![net("192.168.1.20", "255.255.255.0")]
    }

    fn iface(name: &str, i: &str, mask: &str) -> Iface {
        Iface {
            name: name.into(),
            ip: ip(i),
            mask: ip(mask),
            internal: i.starts_with("127."),
            mac: None,
        }
    }

    /// A host that is visible on the home network and takes requests.
    fn host() -> Nearby {
        let mut n = Nearby::new(Data {
            bid: BID.into(),
            ..Data::default()
        })
        .unwrap()
        .0;
        n.data.show_on("192.168.1.0/24");
        n
    }

    fn found(n: &Nearby, i: &str) -> Found {
        Found {
            bid: n.data.bid.clone(),
            name: "DESK-PC".into(),
            ip: ip(i),
            port: 6683,
            pk: n.key.pk,
            also: Vec::new(),
        }
    }

    fn asker(n: &Nearby) -> Asker {
        Asker::new(&found(n, "192.168.1.20"), GUEST, "anna-laptop").unwrap()
    }

    fn body(a: &Asker) -> Knock {
        parse_knock(a.body().to_string().as_bytes()).unwrap()
    }

    /// One exchange without a network.
    fn turn(n: &mut Nearby, a: &mut Asker, now: u64, src: &str) -> Step {
        let (code, v) = n.knock(now, ip(src), &home(), &body(a));
        a.step(code, &v.unwrap_or(Value::Null))
    }

    fn saved(_: &Data) -> Result<(), ()> {
        Ok(())
    }

    fn facts() -> Facts<'static> {
        Facts {
            name: "DESK-PC",
            here: Some("192.168.1.0/24".into()),
            nets: vec!["192.168.1.0/24".into()],
            port: true,
            own: false,
        }
    }

    fn kept(last: u8) -> Home {
        let here = [home::tests::router("192.168.1.20", last)];
        home::home_on(&here, "192.168.1.0/24").unwrap()
    }

    const PHONE: &str = "p3f9c0a6";

    /// Made visible by nobody, at home behind the router 1, and a device was linked there that the owner called `own`.
    fn linked_there(own: Option<Whose>) -> Nearby {
        let mut n = host();
        let mut pair = full_data().pairs.remove(0);
        (pair.new, pair.back, pair.own) = (false, None, own);
        n.data = Data {
            bid: BID.into(),
            pairs: vec![pair],
            ..Data::default()
        };
        n.routers = vec![home::tests::router("192.168.1.20", 1)];
        assert!(own == Some(Whose::Other) || n.data.linked_at(PHONE, kept(1)));
        n
    }

    fn linked_at_home() -> Nearby {
        linked_there(Some(Whose::Mine))
    }

    fn say(n: &mut Nearby, who: &str, own: Whose) {
        assert!(matches!(n.set_own(who, own, true, anew(), saved), Ok(true)));
    }

    #[test]
    fn a_home_is_found_behind_its_own_router_only() {
        let ask = |n: &mut Nearby, now: u64, from: &str| {
            n.discovery(now, &query(NONCE), ip(from), (&home(), &home()), "x", 6683)
                .is_some()
        };
        let knocks = |n: &mut Nearby, now: u64| {
            let mut a = asker(n);
            turn(n, &mut a, now, "192.168.1.33") == Step::Reveal
        };
        let mut n = linked_at_home();
        assert!(ask(&mut n, 0, "192.168.1.33") && knocks(&mut n, 0));
        assert!(!ask(&mut n, 2000, "192.168.2.33"), "another network");
        assert!(!ask(&mut n, 4000, "100.101.102.103"));
        for (now, routers) in [
            (10_000, vec![home::tests::router("192.168.1.20", 2)]),
            (20_000, vec![]), // it cannot be read
        ] {
            let mut n = linked_at_home();
            n.routers = routers;
            assert!(!ask(&mut n, now, "192.168.1.33") && !knocks(&mut n, now));
            assert!(n.shown_addresses(now, &home()).is_empty());
            let v = n.view(now, &facts());
            assert_eq!(
                (&v["net"]["allowed"], &v["net"]["kept"]),
                (&json!(false), &json!(false))
            );
        }
        assert_eq!(n.shown_addresses(0, &home()), [ip("192.168.1.20")]);
        // a VPN's network inside the home's numbers: who asks from there is not at home
        let nets = [
            net("192.168.1.20", "255.255.255.0"),
            net("192.168.1.130", "255.255.255.128"),
        ];
        assert!(!n.findable(0, &nets, ip("192.168.1.133")));
        assert!(n.findable(0, &nets, ip("192.168.1.33")));
        // nothing was linked and nothing pressed: a known router alone opens nothing
        let mut n = linked_at_home();
        n.data.met.clear();
        assert!(!ask(&mut n, 0, "192.168.1.33"));
    }

    /// The join of "whose is it" with "found at home": neither linking nor the other side's word keeps a network.
    #[test]
    fn a_network_is_kept_by_the_word_mine_and_only_while_it_holds() {
        for own in [None, Some(Whose::Other)] {
            let mut n = linked_there(own);
            assert!(!n.at_home(HOME) && n.data.found_at().is_empty());
            let v = n.view(0, &facts());
            assert_eq!((&v["visible"], &v["homes"]), (&json!(false), &json!([])));
            // not the older page's words either
            assert_eq!(n.seen(PHONE, saved), Ok(true));
            assert!(matches!(
                n.mine(PHONE, "00000001".into(), 0, 1, saved),
                Ok(true)
            ));
            assert!(!n.at_home(HOME));
        }
        // the answer may come after a restart
        let mut n = linked_there(None);
        n.data = Data::parse_file(&n.data.file_bytes()).unwrap();
        say(&mut n, PHONE, Whose::Mine);
        assert!(n.at_home(HOME));
        let d = Data::parse_file(&n.data.file_bytes()).unwrap();
        assert!(d == n.data && d.found_at() == [kept(1)]);
        // somebody else's after all: silent there at once, and "mine" again brings nothing back
        say(&mut n, PHONE, Whose::Other);
        assert!(!n.at_home(HOME) && n.data.met.is_empty());
        say(&mut n, PHONE, Whose::Mine);
        assert!(!n.at_home(HOME));
        // unlinked: the same
        let mut n = linked_at_home();
        n.unpair(PHONE, false, saved).unwrap();
        assert!(!n.at_home(HOME));
        let file = String::from_utf8(n.data.file_bytes()).unwrap();
        assert!(
            !file.contains(&kept(1).router.digits()),
            "nor is it remembered"
        );
        // another device of his was linked there: it goes with the last one
        let mut n = linked_at_home();
        let other = Pair {
            pid: "p0000002".into(),
            ..n.data.pairs[0].clone()
        };
        n.data.pairs.push(other);
        assert!(n.data.linked_at("p0000002", kept(1)));
        say(&mut n, PHONE, Whose::Other);
        assert!(n.at_home(HOME));
        n.unpair("p0000002", false, saved).unwrap();
        assert!(!n.at_home(HOME));
        // where the owner pressed it stays, whatever becomes of the devices
        let mut n = linked_at_home();
        n.data.show_at_home(kept(1));
        n.unpair(PHONE, false, saved).unwrap();
        assert!(n.at_home(HOME));
    }

    #[test]
    fn linking_notes_a_network_once_and_never_against_the_owner() {
        let mut n = linked_at_home();
        assert!(!n.data.linked_at(PHONE, kept(2)), "where it was linked");
        assert!(!n.data.linked_at("p0000000", kept(1)), "no such device");
        assert!(!n.data.visible && n.data.nets.is_empty() && n.data.homes.is_empty());
        // hidden: linking brings nothing back, only the owner's press
        n.data.hide(&[HOME.into()]);
        assert!(!n.at_home(HOME) && !n.data.linked_at(PHONE, kept(1)));
        assert!(Data::parse_file(&n.data.file_bytes()).unwrap() == n.data);
        n.data.show_at_home(kept(1));
        assert!(n.data.homes == [kept(1)] && n.data.linked_at(PHONE, kept(2)));
        n.data.hide(&[]);
        n.data.show_on("10.1.0.0/16");
        assert!(!n.data.homes_off);
        // visible by the numbers alone, from before: linking changes nothing, a press does
        let mut n = linked_at_home();
        n.data.met.clear();
        n.data.show_on(HOME);
        let was = n.data.clone();
        assert!(!n.data.linked_at(PHONE, kept(1)) && n.data == was);
        n.data.show_at_home(kept(1));
        assert!(n.data.homes == [kept(1)] && n.data.nets.is_empty() && !n.data.visible);
        // another network it was made visible on stays as it is, and one remembered while hidden stays hidden
        let mut n = linked_at_home();
        n.data.met.clear();
        n.data.show_on("10.1.0.0/16");
        n.data.show_on(HOME);
        n.data.show_at_home(kept(1));
        assert!(n.data.visible && n.data.nets == ["10.1.0.0/16"]);
        n.data.visible = false;
        assert!(n.data.linked_at(PHONE, kept(2)) && !n.data.visible);
        assert!(!n
            .shown_addresses(0, &[net("10.1.0.7", "255.255.0.0")])
            .contains(&ip("10.1.0.7")));
        // four by a press at most, the last ones
        (3..9).for_each(|i| n.data.show_at_home(kept(i)));
        assert!(n.data.homes == [kept(5), kept(6), kept(7), kept(8)]);
    }

    /// The page names a kept network by the owner's devices that were linked there, and can take it back.
    #[test]
    fn the_page_sees_which_networks_are_kept_and_forgets_one() {
        let mut n = linked_at_home();
        n.data.show_at_home(kept(2));
        n.data.show_on("10.1.0.0/16");
        let v = n.view(0, &facts());
        let rows = v["homes"].as_array().unwrap().clone();
        let told: Vec<Value> = rows
            .iter()
            .map(|r| {
                let mut r = r.clone();
                assert_eq!(r["id"].as_str().unwrap().len(), 8);
                r.as_object_mut().unwrap().remove("id");
                r
            })
            .collect();
        assert_eq!(
            told,
            [
                json!({ "net": HOME, "here": false, "with": [], "pressed": true, "router": true }),
                json!({ "net": HOME, "here": true, "with": ["anna-laptop"], "pressed": false, "router": true }),
                json!({ "net": "10.1.0.0/16", "here": false, "with": [], "pressed": true, "router": false }),
            ]
        );
        for i in [1, 2] {
            assert!(!v.to_string().contains(&kept(i).router.digits()));
        }
        // its name is of this run only: nobody works the router out from it
        let again = Nearby::new(n.data.clone()).unwrap().0;
        let id = |n: &Nearby| n.homes_json(&facts())[1]["id"].clone();
        assert!(id(&again) != id(&n) && id(&n) == rows[1]["id"]);

        let of = |i: usize| rows[i]["id"].as_str().unwrap();
        let was = n.data.clone();
        assert_eq!(n.forget_home("00000000", saved), Ok(false));
        assert_eq!(n.forget_home(of(1), |_| Err(7)), Err(7));
        assert!(n.data == was);
        assert_eq!(n.forget_home(of(1), saved), Ok(true));
        assert!(!n.at_home(HOME) && n.data.homes == [kept(2)]);
        // the same answer again does not bring it back; another device linked there does
        say(&mut n, PHONE, Whose::Mine);
        assert!(!n.at_home(HOME) && !n.data.homes_off);
        assert_eq!(n.forget_home(of(0), saved), Ok(true));
        assert!(n.data.homes.is_empty() && n.data.visible);
        assert_eq!(n.forget_home(of(2), saved), Ok(true));
        assert!(n.data.nets.is_empty() && !n.data.visible);
        assert_eq!(n.view(0, &facts())["homes"], json!([]));
        assert!(n.data.linked_at(PHONE, kept(1)) && n.at_home(HOME));
    }

    #[test]
    fn a_kept_network_has_no_end_and_the_page_learns_no_address() {
        let mut n = linked_at_home();
        n.data.met.clear();
        let v = n.view(0, &facts());
        assert_eq!(
            (&v["visible"], &v["net"]["router"]),
            (&json!(false), &json!(true))
        );
        n.data.show_for(HOME, 600, (0, NOW));
        assert_eq!(n.view(0, &facts())["left"], 600);
        assert!(n.data.linked_at(PHONE, kept(1)));
        let v = n.view(0, &facts());
        assert_eq!((&v["visible"], &v["left"]), (&json!(true), &Value::Null));
        assert_eq!(
            v["net"],
            json!({ "here": HOME, "allowed": true, "elsewhere": false, "kept": true, "router": true })
        );
        let digits = kept(1).router.digits();
        assert!(!v.to_string().contains(&digits));
        assert!(String::from_utf8(n.data.file_bytes())
            .unwrap()
            .contains(&digits));
        // remembered from before, while hidden: not shown as visible because there is a home
        n.data.nets = vec!["10.2.0.0/16".into()];
        let f = Facts {
            here: Some("10.2.0.0/16".into()),
            ..facts()
        };
        assert_eq!(n.view(0, &f)["net"]["allowed"], false);
    }

    /// Both directions of a device were linked at one place: one of them alone still holds it, by whichever of them it is said.
    #[test]
    fn a_claims_network_counts_for_both_directions_of_its_device() {
        let mut n = host();
        n.data = full_data();
        n.data.nets.clear();
        n.data.visible = false;
        n.routers = vec![home::tests::router("192.168.1.20", 1)];
        assert!(n.data.linked_at(PHONE, kept(1)) && !n.at_home(HOME));
        say(&mut n, PHONE, Whose::Mine);
        let new = n.data.hosts.last().unwrap().clone();
        assert!(new.id == anew().0 && new.own == Some(Whose::Mine));
        assert!(n.at_home(HOME) && n.data.met.len() == 2);
        assert_eq!(n.view(0, &facts())["homes"].as_array().unwrap().len(), 1);
        n.unpair(PHONE, false, saved).unwrap();
        assert!(n.at_home(HOME));
        say(&mut n, &new.id, Whose::Other);
        assert!(!n.at_home(HOME) && n.data.met.is_empty());
        // the same bridge linked anew elsewhere is a device nobody was asked about, at the new place
        let mut n = linked_at_home();
        let h = Host {
            own: Some(Whose::Mine),
            ..stored("192.168.1.40")
        };
        n.data.hosts.push(h.clone());
        assert!(n.data.linked_at(&h.id, kept(2)));
        n.data.put_host(Host {
            own: None,
            ..h.clone()
        });
        assert!(n.data.linked_at(&h.id, kept(3)));
        say(&mut n, &h.id, Whose::Mine);
        assert!(n.data.found_at() == [kept(1), kept(3)]);
    }

    #[test]
    fn homes_in_the_file_are_read_strictly_and_cost_no_pair() {
        let mut d = full_data();
        d.homes = vec![kept(1), kept(2)];
        d.met = vec![Met {
            who: PHONE.into(),
            home: kept(3),
        }];
        let ok = String::from_utf8(d.file_bytes()).unwrap();
        assert!(Data::parse_file(ok.as_bytes()).unwrap() == d);
        let three = kept(3).router.digits();
        for (good, bad) in [
            (three.as_str(), "x"),
            ("\"who\": \"p3f9c0a6\"", "\"who\": \"../x\""),
        ] {
            let got = Data::parse_file(ok.replace(good, bad).as_bytes()).unwrap();
            assert!(got.met.is_empty() && got.homes == d.homes && got.pairs == d.pairs);
        }
        let (one, two) = (kept(1).router.digits(), kept(2).router.digits());
        for bad in ["", "3c:01:02:03:04:01", "ffffffffffff", "000000000000"] {
            let got = Data::parse_file(ok.replace(&one, bad).as_bytes()).unwrap();
            assert!(got.homes == [kept(2)] && got.pairs == d.pairs, "{bad}");
        }
        assert!(ok.contains(&two));
        // a file from before, and one whose switch cannot be read
        let mut v: Value = serde_json::from_str(&ok).unwrap();
        let m = v.as_object_mut().unwrap();
        assert!(m.remove("homes").is_some() && m.remove("homesOff").is_some());
        let old = Data::parse_file(v.to_string().as_bytes()).unwrap();
        assert!(old.homes.is_empty() && !old.homes_off);
        assert!(old.visible && old.nets == d.nets, "visible as it was");
        v["homes"] = json!("x");
        v["homesOff"] = json!(1);
        let odd = Data::parse_file(v.to_string().as_bytes()).unwrap();
        assert!(odd.homes.is_empty() && odd.homes_off);
        let many: Vec<Value> = (1..9)
            .map(|i| json!({ "net": HOME, "router": kept(i).router.digits() }))
            .collect();
        v["homes"] = many.into();
        assert_eq!(
            Data::parse_file(v.to_string().as_bytes())
                .unwrap()
                .homes
                .len(),
            MAX_NETS
        );
    }

    /// The one request the owner sees.
    fn rid(n: &mut Nearby, now: u64) -> String {
        n.view(now, &facts())["asking"][0]["rid"]
            .as_str()
            .unwrap()
            .to_string()
    }

    fn verdict(rid: &str, allow: bool, block: bool) -> Verdict {
        Verdict {
            rid: rid.into(),
            allow,
            block,
            stream: false,
            back: false,
        }
    }

    // ---- networks ----

    #[test]
    fn home_networks_are_private_real_subnets() {
        let nets = home_nets(&[
            iface("Ethernet", "192.168.1.20", "255.255.255.0"),
            iface("eth1", "10.1.2.3", "255.255.0.0"),
            iface("lo", "127.0.0.1", "255.0.0.0"),
            iface("big", "10.9.0.1", "255.0.0.0"),
            iface("point", "192.168.9.1", "255.255.255.255"),
            iface("point31", "192.168.9.1", "255.255.255.254"),
            iface("wan", "203.0.113.7", "255.255.255.0"),
            iface("autoconf", "169.254.3.3", "255.255.0.0"),
            iface("Tailscale", "100.101.102.103", "255.255.255.255"),
            iface("tailscale0", "192.168.7.7", "255.255.255.0"),
            iface("odd mask", "192.168.8.8", "255.0.255.0"),
        ]);
        let all: Vec<String> = nets.iter().map(Net::cidr).collect();
        assert_eq!(all, ["192.168.1.0/24", "10.1.0.0/16"]);
        assert_eq!(nets[0].broadcast(), ip("192.168.1.255"));
        assert_eq!(nets[1].broadcast(), ip("10.1.255.255"));
    }

    #[test]
    fn a_virtual_switch_is_not_taken_for_the_home_network() {
        for name in [
            "vEthernet (WSL (Hyper-V firewall))",
            "docker0",
            "br-1a2b3c",
            "virbr0",
            "vmnet8",
            "vboxnet0",
            "VMware Network Adapter VMnet1",
        ] {
            let switch = iface(name, "172.20.0.1", "255.255.240.0");
            let nets = home_nets(&[
                switch.clone(),
                iface("Ethernet", "192.168.1.20", "255.255.255.0"),
            ]);
            // the default route leads elsewhere, as with a Tailscale exit node
            let at = here(&nets, Some("100.101.102.103".parse().unwrap()));
            assert_eq!(at.unwrap().cidr(), "192.168.1.0/24", "{name}");
            assert_eq!(nets.len(), 2, "still one of this machine's networks");
            assert_eq!(home_nets(&[switch]).len(), 1);
        }
    }

    #[test]
    fn on_link_is_another_machine_on_the_same_subnet() {
        let nets = [
            net("192.168.1.20", "255.255.255.0"),
            net("192.168.1.21", "255.255.255.0"),
            net("10.0.0.5", "255.255.255.128"),
        ];
        assert_eq!(on_link(&nets, ip("192.168.1.33")), Some(nets[0]));
        assert_eq!(on_link(&nets, ip("10.0.0.100")), Some(nets[2]));
        for no in [
            "192.168.1.20", // this machine
            "192.168.1.21", // this machine, seen from its other interface
            "192.168.1.0",
            "192.168.1.255",
            "192.168.2.33",
            "10.0.0.200",
            "203.0.113.7",
            "127.0.0.1",
        ] {
            assert_eq!(on_link(&nets, ip(no)), None, "{no}");
        }
    }

    #[test]
    fn tailscale_is_told_from_carrier_nat() {
        let ts = |l: &[Iface]| tailscale_ip(l).map(|i| i.to_string());
        let lan = iface("Ethernet", "192.168.1.20", "255.255.255.0");
        let ours = "100.101.102.103";
        let ok = Some(ours.to_string());
        for name in ["Tailscale", "tailscale0", "TAILSCALE"] {
            assert_eq!(ts(&[lan.clone(), iface(name, ours, "255.192.0.0")]), ok);
        }
        assert_eq!(ts(&[iface("utun4", ours, "255.255.255.255")]), ok);
        assert_eq!(ts(&[iface("tun0", ours, "255.255.255.255")]), ok);
        // the named one wins over another /32
        assert_eq!(
            ts(&[
                iface("tun0", "100.64.0.9", "255.255.255.255"),
                iface("tailscale0", ours, "255.255.255.255")
            ]),
            ok
        );
        for name in ["rmnet_data0", "ccmni1", "wwan0", "pdp_ip0", "Cellular"] {
            assert_eq!(ts(&[iface(name, ours, "255.255.255.255")]), None, "{name}");
        }
        assert_eq!(ts(&[iface("eth0", ours, "255.255.255.0")]), None);
        assert_eq!(ts(&[lan]), None);
        assert_eq!(
            ts(&[iface("Tailscale", "169.254.83.107", "255.255.0.0")]),
            None,
            "installed but not connected"
        );
        assert_eq!(ts(&[]), None);
    }

    #[test]
    fn here_is_the_default_routes_network() {
        let nets = [
            net("172.20.0.1", "255.255.240.0"),
            net("192.168.1.20", "255.255.255.0"),
        ];
        let at = |s: &str| here(&nets, Some(s.parse().unwrap())).map(|n| n.cidr());
        assert_eq!(at("192.168.1.20"), Some("192.168.1.0/24".into()));
        assert_eq!(at("100.101.102.103"), Some("172.20.0.0/20".into()));
        assert_eq!(here(&[], None), None);
    }

    #[test]
    fn a_network_this_machine_routes_for_comes_after_the_one_it_is_on() {
        let shared = iface("Ethernet", "192.168.137.1", "255.255.255.0");
        let wifi = iface("Wi-Fi", "192.168.50.23", "255.255.255.0");
        let nets = home_nets(&[shared.clone(), wifi.clone()]);
        let all: Vec<String> = nets.iter().map(Net::cidr).collect();
        assert_eq!(all, ["192.168.50.0/24", "192.168.137.0/24"]);
        // still one of its networks, and first when it is the only one
        assert_eq!(home_nets(&[shared]).len(), 1);
        // the order says nothing once the default route names one
        let dr = Some(IpAddr::V4(ip("192.168.137.1")));
        assert_eq!(here(&nets, dr).unwrap().ip, ip("192.168.137.1"));
        // a virtual switch still goes after both
        let wsl = iface("vEthernet (WSL)", "172.20.0.5", "255.255.240.0");
        let nets = home_nets(&[wsl, iface("Ethernet", "10.0.0.1", "255.255.255.0"), wifi]);
        assert_eq!(nets[0].ip, ip("192.168.50.23"));
        assert_eq!(nets[1].ip, ip("10.0.0.1"));
        assert_eq!(nets[2].ip, ip("172.20.0.5"));
    }

    #[test]
    fn a_link_leads_with_tailscale_and_never_with_a_vpns_own_address() {
        let addrs = |l: &[Iface], dr: &str| {
            let s = share_addrs_from(Some(l), Some(dr.parse().unwrap()));
            (
                s.lan.map(|i| i.to_string()),
                s.tailscale.map(|i| i.to_string()),
            )
        };
        let s = |x: &str| Some(x.to_string());
        let wifi = iface("Wi-Fi", "192.168.50.23", "255.255.255.0");
        let ts = "100.101.102.103";
        let none = (None, None);

        // Wi-Fi and Tailscale (Windows names it "Tailscale", a /32)
        let l = [wifi.clone(), iface("Tailscale", ts, "255.255.255.255")];
        assert_eq!(addrs(&l, "192.168.50.23"), (s("192.168.50.23"), s(ts)));
        let both = share_addrs_from(Some(&l), Some("192.168.50.23".parse().unwrap()));
        assert_eq!(
            both.ordered(),
            [ip(ts), ip("192.168.50.23")],
            "Tailscale first"
        );
        // Linux tailscale0 (a /10), macOS utun3 and a renamed adapter (a /32)
        for t in [
            iface("tailscale0", ts, "255.192.0.0"),
            iface("utun3", ts, "255.255.255.255"),
            iface("Ethernet 4", ts, "255.255.255.255"),
        ] {
            assert_eq!(
                addrs(&[wifi.clone(), t.clone()], "192.168.50.23"),
                (s("192.168.50.23"), s(ts)),
                "{}",
                t.name
            );
        }
        // the default route goes through a VPN with a 10.x /32 of its own: the home address is the Wi-Fi's
        let vpn = iface("wg0", "10.13.7.9", "255.255.255.255");
        let l = [
            iface("Ethernet", "192.168.137.1", "255.255.255.0"),
            vpn.clone(),
            wifi.clone(),
            iface("vEthernet (WSL)", "172.20.0.5", "255.255.240.0"),
            iface("Tailscale", ts, "255.255.255.255"),
        ];
        assert_eq!(addrs(&l, "10.13.7.9"), (s("192.168.50.23"), s(ts)));
        // and with no home network at all, a VPN's /32 is still no home address
        assert_eq!(addrs(std::slice::from_ref(&vpn), "10.13.7.9"), none);
        assert_eq!(
            addrs(&[iface("tun1", "10.8.0.2", "255.255.255.254")], "10.8.0.2"),
            none
        );
        // an exit node: the default route is Tailscale's own address
        let l = [wifi.clone(), iface("Tailscale", ts, "255.255.255.255")];
        assert_eq!(addrs(&l, ts), (s("192.168.50.23"), s(ts)));
        // Ethernet and Wi-Fi: the one the default route uses
        let eth = iface("Ethernet", "192.168.1.40", "255.255.255.0");
        let l = [eth, wifi.clone()];
        assert_eq!(addrs(&l, "192.168.50.23").0, s("192.168.50.23"));
        assert_eq!(addrs(&l, "192.168.1.40").0, s("192.168.1.40"));
        // a virtual switch is the home address only when there is nothing else
        let wsl = iface("vEthernet (WSL)", "172.20.0.5", "255.255.240.0");
        assert_eq!(
            addrs(&[wsl.clone(), wifi.clone()], ts).0,
            s("192.168.50.23")
        );
        assert_eq!(addrs(&[wsl], ts).0, s("172.20.0.5"));
        // a carrier's shared address on a modem is not Tailscale
        let modem = iface("rmnet_data0", ts, "255.192.0.0");
        assert_eq!(
            addrs(&[wifi.clone(), modem.clone()], "192.168.50.23").1,
            None
        );
        assert_eq!(addrs(&[modem], ts), none);
        // Tailscale only
        let l = [iface("Tailscale", ts, "255.255.255.255")];
        assert_eq!(addrs(&l, ts), (None, s(ts)));
        assert_eq!(
            share_addrs_from(Some(&l), None).ordered(),
            [ip(ts)],
            "no default route"
        );
        // nothing
        assert_eq!(
            addrs(&[], "192.168.50.23"),
            none,
            "not one of its interfaces"
        );
        assert_eq!(share_addrs_from(Some(&[]), None), ShareAddrs::default());
        assert!(ShareAddrs::default().ordered().is_empty());
        // an office network wider than a home's still counts when the default route is on it
        let office = iface("Ethernet", "10.20.30.40", "255.0.0.0");
        assert_eq!(
            addrs(std::slice::from_ref(&office), "10.20.30.40").0,
            s("10.20.30.40")
        );
        assert_eq!(addrs(&[office], "10.99.0.1").0, None, "another machine's");
        let tsnamed = iface("Tailscale", "10.20.30.40", "255.0.0.0");
        assert_eq!(addrs(&[tsnamed], "10.20.30.40").0, None);
        // an office /8 beside a virtual switch: the office address, not the switch
        let office = iface("Ethernet", "10.20.30.40", "255.0.0.0");
        let wsl = iface("vEthernet (WSL)", "172.20.0.5", "255.255.240.0");
        assert_eq!(
            addrs(&[wsl.clone(), office.clone()], "10.20.30.40").0,
            s("10.20.30.40")
        );
        assert_eq!(
            addrs(&[office, wsl], "10.99.0.1").0,
            s("172.20.0.5"),
            "not on the route"
        );
        // a tunnel's address with a /8 mask (macOS) is never the home address
        for name in ["utun4", "tun0", "wg0", "ppp0", "ipsec0"] {
            let t = iface(name, "10.7.0.2", "255.0.0.0");
            assert_eq!(
                addrs(std::slice::from_ref(&t), "10.7.0.2").0,
                None,
                "{name}"
            );
            assert_eq!(
                addrs(&[t, wifi.clone()], "10.7.0.2").0,
                s("192.168.50.23"),
                "{name}"
            );
        }
        // the interfaces are unknown: a private default-route address, nothing else
        let at = |dr: &str| share_addrs_from(None, Some(dr.parse().unwrap()));
        assert_eq!(at("192.168.1.20").lan, Some(ip("192.168.1.20")));
        assert_eq!(at("192.168.1.20").tailscale, None);
        assert_eq!(at("100.64.0.1"), ShareAddrs::default());
        assert_eq!(at("203.0.113.7"), ShareAddrs::default());
        assert_eq!(at("::1"), ShareAddrs::default());
        assert_eq!(share_addrs_from(None, None), ShareAddrs::default());
    }

    #[test]
    fn a_vpn_that_is_on_is_told_by_its_adapter() {
        let nic = |name: &str, i: &str| Iface {
            mac: Some("10ff00aabbcc".into()),
            ..iface(name, i, "255.255.255.0")
        };
        let on = |i: Iface| vpn_there(&[nic("Wi-Fi", "192.168.50.23"), i]);
        let one = |name: &str, i: &str| iface(name, i, "255.255.255.255");
        assert!(on(one("tun0", "10.8.0.2")));
        assert!(on(one("Home VPN", "10.8.0.2")));
        assert!(on(one("utun4", "10.8.0.2")));
        let tap = Iface {
            mac: Some("00ff10203040".into()),
            ..one("Ethernet 3", "10.8.0.2")
        };
        assert!(on(tap));
        // Android says no hardware address of any adapter
        let phone = [iface("wlan0", "192.168.50.24", "255.255.255.0")];
        assert!(!vpn_there(&phone));
        assert!(vpn_there(&[phone[0].clone(), one("tun0", "10.8.0.2")]));
        for (no, why) in [
            (nic("Ethernet", "192.168.50.24"), "a card"),
            (one("Tailscale", "100.101.102.103"), "Tailscale"),
            (one("utun5", "100.101.102.103"), "Tailscale on a Mac"),
            (one("rmnet0", "10.20.30.40"), "mobile data"),
            (one("tun0", "169.254.7.8"), "not connected"),
            (nic("vEthernet (WSL)", "172.20.0.1"), "a virtual switch"),
        ] {
            assert!(!on(no), "{why}");
        }
        assert!(!vpn_there(&[]));
    }

    /// A VPN that takes the default route, as Windows lists each kind: the address given to others stays
    /// the home network's, and so does "this network".
    #[test]
    fn a_vpn_holding_the_default_route_is_not_the_home_network() {
        let nic = |name: &str, i: &str, mask: &str| Iface {
            mac: Some("10ff00aabbcc".into()),
            ..iface(name, i, mask)
        };
        let wifi = nic("Wi-Fi 2", "192.168.50.23", "255.255.255.0");
        let lan = |l: &[Iface], dr: &str| {
            let dr = Some(dr.parse().unwrap());
            let shared = share_addrs_from(Some(l), dr).lan;
            (shared, super::home(l, dr).map(|n| n.ip))
        };
        let same = |i: &str| (Some(ip(i)), Some(ip(i)));
        let tap = |name: &str| Iface {
            mac: Some("00ff12345678".into()),
            ..iface(name, "10.8.4.6", "255.255.255.0")
        };
        let vpns = [
            // OpenVPN over WinTUN with the server's whole /16: a private subnet like a home's
            iface("PIA OpenVPN WinTUN Adapter", "10.99.112.7", "255.255.0.0"),
            iface("wgpia0", "10.99.112.7", "255.255.255.255"),
            iface("Local Area Connection", "10.99.112.7", "255.255.0.0"),
            iface("NordLynx", "10.5.0.2", "255.255.0.0"),
            iface("ProtonVPN", "10.2.0.2", "255.255.255.255"),
            iface("ProtonVPN TUN", "10.96.0.9", "255.255.0.0"),
            iface("Mullvad", "10.64.1.2", "255.255.255.255"),
            iface("Some new tunnel", "172.16.3.4", "255.255.255.0"),
            // a TAP adapter passes for Ethernet and has a hardware address, always 00-FF-...
            tap("OpenVPN TAP-Windows6"),
            tap("Local Area Connection"),
            tap("Ethernet 7"),
        ];
        let wsl = Iface {
            mac: Some("00155d0a0b0c".into()),
            ..iface("vEthernet (WSL)", "172.20.0.5", "255.255.240.0")
        };
        let ts = iface("Tailscale", "169.254.83.107", "255.255.0.0"); // not connected
        for v in &vpns {
            let dr = v.ip.to_string();
            let l = [wsl.clone(), v.clone(), ts.clone(), wifi.clone()];
            assert_eq!(lan(&l, &dr), same("192.168.50.23"), "{}", v.name);
            // said to the owner only while it has the default route
            assert!(vpn_on(&l, dr.parse().ok()), "{}", v.name);
            assert!(!vpn_on(&l, "192.168.50.23".parse().ok()));
            assert!(!vpn_on(&l, None));
            // an office on a /16, and one on a /8, which is no home network but still where this machine is
            let office = nic("Ethernet", "10.20.30.40", "255.255.0.0");
            let l = [wsl.clone(), v.clone(), office];
            assert_eq!(lan(&l, &dr), same("10.20.30.40"), "{}", v.name);
            let office = nic("Ethernet", "10.20.30.40", "255.0.0.0");
            let l = [wsl.clone(), v.clone(), office];
            assert_eq!(lan(&l, &dr).0, Some(ip("10.20.30.40")), "{}", v.name);
        }
        // no VPN: the office's address, with a virtual switch beside it
        for mask in ["255.255.0.0", "255.0.0.0"] {
            let l = [wsl.clone(), nic("Ethernet", "10.20.30.40", mask)];
            assert_eq!(lan(&l, "10.20.30.40").0, Some(ip("10.20.30.40")), "{mask}");
        }
        // Android says no hardware address of any interface: only a name can tell there
        let wlan = iface("wlan0", "192.168.50.23", "255.255.255.0");
        for dr in ["10.8.0.2", "192.168.50.23"] {
            let l = [iface("tun0", "10.8.0.2", "255.255.255.0"), wlan.clone()];
            assert_eq!(lan(&l, dr), same("192.168.50.23"), "{dr}");
        }
        assert_eq!(lan(&[wlan], "192.168.50.23"), same("192.168.50.23"));
        // a VPN of the owner's own and nothing else: still the one network others can be on
        let own = iface("wg0", "10.13.7.9", "255.255.255.0");
        assert_eq!(lan(&[own], "10.13.7.9"), same("10.13.7.9"));
        // a Hyper-V switch joined to the network has the card's hardware address and its place
        let external = nic("vEthernet (External)", "192.168.50.23", "255.255.255.0");
        for v in &vpns {
            let l = [wsl.clone(), v.clone(), external.clone()];
            assert_eq!(lan(&l, &v.ip.to_string()), same("192.168.50.23"));
        }
        let l = [vpns[0].clone(), wsl.clone()];
        assert_eq!(
            home_nets(&l)[0].ip,
            vpns[0].ip,
            "an internal one stays last"
        );
        // every network stays one of this machine's (`knock`, the meeting point, a search)
        assert_eq!(home_nets(&[vpns[0].clone(), wifi]).len(), 2);
    }

    /// A dial-up line or a modem holds the default route without a hardware address: the home network is
    /// still the home network, and it is not called a VPN.
    #[test]
    fn a_line_that_holds_the_default_route_is_no_vpn() {
        let wifi = Iface {
            mac: Some("10ff00aabbcc".into()),
            ..iface("eth0", "192.168.50.23", "255.255.255.0")
        };
        for (name, a, mask) in [
            ("ppp0", "203.0.113.7", "255.255.255.255"),
            ("wwan0", "10.44.5.6", "255.255.255.252"),
            ("rmnet_data0", "10.44.5.6", "255.255.255.252"),
            ("v4-rmnet_data0", "192.0.0.4", "255.255.255.255"),
        ] {
            let l = [iface(name, a, mask), wifi.clone()];
            let dr = a.parse().ok();
            assert!(!vpn_on(&l, dr), "{name}");
            assert_eq!(vpn_addr(&l, dr), None, "{name}");
            assert_eq!(super::home(&l, dr).unwrap().ip, wifi.ip, "{name}");
            let shared = share_addrs_from(Some(&l), dr).lan;
            assert_eq!(shared, Some(wifi.ip), "{name}");
        }
        // a phone that shares its line: Android says no hardware address
        let l = [
            iface("rmnet_data0", "10.44.5.6", "255.255.255.252"),
            iface("wlan0", "192.168.43.1", "255.255.255.0"),
        ];
        let dr = "10.44.5.6".parse().ok();
        assert!(!vpn_on(&l, dr));
        assert_eq!(super::home(&l, dr).unwrap().ip, ip("192.168.43.1"));
        let vpn = [iface("tun0", "10.8.0.2", "255.255.255.0"), wifi];
        assert!(vpn_on(&vpn, "10.8.0.2".parse().ok()));
        assert!(!vpn_on(&vpn, "192.168.50.23".parse().ok()));
    }

    /// The owner's own VPN, with this computer in a cafe: the cafe's address comes first, and the VPN's is
    /// given too, when others on it could reach it.
    #[test]
    fn a_vpns_address_is_given_beside_the_home_one() {
        let wifi = Iface {
            mac: Some("10ff00aabbcc".into()),
            ..iface("Wi-Fi", "192.168.50.23", "255.255.255.0")
        };
        let of = |v: &Iface, dr: &str| vpn_addr(&[v.clone(), wifi.clone()], dr.parse().ok());
        let own = iface("wg0", "10.13.7.9", "255.255.255.0");
        assert_eq!(of(&own, "10.13.7.9"), Some(ip("10.13.7.9")));
        assert_eq!(of(&own, "192.168.50.23"), None, "not where traffic goes");
        let alone = iface("wg0", "10.13.7.9", "255.255.255.255");
        assert_eq!(of(&alone, "10.13.7.9"), None, "nobody else is on it");
        let ts = iface("Tailscale", "100.101.102.103", "255.192.0.0");
        assert_eq!(of(&ts, "100.101.102.103"), None, "given as Tailscale's");
        // which address is a VPN's, whoever has the default route
        let l = [own.clone(), wifi.clone()];
        assert!(on_vpn(&l, own.ip) && !on_vpn(&l, wifi.ip) && !on_vpn(&l, ip("10.9.9.9")));
        // mobile data and a VPN, no home network (Termux, where no hardware address is said)
        let l = [
            iface("rmnet_data0", "100.70.1.2", "255.255.255.252"),
            iface("tun0", "10.8.0.2", "255.255.255.0"),
        ];
        let lan = share_addrs_from(Some(&l), "100.70.1.2".parse().ok()).lan;
        assert_eq!(lan, Some(ip("10.8.0.2")));
        assert!(on_vpn(&l, ip("10.8.0.2")) && !on_vpn(&l, ip("100.70.1.2")));
        // the only network there is: the home address already
        let dr = "10.13.7.9".parse().ok();
        assert_eq!(vpn_addr(std::slice::from_ref(&own), dr), None);
        assert_eq!(
            share_addrs_from(Some(&[own]), dr).lan,
            Some(ip("10.13.7.9"))
        );
        assert_eq!(vpn_addr(&[], None), None);
    }

    #[test]
    fn two_real_networks_keep_their_order_however_the_system_lists_them() {
        let nic = |name: &str, i: &str, mask: &str| Iface {
            mac: Some("10ff00aabbcc".into()),
            ..iface(name, i, mask)
        };
        let vpn = iface("tun0", "10.8.0.2", "255.255.255.0");
        for mask in ["255.255.0.0", "255.0.0.0"] {
            let a = nic("eth0", "10.20.30.40", mask);
            let b = nic("wlan0", "10.77.0.4", mask);
            let one = [a.clone(), b.clone(), vpn.clone()];
            let two = [vpn.clone(), b, a];
            let dr = "10.8.0.2".parse().ok();
            for l in [&one, &two] {
                let shared = share_addrs_from(Some(l), dr).lan;
                assert_eq!(shared, Some(ip("10.20.30.40")), "{mask}");
            }
            assert_eq!(home_nets(&one), home_nets(&two));
        }
        // one card with two addresses
        let (x, y) = (
            nic("eth0", "192.168.1.9", "255.255.255.0"),
            nic("eth0", "192.168.2.9", "255.255.255.0"),
        );
        assert_eq!(home_nets(&[x.clone(), y.clone()]), home_nets(&[y, x]));
    }

    /// A VPN's /24 inside an office's /16, in either order: the address the OS would use picks the network, a
    /// saved one counts whichever it is, and this machine's own addresses are nobody else's on both.
    #[test]
    fn overlapping_networks_are_told_apart_by_the_route() {
        let wg = net("10.8.1.2", "255.255.255.0");
        let eth = net("10.8.0.1", "255.255.0.0");
        let at = |s: &str| Some(IpAddr::V4(ip(s)));
        for nets in [[wg, eth], [eth, wg]] {
            for (to, route, want) in [
                ("10.8.1.33", "10.8.1.2", Some("10.8.1.2")),
                ("10.8.1.33", "10.8.0.1", Some("10.8.0.1")),
                ("10.8.7.7", "10.8.0.1", Some("10.8.0.1")),
                ("10.8.7.7", "10.8.1.2", None), // not on that network
                ("10.8.1.33", "192.168.1.5", None),
                ("10.9.0.1", "10.8.0.1", None),
                ("10.8.1.2", "10.8.0.1", None), // this machine itself
                ("10.8.0.1", "10.8.1.2", None),
            ] {
                assert_eq!(on_route(&nets, ip(to), at(route)), want.map(ip), "{to}");
            }
            assert_eq!(on_route(&nets, ip("10.8.1.33"), None), None);
            assert_eq!(on_link(&nets, ip("10.8.1.33")), Some(wg), "the narrowest");
            assert_eq!(on_link(&nets, ip("10.8.7.7")), Some(eth));
            let mut n = host();
            for (saved, near, far) in [
                ("10.8.1.0/24", true, false),
                ("10.8.0.0/16", true, true),
                ("192.168.1.0/24", false, false),
            ] {
                n.data.nets = vec![saved.into()];
                assert_eq!(n.shown_on(&nets, ip("10.8.1.33")), near, "{saved}");
                assert_eq!(n.shown_on(&nets, ip("10.8.7.7")), far, "{saved}");
                for own in ["10.8.1.2", "10.8.0.1"] {
                    assert!(!n.shown_on(&nets, ip(own)), "{own}");
                }
            }
        }
    }

    /// 0.10.0 saved a VPN's network when "make visible here" was pressed with it on: this bridge still
    /// answers there, and says so.
    #[test]
    fn being_visible_on_another_of_its_networks_is_said() {
        let nets = [
            net("192.168.1.20", "255.255.255.0"),
            net("10.99.112.7", "255.255.0.0"),
        ];
        let mut n = host();
        n.data.nets = vec!["10.99.0.0/16".into()];
        let all: Vec<String> = nets.iter().map(Net::cidr).collect();
        let mut said = |nets: &[String]| {
            let f = Facts {
                nets: nets.to_vec(),
                ..facts()
            };
            n.view(0, &f)["net"].clone()
        };
        let v = said(&all);
        assert_eq!(
            (&v["allowed"], &v["elsewhere"]),
            (&json!(false), &json!(true))
        );
        // with the VPN off it is on no saved network, and "elsewhere" is never the home one itself
        assert_eq!(said(&all[..1])["elsewhere"], false);
        n.data.show_on("192.168.1.0/24");
        assert_eq!(
            n.data.nets.len(),
            2,
            "a saved network is never dropped for it"
        );
        assert!(n.shown_on(&nets, ip("10.99.4.4")) && n.shown_on(&nets, ip("192.168.1.9")));
        // hide, then "let them find it": at home only, and a network it is not on now is kept
        n.data.nets.push("10.1.0.0/16".into());
        n.data.hide(&all);
        let asked = |n: &mut Nearby, src: &str| {
            n.discovery(0, &query(NONCE), ip(src), (&nets, &nets), "x", 6683)
                .is_some()
        };
        assert!(!asked(&mut n, "192.168.1.9") && !asked(&mut n, "10.99.4.4"));
        n.data.show_on("192.168.1.0/24");
        assert_eq!(n.data.nets, ["10.1.0.0/16", "192.168.1.0/24"]);
        assert!(!asked(&mut n, "10.99.4.4"), "the VPN's is forgotten");
        assert!(asked(&mut n, "192.168.1.9"));
    }

    #[test]
    fn a_hardware_address_of_nothing_is_none() {
        for no in ["", "00:00:00:00:00:00", "::"] {
            assert_eq!(mac_digits(no), None, "{no}");
        }
        assert_eq!(mac_digits("00:FF:1A:00:00:01"), Some("00ff1a000001".into()));
        assert_eq!(mac_digits("00-ff-1a-00-00-01"), Some("00ff1a000001".into()));
    }

    // ---- discovery ----

    #[test]
    fn a_query_is_exactly_300_bytes_with_a_nonce() {
        let q = query(NONCE);
        assert_eq!(q.len(), 300);
        assert_eq!(parse_query(&q), Some(NONCE.into()));
        let mut long = q.clone();
        long.push(b'\n');
        let mut no_end = q.clone();
        no_end[299] = b' ';
        let mut tail = q.clone();
        tail[200] = b'x';
        let short = format!("MOTE-FIND 1 {NONCE}\n").into_bytes();
        for bad in [
            &q[..299],
            &long,
            &no_end,
            &tail,
            &short,
            &query("0011"),
            &query("00112233445566FF"),
            &query(&format!("{NONCE} x")),
            &[0xff; 300],
            b"",
        ] {
            assert_eq!(parse_query(bad), None);
        }
        let other: Vec<u8> = [b"MOTE-FIND 2 ", &q[12..]].concat();
        assert_eq!(parse_query(&other), None);
    }

    #[test]
    fn an_answer_is_never_longer_than_its_question() {
        for name in ["x".repeat(40), "\u{1f600}".repeat(32), "\"\\".repeat(16)] {
            let r = reply_for(NONCE, BID, &name, 65535, &[0xff; 32], &[]);
            assert!(r.len() <= QUERY_LEN, "{}", r.len());
            assert!(accept_reply(&r, NONCE, ip("192.168.1.33"), &home(), GUEST).is_some());
        }
    }

    #[test]
    fn answers_are_checked_and_keep_the_senders_address() {
        let src = ip("192.168.1.33");
        let r = reply_for(NONCE, BID, "DESK\u{202e}-PC", 6683, &[7; 32], &[]);
        let f = accept_reply(&r, NONCE, src, &home(), GUEST).unwrap();
        assert_eq!(
            f,
            Found {
                bid: BID.into(),
                name: "DESK-PC".into(),
                ip: src,
                port: 6683,
                pk: [7; 32],
                also: Vec::new(),
            }
        );
        let nameless = reply_for(NONCE, BID, "", 6683, &[7; 32], &[]);
        let f = accept_reply(&nameless, NONCE, src, &home(), GUEST).unwrap();
        assert_eq!(f.name, "192.168.1.33");
        assert_eq!(
            accept_reply(&r, "ffffffffffffffff", src, &home(), GUEST),
            None
        );
        assert_eq!(
            accept_reply(&r, NONCE, src, &home(), BID),
            None,
            "our own id"
        );
        for from in ["203.0.113.7", "192.168.2.33", "192.168.1.20", "127.0.0.1"] {
            assert_eq!(accept_reply(&r, NONCE, ip(from), &home(), GUEST), None);
        }
        let pk = "07".repeat(32);
        let say = |j: String| {
            let b = format!("MOTE-HERE 1 {NONCE} {j}");
            accept_reply(b.as_bytes(), NONCE, src, &home(), GUEST).is_some()
        };
        let j = |bid: &str, name: &str, port: &str, pk: &str| {
            format!(r#"{{"bid":"{bid}","name":{name},"port":{port},"pk":"{pk}"}}"#)
        };
        assert!(say(j(BID, "\"x\"", "6683", &pk)));
        for bad in [
            j("AAAAAAAAAAAAAAAA", "\"x\"", "6683", &pk),
            j(BID, "7", "6683", &pk),
            j(BID, &format!("\"{}\"", "x".repeat(33)), "6683", &pk),
            j(BID, "\"x\"", "80", &pk),
            j(BID, "\"x\"", "6667", &pk),
            j(BID, "\"x\"", "70000", &pk),
            j(BID, "\"x\"", "\"6683\"", &pk),
            j(BID, "\"x\"", "6683", &pk[2..]),
            j(BID, "\"x\"", "6683", &pk).replace("}", ",\"ip\":\"10.0.0.1\"}"),
            r#"{"bid":"aaaaaaaaaaaaaaaa"}"#.into(),
            "[1]".into(),
            "nope".into(),
            format!("{}{}", j(BID, "\"x\"", "6683", &pk), " ".repeat(200)),
        ] {
            assert!(!say(bad.clone()), "accepted {bad}");
        }
    }

    #[test]
    fn a_host_answers_only_where_it_was_made_visible() {
        let q = query(NONCE);
        let src = ip("192.168.1.33");
        let ask = |n: &mut Nearby, now: u64, from: Ipv4Addr| {
            n.discovery(now, &q, from, (&home(), &home()), "DESK-PC", 6683)
                .is_some()
        };
        let mut n = host();
        assert!(ask(&mut n, 10, src));
        assert!(!ask(&mut n, 300, src), "one a second per address");
        assert!(ask(&mut n, 1010, src));
        assert!(!ask(&mut n, 5000, ip("192.168.2.33")), "another network");
        assert!(!ask(&mut n, 5000, ip("203.0.113.7")));
        assert!(!ask(&mut n, 5000, ip("100.101.102.103")));
        assert_eq!(
            n.discovery(5000, b"x", src, (&home(), &home()), "DESK-PC", 6683),
            None
        );
        n.data.nets = vec!["192.168.7.0/24".into()];
        assert!(!ask(&mut n, 9000, src), "this network was never allowed");
        n.data.nets = vec!["192.168.1.0/24".into()];
        n.data.visible = false;
        assert!(!ask(&mut n, 9000, src), "hidden");
        // a fresh install: no answers before the owner shares
        let mut n = Nearby::new(Data::default()).unwrap().0;
        assert!(!ask(&mut n, 9000, src));
        let mut n = host();
        let got = (0..30u8)
            .filter(|i| ask(&mut n, 10, Ipv4Addr::new(192, 168, 1, 100 + i)))
            .count();
        assert_eq!(got, 20, "20 a second in all");
    }

    fn at(i: &str) -> Found {
        Found {
            bid: BID.into(),
            name: "x".into(),
            ip: ip(i),
            port: 6683,
            pk: [0; 32],
            also: Vec::new(),
        }
    }

    fn stored(i: &str) -> Host {
        Host {
            id: "a1b2c3d4".into(),
            pid: "p3f9c0a6".into(),
            secret: [9; 32],
            bid: BID.into(),
            ip: ip(i),
            port: 6683,
            alt: None,
            name: "DESK-PC".into(),
            added: 5,
            pair: None,
            sync: false,
            own: None,
            look: false,
        }
    }

    #[test]
    fn a_press_asks_the_address_the_row_shows() {
        let mut n = host();
        let (a, b) = (at("192.168.1.33"), at("10.0.0.5"));
        n.record_heard(&a, &[]);
        n.record_heard(&b, std::slice::from_ref(&a));
        assert_eq!(n.found(BID).unwrap().ip, ip("192.168.1.33"));
        n.data.hosts.push(stored("10.0.0.5"));
        n.record_heard(&b, std::slice::from_ref(&a));
        assert_eq!(n.found(BID).unwrap().ip, ip("10.0.0.5"));
        // a later search starts again with what it hears first
        n.data.hosts.clear();
        n.record_heard(&a, &[]);
        assert_eq!(n.found(BID).unwrap().ip, ip("192.168.1.33"));
    }

    #[test]
    fn a_bridge_with_two_addresses_is_one_and_does_not_seem_to_move() {
        let both = vec![at("192.168.1.33"), at("192.168.1.34")];
        assert_eq!(one_each(both.clone(), &[])[0].ip, ip("192.168.1.33"));
        let f = one_each(both, &[stored("192.168.1.34")]);
        assert_eq!((f.len(), f[0].ip), (1, ip("192.168.1.34")));
        let many: Vec<Found> = (0..40)
            .map(|i| Found {
                bid: format!("{i:016x}"),
                ..at("192.168.1.33")
            })
            .collect();
        assert_eq!(one_each(many, &[]).len(), MAX_FOUND);
    }

    #[test]
    fn of_two_entries_for_one_bridge_the_one_it_answered_at_is_known() {
        let old = stored("192.168.1.20");
        let new = Host {
            id: "n0000002".into(),
            ..stored("192.168.1.33")
        };
        let other = Host {
            id: "n0000003".into(),
            bid: "bbbbbbbbbbbbbbbb".into(),
            ..stored("192.168.1.41")
        };
        let hosts = [other, old.clone(), new.clone()];
        let id = |f: &Found| known_host(&hosts, f).map(|h| h.id.clone());
        assert_eq!(id(&at("192.168.1.33")), Some(new.id));
        assert_eq!(id(&at("192.168.1.20")), Some(old.id.clone()));
        // at neither, or at another port: the first, which is then proven where it answered
        assert_eq!(id(&at("192.168.1.41")), Some(old.id.clone()));
        let port = Found {
            port: 40000,
            ..at("192.168.1.33")
        };
        assert_eq!(id(&port), Some(old.id));
        let stranger = Found {
            bid: "cccccccccccccccc".into(),
            ..at("192.168.1.33")
        };
        assert_eq!(id(&stranger), None);
    }

    #[test]
    fn a_paired_bridge_is_looked_for_only_where_its_id_answered() {
        let hosts = [stored("192.168.1.33")];
        let other = Found {
            bid: "bbbbbbbbbbbbbbbb".into(),
            ..at("192.168.1.40")
        };
        let to = |all: &[Found]| -> Vec<Ipv4Addr> {
            moved(all, &hosts).into_iter().map(|(_, a, _)| a).collect()
        };
        assert_eq!(
            to(&[other.clone(), at("192.168.1.41")]),
            [ip("192.168.1.41")]
        );
        assert_eq!(to(&[other]), [] as [Ipv4Addr; 0], "another bridge");
        // it still answers where it is stored: whoever else uses its id is not asked
        assert!(to(&[at("192.168.1.41"), at("192.168.1.33")]).is_empty());
        let port = Found {
            port: 40000,
            ..at("192.168.1.33")
        };
        assert_eq!(moved(&[port], &hosts)[0].2, 40000, "another port");
        let many: Vec<Found> = (50..60).map(|i| at(&format!("192.168.1.{i}"))).collect();
        assert_eq!(to(&many).len(), 3);
        // one device answering many times does not crowd out the real one
        let mut loud: Vec<Found> = (0..9)
            .map(|i| Found {
                port: 40000 + i,
                ..at("192.168.1.66")
            })
            .collect();
        loud.push(at("192.168.1.41"));
        assert_eq!(to(&loud), [ip("192.168.1.66"), ip("192.168.1.41")]);
        assert!(moved(&many, &[]).is_empty());
    }

    #[tokio::test]
    async fn a_search_finds_an_answering_bridge() {
        // unicast on 127.0.0.1: the loop, without a broadcast. The "network" is 127.0.0.0/8, on which
        // this machine is said to be 127.0.0.2.
        let nets = vec![net("127.0.0.2", "255.0.0.0")];
        let sock = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let SocketAddr::V4(to) = sock.local_addr().unwrap() else {
            panic!()
        };
        let mut n = host();
        n.data.nets = vec![nets[0].cidr()];
        let pk = n.key.pk;
        let seen = nets.clone();
        let task = tokio::spawn(respond(sock, move |b, src| {
            n.discovery(5, b, *src.ip(), (&seen, &seen), "DESK-PC", 6683)
        }));
        let errand = Errand {
            from: Ipv4Addr::LOCALHOST,
            sends: vec![(0, to), (100, to)],
            until: 500,
        };
        let f = run_on_loopback(&errand, &nets, GUEST).await;
        assert_eq!(f.len(), 1, "asked twice, listed once");
        assert_eq!((f[0].name.as_str(), f[0].pk), ("DESK-PC", pk));
        let none = run_on_loopback(&errand, &nets, BID).await;
        assert!(none.is_empty(), "its own answer");
        task.abort();
        let mut heard = 0;
        assert_eq!(search(vec![], &[], GUEST, |_| heard += 1).await, Ok(()));
        assert_eq!(heard, 0, "no network, no search");
    }

    async fn run_on_loopback(errand: &Errand, nets: &[Net], own: &str) -> Vec<Found> {
        let s = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        search_on(&s, errand, nets, own, NONCE, &tx).await;
        drop(tx);
        let mut out = Vec::new();
        while let Some(f) = rx.recv().await {
            out.push(f);
        }
        out
    }

    #[tokio::test]
    async fn a_question_is_sent_at_its_times_and_not_again_to_one_that_answered() {
        // two sockets on 127.0.0.1 count what arrives; one of them answers the first question
        let silent = UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let answering = UdpSocket::bind("127.0.0.2:0").await;
        // macOS has only 127.0.0.1
        let Ok(answering) = answering else { return };
        let at = |s: &UdpSocket| match s.local_addr().unwrap() {
            SocketAddr::V4(a) => a,
            _ => panic!(),
        };
        let nets = vec![net("127.0.0.3", "255.0.0.0")];
        let errand = Errand {
            from: Ipv4Addr::LOCALHOST,
            sends: vec![
                (0, at(&silent)),
                (0, at(&answering)),
                (150, at(&silent)),
                (150, at(&answering)),
                (300, at(&silent)),
                (300, at(&answering)),
            ],
            until: 400,
        };
        let count = |s: UdpSocket, reply: bool| {
            tokio::spawn(async move {
                let mut n = 0;
                let mut buf = [0u8; QUERY_LEN + 1];
                while let Ok(Ok((len, from))) =
                    tokio::time::timeout(Duration::from_millis(800), s.recv_from(&mut buf)).await
                {
                    assert_eq!(parse_query(&buf[..len]).as_deref(), Some(NONCE));
                    n += 1;
                    if reply {
                        let r = reply_for(NONCE, BID, "x", 6683, &[7; 32], &[]);
                        s.send_to(&r, from).await.unwrap();
                    }
                }
                n
            })
        };
        let (a, b) = (count(silent, false), count(answering, true));
        let found = run_on_loopback(&errand, &nets, GUEST).await;
        assert_eq!(found.len(), 1);
        assert_eq!((a.await.unwrap(), b.await.unwrap()), (3, 1));
    }

    // ---- asking directly, and more often ----

    #[test]
    fn a_search_asks_several_times_over_three_seconds() {
        let nets = [
            net("192.168.1.20", "255.255.255.0"),
            net("10.0.0.5", "255.255.255.0"),
        ];
        let direct = [(ip("192.168.1.20"), ip("192.168.1.33"))];
        let e = usual_errands(&nets, &direct);
        assert_eq!(e.len(), 2);
        let to = |e: &Errand, at: u64| -> Vec<SocketAddrV4> {
            e.sends.iter().filter(|s| s.0 == at).map(|s| s.1).collect()
        };
        let six = |a: &str| SocketAddrV4::new(ip(a), 6683);
        for at in [0, 300, 1000, 2000] {
            assert_eq!(to(&e[0], at), [six("192.168.1.255"), six("192.168.1.33")]);
            assert_eq!(to(&e[1], at), [six("10.0.0.255")]);
        }
        assert_eq!((e[0].sends.len(), e[0].until), (8, 3000));
        assert!(e[0].sends.windows(2).all(|w| w[0].0 <= w[1].0), "in order");
        assert!(usual_errands(&[], &direct).is_empty());
    }

    #[test]
    fn the_round_by_address_asks_each_once_and_nothing_else() {
        let n = net("192.168.1.20", "255.255.255.0");
        let all = sweep_addresses(&n);
        assert_eq!(all.len(), 253, "not this one, the network or the broadcast");
        for no in ["192.168.1.20", "192.168.1.0", "192.168.1.255"] {
            assert!(!all.contains(&ip(no)), "{no}");
        }
        let direct: Vec<_> = all.iter().map(|a| (n.ip, *a)).collect();
        let e = sweep_errands(&direct);
        assert_eq!((e.len(), e[0].sends.len()), (1, 253));
        assert!(e[0].sends.iter().all(|s| *s.1.ip() != n.broadcast()));
        let times: Vec<u64> = e[0].sends.iter().map(|s| s.0).collect();
        assert!(times.windows(2).all(|w| w[1] - w[0] == SWEEP_EVERY_MS));
        // a few seconds, then it still listens
        assert!(times[252] > 2000 && times[252] < 5000 && e[0].until > times[252] + 1000);
        assert!(sweep_errands(&[]).is_empty());
        let many: Vec<_> = (0..400u32)
            .map(|i| (n.ip, Ipv4Addr::from(0x0a00_0000 + i)))
            .collect();
        assert_eq!(sweep_errands(&many)[0].sends.len(), MAX_ASKED);
    }

    #[test]
    fn on_a_larger_network_only_the_256_around_this_computer_are_asked() {
        let asked = |i: &str, m: &str| {
            let n = net(i, m);
            let a = sweep_addresses(&n);
            assert!(a.len() <= MAX_ASKED && a.iter().all(|x| n.holds(*x)), "{i}");
            (a.len(), a[0], a[a.len() - 1])
        };
        assert_eq!(
            asked("10.1.5.200", "255.255.0.0"),
            (255, ip("10.1.5.72"), ip("10.1.6.71"))
        );
        // at either end of the network the 256 lie beside it
        assert_eq!(
            asked("10.1.0.3", "255.255.0.0"),
            (254, ip("10.1.0.1"), ip("10.1.0.255"))
        );
        assert_eq!(
            asked("10.1.255.250", "255.255.0.0"),
            (254, ip("10.1.255.0"), ip("10.1.255.254"))
        );
        assert_eq!(
            asked("192.168.1.2", "255.255.255.252"),
            (1, ip("192.168.1.1"), ip("192.168.1.1"))
        );
    }

    #[test]
    fn only_home_devices_reached_from_the_home_address_are_asked_directly() {
        let asked = [
            net("192.168.1.20", "255.255.255.0"),
            net("10.0.0.5", "255.255.255.0"),
        ];
        let by = |to: Ipv4Addr| {
            Some(IpAddr::V4(match to.octets() {
                [192, 168, 1, 66] => ip("100.101.102.103"), // the way there is a VPN's
                [10, ..] => ip("10.0.0.5"),
                _ => ip("192.168.1.20"),
            }))
        };
        let candidates = [
            "192.168.1.33",
            "192.168.1.33",
            "10.0.0.9",
            "192.168.1.66",
            "192.168.1.20",  // this computer
            "192.168.1.255", // broadcast
            "192.168.1.0",
            "192.168.2.33", // no network of ours
            "100.101.102.104",
            "203.0.113.7",
            "224.0.0.251",
            "127.0.0.1",
        ];
        assert_eq!(
            direct_targets(&asked, candidates.map(ip), by),
            [
                (ip("192.168.1.20"), ip("192.168.1.33")),
                (ip("10.0.0.5"), ip("10.0.0.9"))
            ]
        );
        assert!(direct_targets(&asked, [ip("192.168.1.33")], |_| None).is_empty());
        let wide = [net("10.1.0.5", "255.255.0.0")];
        let many = (0..600u32).map(|i| Ipv4Addr::from(0x0a01_0100 + i));
        assert_eq!(
            direct_targets(&wide, many, |_| Some(IpAddr::V4(ip("10.1.0.5")))).len(),
            MAX_ASKED
        );
    }

    #[test]
    fn a_vpn_a_virtual_switch_and_tailscale_are_never_asked_one_by_one() {
        let with = |name: &str, i: &str, mask: &str, mac: Option<&str>| Iface {
            mac: mac.map(str::to_string),
            ..iface(name, i, mask)
        };
        let all = [
            with(
                "Ethernet",
                "192.168.1.20",
                "255.255.255.0",
                Some("3c0102030405"),
            ),
            with("NordLynx", "10.5.0.2", "255.255.0.0", None),
            with("wg0", "10.6.0.2", "255.255.255.0", None),
            with(
                "Local Area Connection",
                "10.8.0.2",
                "255.255.255.0",
                Some("00ff01020304"),
            ),
            with(
                "vEthernet (WSL)",
                "172.20.0.1",
                "255.255.240.0",
                Some("00155d010203"),
            ),
            with("docker0", "172.17.0.1", "255.255.0.0", Some("024201020304")),
            with("Tailscale", "100.101.102.103", "255.255.255.255", None),
            with("Tailscale", "10.99.0.2", "255.255.255.0", None),
            with(
                "Public",
                "203.0.113.7",
                "255.255.255.0",
                Some("3c0102030406"),
            ),
        ];
        assert_eq!(asked_nets(&all), [net("192.168.1.20", "255.255.255.0")]);
        assert!(home_nets(&all).len() > 1, "the broadcast goes where it did");
    }

    #[test]
    fn an_answer_names_more_addresses_only_to_one_who_reads_them() {
        let asked = [
            net("192.168.1.20", "255.255.255.0"),
            net("10.0.0.5", "255.255.255.0"),
        ];
        let src = ip("192.168.1.33");
        let mut n = host();
        n.data.nets = vec![asked[0].cidr(), asked[1].cidr()];
        let new = nonce().unwrap();
        assert!(new.starts_with(READS_MORE) && bid_ok(&new));
        let mut t = 0;
        let mut answer = |n: &mut Nearby, nonce: &str, asked: &[Net]| {
            t += 2000;
            let b = n
                .discovery(
                    t,
                    &query(nonce),
                    src,
                    (&asked_both(), asked),
                    "DESK-PC",
                    6683,
                )
                .unwrap();
            assert!(b.len() <= REPLY_MAX);
            accept_reply(&b, nonce, src_of_host(), &asked_both(), GUEST).unwrap()
        };
        assert_eq!(
            answer(&mut n, &new, &asked).also,
            [ip("192.168.1.20"), ip("10.0.0.5")]
        );
        // an older bridge's question gets the four fields it takes
        assert!(answer(&mut n, NONCE, &asked).also.is_empty());
        // one address is not named, and nor is a network the owner did not choose
        assert!(answer(&mut n, &new, &asked[..1]).also.is_empty());
        n.data.nets = vec![asked[0].cidr()];
        assert!(answer(&mut n, &new, &asked).also.is_empty());
    }

    fn asked_both() -> Vec<Net> {
        vec![
            net("192.168.1.20", "255.255.255.0"),
            net("10.0.0.5", "255.255.255.0"),
        ]
    }

    /// The address of the answering host, seen from another on its network.
    fn src_of_host() -> Ipv4Addr {
        ip("192.168.1.40")
    }

    #[test]
    fn a_longer_answer_is_checked_like_a_short_one() {
        let src = ip("192.168.1.33");
        let pk = "07".repeat(32);
        let say = |ips: &str| {
            let b = format!(
                r#"MOTE-HERE 1 {NONCE} {{"bid":"{BID}","name":"x","port":6683,"pk":"{pk}",{ips}}}"#
            );
            accept_reply(b.as_bytes(), NONCE, src, &home(), GUEST)
        };
        let f = say(r#""ips":["192.168.1.33","10.0.0.5"]"#).unwrap();
        assert_eq!(
            (f.ip, f.also.len()),
            (src, 2),
            "the sender stays the address"
        );
        for bad in [
            r#""ips":[]"#,
            r#""ips":["192.168.1.33"]"#,
            r#""ips":["192.168.1.33","203.0.113.7"]"#,
            r#""ips":["192.168.1.33","100.101.102.103"]"#,
            r#""ips":["192.168.1.33","127.0.0.1"]"#,
            r#""ips":["192.168.1.33","desk.local"]"#,
            r#""ips":["192.168.1.33",5]"#,
            r#""ips":["10.0.0.1","10.0.0.2","10.0.0.3","10.0.0.4","10.0.0.5"]"#,
            r#""ips":"192.168.1.33""#,
            r#""ip":"10.0.0.1""#,
        ] {
            assert_eq!(say(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_long_name_is_cut_to_make_room_for_the_addresses() {
        let ips = [ip("192.168.100.100"); 6];
        for name in ["x".repeat(40), "\u{1f600}".repeat(32), "\"\\".repeat(16)] {
            let r = reply_for(NONCE, BID, &name, 65535, &[0xff; 32], &ips);
            assert!(r.len() <= REPLY_MAX, "{}", r.len());
            let f = accept_reply(&r, NONCE, ip("192.168.1.33"), &home(), GUEST).unwrap();
            assert_eq!(f.also.len(), MAX_NAMED);
        }
    }

    #[test]
    fn a_second_address_of_one_computer_is_no_move() {
        let h = stored("192.168.1.20");
        let other = at("192.168.1.33");
        assert!(!stands(&h, std::slice::from_ref(&other)));
        let both = Found {
            also: vec![ip("192.168.1.33"), ip("192.168.1.20")],
            ..other.clone()
        };
        assert!(stands(&h, std::slice::from_ref(&both)));
        assert!(stands(&h, &[other.clone(), at("192.168.1.20")]));
        // another Mote's word, or another port's, says nothing about this one
        let stranger = Found {
            bid: "bbbbbbbbbbbbbbbb".into(),
            ..both.clone()
        };
        assert!(!stands(&h, &[stranger]));
        assert!(!stands(
            &h,
            &[Found {
                port: 40000,
                ..both
            }]
        ));
    }

    #[test]
    fn a_paired_bridge_at_a_new_address_is_not_shown_before_it_proved_itself() {
        let hosts = [stored("192.168.1.20")];
        let stranger = Found {
            bid: "bbbbbbbbbbbbbbbb".into(),
            ..at("192.168.1.40")
        };
        let moved = [at("192.168.1.33"), stranger.clone()];
        assert_eq!(showable(&moved, &hosts), [stranger]);
        let there = [at("192.168.1.33"), at("192.168.1.20")];
        assert_eq!(showable(&there, &hosts).len(), 2);
        assert_eq!(showable(&moved, &[]).len(), 2);
    }

    #[test]
    fn a_network_is_asked_address_by_address_once_in_5_minutes_and_one_at_a_time() {
        let home = net("192.168.1.20", "255.255.255.0");
        let other = net("10.0.0.5", "255.255.255.0");
        let mut s = Sweeps::default();
        let stop = s.start(1000, &home).unwrap();
        assert!(s.start(1001, &other).is_none(), "one at a time");
        s.stop();
        assert!(stop.is_cancelled());
        s.end();
        assert!(s.start(1000 + SWEEP_AGAIN_MS - 1, &home).is_none());
        assert!(s.start(2000, &other).is_some(), "another network");
        s.end();
        // this computer's address may change: the network is the same
        let again = net("192.168.1.77", "255.255.255.0");
        assert!(s.start(1000 + SWEEP_AGAIN_MS - 1, &again).is_none());
        assert!(s.start(1000 + SWEEP_AGAIN_MS, &again).is_some());
        s.end();
        s.stop();
    }

    #[test]
    fn a_paired_bridge_is_brought_by_its_stored_address_or_its_proof_only() {
        let h = stored("192.168.1.20");
        assert!(!brought(&h, &[], &[]));
        assert!(brought(&h, &[at("192.168.1.20")], &[]));
        assert!(brought(&h, &[], std::slice::from_ref(&h.id)));
        // anyone can say its id from elsewhere
        assert!(!brought(&h, &[at("192.168.1.66")], &["n0000009".into()]));
    }

    #[test]
    fn only_the_network_of_a_stored_address_is_asked_for_it() {
        let asked = [
            net("192.168.1.20", "255.255.255.0"),
            net("10.0.0.5", "255.255.255.0"),
        ];
        let lan = Some(IpAddr::V4(ip("192.168.1.20")));
        assert_eq!(net_of(&asked, lan, ip("192.168.1.33")), Some(asked[0]));
        assert_eq!(net_of(&asked, lan, ip("10.0.0.9")), Some(asked[1]));
        for elsewhere in ["192.168.7.33", "172.16.0.9", "100.101.102.103"] {
            assert_eq!(net_of(&asked, lan, ip(elsewhere)), None, "{elsewhere}");
        }
        assert_eq!(net_of(&[], lan, ip("192.168.1.33")), None);
    }

    #[test]
    fn what_searches_hear_is_told_only_while_one_runs() {
        let mut h = Hearing::default();
        assert!(!h.running() && h.found().is_empty());
        h.start();
        h.hear(&at("192.168.1.33"));
        h.hear(&at("192.168.1.33"));
        h.start();
        h.hear(&at("192.168.1.34"));
        assert_eq!(
            h.found().len(),
            2,
            "a second run keeps what the first heard"
        );
        h.end();
        assert!(h.running());
        h.end();
        assert!(!h.running() && h.found().is_empty());
        h.start();
        assert!(h.found().is_empty(), "a new run starts with nothing");
        h.end();
        h.end();
        h.start();
        assert!(h.running());
        let many = (0..100u32).map(|i| at(&format!("192.168.1.{i}")));
        many.for_each(|f| h.hear(&f));
        assert_eq!(h.found().len(), MAX_SEEN);
    }

    // ---- keys ----

    #[test]
    fn both_sides_derive_one_secret_and_nobody_else_does() {
        let (g, h, x) = (
            KeyPair::new().unwrap(),
            KeyPair::new().unwrap(),
            KeyPair::new().unwrap(),
        );
        let who = Parties {
            gpk: g.pk,
            hpk: h.pk,
            gbid: GUEST.into(),
            hbid: BID.into(),
        };
        let s = derive(&g, &h.pk, &who).unwrap();
        assert_eq!(derive(&h, &g.pk, &who), Some(s));
        assert_ne!(derive(&x, &g.pk, &who), Some(s), "another key");
        let swapped = Parties {
            gbid: BID.into(),
            hbid: GUEST.into(),
            ..who.clone()
        };
        assert_ne!(derive(&h, &g.pk, &swapped), Some(s), "other parties");
        // the low-order points give an all-zero result: refused
        for low in [0u8, 1] {
            let mut pk = [0u8; 32];
            pk[0] = low;
            assert_eq!(derive(&g, &pk, &who), None, "low-order {low}");
        }
    }

    #[test]
    fn the_code_is_four_digits_of_both_values() {
        let (s, gn, hn) = ([1u8; 32], [2u8; 16], [3u8; 16]);
        let c = code_of(&s, &gn, &hn);
        assert!(c.len() == 4 && c.bytes().all(|b| b.is_ascii_digit()));
        assert_eq!(c, code_of(&s, &gn, &hn));
        // some code starts with a zero and keeps it
        assert!((0..200u8).any(|i| code_of(&s, &[i; 16], &hn).starts_with('0')));
        let all: HashSet<String> = (0..50u8).map(|i| code_of(&s, &gn, &[i; 16])).collect();
        assert!(all.len() > 40, "the host's value changes it");
        let all: HashSet<String> = (0..50u8).map(|i| code_of(&s, &[i; 16], &hn)).collect();
        assert!(all.len() > 40, "so does the guest's");
        assert_ne!(
            commitment(&[1; 32], &gn),
            commitment(&[2; 32], &gn),
            "the commitment names the key"
        );
    }

    #[test]
    fn macs_accept_their_own_message_only() {
        let t = mac(&[1; 32], b"list");
        assert!(mac_ok(&[1; 32], b"list", &t));
        assert!(!mac_ok(&[1; 32], b"lisT", &t));
        assert!(!mac_ok(&[2; 32], b"list", &t));
        assert!(!mac_ok(&[1; 32], b"list", &t[..31]));
        assert!(!mac_ok(&[1; 32], b"list", b""));
    }

    #[test]
    fn a_sealed_list_opens_with_its_pair_and_request_only() {
        let (s, n) = ([1u8; 32], "000102030405060708090a0b");
        let b = seal(&s, "p3f9c0a6", n, b"{\"v\":1}".to_vec()).unwrap();
        assert_eq!(b.len(), 7 + SEAL_EXTRA);
        assert!(
            !b.windows(4).any(|w| w == b"\"v\":"),
            "not readable on the way"
        );
        assert_eq!(
            open(&s, "p3f9c0a6", n, &b).as_deref(),
            Some(&b"{\"v\":1}"[..])
        );
        assert_eq!(open(&[2; 32], "p3f9c0a6", n, &b), None, "another key");
        assert_eq!(open(&s, "p3f9c0a7", n, &b), None, "another pair");
        let later = "ff0102030405060708090a0b";
        assert_eq!(open(&s, "p3f9c0a6", later, &b), None, "an old answer");
        for i in [0, 12, b.len() - 1] {
            let mut t = b.clone();
            t[i] ^= 1;
            assert_eq!(open(&s, "p3f9c0a6", n, &t), None, "byte {i} changed");
        }
        assert_eq!(open(&s, "p3f9c0a6", n, &b[..b.len() - 1]), None, "cut");
        assert_eq!(open(&s, "p3f9c0a6", n, &b[..11]), None);
        assert_ne!(b, seal(&s, "p3f9c0a6", n, b"{\"v\":1}".to_vec()).unwrap());
    }

    const HOME: &str = "192.168.1.0/24";
    const NOW: u64 = 1_800_000_000;

    /// Is it found from there, `ms` into the run and `secs` after `NOW`? As `api::answer_to` asks.
    fn found_at(n: &mut Nearby, src: &str, ms: u64, secs: u64) -> bool {
        n.settle((ms, NOW + secs));
        n.replies = Window::new(1, 1000, 20, 1000);
        n.discovery(ms, &query(NONCE), ip(src), (&home(), &home()), "x", 6683)
            .is_some()
    }

    fn hidden() -> Nearby {
        let mut n = host();
        n.data.hide(&[HOME.into()]);
        n
    }

    #[test]
    fn visible_for_a_time_ends_by_itself_and_only_there() {
        let mut n = hidden();
        let src = "192.168.1.33";
        assert!(!found_at(&mut n, src, 0, 0));
        n.data.show_for(HOME, 600, (5_000, NOW));
        assert!(!n.data.visible && n.data.nets.is_empty(), "nothing else");
        assert!(found_at(&mut n, src, 5_000, 0));
        assert!(!found_at(&mut n, "192.168.2.33", 5_000, 0));
        assert!(!found_at(&mut n, "100.101.102.103", 5_000, 0));
        assert!(found_at(&mut n, src, 604_999, 599));
        // the end counts by itself, before anything was settled
        assert!(n.findable(604_999, &home(), ip(src)));
        assert!(!n.findable(605_000, &home(), ip(src)));
        assert!(!n.unsaved);
        assert!(!found_at(&mut n, src, 605_000, 600));
        assert!(n.unsaved && n.data.brief.is_none(), "the file is to say so");
        assert!(!found_at(&mut n, src, 605_000, 0), "over for good");
    }

    /// The run's clock may stand still while the computer sleeps, and the other one can be set.
    #[test]
    fn over_by_either_clock_is_over() {
        let src = "192.168.1.33";
        for (ms, secs, found) in [
            (0, 0, true),
            (1_000, 600, false),
            (600_000, 1, false),
            (1_000, 86_400, false),
        ] {
            let mut n = hidden();
            n.data.show_for(HOME, 600, (0, NOW));
            assert_eq!(found_at(&mut n, src, ms, secs), found, "{ms} {secs}");
        }
        // slept for 500 s: only the rest is left, also when the clock is set back a little after it
        let mut n = hidden();
        n.data.show_for(HOME, 600, (0, NOW));
        assert!(found_at(&mut n, src, 1_000, 500));
        assert!(found_at(&mut n, src, 100_999, 0));
        assert!(!found_at(&mut n, src, 101_000, 0));
        let mut n = hidden();
        n.data.show_for(HOME, 600, (0, NOW));
        n.settle((1, NOW - SKEW_S - 1));
        assert!(n.data.brief.is_none(), "set back far");
    }

    #[test]
    fn a_restart_keeps_the_rest_of_the_time_and_no_more() {
        let mut d = hidden().data;
        d.show_for(HOME, 600, (77_000, NOW));
        let file = d.file_bytes();
        let start = |secs: u64| {
            let mut d = Data::parse_file(&file).unwrap();
            let over = d.settle((0, NOW + secs), true);
            let mut n = Nearby::new(d).unwrap().0;
            assert_eq!(n.data.brief.is_none(), over);
            let left = n.view(0, &facts())["left"].clone();
            (left, found_at(&mut n, "192.168.1.33", 0, secs))
        };
        assert_eq!(start(200), (json!(400), true));
        assert_eq!(start(599), (json!(1), true));
        assert_eq!(start(600), (Value::Null, false));
        // read but not settled: over, never open
        let n = Nearby::new(Data::parse_file(&file).unwrap()).unwrap().0;
        assert!(!n.findable(0, &home(), ip("192.168.1.33")));
        // the clock was set back while it was off: at most the whole time again, or nothing
        let mut d = Data::parse_file(&file).unwrap();
        assert!(d.settle((0, NOW - SKEW_S - 1), true) && d.brief.is_none());
        d.show_for(HOME, 600, (0, u64::MAX - 600));
        assert!(d.settle((0, NOW), true) && d.brief.is_none(), "far ahead");
    }

    #[test]
    fn a_time_never_changes_what_the_owner_chose_without_an_end() {
        // visible here already: it stays so, and has no end
        let mut n = host();
        n.data.show_for(HOME, 60, (0, NOW));
        assert!(n.data.brief.is_none() && found_at(&mut n, "192.168.1.33", 9_000_000, 9_000));
        // visible elsewhere: that is still so after it
        let mut n = host();
        n.data.nets = vec!["10.1.0.0/16".into()];
        n.data.show_for(HOME, 60, (0, NOW));
        assert!(found_at(&mut n, "192.168.1.33", 0, 0));
        assert!(!found_at(&mut n, "192.168.1.33", 60_000, 60));
        assert!(n.data.visible && n.data.nets == ["10.1.0.0/16"]);
        // hidden, with another network remembered: the time does not bring that one back
        let mut n = hidden();
        n.data.nets = vec!["192.168.1.0/24".into()];
        n.data.show_for("192.168.9.0/24", 60, (0, NOW));
        assert!(!found_at(&mut n, "192.168.1.33", 0, 0));
        // the last press counts, and hide or "without an end" takes the time away
        n.data.show_for(HOME, 600, (0, NOW));
        n.data.show_for(HOME, 60, (0, NOW));
        assert!(!found_at(&mut n, "192.168.1.33", 60_000, 60));
        n.data.show_for(HOME, 600, (0, NOW));
        n.data.hide(&[]);
        assert!(n.data.brief.is_none());
        n.data.show_for(HOME, 600, (0, NOW));
        n.data.show_on(HOME);
        assert!(n.data.brief.is_none() && n.data.visible);
    }

    #[test]
    fn the_page_is_told_the_seconds_left() {
        let mut n = hidden();
        let see = |n: &mut Nearby, now: u64, here: &str, nets: &[&str]| {
            let f = Facts {
                here: Some(here.into()),
                nets: nets.iter().map(|n| n.to_string()).collect(),
                ..facts()
            };
            let v = n.view(now, &f);
            json!([
                v["visible"],
                v["left"],
                v["net"]["allowed"],
                v["net"]["elsewhere"]
            ])
        };
        let other = "10.1.0.0/16";
        assert_eq!(
            see(&mut n, 0, HOME, &[HOME]),
            json!([false, null, false, false])
        );
        n.data.nets = vec![other.into()];
        n.data.show_for(HOME, 60, (0, NOW));
        assert_eq!(
            see(&mut n, 1, HOME, &[HOME]),
            json!([true, 60, true, false])
        );
        let both = [HOME, other];
        assert_eq!(
            see(&mut n, 59_999, HOME, &both),
            json!([true, 1, true, false])
        );
        assert_eq!(see(&mut n, 1, other, &both), json!([true, 60, false, true]));
        // this computer is on another network now: not visible, whatever is left
        assert_eq!(
            see(&mut n, 1, other, &[other]),
            json!([false, null, true, false])
        );
        assert_eq!(
            see(&mut n, 60_000, HOME, &[HOME]),
            json!([false, null, false, false])
        );
        let mut n = host();
        assert_eq!(
            see(&mut n, 0, HOME, &[HOME]),
            json!([true, null, true, false])
        );
    }

    #[test]
    fn a_bridge_can_ask_only_while_the_time_runs() {
        let src = "192.168.1.33";
        let mut n = hidden();
        n.data.show_for(HOME, 60, (0, NOW));
        let mut a = asker(&n);
        assert_eq!(turn(&mut n, &mut a, 0, "192.168.2.33"), Step::Off);
        assert_eq!(turn(&mut n, &mut a, 0, src), Step::Reveal);
        assert_eq!(turn(&mut n, &mut a, 1, src), Step::Wait);
        for now in [25_000, 50_000] {
            assert_eq!(turn(&mut n, &mut a, now, src), Step::Wait);
        }
        let r = rid(&mut n, 50_001);
        // over: a request on the owner's screen goes on, a new one gets nothing
        n.settle((60_000, NOW + 60));
        let mut b = asker(&n);
        assert_eq!(turn(&mut n, &mut b, 60_000, "192.168.1.34"), Step::Off);
        n.answer(60_001, 1, &verdict(&r, true, false), saved)
            .unwrap();
        assert!(matches!(turn(&mut n, &mut a, 62_000, src), Step::Yes(_)));
    }

    #[test]
    fn a_time_to_be_visible_for_is_1_to_10_minutes_and_for_here_only() {
        for (body, want) in [
            (r#"{"here":true,"for":60}"#, Some(Change::HereFor(60))),
            (r#"{"for":600,"here":true}"#, Some(Change::HereFor(600))),
            (r#"{"here":true}"#, Some(Change::Here)),
            (r#"{"visible":true}"#, Some(Change::Visible(true))),
            (r#"{"here":true,"for":59}"#, None),
            (r#"{"here":true,"for":601}"#, None),
            (r#"{"here":true,"for":-60}"#, None),
            (r#"{"here":true,"for":60.5}"#, None),
            (r#"{"here":true,"for":"60"}"#, None),
            (r#"{"here":true,"for":null}"#, None),
            (r#"{"here":false,"for":60}"#, None),
            (r#"{"visible":true,"for":60}"#, None),
            (r#"{"asks":true,"for":60}"#, None),
            (r#"{"for":60}"#, None),
            (r#"{"here":true,"for":60,"asks":true}"#, None),
            (r#"{"here":true,"asks":true}"#, None),
            ("{}", None),
        ] {
            assert_eq!(parse_change(body.as_bytes()), want, "{body}");
        }
    }

    // ---- the file ----

    fn full_data() -> Data {
        let mut d = Data {
            bid: BID.into(),
            visible: true,
            asks: false,
            nets: vec!["192.168.1.0/24".into(), "10.1.0.0/16".into()],
            brief: Some(Brief {
                net: "10.2.0.0/16".into(),
                from: 1_000,
                until: 1_600,
                end: 0,
            }),
            ..Data::default()
        };
        d.pairs.push(Pair {
            pid: "p3f9c0a6".into(),
            secret: [3; 32],
            name: "anna-laptop".into(),
            bid: GUEST.into(),
            ip: ip("192.168.1.33"),
            made: 7,
            stream: true,
            via: Some("k0000001".into()),
            new: true,
            fetch: false,
            fetch_ask: false,
            fetch_room: None,
            sync: false,
            plugins: false,
            own: None,
            back: Some(Back {
                pid: "p7777777".into(),
                port: 7001,
            }),
        });
        d.blocked.push(Blocked {
            bid: "cccccccccccccccc".into(),
            name: "x".into(),
            at: 8,
        });
        d.hosts.push(Host {
            alt: Some(ip("100.101.102.103")),
            pair: Some("p2222222".into()),
            sync: false,
            ..stored("192.168.1.40")
        });
        d.hosts.push(Host {
            id: "00000001".into(),
            bid: "dddddddddddddddd".into(),
            ..stored("192.168.1.41")
        });
        d
    }

    #[test]
    fn the_file_round_trips_and_refuses_anything_else() {
        let d = full_data();
        let ok = String::from_utf8(d.file_bytes()).unwrap();
        assert!(Data::parse_file(ok.as_bytes()).unwrap() == d);
        let empty = Data {
            bid: BID.into(),
            ..Data::default()
        };
        assert!(Data::parse_file(&empty.file_bytes()).unwrap() == empty);
        for (what, with) in [
            ("\"v\": 1", "\"v\": 2"),
            (BID, "AAAAAAAAAAAAAAAA"),
            ("\"visible\": true", "\"visible\": 1"),
            ("192.168.1.0/24", "192.168.1.7/24"),
            ("192.168.1.0/24", "203.0.113.0/24"),
            ("192.168.1.0/24", "10.0.0.0/8"),
            ("192.168.1.0/24", "evil"),
            ("p3f9c0a6", "../../xx"),
            (&"03".repeat(32), "03"),
            ("192.168.1.40", "203.0.113.7"),
            ("192.168.1.40", "evil.example"),
            ("192.168.1.40", "127.0.0.1"),
            ("6683", "80"),
            ("100.101.102.103", "192.168.1.9"),
            ("a1b2c3d4", "00000001"),
            ("anna-laptop", ""),
            ("anna-laptop", "anna\u{202e}laptop"),
            ("\"made\"", "\"maid\""),
            ("\"hosts\"", "\"guests\""),
            ("\"stream\": true", "\"stream\": 1"),
            ("\"stream\": true", "\"stream\": null"),
            ("\"new\": true", "\"new\": 1"),
            ("k0000001", "p0000001"),
        ] {
            let bad = ok.replacen(what, with, 1);
            assert_ne!(bad, ok, "{what}");
            assert!(
                Data::parse_file(bad.as_bytes()).is_err(),
                "{what} -> {with}"
            );
        }
        assert!(Data::parse_file(b"garbage").is_err());
        // a `brief` that cannot be read (a later version's, or damaged) is none, and costs nothing else
        for (what, with) in [
            ("10.2.0.0/16", "10.2.0.7/16"),
            ("10.2.0.0/16", "203.0.113.0/24"),
            ("\"until\": 1600", "\"until\": 1601"),
            ("\"until\": 1600", "\"until\": 1059"),
            ("\"until\": 1600", "\"until\": 999"),
            ("\"until\": 1600", "\"until\": null"),
            ("\"from\": 1000", "\"from\": -1"),
        ] {
            let bad = ok.replacen(what, with, 1);
            assert_ne!(bad, ok, "{what}");
            let kept = Data {
                brief: None,
                ..full_data()
            };
            let read = Data::parse_file(bad.as_bytes()).unwrap();
            assert!(read == kept, "{what} -> {with}");
        }
        // the other direction, offered or made, that cannot be read is none either; so is every file before 0.11
        for (what, with) in [
            ("p7777777", "k7777777"),
            ("\"port\": 7001", "\"port\": 80"),
            ("\"port\": 7001", "\"door\": 7001"),
        ] {
            let bad = ok.replacen(what, with, 1);
            assert_ne!(bad, ok, "{what}");
            let mut kept = full_data();
            kept.pairs[0].back = None;
            assert!(Data::parse_file(bad.as_bytes()).unwrap() == kept, "{what}");
        }
        let mut kept = full_data();
        kept.hosts[0].pair = None;
        let bad = ok.replacen("p2222222", "..", 1);
        assert!(Data::parse_file(bad.as_bytes()).unwrap() == kept);
        // a file from before 0.9 has no `stream`: it loads, with streaming off
        let old = ok.replacen(",\n      \"stream\": true", "", 1);
        assert!(!old.contains("stream"), "{old}");
        let read = Data::parse_file(old.as_bytes()).unwrap();
        assert!(!read.pairs[0].stream);
        // nor has one from before 0.10 `via` and `new`
        let old = ok
            .replacen(",\n      \"via\": \"k0000001\"", "", 1)
            .replacen("\n      \"new\": true,", "", 1);
        assert!(
            !old.contains("\"via\"") && !old.contains("\"new\""),
            "{old}"
        );
        let read = Data::parse_file(old.as_bytes()).unwrap();
        assert!(!read.pairs[0].new && read.pairs[0].via.is_none());
        assert!(read.pairs[0].pid == d.pairs[0].pid);
        // nor one from before 0.11 `brief`: nothing is visible for a time after the update
        let mut old: Value = serde_json::from_slice(ok.as_bytes()).unwrap();
        old.as_object_mut().unwrap().remove("brief").unwrap();
        let read = Data::parse_file(old.to_string().as_bytes()).unwrap();
        assert!(
            read == Data {
                brief: None,
                ..full_data()
            }
        );
        let mut many = full_data();
        many.nets = (0..5).map(|i| format!("192.168.{i}.0/24")).collect();
        assert!(Data::parse_file(&many.file_bytes()).is_err());
    }

    #[test]
    fn the_file_is_written_owner_only_and_a_bad_one_set_aside() {
        let dir = std::env::temp_dir().join(format!("mote-nearby-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let load = |now| crate::share::load_file(&dir, FILE, now, Data::parse_file);
        let first = load(1).unwrap();
        assert!(
            !first.visible && first.asks && first.nets.is_empty(),
            "an update finds nothing on"
        );
        let (n, fresh) = Nearby::new(first).unwrap();
        assert!(fresh && bid_ok(&n.data.bid));
        crate::pairing::save_private(&dir, FILE, &n.data.file_bytes()).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.join(FILE))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let again = load(2).unwrap();
        assert!(again == n.data);
        assert!(!Nearby::new(again).unwrap().1, "the id stays");
        std::fs::write(dir.join(FILE), b"garbage").unwrap();
        assert!(load(3).unwrap() == Data::default());
        assert!(dir.join(format!("{FILE}.unusable-3")).exists());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn four_networks_are_remembered_and_a_bridge_keeps_its_place() {
        let mut d = Data::default();
        for i in 1..=5 {
            d.show_on(&format!("192.168.{i}.0/24"));
        }
        d.show_on("192.168.3.0/24");
        assert_eq!(
            d.nets,
            [
                "192.168.2.0/24",
                "192.168.4.0/24",
                "192.168.5.0/24",
                "192.168.3.0/24"
            ]
        );
        assert!(d.visible);
        d.put_host(stored("192.168.1.40"));
        let again = d.put_host(Host {
            id: "ffffffff".into(),
            pid: "p0000001".into(),
            ..stored("192.168.1.50")
        });
        assert_eq!((again.id.as_str(), d.hosts.len()), ("a1b2c3d4", 1));
        assert_eq!(d.hosts[0].pid, "p0000001");
    }

    // ---- what is sent ----

    #[test]
    fn knock_bodies_are_exactly_what_a_bridge_sends() {
        let n = host();
        let mut a = asker(&n);
        assert_eq!(body(&a).gn, None, "the first knock keeps the value back");
        a.hn = Some([1; 16]);
        assert_eq!(body(&a).gn, Some(a.gn));
        a.name = "\"".repeat(32);
        let b = a.body().to_string();
        assert!(b.len() <= KNOCK_BODY_LIMIT, "{}", b.len());
        assert!(parse_knock(b.as_bytes()).is_some());
        let bad = |k: &str, v: Value| {
            let mut x = a.body();
            x[k] = v;
            parse_knock(x.to_string().as_bytes()).is_none()
        };
        assert!(bad("v", 2.into()));
        assert!(bad("pk", "00".into()));
        assert!(bad("hpk", "ZZ".repeat(32).into()));
        assert!(bad("bid", "../..".into()));
        assert!(bad("name", "x".repeat(33).into()));
        assert!(bad("name", 7.into()));
        assert!(bad("c", Value::Null));
        assert!(bad("gn", Value::Null));
        assert!(bad("gn", "00".into()));
        assert!(bad("path", "C:/".into()));
        assert!(parse_knock(b"[]").is_none() && parse_knock(b"").is_none());
        let long = [b, " ".repeat(KNOCK_BODY_LIMIT)].concat();
        assert!(parse_knock(long.as_bytes()).is_none());
    }

    #[test]
    fn the_pages_bodies_are_parsed_strictly() {
        let v = parse_answer(br#"{"rid":"a1b2c3d4","allow":true,"block":false}"#);
        assert_eq!(v, Some(verdict("a1b2c3d4", true, false)));
        for bad in [
            &br#"{"rid":"a1b2c3d4","allow":true,"block":true}"#[..],
            br#"{"rid":"a1b2c3d4","allow":true}"#,
            br#"{"rid":"a1b2c3d4","allow":1,"block":false}"#,
            br#"{"rid":"../","allow":true,"block":false}"#,
            br#"{"rid":"a1b2c3d4","allow":true,"block":false,"x":1}"#,
            br#"{"rid":"a1b2c3d4","allow":false,"block":false,"stream":true}"#,
            br#"{"rid":"a1b2c3d4","allow":false,"block":true,"stream":true}"#,
            br#"{"rid":"a1b2c3d4","allow":true,"block":false,"stream":1}"#,
            br#"{"rid":"a1b2c3d4","allow":true,"block":false,"stream":true,"x":1}"#,
            br#"{"rid":"a1b2c3d4","allow":true,"stream":true,"x":1}"#,
            b"x",
        ] {
            assert_eq!(parse_answer(bad), None, "{}", String::from_utf8_lossy(bad));
        }
        let streams =
            parse_answer(br#"{"rid":"a1b2c3d4","allow":true,"block":false,"stream":true}"#);
        assert_eq!(
            streams,
            Some(Verdict {
                stream: true,
                ..verdict("a1b2c3d4", true, false)
            })
        );
        assert_eq!(
            parse_answer(br#"{"rid":"a1b2c3d4","allow":false,"block":false,"stream":false}"#),
            Some(verdict("a1b2c3d4", false, false))
        );
        let ok = |b: &str| parse_pair_change(b.as_bytes());
        assert_eq!(ok(r#"{"stream":true}"#), Some(PairChange::Stream(true)));
        assert_eq!(ok(r#"{"stream":false}"#), Some(PairChange::Stream(false)));
        assert_eq!(ok(r#"{"seen":true}"#), Some(PairChange::Seen));
        assert_eq!(ok(r#"{"fetch":true}"#), Some(PairChange::Fetch(true)));
        assert_eq!(ok(r#"{"plugins":true}"#), Some(PairChange::Plugins(true)));
        assert_eq!(
            ok(r#"{"fetchAsk":false}"#),
            Some(PairChange::FetchAsk(false))
        );
        for bad in [
            &br#"{"stream":1}"#[..],
            br#"{"stream":"true"}"#,
            br#"{"stream":true,"name":"x"}"#,
            br#"{"visible":true}"#,
            br#"{"seen":false}"#,
            br#"{"fetch":1}"#,
            br#"{"fetch":null}"#,
            br#"{"fetch":true,"fetchAsk":false}"#,
            br#"{"fetchAsk":"no"}"#,
            br#"{"plugins":1}"#,
            br#"{"own":"mine"}"#,
            br#"{}"#,
            b"true",
        ] {
            assert_eq!(parse_pair_change(bad), None);
        }
        assert_eq!(
            parse_ask(br#"{"bid":"aaaaaaaaaaaaaaaa"}"#),
            Some((BID.into(), false))
        );
        for bad in [
            &br#"{"bid":"192.168.1.20"}"#[..],
            br#"{"bid":"aaaaaaaaaaaaaaaa","ip":"10.0.0.1"}"#,
            br#"{}"#,
            b"x",
        ] {
            assert_eq!(parse_ask(bad), None);
        }
        assert_eq!(
            parse_change(br#"{"visible":true}"#),
            Some(Change::Visible(true))
        );
        assert_eq!(
            parse_change(br#"{"asks":false}"#),
            Some(Change::Asks(false))
        );
        assert_eq!(parse_change(br#"{"here":true}"#), Some(Change::Here));
        for bad in [
            &br#"{"here":false}"#[..],
            br#"{"here":"192.168.1.0/24"}"#,
            br#"{"nets":true}"#,
            br#"{"visible":true,"asks":true}"#,
            br#"{}"#,
            b"true",
        ] {
            assert_eq!(parse_change(bad), None);
        }
    }

    // ---- asking ----

    #[test]
    fn the_owner_sees_a_request_only_after_the_reveal_and_both_see_one_code() {
        let mut n = host();
        let mut a = asker(&n);
        let src = "192.168.1.33";
        assert_eq!(turn(&mut n, &mut a, 0, src), Step::Reveal);
        assert_eq!(n.asking(1), 0, "nothing to see yet");
        assert_eq!(turn(&mut n, &mut a, 5, src), Step::Wait);
        assert_eq!(n.asking(6), 1);
        let v = n.view(6, &facts());
        assert_eq!(v["asking"][0]["name"], "anna-laptop");
        assert_eq!(v["asking"][0]["ip"], src);
        assert_eq!(v["asking"][0]["code"].as_str().unwrap(), a.code().unwrap());
        assert_eq!(v["asking"][0]["clash"], false);
        let (code, _) = n.knock(500, ip(src), &home(), &body(&a));
        assert_eq!(code, 429, "polled again within a second");
        assert_eq!(turn(&mut n, &mut a, 2005, src), Step::Wait);
        let r = rid(&mut n, 2006);
        assert_eq!(
            n.answer(2006, 77, &verdict(&r, true, false), saved),
            Ok("anna-laptop".into())
        );
        assert_eq!(n.asking(2006), 0);
        let Step::Yes(pid) = turn(&mut n, &mut a, 4005, src) else {
            panic!("allowed")
        };
        assert_eq!(
            turn(&mut n, &mut a, 6005, src),
            Step::Yes(pid.clone()),
            "repeated"
        );
        let p = &n.data.pairs[0];
        assert!(p.pid == pid && p.secret == a.secret() && p.made == 77);
        assert_eq!(
            turn(&mut n, &mut a, 2006 + YES_MS, src),
            Step::Silent,
            "for a minute only"
        );
        let v = n.view(9000, &facts()).to_string();
        assert!(!v.contains(&hex(&a.secret())), "never the secret");
    }

    #[test]
    fn a_first_knock_is_repeatable_and_a_poll_belongs_to_its_address() {
        let mut n = host();
        let mut a = asker(&n);
        let first = n.knock(0, ip("192.168.1.33"), &home(), &body(&a));
        assert_eq!(n.knock(1, ip("192.168.1.33"), &home(), &body(&a)), first);
        a.step(first.0, &first.1.unwrap());
        // someone who overheard the reveal posts it from another address: nothing, and no harm
        assert_eq!(
            n.knock(2, ip("192.168.1.66"), &home(), &body(&a)),
            nothing()
        );
        assert_eq!(turn(&mut n, &mut a, 3, "192.168.1.33"), Step::Wait);
        assert_eq!(n.asking(4), 1);
        a.hn = None; // the opener once more after the reveal
        assert_eq!(
            n.knock(9, ip("192.168.1.33"), &home(), &body(&a)),
            nothing()
        );
    }

    #[test]
    fn a_value_that_was_not_committed_to_ends_the_ask_and_costs_a_knock() {
        let src = ip("192.168.1.33");
        let mut n = host();
        let mut a = asker(&n);
        assert_eq!(turn(&mut n, &mut a, 0, "192.168.1.33"), Step::Reveal);
        let mut k = body(&a);
        k.gn = Some([9; 16]);
        assert_eq!(n.knock(1, src, &home(), &k), nothing());
        assert_eq!(
            turn(&mut n, &mut a, 2, "192.168.1.33"),
            Step::Silent,
            "it is over"
        );
        // that was two of the three knocks of this address
        assert_eq!(
            turn(&mut n, &mut asker(&host()), 3, "192.168.1.33"),
            Step::Gone
        );
        let mut b = asker(&n);
        assert_eq!(turn(&mut n, &mut b, 4, "192.168.1.33"), Step::Reveal);
        assert_eq!(turn(&mut n, &mut b, 5, "192.168.1.33"), Step::Wait);
        // a second reveal with another value
        let mut k = body(&b);
        k.gn = Some([9; 16]);
        assert_eq!(n.knock(2000, src, &home(), &k), nothing());
        assert_eq!(n.asking(2001), 0);
        let mut c = asker(&n);
        assert_eq!(turn(&mut n, &mut c, 2002, "192.168.1.33"), Step::Busy);
        // a changed commitment or id for a known key is no better
        let mut n = host();
        let mut a = asker(&n);
        assert_eq!(turn(&mut n, &mut a, 0, "192.168.1.33"), Step::Reveal);
        let mut k = body(&a);
        k.bid = "cccccccccccccccc".into();
        assert_eq!(n.knock(1, src, &home(), &k), nothing());
        assert_eq!(turn(&mut n, &mut a, 2, "192.168.1.33"), Step::Silent);
    }

    #[test]
    fn someone_in_the_middle_gets_two_different_codes() {
        // m answers the guest as the host and asks the host as the guest; each leg has its own key,
        // and its own values are committed to before the other side's are known
        let (mut h, mut m) = (host(), host());
        let mut guest = asker(&m);
        let mut relay = asker(&h);
        for t in [0, 1] {
            turn(&mut m, &mut guest, t, "192.168.1.33");
            turn(&mut h, &mut relay, t, "192.168.1.66");
        }
        assert_eq!((m.asking(2), h.asking(2)), (1, 1));
        assert_ne!(guest.secret(), relay.secret());
    }

    #[test]
    fn requests_are_limited_by_address_and_in_all() {
        let mut n = host();
        // one per address: a second takes the first one's place
        for (t, want) in [(0, Step::Reveal), (100, Step::Reveal), (200, Step::Reveal)] {
            let mut old = asker(&n_like(&n));
            assert_eq!(turn(&mut n, &mut old, t, "192.168.1.33"), Step::Gone);
            let mut a = asker(&n);
            assert_eq!(turn(&mut n, &mut a, t, "192.168.1.33"), want);
            assert_eq!(turn(&mut n, &mut a, t + 1, "192.168.1.33"), Step::Wait);
            assert_eq!(n.asking(t + 2), 1);
        }
        let mut fourth = asker(&n);
        assert_eq!(turn(&mut n, &mut fourth, 300, "192.168.1.33"), Step::Busy);
        assert_eq!(n.view(301, &facts())["held"], 1);
        // four at once
        for i in 34..37 {
            let mut a = asker(&n);
            let src = format!("192.168.1.{i}");
            assert_eq!(turn(&mut n, &mut a, 400, &src), Step::Reveal);
            assert_eq!(turn(&mut n, &mut a, 401, &src), Step::Wait);
        }
        assert_eq!(n.asking(402), 4);
        let mut fifth = asker(&n);
        assert_eq!(turn(&mut n, &mut fifth, 402, "192.168.1.40"), Step::Busy);
        assert_eq!(n.view(403, &facts())["held"], 2);
        assert_eq!(n.view(403 + HELD_MS, &facts())["held"], 0);
        // twelve in ten minutes, whoever knocks
        let mut n = host();
        let open = (0..20u8)
            .filter(|i| {
                let mut a = asker(&n);
                let src = format!("192.168.1.{}", 100 + i);
                let t = u64::from(*i) * REVEAL_MS;
                turn(&mut n, &mut a, t, &src) == Step::Reveal
            })
            .count();
        assert_eq!(open, 12, "knocks never revealed count too");
    }

    /// Another run of the same bridge: the same id, another key.
    fn n_like(n: &Nearby) -> Nearby {
        Nearby::new(n.data.clone()).unwrap().0
    }

    #[test]
    fn requests_expire() {
        let src = "192.168.1.33";
        let mut n = host();
        let mut a = asker(&n);
        assert_eq!(turn(&mut n, &mut a, 0, src), Step::Reveal);
        assert_eq!(
            turn(&mut n, &mut a, REVEAL_MS, src),
            Step::Silent,
            "never opened in time"
        );
        let mut a = asker(&n);
        assert_eq!(turn(&mut n, &mut a, 20_000, src), Step::Reveal);
        assert_eq!(turn(&mut n, &mut a, 20_001, src), Step::Wait);
        assert_eq!(n.asking(20_000 + ABANDONED_MS), 1);
        assert_eq!(n.asking(20_001 + ABANDONED_MS), 0, "the asker went away");
        let mut a = asker(&n);
        let t0 = 100_000;
        assert_eq!(turn(&mut n, &mut a, t0, src), Step::Reveal);
        for t in (0..ASK_TTL_MS).step_by(2000) {
            assert_eq!(turn(&mut n, &mut a, t0 + t, src), Step::Wait, "{t}");
        }
        assert_eq!(n.asking(t0 + ASK_TTL_MS - 1), 1, "ten minutes");
        assert_eq!(n.asking(t0 + ASK_TTL_MS), 0);
    }

    #[test]
    fn an_owner_who_never_answers_is_a_timeout_for_the_one_asking() {
        let src = "192.168.1.33";
        let mut n = host();
        let mut a = asker(&n);
        assert_eq!(turn(&mut n, &mut a, 5, src), Step::Reveal);
        assert_eq!(turn(&mut n, &mut a, 10, src), Step::Wait);
        // the guest counts from its press (0), a little before the host first heard of it
        let (mut missed, mut now) = (0, 1);
        let end = loop {
            now += 2000;
            let step = turn(&mut n, &mut a, now, src);
            let state = next_state(&step, &mut missed, now);
            if state != "wait" {
                break state;
            }
        };
        assert_eq!(end, "timeout");
        assert!((ASK_TTL_MS..ASK_TTL_MS + 2000).contains(&now), "{now}");
        // a poll the host answers with 404, since it forgot the request
        let step = turn(&mut n, &mut a, now + 2000, src);
        assert_eq!(step, Step::Silent);
        assert_eq!(next_state(&step, &mut 0, now + 2000), "timeout");
    }

    #[test]
    fn access_taken_away_is_not_announced_any_more() {
        let src = "192.168.1.33";
        let mut n = host();
        let mut a = asker(&n);
        for t in [0, 1] {
            turn(&mut n, &mut a, t, src);
        }
        let r = rid(&mut n, 2);
        n.answer(2, 1, &verdict(&r, true, false), saved).unwrap();
        let pid = n.data.pairs[0].pid.clone();
        assert_eq!(n.unpair(&pid, true, |_| Err("disk full")), Err("disk full"));
        assert_eq!(n.data.pairs.len(), 1);
        assert_eq!(turn(&mut n, &mut a, 2000, src), Step::Yes(pid.clone()));
        assert_eq!(n.unpair("p0000000", true, saved), Ok(()));
        assert_eq!(turn(&mut n, &mut a, 4000, src), Step::Yes(pid.clone()));
        assert_eq!(n.unpair(&pid, false, saved), Ok(()));
        assert!(n.data.pairs.is_empty() && n.asks.is_empty());
        assert_eq!(turn(&mut n, &mut a, 6000, src), Step::Silent);
    }

    #[test]
    fn a_bridge_just_allowed_is_told_when_requests_are_turned_off() {
        let mut n = host();
        let (mut a, mut b) = (asker(&n), asker(&n));
        for t in [0, 1] {
            turn(&mut n, &mut a, t, "192.168.1.33");
            turn(&mut n, &mut b, t, "192.168.1.44");
        }
        let r = rid(&mut n, 2);
        n.answer(2, 1, &verdict(&r, true, false), saved).unwrap();
        n.data.asks = false;
        n.drop_requests();
        let pid = n.data.pairs[0].pid.clone();
        assert_eq!(turn(&mut n, &mut a, 2000, "192.168.1.33"), Step::Yes(pid));
        assert_eq!(turn(&mut n, &mut b, 2000, "192.168.1.44"), Step::Silent);
        let mut c = asker(&n);
        assert_eq!(turn(&mut n, &mut c, 2000, "192.168.1.55"), Step::Off);
    }

    /// An ask of ours as `POST /nearby/ask` lists it.
    fn out(id: &str) -> Out {
        Out {
            id: id.into(),
            bid: BID.into(),
            name: "DESK-PC".into(),
            addr: "192.168.1.20:6683".into(),
            code: Some("4827".into()),
            state: "wait",
            at: 0,
            remote: None,
        }
    }

    #[test]
    fn cancel_wins_over_a_yes() {
        let id = "0a1b2c3d";
        let h = || stored("192.168.1.20");
        // before it is stored
        let mut n = host();
        n.out.push(out(id));
        n.cancel(id, saved).unwrap();
        n.keep(id, h(), 0, saved);
        assert!(n.data.hosts.is_empty() && n.out.is_empty());
        // just after
        n.out.push(out(id));
        n.keep(id, h(), 0, saved);
        assert_eq!((n.out[0].state, n.out[0].code.clone()), ("yes", None));
        assert_eq!(n.out[0].remote.as_ref(), Some(&n.data.hosts[0].id));
        assert_eq!(n.cancel(id, |_| Err("disk full")), Err("disk full"));
        assert_eq!((n.data.hosts.len(), n.out.len()), (1, 1), "nothing changed");
        n.cancel("ffffffff", saved).unwrap();
        assert_eq!(n.data.hosts.len(), 1, "another ask");
        n.cancel(id, saved).unwrap();
        assert!(n.data.hosts.is_empty() && n.out.is_empty());
    }

    #[test]
    fn a_yes_that_cannot_be_stored_says_why() {
        let h = || stored("192.168.1.20");
        let mut n = host();
        n.out.push(out("0a1b2c3d"));
        n.keep("0a1b2c3d", h(), 8, saved);
        assert_eq!((n.out[0].state, n.data.hosts.len()), ("full", 0));
        n.out = vec![out("0a1b2c3d")];
        n.keep("0a1b2c3d", h(), 7, |_| Err(()));
        assert_eq!((n.out[0].state, n.data.hosts.len()), ("error", 0));
    }

    #[test]
    fn denied_means_no_more_prompts_for_ten_minutes() {
        let mut n = host();
        let mut a = asker(&n);
        for t in [0, 1] {
            turn(&mut n, &mut a, t, "192.168.1.33");
        }
        let r = rid(&mut n, 2);
        assert_eq!(
            n.answer(2, 1, &verdict(&r, false, false), saved),
            Ok("anna-laptop".into())
        );
        assert_eq!(turn(&mut n, &mut a, 2001, "192.168.1.33"), Step::No);
        let mut b = asker(&n);
        assert_eq!(
            turn(&mut n, &mut b, 3000, "192.168.1.33"),
            Step::No,
            "same address"
        );
        assert_eq!(
            turn(&mut n, &mut b, 3000, "192.168.1.44"),
            Step::No,
            "same bridge"
        );
        assert_eq!(n.asking(3000), 0);
        assert_eq!(
            turn(&mut n, &mut b, 2 + COOL_MS, "192.168.1.33"),
            Step::Reveal
        );
        assert_eq!(
            n.answer(3, 1, &verdict(&r, true, false), saved),
            Err(AnswerErr::Gone),
            "another page answered first"
        );
    }

    #[test]
    fn blocked_bridges_never_ask_again_until_unblocked() {
        let mut n = host();
        let mut a = asker(&n);
        for t in [0, 1] {
            turn(&mut n, &mut a, t, "192.168.1.33");
        }
        let r = rid(&mut n, 2);
        let v = verdict(&r, false, true);
        assert_eq!(
            n.answer(2, 9, &v, |_| Err("disk full")),
            Err(AnswerErr::Save("disk full"))
        );
        assert_eq!(n.asking(3), 1, "nothing changed");
        assert!(n.answer(3, 9, &v, saved).is_ok());
        assert_eq!(n.data.blocked[0].name, "anna-laptop");
        let mut b = asker(&n);
        assert_eq!(turn(&mut n, &mut b, 9 * COOL_MS, "192.168.1.55"), Step::No);
        n.data.blocked.clear();
        n.forget_denial(GUEST);
        assert_eq!(turn(&mut n, &mut b, 10, "192.168.1.55"), Step::Reveal);
    }

    #[test]
    fn blocking_a_bridge_takes_the_access_it_had() {
        let mut n = host();
        for (at, allow) in [(0, true), (10, false)] {
            let mut a = asker(&n);
            for t in [at, at + 1] {
                turn(&mut n, &mut a, t, "192.168.1.33");
            }
            let r = rid(&mut n, at + 2);
            n.answer(at + 2, 1, &verdict(&r, allow, !allow), |d| {
                assert_eq!(d.pairs.len(), usize::from(allow), "saved like that too");
                Ok::<(), ()>(())
            })
            .unwrap();
            assert_eq!(n.data.pairs.len(), usize::from(allow));
        }
        assert_eq!(n.data.blocked.len(), 1);
    }

    #[test]
    fn a_new_pair_stays_new_until_the_owner_says_so_and_goes_with_its_link() {
        let mut n = host();
        n.data.pairs = full_data().pairs;
        assert_eq!(n.new_pairs(), 1);
        let p = n.view(0, &facts())["pairs"][0].clone();
        assert_eq!((&p["new"], &p["via"]), (&json!(true), &json!("k0000001")));
        assert_eq!(p["back"], true, "offered, and nothing of how");
        assert_eq!(seen_change(br#"{"seen":true}"#), Some(false));
        assert_eq!(seen_change(br#"{"seen":true,"back":true}"#), Some(true));
        for bad in [
            &br#"{"seen":false}"#[..],
            br#"{"seen":true,"stream":true}"#,
            br#"{"seen":true,"back":false}"#,
            br#"{"seen":true,"back":true,"stream":true}"#,
            br#"{"back":true}"#,
            b"{}",
            b"",
        ] {
            assert_eq!(seen_change(bad), None);
        }
        assert_eq!(n.seen("p3f9c0a6", |_| Err(7)), Err(7));
        assert_eq!(n.new_pairs(), 1, "not saved: still new");
        assert_eq!(n.seen("p0000000", saved), Ok(false));
        assert_eq!(n.seen("p3f9c0a6", saved), Ok(true));
        assert_eq!(n.new_pairs(), 0);
        assert!(n.streams("p3f9c0a6"), "and nothing else changed");
        // the link goes: its pair first, and only its own
        n.data.pairs.push(Pair {
            pid: "p0000002".into(),
            via: None,
            ..n.data.pairs[0].clone()
        });
        assert_eq!(
            n.unpair_link("k0000009", |_| Err(())),
            Ok(vec![]),
            "no write"
        );
        assert_eq!(n.unpair_link("k0000001", |_| Err(7)), Err(7));
        assert_eq!(n.data.pairs.len(), 2, "not saved: nothing changed");
        assert_eq!(
            n.unpair_link("k0000001", saved),
            Ok(vec!["p3f9c0a6".into()])
        );
        assert_eq!(n.data.pairs.len(), 1);
        assert_eq!(n.data.pairs[0].pid, "p0000002");
    }

    #[test]
    fn a_grant_that_cannot_be_saved_or_is_one_too_many_grants_nothing() {
        let mut n = host();
        let mut a = asker(&n);
        for t in [0, 1] {
            turn(&mut n, &mut a, t, "192.168.1.33");
        }
        let r = rid(&mut n, 2);
        let v = verdict(&r, true, false);
        assert_eq!(n.answer(2, 9, &v, |_| Err(())), Err(AnswerErr::Save(())));
        assert!(n.data.pairs.is_empty());
        for i in 0..MAX_PAIRS {
            n.data.pairs.push(Pair {
                pid: format!("p{i:07x}"),
                secret: [0; 32],
                name: "Anna-Laptop".into(),
                bid: format!("{i:016x}"),
                ip: ip("192.168.1.9"),
                made: 1,
                stream: false,
                via: None,
                new: false,
                fetch: false,
                fetch_ask: false,
                fetch_room: None,
                sync: false,
                plugins: false,
                own: None,
                back: None,
            });
        }
        assert_eq!(n.view(3, &facts())["asking"][0]["clash"], true);
        assert_eq!(n.answer(2, 9, &v, saved), Err(AnswerErr::Full));
        assert_eq!(
            n.asking(3),
            1,
            "it can still be allowed after one is removed"
        );
        n.data.pairs[3].bid = GUEST.into();
        assert!(
            n.answer(2, 9, &v, saved).is_ok(),
            "the same bridge takes its own place"
        );
        assert_eq!(n.data.pairs.len(), MAX_PAIRS);
    }

    #[test]
    fn no_knock_gets_in_when_requests_are_off_hidden_or_from_elsewhere() {
        let mut n = host();
        let mut a = asker(&n);
        assert_eq!(turn(&mut n, &mut a, 0, "192.168.2.33"), Step::Off);
        assert_eq!(turn(&mut n, &mut a, 0, "100.101.102.103"), Step::Off);
        n.data.asks = false;
        assert_eq!(turn(&mut n, &mut a, 0, "192.168.1.33"), Step::Off);
        n.data.asks = true;
        n.data.hide(&["192.168.1.0/24".into()]);
        assert_eq!(turn(&mut n, &mut a, 0, "192.168.1.33"), Step::Off);
        n.data.show_on("192.168.1.0/24");
        assert_eq!(turn(&mut n, &mut a, 0, "192.168.1.33"), Step::Reveal);
        assert_eq!(turn(&mut n, &mut a, 1, "192.168.1.33"), Step::Wait);
        n.drop_requests();
        assert_eq!(n.asking(2), 0);
        assert_eq!(turn(&mut n, &mut a, 2000, "192.168.1.33"), Step::Silent);
    }

    #[test]
    fn a_request_on_screen_goes_on_after_hide_and_nobody_else_gets_in() {
        let src = "192.168.1.33";
        for hide_first in [true, false] {
            let mut n = host();
            let mut a = asker(&n);
            assert_eq!(turn(&mut n, &mut a, 0, src), Step::Reveal);
            assert_eq!(turn(&mut n, &mut a, 1, src), Step::Wait);
            let r = rid(&mut n, 2);
            let hide = |n: &mut Nearby| n.data.hide(&["192.168.1.0/24".into()]);
            if hide_first {
                hide(&mut n);
                assert_eq!(turn(&mut n, &mut a, 3, src), Step::Wait);
            }
            n.answer(4, 1, &verdict(&r, true, false), saved).unwrap();
            hide(&mut n);
            // a stranger, and the request's own body from elsewhere
            let mut b = asker(&n);
            assert_eq!(turn(&mut n, &mut b, 5, src), Step::Off);
            assert_eq!(turn(&mut n, &mut b, 5, "192.168.1.34"), Step::Off);
            for from in ["192.168.1.34", "192.168.2.33", "192.168.1.20"] {
                assert_eq!(n.knock(5, ip(from), &home(), &body(&a)).0, 404, "{from}");
            }
            // this computer has left the network it asked on
            assert_eq!(n.knock(5, ip(src), &[], &body(&a)).0, 404);
            assert!(matches!(turn(&mut n, &mut a, 2000, src), Step::Yes(_)));
        }
    }

    #[test]
    fn the_guest_accepts_only_a_consistent_and_proven_story() {
        let n = host();
        let fresh = || asker(&n);
        let hn = |x: &str| json!({ "v": 1, "state": "open", "hn": x.repeat(16) });
        let yes = json!({ "v": 1, "state": "yes", "pid": "p3f9c0a6", "tag": "00".repeat(32) });
        let mut a = fresh();
        assert_eq!(a.code(), None);
        assert_eq!(
            a.step(200, &json!({"v":1,"state":"wait","ttl":5})),
            Step::Bad
        );
        assert_eq!(a.step(200, &yes), Step::Bad, "before anything was opened");
        assert_eq!(a.step(429, &Value::Null), Step::Busy);
        assert_eq!(a.step(404, &Value::Null), Step::Off);
        assert_eq!(a.step(500, &Value::Null), Step::Silent);
        assert_eq!(a.step(409, &json!({"state":"gone"})), Step::Gone);
        assert_eq!(a.step(200, &json!({"v":2,"state":"no"})), Step::Bad);
        assert_eq!(
            a.step(200, &json!({"v":1,"state":"open","hn":"zz"})),
            Step::Bad
        );
        assert_eq!(a.step(200, &hn("01")), Step::Reveal);
        let code = a.code().unwrap();
        assert_eq!(a.step(200, &hn("02")), Step::Bad, "a value that changes");
        assert_eq!(a.code().unwrap(), code);
        assert_eq!(a.step(200, &yes), Step::Bad, "a tag it cannot make");
        assert_eq!(a.step(429, &Value::Null), Step::Wait);
        assert_eq!(a.step(404, &Value::Null), Step::Silent);
        assert_eq!(a.step(200, &json!({"v":1,"state":"no"})), Step::No);
        let tag = hex(&mac(&a.secret, b"ok\np3f9c0a6"));
        let ok = json!({ "v": 1, "state": "yes", "pid": "p3f9c0a6", "tag": tag });
        assert_eq!(a.step(200, &ok), Step::Yes("p3f9c0a6".into()));
        let other = json!({ "v": 1, "state": "yes", "pid": "p0000000", "tag": tag });
        assert_eq!(a.step(200, &other), Step::Bad, "another id's tag");
        let mut low = found(&n, "192.168.1.20");
        low.pk = [0; 32];
        assert!(Asker::new(&low, GUEST, "x").is_err());
    }

    #[test]
    fn an_ask_ends_in_words_the_page_knows() {
        let mut missed = 0;
        let mut s = |x: Step, t: u64| next_state(&x, &mut missed, t);
        assert_eq!(s(Step::Wait, 1000), "wait");
        assert_eq!(s(Step::No, 1000), "no");
        assert_eq!(s(Step::Off, 1000), "off");
        assert_eq!(s(Step::Silent, 1000), "wait");
        assert_eq!(s(Step::Silent, 1000), "wait");
        assert_eq!(
            s(Step::Wait, 1000),
            "wait",
            "an answer starts the count again"
        );
        assert_eq!(s(Step::Silent, 1000), "wait");
        assert_eq!(s(Step::Silent, 1000), "wait");
        assert_eq!(s(Step::Silent, 1000), "silent");
        assert_eq!(s(Step::Wait, ASK_TTL_MS), "timeout");
        assert_eq!(s(Step::Silent, ASK_TTL_MS - 1), "wait");
        assert_eq!(s(Step::Silent, ASK_TTL_MS), "timeout");
        assert_eq!(s(Step::No, ASK_TTL_MS), "no");
        assert_eq!(s(Step::Gone, ASK_TTL_MS), "gone");
        assert_eq!(s(Step::Yes("p".into()), ASK_TTL_MS), "yes");
        assert_eq!(s(Step::No, 0), "no");
        assert_eq!(s(Step::Gone, 0), "gone");
        assert_eq!(s(Step::Busy, 0), "busy");
        assert_eq!(s(Step::Bad, 0), "bad");
    }

    #[test]
    fn only_bridges_a_search_found_are_known() {
        let mut n = host();
        assert_eq!(n.found(GUEST), None);
        let f = |i: u32| Found {
            bid: format!("{i:016x}"),
            ..at("192.168.1.33")
        };
        n.record(&[f(1)]);
        let moved = Found {
            ip: ip("192.168.1.99"),
            ..f(1)
        };
        n.record(&[moved]);
        assert_eq!(
            n.found(&f(1).bid).unwrap().ip,
            ip("192.168.1.99"),
            "the last answer"
        );
        for i in 2..80 {
            n.record(&[f(i)]);
        }
        assert_eq!(n.seen.len(), MAX_SEEN);
        assert_eq!(n.found(&f(1).bid), None, "the oldest go first");
    }

    // ---- the list ----

    #[test]
    fn a_list_request_needs_a_live_pair_and_its_mac() {
        let mut n = host();
        n.data.pairs = full_data().pairs;
        let s = [3u8; 32];
        let num = "000102030405060708090a0b";
        let parts = |p: String| -> (String, String, String) {
            let q: HashMap<String, String> = p
                .split_once('?')
                .unwrap()
                .1
                .split('&')
                .map(|x| x.split_once('=').unwrap())
                .map(|(k, v)| (k.into(), v.into()))
                .collect();
            let g = |k: &str| q.get(k).cloned().unwrap_or_default();
            (g("n"), g("etag"), g("m"))
        };
        let (nn, e, m) = parts(list_path(&s, "p3f9c0a6", num, Some("0123456789abcdef")));
        assert_eq!(e, "0123456789abcdef");
        assert_eq!(n.check_pair(0, "p3f9c0a6", (&nn, &e, &m)), Ok(s));
        assert_eq!(n.check_pair(500, "p3f9c0a6", (&nn, &e, &m)), Err(429));
        assert_eq!(n.check_pair(1000, "p3f9c0a6", (&nn, &e, &m)), Ok(s));
        for (pid, a, b, c) in [
            ("p0000000", nn.as_str(), e.as_str(), m.as_str()),
            ("p3f9c0a6", "ff0102030405060708090a0b", &e, &m),
            ("p3f9c0a6", &nn, "", &m),
            ("p3f9c0a6", &nn, &e, &"0".repeat(64)),
            ("p3f9c0a6", &nn, &e, ""),
        ] {
            assert_eq!(n.check_pair(9000, pid, (a, b, c)), Err(404));
        }
        let (nn, e, m) = parts(list_path(&s, "p3f9c0a6", num, Some("../../x")));
        assert_eq!(e, "", "a malformed etag is left out");
        assert_eq!(n.check_pair(9000, "p3f9c0a6", (&nn, &e, &m)), Ok(s));
        n.data.pairs.clear();
        assert_eq!(
            n.check_pair(20_000, "p3f9c0a6", (&nn, &e, &m)),
            Err(404),
            "removed"
        );
    }

    /// A piece request: a live pair with `stream` on and a MAC under its relay key over this
    /// request; every refusal is the same 404.
    #[test]
    fn the_owners_switch_changes_one_pair_and_only_for_a_good_body() {
        let mut n = host();
        n.data.pairs = full_data().pairs;
        n.data.pairs[0].stream = false;
        let pid = n.data.pairs[0].pid.clone();
        assert!(!n.streams(&pid));
        for bad in [
            &br#"{"stream":1}"#[..],
            br#"{"stream":true,"x":1}"#,
            br#"{}"#,
            b"stream",
        ] {
            let mut saved = false;
            let r = n.put_pair(&pid, bad, |_| {
                saved = true;
                Ok::<(), ()>(())
            });
            assert!(r.is_none(), "{}", String::from_utf8_lossy(bad));
            assert!(!saved && !n.streams(&pid), "nothing changed");
        }
        assert_eq!(
            n.put_pair(&pid, br#"{"stream":true}"#, |_| Ok::<(), ()>(())),
            Some(Ok(true))
        );
        assert!(n.streams(&pid) && n.streaming() == vec![pid.clone()]);
        assert_eq!(
            n.put_pair(&pid, br#"{"stream":false}"#, |_| Err::<(), u8>(7)),
            Some(Err(7)),
            "a failed save"
        );
        assert!(n.streams(&pid), "changes nothing");
        assert_eq!(
            n.put_pair("p0000000", br#"{"stream":true}"#, |_| Ok::<(), ()>(())),
            Some(Ok(false))
        );
        assert_eq!(
            n.put_pair(&pid, br#"{"stream":false}"#, |_| Ok::<(), ()>(())),
            Some(Ok(true))
        );
        assert!(
            !n.streams(&pid) && n.streaming().is_empty(),
            "off: no secret for lending"
        );
        assert!(!n.streams("p0000000"));
    }

    #[test]
    fn a_relay_request_needs_a_pair_that_streams_and_its_mac() {
        use crate::relay::{Ask, Request};
        let mut n = host();
        n.data.pairs = full_data().pairs;
        let s = [3u8; 32];
        let r = Request::parse(
            "piece",
            "p3f9c0a6",
            "0001020304050607",
            "5",
            "000102030405060708090a0b",
            &"ab".repeat(20),
            Some("2"),
        )
        .unwrap();
        let m = hex(&r.tag(&s));
        assert_eq!(n.check_relay(&r, &m), Ok(s));
        assert!(n.streams("p3f9c0a6"));
        let other = Request {
            ask: Ask::Piece(3),
            ..r
        };
        let list_mac = hex(&mac(&mac(&s, b"req"), &r.msg()));
        let plain_mac = hex(&mac(&s, &r.msg()));
        for (why, req, m) in [
            ("another index", other, m.clone()),
            ("another counter", Request { c: 6, ..r }, m.clone()),
            (
                "another hash",
                Request {
                    tid: [0xab; 20].map(|b| b ^ 1),
                    ..r
                },
                m.clone(),
            ),
            (
                "a have",
                Request {
                    ask: Ask::Have,
                    ..r
                },
                m.clone(),
            ),
            ("the list route's key", r, list_mac),
            ("the secret itself as key", r, plain_mac),
            ("not hex", r, "zz".repeat(32)),
            ("short", r, m[..62].to_string()),
            ("empty", r, String::new()),
        ] {
            assert_eq!(n.check_relay(&req, &m), Err(404), "{why}");
        }
        let unknown = Request {
            pid: crate::relay::Pid::parse("p0000000").unwrap(),
            ..r
        };
        assert_eq!(
            n.check_relay(&unknown, &hex(&unknown.tag(&s))),
            Err(404),
            "unknown pair"
        );
        // the owner's switch: off refuses, unknown pairs are said so, nothing else changes
        assert_eq!(n.set_stream("p3f9c0a6", false, saved), Ok(true));
        assert_eq!(n.check_relay(&r, &m), Err(404), "stream off");
        assert!(!n.streams("p3f9c0a6"));
        assert_eq!(n.view(0, &facts())["pairs"][0]["stream"], false);
        assert_eq!(n.set_stream("p0000000", true, saved), Ok(false));
        assert_eq!(
            n.set_stream("p3f9c0a6", true, |_| Err("disk full")),
            Err("disk full")
        );
        assert!(!n.streams("p3f9c0a6"), "not saved, not changed");
        assert_eq!(n.set_stream("p3f9c0a6", true, saved), Ok(true));
        assert_eq!(n.check_relay(&r, &m), Ok(s));
        assert_eq!(n.view(0, &facts())["pairs"][0]["stream"], true);
        n.data.pairs.clear();
        assert_eq!(n.check_relay(&r, &m), Err(404), "removed");
    }

    // ---- what a pair may ask this bridge to download ----

    #[test]
    fn room_only_from_the_list_or_none() {
        let room = |v: &str| parse_pair_change(format!(r#"{{"fetchRoom":{v}}}"#).as_bytes());
        for r in ROOMS {
            assert_eq!(room(&r.to_string()), Some(PairChange::FetchRoom(Some(r))));
        }
        assert_eq!(room("null"), Some(PairChange::FetchRoom(None)));
        for bad in ["0", "1", "5368709121", "-1", "5.0", "\"20\"", "true", "[]"] {
            assert_eq!(room(bad), None, "{bad}");
        }
    }

    /// Until the route can tell that a request comes from this computer, it changes nothing of these.
    #[test]
    fn the_route_does_not_take_the_new_switches_yet() {
        let mut n = host();
        n.data.pairs = full_data().pairs;
        n.data.pairs[0].new = false;
        let was = n.data.clone();
        for b in [
            r#"{"fetch":true}"#,
            r#"{"fetchAsk":true}"#,
            r#"{"fetchRoom":null}"#,
        ] {
            let r = n.put_pair("p3f9c0a6", b.as_bytes(), |_| -> Result<(), ()> {
                panic!("saved")
            });
            assert!(r.is_none(), "{b}");
        }
        assert!(n.data == was);
    }

    #[test]
    fn the_three_switches_are_saved_before_they_hold() {
        let mut n = host();
        n.data.pairs = full_data().pairs;
        n.data.pairs[0].new = false;
        let pid = "p3f9c0a6";
        assert!(n.fetching().is_empty(), "off until turned on");
        let on = PairChange::Fetch(true);
        assert_eq!(n.set_fetch(pid, on, |_| Err(7)), Err(7));
        assert!(n.fetching().is_empty(), "not saved, not changed");
        assert_eq!(n.set_fetch(pid, on, saved), Ok(FetchSet::Done));
        assert_eq!(n.fetching(), [pid]);
        let p = &n.data.pairs[0];
        assert!(
            !p.fetch_ask && p.fetch_room.is_none(),
            "no question, no limit"
        );
        let room = PairChange::FetchRoom(Some(ROOMS[2]));
        for c in [PairChange::FetchAsk(true), room] {
            assert_eq!(n.set_fetch(pid, c, saved), Ok(FetchSet::Done));
        }
        let p = &n.data.pairs[0];
        assert!(p.fetch && p.fetch_ask && p.fetch_room == Some(ROOMS[2]) && p.stream);
        // the page shows them as they are: a box that looks off while it is on would hide what the other one may do
        let facts = Facts {
            name: "Desk",
            here: None,
            nets: vec![],
            port: true,
            own: true,
        };
        let v = &n.view(0, &facts)["pairs"][0];
        let shown = (&v["fetch"], &v["fetchAsk"], &v["fetchRoom"]);
        assert_eq!(shown, (&json!(true), &json!(true), &json!(ROOMS[2])));
        assert_eq!(n.set_fetch("p0000000", on, saved), Ok(FetchSet::Missing));
        for c in [PairChange::Seen, PairChange::Stream(false)] {
            assert_eq!(n.set_fetch(pid, c, saved), Ok(FetchSet::Other));
        }
        let off = PairChange::Fetch(false);
        assert_eq!(n.set_fetch(pid, off, saved), Ok(FetchSet::Done));
        assert!(n.fetching().is_empty() && n.data.pairs[0].stream);
    }

    #[test]
    fn two_directions_are_one_device_only_when_it_shows_both_secrets() {
        let saved = |_: &Data| Ok::<_, u8>(());
        let pair = |pid: &str, secret, bid: &str| {
            let p = full_data().pairs.remove(0);
            let (pid, bid) = (pid.into(), bid.into());
            Pair {
                pid,
                secret,
                bid,
                new: false,
                back: None,
                ..p
            }
        };
        let to = |id: &str, pid: &str, secret, bid: &str| {
            let (id, pid, bid) = (id.into(), pid.into(), bid.into());
            Host {
                id,
                pid,
                secret,
                bid,
                ..stored("192.168.1.40")
            }
        };
        let list = |n: &Nearby, pid: &str| {
            let mut v = json!({ "v": 1, "torrents": [] });
            n.mark_ties(pid, &mut v);
            assert_eq!(v["ties"]["t"].as_array().unwrap().len(), TIES);
            v.to_string().into_bytes()
        };
        // `a` let `b` in with the secret 1, `b` let `a` in with 2
        let (mut a, mut b) = (host(), host());
        a.data.pairs = vec![pair("p0000001", [1; 32], GUEST)];
        a.data.hosts = vec![to("0000000a", "p0000002", [2; 32], GUEST)];
        b.data.pairs = vec![pair("p0000002", [2; 32], BID)];
        b.data.hosts = vec![to("0000000b", "p0000001", [1; 32], BID)];
        let h = a.data.hosts[0].clone();
        // a third one says that it is `b`, to either of them, and holds only secrets of its own
        let mut c = host();
        c.data.pairs = vec![pair("p0000002", [2; 32], BID)];
        c.data.hosts = vec![to("0000000b", "p0000001", [9; 32], BID)];
        assert_eq!(a.join(&h, &list(&c, "p0000002"), true, saved), Ok(false));
        b.data.pairs.push(pair("p0000003", [3; 32], BID));
        let other = list(&b, "p0000003");
        assert_eq!(
            a.join(&h, &other, true, saved),
            Ok(false),
            "made for another link"
        );
        for old in [&br#"{"v":1}"#[..], br#"{"ties":{"n":"x","t":[]}}"#, b"[]"] {
            assert_eq!(a.join(&h, old, true, saved), Ok(false));
        }
        let good = list(&b, "p0000002");
        let back = list(&a, "p0000001");
        assert_eq!(a.join(&h, &good, true, |_| Err(7)), Err(7));
        assert_eq!(a.data.hosts[0].pair, None, "not saved, not changed");
        // not before the owner said that it is theirs
        a.data.pairs[0].new = true;
        assert_eq!(a.join(&h, &good, true, saved), Ok(false));
        a.data.pairs[0].new = false;
        a.data.hosts[0].sync = true;
        assert_eq!(a.join(&h, &good, true, saved), Ok(true));
        let d = Data::parse_file(&a.data.file_bytes()).unwrap();
        assert_eq!(d.hosts[0].pair.as_deref(), Some("p0000001"));
        assert!(d.hosts[0].sync && d.pairs[0].sync, "on for one of them");
        assert_eq!(a.join(&h, &good, true, saved), Ok(false), "once");
        let h = b.data.hosts[0].clone();
        assert_eq!(b.join(&h, &back, true, saved), Ok(true));
        assert!(!b.data.pairs[0].sync);
        // allowed anew, that pair is another one: joined again, and the old switch does not count
        a.data.pairs = vec![pair("p0000004", [4; 32], GUEST)];
        b.data.hosts[0].secret = [4; 32];
        let h = a.data.hosts[0].clone();
        assert_eq!(a.join(&h, &list(&b, "p0000002"), true, saved), Ok(true));
        assert_eq!(a.data.hosts[0].pair.as_deref(), Some("p0000004"));
        assert!(!a.data.hosts[0].sync && !a.data.pairs[0].sync);
    }

    /// Two knocks, one after the other, each way round: what the owner said of one entry holds for both once `ties` shows that
    /// they are one device.
    #[test]
    fn the_owner_is_asked_once_for_a_device_linked_by_two_knocks() {
        use Whose::{Mine, Other};
        const PID: &str = "p3f9c0a6";
        const HID: &str = "a1b2c3d4";
        // both there, not known to be one, nothing said and all of it off
        let apart = || {
            let mut n = linked();
            n.data.hosts.truncate(1);
            let h = &mut n.data.hosts[0];
            (h.pair, h.bid) = (None, GUEST.into());
            n
        };
        // the other one's list, which shows both secrets
        let list = |n: &Nearby, secret| {
            let mut c = host();
            let p = n.data.pairs[0].clone();
            c.data.hosts = vec![Host {
                secret,
                bid: BID.into(),
                ..stored("192.168.1.20")
            }];
            c.data.pairs = vec![Pair {
                pid: n.data.hosts[0].pid.clone(),
                secret: n.data.hosts[0].secret,
                bid: BID.into(),
                ..p
            }];
            // what it says of itself is never an answer
            let mut v = json!({ "v": 1, "own": "mine", "torrents": [] });
            c.mark_ties(&n.data.hosts[0].pid, &mut v);
            v.to_string().into_bytes()
        };
        let say = |n: &mut Nearby, who, own| {
            assert!(matches!(n.set_own(who, own, true, anew(), saved), Ok(true)));
        };
        let join = |n: &mut Nearby, secret, fetch| {
            let (h, l) = (n.data.hosts[0].clone(), list(n, secret));
            n.join(&h, &l, fetch, saved).unwrap()
        };
        let secret = apart().data.pairs[0].secret;
        // -> the answer, which is the same for both, and the switches
        let now = |n: &Nearby| {
            let (p, h) = (&n.data.pairs[0], &n.data.hosts[0]);
            assert_eq!((p.own, p.sync), (h.own, h.sync));
            assert_eq!(h.pair.as_ref(), Some(&p.pid));
            assert!(Data::parse_file(&n.data.file_bytes()).unwrap().pairs == n.data.pairs);
            (p.own, switches(p))
        };

        for (own, want) in [(Mine, [true; 4]), (Other, [true, false, false, false])] {
            // said of either alone, or of both
            for said in [&[PID][..], &[HID], &[PID, HID]] {
                let mut n = apart();
                said.iter().for_each(|who| say(&mut n, who, own));
                assert!(join(&mut n, secret, true));
                assert_eq!(now(&n), (Some(own), want), "{said:?}");
                // and the same answer again changes nothing
                let was = n.data.clone();
                say(&mut n, HID, own);
                assert!(n.data == was);
            }
            // the other knock comes later: no word of it is taken before the owner let it in
            let mut n = apart();
            say(&mut n, HID, own);
            n.data.pairs[0].new = true;
            let was = n.data.clone();
            assert!(!join(&mut n, secret, true) && n.data == was);
            // a list that does not hold both secrets
            n.data.pairs[0].new = false;
            let was = n.data.clone();
            assert!(!join(&mut n, [8; 32], true) && n.data == was, "a false tie");
        }
        // somebody else's closes what was on without an answer
        let mut n = apart();
        say(&mut n, HID, Other);
        let p = &mut n.data.pairs[0];
        (p.sync, p.fetch, p.plugins) = (true, true, true);
        assert!(join(&mut n, secret, true));
        assert_eq!(now(&n).1, [true, false, false, false]);
        // nothing can be asked for on this system
        let mut n = apart();
        say(&mut n, HID, Mine);
        assert!(join(&mut n, secret, false));
        assert_eq!(now(&n).1, [true, true, false, true]);

        // what was turned off by hand before stays off
        for who in [PID, HID] {
            let mut n = apart();
            say(&mut n, who, Mine);
            assert_eq!(n.set_sync(who, false, saved), Ok(FetchSet::Done));
            assert!(join(&mut n, secret, true));
            assert_eq!(now(&n), (Some(Mine), [true, false, true, true]), "{who}");
        }
        let mut n = apart();
        say(&mut n, PID, Mine);
        assert_eq!(n.set_stream(PID, false, saved), Ok(true));
        assert_eq!(n.set_plugins(Some(PID), false, saved), Ok(true));
        let off = PairChange::Fetch(false);
        assert_eq!(n.set_fetch(PID, off, saved), Ok(FetchSet::Done));
        assert!(join(&mut n, secret, true));
        assert_eq!(now(&n), (Some(Mine), [false, true, false, false]));
        let mut n = apart();
        say(&mut n, PID, Mine);
        say(&mut n, HID, Mine);
        assert_eq!(n.set_sync(HID, false, saved), Ok(FetchSet::Done));
        assert!(join(&mut n, secret, true));
        assert_eq!(now(&n), (Some(Mine), [true, false, true, true]));

        // two different answers: asked again, and nothing opens
        for (pair, its, want) in [
            (Mine, Other, [true, false, true, true]),
            (Other, Mine, [true, false, false, false]),
        ] {
            let mut n = apart();
            say(&mut n, PID, pair);
            say(&mut n, HID, its);
            assert!(join(&mut n, secret, true));
            assert_eq!(now(&n), (None, want));
        }
    }

    #[test]
    fn keeping_in_step_is_off_until_it_is_turned_on_for_that_device() {
        let mut n = host();
        n.data.pairs = full_data().pairs;
        n.data.pairs[0].new = false;
        let saved = |_: &Data| Ok::<_, u8>(());
        let mut h = crate::want_ask::tests::host_at(6683, [5; 32], "p0000009");
        h.id = "a1b2c3d4".into();
        h.bid = BID.into();
        h.ip = "192.168.1.20".parse().unwrap();
        h.pair = Some("p3f9c0a6".into());
        n.data.hosts.push(h);
        let on = |n: &Nearby| (n.data.hosts[0].sync, n.data.pairs[0].sync);
        assert_eq!(on(&n), (false, false));
        assert_eq!(n.set_sync("a1b2c3d4", true, |_| Err(7)), Err(7));
        assert_eq!(on(&n), (false, false), "not saved, not changed");
        assert_eq!(n.set_sync("p0000000", true, saved), Ok(FetchSet::Missing));
        // both directions of one device, whichever is named
        for who in ["a1b2c3d4", "p3f9c0a6"] {
            assert_eq!(n.set_sync(who, true, saved), Ok(FetchSet::Done));
            assert_eq!(on(&n), (true, true));
            let d = Data::parse_file(&n.data.file_bytes()).unwrap();
            assert!(d.hosts[0].sync && d.pairs[0].sync);
            assert_eq!(n.set_sync(who, false, saved), Ok(FetchSet::Done));
            assert_eq!(on(&n), (false, false));
        }
        // a device nobody acknowledged gets nothing, and only `true` in the file is on
        n.data.pairs[0].new = true;
        assert_eq!(n.set_sync("a1b2c3d4", true, saved), Ok(FetchSet::New));
        n.data.pairs[0].sync = true;
        assert!(!Data::parse_file(&n.data.file_bytes()).unwrap().pairs[0].sync);
        assert!(parse_sync(&json!({ "sync": true })));
        for v in [json!({}), json!({ "sync": 1 }), json!({ "sync": "true" })] {
            assert!(!parse_sync(&v));
        }
    }

    /// `full_data` with an acknowledged pair, and the bridge the other way round as the same device. All of it off.
    fn linked() -> Nearby {
        let mut n = host();
        n.data = full_data();
        let p = &mut n.data.pairs[0];
        (p.new, p.back, p.stream) = (false, None, false);
        n.data.hosts[0].pair = Some(p.pid.clone());
        n
    }

    fn anew() -> (String, usize, u64) {
        ("00000099".into(), 0, 5)
    }

    /// stream, sync, fetch, plugins
    fn switches(p: &Pair) -> [bool; 4] {
        [p.stream, p.sync, p.fetch, p.plugins]
    }

    #[test]
    fn whose_it_is_opens_what_the_answer_says_for_both_directions() {
        for who in ["p3f9c0a6", "a1b2c3d4"] {
            let mut n = linked();
            let was = n.data.clone();
            let full = n.set_own(who, Whose::Mine, true, anew(), |_| Err(7));
            assert!(matches!(full, Err(AnswerErr::Save(7))) && n.data == was);
            assert!(matches!(
                n.set_own(who, Whose::Mine, true, anew(), saved),
                Ok(true)
            ));
            let d = Data::parse_file(&n.data.file_bytes()).unwrap();
            assert!(d.hosts == n.data.hosts && d.pairs == n.data.pairs);
            assert_eq!(switches(&d.pairs[0]), [true; 4]);
            assert!(d.hosts[0].sync && !d.pairs[0].fetch_ask);
            assert_eq!(
                (d.hosts[0].own, d.pairs[0].own),
                (Some(Whose::Mine), Some(Whose::Mine))
            );
            // nobody else
            assert!(d.hosts[1] == was.hosts[1]);

            let mut n = linked();
            assert!(matches!(
                n.set_own(who, Whose::Other, true, anew(), saved),
                Ok(true)
            ));
            assert_eq!(switches(&n.data.pairs[0]), [true, false, false, false]);
            assert!(!n.data.hosts[0].sync);
            assert_eq!(n.data.hosts[0].own, Some(Whose::Other));
        }
        let mut n = linked();
        assert!(matches!(
            n.set_own("p0000000", Whose::Mine, true, anew(), saved),
            Ok(false)
        ));
        // nothing can be asked for on this system
        assert!(matches!(
            n.set_own("p3f9c0a6", Whose::Mine, false, anew(), saved),
            Ok(true)
        ));
        assert_eq!(switches(&n.data.pairs[0]), [true, true, false, true]);
        // one that only let this bridge in
        assert!(matches!(
            n.set_own("00000001", Whose::Mine, true, anew(), saved),
            Ok(true)
        ));
        assert!(n.data.hosts[1].sync && n.data.hosts[1].own == Some(Whose::Mine));
    }

    #[test]
    fn the_same_answer_resets_nothing_and_the_other_closes_what_mine_opened() {
        let mut n = linked();
        let pid = "p3f9c0a6";
        let say = |n: &mut Nearby, own| {
            assert!(matches!(n.set_own(pid, own, true, anew(), saved), Ok(true)));
            switches(&n.data.pairs[0])
        };
        say(&mut n, Whose::Mine);
        assert_eq!(n.set_plugins(Some(pid), false, saved), Ok(true));
        assert_eq!(n.set_sync(pid, false, saved), Ok(FetchSet::Done));
        assert_eq!(n.set_stream(pid, false, saved), Ok(true));
        let was = n.data.clone();
        assert_eq!(say(&mut n, Whose::Mine), [false, false, true, false]);
        assert!(n.data == was);
        assert_eq!(say(&mut n, Whose::Other), [false; 4], "opens nothing");
        assert_eq!(say(&mut n, Whose::Mine), [true; 4]);
        assert!(n.data.hosts[0].sync);
        assert_eq!(say(&mut n, Whose::Other), [true, false, false, false]);
        assert!(!n.data.hosts[0].sync && n.fetching().is_empty());
        // turned on by itself after that, and the same answer again
        let on = PairChange::Fetch(true);
        assert_eq!(n.set_fetch(pid, on, saved), Ok(FetchSet::Done));
        assert_eq!(say(&mut n, Whose::Other), [true, false, true, false]);
        // what was on before the first answer, for somebody else
        n = linked();
        assert_eq!(n.set_fetch(pid, on, saved), Ok(FetchSet::Done));
        assert_eq!(n.set_plugins(None, true, saved), Ok(true));
        assert_eq!(say(&mut n, Whose::Other), [true, false, false, false]);
    }

    #[test]
    fn the_answer_acknowledges_a_new_pair_and_takes_up_its_offer() {
        for own in [Whose::Mine, Whose::Other] {
            let mut n = host();
            n.data = full_data();
            n.data.hosts.clear();
            let full = ("00000099".into(), MAX_REMOTES, 5);
            let r = n.set_own("p3f9c0a6", own, true, full, saved);
            assert!(matches!(r, Err(AnswerErr::Full)) && n.data.pairs[0].own.is_none());
            assert!(matches!(
                n.set_own("p3f9c0a6", own, true, anew(), saved),
                Ok(true)
            ));
            let (p, h) = (&n.data.pairs[0], &n.data.hosts[0]);
            assert!(!p.new && p.back.is_none() && h.pair.as_ref() == Some(&p.pid));
            assert_eq!(
                (p.own, h.own, h.sync),
                (Some(own), Some(own), own == Whose::Mine)
            );
        }
        // the word of an older page says nothing of whose it is, and opens what it did
        let mut n = host();
        n.data = full_data();
        assert!(matches!(
            n.mine("p3f9c0a6", "00000099".into(), 0, 5, saved),
            Ok(true)
        ));
        assert_eq!(switches(&n.data.pairs[0]), [true, false, false, false]);
        assert!(n.data.pairs[0].own.is_none() && n.data.hosts.last().unwrap().own.is_none());
    }

    #[test]
    fn a_link_from_before_has_no_answer_and_keeps_its_switches() {
        let mut n = linked();
        n.data.pairs[0].fetch = true;
        n.data.hosts[0].sync = true;
        n.data.pairs[0].sync = true;
        let mut v: Value = serde_json::from_slice(&n.data.file_bytes()).unwrap();
        for (list, keys) in [
            ("pairs", &["own", "plugins"][..]),
            ("hosts", &["own", "look"]),
        ] {
            for e in v[list].as_array_mut().unwrap() {
                for k in keys {
                    assert!(e.as_object_mut().unwrap().remove(*k).is_some());
                }
            }
        }
        let d = Data::parse_file(v.to_string().as_bytes()).unwrap();
        assert!(d.pairs == n.data.pairs && d.hosts == n.data.hosts);
        assert_eq!(switches(&d.pairs[0]), [false, true, true, false]);
        // what cannot be read is no answer, and only `true` is on
        v["pairs"][0]["own"] = "everybody".into();
        v["pairs"][0]["plugins"] = 1.into();
        v["hosts"][0]["own"] = true.into();
        assert!(Data::parse_file(v.to_string().as_bytes()).unwrap().pairs == d.pairs);
        // a bridge is in doubt by every word but `false`
        for (look, doubt) in [
            (json!(false), false),
            (json!(true), true),
            (Value::Null, true),
            (json!("no"), true),
        ] {
            v["hosts"][0]["look"] = look;
            let d = Data::parse_file(v.to_string().as_bytes()).unwrap();
            assert_eq!(d.hosts[0].look, doubt);
        }
    }

    #[test]
    fn only_the_two_answers_are_taken() {
        assert_eq!(parse_own(br#"{"own":"mine"}"#), Some(Whose::Mine));
        assert_eq!(parse_own(br#"{"own":"other"}"#), Some(Whose::Other));
        for bad in [
            &br#"{"own":null}"#[..],
            br#"{"own":true}"#,
            br#"{"own":"Mine"}"#,
            br#"{"own":"mine","fetch":true}"#,
            b"{}",
            b"",
        ] {
            assert_eq!(parse_own(bad), None);
        }
    }

    #[test]
    fn a_new_play_pair_cannot_be_given_fetch() {
        let mut n = host();
        n.data.pairs = full_data().pairs; // from a play link, not acknowledged
        let on = PairChange::Fetch(true);
        let never = |_: &Data| -> Result<(), ()> { panic!("saved") };
        assert_eq!(n.set_fetch("p3f9c0a6", on, never), Ok(FetchSet::New));
        // whatever the file says
        n.data.pairs[0].fetch = true;
        assert!(n.fetching().is_empty());
        assert!(!Data::parse_file(&n.data.file_bytes()).unwrap().pairs[0].fetch);
        n.data.pairs[0].fetch = false;
        assert_eq!(n.seen("p3f9c0a6", saved), Ok(true));
        assert!(n.fetching().is_empty(), "acknowledged is not allowed");
        assert_eq!(n.set_fetch("p3f9c0a6", on, saved), Ok(FetchSet::Done));
        assert_eq!(n.fetching(), ["p3f9c0a6"]);
    }

    /// A code that connects both ways gives this bridge that one to play from, and that one no right to ask it to
    /// download: neither when it is made nor with the owner's "mine".
    #[test]
    fn a_pair_of_both_directions_asks_only_after_its_own_switch() {
        let mut n = host();
        n.data = full_data();
        let on = PairChange::Fetch(true);
        assert!(n.data.pairs[0].new && n.data.pairs[0].back.is_some());
        assert_eq!(n.set_fetch("p3f9c0a6", on, saved), Ok(FetchSet::New));
        let hosts = n.data.hosts.len();
        let mine = n.mine("p3f9c0a6", "00000099".into(), 0, 5, saved);
        assert!(matches!(mine, Ok(true)));
        assert_eq!(n.data.hosts.len(), hosts + 1);
        assert!(n.fetching().is_empty() && !n.data.pairs[0].fetch);
        assert_eq!(n.set_fetch("p3f9c0a6", on, saved), Ok(FetchSet::Done));
        assert_eq!(n.fetching(), ["p3f9c0a6"]);
        assert!(Data::parse_file(&n.data.file_bytes()).unwrap() == n.data);
    }

    /// A pair that may ask, with a limit and the question, as its file has it.
    fn asking_file() -> (Data, String) {
        let mut d = full_data();
        d.pairs[0].new = false;
        d.pairs[0].fetch = true;
        d.pairs[0].fetch_ask = true;
        d.pairs[0].fetch_room = Some(ROOMS[0]);
        let text = String::from_utf8(d.file_bytes()).unwrap();
        assert!(Data::parse_file(text.as_bytes()).unwrap() == d);
        (d, text)
    }

    #[test]
    fn a_file_without_the_keys_reads_off_no_question_no_limit() {
        let (d, text) = asking_file();
        let mut v: Value = serde_json::from_str(&text).unwrap();
        for k in ["fetch", "fetchAsk", "fetchRoom"] {
            v["pairs"][0].as_object_mut().unwrap().remove(k).unwrap();
        }
        let p = Data::parse_file(v.to_string().as_bytes()).unwrap().pairs;
        assert!(!p[0].fetch && !p[0].fetch_ask && p[0].fetch_room.is_none());
        assert!(p[0].stream && p[0].secret == d.pairs[0].secret);
    }

    /// What a bridge before 0.11 keeps of a pair: it reads this file, and its own save has only its own keys.
    #[test]
    fn an_older_save_drops_the_keys() {
        let (_, text) = asking_file();
        let mut v: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["v"], 1, "or an older bridge would set the file aside");
        const OLD: [&str; 9] = [
            "pid", "secret", "name", "bid", "ip", "made", "stream", "via", "new",
        ];
        let pair = v["pairs"][0].as_object_mut().unwrap();
        assert!(OLD.iter().all(|k| pair.contains_key(*k)));
        pair.retain(|k, _| OLD.contains(&k.as_str()));
        let back = Data::parse_file(v.to_string().as_bytes()).unwrap();
        assert!(!back.pairs[0].fetch, "off, never on");
        assert!(back.pairs[0].stream);
    }

    #[test]
    fn a_switch_it_cannot_read_turns_asking_off_and_loses_no_pair() {
        let (d, text) = asking_file();
        for (k, bad) in [
            ("fetch", json!(1)),
            ("fetchAsk", json!("yes")),
            ("fetchRoom", json!(500 * GIB)),
        ] {
            let mut v: Value = serde_json::from_str(&text).unwrap();
            v["pairs"][0][k] = bad;
            let got = Data::parse_file(v.to_string().as_bytes()).unwrap();
            assert!(!got.pairs[0].fetch && got.pairs[0].fetch_ask, "{k}");
            assert!(got.pairs[0].secret == d.pairs[0].secret, "{k}");
        }
    }

    fn asked(door: crate::wants::Door, pid: &str, body: &[u8]) -> crate::wants::Request {
        let q = format!("e={}&c=5&n={}&m=x", "01".repeat(8), "02".repeat(12));
        let r = crate::wants::Request::parse(door, pid, Some(&q), body);
        r.unwrap().0
    }
    fn want(pid: &str, body: &[u8]) -> crate::wants::Request {
        asked(crate::wants::Door::Want, pid, body)
    }

    #[test]
    fn check_sync_needs_its_own_switch_and_its_own_key() {
        let mut n = host();
        n.data.pairs = full_data().pairs;
        n.data.pairs[0].new = false;
        n.data.pairs[0].fetch = true;
        let r = asked(crate::wants::Door::Sync, "p3f9c0a6", &[0; 40]);
        let m = hex(&r.tag(&[3; 32]));
        assert_eq!(n.check_sync(&r, &m), Err(404), "off, though it may ask");
        n.data.pairs[0].sync = true;
        assert_eq!(n.check_sync(&r, &m), Ok([3; 32]));
        let w = want("p3f9c0a6", &[0; 40]);
        assert_eq!(n.check_sync(&r, &hex(&w.tag(&[3; 32]))), Err(404));
        assert_eq!(n.check_sync(&r, &hex(&r.tag(&[4; 32]))), Err(404));
        assert_eq!(n.check_sync(&r, "00"), Err(404));
        let other = asked(crate::wants::Door::Sync, "p0000000", &[0; 40]);
        assert_eq!(n.check_sync(&other, &m), Err(404));
        n.data.pairs[0].new = true;
        assert_eq!(n.check_sync(&r, &m), Err(404), "not acknowledged");
    }

    #[test]
    fn check_want_needs_fetch_on() {
        let mut n = host();
        n.data.pairs = full_data().pairs;
        n.data.pairs[0].new = false;
        let r = want("p3f9c0a6", &[0; 40]);
        let m = hex(&r.tag(&[3; 32]));
        assert_eq!(n.check_want(&r, &m), Err(404), "off, though it may stream");
        n.data.pairs[0].fetch = true;
        assert_eq!(n.check_want(&r, &m), Ok([3; 32]));
        n.data.pairs[0].stream = false;
        assert_eq!(n.check_want(&r, &m), Ok([3; 32]), "apart from streaming");
        n.data.pairs[0].new = true;
        assert_eq!(n.check_want(&r, &m), Err(404), "not acknowledged");
    }

    #[test]
    fn check_want_is_404_for_every_refusal() {
        let mut n = host();
        n.data.pairs = full_data().pairs;
        n.data.pairs[0].new = false;
        n.data.pairs[0].fetch = true;
        let s = [3; 32];
        let r = want("p3f9c0a6", &[0; 40]);
        let m = hex(&r.tag(&s));
        let other = want("p3f9c0a6", &[1; 40]);
        let unknown = want("p0000000", &[0; 40]);
        for (why, r, m) in [
            ("another body", &other, m.clone()),
            ("unknown pair", &unknown, hex(&unknown.tag(&s))),
            ("another secret", &r, hex(&r.tag(&[4; 32]))),
            ("the list's key", &r, hex(&mac(&mac(&s, b"req"), &r.msg()))),
            ("lending's key", &r, hex(&mac(&mac(&s, b"relay"), &r.msg()))),
            ("the secret itself", &r, hex(&mac(&s, &r.msg()))),
            ("uppercase", &r, m.to_uppercase()),
            ("short", &r, m[..62].to_string()),
            ("empty", &r, String::new()),
        ] {
            assert_eq!(n.check_want(r, &m), Err(404), "{why}");
        }
        assert_eq!(n.check_want(&r, &m), Ok(s));
    }

    /// An allow with `stream` stores the pair with streaming on; a plain allow, off.
    #[test]
    fn an_allow_says_whether_it_may_stream() {
        for on in [false, true] {
            let mut n = host();
            let mut a = asker(&n);
            assert_eq!(turn(&mut n, &mut a, 0, "192.168.1.55"), Step::Reveal);
            assert_eq!(turn(&mut n, &mut a, 10, "192.168.1.55"), Step::Wait);
            let r = rid(&mut n, 10);
            let v = Verdict {
                stream: on,
                ..verdict(&r, true, false)
            };
            n.answer(10, 1, &v, saved).unwrap();
            assert_eq!(n.data.pairs[0].stream, on);
            assert!(!n.data.pairs[0].fetch, "asking is a switch of its own");
        }
    }

    // ---- in process, over HTTP on 127.0.0.1 ----

    type Shared = Arc<Mutex<Nearby>>;

    /// The host side as `api.rs` serves it, on the "network" 127.0.0.0/8.
    async fn serve(n: Shared) -> u16 {
        use axum::{
            body::Bytes,
            extract::{Path, Query, State},
            routing::{get, post},
            Json, Router,
        };
        let nets = vec![net("127.0.0.2", "255.0.0.0")];
        n.lock().unwrap().data.nets = vec![nets[0].cidr()];
        let start = std::time::Instant::now();
        let ms = move || start.elapsed().as_millis() as u64;
        let code = |c: u16| axum::http::StatusCode::from_u16(c).unwrap();
        let knock = move |State(n): State<Shared>, b: Bytes| async move {
            let k = parse_knock(&b).unwrap();
            let (c, v) = n
                .lock()
                .unwrap()
                .knock(ms(), Ipv4Addr::LOCALHOST, &nets, &k);
            (code(c), Json(v))
        };
        type Q = Query<HashMap<String, String>>;
        let list = move |State(n): State<Shared>, Path(pid): Path<String>, Query(q): Q| async move {
            let of = |k: &str| q.get(k).cloned().unwrap_or_default();
            let (num, etag, m) = (of("n"), of("etag"), of("m"));
            let ok = n.lock().unwrap().check_pair(ms(), &pid, (&num, &etag, &m));
            match ok {
                Ok(s) => {
                    let v = json!({ "v": 1, "name": "DESK-PC", "torrents": [], "asked": etag,
                                    "addrs": ["192.168.1.20", "100.101.102.103"] });
                    let b = seal(&s, &pid, &num, v.to_string().into_bytes()).unwrap();
                    (code(200), b)
                }
                Err(c) => (code(c), vec![]),
            }
        };
        let app = Router::new()
            .route(crate::share::KNOCK, post(knock))
            .route(crate::share::PAIR_LIST, get(list))
            .with_state(n);
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = l.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(l, app).await });
        port
    }

    #[tokio::test]
    async fn ask_allow_and_read_the_list_over_http() {
        use crate::remotes::{fetch_sealed, said_alt, RelayErr, LIST_TIMEOUT};
        const TEST: Scope = Scope::TestLoopback;
        let me = Ipv4Addr::LOCALHOST;
        let n: Shared = Arc::new(Mutex::new(host()));
        let port = serve(n.clone()).await;
        let f = Found {
            port,
            ..found(&n.lock().unwrap(), "127.0.0.1")
        };
        let mut a = Asker::new(&f, GUEST, "anna-laptop").unwrap();
        assert_eq!(
            begin(Scope::Lan, &mut a, me, port, || true).await,
            Step::Silent,
            "never loopback"
        );
        assert_eq!(begin(TEST, &mut a, me, port, || true).await, Step::Wait);
        {
            let mut n = n.lock().unwrap();
            let v = n.view(0, &facts());
            assert_eq!(v["asking"][0]["code"].as_str().unwrap(), a.code().unwrap());
            let r = rid(&mut n, 0);
            n.answer(0, 1, &verdict(&r, true, false), saved).unwrap();
        }
        tokio::time::sleep(Duration::from_millis(1050)).await;
        let Step::Yes(pid) = exchange(TEST, &mut a, me, port).await else {
            panic!("allowed")
        };
        let h = Host {
            pid,
            secret: a.secret(),
            ip: me,
            port,
            ..stored("127.0.0.1")
        };
        let get = |h: Host, etag: Option<&'static str>| async move {
            fetch_sealed(TEST, &h, None, etag, LIST_TIMEOUT).await
        };
        let (list, from) = get(h.clone(), Some("0123456789abcdef")).await.unwrap();
        assert_eq!(from, me, "the address that answered");
        assert!(crate::remotes::list_envelope_ok(&list));
        assert_eq!(said_alt(&list), Some(ip("100.101.102.103")));
        assert!(String::from_utf8(list)
            .unwrap()
            .contains("0123456789abcdef"));
        // two pages at once: the second waits its second out
        assert!(get(h.clone(), None).await.is_ok());
        let wrong = Host {
            secret: [1; 32],
            ..h.clone()
        };
        assert_eq!(get(wrong, None).await, Err(RelayErr::Refused));
        assert_eq!(
            fetch_sealed(Scope::Lan, &h, None, None, LIST_TIMEOUT).await,
            Err(RelayErr::Blocked)
        );
        n.lock().unwrap().data.pairs.clear();
        assert_eq!(
            get(h, None).await,
            Err(RelayErr::Refused),
            "access taken away"
        );
    }

    const ASK: &str = "0a1b2c3d";

    /// Our own side with one ask in its list, and what a run against the host on `port` needs.
    fn guest(n: &Shared, port: u16) -> (Shared, Found, Asker) {
        let f = Found {
            port,
            ..found(&n.lock().unwrap(), "127.0.0.1")
        };
        let a = Asker::new(&f, GUEST, "anna-laptop").unwrap();
        let mut g = host();
        g.out.push(out(ASK));
        (Arc::new(Mutex::new(g)), f, a)
    }

    fn line() -> Line<impl Fn() -> u64> {
        Line {
            scope: Scope::TestLoopback,
            near: true,
            every: Duration::from_millis(20),
            clock: || 0,
        }
    }

    fn keep_it(g: &Shared, pid: String, secret: [u8; 32]) {
        let h = Host {
            pid,
            secret,
            ..stored("127.0.0.1")
        };
        g.lock().unwrap().keep(ASK, h, 0, saved);
    }

    async fn ended(g: &Shared) -> Out {
        for _ in 0..500 {
            let o = g.lock().unwrap().out[0].clone();
            if o.state != "wait" {
                return o;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("still waiting");
    }

    /// The owner allows the one request once it is there.
    async fn allow(n: &Shared) {
        for _ in 0..500 {
            {
                let mut n = n.lock().unwrap();
                if n.asking(0) == 1 {
                    let r = rid(&mut n, 0);
                    n.answer(0, 1, &verdict(&r, true, false), saved).unwrap();
                    return;
                }
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("no request came");
    }

    #[tokio::test]
    async fn an_ask_goes_on_when_the_page_closes_while_it_starts() {
        let n: Shared = Arc::new(Mutex::new(host()));
        let port = serve(n.clone()).await;
        let (g, f, a) = guest(&n, port);
        let (tx, rx) = oneshot::channel();
        let g2 = g.clone();
        let run = async move {
            run_ask(&g2, ASK, &f, a, line(), tx, |pid, secret, _| {
                keep_it(&g2, pid, secret);
                std::future::ready(())
            })
            .await
        };
        // Polled once, then dropped: the page is gone before the other bridge answered. Not by a timeout of no length,
        // which a fast build wins: the ask was over before its timer fired.
        let mut page = Box::pin(on_its_own(run, rx));
        let waits = std::future::poll_fn(|c| {
            std::task::Poll::Ready(std::future::Future::poll(page.as_mut(), c).is_pending())
        });
        assert!(waits.await);
        drop(page);
        assert_eq!(g.lock().unwrap().out[0].state, "wait");
        allow(&n).await;
        let o = ended(&g).await;
        assert_eq!(o.state, "yes");
        assert_eq!(o.remote.as_ref(), Some(&g.lock().unwrap().data.hosts[0].id));
    }

    #[tokio::test]
    async fn an_ask_cancelled_while_it_starts_is_never_shown_to_the_owner() {
        let n: Shared = Arc::new(Mutex::new(host()));
        let port = serve(n.clone()).await;
        // cancelled before the first knock, then between the knock and the reveal
        for (checks, knocked) in [(0u32, 0), (1, 1)] {
            let (_, f, mut a) = guest(&n, port);
            let left = std::cell::Cell::new(checks);
            let alive = || left.replace(left.get().saturating_sub(1)) > 0;
            let step = begin(Scope::TestLoopback, &mut a, f.ip, port, alive).await;
            assert_eq!(step, Step::Silent);
            let mut n = n.lock().unwrap();
            assert_eq!((n.asks.len(), n.asking(0)), (knocked, 0));
        }
    }

    #[tokio::test]
    async fn no_end_of_a_run_leaves_an_ask_waiting() {
        let n: Shared = Arc::new(Mutex::new(host()));
        let port = serve(n.clone()).await;
        // not on that network any more
        let (g, f, a) = guest(&n, port);
        let (tx, rx) = oneshot::channel();
        let far = Line {
            near: false,
            ..line()
        };
        run_ask(&g, ASK, &f, a, far, tx, |_, _, _| async {}).await;
        assert_eq!(rx.await.unwrap()["state"], "silent");
        assert_eq!(g.lock().unwrap().out[0].state, "silent");
        // cancelled while it starts
        let (g, f, a) = guest(&n, port);
        g.lock().unwrap().out.clear();
        let (tx, rx) = oneshot::channel();
        run_ask(&g, ASK, &f, a, line(), tx, |_, _, _| async {}).await;
        assert!(rx.await.is_err());
        n.lock().unwrap().drop_requests();
        // a panic while the yes is stored
        let (g, f, a) = guest(&n, port);
        let (tx, rx) = oneshot::channel();
        let g2 = g.clone();
        let run = async move {
            let keep = |_, _, _| async { panic!("on purpose") };
            run_ask(&g2, ASK, &f, a, line(), tx, keep).await
        };
        let shown = on_its_own(run, rx).await.unwrap();
        assert_eq!(shown["state"], "wait");
        assert_eq!(shown["code"].as_str().unwrap().len(), 4);
        allow(&n).await;
        let o = ended(&g).await;
        assert_eq!((o.state, o.code), ("error", None));
        // the run itself dropped, here while the other bridge takes its time
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (g, f, a) = guest(&n, l.local_addr().unwrap().port());
        let (tx, _rx) = oneshot::channel();
        let run = run_ask(&g, ASK, &f, a, line(), tx, |_, _, _| async {});
        let cut = tokio::time::timeout(Duration::from_millis(50), run).await;
        assert!(cut.is_err());
        assert_eq!(g.lock().unwrap().out[0].state, "error");
    }

    #[tokio::test]
    async fn a_cancel_while_the_yes_waits_to_be_stored_leaves_no_bridge() {
        let n: Shared = Arc::new(Mutex::new(host()));
        let port = serve(n.clone()).await;
        let (g, f, a) = guest(&n, port);
        let (tx, _rx) = oneshot::channel();
        let store = |pid: String, secret: [u8; 32], _| {
            let g = g.clone();
            async move {
                // api.rs may wait here, for another bridge being added
                g.lock().unwrap().cancel(ASK, saved).unwrap();
                keep_it(&g, pid, secret);
            }
        };
        tokio::join!(run_ask(&g, ASK, &f, a, line(), tx, store), allow(&n));
        let g = g.lock().unwrap();
        assert!(g.data.hosts.is_empty() && g.out.is_empty());
    }

    #[tokio::test]
    async fn a_sealed_answer_made_by_someone_else_is_a_bad_answer() {
        use crate::fetch::testserver::{resp, server};
        use crate::remotes::{fetch_sealed, RelayErr, LIST_TIMEOUT};
        const OLD: &str = "000102030405060708090a0b";
        fn answer(kind: u8) -> Vec<u8> {
            let good = |n: &str| seal(&[9; 32], "p3f9c0a6", n, b"{\"v\":1}".to_vec()).unwrap();
            match kind {
                0 => good(OLD),                // replayed: sealed for an earlier request
                1 => good(OLD)[..20].to_vec(), // cut
                2 => b"{\"v\":1}".to_vec(),    // in the clear
                _ => vec![],
            }
        }
        let routes: [fn(&str, u16) -> Vec<u8>; 5] = [
            |_, _| resp("200 OK", "", &answer(0)),
            |_, _| resp("200 OK", "", &answer(1)),
            |_, _| resp("200 OK", "", &answer(2)),
            |_, _| resp("200 OK", "", &answer(3)),
            |_, _| resp("302 Found", "Location: http://203.0.113.7/\r\n", b""),
        ];
        for r in routes {
            let port = server(r).await;
            let h = Host {
                ip: Ipv4Addr::LOCALHOST,
                port,
                ..stored("127.0.0.1")
            };
            assert_eq!(
                fetch_sealed(Scope::TestLoopback, &h, None, None, LIST_TIMEOUT).await,
                Err(RelayErr::BadAnswer)
            );
        }
        // sealed with the pair's key for this very request, but no list inside
        let port = server(|head, _| {
            let n = head.split("n=").nth(1).unwrap()[..24].to_string();
            let b = seal(&[9; 32], "p3f9c0a6", &n, b"[1]".to_vec()).unwrap();
            resp("200 OK", "", &b)
        })
        .await;
        let h = Host {
            ip: Ipv4Addr::LOCALHOST,
            port,
            ..stored("127.0.0.1")
        };
        assert_eq!(
            fetch_sealed(Scope::TestLoopback, &h, None, None, LIST_TIMEOUT).await,
            Err(RelayErr::BadAnswer)
        );
    }

    #[test]
    fn what_the_page_sees_holds_no_secret() {
        let mut n = Nearby::new(full_data()).unwrap().0;
        n.note_use("p3f9c0a6", 99, "192.168.1.34".parse().unwrap());
        n.out.push(Out {
            id: "00000009".into(),
            bid: BID.into(),
            name: "attic".into(),
            addr: "192.168.1.50:6683".into(),
            code: Some("0042".into()),
            state: "wait",
            at: 0,
            remote: None,
        });
        assert_eq!(n.asks_out(), 1);
        let v = n.view(1000, &facts());
        assert_eq!(
            v["net"],
            json!({ "here": "192.168.1.0/24", "allowed": true, "elsewhere": false, "kept": false, "router": false })
        );
        assert_eq!(v["pairs"][0]["used"], 99);
        assert_eq!(v["pairs"][0]["from"], "192.168.1.34");
        assert_eq!(v["blocked"][0]["name"], "x");
        assert_eq!(v["out"][0]["code"], "0042");
        assert_eq!(v["out"][0]["left"], 599);
        let all = v.to_string() + &n.data.hosts[0].to_json(None).to_string();
        assert!(!all.contains(&"03".repeat(32)) && !all.contains(&"09".repeat(32)));
        assert_eq!(n.data.hosts[0].to_json(None)["via"], "nearby");
        assert_eq!(n.data.hosts[0].to_json(None)["reached"], Value::Null);
        let mut h = n.data.hosts[0].clone();
        h.alt = Some(ip("100.101.102.103"));
        let j = h.to_json(Some(ip("100.101.102.103")));
        assert_eq!(j["reached"], "100.101.102.103");
        assert_eq!(
            j["addrs"],
            json!(["100.101.102.103", h.ip.to_string()]),
            "Tailscale first"
        );
        let v = n.view(2 * ASK_TTL_MS, &facts());
        assert_eq!(v["out"], json!([]), "old asks are forgotten");
    }
}
