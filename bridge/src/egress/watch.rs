// The watch's decisions: is the chosen connection there, and does Mote's traffic go through it? Pure.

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
