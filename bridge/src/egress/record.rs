// What the owner asked for: `<data>/gate.json`, and beside it `gate.held`, an empty file that stands as long as there
// is a hold or a stop. Whatever cannot be told is closed: "no record" is said only when both files are certainly not
// there, and nothing here ever turns a hold into none.
//
// The file is `{"v":1,"stop","hint","hold"}`, or `{"v":1,"unreadable":true}` where one stood that was no record. Every
// field is always there and no other is taken, so a new one needs a higher `v`: an older bridge then leaves the
// file alone and stays closed, instead of setting it aside.

use super::watch::{AdapterId, Kind};
use crate::pairing::save_private;
use serde_json::{json, Map, Value};
use std::io::{ErrorKind, Read};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::Path;
use std::sync::Arc;

pub const FILE: &str = "gate.json";
pub const HELD: &str = "gate.held";
const VERSION: u64 = 1;
/// Longer than any of ours, also of a later version.
const MOST: u64 = 64 * 1024;
/// Characters in what the system calls an adapter.
const NAME: usize = 512;

/// No `Debug` here and below, on purpose: a `Login` has none, so nothing that holds one can be printed.
#[derive(Clone, PartialEq, Eq)]
pub struct Record {
    /// The stop by hand. Only the owner's "go on" ends it.
    pub stop: bool,
    pub hold: Hold,
    /// The one-time advice was answered with "not now".
    pub hint: bool,
}

#[derive(Clone, PartialEq, Eq)]
pub enum Hold {
    Off,
    /// Torrents and plugins only through this connection.
    Vpn(AdapterId),
    /// Always a hold: a proxy that fails never leads to a direct connection.
    Proxy(Proxy),
}

#[derive(Clone, PartialEq, Eq)]
pub struct Proxy {
    pub host: Host,
    pub port: u16,
    pub login: Option<Login>,
    pub by: By,
    /// When both sites of a tampering check failed (Unix seconds). Only a proxy set anew has none again.
    pub tampered: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Host {
    V4(Ipv4Addr),
    Name(String),
}

/// Who chose the proxy.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum By {
    Owner,
    Plugin(String),
}

/// A proxy's login. Made only by `login_ok`, and from then on `log::redact` takes both parts out of every line.
#[derive(Clone)]
pub struct Login {
    user: Arc<str>,
    pass: Arc<str>,
    _hidden: [crate::log::Hidden; 2],
}

impl Login {
    pub fn user(&self) -> &str {
        &self.user
    }

    pub fn pass(&self) -> &str {
        &self.pass
    }
}

impl PartialEq for Login {
    fn eq(&self, o: &Login) -> bool {
        self.user == o.user && self.pass == o.pass
    }
}

impl Eq for Login {}

#[derive(Clone, PartialEq, Eq)]
pub enum Loaded {
    None,
    Set(Record),
    Unreadable(Bad),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Bad {
    /// It was read and is no record, now or at an earlier start.
    NotARecord,
    /// It could not be read this time. It is where it was: worth another try.
    ReadFailed,
    /// A newer bridge wrote it. It is where it was.
    Newer,
    /// `gate.held` stands without it.
    Lost,
}

/// Why bytes are no record of ours. The text names a field, never what stands in it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NotOurs {
    Newer,
    /// The record left where one stood that was none.
    Closed,
    Not(&'static str),
}

// ---- the forms ----

/// An IPv4 address or a name of plain letters; no scheme, path, port, login or IPv6 address. A name that a system could
/// take for an address in an odd spelling (`127.1`, `0x7f.1`) is none.
pub fn host_ok(s: &str) -> Option<Host> {
    if let Ok(a) = s.parse() {
        return Some(Host::V4(a));
    }
    let name = s.to_ascii_lowercase();
    let label = |l: &str| {
        (1..=63).contains(&l.len())
            && l.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
            && !l.starts_with('-')
            && !l.ends_with('-')
    };
    let last = name.rsplit('.').next().unwrap_or("");
    let number = last.bytes().all(|b| b.is_ascii_digit())
        || last
            .strip_prefix("0x")
            .is_some_and(|h| h.bytes().all(|b| b.is_ascii_hexdigit()));
    (name.len() <= 253 && name.split('.').all(label) && !number).then_some(Host::Name(name))
}

/// May the bridge speak SOCKS5 to this address? Asked again after each lookup of a name. A proxy at home or on this
/// computer (a net of one's own devices such as Tailscale counts as home) only when the owner typed it: a plugin's
/// must be a public one. Never one of the bridge's own ports.
pub fn addr_allowed(addr: SocketAddr, by: &By, own_ports: &[u16]) -> bool {
    use crate::netguard::{ip_public, v4_private};
    if addr.port() == 0 || own_ports.contains(&addr.port()) {
        return false;
    }
    let ip = addr.ip().to_canonical();
    let home = match ip {
        IpAddr::V4(a) => a.is_loopback() || v4_private(a) || crate::share::v4_cgnat(a),
        IpAddr::V6(a) => a.is_loopback() || a.is_unique_local(),
    };
    ip_public(ip) || (home && *by == By::Owner)
}

/// RFC 1929 has room for 255 bytes each, and none for an empty one.
pub fn login_ok(user: &str, pass: &str) -> Option<Login> {
    let ok = |s: &str| (1..=255).contains(&s.len()) && !s.chars().any(char::is_control);
    (ok(user) && ok(pass)).then(|| Login {
        user: user.into(),
        pass: pass.into(),
        _hidden: [crate::log::hide(user), crate::log::hide(pass)],
    })
}

/// `owner`, or `plugin:<id>`.
pub fn by_ok(s: &str) -> Option<By> {
    match s.strip_prefix("plugin:") {
        Some(id) => crate::plugins::id_ok(id).then(|| By::Plugin(id.into())),
        None => (s == "owner").then_some(By::Owner),
    }
}

impl By {
    pub fn word(&self) -> String {
        match self {
            By::Owner => "owner".into(),
            By::Plugin(id) => format!("plugin:{id}"),
        }
    }
}

impl Host {
    pub fn text(&self) -> String {
        match self {
            Host::V4(a) => a.to_string(),
            Host::Name(n) => n.clone(),
        }
    }
}

// ---- the file ----

/// An object with exactly these fields.
fn object<'a>(v: &'a Value, fields: &[&str]) -> Option<&'a Map<String, Value>> {
    v.as_object()
        .filter(|o| o.len() == fields.len() && fields.iter().all(|f| o.contains_key(*f)))
}

/// `null`, or what `read` makes of it.
fn maybe<T>(v: &Value, read: impl Fn(&Value) -> Option<T>) -> Option<Option<T>> {
    if v.is_null() {
        return Some(None);
    }
    read(v).map(Some)
}

pub fn parse_file(bytes: &[u8]) -> Result<Record, NotOurs> {
    use NotOurs::Not;
    let v: Value = serde_json::from_slice(bytes).map_err(|_| Not("not JSON"))?;
    match v.get("v").and_then(Value::as_u64) {
        Some(VERSION) => {}
        Some(n) if n > VERSION => return Err(NotOurs::Newer),
        _ => return Err(Not("no version")),
    }
    if object(&v, &["v", "unreadable"]).is_some_and(|o| o["unreadable"] == true) {
        return Err(NotOurs::Closed);
    }
    let o = object(&v, &["v", "stop", "hint", "hold"]).ok_or(Not("other fields"))?;
    Ok(Record {
        stop: o["stop"].as_bool().ok_or(Not("stop"))?,
        hint: o["hint"].as_bool().ok_or(Not("hint"))?,
        hold: hold(&o["hold"])?,
    })
}

fn hold(v: &Value) -> Result<Hold, NotOurs> {
    let bad = |f| NotOurs::Not(f);
    match v.get("kind").and_then(Value::as_str) {
        Some("off") => object(v, &["kind"]).map(|_| Hold::Off).ok_or(bad("hold")),
        Some("vpn") => {
            let o = object(v, &["kind", "id", "name", "descr", "is"]).ok_or(bad("hold"))?;
            let text = |v: &Value| {
                let s = v.as_str()?;
                (!s.is_empty() && s.chars().count() <= NAME).then(|| s.to_string())
            };
            Ok(Hold::Vpn(AdapterId {
                id: maybe(&o["id"], text).ok_or(bad("id"))?,
                name: text(&o["name"]).ok_or(bad("name"))?,
                descr: maybe(&o["descr"], text).ok_or(bad("descr"))?,
                kind: o["is"].as_str().and_then(Kind::of_word).ok_or(bad("is"))?,
            }))
        }
        Some("proxy") => {
            let fields = ["kind", "host", "port", "login", "by", "tampered"];
            let o = object(v, &fields).ok_or(bad("hold"))?;
            let port = o["port"].as_u64().and_then(|p| u16::try_from(p).ok());
            let login = |v: &Value| {
                let o = object(v, &["user", "pass"])?;
                login_ok(o["user"].as_str()?, o["pass"].as_str()?)
            };
            Ok(Hold::Proxy(Proxy {
                host: o["host"].as_str().and_then(host_ok).ok_or(bad("host"))?,
                port: port.filter(|p| *p > 0).ok_or(bad("port"))?,
                login: maybe(&o["login"], login).ok_or(bad("login"))?,
                by: o["by"].as_str().and_then(by_ok).ok_or(bad("by"))?,
                tampered: maybe(&o["tampered"], Value::as_u64).ok_or(bad("tampered"))?,
            }))
        }
        _ => Err(bad("hold")),
    }
}

/// With the login: only for the file.
pub fn file_bytes(r: &Record) -> Vec<u8> {
    let hold = match &r.hold {
        Hold::Off => json!({ "kind": "off" }),
        Hold::Vpn(a) => json!({
            "kind": "vpn", "id": a.id, "name": a.name, "descr": a.descr, "is": a.kind.word(),
        }),
        Hold::Proxy(p) => json!({
            "kind": "proxy", "host": p.host.text(), "port": p.port, "by": p.by.word(), "tampered": p.tampered,
            "login": p.login.as_ref().map(|l| json!({ "user": l.user(), "pass": l.pass() })),
        }),
    };
    json!({ "v": VERSION, "stop": r.stop, "hint": r.hint, "hold": hold })
        .to_string()
        .into_bytes()
}

/// What a page may see of it: that there is a login, never the login.
pub fn to_json(r: &Record) -> Value {
    let (hold, proxy) = match &r.hold {
        Hold::Off => (Value::Null, Value::Null),
        Hold::Vpn(a) => (json!({ "kind": "vpn", "name": a.name }), Value::Null),
        Hold::Proxy(p) => (
            json!({ "kind": "proxy" }),
            json!({
                "host": p.host.text(), "port": p.port, "auth": p.login.is_some(), "by": p.by.word(),
            }),
        ),
    };
    json!({ "stop": r.stop, "hint": !r.hint, "hold": hold, "proxy": proxy })
}

// ---- the disk ----

/// Is there something of this name, a link that leads nowhere too?
fn there(p: &Path) -> Result<bool, Bad> {
    there_is(std::fs::symlink_metadata(p).map(|_| ()))
}

fn there_is(asked: std::io::Result<()>) -> Result<bool, Bad> {
    match asked {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(_) => Err(Bad::ReadFailed),
    }
}

/// The record in `dir`, which is only read: for a bridge that goes by another one's record.
pub fn read(dir: &Path) -> Loaded {
    match look(dir) {
        Ok(Some(b)) => match parse_file(&b) {
            Ok(r) => Loaded::Set(r),
            Err(NotOurs::Newer) => Loaded::Unreadable(Bad::Newer),
            Err(_) => Loaded::Unreadable(Bad::NotARecord),
        },
        Ok(None) => Loaded::None,
        Err(b) => Loaded::Unreadable(b),
    }
}

/// The bytes of `gate.json`; `None` when nothing was ever set.
fn look(dir: &Path) -> Result<Option<Vec<u8>>, Bad> {
    // a drive or a share that is away says "not found" as well
    let whole = std::path::absolute(dir).map_err(|_| Bad::ReadFailed)?;
    let at = crate::space::existing(&whole).and_then(|d| std::fs::canonicalize(d).ok());
    if !at.is_some_and(|d| d.is_dir()) {
        return Err(Bad::ReadFailed);
    }
    let file = dir.join(FILE);
    let here = there(&file)?;
    // asked after the record: `save` writes it before, so a hold set meanwhile is not missed
    let held = there(&dir.join(HELD))?;
    if !here {
        return if held { Err(Bad::Lost) } else { Ok(None) };
    }
    let failed = |_| Bad::ReadFailed;
    if !std::fs::metadata(&file).map_err(failed)?.is_file() {
        return Err(Bad::ReadFailed);
    }
    let mut b = Vec::new();
    let f = std::fs::File::open(&file).map_err(failed)?;
    f.take(MOST + 1).read_to_end(&mut b).map_err(failed)?;
    Ok(Some(b))
}

/// The record in `dir`, this bridge's own directory. A file that was read and is no record goes aside, and a closed
/// one takes its place; every other one stays where it is, since one bad moment or one start of an older bridge must
/// not lose a good hold. `now` in Unix seconds, for the name.
pub fn load(dir: &Path, now: u64) -> Loaded {
    let got = read(dir);
    if got != Loaded::Unreadable(Bad::NotARecord) {
        return got;
    }
    // once more, for the reason: what stands there now is judged, not what stood there a moment ago
    let why = match look(dir).map(|b| b.map(|b| parse_file(&b))) {
        Ok(Some(Err(NotOurs::Not(why)))) => why,
        _ => return got,
    };
    match set_aside(dir, now) {
        Ok(to) => elogln!("{FILE}: not a record ({why}); moved to {to}. Torrents stay stopped until it is set again"),
        Err(e) => elogln!("{FILE}: not a record ({why}), and it could not be moved ({e}). Torrents stay stopped until it is set again"),
    }
    got
}

/// The witness first: from the rename on it alone says that there was something.
fn set_aside(dir: &Path, now: u64) -> std::io::Result<String> {
    witness(dir)?;
    let to = format!("{FILE}.unusable-{now}");
    std::fs::rename(dir.join(FILE), dir.join(&to))?;
    #[cfg(unix)]
    {
        // it may still hold a login
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(dir.join(&to), std::fs::Permissions::from_mode(0o600));
    }
    let closed = json!({ "v": VERSION, "unreadable": true }).to_string();
    // without it the witness says the same at the next start
    let _ = save_private(dir, FILE, closed.as_bytes());
    settle(dir);
    Ok(to)
}

fn witness(dir: &Path) -> std::io::Result<()> {
    if there(&dir.join(HELD)) == Ok(true) {
        return Ok(());
    }
    save_private(dir, HELD, b"")?;
    settle(dir);
    Ok(())
}

/// The names in the directory are on the disk too, not only what is in the files.
fn settle(_dir: &Path) {
    #[cfg(unix)]
    let _ = std::fs::File::open(_dir).and_then(|d| d.sync_all());
}

/// After an error the next start finds what was there before, or is closed. The error names no path and nothing of
/// the record.
pub fn save(dir: &Path, r: &Record) -> Result<(), String> {
    let bytes = file_bytes(r);
    // one that would not be read again would be closed for good at the next start
    if !parse_file(&bytes).is_ok_and(|b| b == *r) {
        return Err("it could not be read again".into());
    }
    let said = |e: std::io::Error| format!("could not write it ({})", e.kind());
    let out = r.hold == Hold::Off && !r.stop;
    if !out {
        witness(dir).map_err(said)?;
    }
    save_private(dir, FILE, &bytes).map_err(said)?;
    settle(dir);
    if out {
        // one that stays harms nothing while the record is there
        let _ = std::fs::remove_file(dir.join(HELD));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct Tmp(PathBuf);

    impl Tmp {
        fn new(name: &str) -> Tmp {
            let d = std::env::temp_dir().join(format!("mote-gate-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&d);
            std::fs::create_dir_all(&d).unwrap();
            Tmp(d)
        }

        fn put(&self, file: &str, b: &[u8]) {
            std::fs::write(self.0.join(file), b).unwrap();
        }

        fn names(&self) -> Vec<String> {
            let all = std::fs::read_dir(&self.0).unwrap();
            let mut v: Vec<String> = all
                .map(|e| e.unwrap().file_name().into_string().unwrap())
                .collect();
            v.sort();
            v
        }

        fn is(&self, want: Loaded) {
            assert!(load(&self.0, 7) == want, "{:?}", self.names());
        }
    }

    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn off() -> Record {
        Record {
            stop: false,
            hold: Hold::Off,
            hint: false,
        }
    }

    fn vpn() -> Record {
        Record {
            hold: Hold::Vpn(AdapterId {
                id: Some("{0-1}".into()),
                name: "Example VPN".into(),
                descr: None,
                kind: Kind::Tunnel,
            }),
            ..off()
        }
    }

    fn proxy() -> Record {
        Record {
            hold: Hold::Proxy(Proxy {
                host: Host::Name("proxy.example".into()),
                port: 1080,
                login: login_ok("Gg-user-5", "Gg-pass-5"),
                by: By::Plugin("org.example.proxies".into()),
                tampered: Some(9),
            }),
            ..off()
        }
    }

    fn bad(b: Bad) -> Loaded {
        Loaded::Unreadable(b)
    }

    /// The file of `r` with one field changed (`None`: taken out).
    fn with(r: &Record, at: &[&str], to: Option<Value>) -> Vec<u8> {
        let mut v: Value = serde_json::from_slice(&file_bytes(r)).unwrap();
        let (last, way) = at.split_last().unwrap();
        let o = way.iter().fold(&mut v, |v, k| &mut v[*k]);
        let o = o.as_object_mut().unwrap();
        match to {
            Some(x) => o.insert(last.to_string(), x),
            None => o.remove(*last),
        };
        v.to_string().into_bytes()
    }

    #[test]
    fn parse_file_reads_back_what_was_written() {
        let stopped = Record {
            stop: true,
            hint: true,
            ..off()
        };
        for r in [off(), stopped, vpn(), proxy()] {
            assert!(parse_file(&file_bytes(&r)) == Ok(r));
        }
    }

    #[test]
    fn parse_file_takes_every_good_field() {
        let long = "x".repeat(NAME);
        for (r, at, to) in [
            (off(), &["stop"][..], json!(true)),
            (off(), &["hint"], json!(true)),
            (vpn(), &["hold", "id"], Value::Null),
            (vpn(), &["hold", "name"], json!(long)),
            (vpn(), &["hold", "descr"], json!("Tunnel")),
            (vpn(), &["hold", "is"], json!("wifi")),
            (proxy(), &["hold", "host"], json!("127.0.0.1")),
            (proxy(), &["hold", "port"], json!(65535)),
            (proxy(), &["hold", "login"], Value::Null),
            (proxy(), &["hold", "by"], json!("owner")),
            (proxy(), &["hold", "tampered"], Value::Null),
        ] {
            let b = with(&r, at, Some(to));
            let got = parse_file(&b).unwrap_or_else(|e| panic!("{at:?}: {e:?}"));
            assert!(got != r, "{at:?}");
            assert_eq!(
                serde_json::from_slice::<Value>(&file_bytes(&got)).unwrap(),
                serde_json::from_slice::<Value>(&b).unwrap()
            );
        }
    }

    /// Every way a record can be wrong: none is a record, and none is "nothing set" on the disk.
    #[test]
    fn a_bad_field_is_unreadable_not_off() {
        let mut all: Vec<Vec<u8>> = [
            "",
            "{",
            "null",
            "[]",
            "{}",
            r#"{"v":1}"#,
            "\0\0\0\0",
            r#"{"v":1,"unreadable":false}"#,
            r#"{"v":1,"unreadable":true,"stop":false}"#,
        ]
        .iter()
        .map(|s| s.as_bytes().to_vec())
        .collect();
        let long = "x".repeat(NAME + 1);
        for (r, at, tos) in [
            (
                off(),
                &["v"][..],
                vec![json!(0), json!("1"), json!(-1), json!(1.5), json!(null)],
            ),
            (
                off(),
                &["stop"],
                vec![json!(0), json!("false"), json!(null)],
            ),
            (off(), &["hint"], vec![json!(1), json!(null)]),
            (
                off(),
                &["hold"],
                vec![json!(null), json!("off"), json!({}), json!([])],
            ),
            (
                off(),
                &["hold", "kind"],
                vec![json!("Off"), json!("both"), json!("vpn"), json!(0)],
            ),
            (
                vpn(),
                &["hold", "id"],
                vec![json!(""), json!(3), json!(long)],
            ),
            (
                vpn(),
                &["hold", "name"],
                vec![json!(""), json!(null), json!(long)],
            ),
            (
                vpn(),
                &["hold", "descr"],
                vec![json!(""), json!({}), json!(long)],
            ),
            (vpn(), &["hold", "is"], vec![json!("vpn"), json!(null)]),
            (
                proxy(),
                &["hold", "host"],
                vec![json!("socks5://a.example"), json!(null), json!(1)],
            ),
            (
                proxy(),
                &["hold", "port"],
                vec![json!(0), json!(65536), json!("1080"), json!(-1)],
            ),
            (
                proxy(),
                &["hold", "login"],
                vec![
                    json!("a:b"),
                    json!({"user": "a"}),
                    json!({"user": "", "pass": "b"}),
                ],
            ),
            (
                proxy(),
                &["hold", "by"],
                vec![json!("plugin"), json!("plugin:X"), json!(null)],
            ),
            (
                proxy(),
                &["hold", "tampered"],
                vec![json!(true), json!(-1), json!("9")],
            ),
        ] {
            all.push(with(&r, at, None));
            all.extend(tos.into_iter().map(|t| with(&r, at, Some(t))));
        }
        for (r, at) in [
            (off(), &["more"][..]),
            (off(), &["hold", "more"]),
            (vpn(), &["hold", "more"]),
            (proxy(), &["hold", "more"]),
            (proxy(), &["hold", "login", "more"]),
        ] {
            all.push(with(&r, at, Some(json!(1))));
        }
        let d = Tmp::new("bad");
        for b in all {
            let text = String::from_utf8_lossy(&b).into_owned();
            assert!(matches!(parse_file(&b), Err(NotOurs::Not(_))), "{text}");
            d.put(FILE, &b);
            assert!(read(&d.0) == bad(Bad::NotARecord), "{text}");
        }
    }

    #[test]
    fn none_only_when_both_files_are_not_found() {
        let d = Tmp::new("none");
        d.is(Loaded::None);
        // a start leaves nothing behind
        assert!(d.names().is_empty());
        // the first start of all: the directory is still to be made
        assert!(read(&d.0.join("new").join("er")) == Loaded::None);
        assert!(!d.0.join("new").exists());
        // something that is no directory stands on the way
        d.put("file", b"");
        assert!(read(&d.0.join("file")) == bad(Bad::ReadFailed));
        assert!(read(&d.0.join("file").join("in")) == bad(Bad::ReadFailed));
    }

    #[cfg(windows)]
    #[test]
    fn a_drive_that_is_away_is_not_a_new_installation() {
        let away = (b'A'..=b'Z')
            .map(|l| PathBuf::from(format!("{}:\\", char::from(l))))
            .find(|d| std::fs::symlink_metadata(d).is_err_and(|e| e.kind() == ErrorKind::NotFound));
        if let Some(d) = away {
            assert!(read(&d.join("mote")) == bad(Bad::ReadFailed));
        }
    }

    #[test]
    fn a_read_error_is_unreadable_and_moves_nothing() {
        let d = Tmp::new("dir");
        std::fs::create_dir(d.0.join(FILE)).unwrap();
        d.is(bad(Bad::ReadFailed));
        assert_eq!(d.names(), [FILE]);
        // and it is a good record again when it can be read
        std::fs::remove_dir(d.0.join(FILE)).unwrap();
        d.put(FILE, &file_bytes(&vpn()));
        d.is(Loaded::Set(vpn()));
    }

    /// As a virus scanner has it.
    #[cfg(windows)]
    #[test]
    fn a_locked_file_is_unreadable_and_stays() {
        use std::os::windows::fs::OpenOptionsExt;
        let d = Tmp::new("locked");
        save(&d.0, &vpn()).unwrap();
        let mut o = std::fs::OpenOptions::new();
        let f = o.read(true).share_mode(0).open(d.0.join(FILE)).unwrap();
        d.is(bad(Bad::ReadFailed));
        assert_eq!(d.names(), [HELD, FILE]);
        drop(f);
        d.is(Loaded::Set(vpn()));
    }

    #[cfg(unix)]
    #[test]
    fn no_permission_and_dead_links_are_unreadable() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let mode = |p: &Path, m| {
            std::fs::set_permissions(p, std::fs::Permissions::from_mode(m)).unwrap();
        };
        let d = Tmp::new("unix");
        save(&d.0, &vpn()).unwrap();
        mode(&d.0.join(FILE), 0);
        // root reads it all the same
        if std::fs::read(d.0.join(FILE)).is_err() {
            d.is(bad(Bad::ReadFailed));
            assert_eq!(d.names(), [HELD, FILE]);
            mode(&d.0.join(FILE), 0o600);
            // the directory cannot be searched: nothing is known of either file
            mode(&d.0, 0);
            assert!(read(&d.0) == bad(Bad::ReadFailed));
            mode(&d.0, 0o700);
        }
        mode(&d.0.join(FILE), 0o600);
        d.is(Loaded::Set(vpn()));
        let l = Tmp::new("links");
        symlink(l.0.join("nowhere"), l.0.join(FILE)).unwrap();
        l.is(bad(Bad::ReadFailed));
        symlink(l.0.join("nowhere"), l.0.join("data")).unwrap();
        assert!(read(&l.0.join("data")) == bad(Bad::ReadFailed));
    }

    #[test]
    fn a_read_error_on_the_witness_is_unreadable() {
        let failed = || std::io::Error::from(ErrorKind::PermissionDenied);
        assert_eq!(there_is(Err(failed())), Err(Bad::ReadFailed));
        assert_eq!(there_is(Err(ErrorKind::NotFound.into())), Ok(false));
        assert_eq!(there_is(Ok(())), Ok(true));
        // whatever stands there under that name counts
        let d = Tmp::new("witness");
        std::fs::create_dir(d.0.join(HELD)).unwrap();
        d.is(bad(Bad::Lost));
    }

    #[test]
    fn a_newer_version_is_unreadable_and_stays_where_it_is() {
        let d = Tmp::new("newer");
        for b in [
            with(&proxy(), &["v"], Some(json!(2))),
            br#"{"v":9,"other":{}}"#.to_vec(),
        ] {
            d.put(FILE, &b);
            for _ in 0..2 {
                d.is(bad(Bad::Newer));
                assert_eq!(d.names(), [FILE]);
                assert_eq!(std::fs::read(d.0.join(FILE)).unwrap(), b);
            }
        }
    }

    #[test]
    fn not_a_record_is_set_aside_and_leaves_a_closed_one() {
        let d = Tmp::new("aside");
        for (junk, now) in [(&b"{\"v\":1,"[..], 7), (&[b' '; MOST as usize + 9][..], 8)] {
            d.put(FILE, junk);
            assert!(read(&d.0) == bad(Bad::NotARecord));
            assert!(load(&d.0, now) == bad(Bad::NotARecord));
            let aside = d.0.join(format!("{FILE}.unusable-{now}"));
            assert!(std::fs::read(aside).unwrap() == junk);
        }
        // the closed one is not set aside in its turn
        let all = [HELD, FILE, "gate.json.unusable-7", "gate.json.unusable-8"];
        for _ in 0..2 {
            assert!(load(&d.0, 99) == bad(Bad::NotARecord));
            assert_eq!(d.names(), all);
        }
        // nor is the way out of it barred
        save(&d.0, &off()).unwrap();
        d.is(Loaded::Set(off()));
    }

    #[test]
    fn read_moves_nothing() {
        let d = Tmp::new("read");
        d.put(FILE, b"junk");
        assert!(read(&d.0) == bad(Bad::NotARecord));
        assert_eq!(d.names(), [FILE]);
    }

    #[test]
    fn the_witness_is_written_before_the_rename() {
        let d = Tmp::new("order");
        d.put(FILE, b"junk");
        // the rename fails: a directory with something in it stands where the file would go
        std::fs::create_dir_all(d.0.join("gate.json.unusable-7").join("x")).unwrap();
        d.is(bad(Bad::NotARecord));
        assert_eq!(d.names(), [HELD, FILE, "gate.json.unusable-7"]);
        assert_eq!(std::fs::read(d.0.join(FILE)).unwrap(), b"junk");
        // the witness fails: nothing is moved
        let d = Tmp::new("order2");
        d.put(FILE, b"junk");
        std::fs::create_dir(d.0.join("gate.held.tmp")).unwrap();
        d.is(bad(Bad::NotARecord));
        assert_eq!(d.names(), ["gate.held.tmp", FILE]);
    }

    #[test]
    fn witness_without_record_is_lost() {
        let d = Tmp::new("lost");
        d.put(HELD, b"");
        d.is(bad(Bad::Lost));
        save(&d.0, &vpn()).unwrap();
        std::fs::remove_file(d.0.join(FILE)).unwrap();
        d.is(bad(Bad::Lost));
        assert_eq!(d.names(), [HELD]);
    }

    #[test]
    fn save_keeps_the_witness_as_long_as_something_is_held() {
        let d = Tmp::new("save");
        let stop = Record {
            stop: true,
            ..off()
        };
        let both = Record {
            stop: true,
            ..vpn()
        };
        for r in [vpn(), stop, proxy(), both] {
            save(&d.0, &r).unwrap();
            assert_eq!(d.names(), [HELD, FILE]);
            d.is(Loaded::Set(r));
        }
        save(&d.0, &off()).unwrap();
        assert_eq!(d.names(), [FILE]);
        d.is(Loaded::Set(off()));
    }

    #[test]
    fn a_save_that_fails_leaves_what_was_there_or_closed() {
        let d = Tmp::new("fails");
        std::fs::create_dir(d.0.join("gate.json.tmp")).unwrap();
        // the first hold: the witness stands, the record does not
        assert!(save(&d.0, &vpn()).is_err());
        d.is(bad(Bad::Lost));
        // the way out: the hold is still there
        d.put(FILE, &file_bytes(&vpn()));
        assert!(save(&d.0, &off()).is_err());
        d.is(Loaded::Set(vpn()));
        assert!(d.names().contains(&HELD.to_string()));
        // no witness, no hold: it is not said to be held when it would not last
        let d = Tmp::new("fails2");
        std::fs::create_dir(d.0.join("gate.held.tmp")).unwrap();
        assert!(save(&d.0, &vpn()).is_err());
        d.is(Loaded::None);
    }

    #[test]
    fn save_refuses_what_it_could_not_read_again() {
        let d = Tmp::new("refuse");
        let mut r = proxy();
        if let Hold::Proxy(p) = &mut r.hold {
            p.port = 0;
        }
        let e = save(&d.0, &r).unwrap_err();
        assert!(!e.contains("Gg-"));
        assert!(d.names().is_empty());
    }

    #[test]
    fn to_json_never_has_a_login() {
        let v = to_json(&proxy());
        assert!(!v.to_string().contains("Gg-"));
        assert_eq!(
            v["proxy"],
            json!({ "host": "proxy.example", "port": 1080, "auth": true, "by": "plugin:org.example.proxies" })
        );
        assert_eq!(to_json(&vpn())["hold"]["name"], "Example VPN");
        assert_eq!(
            to_json(&off()),
            json!({ "stop": false, "hint": true, "hold": null, "proxy": null })
        );
    }

    /// Nor can it be printed: whatever could hold a login has no `Debug`, `Display` or `Serialize`.
    #[test]
    fn a_login_cannot_be_printed() {
        let code = include_str!("record.rs").replace("\r\n", "\n");
        let code = code.split("\nmod tests").next().unwrap();
        for t in ["Record", "Hold", "Proxy", "Login", "Loaded"] {
            let at = ["struct", "enum"]
                .iter()
                .find_map(|k| code.find(&format!("\npub {k} {t} {{")))
                .unwrap_or_else(|| panic!("{t} is not found"));
            let above = code[..at].rsplit("\n\n").next().unwrap();
            assert!(above.contains("derive("), "{t}");
            for w in ["Debug", "Serialize", "Display"] {
                assert!(
                    !above.contains(&format!("{w},")) && !above.contains(&format!("{w})")),
                    "{t}: {w}"
                );
                assert!(!code.contains(&format!("{w} for {t}")), "{t}: {w}");
            }
        }
    }

    #[test]
    fn redact_takes_the_login_out() {
        // as it comes from the file, too
        let line = "proxy Hh-user-6:Hh-pass-6 refused";
        assert_eq!(crate::log::redact(line), line);
        let b = with(
            &proxy(),
            &["hold", "login"],
            Some(json!({ "user": "Hh-user-6", "pass": "Hh-pass-6" })),
        );
        let r = parse_file(&b);
        assert!(r.is_ok());
        assert_eq!(
            crate::log::redact(line),
            "proxy [redacted]:[redacted] refused"
        );
    }

    #[test]
    fn login_ok_takes_what_the_protocol_can_carry() {
        let most = "x".repeat(255);
        for (u, p) in [("Jj-user", "Jj-pass: @/é"), (most.as_str(), most.as_str())] {
            assert!(login_ok(u, p).is_some_and(|l| l.user() == u && l.pass() == p));
        }
        let more = "x".repeat(256);
        for (u, p) in [
            ("", "p"),
            ("u", ""),
            ("u\n", "p"),
            ("u", "p\0"),
            (more.as_str(), "p"),
            ("u", more.as_str()),
        ] {
            assert!(login_ok(u, p).is_none());
        }
    }

    #[test]
    fn host_ok_takes_an_address_or_a_name() {
        assert_eq!(
            host_ok("192.0.2.7"),
            Some(Host::V4(Ipv4Addr::new(192, 0, 2, 7)))
        );
        for (s, n) in [
            ("proxy.example", "proxy.example"),
            ("Proxy.EXAMPLE", "proxy.example"),
            ("nas", "nas"),
            ("a-1.xn--p1ai", "a-1.xn--p1ai"),
            ("1.example", "1.example"),
        ] {
            assert_eq!(host_ok(s), Some(Host::Name(n.into())));
        }
        assert!(host_ok(&format!("{0}.{0}.{0}.example", "x".repeat(63))).is_some());
    }

    #[test]
    fn host_ok_refuses_everything_else() {
        for s in [
            "",
            ".",
            "a.",
            ".a",
            "a..b",
            " a",
            "a b",
            "a\n",
            "-a",
            "a-",
            "a_b",
            "é.example",
            "socks5://a.example",
            "a.example/x",
            "u@a.example",
            "u:p@a.example",
            "a.example:1080",
            "::1",
            "[2001:db8::1]",
            "2001:db8::1",
            "192.0.2.7:1080",
            "192.0.2.7.",
            // an address in a spelling that only some systems take
            "127.1",
            "1",
            "2130706433",
            "0x7f000001",
            "0x7f.0x1",
            "192.0.2.256",
            "192.000.002.007",
            "a.0x",
        ] {
            assert_eq!(host_ok(s), None, "{s:?}");
        }
        assert_eq!(host_ok(&"x".repeat(64)), None);
        assert_eq!(host_ok(&vec!["xx"; 90].join(".")), None);
    }

    #[test]
    fn by_ok_takes_the_owner_or_a_plugins_id() {
        for b in [By::Owner, By::Plugin("org.example.x".into())] {
            assert_eq!(by_ok(&b.word()), Some(b));
        }
        for s in [
            "",
            "Owner",
            "plugin",
            "plugin:",
            "plugin:x",
            "plugin:Org.X",
            "org.example.x",
        ] {
            assert_eq!(by_ok(s), None, "{s:?}");
        }
    }

    fn allowed(a: &str, by: &By) -> bool {
        addr_allowed(a.parse().unwrap(), by, &[8137, 50123])
    }

    /// Public ones: every documentation range counts as not public.
    const PUBLIC: [&str; 3] = [
        "8.8.8.8:1080",
        "[2606:4700::1]:1080",
        "[::ffff:8.8.8.8]:1080",
    ];
    const HOME: [&str; 9] = [
        "127.0.0.1:1080",
        "127.9.9.9:9050",
        "[::1]:1080",
        "10.0.0.2:1080",
        "172.16.0.2:1080",
        "192.168.0.2:1080",
        "100.64.0.2:1080",
        "[fd00::2]:1080",
        "[::ffff:192.168.0.2]:1080",
    ];

    #[test]
    fn addr_allowed_owner_may_be_private() {
        for a in PUBLIC.iter().chain(&HOME) {
            assert!(allowed(a, &By::Owner), "{a}");
        }
    }

    #[test]
    fn addr_allowed_plugin_must_be_public() {
        let by = By::Plugin("org.example.x".into());
        for a in PUBLIC {
            assert!(allowed(a, &by), "{a}");
        }
        for a in HOME {
            assert!(!allowed(a, &by), "{a}");
        }
    }

    #[test]
    fn addr_allowed_never_own_ports() {
        for by in [By::Owner, By::Plugin("org.example.x".into())] {
            for a in [
                "127.0.0.1:8137",
                "192.168.0.2:50123",
                "8.8.8.8:8137",
                "[::1]:8137",
                "8.8.8.8:0",
                "0.0.0.0:1080",
                "[::]:1080",
                "255.255.255.255:1080",
                "224.0.0.1:1080",
                "239.1.1.1:1080",
                "[ff02::1]:1080",
                "169.254.1.1:1080",
                "[fe80::1]:1080",
                "[::ffff:169.254.1.1]:1080",
                "[::ffff:0.0.0.0]:1080",
                "0.1.2.3:1080",
                "240.0.0.1:1080",
                "192.0.2.7:1080",
                "[64:ff9b::7f00:1]:1080",
                "[2002:7f00:1::]:1080",
            ] {
                assert!(!allowed(a, &by), "{a}");
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_file_is_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let d = Tmp::new("mode");
        save(&d.0, &proxy()).unwrap();
        for f in [FILE, HELD] {
            let m = std::fs::metadata(d.0.join(f)).unwrap().permissions();
            assert_eq!(m.mode() & 0o777, 0o600);
        }
        // one that others could read, set aside: the login may be in it
        d.put(FILE, b"junk");
        std::fs::set_permissions(d.0.join(FILE), std::fs::Permissions::from_mode(0o644)).unwrap();
        d.is(bad(Bad::NotARecord));
        let m = std::fs::metadata(d.0.join("gate.json.unusable-7")).unwrap();
        assert_eq!(m.permissions().mode() & 0o777, 0o600);
    }
}
