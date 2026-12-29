// The watch's eyes on Linux: the adapters, and being told of a change. Sends nothing.

use super::sample_unix as unix;
use super::watch::{IfaceNow, Kind};
use std::os::fd::AsRawFd;
use std::path::Path;

pub use unix::Changes;

pub fn ifaces() -> Option<Vec<IfaceNow>> {
    unix::ifaces(|name, _| read(Path::new("/sys/class/net"), name))
}

fn read(net: &Path, name: &str) -> Kind {
    let dir = net.join(name);
    let ty = std::fs::read_to_string(dir.join("type")).unwrap_or_default();
    let has = |f: &str| dir.join(f).exists();
    // newer kernels can be without the first
    let wireless = has("wireless") || has("phy80211");
    kind(name, &ty, has("tun_flags"), wireless, has("device"))
}

/// `ty`: ARPHRD_* of the kernel. `device`: there is hardware behind it, not a bridge or a container's end. A tunnel has none:
/// a phone card whose driver speaks plain IP says 65534 too. PPP (512) is a VPN here and the only way out there, so it is
/// no tunnel either. The adapters that phone cards' drivers make over the card (`qmimux0`, `rmnet0`) have no link to it: only
/// their names tell.
fn kind(name: &str, ty: &str, tun: bool, wireless: bool, device: bool) -> Kind {
    if ["tailscale", "zt"].iter().any(|n| name.starts_with(n)) {
        return Kind::Mesh;
    }
    if ["qmimux", "wwan", "rmnet"]
        .iter()
        .any(|n| name.starts_with(n))
    {
        return Kind::Other;
    }
    match ty.trim() {
        _ if tun => Kind::Tunnel,
        // none (WireGuard), IP in IP, IPv6 in IPv6, IPv6 in IPv4, GRE, GRE over IPv6
        "65534" | "768" | "769" | "776" | "778" | "823" if !device => Kind::Tunnel,
        "1" if wireless => Kind::Wifi,
        "1" if device => Kind::Wired,
        _ => Kind::Other,
    }
}

/// The groups of the kernel's messages: adapters, and for both families addresses and routes; and IPv4's rules, which
/// some VPN programs set last.
const GROUPS: u32 = 0x1 | 0x10 | 0x40 | 0x80 | 0x100 | 0x400;

impl Changes {
    pub fn listen() -> Option<Changes> {
        let s = unix::socket(libc::AF_NETLINK, libc::SOCK_RAW, libc::NETLINK_ROUTE).ok()?;
        // SAFETY: all of it may be 0
        let mut a: libc::sockaddr_nl = unsafe { std::mem::zeroed() };
        a.nl_family = libc::AF_NETLINK as libc::sa_family_t;
        a.nl_groups = GROUPS;
        let len = size_of::<libc::sockaddr_nl>() as libc::socklen_t;
        // SAFETY: an open socket, and a whole address of the length that is said
        let r = unsafe { libc::bind(s.as_raw_fd(), (&raw const a).cast(), len) };
        // whatever the kernel says in these groups is a change
        (r == 0).then(|| Changes::over(s, |_| true)).flatten()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_kind_from_what_sys_says() {
        for (name, ty, tun, wireless, device, want) in [
            ("tun0", "65534\n", true, false, false, Kind::Tunnel),
            ("wg0", "65534\n", false, false, false, Kind::Tunnel),
            ("ppp0", "512\n", false, false, false, Kind::Other),
            ("wwan0", "65534\n", false, false, true, Kind::Other),
            ("card0", "65534\n", false, false, true, Kind::Other),
            ("qmimux0", "65534\n", false, false, false, Kind::Other),
            ("rmnet_data0", "65534\n", false, false, false, Kind::Other),
            ("tap0", "1\n", true, false, false, Kind::Tunnel),
            ("wlan0", "1\n", false, true, true, Kind::Wifi),
            ("eth0", "1\n", false, false, true, Kind::Wired),
            ("docker0", "1\n", false, false, false, Kind::Other),
            ("lo", "772\n", false, false, false, Kind::Other),
            ("tailscale0", "65534\n", true, false, false, Kind::Mesh),
            ("gone0", "", false, false, false, Kind::Other),
        ] {
            assert_eq!(kind(name, ty, tun, wireless, device), want, "{name}");
        }
    }

    #[test]
    fn sys_is_read() {
        assert_eq!(read(Path::new("/sys/class/net"), "lo"), Kind::Other);
        let dir = std::env::temp_dir().join(format!("mote-sys-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("a0")).unwrap();
        std::fs::write(dir.join("a0/type"), "1\n").unwrap();
        std::fs::write(dir.join("a0/tun_flags"), "0x1002\n").unwrap();
        let got = read(&dir, "a0");
        let mut wifi = vec![];
        for sign in ["wireless", "phy80211"] {
            std::fs::create_dir_all(dir.join(sign).join(sign)).unwrap();
            std::fs::write(dir.join(sign).join("type"), "1\n").unwrap();
            wifi.push(read(&dir, sign));
        }
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(got, Kind::Tunnel);
        assert_eq!(wifi, [Kind::Wifi; 2]);
    }

    #[tokio::test]
    async fn the_kernel_takes_the_groups() {
        assert!(Changes::listen().is_some());
    }
}
