//! The meeting point: a phone's and this computer's browser learn their real addresses on a network
//! they share. The wire format is in `API.md` ("Meeting point").
//!
//! A web page may name a STUN server by address, and a STUN Binding request is one question: "which
//! address do you see me at?". While the setting `meet` is on (off by default) the bridge answers it
//! on the UDP port searches use (`nearby::UDP_PORT`), so a page behind a VPN that carries the default
//! route still learns its home and its Tailscale address, and offers them to the other browser.
//!
//! * Exactly 20 bytes are answered: a Binding request without attributes, as browsers send to a STUN
//!   server. The answer is 32 bytes and holds only the address and port it goes to.
//! * Only to this machine, to another one on a home network (or on a VPN's shared private subnet, which
//!   `home_nets` cannot tell from one), and to `100.64.0.0/10` while this machine
//!   has a Tailscale address. Never to a public address.
//! * STUN carries no key (a browser sends a bare request), so the bounds are what is answered, to whom
//!   and how often: a forged sender gets at most 4 answers a second sent to it, 40 in all, and an answer
//!   is itself never a question, so two bridges cannot be made to talk to each other.
//!
//! Everything here is pure (time, addresses and interfaces are passed in); the socket is in `api.rs`.

use crate::{
    nearby::{asked_nets, home_nets, on_link, tailscale_ip, Iface, Net, Window},
    netguard::v4_private,
    share::v4_cgnat,
};
use serde_json::{json, Value};
use std::net::{Ipv4Addr, SocketAddrV4};

pub const REQUEST_LEN: usize = 20;
pub const ANSWER_LEN: usize = 32;
const BINDING_REQUEST: [u8; 2] = [0x00, 0x01];
const BINDING_SUCCESS: [u8; 2] = [0x01, 0x01];
const COOKIE: [u8; 4] = [0x21, 0x12, 0xa4, 0x42];
const XOR_MAPPED_ADDRESS: [u8; 2] = [0x00, 0x20];
/// Answers a second to one address, and in all.
const EACH: usize = 4;
const ALL: usize = 40;

/// The transaction id of a STUN Binding request with no attributes: exactly 20 bytes, type 1,
/// length 0, the magic cookie. Anything else is no question for this bridge.
pub fn stun_request_ok(b: &[u8]) -> Option<[u8; 12]> {
    let b: &[u8; REQUEST_LEN] = b.try_into().ok()?;
    let ok = b[..2] == BINDING_REQUEST && b[2..4] == [0, 0] && b[4..8] == COOKIE;
    ok.then(|| b[8..].try_into().ok())?
}

/// A Binding success with XOR-MAPPED-ADDRESS (RFC 8489, 14.2) and nothing else.
pub fn stun_answer(id: &[u8; 12], to: SocketAddrV4) -> [u8; ANSWER_LEN] {
    let mut b = [0u8; ANSWER_LEN];
    b[..2].copy_from_slice(&BINDING_SUCCESS);
    b[3] = (ANSWER_LEN - REQUEST_LEN) as u8;
    b[4..8].copy_from_slice(&COOKIE);
    b[8..20].copy_from_slice(id);
    b[20..22].copy_from_slice(&XOR_MAPPED_ADDRESS);
    b[23] = 8; // the attribute's length
    b[25] = 1; // IPv4
    let cookie = u32::from_be_bytes(COOKIE);
    let port = to.port() ^ (cookie >> 16) as u16;
    b[26..28].copy_from_slice(&port.to_be_bytes());
    b[28..].copy_from_slice(&(u32::from(*to.ip()) ^ cookie).to_be_bytes());
    b
}

/// This machine's networks, as its interfaces say.
#[derive(Clone, Debug, Default)]
pub struct Here {
    pub nets: Vec<Net>,
    /// Those of them that are no VPN's or virtual switch's: what an answer to a search may name.
    pub asked: Vec<Net>,
    own: Vec<Ipv4Addr>,
    tailscale: bool,
}

impl Here {
    pub fn of(ifaces: &[Iface]) -> Here {
        Here {
            nets: home_nets(ifaces),
            asked: asked_nets(ifaces),
            own: ifaces.iter().map(|i| i.ip).collect(),
            tailscale: tailscale_ip(ifaces).is_some(),
        }
    }

    /// Is there a network another device could ask on?
    pub fn reachable(&self) -> bool {
        self.tailscale || !self.nets.is_empty()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sender {
    /// This machine: its own page asks.
    Own,
    Other,
}

/// Who is answered: this machine, another one on a home network, and an address in `100.64.0.0/10`
/// while this machine has a Tailscale address. Never a public address (not even one of this machine's
/// own), and never a port below 1024: no browser asks from one, and a forged sender there would have a
/// system service get the answer.
pub fn sender_of(src: SocketAddrV4, here: &Here) -> Option<Sender> {
    let ip = *src.ip();
    if src.port() < 1024 {
        return None;
    }
    if ip.is_loopback() {
        return Some(Sender::Own);
    }
    let (private, cgnat) = (v4_private(ip), v4_cgnat(ip));
    if (private || cgnat) && here.own.contains(&ip) {
        return Some(Sender::Own);
    }
    let other = (private && on_link(&here.nets, ip).is_some()) || (cgnat && here.tailscale);
    other.then_some(Sender::Other)
}

/// The responder's part of this run: the setting in effect, its limits, and when another device last
/// got an answer (memory only: which device is known to the limits alone).
#[derive(Debug)]
pub struct Meet {
    on: bool,
    answers: Window,
    heard: Option<u64>,
}

impl Default for Meet {
    fn default() -> Self {
        Meet::new(false)
    }
}

impl Meet {
    pub fn new(on: bool) -> Meet {
        Meet {
            on,
            answers: Window::new(EACH, 1000, ALL, 1000),
            heard: None,
        }
    }

    pub fn on(&self) -> bool {
        self.on
    }

    /// Turned off, it forgets that anyone asked: the time, and the addresses the limits counted.
    pub fn set_on(&mut self, on: bool) {
        self.on = on;
        if !on {
            *self = Meet::new(false);
        }
    }

    /// The answer to a datagram, or silence. `now` in milliseconds of this run.
    pub fn answer(
        &mut self,
        now: u64,
        b: &[u8],
        src: SocketAddrV4,
        here: &Here,
    ) -> Option<[u8; ANSWER_LEN]> {
        if !self.on {
            return None;
        }
        let id = stun_request_ok(b)?;
        let who = sender_of(src, here)?;
        if !self.answers.take(now, *src.ip()) {
            return None;
        }
        if who == Sender::Other {
            self.heard = Some(now);
        }
        Some(stun_answer(&id, src))
    }

    /// `/bridge`'s `meet`: `port` only while it is on and the socket is `open`; `waiting` a fixed
    /// word of `steady::Steady::waiting`, only while it is on; `heard` in seconds. Never an address.
    pub fn json(&self, now: u64, open: bool, waiting: Option<&str>) -> Value {
        json!({
            "on": self.on,
            "port": (self.on && open).then_some(crate::nearby::UDP_PORT),
            "waiting": waiting.filter(|_| self.on),
            "heard": self.heard.map(|at| now.saturating_sub(at) / 1000),
        })
    }
}

/// Is the UDP socket open? For searches while this bridge shares (`sharing`: the share listener is
/// open and there is a `nearby.json`), as ever, or for the meeting point.
pub fn socket_wanted(sharing: bool, meet: bool) -> bool {
    sharing || meet
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: [u8; 12] = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

    fn request() -> Vec<u8> {
        [&[0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42][..], &ID].concat()
    }

    fn at(s: &str) -> SocketAddrV4 {
        s.parse().unwrap()
    }

    fn iface(name: &str, ip: &str, mask: &str) -> Iface {
        Iface {
            name: name.into(),
            ip: ip.parse().unwrap(),
            mask: mask.parse().unwrap(),
            internal: false,
            mac: None,
        }
    }

    /// Wi-Fi at home and a VPN that carries the default route.
    fn home() -> Vec<Iface> {
        vec![
            iface("Wi-Fi", "192.168.1.20", "255.255.255.0"),
            iface("vpn", "10.8.0.2", "255.255.255.255"),
        ]
    }

    fn with_tailscale() -> Vec<Iface> {
        let mut v = home();
        v.push(iface("Tailscale", "100.101.102.103", "255.255.255.255"));
        v
    }

    #[test]
    fn turned_off_it_forgets_the_addresses_the_limits_counted() {
        let here = Here::of(&home());
        let mut m = Meet::new(true);
        let src = at("192.168.1.30:50000");
        for _ in 0..EACH {
            assert!(m.answer(0, &request(), src, &here).is_some());
        }
        assert!(m.answer(0, &request(), src, &here).is_none());
        m.set_on(false);
        assert!(m.answer(0, &request(), src, &here).is_none());
        m.set_on(true);
        assert!(m.answer(0, &request(), src, &here).is_some());
    }

    #[test]
    fn only_a_bare_binding_request_is_a_question() {
        let q = request();
        assert_eq!(stun_request_ok(&q), Some(ID));
        let with = |i: usize, v: u8| {
            let mut b = q.clone();
            b[i] = v;
            b
        };
        let mut long = q.clone();
        long.push(0);
        // a whole attribute (FINGERPRINT), its length said right: still not answered
        let mut fingerprint = with(3, 8);
        fingerprint.extend([0x80, 0x28, 0, 4, 1, 2, 3, 4]);
        for (bad, why) in [
            (q[..19].to_vec(), "19 bytes"),
            (long, "21 bytes"),
            (vec![], "nothing"),
            (with(3, 8), "a length with nothing behind it"),
            (with(2, 1), "a length with nothing behind it"),
            (fingerprint, "an attribute"),
            (with(0, 1), "a success answer"),
            (with(1, 0x11), "an indication"),
            (with(1, 3), "a TURN allocation"),
            (with(4, 0x20), "another cookie"),
            (with(7, 0x43), "another cookie"),
            (vec![0; 20], "zeroes"),
            (crate::nearby::query("0011223344556677"), "a search"),
        ] {
            assert_eq!(stun_request_ok(&bad), None, "{why}");
        }
    }

    #[test]
    fn the_answer_is_32_bytes_and_says_only_the_senders_address() {
        // RFC 5769, 2.2: 192.0.2.1:32853 under the magic cookie is a147 e112a643
        let a = stun_answer(&ID, at("192.0.2.1:32853"));
        let want: Vec<u8> = [
            &[0x01, 0x01, 0x00, 0x0c, 0x21, 0x12, 0xa4, 0x42][..],
            &ID,
            &[0x00, 0x20, 0x00, 0x08, 0x00, 0x01, 0xa1, 0x47],
            &[0xe1, 0x12, 0xa6, 0x43],
        ]
        .concat();
        assert_eq!(a.to_vec(), want);
        assert_eq!(a.len(), 32);
        // sent back here it is no question: two bridges cannot be made to answer each other
        assert_eq!(stun_request_ok(&a), None);
        assert_eq!(stun_request_ok(&a[..20]), None);
        assert_eq!(crate::nearby::parse_query(&a), None);
    }

    #[test]
    fn who_is_answered() {
        let (home, ts) = (Here::of(&home()), Here::of(&with_tailscale()));
        for (src, want) in [
            ("127.0.0.1:50000", Some(Sender::Own)),
            ("192.168.1.20:50000", Some(Sender::Own)),
            ("10.8.0.2:50000", Some(Sender::Own)), // the VPN's own address: this machine
            ("192.168.1.33:50000", Some(Sender::Other)),
            ("192.168.1.33:1024", Some(Sender::Other)),
            ("192.168.1.33:1023", None),
            ("192.168.1.33:53", None),
            ("127.0.0.1:0", None),
            ("192.168.1.255:50000", None), // the network's broadcast
            ("192.168.1.0:50000", None),
            ("192.168.2.33:50000", None), // another network
            ("10.8.0.3:50000", None),     // somebody else on the VPN
            ("172.16.0.9:50000", None),
            ("203.0.113.7:50000", None),
            ("169.254.1.2:50000", None),
            ("224.0.0.1:50000", None),
            ("255.255.255.255:50000", None),
            ("0.0.0.0:50000", None),
        ] {
            assert_eq!(sender_of(at(src), &home), want, "{src}");
            assert_eq!(sender_of(at(src), &ts), want, "{src}, with Tailscale");
        }
        // Tailscale's block only while this machine is on a tailnet
        let phone = at("100.110.1.2:50000");
        assert_eq!(sender_of(phone, &ts), Some(Sender::Other));
        assert_eq!(sender_of(phone, &home), None);
        let own = at("100.101.102.103:50000");
        assert_eq!(sender_of(own, &ts), Some(Sender::Own));
        for out in ["100.63.255.255:50000", "100.128.0.1:50000"] {
            assert_eq!(sender_of(at(out), &ts), None, "{out}");
        }
        // a carrier's network that uses the same block is not Tailscale
        let carrier = Here::of(&[iface("rmnet_data0", "100.70.0.9", "255.255.255.255")]);
        assert_eq!(sender_of(phone, &carrier), None);
        // a public address of this machine's own is public all the same
        let public = Here::of(&[iface("eth0", "203.0.113.7", "255.255.255.0")]);
        assert_eq!(sender_of(at("203.0.113.7:50000"), &public), None);
        assert_eq!(sender_of(at("203.0.113.8:50000"), &public), None);
        // no list of interfaces: this machine only
        let none = Here::default();
        assert_eq!(sender_of(at("127.0.0.1:50000"), &none), Some(Sender::Own));
        assert_eq!(sender_of(at("192.168.1.33:50000"), &none), None);
        assert_eq!(sender_of(phone, &none), None);
    }

    /// The interfaces are listed again while it runs (`api::answer_to`): an address that came or
    /// changed after the start counts, the old one no longer.
    #[test]
    fn a_network_that_came_later_counts_and_one_that_went_does_not() {
        let vpn = iface("vpn", "10.8.0.2", "255.255.255.255");
        let before = Here::of(std::slice::from_ref(&vpn));
        assert!(!before.reachable(), "a VPN's own address reaches nobody");
        assert!(Here::of(&home()).reachable());
        let wifi = |ip| Here::of(&[vpn.clone(), iface("Wi-Fi", ip, "255.255.255.0")]);
        let phone = at("192.168.1.33:50000");
        assert_eq!(sender_of(phone, &before), None);
        assert_eq!(sender_of(phone, &wifi("192.168.1.20")), Some(Sender::Other));
        assert_eq!(sender_of(phone, &wifi("192.168.7.20")), None);
        let ts = iface("Tailscale", "100.101.102.103", "255.255.255.255");
        assert!(Here::of(&[ts]).reachable());
        assert!(!Here::default().reachable());
    }

    #[test]
    fn it_answers_only_while_the_setting_is_on() {
        let (q, here) = (request(), Here::of(&home()));
        let phone = at("192.168.1.33:50000");
        let mut m = Meet::default();
        assert!(!m.on(), "off by default");
        assert_eq!(m.answer(0, &q, phone, &here), None);
        m.set_on(true);
        assert_eq!(m.answer(0, &q, phone, &here), Some(stun_answer(&ID, phone)));
        assert_eq!(m.answer(0, &q[..19], phone, &here), None);
        assert_eq!(m.answer(0, &q, at("203.0.113.7:50000"), &here), None);
        m.set_on(false);
        assert_eq!(m.answer(5000, &q, phone, &here), None);
    }

    #[test]
    fn answers_are_held_to_4_a_second_each_and_40_in_all() {
        let (q, here) = (request(), Here::of(&home()));
        let mut m = Meet::new(true);
        let mut ask = |now: u64, n: u8, port: u16| {
            let src = SocketAddrV4::new(Ipv4Addr::new(192, 168, 1, n), port);
            m.answer(now, &q, src, &here).is_some()
        };
        // the limit is an address's, whichever port it names
        let got = (0..10).filter(|i| ask(0, 33, 50000 + i)).count();
        assert_eq!(got, 4);
        assert!(!ask(999, 33, 50000));
        assert!(ask(1000, 33, 50000));
        let got = (0..60).filter(|i| ask(5000, 100 + i, 50000)).count();
        assert_eq!(got, 40);
        assert!(!ask(5999, 33, 50000));
        assert!(ask(6000, 33, 50000));
    }

    #[test]
    fn heard_counts_answers_to_other_devices_only() {
        let (q, here) = (request(), Here::of(&with_tailscale()));
        let mut m = Meet::new(true);
        let heard = |m: &Meet, now: u64| m.json(now, true, None)["heard"].clone();
        for own in [
            "127.0.0.1:50000",
            "192.168.1.20:50000",
            "100.101.102.103:50000",
        ] {
            assert!(m.answer(1000, &q, at(own), &here).is_some());
        }
        m.answer(1000, &q, at("203.0.113.7:50000"), &here);
        assert_eq!(heard(&m, 1000), Value::Null);
        assert!(m.answer(2000, &q, at("100.110.1.2:50000"), &here).is_some());
        assert_eq!(heard(&m, 2500), 0);
        assert_eq!(heard(&m, 44_999), 42);
        m.set_on(true);
        assert_eq!(heard(&m, 44_999), 42, "another setting saved");
        m.set_on(false);
        assert_eq!(heard(&m, 45_000), Value::Null);
    }

    #[test]
    fn what_the_page_is_told() {
        let (on, off) = (Meet::new(true), Meet::new(false));
        let want = |on: bool, port: Value, waiting: Value| json!({ "on": on, "port": port, "waiting": waiting, "heard": null });
        let none = || Value::Null;
        assert_eq!(on.json(0, true, None), want(true, json!(6683), none()));
        assert_eq!(
            on.json(0, true, Some("network")),
            want(true, json!(6683), json!("network"))
        );
        assert_eq!(
            on.json(0, false, Some("port")),
            want(true, none(), json!("port"))
        );
        assert_eq!(off.json(0, false, None), want(false, none(), none()));
        // the port is sharing's then, and so is what it waits for
        assert_eq!(
            off.json(0, true, Some("network")),
            want(false, none(), none())
        );
    }

    #[test]
    fn the_socket_is_open_for_sharing_or_for_meeting() {
        assert!(socket_wanted(true, false), "as before `meet`");
        assert!(socket_wanted(false, true));
        assert!(socket_wanted(true, true));
        assert!(!socket_wanted(false, false));
    }

    #[tokio::test]
    async fn a_socket_answers_with_the_port_it_was_asked_from() {
        // unicast on 127.0.0.1, through the same loop as `api::answer_udp`
        let sock = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
        let to = sock.local_addr().unwrap();
        let mut m = Meet::new(true);
        let task = tokio::spawn(crate::nearby::respond(sock, move |b, src| {
            m.answer(0, b, src, &Here::default()).map(Vec::from)
        }));
        let c = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
        // what is no question gets silence, and the next question its answer
        c.send_to(&[7; 20], to).await.unwrap();
        c.send_to(&request(), to).await.unwrap();
        let mut b = [0u8; 64];
        let wait = std::time::Duration::from_secs(5);
        let (n, from) = tokio::time::timeout(wait, c.recv_from(&mut b))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(from, to, "from the address and port that was asked");
        let me = at(&c.local_addr().unwrap().to_string());
        assert_eq!(b[..n], stun_answer(&ID, me));
        task.abort();
    }
}
