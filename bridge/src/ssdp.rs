//! `POST /lan/ssdp`: find DLNA/UPnP media renderers (and DIAL receivers) for a cast plugin.
//!
//! Only media search targets are allowed (never `ssdp:all`, `upnp:rootdevice` or anything a
//! gateway answers to), and a reply is accepted only when it points at the very device that
//! sent it, on a private IPv4 address. Each accepted `ip:port` is remembered for this run: that
//! set is all a `lan: true` fetch may reach. Parsing and the accept decision are pure; the
//! socket code at the bottom stays thin.

use crate::netguard::v4_private;
use reqwest::Url;
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    net::{IpAddr, Ipv4Addr, SocketAddrV4},
    time::Duration,
};

pub const TARGETS: [&str; 7] = [
    "urn:schemas-upnp-org:device:MediaRenderer:1",
    "urn:schemas-upnp-org:device:MediaRenderer:2",
    "urn:schemas-upnp-org:service:AVTransport:1",
    "urn:schemas-upnp-org:service:AVTransport:2",
    "urn:schemas-upnp-org:service:RenderingControl:1",
    "urn:schemas-upnp-org:service:RenderingControl:2",
    "urn:dial-multiscreen-org:service:dial:1",
];
pub const DEFAULT_WAIT_MS: u64 = 2000;
pub const MIN_WAIT_MS: u64 = 500;
pub const MAX_WAIT_MS: u64 = 4000;
pub const MAX_DATAGRAM: usize = 4096;
const MAX_FIELD: usize = 512;
const MAX_HEADERS: usize = 32;
pub const MAX_DEVICES: usize = 64;
pub const MAX_RENDERERS: usize = 64;
const GROUP: SocketAddrV4 = SocketAddrV4::new(Ipv4Addr::new(239, 255, 255, 250), 1900);

pub fn st_ok(st: &str) -> bool {
    TARGETS.contains(&st)
}

/// `{ "st", "waitMs"? }` -> (st, wait). The wait is clamped to 500..=4000 ms.
pub fn parse_request(body: &[u8]) -> Result<(String, u64), String> {
    let v: serde_json::Value =
        serde_json::from_slice(body).map_err(|_| "body must be JSON".to_string())?;
    let st = v
        .get("st")
        .and_then(|s| s.as_str())
        .ok_or("st must be a string")?;
    if !st_ok(st) {
        return Err(format!(
            "st must be one of the media search targets: {}",
            TARGETS.join(", ")
        ));
    }
    let wait = match v.get("waitMs") {
        None | Some(serde_json::Value::Null) => DEFAULT_WAIT_MS,
        Some(w) => w
            .as_u64()
            .ok_or("waitMs must be a non-negative integer")?
            .clamp(MIN_WAIT_MS, MAX_WAIT_MS),
    };
    Ok((st.to_string(), wait))
}

/// MX (seconds a device may wait before answering) leaves the last second for the answers to arrive.
pub fn mx_for(wait_ms: u64) -> u64 {
    (wait_ms / 1000).saturating_sub(1).clamp(1, 3)
}

pub fn msearch(st: &str, mx: u64) -> String {
    format!(
        "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: {mx}\r\nST: {st}\r\nUSER-AGENT: mote-bridge UPnP/1.1\r\n\r\n"
    )
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Device {
    pub location: String,
    pub st: String,
    pub usn: String,
    pub server: String,
    pub origin: String,
    #[serde(skip)]
    pub addr: SocketAddrV4,
}

/// Status line `HTTP/1.x 200 ...` and `Name: value` lines; names lowercased. Any malformed line,
/// a field that is too long or has control characters, or too many lines rejects the datagram.
pub fn parse_response(d: &[u8]) -> Result<HashMap<String, String>, &'static str> {
    if d.len() > MAX_DATAGRAM {
        return Err("oversize datagram");
    }
    let text = std::str::from_utf8(d).map_err(|_| "not UTF-8")?;
    let mut lines = text.split("\r\n");
    let status = lines.next().unwrap_or("");
    let mut sp = status.split(' ');
    if !matches!(sp.next(), Some("HTTP/1.1" | "HTTP/1.0")) || sp.next() != Some("200") {
        return Err("not an HTTP 200 response");
    }
    let mut h = HashMap::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        let (k, v) = line.split_once(':').ok_or("malformed header line")?;
        let (k, v) = (k.trim().to_ascii_lowercase(), v.trim());
        if k.is_empty() || v.len() > MAX_FIELD || v.chars().any(char::is_control) {
            return Err("malformed header line");
        }
        if h.len() >= MAX_HEADERS {
            return Err("too many header lines");
        }
        h.insert(k, v.to_string());
    }
    Ok(h)
}

/// Accept a reply to an M-SEARCH for `st` that arrived from `from`.
pub fn accept(d: &[u8], from: IpAddr, st: &str) -> Result<Device, &'static str> {
    let h = parse_response(d)?;
    if h.get("st").map(String::as_str) != Some(st) {
        return Err("ST does not match the search");
    }
    let usn = h.get("usn").filter(|u| !u.is_empty()).ok_or("no USN")?;
    let loc = h.get("location").ok_or("no LOCATION")?;
    let url = Url::parse(loc).map_err(|_| "LOCATION is not a URL")?;
    if url.scheme() != "http" {
        return Err("LOCATION is not http");
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("LOCATION has userinfo");
    }
    let Some(url::Host::Ipv4(ip)) = url.host() else {
        return Err("LOCATION host is not an IPv4 literal");
    };
    if !v4_private(ip) {
        return Err("LOCATION host is not a private address");
    }
    if IpAddr::V4(ip) != from {
        return Err("LOCATION host is not the sender");
    }
    let port = url.port_or_known_default().unwrap_or(80);
    let addr = SocketAddrV4::new(ip, port);
    Ok(Device {
        location: url.to_string(),
        st: st.to_string(),
        usn: usn.clone(),
        server: h.get("server").cloned().unwrap_or_default(),
        origin: addr.to_string(),
        addr,
    })
}

/// Renderer origins found by discoveries in this run, oldest dropped past `MAX_RENDERERS`.
#[derive(Default)]
pub struct Renderers {
    order: VecDeque<SocketAddrV4>,
}

impl Renderers {
    pub fn add(&mut self, a: SocketAddrV4) {
        self.order.retain(|x| *x != a);
        self.order.push_back(a);
        while self.order.len() > MAX_RENDERERS {
            self.order.pop_front();
        }
    }
    pub fn contains(&self, a: &SocketAddrV4) -> bool {
        self.order.contains(a)
    }
    pub fn set(&self) -> HashSet<SocketAddrV4> {
        self.order.iter().copied().collect()
    }
}

/// Accepted devices in arrival order, one per USN.
#[derive(Default)]
pub struct Collector {
    pub devices: Vec<Device>,
    seen: HashSet<String>,
}

impl Collector {
    pub fn offer(&mut self, d: &[u8], from: IpAddr, st: &str) -> bool {
        if self.devices.len() >= MAX_DEVICES {
            return false;
        }
        match accept(d, from, st) {
            Ok(dev) if self.seen.insert(dev.usn.clone()) => {
                self.devices.push(dev);
                true
            }
            _ => false,
        }
    }
}

/// Send the M-SEARCH on the default multicast interface and collect replies for `wait`.
/// Not unit tested (it sends multicast); everything it decides is in `Collector`.
pub async fn discover(st: &str, wait: Duration) -> std::io::Result<Vec<Device>> {
    let sock = tokio::net::UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).await?;
    sock.set_multicast_ttl_v4(2)?; // UPnP's default: stays on the local network
    let msg = msearch(st, mx_for(wait.as_millis() as u64));
    let deadline = tokio::time::Instant::now() + wait;
    sock.send_to(msg.as_bytes(), GROUP).await?;
    let mut c = Collector::default();
    let mut buf = vec![0u8; MAX_DATAGRAM + 1];
    let mut resent = false;
    loop {
        let left = deadline.saturating_duration_since(tokio::time::Instant::now());
        if left.is_zero() {
            break;
        }
        // UDP is lossy: one more M-SEARCH after 300 ms.
        let step = if resent {
            left
        } else {
            left.min(Duration::from_millis(300))
        };
        match tokio::time::timeout(step, sock.recv_from(&mut buf)).await {
            Ok(Ok((n, from))) => {
                c.offer(&buf[..n], from.ip(), st);
            }
            Ok(Err(_)) => {} // e.g. ICMP port unreachable surfaced on Windows: keep listening
            Err(_) if !resent => {
                resent = true;
                let _ = sock.send_to(msg.as_bytes(), GROUP).await;
            }
            Err(_) => {}
        }
    }
    Ok(c.devices)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ST: &str = "urn:schemas-upnp-org:device:MediaRenderer:1";

    fn reply(st: &str, loc: &str) -> Vec<u8> {
        format!(
            "HTTP/1.1 200 OK\r\nCACHE-CONTROL: max-age=1800\r\nEXT:\r\nLOCATION: {loc}\r\nSERVER: Linux/4 UPnP/1.0 TV/1\r\nST: {st}\r\nUSN: uuid:abc::{st}\r\n\r\n"
        )
        .into_bytes()
    }
    fn ip(s: &str) -> IpAddr {
        s.parse().unwrap()
    }

    #[test]
    fn search_targets_are_media_only() {
        for t in TARGETS {
            assert!(st_ok(t));
        }
        for t in [
            "ssdp:all",
            "upnp:rootdevice",
            "urn:schemas-upnp-org:device:InternetGatewayDevice:1",
            "urn:schemas-upnp-org:service:WANIPConnection:1",
            "urn:schemas-upnp-org:device:MediaServer:1",
            "",
            "urn:schemas-upnp-org:device:MediaRenderer:1\r\nST: ssdp:all",
        ] {
            assert!(!st_ok(t), "{t}");
        }
    }

    #[test]
    fn request_body() {
        assert_eq!(
            parse_request(format!(r#"{{"st":"{ST}"}}"#).as_bytes()),
            Ok((ST.to_string(), 2000))
        );
        assert_eq!(
            parse_request(format!(r#"{{"st":"{ST}","waitMs":99999}}"#).as_bytes())
                .unwrap()
                .1,
            4000
        );
        assert_eq!(
            parse_request(format!(r#"{{"st":"{ST}","waitMs":1}}"#).as_bytes())
                .unwrap()
                .1,
            500
        );
        assert!(parse_request(br#"{"st":"ssdp:all"}"#).is_err());
        assert!(parse_request(br#"{"st":1}"#).is_err());
        assert!(parse_request(b"x").is_err());
        assert!(parse_request(format!(r#"{{"st":"{ST}","waitMs":-5}}"#).as_bytes()).is_err());
    }

    #[test]
    fn msearch_shape() {
        let m = msearch(ST, mx_for(2000));
        assert!(m.starts_with("M-SEARCH * HTTP/1.1\r\n"));
        assert!(m.contains("MAN: \"ssdp:discover\"\r\n"));
        assert!(m.contains("MX: 1\r\n"));
        assert!(m.contains(&format!("ST: {ST}\r\n")));
        assert!(m.ends_with("\r\n\r\n"));
        assert_eq!(mx_for(500), 1);
        assert_eq!(mx_for(4000), 3);
    }

    #[test]
    fn well_formed_reply_is_accepted() {
        let d = accept(
            &reply(ST, "http://192.168.1.40:49152/description.xml"),
            ip("192.168.1.40"),
            ST,
        )
        .unwrap();
        assert_eq!(d.origin, "192.168.1.40:49152");
        assert_eq!(d.location, "http://192.168.1.40:49152/description.xml");
        assert_eq!(d.usn, format!("uuid:abc::{ST}"));
        assert_eq!(d.server, "Linux/4 UPnP/1.0 TV/1");
        let d = accept(&reply(ST, "http://10.0.0.7/d.xml"), ip("10.0.0.7"), ST).unwrap();
        assert_eq!(d.origin, "10.0.0.7:80", "default port");
    }

    #[test]
    fn replies_that_must_be_refused() {
        let from = ip("192.168.1.40");
        let r = |st: &str, loc: &str| accept(&reply(st, loc), from, ST);
        assert_eq!(
            r("upnp:rootdevice", "http://192.168.1.40:1/"),
            Err("ST does not match the search")
        );
        assert_eq!(
            r(ST, "http://192.168.1.41:49152/"),
            Err("LOCATION host is not the sender")
        );
        assert_eq!(
            accept(&reply(ST, "http://8.8.8.8/"), ip("8.8.8.8"), ST),
            Err("LOCATION host is not a private address")
        );
        assert_eq!(
            accept(&reply(ST, "http://127.0.0.1:8080/"), ip("127.0.0.1"), ST),
            Err("LOCATION host is not a private address")
        );
        assert_eq!(
            r(ST, "https://192.168.1.40:49152/"),
            Err("LOCATION is not http")
        );
        assert_eq!(
            r(ST, "http://router.local:49152/"),
            Err("LOCATION host is not an IPv4 literal")
        );
        assert_eq!(
            r(ST, "http://u:p@192.168.1.40/"),
            Err("LOCATION has userinfo")
        );
        assert_eq!(r(ST, "not a url"), Err("LOCATION is not a URL"));
        // The sender's address decides, not what the reply claims.
        assert!(accept(
            &reply(ST, "http://192.168.1.40:49152/"),
            ip("192.168.1.99"),
            ST
        )
        .is_err());
    }

    #[test]
    fn malformed_datagrams() {
        let from = ip("192.168.1.40");
        assert_eq!(
            accept(b"NOTIFY * HTTP/1.1\r\n\r\n", from, ST),
            Err("not an HTTP 200 response")
        );
        assert_eq!(
            accept(b"HTTP/1.1 404 Not Found\r\n\r\n", from, ST),
            Err("not an HTTP 200 response")
        );
        let mut bad = reply(ST, "http://192.168.1.40:1/");
        bad.splice(17..17, b"garbage line without colon\r\n".iter().copied());
        assert_eq!(accept(&bad, from, ST), Err("malformed header line"));
        let ctl = format!(
            "HTTP/1.1 200 OK\r\nST: {ST}\r\nUSN: a\x07b\r\nLOCATION: http://192.168.1.40/\r\n\r\n"
        );
        assert_eq!(
            accept(ctl.as_bytes(), from, ST),
            Err("malformed header line")
        );
        let mut big = reply(ST, "http://192.168.1.40:1/");
        big.resize(MAX_DATAGRAM + 1, b' ');
        assert_eq!(accept(&big, from, ST), Err("oversize datagram"));
        assert_eq!(accept(&[0xff, 0xfe], from, ST), Err("not UTF-8"));
        let no_usn =
            format!("HTTP/1.1 200 OK\r\nST: {ST}\r\nLOCATION: http://192.168.1.40/\r\n\r\n");
        assert_eq!(accept(no_usn.as_bytes(), from, ST), Err("no USN"));
        let no_loc = format!("HTTP/1.1 200 OK\r\nST: {ST}\r\nUSN: x\r\n\r\n");
        assert_eq!(accept(no_loc.as_bytes(), from, ST), Err("no LOCATION"));
        let long = format!(
            "HTTP/1.1 200 OK\r\nST: {ST}\r\nUSN: {}\r\nLOCATION: http://192.168.1.40/\r\n\r\n",
            "u".repeat(600)
        );
        assert_eq!(
            accept(long.as_bytes(), from, ST),
            Err("malformed header line")
        );
    }

    #[test]
    fn collector_dedupes_by_usn() {
        let mut c = Collector::default();
        let a = reply(ST, "http://192.168.1.40:49152/d.xml");
        assert!(c.offer(&a, ip("192.168.1.40"), ST));
        assert!(!c.offer(&a, ip("192.168.1.40"), ST), "same USN again");
        assert!(!c.offer(&a, ip("192.168.1.41"), ST), "refused reply");
        let b = String::from_utf8(reply(ST, "http://192.168.1.50:8080/d.xml"))
            .unwrap()
            .replace("uuid:abc", "uuid:def");
        assert!(c.offer(b.as_bytes(), ip("192.168.1.50"), ST));
        assert_eq!(c.devices.len(), 2);
    }

    #[test]
    fn renderer_set_is_bounded_oldest_dropped() {
        let mut r = Renderers::default();
        let a = |i: u16| SocketAddrV4::new(Ipv4Addr::new(192, 168, 1, 2), 1000 + i);
        for i in 0..(MAX_RENDERERS as u16 + 3) {
            r.add(a(i));
        }
        assert!(!r.contains(&a(0)));
        assert!(!r.contains(&a(2)));
        assert!(r.contains(&a(3)));
        assert_eq!(r.set().len(), MAX_RENDERERS);
        r.add(a(3)); // seen again: becomes newest
        r.add(a(500));
        assert!(r.contains(&a(3)));
        assert!(!r.contains(&a(4)));
    }
}
