// Every rule of the gate that can be turned, one constant each. The decisions read them from here and nowhere else.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::time::Duration;

// ---- who is held ----

/// Do the bridge's update and the daily tracker list stop with the gate? They name no torrent, so they go on,
/// direct, in every state.
pub const UPKEEP_HELD: bool = false;

/// Do plugin requests (and a `.torrent` by address) stop with the gate? They do, are tied under a VPN hold, and
/// go through the proxy.
pub const PLUGINS_HELD: bool = true;

/// Does sharing with the owner's other Motes (home network, Tailscale), devices at home and the remotes stop with
/// the gate? It goes on.
pub const OWN_MOTES_HELD: bool = false;

/// Does the stop by hand also stop the update and the tracker list? It does not.
pub const STOP_HOLDS_UPKEEP: bool = false;

/// Do plugin requests wait too until the owner of a new installation has chosen how torrents connect? They do not:
/// nothing is loaded from peers by them, and the question would stand before somebody who has started nothing.
pub const CHOOSE_HOLDS_PLUGINS: bool = false;

/// Do the notes that linked Motes leave each other in the DHT go by a held VPN alone? They do: whoever keeps one sees the
/// address it came from, and a Mote's real address never reaches the DHT for them.
pub const NOTES_BY_VPN_ALONE: bool = true;

/// May a page over `--lan` press stop? It changes nothing of the gate.
pub const LAN_PAGE_MAY_STOP: bool = false;

// ---- the VPN hold ----

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AndroidVpnHold {
    /// Point to Android's own "block connections without VPN"; build nothing.
    SayOnly,
    /// A hold of Mote's own.
    Hold,
}
/// Android lets no app read the routes.
pub const ANDROID_VPN_HOLD: AndroidVpnHold = AndroidVpnHold::SayOnly;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HoldAndProxy {
    /// A VPN hold or a proxy, not both.
    OneOfTwo,
    Both,
}
pub const HOLD_AND_PROXY: HoldAndProxy = HoldAndProxy::OneOfTwo;

/// The chosen VPN is up, but the system sends another way: stop.
pub const ASIDE_CLOSES: bool = true;

/// Where no socket can be tied: offer a hold that only watches? No hold is offered there.
pub const WATCH_ONLY_HOLD: bool = false;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TieBy {
    /// The adapter's number or name alone. A number can be given out again for another adapter.
    Adapter,
    /// Its address as well, so that a stale number fails instead of leading elsewhere.
    AdapterAndAddress,
}
/// How a socket is tied, on every system.
pub const TIE_BY: TieBy = TieBy::AdapterAndAddress;

/// IPv6 under a VPN hold? None: it needs a second socket for each use.
pub const BOUND_V6: bool = false;

/// An incoming listener under a VPN hold? None, until the VPN's forwarded port is known.
pub const BOUND_LISTEN: bool = false;

/// Local discovery under a VPN hold? None.
pub const BOUND_LSD: bool = false;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BoundNames {
    /// The system's resolver, which asks by whichever adapter it likes, whatever the tie.
    System,
    /// Mote's own lookup over a tied socket, never the system's.
    Adapter,
}
/// Who looks names up under a VPN hold.
pub const BOUND_NAMES: BoundNames = BoundNames::Adapter;

/// A resolver of Mote's choosing, asked through the tunnel when no other answers there. None: that would be a new
/// party that sees the names.
pub const LAST_RESOLVER: Option<IpAddr> = None;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Repoint {
    /// The bridge starts itself again.
    Restart,
    /// The live session's sockets are tied anew.
    InPlace,
}
/// How a new tie reaches a live session, where the engine can do it (Windows, macOS). Elsewhere it is `Restart`.
pub const REPOINT: Repoint = Repoint::InPlace;

/// The bridge starts itself again for a tie or a new proxy address at most this often; meanwhile the gate stays
/// closed and says why.
pub const RETIE_RESTART_EVERY: Duration = Duration::from_secs(10 * 60);

/// macOS numbers a tunnel anew at each connect: the one tunnel that carries every probe counts as the chosen one.
pub const MAC_FOLLOW_TUNNEL: bool = true;

/// How often the watch looks when the system tells it nothing.
pub const WATCH_POLL: Duration = Duration::from_secs(1);

/// An older look than this is no look: closed.
pub const FRESH: Duration = Duration::from_secs(3);

/// How long the looks must agree before the gate opens.
pub const SETTLE: Duration = Duration::from_secs(3);

/// Where the watch's sockets point. Connecting a UDP socket sends nothing, and nothing is ever sent to these, so who
/// holds them does not matter. No public resolver: VPN and DNS programs give those routes of their own. One in each
/// half of the addresses, since a VPN program may take the two halves instead of the default route, and a look at one
/// can miss it.
pub const PROBES_V4: [Ipv4Addr; 2] = [Ipv4Addr::new(96, 0, 0, 1), Ipv4Addr::new(160, 0, 0, 1)];
/// The same for IPv6, whose public addresses all lie in one half.
pub const PROBES_V6: [Ipv6Addr; 2] = [
    Ipv6Addr::new(0x2400, 0, 0, 0, 0, 0, 0, 1),
    Ipv6Addr::new(0x2a00, 0, 0, 0, 0, 0, 0, 1),
];

// ---- the proxy ----

/// How often a proxy in use is greeted.
pub const PROXY_GREET_EVERY: Duration = Duration::from_secs(30);

/// So many greetings in a row without an answer, and the proxy is down.
pub const PROXY_MISSES: u32 = 3;

/// The tampering check comes at a time drawn between these two after the last one.
pub const TAMPER_EVERY: (Duration, Duration) =
    (Duration::from_secs(15 * 60), Duration::from_secs(30 * 60));

/// How long the start waits for the first check's verdict.
pub const TAMPER_START_WAIT: Duration = Duration::from_secs(20);

/// Is a failed tampering check tried again without the proxy? Never: that would show the site this computer's
/// address.
pub const CONFIRM_DIRECT: bool = false;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::netguard::{v4_public, v6_public};

    #[test]
    fn the_probes_are_public_and_see_both_halves() {
        assert!(PROBES_V4.into_iter().all(v4_public));
        assert!(PROBES_V4[0].octets()[0] < 128 && PROBES_V4[1].octets()[0] >= 128);
        assert!(PROBES_V6.into_iter().all(v6_public));
        assert_ne!(PROBES_V6[0], PROBES_V6[1]);
    }

    /// One look that comes late must not close the gate, and what opens it is more than one look.
    #[test]
    fn the_times_fit_together() {
        assert!(FRESH >= 2 * WATCH_POLL);
        assert!(SETTLE >= 2 * WATCH_POLL);
        assert!(TAMPER_EVERY.0 < TAMPER_EVERY.1);
        assert!(TAMPER_START_WAIT < TAMPER_EVERY.0);
    }
}
