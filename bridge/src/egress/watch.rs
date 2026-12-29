// The watch's decisions: is the chosen connection there, and does Mote's traffic go through it? Pure.

use std::net::Ipv4Addr;

/// What sort of connection an adapter is, as far as the system says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Tunnel,
    Wired,
    Wifi,
    /// A net of one's own devices (Tailscale).
    Mesh,
    Other,
}

impl Kind {
    const ALL: [(Kind, &'static str); 5] = [
        (Kind::Tunnel, "tunnel"),
        (Kind::Wired, "wired"),
        (Kind::Wifi, "wifi"),
        (Kind::Mesh, "mesh"),
        (Kind::Other, "other"),
    ];

    pub fn word(self) -> &'static str {
        Kind::ALL.iter().find(|k| k.0 == self).map_or("", |k| k.1)
    }

    pub fn of_word(w: &str) -> Option<Kind> {
        Kind::ALL.iter().find(|k| k.1 == w).map(|k| k.0)
    }
}

/// How the connection the owner chose is known again.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AdapterId {
    /// Windows' own id of it, which a new name does not change.
    pub id: Option<String>,
    pub name: String,
    pub descr: Option<String>,
    pub kind: Kind,
}

/// The chosen adapter as it is now, with what a socket is tied to. Two that differ in anything are two ties.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Adapter {
    pub id: AdapterId,
    pub v4: Ipv4Addr,
    /// How often it has appeared in this run. `judge` cannot know it (0): the gate counts and fills it in. After a
    /// going it is another one, so no socket from before sends.
    pub seen: u64,
}

/// What one look says about the chosen connection.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// It is up, and everything asked goes through it.
    Through(Adapter),
    Gone,
    /// It is up, but something goes another way; by which adapter, when that is known.
    Aside {
        by: Option<String>,
    },
    /// Not everything asked was answered.
    Unclear,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_kind_is_read_back_from_its_word() {
        for (k, w) in Kind::ALL {
            assert_eq!(k.word(), w);
            assert_eq!(Kind::of_word(w), Some(k));
        }
        for bad in ["", "Tunnel", "vpn"] {
            assert_eq!(Kind::of_word(bad), None);
        }
    }
}
