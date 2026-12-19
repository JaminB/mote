//! Stream tickets: a URL a media renderer on the LAN can GET without the token.
//!
//! A ticket is 128 bits from the OS RNG, names exactly one file of one torrent, is read-only,
//! expires after 12 h (and when the bridge exits: tickets live in memory only), and can be
//! revoked. At most 16 live tickets; issuing a 17th drops the oldest. `GET /s/{ticket}/{name}`
//! works only with `--lan`, only for an IPv4-literal `Host`, and only from a private or loopback
//! peer; `name` is decoration for renderers that look at file extensions, never used to find
//! anything.

use crate::netguard::v4_private;
use rand::TryRngCore;
use std::{
    collections::HashMap,
    net::{IpAddr, Ipv4Addr, SocketAddr},
};

pub const TTL_MS: u64 = 12 * 3600 * 1000;
pub const MAX_TICKETS: usize = 16;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ticket {
    pub hash: String,
    pub idx: usize,
    pub expires: u64,
    seq: u64,
}

#[derive(Default)]
pub struct Tickets {
    map: HashMap<String, Ticket>,
    seq: u64,
}

impl Tickets {
    /// Store `id` for one file; returns the expiry (ms since the epoch).
    pub fn issue(&mut self, id: String, hash: &str, idx: usize, now_ms: u64) -> u64 {
        self.map.retain(|_, t| t.expires > now_ms);
        while self.map.len() >= MAX_TICKETS {
            let oldest = self
                .map
                .iter()
                .min_by_key(|(_, t)| t.seq)
                .map(|(k, _)| k.clone());
            match oldest {
                Some(k) => self.map.remove(&k),
                None => break,
            };
        }
        self.seq += 1;
        let expires = now_ms + TTL_MS;
        self.map.insert(
            id,
            Ticket {
                hash: hash.to_string(),
                idx,
                expires,
                seq: self.seq,
            },
        );
        expires
    }

    /// The file a live ticket names. Unknown, expired and malformed all look the same: `None`.
    pub fn get(&mut self, id: &str, now_ms: u64) -> Option<(String, usize)> {
        if !id_ok(id) {
            return None;
        }
        match self.map.get(id) {
            Some(t) if t.expires > now_ms => Some((t.hash.clone(), t.idx)),
            Some(_) => {
                self.map.remove(id);
                None
            }
            None => None,
        }
    }

    pub fn revoke(&mut self, id: &str) {
        self.map.remove(id);
    }

    pub fn len(&self) -> usize {
        self.map.len()
    }
}

/// 32 lowercase hex characters (128 bits).
pub fn id_ok(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn new_id() -> Result<String, String> {
    let mut b = [0u8; 16];
    rand::rngs::OsRng
        .try_fill_bytes(&mut b)
        .map_err(|e| format!("OS random number generator: {e}"))?;
    Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}

/// `Host` of a `/s/` request: an IPv4 literal with our port. Never a name (DNS rebinding),
/// not even `localhost`.
pub fn stream_host_ok(host: &str, port: u16) -> bool {
    host.strip_suffix(&format!(":{port}"))
        .is_some_and(|h| h.parse::<Ipv4Addr>().is_ok())
}

/// Who may fetch a ticket: a device on the private LAN, or this machine.
pub fn peer_ok(peer: SocketAddr) -> bool {
    match peer.ip() {
        IpAddr::V4(v4) => v4_private(v4) || v4.is_loopback(),
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => v4_private(v4) || v4.is_loopback(),
            None => v6.is_loopback(),
        },
    }
}

/// Last path component, percent-encoded to unreserved characters, at most 120 bytes.
pub fn url_name(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or("");
    let mut out = String::new();
    for b in name.bytes() {
        let piece = if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            (b as char).to_string()
        } else {
            format!("%{b:02X}")
        };
        if out.len() + piece.len() > 120 {
            break;
        }
        out.push_str(&piece);
    }
    if out.is_empty() || out == "." || out == ".." {
        "file".into()
    } else {
        out
    }
}

/// The local address the OS would use to reach `dest` (a connected UDP socket's local
/// address; connecting a UDP socket sends nothing).
pub fn local_ip_toward(dest: SocketAddr) -> Option<IpAddr> {
    let any: IpAddr = match dest {
        SocketAddr::V4(_) => Ipv4Addr::UNSPECIFIED.into(),
        SocketAddr::V6(_) => std::net::Ipv6Addr::UNSPECIFIED.into(),
    };
    let s = std::net::UdpSocket::bind((any, 0)).ok()?;
    s.connect(dest).ok()?;
    s.local_addr().ok().map(|a| a.ip())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(n: u8) -> String {
        format!("{n:032x}")
    }

    #[test]
    fn ids_are_128_bit_hex() {
        let a = new_id().unwrap();
        let b = new_id().unwrap();
        assert!(id_ok(&a) && id_ok(&b));
        assert_ne!(a, b);
        assert!(!id_ok(""));
        assert!(!id_ok(&"A".repeat(32)), "uppercase");
        assert!(!id_ok(&"a".repeat(31)));
        assert!(!id_ok(&"a".repeat(33)));
        assert!(!id_ok("../../../../etc/passwd/aaaaaaaaa"));
    }

    #[test]
    fn issue_get_expire_revoke() {
        let mut t = Tickets::default();
        let exp = t.issue(id(1), "ab", 3, 1000);
        assert_eq!(exp, 1000 + TTL_MS);
        assert_eq!(t.get(&id(1), 2000), Some(("ab".into(), 3)));
        assert_eq!(t.get(&id(2), 2000), None, "unknown");
        assert_eq!(t.get("zz", 2000), None, "malformed");
        assert_eq!(t.get(&id(1), exp), None, "expired");
        assert_eq!(t.len(), 0, "expired ticket is dropped");
        t.issue(id(3), "cd", 0, 0);
        t.revoke(&id(3));
        assert_eq!(t.get(&id(3), 1), None, "revoked");
    }

    #[test]
    fn at_most_sixteen_oldest_evicted() {
        let mut t = Tickets::default();
        for i in 0..(MAX_TICKETS as u8 + 2) {
            t.issue(id(i), "h", i as usize, 10);
        }
        assert_eq!(t.len(), MAX_TICKETS);
        assert_eq!(t.get(&id(0), 11), None);
        assert_eq!(t.get(&id(1), 11), None);
        assert_eq!(t.get(&id(2), 11), Some(("h".into(), 2)));
        assert_eq!(
            t.get(&id(MAX_TICKETS as u8 + 1), 11),
            Some(("h".into(), 17))
        );
    }

    #[test]
    fn stream_host_accepts_ipv4_literal_only() {
        assert!(stream_host_ok("192.168.1.5:5000", 5000));
        assert!(stream_host_ok("127.0.0.1:5000", 5000));
        assert!(
            !stream_host_ok("localhost:5000", 5000),
            "a name, even localhost"
        );
        assert!(!stream_host_ok("evil.example:5000", 5000));
        assert!(!stream_host_ok("192.168.1.5:5001", 5000));
        assert!(!stream_host_ok("192.168.1.5", 5000));
        assert!(!stream_host_ok("[::1]:5000", 5000));
        assert!(!stream_host_ok("", 5000));
    }

    #[test]
    fn peers_private_or_loopback_only() {
        let p = |s: &str| s.parse::<SocketAddr>().unwrap();
        assert!(peer_ok(p("192.168.1.40:5555")));
        assert!(peer_ok(p("10.0.0.2:1")));
        assert!(peer_ok(p("172.16.0.9:1")));
        assert!(peer_ok(p("127.0.0.1:1")));
        assert!(peer_ok(p("[::1]:1")));
        assert!(peer_ok(p("[::ffff:192.168.1.4]:1")));
        assert!(!peer_ok(p("8.8.8.8:1")));
        assert!(!peer_ok(p("100.64.0.1:1")), "CGNAT is not the home LAN");
        assert!(!peer_ok(p("169.254.1.1:1")));
        assert!(!peer_ok(p("[2001:4860::1]:1")));
        assert!(!peer_ok(p("[fe80::1]:1")));
        assert!(!peer_ok(p("[::ffff:8.8.8.8]:1")));
    }

    #[test]
    fn names_are_safe_url_segments() {
        assert_eq!(url_name("Sintel/Sintel.mp4"), "Sintel.mp4");
        assert_eq!(
            url_name("a/My Film (2020).mkv"),
            "My%20Film%20%282020%29.mkv"
        );
        assert_eq!(url_name("x/../.."), "file");
        assert_eq!(url_name(""), "file");
        assert_eq!(url_name("ü.mp3"), "%C3%BC.mp3");
        assert!(url_name(&"é".repeat(200)).len() <= 120);
    }
}
