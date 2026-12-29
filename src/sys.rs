//! Tying a socket to an adapter, asking the system for its route, and hearing of changes.
use crate::tun::Info;
use socket2::Socket;
use std::io;
use std::net::{IpAddr, SocketAddr, UdpSocket};
use std::sync::Mutex;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Tie {
    None,
    /// Bound to the adapter's address.
    Addr,
    /// Tied by the adapter's index (Windows *_UNICAST_IF, macOS *_BOUND_IF, Linux SO_BINDTOIFINDEX).
    If,
    /// Only the IPv6 option on a socket which also speaks IPv4.
    If6,
    /// The index in the wrong byte order (Windows, IPv4).
    IfSwapped,
    /// Both.
    IfAddr,
    /// As If, and the adapter for group calls too.
    Group,
    /// Linux: by name.
    Dev,
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Fam {
    V4,
    V6,
    /// An IPv6 socket which also speaks IPv4, used for an IPv4 address.
    Mapped,
}

#[cfg(windows)]
mod os {
    use super::*;
    use std::os::windows::io::AsRawSocket;
    use windows_sys::Win32::Foundation::HANDLE;
    use windows_sys::Win32::NetworkManagement::IpHelper::*;
    use windows_sys::Win32::Networking::WinSock::*;

    fn set(s: &Socket, level: i32, name: i32, v: u32) -> io::Result<()> {
        let r = unsafe { setsockopt(s.as_raw_socket() as usize, level, name, &v as *const u32 as *const u8, 4) };
        if r == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }
    pub fn tie_v4(s: &Socket, i: &Info, swapped: bool) -> io::Result<()> {
        set(s, IPPROTO_IP as i32, IP_UNICAST_IF, if swapped { i.index } else { i.index.to_be() })
    }
    pub fn tie_v6(s: &Socket, i: &Info) -> io::Result<()> {
        set(s, IPPROTO_IPV6 as i32, IPV6_UNICAST_IF, i.index)
    }
    pub fn tie_name(_: &Socket, _: &Info) -> io::Result<()> {
        Err(io::Error::other("not on this system"))
    }
    fn sa(a: IpAddr) -> SOCKADDR_INET {
        let mut s: SOCKADDR_INET = unsafe { std::mem::zeroed() };
        match a {
            IpAddr::V4(a) => {
                s.Ipv4.sin_family = AF_INET;
                s.Ipv4.sin_addr.S_un.S_addr = u32::from_ne_bytes(a.octets());
            }
            IpAddr::V6(a) => {
                s.Ipv6.sin6_family = AF_INET6;
                s.Ipv6.sin6_addr.u.Byte = a.octets();
            }
        }
        s
    }
    pub fn by_name(name: &str) -> String {
        let wide: Vec<u16> = name.encode_utf16().chain([0]).collect();
        unsafe {
            let (mut luid, mut i) = (std::mem::zeroed(), 0);
            let r = ConvertInterfaceAliasToLuid(wide.as_ptr(), &mut luid);
            ConvertInterfaceLuidToIndex(&luid, &mut i);
            let c = std::ffi::CString::new(name).unwrap();
            format!(
                "ConvertInterfaceAliasToLuid: error {r}, index {i}; if_nametoindex: {}",
                if_nametoindex(c.as_ptr() as *const u8)
            )
        }
    }
    pub fn ways() -> Vec<(&'static str, fn(IpAddr) -> io::Result<u32>)> {
        vec![("GetBestInterfaceEx", best_if), ("GetBestRoute2", best_route)]
    }
    fn best_if(a: IpAddr) -> io::Result<u32> {
        let (s, mut i) = (sa(a), 0u32);
        match unsafe { GetBestInterfaceEx(&s as *const _ as *const SOCKADDR, &mut i) } {
            0 => Ok(i),
            e => Err(io::Error::from_raw_os_error(e as i32)),
        }
    }
    fn best_route(a: IpAddr) -> io::Result<u32> {
        unsafe {
            let s = sa(a);
            let mut row: MIB_IPFORWARD_ROW2 = std::mem::zeroed();
            let mut src: SOCKADDR_INET = std::mem::zeroed();
            match GetBestRoute2(std::ptr::null(), 0, std::ptr::null(), &s, 0, &mut row, &mut src) {
                0 => Ok(row.InterfaceIndex),
                e => Err(io::Error::from_raw_os_error(e as i32)),
            }
        }
    }
    unsafe extern "system" fn on_route(_: *const core::ffi::c_void, _: *const MIB_IPFORWARD_ROW2, _: i32) {
        note("NotifyRouteChange2");
    }
    unsafe extern "system" fn on_if(_: *const core::ffi::c_void, _: *const MIB_IPINTERFACE_ROW, _: i32) {
        note("NotifyIpInterfaceChange");
    }
    unsafe extern "system" fn on_addr(_: *const core::ffi::c_void, _: *const MIB_UNICASTIPADDRESS_ROW, _: i32) {
        note("NotifyUnicastIpAddressChange");
    }
    pub fn watch() {
        unsafe {
            let mut h: HANDLE = std::ptr::null_mut();
            let r = NotifyRouteChange2(AF_UNSPEC, Some(on_route), std::ptr::null(), false, &mut h);
            let i = NotifyIpInterfaceChange(AF_UNSPEC, Some(on_if), std::ptr::null(), false, &mut h);
            let a = NotifyUnicastIpAddressChange(AF_UNSPEC, Some(on_addr), std::ptr::null(), false, &mut h);
            println!("# watch: {r} {i} {a}");
        }
    }
}

#[cfg(target_os = "linux")]
mod os {
    use super::*;
    use std::num::NonZeroU32;
    pub fn tie_v4(s: &Socket, i: &Info, _: bool) -> io::Result<()> {
        s.bind_device_by_index_v4(NonZeroU32::new(i.index))
    }
    pub fn tie_v6(s: &Socket, i: &Info) -> io::Result<()> {
        s.bind_device_by_index_v6(NonZeroU32::new(i.index))
    }
    pub fn tie_name(s: &Socket, i: &Info) -> io::Result<()> {
        s.bind_device(Some(i.name.as_bytes()))
    }
    fn netlink(groups: u32) -> io::Result<i32> {
        unsafe {
            let fd = libc::socket(libc::AF_NETLINK, libc::SOCK_RAW | libc::SOCK_CLOEXEC, libc::NETLINK_ROUTE);
            let mut a: libc::sockaddr_nl = std::mem::zeroed();
            a.nl_family = libc::AF_NETLINK as u16;
            a.nl_groups = groups;
            if fd < 0 || libc::bind(fd, &a as *const _ as *const libc::sockaddr, std::mem::size_of_val(&a) as u32) < 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(fd)
        }
    }
    pub fn by_name(name: &str) -> String {
        let c = std::ffi::CString::new(name).unwrap();
        format!("if_nametoindex: {}", unsafe { libc::if_nametoindex(c.as_ptr()) })
    }
    pub fn ways() -> Vec<(&'static str, fn(IpAddr) -> io::Result<u32>)> {
        vec![("netlink RTM_GETROUTE", get)]
    }
    fn get(a: IpAddr) -> io::Result<u32> {
        let (fam, bytes) = match a {
            IpAddr::V4(a) => (libc::AF_INET as u8, a.octets().to_vec()),
            IpAddr::V6(a) => (libc::AF_INET6 as u8, a.octets().to_vec()),
        };
        let len = 16 + 12 + 4 + bytes.len();
        let mut m = Vec::new();
        m.extend((len as u32).to_ne_bytes());
        m.extend(26u16.to_ne_bytes()); // RTM_GETROUTE
        m.extend(1u16.to_ne_bytes()); // NLM_F_REQUEST
        m.extend([0u8; 8]);
        m.extend([fam, (bytes.len() * 8) as u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        m.extend(((4 + bytes.len()) as u16).to_ne_bytes());
        m.extend(1u16.to_ne_bytes()); // RTA_DST
        m.extend(bytes);
        unsafe {
            let fd = netlink(0)?;
            libc::send(fd, m.as_ptr() as *const _, m.len(), 0);
            let mut b = [0u8; 4096];
            let n = libc::recv(fd, b.as_mut_ptr() as *mut _, b.len(), 0);
            libc::close(fd);
            if n < 28 {
                return Err(io::Error::last_os_error());
            }
            if u16::from_ne_bytes([b[4], b[5]]) == 2 {
                let e = i32::from_ne_bytes(b[16..20].try_into().unwrap());
                return Err(io::Error::from_raw_os_error(-e));
            }
            let mut at = 28;
            while at + 4 <= n as usize {
                let l = u16::from_ne_bytes([b[at], b[at + 1]]) as usize;
                if u16::from_ne_bytes([b[at + 2], b[at + 3]]) == 4 {
                    return Ok(u32::from_ne_bytes(b[at + 4..at + 8].try_into().unwrap()));
                }
                at += (l.max(4) + 3) & !3;
            }
            Err(io::Error::other("no adapter in the answer"))
        }
    }
    pub fn watch() {
        // link, IPv4 address, IPv4 route, IPv6 address, IPv6 route
        let fd = netlink(1 | 0x10 | 0x40 | 0x100 | 0x400).unwrap();
        std::thread::spawn(move || loop {
            let mut b = [0u8; 8192];
            let n = unsafe { libc::recv(fd, b.as_mut_ptr() as *mut _, b.len(), 0) };
            if n > 0 {
                note(match u16::from_ne_bytes([b[4], b[5]]) {
                    16 | 17 => "netlink link",
                    20 | 21 => "netlink address",
                    24 | 25 => "netlink route",
                    _ => "netlink other",
                });
            }
        });
    }
}

#[cfg(target_os = "macos")]
mod os {
    use super::*;
    use std::num::NonZeroU32;
    pub fn tie_v4(s: &Socket, i: &Info, _: bool) -> io::Result<()> {
        s.bind_device_by_index_v4(NonZeroU32::new(i.index))
    }
    pub fn tie_v6(s: &Socket, i: &Info) -> io::Result<()> {
        s.bind_device_by_index_v6(NonZeroU32::new(i.index))
    }
    pub fn tie_name(_: &Socket, _: &Info) -> io::Result<()> {
        Err(io::Error::other("not on this system"))
    }
    pub fn by_name(name: &str) -> String {
        let c = std::ffi::CString::new(name).unwrap();
        format!("if_nametoindex: {}", unsafe { libc::if_nametoindex(c.as_ptr()) })
    }
    pub fn ways() -> Vec<(&'static str, fn(IpAddr) -> io::Result<u32>)> {
        vec![("PF_ROUTE RTM_GET", get)]
    }
    fn get(a: IpAddr) -> io::Result<u32> {
        let mut sa = match a {
            IpAddr::V4(a) => {
                let mut v = vec![16u8, libc::AF_INET as u8, 0, 0];
                v.extend(a.octets());
                v.resize(16, 0);
                v
            }
            IpAddr::V6(a) => {
                let mut v = vec![28u8, libc::AF_INET6 as u8, 0, 0, 0, 0, 0, 0];
                v.extend(a.octets());
                v.resize(28, 0);
                v
            }
        };
        sa.extend([20u8, libc::AF_LINK as u8]);
        let l = sa.len() + 18;
        sa.resize(l, 0);
        let pid = std::process::id() as i32;
        let mut m = vec![0u8; 92];
        m[0..2].copy_from_slice(&((92 + sa.len()) as u16).to_ne_bytes());
        m[2] = 5; // RTM_VERSION
        m[3] = 4; // RTM_GET
        m[8..12].copy_from_slice(&(1i32 | 4).to_ne_bytes()); // UP, HOST
        m[12..16].copy_from_slice(&(1i32 | 0x10).to_ne_bytes()); // DST, IFP
        m[20..24].copy_from_slice(&7i32.to_ne_bytes());
        m.extend(sa);
        unsafe {
            let fd = libc::socket(libc::PF_ROUTE, libc::SOCK_RAW, 0);
            if libc::write(fd, m.as_ptr() as *const _, m.len()) < 0 {
                let e = io::Error::last_os_error();
                libc::close(fd);
                return Err(e);
            }
            let mut b = [0u8; 2048];
            loop {
                let n = libc::read(fd, b.as_mut_ptr() as *mut _, b.len());
                if n < 92 {
                    libc::close(fd);
                    return Err(io::Error::last_os_error());
                }
                if b[3] == 4 && b[16..20] == pid.to_ne_bytes() {
                    libc::close(fd);
                    let e = i32::from_ne_bytes(b[24..28].try_into().unwrap());
                    if e != 0 {
                        return Err(io::Error::from_raw_os_error(e));
                    }
                    return Ok(u16::from_ne_bytes([b[4], b[5]]) as u32);
                }
            }
        }
    }
    pub fn watch() {
        std::thread::spawn(|| unsafe {
            let fd = libc::socket(libc::PF_ROUTE, libc::SOCK_RAW, 0);
            let mut b = [0u8; 2048];
            loop {
                if libc::read(fd, b.as_mut_ptr() as *mut _, b.len()) > 4 {
                    note(match b[3] {
                        1..=3 => "PF_ROUTE route",
                        12 | 13 => "PF_ROUTE address",
                        14 => "PF_ROUTE link",
                        4 => continue,
                        _ => "PF_ROUTE other",
                    });
                }
            }
        });
    }
}

pub use os::{by_name, watch, ways};
pub static NOTES: Mutex<Vec<(u128, &'static str)>> = Mutex::new(Vec::new());
fn note(what: &'static str) {
    NOTES.lock().unwrap().push((crate::tun::now(), what));
}

/// The options only; an address is bound by the caller.
pub fn tie(s: &Socket, fam: Fam, by: Tie, i: &Info) -> io::Result<()> {
    match by {
        Tie::None | Tie::Addr => Ok(()),
        Tie::Dev => os::tie_name(s, i),
        Tie::If6 => os::tie_v6(s, i),
        Tie::IfSwapped => os::tie_v4(s, i, true),
        Tie::Group => {
            self::tie(s, fam, if cfg!(target_os = "macos") && fam == Fam::Mapped { Tie::If6 } else { Tie::If }, i)?;
            s.set_multicast_if_v4(&i.v4).map_err(|e| io::Error::other(format!("IP_MULTICAST_IF: {e}")))
        }
        Tie::If | Tie::IfAddr => match fam {
            Fam::V4 => os::tie_v4(s, i, false),
            Fam::V6 => os::tie_v6(s, i),
            Fam::Mapped => {
                os::tie_v6(s, i)?;
                os::tie_v4(s, i, false).map_err(|e| io::Error::other(format!("IPv4 option on an IPv6 socket: {e}")))
            }
        },
    }
}
/// The own address the system picks for a UDP socket connected to `a` (sends nothing).
pub fn udp_probe(a: IpAddr) -> io::Result<IpAddr> {
    let any: SocketAddr = if a.is_ipv4() { "0.0.0.0:0" } else { "[::]:0" }.parse().unwrap();
    let s = UdpSocket::bind(any)?;
    s.connect((a, 9))?;
    Ok(s.local_addr()?.ip())
}
