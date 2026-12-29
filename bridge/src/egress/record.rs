// What the owner asked for: `<data>/gate.json`, and beside it `gate.held`, an empty file that stands as long as there
// is a hold or a stop. The two have to agree: a record that holds nothing under a standing `gate.held` is an old one that
// came back (a backup, a power cut), and closed. Whatever cannot be told is closed: "no record" is said only when both files are certainly not
// there, and nothing here ever turns a hold into none.
//
// A third, `gate.stop`, is there only after a stop over a hold that could not be written into the record: the hold's
// `gate.held` stands already and cannot tell of it, and the next start would open by the hold's way. The record then
// reads as stopped. Empty as well, since a full disk often still takes that.
//
// The file is `{"v":1,"stop","hold"}`, or `{"v":1,"unreadable":true}` where one stood that was no record. `"ask":true`
// stands beside "off" until the owner of a new installation has chosen; it has no `gate.held`, since a lost one must
// not stop somebody who has long chosen. Every other field is always there and no other is taken, so a new one needs a higher `v`: an older bridge then leaves the
// file alone and stays closed, instead of setting it aside.

use super::tamper::TARGETS;
use super::watch::{AdapterId, Kind};
use crate::pairing::private_tmp;
use serde_json::{json, Map, Value};
use std::io::{ErrorKind, Read};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

pub const FILE: &str = "gate.json";
pub const HELD: &str = "gate.held";
pub const STOP: &str = "gate.stop";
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
    /// The owner of a new installation has not chosen yet how torrents connect. Never beside a hold: that is a choice.
    pub ask: bool,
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
    /// When both sites of a tampering check failed (Unix seconds). Gone when both are content again, asked by the owner,
    /// and of course for a proxy set anew.
    pub tampered: Option<u64>,
    /// Only this site said so, by its place in `TARGETS`. After a restart, too, nothing but its own good word opens.
    pub suspect: Option<usize>,
}

impl Proxy {
    /// The same proxy, whatever was found of it.
    pub fn is(&self, o: &Proxy) -> bool {
        let marks = (self.tampered, self.suspect);
        let bare = Proxy {
            tampered: marks.0,
            suspect: marks.1,
            ..o.clone()
        };
        *self == bare
    }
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
    /// `gate.held` stands without it, or beside one that holds nothing.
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
/// computer (a net of one's own devices such as Tailscale counts as home) only when the owner typed it, and then not
/// on one of the bridge's own ports: a plugin's must be a public one.
pub fn addr_allowed(addr: SocketAddr, by: &By, own_ports: &[u16]) -> bool {
    use crate::netguard::{ip_public, v4_private};
    let ip = addr.ip().to_canonical();
    let home = match ip {
        IpAddr::V4(a) => a.is_loopback() || v4_private(a) || crate::share::v4_cgnat(a),
        IpAddr::V6(a) => a.is_loopback() || a.is_unique_local(),
    };
    // at a public address the same number is another computer's
    let own = || own_ports.contains(&addr.port());
    addr.port() != 0 && (ip_public(ip) || (home && *by == By::Owner && !own()))
}

/// RFC 1929 has room for 255 bytes each, and none for an empty one.
pub fn login_ok(user: &str, pass: &str) -> Option<Login> {
    let ok = |s: &str| (1..=255).contains(&s.len()) && !s.chars().any(char::is_control);
    (ok(user) && ok(pass)).then(|| Login {
        user: user.into(),
        pass: pass.into(),
        _hidden: [crate::log::hide_name(user), crate::log::hide(pass)],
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
    let ask = v.get("ask").is_some();
    let fields = ["v", "stop", "hold", "ask"];
    let o = object(&v, &fields[..3 + usize::from(ask)]).ok_or(Not("other fields"))?;
    let r = Record {
        stop: o["stop"].as_bool().ok_or(Not("stop"))?,
        hold: hold(&o["hold"])?,
        ask,
    };
    if ask && (o["ask"] != true || r.hold != Hold::Off) {
        return Err(Not("ask"));
    }
    Ok(r)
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
            let fields = ["kind", "host", "port", "login", "by", "tampered", "suspect"];
            let site = |v: &Value| TARGETS.iter().position(|t| Some(t.host) == v.as_str());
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
                suspect: maybe(&o["suspect"], site).ok_or(bad("suspect"))?,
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
            "suspect": p.suspect.and_then(|n| TARGETS.get(n)).map(|t| t.host),
            "login": p.login.as_ref().map(|l| json!({ "user": l.user(), "pass": l.pass() })),
        }),
    };
    let mut v = json!({ "v": VERSION, "stop": r.stop, "hold": hold });
    if r.ask {
        v["ask"] = json!(true);
    }
    v.to_string().into_bytes()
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
    json!({ "stop": r.stop, "hold": hold, "proxy": proxy })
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

/// Is `dir` a directory now, or one that is still to be made? A drive or a share that is away says "not found" of
/// everything on it, too.
fn at_hand(dir: &Path) -> bool {
    let whole = std::path::absolute(dir).ok();
    let there = whole.as_deref().and_then(crate::space::existing);
    // not by `canonicalize`: some drives that work well have no name it could give (a RAM disk)
    there.is_some_and(|d| std::fs::metadata(d).is_ok_and(|m| m.is_dir()))
}

/// What stands in `dir`.
struct Seen {
    said: Result<Record, NotOurs>,
    held: bool,
    /// `STOP` is there.
    stop: bool,
}

/// `None` when nothing was ever set.
fn look(dir: &Path) -> Result<Option<Seen>, Bad> {
    look_by(dir, at_hand)
}

fn look_by(dir: &Path, at_hand: impl Fn(&Path) -> bool) -> Result<Option<Seen>, Bad> {
    let file = dir.join(FILE);
    let here = there(&file)?;
    // asked after the record: `save` writes it before, so a hold set meanwhile is not missed
    let held = there(&dir.join(HELD))?;
    let stop = there(&dir.join(STOP))?;
    if !here && (held || stop) {
        return Err(Bad::Lost);
    }
    if !here {
        // asked last: a drive that went between the two questions has gone by now
        return if at_hand(dir) {
            Ok(None)
        } else {
            Err(Bad::ReadFailed)
        };
    }
    let failed = |_| Bad::ReadFailed;
    if !std::fs::metadata(&file).map_err(failed)?.is_file() {
        return Err(Bad::ReadFailed);
    }
    let mut b = Vec::new();
    let f = std::fs::File::open(&file).map_err(failed)?;
    f.take(MOST + 1).read_to_end(&mut b).map_err(failed)?;
    let said = parse_file(&b);
    Ok(Some(Seen { said, held, stop }))
}

impl Record {
    fn holds(&self) -> bool {
        self.stop || self.hold != Hold::Off
    }
}

fn answer(seen: &Result<Option<Seen>, Bad>) -> Loaded {
    match seen {
        Ok(None) => Loaded::None,
        Err(b) => Loaded::Unreadable(*b),
        Ok(Some(s)) => match &s.said {
            Ok(r) if (s.held || s.stop) && !r.holds() => Loaded::Unreadable(Bad::Lost),
            Ok(r) => Loaded::Set(Record {
                stop: r.stop || s.stop,
                hold: r.hold.clone(),
                ask: r.ask,
            }),
            Err(NotOurs::Newer) => Loaded::Unreadable(Bad::Newer),
            Err(_) => Loaded::Unreadable(Bad::NotARecord),
        },
    }
}

/// The record in `dir`, which is only read: for a bridge that goes by another one's record.
pub fn read(dir: &Path) -> Loaded {
    answer(&look(dir))
}

/// Is there a stop, or may there have been one? `l` is what was read in `dir`. Of a hold or a stop whose record is
/// lost only `HELD` may be left, which does not say which of the two it was: then it is taken for a stop.
pub fn may_be_stopped(dir: &Path, l: &Loaded) -> bool {
    match l {
        Loaded::None => false,
        Loaded::Set(r) => r.stop,
        Loaded::Unreadable(Bad::Lost) => true,
        Loaded::Unreadable(_) => there(&dir.join(STOP)) == Ok(true),
    }
}

/// One at a time: a second save would take the first one's witness away, or a good record would be set aside that
/// was written after the look.
fn alone() -> MutexGuard<'static, ()> {
    static ONE: Mutex<()> = Mutex::new(());
    ONE.lock().unwrap_or_else(|e| e.into_inner())
}

/// The record in `dir`, this bridge's own directory. A file that was read and is no record goes aside, and a closed
/// one takes its place; every other one stays where it is, since one bad moment or one start of an older bridge must
/// not lose a good hold. A hold whose witness is missing gets it back. `now` in Unix seconds, for the name.
pub fn load(dir: &Path, now: u64) -> Loaded {
    let _one = alone();
    let seen = look(dir);
    let got = answer(&seen);
    let Ok(Some(Seen { said, held, .. })) = seen else {
        return got;
    };
    match said {
        Ok(r) if r.holds() && !held => {
            if let Err(e) = put(dir, HELD, b"") {
                elogln!("{HELD}: could not be written ({})", e.kind());
            }
        }
        Err(NotOurs::Not(why)) => match set_aside(dir, now) {
            Ok(to) => elogln!("{FILE}: not a record ({why}); moved to {to}. Torrents stay stopped until it is set again"),
            Err(e) => elogln!("{FILE}: not a record ({why}), and it could not be moved ({}). Torrents stay stopped until it is set again", e.kind()),
        },
        _ => {}
    }
    got
}

/// The witness first: from the rename on it alone says that there was something.
fn set_aside(dir: &Path, now: u64) -> std::io::Result<String> {
    witness(dir)?;
    let to = format!("{FILE}.unusable-{now}");
    over(dir, FILE, &to)?;
    #[cfg(unix)]
    {
        // it may still hold a login
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(dir.join(&to), std::fs::Permissions::from_mode(0o600));
    }
    let closed = json!({ "v": VERSION, "unreadable": true }).to_string();
    // without it the witness says the same at the next start
    let _ = put(dir, FILE, closed.as_bytes());
    Ok(to)
}

/// `true`: it was not there before.
fn witness(dir: &Path) -> std::io::Result<bool> {
    // one that cannot be told is not "not there": `save` would take it away again as its own
    if there(&dir.join(HELD)).map_err(|_| std::io::Error::other("unreadable"))? {
        return Ok(false);
    }
    put(dir, HELD, b"").map(|()| true)
}

/// Write a file of `dir`, for its owner only, and come back when it is on the disk under its name.
fn put(dir: &Path, file: &str, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = private_tmp(dir, file, bytes)?;
    let name = tmp.file_name().and_then(|n| n.to_str()).unwrap_or("");
    over(dir, name, file)
}

/// Rename a file of `dir`, over one that is there, and come back when that is on the disk too: a power cut must not
/// bring back an old "off" after the owner was told that it holds.
fn over(dir: &Path, from: &str, to: &str) -> std::io::Result<()> {
    tries(|| rename(dir, from, to))
}

/// Three times, 100 ms apart: a virus scanner or another bridge has such a file open for a moment.
fn tries(mut f: impl FnMut() -> std::io::Result<()>) -> std::io::Result<()> {
    for _ in 0..2 {
        match f() {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            done => return done,
        }
    }
    f()
}

#[cfg(windows)]
fn rename(dir: &Path, from: &str, to: &str) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
    }
    const REPLACE_EXISTING: u32 = 1;
    const WRITE_THROUGH: u32 = 8;
    // `\\?\` paths, which may be of any length
    let dir = std::fs::canonicalize(dir).or_else(|_| std::path::absolute(dir))?;
    let wide = |name: &str| -> Vec<u16> {
        let p = dir.join(name);
        p.as_os_str().encode_wide().chain([0]).collect()
    };
    let (from, to) = (wide(from), wide(to));
    // SAFETY: both are ended by a zero and live until it returns
    match unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), REPLACE_EXISTING | WRITE_THROUGH) } {
        0 => Err(std::io::Error::last_os_error()),
        _ => Ok(()),
    }
}

#[cfg(not(windows))]
fn rename(dir: &Path, from: &str, to: &str) -> std::io::Result<()> {
    std::fs::rename(dir.join(from), dir.join(to))?;
    settle(dir);
    Ok(())
}

/// The names in the directory are on the disk too, not only what is in the files.
#[cfg(not(windows))]
fn settle(dir: &Path) {
    let _ = std::fs::File::open(dir).and_then(|d| d.sync_all());
}

/// The witness goes. First under another name, since only a rename is written through on Windows.
fn let_go(dir: &Path) -> std::io::Result<()> {
    take_away(dir, HELD)
}

fn no_stop(dir: &Path) -> std::io::Result<()> {
    take_away(dir, STOP)
}

fn take_away(dir: &Path, file: &str) -> std::io::Result<()> {
    if there(&dir.join(file)) == Ok(false) {
        return Ok(());
    }
    let gone = format!("{file}.tmp");
    over(dir, file, &gone)?;
    let _ = std::fs::remove_file(dir.join(gone));
    Ok(())
}

/// Why a record is not on the disk.
#[derive(Debug, PartialEq, Eq)]
pub struct Unsaved {
    pub why: String,
    /// The witness, or `STOP`, stands there now and did not before: it closes the next start, and belongs to no record.
    pub witness: bool,
}

/// What the owner asked for is on the disk when this says `Ok`. After an error of a stop its witness stays, if that
/// could be written: a restart must not lift what the owner stopped. After one of a hold nothing was changed; after
/// one of the way out the next start is closed at worst. No error names a path or anything of the record.
pub fn save(dir: &Path, r: &Record) -> Result<(), Unsaved> {
    let _one = alone();
    let bytes = file_bytes(r);
    // one that would not be read again would be closed for good at the next start
    if !parse_file(&bytes).is_ok_and(|b| b == *r) {
        return Err(Unsaved {
            why: "it could not be read again; nothing was changed".into(),
            witness: false,
        });
    }
    let said = |e: std::io::Error| Unsaved {
        why: format!("could not write it ({}); nothing was changed", e.kind()),
        witness: false,
    };
    if !r.holds() {
        put(dir, FILE, &bytes).map_err(said)?;
        return let_go(dir)
            .and_then(|()| no_stop(dir))
            .map_err(|e| Unsaved {
                why: format!(
                    "could not remove {HELD} or {STOP} ({}); torrents stay stopped",
                    e.kind()
                ),
                witness: false,
            });
    }
    let new = witness(dir).map_err(said)?;
    put(dir, FILE, &bytes).map_err(|e| {
        // the witness of a hold that never came to be would close everything
        if new && (r.stop || let_go(dir).is_err()) {
            return Unsaved {
                why: format!(
                    "could not write it ({}); after a restart torrents are stopped until it is set again",
                    e.kind()
                ),
                witness: true,
            };
        }
        // the witness was there before, for the hold: it says nothing of a stop over it
        let over = |l: Loaded| matches!(l, Loaded::Set(there) if !there.stop);
        if r.stop && over(answer(&look(dir))) && put(dir, STOP, b"").is_ok() {
            return Unsaved {
                why: format!("could not write it ({}); {STOP} says it instead", e.kind()),
                witness: true,
            };
        }
        said(e)
    })?;
    // the record says all of it now. Left behind it would go on stopping what this lets go on
    match no_stop(dir) {
        Err(e) if !r.stop => Err(Unsaved {
            why: format!(
                "could not remove {STOP} ({}); torrents stay stopped",
                e.kind()
            ),
            witness: false,
        }),
        _ => Ok(()),
    }
}

/// A new installation: nothing goes out for torrents until the owner has chosen. Written before anything else that
/// makes it an installation (`fresh` in `lib.rs`). If it cannot be, nothing is asked.
pub fn ask_first(dir: &Path) {
    let r = Record {
        stop: false,
        hold: Hold::Off,
        ask: true,
    };
    if let Err(e) = save(dir, &r) {
        elogln!("{FILE}: {}. How torrents connect is not asked", e.why);
    }
}

/// `r` holds nothing back or says what stood there before, and could not be written. Does the disk stop nothing more
/// than `r` does? Then it may count without being written. `own`: a witness there is that of a stop of this run that
/// was not saved; it goes. `None`: something is held there, or it cannot be told. `Some(false)`: this run may open,
/// but the witness could not be taken away, so the next start is closed.
pub fn already(dir: &Path, r: &Record, own: bool) -> Option<bool> {
    let _one = alone();
    let seen = look(dir);
    match answer(&seen) {
        Loaded::None if !r.holds() => return Some(true),
        Loaded::Set(there) if there == *r => return Some(true),
        // a witness beside no record, or beside one that holds nothing
        Loaded::Unreadable(Bad::Lost) if own && !r.holds() => {}
        // a stop of this run, which stands in `STOP` alone, over the hold that `r` is
        Loaded::Set(_) if own && r.holds() && !r.stop && stop_alone(&seen, r) => {
            return Some(no_stop(dir).is_ok());
        }
        _ => return None,
    }
    // the record beside it still has to say the same
    if matches!(&seen, Ok(Some(Seen { said: Ok(there), .. })) if there != r) {
        return None;
    }
    Some(let_go(dir).and_then(|()| no_stop(dir)).is_ok())
}

fn stop_alone(seen: &Result<Option<Seen>, Bad>, r: &Record) -> bool {
    matches!(seen, Ok(Some(Seen { said: Ok(there), stop: true, .. })) if there == r)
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
            ask: false,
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
                suspect: Some(1),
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
            ..off()
        };
        for r in [off(), stopped, vpn(), proxy()] {
            assert!(parse_file(&file_bytes(&r)) == Ok(r));
        }
    }

    fn ask() -> Record {
        Record { ask: true, ..off() }
    }

    #[test]
    fn parse_file_takes_ask_true_only() {
        let text = r#"{"hold":{"kind":"off"},"stop":false,"v":1,"ask":true}"#;
        assert!(parse_file(text.as_bytes()) == Ok(ask()));
        for r in [
            ask(),
            Record {
                stop: true,
                ..ask()
            },
        ] {
            assert!(parse_file(&file_bytes(&r)) == Ok(r));
        }
        for to in [json!(false), json!(null), json!(1), json!("true")] {
            assert!(parse_file(&with(&ask(), &["ask"], Some(to))) == Err(NotOurs::Not("ask")));
        }
        // one that has chosen is asked nothing
        for r in [vpn(), proxy()] {
            assert!(parse_file(&with(&r, &["ask"], Some(json!(true)))) == Err(NotOurs::Not("ask")));
        }
        assert!(parse_file(&with(&ask(), &["stop"], None)).is_err());
    }

    #[test]
    fn a_record_without_ask_is_todays_bytes() {
        let v: Value = serde_json::from_slice(&file_bytes(&off())).unwrap();
        assert_eq!(
            v,
            json!({ "v": 1, "stop": false, "hold": { "kind": "off" } })
        );
        for r in [off(), vpn(), proxy()] {
            assert!(!String::from_utf8(file_bytes(&r)).unwrap().contains("ask"));
        }
    }

    #[test]
    fn ask_alone_has_no_witness_and_a_lost_one_is_not_asked() {
        let d = Tmp::new("ask");
        ask_first(&d.0);
        assert!(load(&d.0, 1) == Loaded::Set(ask()));
        assert_eq!(std::fs::read_dir(&d.0).unwrap().count(), 1);
        // a stop over it has one, and "go on" takes it away again
        save(
            &d.0,
            &Record {
                stop: true,
                ..ask()
            },
        )
        .unwrap();
        assert!(d.0.join(HELD).exists());
        save(&d.0, &ask()).unwrap();
        assert!(load(&d.0, 1) == Loaded::Set(ask()));
        assert!(!d.0.join(HELD).exists());
        std::fs::remove_file(d.0.join(FILE)).unwrap();
        assert!(load(&d.0, 1) == Loaded::None);
    }

    #[test]
    fn a_failed_save_asks_nothing() {
        let d = Tmp::new("ask-failed");
        ask_first(&d.0.join("away"));
        assert!(load(&d.0, 1) == Loaded::None);
        // no way out that could not be written opens
        ask_first(&d.0);
        assert_eq!(already(&d.0, &off(), true), None);
        assert_eq!(already(&d.0, &ask(), true), Some(true));
    }

    #[test]
    fn parse_file_takes_every_good_field() {
        let long = "x".repeat(NAME);
        for (r, at, to) in [
            (off(), &["stop"][..], json!(true)),
            (vpn(), &["hold", "id"], Value::Null),
            (vpn(), &["hold", "name"], json!(long)),
            (vpn(), &["hold", "descr"], json!("Tunnel")),
            (vpn(), &["hold", "is"], json!("wifi")),
            (proxy(), &["hold", "host"], json!("127.0.0.1")),
            (proxy(), &["hold", "port"], json!(65535)),
            (proxy(), &["hold", "login"], Value::Null),
            (proxy(), &["hold", "by"], json!("owner")),
            (proxy(), &["hold", "tampered"], Value::Null),
            (proxy(), &["hold", "suspect"], Value::Null),
            (proxy(), &["hold", "suspect"], json!("mote.watch")),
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
    fn a_file_that_is_open_for_a_moment_is_tried_again() {
        use std::io::{Error, ErrorKind::*};
        let run = |kinds: &[std::io::ErrorKind]| {
            let mut n = 0;
            let r = tries(|| {
                n += 1;
                kinds.get(n - 1).map_or(Ok(()), |k| Err(Error::from(*k)))
            });
            (n, r.is_ok())
        };
        assert_eq!(run(&[]), (1, true));
        assert_eq!(run(&[PermissionDenied]), (2, true));
        assert_eq!(run(&[PermissionDenied; 2]), (3, true));
        assert_eq!(run(&[PermissionDenied; 3]), (3, false));
        assert_eq!(run(&[NotFound]), (1, false), "waiting brings no file");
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
        // the first hold: nothing was set, and nothing is closed
        let e = save(&d.0, &vpn()).unwrap_err();
        assert!(e.why.contains("nothing was changed") && !e.witness, "{e:?}");
        d.is(Loaded::None);
        assert_eq!(d.names(), ["gate.json.tmp"]);
        // over one that holds nothing, the same
        d.put(FILE, &file_bytes(&off()));
        assert!(save(&d.0, &vpn()).is_err());
        d.is(Loaded::Set(off()));
        // a witness from before stays
        d.put(FILE, &file_bytes(&vpn()));
        d.put(HELD, b"");
        assert!(save(&d.0, &proxy()).is_err());
        d.is(Loaded::Set(vpn()));
        assert!(d.names().contains(&HELD.to_string()));
        // the way out: the hold is still there
        assert!(save(&d.0, &off()).is_err());
        d.is(Loaded::Set(vpn()));
        assert!(d.names().contains(&HELD.to_string()));
        // no witness, no hold: it is not said to be held when it would not last
        let d = Tmp::new("fails2");
        std::fs::create_dir(d.0.join("gate.held.tmp")).unwrap();
        assert!(save(&d.0, &vpn()).is_err());
        d.is(Loaded::None);
    }

    /// The two files contradict each other: a backup that was brought back, or a power cut between the two writes.
    #[test]
    fn an_old_off_record_under_a_witness_is_closed() {
        let d = Tmp::new("old");
        save(&d.0, &off()).unwrap();
        let old = std::fs::read(d.0.join(FILE)).unwrap();
        save(&d.0, &vpn()).unwrap();
        d.put(FILE, &old);
        for _ in 0..2 {
            d.is(bad(Bad::Lost));
            assert!(read(&d.0) == bad(Bad::Lost));
            assert_eq!(d.names(), [HELD, FILE]);
        }
        // both ways to go on from there
        save(&d.0, &off()).unwrap();
        d.is(Loaded::Set(off()));
        save(&d.0, &vpn()).unwrap();
        d.is(Loaded::Set(vpn()));
    }

    #[test]
    fn a_way_out_that_leaves_the_witness_is_an_error() {
        let d = Tmp::new("stuck");
        save(&d.0, &vpn()).unwrap();
        // it cannot be moved away: a directory with something in it is in its way
        let way = d.0.join("gate.held.tmp");
        std::fs::create_dir_all(way.join("x")).unwrap();
        let e = save(&d.0, &off()).unwrap_err();
        assert!(e.why.contains("stay stopped") && !e.witness, "{e:?}");
        d.is(bad(Bad::Lost));
        std::fs::remove_dir_all(way).unwrap();
        save(&d.0, &off()).unwrap();
        assert_eq!(d.names(), [FILE]);
        d.is(Loaded::Set(off()));
    }

    #[test]
    fn load_puts_a_missing_witness_back() {
        let d = Tmp::new("back");
        let stop = Record {
            stop: true,
            ..off()
        };
        for r in [vpn(), proxy(), stop] {
            let _ = std::fs::remove_file(d.0.join(HELD));
            d.put(FILE, &file_bytes(&r));
            assert!(read(&d.0) == Loaded::Set(r.clone()));
            assert_eq!(d.names(), [FILE], "read writes nothing");
            d.is(Loaded::Set(r));
            assert_eq!(d.names(), [HELD, FILE]);
        }
        std::fs::remove_file(d.0.join(FILE)).unwrap();
        d.is(bad(Bad::Lost));
        // one that holds nothing gets none
        std::fs::remove_file(d.0.join(HELD)).unwrap();
        d.put(FILE, &file_bytes(&off()));
        d.is(Loaded::Set(off()));
        assert_eq!(d.names(), [FILE]);
    }

    #[test]
    fn a_drive_that_goes_during_the_look_is_no_new_installation() {
        let d = Tmp::new("goes");
        assert!(matches!(look_by(&d.0, |_| true), Ok(None)));
        assert!(matches!(look_by(&d.0, |_| false), Err(Bad::ReadFailed)));
    }

    #[test]
    fn saves_at_once_never_part_a_hold_from_its_witness() {
        let d = Tmp::new("race");
        for _ in 0..40 {
            std::thread::scope(|s| {
                s.spawn(|| save(&d.0, &off()).unwrap());
                s.spawn(|| save(&d.0, &vpn()).unwrap());
                s.spawn(|| load(&d.0, 7));
            });
            match read(&d.0) {
                Loaded::Set(r) => assert_eq!(d.names().contains(&HELD.into()), r.holds()),
                _ => panic!("{:?}", d.names()),
            }
        }
    }

    #[test]
    fn save_refuses_what_it_could_not_read_again() {
        let d = Tmp::new("refuse");
        let mut r = proxy();
        if let Hold::Proxy(p) = &mut r.hold {
            p.port = 0;
        }
        let e = save(&d.0, &r).unwrap_err();
        assert!(!e.why.contains("Gg-"));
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
            json!({ "stop": false, "hold": null, "proxy": null })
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
        // the same number at a public address is another computer's
        for by in [By::Owner, By::Plugin("org.example.x".into())] {
            assert!(allowed("8.8.8.8:8137", &by));
        }
        for a in ["127.0.0.1", "192.168.0.2", "100.64.0.2"] {
            assert!(allowed(&format!("{a}:8138"), &By::Owner));
            assert!(!allowed(&format!("{a}:8137"), &By::Owner));
        }
        for by in [By::Owner, By::Plugin("org.example.x".into())] {
            for a in [
                "127.0.0.1:8137",
                "192.168.0.2:50123",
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
