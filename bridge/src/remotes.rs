//! Other bridges (the guest side): up to 8 stored in `<data>/remotes.json`, and asking them for
//! their lists.
//!
//! The page talks only to this bridge on loopback; this bridge asks another bridge's share listener
//! for one thing over plain HTTP: its list (metadata only). An item opened from the list is fetched
//! from the swarm like any other; pieces come from another bridge only through `relay_pull.rs`, from
//! a bridge that allowed this one and lets it stream (never for a link). It calls another
//! bridge only under `remote_dest_ok` (a stored private or CGNAT IPv4 `ip:port`, not this machine),
//! only on the list path, without redirects, proxy, cookies or `Origin`, and passes on only a JSON
//! object of at most 16 MiB. Loopback is reachable only through `Scope::TestLoopback`, which exists
//! under `cfg(test)`.

use crate::nearby::{bid_ok, on_route, Net, Window};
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
    /// The link's second address, usually the other machine's Tailscale address.
    pub alt: Option<Ipv4Addr>,
    /// Its install id, as its own list says (0.10): a search then tells that it moved. Never a reason
    /// to send the key anywhere: whoever hears the id can repeat it.
    pub bid: Option<String>,
}

impl Remote {
    pub fn addr(&self) -> String {
        format!("{}:{}", self.ip, self.port)
    }
    /// What the page sees: never the key. `reached`: the address its list last came from in this run.
    pub fn to_json(&self, reached: Option<Ipv4Addr>) -> Value {
        json!({ "id": self.id, "name": self.name, "addr": self.addr(), "added": self.added,
                "via": "link", "addrs": shown_addrs(self.ip, self.alt),
                "reached": reached.map(|r| r.to_string()) })
    }
}

/// A bridge's addresses for the page, its Tailscale address first.
pub fn shown_addrs(ip: Ipv4Addr, alt: Option<Ipv4Addr>) -> Vec<String> {
    let mut all: Vec<Ipv4Addr> = [Some(ip), alt].into_iter().flatten().collect();
    all.sort_by_key(|a| !crate::share::v4_cgnat(*a));
    all.iter().map(Ipv4Addr::to_string).collect()
}

/// The second address to try after the bridge itself named its Tailscale address (`said`, from
/// `said_alt`) in a list it answered: it fills an empty second place or replaces a second address in
/// `100.64.0.0/10`. The first stored address is never changed, and a second home-network address
/// from the owner's link is never replaced. `None` when nothing would change.
pub fn learn_alt(ip: Ipv4Addr, alt: Option<Ipv4Addr>, said: Option<Ipv4Addr>) -> Option<Ipv4Addr> {
    let s = said.filter(|s| crate::share::v4_cgnat(*s))?;
    if s == ip || alt == Some(s) {
        return None;
    }
    match alt {
        None => Some(s),
        Some(a) if crate::share::v4_cgnat(a) => Some(s),
        Some(_) => None,
    }
}

/// May a learned address be asked at all? Only when this machine has a Tailscale address and the OS
/// would reach `to` from it (`route`: `local_ip_toward(to)`), so the request goes over the tailnet and
/// never to a stranger behind the same carrier.
pub fn via_tailscale(route: Option<IpAddr>, mine: Option<Ipv4Addr>) -> bool {
    mine.is_some_and(|m| route == Some(IpAddr::V4(m)))
}

/// The second address `r` should keep after its list named `said`, once proven: `learn_alt` picks it,
/// `via_tailscale` must hold for it, and `ask(a, from)` (one list request there with the same key, sent
/// from this machine's Tailscale address `from`: `fetch_list_from`) must answer as a bridge
/// (`list_envelope_ok`). `None`: keep what is stored.
pub async fn confirm_alt<F>(
    r: &Remote,
    said: Option<Ipv4Addr>,
    route: impl Fn(Ipv4Addr) -> Option<IpAddr>,
    mine: Option<Ipv4Addr>,
    ask: impl FnOnce(Ipv4Addr, Ipv4Addr) -> F,
) -> Option<Ipv4Addr>
where
    F: std::future::Future<Output = Result<Vec<u8>, RelayErr>>,
{
    let a = learn_alt(r.ip, r.alt, said)?;
    let m = mine?;
    if !via_tailscale(route(a), Some(m)) {
        return None;
    }
    let list = ask(a, m).await.ok()?;
    list_envelope_ok(&list).then_some(a)
}

/// How often this bridge follows another one's address by itself, whatever a list or a page says.
#[derive(Debug)]
pub struct Follow {
    homes: Window,
    searches: Window,
    /// Home addresses a link's key was sent to and that have not answered as its bridge (link id, address).
    unproven: Vec<(String, Ipv4Addr)>,
}

/// After this many such addresses a link's key is sent to no other one in this run.
const UNPROVEN_PER_LINK: usize = 8;

impl Default for Follow {
    fn default() -> Self {
        Follow {
            homes: Window::new(1, 600_000, 16, 600_000),
            searches: Window::new(1, 300_000, 1, 300_000),
            unproven: Vec::new(),
        }
    }
}

impl Follow {
    /// May a home address a list named be asked now? Once in 10 minutes for each, 16 in all.
    pub fn home(&mut self, now: u64, a: Ipv4Addr) -> bool {
        self.homes.take(now, a)
    }

    /// The same for a link, whose key goes there in clear: also never again in this run to an address
    /// that did not answer as its bridge. It counts as one that did not until `proven`.
    pub fn link_home(&mut self, now: u64, id: &str, a: Ipv4Addr) -> bool {
        let of = |x: &&(String, Ipv4Addr)| x.0 == id;
        let mut seen = self.unproven.iter().filter(of);
        if seen.clone().count() >= UNPROVEN_PER_LINK || seen.any(|x| x.1 == a) {
            return false;
        }
        if !self.home(now, a) {
            return false;
        }
        self.unproven.push((id.to_string(), a));
        true
    }

    /// The link's bridge answered at `a`.
    pub fn proven(&mut self, id: &str, a: Ipv4Addr) {
        self.unproven.retain(|x| (x.0.as_str(), x.1) != (id, a));
    }

    /// May a paired bridge that does not answer be searched for now? Once in 5 minutes; one search
    /// looks for every one of them.
    pub fn search(&mut self, now: u64) -> bool {
        self.searches.take(now, Ipv4Addr::UNSPECIFIED)
    }
}

/// The addresses to keep after a list that came over Tailscale (`from`) named the home address `said`
/// (`said_home`): it takes the place of the stored home address. The address that just answered is never
/// touched. `None` when nothing would change, for a list that came from a home address (that one is right
/// as it is), and when no home address is stored: the owner gave none, and asking there would send the
/// link's key in clear to a network he never named.
pub fn learn_home(
    ip: Ipv4Addr,
    alt: Option<Ipv4Addr>,
    from: Ipv4Addr,
    said: Option<Ipv4Addr>,
) -> Option<(Ipv4Addr, Option<Ipv4Addr>)> {
    let s = said.filter(|s| v4_private(*s))?;
    if !crate::share::v4_cgnat(from) || s == ip || alt == Some(s) {
        return None;
    }
    if from == ip {
        alt.is_some_and(v4_private).then_some((ip, Some(s)))
    } else {
        (alt == Some(from) && v4_private(ip)).then_some((s, alt))
    }
}

/// This machine's address on the home network it shares with `to`, when the OS would reach `to` from it
/// (`route`: `local_ip_toward(to)`). A home address elsewhere is not asked: behind a VPN or a gateway the
/// same numbers are other people's machines.
pub fn via_home(route: Option<IpAddr>, nets: &[Net], to: Ipv4Addr) -> Option<Ipv4Addr> {
    on_route(nets, to, route)
}

/// The addresses `r` should keep after its list, which came from `from`, named the home address `said`,
/// once proven: `learn_home` picks them, `via_home` must hold (`mine`), and `ask(a, mine)` (one list request there with the
/// same key, sent from `mine`) must answer as a bridge. `None`: keep what is stored.
pub async fn confirm_home<F>(
    r: &Remote,
    from: Ipv4Addr,
    said: Option<Ipv4Addr>,
    mine: impl FnOnce(Ipv4Addr) -> Option<Ipv4Addr>,
    ask: impl FnOnce(Ipv4Addr, Ipv4Addr) -> F,
) -> Option<(Ipv4Addr, Option<Ipv4Addr>)>
where
    F: std::future::Future<Output = Result<Vec<u8>, RelayErr>>,
{
    let next = learn_home(r.ip, r.alt, from, said)?;
    let a = said?;
    let m = mine(a)?;
    let list = ask(a, m).await.ok()?;
    list_envelope_ok(&list).then_some(next)
}

/// A `POST /remotes` body, checked.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NewRemote {
    pub ip: Ipv4Addr,
    pub port: u16,
    pub key: String,
    pub name: String,
    pub alt: Option<Ipv4Addr>,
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

pub(crate) fn port_in_range(p: u64) -> Option<u16> {
    (1024..=65535)
        .contains(&p)
        .then_some(p as u16)
        .filter(|p| port_ok(*p))
}

/// `{ "ip", "port", "key", "name", "alt" }`: each field parsed, nothing else accepted. Never a play
/// link's key: this one is sent in request paths.
pub fn parse_remote(body: &[u8]) -> Result<NewRemote, String> {
    parse_link(
        body,
        crate::share::key_ok,
        "key must be 32 lowercase hex characters",
    )
}

/// `POST /remotes/play`: the same body for a play link, and only for one. `pin`, optional: which bridge made it
/// (`playlink::pin_of`). `both`: that one may see this bridge's list and play from it too, only beside a `pin`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NewPlay {
    pub at: NewRemote,
    pub pin: Option<String>,
    pub both: bool,
}

pub fn parse_play(body: &[u8]) -> Result<NewPlay, String> {
    let mut v: Value = serde_json::from_slice(body).map_err(|_| "body must be JSON")?;
    let mut take = |k: &str| v.as_object_mut().and_then(|m| m.remove(k));
    let pin = match take("pin") {
        None => None,
        Some(Value::String(s)) if crate::share::key_ok(&s) => Some(s),
        Some(_) => return Err("pin must be 32 lowercase hex characters".into()),
    };
    let both = match take("both") {
        None => false,
        Some(b) => b.as_bool().ok_or("both must be true or false")?,
    };
    if both && pin.is_none() {
        return Err("both needs the pin of the bridge that made the code".into());
    }
    let at = parse_link(
        &serde_json::to_vec(&v).unwrap_or_default(),
        crate::playlink::key_ok,
        "key must be p and 32 lowercase hex characters",
    )?;
    Ok(NewPlay { at, pin, both })
}

fn parse_link(body: &[u8], key_ok: fn(&str) -> bool, not_a_key: &str) -> Result<NewRemote, String> {
    let v: Value = serde_json::from_slice(body).map_err(|_| "body must be JSON")?;
    let Value::Object(m) = v else {
        return Err("body must be a JSON object".into());
    };
    for k in m.keys() {
        if !["ip", "port", "key", "name", "alt"].contains(&k.as_str()) {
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
        .filter(|k| key_ok(k))
        .ok_or(not_a_key)?;
    let name = match m.get("name") {
        None | Some(Value::Null) => "",
        Some(Value::String(s)) if name_ok(s) => s.as_str(),
        _ => return Err("name must be at most 32 characters, without control characters".into()),
    };
    let alt = match m.get("alt") {
        None | Some(Value::Null) => None,
        Some(a) => Some(
            a.as_str()
                .and_then(ipv4_strict)
                .filter(|a| *a != ip && remote_dest_ok(*a, port, None))
                .ok_or("alt must be another private or Tailscale IPv4 address")?,
        ),
    };
    Ok(NewRemote {
        ip,
        port,
        key: key.to_string(),
        name: name.trim().to_string(),
        alt,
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
    /// Loopback too, where the usual way leads nowhere, as beside a VPN (`beside.rs`).
    #[cfg(test)]
    TestBeside,
}

pub fn dest_allowed(scope: Scope, ip: Ipv4Addr, port: u16) -> bool {
    match scope {
        Scope::Lan => remote_dest_ok(
            ip,
            port,
            crate::tickets::local_ip_toward(std::net::SocketAddr::from((ip, port))),
        ),
        #[cfg(test)]
        Scope::TestLoopback | Scope::TestBeside => ip.is_loopback(),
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

    /// Room for this key: it is stored already (an update) or there are fewer than 8, together with
    /// `nearby` bridges connected without a link (`nearby.json`).
    pub fn room_for(&self, key: &str, nearby: usize) -> bool {
        self.list.iter().any(|r| r.key == key) || self.list.len() + nearby < MAX_REMOTES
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
            r.alt = n.alt;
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
            alt: n.alt,
            bid: None,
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

    pub fn to_json(&self, reached: impl Fn(&str) -> Option<Ipv4Addr>) -> Value {
        json!({ "remotes": self.list.iter().map(|r| r.to_json(reached(&r.id))).collect::<Vec<_>>() })
    }

    /// Store `alt` (from `confirm_alt`) as the second address of the entry `id`, only while it still
    /// holds `key` and the addresses `was` it had when the list was asked for: a link re-added in the
    /// meantime keeps what it was given. True when it changed.
    pub fn learn(
        &mut self,
        id: &str,
        key: &str,
        was: (Ipv4Addr, Option<Ipv4Addr>),
        alt: Ipv4Addr,
    ) -> bool {
        let Some(r) = self
            .list
            .iter_mut()
            .find(|r| r.id == id && r.key == key && (r.ip, r.alt) == was)
        else {
            return false;
        };
        if learn_alt(r.ip, r.alt, Some(alt)) != Some(alt) {
            return false;
        }
        r.alt = Some(alt);
        true
    }

    /// Store the addresses from `confirm_home`, under the same condition as `learn`.
    pub fn learn_home(
        &mut self,
        id: &str,
        key: &str,
        was: (Ipv4Addr, Option<Ipv4Addr>),
        next: (Ipv4Addr, Option<Ipv4Addr>),
    ) -> bool {
        let Some(r) = self
            .list
            .iter_mut()
            .find(|r| r.id == id && r.key == key && (r.ip, r.alt) == was)
        else {
            return false;
        };
        (r.ip, r.alt) = next;
        was != next
    }

    /// Store the install id the bridge named in its own list. True when it changed.
    pub fn learn_bid(&mut self, id: &str, key: &str, bid: &str) -> bool {
        let Some(r) = self.list.iter_mut().find(|r| r.id == id && r.key == key) else {
            return false;
        };
        if !bid_ok(bid) || r.bid.as_deref() == Some(bid) {
            return false;
        }
        r.bid = Some(bid.to_string());
        true
    }

    pub fn file_bytes(&self) -> Vec<u8> {
        let list: Vec<Value> = self
            .list
            .iter()
            .map(|r| {
                json!({ "id": r.id, "ip": r.ip.to_string(), "port": r.port, "key": r.key,
                             "name": r.name, "added": r.added,
                             "alt": r.alt.map(|a| a.to_string()), "bid": r.bid })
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
                               "name": e.get("name"), "alt": e.get("alt") });
            let n = parse_remote(body.to_string().as_bytes())?;
            let bid = match e.get("bid") {
                None | Some(Value::Null) => None,
                Some(b) => Some(b.as_str().filter(|b| bid_ok(b)).ok_or("bad entry")?),
            };
            if !id_ok(id) || out.list.iter().any(|r| r.id == id || r.key == n.key) {
                return Err("bad entry".into());
            }
            let name = n.name.clone();
            out.put(&n, &name, id.into(), added)
                .map_err(|_| "too many entries")?;
            if let Some(b) = bid {
                out.learn_bid(id, &n.key, b);
            }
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
pub fn client() -> Result<reqwest::Client, RelayErr> {
    client_from(None)
}

/// The same client with its connections bound to `from`, one of this machine's own addresses: the OS then
/// sends from that address or not at all (a bind to an address this machine does not hold fails, and so
/// does the request).
pub(crate) fn client_from(from: Option<Ipv4Addr>) -> Result<reqwest::Client, RelayErr> {
    made(from, None)
}

/// The same client tied to the home network card, for a pair's bridge beside a VPN: only `beside.rs` makes a `Card`.
pub(crate) fn client_on(card: &crate::beside::Card) -> Result<reqwest::Client, RelayErr> {
    made(None, Some(card))
}

fn made(
    from: Option<Ipv4Addr>,
    card: Option<&crate::beside::Card>,
) -> Result<reqwest::Client, RelayErr> {
    let b = reqwest::Client::builder();
    let b = match card {
        Some(c) => crate::egress::tied_to(b, c.ip(), c.name()),
        None => b.local_address(from.map(IpAddr::V4)),
    };
    b.no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .referer(false)
        .http1_only()
        .no_gzip()
        .no_deflate()
        .pool_max_idle_per_host(0)
        .connect_timeout(CONNECT_TIMEOUT)
        .user_agent(concat!("mote-bridge/", env!("CARGO_PKG_VERSION")))
        .tls_backend_preconfigured(crate::egress::tls())
        .dns_resolver(crate::egress::NoDns)
        .build()
        .map_err(|_| RelayErr::Unreachable)
}

/// In which order a bridge's addresses are tried. With Tailscale running here its address goes
/// first: that way is encrypted, and leads to the same machine from anywhere. Without Tailscale a
/// `100.64.0.0/10` address may belong to a stranger behind the same carrier, so a key is not sent
/// there while there is another address (`None`: this machine's addresses are not known, so it is tried last).
pub fn attempts(ip: Ipv4Addr, alt: Option<Ipv4Addr>, tailscale: Option<bool>) -> Vec<Ipv4Addr> {
    let Some(alt) = alt else { return vec![ip] };
    let cg = crate::share::v4_cgnat;
    let (lan, ts) = match (cg(ip), cg(alt)) {
        (false, true) => (ip, alt),
        (true, false) => (alt, ip),
        _ => return vec![ip, alt],
    };
    match tailscale {
        Some(true) => vec![ts, lan],
        Some(false) => vec![lan],
        None => vec![lan, ts],
    }
}

/// The same addresses, with the one that answered last in this run before the other: an address that is off costs
/// `CONNECT_TIMEOUT` each time. It adds none that `attempts` left out.
fn answered_first(mut addrs: Vec<Ipv4Addr>, last: Option<Ipv4Addr>) -> Vec<Ipv4Addr> {
    addrs.sort_by_key(|a| Some(*a) != last);
    addrs
}

/// May a link with these addresses be connected? Every one must be of a kind this bridge calls, and
/// one of them another machine. The other may read like this machine's own: many home networks use the
/// same numbers. It is then never called (`dest_allowed` at each request).
/// `local`: the address the OS would use to reach one.
pub fn addresses_ok(n: &NewRemote, local: impl Fn(Ipv4Addr) -> Option<IpAddr>) -> bool {
    let all = || [Some(n.ip), n.alt].into_iter().flatten();
    all().all(|ip| remote_dest_ok(ip, n.port, None))
        && all().any(|ip| remote_dest_ok(ip, n.port, local(ip)))
}

fn no_answer(e: &RelayErr) -> bool {
    matches!(e, RelayErr::Unreachable | RelayErr::Blocked)
}

/// Ask over the first address, and over the second when nothing answers at the first. All of it ends
/// `within` that time. A first address still busy after half of it gets company, not a cut: a slow
/// answer may come yet, and one that hangs leaves the second its half. -> the answer and the address
/// that gave it.
async fn first_of<T, F>(
    addrs: &[Ipv4Addr],
    within: Duration,
    mut ask: impl FnMut(Ipv4Addr) -> F,
) -> Result<(T, Ipv4Addr), RelayErr>
where
    F: std::future::Future<Output = Result<T, RelayErr>>,
{
    use tokio::time::{timeout_at, Instant};
    async fn from<T>(
        ip: Ipv4Addr,
        f: impl std::future::Future<Output = Result<T, RelayErr>>,
    ) -> Result<(T, Ipv4Addr), RelayErr> {
        f.await.map(|v| (v, ip))
    }
    let end = Instant::now() + within;
    let late = |_| Err(RelayErr::Unreachable);
    let Some(a) = addrs.first() else {
        return Err(RelayErr::Blocked);
    };
    let mut first = std::pin::pin!(from(*a, ask(*a)));
    let Some(b) = addrs.get(1) else {
        return timeout_at(end, first).await.unwrap_or_else(late);
    };
    // the first one's error, when it had no answer to give
    let mut gave_up = match timeout_at(end - within / 2, &mut first).await {
        Ok(Err(e)) if no_answer(&e) => Some(e),
        Ok(r) => return r,
        Err(_) => None,
    };
    let mut second = std::pin::pin!(from(*b, ask(*b)));
    let r = if gave_up.is_some() {
        timeout_at(end, second).await.unwrap_or_else(late)
    } else {
        tokio::select! {
            biased;
            r = timeout_at(end, &mut first) => match r.unwrap_or_else(late) {
                Err(e) if no_answer(&e) => {
                    gave_up = Some(e);
                    timeout_at(end, second).await.unwrap_or_else(late)
                }
                r => return r,
            },
            r = &mut second => match r {
                Ok(v) => return Ok(v),
                // the first may still have the list: its word goes before this error
                Err(e) => match timeout_at(end, first).await.unwrap_or_else(late) {
                    Err(f) if no_answer(&f) => {
                        gave_up = Some(f);
                        Err(e)
                    }
                    r => return r,
                },
            },
        }
    };
    match (r, gave_up) {
        // blocked says nothing about the other address, and never hides what that one said
        (Err(RelayErr::Blocked), Some(e)) => Err(e),
        (r, _) => r,
    }
}

/// The other bridge's list over whichever of its addresses answers, `within` that time in all.
/// -> the list and the address it came from.
pub async fn fetch_any(
    scope: Scope,
    r: &Remote,
    tailscale: Option<bool>,
    etag: Option<&str>,
    within: Duration,
) -> Result<(Vec<u8>, Ipv4Addr), RelayErr> {
    first_of(&attempts(r.ip, r.alt, tailscale), within, |ip| {
        let r = Remote { ip, ..r.clone() };
        async move { fetch_list(scope, &r, etag, within).await }
    })
    .await
}

/// The list of a bridge that allowed this one, sealed on the way: asked for with a MAC under the
/// pair's key, opened and checked here. Anything not made with that key is a bad answer, and like a
/// 404, which anybody can give, it counts only when the other address gave no list either (as in `send_want`).
/// `within` covers both addresses and the second try. -> the list and the address it came from.
/// `h` as it is stored: at home it may be reached beside a VPN (`beside.rs`).
pub async fn fetch_sealed(
    scope: Scope,
    h: &crate::nearby::Host,
    tailscale: Option<bool>,
    etag: Option<&str>,
    within: Duration,
) -> Result<(Vec<u8>, Ipv4Addr), RelayErr> {
    sealed_list(scope, h, tailscale, etag, within, true).await
}

/// `fetch_sealed` the usual way only, never past a VPN: for a bridge that is not stored yet (`bothways.rs`).
pub async fn fetch_usual(
    scope: Scope,
    h: &crate::nearby::Host,
    within: Duration,
) -> Result<(Vec<u8>, Ipv4Addr), RelayErr> {
    sealed_list(scope, h, None, None, within, false).await
}

/// Is the bridge of this pair at an address that is not stored yet? `there`: the pair with that address. The usual way
/// only: past a VPN goes nothing but what is for an address the pair already has.
pub async fn is_there(scope: Scope, there: &crate::nearby::Host, within: Duration) -> bool {
    let got = sealed_list(scope, there, None, None, within, false).await;
    got.is_ok()
}

async fn sealed_list(
    scope: Scope,
    h: &crate::nearby::Host,
    tailscale: Option<bool>,
    etag: Option<&str>,
    within: Duration,
    stored: bool,
) -> Result<(Vec<u8>, Ipv4Addr), RelayErr> {
    let addrs = attempts(h.ip, h.alt, tailscale);
    // what came instead of a list: a 404 goes before anything else
    let other = std::sync::Mutex::new(None);
    let got = first_of(&addrs, within, |ip| {
        let other = &other;
        async move {
            let mut r = sealed_once(scope, h, ip, etag, within, stored).await;
            if matches!(r, Err(None)) {
                // one request a second per pair: two pages asked at once
                tokio::time::sleep(Duration::from_millis(1100)).await;
                r = sealed_once(scope, h, ip, etag, within, stored).await;
            }
            r.map_err(|e| match e.unwrap_or(RelayErr::Unreachable) {
                e if no_answer(&e) => e,
                e => {
                    let mut o = other.lock().unwrap();
                    if *o != Some(RelayErr::Refused) {
                        *o = Some(e);
                    }
                    RelayErr::Unreachable
                }
            })
        }
    })
    .await;
    got.map_err(|e| other.into_inner().unwrap().unwrap_or(e))
}

/// `Err(None)`: asked too soon.
async fn sealed_once(
    scope: Scope,
    h: &crate::nearby::Host,
    ip: Ipv4Addr,
    etag: Option<&str>,
    within: Duration,
    stored: bool,
) -> Result<Vec<u8>, Option<RelayErr>> {
    use crate::nearby::{hex, list_path, open, random, SEAL_EXTRA};
    if !dest_allowed(scope, ip, h.port) {
        return Err(Some(RelayErr::Blocked));
    }
    let n = hex(&random::<12>().map_err(|_| RelayErr::Unreachable)?);
    let url = format!(
        "http://{ip}:{}{}",
        h.port,
        list_path(&h.secret, &h.pid, &n, etag)
    );
    let send = async {
        match stored {
            true => crate::beside::send(scope, h, ip, |c| c.get(&url), || true).await,
            false => {
                let c = crate::beside::usual(scope)?;
                c.get(&url).send().await.map_err(|e| transport(&e))
            }
        }
    };
    let (status, body, truncated) = read(send, LIST_MAX_BYTES + SEAL_EXTRA, within).await?;
    match status {
        200 if !truncated => {}
        404 => return Err(Some(RelayErr::Refused)),
        429 => return Err(None),
        _ => return Err(Some(RelayErr::BadAnswer)),
    }
    let plain = open(&h.secret, &h.pid, &n, &body).ok_or(RelayErr::BadAnswer)?;
    check_list(200, &plain, false)?;
    Ok(plain)
}

/// What a request to download came to (`send_want`).
#[derive(Debug, PartialEq, Eq)]
pub enum Wanted {
    /// Sealed for this very request, opened: the status, the words, and the address that gave them.
    Opened(u16, Vec<u8>, Ipv4Addr),
    /// 404 or 429 without a seal. Anybody can say that, so it counts only when no address gave a sealed answer.
    Bare(u16),
}

/// One request to download there (`want_ask.rs`) or to keep in step (`instep_run.rs`), over the addresses its list is asked at, `first` (the one that
/// answered last) before the other. Each address gets a request of its own (`sealed`: its counter goes up). An answer
/// that does not open for its request ends nothing: at that address may be somebody else, and the other is still asked.
pub async fn send_want(
    scope: Scope,
    h: &crate::nearby::Host,
    tailscale: Option<bool>,
    first: Option<Ipv4Addr>,
    sealed: impl Fn() -> Option<(crate::wants::Request, Vec<u8>)>,
    within: Duration,
) -> Result<Wanted, RelayErr> {
    use crate::nearby::{hex, SEAL_EXTRA};
    // the best of what came unsealed: 429, then 404, then anything else (0)
    let bare = std::sync::Mutex::new(None::<u16>);
    let unsealed = |status: u16| {
        let s = if status == 429 || status == 404 {
            status
        } else {
            0
        };
        let mut b = bare.lock().unwrap();
        *b = (*b).max(Some(s));
        RelayErr::Unreachable
    };
    let ask = |ip| {
        let made = sealed();
        let unsealed = &unsealed;
        async move {
            if !dest_allowed(scope, ip, h.port) {
                return Err(RelayErr::Blocked);
            }
            let (r, body) = made.ok_or(RelayErr::Unreachable)?;
            let url = format!(
                "http://{ip}:{}/pair/{}/{}?e={}&c={}&n={}&m={}",
                h.port,
                h.pid,
                r.door.word(),
                hex(&r.epoch),
                r.counter,
                hex(&r.nonce),
                hex(&r.tag(&h.secret)),
            );
            // the same sealed request by the other way too: that is only for one that was never sent
            let make = |c: reqwest::Client| {
                c.post(&url)
                    .header("content-type", "application/octet-stream")
                    .body(body.clone())
            };
            let mut res = crate::beside::send(scope, h, ip, make, || true).await?;
            let status = res.status().as_u16();
            let mut out = Vec::new();
            while let Some(c) = res.chunk().await.map_err(|e| transport(&e))? {
                if out.len() + c.len() > r.door.answer_max() + SEAL_EXTRA {
                    return Err(unsealed(0));
                }
                out.extend_from_slice(&c);
            }
            let opened = r.open_answer(&h.secret, status, &out);
            opened.map(|b| (status, b)).ok_or_else(|| unsealed(status))
        }
    };
    let addrs = answered_first(attempts(h.ip, h.alt, tailscale), first);
    let got = first_of(&addrs, within, ask).await;
    let bare = *bare.lock().unwrap();
    match (got, bare) {
        (Ok(((status, b), ip)), _) => Ok(Wanted::Opened(status, b, ip)),
        (Err(e), None) => Err(e),
        (Err(_), Some(0)) => Err(RelayErr::BadAnswer),
        (Err(_), Some(s)) => Ok(Wanted::Bare(s)),
    }
}

/// The first address of a kind a bridge gives for itself (`addrs` in its list, the first 4).
fn said(list: &[u8], kind: impl Fn(Ipv4Addr) -> bool) -> Option<Ipv4Addr> {
    let v: Value = serde_json::from_slice(list).ok()?;
    v.get("addrs")?
        .as_array()?
        .iter()
        .take(4)
        .filter_map(|a| a.as_str().and_then(ipv4_strict))
        .find(|a| kind(*a))
}

/// The Tailscale address a bridge gives for itself.
pub fn said_alt(list: &[u8]) -> Option<Ipv4Addr> {
    said(list, crate::share::v4_cgnat)
}

/// The home address a bridge gives for itself (RFC 1918 only).
pub fn said_home(list: &[u8]) -> Option<Ipv4Addr> {
    said(list, v4_private)
}

/// The install id a bridge gives for itself (`bid` in its list, 0.10).
pub fn said_bid(list: &[u8]) -> Option<String> {
    let v: Value = serde_json::from_slice(list).ok()?;
    v.get("bid")?
        .as_str()
        .filter(|b| bid_ok(b))
        .map(str::to_string)
}

fn base(r: &Remote) -> String {
    format!("http://{}:{}/guest/{}", r.ip, r.port, r.key)
}

async fn get_from(
    url: String,
    cap: usize,
    within: Duration,
    from: Option<Ipv4Addr>,
) -> Result<(u16, Vec<u8>, bool), RelayErr> {
    let send = async {
        let r = client_from(from)?.get(url).send().await;
        r.map_err(|e| transport(&e))
    };
    read(send, cap, within).await
}

/// The answer to one GET, read up to `cap`. -> (status, body of a 200, was it cut)
async fn read(
    send: impl std::future::Future<Output = Result<reqwest::Response, RelayErr>>,
    cap: usize,
    within: Duration,
) -> Result<(u16, Vec<u8>, bool), RelayErr> {
    let go = async {
        let mut res = send.await?;
        let status = res.status().as_u16();
        let mut out = Vec::new();
        if status == 200 {
            while let Some(c) = res.chunk().await.map_err(|e| transport(&e))? {
                if out.len() + c.len() > cap {
                    return Ok((status, out, true));
                }
                out.extend_from_slice(&c);
            }
        }
        Ok((status, out, false))
    };
    tokio::time::timeout(within, go)
        .await
        .unwrap_or(Err(RelayErr::Unreachable))
}

pub(crate) fn transport(e: &reqwest::Error) -> RelayErr {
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
    fetch_list_from(scope, r, etag, within, None).await
}

/// `fetch_list` sent from `from`, one of this machine's addresses. A learned Tailscale address is asked
/// only from this machine's own Tailscale address (`confirm_alt`), so the request that carries the link's
/// key is never sent with the address of another network: if Tailscale stops routing there between the
/// check and the request, it fails instead of leaving with the carrier's or home network's address.
pub async fn fetch_list_from(
    scope: Scope,
    r: &Remote,
    etag: Option<&str>,
    within: Duration,
    from: Option<Ipv4Addr>,
) -> Result<Vec<u8>, RelayErr> {
    if !dest_allowed(scope, r.ip, r.port) {
        return Err(RelayErr::Blocked);
    }
    let mut url = base(r) + "/list";
    if let Some(e) = etag.filter(|e| etag_ok(e)) {
        url = format!("{url}?etag={e}");
    }
    let (status, out, truncated) = get_from(url, LIST_MAX_BYTES, within, from).await?;
    check_list(status, &out, truncated)?;
    Ok(out)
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
                name: "desk-pc".into(),
                alt: None,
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
            alt: None,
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
        assert!(!r.room_for(&format!("{:032x}", 8), 0));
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
        assert!(r.room_for(&format!("{:032x}", 0), 0));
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
            !r.to_json(|_| None)
                .to_string()
                .contains(&format!("{:032x}", 1)),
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
            alt: None,
            bid: None,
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

    #[test]
    fn a_link_may_name_a_second_address() {
        let with = |alt: &str| {
            parse_remote(
                format!(r#"{{"ip":"192.168.1.20","port":6683,"key":"{KEY}","alt":{alt}}}"#)
                    .as_bytes(),
            )
        };
        let ts: Ipv4Addr = "100.101.102.103".parse().unwrap();
        assert_eq!(with("\"100.101.102.103\"").unwrap().alt, Some(ts));
        assert_eq!(with("null").unwrap().alt, None);
        for bad in [
            "\"203.0.113.7\"",
            "\"127.0.0.1\"",
            "\"desk-pc\"",
            "\"192.168.1.20\"",
            "\"100.101.102.103:80\"",
            "7",
        ] {
            assert!(with(bad).is_err(), "{bad}");
        }
        let mut r = Remotes::default();
        let n = with("\"100.101.102.103\"").unwrap();
        r.put(&n, "desk-pc", "a1b2c3d4".into(), 9).unwrap();
        assert_eq!(Remotes::parse_file(&r.file_bytes()).unwrap(), r);
        let j = &r.to_json(|id| (id == "a1b2c3d4").then_some(ts))["remotes"][0];
        assert_eq!(j["via"], "link");
        assert_eq!(j["reached"], "100.101.102.103");
        assert_eq!(j["addrs"], json!(["100.101.102.103", "192.168.1.20"]));
        assert_eq!(r.to_json(|_| None)["remotes"][0]["reached"], Value::Null);
        // a file 0.6 wrote has no such field
        let old = format!(
            r#"{{"v":1,"remotes":[{{"id":"a1b2c3d4","ip":"192.168.1.20","port":6683,"key":"{KEY}","name":"","added":1}}]}}"#
        );
        assert_eq!(
            Remotes::parse_file(old.as_bytes()).unwrap().list[0].alt,
            None
        );
    }

    #[test]
    fn links_and_nearby_bridges_share_the_eight_places() {
        let mut r = Remotes::default();
        r.put(&n("10.0.0.1", KEY), "x", "00000000".into(), 1)
            .unwrap();
        assert!(r.room_for(MOVED, 6));
        assert!(!r.room_for(MOVED, 7));
        assert!(r.room_for(KEY, 7), "an update needs no room");
    }

    #[test]
    fn the_address_that_answered_last_goes_first_and_none_is_added() {
        let ip = |s: &str| s.parse::<Ipv4Addr>().unwrap();
        let (lan, ts) = (ip("192.168.1.20"), ip("100.101.102.103"));
        assert_eq!(answered_first(vec![ts, lan], Some(lan)), [lan, ts]);
        assert_eq!(answered_first(vec![ts, lan], None), [ts, lan]);
        assert_eq!(answered_first(vec![lan], Some(ts)), [lan]);
    }

    #[test]
    fn tailscale_goes_first_when_it_runs_here() {
        let ip = |s: &str| s.parse::<Ipv4Addr>().unwrap();
        let (lan, ts) = (ip("192.168.1.20"), ip("100.101.102.103"));
        assert_eq!(attempts(lan, None, Some(true)), [lan]);
        assert_eq!(attempts(ts, None, Some(false)), [ts], "the only address");
        assert_eq!(attempts(lan, Some(ts), Some(true)), [ts, lan]);
        assert_eq!(attempts(ts, Some(lan), Some(true)), [ts, lan]);
        assert_eq!(
            attempts(lan, Some(ts), Some(false)),
            [lan],
            "without Tailscale that address is a stranger's"
        );
        assert_eq!(attempts(ts, Some(lan), Some(false)), [lan]);
        assert_eq!(attempts(lan, Some(ts), None), [lan, ts]);
        let lan2 = ip("10.0.0.2");
        assert_eq!(attempts(lan, Some(lan2), Some(true)), [lan, lan2]);
    }

    #[tokio::test]
    async fn the_next_address_is_tried_only_when_nothing_answers() {
        let ip = |s: &str| s.parse::<Ipv4Addr>().unwrap();
        let (a, b) = (ip("192.168.1.20"), ip("100.101.102.103"));
        let run = |ra: Result<u8, RelayErr>, rb: Result<u8, RelayErr>| async move {
            let mut asked = vec![];
            let r = first_of(&[a, b], LIST_TIMEOUT, |x| {
                asked.push(x);
                let r = match (x == a, &ra, &rb) {
                    (true, Ok(n), _) | (false, _, Ok(n)) => Ok(*n),
                    (true, Err(e), _) | (false, _, Err(e)) => Err(match e {
                        RelayErr::Refused => RelayErr::Refused,
                        RelayErr::Unreachable => RelayErr::Unreachable,
                        RelayErr::BadAnswer => RelayErr::BadAnswer,
                        RelayErr::Blocked => RelayErr::Blocked,
                    }),
                };
                async move { r }
            })
            .await;
            (r, asked.len())
        };
        use RelayErr::*;
        assert_eq!(run(Ok(1), Ok(2)).await, (Ok((1, a)), 1));
        assert_eq!(
            run(Err(Unreachable), Ok(2)).await,
            (Ok((2, b)), 2),
            "the fallback answered"
        );
        assert_eq!(run(Err(Blocked), Ok(2)).await, (Ok((2, b)), 2));
        assert_eq!(run(Err(Refused), Ok(2)).await, (Err(Refused), 1));
        assert_eq!(run(Err(BadAnswer), Ok(2)).await, (Err(BadAnswer), 1));
        assert_eq!(
            run(Err(Unreachable), Err(Blocked)).await,
            (Err(Unreachable), 2)
        );
        assert_eq!(run(Err(Blocked), Err(Blocked)).await, (Err(Blocked), 2));
    }

    #[tokio::test]
    async fn a_slow_first_address_leaves_the_second_its_chance_and_all_ends_in_time() {
        let ip = |s: &str| s.parse::<Ipv4Addr>().unwrap();
        let (a, b) = (ip("192.168.1.20"), ip("100.101.102.103"));
        let ms = Duration::from_millis;
        const NEVER: u64 = 60_000;
        type Says = (u64, Result<u8, RelayErr>); // after how long it says what
        let run = |ra: Says, rb: Says| async move {
            let mut say = [Some(ra), Some(rb)];
            let t = std::time::Instant::now();
            let r = first_of(&[a, b], ms(400), |x| {
                let (after, r) = say[usize::from(x == b)].take().unwrap();
                async move {
                    tokio::time::sleep(ms(after)).await;
                    r
                }
            })
            .await;
            assert!(t.elapsed() < ms(2000), "{:?}", t.elapsed());
            r.map(|(v, from)| {
                assert_eq!(from, if v == 1 { a } else { b }, "who answered");
                v
            })
        };
        use RelayErr::*;
        assert_eq!(run((NEVER, Ok(1)), (20, Ok(2))).await, Ok(2), "hangs");
        assert_eq!(run((280, Ok(1)), (NEVER, Ok(2))).await, Ok(1), "slow");
        assert_eq!(
            run((280, Ok(1)), (10, Err(Refused))).await,
            Ok(1),
            "the second's refusal does not end the first"
        );
        assert_eq!(run((NEVER, Ok(1)), (10, Err(Refused))).await, Err(Refused));
        assert_eq!(run((280, Err(Unreachable)), (150, Ok(2))).await, Ok(2));
        assert_eq!(run((280, Err(Refused)), (NEVER, Ok(2))).await, Err(Refused));
        assert_eq!(
            run((NEVER, Ok(1)), (NEVER, Ok(2))).await,
            Err(Unreachable),
            "one deadline"
        );
        assert_eq!(
            run((NEVER, Ok(1)), (0, Err(Blocked))).await,
            Err(Unreachable)
        );
    }

    #[tokio::test]
    async fn the_whole_sequence_has_one_deadline() {
        let ms = Duration::from_millis;
        // accepts and never answers
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let r = at(l.local_addr().unwrap().port(), KEY);
        let t = std::time::Instant::now();
        let got = fetch_any(Scope::TestLoopback, &r, None, None, ms(200)).await;
        assert_eq!(got, Err(RelayErr::Unreachable));
        assert!(t.elapsed() < ms(1000), "{:?}", t.elapsed());
        // the second try after a 429 is inside it too
        let p = server(|_, _| resp("429 Too Many Requests", "", b"")).await;
        let h = crate::nearby::Host {
            id: "a1b2c3d4".into(),
            pid: "p3f9c0a6".into(),
            secret: [9; 32],
            bid: "aaaaaaaaaaaaaaaa".into(),
            ip: Ipv4Addr::LOCALHOST,
            port: p,
            alt: None,
            name: "DESK".into(),
            added: 0,
            pair: None,
            sync: false,
            own: None,
            look: false,
        };
        let t = std::time::Instant::now();
        let got = fetch_sealed(Scope::TestLoopback, &h, None, None, ms(300)).await;
        assert_eq!(got, Err(RelayErr::Unreachable));
        assert!(t.elapsed() < ms(1000), "{:?}", t.elapsed());
    }

    #[test]
    fn every_address_of_a_link_is_checked() {
        let ok = |ip: &str, alt: Option<&str>, own: &str| {
            let mut x = n(ip, KEY);
            x.alt = alt.map(|a| a.parse().unwrap());
            // the OS reaches its own address from itself
            addresses_ok(&x, |a| (a.to_string() == own).then_some(IpAddr::V4(a)))
        };
        let (lan, ts, own) = ("192.168.1.20", "100.101.102.103", "192.168.1.5");
        assert!(ok(lan, None, own));
        assert!(ok(lan, Some(ts), own) && ok(ts, Some(lan), own));
        assert!(!ok("203.0.113.7", None, own));
        assert!(!ok("203.0.113.7", Some(lan), own), "public, then private");
        assert!(!ok(lan, Some("203.0.113.7"), own));
        assert!(!ok("127.0.0.1", Some(lan), own));
        assert!(!ok(own, None, own), "this machine");
        assert!(ok(own, Some(ts), own), "elsewhere, with the same numbers");
    }

    #[tokio::test]
    async fn a_list_is_read_over_the_address_that_answers() {
        let p = server(hostile).await;
        let r = Remote {
            alt: Some(Ipv4Addr::LOCALHOST),
            ip: Ipv4Addr::new(192, 168, 1, 20), // refused by the test scope
            ..at(p, KEY)
        };
        let (_, from) = fetch_any(Scope::TestLoopback, &r, None, None, LIST_TIMEOUT)
            .await
            .unwrap();
        assert_eq!(from, Ipv4Addr::LOCALHOST, "the address that answered");
        assert_eq!(
            fetch_any(Scope::Lan, &at(p, KEY), None, None, LIST_TIMEOUT).await,
            Err(RelayErr::Blocked)
        );
    }

    #[test]
    fn only_a_tailscale_address_is_learned_from_a_list() {
        let ts: Ipv4Addr = "100.101.102.103".parse().unwrap();
        let of = |a: &str| said_alt(format!(r#"{{"v":1,"addrs":{a}}}"#).as_bytes());
        assert_eq!(of(r#"["192.168.1.20","100.101.102.103"]"#), Some(ts));
        assert_eq!(of(r#"["100.101.102.103"]"#), Some(ts));
        for none in [
            "[]",
            r#"["192.168.1.20"]"#,
            r#"["203.0.113.7"]"#,
            r#"[7]"#,
            r#""100.101.102.103""#,
            r#"["1","2","3","4","100.101.102.103"]"#,
        ] {
            assert_eq!(of(none), None, "{none}");
        }
        assert_eq!(said_alt(b"{}"), None);
    }

    #[test]
    fn a_linked_bridge_learns_only_a_second_tailscale_address() {
        let ip = |s: &str| s.parse::<Ipv4Addr>().unwrap();
        let (lan, ts, ts2) = (ip("192.168.1.20"), ip("100.101.102.103"), ip("100.64.9.9"));
        // accepted: an empty second place filled, a second Tailscale address replaced
        assert_eq!(learn_alt(lan, None, Some(ts)), Some(ts));
        assert_eq!(learn_alt(lan, Some(ts2), Some(ts)), Some(ts));
        assert_eq!(learn_alt(ts2, None, Some(ts)), Some(ts), "the first stays");
        // refused: nothing said, nothing new, not a Tailscale address, a link's home address second
        assert_eq!(learn_alt(lan, None, None), None);
        assert_eq!(learn_alt(lan, Some(ts), Some(ts)), None);
        assert_eq!(learn_alt(ts, Some(lan), Some(ts)), None);
        assert_eq!(
            learn_alt(ts2, Some(lan), Some(ts)),
            None,
            "the first is never replaced"
        );
        for not in ["192.168.1.99", "10.0.0.2", "203.0.113.7", "127.0.0.1"] {
            assert_eq!(learn_alt(lan, None, Some(ip(not))), None, "{not}");
        }
        assert_eq!(learn_alt(lan, Some(ip("10.0.0.2")), Some(ts)), None);
    }

    #[test]
    fn a_list_over_tailscale_corrects_only_the_home_address() {
        let ip = |s: &str| s.parse::<Ipv4Addr>().unwrap();
        let (old, new, ts) = (
            ip("192.168.1.20"),
            ip("192.168.1.31"),
            ip("100.101.102.103"),
        );
        let ts2 = ip("100.64.9.9");
        // accepted: the stored home address replaced in its place, first or second
        assert_eq!(
            learn_home(old, Some(ts), ts, Some(new)),
            Some((new, Some(ts)))
        );
        assert_eq!(
            learn_home(ts, Some(old), ts, Some(new)),
            Some((ts, Some(new)))
        );
        // no home address stored: none is learnt, so none is asked with the key
        assert_eq!(learn_home(ts, None, ts, Some(new)), None);
        // refused: nothing said, nothing new
        assert_eq!(learn_home(old, Some(ts), ts, None), None);
        assert_eq!(learn_home(old, Some(ts), ts, Some(old)), None);
        assert_eq!(learn_home(ts, Some(old), ts, Some(old)), None);
        // a list from the home address itself, also with a second home address the owner gave
        assert_eq!(learn_home(old, Some(ts), old, Some(new)), None);
        assert_eq!(learn_home(old, Some(ip("10.0.0.2")), old, Some(new)), None);
        // not from an address stored for it, and two Tailscale addresses keep their places
        assert_eq!(learn_home(old, Some(ts), ts2, Some(new)), None);
        assert_eq!(learn_home(ts, Some(ts2), ts, Some(new)), None);
        assert_eq!(learn_home(ts2, Some(ts), ts, Some(new)), None);
        for not in ["100.64.0.7", "203.0.113.7", "127.0.0.1", "169.254.1.1"] {
            assert_eq!(learn_home(old, Some(ts), ts, Some(ip(not))), None, "{not}");
        }
    }

    #[test]
    fn what_a_list_says_about_its_bridge() {
        let home: Ipv4Addr = "192.168.1.20".parse().unwrap();
        let of = |a: &str| said_home(format!(r#"{{"v":1,"addrs":{a}}}"#).as_bytes());
        assert_eq!(of(r#"["100.101.102.103","192.168.1.20"]"#), Some(home));
        for none in [
            "[]",
            r#"["100.101.102.103"]"#,
            r#"["203.0.113.7","127.0.0.1"]"#,
            r#"["desk.example"]"#,
            r#"["1","2","3","4","192.168.1.20"]"#,
        ] {
            assert_eq!(of(none), None, "{none}");
        }
        assert_eq!(said_home(b"{}"), None);
        let bid = |b: &str| said_bid(format!(r#"{{"v":1,"bid":{b}}}"#).as_bytes());
        assert_eq!(
            bid(r#""0123456789abcdef""#),
            Some("0123456789abcdef".into())
        );
        for none in [r#""0123456789ABCDEF""#, r#""0123""#, "7", "null"] {
            assert_eq!(bid(none), None, "{none}");
        }
        assert_eq!(said_bid(b"nope"), None);
    }

    #[test]
    fn a_home_address_is_asked_only_on_a_network_this_machine_shares() {
        let ip = |s: &str| s.parse::<Ipv4Addr>().unwrap();
        let mine = ip("192.168.1.5");
        let nets = [Net {
            ip: mine,
            mask: ip("255.255.255.0"),
        }];
        let from = |s: &str| Some(IpAddr::V4(ip(s)));
        let to = ip("192.168.1.31");
        assert_eq!(via_home(from("192.168.1.5"), &nets, to), Some(mine));
        assert_eq!(via_home(from("10.13.7.9"), &nets, to), None, "a VPN's way");
        assert_eq!(via_home(None, &nets, to), None);
        assert_eq!(
            via_home(from("192.168.1.5"), &nets, ip("192.168.2.31")),
            None,
            "another network, through a gateway"
        );
        assert_eq!(via_home(from("192.168.1.5"), &nets, mine), None, "itself");
        assert_eq!(via_home(from("192.168.1.5"), &[], to), None);
        // a VPN's /24 inside the office's /16, whichever is listed first
        let net = |i: &str, m: &str| Net {
            ip: i.parse().unwrap(),
            mask: m.parse().unwrap(),
        };
        let wg = net("10.8.1.2", "255.255.255.0");
        let eth = net("10.8.0.1", "255.255.0.0");
        let to = "10.8.1.33".parse().unwrap();
        for nets in [[wg, eth], [eth, wg]] {
            assert_eq!(via_home(from("10.8.1.2"), &nets, to), Some(wg.ip));
            assert_eq!(via_home(from("10.8.0.1"), &nets, to), Some(eth.ip));
            assert_eq!(via_home(from("10.8.0.1"), &nets, wg.ip), None, "itself");
        }
    }

    #[tokio::test]
    async fn a_moved_home_address_is_kept_only_after_that_bridge_answered_there() {
        let p = server(hostile).await;
        let ip = |s: &str| s.parse::<Ipv4Addr>().unwrap();
        let (old, new, ts) = (
            ip("192.168.1.20"),
            ip("192.168.1.31"),
            ip("100.101.102.103"),
        );
        let me = ip("192.168.1.5");
        let r = Remote {
            ip: old,
            alt: Some(ts),
            ..at(p, KEY)
        };
        let shared = |_| Some(me);
        // the new address stands in for the in-process server (TestLoopback reaches only 127.0.0.1)
        let at_port = |port: u16, key: &'static str| {
            move |a: Ipv4Addr, from: Ipv4Addr| async move {
                assert_eq!((a, from), (new, me), "only there, from the home network");
                fetch_list(Scope::TestLoopback, &at(port, key), None, LIST_TIMEOUT).await
            }
        };
        assert_eq!(
            confirm_home(&r, ts, Some(new), shared, at_port(p, KEY)).await,
            Some((new, Some(ts)))
        );
        let other = "00000000000000000000000000000000";
        for (key, why) in [
            (other, "a bridge that refuses the key"),
            (MOVED, "an answer that is not a list"),
        ] {
            let got = confirm_home(&r, ts, Some(new), shared, at_port(p, key)).await;
            assert_eq!(got, None, "{why}");
        }
        let asked = std::cell::Cell::new(0);
        let count = |_: Ipv4Addr, _: Ipv4Addr| {
            asked.set(asked.get() + 1);
            async { Ok(br#"{"v":1,"torrents":[]}"#.to_vec()) }
        };
        // not on a shared network, or nothing new: nothing is even asked
        let elsewhere = |_| None;
        assert_eq!(
            confirm_home(&r, ts, Some(new), elsewhere, count).await,
            None
        );
        assert_eq!(confirm_home(&r, ts, Some(old), shared, count).await, None);
        assert_eq!(confirm_home(&r, old, Some(new), shared, count).await, None);
        // a link with a Tailscale address only: its key goes to no home address, shared network or not
        let only_ts = Remote {
            ip: ts,
            alt: None,
            ..r.clone()
        };
        let got = confirm_home(&only_ts, ts, Some(new), shared, count).await;
        assert_eq!(got, None);
        assert_eq!(asked.get(), 0);
    }

    #[test]
    fn a_moved_address_and_an_id_are_stored_only_for_the_link_that_said_them() {
        let ip = |s: &str| s.parse::<Ipv4Addr>().unwrap();
        let (old, new, ts) = (
            ip("192.168.1.20"),
            ip("192.168.1.31"),
            ip("100.101.102.103"),
        );
        const BID: &str = "0123456789abcdef";
        let mut link = n("192.168.1.20", KEY);
        link.alt = Some(ts);
        let mut r = Remotes::default();
        r.put(&link, "desk-pc", "a1b2c3d4".into(), 9).unwrap();
        let (was, next) = ((old, Some(ts)), (new, Some(ts)));
        assert!(!r.learn_home("a1b2c3d4", MOVED, was, next), "another key");
        assert!(!r.learn_home("ffffffff", KEY, was, next), "another bridge");
        let stale = (old, None);
        assert!(
            !r.learn_home("a1b2c3d4", KEY, stale, next),
            "stale snapshot"
        );
        assert_eq!((r.list[0].ip, r.list[0].alt), was, "nothing changed");
        assert!(r.learn_home("a1b2c3d4", KEY, was, next));
        assert_eq!((r.list[0].ip, r.list[0].alt), next);

        assert!(!r.learn_bid("a1b2c3d4", MOVED, BID), "another key");
        assert!(!r.learn_bid("a1b2c3d4", KEY, "nope"));
        assert!(r.learn_bid("a1b2c3d4", KEY, BID));
        assert!(!r.learn_bid("a1b2c3d4", KEY, BID), "already known");
        assert_eq!(Remotes::parse_file(&r.file_bytes()).unwrap(), r);
        // the page is not told, and a file with a bad one is refused
        assert!(!r.to_json(|_| None).to_string().contains(BID));
        let file = String::from_utf8(r.file_bytes()).unwrap();
        assert!(Remotes::parse_file(file.replace(BID, "nope").as_bytes()).is_err());
        // the same link again keeps the id
        r.put(&link, "desk-pc", "x".into(), 10).unwrap();
        assert_eq!(r.list[0].bid.as_deref(), Some(BID));
    }

    #[test]
    fn following_an_address_is_rare() {
        let ip = |s: &str| s.parse::<Ipv4Addr>().unwrap();
        let mut f = Follow::default();
        let (a, b) = (ip("192.168.1.31"), ip("192.168.1.32"));
        assert!(f.home(0, a) && f.home(0, b));
        assert!(!f.home(599_999, a));
        assert!(f.home(600_000, a));
        let many = (0..40u8).filter(|i| f.home(700_000, Ipv4Addr::new(10, 0, 0, *i)));
        assert_eq!(many.count(), 15, "16 in ten minutes, one just before");
        assert!(f.search(0) && !f.search(299_999) && f.search(300_000));
    }

    #[test]
    fn a_links_key_goes_once_to_an_address_that_did_not_answer() {
        let ip = |i: u8| Ipv4Addr::new(192, 168, 1, i);
        let mut f = Follow::default();
        const LATER: u64 = 600_000;
        assert!(f.link_home(0, "a1b2c3d4", ip(31)));
        assert!(!f.link_home(LATER, "a1b2c3d4", ip(31)), "it did not answer");
        assert!(!f.link_home(100 * LATER, "a1b2c3d4", ip(31)));
        // another address, and the same one for another link, are asked
        assert!(f.link_home(100 * LATER, "a1b2c3d4", ip(32)));
        assert!(f.link_home(100 * LATER, "ffffffff", ip(31)));
        // one that answered may be asked again, after the usual wait
        f.proven("a1b2c3d4", ip(32));
        assert!(!f.link_home(100 * LATER + 1, "a1b2c3d4", ip(32)));
        assert!(f.link_home(102 * LATER, "a1b2c3d4", ip(32)));
        // held back by the wait: not counted as one that did not answer
        assert!(f.home(200 * LATER, ip(40)));
        assert!(!f.link_home(200 * LATER, "a1b2c3d4", ip(40)));
        assert!(f.link_home(201 * LATER, "a1b2c3d4", ip(40)));
        let more =
            (50..90u8).filter(|i| f.link_home(u64::from(*i) * 10 * LATER, "a1b2c3d4", ip(*i)));
        assert_eq!(more.count(), UNPROVEN_PER_LINK - 3, "31, 32 and 40 before");
        assert!(
            f.link_home(1000 * LATER, "ffffffff", ip(99)),
            "each link its own"
        );
    }

    #[test]
    fn a_learned_address_is_asked_only_over_tailscale() {
        let mine = Some("100.70.0.1".parse::<Ipv4Addr>().unwrap());
        let from = |s: &str| Some(s.parse::<IpAddr>().unwrap());
        assert!(via_tailscale(from("100.70.0.1"), mine));
        assert!(
            !via_tailscale(from("192.168.1.5"), mine),
            "the carrier's way"
        );
        assert!(!via_tailscale(from("10.13.7.9"), mine), "a VPN's way");
        assert!(!via_tailscale(None, mine));
        assert!(
            !via_tailscale(from("100.70.0.1"), None),
            "no Tailscale here"
        );
    }

    #[tokio::test]
    async fn a_learned_address_is_kept_only_after_it_answered_as_that_bridge() {
        let p = server(hostile).await;
        let ts: Ipv4Addr = "100.101.102.103".parse().unwrap();
        let mine: Ipv4Addr = "100.70.0.1".parse().unwrap();
        let r = Remote {
            ip: "192.168.1.20".parse().unwrap(),
            ..at(p, KEY)
        };
        let tailnet = |_| Some(IpAddr::V4(mine));
        // the learned address stands in for the in-process server (TestLoopback reaches only 127.0.0.1)
        let at_port = |port: u16, key: &'static str| {
            move |_a: Ipv4Addr, from: Ipv4Addr| async move {
                assert_eq!(from, mine, "asked from this machine's Tailscale address");
                fetch_list(Scope::TestLoopback, &at(port, key), None, LIST_TIMEOUT).await
            }
        };
        let asked = std::cell::Cell::new(0);
        let count = |_a: Ipv4Addr, _from: Ipv4Addr| {
            asked.set(asked.get() + 1);
            async { Ok(br#"{"v":1,"torrents":[]}"#.to_vec()) }
        };
        assert_eq!(
            confirm_alt(&r, Some(ts), tailnet, Some(mine), at_port(p, KEY)).await,
            Some(ts),
            "it answered there with the same key"
        );
        let closed = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        assert_eq!(
            confirm_alt(&r, Some(ts), tailnet, Some(mine), at_port(closed, KEY)).await,
            None,
            "another tailnet address that does not answer"
        );
        assert_eq!(
            confirm_alt(&r, Some(ts), tailnet, Some(mine), at_port(p, MOVED)).await,
            None,
            "an answer that is not a list"
        );
        let other = "00000000000000000000000000000000";
        assert_eq!(
            confirm_alt(&r, Some(ts), tailnet, Some(mine), at_port(p, other)).await,
            None,
            "a bridge that refuses the key"
        );
        // not over Tailscale, or no Tailscale here: nothing is even asked
        let carrier = |_| Some(IpAddr::V4("192.168.1.5".parse().unwrap()));
        assert_eq!(
            confirm_alt(&r, Some(ts), carrier, Some(mine), count).await,
            None
        );
        assert_eq!(confirm_alt(&r, Some(ts), tailnet, None, count).await, None);
        // nothing new to learn: nothing asked
        let known = Remote {
            alt: Some(ts),
            ..r.clone()
        };
        assert_eq!(
            confirm_alt(&known, Some(ts), tailnet, Some(mine), count).await,
            None
        );
        assert_eq!(asked.get(), 0);
    }

    #[tokio::test]
    async fn a_list_asked_from_an_address_goes_from_it_or_not_at_all() {
        let p = server(hostile).await;
        let r = at(p, KEY);
        let lo: Ipv4Addr = "127.0.0.1".parse().unwrap();
        let ok = fetch_list_from(Scope::TestLoopback, &r, None, LIST_TIMEOUT, Some(lo)).await;
        assert!(ok.is_ok(), "from an address this machine holds: {ok:?}");
        // an address this machine does not hold (as a Tailscale address that went away): no request at all
        let gone: Ipv4Addr = "100.99.98.97".parse().unwrap();
        assert_eq!(
            fetch_list_from(Scope::TestLoopback, &r, None, LIST_TIMEOUT, Some(gone)).await,
            Err(RelayErr::Unreachable)
        );
    }

    #[test]
    fn a_learned_address_goes_second_and_never_over_a_newer_link() {
        let ts: Ipv4Addr = "100.101.102.103".parse().unwrap();
        let ts_new: Ipv4Addr = "100.64.9.9".parse().unwrap();
        let lan: Ipv4Addr = "192.168.1.20".parse().unwrap();
        let mut r = Remotes::default();
        r.put(&n("192.168.1.20", KEY), "desk-pc", "a1b2c3d4".into(), 9)
            .unwrap();
        let was = (lan, None);
        assert!(!r.learn("a1b2c3d4", MOVED, was, ts), "another key");
        assert!(!r.learn("ffffffff", KEY, was, ts), "another bridge");
        assert!(
            !r.learn("a1b2c3d4", KEY, was, lan),
            "not a Tailscale address"
        );
        assert!(r.learn("a1b2c3d4", KEY, was, ts));
        assert_eq!(
            (r.list[0].ip, r.list[0].alt),
            (lan, Some(ts)),
            "first untouched"
        );
        assert!(
            !r.learn("a1b2c3d4", KEY, (lan, Some(ts)), ts),
            "already known"
        );
        assert_eq!(Remotes::parse_file(&r.file_bytes()).unwrap(), r);
        // the link was re-added with a newer address while an old list was being read
        let mut newer = n("192.168.1.20", KEY);
        newer.alt = Some(ts_new);
        r.put(&newer, "desk-pc", "x".into(), 10).unwrap();
        assert!(
            !r.learn("a1b2c3d4", KEY, (lan, Some(ts)), ts),
            "stale snapshot"
        );
        assert!(!r.learn("a1b2c3d4", KEY, was, ts), "stale snapshot");
        assert_eq!(r.list[0].alt, Some(ts_new));
        // a Tailscale-only link: its first address stays, the second is filled
        let mut t = Remotes::default();
        t.put(&n("100.64.9.9", KEY), "cabin", "b2c3d4e5".into(), 9)
            .unwrap();
        assert!(t.learn("b2c3d4e5", KEY, (ts_new, None), ts));
        assert_eq!((t.list[0].ip, t.list[0].alt), (ts_new, Some(ts)));
    }
}
