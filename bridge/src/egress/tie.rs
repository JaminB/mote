// Tying a socket to one network adapter, or to its address.
#![allow(dead_code)] // until the watch looks

/// IPv4 only, as everything under a hold. The caller has bound it to the adapter's address before: only both together
/// held on every system (a number goes to the very next adapter, and an address alone leaks on Linux). `name` and `index`
/// are from the look of this moment, never kept.
#[cfg(windows)]
pub fn tie(
    s: &impl std::os::windows::io::AsRawSocket,
    _name: &str,
    index: u32,
) -> std::io::Result<()> {
    use windows_sys::Win32::Networking::WinSock::{setsockopt, IPPROTO_IP, IP_UNICAST_IF};
    // the one option here that wants its number in network order. In the wrong one every connect fails
    let n = index.to_be_bytes();
    let s = s.as_raw_socket() as usize;
    // SAFETY: the socket is open for as long as it is borrowed, and the length is that of `n`
    let r = unsafe { setsockopt(s, IPPROTO_IP, IP_UNICAST_IF, n.as_ptr(), n.len() as i32) };
    match r {
        0 => Ok(()),
        _ => Err(std::io::Error::last_os_error()),
    }
}

#[cfg(target_os = "linux")]
pub fn tie(s: &impl std::os::fd::AsRawFd, name: &str, _index: u32) -> std::io::Result<()> {
    option(s, libc::SOL_SOCKET, libc::SO_BINDTODEVICE, name.as_bytes())
}

#[cfg(target_os = "macos")]
pub fn tie(s: &impl std::os::fd::AsRawFd, _name: &str, index: u32) -> std::io::Result<()> {
    option(s, libc::IPPROTO_IP, libc::IP_BOUND_IF, &index.to_ne_bytes())
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn option(
    s: &impl std::os::fd::AsRawFd,
    level: libc::c_int,
    name: libc::c_int,
    value: &[u8],
) -> std::io::Result<()> {
    let len = value.len() as libc::socklen_t;
    // SAFETY: the socket is open for as long as it is borrowed, and the length is that of `value`
    let r = unsafe { libc::setsockopt(s.as_raw_fd(), level, name, value.as_ptr().cast(), len) };
    match r {
        0 => Ok(()),
        _ => Err(std::io::Error::last_os_error()),
    }
}

/// No hold on a VPN is offered here.
#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
pub fn tie<S>(_s: &S, _name: &str, _index: u32) -> std::io::Result<()> {
    Err(std::io::ErrorKind::Unsupported.into())
}

/// Can this system tie a socket at all? A Linux before 5.7 lets no plain user do it, and every look would then say
/// "starting" for ever. For `Can::tie`.
pub fn can() -> bool {
    // loopback: the first adapter of every system, by its name on Linux and by its number elsewhere
    std::net::UdpSocket::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .and_then(|s| tie(&s, "lo", 1))
        .is_ok()
}

#[cfg(test)]
mod tests {
    #[test]
    fn this_system_can_tie_or_offers_no_hold() {
        let offers = cfg!(any(windows, target_os = "linux", target_os = "macos"));
        assert_eq!(super::can(), offers);
    }
}
