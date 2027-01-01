//! The networks this bridge is found on for good (`Data::homes`): each known by its subnet and by its router's hardware
//! address, because half the world's networks are `192.168.1.0/24`. Where the router cannot be read (Android, a VPN that took
//! the route away) no network is one of them, and everything is as it was without this.
//!
//! A router's address stays on this computer: in `nearby.json`, owner-only. It is in no answer, not in the page's either, and
//! in no log line; no type that holds one has `Debug`.
//!
//! Everything here is pure; `neighbours::routers` reads the system.

use crate::nearby::Net;

/// The hardware address of one machine: six bytes, not all zero, not a group's (broadcast, multicast).
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Mac([u8; 6]);

impl Mac {
    pub fn of(b: &[u8]) -> Option<Mac> {
        let m: [u8; 6] = b.try_into().ok()?;
        (m.iter().any(|b| *b != 0) && m[0] & 1 == 0).then_some(Mac(m))
    }
    /// As `nearby.json` has it: 12 lowercase hex digits.
    pub fn parse(s: &str) -> Option<Mac> {
        Mac::of(&crate::nearby::unhex::<6>(s)?)
    }
    pub fn digits(&self) -> String {
        crate::nearby::hex(&self.0)
    }
}

/// A router of a network this computer is on now, with this computer's own address there.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Router {
    pub net: Net,
    pub mac: Mac,
}

/// A network to be found on for good.
#[derive(Clone, PartialEq, Eq)]
pub struct Home {
    pub net: String,
    pub router: Mac,
}

/// Does `ok` hold for a router of every card this computer has on the network `cidr`? No, where no router is known there: two
/// cards can have the same numbers on two networks, and an address does not tell them apart.
fn every_card(routers: &[Router], cidr: &str, ok: impl Fn(&Mac) -> bool) -> bool {
    let mut here = routers.iter().filter(|r| r.net.cidr() == cidr).peekable();
    here.peek().is_some()
        && here.all(|r| {
            let same = |o: &&Router| o.net.ip == r.net.ip;
            routers.iter().filter(same).any(|o| ok(&o.mac))
        })
}

/// Is the network `cidr` this computer is on now one of `homes`?
pub fn is_home(homes: &[Home], routers: &[Router], cidr: &str) -> bool {
    every_card(routers, cidr, |m| {
        homes.iter().any(|h| h.net == cidr && h.router == *m)
    })
}

/// The network `cidr` this computer is on now, as it would be kept. `None`: its router is not known.
pub fn home_on(routers: &[Router], cidr: &str) -> Option<Home> {
    routers
        .iter()
        .filter(|r| r.net.cidr() == cidr)
        .find(|r| every_card(routers, cidr, |m| *m == r.mac))
        .map(|r| Home {
            net: cidr.to_string(),
            router: r.mac,
        })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) fn router(own: &str, last: u8) -> Router {
        Router {
            net: Net {
                ip: own.parse().unwrap(),
                mask: "255.255.255.0".parse().unwrap(),
            },
            mac: Mac::of(&[0x3c, 1, 2, 3, 4, last]).unwrap(),
        }
    }

    const HOME: &str = "192.168.1.0/24";

    #[test]
    fn a_hardware_address_is_one_machines_and_read_strictly() {
        let m = Mac::of(&[0x3c, 1, 2, 3, 4, 0xfe]).unwrap();
        assert_eq!(m.digits(), "3c01020304fe");
        assert!(Mac::parse("3c01020304fe") == Some(m));
        for no in [
            &[0u8; 6][..],
            &[0xff; 6],
            &[0x01, 0, 0x5e, 0, 0, 1],
            &[0x3c, 1, 2, 3, 4],
            &[],
        ] {
            assert!(Mac::of(no).is_none(), "{no:?}");
        }
        for no in [
            "",
            "3c01020304",
            "3c:01:02:03:04:fe",
            "000000000000",
            "ffffffffffff",
            "zz01020304fe",
        ] {
            assert!(Mac::parse(no).is_none(), "{no}");
        }
    }

    #[test]
    fn a_home_is_its_numbers_and_its_router() {
        let here = [router("192.168.1.20", 1)];
        let homes = [home_on(&here, HOME).unwrap()];
        assert!(homes[0].net == HOME && homes[0].router == here[0].mac);
        assert!(is_home(&homes, &here, HOME));
        assert!(!is_home(&homes, &[router("192.168.1.20", 2)], HOME));
        assert!(!is_home(&homes, &[router("192.168.2.20", 1)], HOME));
        let other = "192.168.2.0/24";
        assert!(!is_home(&homes, &[router("192.168.2.20", 1)], other));
        // not read: no home, and none to keep
        assert!(!is_home(&homes, &[], HOME) && home_on(&[], HOME).is_none());
        assert!(!is_home(&[], &here, HOME));
    }

    /// A cable at home and a foreign Wi-Fi with the same numbers.
    #[test]
    fn two_cards_with_the_same_numbers_are_home_only_when_both_are() {
        let (cable, wifi) = (router("192.168.1.20", 1), router("192.168.1.21", 2));
        let homes = [home_on(&[cable], HOME).unwrap()];
        assert!(!is_home(&homes, &[cable, wifi], HOME));
        assert!(!is_home(&homes, &[wifi, cable], HOME));
        assert!(home_on(&[cable, wifi], HOME).is_none());
        let both = [cable, router("192.168.1.21", 1)];
        assert!(is_home(&homes, &both, HOME) && home_on(&both, HOME).is_some());
        // one card that knows two ways out of the same network
        assert!(is_home(&homes, &[router("192.168.1.20", 2), cable], HOME));
    }
}
