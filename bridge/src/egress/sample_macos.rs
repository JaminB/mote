// The watch's eyes on macOS: the adapters, and being told of a change. Sends nothing.

use super::sample_unix as unix;
use super::watch::{IfaceNow, Kind};
use std::net::Ipv4Addr;

pub use unix::Changes;

pub fn ifaces() -> Option<Vec<IfaceNow>> {
    unix::ifaces(kind)
}

/// The name is all it says. Cable and Wi-Fi are both `en`, so they are "other", and a mesh is a tunnel like any
/// other: only its address, from the block such nets use, tells it. PPP may be a VPN or the dialled internet itself.
fn kind(name: &str, v4: &[Ipv4Addr]) -> Kind {
    let tunnels = ["utun", "ipsec", "tun", "tap"];
    if !tunnels.iter().any(|t| name.starts_with(t)) {
        return Kind::Other;
    }
    match v4.iter().any(|a| crate::share::v4_cgnat(*a)) {
        true => Kind::Mesh,
        false => Kind::Tunnel,
    }
}

impl Changes {
    pub fn listen() -> Option<Changes> {
        let s = unix::socket(libc::PF_ROUTE, libc::SOCK_RAW, libc::AF_UNSPEC).ok()?;
        Changes::over(s, counts)
    }
}

/// Every program's questions about a route are heard too: asked (4), failing (5) and not found (7) change nothing. The
/// kind of a message is its fourth byte.
fn counts(message: &[u8]) -> bool {
    message.get(3).is_some_and(|t| !matches!(t, 4 | 5 | 7))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_kind_from_its_name() {
        let cgnat = [Ipv4Addr::new(100, 64, 0, 1)];
        let other = [Ipv4Addr::new(192, 0, 2, 1)];
        assert_eq!(kind("utun4", &other), Kind::Tunnel);
        assert_eq!(kind("utun4", &[]), Kind::Tunnel);
        assert_eq!(kind("utun4", &cgnat), Kind::Mesh);
        assert_eq!(kind("ipsec0", &other), Kind::Tunnel);
        assert_eq!(kind("ppp0", &other), Kind::Other);
        for name in ["en0", "lo0", "bridge0", "awdl0"] {
            assert_eq!(kind(name, &cgnat), Kind::Other);
        }
    }

    #[test]
    fn a_question_is_no_change() {
        // length (two bytes), version, kind
        for (t, want) in [
            (1, true),
            (2, true),
            (12, true),
            (14, true),
            (4, false),
            (7, false),
        ] {
            assert_eq!(counts(&[92, 0, 5, t, 0, 0]), want, "{t}");
        }
        assert!(!counts(&[92, 0, 5]));
    }

    #[tokio::test]
    async fn the_system_takes_the_socket() {
        assert!(Changes::listen().is_some());
    }
}
