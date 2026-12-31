//! The addresses this computer's system already knows on its networks (its neighbour or ARP table), so
//! that a search can also ask them directly (`nearby.rs`). Only read, without admin rights and without
//! starting a program: `GetIpNetTable2` on Windows, `/proc/net/arp` on Linux, the `NET_RT_FLAGS`
//! `sysctl` on macOS. Android lets no app read it, and the other systems are not asked. Where it cannot
//! be read it is empty, and a search goes on without it.
//!
//! Which of these may be asked is not decided here (`nearby::direct_targets`).

use std::net::Ipv4Addr;

/// No more are taken from the table, however long it is.
const MOST: usize = 1024;

/// A hardware address of one machine: six bytes, not all zero, not a group's (broadcast, multicast).
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn one_machine(mac: &[u8]) -> bool {
    mac.len() == 6 && mac.iter().any(|b| *b != 0) && mac[0] & 1 == 0
}

pub fn neighbours() -> Vec<Ipv4Addr> {
    let mut all = system();
    all.truncate(MOST);
    all
}

#[cfg(target_os = "linux")]
fn system() -> Vec<Ipv4Addr> {
    std::fs::read_to_string("/proc/net/arp").map_or_else(|_| Vec::new(), |s| parse_proc_arp(&s))
}

/// `/proc/net/arp`: a heading, then `address type flags hardware-address mask device`. Only complete
/// entries (flag 0x2): the others are questions nobody answered.
#[cfg(any(target_os = "linux", test))]
fn parse_proc_arp(s: &str) -> Vec<Ipv4Addr> {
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
            (flags & 2 != 0 && one_machine(&mac))
                .then(|| f[0].parse().ok())
                .flatten()
        })
        .collect()
}

#[cfg(windows)]
fn system() -> Vec<Ipv4Addr> {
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
            .filter(|row| {
                let len = (row.PhysicalAddressLength as usize).min(row.PhysicalAddress.len());
                row.State != NlnsIncomplete && one_machine(&row.PhysicalAddress[..len])
            })
            .map(|row| Ipv4Addr::from(row.Address.Ipv4.sin_addr.S_un.S_addr.to_ne_bytes()))
            .collect()
    };
    // SAFETY: the table `GetIpNetTable2` made, freed once
    unsafe { FreeMibTable(table.cast()) };
    out
}

#[cfg(target_os = "macos")]
fn system() -> Vec<Ipv4Addr> {
    let mut mib = [
        libc::CTL_NET,
        libc::PF_ROUTE,
        0,
        libc::AF_INET,
        libc::NET_RT_FLAGS,
        libc::RTF_LLINFO,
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
    parse_route_dump(&buf, std::mem::size_of::<libc::rt_msghdr>())
}

/// macOS's answer: one message after another, each a `rt_msghdr` of `header` bytes whose first two are
/// its whole length, then the address (`sockaddr_in`, family 2) and, at the next multiple of four, the
/// link's (`sockaddr_dl`, family 18), whose seventh byte is the length of the hardware address: none
/// while nobody has answered for it.
#[cfg(any(target_os = "macos", test))]
fn parse_route_dump(mut b: &[u8], header: usize) -> Vec<Ipv4Addr> {
    let mut out = Vec::new();
    while b.len() >= 2 {
        let len = usize::from(u16::from_ne_bytes([b[0], b[1]]));
        if len < 2 || len > b.len() {
            break;
        }
        let (message, rest) = b.split_at(len);
        b = rest;
        let Some(to) = message.get(header..).filter(|a| a.len() >= 8) else {
            continue;
        };
        if to[1] != 2 {
            continue;
        }
        let link = (usize::from(to[0]).max(1) + 3) & !3;
        let answered = to
            .get(link..)
            .is_some_and(|l| l.len() >= 8 && l[1] == 18 && l[6] == 6);
        if answered {
            out.push(Ipv4Addr::new(to[4], to[5], to[6], to[7]));
        }
    }
    out
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn system() -> Vec<Ipv4Addr> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_machines_own_hardware_address_counts() {
        assert!(one_machine(&[0x3c, 1, 2, 3, 4, 5]));
        for no in [
            &[0u8; 6][..],
            &[0xff; 6],
            &[0x01, 0, 0x5e, 0, 0, 1],
            &[0x3c, 1, 2, 3, 4],
            &[],
        ] {
            assert!(!one_machine(no), "{no:?}");
        }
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
            parse_proc_arp(t),
            [
                Ipv4Addr::new(192, 168, 1, 33),
                Ipv4Addr::new(192, 168, 1, 34)
            ]
        );
        assert!(parse_proc_arp("").is_empty());
    }

    fn message(header: usize, ip: [u8; 4], family: u8, alen: u8) -> Vec<u8> {
        let mut m = vec![0u8; header];
        m.extend([16, family, 0, 0, ip[0], ip[1], ip[2], ip[3]]);
        m.extend([0u8; 8]);
        m.extend([20, 18, 0, 0, 6, 3, alen, 0]);
        m.extend([0u8; 12]);
        let len = (m.len() as u16).to_ne_bytes();
        m[..2].copy_from_slice(&len);
        m
    }

    #[test]
    fn macos_dump() {
        let h = 92;
        let mut b = message(h, [192, 168, 1, 33], 2, 6);
        b.extend(message(h, [192, 168, 1, 34], 2, 0)); // nobody answered for it
        b.extend(message(h, [192, 168, 1, 35], 30, 6)); // not IPv4
        b.extend(message(h, [192, 168, 1, 36], 2, 6));
        let want = [
            Ipv4Addr::new(192, 168, 1, 33),
            Ipv4Addr::new(192, 168, 1, 36),
        ];
        assert_eq!(parse_route_dump(&b, h), want);
        // cut anywhere: what is whole, never a panic
        for n in 0..b.len() {
            assert!(parse_route_dump(&b[..n], h).len() <= 2);
        }
        assert!(parse_route_dump(&[0, 0, 1, 2], h).is_empty(), "no length");
    }
}
