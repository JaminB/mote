//! The addresses this computer's system already knows on its networks (its neighbour or ARP table), so
//! that a search can also ask them directly (`nearby.rs`). Only read, without admin rights and without
//! starting a program: `GetIpNetTable2` on Windows, `/proc/net/arp` on Linux, the `NET_RT_FLAGS`
//! `sysctl` on macOS. Android lets no app read it, and the other systems are not asked. Where it cannot
//! be read it is empty, and a search goes on without it.
//!
//! Which of these may be asked is not decided here (`nearby::direct_targets`).
//!
//! With the system's ways out it also tells the routers of the home networks (`routers`, for `home.rs`):
//! of each network card the router on the card's own subnet. Not the one the default route leads to: a VPN
//! changes that, and leaves the card's own.

use crate::{
    home::{Mac, Router},
    nearby::{asked_nets, home_nets, Iface, Net},
};
use std::net::Ipv4Addr;

/// No more are taken from the table, however long it is.
const MOST: usize = 1024;

/// A machine the system knows on the network card `card` (its name or number, as the system's tables say it).
struct Entry {
    card: String,
    ip: Ipv4Addr,
    mac: Mac,
}

/// An address with the card it is on: this computer's own there, or a router's.
type OnCard = (String, Ipv4Addr);

pub fn neighbours() -> Vec<Ipv4Addr> {
    system().into_iter().map(|e| e.ip).take(MOST).collect()
}

/// The routers of the home networks this computer is on now, as far as the system knows them already: nothing
/// is sent to learn one. None of a VPN's or a virtual switch's network, nor of one with the same numbers as such
/// a network has here.
pub fn routers(ifaces: &[Iface]) -> Vec<Router> {
    let nets = own_nets(ifaces);
    if nets.is_empty() {
        return Vec::new();
    }
    let (cards, ways) = ways_out(ifaces);
    if ways.is_empty() {
        return Vec::new();
    }
    join(&nets, &cards, &ways, &system())
}

fn own_nets(ifaces: &[Iface]) -> Vec<Net> {
    let asked = asked_nets(ifaces);
    let all = home_nets(ifaces);
    let others: Vec<String> = all
        .iter()
        .filter(|n| !asked.contains(n))
        .map(Net::cidr)
        .collect();
    let alone = |n: &Net| !others.contains(&n.cidr());
    asked.into_iter().filter(alone).collect()
}

fn join(nets: &[Net], cards: &[OnCard], ways: &[OnCard], known: &[Entry]) -> Vec<Router> {
    let mut out: Vec<Router> = Vec::new();
    for net in nets {
        for e in known {
            let on_it = cards.iter().any(|(c, own)| *c == e.card && *own == net.ip);
            let way = ways.iter().any(|(c, r)| *c == e.card && *r == e.ip);
            let r = Router {
                net: *net,
                mac: e.mac,
            };
            if on_it && way && net.holds(e.ip) && !out.contains(&r) {
                out.push(r);
            }
        }
    }
    out
}

#[cfg(target_os = "linux")]
fn system() -> Vec<Entry> {
    std::fs::read_to_string("/proc/net/arp").map_or_else(|_| Vec::new(), |s| parse_proc_arp(&s))
}

/// `/proc/net/arp`: a heading, then `address type flags hardware-address mask device`. Only complete
/// entries (flag 0x2): the others are questions nobody answered.
#[cfg(any(target_os = "linux", test))]
fn parse_proc_arp(s: &str) -> Vec<Entry> {
    s.lines()
        .skip(1)
        .filter_map(|line| {
            let f: Vec<&str> = line.split_whitespace().collect();
            let flags = u32::from_str_radix(f.get(2)?.strip_prefix("0x")?, 16).ok()?;
            let mac: Vec<u8> = f
                .get(3)?
                .split(':')
                .map(|h| u8::from_str_radix(h, 16).ok())
                .collect::<Option<_>>()?;
            if flags & 2 == 0 {
                return None;
            }
            Some(Entry {
                card: f.get(5)?.to_string(),
                ip: f[0].parse().ok()?,
                mac: Mac::of(&mac)?,
            })
        })
        .collect()
}

#[cfg(target_os = "linux")]
fn ways_out(ifaces: &[Iface]) -> (Vec<OnCard>, Vec<OnCard>) {
    // a card's second address may have a name of its own, `eth0:1`
    let card = |i: &Iface| i.name.split(':').next().unwrap_or_default().to_string();
    let cards = ifaces.iter().map(|i| (card(i), i.ip)).collect();
    let table = std::fs::read_to_string("/proc/net/route").unwrap_or_default();
    (cards, parse_proc_route(&table))
}

/// `/proc/net/route`: a heading, then `device destination router flags use-counts… metric mask …`, the addresses
/// as hex of the number in memory. Only default routes through a router that are up (flags 0x3): a VPN's two
/// halves (`0.0.0.0/1`) have the same destination and another mask.
#[cfg(any(target_os = "linux", test))]
fn parse_proc_route(s: &str) -> Vec<OnCard> {
    s.lines()
        .skip(1)
        .filter_map(|line| {
            let f: Vec<&str> = line.split_whitespace().collect();
            let number = |i: usize| u32::from_str_radix(f.get(i)?, 16).ok();
            let all = number(1)? == 0 && number(7)? == 0;
            let router = Ipv4Addr::from(number(2)?.to_ne_bytes());
            (all && number(3)? & 3 == 3).then(|| (f[0].to_string(), router))
        })
        .collect()
}

#[cfg(windows)]
fn system() -> Vec<Entry> {
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        FreeMibTable, GetIpNetTable2, MIB_IPNET_ROW2, MIB_IPNET_TABLE2,
    };
    use windows_sys::Win32::Networking::WinSock::{NlnsIncomplete, AF_INET};
    let mut table: *mut MIB_IPNET_TABLE2 = std::ptr::null_mut();
    // SAFETY: Windows writes the pointer to a table it made, which is freed below
    let r = unsafe { GetIpNetTable2(AF_INET, &mut table) };
    if r != 0 || table.is_null() {
        return Vec::new();
    }
    // SAFETY: `NumEntries` rows follow one another from `Table`, and stand until the table is freed
    let out = unsafe {
        let first = std::ptr::addr_of!((*table).Table).cast::<MIB_IPNET_ROW2>();
        std::slice::from_raw_parts(first, (*table).NumEntries as usize)
            .iter()
            .filter(|row| row.State != NlnsIncomplete)
            .filter_map(|row| {
                let len = (row.PhysicalAddressLength as usize).min(row.PhysicalAddress.len());
                Some(Entry {
                    card: row.InterfaceIndex.to_string(),
                    ip: Ipv4Addr::from(row.Address.Ipv4.sin_addr.S_un.S_addr.to_ne_bytes()),
                    mac: Mac::of(&row.PhysicalAddress[..len])?,
                })
            })
            .collect()
    };
    // SAFETY: the table `GetIpNetTable2` made, freed once
    unsafe { FreeMibTable(table.cast()) };
    out
}

#[cfg(windows)]
fn ways_out(_: &[Iface]) -> (Vec<OnCard>, Vec<OnCard>) {
    let (mut cards, mut ways) = (Vec::new(), Vec::new());
    for (n, own, routers) in crate::egress::routers() {
        cards.extend(own.into_iter().map(|a| (n.to_string(), a)));
        ways.extend(routers.into_iter().map(|a| (n.to_string(), a)));
    }
    (cards, ways)
}

#[cfg(target_os = "macos")]
const HEADER: usize = std::mem::size_of::<libc::rt_msghdr>();

#[cfg(target_os = "macos")]
fn system() -> Vec<Entry> {
    parse_route_dump(&route_dump(libc::RTF_LLINFO), HEADER)
}

#[cfg(target_os = "macos")]
fn ways_out(ifaces: &[Iface]) -> (Vec<OnCard>, Vec<OnCard>) {
    const RTF_GATEWAY: libc::c_int = 0x2; // not in `libc`
    let card = |i: &Iface| {
        let name = std::ffi::CString::new(i.name.as_str()).ok()?;
        // SAFETY: a text that ends in 0 and stands during the call
        let n = unsafe { libc::if_nametoindex(name.as_ptr()) };
        (n != 0).then(|| (n.to_string(), i.ip))
    };
    let ways = parse_route_ways(&route_dump(RTF_GATEWAY), HEADER);
    (ifaces.iter().filter_map(card).collect(), ways)
}

/// The system's routes that have `flag`.
#[cfg(target_os = "macos")]
fn route_dump(flag: libc::c_int) -> Vec<u8> {
    let mut mib = [
        libc::CTL_NET,
        libc::PF_ROUTE,
        0,
        libc::AF_INET,
        libc::NET_RT_FLAGS,
        flag,
    ];
    let mut len: libc::size_t = 0;
    let n = mib.len() as libc::c_uint;
    // SAFETY: with no buffer the system only says how many bytes it needs
    let r = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            n,
            std::ptr::null_mut(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    if r != 0 || len == 0 || len > 1 << 20 {
        return Vec::new();
    }
    // the table may grow between the two calls
    len += len / 4 + 512;
    let mut buf = vec![0u8; len];
    // SAFETY: `buf` has `len` bytes, and the system writes no more
    let r = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            n,
            buf.as_mut_ptr().cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    if r != 0 {
        return Vec::new();
    }
    buf.truncate(len);
    buf
}

/// macOS's answer: one message after another, each a `rt_msghdr` of `header` bytes (its whole length in the first
/// two, the card's number at 4, which addresses follow at 12), then the addresses. -> the card, and what follows
/// the header, when that begins with a whole `sockaddr_in`
#[cfg(any(target_os = "macos", test))]
fn messages(mut b: &[u8], header: usize) -> Vec<(&[u8], &[u8])> {
    let mut out = Vec::new();
    while b.len() >= 2 {
        let len = usize::from(u16::from_ne_bytes([b[0], b[1]]));
        if len < 2 || len > b.len() {
            break;
        }
        let (message, rest) = b.split_at(len);
        b = rest;
        if message.len() >= header + 8 && message[header + 1] == 2 {
            out.push(message.split_at(header));
        }
    }
    out
}

#[cfg(any(target_os = "macos", test))]
fn card_of(head: &[u8]) -> String {
    u16::from_ne_bytes([head[4], head[5]]).to_string()
}

/// What follows the address `a` begins with: each takes a multiple of four bytes, and an empty one four.
#[cfg(any(target_os = "macos", test))]
fn after(a: &[u8]) -> Option<&[u8]> {
    a.get((usize::from(*a.first()?).max(1) + 3) & !3..)
}

/// The machines known: the address (`sockaddr_in`, family 2), then the link's (`sockaddr_dl`, family 18), whose
/// bytes 5 and 6 are the lengths of a name and of the hardware address after it, from byte 8: none while nobody
/// has answered for it.
#[cfg(any(target_os = "macos", test))]
fn parse_route_dump(b: &[u8], header: usize) -> Vec<Entry> {
    let entry = |(head, to): (&[u8], &[u8])| {
        let link = after(to).filter(|l| l.len() >= 8 && l[1] == 18 && l[6] == 6)?;
        let at = 8 + usize::from(link[5]);
        Some(Entry {
            card: card_of(head),
            ip: Ipv4Addr::new(to[4], to[5], to[6], to[7]),
            mac: Mac::of(link.get(at..at + 6)?)?,
        })
    };
    messages(b, header).into_iter().filter_map(entry).collect()
}

/// The routers of the default routes: the destination 0.0.0.0, the router (`sockaddr_in`), then the mask, whose
/// address is all zero or cut off. A VPN's two halves (`0.0.0.0/1`) have another mask, and a route out of a tunnel
/// has no router's address. Beside a VPN's own, each card keeps its default route.
#[cfg(any(target_os = "macos", test))]
fn parse_route_ways(b: &[u8], header: usize) -> Vec<OnCard> {
    let way = |(head, to): (&[u8], &[u8])| {
        let follow = i32::from_ne_bytes(head.get(12..16)?.try_into().ok()?);
        let router = after(to).filter(|r| r.len() >= 8 && r[1] == 2)?;
        let mask = after(router).filter(|m| !m.is_empty())?;
        let said = usize::from(mask[0]).min(mask.len()).min(8);
        let all = to[4..8] == [0; 4] && mask.get(4..said).is_none_or(|m| m.iter().all(|b| *b == 0));
        // destination, router and mask are there
        (all && follow & 7 == 7).then(|| {
            let ip = Ipv4Addr::new(router[4], router[5], router[6], router[7]);
            (card_of(head), ip)
        })
    };
    messages(b, header).into_iter().filter_map(way).collect()
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn system() -> Vec<Entry> {
    Vec::new()
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn ways_out(_: &[Iface]) -> (Vec<OnCard>, Vec<OnCard>) {
    (Vec::new(), Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(s: &str) -> Ipv4Addr {
        s.parse().unwrap()
    }

    fn said(all: Vec<Entry>) -> Vec<(String, Ipv4Addr, String)> {
        all.into_iter()
            .map(|e| (e.card, e.ip, e.mac.digits()))
            .collect()
    }

    fn row(card: &str, at: &str, mac: &str) -> (String, Ipv4Addr, String) {
        (card.into(), ip(at), mac.into())
    }

    #[test]
    fn linux_table() {
        let t = "IP address       HW type     Flags       HW address            Mask     Device\n\
                 192.168.1.33     0x1         0x2         3c:01:02:03:04:05     *        wlan0\n\
                 192.168.1.34     0x1         0x6         3c:01:02:03:04:06     *        eth0\n\
                 192.168.1.35     0x1         0x0         00:00:00:00:00:00     *        eth0\n\
                 192.168.1.36     0x1         0x0         3c:01:02:03:04:07     *        eth0\n\
                 192.168.1.255    0x1         0x2         ff:ff:ff:ff:ff:ff     *        eth0\n\
                 nonsense         0x1         0x2         3c:01:02:03:04:08     *        eth0\n\
                 short line\n";
        assert_eq!(
            said(parse_proc_arp(t)),
            [
                row("wlan0", "192.168.1.33", "3c0102030405"),
                row("eth0", "192.168.1.34", "3c0102030406")
            ]
        );
        assert!(parse_proc_arp("").is_empty());
    }

    /// An address as `/proc/net/route` writes it on this computer.
    fn hex(a: &str) -> String {
        format!("{:08X}", u32::from_ne_bytes(ip(a).octets()))
    }

    #[test]
    fn linux_routes() {
        let line = |dev: &str, to: &str, by: &str, flags: &str, mask: &str| {
            let (to, by, mask) = (hex(to), hex(by), hex(mask));
            format!("{dev}\t{to}\t{by}\t{flags}\t0\t0\t600\t{mask}\t0\t0\t0\n")
        };
        let none = "0.0.0.0";
        let t = [
            "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\t\tMTU\tWindow\tIRTT\n"
                .into(),
            // a VPN that holds everything by two halves, or by a default route without a router
            line("tun0", none, "10.8.0.1", "0003", "128.0.0.0"),
            line("tun0", "128.0.0.0", "10.8.0.1", "0003", "128.0.0.0"),
            line("wg0", none, none, "0001", none),
            line("eth0", none, "192.168.1.1", "0003", none),
            line("wlan0", none, "192.168.7.1", "0003", none),
            line("eth1", none, "192.168.9.1", "0002", none), // not up
            line("eth0", "192.168.1.0", none, "0001", "255.255.255.0"),
            line("eth0", "10.5.0.0", "192.168.1.9", "0003", "255.255.0.0"),
            "eth0\t00000000\tnonsense\t0003\n".into(),
        ]
        .concat();
        let want = [
            ("eth0".to_string(), ip("192.168.1.1")),
            ("wlan0".to_string(), ip("192.168.7.1")),
        ];
        assert_eq!(parse_proc_route(&t), want);
        assert!(parse_proc_route("").is_empty());
    }

    const H: usize = 92;

    /// One message on card 4 with `follow` of its addresses (1 destination, 2 router, 4 mask).
    fn message(follow: i32, body: &[&[u8]]) -> Vec<u8> {
        let mut m = vec![0u8; H];
        m[4..6].copy_from_slice(&4u16.to_ne_bytes());
        m[12..16].copy_from_slice(&follow.to_ne_bytes());
        body.iter().for_each(|b| m.extend(*b));
        let len = (m.len() as u16).to_ne_bytes();
        m[..2].copy_from_slice(&len);
        m
    }

    fn sockaddr(family: u8, a: [u8; 4]) -> Vec<u8> {
        let mut s = vec![16, family, 0, 0, a[0], a[1], a[2], a[3]];
        s.extend([0u8; 8]);
        s
    }

    fn machine(a: [u8; 4], family: u8, alen: u8, last: u8) -> Vec<u8> {
        let mut link = vec![20, 18, 4, 0, 6, 3, alen, 0, b'e', b'n', b'0'];
        link.extend([0x3c, 1, 2, 3, 4, last, 0, 0, 0]);
        message(3, &[&sockaddr(family, a), &link])
    }

    #[test]
    fn macos_dump() {
        let mut b = machine([192, 168, 1, 33], 2, 6, 5);
        b.extend(machine([192, 168, 1, 34], 2, 0, 5)); // nobody answered for it
        b.extend(machine([192, 168, 1, 35], 30, 6, 5)); // not IPv4
        b.extend(machine([192, 168, 1, 36], 2, 6, 6));
        let want = [
            row("4", "192.168.1.33", "3c0102030405"),
            row("4", "192.168.1.36", "3c0102030406"),
        ];
        assert_eq!(said(parse_route_dump(&b, H)), want);
        // cut anywhere: what is whole, never a panic
        for n in 0..b.len() {
            assert!(parse_route_dump(&b[..n], H).len() <= 2);
        }
        assert!(parse_route_dump(&[0, 0, 1, 2], H).is_empty(), "no length");
    }

    #[test]
    fn macos_routes() {
        let (none, by) = (sockaddr(2, [0; 4]), sockaddr(2, [192, 168, 1, 1]));
        let tunnel = [
            20u8, 18, 9, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        ];
        let mut b = message(7, &[&none, &by, &[0, 0, 0, 0]]);
        b.extend(message(7, &[&none, &by, &[5, 0, 0, 0, 0x80, 0, 0, 0]])); // a VPN's half
        b.extend(message(7, &[&none, &tunnel, &[0, 0, 0, 0]])); // out of a tunnel
        b.extend(message(
            7,
            &[&sockaddr(2, [10, 0, 0, 0]), &by, &[0, 0, 0, 0]],
        ));
        b.extend(message(3, &[&none, &by, &[0, 0, 0, 0]])); // one address, no network
        b.extend(message(7, &[&none, &by])); // the mask it speaks of is not there
        let want = [("4".to_string(), ip("192.168.1.1"))];
        assert_eq!(parse_route_ways(&b, H), want);
        for n in 0..b.len() {
            assert!(parse_route_ways(&b[..n], H).len() <= 1);
        }
    }

    fn iface(name: &str, at: &str, mask: &str, mac: Option<&str>) -> Iface {
        Iface {
            name: name.into(),
            ip: ip(at),
            mask: ip(mask),
            internal: false,
            mac: mac.map(str::to_string),
        }
    }

    const MASK: &str = "255.255.255.0";

    fn entry(card: &str, at: &str, last: u8) -> Entry {
        Entry {
            card: card.into(),
            ip: ip(at),
            mac: Mac::of(&[0x3c, 1, 2, 3, 4, last]).unwrap(),
        }
    }

    /// Whatever holds the default route: the router is that of the card's own subnet, as that card knows it.
    #[test]
    fn a_router_is_read_on_its_own_card() {
        let ifaces = [
            iface("eth0", "192.168.1.20", MASK, Some("3c0102030499")),
            iface("wlan0", "192.168.1.21", MASK, Some("3c0102030498")),
            iface("tun0", "10.8.0.2", MASK, None),
        ];
        let nets = own_nets(&ifaces);
        assert_eq!(nets.len(), 2, "not the VPN's");
        let on = |c: &str, a: &str| (c.to_string(), ip(a));
        let cards: Vec<OnCard> = ifaces
            .iter()
            .map(|i| on(&i.name, &i.ip.to_string()))
            .collect();
        let known = [
            entry("eth0", "192.168.1.1", 1),
            entry("eth0", "192.168.1.9", 9), // a device like another
            entry("wlan0", "192.168.1.1", 2),
            entry("tun0", "10.8.0.1", 3),
        ];
        let read = |ways: &[OnCard]| -> Vec<(Ipv4Addr, String)> {
            let all = join(&nets, &cards, ways, &known);
            all.iter().map(|r| (r.net.ip, r.mac.digits())).collect()
        };
        let vpn = on("tun0", "10.8.0.1");
        let (home, cafe) = (on("eth0", "192.168.1.1"), on("wlan0", "192.168.1.1"));
        let is = |own: &str, last: u8| (ip(own), format!("3c01020304{last:02x}"));
        assert_eq!(read(&[vpn.clone(), home.clone()]), [is("192.168.1.20", 1)]);
        assert_eq!(
            read(&[home, cafe]),
            [is("192.168.1.20", 1), is("192.168.1.21", 2)],
            "the same numbers on two cards"
        );
        // the VPN took the card's way out; one that is not on the card's subnet; one the system has not met
        assert!(read(&[vpn]).is_empty());
        assert!(read(&[on("eth0", "10.8.0.1")]).is_empty());
        assert!(read(&[on("eth0", "192.168.1.254")]).is_empty());
    }

    /// This system's own tables, whatever they hold here. Reads only.
    #[test]
    fn the_systems_tables_can_be_read() {
        let ifaces = crate::nearby::ifaces().unwrap_or_default();
        let own = own_nets(&ifaces);
        let found = routers(&ifaces);
        assert!(found.iter().all(|r| own.contains(&r.net)));
    }

    #[test]
    fn a_network_a_vpn_has_the_same_numbers_as_has_no_known_router() {
        let home = iface("eth0", "192.168.1.20", MASK, Some("3c0102030499"));
        let vpn = |at: &str| iface("tun0", at, MASK, None);
        assert_eq!(own_nets(&[home.clone(), vpn("192.168.2.9")]).len(), 1);
        assert!(own_nets(&[home, vpn("192.168.1.99")]).is_empty());
        assert!(routers(&[]).is_empty());
    }
}
