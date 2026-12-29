// What the watch's eyes on Linux and macOS have in common: the list of adapters, and a socket on which the system tells
// of changes. Such a socket talks to the system itself and never to the network.

use super::watch::{IfaceNow, Kind};
use std::collections::BTreeMap;
use std::ffi::CStr;
use std::io::{Error, ErrorKind};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use tokio::io::unix::AsyncFd;

/// `None` when the system refuses. `kind`: from an adapter's name and its IPv4 addresses.
pub fn ifaces(kind: impl Fn(&str, &[Ipv4Addr]) -> Kind) -> Option<Vec<IfaceNow>> {
    let mut first = std::ptr::null_mut();
    // SAFETY: a place for the answer
    if unsafe { libc::getifaddrs(&mut first) } != 0 {
        return None;
    }
    let mut all: BTreeMap<String, IfaceNow> = BTreeMap::new();
    let mut at = first;
    while !at.is_null() {
        // SAFETY: the list stands until it is given back below
        let a = unsafe { &*at };
        at = a.ifa_next;
        // SAFETY: a text that ends in 0
        let c = unsafe { CStr::from_ptr(a.ifa_name) };
        // SAFETY: the same text
        let index = unsafe { libc::if_nametoindex(c.as_ptr()) };
        // a second address can have a label on Linux: `eth0:1`
        let whole = c.to_string_lossy();
        let name = whole.split(':').next().unwrap_or("");
        let needs = (libc::IFF_UP | libc::IFF_RUNNING) as libc::c_uint;
        let i = all.entry(name.into()).or_insert_with(|| IfaceNow {
            id: None,
            name: name.into(),
            descr: None,
            index: 0,
            kind: Kind::Other,
            up: a.ifa_flags & needs == needs,
            v4: vec![],
            v6: vec![],
        });
        i.index = i.index.max(index);
        // SAFETY: null, or an address of the family it names
        match unsafe { address(a.ifa_addr) } {
            Some(IpAddr::V4(a)) => i.v4.push(a),
            Some(IpAddr::V6(a)) => i.v6.push(a),
            None => {}
        }
    }
    // SAFETY: given back once, and nothing of it is used from here on
    unsafe { libc::freeifaddrs(first) };
    let mut all: Vec<_> = all.into_values().collect();
    // one without a number went while it was read
    all.retain(|i| i.index > 0);
    for i in &mut all {
        i.kind = kind(&i.name, &i.v4);
    }
    Some(all)
}

/// The name servers the system's programs are told of. They do not say to which adapter they belong.
pub fn name_servers() -> Vec<Ipv4Addr> {
    let read = |p| servers(&std::fs::read_to_string(p).unwrap_or_default());
    let all = read("/etc/resolv.conf");
    if all.iter().any(|a| !a.is_loopback()) {
        return all;
    }
    // where the file names systemd's own lookup alone, those that it asks stand here
    read("/run/systemd/resolve/resolv.conf")
}

fn servers(file: &str) -> Vec<Ipv4Addr> {
    let one = |l: &str| {
        let mut words = l.split_whitespace();
        (words.next()? == "nameserver").then(|| words.next()?.parse().ok())?
    };
    file.lines().filter_map(one).collect()
}

/// SAFETY: null, or an address of the family it names.
unsafe fn address(p: *const libc::sockaddr) -> Option<IpAddr> {
    if p.is_null() {
        return None;
    }
    match i32::from((*p).sa_family) {
        libc::AF_INET => {
            let a = p.cast::<libc::sockaddr_in>().read_unaligned();
            Some(Ipv4Addr::from(u32::from_be(a.sin_addr.s_addr)).into())
        }
        libc::AF_INET6 => {
            let a = p.cast::<libc::sockaddr_in6>().read_unaligned();
            Some(Ipv6Addr::from(a.sin6_addr.s6_addr).into())
        }
        _ => None,
    }
}

/// A new socket of these three numbers, closed with its owner and in any program started from here.
pub fn socket(family: i32, kind: i32, protocol: i32) -> std::io::Result<OwnedFd> {
    let good = |r: i32| match r {
        -1 => Err(Error::last_os_error()),
        n => Ok(n),
    };
    // SAFETY: three numbers; the answer is checked and has no other owner
    let s = unsafe { OwnedFd::from_raw_fd(good(libc::socket(family, kind, protocol))?) };
    // SAFETY: it is open
    good(unsafe { libc::fcntl(s.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) })?;
    // SAFETY: the same
    good(unsafe { libc::fcntl(s.as_raw_fd(), libc::F_SETFL, libc::O_NONBLOCK) })?;
    Ok(s)
}

pub struct Changes {
    from: AsyncFd<OwnedFd>,
    /// Does this message mean a change?
    counts: fn(&[u8]) -> bool,
}

#[derive(Debug, PartialEq)]
enum Heard {
    Change,
    Nothing,
    /// It will say nothing more.
    Broken,
}

impl Changes {
    pub fn over(s: OwnedFd, counts: fn(&[u8]) -> bool) -> Option<Changes> {
        // SAFETY: it owns the open socket, and nothing here takes it out, swaps or closes it before `Changes` ends
        let from = unsafe { AsyncFd::register(s) }.ok()?;
        Some(Changes { from, counts })
    }

    /// `None`: there will be no more.
    pub async fn next(&mut self) -> Option<()> {
        loop {
            let mut ready = self.from.readable().await.ok()?;
            match hear(ready.get_inner(), self.counts) {
                Heard::Change => return Some(()),
                Heard::Nothing => ready.clear_ready(),
                Heard::Broken => return None,
            }
        }
    }
}

/// All that is there, which for one change can be dozens; but no more than some, so that a flood cannot hold it.
fn hear(s: &OwnedFd, counts: fn(&[u8]) -> bool) -> Heard {
    let mut b = [0u8; 8192];
    let mut change = false;
    for _ in 0..256 {
        // SAFETY: an open socket, and room for as much as it is told
        let n = unsafe { libc::recv(s.as_raw_fd(), b.as_mut_ptr().cast(), b.len(), 0) };
        if n > 0 {
            change |= counts(&b[..n as usize]);
            continue;
        }
        let e = Error::last_os_error();
        match e.kind() {
            _ if n == 0 => return Heard::Broken,
            ErrorKind::WouldBlock if change => return Heard::Change,
            ErrorKind::WouldBlock => return Heard::Nothing,
            ErrorKind::Interrupted => {}
            // there was more than it could keep: something changed
            _ if e.raw_os_error() == Some(libc::ENOBUFS) => change = true,
            _ => return Heard::Broken,
        }
    }
    Heard::Change
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::net::UnixDatagram;

    #[test]
    fn name_servers_are_read_from_the_systems_file() {
        let f = "# nameserver 192.0.2.9\nsearch a.example\nnameserver 192.0.2.1\n\
                 nameserver\t127.0.0.53 # x\nnameserver 2001:db8::1\nnameserver\noptions edns0\n";
        let want = [Ipv4Addr::new(192, 0, 2, 1), Ipv4Addr::new(127, 0, 0, 53)];
        assert_eq!(servers(f), want);
        assert!(servers("").is_empty());
    }

    fn pair() -> (UnixDatagram, OwnedFd) {
        let (a, b) = UnixDatagram::pair().unwrap();
        b.set_nonblocking(true).unwrap();
        (a, b.into())
    }

    #[test]
    fn what_is_heard() {
        let (say, s) = pair();
        let counts = |b: &[u8]| b[0] == 1;
        assert_eq!(hear(&s, counts), Heard::Nothing);
        say.send(&[2, 2]).unwrap();
        assert_eq!(hear(&s, counts), Heard::Nothing);
        for b in [[2, 2], [1, 2], [2, 2]] {
            say.send(&b).unwrap();
        }
        assert_eq!(hear(&s, counts), Heard::Change);
        assert_eq!(hear(&s, counts), Heard::Nothing, "all at once");
        let (r, w) = std::io::pipe().unwrap();
        drop(w);
        assert_eq!(hear(&r.into(), counts), Heard::Broken, "no socket");
    }

    #[tokio::test]
    async fn a_message_that_counts_wakes() {
        let (say, s) = pair();
        let mut c = Changes::over(s, |b| b[0] == 1).unwrap();
        let soon = std::time::Duration::from_millis(50);
        say.send(&[2]).unwrap();
        assert!(tokio::time::timeout(soon, c.next()).await.is_err());
        say.send(&[1]).unwrap();
        assert_eq!(c.next().await, Some(()));
    }

    #[test]
    fn a_socket_goes_with_its_owner() {
        let (say, s) = pair();
        drop(s);
        assert!(say.send(&[1]).is_err());
    }
}
