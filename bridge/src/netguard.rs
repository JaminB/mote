//! Decisions for `POST /fetch`: which URLs, addresses, ports and headers an outbound request
//! may use. Pure and tested; `fetch.rs` only carries them out.
//!
//! The caller is the page, but the page forwards requests written by untrusted plugins, so
//! these rules must hold even if the page's own per-plugin checks fail: no loopback, no
//! private network (except discovered renderers under `lan`), no odd schemes, no credentials.

use reqwest::Url;
use serde_json::{Map, Value};
use std::{
    collections::HashSet,
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, SocketAddrV4},
    time::Duration,
};

pub const DEFAULT_MAX_BYTES: u64 = 2 * 1024 * 1024;
pub const HARD_MAX_BYTES: u64 = 8 * 1024 * 1024;
pub const MAX_REQUEST_BODY: usize = 256 * 1024;
pub const DEFAULT_TIMEOUT_MS: u64 = 15_000;
pub const HARD_TIMEOUT_MS: u64 = 30_000;
/// Shorter timeouts are raised to this: a fetch that gives up at once would free its slot while
/// the OS name lookup it started keeps a blocking thread busy.
pub const MIN_TIMEOUT_MS: u64 = 1_000;
pub const MAX_REDIRECTS: usize = 5;
pub const MAX_IN_FLIGHT: usize = 8;
const MAX_HEADERS: usize = 32;
const MAX_HEADER_VALUE: usize = 8 * 1024;
const MAX_URL: usize = 8 * 1024;
pub const DEFAULT_USER_AGENT: &str = "Mozilla/5.0 (compatible; mote-bridge)";

/// Request headers a caller may set. Everything else is dropped and reported.
const FORWARD: [&str; 8] = [
    "accept",
    "accept-language",
    "content-type",
    "range",
    "if-none-match",
    "if-modified-since",
    "x-requested-with",
    "user-agent",
];
/// UPnP control (SOAP) needs this one; only for `lan` fetches to a discovered renderer.
const FORWARD_LAN: [&str; 1] = ["soapaction"];
/// Headers that may follow a redirect to another origin (no body, nothing about the body).
const KEEP_ACROSS_ORIGINS: [&str; 4] = [
    "accept",
    "accept-language",
    "user-agent",
    "x-requested-with",
];

/// Ports browsers refuse to fetch from (the Fetch standard's "bad port" list): services that
/// speak another protocol (mail, IRC, SIP, ...) and could be fed HTTP-shaped bytes from the
/// user's address. Every other port is allowed, because real sites do use 8080, 8443 and so on.
const BAD_PORTS: [u16; 83] = [
    0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101,
    102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427,
    465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990,
    993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667,
    6668, 6669, 6679, 6697, 10080,
];

pub fn port_ok(p: u16) -> bool {
    !BAD_PORTS.contains(&p)
}

fn in_v4(ip: Ipv4Addr, net: [u8; 4], bits: u32) -> bool {
    let (a, n) = (u32::from(ip), u32::from(Ipv4Addr::from(net)));
    bits == 0 || (a >> (32 - bits)) == (n >> (32 - bits))
}

/// Globally routable IPv4 unicast: not this-network, private, CGNAT, loopback, link-local,
/// IETF/benchmark/documentation ranges, the 6to4 relay, multicast, reserved or broadcast.
pub fn v4_public(ip: Ipv4Addr) -> bool {
    const BLOCKED: [([u8; 4], u32); 15] = [
        ([0, 0, 0, 0], 8),
        ([10, 0, 0, 0], 8),
        ([100, 64, 0, 0], 10),
        ([127, 0, 0, 0], 8),
        ([169, 254, 0, 0], 16),
        ([172, 16, 0, 0], 12),
        ([192, 0, 0, 0], 24),
        ([192, 0, 2, 0], 24),
        ([192, 88, 99, 0], 24),
        ([192, 168, 0, 0], 16),
        ([198, 18, 0, 0], 15),
        ([198, 51, 100, 0], 24),
        ([203, 0, 113, 0], 24),
        ([224, 0, 0, 0], 4),
        ([240, 0, 0, 0], 4), // includes 255.255.255.255
    ];
    !BLOCKED.iter().any(|(n, b)| in_v4(ip, *n, *b))
}

/// Globally routable IPv6: only global unicast (2000::/3), minus the IETF protocol block
/// (Teredo, ORCHID, benchmarking), documentation and 6to4 (which embeds any IPv4). IPv4-mapped
/// and NAT64 (64:ff9b::/96, what DNS64 hands out on IPv6-only mobile networks) addresses are
/// judged by the IPv4 address inside. Everything else (loopback, unspecified, IPv4-compatible,
/// link-local, unique-local, site-local, multicast) is outside 2000::/3 and refused.
pub fn v6_public(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return v4_public(v4);
    }
    let s = ip.segments();
    if s[0] == 0x64 && s[1] == 0xff9b && s[2..6] == [0, 0, 0, 0] {
        let o = ip.octets();
        return v4_public(Ipv4Addr::new(o[12], o[13], o[14], o[15]));
    }
    if s[0] & 0xe000 != 0x2000 {
        return false;
    }
    let blocked = (s[0] == 0x2001 && s[1] < 0x0200) // 2001::/23
        || (s[0] == 0x2001 && s[1] == 0x0db8) // 2001:db8::/32 documentation
        || s[0] == 0x2002 // 6to4
        || (s[0] == 0x3fff && s[1] < 0x1000); // 3fff::/20 documentation
    !blocked
}

pub fn ip_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => v4_public(v),
        IpAddr::V6(v) => v6_public(v),
    }
}

/// RFC 1918 private IPv4: where a home media renderer lives.
pub fn v4_private(ip: Ipv4Addr) -> bool {
    in_v4(ip, [10, 0, 0, 0], 8) || in_v4(ip, [172, 16, 0, 0], 12) || in_v4(ip, [192, 168, 0, 0], 16)
}

/// Why a URL or address was refused (403 unless noted).
#[derive(Debug, PartialEq, Eq)]
pub enum Block {
    /// Not a URL at all: 400.
    BadUrl(&'static str),
    Scheme,
    Userinfo,
    Port(u16),
    /// A literal IP in the URL that is not public.
    Address,
    /// A host name that does not resolve, resolves to a non-public address, or to this machine
    /// or its on-link neighbours: one message for all, so a plugin cannot learn which internal
    /// names exist. Carries no name: the host may be a redirect target the page never saw.
    Resolves,
    /// A literal address that is this machine or on its IPv6 link.
    Local,
    /// `lan`: not an IPv4 literal of a discovered renderer.
    NotRenderer,
    /// `hosts` given and the request URL's host matches none of them.
    Hosts,
    /// `hosts` given and a redirect pointed outside them (not followed, not requested).
    HostsRedirect,
}

/// Every 403/400 text `/fetch` can produce from a `Block`. Fixed strings only: the page passes
/// them to plugins, so they must never carry an address, a host or a redirect target.
pub const BLOCK_MESSAGES: [&str; 10] = [
    "blocked (scheme): only http and https; lan fetches only http",
    "blocked (userinfo): credentials in the URL are not allowed",
    "blocked (port): the port is on the refused-port list",
    "blocked (address): the URL's address is not a public address",
    "blocked (address): the host does not resolve to a reachable public address",
    "blocked (address): the URL's address is this machine or on its local link",
    "blocked (lan): lan fetches may only reach an http ip:port origin found by a discovery in this bridge run",
    "blocked (hosts)",
    "blocked (hosts): a redirect left the allowed hosts",
    "bad URL",
];

impl Block {
    pub fn status(&self) -> u16 {
        match self {
            Block::BadUrl(_) => 400,
            _ => 403,
        }
    }
    pub fn message(&self) -> &'static str {
        match self {
            Block::Scheme => BLOCK_MESSAGES[0],
            Block::Userinfo => BLOCK_MESSAGES[1],
            Block::Port(_) => BLOCK_MESSAGES[2],
            Block::Address => BLOCK_MESSAGES[3],
            Block::Resolves => BLOCK_MESSAGES[4],
            Block::Local => BLOCK_MESSAGES[5],
            Block::NotRenderer => BLOCK_MESSAGES[6],
            Block::Hosts => BLOCK_MESSAGES[7],
            Block::HostsRedirect => BLOCK_MESSAGES[8],
            Block::BadUrl(_) => BLOCK_MESSAGES[9],
        }
    }
}

/// Where a checked URL will connect.
#[derive(Debug, PartialEq, Eq)]
pub enum Dest {
    /// Literal address: connect exactly here.
    Addr(SocketAddr),
    /// A name: resolve it, check every address with `addrs_ok`, connect only to those.
    Name(String, u16),
}

/// What a fetch may reach.
#[derive(Debug, Clone)]
pub enum Scope {
    Public,
    /// Exactly these renderer origins (from SSDP), http only.
    Lan(HashSet<SocketAddrV4>),
    /// Tests only: lets the in-process tests talk to a 127.0.0.1 server. It does not exist in a
    /// non-test build, so no request can select it.
    #[cfg(test)]
    TestLoopback,
}

impl Scope {
    pub fn addr_ok(&self, a: SocketAddr) -> bool {
        match self {
            Scope::Public => ip_public(a.ip()),
            Scope::Lan(set) => match a {
                SocketAddr::V4(v4) => set.contains(&v4),
                SocketAddr::V6(_) => false,
            },
            #[cfg(test)]
            Scope::TestLoopback => a.ip().is_loopback(),
        }
    }
}

/// Scheme, userinfo, port and (for literal hosts) address of one URL, before any connection.
pub fn check_url(url: &Url, scope: &Scope) -> Result<Dest, Block> {
    let lan = matches!(scope, Scope::Lan(_));
    match url.scheme() {
        "http" => {}
        "https" if !lan => {}
        _ => return Err(Block::Scheme),
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(Block::Userinfo);
    }
    let port = url
        .port_or_known_default()
        .ok_or(Block::BadUrl("URL has no port"))?;
    if !port_ok(port) {
        return Err(Block::Port(port));
    }
    let ip = match url.host() {
        None => return Err(Block::BadUrl("URL has no host")),
        Some(url::Host::Domain(d)) => {
            if lan {
                return Err(Block::NotRenderer);
            }
            return Ok(Dest::Name(d.to_string(), port));
        }
        Some(url::Host::Ipv4(v4)) => IpAddr::V4(v4),
        Some(url::Host::Ipv6(v6)) => IpAddr::V6(v6),
    };
    let a = SocketAddr::new(ip, port);
    if scope.addr_ok(a) {
        Ok(Dest::Addr(a))
    } else if lan {
        Err(Block::NotRenderer)
    } else {
        Err(Block::Address)
    }
}

/// Every address a name resolved to must pass, or none is used (a mix is what DNS rebinding
/// and split-horizon tricks look like).
pub fn addrs_ok(_host: &str, addrs: &[SocketAddr], scope: &Scope) -> Result<(), Block> {
    if !addrs.is_empty() && addrs.iter().all(|a| scope.addr_ok(*a)) {
        Ok(())
    } else {
        Err(Block::Resolves)
    }
}

/// Is `dest` this machine, or (IPv6) on its link? `local` is the address this machine would
/// send from toward `dest` (see `tickets::local_ip_toward`). A public address passes the range
/// check, yet may be the bridge's own machine (services bound to all interfaces) or, on an IPv6
/// network, a neighbour in the same /64 (printers, NAS, cameras on global addresses). For IPv4
/// only equality can be told: a machine holding a public IPv4 directly still reaches its
/// subnet neighbours, and a router answering on its WAN address from inside (hairpin) cannot
/// be recognised at all.
pub fn local_or_on_link(dest: IpAddr, local: Option<IpAddr>) -> bool {
    let dest = match dest {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map_or(dest, IpAddr::V4),
        v4 => v4,
    };
    match (dest, local) {
        (_, None) => false,
        (d, Some(l)) if d == l => true,
        (IpAddr::V6(d), Some(IpAddr::V6(l))) => d.segments()[..4] == l.segments()[..4],
        _ => false,
    }
}

/// Trackers per torrent that are checked and handed to librqbit; the rest are dropped.
pub const MAX_TRACKERS: usize = 32;

/// Where a tracker URL would make librqbit send its announces, before any resolution.
#[derive(Debug, PartialEq, Eq, Hash, Clone)]
pub enum TrackerTarget {
    Addr(SocketAddr),
    Name(String, u16),
}

/// Form of one tracker URL: `http`, `https` or `udp` (the only schemes librqbit 9.1 announces
/// to), no credentials, an explicit or default port (not on the refused-port list for http/https),
/// and a host that is a public IP literal or a dotted name that is not `localhost`. `udp:` is not a
/// special scheme for the URL standard, so its host is not normalised: a host that parses as an IP,
/// or whose last label is numeric (`2130706433`, `0x7f.1`, `127.1`, which the OS resolver reads
/// as addresses), is treated as an address spelling and judged or refused here.
pub fn tracker_target(raw: &str) -> Result<TrackerTarget, &'static str> {
    let url = Url::parse(raw.trim()).map_err(|_| "not a URL")?;
    let scheme = url.scheme();
    if !matches!(scheme, "http" | "https" | "udp") {
        return Err("scheme");
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("credentials");
    }
    let port = url.port_or_known_default().ok_or("no port")?;
    if port == 0 || (scheme != "udp" && !port_ok(port)) {
        return Err("port");
    }
    let literal = |ip: IpAddr| {
        if ip_public(ip) {
            Ok(TrackerTarget::Addr(SocketAddr::new(ip, port)))
        } else {
            Err("address")
        }
    };
    match url.host() {
        None => Err("no host"),
        Some(url::Host::Ipv4(v4)) => literal(IpAddr::V4(v4)),
        Some(url::Host::Ipv6(v6)) => literal(IpAddr::V6(v6)),
        Some(url::Host::Domain(d)) => {
            let d = d.strip_suffix('.').unwrap_or(d).to_ascii_lowercase();
            if let Ok(ip) = d.parse::<IpAddr>() {
                return literal(ip);
            }
            let last = d.rsplit('.').next().unwrap_or("");
            if last.bytes().all(|b| b.is_ascii_digit()) || last.starts_with("0x") {
                return Err("address spelling");
            }
            if d == "localhost" || d.ends_with(".localhost") || !d.contains('.') {
                return Err("local name");
            }
            Ok(TrackerTarget::Name(d, port))
        }
    }
}

/// After resolution: every address public and none of them this machine (or its IPv6 link).
/// `None` (did not resolve, or not in time) is refused too.
pub fn tracker_addrs_ok(
    addrs: Option<&[SocketAddr]>,
    is_self: &dyn Fn(&SocketAddr) -> bool,
) -> bool {
    addrs.is_some_and(|a| !a.is_empty() && a.iter().all(|x| ip_public(x.ip()) && !is_self(x)))
}

/// May this tracker leave the owner (a guest's list, a nearby bridge's, `magnet` in any answer)?
/// Only if it passes the rules of form (`tracker_target`: http, https or udp, no credentials, a
/// port, no private or local literal, no local name) and its URL carries nothing private: no
/// query, no fragment, and a path of nothing, `/`, `/announce` or `/announce.php` (a private
/// tracker puts its passkey in the path or the query). The stored original keeps the rest for
/// the owner only.
pub fn tracker_shareable(raw: &str) -> bool {
    !raw.chars().any(char::is_control)
        && tracker_target(raw).is_ok()
        && Url::parse(raw.trim()).is_ok_and(|u| {
            u.query().is_none()
                && u.fragment().is_none()
                && matches!(u.path(), "" | "/" | "/announce" | "/announce.php")
                && u.host_str()
                    .is_some_and(|h| !local_name(h) && !token_label(h))
        })
}

/// Can this name be one of the public internet? All that can be told of a name that a proxy looks up, whose own network
/// may answer to names as well: not `localhost`, one word, a home network's, or a number that a resolver reads as an address.
pub fn public_name(host: &str) -> bool {
    let h = host.strip_suffix('.').unwrap_or(host).to_ascii_lowercase();
    let last = h.rsplit('.').next().unwrap_or("");
    let number = last.bytes().all(|b| b.is_ascii_digit()) || last.starts_with("0x");
    h.contains('.') && !number && last != "localhost" && !local_name(&h)
}

/// A name only a home network answers (and that says where the owner is).
fn local_name(host: &str) -> bool {
    let h = host.trim_end_matches('.').to_ascii_lowercase();
    [
        ".local",
        ".lan",
        ".home.arpa",
        ".internal",
        ".home",
        ".localdomain",
        ".corp",
        ".intranet",
    ]
    .iter()
    .any(|s| h.ends_with(s))
}

/// A label anywhere in the host that looks like a key rather than a name (a passkey as a
/// subdomain), of 12 or more letters and digits only: all hex, or letters and digits mixed and
/// either 16 or more long, or with 2 or more runs of digits, or a digit in every 3 characters or
/// more. A public tracker's name is a word or two with one number in it ("ipv4announce",
/// "tracker2024"): a single digit run and few digits. A random key of 12 to 15 characters
/// (base36, base32 or base62) usually has two runs or more; one with a single short run still
/// passes (about 8-16% of random keys, against 28-42% with 3 runs), which is the price of not
/// refusing real trackers. A longer mix is refused whatever its shape. Words ("opentracker", "openbittorrent") and names with hyphens
/// pass. The page's `shareTrackers` (`js/codec.js`) decides the same, and both are tested
/// against `bridge/testdata/shareable-trackers.json`.
pub(crate) fn token_label(host: &str) -> bool {
    host.split('.').any(|l| {
        let b = l.as_bytes();
        if b.len() < 12 || !b.iter().all(u8::is_ascii_alphanumeric) {
            return false;
        }
        if b.iter().all(u8::is_ascii_hexdigit) {
            return true;
        }
        let digits = b.iter().filter(|c| c.is_ascii_digit()).count();
        if digits == 0 {
            return false;
        }
        let runs = b
            .iter()
            .enumerate()
            .filter(|&(i, c)| c.is_ascii_digit() && (i == 0 || !b[i - 1].is_ascii_digit()))
            .count();
        b.len() >= 16 || runs >= 2 || digits * 3 >= b.len()
    })
}

/// The shareable trackers of a list, in order (`tracker_shareable`).
pub fn shareable_trackers(list: &[String]) -> Vec<String> {
    list.iter()
        .filter(|t| tracker_shareable(t))
        .cloned()
        .collect()
}

/// Longest tracker URL stored; a longer one is not kept (no tracker needs it).
pub const TRACKER_URL_MAX: usize = 512;

/// What one check of a tracker list decided. Order is kept and duplicates removed. The check
/// decides only what librqbit is handed in this run: every tracker as given is stored (`keep`),
/// so a wrong answer (no network, a captive portal answering with a private address) never
/// loses one.
#[derive(Debug, Default, PartialEq, Eq, Clone)]
pub struct TrackerDecision {
    /// Stored, as given: at most `MAX_TRACKERS`, each at most `TRACKER_URL_MAX` bytes.
    pub keep: Vec<String>,
    /// Of `keep`, the ones librqbit may use now: the rules of form pass and every address was
    /// checked public and not this machine.
    pub usable: Vec<String>,
    /// Of `keep`, not usable now: the rules of form, or a private or own address.
    pub refused: usize,
    /// Of `keep`, not usable now: the name did not resolve, or not within the deadline. A lookup
    /// that fails says nothing about the tracker (the network may not be up yet).
    pub skipped: usize,
    /// The skipped ones.
    pub silent: Vec<String>,
    /// Not stored: over `MAX_TRACKERS`, or longer than `TRACKER_URL_MAX`.
    pub over: usize,
}

/// Decide a tracker list, given what each name resolved to (`resolved` holds only names that
/// answered; a missing name did not resolve or was not answered in time).
pub fn decide_trackers(
    list: &[String],
    resolved: &std::collections::HashMap<TrackerTarget, Vec<SocketAddr>>,
    is_self: &dyn Fn(&SocketAddr) -> bool,
) -> TrackerDecision {
    decide_by(list, |t| match tracker_target(t) {
        Err(_) => Some(false),
        Ok(TrackerTarget::Addr(a)) => Some(tracker_addrs_ok(Some(&[a]), is_self)),
        Ok(n) => match resolved.get(&n) {
            Some(a) if !a.is_empty() => Some(tracker_addrs_ok(Some(a), is_self)),
            _ => None,
        },
    })
}

/// The same behind a proxy, by form alone: the proxy looks the names up, and nobody here may. None over UDP, which a
/// proxy does not carry. What a name leads to is the proxy's to say. With a proxy on this computer or in the home
/// network that can be the home network: a known gap.
pub fn decide_trackers_by_form(
    list: &[String],
    is_self: &dyn Fn(&SocketAddr) -> bool,
) -> TrackerDecision {
    decide_by(list, |t| match tracker_target(t) {
        _ if tracker_is_udp(t) => Some(false),
        Err(_) => Some(false),
        Ok(TrackerTarget::Addr(a)) => Some(tracker_addrs_ok(Some(&[a]), is_self)),
        // as a plugin's request: one of a home network would be answered by a proxy that is at home
        Ok(TrackerTarget::Name(n, ..)) => Some(public_name(&n)),
    })
}

pub fn tracker_is_udp(t: &str) -> bool {
    Url::parse(t.trim()).is_ok_and(|u| u.scheme() == "udp")
}

/// `usable`: may librqbit have this one now? `None`: its name did not answer.
fn decide_by(list: &[String], usable: impl Fn(&str) -> Option<bool>) -> TrackerDecision {
    let mut d = TrackerDecision::default();
    let mut unique: Vec<&String> = Vec::new();
    for t in list {
        if unique.contains(&t) {
            continue;
        }
        if t.len() > TRACKER_URL_MAX {
            d.over += 1;
            continue;
        }
        unique.push(t);
    }
    // Over the cap, trackers librqbit could ever use (their form passes) take the places first:
    // a usable one is never dropped for one that never will be. The order given is kept.
    if unique.len() > MAX_TRACKERS {
        let chosen: Vec<&String> = unique
            .iter()
            .filter(|t| tracker_target(t).is_ok())
            .chain(unique.iter().filter(|t| tracker_target(t).is_err()))
            .take(MAX_TRACKERS)
            .copied()
            .collect();
        d.over += unique.len() - MAX_TRACKERS;
        unique.retain(|t| chosen.contains(t));
    }
    for t in unique {
        d.keep.push(t.clone());
        match usable(t) {
            None => {
                d.skipped += 1;
                d.silent.push(t.clone());
            }
            Some(true) => d.usable.push(t.clone()),
            Some(false) => d.refused += 1,
        }
    }
    d
}

pub fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme()
        && a.host() == b.host()
        && a.port_or_known_default() == b.port_or_known_default()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    Get,
    Post,
    Head,
}

impl Method {
    pub fn as_str(self) -> &'static str {
        match self {
            Method::Get => "GET",
            Method::Post => "POST",
            Method::Head => "HEAD",
        }
    }
}

#[derive(Debug)]
pub struct FetchReq {
    pub url: Url,
    pub method: Method,
    /// Lowercase name, value; already filtered by the allowlist.
    pub headers: Vec<(String, String)>,
    pub dropped: Vec<String>,
    pub body: Option<Vec<u8>>,
    pub lan: bool,
    /// `hosts`: when present, the request URL and every redirect hop must match one.
    pub hosts: Option<Vec<String>>,
    pub max_bytes: u64,
    pub timeout: Duration,
}

pub const MAX_HOST_PATTERNS: usize = 32;

/// One `hosts` pattern: a lowercase ASCII host name (`example.org`, punycode `xn--…` included)
/// or `*.` + one. Labels 1-63 of `a-z 0-9 -`, not starting or ending with `-`, at most 253 in all,
/// no trailing dot, not all digits and dots (that would be an IPv4 address, which never matches).
pub fn host_pattern_ok(p: &str) -> bool {
    let name = p.strip_prefix("*.").unwrap_or(p);
    !name.is_empty()
        && name.len() <= 253
        && !name.bytes().all(|b| b.is_ascii_digit() || b == b'.')
        && name.split('.').all(|l| {
            !l.is_empty()
                && l.len() <= 63
                && !l.starts_with('-')
                && !l.ends_with('-')
                && l.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

/// Does the URL's host match a pattern? Compared on the URL parser's normalised ASCII host
/// (lowercase, punycode), trailing dot removed. `*.x` matches strict subdomains of `x` only;
/// IP-literal hosts never match.
pub fn host_matches(url: &Url, patterns: &[String]) -> bool {
    let Some(url::Host::Domain(d)) = url.host() else {
        return false;
    };
    let d = d.strip_suffix('.').unwrap_or(d);
    patterns.iter().any(|p| match p.strip_prefix("*.") {
        Some(base) => {
            d.len() > base.len() + 1
                && d.ends_with(base)
                && d.as_bytes()[d.len() - base.len() - 1] == b'.'
        }
        None => d == p,
    })
}

fn parse_hosts(v: Option<&Value>) -> Result<Option<Vec<String>>, Refusal> {
    let list = match v {
        None | Some(Value::Null) => return Ok(None),
        Some(Value::Array(a)) => a,
        Some(_) => return Err(bad("hosts must be an array of host patterns")),
    };
    if list.is_empty() || list.len() > MAX_HOST_PATTERNS {
        return Err(bad(format!(
            "hosts must list 1-{MAX_HOST_PATTERNS} patterns"
        )));
    }
    list.iter()
        .map(|p| match p.as_str() {
            Some(p) if host_pattern_ok(p) => Ok(p.to_string()),
            _ => Err(bad(
                "each hosts entry must be a lowercase host name or *. followed by one",
            )),
        })
        .collect::<Result<Vec<_>, _>>()
        .map(Some)
}

/// Lowercase name, value.
pub type Headers = Vec<(String, String)>;

/// A refused request: HTTP status and message.
pub type Refusal = (u16, String);

fn bad(m: impl Into<String>) -> Refusal {
    (400, m.into())
}

fn token_ok(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
}

/// Split the caller's headers into the forwarded ones and the dropped names.
pub fn filter_headers(h: Option<&Value>, lan: bool) -> Result<(Headers, Vec<String>), Refusal> {
    let map: Map<String, Value> = match h {
        None | Some(Value::Null) => Map::new(),
        Some(Value::Object(m)) => m.clone(),
        Some(_) => return Err(bad("headers must be an object of strings")),
    };
    if map.len() > MAX_HEADERS {
        return Err(bad(format!("at most {MAX_HEADERS} headers")));
    }
    let (mut keep, mut dropped) = (Vec::new(), Vec::new());
    for (k, v) in map {
        let Value::String(v) = v else {
            return Err(bad("header values must be strings"));
        };
        if !token_ok(&k) {
            return Err(bad("bad header name"));
        }
        if v.len() > MAX_HEADER_VALUE || v.bytes().any(|b| b == b'\r' || b == b'\n' || b == 0) {
            return Err(bad("bad header value"));
        }
        let name = k.to_ascii_lowercase();
        let allowed =
            FORWARD.contains(&name.as_str()) || (lan && FORWARD_LAN.contains(&name.as_str()));
        if allowed {
            keep.push((name, v));
        } else {
            dropped.push(name);
        }
    }
    if !keep.iter().any(|(k, _)| k == "user-agent") {
        keep.push(("user-agent".into(), DEFAULT_USER_AGENT.into()));
    }
    keep.sort();
    dropped.sort();
    Ok((keep, dropped))
}

fn limit(
    v: Option<&Value>,
    name: &str,
    default: u64,
    (min, max): (u64, u64),
) -> Result<u64, Refusal> {
    match v {
        None | Some(Value::Null) => Ok(default),
        Some(n) => match n.as_u64() {
            Some(n) if n >= 1 => Ok(n.clamp(min, max)),
            _ => Err(bad(format!("{name} must be a positive integer"))),
        },
    }
}

/// The JSON body of `POST /fetch`.
pub fn parse_request(body: &[u8]) -> Result<FetchReq, Refusal> {
    let v: Value = serde_json::from_slice(body).map_err(|_| bad("body must be JSON"))?;
    let Value::Object(o) = v else {
        return Err(bad("body must be a JSON object"));
    };
    let Some(Value::String(raw)) = o.get("url") else {
        return Err(bad("url must be a string"));
    };
    if raw.len() > MAX_URL {
        return Err(bad("url too long"));
    }
    let url = Url::parse(raw).map_err(|_| bad("url is not an absolute URL"))?;
    let method = match o.get("method") {
        None | Some(Value::Null) => Method::Get,
        Some(Value::String(m)) => match m.to_ascii_uppercase().as_str() {
            "GET" => Method::Get,
            "POST" => Method::Post,
            "HEAD" => Method::Head,
            _ => return Err(bad("method must be GET, POST or HEAD")),
        },
        Some(_) => return Err(bad("method must be GET, POST or HEAD")),
    };
    let lan = match o.get("lan") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(_) => return Err(bad("lan must be a boolean")),
    };
    let body = match o.get("body") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => {
            if s.len() > MAX_REQUEST_BODY {
                return Err((413, "request body over 256 KiB".into()));
            }
            if method != Method::Post {
                return Err(bad("body is only allowed with POST"));
            }
            Some(s.clone().into_bytes())
        }
        Some(_) => return Err(bad("body must be a string")),
    };
    let (headers, dropped) = filter_headers(o.get("headers"), lan)?;
    let hosts = parse_hosts(o.get("hosts"))?;
    if lan && hosts.is_some() {
        return Err(bad(
            "hosts cannot be combined with lan: the discovered renderers are its scope",
        ));
    }
    Ok(FetchReq {
        url,
        method,
        headers,
        dropped,
        body,
        lan,
        hosts,
        max_bytes: limit(
            o.get("maxBytes"),
            "maxBytes",
            DEFAULT_MAX_BYTES,
            (1, HARD_MAX_BYTES),
        )?,
        timeout: Duration::from_millis(limit(
            o.get("timeoutMs"),
            "timeoutMs",
            DEFAULT_TIMEOUT_MS,
            (MIN_TIMEOUT_MS, HARD_TIMEOUT_MS),
        )?),
    })
}

/// The next hop of a redirect, or `None` to hand the 3xx back to the caller.
#[derive(Debug, PartialEq, Eq)]
pub struct Hop {
    pub url: Url,
    pub method: Method,
    pub keep_body: bool,
    pub cross_origin: bool,
}

pub fn redirect(
    status: u16,
    location: Option<&str>,
    cur: &Url,
    method: Method,
    has_body: bool,
) -> Option<Hop> {
    if !matches!(status, 301 | 302 | 303 | 307 | 308) {
        return None;
    }
    let mut next = cur.join(location?).ok()?;
    next.set_fragment(None);
    let cross = !same_origin(cur, &next);
    let (method, keep_body) = match status {
        // Browsers turn these into GET (HEAD stays HEAD) and drop the body.
        301 | 302 if method == Method::Post => (Method::Get, false),
        303 if method != Method::Head => (Method::Get, false),
        301..=303 => (method, false),
        // 307/308 keep method and body; a body never crosses origins, so hand it back.
        _ if cross && has_body => return None,
        _ => (method, has_body),
    };
    Some(Hop {
        url: next,
        method,
        keep_body,
        cross_origin: cross,
    })
}

/// Headers still sent after a redirect: everything on the same origin, a fixed few across.
pub fn headers_after_redirect(
    h: &[(String, String)],
    cross: bool,
    keep_body: bool,
) -> Vec<(String, String)> {
    h.iter()
        .filter(|(k, _)| {
            if cross {
                KEEP_ACROSS_ORIGINS.contains(&k.as_str())
            } else {
                keep_body || k != "content-type"
            }
        })
        .cloned()
        .collect()
}

/// `X-Mote-Dropped`: caller-supplied names, already token-checked, so a valid header value.
pub fn dropped_header(names: &[String]) -> String {
    names.join(", ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v4(s: &str) -> Ipv4Addr {
        s.parse().unwrap()
    }
    fn v6(s: &str) -> Ipv6Addr {
        s.parse().unwrap()
    }
    fn u(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn behind_a_proxy_a_trackers_name_has_to_look_public() {
        let judge = |l: &[&str]| {
            let l: Vec<String> = l.iter().map(|s| s.to_string()).collect();
            decide_trackers_by_form(&l, &|_| false)
        };
        let home = [
            "http://nas.local/announce",
            "http://x.lan:8080/announce",
            "https://router.home.arpa/announce",
            "http://a.internal./announce",
        ];
        for t in home {
            let d = judge(&[t]);
            assert!(d.usable.is_empty() && d.refused == 1, "{t}");
        }
        let public = ["http://tracker.example.org/announce"];
        assert_eq!(judge(&public).usable, public);
    }

    #[test]
    fn a_name_for_the_proxy_is_one_of_the_public_internet() {
        for h in [
            "a.example",
            "A.Example.",
            "xn--bcher-kva.example",
            "1.2.example",
            "0x7f.example",
        ] {
            assert!(public_name(h), "{h}");
        }
        for h in [
            "",
            ".",
            "localhost",
            "LOCALHOST.",
            "a.localhost",
            "nas",
            "nas.",
            "nas.local",
            "x.lan.",
            "x.home.arpa",
            "x.INTERNAL",
            "10.0.0.1",
            "127.1",
            "10.0.0.0x1",
            "0X7f.0x1",
            "a.example..",
        ] {
            assert!(!public_name(h), "{h}");
        }
    }

    #[test]
    fn ipv4_public_and_blocked() {
        for ok in [
            "8.8.8.8",
            "1.1.1.1",
            "93.184.216.34",
            "100.63.255.255",
            "100.128.0.1",
            "172.32.0.1",
            "192.0.3.1",
            "198.20.0.1",
            "223.255.255.254",
        ] {
            assert!(v4_public(v4(ok)), "{ok} is public");
        }
        for no in [
            "0.0.0.0",
            "0.1.2.3",
            "10.0.0.1",
            "10.255.255.255",
            "100.64.0.1",
            "100.127.255.254",
            "127.0.0.1",
            "127.255.255.255",
            "169.254.169.254",
            "172.16.0.1",
            "172.31.255.255",
            "192.0.0.8",
            "192.0.2.1",
            "192.88.99.1",
            "192.168.1.1",
            "198.18.0.1",
            "198.19.255.255",
            "198.51.100.7",
            "203.0.113.9",
            "224.0.0.251",
            "239.255.255.250",
            "240.0.0.1",
            "255.255.255.255",
        ] {
            assert!(!v4_public(v4(no)), "{no} must be blocked");
        }
    }

    #[test]
    fn ipv6_public_and_blocked() {
        for ok in [
            "2606:4700:4700::1111",
            "2a00:1450:4001::1",
            "2001:4860:4860::8888",
            "64:ff9b::808:808",
            "::ffff:8.8.8.8",
        ] {
            assert!(v6_public(v6(ok)), "{ok} is public");
        }
        for no in [
            "::",
            "::1",
            "::127.0.0.1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
            "::ffff:169.254.169.254",
            "::ffff:192.168.0.1",
            "64:ff9b::7f00:1",
            "64:ff9b::a00:1",
            "64:ff9b:1::1",
            "fe80::1",
            "fc00::1",
            "fd12:3456::1",
            "fec0::1",
            "ff02::1",
            "ff05::c",
            "2001:db8::1",
            "2001::1",
            "2001:10::1",
            "2002:7f00:1::1",
            "3fff::1",
            "100::1",
        ] {
            assert!(!v6_public(v6(no)), "{no} must be blocked");
        }
    }

    #[test]
    fn private_v4_is_rfc1918_only() {
        assert!(v4_private(v4("10.1.2.3")));
        assert!(v4_private(v4("172.20.0.5")));
        assert!(v4_private(v4("192.168.0.10")));
        assert!(!v4_private(v4("172.32.0.1")));
        assert!(!v4_private(v4("127.0.0.1")));
        assert!(!v4_private(v4("8.8.8.8")));
        assert!(!v4_private(v4("169.254.1.1")));
        assert!(!v4_private(v4("100.64.0.1")));
    }

    #[test]
    fn this_machine_and_its_ipv6_link_are_refused() {
        let ip = |s: &str| s.parse::<IpAddr>().unwrap();
        // IPv4: only "is it us" can be told.
        assert!(local_or_on_link(ip("203.0.113.5"), Some(ip("203.0.113.5"))));
        assert!(!local_or_on_link(
            ip("93.184.216.34"),
            Some(ip("192.168.1.20"))
        ));
        assert!(
            !local_or_on_link(ip("203.0.113.6"), Some(ip("203.0.113.5"))),
            "v4 prefix unknown"
        );
        assert!(
            local_or_on_link(ip("::ffff:203.0.113.5"), Some(ip("203.0.113.5"))),
            "mapped"
        );
        // IPv6: us, or the same /64.
        assert!(local_or_on_link(
            ip("2001:470:1:2::10"),
            Some(ip("2001:470:1:2::10"))
        ));
        assert!(
            local_or_on_link(ip("2001:470:1:2:abcd::1"), Some(ip("2001:470:1:2::10"))),
            "same /64"
        );
        assert!(
            !local_or_on_link(ip("2001:470:1:3::1"), Some(ip("2001:470:1:2::10"))),
            "other /64"
        );
        assert!(!local_or_on_link(
            ip("2606:4700::1111"),
            Some(ip("2001:470:1:2::10"))
        ));
        assert!(!local_or_on_link(
            ip("2606:4700::1111"),
            Some(ip("192.168.1.20"))
        ));
        assert!(
            !local_or_on_link(ip("2606:4700::1111"), None),
            "no route: the connect fails anyway"
        );
    }

    #[test]
    fn block_messages_are_a_fixed_set() {
        let all = [
            Block::BadUrl("x"),
            Block::Scheme,
            Block::Userinfo,
            Block::Port(25),
            Block::Address,
            Block::Resolves,
            Block::Local,
            Block::NotRenderer,
            Block::Hosts,
            Block::HostsRedirect,
        ];
        for b in &all {
            assert!(BLOCK_MESSAGES.contains(&b.message()), "{b:?}");
            assert!(
                !b.message().chars().any(|c| c.is_ascii_digit()),
                "no address or port in {b:?}"
            );
        }
        assert_eq!(
            Block::Port(25).message(),
            Block::Port(8).message(),
            "payload never shows"
        );
        assert_eq!(Block::Hosts.message(), "blocked (hosts)");
        assert_eq!(
            Block::HostsRedirect.message(),
            "blocked (hosts): a redirect left the allowed hosts"
        );
    }

    #[test]
    fn host_patterns() {
        for ok in [
            "example.org",
            "*.example.org",
            "localhost",
            "xn--bcher-kva.example",
            "a-b.c1.io",
            "*.co.uk",
        ] {
            assert!(host_pattern_ok(ok), "{ok}");
        }
        for no in [
            "",
            "*",
            "*.",
            "Example.org",
            "example.org.",
            ".example.org",
            "ex ample.org",
            "*.*.org",
            "a.*.org",
            "example.org/",
            "http://example.org",
            "-a.org",
            "a-.org",
            "127.0.0.1",
            "1.2.3",
            "[::1]",
            "a..b",
            "bücher.example",
            &format!("{}.org", "a".repeat(64)),
        ] {
            assert!(!host_pattern_ok(no), "{no:?}");
        }
    }

    #[test]
    fn host_matching() {
        let p = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let m = |url: &str, pats: &[&str]| host_matches(&u(url), &p(pats));
        assert!(m("https://example.org/x", &["example.org"]));
        assert!(m("https://EXAMPLE.org/", &["example.org"]), "case");
        assert!(m("https://example.org./", &["example.org"]), "trailing dot");
        assert!(m("https://a.example.org/", &["*.example.org"]));
        assert!(
            m("https://b.a.example.org/", &["*.example.org"]),
            "any depth"
        );
        assert!(
            !m("https://example.org/", &["*.example.org"]),
            "apex not matched by the wildcard"
        );
        assert!(m("https://example.org/", &["*.example.org", "example.org"]));
        assert!(
            !m("https://evilexample.org/", &["example.org"]),
            "suffix trick"
        );
        assert!(
            !m("https://evilexample.org/", &["*.example.org"]),
            "suffix trick, wildcard"
        );
        assert!(!m("https://example.org.evil.com/", &["example.org"]));
        assert!(
            !m("https://sub.example.org/", &["example.org"]),
            "exact means exact"
        );
        assert!(
            !m("https://93.184.216.34/", &["93.184.216.34"]),
            "IP literals never match"
        );
        assert!(!m("http://[2606:4700::1111]/", &["*.example.org"]));
        assert!(
            m("https://bücher.example/", &["xn--bcher-kva.example"]),
            "punycode"
        );
        assert!(m(
            "https://www.bücher.example/",
            &["*.xn--bcher-kva.example"]
        ));
        assert!(!m("https://other.org/", &[]));
    }

    #[test]
    fn hosts_field() {
        let r = parse_request(
            br#"{"url":"https://a.example.org/","hosts":["*.example.org","example.org"]}"#,
        )
        .unwrap();
        assert_eq!(
            r.hosts,
            Some(vec!["*.example.org".to_string(), "example.org".to_string()])
        );
        assert_eq!(
            parse_request(br#"{"url":"https://a.org/"}"#).unwrap().hosts,
            None
        );
        let code = |b: &str| parse_request(b.as_bytes()).unwrap_err().0;
        assert_eq!(code(r#"{"url":"https://a.org/","hosts":[]}"#), 400);
        assert_eq!(code(r#"{"url":"https://a.org/","hosts":"a.org"}"#), 400);
        assert_eq!(code(r#"{"url":"https://a.org/","hosts":["A.org"]}"#), 400);
        assert_eq!(code(r#"{"url":"https://a.org/","hosts":[1]}"#), 400);
        assert_eq!(
            code(r#"{"url":"http://192.168.1.4/","lan":true,"hosts":["a.org"]}"#),
            400
        );
        let many: Vec<String> = (0..33).map(|i| format!("\"h{i}.org\"")).collect();
        assert_eq!(
            code(&format!(
                r#"{{"url":"https://a.org/","hosts":[{}]}}"#,
                many.join(",")
            )),
            400
        );
    }

    #[test]
    fn tracker_forms() {
        let ok = |t: &str| tracker_target(t).is_ok();
        let why = |t: &str| tracker_target(t).unwrap_err();
        assert_eq!(
            tracker_target("udp://tracker.opentrackr.org:1337/announce"),
            Ok(TrackerTarget::Name("tracker.opentrackr.org".into(), 1337))
        );
        assert_eq!(
            tracker_target("https://Tracker.Example.org/announce"),
            Ok(TrackerTarget::Name("tracker.example.org".into(), 443))
        );
        assert_eq!(
            tracker_target("http://93.184.216.34:6969/announce"),
            Ok(TrackerTarget::Addr("93.184.216.34:6969".parse().unwrap()))
        );
        assert_eq!(
            tracker_target("udp://93.184.216.34:6969"),
            Ok(TrackerTarget::Addr("93.184.216.34:6969".parse().unwrap())),
            "udp literal, opaque host"
        );
        assert!(ok("udp://[2606:4700::1111]:80"));
        assert!(ok("http://t.example.org./announce"), "trailing dot");
        // Loopback, private, link-local, CGNAT, unique-local, mapped.
        for t in [
            "http://127.0.0.1/announce",
            "udp://127.0.0.1:6969",
            "http://[::1]:80/a",
            "udp://[::1]:6969",
            "http://192.168.1.1:8080/a",
            "udp://10.0.0.2:6969",
            "http://172.16.5.4/a",
            "http://169.254.169.254/latest",
            "udp://100.64.1.1:6969",
            "http://[fd00::1]/a",
            "udp://[fe80::1]:6969",
            "http://[::ffff:127.0.0.1]/a",
            "udp://[::ffff:192.168.0.1]:1",
            "http://0.0.0.0/a",
        ] {
            assert_eq!(why(t), "address", "{t}");
        }
        // Decimal, hex and short IPv4 spellings: normalised for http, refused as spellings for udp.
        assert_eq!(why("http://2130706433/a"), "address");
        assert_eq!(why("http://0x7f.1/a"), "address");
        assert_eq!(why("udp://2130706433:6969"), "address spelling");
        assert_eq!(why("udp://0x7f.1:6969"), "address spelling");
        assert_eq!(why("udp://127.1:6969"), "address spelling");
        assert_eq!(why("udp://0177.0.0.1:6969"), "address spelling");
        for t in [
            "http://localhost/a",
            "udp://localhost:6969",
            "http://tracker.localhost/a",
            "udp://nas:6969",
            "http://router/a",
            "http://localhost./a",
        ] {
            assert_eq!(why(t), "local name", "{t}");
        }
        assert_eq!(why("http://user:pw@t.example.org/a"), "credentials");
        assert_eq!(why("udp://user@t.example.org:6969"), "credentials");
        for t in [
            "ws://t.example.org/a",
            "wss://t.example.org/a",
            "ftp://t.example.org/a",
            "file:///etc/passwd",
            "dht://x",
        ] {
            assert_eq!(why(t), "scheme", "{t}");
        }
        assert_eq!(why("udp://t.example.org"), "no port");
        assert_eq!(why("http://t.example.org:25/a"), "port");
        assert_eq!(why("udp://t.example.org:0"), "port");
        assert_eq!(why("not a url"), "not a URL");
    }

    #[test]
    fn tracker_addresses_after_resolution() {
        let a = |s: &str| s.parse::<SocketAddr>().unwrap();
        let none = |_: &SocketAddr| false;
        assert!(tracker_addrs_ok(Some(&[a("93.184.216.34:80")]), &none));
        assert!(tracker_addrs_ok(
            Some(&[a("93.184.216.34:80"), a("[2606:4700::1]:80")]),
            &none
        ));
        assert!(
            !tracker_addrs_ok(Some(&[a("93.184.216.34:80"), a("127.0.0.1:80")]), &none),
            "any private refuses"
        );
        assert!(!tracker_addrs_ok(Some(&[a("192.168.1.2:80")]), &none));
        assert!(!tracker_addrs_ok(Some(&[]), &none));
        assert!(!tracker_addrs_ok(None, &none), "did not resolve");
        let me = |x: &SocketAddr| {
            x.ip() == "203.0.113.7".parse::<IpAddr>().unwrap()
                || x.ip() == "93.184.216.99".parse::<IpAddr>().unwrap()
        };
        assert!(
            !tracker_addrs_ok(Some(&[a("93.184.216.99:80")]), &me),
            "this machine"
        );
    }

    #[test]
    fn deciding_a_mixed_list_uses_exactly_the_public_ones() {
        let a = |s: &str| s.parse::<SocketAddr>().unwrap();
        let resolved: std::collections::HashMap<TrackerTarget, Vec<SocketAddr>> = [
            (
                TrackerTarget::Name("good.example.org".into(), 6969),
                vec![a("93.184.216.34:6969")],
            ),
            (
                TrackerTarget::Name("rebind.example.org".into(), 8080),
                vec![a("127.0.0.1:8080")],
            ),
            (
                TrackerTarget::Name("lan.example.org".into(), 80),
                vec![a("192.168.1.10:80")],
            ),
        ]
        .into_iter()
        .collect();
        let list: Vec<String> = [
            "udp://good.example.org:6969/announce",
            "http://rebind.example.org:8080/announce",
            "http://lan.example.org/announce",
            "udp://dead.example.org:6969",
            "udp://127.0.0.1:6969",
            "http://93.184.216.34/announce",
            "udp://good.example.org:6969/announce",
            "ws://good.example.org/",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let d = decide_trackers(&list, &resolved, &|_| false);
        assert_eq!(
            d.usable,
            [
                "udp://good.example.org:6969/announce",
                "http://93.184.216.34/announce"
            ]
        );
        // Every one is stored as given, once: the check decides only what librqbit gets.
        let mut once = list.clone();
        once.remove(6);
        assert_eq!(d.keep, once);
        assert_eq!(
            (d.refused, d.skipped, d.over),
            (4, 1, 0),
            "duplicates are not counted"
        );
        let many: Vec<String> = (0..40)
            .map(|i| format!("http://93.184.216.34/a{i}"))
            .collect();
        let d = decide_trackers(&many, &resolved, &|_| false);
        assert_eq!(
            (d.keep.len(), d.usable.len(), d.over),
            (MAX_TRACKERS, MAX_TRACKERS, 8)
        );
        let long = vec![format!(
            "udp://{}.example.org:1",
            "a".repeat(TRACKER_URL_MAX)
        )];
        let d = decide_trackers(&long, &resolved, &|_| false);
        assert!(d.keep.is_empty() && d.over == 1);
    }

    /// The cases the page's `shareTrackers` is tested against too (`test/codec.test.js`).
    fn shared_cases() -> (Vec<String>, Vec<String>) {
        let v: serde_json::Value =
            serde_json::from_str(include_str!("../testdata/shareable-trackers.json")).unwrap();
        let list = |k: &str| -> Vec<String> {
            v[k].as_array()
                .unwrap()
                .iter()
                .map(|s| s.as_str().unwrap().to_string())
                .collect()
        };
        (list("pass"), list("refuse"))
    }

    #[test]
    fn only_trackers_that_say_nothing_private_may_leave_the_owner() {
        let (pass, refuse) = shared_cases();
        assert!(pass.len() >= 40 && refuse.len() >= 25);
        for t in &pass {
            assert!(tracker_shareable(t), "{t}");
        }
        for t in &refuse {
            assert!(!tracker_shareable(t), "{t}");
        }
        for t in crate::trackers::FALLBACK {
            assert!(pass.iter().any(|p| p == t), "{t} not in the shared table");
            assert!(tracker_shareable(t), "{t}");
        }
        // The bridge alone takes a public IPv4 literal (the page refuses every literal).
        assert!(tracker_shareable("udp://93.184.216.34:6969/announce"));
        let list: Vec<String> = ["udp://nas:6969", "udp://tracker.example.org:1337"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(shareable_trackers(&list), list[1..]);
    }

    #[test]
    fn over_the_cap_a_usable_tracker_is_never_dropped_for_one_that_never_will_be() {
        let mut list: Vec<String> = (0..32)
            .map(|i| format!("wss://ws{i}.example.org/announce"))
            .collect();
        list.push("udp://93.184.216.34:6969/announce".into());
        let d = decide_trackers(&list, &std::collections::HashMap::new(), &|_| false);
        assert_eq!(d.keep.len(), MAX_TRACKERS);
        assert_eq!(d.usable, ["udp://93.184.216.34:6969/announce"]);
        assert_eq!(d.over, 1);
        assert_eq!(d.keep[..31], list[..31], "the order given is kept");
        assert_eq!(d.keep[31], list[32]);
        // Under the cap nothing moves.
        let d = decide_trackers(&list[1..], &std::collections::HashMap::new(), &|_| false);
        assert_eq!(d.keep, list[1..]);
    }

    #[test]
    fn every_tracker_is_stored_and_only_public_ones_are_usable() {
        let a = |s: &str| s.parse::<SocketAddr>().unwrap();
        let list: Vec<String> = [
            "udp://tracker.example.org:1337/announce",
            "https://other.example.net/announce",
            "udp://nas:6969",
            "udp://10.0.0.5:6969",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        // No network: nothing answered at all.
        let none = std::collections::HashMap::new();
        let d = decide_trackers(&list, &none, &|_| false);
        assert_eq!(d.keep, list, "all stored");
        assert!(d.usable.is_empty());
        assert_eq!(
            (d.refused, d.skipped),
            (2, 2),
            "form rules still refuse use"
        );
        // An answer with no address counts as no answer.
        let empty = [(
            TrackerTarget::Name("tracker.example.org".into(), 1337),
            vec![],
        )]
        .into_iter()
        .collect();
        let d = decide_trackers(&list, &empty, &|_| false);
        assert_eq!((d.usable.len(), d.skipped), (0, 2));
        // Once it answers, a public address makes it usable and a private one refuses it.
        let answered = [
            (
                TrackerTarget::Name("tracker.example.org".into(), 1337),
                vec![a("93.184.216.34:1337")],
            ),
            (
                TrackerTarget::Name("other.example.net".into(), 443),
                vec![a("192.168.0.9:443")],
            ),
        ]
        .into_iter()
        .collect();
        let d = decide_trackers(&list, &answered, &|_| false);
        assert_eq!(d.keep, list, "a private answer refuses use, never storage");
        assert_eq!(d.usable, list[..1]);
        assert_eq!((d.refused, d.skipped), (3, 0));
        // This machine's own address is refused like a private one.
        let d = decide_trackers(&list[..1], &answered, &|_| true);
        assert!(d.usable.is_empty() && d.refused == 1 && d.keep == list[..1]);
    }

    #[test]
    fn ports() {
        for p in [80, 443, 8080, 8443, 3000, 49152] {
            assert!(port_ok(p));
        }
        for p in [0, 22, 25, 110, 143, 465, 587, 993, 6667, 5060] {
            assert!(!port_ok(p), "{p}");
        }
    }

    #[test]
    fn url_rules_public() {
        let s = Scope::Public;
        assert_eq!(
            check_url(&u("https://example.com/x?y#z"), &s),
            Ok(Dest::Name("example.com".into(), 443))
        );
        assert_eq!(
            check_url(&u("http://example.com:8080/"), &s),
            Ok(Dest::Name("example.com".into(), 8080))
        );
        assert_eq!(
            check_url(&u("https://8.8.8.8/"), &s),
            Ok(Dest::Addr("8.8.8.8:443".parse().unwrap()))
        );
        assert_eq!(check_url(&u("ftp://example.com/"), &s), Err(Block::Scheme));
        assert_eq!(check_url(&u("file:///etc/passwd"), &s), Err(Block::Scheme));
        assert_eq!(check_url(&u("data:text/plain,hi"), &s), Err(Block::Scheme));
        assert_eq!(check_url(&u("ws://example.com/"), &s), Err(Block::Scheme));
        assert_eq!(
            check_url(&u("https://a:b@example.com/"), &s),
            Err(Block::Userinfo)
        );
        assert_eq!(
            check_url(&u("https://a@example.com/"), &s),
            Err(Block::Userinfo)
        );
        assert_eq!(
            check_url(&u("http://example.com:25/"), &s),
            Err(Block::Port(25))
        );
        assert_eq!(check_url(&u("http://127.0.0.1/"), &s), Err(Block::Address));
        assert_eq!(
            check_url(&u("http://192.168.1.1:8080/"), &s),
            Err(Block::Address)
        );
        assert_eq!(
            check_url(&u("http://169.254.169.254/latest/"), &s),
            Err(Block::Address)
        );
        assert_eq!(check_url(&u("http://[::1]/"), &s), Err(Block::Address));
        assert_eq!(
            check_url(&u("http://[::ffff:127.0.0.1]/"), &s),
            Err(Block::Address)
        );
        assert_eq!(check_url(&u("http://[fe80::1]/"), &s), Err(Block::Address));
    }

    #[test]
    fn url_odd_ipv4_spellings_are_normalised_then_blocked() {
        let s = Scope::Public;
        // The WHATWG parser turns these into 127.0.0.1 / 10.0.0.1 before we look.
        for raw in [
            "http://2130706433/",
            "http://0x7f.1/",
            "http://0177.0.0.1/",
            "http://127.1/",
            "http://012.0.0.1/",
        ] {
            assert_eq!(check_url(&u(raw), &s), Err(Block::Address), "{raw}");
        }
        // A name that only looks local is resolved and judged by its addresses.
        assert_eq!(
            check_url(&u("http://localhost/"), &s),
            Ok(Dest::Name("localhost".into(), 80))
        );
    }

    #[test]
    fn resolved_addresses_must_all_be_public() {
        let s = Scope::Public;
        let a = |x: &str| x.parse::<SocketAddr>().unwrap();
        assert!(addrs_ok("ex.com", &[a("93.184.216.34:443")], &s).is_ok());
        assert!(addrs_ok(
            "ex.com",
            &[a("93.184.216.34:443"), a("[2606:4700::1]:443")],
            &s
        )
        .is_ok());
        assert_eq!(
            addrs_ok("ex.com", &[a("93.184.216.34:443"), a("127.0.0.1:443")], &s),
            Err(Block::Resolves)
        );
        assert!(addrs_ok("ex.com", &[a("10.0.0.5:80")], &s).is_err());
        assert!(addrs_ok("ex.com", &[a("[::1]:80")], &s).is_err());
        assert!(addrs_ok("ex.com", &[], &s).is_err(), "nothing resolved");
        assert!(
            !Block::Resolves.message().contains("ex.com"),
            "never echoes the name"
        );
    }

    #[test]
    fn lan_scope_only_reaches_recorded_renderers() {
        let r: SocketAddrV4 = "192.168.1.40:49152".parse().unwrap();
        let s = Scope::Lan([r].into_iter().collect());
        assert_eq!(
            check_url(&u("http://192.168.1.40:49152/desc.xml"), &s),
            Ok(Dest::Addr(SocketAddr::V4(r)))
        );
        assert_eq!(
            check_url(&u("http://192.168.1.40:49153/"), &s),
            Err(Block::NotRenderer),
            "other port"
        );
        assert_eq!(
            check_url(&u("http://192.168.1.41:49152/"), &s),
            Err(Block::NotRenderer),
            "other host"
        );
        assert_eq!(
            check_url(&u("https://192.168.1.40:49152/"), &s),
            Err(Block::Scheme),
            "https"
        );
        assert_eq!(
            check_url(&u("http://tv.local:49152/"), &s),
            Err(Block::NotRenderer),
            "name"
        );
        assert_eq!(
            check_url(&u("http://8.8.8.8/"), &s),
            Err(Block::NotRenderer),
            "public is not lan"
        );
        assert_eq!(
            check_url(&u("http://127.0.0.1:49152/"), &s),
            Err(Block::NotRenderer)
        );
        let empty = Scope::Lan(HashSet::new());
        assert_eq!(
            check_url(&u("http://192.168.1.40:49152/"), &empty),
            Err(Block::NotRenderer)
        );
        // Public scope never reaches a renderer.
        assert_eq!(
            check_url(&u("http://192.168.1.40:49152/"), &Scope::Public),
            Err(Block::Address)
        );
    }

    #[test]
    fn headers_allowlist() {
        let h = serde_json::json!({
            "Accept": "text/html", "Cookie": "a=b", "Authorization": "x", "Host": "evil",
            "Origin": "https://x", "Referer": "https://x", "Proxy-Authorization": "x",
            "X-Forwarded-For": "1.2.3.4", "Range": "bytes=0-1", "SOAPAction": "\"x\""
        });
        let (keep, dropped) = filter_headers(Some(&h), false).unwrap();
        let names: Vec<&str> = keep.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(names, ["accept", "range", "user-agent"]);
        assert!(keep.contains(&("user-agent".into(), DEFAULT_USER_AGENT.into())));
        assert_eq!(
            dropped,
            [
                "authorization",
                "cookie",
                "host",
                "origin",
                "proxy-authorization",
                "referer",
                "soapaction",
                "x-forwarded-for"
            ]
        );
        let (keep, dropped) = filter_headers(Some(&h), true).unwrap();
        assert!(
            keep.iter().any(|(k, _)| k == "soapaction"),
            "lan allows SOAPAction"
        );
        assert!(!dropped.contains(&"soapaction".to_string()));
        assert!(dropped.contains(&"cookie".to_string()));
        let ua = serde_json::json!({"User-Agent": "Plugin/1"});
        let (keep, _) = filter_headers(Some(&ua), false).unwrap();
        assert_eq!(keep, [("user-agent".to_string(), "Plugin/1".to_string())]);
    }

    #[test]
    fn headers_malformed() {
        assert!(filter_headers(Some(&serde_json::json!({"a": 1})), false).is_err());
        assert!(filter_headers(Some(&serde_json::json!({"a b": "x"})), false).is_err());
        assert!(filter_headers(
            Some(&serde_json::json!({"Accept": "x\r\nCookie: y"})),
            false
        )
        .is_err());
        assert!(filter_headers(Some(&serde_json::json!(["accept"])), false).is_err());
        let many: Map<String, Value> = (0..40)
            .map(|i| (format!("h{i}"), Value::from("v")))
            .collect();
        assert!(filter_headers(Some(&Value::Object(many)), false).is_err());
    }

    #[test]
    fn request_parsing_and_limits() {
        let r = parse_request(br#"{"url":"https://example.com/a"}"#).unwrap();
        assert_eq!(r.method, Method::Get);
        assert_eq!(r.max_bytes, DEFAULT_MAX_BYTES);
        assert_eq!(r.timeout, Duration::from_millis(DEFAULT_TIMEOUT_MS));
        assert!(!r.lan);
        let r = parse_request(
            br#"{"url":"https://example.com/a","method":"post","body":"q=1","maxBytes":99999999,"timeoutMs":99999999,"lan":false}"#,
        )
        .unwrap();
        assert_eq!(r.method, Method::Post);
        assert_eq!(r.body.as_deref(), Some(&b"q=1"[..]));
        assert_eq!(r.max_bytes, HARD_MAX_BYTES, "clamped");
        assert_eq!(r.timeout, Duration::from_millis(HARD_TIMEOUT_MS), "clamped");
        let code = |b: &[u8]| parse_request(b).unwrap_err().0;
        assert_eq!(code(b"nope"), 400);
        assert_eq!(code(br#"[1]"#), 400);
        assert_eq!(code(br#"{}"#), 400);
        assert_eq!(code(br#"{"url":"/relative"}"#), 400);
        assert_eq!(code(br#"{"url":"https://x.com","method":"PUT"}"#), 400);
        assert_eq!(
            code(br#"{"url":"https://x.com","body":"x"}"#),
            400,
            "body with GET"
        );
        assert_eq!(code(br#"{"url":"https://x.com","maxBytes":0}"#), 400);
        assert_eq!(code(br#"{"url":"https://x.com","timeoutMs":-1}"#), 400);
        assert_eq!(code(br#"{"url":"https://x.com","timeoutMs":1.5}"#), 400);
        let r = parse_request(br#"{"url":"https://x.com","timeoutMs":1}"#).unwrap();
        assert_eq!(
            r.timeout,
            Duration::from_millis(MIN_TIMEOUT_MS),
            "raised to the floor"
        );
        assert_eq!(code(br#"{"url":"https://x.com","lan":"yes"}"#), 400);
        let big = format!(
            r#"{{"url":"https://x.com","method":"POST","body":"{}"}}"#,
            "a".repeat(MAX_REQUEST_BODY + 1)
        );
        assert_eq!(code(big.as_bytes()), 413);
        let ok = format!(
            r#"{{"url":"https://x.com","method":"POST","body":"{}"}}"#,
            "a".repeat(MAX_REQUEST_BODY)
        );
        assert!(parse_request(ok.as_bytes()).is_ok());
    }

    #[test]
    fn redirects() {
        let cur = u("https://a.com/x");
        let h = redirect(302, Some("/y#f"), &cur, Method::Get, false).unwrap();
        assert_eq!(h.url.as_str(), "https://a.com/y");
        assert!(!h.cross_origin);
        let h = redirect(301, Some("https://b.com/"), &cur, Method::Post, true).unwrap();
        assert_eq!(
            (h.method, h.keep_body, h.cross_origin),
            (Method::Get, false, true)
        );
        let h = redirect(303, Some("/z"), &cur, Method::Post, true).unwrap();
        assert_eq!((h.method, h.keep_body), (Method::Get, false));
        let h = redirect(307, Some("/z"), &cur, Method::Post, true).unwrap();
        assert_eq!(
            (h.method, h.keep_body),
            (Method::Post, true),
            "same origin keeps the body"
        );
        assert_eq!(
            redirect(308, Some("https://b.com/"), &cur, Method::Post, true),
            None,
            "a body never crosses origins"
        );
        let h = redirect(308, Some("http://a.com/"), &cur, Method::Get, false).unwrap();
        assert!(h.cross_origin, "scheme change is another origin");
        assert_eq!(redirect(200, Some("/y"), &cur, Method::Get, false), None);
        assert_eq!(redirect(302, None, &cur, Method::Get, false), None);
        assert_eq!(redirect(304, Some("/y"), &cur, Method::Get, false), None);
    }

    #[test]
    fn headers_across_origins() {
        let h: Vec<(String, String)> = [
            ("accept", "a"),
            ("content-type", "c"),
            ("range", "r"),
            ("soapaction", "s"),
            ("user-agent", "u"),
        ]
        .iter()
        .map(|(a, b)| (a.to_string(), b.to_string()))
        .collect();
        let names = |v: Vec<(String, String)>| v.into_iter().map(|(k, _)| k).collect::<Vec<_>>();
        assert_eq!(
            names(headers_after_redirect(&h, true, false)),
            ["accept", "user-agent"]
        );
        assert_eq!(
            names(headers_after_redirect(&h, false, false)),
            ["accept", "range", "soapaction", "user-agent"]
        );
        assert_eq!(names(headers_after_redirect(&h, false, true)).len(), 5);
    }
}
