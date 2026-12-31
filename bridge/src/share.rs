//! Sharing this bridge's list with other bridges on the home network (the host side).
//!
//! Off by default. While sharing is on (`--share`, or the owner's `PUT /share`, saved in
//! `share.json`), a second listener, the share listener, binds every interface on its own port. Its
//! router holds exactly seven routes. `GET`/`HEAD /guest/{key}/list` (a link) needs a live share key
//! (128 bits from the OS RNG, at most 8, revocable), an IPv4-literal `Host` with the share port, a
//! private, CGNAT or loopback peer and no `Origin`; no CORS headers are ever sent. `POST /knock` (a
//! bridge nearby asks for access) and `GET`/`HEAD /pair/{pid}/list` (an allowed one reads the list,
//! sealed) are in `nearby.rs`; their request checks are here. A list is metadata only, from the
//! bridge's own index: info-hashes, names, magnets, file paths and lengths; a guest that opens an
//! item fetches it from the swarm itself. The last two, `GET /pair/{pid}/have|piece/...`, lend whole
//! verified pieces to a pair the owner lets stream (`relay_host.rs`); a link's guest never gets
//! torrent data. A play link (`playlink.rs`) is another kind: its key is never sent, `/guest` never
//! takes it, and it makes one pair through `/knock`. Every connection is closed `relay_host::CONN_DEADLINE` after it was accepted, and a
//! peer address holds at most `CONNS_PER_PEER` at once (`Conns`). The decisions are the pure
//! functions below; the routes in `api.rs` carry them out.

use crate::netguard::v4_private;
use crate::playlink::{Mark, Now, Play, MAX_PLAYS};
use axum::http::{Method, StatusCode};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    path::Path,
};

pub const MAX_LINKS: usize = 8;
/// The port tried first when sharing is turned on and no port was saved.
pub const DEFAULT_PORT: u16 = 6683;
/// Guest list answers in flight at once.
pub const MAX_GUEST_IN_FLIGHT: usize = 16;
/// A list larger than this leaves out its oldest torrents (and says `truncated`).
pub const LIST_MAX_BYTES: usize = 16 * 1024 * 1024;
pub const FILE: &str = "share.json";
const VERSION: u64 = 1;
/// The only routes of the share listener (also used by the router-shape test).
pub const GUEST_LIST: &str = "/guest/{key}/list";
pub const KNOCK: &str = "/knock";
pub const PAIR_LIST: &str = "/pair/{pid}/list";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Link {
    pub id: String,
    pub key: String,
    pub made: u64,
}

/// What `share.json` holds: values the bridge made itself (a flag, a port, keys).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Shares {
    pub on: bool,
    pub port: Option<u16>,
    pub links: Vec<Link>,
    /// The owner turned sharing on without a link: none is made by itself, also not at a later start.
    pub no_link: bool,
    /// Links that may also play (`playlink.rs`): a list of their own, which a bridge before 0.10 does not
    /// read and drops on its next save.
    pub plays: Vec<Play>,
    /// A play link ended by its key in the clear, and the file does not say so yet (`burn`). Never saved.
    pub unsaved: bool,
}

/// Last guest request per link in this run (memory only).
#[derive(Clone, Debug, Default)]
pub struct Usage(HashMap<String, (u64, IpAddr)>);

impl Usage {
    pub fn note(&mut self, id: &str, now: u64, from: IpAddr) {
        self.0.insert(id.to_string(), (now, from));
    }
    pub fn of(&self, id: &str) -> Option<(u64, IpAddr)> {
        self.0.get(id).copied()
    }
}

/// What `PUT /share` asks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ask {
    pub on: bool,
    /// 0.10; absent is false: a page that does not know of it.
    pub wait: bool,
    /// May a first link be made? 0.11; absent is true, as before.
    pub link: bool,
}

pub fn parse_ask(body: &[u8]) -> Option<Ask> {
    let v = serde_json::from_slice::<Value>(body).ok()?;
    let flag = |k: &str, absent: bool| v.get(k).map_or(Some(absent), Value::as_bool);
    Some(Ask {
        on: v.get("on")?.as_bool()?,
        wait: flag("wait", false)?,
        link: flag("link", true)?,
    })
}

/// 32 lowercase hex characters (a share key).
pub fn key_ok(s: &str) -> bool {
    crate::tickets::id_ok(s)
}

/// `k` + 7 lowercase hex.
pub fn link_id_ok(s: &str) -> bool {
    s.len() == 8
        && s.starts_with('k')
        && s[1..]
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

impl Shares {
    /// The link a key belongs to, only while sharing is on. Unknown, revoked, malformed and
    /// "sharing is off" all look the same: `None`.
    pub fn check(&self, key: &str) -> Option<&str> {
        if !self.on || !key_ok(key) {
            return None;
        }
        self.links
            .iter()
            .find(|l| l.key == key)
            .map(|l| l.id.as_str())
    }

    /// What a request to share says about the first link, before `on` is set. Only one that turns sharing on from off
    /// takes the owner's "none" back: while it is on or waits, a request without the field is an older page's.
    pub fn ask_link(&mut self, link: bool) {
        self.no_link = !link || (self.on && self.no_link);
    }

    /// Sharing is open at `port`: on from now on. The first link is made here (`make`: its id and key) if there is
    /// none, unless the owner wanted none. `link`: what a request says about it now (`ask_link`), `None` at a start.
    pub fn opened(
        &mut self,
        port: u16,
        link: Option<bool>,
        now: u64,
        make: impl FnOnce() -> Result<(String, String), String>,
    ) -> Result<(), String> {
        if let Some(l) = link {
            self.ask_link(l);
        }
        (self.on, self.port) = (true, Some(port));
        if self.links.is_empty() && !self.no_link {
            let (id, key) = make()?;
            let _ = self.add_link(id, key, now);
        }
        Ok(())
    }

    /// A new link; `Err` at `MAX_LINKS`.
    pub fn add_link(&mut self, id: String, key: String, now: u64) -> Result<(), ()> {
        if self.links.len() >= MAX_LINKS {
            return Err(());
        }
        self.links.push(Link { id, key, made: now });
        Ok(())
    }

    pub fn revoke(&mut self, id: &str) {
        self.links.retain(|l| l.id != id);
        self.plays.retain(|p| p.id != id);
    }

    /// A new play link. One that is over makes room for it, the oldest first, but never one whose pair
    /// is still there (`paired`, by the link's id): revoking it is how the owner takes that pair away.
    /// `Err` with `MAX_PLAYS` that are open or paired.
    pub fn add_play(
        &mut self,
        id: String,
        key: String,
        stream: bool,
        now: Now,
        paired: impl Fn(&str) -> bool,
    ) -> Result<(), ()> {
        self.settle(now);
        if self.plays.len() >= MAX_PLAYS {
            let over = |p: &Play| p.stands(now) != "open" && !paired(&p.id);
            let i = self.plays.iter().position(over).ok_or(())?;
            self.plays.remove(i);
        }
        self.plays.push(Play {
            stream,
            ..Play::new(id, key, now)
        });
        Ok(())
    }

    /// Play links whose time is over stay over, whatever the clock says later. Before each look at them.
    pub fn settle(&mut self, now: Now) {
        self.plays.iter_mut().for_each(|p| p.settle(now));
    }

    /// One device claims the play link `id`: once, while it is open. -> false: it cannot be claimed
    pub fn spend(&mut self, id: &str, now: Now) -> bool {
        self.settle(now);
        let open = |p: &&mut Play| p.id == id && p.stands(now) == "open";
        match self.plays.iter_mut().find(open) {
            Some(p) => {
                (p.mark, p.until) = (Mark::Used, 0);
                true
            }
            None => false,
        }
    }

    /// A request named this play key in the clear: nobody can claim it any more. A used one stays used.
    /// -> whether the file is to be written: it changed, or an earlier such change is not on the disk yet
    pub fn burn(&mut self, key: &str) -> bool {
        match self.plays.iter_mut().find(|p| p.key == key) {
            Some(p) if p.mark == Mark::Fresh => {
                (p.mark, p.until) = (Mark::Void, 0);
                self.unsaved = true;
                true
            }
            Some(p) => p.mark == Mark::Void && self.unsaved,
            None => false,
        }
    }

    pub fn file_bytes(&self) -> Vec<u8> {
        let links: Vec<Value> = self
            .links
            .iter()
            .map(|l| json!({ "id": l.id, "key": l.key, "made": l.made }))
            .collect();
        let plays: Vec<Value> = self.plays.iter().map(Play::file_json).collect();
        serde_json::to_vec_pretty(
            &json!({ "v": VERSION, "on": self.on, "port": self.port, "links": links,
                     "noLink": self.no_link, "plays": plays }),
        )
        .unwrap_or_default()
    }

    /// Read back a file this module wrote. Anything else is an error (the caller sets it aside).
    pub fn parse_file(bytes: &[u8]) -> Result<Shares, String> {
        let v: Value = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
        if v.get("v") != Some(&Value::from(VERSION)) {
            return Err("written by another version".into());
        }
        let on = v
            .get("on")
            .and_then(Value::as_bool)
            .ok_or("on must be true or false")?;
        let port = match v.get("port") {
            None | Some(Value::Null) => None,
            Some(p) => Some(
                p.as_u64()
                    .filter(|p| (1024..=65535).contains(p))
                    .ok_or("bad port")? as u16,
            ),
        };
        // not in a file from before 0.11
        let no_link = match v.get("noLink") {
            None => false,
            Some(n) => n.as_bool().ok_or("noLink must be true or false")?,
        };
        let mut s = Shares {
            on,
            port,
            links: vec![],
            no_link,
            plays: vec![],
            unsaved: false,
        };
        for l in v
            .get("links")
            .and_then(Value::as_array)
            .ok_or("links must be a list")?
        {
            let id = l.get("id").and_then(Value::as_str).unwrap_or("");
            let key = l.get("key").and_then(Value::as_str).unwrap_or("");
            let made = l.get("made").and_then(Value::as_u64).ok_or("bad link")?;
            if !link_id_ok(id) || !key_ok(key) || s.links.iter().any(|x| x.id == id) {
                return Err("bad link".into());
            }
            s.add_link(id.into(), key.into(), made)
                .map_err(|_| "too many links")?;
        }
        let plays = match v.get("plays") {
            None => &[][..],
            Some(p) => p.as_array().ok_or("plays must be a list")?,
        };
        for p in plays {
            let p = Play::parse(p).ok_or("bad link")?;
            let twice = s.links.iter().any(|x| x.id == p.id)
                || s.plays.iter().any(|x| x.id == p.id || x.key == p.key);
            if twice || s.plays.len() >= MAX_PLAYS {
                return Err("bad link".into());
            }
            s.plays.push(p);
        }
        Ok(s)
    }

    /// The `GET /share` answer.
    pub fn to_json(&self, f: ShareFacts, usage: &Usage) -> Value {
        if !f.available {
            return json!({ "available": false, "on": false, "wanted": false, "waiting": null,
                           "port": null, "addr": null, "tailscale": null, "vpn": false, "vpnAddr": null, "addrVpn": false, "site": f.site, "name": f.name,
                           "torrents": 0, "links": [], "plays": [], "pin": null });
        }
        let links: Vec<Value> = self
            .links
            .iter()
            .map(|l| {
                let u = usage.of(&l.id);
                json!({ "id": l.id, "key": l.key, "made": l.made,
                        "used": u.map(|x| x.0), "from": u.map(|x| x.1.to_string()) })
            })
            .collect();
        let plays: Vec<Value> = self.plays.iter().map(|p| p.to_json(f.now, f.own)).collect();
        json!({ "available": true, "on": f.listening.is_some(), "wanted": f.wanted,
                "waiting": f.waiting, "port": f.listening.or(self.port),
                "addr": f.addr, "tailscale": f.tailscale, "vpn": f.vpn, "vpnAddr": f.vpn_addr, "addrVpn": f.addr_vpn,
                "site": f.site, "name": f.name,
                "torrents": f.torrents, "links": links, "plays": plays, "pin": f.pin })
    }

    /// The `/state` summary.
    pub fn state_json(&self, available: bool, listening: Option<u16>) -> Value {
        json!({ "available": available, "on": available && listening.is_some(),
                "port": listening, "links": if available { self.links.len() } else { 0 } })
    }
}

#[derive(Default)]
pub struct ShareFacts {
    pub available: bool,
    pub listening: Option<u16>,
    /// The owner turned it on, open or not.
    pub wanted: bool,
    /// Why it cannot be used now (`steady::Steady::waiting`).
    pub waiting: Option<&'static str>,
    pub addr: Option<String>,
    /// This machine's Tailscale address (`nearby::tailscale_ip`).
    pub tailscale: Option<String>,
    /// A VPN seems to have the default route (`nearby::vpn_on`).
    pub vpn: bool,
    /// This machine's address there (`nearby::vpn_addr`).
    pub vpn_addr: Option<String>,
    /// `addr` itself is one on a VPN (`nearby::on_vpn`): there is no home network.
    pub addr_vpn: bool,
    /// The page's address, for links that open the hosted page.
    pub site: String,
    /// The name other bridges see.
    pub name: String,
    pub torrents: usize,
    /// Which bridge a play link made in this run is from (`playlink::pin_of`).
    pub pin: Option<String>,
    /// For the play links' age.
    pub now: Now,
    /// The page that asks runs on this computer: only it is given a play link's key.
    pub own: bool,
}

/// Is this peer this computer itself (loopback)? A play key goes no other way over the owner's
/// listener, which `--lan` opens to the network in the clear.
pub fn same_machine(peer: SocketAddr) -> bool {
    peer.ip().to_canonical().is_loopback()
}

/// `k` + 7 hex from the OS RNG.
pub fn new_link() -> Result<(String, String), String> {
    let key = crate::tickets::new_id()?;
    let id = crate::tickets::new_id()?;
    Ok((format!("k{}", &id[..7]), key))
}

/// Which port to bind: the saved one (never silently changed, since links carry it), else the
/// default, else one the OS picks. `Ok(port)` or `Err(message)`; `bind` tries one port.
pub fn pick_port(saved: Option<u16>, mut bind: impl FnMut(u16) -> bool) -> Result<u16, String> {
    if let Some(p) = saved {
        return if bind(p) {
            Ok(p)
        } else {
            Err(format!("port {p} is in use"))
        };
    }
    if bind(DEFAULT_PORT) {
        return Ok(DEFAULT_PORT);
    }
    if bind(0) {
        return Ok(0);
    }
    Err("no port could be opened".into())
}

/// Shared address space (RFC 6598, `100.64.0.0/10`): carrier-grade NAT, and the addresses
/// Tailscale gives each machine.
pub fn v4_cgnat(ip: std::net::Ipv4Addr) -> bool {
    let o = ip.octets();
    o[0] == 100 && (o[1] & 0xc0) == 64
}

/// Who may ask for the list: a private (RFC 1918), CGNAT/Tailscale (`100.64.0.0/10`) or loopback
/// peer, also as an IPv4-mapped IPv6 address. Never a public address or other IPv6.
pub fn guest_peer_ok(peer: SocketAddr) -> bool {
    let v4 = match peer.ip() {
        IpAddr::V4(v4) => Some(v4),
        IpAddr::V6(v6) => v6.to_ipv4_mapped(),
    };
    crate::tickets::peer_ok(peer) || v4.is_some_and(v4_cgnat)
}

/// `Host` of a guest request: an IPv4 literal with the share port. Never a name (DNS
/// rebinding), not even `localhost`.
pub fn guest_host_ok(host: &str, port: u16) -> bool {
    crate::tickets::stream_host_ok(host, port)
}

/// Does sharing start with the bridge? `--share` always turns it on (a start flag wins over the
/// file); without it, whatever `share.json` last said. The page can still turn it off for this run.
pub fn start_on(flag: bool, saved_on: bool) -> bool {
    flag || saved_on
}

/// The share listener's checks, in order, before the key: method, `Host`, peer, `Origin`.
/// A browser sends `Origin` on every `fetch`/XHR it lets a page read, so no web page can read these
/// answers. A no-cors `GET` (an `<img>` or `<script>` tag) arrives without one; it gets an opaque
/// answer, and only with a live key, so the key is what keeps a page that has none out.
pub fn guest_request_ok(
    method: &Method,
    host: &str,
    port: u16,
    peer: SocketAddr,
    origin: Option<&[u8]>,
) -> Result<(), StatusCode> {
    if method != Method::GET && method != Method::HEAD {
        return Err(StatusCode::METHOD_NOT_ALLOWED);
    }
    if !guest_host_ok(host, port) || !guest_peer_ok(peer) || origin.is_some() {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(())
}

/// Who may knock: a private (RFC 1918) address on one of this machine's own home networks. Never
/// CGNAT/Tailscale (asking happens at home only), never this machine (loopback only in tests).
pub fn knock_peer_ok(peer: SocketAddr, nets: &[crate::nearby::Net]) -> bool {
    match peer.ip() {
        IpAddr::V4(v4) => {
            (v4_private(v4) && crate::nearby::on_link(nets, v4).is_some())
                || (cfg!(test) && v4.is_loopback())
        }
        IpAddr::V6(_) => false,
    }
}

/// Both ends of a connection of the share listener: who asks, and at which of this machine's addresses.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ends {
    pub peer: SocketAddr,
    pub local: SocketAddr,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Way {
    Home,
    /// Over this machine's own Tailscale: for a play link's claim only.
    Tailnet,
}

/// How a knock came in, or `None` for one nobody answers: from a home network (`knock_peer_ok`), or from
/// `100.64.0.0/10` to this machine's own Tailscale address (`nearby::tailscale_ip`). Another address of that
/// range at any other address of ours is a customer of the same carrier, not a machine of the owner's.
pub fn knock_way(
    at: Ends,
    nets: &[crate::nearby::Net],
    tailscale: Option<std::net::Ipv4Addr>,
) -> Option<Way> {
    if knock_peer_ok(at.peer, nets) {
        return Some(Way::Home);
    }
    let (IpAddr::V4(peer), Some(mine)) = (at.peer.ip(), tailscale) else {
        return None;
    };
    let own_end = v4_cgnat(mine) && at.local.ip() == IpAddr::V4(mine);
    (own_end && v4_cgnat(peer) && peer != mine).then_some(Way::Tailnet)
}

/// `POST /knock`, in order: method, `Host`, `way` (`knock_way`), no `Origin` (browsers send one on every
/// cross-origin POST, so no page can knock), and exactly JSON.
pub fn knock_request_ok(
    method: &Method,
    (host, port): (&str, u16),
    way: Option<Way>,
    origin: Option<&[u8]>,
    content_type: Option<&[u8]>,
) -> Result<(), StatusCode> {
    if method != Method::POST {
        return Err(StatusCode::METHOD_NOT_ALLOWED);
    }
    if !guest_host_ok(host, port) || way.is_none() || origin.is_some() {
        return Err(StatusCode::FORBIDDEN);
    }
    if content_type != Some(b"application/json") {
        return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }
    Ok(())
}

/// `GET`/`HEAD /pair/{pid}/list`: the checks of a guest request, then the id's shape. The MAC is
/// checked with the pair (`Nearby::check_pair`).
pub fn pair_request_ok(
    method: &Method,
    (host, port): (&str, u16),
    peer: SocketAddr,
    origin: Option<&[u8]>,
    pid: &str,
) -> Result<(), StatusCode> {
    guest_request_ok(method, host, port, peer, origin)?;
    if !crate::nearby::pid_ok(pid) {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok(())
}

pub struct ListFile {
    pub path: String,
    pub length: u64,
}

pub struct ListTorrent {
    pub info_hash: String,
    pub name: String,
    pub magnet: String,
    pub added: u64,
    pub files: Vec<ListFile>,
}

impl ListTorrent {
    /// A torrent of the index as others see it: its magnet with the shareable trackers only
    /// (`TorrentEntry::public_magnet`), never the original list, and no local detail.
    pub fn from_entry(info_hash: &str, e: &crate::cache::TorrentEntry) -> Self {
        ListTorrent {
            info_hash: info_hash.to_string(),
            name: e.name.clone(),
            magnet: e.public_magnet(info_hash),
            added: e.added,
            files: e
                .files
                .iter()
                .map(|f| ListFile {
                    path: f.path.clone(),
                    length: f.length,
                })
                .collect(),
        }
    }
}

/// Characters that draw nothing or turn the text around: with them one name can look like another.
fn hidden_char(c: char) -> bool {
    matches!(c,
        '\u{ad}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{180e}' | '\u{3164}' | '\u{feff}' | '\u{ffa0}'
        | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}'
        | '\u{e0000}'..='\u{e007f}')
}

/// A computer's name: control, zero-width and text-direction characters removed, at most 32
/// characters.
pub fn clean_name(s: &str) -> String {
    clean_text(s, 32)
}

/// The same for any text of a stranger's, at most `max` characters.
pub fn clean_text(s: &str, max: usize) -> String {
    s.chars()
        .filter(|c| !c.is_control() && !hidden_char(*c))
        .take(max)
        .collect::<String>()
        .trim()
        .to_string()
}

/// The name to show for this computer out of what the system calls it: `localhost` says nothing, and
/// macOS adds `.local`.
pub fn usable_name(s: &str) -> String {
    let n = clean_name(s.trim().trim_end_matches(".local"));
    if n.eq_ignore_ascii_case("localhost") {
        String::new()
    } else {
        n
    }
}

/// `COMPUTERNAME` or `HOSTNAME`, else what the system says (a login start has neither on macOS and
/// Linux). Empty when nothing usable is known.
pub fn host_name() -> String {
    ["COMPUTERNAME", "HOSTNAME"]
        .into_iter()
        .filter_map(|k| std::env::var(k).ok())
        .chain(system_name())
        .map(|n| usable_name(&n))
        .find(|n| !n.is_empty())
        .unwrap_or_default()
}

#[cfg(unix)]
fn system_name() -> Option<String> {
    let mut b = [0u8; 256];
    // SAFETY: gethostname writes at most `len` bytes into the buffer it is given.
    let r = unsafe { libc::gethostname(b.as_mut_ptr().cast(), b.len() - 1) };
    let end = b.iter().position(|c| *c == 0)?;
    (r == 0).then(|| String::from_utf8_lossy(&b[..end]).into_owned())
}

#[cfg(not(unix))]
fn system_name() -> Option<String> {
    None // COMPUTERNAME is always set
}

fn sha16(b: &[u8]) -> String {
    crate::plugins::sha256_hex(b)[..16].to_string()
}

/// The guest list: every torrent of the index, newest first, with its files' paths and lengths.
/// Nothing else from the index (no local paths, modes, progress or times of use): whether this
/// bridge has a file on disk is not the guest's business, since it never gets the bytes from here.
/// Over `max` bytes the oldest are left out.
pub fn listing(name: &str, mut ts: Vec<ListTorrent>, max: usize) -> Value {
    ts.sort_by(|a, b| {
        b.added
            .cmp(&a.added)
            .then_with(|| a.info_hash.cmp(&b.info_hash))
    });
    let mut items: Vec<Value> = ts
        .into_iter()
        .map(|t| {
            let files: Vec<Value> = t
                .files
                .into_iter()
                .map(|f| json!({ "path": f.path, "length": f.length }))
                .collect();
            json!({ "infoHash": t.info_hash, "name": t.name, "magnet": t.magnet,
                    "added": t.added, "files": files })
        })
        .collect();
    let overhead = 256 + name.len() * 6;
    let mut size: usize = items.iter().map(|v| v.to_string().len() + 1).sum();
    let mut truncated = false;
    while size + overhead > max {
        let Some(last) = items.pop() else { break };
        size -= last.to_string().len() + 1;
        truncated = true;
    }
    let torrents = Value::Array(items);
    // `truncated` is part of the fingerprint: leaving out one more old torrent can keep the array
    // the same while the answer changes
    let etag = sha16(format!("{truncated}\n{torrents}").as_bytes());
    json!({ "v": 1, "name": name, "etag": etag, "truncated": truncated, "torrents": torrents })
}

/// The list for a bridge the owner allowed (sealed; a link's guest gets `listing` alone). `plugins` is
/// `Plugins::list` while the setting `sharePlugins` is on, `None` while it is off: then this is `listing`
/// to the byte. On, it adds `plugins`: id, version and sha256 of each package and nothing else, inside
/// `max` and the etag.
pub fn pair_listing(
    name: &str,
    ts: Vec<ListTorrent>,
    max: usize,
    plugins: Option<&Value>,
) -> Value {
    let Some(installed) = plugins else {
        return listing(name, ts, max);
    };
    let told: Vec<Value> = installed["plugins"]
        .as_array()
        .into_iter()
        .flatten()
        .take(crate::plugins::MAX_PACKAGES)
        .map(|p| json!({ "id": p["id"], "version": p["version"], "sha256": p["sha256"] }))
        .collect();
    let told = Value::Array(told);
    let text = told.to_string();
    let field = text.len() + r#","plugins":"#.len();
    let mut v = listing(name, ts, max.saturating_sub(field));
    let etag = v["etag"].as_str().unwrap_or_default();
    v["etag"] = sha16(format!("{etag}\n{text}").as_bytes()).into();
    v["plugins"] = told;
    v
}

/// Change a stored value only once the new value is saved: `change` works on a copy (and may
/// refuse), `save` writes it, and only then does it replace `cur`. A refused change or a failed
/// save leaves memory and the file as they were, so a retry does the same work again.
pub fn commit<T: Clone, R, E>(
    cur: &mut T,
    change: impl FnOnce(&mut T) -> Result<R, E>,
    save: impl FnOnce(&T) -> Result<(), E>,
) -> Result<R, E> {
    let mut next = cur.clone();
    let out = change(&mut next)?;
    save(&next)?;
    *cur = next;
    Ok(out)
}

/// With `?etag=` equal to the list's own, the short answer.
pub fn list_answer(full: Value, asked: Option<&str>) -> Value {
    match (asked, full.get("etag").and_then(Value::as_str)) {
        (Some(a), Some(e)) if a == e => json!({ "v": 1, "same": true, "etag": e }),
        _ => full,
    }
}

/// A stored file (`share.json`, `remotes.json`): read at start; an unreadable or newer one is
/// moved aside, never deleted. `None` when it could not even be moved aside, so nothing the page
/// sends can replace a file nobody kept.
pub fn load_file<T: Default>(
    dir: &Path,
    file: &str,
    now: u64,
    parse: impl Fn(&[u8]) -> Result<T, String>,
) -> Option<T> {
    let p = dir.join(file);
    let problem = match std::fs::read(&p) {
        Ok(b) => match parse(&b) {
            Ok(s) => return Some(s),
            Err(e) => e,
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some(T::default()),
        Err(e) => format!("cannot read it: {e}"),
    };
    let to = dir.join(format!("{file}.unusable-{now}"));
    match std::fs::rename(&p, &to) {
        Ok(()) => {
            elogln!("{file}: {problem}; moved to {file}.unusable-{now}");
            Some(T::default())
        }
        Err(e) => {
            elogln!("{file}: {problem}, and it could not be moved aside ({e})");
            None
        }
    }
}

/// Where the console says the share listener is: every address, Tailscale first.
pub fn addrs_line(a: &crate::nearby::ShareAddrs, port: u16) -> String {
    let mut out = Vec::new();
    if let Some(t) = a.tailscale {
        out.push(format!("{t}:{port} (Tailscale)"));
    }
    if let Some(l) = a.lan {
        out.push(format!("{l}:{port} (this network)"));
    }
    if out.is_empty() {
        format!("port {port}")
    } else {
        out.join(" and ")
    }
}

/// Written to `<file>.tmp`, then renamed.
pub fn save_file(dir: &Path, file: &str, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = dir.join(format!("{file}.tmp"));
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, dir.join(file))
}

// ---- the listener's connections ----

/// Connections of the share listener one peer address may hold at once; another is closed as it is
/// accepted.
pub const CONNS_PER_PEER: usize = 8;

/// May one more connection from `ip` be taken (and count it)?
pub fn conn_admit(open: &mut HashMap<IpAddr, usize>, ip: IpAddr, cap: usize) -> bool {
    let n = open.entry(ip).or_insert(0);
    if *n >= cap {
        return false;
    }
    *n += 1;
    true
}

type Open = std::sync::Arc<std::sync::Mutex<HashMap<IpAddr, usize>>>;

/// The share listener's socket: at most `per_peer` connections per address, each closed `deadline`
/// after it was accepted, whatever it is doing (axum's server has no write or idle timeout, so a
/// peer that stops reading would otherwise hold its connection, and the answer, for ever).
pub struct Conns {
    inner: tokio::net::TcpListener,
    deadline: std::time::Duration,
    per_peer: usize,
    open: Open,
}

impl Conns {
    pub fn new(
        inner: tokio::net::TcpListener,
        deadline: std::time::Duration,
        per_peer: usize,
    ) -> Conns {
        Conns {
            inner,
            deadline,
            per_peer,
            open: Open::default(),
        }
    }
}

/// One accepted connection: every read and write fails once its deadline passed, so the server
/// drops it (and the answer it was sending) and the socket closes. It holds one of `open`'s
/// places for `ip`, given back when it is dropped.
pub struct Conn<S = tokio::net::TcpStream> {
    io: S,
    end: std::pin::Pin<Box<tokio::time::Sleep>>,
    ip: IpAddr,
    open: Open,
}

impl<S> Conn<S> {
    /// A connection counted in `open` already (`conn_admit`), closed `deadline` from now.
    fn new(io: S, deadline: std::time::Duration, ip: IpAddr, open: Open) -> Conn<S> {
        let end = Box::pin(tokio::time::sleep(deadline));
        Conn { io, end, ip, open }
    }
}

/// An accept that failed for that one connection (it went before it was taken): try the next at
/// once. Any other failure (out of descriptors and the like) waits a little first, as axum's own
/// listener does. Windows' WSAECONNRESET and WSAECONNABORTED are these kinds too.
pub fn accept_again_at_once(e: &std::io::Error) -> bool {
    use std::io::ErrorKind::*;
    matches!(
        e.kind(),
        ConnectionAborted | ConnectionReset | ConnectionRefused | Interrupted
    )
}

impl<S> Drop for Conn<S> {
    fn drop(&mut self) {
        let mut open = self.open.lock().unwrap();
        if let Some(n) = open.get_mut(&self.ip) {
            *n -= 1;
            if *n == 0 {
                open.remove(&self.ip);
            }
        }
    }
}

impl<S> Conn<S> {
    /// Past the deadline. The timer is polled with this task's waker, so a connection waiting on a
    /// peer that neither reads nor writes is woken at the deadline too.
    fn over(&mut self, cx: &mut std::task::Context<'_>) -> bool {
        use std::future::Future;
        self.end.as_mut().poll(cx).is_ready()
    }
}

fn timed_out() -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::TimedOut, "connection deadline")
}

impl<S: tokio::io::AsyncRead + Unpin> tokio::io::AsyncRead for Conn<S> {
    fn poll_read(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        if self.over(cx) {
            return std::task::Poll::Ready(Err(timed_out()));
        }
        std::pin::Pin::new(&mut self.io).poll_read(cx, buf)
    }
}

impl<S: tokio::io::AsyncWrite + Unpin> tokio::io::AsyncWrite for Conn<S> {
    fn poll_write(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &[u8],
    ) -> std::task::Poll<std::io::Result<usize>> {
        if self.over(cx) {
            return std::task::Poll::Ready(Err(timed_out()));
        }
        std::pin::Pin::new(&mut self.io).poll_write(cx, buf)
    }

    fn poll_write_vectored(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        bufs: &[std::io::IoSlice<'_>],
    ) -> std::task::Poll<std::io::Result<usize>> {
        if self.over(cx) {
            return std::task::Poll::Ready(Err(timed_out()));
        }
        std::pin::Pin::new(&mut self.io).poll_write_vectored(cx, bufs)
    }

    fn is_write_vectored(&self) -> bool {
        self.io.is_write_vectored()
    }

    fn poll_flush(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        if self.over(cx) {
            return std::task::Poll::Ready(Err(timed_out()));
        }
        std::pin::Pin::new(&mut self.io).poll_flush(cx)
    }

    fn poll_shutdown(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.io).poll_shutdown(cx)
    }
}

impl axum::serve::Listener for Conns {
    type Io = Conn;
    type Addr = Ends;

    async fn accept(&mut self) -> (Conn, Ends) {
        loop {
            let (io, at) = match self.inner.accept().await {
                Ok(x) => x,
                Err(e) if accept_again_at_once(&e) => continue,
                Err(_) => {
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                    continue;
                }
            };
            let Ok(local) = io.local_addr() else {
                continue; // gone already
            };
            if !conn_admit(&mut self.open.lock().unwrap(), at.ip(), self.per_peer) {
                continue; // dropped here: closed at once
            }
            let open = self.open.clone();
            let ends = Ends { peer: at, local };
            return (Conn::new(io, self.deadline, at.ip(), open), ends);
        }
    }

    fn local_addr(&self) -> std::io::Result<Ends> {
        let local = self.inner.local_addr()?;
        Ok(Ends { peer: local, local })
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn key(n: u8) -> String {
        format!("{n:032x}")
    }

    fn shares_with(n: u8) -> Shares {
        let mut s = Shares {
            on: true,
            ..Default::default()
        };
        for i in 0..n {
            s.add_link(format!("k{i:07x}"), key(i + 1), 10).unwrap();
        }
        s
    }

    #[test]
    fn a_live_key_and_nothing_else_opens_the_share() {
        let mut s = shares_with(2);
        assert_eq!(s.check(&key(1)), Some("k0000000"));
        assert_eq!(s.check(&key(2)), Some("k0000001"));
        assert_eq!(s.check(&key(9)), None, "unknown");
        assert_eq!(s.check(&key(1)[1..]), None, "31 characters");
        assert_eq!(s.check(&(key(1) + "0")), None, "33 characters");
        assert_eq!(s.check(&key(1).replace('0', "A")), None);
        assert_eq!(
            s.check(
                &"0123456789ABCDEF0123456789ABCDEF"
                    .to_lowercase()
                    .replace('a', "A")
            ),
            None,
            "uppercase"
        );
        assert_eq!(
            s.check("0123456789abcdef0123456789abcdee"),
            None,
            "an owner token is not a share key"
        );
        s.revoke("k0000000");
        assert_eq!(s.check(&key(1)), None, "revoked");
        assert_eq!(
            s.check(&key(2)),
            Some("k0000001"),
            "other links keep working"
        );
        s.on = false;
        assert_eq!(s.check(&key(2)), None, "any key while sharing is off");
    }

    #[test]
    fn the_first_link_is_made_unless_the_owner_wanted_none() {
        let made = || Ok(("k0000001".to_string(), key(1)));
        // (links before, noLink before, what the request says, links after, noLink after)
        for (had, was, link, count, no_link) in [
            (0, false, Some(true), 1, false),
            (0, false, None, 1, false),
            (0, false, Some(false), 0, true),
            (0, true, None, 0, true),
            (0, true, Some(true), 1, false),
            (1, false, Some(false), 1, true),
            (1, true, Some(true), 1, false),
        ] {
            let mut s = if had == 1 {
                shares_with(1)
            } else {
                Shares::default()
            };
            (s.on, s.no_link) = (false, was);
            s.opened(6683, link, 5, made).unwrap();
            assert!(s.on && s.port == Some(6683));
            let got = (s.links.len(), s.no_link);
            assert_eq!(got, (count, no_link), "{had} {was} {link:?}");
            assert_eq!(Shares::parse_file(&s.file_bytes()).unwrap(), s);
        }
        // on already (it waits): only a request from off takes "none" back
        let mut s = Shares {
            on: true,
            no_link: true,
            ..Shares::default()
        };
        s.opened(6683, Some(true), 5, made).unwrap();
        assert!(s.no_link && s.links.is_empty());
        s.on = false;
        s.opened(6683, Some(true), 5, made).unwrap();
        assert!(!s.no_link && s.links.len() == 1);
        let mut s = Shares::default();
        assert!(s.opened(6683, None, 5, || Err("no random".into())).is_err());
    }

    #[test]
    fn a_request_to_share_is_parsed_strictly() {
        let ask = |on, wait, link| Some(Ask { on, wait, link });
        for (body, want) in [
            (r#"{"on":true}"#, ask(true, false, true)),
            (r#"{"on":false}"#, ask(false, false, true)),
            (r#"{"on":true,"wait":true}"#, ask(true, true, true)),
            (r#"{"on":true,"link":false}"#, ask(true, false, false)),
            (r#"{"on":true,"link":true}"#, ask(true, false, true)),
            (
                r#"{"on":true,"wait":true,"link":false}"#,
                ask(true, true, false),
            ),
            (r#"{"on":true,"link":0}"#, None),
            (r#"{"on":true,"link":null}"#, None),
            (r#"{"on":true,"wait":1}"#, None),
            (r#"{"on":true,"wait":null}"#, None),
            (r#"{"wait":true}"#, None),
            (r#"{"on":"true"}"#, None),
            (r#"{"on":1}"#, None),
            (r#"{"link":false}"#, None),
            ("[]", None),
            ("", None),
        ] {
            assert_eq!(parse_ask(body.as_bytes()), want, "{body}");
        }
    }

    #[test]
    fn at_most_eight_links() {
        let mut s = shares_with(7);
        assert!(s.add_link("k0000007".into(), key(8), 1).is_ok(), "the 8th");
        assert!(s.add_link("k0000008".into(), key(9), 1).is_err(), "the 9th");
        assert_eq!(s.links.len(), MAX_LINKS);
    }

    #[test]
    fn new_links_are_random_and_well_formed() {
        let (a, ka) = new_link().unwrap();
        let (b, kb) = new_link().unwrap();
        assert!(link_id_ok(&a) && link_id_ok(&b) && key_ok(&ka) && key_ok(&kb));
        assert_ne!(ka, kb);
        assert!(!link_id_ok("k123456"));
        assert!(!link_id_ok("x1234567"));
        assert!(!link_id_ok("k123456G"));
    }

    #[test]
    fn the_file_round_trips_and_refuses_anything_else() {
        let mut s = shares_with(3);
        s.port = Some(6683);
        assert_eq!(Shares::parse_file(&s.file_bytes()).unwrap(), s);
        let off = Shares::default();
        assert_eq!(Shares::parse_file(&off.file_bytes()).unwrap(), off);
        let k = key(1);
        for bad in [
            "garbage".to_string(),
            r#"{"v":2,"on":true,"port":6683,"links":[]}"#.into(),
            r#"{"on":true,"port":6683,"links":[]}"#.into(),
            r#"{"v":1,"on":"yes","links":[]}"#.into(),
            r#"{"v":1,"on":true,"port":80,"links":[]}"#.into(),
            r#"{"v":1,"on":true,"port":null}"#.into(),
            format!(
                r#"{{"v":1,"on":true,"links":[{{"id":"k0000000","key":"{}","made":1}}]}}"#,
                "3F9C0A6E1B2D4C5E8F7A9B0C1D2E3F40"
            ),
            format!(r#"{{"v":1,"on":true,"links":[{{"id":"../x","key":"{k}","made":1}}]}}"#),
            format!(
                r#"{{"v":1,"on":true,"links":[{{"id":"k0000000","key":"{k}","made":1}},{{"id":"k0000000","key":"{k}","made":1}}]}}"#
            ),
        ] {
            assert!(
                Shares::parse_file(bad.as_bytes()).is_err(),
                "accepted {bad}"
            );
        }
    }

    #[test]
    fn load_sets_a_bad_file_aside_and_never_overwrites_it() {
        let dir = std::env::temp_dir().join(format!("mote-share-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let s = shares_with(1);
        assert_eq!(
            load_file(&dir, FILE, 1, Shares::parse_file),
            Some(Shares::default())
        );
        save_file(&dir, FILE, &s.file_bytes()).unwrap();
        assert_eq!(load_file(&dir, FILE, 2, Shares::parse_file), Some(s));
        std::fs::write(dir.join(FILE), br#"{"v":2}"#).unwrap();
        assert_eq!(
            load_file(&dir, FILE, 3, Shares::parse_file),
            Some(Shares::default())
        );
        assert_eq!(
            std::fs::read(dir.join(format!("{FILE}.unusable-3"))).unwrap(),
            br#"{"v":2}"#,
            "set aside as it was"
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_saved_port_is_never_changed_silently() {
        assert_eq!(pick_port(Some(7000), |_| true), Ok(7000));
        assert_eq!(
            pick_port(Some(7000), |_| false),
            Err("port 7000 is in use".into())
        );
        assert_eq!(pick_port(None, |_| true), Ok(DEFAULT_PORT));
        assert_eq!(pick_port(None, |p| p == 0), Ok(0), "the OS picks");
        assert!(pick_port(None, |_| false).is_err());
    }

    #[test]
    fn guest_host_is_an_ipv4_literal_with_the_share_port() {
        assert!(guest_host_ok("192.168.1.5:6683", 6683));
        assert!(guest_host_ok("127.0.0.1:6683", 6683));
        for bad in [
            "localhost:6683",
            "desk-pc:6683",
            "evil.example:6683",
            "192.168.1.5:6684",
            "192.168.1.5",
            "[::1]:6683",
            "",
        ] {
            assert!(!guest_host_ok(bad, 6683), "accepted {bad}");
        }
    }

    #[test]
    fn the_share_flag_wins_over_the_file() {
        assert!(start_on(true, false), "--share with sharing saved off");
        assert!(start_on(true, true));
        assert!(start_on(false, true), "saved on, no flag");
        assert!(!start_on(false, false), "off by default");
    }

    /// The addresses just below 100.64.0.0 and just above 100.127.255.255.
    pub(crate) fn cgnat_neighbours() -> (std::net::Ipv4Addr, std::net::Ipv4Addr) {
        let low = u32::from(std::net::Ipv4Addr::new(100, 64, 0, 0));
        let high = u32::from(std::net::Ipv4Addr::new(100, 127, 255, 255));
        ((low - 1).into(), (high + 1).into())
    }

    #[test]
    fn cgnat_is_exactly_100_64_slash_10() {
        let v = |s: &str| v4_cgnat(s.parse().unwrap());
        for ok in [
            "100.64.0.0",
            "100.64.0.1",
            "100.100.100.100",
            "100.127.255.255",
        ] {
            assert!(v(ok), "{ok}");
        }
        for bad in ["10.64.0.1", "192.168.1.1", "203.0.113.7"] {
            assert!(!v(bad), "{bad}");
        }
        // the neighbours just outside the block (computed: no public address is written down)
        let (below, above) = cgnat_neighbours();
        assert!(!v4_cgnat(below) && !v4_cgnat(above), "{below} {above}");
    }

    #[test]
    fn guest_requests_need_get_a_private_peer_and_no_origin() {
        let p = |s: &str| s.parse::<SocketAddr>().unwrap();
        let ok = |m: &Method, peer: &str, origin: Option<&[u8]>| {
            guest_request_ok(m, "192.168.1.5:6683", 6683, p(peer), origin)
        };
        for peer in [
            "192.168.1.40:1",
            "10.0.0.2:1",
            "172.16.0.9:1",
            "127.0.0.1:1",
            "[::ffff:192.168.1.4]:1",
            "100.64.0.1:1",
            "100.101.102.103:1",
            "100.127.255.254:1",
            "[::ffff:100.100.1.1]:1",
        ] {
            assert_eq!(ok(&Method::GET, peer, None), Ok(()), "{peer}");
        }
        assert_eq!(ok(&Method::HEAD, "10.0.0.2:1", None), Ok(()));
        for peer in [
            "203.0.113.7:1",
            "198.51.100.64:1",
            "169.254.1.1:1",
            "[fe80::1]:1",
            "[2001:db8::1]:1",
        ] {
            assert_eq!(
                ok(&Method::GET, peer, None),
                Err(StatusCode::FORBIDDEN),
                "{peer}"
            );
        }
        let (below, above) = cgnat_neighbours();
        for ip in [below, above] {
            assert_eq!(
                ok(&Method::GET, &format!("{ip}:1"), None),
                Err(StatusCode::FORBIDDEN),
                "just outside 100.64.0.0/10: {ip}"
            );
        }
        for origin in [
            &b"https://jaminb.github.io"[..],
            b"null",
            b"http://192.168.1.5:8137",
            b"",
        ] {
            assert_eq!(
                ok(&Method::GET, "10.0.0.2:1", Some(origin)),
                Err(StatusCode::FORBIDDEN),
                "any Origin header"
            );
        }
        for m in [Method::POST, Method::PUT, Method::DELETE, Method::OPTIONS] {
            assert_eq!(
                ok(&m, "10.0.0.2:1", None),
                Err(StatusCode::METHOD_NOT_ALLOWED),
                "{m}"
            );
        }
        assert_eq!(
            guest_request_ok(&Method::GET, "desk-pc:6683", 6683, p("10.0.0.2:1"), None),
            Err(StatusCode::FORBIDDEN)
        );
    }

    fn t(hash: char, added: u64, files: &[bool]) -> ListTorrent {
        ListTorrent {
            info_hash: hash.to_string().repeat(40),
            name: format!("T{hash}"),
            magnet: format!("magnet:?xt=urn:btih:{}", hash.to_string().repeat(40)),
            added,
            files: files
                .iter()
                .enumerate()
                .map(|(i, _)| ListFile {
                    path: format!("T{hash}/f{i}.mkv"),
                    length: 1000 + i as u64,
                })
                .collect(),
        }
    }

    #[test]
    fn a_guest_or_a_paired_bridge_never_sees_a_private_tracker() {
        // GET /guest/{key}/list and GET /pair/{pid}/list both answer `listing` over
        // `ListTorrent::from_entry` (api.rs `share_torrents`).
        use crate::cache::leak;
        let e = leak::entry();
        let v = listing(
            "DESK-PC",
            vec![ListTorrent::from_entry(leak::HASH, &e)],
            LIST_MAX_BYTES,
        );
        let text = v.to_string();
        leak::assert_public(&text);
        assert_eq!(v["torrents"][0]["magnet"], e.public_magnet(leak::HASH));
        assert!(v["torrents"][0].get("original").is_none());
    }

    #[test]
    fn the_list_holds_every_torrent_and_nothing_private() {
        let v = listing(
            "DESK-PC",
            vec![
                t('a', 1, &[true, false]),
                t('b', 3, &[false]),
                t('c', 2, &[true]),
            ],
            LIST_MAX_BYTES,
        );
        assert_eq!(v["v"], 1);
        assert_eq!(v["name"], "DESK-PC");
        assert_eq!(v["truncated"], false);
        let ts = v["torrents"].as_array().unwrap();
        assert_eq!(ts.len(), 3);
        assert_eq!(ts[0]["infoHash"], "b".repeat(40), "newest first");
        assert_eq!(ts[2]["files"].as_array().unwrap().len(), 2, "all its files");
        assert_eq!(
            ts[2]["files"][1],
            json!({ "path": "Ta/f1.mkv", "length": 1001 }),
            "a path and a length, nothing more"
        );
        let text = v.to_string();
        for private in [
            "localPath",
            "mode",
            "lastUsed",
            "have",
            "kept",
            "complete",
            "onDisk",
        ] {
            assert!(!text.contains(private), "{private} leaked");
        }
        assert_eq!(v["etag"].as_str().unwrap().len(), 16);
        let again = listing(
            "DESK-PC",
            vec![
                t('c', 2, &[true]),
                t('b', 3, &[false]),
                t('a', 1, &[true, false]),
            ],
            LIST_MAX_BYTES,
        );
        assert_eq!(again["etag"], v["etag"], "the etag follows the content");
        let changed = listing("DESK-PC", vec![t('c', 2, &[true])], LIST_MAX_BYTES);
        assert_ne!(changed["etag"], v["etag"]);
    }

    /// As `Plugins::list` answers.
    fn installed(version: &str) -> Value {
        json!({ "plugins": [{ "id": "org.example.one", "version": version, "sha256": "ab".repeat(32),
                              "bytes": 1234, "updated": 1797616100000u64 }] })
    }

    #[test]
    fn a_pairs_list_names_plugins_only_while_told_to() {
        let ts = || vec![t('a', 1, &[true]), t('b', 2, &[false])];
        let guest = listing("DESK-PC", ts(), LIST_MAX_BYTES);
        let pair = |p: Option<&Value>| pair_listing("DESK-PC", ts(), LIST_MAX_BYTES, p);
        assert_eq!(pair(None).to_string(), guest.to_string(), "off: as before");
        assert!(!guest.to_string().contains("plugin"));

        let on = pair(Some(&installed("1.2.0")));
        assert_eq!(
            on["plugins"],
            json!([{ "id": "org.example.one", "version": "1.2.0", "sha256": "ab".repeat(32) }]),
            "three fields, not its size or when it was installed"
        );
        let mut rest = on.clone();
        rest.as_object_mut().unwrap().remove("plugins");
        rest["etag"] = guest["etag"].clone();
        assert_eq!(rest, guest, "nothing else differs");
        assert_eq!(
            pair(Some(&json!({ "plugins": [] })))["plugins"],
            json!([]),
            "on with none installed"
        );

        // a bridge from before this reads it as it reads any list, and passes it on
        let body = on.to_string().into_bytes();
        assert_eq!(crate::remotes::check_list(200, &body, false), Ok(()));
        assert!(crate::remotes::list_envelope_ok(&body));
    }

    #[test]
    fn the_etag_covers_the_plugins() {
        let pair = |p: Option<&Value>| pair_listing("x", vec![t('a', 1, &[true])], 100_000, p);
        let (off, one) = (pair(None), pair(Some(&installed("1.2.0"))));
        let two = pair(Some(&installed("1.2.1")));
        let none = pair(Some(&json!({ "plugins": [] })));
        let tags: std::collections::HashSet<&str> = [&off, &one, &two, &none]
            .map(|v| v["etag"].as_str().unwrap())
            .into();
        assert_eq!(tags.len(), 4, "turned on, updated, removed: each is news");
        assert!(tags.iter().all(|e| crate::remotes::etag_ok(e)));
        assert_eq!(pair(Some(&installed("1.2.0"))), one, "the same twice");
        // turned off, a bridge that still holds the names gets a full list without them
        let e = one["etag"].as_str();
        assert_eq!(list_answer(off.clone(), e), off);
        assert_eq!(list_answer(one.clone(), e)["same"], true);
        assert!(list_answer(one.clone(), e).get("plugins").is_none());
    }

    #[test]
    fn the_plugins_are_bounded_and_count_towards_the_lists_size() {
        let many: Vec<Value> = (0..100)
            .map(|i| {
                json!({ "id": format!("org.p{i}.x"), "version": "\u{1}".repeat(64), "sha256": "ab".repeat(32) })
            })
            .collect();
        let many = json!({ "plugins": many });
        let all: Vec<ListTorrent> = (0..200).map(|i| t('a', i, &[true])).collect();
        let v = pair_listing("x", all, 50_000, Some(&many));
        assert_eq!(v["plugins"].as_array().unwrap().len(), 64);
        assert_eq!(v["truncated"], true);
        assert!(!v["torrents"].as_array().unwrap().is_empty());
        assert!(v.to_string().len() <= 50_000);
    }

    #[test]
    fn an_oversize_list_leaves_out_the_oldest() {
        let all: Vec<ListTorrent> = "abcdef"
            .chars()
            .enumerate()
            .map(|(i, c)| t(c, i as u64, &[true]))
            .collect();
        let v = listing("x", all, 1000);
        assert_eq!(v["truncated"], true);
        let ts = v["torrents"].as_array().unwrap();
        assert!(!ts.is_empty() && ts.len() < 6);
        assert_eq!(ts[0]["infoHash"], "f".repeat(40), "the newest stay");
        assert!(v.to_string().len() <= 1000);
    }

    #[test]
    fn the_same_etag_gets_the_short_answer() {
        let v = listing("x", vec![t('a', 1, &[true])], LIST_MAX_BYTES);
        let e = v["etag"].as_str().unwrap().to_string();
        assert_eq!(
            list_answer(v.clone(), Some(&e)),
            json!({ "v": 1, "same": true, "etag": e })
        );
        assert_eq!(list_answer(v.clone(), Some("0000000000000000")), v);
        assert_eq!(list_answer(v.clone(), None), v);
    }

    #[test]
    fn truncation_alone_changes_the_etag() {
        // the same retained torrents, once complete and once with an older one left out
        let all = || vec![t('b', 2, &[true]), t('a', 1, &[true])];
        let cut = (100..5000)
            .map(|max| listing("x", all(), max))
            .find(|v| v["torrents"].as_array().unwrap().len() == 1)
            .unwrap();
        assert_eq!(cut["truncated"], true);
        let one = listing("x", vec![t('b', 2, &[true])], LIST_MAX_BYTES);
        assert_eq!(cut["torrents"], one["torrents"], "same retained array");
        assert_eq!(one["truncated"], false);
        assert_ne!(cut["etag"], one["etag"], "only truncated differs");
        assert_eq!(
            list_answer(cut.clone(), one["etag"].as_str()),
            cut,
            "no `same` answer"
        );
    }

    #[test]
    fn a_failed_save_changes_nothing() {
        let mut s = Shares::default();
        s.add_link(
            "k0000001".into(),
            "3f9c0a6e1b2d4c5e8f7a9b0c1d2e3f40".into(),
            1,
        )
        .unwrap();
        let before = s.clone();
        let revoke = |x: &mut Shares| {
            x.revoke("k0000001");
            Ok(())
        };
        let r: Result<(), &str> = commit(&mut s, revoke, |_| Err("disk full"));
        assert_eq!(r, Err("disk full"));
        assert_eq!(s, before, "the key is still live in memory, as on disk");
        // a refused change saves nothing and changes nothing
        let mut saves = 0;
        let full: Result<(), &str> = commit(
            &mut s,
            |x| {
                x.on = true;
                Err("at most 8 links")
            },
            |_| {
                saves += 1;
                Ok(())
            },
        );
        assert_eq!((full, saves), (Err("at most 8 links"), 0));
        assert_eq!(s, before);
        let mut saved = None;
        let n = commit(
            &mut s,
            |x| {
                x.revoke("k0000001");
                Ok::<_, ()>(7)
            },
            |x: &Shares| {
                saved = Some(x.clone());
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(n, 7, "the change's own answer comes back");
        assert!(s.links.is_empty());
        assert_eq!(saved, Some(s.clone()), "what was saved is what is live");
    }

    #[test]
    fn names_are_cleaned() {
        assert_eq!(clean_name("DESK-PC"), "DESK-PC");
        assert_eq!(clean_name("a\nb\u{7}c"), "abc");
        assert_eq!(clean_name(&"x".repeat(40)).len(), 32);
        assert_eq!(clean_name(""), "");
        // look-alikes: text direction, zero width, soft hyphen, line separator, tag characters
        assert_eq!(
            clean_name("an\u{202e}na\u{200b}-\u{2066}lap\u{ad}top\u{2028}\u{feff}\u{e0041}"),
            "anna-laptop"
        );
        assert_eq!(
            clean_name("Büro 2 – 書斎"),
            "Büro 2 – 書斎",
            "other scripts stay"
        );
    }

    #[test]
    fn a_system_name_that_says_nothing_is_none() {
        assert_eq!(usable_name("anna-laptop\n"), "anna-laptop");
        assert_eq!(usable_name("Annas-MacBook.local"), "Annas-MacBook");
        assert_eq!(usable_name("localhost"), "");
        assert_eq!(usable_name("LOCALHOST"), "");
        assert_eq!(usable_name(""), "");
    }

    #[test]
    fn a_knock_needs_post_json_and_a_peer_on_a_home_network() {
        let p = |s: &str| s.parse::<SocketAddr>().unwrap();
        let nets = [crate::nearby::Net {
            ip: "192.168.1.20".parse().unwrap(),
            mask: "255.255.255.0".parse().unwrap(),
        }];
        const JSON: Option<&[u8]> = Some(b"application/json");
        let host = ("192.168.1.20:6683", 6683);
        let ask = |m: &Method, h, peer: &str, o, ct| {
            let local = p("192.168.1.20:6683");
            let way = knock_way(
                Ends {
                    peer: p(peer),
                    local,
                },
                &nets,
                None,
            );
            knock_request_ok(m, h, way, o, ct)
        };
        let anna = "192.168.1.33:5000";
        assert_eq!(ask(&Method::POST, host, anna, None, JSON), Ok(()));
        for m in [Method::GET, Method::HEAD, Method::PUT, Method::OPTIONS] {
            assert_eq!(
                ask(&m, host, anna, None, JSON),
                Err(StatusCode::METHOD_NOT_ALLOWED)
            );
        }
        for h in [
            ("desk-pc:6683", 6683),
            ("localhost:6683", 6683),
            ("192.168.1.20:80", 6683),
            ("", 6683),
        ] {
            assert_eq!(
                ask(&Method::POST, h, anna, None, JSON),
                Err(StatusCode::FORBIDDEN),
                "{h:?}"
            );
        }
        for peer in [
            "192.168.2.33:1", // private, but on another network
            "10.0.0.2:1",
            "192.168.1.20:1",    // this machine
            "100.101.102.103:1", // Tailscale: asking happens at home only
            "203.0.113.7:1",
            "169.254.1.1:1",
            "[fe80::1]:1",
            "[::ffff:192.168.1.33]:1",
        ] {
            assert_eq!(
                ask(&Method::POST, host, peer, None, JSON),
                Err(StatusCode::FORBIDDEN),
                "{peer}"
            );
        }
        for o in [&b"https://jaminb.github.io"[..], b"null", b""] {
            assert_eq!(
                ask(&Method::POST, host, anna, Some(o), JSON),
                Err(StatusCode::FORBIDDEN)
            );
        }
        for ct in [
            None,
            Some(&b"text/plain"[..]),
            Some(b"application/json; charset=utf-8"),
        ] {
            assert_eq!(
                ask(&Method::POST, host, anna, None, ct),
                Err(StatusCode::UNSUPPORTED_MEDIA_TYPE)
            );
        }
    }

    #[test]
    fn a_knock_over_tailscale_must_end_at_this_machines_own_tailscale_address() {
        let nets = [crate::nearby::Net {
            ip: "192.168.1.20".parse().unwrap(),
            mask: "255.255.255.0".parse().unwrap(),
        }];
        let ts = Some("100.101.102.103".parse().unwrap());
        let way = |peer: &str, local: &str, ts| {
            let at = |s: &str| SocketAddr::new(s.parse().unwrap(), 6683);
            let ends = Ends {
                peer: at(peer),
                local: at(local),
            };
            knock_way(ends, &nets, ts)
        };
        let phone = "100.101.102.104";
        assert_eq!(way(phone, "100.101.102.103", ts), Some(Way::Tailnet));
        assert_eq!(way("192.168.1.33", "192.168.1.20", ts), Some(Way::Home));
        assert_eq!(way("192.168.1.33", "192.168.1.20", None), Some(Way::Home));
        for (peer, local, ts, why) in [
            (phone, "192.168.1.20", ts, "at the home address"),
            (phone, "100.70.0.9", ts, "at a carrier's address"),
            (phone, "100.101.102.103", None, "no Tailscale here"),
            ("100.101.102.103", "100.101.102.103", ts, "this machine"),
            ("203.0.113.7", "100.101.102.103", ts, "a public address"),
            (
                "10.0.0.9",
                "100.101.102.103",
                ts,
                "another network behind it",
            ),
            ("::ffff:100.101.102.104", "100.101.102.103", ts, "not IPv4"),
        ] {
            assert_eq!(way(peer, local, ts), None, "{why}");
        }
        let odd = Some("192.168.1.20".parse().unwrap());
        assert_eq!(way(phone, "192.168.1.20", odd), None);
    }

    /// Both clocks as they go when nobody touches them; this run began at 1000.
    fn at(secs: u64) -> Now {
        ((secs - 1000) * 1000, secs)
    }

    #[test]
    fn a_used_play_link_makes_no_room_while_its_pair_is_there() {
        let play = |n: u8| format!("p{}", key(n));
        let mut s = shares_with(0);
        for i in 0..MAX_PLAYS as u8 {
            let id = format!("k000000{i}");
            s.add_play(id.clone(), play(i), true, at(1000), |_| true)
                .unwrap();
            assert!(s.spend(&id, at(1000)));
        }
        let before = s.clone();
        let new = |s: &mut Shares, paired: &dyn Fn(&str) -> bool| {
            s.add_play("k0000020".into(), play(20), true, at(9000), paired)
        };
        assert_eq!(new(&mut s, &|_| true), Err(()));
        assert_eq!(s, before, "refused: nothing dropped");
        // the pair of the fourth was taken away: that one goes, not the oldest
        assert_eq!(new(&mut s, &|id| id != "k0000003"), Ok(()));
        assert_eq!(s.plays.len(), MAX_PLAYS);
        assert!(s.plays.iter().all(|p| p.id != "k0000003"));
        assert_eq!(s.plays[0].id, "k0000000");
    }

    #[test]
    fn a_play_link_is_spent_once_and_ended_by_a_request_that_names_it() {
        let play = |n: u8| format!("p{}", key(n));
        let mut s = shares_with(1);
        s.add_play("k0000011".into(), play(1), true, at(1000), |_| false)
            .unwrap();
        assert_eq!(s.check(&play(1)), None, "never a guest's key");
        assert_eq!(s.check(&key(1)), Some("k0000000"), "beside the same hex");
        // a start ends an unclaimed one, and keeps the rest
        let mut read = Shares::parse_file(&s.file_bytes()).unwrap();
        assert_eq!((read.plays[0].mark, &read.links), (Mark::Void, &s.links));
        assert!(!read.spend("k0000011", at(1001)));
        // spent once, and a request in the clear does not make it anything else
        assert!(!s.spend("k0000000", at(1000)), "an ordinary link");
        assert!(s.spend("k0000011", at(1000)));
        assert!(!s.spend("k0000011", at(1000)));
        assert!(!s.burn(&play(1)));
        assert_eq!(s.plays[0].mark, Mark::Used);
        assert_eq!(Shares::parse_file(&s.file_bytes()).unwrap(), s);
        // ended by its key in the clear
        s.add_play("k0000012".into(), play(2), true, at(1000), |_| false)
            .unwrap();
        assert!(!s.burn(&play(9)) && !s.burn(&key(2)));
        assert!(s.burn(&play(2)));
        // not written yet: every request that names it asks for that again, until it is
        assert!(s.burn(&play(2)) && !s.burn(&play(1)));
        s.unsaved = false;
        assert!(!s.burn(&play(2)));
        assert!(!s.spend("k0000012", at(1000)));
        // too old
        s.add_play("k0000013".into(), play(3), true, at(1000), |_| false)
            .unwrap();
        let mut late = s.clone();
        assert!(s.spend("k0000013", at(1599)));
        assert!(!late.spend("k0000013", at(1600)));
        assert!(!late.spend("k0000013", at(1599)), "seen as over once");
        s.revoke("k0000011");
        assert_eq!((s.plays.len(), s.links.len()), (2, 1));
        // only what is over makes room
        for i in 0..MAX_PLAYS as u8 - 2 {
            s.add_play(format!("k000002{i}"), play(20 + i), true, at(2000), |_| {
                false
            })
            .unwrap();
        }
        assert_eq!(s.plays.len(), MAX_PLAYS);
        s.add_play("k0000030".into(), play(30), true, at(2000), |_| false)
            .unwrap();
        s.add_play("k0000031".into(), play(31), true, at(2000), |_| false)
            .unwrap();
        assert_eq!(
            s.add_play("k0000032".into(), play(32), true, at(2000), |_| false),
            Err(())
        );
        assert!(s.plays.iter().all(|p| p.mark == Mark::Fresh));
        // the file: one bad entry, an id twice, a key twice
        let ok = String::from_utf8(s.file_bytes()).unwrap();
        for (what, with) in [
            ("fresh", "open"),
            ("k0000030", "k0000031"),
            ("k0000030", "k0000000"),
        ] {
            let bad = ok.replacen(what, with, 1);
            assert!(Shares::parse_file(bad.as_bytes()).is_err(), "{what}");
        }
        let twice = ok.replacen(&play(30), &play(31), 1);
        assert!(Shares::parse_file(twice.as_bytes()).is_err());
        // a file from before 0.10 has none
        let old = br#"{"v":1,"on":true,"port":6683,"links":[]}"#;
        assert!(Shares::parse_file(old).unwrap().plays.is_empty());
    }

    #[test]
    fn a_play_key_is_shown_only_to_a_page_on_this_computer() {
        let p = |s: &str| s.parse::<SocketAddr>().unwrap();
        assert!(same_machine(p("127.0.0.1:1")) && same_machine(p("[::1]:1")));
        assert!(same_machine(p("[::ffff:127.0.0.1]:1")));
        for far in ["192.168.1.33:1", "100.101.102.103:1", "[fe80::1]:1"] {
            assert!(!same_machine(p(far)), "{far}");
        }
        let mut s = shares_with(0);
        let k = format!("p{}", key(1));
        s.add_play("k0000011".into(), k.clone(), true, at(1000), |_| false)
            .unwrap();
        for own in [true, false] {
            let f = ShareFacts {
                available: true,
                now: at(1010),
                own,
                ..Default::default()
            };
            let v = s.to_json(f, &Usage::default());
            assert_eq!(v["plays"][0]["state"], "open");
            assert_eq!(v["plays"][0]["left"], 590);
            assert_eq!(v.to_string().contains(&k), own);
            assert_eq!(
                v["links"],
                json!([]),
                "an older page never shows it as a link"
            );
        }
    }

    #[test]
    fn a_sealed_list_request_is_checked_like_a_guest_and_names_a_pair() {
        let p = |s: &str| s.parse::<SocketAddr>().unwrap();
        let host = ("192.168.1.20:6683", 6683);
        let ask = |m: &Method, h, peer: &str, o, pid| pair_request_ok(m, h, p(peer), o, pid);
        for peer in ["192.168.1.33:1", "100.101.102.103:1", "127.0.0.1:1"] {
            assert_eq!(ask(&Method::GET, host, peer, None, "p3f9c0a6"), Ok(()));
        }
        assert_eq!(
            ask(&Method::HEAD, host, "10.0.0.2:1", None, "p3f9c0a6"),
            Ok(())
        );
        assert_eq!(
            ask(&Method::POST, host, "10.0.0.2:1", None, "p3f9c0a6"),
            Err(StatusCode::METHOD_NOT_ALLOWED)
        );
        assert_eq!(
            ask(&Method::GET, host, "203.0.113.7:1", None, "p3f9c0a6"),
            Err(StatusCode::FORBIDDEN)
        );
        assert_eq!(
            ask(
                &Method::GET,
                ("desk-pc:6683", 6683),
                "10.0.0.2:1",
                None,
                "p3f9c0a6"
            ),
            Err(StatusCode::FORBIDDEN)
        );
        assert_eq!(
            ask(&Method::GET, host, "10.0.0.2:1", Some(b"null"), "p3f9c0a6"),
            Err(StatusCode::FORBIDDEN)
        );
        for pid in [
            "",
            "p3f9c0a",
            "k3f9c0a6",
            "p3F9C0A6",
            "p3f9c0a61",
            "p../../",
        ] {
            assert_eq!(
                ask(&Method::GET, host, "10.0.0.2:1", None, pid),
                Err(StatusCode::NOT_FOUND),
                "{pid}"
            );
        }
    }

    #[test]
    fn the_console_names_tailscale_first() {
        use crate::nearby::ShareAddrs;
        let (lan, ts) = (
            Some("192.168.1.20".parse().unwrap()),
            Some("100.101.102.103".parse().unwrap()),
        );
        let line = |lan, tailscale| addrs_line(&ShareAddrs { lan, tailscale }, 6683);
        assert_eq!(
            line(lan, ts),
            "100.101.102.103:6683 (Tailscale) and 192.168.1.20:6683 (this network)"
        );
        assert_eq!(line(lan, None), "192.168.1.20:6683 (this network)");
        assert_eq!(line(None, ts), "100.101.102.103:6683 (Tailscale)");
        assert_eq!(line(None, None), "port 6683");
    }

    #[test]
    fn the_answers_say_what_is_shared_and_never_more_when_unavailable() {
        let mut s = shares_with(1);
        s.port = Some(6683);
        let mut u = Usage::default();
        u.note("k0000000", 99, "192.168.1.33".parse().unwrap());
        let v = s.to_json(
            ShareFacts {
                available: true,
                listening: Some(6683),
                wanted: true,
                waiting: None,
                addr: Some("192.168.1.20".into()),
                tailscale: Some("100.101.102.103".into()),
                vpn: true,
                vpn_addr: Some("10.13.7.9".into()),
                addr_vpn: true,
                site: "https://jaminb.github.io/mote".into(),
                name: "DESK-PC".into(),
                torrents: 4,
                pin: Some("ab".repeat(16)),
                now: at(1010),
                own: true,
            },
            &u,
        );
        assert_eq!(v["on"], true);
        assert_eq!((&v["wanted"], &v["waiting"]), (&json!(true), &Value::Null));
        assert_eq!(v["tailscale"], "100.101.102.103");
        assert_eq!(v["addrVpn"], true);
        assert_eq!(v["pin"], "ab".repeat(16));
        assert_eq!(
            (&v["vpn"], &v["vpnAddr"]),
            (&json!(true), &json!("10.13.7.9"))
        );
        let waits = s.to_json(
            ShareFacts {
                available: true,
                wanted: true,
                waiting: Some("port"),
                ..Default::default()
            },
            &u,
        );
        assert_eq!(waits["on"], false, "`on` stays: its listener is open");
        assert_eq!(
            (&waits["vpn"], &waits["vpnAddr"]),
            (&json!(false), &Value::Null)
        );
        assert_eq!(
            (&waits["wanted"], &waits["waiting"]),
            (&json!(true), &json!("port"))
        );
        assert_eq!(v["site"], "https://jaminb.github.io/mote");
        assert_eq!(v["name"], "DESK-PC");
        assert_eq!(v["links"][0]["used"], 99);
        assert_eq!(v["links"][0]["from"], "192.168.1.33");
        let off = s.to_json(
            ShareFacts {
                available: true,
                ..Default::default()
            },
            &Usage::default(),
        );
        assert_eq!(off["on"], false);
        assert_eq!(off["wanted"], false);
        assert_eq!(off["port"], 6683, "the saved port");
        assert_eq!(off["links"][0]["used"], Value::Null);
        let na = s.to_json(ShareFacts::default(), &u);
        assert_eq!(na["links"], json!([]));
        assert_eq!(
            s.state_json(true, Some(6683)),
            json!({ "available": true, "on": true, "port": 6683, "links": 1 })
        );
        assert_eq!(
            s.state_json(false, None),
            json!({ "available": false, "on": false, "port": null, "links": 0 })
        );
    }

    #[test]
    fn a_peer_holds_at_most_its_connections() {
        let mut open = HashMap::new();
        let a: IpAddr = "192.168.1.33".parse().unwrap();
        let b: IpAddr = "192.168.1.34".parse().unwrap();
        for _ in 0..3 {
            assert!(conn_admit(&mut open, a, 3));
        }
        assert!(!conn_admit(&mut open, a, 3), "the fourth");
        assert_eq!(open[&a], 3, "a refused one is not counted");
        assert!(conn_admit(&mut open, b, 3), "another address has its own");
    }

    /// The real listener on 127.0.0.1 under axum: a reader that stops reading is closed at the
    /// deadline (its answer far from sent), an idle connection too, and a peer's ninth connection
    /// is closed at accept until one of the eight closes.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_share_listener_closes_a_connection_at_its_deadline_and_caps_a_peer() {
        use axum::{body::Bytes, routing::get, serve::ListenerExt, Router};
        use std::time::{Duration, Instant};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpStream;
        const BIG: usize = 256 << 20;
        let app = Router::new().route("/", get(|| async { "ok" })).route(
            "/big",
            get(|| async {
                let chunks = (0..BIG / 65536)
                    .map(|_| Ok::<_, std::io::Error>(Bytes::from(vec![7u8; 65536])));
                axum::body::Body::from_stream(tokio_stream::iter(chunks))
            }),
        );
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let at = l.local_addr().unwrap();
        let deadline = Duration::from_millis(1500);
        let conns = Conns::new(l, deadline, CONNS_PER_PEER);
        let open = conns.open.clone();
        let conns = conns.tap_io(|_| {});
        tokio::spawn(async move {
            axum::serve(conns, app.into_make_service_with_connect_info::<Ends>()).await
        });
        let ask = |path: &'static str| async move {
            let mut s = TcpStream::connect(at).await.unwrap();
            let q = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n");
            s.write_all(q.as_bytes()).await.unwrap();
            s
        };
        // EOF or a reset within `within`: how much came before it
        async fn drain(s: &mut TcpStream, within: Duration) -> Option<usize> {
            let mut got = 0;
            let mut b = vec![0u8; 1 << 20];
            let t = Instant::now();
            while t.elapsed() < within {
                match tokio::time::timeout(Duration::from_millis(500), s.read(&mut b)).await {
                    Ok(Ok(0)) | Ok(Err(_)) => return Some(got),
                    Ok(Ok(n)) => got += n,
                    Err(_) => {}
                }
            }
            None
        }
        // a reader that never reads
        let mut stalled = ask("/big").await;
        tokio::time::sleep(deadline + Duration::from_millis(1000)).await;
        let got = drain(&mut stalled, Duration::from_secs(20))
            .await
            .expect("closed by the listener");
        assert!(got < BIG, "cut short: {got}");
        // an idle connection, nothing asked
        let mut idle = TcpStream::connect(at).await.unwrap();
        let t1 = Instant::now();
        assert_eq!(drain(&mut idle, Duration::from_secs(10)).await, Some(0));
        assert!(
            t1.elapsed() >= deadline - Duration::from_millis(100),
            "not before it"
        );
        // eight at once, the ninth closed at accept
        let mut eight = Vec::new();
        for _ in 0..CONNS_PER_PEER {
            eight.push(TcpStream::connect(at).await.unwrap());
        }
        let mut ninth = ask("/").await;
        let t2 = Instant::now();
        assert_eq!(
            drain(&mut ninth, Duration::from_secs(5)).await,
            Some(0),
            "refused"
        );
        assert!(t2.elapsed() < deadline, "at once, not at the deadline");
        eight.pop();
        tokio::time::sleep(Duration::from_millis(200)).await;
        let mut next = ask("/").await;
        let mut b = vec![0u8; 4096];
        let n = tokio::time::timeout(Duration::from_secs(5), next.read(&mut b))
            .await
            .unwrap()
            .unwrap();
        let head = String::from_utf8_lossy(&b[..n]).to_string();
        assert!(head.starts_with("HTTP/1.1 200"), "a place again: {head}");
        // all closed: nothing is left counted for the address
        drop((eight, next, ninth, idle, stalled));
        let t3 = Instant::now();
        while !open.lock().unwrap().is_empty() {
            assert!(t3.elapsed() < deadline * 3, "{:?}", open.lock().unwrap());
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    fn conn<S>(io: S, deadline: std::time::Duration) -> (Conn<S>, Open) {
        let open = Open::default();
        let ip: IpAddr = "127.0.0.1".parse().unwrap();
        assert!(conn_admit(&mut open.lock().unwrap(), ip, 1));
        (Conn::new(io, deadline, ip, open.clone()), open)
    }

    /// A read waiting on a peer that sends nothing ends at the deadline, not before, and its place
    /// is given back (the address's entry gone, not left at zero).
    #[tokio::test(start_paused = true)]
    async fn an_idle_read_ends_at_the_deadline() {
        use std::time::Duration;
        use tokio::io::AsyncReadExt;
        let (near, _far) = tokio::io::duplex(64);
        let (mut c, open) = conn(near, Duration::from_secs(90));
        let t = tokio::time::Instant::now();
        let mut b = [0u8; 8];
        let e = tokio::time::timeout(Duration::from_secs(100), c.read(&mut b))
            .await
            .expect("ended by the deadline")
            .unwrap_err();
        assert_eq!(e.kind(), std::io::ErrorKind::TimedOut);
        assert_eq!(t.elapsed(), Duration::from_secs(90));
        assert_eq!(open.lock().unwrap().len(), 1);
        drop(c);
        assert!(open.lock().unwrap().is_empty());
    }

    /// A write to a peer that stopped reading (the pipe full) ends at the deadline; a vectored
    /// write is held to it too.
    #[tokio::test(start_paused = true)]
    async fn a_stalled_write_ends_at_the_deadline() {
        use std::time::Duration;
        use tokio::io::AsyncWriteExt;
        let (near, _far) = tokio::io::duplex(64);
        let (mut c, _open) = conn(near, Duration::from_secs(90));
        let t = tokio::time::Instant::now();
        let e = tokio::time::timeout(Duration::from_secs(100), c.write_all(&[7u8; 4096]))
            .await
            .expect("ended by the deadline")
            .unwrap_err();
        assert_eq!(e.kind(), std::io::ErrorKind::TimedOut);
        assert_eq!(t.elapsed(), Duration::from_secs(90));
        let bufs = [std::io::IoSlice::new(&[1u8; 8])];
        let e = tokio::time::timeout(Duration::from_secs(1), c.write_vectored(&bufs))
            .await
            .expect("not left waiting")
            .unwrap_err();
        assert_eq!(e.kind(), std::io::ErrorKind::TimedOut);
        // a socket's vectored writes are passed through as such
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let tcp = tokio::net::TcpStream::connect(l.local_addr().unwrap())
            .await
            .unwrap();
        let (c, _open) = conn(tcp, Duration::from_secs(90));
        assert!(tokio::io::AsyncWrite::is_write_vectored(&c));
        // and one that is read goes through before the deadline
        let (near, mut far) = tokio::io::duplex(64);
        let (mut c, _open) = conn(near, Duration::from_secs(90));
        c.write_all(b"ok").await.unwrap();
        let mut b = [0u8; 2];
        tokio::io::AsyncReadExt::read_exact(&mut far, &mut b)
            .await
            .unwrap();
        assert_eq!(&b, b"ok");
    }

    #[test]
    fn an_accept_that_failed_for_its_connection_tries_the_next_at_once() {
        use std::io::{Error, ErrorKind::*};
        for k in [
            ConnectionAborted,
            ConnectionReset,
            ConnectionRefused,
            Interrupted,
        ] {
            assert!(accept_again_at_once(&Error::from(k)), "{k:?}");
        }
        #[cfg(windows)]
        for code in [10053, 10054] {
            // WSAECONNABORTED, WSAECONNRESET
            assert!(
                accept_again_at_once(&Error::from_raw_os_error(code)),
                "{code}"
            );
        }
        for k in [OutOfMemory, Other, PermissionDenied] {
            assert!(!accept_again_at_once(&Error::from(k)), "{k:?}: wait first");
        }
        #[cfg(windows)]
        assert!(
            !accept_again_at_once(&Error::from_raw_os_error(10024)),
            "WSAEMFILE"
        );
        #[cfg(not(windows))]
        assert!(
            !accept_again_at_once(&Error::from_raw_os_error(24)),
            "EMFILE"
        );
    }
}
