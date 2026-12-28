//! The door: the one place where a browser on this computer gets the bridge's port and token without a link
//! (issue 173). A second listener, on 127.0.0.1 only and on the first free of `door::PORTS`, for one request:
//! `POST /hello` from https://mote.watch, and the preflight a browser sends before it. Before anything is
//! answered the system is asked whose the connection is (`owner.rs`).
//!
//! Whoever is refused, for whatever reason, sees the connection close and not a byte. So this reads the request
//! itself: hyper answers what it cannot parse.

use crate::api::App;
use crate::owner::No;
use serde_json::json;
use std::collections::VecDeque;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpSocket, TcpStream};
use tokio::time::timeout;

/// The only page that is answered. Not the bridge's `--site`, and not the old address.
pub const ORIGIN: &str = "https://mote.watch";
/// Connections at once. For tidiness: another program can take them all, and then nobody gets in.
const AT_ONCE: usize = 16;
/// Answers a minute, counted only for who passed every check, so a stranger uses none of them up.
const A_MINUTE: usize = 12;
/// After a restart the program before may still have the port.
const AGAIN: Duration = Duration::from_secs(10);
const HEAD: usize = 4096;
const BODY: &[u8] = b"{}";

/// Whether this run may have a door at all, whatever the owner chose: a released program for that page. And
/// `ordinary`: whoever gets in would command a program with more rights than its own.
pub fn possible(development: bool, origins: &[String], ordinary: bool) -> bool {
    !development && ordinary && origins.iter().any(|o| o == ORIGIN)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Ask {
    Preflight,
    Hello,
}

#[derive(Debug, PartialEq, Eq)]
enum Shape {
    /// Not all of it is here.
    More,
    Is(Ask),
    /// Anything else.
    No,
}

/// What `b`, all that came so far, is to the door on `port`.
fn shape(b: &[u8], port: u16) -> Shape {
    let Some(end) = b.windows(4).position(|w| w == b"\r\n\r\n") else {
        return if b.len() < HEAD {
            Shape::More
        } else {
            Shape::No
        };
    };
    if end > HEAD {
        return Shape::No;
    }
    let (head, rest) = (&b[..end], &b[end + 4..]);
    match asks(head, port) {
        Some(Ask::Preflight) if rest.is_empty() => Shape::Is(Ask::Preflight),
        Some(Ask::Hello) if rest == BODY => Shape::Is(Ask::Hello),
        Some(Ask::Hello) if BODY.starts_with(rest) => Shape::More,
        _ => Shape::No,
    }
}

fn asks(head: &[u8], port: u16) -> Option<Ask> {
    let mut lines = std::str::from_utf8(head).ok()?.split("\r\n");
    let ask = match lines.next()? {
        "OPTIONS /hello HTTP/1.1" => Ask::Preflight,
        "POST /hello HTTP/1.1" => Ask::Hello,
        _ => return None,
    };
    let mut headers = Vec::new();
    for l in lines {
        let (name, value) = l.split_once(':')?;
        let plain = |c: u8| c.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&c);
        if name.is_empty() || !name.bytes().all(plain) {
            return None; // a folded line and a space before the colon too
        }
        if !value.bytes().all(|c| c == b' ' || c.is_ascii_graphic()) {
            return None;
        }
        headers.push((name, value.trim_matches(' ')));
    }
    // `None`: there twice
    let one = |n: &str| {
        let mut all = headers.iter().filter(|h| h.0.eq_ignore_ascii_case(n));
        let first = all.next().map(|h| h.1);
        all.next().is_none().then_some(first)
    };
    let here = format!("127.0.0.1:{port}");
    if one("host")? != Some(here.as_str())
        || one("origin")? != Some(ORIGIN)
        || one("transfer-encoding")?.is_some()
    {
        return None;
    }
    let len = one("content-length")?;
    let ok = match ask {
        Ask::Preflight => {
            one("access-control-request-method")? == Some("POST") && matches!(len, None | Some("0"))
        }
        Ask::Hello => one("content-type")? == Some("application/json") && len == Some("2"),
    };
    ok.then_some(ask)
}

/// A whole answer. The connection ends with it.
fn answer(ask: Ask, body: &str) -> String {
    let (status, more) = match ask {
        Ask::Preflight => (
            "204 No Content",
            "access-control-allow-methods: POST\r\naccess-control-allow-headers: content-type\r\n\
             access-control-allow-private-network: true\r\n"
                .to_string(),
        ),
        Ask::Hello => (
            "200 OK",
            format!(
                "content-type: application/json\r\ncontent-length: {}\r\n",
                body.len()
            ),
        ),
    };
    format!(
        "HTTP/1.1 {status}\r\n{more}access-control-allow-origin: {ORIGIN}\r\nvary: origin\r\n\
         cache-control: no-store\r\nconnection: close\r\n\r\n{body}"
    )
}

type Ours = dyn Fn(SocketAddr, SocketAddr) -> Result<(), No> + Send + Sync;

struct Desk {
    port: u16,
    /// Whose the connection is (`owner::ours`).
    ours: Box<Ours>,
    /// What to hand out, written down as given; `None`: not now.
    give: Box<dyn Fn() -> Option<String> + Send + Sync>,
    /// For the first byte: a browser may connect first and ask the person afterwards whether the page may.
    /// `owner.rs` lets no connection be much older.
    first: Duration,
    /// For the rest of the request, and for writing the answer.
    rest: Duration,
    given: Mutex<VecDeque<Instant>>,
    /// Refusals of `ours` the log has.
    said: Mutex<Vec<No>>,
}

impl Desk {
    fn new(
        port: u16,
        ours: Box<Ours>,
        give: Box<dyn Fn() -> Option<String> + Send + Sync>,
    ) -> Desk {
        Desk {
            port,
            ours,
            give,
            first: Duration::from_secs(60),
            rest: Duration::from_secs(2),
            given: Mutex::default(),
            said: Mutex::default(),
        }
    }

    /// One more answer in this minute?
    fn may(&self, now: Instant) -> bool {
        let mut g = self.given.lock().unwrap();
        g.retain(|t| now.saturating_duration_since(*t) < Duration::from_secs(60));
        let ok = g.len() < A_MINUTE;
        if ok {
            g.push_back(now);
        }
        ok
    }

    /// Each reason once: who keeps asking does not fill the log.
    fn refused(&self, why: No) {
        let mut said = self.said.lock().unwrap();
        if !said.contains(&why) {
            said.push(why);
            elogln!(
                "Door: refused a program on this computer: {} (said once)",
                why.text()
            );
        }
    }
}

async fn read(s: &mut TcpStream, d: &Desk) -> Option<Ask> {
    let mut b = [0; HEAD + 64];
    let mut n = timeout(d.first, s.read(&mut b)).await.ok()?.ok()?;
    if n == 0 {
        return None;
    }
    let rest = async {
        loop {
            match shape(&b[..n], d.port) {
                Shape::Is(a) => return Some(a),
                Shape::No => return None,
                Shape::More => {}
            }
            // 0: it ended, or the buffer is full
            match s.read(&mut b[n..]).await {
                Ok(m) if m > 0 => n += m,
                _ => return None,
            }
        }
    };
    timeout(d.rest, rest).await.ok()?
}

/// One connection, one request. `None`: it closes without a word.
async fn one(mut s: TcpStream, d: Arc<Desk>) -> Option<()> {
    // both ends of the very connection the answer goes to, never from what it says
    let (asker, here) = (s.peer_addr().ok()?, s.local_addr().ok()?);
    if here != SocketAddr::from((Ipv4Addr::LOCALHOST, d.port)) {
        return None;
    }
    let ask = read(&mut s, &d).await?;
    let check = d.clone();
    let ours = tokio::task::spawn_blocking(move || (check.ours)(asker, here));
    if let Err(why) = ours.await.ok()? {
        d.refused(why);
        return None;
    }
    let body = match ask {
        Ask::Preflight => String::new(),
        Ask::Hello if d.may(Instant::now()) => (d.give)()?,
        Ask::Hello => return None,
    };
    let say = answer(ask, &body);
    let write = async {
        s.write_all(say.as_bytes()).await?;
        s.shutdown().await
    };
    timeout(d.rest, write).await.ok()?.ok()
}

/// Until its task is ended, and with it every connection it has.
async fn serve(l: TcpListener, d: Arc<Desk>) {
    let mut all = tokio::task::JoinSet::new();
    loop {
        match l.accept().await {
            Ok((s, _)) => {
                while all.try_join_next().is_some() {}
                if all.len() < AT_ONCE {
                    all.spawn(one(s, d.clone()));
                }
            }
            Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
        }
    }
}

/// 127.0.0.1 and nobody beside it. On Windows that has to be asked for. On Linux a port with a listener is
/// nobody else's anyway, also with `SO_REUSEADDR`, which only makes the connections of the run before, closed a
/// minute ago at most, not count as one.
fn bind(port: u16) -> std::io::Result<TcpListener> {
    let s = TcpSocket::new_v4()?;
    #[cfg(windows)]
    exclusive(&s)?;
    #[cfg(target_os = "linux")]
    s.set_reuseaddr(true)?;
    s.bind(SocketAddr::from((Ipv4Addr::LOCALHOST, port)))?;
    s.listen(64)
}

#[cfg(windows)]
fn exclusive(s: &TcpSocket) -> std::io::Result<()> {
    use std::os::windows::io::AsRawSocket;
    #[link(name = "ws2_32")]
    extern "system" {
        fn setsockopt(s: usize, level: i32, name: i32, value: *const i32, len: i32) -> i32;
    }
    const SOL_SOCKET: i32 = 0xffff;
    const SO_EXCLUSIVEADDRUSE: i32 = !4;
    // SAFETY: `s` is open, and the value a BOOL that lives through the call.
    let r = unsafe {
        setsockopt(
            s.as_raw_socket() as usize,
            SOL_SOCKET,
            SO_EXCLUSIVEADDRUSE,
            &1,
            4,
        )
    };
    if r == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

/// The first of `ports` that is free, and those before it that were not. Until `until` each is tried again.
/// `wants` going false ends it.
async fn first_free(
    ports: &[u16],
    until: Option<Instant>,
    wants: impl Fn() -> bool,
) -> (Option<(u16, TcpListener)>, Vec<u16>) {
    let mut used = Vec::new();
    for p in ports {
        while wants() {
            match bind(*p) {
                Ok(l) => return (Some((*p, l)), used),
                Err(_) if until.is_some_and(|t| Instant::now() < t) => {
                    tokio::time::sleep(Duration::from_millis(100)).await
                }
                Err(_) => {
                    used.push(*p);
                    break;
                }
            }
        }
    }
    (None, used)
}

/// Ports where the door may be: not those the bridge itself has, or will have at the next start.
fn free_of(own: &[u16]) -> Vec<u16> {
    let ports = crate::door::PORTS.into_iter();
    ports.filter(|p| !own.contains(p)).collect()
}

fn own_ports(app: &App) -> Vec<u16> {
    let mut own = vec![app.port, crate::api::share_port_wanted(app)];
    own.push(app.running.lock().unwrap().peer_port());
    if let Some(s) = &app.settings {
        own.push(s.lock().unwrap().peer_port());
    }
    own
}

/// Opens or closes the door as the owner has it now. `restarted`: the program before may still have the port.
pub async fn follow(app: &Arc<App>, restarted: bool) {
    let Some(door) = &app.door else { return };
    let wants = || door.lock().unwrap().wanted();
    let _one = if wants() {
        // somebody is at it already
        let Ok(g) = app.door_op.try_lock() else {
            return;
        };
        g
    } else {
        app.door_op.lock().await
    };
    if !wants() {
        door.lock().unwrap().close();
        return;
    }
    if door.lock().unwrap().is_open() {
        return;
    }
    let ports = free_of(&own_ports(app));
    let until = restarted.then(|| Instant::now() + AGAIN);
    let (found, used) = first_free(&ports, until, wants).await;
    if !wants() {
        return;
    }
    for p in &used {
        logln!("Door: port {p} was in use by another program");
    }
    let open = found.map(|(port, l)| {
        logln!("Door: browsers on this computer find this bridge at port {port}");
        (port, tokio::spawn(serve(l, Arc::new(desk(app, port)))))
    });
    door.lock().unwrap().tried(open, used);
}

fn desk(app: &Arc<App>, port: u16) -> Desk {
    let app = Arc::downgrade(app);
    let give = move || {
        let app = app.upgrade()?;
        if app.next_token.lock().unwrap().is_some() {
            return None; // a new pairing is being made: this one is over in a moment
        }
        app.door.as_ref()?.lock().unwrap().gave(crate::api::now())?;
        logln!("Door: gave the pairing to a browser on this computer");
        Some(json!({ "v": 1, "port": app.port, "token": app.token }).to_string())
    };
    Desk::new(port, Box::new(crate::owner::ours), Box::new(give))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const PORT: u16 = 16_683;
    const SAYS: &str = r#"{"v":1,"port":50123,"token":"0123456789abcdef0123456789abcdef"}"#;

    fn post(port: u16) -> String {
        format!(
            "POST /hello HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: keep-alive\r\nContent-Length: 2\r\n\
             User-Agent: Mozilla/5.0 (X11; Linux x86_64)\r\nContent-Type: application/json\r\nAccept: */*\r\n\
             Origin: https://mote.watch\r\nSec-Fetch-Mode: cors\r\n\r\n{{}}"
        )
    }

    fn preflight(port: u16) -> String {
        format!(
            "OPTIONS /hello HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept: */*\r\n\
             Access-Control-Request-Method: POST\r\nAccess-Control-Request-Headers: content-type\r\n\
             Access-Control-Request-Private-Network: true\r\nOrigin: https://mote.watch\r\n\r\n"
        )
    }

    /// Requests that differ from the right one in one thing.
    fn wrong(port: u16) -> Vec<String> {
        let p = post(port);
        let o = preflight(port);
        let origin = "Origin: https://mote.watch\r\n";
        let host = format!("Host: 127.0.0.1:{port}\r\n");
        let mut all = vec![
            "\r\n\r\n".into(),
            "hello\r\n\r\n".into(),
            "\u{16}\u{3}\u{1}\u{2}\r\n\r\n".into(),
            format!("{p}x"),
            format!("{p}{p}"),
            format!("{o}{o}"),
            format!("{o}{{}}"),
            p.replace("{}", "[]"),
            p.replace("Length: 2", "Length: 3") + " ",
            p.replace("Length: 2", "Length: +2"),
            p.replace("Content-Length: 2", "Transfer-Encoding: chunked"),
            p.replace(
                "Content-Length: 2",
                "Content-Length: 2\r\nTransfer-Encoding: chunked",
            ),
            p.replace(
                "Content-Length: 2",
                "Content-Length: 2\r\ncontent-length: 2",
            ),
            p.replace("Content-Length: 2\r\n", ""),
            p.replace("application/json", "text/plain"),
            p.replace("Content-Type: application/json\r\n", ""),
            p.replace("Accept: */*", " folded"),
            p.replace("Accept: */*", "Accept : */*"),
            p.replace("Accept: */*", "no colon"),
            p.replace("Accept: */*", "Accept: \t"),
            p.replace("Accept: */*", "Accept: */*\nX: 1"),
            p.replace("Accept: */*", "Accept: \u{e9}"),
            p.replace("HTTP/1.1", "HTTP/1.0"),
            p.replace("POST /hello", "GET /hello"),
            p.replace("POST /hello", "POST /hello?x"),
            p.replace("POST /hello", "POST /"),
            p.replace("POST /hello", "POST  /hello"),
            p.replace("POST /hello", "POST http://127.0.0.1/hello"),
            o.replace("Method: POST", "Method: PUT"),
            o.replace("Access-Control-Request-Method: POST\r\n", ""),
            o.replace("Accept: */*", "Content-Length: 2"),
        ];
        for r in [&p, &o] {
            for other in [
                "",
                "Origin: null\r\n",
                "Origin: http://mote.watch\r\n",
                "Origin: https://mote.watch:443\r\n",
                "Origin: https://mote.watch.example\r\n",
                "Origin: https://MOTE.watch\r\n",
                "Origin: https://jaminb.github.io\r\n",
                "Origin: http://127.0.0.1\r\n",
                "Origin: https://mote.watch\r\nOrigin: https://mote.watch\r\n",
                "Origin: https://mote.watch\r\norigin: https://example.com\r\n",
            ] {
                all.push(r.replace(origin, other));
            }
            for other in [
                String::new(),
                "Host: 127.0.0.1\r\n".into(),
                format!("Host: 127.0.0.1:{}\r\n", port - 1),
                format!("Host: localhost:{port}\r\n"),
                format!("Host: [::1]:{port}\r\n"),
                format!("Host: mote.watch:{port}\r\n"),
                format!("{host}{host}"),
            ] {
                all.push(r.replace(&host, &other));
            }
        }
        all
    }

    #[test]
    fn exactly_two_requests_are_known() {
        assert_eq!(shape(post(PORT).as_bytes(), PORT), Shape::Is(Ask::Hello));
        assert_eq!(
            shape(preflight(PORT).as_bytes(), PORT),
            Shape::Is(Ask::Preflight)
        );
        for r in wrong(PORT) {
            assert_eq!(shape(r.as_bytes(), PORT), Shape::No, "{r}");
        }
    }

    #[test]
    fn a_request_in_pieces_is_waited_for_but_not_a_long_one() {
        for r in [post(PORT), preflight(PORT)] {
            for n in 0..r.len() {
                assert_eq!(shape(&r.as_bytes()[..n], PORT), Shape::More, "{n}");
            }
            let long = |n| {
                r.replace("Accept: */*", &format!("Accept: {}", "x".repeat(n)))
                    .into_bytes()
            };
            assert!(matches!(shape(&long(2000), PORT), Shape::Is(_)));
            assert_eq!(shape(&long(HEAD), PORT), Shape::No);
            assert_eq!(shape(&long(HEAD)[..HEAD], PORT), Shape::No, "no end yet");
        }
    }

    #[test]
    fn no_door_for_these() {
        let sites = |s: &[&str]| s.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let released = sites(&["https://mote.watch", "https://jaminb.github.io"]);
        assert!(possible(false, &released, true));
        assert!(!possible(true, &released, true), "a development build");
        assert!(
            !possible(false, &released, false),
            "root, a service, elevated"
        );
        for other in [&["http://localhost:8137"][..], &["http://mote.watch"], &[]] {
            assert!(!possible(false, &sites(other), true), "{other:?}");
        }
    }

    #[test]
    fn the_bridges_own_ports_are_left_alone() {
        assert_eq!(free_of(&[50_123, 6683, 6684]), crate::door::PORTS);
        assert_eq!(free_of(&[50_123, 6683, 16_683]), [21_683, 26_683]);
        assert_eq!(free_of(&[21_683, 26_683, 16_683]), [0u16; 0]);
    }

    /// A desk behind a real listener, how often it gave, and its task.
    struct Run {
        port: u16,
        gave: Arc<AtomicUsize>,
        desk: Arc<Desk>,
        task: tokio::task::JoinHandle<()>,
    }

    fn run(ours: fn() -> Result<(), No>, change: impl Fn(&mut Desk)) -> Run {
        let l = bind(0).unwrap();
        let port = l.local_addr().unwrap().port();
        let gave = Arc::new(AtomicUsize::new(0));
        let g = gave.clone();
        let give = move || {
            g.fetch_add(1, Ordering::Relaxed);
            Some(SAYS.to_string())
        };
        let mut desk = Desk::new(port, Box::new(move |_, _| ours()), Box::new(give));
        change(&mut desk);
        let desk = Arc::new(desk);
        let task = tokio::spawn(serve(l, desk.clone()));
        Run {
            port,
            gave,
            desk,
            task,
        }
    }

    /// Everything that comes back until the connection is over, however it ends.
    async fn all(s: &mut TcpStream) -> String {
        let mut got = Vec::new();
        let end = timeout(Duration::from_secs(20), s.read_to_end(&mut got)).await;
        assert!(end.is_ok(), "it stays open");
        String::from_utf8(got).unwrap()
    }

    async fn send(port: u16, what: &str) -> String {
        let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let _ = s.write_all(what.as_bytes()).await;
        all(&mut s).await
    }

    #[tokio::test]
    async fn a_browser_of_this_user_gets_the_pairing() {
        let r = run(|| Ok(()), |_| {});
        let first = send(r.port, &preflight(r.port)).await;
        assert!(first.starts_with("HTTP/1.1 204 "), "{first}");
        assert!(first.ends_with("\r\n\r\n") && !first.contains("token"));
        assert_eq!(r.gave.load(Ordering::Relaxed), 0);
        let then = send(r.port, &post(r.port)).await;
        let (head, body) = then.split_once("\r\n\r\n").unwrap();
        assert!(head.starts_with("HTTP/1.1 200 OK\r\n"), "{head}");
        assert_eq!(body, SAYS);
        for h in [
            "access-control-allow-origin: https://mote.watch",
            "cache-control: no-store",
            "connection: close",
            "content-type: application/json",
        ] {
            assert!(head.split("\r\n").any(|l| l == h), "{h}");
        }
        assert!(!then.contains('*'));
        assert_eq!(r.gave.load(Ordering::Relaxed), 1);
    }

    #[tokio::test]
    async fn everything_else_closes_without_a_byte() {
        let r = run(|| Ok(()), |d| d.rest = Duration::from_millis(300));
        for w in wrong(r.port) {
            assert_eq!(send(r.port, &w).await, "", "{w}");
        }
        assert_eq!(r.gave.load(Ordering::Relaxed), 0);
        assert!(r.desk.given.lock().unwrap().is_empty(), "nothing used up");
    }

    #[tokio::test]
    async fn who_is_not_this_user_or_cannot_be_told_gets_nothing() {
        let all: [fn() -> Result<(), No>; 5] = [
            || Err(No::Other),
            || Err(No::Unread),
            || Err(No::Missing),
            || Err(No::Closed),
            || Err(No::System),
        ];
        for no in all {
            let r = run(no, |_| {});
            for _ in 0..A_MINUTE + 1 {
                assert_eq!(send(r.port, &post(r.port)).await, "");
            }
            assert_eq!(send(r.port, &preflight(r.port)).await, "", "nor that");
            assert_eq!(r.gave.load(Ordering::Relaxed), 0);
            assert!(r.desk.given.lock().unwrap().is_empty(), "nothing used up");
            assert_eq!(r.desk.said.lock().unwrap().len(), 1, "logged once");
        }
    }

    /// With the real check: this very program is the bridge.
    #[tokio::test]
    async fn the_real_check_is_asked() {
        let r = run(|| Ok(()), |d| d.ours = Box::new(crate::owner::ours));
        assert_eq!(send(r.port, &post(r.port)).await, "");
        assert_eq!(*r.desk.said.lock().unwrap(), [No::Bridge]);
    }

    #[tokio::test]
    async fn twelve_a_minute() {
        let r = run(|| Ok(()), |_| {});
        for _ in 0..A_MINUTE {
            assert!(send(r.port, &post(r.port)).await.ends_with(SAYS));
        }
        assert_eq!(send(r.port, &post(r.port)).await, "");
        let d = Desk::new(1, Box::new(|_, _| Ok(())), Box::new(|| None));
        let t = Instant::now();
        assert!((0..A_MINUTE).all(|_| d.may(t)));
        assert!(!d.may(t + Duration::from_secs(59)));
        assert!(d.may(t + Duration::from_secs(60)));
    }

    #[tokio::test]
    async fn who_says_nothing_or_too_slowly_is_let_go() {
        let r = run(
            || Ok(()),
            |d| {
                d.first = Duration::from_millis(800);
                d.rest = Duration::from_millis(200);
            },
        );
        let t = Instant::now();
        assert_eq!(send(r.port, "").await, "");
        assert!(t.elapsed() >= Duration::from_millis(700), "waits for it");
        let t = Instant::now();
        assert_eq!(send(r.port, &post(r.port)[..40]).await, "");
        assert!(t.elapsed() < Duration::from_millis(700), "but not then");
        // the first byte may be late
        let mut s = TcpStream::connect(("127.0.0.1", r.port)).await.unwrap();
        tokio::time::sleep(Duration::from_millis(400)).await;
        s.write_all(post(r.port).as_bytes()).await.unwrap();
        assert!(all(&mut s).await.ends_with(SAYS));
        let d = Desk::new(1, Box::new(|_, _| Ok(())), Box::new(|| None));
        assert_eq!((d.first.as_secs(), d.rest.as_secs()), (60, 2));
    }

    #[tokio::test]
    async fn sixteen_at_once_and_all_gone_when_it_closes() {
        let r = run(|| Ok(()), |_| {});
        let mut held = Vec::new();
        for _ in 0..AT_ONCE {
            held.push(TcpStream::connect(("127.0.0.1", r.port)).await.unwrap());
        }
        assert_eq!(send(r.port, &post(r.port)).await, "", "one too many");
        // a place that is free again is given again
        let mut first = held.remove(0);
        first.write_all(post(r.port).as_bytes()).await.unwrap();
        assert!(all(&mut first).await.ends_with(SAYS));
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(send(r.port, &post(r.port)).await.ends_with(SAYS));
        r.task.abort();
        let _ = r.task.await;
        for s in &mut held {
            assert_eq!(all(s).await, "");
        }
        assert!(TcpStream::connect(("127.0.0.1", r.port)).await.is_err());
    }

    #[tokio::test]
    async fn nobody_else_gets_the_port_and_a_restart_gets_it_back() {
        let r = run(|| Ok(()), |_| {});
        let p = r.port;
        assert!(bind(p).is_err());
        assert!(std::net::TcpListener::bind(("127.0.0.1", p)).is_err());
        assert!(send(p, &post(p)).await.ends_with(SAYS));
        let yes = || true;
        // taken: said, and the next one
        let other = bind(0).unwrap();
        let q = other.local_addr().unwrap().port();
        drop(other);
        let (found, used) = first_free(&[p, q], None, yes).await;
        assert_eq!((found.map(|f| f.0), used), (Some(q), vec![p]));
        let (found, used) = first_free(&[p], None, yes).await;
        assert_eq!((found.is_none(), used), (true, vec![p]));
        // the one before lets go a little later, just after it answered somebody
        let task = r.task;
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(400)).await;
            task.abort();
        });
        let until = Some(Instant::now() + AGAIN);
        let (found, used) = first_free(&[p, q], until, yes).await;
        assert_eq!((found.map(|f| f.0), used), (Some(p), vec![]));
        // turned off while it waits
        let held = bind(0).unwrap();
        let p = held.local_addr().unwrap().port();
        let t = Instant::now();
        let off = || t.elapsed() < Duration::from_millis(300);
        let (found, used) = first_free(&[p], until, off).await;
        assert_eq!((found.is_none(), used), (true, vec![]));
        assert!(t.elapsed() < Duration::from_secs(5));
    }
}
