// What the owner's page may ask of the gate, and whether that page is on this computer.

use super::record::{by_ok, host_ok, login_ok, Proxy};
use serde::{Deserialize, Deserializer};
use std::net::SocketAddr;
use std::path::Path;

pub const BODY_LIMIT: usize = 1024;
/// Whether the owner has answered the advice. A file of its own: it says nothing about the way out, and an older
/// bridge would set every setting aside for a field it does not know.
const HINT: &str = "gate.hint";

/// No `Debug`: it may hold a login.
#[derive(PartialEq, Eq)]
pub enum Ask {
    /// The stop by hand, and "go on".
    Stop(bool),
    /// Without a VPN or a proxy. The stop is not touched.
    Off,
    /// The advice was answered with "not now".
    Told,
    /// A connection to hold to, by the id it was offered with.
    Vpn(String),
    /// This proxy, to be tried out first.
    Proxy(Proxy),
    /// **Check again**, of a proxy that was caught.
    Again,
}

/// Why it was not done. The page gets the word.
#[derive(Debug, PartialEq, Eq)]
pub enum No {
    /// This run keeps nothing, or another one writes the record.
    NotHere,
    NotYet,
    /// There is none, or everything is stopped by hand.
    Proxyless,
    /// A stop cannot be written into a record that cannot be read: a newer bridge may have made it. All is closed
    /// already, and `Off` is the way out.
    Unreadable,
    NotSaved,
    /// This run has offered no connection of that id.
    NotOffered,
    /// It was offered, and does not carry everything now.
    VpnOff,
    /// Under a hold Mote sends IPv4 only.
    Ipv6Only,
    /// Another connection has the same address.
    VpnTwice,
    /// One or the other.
    HoldAndProxy,
    /// It would open, and a stop was pressed after it; or another choice was.
    Overtaken,
}

impl No {
    pub fn word(&self) -> &'static str {
        match self {
            No::NotHere => "not-here",
            No::NotYet => "not-yet",
            No::Proxyless => "no-proxy",
            No::Unreadable => "unreadable",
            No::NotSaved => "not-saved",
            No::NotOffered => "not-offered",
            No::VpnOff => "vpn-off",
            No::Ipv6Only => "ipv6-only",
            No::VpnTwice => "vpn-twice",
            No::HoldAndProxy => "hold-and-proxy",
            No::Overtaken => "overtaken",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Body {
    #[serde(default, deserialize_with = "given")]
    stop: Option<bool>,
    #[serde(default, deserialize_with = "given")]
    off: Option<bool>,
    #[serde(default, deserialize_with = "given")]
    hint: Option<bool>,
    #[serde(default, deserialize_with = "given")]
    again: Option<bool>,
    #[serde(default, deserialize_with = "given")]
    vpn: Option<Vpn>,
    #[serde(default, deserialize_with = "given")]
    proxy: Option<ProxyBody>,
    #[serde(default, deserialize_with = "given")]
    by: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Vpn {
    id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProxyBody {
    host: String,
    port: u16,
    #[serde(default, deserialize_with = "given")]
    user: Option<String>,
    #[serde(default, deserialize_with = "given")]
    pass: Option<String>,
}

/// By the rules of the record. A login has both parts or there is none.
fn proxy(p: ProxyBody, by: &str) -> Option<Proxy> {
    let login = match (p.user, p.pass) {
        (None, None) => None,
        (Some(user), Some(pass)) => Some(login_ok(&user, &pass)?),
        _ => return None,
    };
    Some(Proxy {
        host: host_ok(&p.host)?,
        port: (p.port > 0).then_some(p.port)?,
        login,
        // a plugin proposes one, and the page sends it once the owner has said yes: then only a public address
        by: by_ok(by)?,
        tampered: None,
        suspect: None,
    })
}

/// A `null` is not "left out".
fn given<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

fn nothing_else(b: &Body) -> bool {
    let more = [
        b.stop.is_some(),
        b.off.is_some(),
        b.hint.is_some(),
        b.vpn.is_some(),
    ];
    !more.contains(&true) && b.proxy.is_none() && b.by.is_none()
}

/// Exactly one of the bodies, or nothing. A key given twice is refused by serde.
pub fn parse_ask(body: &[u8]) -> Option<Ask> {
    // serde would take a list for the fields in their order
    if body.len() > BODY_LIMIT || body.trim_ascii_start().first() != Some(&b'{') {
        return None;
    }
    let b: Body = serde_json::from_slice(body).ok()?;
    if b.again.is_some() {
        let alone = nothing_else(&b);
        return (alone && b.again == Some(true)).then_some(Ask::Again);
    }
    match (b.stop, b.off, b.hint, b.vpn, b.proxy, b.by.as_deref()) {
        (Some(stop), None, None, None, None, None) => Some(Ask::Stop(stop)),
        (None, Some(true), None, None, None, None) => Some(Ask::Off),
        (None, None, Some(false), None, None, None) => Some(Ask::Told),
        (None, None, None, Some(v), None, None) => Some(Ask::Vpn(v.id)),
        (None, None, None, None, Some(p), Some(by)) => proxy(p, by).map(Ask::Proxy),
        _ => None,
    }
}

/// Is the page that asks on this computer? By the connection's own address: a device on the network that holds the
/// token can write any `Host`. A page always sends an `Origin` with a change; what sends none is none.
pub fn own_computer(
    peer: Option<SocketAddr>,
    host: &str,
    origin: Option<&str>,
    allowed: impl Fn(&str) -> bool,
) -> bool {
    let name = host.rsplit_once(':').map_or(host, |(name, _)| name);
    peer.is_some_and(crate::share::same_machine)
        && matches!(name, "127.0.0.1" | "localhost" | "[::1]")
        && origin.is_some_and(allowed)
}

/// Missing, broken or of a later version: not answered.
pub fn told(dir: &Path) -> bool {
    std::fs::read(dir.join(HINT)).is_ok_and(|b| b == TOLD)
}

const TOLD: &[u8] = br#"{"v":1,"told":true}"#;

pub fn tell(dir: &Path) -> std::io::Result<()> {
    crate::pairing::save_private(dir, HINT, TOLD)
}

#[cfg(test)]
mod tests {
    use super::super::record::By;
    use super::*;

    #[test]
    fn by_is_kept_and_check_again_stands_alone() {
        let by = |by: &str| {
            let body = format!(r#"{{"proxy":{{"host":"192.0.2.1","port":1080}},"by":"{by}"}}"#);
            match parse_ask(body.as_bytes()) {
                Some(Ask::Proxy(p)) => Some(p.by),
                _ => None,
            }
        };
        assert_eq!(by("owner"), Some(By::Owner));
        assert_eq!(by("plugin:some.plugin"), by_ok("plugin:some.plugin"));
        assert!(by("plugin:some.plugin").is_some());
        assert!(by("").is_none() && by("Owner").is_none());
        assert!(parse_ask(br#"{"again":true}"#) == Some(Ask::Again));
        assert!(parse_ask(br#"{"again":true,"by":"owner"}"#).is_none());
        assert!(parse_ask(br#"{"again":null}"#).is_none());
    }

    #[test]
    fn parse_ask_takes_each_body() {
        for (body, ask) in [
            (r#"{"stop":true}"#, Ask::Stop(true)),
            (r#" { "stop" : false } "#, Ask::Stop(false)),
            (r#"{"off":true}"#, Ask::Off),
            (r#"{"hint":false}"#, Ask::Told),
            (r#"{"vpn":{"id":"a1"}}"#, Ask::Vpn("a1".into())),
            (
                r#"{"proxy":{"host":"192.0.2.1","port":1080},"by":"owner"}"#,
                Ask::Proxy(Proxy {
                    host: host_ok("192.0.2.1").unwrap(),
                    port: 1080,
                    login: None,
                    by: By::Owner,
                    tampered: None,
                    suspect: None,
                }),
            ),
            (
                r#"{"by":"owner","proxy":{"host":"a.example","port":1,"user":"Uu-3","pass":"Pp-3"}}"#,
                Ask::Proxy(Proxy {
                    host: host_ok("a.example").unwrap(),
                    port: 1,
                    login: login_ok("Uu-3", "Pp-3"),
                    by: By::Owner,
                    tampered: None,
                    suspect: None,
                }),
            ),
        ] {
            assert!(parse_ask(body.as_bytes()) == Some(ask), "{body}");
        }
    }

    #[test]
    fn parse_ask_takes_nothing_else() {
        for body in [
            "",
            "{}",
            "null",
            "true",
            "[true]",
            r#"{"stop":true"#,
            r#"{"stop":1}"#,
            r#"{"stop":"false"}"#,
            r#"{"stop":null}"#,
            r#"{"stop":null,"off":true}"#,
            r#"{"stop":true,"stop":false}"#,
            r#"{"stop":false,"off":true}"#,
            r#"{"stop":true,"hint":false}"#,
            r#"{"stop":true,"by":"owner"}"#,
            r#"{"stop":true,"more":1}"#,
            r#"{"off":false}"#,
            r#"{"hint":true}"#,
            r#"{"vpn":{}}"#,
            r#"{"vpn":{"id":1}}"#,
            r#"{"vpn":["a1"],"off":true}"#,
            r#"{"vpn":{"id":"a1","name":"x"}}"#,
            r#"{"proxy":{"host":"192.0.2.1","port":1080}}"#,
            r#"{"proxy":{"host":"192.0.2.1","port":1080},"by":"plugin:"}"#,
            r#"{"proxy":{"host":"192.0.2.1","port":1080},"by":"plugin:A b"}"#,
            r#"{"proxy":{"host":"192.0.2.1","port":1080},"by":"somebody"}"#,
            r#"{"proxy":{"host":"192.0.2.1","port":1080}}"#,
            r#"{"again":false}"#,
            r#"{"again":true,"off":true}"#,
            r#"{"proxy":{"host":"192.0.2.1","port":65536},"by":"owner"}"#,
            r#"{"proxy":{"host":"192.0.2.1","port":1080,"v":4},"by":"owner"}"#,
            r#"{"proxy":{"host":"192.0.2.1","port":0},"by":"owner"}"#,
            r#"{"proxy":{"host":"","port":1080},"by":"owner"}"#,
            r#"{"proxy":{"host":"[::1]","port":1080},"by":"owner"}"#,
            r#"{"proxy":{"host":"192.0.2.1","port":1080,"user":"Uu-3"},"by":"owner"}"#,
            r#"{"proxy":{"host":"192.0.2.1","port":1080,"user":"","pass":"Pp-3"},"by":"owner"}"#,
        ] {
            assert!(parse_ask(body.as_bytes()).is_none(), "{body}");
        }
        let long = |n: usize| {
            let mut b = br#"{"stop":true}"#.to_vec();
            b.resize(n, b' ');
            parse_ask(&b)
        };
        assert!(long(BODY_LIMIT) == Some(Ask::Stop(true)));
        assert!(long(BODY_LIMIT + 1).is_none());
    }

    #[test]
    fn own_computer_needs_all_three() {
        let site = "https://mote.example";
        let is = |peer: &str, host: &str, origin: Option<&str>| {
            own_computer(peer.parse().ok(), host, origin, |o| o == site)
        };
        let here = "127.0.0.1:50000";
        assert!(is(here, "127.0.0.1:4000", Some(site)));
        assert!(is("[::1]:50000", "[::1]:4000", Some(site)));
        assert!(is(here, "localhost:4000", Some(site)));
        // a device on the network that writes what it likes
        assert!(!is("192.0.2.7:50000", "127.0.0.1:4000", Some(site)));
        assert!(!is("", "127.0.0.1:4000", Some(site)), "no address known");
        assert!(!is(here, "127.0.0.1:4000", None));
        assert!(!is(here, "127.0.0.1:4000", Some("https://other.example")));
        for host in [
            "192.0.2.1:4000",
            "mote.example:4000",
            "",
            "127.0.0.1.example:1",
        ] {
            assert!(!is(here, host, Some(site)), "{host}");
        }
    }

    #[test]
    fn the_advice_is_answered_only_by_its_own_file() {
        let d = std::env::temp_dir().join(format!("mote-gate-hint-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        assert!(!told(&d));
        for other in [&b""[..], b"{}", br#"{"v":2,"told":true}"#] {
            std::fs::write(d.join(HINT), other).unwrap();
            assert!(!told(&d));
        }
        tell(&d).unwrap();
        assert!(told(&d));
        assert_eq!(std::fs::read_dir(&d).unwrap().count(), 1, "no temp file");
        let _ = std::fs::remove_dir_all(&d);
    }
}
