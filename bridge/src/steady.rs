//! What the owner turned on stays on: sharing and the UDP port come up by themselves, however late the
//! network or the port is there (a start at login comes before Wi-Fi; another program may hold the
//! port for a moment).
//!
//! `api::keep_up` tries again, a little later each time and at least every 30 s, and never touches the
//! owner's setting. It logs the first failure and the success after it, and a changed address, nothing
//! in between. The decisions are here and pure; time and addresses are passed in.

use crate::nearby::{ShareAddrs, Window};
use std::{net::Ipv4Addr, time::Duration};

/// The longest wait between two looks, also while nothing is wrong (an address may have changed).
const MAX_WAIT_S: u64 = 30;
/// Lines about a changed address: at most this many in `TOLD_MS`.
const TOLD_LINES: usize = 3;
const TOLD_MS: u64 = 600_000;

/// Why something the owner turned on is not open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    /// This machine has no address on a home network or Tailscale.
    Network,
    /// Another program has the port.
    Port,
    /// The bridge could not save its own file.
    Save,
}

impl Why {
    /// The fixed word the page gets.
    pub fn word(self) -> &'static str {
        match self {
            Why::Network => "network",
            Why::Port => "port",
            Why::Save => "save",
        }
    }
}

/// One thing the owner may turn on, and how opening it goes. This run only.
#[derive(Debug, Default)]
pub struct Steady {
    wanted: bool,
    why: Option<Why>,
    fails: u32,
}

impl Steady {
    pub fn wanted(&self) -> bool {
        self.wanted
    }

    /// The owner's word. Turned off, past failures are forgotten.
    pub fn want(&mut self, on: bool) {
        if !on {
            *self = Steady::default();
        }
        self.wanted = on;
    }

    /// It could not be opened. True for the first failure in a row: the one to log.
    pub fn failed(&mut self, why: Why) -> bool {
        self.fails = self.fails.saturating_add(1);
        self.why.replace(why).is_none()
    }

    /// It is open. True when it had failed before: worth a line.
    pub fn opened(&mut self) -> bool {
        self.fails = 0;
        self.why.take().is_some()
    }

    /// 2, 4, 8, 16, then 30 s after a failure; 30 s while all is well.
    fn delay(&self) -> Duration {
        let s = match self.fails {
            0 => MAX_WAIT_S,
            n => 1 << n.min(5),
        };
        Duration::from_secs(s.min(MAX_WAIT_S))
    }

    /// Why nobody can use it although it is on: not open (the last failure), or `open` with no address
    /// to be reached at now. `None`: it is off, or all is well.
    pub fn waiting(&self, open: bool, reachable: bool) -> Option<&'static str> {
        let why = if open {
            (!reachable).then_some(Why::Network)
        } else {
            self.why
        };
        why.filter(|_| self.wanted).map(Why::word)
    }
}

/// The addresses the log last named for sharing.
#[derive(Debug)]
pub struct Told {
    last: Option<ShareAddrs>,
    lines: Window,
}

impl Default for Told {
    fn default() -> Self {
        Told {
            last: None,
            lines: Window::new(TOLD_LINES, TOLD_MS, TOLD_LINES, TOLD_MS),
        }
    }
}

impl Told {
    pub fn said(&mut self, at: ShareAddrs) {
        self.last = Some(at);
    }

    /// Is a line due, now that the addresses are `at`? Then it counts as said. Never for no address
    /// at all (the next one is news again), and one held back by the limit comes later.
    pub fn due(&mut self, now: u64, at: ShareAddrs) -> bool {
        if at.ordered().is_empty()
            || self.last == Some(at)
            || !self.lines.take(now, Ipv4Addr::UNSPECIFIED)
        {
            return false;
        }
        self.last = Some(at);
        true
    }
}

#[derive(Debug, Default)]
pub struct Keep {
    pub share: Steady,
    /// The UDP port, for searches and the meeting point.
    pub udp: Steady,
    pub told: Told,
}

impl Keep {
    /// When to look again.
    pub fn delay(&self) -> Duration {
        self.share.delay().min(self.udp.delay())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(lan: Option<&str>, tailscale: Option<&str>) -> ShareAddrs {
        ShareAddrs {
            lan: lan.map(|a| a.parse().unwrap()),
            tailscale: tailscale.map(|a| a.parse().unwrap()),
        }
    }

    #[test]
    fn it_tries_again_less_often_and_logs_the_first_failure_and_the_success() {
        let mut s = Steady::default();
        s.want(true);
        let secs = |s: &Steady| s.delay().as_secs();
        assert_eq!(secs(&s), 30);
        let mut waits = vec![];
        let mut lines = 0;
        // no network for a while, then the port is taken
        for i in 0..8 {
            lines += usize::from(s.failed(if i < 4 { Why::Network } else { Why::Port }));
            waits.push(secs(&s));
        }
        assert_eq!(waits, [2, 4, 8, 16, 30, 30, 30, 30]);
        assert_eq!(lines, 1, "one line, whatever fails after it");
        assert!(s.wanted(), "a failure never turns it off");
        s.fails = u32::MAX;
        assert!(!s.failed(Why::Port) && secs(&s) == 30);
        assert!(s.opened(), "worth a line");
        assert!(!s.opened(), "opened with nothing wrong before: no line");
        assert_eq!(secs(&s), 30);
        assert!(s.failed(Why::Port), "a new failure is news again");
    }

    #[test]
    fn the_page_is_told_a_fixed_word_only_while_it_is_on() {
        let mut s = Steady::default();
        assert_eq!(s.waiting(false, false), None, "off");
        assert_eq!(s.waiting(true, false), None, "off");
        s.want(true);
        assert_eq!(s.waiting(true, true), None, "all is well");
        assert_eq!(s.waiting(true, false), Some("network"), "Wi-Fi went away");
        for (why, word) in [
            (Why::Network, "network"),
            (Why::Port, "port"),
            (Why::Save, "save"),
        ] {
            s.failed(why);
            assert_eq!(s.waiting(false, true), Some(word));
        }
        s.want(true);
        assert_eq!(s.waiting(false, true), Some("save"), "asked for again");
        s.want(false);
        assert_eq!((s.waiting(false, true), s.wanted()), (None, false));
        assert_eq!(s.delay().as_secs(), 30, "nothing to try");
    }

    #[test]
    fn the_sooner_of_the_two_is_waited_for() {
        let mut k = Keep::default();
        assert_eq!(k.delay().as_secs(), 30);
        k.udp.failed(Why::Port);
        assert_eq!(k.delay().as_secs(), 2);
        k.udp.opened();
        k.share.failed(Why::Network);
        assert_eq!(k.delay().as_secs(), 2);
    }

    #[test]
    fn a_changed_address_is_said_once_and_a_flapping_one_not_for_ever() {
        let mut t = Told::default();
        let (a, b) = (
            at(Some("192.168.1.20"), None),
            at(Some("192.168.1.31"), None),
        );
        t.said(a);
        assert!(!t.due(0, a), "the start's line said it");
        assert!(!t.due(0, at(None, None)), "gone is no address to say");
        assert!(!t.due(0, a), "and back the same");
        let both = at(Some("192.168.1.20"), Some("100.101.102.103"));
        assert!(t.due(1000, both), "Tailscale came online");
        assert!(!t.due(2000, both));
        assert!(t.due(3000, b) && t.due(4000, a));
        assert!(!t.due(5000, b), "three lines in ten minutes");
        assert!(!t.due(600_999, b));
        assert!(t.due(601_000, b), "the held-back one comes later");
    }
}
