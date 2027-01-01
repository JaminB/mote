//! What the page may change about the bridge, and the one file that remembers it.
//!
//! The page sends a JSON patch of a closed set of typed fields; nothing it sends is written as
//! it came: every value is checked here, and the bridge writes its own serialisation to the one
//! fixed file `<data>/settings.json`. No field names a path, a host or a command.
//!
//! Some fields apply at once (`LIVE`); the rest when the bridge next starts (`AT_START`), which
//! the page can ask for with `POST /restart`. A start flag (`--lan`, `--cache-limit`) wins over
//! the file, and the field is then `locked`: the page sees it but cannot change it.

use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

pub const FILE: &str = "settings.json";
const VERSION: u64 = 1;

pub const MIN_CACHE: u64 = 500_000_000;
pub const MAX_CACHE: u64 = 1 << 50; // 1 PiB: anything larger is a typo
pub const MIN_RATE: u64 = 16 * 1024; // bytes/s; below this a torrent barely moves
                                     // librqbit 9.1 hands the rate to governor as its burst, and governor's period (1e9 ns / rate) bottoms out
                                     // at 1 ns: anything above 1e9 bytes/s limits exactly like 1e9 does, so nothing higher is offered
pub const MAX_RATE: u64 = 1_000_000_000;
pub const MIN_PEERS: u64 = 5;
pub const MAX_PEERS: u64 = 500;
/// The port incoming peers reach (`peerPort`, 0.8.0): a fixed one, since a router or VPN forwards a
/// fixed port; never 0 (a port the OS picks cannot be forwarded) and never a privileged one.
pub const MIN_PEER_PORT: u64 = 1024;
pub const MAX_PEER_PORT: u64 = 65535;
/// `peerPort` null: the port one above the share listener's default (6683).
pub const PEER_PORT_DEFAULT: u16 = 6684;

/// Applied the moment they are saved.
pub const LIVE: &[&str] = &[
    "cacheLimit",
    "downLimit",
    "upLimit",
    "fetch",
    "discover",
    "autostart",
    "trackerList",
    "fromMotes",
    "health",
    "meet",
    "sharePlugins",
];
/// Applied when the bridge starts.
pub const AT_START: &[&str] = &[
    "lan",
    "dht",
    "localDiscovery",
    "upload",
    "peerLimit",
    "incoming",
    "peerPort",
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Settings {
    /// Bytes; `None`: the default (or `--cache-limit`).
    pub cache_limit: Option<u64>,
    /// Bytes per second; `None`: no limit.
    pub down_limit: Option<u64>,
    pub up_limit: Option<u64>,
    /// Plugins may fetch through the bridge (`POST /fetch`).
    pub fetch: bool,
    /// Plugins may look for media renderers on the LAN (`POST /lan/ssdp`).
    pub discover: bool,
    /// Listen on every interface, as `--lan` does.
    pub lan: bool,
    pub dht: bool,
    /// librqbit's local service discovery (multicast on the LAN).
    pub local_discovery: bool,
    /// Send pieces to other peers while fetching.
    pub upload: bool,
    /// Peers per torrent; `None`: `PEERS_DEFAULT` (250) in `lib.rs`. Held to the open-file budget.
    pub peer_limit: Option<u64>,
    /// The installed bridge starts at login (install.rs `set_autostart`).
    pub autostart: bool,
    /// The maintained public tracker list, fetched once a day (`tracklist.rs`, 0.8.0).
    pub tracker_list: bool,
    /// Play pieces a paired bridge lends this one (Mote-to-Mote streaming, `relay_pull.rs`, 0.9):
    /// only from a bridge that allowed this one and lets it stream. Applied at once. `None`: nobody chose yet, and the
    /// start does (`settle_links` in `lib.rs`): on, but off where bridges were linked already.
    pub from_motes: Option<bool>,
    /// Accept BitTorrent connections from peers on `peer_port` (0.8.0, `lib.rs` `listen_opts`).
    /// Off by default; never from a start flag or a link.
    pub incoming: bool,
    /// `None`: `PEER_PORT_DEFAULT`.
    pub peer_port: Option<u64>,
    /// Stream health: ask public trackers how many share a torrent (`POST /health`, `health.rs`).
    pub health: bool,
    /// The meeting point (`meet.rs`): tell a device on this machine's own networks which address it
    /// has there. Off by default, applied at once.
    pub meet: bool,
    /// Until 0.11 the one switch for all allowed bridges, now `Pair::plugins`: one stored as on becomes that at the
    /// next start and is not written again. To a page it says whether any pair is told, and a change is one of every pair.
    pub share_plugins: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            cache_limit: None,
            down_limit: None,
            up_limit: None,
            fetch: true,
            discover: true,
            lan: false,
            dht: true,
            local_discovery: true,
            upload: true,
            peer_limit: None,
            autostart: true,
            tracker_list: true,
            from_motes: None,
            incoming: false,
            peer_port: None,
            health: true,
            meet: false,
            share_plugins: false,
        }
    }
}

/// Which fields a start flag decides.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Locks {
    pub lan: bool,
    pub cache_limit: bool,
    /// Not the installed copy (portable, a development build, Android): start at login is off limits.
    pub autostart: bool,
}

pub const AUTOSTART_LOCKED: &str = "autostart needs the installed bridge";

impl Locks {
    pub fn names(&self) -> Vec<&'static str> {
        let mut v = Vec::new();
        if self.cache_limit {
            v.push("cacheLimit");
        }
        if self.lan {
            v.push("lan");
        }
        if self.autostart {
            v.push("autostart");
        }
        v
    }
}

fn opt(v: Option<u64>) -> Value {
    v.map_or(Value::Null, Value::from)
}

impl Settings {
    pub fn to_json(&self) -> Value {
        json!({
            "cacheLimit": opt(self.cache_limit),
            "downLimit": opt(self.down_limit),
            "upLimit": opt(self.up_limit),
            "fetch": self.fetch,
            "discover": self.discover,
            "lan": self.lan,
            "dht": self.dht,
            "localDiscovery": self.local_discovery,
            "upload": self.upload,
            "peerLimit": opt(self.peer_limit),
            "autostart": self.autostart,
            "trackerList": self.tracker_list,
            "fromMotes": self.plays_from_motes(),
            "incoming": self.incoming,
            "peerPort": opt(self.peer_port),
            "health": self.health,
            "meet": self.meet,
            "sharePlugins": self.share_plugins,
        })
    }

    pub fn plays_from_motes(&self) -> bool {
        self.from_motes.unwrap_or(true)
    }

    /// The port incoming peers are taken on, whether or not `incoming` is on.
    pub fn peer_port(&self) -> u16 {
        self.peer_port
            .and_then(|p| u16::try_from(p).ok())
            .unwrap_or(PEER_PORT_DEFAULT)
    }

    /// The start-time fields that differ: what a restart would change.
    pub fn pending(&self, running: &Settings) -> Vec<&'static str> {
        let (a, b) = (self.to_json(), running.to_json());
        AT_START
            .iter()
            .copied()
            .filter(|k| a[*k] != b[*k])
            .collect()
    }

    /// Apply a patch from the page: an object of known fields only, each checked. All or nothing.
    pub fn patch(&self, body: &[u8], locks: Locks) -> Result<Settings, String> {
        let v: Value = serde_json::from_slice(body).map_err(|_| "body must be a JSON object")?;
        let Value::Object(m) = v else {
            return Err("body must be a JSON object".into());
        };
        if m.is_empty() {
            return Err("nothing to change".into());
        }
        let mut s = self.clone();
        for (k, v) in &m {
            if (k == "lan" && locks.lan) || (k == "cacheLimit" && locks.cache_limit) {
                return Err(format!("{k} is set by a start flag"));
            }
            if k == "autostart" && locks.autostart {
                return Err(AUTOSTART_LOCKED.into());
            }
            match k.as_str() {
                "cacheLimit" => s.cache_limit = size(k, v, MIN_CACHE, MAX_CACHE)?,
                "downLimit" => s.down_limit = size(k, v, MIN_RATE, MAX_RATE)?,
                "upLimit" => s.up_limit = size(k, v, MIN_RATE, MAX_RATE)?,
                "peerLimit" => s.peer_limit = size(k, v, MIN_PEERS, MAX_PEERS)?,
                "fetch" => s.fetch = boolean(k, v)?,
                "discover" => s.discover = boolean(k, v)?,
                "lan" => s.lan = boolean(k, v)?,
                "dht" => s.dht = boolean(k, v)?,
                "localDiscovery" => s.local_discovery = boolean(k, v)?,
                "upload" => s.upload = boolean(k, v)?,
                "autostart" => s.autostart = boolean(k, v)?,
                "trackerList" => s.tracker_list = boolean(k, v)?,
                "fromMotes" => s.from_motes = Some(boolean(k, v)?),
                "incoming" => s.incoming = boolean(k, v)?,
                "peerPort" => s.peer_port = size(k, v, MIN_PEER_PORT, MAX_PEER_PORT)?,
                "health" => s.health = boolean(k, v)?,
                "meet" => s.meet = boolean(k, v)?,
                "sharePlugins" => s.share_plugins = boolean(k, v)?,
                _ => return Err(format!("unknown setting {k:?}")),
            }
        }
        Ok(s)
    }

    /// Read back a file this module wrote. Anything else is an error (the caller sets it aside).
    pub fn parse_file(bytes: &[u8]) -> Result<Settings, String> {
        let v: Value = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
        let Value::Object(mut m) = v else {
            return Err("not an object".into());
        };
        if m.remove("v") != Some(Value::from(VERSION)) {
            return Err("written by another version".into());
        }
        if m.is_empty() {
            return Ok(Settings::default());
        }
        Settings::default().patch(&Value::Object(m).to_string().into_bytes(), Locks::default())
    }

    pub fn file_bytes(&self) -> Vec<u8> {
        let mut m: Map<String, Value> = match self.to_json() {
            Value::Object(m) => m,
            _ => unreachable!(),
        };
        m.insert("v".into(), Value::from(VERSION));
        // on is the default: written only when off, so a file of a bridge where nobody turned it
        // off still reads in a 0.7.x bridge (which sets aside a file with a field it does not know)
        if self.tracker_list {
            m.remove("trackerList");
        }
        // streaming from other Motes only once it was chosen: a file without it has no answer yet
        if self.from_motes.is_none() {
            m.remove("fromMotes");
        }
        // the same for incoming connections (off) and their port (the default)
        if !self.incoming {
            m.remove("incoming");
        }
        if self.peer_port.is_none() {
            m.remove("peerPort");
        }
        // stream health (on) as trackerList: written only when off
        if self.health {
            m.remove("health");
        }
        // the meeting point (off): written only when on, since a bridge before 0.10 sets aside a file that says it
        if !self.meet {
            m.remove("meet");
        }
        // and telling allowed bridges which plugins are here (off)
        if !self.share_plugins {
            m.remove("sharePlugins");
        }
        serde_json::to_vec_pretty(&Value::Object(m)).unwrap_or_default()
    }
}

fn boolean(k: &str, v: &Value) -> Result<bool, String> {
    v.as_bool()
        .ok_or_else(|| format!("{k} must be true or false"))
}

/// A whole number within bounds, or null for "the default / no limit".
fn size(k: &str, v: &Value, min: u64, max: u64) -> Result<Option<u64>, String> {
    if v.is_null() {
        return Ok(None);
    }
    match v.as_u64() {
        Some(n) if (min..=max).contains(&n) => Ok(Some(n)),
        _ => Err(format!(
            "{k} must be null or a whole number from {min} to {max}"
        )),
    }
}

/// The settings file: read at start; an unreadable or newer one is set aside, never deleted.
/// The saved settings, or the defaults when there is no file. A file that cannot be read or used is
/// moved aside first; `None` when even that fails, so the page cannot save over a file nobody kept.
pub fn load(dir: &Path, now: u64) -> Option<Settings> {
    let p = dir.join(FILE);
    let problem = match std::fs::read(&p) {
        Ok(b) => match Settings::parse_file(&b) {
            Ok(s) => return Some(s),
            Err(e) => e,
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some(Settings::default()),
        Err(e) => format!("cannot read it: {e}"),
    };
    let to = dir.join(format!("{FILE}.unusable-{now}"));
    match std::fs::rename(&p, &to) {
        Ok(()) => {
            elogln!("settings: {problem}; moved to {FILE}.unusable-{now}");
            Some(Settings::default())
        }
        Err(e) => {
            elogln!(
                "settings: {problem}, and it could not be moved aside ({e}); settings from the page are off until {FILE} is fixed"
            );
            None
        }
    }
}

pub fn save(dir: &Path, s: &Settings) -> std::io::Result<()> {
    let tmp: PathBuf = dir.join(format!("{FILE}.tmp"));
    std::fs::write(&tmp, s.file_bytes())?;
    std::fs::rename(&tmp, dir.join(FILE))
}

/// Why `peer` cannot be the incoming port: it is the API's (`api`) or the share listener's
/// (`share`, the saved one or 6683). `None`: it may be. Checked when the page saves and at start.
pub fn port_clash(peer: u16, api: u16, share: u16) -> Option<&'static str> {
    if peer == api {
        Some("peerPort is the bridge's own port")
    } else if peer == share {
        Some("peerPort is the share port")
    } else {
        None
    }
}

/// Why a save from the page (`cur` to `next`) is refused for its incoming port: only a save that
/// leaves incoming on and turns it on or moves its port, so turning it off, or another field, is
/// never refused for a port that came to clash meanwhile (the start then runs outbound only).
pub fn save_clash(cur: &Settings, next: &Settings, api: u16, share: u16) -> Option<&'static str> {
    // one saved before 0.10.2 goes on working, and the door leaves that port alone
    if crate::door::HERE
        && next.peer_port != cur.peer_port
        && crate::door::PORTS.contains(&next.peer_port())
    {
        return Some("peerPort is a port where browsers look for the bridge");
    }
    let changed = next.incoming != cur.incoming || next.peer_port != cur.peer_port;
    if !next.incoming || !changed {
        return None;
    }
    port_clash(next.peer_port(), api, share)
}

/// `MOTE_RESUME=<port>.<token>`: set only by the bridge when it restarts itself, so the page
/// stays paired. Anything malformed is ignored (a fresh port and token are chosen).
pub fn parse_resume(s: &str) -> Option<(u16, String)> {
    let (p, t) = s.split_once('.')?;
    let port: u16 = p.parse().ok().filter(|p| *p >= 1024)?;
    let ok = t.len() == 32
        && t.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    ok.then(|| (port, t.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn patch(s: &str) -> Result<Settings, String> {
        Settings::default().patch(s.as_bytes(), Locks::default())
    }

    #[test]
    fn accepts_every_field_within_bounds() {
        let s = patch(r#"{"cacheLimit":1000000000,"downLimit":16384,"upLimit":1000000000,"fetch":false,"discover":false,"lan":true,"dht":false,"localDiscovery":false,"upload":false,"peerLimit":5}"#).unwrap();
        assert_eq!(s.cache_limit, Some(1_000_000_000));
        assert_eq!((s.down_limit, s.up_limit), (Some(16384), Some(MAX_RATE)));
        assert!(!s.fetch && !s.discover && s.lan && !s.dht && !s.local_discovery && !s.upload);
        assert_eq!(s.peer_limit, Some(5));
        // null goes back to the default
        let back = s
            .patch(
                br#"{"cacheLimit":null,"downLimit":null,"peerLimit":null}"#,
                Locks::default(),
            )
            .unwrap();
        assert_eq!(
            (back.cache_limit, back.down_limit, back.peer_limit),
            (None, None, None)
        );
    }

    #[test]
    fn refuses_anything_else_and_changes_nothing() {
        for bad in [
            "",
            "[]",
            "{}",
            "null",
            r#"{"cacheDir":"C:\\"}"#,
            r#"{"fetch":"yes"}"#,
            r#"{"fetch":1}"#,
            r#"{"cacheLimit":499999999}"#,
            r#"{"cacheLimit":1.5e9}"#,
            r#"{"cacheLimit":-1}"#,
            r#"{"cacheLimit":"1GB"}"#,
            r#"{"downLimit":1024}"#,
            r#"{"upLimit":1000000001}"#,
            r#"{"peerLimit":4}"#,
            r#"{"peerLimit":501}"#,
            r#"{"dht":false,"site":"https://evil.example"}"#,
            r#"{"dht":false,"__proto__":{}}"#,
        ] {
            assert!(patch(bad).is_err(), "accepted {bad}");
        }
    }

    #[test]
    fn a_start_flag_locks_its_field() {
        let locks = Locks {
            lan: true,
            cache_limit: true,
            autostart: false,
        };
        let d = Settings::default();
        assert!(d.patch(br#"{"lan":false}"#, locks).is_err());
        assert!(d.patch(br#"{"cacheLimit":null}"#, locks).is_err());
        assert!(d.patch(br#"{"dht":false}"#, locks).is_ok());
        assert_eq!(locks.names(), ["cacheLimit", "lan"]);
        assert!(Locks::default().names().is_empty());
    }

    #[test]
    fn autostart_only_on_the_installed_bridge() {
        let d = Settings::default();
        assert!(d.autostart, "on by default");
        let s = patch(r#"{"autostart":false}"#).unwrap();
        assert!(!s.autostart);
        assert!(
            s.patch(br#"{"autostart":true}"#, Locks::default())
                .unwrap()
                .autostart
        );
        for bad in [
            r#"{"autostart":"yes"}"#,
            r#"{"autostart":null}"#,
            r#"{"autostart":0}"#,
        ] {
            assert!(patch(bad).is_err(), "accepted {bad}");
        }
        let portable = Locks {
            autostart: true,
            ..Locks::default()
        };
        assert_eq!(
            d.patch(br#"{"autostart":false}"#, portable).unwrap_err(),
            AUTOSTART_LOCKED
        );
        assert!(d.patch(br#"{"upload":false}"#, portable).is_ok());
        assert_eq!(portable.names(), ["autostart"]);
        assert!(LIVE.contains(&"autostart") && !AT_START.contains(&"autostart"));
        // round trip, and a file written before 0.6 (no autostart) reads as on
        assert_eq!(Settings::parse_file(&s.file_bytes()).unwrap(), s);
        assert!(
            Settings::parse_file(br#"{"v":1,"dht":false}"#)
                .unwrap()
                .autostart
        );
    }

    /// 0.8.0: the maintained tracker list, on by default, applied at once.
    #[test]
    fn the_tracker_list_is_a_switch_on_by_default() {
        let d = Settings::default();
        assert!(d.tracker_list, "on by default");
        let off = patch(r#"{"trackerList":false}"#).unwrap();
        assert!(!off.tracker_list);
        assert_eq!(
            off,
            Settings {
                tracker_list: false,
                ..d.clone()
            },
            "nothing else"
        );
        assert!(
            off.patch(br#"{"trackerList":true}"#, Locks::default())
                .unwrap()
                .tracker_list
        );
        for bad in [
            r#"{"trackerList":"yes"}"#,
            r#"{"trackerList":null}"#,
            r#"{"trackerList":1}"#,
            r#"{"trackerList":"https://evil.example/list.txt"}"#,
            r#"{"trackerList":{"url":"https://evil.example"}}"#,
            r#"{"trackerListUrl":"https://evil.example"}"#,
        ] {
            assert!(patch(bad).is_err(), "accepted {bad}");
        }
        assert!(LIVE.contains(&"trackerList") && !AT_START.contains(&"trackerList"));
        // round trip, and a file written before 0.8.0 (no trackerList) reads as on
        assert_eq!(Settings::parse_file(&off.file_bytes()).unwrap(), off);
        assert!(
            Settings::parse_file(br#"{"v":1,"dht":false}"#)
                .unwrap()
                .tracker_list
        );
        assert!(Settings::parse_file(br#"{"v":1,"trackerList":"off"}"#).is_err());
        // written only when off: a file where nobody turned it off still reads in a 0.7.x bridge
        let on = String::from_utf8(d.file_bytes()).unwrap();
        assert!(!on.contains("trackerList"), "{on}");
        assert_eq!(Settings::parse_file(on.as_bytes()).unwrap(), d);
        let written = String::from_utf8(off.file_bytes()).unwrap();
        assert!(written.contains("\"trackerList\": false"), "{written}");
        assert_eq!(d.to_json()["trackerList"], true, "/bridge still says it");
        assert!(off.pending(&d).is_empty(), "nothing waits for a restart");
    }

    /// 0.9: streaming from other Motes, applied at once, a boolean and nothing else.
    #[test]
    fn from_motes_is_a_switch_on_unless_something_was_chosen() {
        let d = Settings::default();
        assert!(d.plays_from_motes(), "on by default");
        let on = patch(r#"{"fromMotes":true}"#).unwrap();
        assert_eq!(
            on,
            Settings {
                from_motes: Some(true),
                ..d.clone()
            },
            "nothing else"
        );
        assert!(!on
            .patch(br#"{"fromMotes":false}"#, Locks::default())
            .unwrap()
            .plays_from_motes());
        for bad in [
            r#"{"fromMotes":"yes"}"#,
            r#"{"fromMotes":null}"#,
            r#"{"fromMotes":1}"#,
            r#"{"fromMotes":"192.168.1.20"}"#,
            r#"{"fromMotes":{"pid":"p1234567"}}"#,
            r#"{"fromMote":true}"#,
        ] {
            assert!(patch(bad).is_err(), "accepted {bad}");
        }
        assert!(LIVE.contains(&"fromMotes") && !AT_START.contains(&"fromMotes"));
        assert_eq!(Settings::parse_file(&on.file_bytes()).unwrap(), on);
        let old = Settings::parse_file(br#"{"v":1,"dht":false}"#).unwrap();
        assert_eq!(old.from_motes, None, "nothing chosen");
        assert!(Settings::parse_file(br#"{"v":1,"fromMotes":"off"}"#).is_err());
        let none = String::from_utf8(d.file_bytes()).unwrap();
        assert!(!none.contains("fromMotes"), "only once chosen: {none}");
        for s in [on, patch(r#"{"fromMotes":false}"#).unwrap()] {
            assert_eq!(Settings::parse_file(&s.file_bytes()).unwrap(), s);
        }
        assert_eq!(d.to_json()["fromMotes"], true, "/bridge says it");
    }

    /// Stream health, on by default, applied at once; a boolean and nothing else (no tracker,
    /// host or address can be named).
    #[test]
    fn stream_health_is_a_switch_on_by_default() {
        let d = Settings::default();
        assert!(d.health, "on by default");
        let off = patch(r#"{"health":false}"#).unwrap();
        assert_eq!(
            off,
            Settings {
                health: false,
                ..d.clone()
            },
            "nothing else"
        );
        assert!(
            off.patch(br#"{"health":true}"#, Locks::default())
                .unwrap()
                .health
        );
        for bad in [
            r#"{"health":"on"}"#,
            r#"{"health":null}"#,
            r#"{"health":1}"#,
            r#"{"health":{"trackers":["udp://t.example.org:1337"]}}"#,
            r#"{"healthTrackers":["udp://t.example.org:1337"]}"#,
        ] {
            assert!(patch(bad).is_err(), "accepted {bad}");
        }
        assert!(LIVE.contains(&"health") && !AT_START.contains(&"health"));
        assert_eq!(Settings::parse_file(&off.file_bytes()).unwrap(), off);
        let on = String::from_utf8(d.file_bytes()).unwrap();
        assert!(!on.contains("health"), "written only when off: {on}");
        assert!(
            Settings::parse_file(br#"{"v":1,"dht":false}"#)
                .unwrap()
                .health
        );
        assert!(Settings::parse_file(br#"{"v":1,"health":"off"}"#).is_err());
        assert_eq!(d.to_json()["health"], true);
        assert!(off.pending(&d).is_empty(), "nothing waits for a restart");
    }

    /// The meeting point, off by default, applied at once; a boolean and nothing else (no address,
    /// port or device can be named).
    #[test]
    fn meet_is_a_switch_off_by_default() {
        let d = Settings::default();
        assert!(!d.meet, "off by default");
        let on = patch(r#"{"meet":true}"#).unwrap();
        assert_eq!(
            on,
            Settings {
                meet: true,
                ..d.clone()
            },
            "nothing else"
        );
        assert!(
            !on.patch(br#"{"meet":false}"#, Locks::default())
                .unwrap()
                .meet
        );
        for bad in [
            r#"{"meet":"on"}"#,
            r#"{"meet":null}"#,
            r#"{"meet":1}"#,
            r#"{"meet":6683}"#,
            r#"{"meet":"192.168.1.20"}"#,
            r#"{"meet":{"on":true,"port":6683}}"#,
            r#"{"meet":true,"meetPort":6683}"#,
        ] {
            assert!(patch(bad).is_err(), "accepted {bad}");
        }
        assert!(LIVE.contains(&"meet") && !AT_START.contains(&"meet"));
        assert!(on.pending(&d).is_empty(), "nothing waits for a restart");
        assert_eq!(Settings::parse_file(&on.file_bytes()).unwrap(), on);
        assert!(
            !Settings::parse_file(br#"{"v":1,"dht":false}"#)
                .unwrap()
                .meet,
            "a file from before it reads as off"
        );
        assert!(Settings::parse_file(br#"{"v":1,"meet":"on"}"#).is_err());
        let off = String::from_utf8(d.file_bytes()).unwrap();
        assert!(!off.contains("meet"), "written only when on: {off}");
        let written = String::from_utf8(on.file_bytes()).unwrap();
        assert!(written.contains("\"meet\": true"), "{written}");
        assert_eq!(d.to_json()["meet"], false, "/bridge says it");
    }

    /// Telling allowed bridges which plugins are here, off by default, applied at once; a boolean and
    /// nothing else (no plugin, bridge or link can be named).
    #[test]
    fn share_plugins_is_a_switch_off_by_default() {
        let d = Settings::default();
        assert!(!d.share_plugins, "off by default");
        let on = patch(r#"{"sharePlugins":true}"#).unwrap();
        assert_eq!(
            on,
            Settings {
                share_plugins: true,
                ..d.clone()
            },
            "nothing else"
        );
        assert!(
            !on.patch(br#"{"sharePlugins":false}"#, Locks::default())
                .unwrap()
                .share_plugins
        );
        for bad in [
            r#"{"sharePlugins":"on"}"#,
            r#"{"sharePlugins":null}"#,
            r#"{"sharePlugins":1}"#,
            r#"{"sharePlugins":["org.example.one"]}"#,
            r#"{"sharePlugins":{"pid":"p1234567"}}"#,
            r#"{"shareplugins":true}"#,
            r#"{"sharePlugins":true,"shareLinks":true}"#,
        ] {
            assert!(patch(bad).is_err(), "accepted {bad}");
        }
        assert!(LIVE.contains(&"sharePlugins") && !AT_START.contains(&"sharePlugins"));
        assert!(on.pending(&d).is_empty(), "nothing waits for a restart");
        assert_eq!(Settings::parse_file(&on.file_bytes()).unwrap(), on);
        assert!(
            !Settings::parse_file(br#"{"v":1,"meet":true}"#)
                .unwrap()
                .share_plugins,
            "a file from before it reads as off"
        );
        assert!(Settings::parse_file(br#"{"v":1,"sharePlugins":"on"}"#).is_err());
        let off = String::from_utf8(d.file_bytes()).unwrap();
        assert!(!off.contains("sharePlugins"), "written only when on: {off}");
        let written = String::from_utf8(on.file_bytes()).unwrap();
        assert!(written.contains("\"sharePlugins\": true"), "{written}");
        assert_eq!(d.to_json()["sharePlugins"], false, "/bridge says it");
    }

    /// Stream health and streaming from other Motes together: each written only when it differs
    /// from its default (health off, fromMotes chosen), a file with both reads back, one with neither
    /// holds neither, and the settings JSON names both.
    #[test]
    fn health_and_from_motes_live_side_by_side() {
        let d = Settings::default();
        let both = patch(r#"{"health":false,"fromMotes":true}"#).unwrap();
        let file = String::from_utf8(both.file_bytes()).unwrap();
        assert!(
            file.contains("\"health\": false") && file.contains("\"fromMotes\": true"),
            "{file}"
        );
        assert_eq!(Settings::parse_file(&both.file_bytes()).unwrap(), both);
        let plain = String::from_utf8(d.file_bytes()).unwrap();
        assert!(
            !plain.contains("health") && !plain.contains("fromMotes"),
            "{plain}"
        );
        assert_eq!(
            (
                d.to_json()["health"].clone(),
                d.to_json()["fromMotes"].clone()
            ),
            (json!(true), json!(true))
        );
        assert!(LIVE.contains(&"health") && LIVE.contains(&"fromMotes"));
    }

    /// 0.8.0: incoming connections, off by default, on one port of the owner's choosing, both
    /// applied at start.
    #[test]
    fn incoming_is_off_by_default_and_its_port_a_whole_number_in_bounds() {
        let d = Settings::default();
        assert!(!d.incoming, "off by default");
        assert_eq!((d.peer_port, d.peer_port()), (None, 6684));
        for (ok, incoming, port) in [
            (r#"{"incoming":true}"#, true, None),
            (r#"{"peerPort":1024}"#, false, Some(1024)),
            (r#"{"peerPort":65535}"#, false, Some(65535)),
            (r#"{"peerPort":null}"#, false, None),
            (r#"{"incoming":true,"peerPort":50000}"#, true, Some(50000)),
        ] {
            let s = patch(ok).unwrap_or_else(|e| panic!("refused {ok}: {e}"));
            assert_eq!((s.incoming, s.peer_port), (incoming, port), "{ok}");
            let rest = Settings {
                incoming: false,
                peer_port: None,
                ..s.clone()
            };
            assert_eq!(rest, d, "nothing else changes: {ok}");
        }
        assert_eq!(patch(r#"{"peerPort":50000}"#).unwrap().peer_port(), 50000);
        assert_eq!(patch(r#"{"peerPort":1024}"#).unwrap().peer_port(), 1024);
        assert_eq!(patch(r#"{"peerPort":65535}"#).unwrap().peer_port(), 65535);
        // null goes back to the default
        let on = patch(r#"{"incoming":true,"peerPort":50000}"#).unwrap();
        let back = on
            .patch(br#"{"incoming":false,"peerPort":null}"#, Locks::default())
            .unwrap();
        assert_eq!(back, d);
        for bad in [
            r#"{"incoming":1}"#,
            r#"{"incoming":null}"#,
            r#"{"incoming":"on"}"#,
            r#"{"peerPort":0}"#,
            r#"{"peerPort":1023}"#,
            r#"{"peerPort":65536}"#,
            r#"{"peerPort":"6684"}"#,
            r#"{"peerPort":6684.5}"#,
            r#"{"peerPort":-1}"#,
            r#"{"peerHost":"x"}"#,
            r#"{"listenAddr":"0.0.0.0"}"#,
            r#"{"incoming":true,"utp":true}"#,
            r#"{"incoming":true,"upnp":true}"#,
        ] {
            assert!(patch(bad).is_err(), "accepted {bad}");
        }
        // both wait for a restart, never applied at once, never locked by a start flag
        for k in ["incoming", "peerPort"] {
            assert!(AT_START.contains(&k) && !LIVE.contains(&k), "{k}");
        }
        let all = Locks {
            lan: true,
            cache_limit: true,
            autostart: true,
        };
        assert!(!all.names().contains(&"incoming"));
        assert!(d.patch(br#"{"incoming":true}"#, all).is_ok());
        assert_eq!(on.pending(&d), ["incoming", "peerPort"]);
        assert_eq!(
            patch(r#"{"peerPort":7000}"#).unwrap().pending(&d),
            ["peerPort"]
        );
    }

    #[test]
    fn the_file_holds_incoming_only_when_it_is_not_the_default() {
        let d = Settings::default();
        // the defaults are not written: a 0.7.x bridge still reads the file
        let plain = String::from_utf8(d.file_bytes()).unwrap();
        assert!(
            !plain.contains("incoming") && !plain.contains("peerPort"),
            "{plain}"
        );
        assert_eq!(Settings::parse_file(plain.as_bytes()).unwrap(), d);
        // a file without the keys (before 0.8.0) reads as off and the default port
        let old = Settings::parse_file(br#"{"v":1,"dht":false}"#).unwrap();
        assert_eq!((old.incoming, old.peer_port), (false, None));
        // otherwise each is written, and reads back
        for s in [
            patch(r#"{"incoming":true}"#).unwrap(),
            patch(r#"{"peerPort":50000}"#).unwrap(),
            patch(r#"{"incoming":true,"peerPort":1024}"#).unwrap(),
        ] {
            let w = String::from_utf8(s.file_bytes()).unwrap();
            assert_eq!(w.contains("\"incoming\": true"), s.incoming, "{w}");
            assert_eq!(w.contains("\"peerPort\":"), s.peer_port.is_some(), "{w}");
            assert_eq!(Settings::parse_file(w.as_bytes()).unwrap(), s);
        }
        for bad in [
            &br#"{"v":1,"incoming":"yes"}"#[..],
            br#"{"v":1,"incoming":null}"#,
            br#"{"v":1,"peerPort":80}"#,
            br#"{"v":1,"peerPort":"6684"}"#,
        ] {
            assert!(Settings::parse_file(bad).is_err());
        }
        // /bridge always says both
        let j = d.to_json();
        assert_eq!(
            (j["incoming"].clone(), j["peerPort"].clone()),
            (json!(false), Value::Null)
        );
    }

    /// Not newly; one of before 0.10.2 stays, whatever else is saved.
    #[test]
    fn the_ports_where_browsers_look_are_not_taken_anew() {
        let why =
            crate::door::HERE.then_some("peerPort is a port where browsers look for the bridge");
        let clash = |cur: &Settings, next: &Settings| save_clash(cur, next, 50123, 6683);
        let of = |incoming, port| Settings {
            incoming,
            peer_port: port,
            ..Default::default()
        };
        for p in crate::door::PORTS.map(u64::from) {
            for incoming in [true, false] {
                let had = of(incoming, Some(p));
                assert_eq!(clash(&of(incoming, None), &had), why, "newly");
                assert_eq!(clash(&of(incoming, Some(p + 1)), &had), why, "moved there");
                assert_eq!(clash(&had, &of(incoming, None)), None, "away from it");
                let other = had
                    .patch(br#"{"fetch":false,"upLimit":100000}"#, Locks::default())
                    .unwrap();
                assert_eq!(clash(&had, &other), None, "another setting");
                let same = format!(r#"{{"peerPort":{p},"dht":false}}"#);
                let same = had.patch(same.as_bytes(), Locks::default()).unwrap();
                assert_eq!(clash(&had, &same), None, "saved again as it was");
                assert_eq!(clash(&had, &of(!incoming, Some(p))), None, "on or off");
            }
            // the start, and the file it reads
            assert_eq!(port_clash(p as u16, 50123, 6683), None);
            let had = of(true, Some(p));
            assert_eq!(Settings::parse_file(&had.file_bytes()), Ok(had));
            assert_eq!(clash(&of(true, None), &of(true, Some(p + 1))), None);
        }
    }

    #[test]
    fn the_incoming_port_is_never_the_api_or_the_share_port() {
        assert_eq!(
            port_clash(50123, 50123, 6683),
            Some("peerPort is the bridge's own port")
        );
        assert_eq!(
            port_clash(6683, 50123, 6683),
            Some("peerPort is the share port")
        );
        assert_eq!(port_clash(6684, 50123, 6683), None);
        assert_eq!(port_clash(6684, 6685, 6683), None);
        // an API port not known yet (a first start: the OS picks one) clashes with nothing
        assert_eq!(port_clash(6684, 0, 6683), None);
        // a save: refused only when it turns incoming on, or moves its port, onto a taken one
        let off = Settings::default();
        let on = patch(r#"{"incoming":true}"#).unwrap();
        let on_api = patch(r#"{"incoming":true,"peerPort":50123}"#).unwrap();
        let off_api = patch(r#"{"peerPort":50123}"#).unwrap();
        let on_share = patch(r#"{"incoming":true,"peerPort":6683}"#).unwrap();
        for (cur, next, want) in [
            (&off, &on_api, Some("peerPort is the bridge's own port")),
            (&on, &on_api, Some("peerPort is the bridge's own port")),
            (&off_api, &on_api, Some("peerPort is the bridge's own port")),
            (&on, &on_share, Some("peerPort is the share port")),
            (&off, &on, None),
            // turning it off, or leaving it off, is never refused
            (&on_api, &off_api, None),
            (&off, &off_api, None),
            // nothing about incoming changes: another field saves
            (&on_api, &on_api, None),
        ] {
            assert_eq!(
                save_clash(cur, next, 50123, 6683),
                want,
                "{cur:?} -> {next:?}"
            );
        }
    }

    #[test]
    fn pending_lists_only_start_time_fields_that_differ() {
        let run = Settings::default();
        let s =
            patch(r#"{"lan":true,"peerLimit":50,"fetch":false,"cacheLimit":600000000}"#).unwrap();
        assert_eq!(s.pending(&run), ["lan", "peerLimit"]);
        assert!(run.pending(&run).is_empty());
    }

    #[test]
    fn the_file_round_trips_and_refuses_other_versions() {
        let s = patch(r#"{"lan":true,"upLimit":100000,"peerLimit":40}"#).unwrap();
        assert_eq!(Settings::parse_file(&s.file_bytes()).unwrap(), s);
        assert_eq!(
            Settings::parse_file(br#"{"v":1}"#).unwrap(),
            Settings::default()
        );
        for bad in [
            &br#"{"v":2,"lan":true}"#[..],
            br#"{"lan":true}"#,
            b"garbage",
            br#"{"v":1,"lan":"on"}"#,
        ] {
            assert!(Settings::parse_file(bad).is_err());
        }
    }

    #[test]
    fn load_sets_an_unreadable_file_aside() {
        let dir = std::env::temp_dir().join(format!("mote-settings-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(load(&dir, 1), Some(Settings::default())); // no file yet
        let s = patch(r#"{"dht":false}"#).unwrap();
        save(&dir, &s).unwrap();
        assert_eq!(load(&dir, 2), Some(s));
        std::fs::write(dir.join(FILE), b"{nope").unwrap();
        assert_eq!(load(&dir, 3), Some(Settings::default()));
        assert!(dir.join(format!("{FILE}.unusable-3")).is_file());
        // a "file" that cannot be read (a directory here) and cannot be moved aside: no settings,
        // so nothing the page sends can replace it
        std::fs::create_dir_all(dir.join(FILE)).unwrap();
        std::fs::create_dir_all(dir.join(format!("{FILE}.unusable-4")).join("x")).unwrap();
        assert_eq!(load(&dir, 4), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn resume_accepts_only_a_port_and_a_token() {
        let t = "0123456789abcdef0123456789abcdef";
        assert_eq!(
            parse_resume(&format!("50123.{t}")),
            Some((50123, t.to_string()))
        );
        for bad in [
            String::new(),
            format!("80.{t}"),
            format!("70000.{t}"),
            format!("50123.{}", &t[1..]),
            format!("50123.{}", t.to_uppercase()),
            format!("50123.{t}0"),
            format!("x.{t}"),
            "50123".into(),
        ] {
            assert_eq!(parse_resume(&bad), None, "accepted {bad}");
        }
    }
}
