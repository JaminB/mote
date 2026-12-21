//! Other bridges (the guest side): up to 8 stored in `<data>/remotes.json`, and asking them for
//! their lists.
//!
//! The page talks only to this bridge on loopback; this bridge asks another bridge's share listener
//! for one thing over plain HTTP: its list (metadata only). Torrent data never comes from another
//! bridge: an item opened from the list is fetched from the swarm like any other. It calls another
//! bridge only under `remote_dest_ok` (a stored private or CGNAT IPv4 `ip:port`, not this machine),
//! only on the list path, without redirects, proxy, cookies or `Origin`, and passes on only a JSON
//! object of at most 16 MiB. Loopback is reachable only through `Scope::TestLoopback`, which exists
//! under `cfg(test)`.

use crate::netguard::{port_ok, v4_private};
use axum::http::StatusCode;
use serde_json::{json, Value};
use std::{
    net::{IpAddr, Ipv4Addr},
    time::Duration,
};

pub const MAX_REMOTES: usize = 8;
pub const FILE: &str = "remotes.json";
const VERSION: u64 = 1;
pub const MAX_NAME: usize = 32;
pub const LIST_MAX_BYTES: usize = 16 * 1024 * 1024;
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
pub const LIST_TIMEOUT: Duration = Duration::from_secs(15);
pub const ADD_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Remote {
    pub id: String,
    pub ip: Ipv4Addr,
    pub port: u16,
    pub key: String,
    pub name: String,
    pub added: u64,
}

impl Remote {
    pub fn addr(&self) -> String {
        format!("{}:{}", self.ip, self.port)
    }
    /// What the page sees: never the key.
    pub fn to_json(&self) -> Value {
        json!({ "id": self.id, "name": self.name, "addr": self.addr(), "added": self.added })
    }
}

/// A `POST /remotes` body, checked.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NewRemote {
    pub ip: Ipv4Addr,
    pub port: u16,
    pub key: String,
    pub name: String,
}

/// Four decimal octets 0-255 without leading zeros (`010` would be octal to some parsers).
pub fn ipv4_strict(s: &str) -> Option<Ipv4Addr> {
    let parts: Vec<&str> = s.split('.').collect();
    if parts.len() != 4 {
        return None;
    }
    let mut o = [0u8; 4];
    for (i, p) in parts.iter().enumerate() {
        if p.is_empty()
            || p.len() > 3
            || !p.bytes().all(|b| b.is_ascii_digit())
            || (p.len() > 1 && p.starts_with('0'))
        {
            return None;
        }
        o[i] = p.parse().ok()?;
    }
    Some(Ipv4Addr::from(o))
}

/// 0-32 characters, no control characters.
pub fn name_ok(s: &str) -> bool {
    s.chars().count() <= MAX_NAME && !s.chars().any(char::is_control)
}

fn port_in_range(p: u64) -> Option<u16> {
    (1024..=65535)
        .contains(&p)
        .then_some(p as u16)
        .filter(|p| port_ok(*p))
}

/// `{ "ip", "port", "key", "name" }`: each field parsed, nothing else accepted.
pub fn parse_remote(body: &[u8]) -> Result<NewRemote, String> {
    let v: Value = serde_json::from_slice(body).map_err(|_| "body must be JSON")?;
    let Value::Object(m) = v else {
        return Err("body must be a JSON object".into());
    };
    for k in m.keys() {
        if !["ip", "port", "key", "name"].contains(&k.as_str()) {
            return Err(format!("unknown field {k:?}"));
        }
    }
    let ip = m
        .get("ip")
        .and_then(Value::as_str)
        .and_then(ipv4_strict)
        .ok_or("ip must be a dotted IPv4 address")?;
    let port = m
        .get("port")
        .and_then(Value::as_u64)
        .and_then(port_in_range)
        .ok_or("port must be 1024-65535 and not a refused port")?;
    let key = m
        .get("key")
        .and_then(Value::as_str)
        .filter(|k| crate::share::key_ok(k))
        .ok_or("key must be 32 lowercase hex characters")?;
    let name = match m.get("name") {
        None | Some(Value::Null) => "",
        Some(Value::String(s)) if name_ok(s) => s.as_str(),
        _ => return Err("name must be at most 32 characters, without control characters".into()),
    };
    Ok(NewRemote {
        ip,
        port,
        key: key.to_string(),
        name: name.trim().to_string(),
    })
}

/// `{ "name" }` for a rename.
pub fn parse_rename(body: &[u8]) -> Result<String, String> {
    let v: Value = serde_json::from_slice(body).map_err(|_| "body must be JSON")?;
    match v.get("name") {
        Some(Value::String(s))
            if name_ok(s)
                && !s.trim().is_empty()
                && v.as_object().is_some_and(|m| m.len() == 1) =>
        {
            Ok(s.trim().to_string())
        }
        _ => Err(
            "body must be {\"name\": \"...\"} with 1-32 characters, without control characters"
                .into(),
        ),
    }
}

/// May this bridge open a connection to `ip:port`? A private (RFC 1918) or CGNAT/Tailscale
/// (`100.64.0.0/10`) IPv4 address, port
/// 1024-65535 and not a refused port, and not this machine (`local`: the address the OS would
/// use to reach it, which is the address itself when it is one of ours).
pub fn remote_dest_ok(ip: Ipv4Addr, port: u16, local: Option<IpAddr>) -> bool {
    (v4_private(ip) || crate::share::v4_cgnat(ip))
        && port_in_range(port as u64).is_some()
        && local != Some(IpAddr::V4(ip))
}

/// Who may be called: other bridges on the home network, or (tests only) loopback.
#[derive(Clone, Copy, Debug)]
pub enum Scope {
    Lan,
    #[cfg(test)]
    TestLoopback,
}

pub fn dest_allowed(scope: Scope, ip: Ipv4Addr, port: u16) -> bool {
    match scope {
        Scope::Lan => remote_dest_ok(
            ip,
            port,
            crate::tickets::local_ip_toward(std::net::SocketAddr::from((ip, port))),
        ),
        #[cfg(test)]
        Scope::TestLoopback => ip.is_loopback(),
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Remotes {
    pub list: Vec<Remote>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Full;

impl Remotes {
    pub fn get(&self, id: &str) -> Option<Remote> {
        self.list.iter().find(|r| r.id == id).cloned()
    }

    /// Room for this key: it is stored already (an update) or there are fewer than 8.
    pub fn room_for(&self, key: &str) -> bool {
        self.list.iter().any(|r| r.key == key) || self.list.len() < MAX_REMOTES
    }

    /// Store `n` under `name`. The same key again updates that entry's address and name.
    /// -> (the entry, updated)
    pub fn put(
        &mut self,
        n: &NewRemote,
        name: &str,
        id: String,
        now: u64,
    ) -> Result<(Remote, bool), Full> {
        if let Some(r) = self.list.iter_mut().find(|r| r.key == n.key) {
            r.ip = n.ip;
            r.port = n.port;
            r.name = name.to_string();
            return Ok((r.clone(), true));
        }
        if self.list.len() >= MAX_REMOTES {
            return Err(Full);
        }
        let r = Remote {
            id,
            ip: n.ip,
            port: n.port,
            key: n.key.clone(),
            name: name.to_string(),
            added: now,
        };
        self.list.push(r.clone());
        Ok((r, false))
    }

    pub fn rename(&mut self, id: &str, name: &str) -> bool {
        match self.list.iter_mut().find(|r| r.id == id) {
            Some(r) => {
                r.name = name.to_string();
                true
            }
            None => false,
        }
    }

    pub fn remove(&mut self, id: &str) {
        self.list.retain(|r| r.id != id);
    }

    pub fn to_json(&self) -> Value {
        json!({ "remotes": self.list.iter().map(Remote::to_json).collect::<Vec<_>>() })
    }

    pub fn file_bytes(&self) -> Vec<u8> {
        let list: Vec<Value> = self
            .list
            .iter()
            .map(|r| {
                json!({ "id": r.id, "ip": r.ip.to_string(), "port": r.port, "key": r.key,
                             "name": r.name, "added": r.added })
            })
            .collect();
        serde_json::to_vec_pretty(&json!({ "v": VERSION, "remotes": list })).unwrap_or_default()
    }

    /// Read back a file this module wrote; every entry is checked again as if the page sent it.
    pub fn parse_file(bytes: &[u8]) -> Result<Remotes, String> {
        let v: Value = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
        if v.get("v") != Some(&Value::from(VERSION)) {
            return Err("written by another version".into());
        }
        let mut out = Remotes::default();
        for e in v
            .get("remotes")
            .and_then(Value::as_array)
            .ok_or("remotes must be a list")?
        {
            let id = e.get("id").and_then(Value::as_str).unwrap_or("");
            let added = e.get("added").and_then(Value::as_u64).ok_or("bad entry")?;
            let body = json!({ "ip": e.get("ip"), "port": e.get("port"), "key": e.get("key"),
                               "name": e.get("name") });
            let n = parse_remote(body.to_string().as_bytes())?;
            if !id_ok(id) || out.list.iter().any(|r| r.id == id || r.key == n.key) {
                return Err("bad entry".into());
            }
            let name = n.name.clone();
            out.put(&n, &name, id.into(), added)
                .map_err(|_| "too many entries")?;
        }
        Ok(out)
    }
}

/// 8 lowercase hex.
pub fn id_ok(s: &str) -> bool {
    s.len() == 8 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn new_id() -> Result<String, String> {
    crate::tickets::new_id().map(|s| s[..8].to_string())
}

/// The name stored: the one given, else the one the other bridge reports, else its address.
pub fn final_name(given: &str, reported: Option<&str>, addr: &str) -> String {
    if !given.is_empty() {
        return given.to_string();
    }
    let r = crate::share::clean_name(reported.unwrap_or(""));
    if r.is_empty() {
        addr.to_string()
    } else {
        r
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum RelayErr {
    /// 403 `refused`: the other bridge does not accept the key (it answered 404).
    Refused,
    /// 502 `unreachable`: no connection, or no complete answer in time.
    Unreachable,
    /// 502 `bad answer`: a redirect, an unexpected status, an oversize or malformed list.
    BadAnswer,
    /// 403: the address is not one this bridge may call.
    Blocked,
}

impl RelayErr {
    pub fn status(&self) -> StatusCode {
        match self {
            RelayErr::Refused | RelayErr::Blocked => StatusCode::FORBIDDEN,
            RelayErr::Unreachable | RelayErr::BadAnswer => StatusCode::BAD_GATEWAY,
        }
    }
    pub fn message(&self) -> &'static str {
        match self {
            RelayErr::Refused => "refused",
            RelayErr::Unreachable => "unreachable",
            RelayErr::BadAnswer => "bad answer",
            RelayErr::Blocked => {
                "blocked (address): other bridges are reached on a private network or Tailscale only"
            }
        }
    }
}

/// A list answer, checked only as far as the bridge needs: at most 16 MiB and a JSON object
/// (the page treats the rest as hostile).
pub fn check_list(status: u16, body: &[u8], truncated: bool) -> Result<(), RelayErr> {
    match status {
        200 => {}
        404 => return Err(RelayErr::Refused),
        _ => return Err(RelayErr::BadAnswer),
    }
    if truncated {
        return Err(RelayErr::BadAnswer);
    }
    match serde_json::from_slice::<Value>(body) {
        Ok(Value::Object(_)) => Ok(()),
        _ => Err(RelayErr::BadAnswer),
    }
}

/// A full list from a bridge: a JSON object with `"v": 1` and a `torrents` array (the page checks
/// each torrent). Needed before a bridge is stored; any other object is not a bridge's answer.
pub fn list_envelope_ok(body: &[u8]) -> bool {
    match serde_json::from_slice::<Value>(body) {
        Ok(Value::Object(o)) => {
            o.get("v") == Some(&json!(1)) && o.get("torrents").is_some_and(Value::is_array)
        }
        _ => false,
    }
}

/// 16 lowercase hex, else no etag is passed on.
pub fn etag_ok(s: &str) -> bool {
    s.len() == 16 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// One HTTP client for other bridges: plain HTTP, no proxy, no redirects, no cookies, no
/// `Origin` or `Referer`, no compression, never a name lookup.
fn client() -> Result<reqwest::Client, RelayErr> {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .referer(false)
        .http1_only()
        .no_gzip()
        .no_deflate()
        .pool_max_idle_per_host(0)
        .connect_timeout(CONNECT_TIMEOUT)
        .user_agent(concat!("mote-bridge/", env!("CARGO_PKG_VERSION")))
        .tls_backend_preconfigured(crate::fetch::tls())
        .dns_resolver(crate::fetch::NoDns)
        .build()
        .map_err(|_| RelayErr::Unreachable)
}

fn base(r: &Remote) -> String {
    format!("http://{}:{}/guest/{}", r.ip, r.port, r.key)
}

fn transport(e: &reqwest::Error) -> RelayErr {
    if e.is_redirect() {
        RelayErr::BadAnswer
    } else {
        RelayErr::Unreachable
    }
}

/// The other bridge's list (bytes of a JSON object), or why not.
pub async fn fetch_list(
    scope: Scope,
    r: &Remote,
    etag: Option<&str>,
    within: Duration,
) -> Result<Vec<u8>, RelayErr> {
    if !dest_allowed(scope, r.ip, r.port) {
        return Err(RelayErr::Blocked);
    }
    let mut url = base(r) + "/list";
    if let Some(e) = etag.filter(|e| etag_ok(e)) {
        url = format!("{url}?etag={e}");
    }
    let go = async {
        let mut res = client()?.get(url).send().await.map_err(|e| transport(&e))?;
        let status = res.status().as_u16();
        let mut out = Vec::new();
        let mut truncated = false;
        if status == 200 {
            while let Some(c) = res.chunk().await.map_err(|e| transport(&e))? {
                if out.len() + c.len() > LIST_MAX_BYTES {
                    truncated = true;
                    break;
                }
                out.extend_from_slice(&c);
            }
        }
        check_list(status, &out, truncated)?;
        Ok(out)
    };
    tokio::time::timeout(within, go)
        .await
        .unwrap_or(Err(RelayErr::Unreachable))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fetch::testserver::{resp, server};

    const KEY: &str = "3f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40";
    const MOVED: &str = "77777777777777777777777777777777";

    #[test]
    fn remote_destinations_are_private_or_cgnat_ipv4_never_this_machine() {
        let ip = |s: &str| s.parse::<Ipv4Addr>().unwrap();
        let other = Some(IpAddr::V4(ip("192.168.1.33")));
        assert!(remote_dest_ok(ip("192.168.1.20"), 6683, other));
        assert!(remote_dest_ok(ip("10.1.2.3"), 40000, other));
        assert!(remote_dest_ok(ip("172.20.0.5"), 6683, other));
        // CGNAT / Tailscale (100.64.0.0/10), both ends of the block
        assert!(remote_dest_ok(ip("100.64.0.1"), 6683, other));
        assert!(remote_dest_ok(ip("100.101.102.103"), 6683, other));
        assert!(remote_dest_ok(ip("100.127.255.254"), 6683, other));
        for bad in [
            "127.0.0.1",
            "203.0.113.7",
            "169.254.1.1",
            "0.0.0.0",
            "224.0.0.1",
            "255.255.255.255",
        ] {
            assert!(!remote_dest_ok(ip(bad), 6683, other), "{bad}");
        }
        let (below, above) = crate::share::tests::cgnat_neighbours();
        assert!(
            !remote_dest_ok(below, 6683, other),
            "just below 100.64.0.0/10"
        );
        assert!(
            !remote_dest_ok(above, 6683, other),
            "just above 100.64.0.0/10"
        );
        assert!(!remote_dest_ok(ip("192.168.1.20"), 80, other), "port 80");
        assert!(!remote_dest_ok(ip("192.168.1.20"), 1023, other));
        assert!(
            !remote_dest_ok(ip("192.168.1.20"), 6667, other),
            "refused port"
        );
        assert!(
            !remote_dest_ok(
                ip("192.168.1.20"),
                6683,
                Some(IpAddr::V4(ip("192.168.1.20")))
            ),
            "the machine's own address"
        );
        assert!(
            !dest_allowed(Scope::Lan, ip("127.0.0.1"), 6683),
            "loopback only in tests"
        );
    }

    #[test]
    fn add_bodies_are_parsed_strictly() {
        let ok = format!(r#"{{"ip":"192.168.1.20","port":6683,"key":"{KEY}","name":"desk-pc"}}"#);
        assert_eq!(
            parse_remote(ok.as_bytes()).unwrap(),
            NewRemote {
                ip: "192.168.1.20".parse().unwrap(),
                port: 6683,
                key: KEY.into(),
                name: "desk-pc".into()
            }
        );
        let empty = format!(r#"{{"ip":"10.0.0.2","port":6683,"key":"{KEY}","name":""}}"#);
        assert_eq!(parse_remote(empty.as_bytes()).unwrap().name, "");
        let no_name = format!(r#"{{"ip":"10.0.0.2","port":6683,"key":"{KEY}"}}"#);
        assert!(parse_remote(no_name.as_bytes()).is_ok());
        let bad = |ip: &str, port: &str, key: &str, name: &str| {
            format!(r#"{{"ip":{ip},"port":{port},"key":{key},"name":{name}}}"#)
        };
        let k = format!("\"{KEY}\"");
        for b in [
            bad("\"desk-pc\"", "6683", &k, "\"\""),
            bad("\"::1\"", "6683", &k, "\"\""),
            bad("\"192.168.1.20:6683\"", "6683", &k, "\"\""),
            bad("\"192.168.1.256\"", "6683", &k, "\"\""),
            bad("\"192.168.01.20\"", "6683", &k, "\"\""),
            bad("\"192.168.1\"", "6683", &k, "\"\""),
            bad("\"192.168.1.20\"", "80", &k, "\"\""),
            bad("\"192.168.1.20\"", "6667", &k, "\"\""),
            bad("\"192.168.1.20\"", "70000", &k, "\"\""),
            bad("\"192.168.1.20\"", "\"6683\"", &k, "\"\""),
            bad(
                "\"192.168.1.20\"",
                "6683",
                &format!("\"{}\"", &KEY[1..]),
                "\"\"",
            ),
            bad(
                "\"192.168.1.20\"",
                "6683",
                &format!("\"{}\"", KEY.to_uppercase()),
                "\"\"",
            ),
            bad(
                "\"192.168.1.20\"",
                "6683",
                &k,
                &format!("\"{}\"", "x".repeat(33)),
            ),
            bad("\"192.168.1.20\"", "6683", &k, "\"a\\nb\""),
            bad("\"192.168.1.20\"", "6683", &k, "7"),
            "[]".into(),
            "\"x\"".into(),
            "nope".into(),
            format!(r#"{{"ip":"10.0.0.2","port":6683,"key":"{KEY}","path":"C:/"}}"#),
        ] {
            assert!(parse_remote(b.as_bytes()).is_err(), "accepted {b}");
        }
    }

    #[test]
    fn renames_take_a_name_only() {
        assert_eq!(parse_rename(br#"{"name":" attic "}"#), Ok("attic".into()));
        for b in [
            &br#"{"name":""}"#[..],
            br#"{"name":"a\u0007"}"#,
            br#"{"name":"attic","ip":"10.0.0.1"}"#,
            br#"[]"#,
            b"x",
        ] {
            assert!(parse_rename(b).is_err());
        }
    }

    fn n(ip: &str, key: &str) -> NewRemote {
        NewRemote {
            ip: ip.parse().unwrap(),
            port: 6683,
            key: key.into(),
            name: String::new(),
        }
    }

    #[test]
    fn at_most_eight_and_the_same_key_updates() {
        let mut r = Remotes::default();
        for i in 0..7u8 {
            r.put(
                &n("10.0.0.1", &format!("{i:032x}")),
                "x",
                format!("{i:08x}"),
                1,
            )
            .unwrap();
        }
        let (e, updated) = r
            .put(
                &n("10.0.0.8", &format!("{:032x}", 7)),
                "eighth",
                "00000007".into(),
                1,
            )
            .unwrap();
        assert!(!updated && e.name == "eighth", "the 8th");
        assert!(!r.room_for(&format!("{:032x}", 8)));
        assert_eq!(
            r.put(
                &n("10.0.0.9", &format!("{:032x}", 8)),
                "x",
                "00000008".into(),
                1
            ),
            Err(Full),
            "the 9th"
        );
        assert!(r.room_for(&format!("{:032x}", 0)));
        let (e, updated) = r
            .put(
                &n("10.0.0.99", &format!("{:032x}", 0)),
                "moved",
                "ffffffff".into(),
                5,
            )
            .unwrap();
        assert!(updated);
        assert_eq!(
            (e.id.as_str(), e.addr().as_str(), e.name.as_str(), e.added),
            ("00000000", "10.0.0.99:6683", "moved", 1)
        );
        assert_eq!(r.list.len(), 8);
        assert!(r.rename("00000000", "attic"));
        assert!(!r.rename("nope", "x"));
        r.remove("00000000");
        assert_eq!(r.list.len(), 7);
        assert!(
            !r.to_json().to_string().contains(&format!("{:032x}", 1)),
            "keys are never returned"
        );
    }

    #[test]
    fn the_file_round_trips_and_refuses_anything_else() {
        let mut r = Remotes::default();
        r.put(&n("192.168.1.20", KEY), "desk-pc", "a1b2c3d4".into(), 9)
            .unwrap();
        assert_eq!(Remotes::parse_file(&r.file_bytes()).unwrap(), r);
        for bad in [
            "garbage".to_string(),
            r#"{"v":2,"remotes":[]}"#.into(),
            r#"{"v":1}"#.into(),
            format!(
                r#"{{"v":1,"remotes":[{{"id":"a1b2c3d4","ip":"evil.example","port":6683,"key":"{KEY}","name":"","added":1}}]}}"#
            ),
            format!(
                r#"{{"v":1,"remotes":[{{"id":"../../x","ip":"10.0.0.1","port":6683,"key":"{KEY}","name":"","added":1}}]}}"#
            ),
        ] {
            assert!(
                Remotes::parse_file(bad.as_bytes()).is_err(),
                "accepted {bad}"
            );
        }
        let dir = std::env::temp_dir().join(format!("mote-remotes-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(FILE), b"garbage").unwrap();
        assert_eq!(
            crate::share::load_file(&dir, FILE, 4, Remotes::parse_file),
            Some(Remotes::default())
        );
        assert_eq!(
            std::fs::read(dir.join(format!("{FILE}.unusable-4"))).unwrap(),
            b"garbage"
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn names_fall_back_to_what_the_bridge_reports_then_the_address() {
        assert_eq!(
            final_name("desk-pc", Some("DESK"), "198.51.100.4:5"),
            "desk-pc"
        );
        assert_eq!(final_name("", Some("DESK\n"), "198.51.100.4:5"), "DESK");
        assert_eq!(
            final_name("", Some(""), "192.168.1.20:6683"),
            "192.168.1.20:6683"
        );
        assert_eq!(final_name("", None, "a"), "a");
    }

    // ---- in process, against a server on 127.0.0.1 (Scope::TestLoopback exists only in tests) ----

    fn hostile(head: &str, _port: u16) -> Vec<u8> {
        let path = head.split(' ').nth(1).unwrap_or("");
        let k = |p: &str| format!("/guest/{KEY}{p}");
        if path == k("/list") {
            resp(
                "200 OK",
                "Content-Type: application/json\r\nSet-Cookie: a=1\r\n",
                br#"{"v":1,"name":"DESK","etag":"0123456789abcdef","torrents":[]}"#,
            )
        } else if path == k("/list?etag=0123456789abcdef") {
            resp(
                "200 OK",
                "",
                br#"{"v":1,"same":true,"etag":"0123456789abcdef"}"#,
            )
        } else if path == format!("/guest/{MOVED}/list") {
            resp("302 Found", "Location: http://203.0.113.7/\r\n", b"")
        } else if path.starts_with(&k("/t/")) {
            panic!("this bridge never asks another for torrent data");
        } else {
            resp("404 Not Found", "", b"")
        }
    }

    fn big(_head: &str, _port: u16) -> Vec<u8> {
        let mut body = b"{\"x\":\"".to_vec();
        body.extend(std::iter::repeat_n(b'a', LIST_MAX_BYTES + 1024));
        body.extend_from_slice(b"\"}");
        resp("200 OK", "", &body)
    }

    fn not_object(_head: &str, _port: u16) -> Vec<u8> {
        resp("200 OK", "", b"[1,2,3]")
    }

    fn at(port: u16, key: &str) -> Remote {
        Remote {
            id: "a1b2c3d4".into(),
            ip: Ipv4Addr::LOCALHOST,
            port,
            key: key.into(),
            name: "t".into(),
            added: 0,
        }
    }

    #[tokio::test]
    async fn lists_are_read_and_the_rest_refused() {
        let p = server(hostile).await;
        let r = at(p, KEY);
        let list = fetch_list(Scope::TestLoopback, &r, None, LIST_TIMEOUT)
            .await
            .unwrap();
        assert!(String::from_utf8(list).unwrap().contains("\"DESK\""));
        let same = fetch_list(
            Scope::TestLoopback,
            &r,
            Some("0123456789abcdef"),
            LIST_TIMEOUT,
        )
        .await
        .unwrap();
        assert!(String::from_utf8(same).unwrap().contains("\"same\":true"));
        assert_eq!(
            fetch_list(Scope::TestLoopback, &at(p, MOVED), None, LIST_TIMEOUT).await,
            Err(RelayErr::BadAnswer),
            "a redirect is never followed"
        );
        let other_key = at(p, "00000000000000000000000000000000");
        assert_eq!(
            fetch_list(Scope::TestLoopback, &other_key, None, LIST_TIMEOUT).await,
            Err(RelayErr::Refused),
            "host 404 -> refused"
        );
        assert_eq!(
            fetch_list(Scope::Lan, &r, None, LIST_TIMEOUT).await,
            Err(RelayErr::Blocked),
            "loopback is never a LAN destination"
        );
    }

    #[tokio::test]
    async fn oversize_or_malformed_lists_are_bad_answers() {
        let p = server(big).await;
        assert_eq!(
            fetch_list(Scope::TestLoopback, &at(p, KEY), None, LIST_TIMEOUT).await,
            Err(RelayErr::BadAnswer)
        );
        let p = server(not_object).await;
        assert_eq!(
            fetch_list(Scope::TestLoopback, &at(p, KEY), None, LIST_TIMEOUT).await,
            Err(RelayErr::BadAnswer)
        );
        let free = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        assert_eq!(
            fetch_list(Scope::TestLoopback, &at(free, KEY), None, LIST_TIMEOUT).await,
            Err(RelayErr::Unreachable)
        );
    }

    #[test]
    fn only_a_version_1_list_counts_as_a_bridge() {
        assert!(list_envelope_ok(br#"{"v":1,"name":"DESK","torrents":[]}"#));
        assert!(
            list_envelope_ok(br#"{"v":1,"torrents":[{"x":1}]}"#),
            "torrents are the page's to check"
        );
        for bad in [
            &br#"{}"#[..],
            br#"{"v":2,"torrents":[]}"#,
            br#"{"v":"1","torrents":[]}"#,
            br#"{"v":1}"#,
            br#"{"v":1,"torrents":{}}"#,
            br#"{"v":1,"same":true,"etag":"0123456789abcdef"}"#,
            br#"[1]"#,
            b"not json",
        ] {
            assert!(!list_envelope_ok(bad), "{}", String::from_utf8_lossy(bad));
        }
    }

    #[test]
    fn list_checks() {
        assert_eq!(check_list(200, b"{}", false), Ok(()));
        assert_eq!(check_list(200, b"{}", true), Err(RelayErr::BadAnswer));
        assert_eq!(check_list(200, b"null", false), Err(RelayErr::BadAnswer));
        assert_eq!(check_list(404, b"", false), Err(RelayErr::Refused));
        assert_eq!(check_list(302, b"", false), Err(RelayErr::BadAnswer));
        assert!(etag_ok("0123456789abcdef"));
        assert!(!etag_ok("0123456789ABCDEF"));
        assert!(!etag_ok("../"));
        assert!(id_ok(&new_id().unwrap()));
        assert!(!id_ok("A1B2C3D4"));
        for e in [
            RelayErr::Refused,
            RelayErr::Unreachable,
            RelayErr::BadAnswer,
            RelayErr::Blocked,
        ] {
            assert!(!e.message().is_empty() && e.status().as_u16() >= 400);
        }
    }
}
