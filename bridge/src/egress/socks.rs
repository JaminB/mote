// The SOCKS5 client: a greeting, a login, CONNECT (RFC 1928, 1929), over a stream it is given. It opens no socket. The
// proxy is a stranger: of its answers only the bytes the protocol has are read, each wait has an end, and nothing it
// says is handed on but the number of its refusal.
#![allow(dead_code)] // until the gate dials with it

use std::future::Future;
use std::net::{IpAddr, SocketAddr};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

/// How long the greeting may take, with the login.
pub const GREET_WAIT: Duration = Duration::from_secs(10);

/// How long the proxy may take to reach the other end. With the greeting up to 25 s, more than
/// `rules::TAMPER_START_WAIT`: who waits at the start puts its own limit around `connect`. Dropping the future closes
/// the stream.
pub const CONNECT_WAIT: Duration = Duration::from_secs(15);

/// Without `Debug`, so that it cannot come into a log or an error by being printed.
#[derive(Clone, Copy)]
pub struct Login<'a> {
    pub name: &'a str,
    pub password: &'a str,
}

#[derive(Clone, Copy)]
pub enum To<'a> {
    Addr(SocketAddr),
    /// The proxy looks it up; this computer never does.
    Name(&'a str, u16),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SocksErr {
    /// What it said is no SOCKS5.
    NotSocks5,
    /// It takes nobody without a login, and there is none.
    NeedsLogin,
    /// It does not take this login, or it takes none.
    Refused,
    /// It took the greeting and did not connect. The number is its own, and may be one that RFC 1928 does not have.
    Reply(u8),
    /// No whole answer in time.
    Silent,
    /// The connection ended before a whole answer.
    Cut,
    /// A login that SOCKS5 has no room for, or a name that is none. Nothing was sent.
    Unsendable,
}

const VERSION: u8 = 5;
const LOGIN_VERSION: u8 = 1;
const NO_LOGIN: u8 = 0;
const BY_PASSWORD: u8 = 2;
const NO_METHOD: u8 = 0xff;
const CONNECT: u8 = 1;
const V4: u8 = 1;
const NAME: u8 = 3;
const V6: u8 = 4;

/// Is it there, and does it take the login? The connection is of no further use and is closed.
pub async fn greet<S>(mut s: S, login: Option<Login<'_>>) -> Result<(), SocksErr>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let login = login_bytes(login)?;
    in_time(GREET_WAIT, hello(&mut s, login)).await
}

/// The same stream once it leads to `to`. After an error it is gone, so nobody goes on with one that stands in the
/// middle of an answer.
pub async fn connect<S>(s: S, login: Option<Login<'_>>, to: To<'_>) -> Result<S, SocksErr>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    request(to)?;
    onward(greeted(s, login).await?, to).await
}

/// The first half of `connect`, for one who has to know which half failed: the stream once it took the greeting.
pub async fn greeted<S>(mut s: S, login: Option<Login<'_>>) -> Result<S, SocksErr>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let login = login_bytes(login)?;
    in_time(GREET_WAIT, hello(&mut s, login)).await?;
    Ok(s)
}

/// The second half: from a stream that was `greeted` to one that leads to `to`.
pub async fn onward<S>(mut s: S, to: To<'_>) -> Result<S, SocksErr>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let ask = request(to)?;
    in_time(CONNECT_WAIT, lead(&mut s, &ask)).await?;
    Ok(s)
}

/// One limit for the whole of it: a proxy that sends a byte now and then gets no more time.
async fn in_time<T>(
    limit: Duration,
    f: impl Future<Output = Result<T, SocksErr>>,
) -> Result<T, SocksErr> {
    tokio::time::timeout(limit, f)
        .await
        .unwrap_or(Err(SocksErr::Silent))
}

/// With its length before it, which is one byte.
fn put(out: &mut Vec<u8>, text: &str) -> Result<(), SocksErr> {
    match u8::try_from(text.len()) {
        Ok(n) if n > 0 => out.push(n),
        _ => return Err(SocksErr::Unsendable),
    }
    out.extend_from_slice(text.as_bytes());
    Ok(())
}

fn login_bytes(login: Option<Login<'_>>) -> Result<Option<Vec<u8>>, SocksErr> {
    let Some(l) = login else { return Ok(None) };
    let mut out = vec![LOGIN_VERSION];
    put(&mut out, l.name)?;
    put(&mut out, l.password)?;
    Ok(Some(out))
}

/// Not an address in another spelling (`2130706433`, `0x7f.1`): the proxy would read it as one, and with a proxy on this
/// computer that is this computer. The same rule as in `netguard::tracker_target`.
fn is_name(name: &str) -> bool {
    let last = name.strip_suffix('.').unwrap_or(name).rsplit('.').next();
    let last = last.unwrap_or("").to_ascii_lowercase();
    name.bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        && !last.bytes().all(|b| b.is_ascii_digit())
        && !last.starts_with("0x")
}

fn request(to: To<'_>) -> Result<Vec<u8>, SocksErr> {
    let mut out = vec![VERSION, CONNECT, 0];
    let port = match to {
        To::Addr(a) => {
            // IPv4 written as IPv6 is IPv4: a proxy without IPv6 would refuse it
            match a.ip().to_canonical() {
                IpAddr::V4(ip) => {
                    out.push(V4);
                    out.extend(ip.octets());
                }
                IpAddr::V6(ip) => {
                    out.push(V6);
                    out.extend(ip.octets());
                }
            }
            a.port()
        }
        To::Name(name, port) => {
            if !is_name(name) {
                return Err(SocksErr::Unsendable);
            }
            out.push(NAME);
            put(&mut out, name)?;
            port
        }
    };
    out.extend(port.to_be_bytes());
    Ok(out)
}

async fn hello<S>(s: &mut S, login: Option<Vec<u8>>) -> Result<(), SocksErr>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    // With a login only the login is offered, as reqwest does for trackers and plugins. If "no login" stood beside it,
    // a proxy could pass here that those then fail at, and a wrong password would go unnoticed.
    let offer = if login.is_some() {
        BY_PASSWORD
    } else {
        NO_LOGIN
    };
    say(s, &[VERSION, 1, offer]).await?;
    let [version, method] = hear(s).await?;
    match (version, method, login) {
        (VERSION, NO_LOGIN, None) => Ok(()),
        (VERSION, BY_PASSWORD, Some(l)) => {
            say(s, &l).await?;
            match hear(s).await? {
                [LOGIN_VERSION, 0] => Ok(()),
                [LOGIN_VERSION, _] => Err(SocksErr::Refused),
                _ => Err(SocksErr::NotSocks5),
            }
        }
        // the second, unasked, says the same as the first
        (VERSION, NO_METHOD | BY_PASSWORD, None) => Err(SocksErr::NeedsLogin),
        (VERSION, NO_METHOD | NO_LOGIN, Some(_)) => Err(SocksErr::Refused),
        _ => Err(SocksErr::NotSocks5),
    }
}

/// Reads its answer to the last byte and no further: what follows is the other end's.
async fn lead<S>(s: &mut S, ask: &[u8]) -> Result<(), SocksErr>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    say(s, ask).await?;
    let [version, reply, zero, kind] = hear(s).await?;
    if version != VERSION || zero != 0 {
        return Err(SocksErr::NotSocks5);
    }
    if reply != 0 {
        return Err(SocksErr::Reply(reply));
    }
    // the address the proxy connected from: nobody needs it
    let len = match kind {
        V4 => 4,
        V6 => 16,
        NAME => {
            let [n] = hear(s).await?;
            if n == 0 {
                return Err(SocksErr::NotSocks5); // as reqwest has it, which would then fail for every tracker
            }
            usize::from(n)
        }
        _ => return Err(SocksErr::NotSocks5),
    };
    let mut rest = [0; u8::MAX as usize + 2];
    s.read_exact(&mut rest[..len + 2])
        .await
        .map_err(|_| SocksErr::Cut)?;
    Ok(())
}

async fn say<S: AsyncWrite + Unpin>(s: &mut S, bytes: &[u8]) -> Result<(), SocksErr> {
    s.write_all(bytes).await.map_err(|_| SocksErr::Cut)?;
    s.flush().await.map_err(|_| SocksErr::Cut)
}

async fn hear<S: AsyncRead + Unpin, const N: usize>(s: &mut S) -> Result<[u8; N], SocksErr> {
    let mut b = [0; N];
    s.read_exact(&mut b).await.map_err(|_| SocksErr::Cut)?;
    Ok(b)
}

/// A SOCKS5 proxy for tests, on 127.0.0.1 or over a pipe. It writes down what it was asked, and misbehaves as told.
#[cfg(test)]
pub(crate) mod testkit {
    use std::net::SocketAddr;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;
    use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    #[derive(Clone, Debug, PartialEq, Eq)]
    pub enum Heard {
        /// The ways to log in that it was offered.
        Greeting(Vec<u8>),
        Login(String, String),
        ToAddr(u8, SocketAddr),
        /// The first is the command, 1 for CONNECT.
        ToName(u8, String, u16),
        /// What still came once the talk was over.
        After(Vec<u8>),
    }

    #[derive(Clone, Copy, PartialEq, Eq)]
    pub enum At {
        Greeting,
        Login,
        Request,
    }

    #[derive(Clone)]
    pub enum Does {
        Says(Vec<u8>),
        /// One byte, a pause, the next.
        Drips(Vec<u8>, Duration),
        /// The right answer, after this long.
        Waits(Duration),
        Nothing,
        Closes,
    }

    #[derive(Clone, Default)]
    pub struct Manners {
        pub login: Option<(&'static str, &'static str)>,
        /// Where every CONNECT ends, whatever was asked for. Without one it refuses with 5.
        pub leads_to: Option<SocketAddr>,
        /// What it does in place of its answer at these points.
        pub instead: Vec<(At, Does)>,
        /// The same for a CONNECT by name, by where it leads.
        pub by_name: Option<fn(&str, u16) -> Does>,
    }

    pub type Notes = Arc<Mutex<Vec<Heard>>>;

    pub struct FakeProxy {
        pub addr: SocketAddr,
        pub notes: Notes,
        task: tokio::task::JoinHandle<()>,
    }

    impl FakeProxy {
        pub async fn start(manners: Manners) -> FakeProxy {
            let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let addr = l.local_addr().unwrap();
            let notes = Notes::default();
            let all = notes.clone();
            let task = tokio::spawn(async move {
                let mut open = tokio::task::JoinSet::new();
                while let Ok((s, _)) = l.accept().await {
                    open.spawn(serve(s, manners.clone(), all.clone()));
                }
            });
            FakeProxy { addr, notes, task }
        }

        pub fn heard(&self) -> Vec<Heard> {
            self.notes.lock().unwrap().clone()
        }
    }

    /// Its connections end with it.
    impl Drop for FakeProxy {
        fn drop(&mut self) {
            self.task.abort();
        }
    }

    /// One connection, to its end.
    pub async fn serve<S>(mut s: S, m: Manners, notes: Notes)
    where
        S: AsyncRead + AsyncWrite + Unpin,
    {
        if !matches!(talk(&mut s, &m, &notes).await, Ok(End::Listens)) {
            return;
        }
        // stays until the other side goes, and hears all of it: a login nobody asked for must not go unseen
        let mut rest = vec![];
        let _ = s.read_to_end(&mut rest).await;
        if !rest.is_empty() {
            notes.lock().unwrap().push(Heard::After(rest));
        }
    }

    enum End {
        Listens,
        Closes,
    }

    async fn talk<S>(s: &mut S, m: &Manners, notes: &Notes) -> std::io::Result<End>
    where
        S: AsyncRead + AsyncWrite + Unpin,
    {
        let note = |h| notes.lock().unwrap().push(h);
        assert_eq!(s.read_u8().await?, 5, "the version");
        let offers = some(s).await?;
        let wanted = if m.login.is_some() { 2 } else { 0 };
        let fits = offers.contains(&wanted);
        note(Heard::Greeting(offers));
        let method = if fits { wanted } else { 0xff };
        if let Some(end) = answer(s, m, At::Greeting, &[5, method], fits).await? {
            return Ok(end);
        }
        if let Some((name, password)) = m.login {
            assert_eq!(s.read_u8().await?, 1, "the version of the login");
            let got = (text(some(s).await?), text(some(s).await?));
            let right = got.0 == name && got.1 == password;
            note(Heard::Login(got.0, got.1));
            if let Some(end) = answer(s, m, At::Login, &[1, u8::from(!right)], right).await? {
                return Ok(end);
            }
        }
        let mut head = [0; 4];
        s.read_exact(&mut head).await?;
        assert_eq!((head[0], head[2]), (5, 0), "the version, the reserved byte");
        note(match head[3] {
            1 => {
                let mut ip = [0; 4];
                s.read_exact(&mut ip).await?;
                Heard::ToAddr(head[1], (ip, s.read_u16().await?).into())
            }
            4 => {
                let mut ip = [0; 16];
                s.read_exact(&mut ip).await?;
                Heard::ToAddr(head[1], (ip, s.read_u16().await?).into())
            }
            kind => {
                assert_eq!(kind, 3, "the kind of address");
                let name = text(some(s).await?);
                Heard::ToName(head[1], name, s.read_u16().await?)
            }
        });
        let mut far = match m.leads_to {
            Some(a) => TcpStream::connect(a).await.ok(),
            None => None,
        };
        let to = notes.lock().unwrap().last().cloned();
        if let (Some(f), Some(Heard::ToName(_, name, port))) = (m.by_name, to) {
            let m = Manners {
                instead: vec![(At::Request, f(&name, port))],
                ..m.clone()
            };
            let end = answer(s, &m, At::Request, &[], false).await?;
            return Ok(end.unwrap_or(End::Closes));
        }
        let reply = [5, if far.is_some() { 0 } else { 5 }, 0, 1, 0, 0, 0, 0, 0, 0];
        if let Some(end) = answer(s, m, At::Request, &reply, far.is_some()).await? {
            return Ok(end);
        }
        if let Some(far) = &mut far {
            tokio::io::copy_bidirectional(s, far).await?;
        }
        Ok(End::Closes)
    }

    /// `right`: is it an answer after which the talk goes on? Else how it ends.
    async fn answer<S>(
        s: &mut S,
        m: &Manners,
        at: At,
        good: &[u8],
        right: bool,
    ) -> std::io::Result<Option<End>>
    where
        S: AsyncRead + AsyncWrite + Unpin,
    {
        let does = m.instead.iter().find(|(when, _)| *when == at);
        match does.map(|(_, does)| does) {
            None => {}
            Some(Does::Waits(long)) => tokio::time::sleep(*long).await,
            Some(Does::Closes) => return Ok(Some(End::Closes)),
            Some(Does::Nothing) => return Ok(Some(End::Listens)),
            Some(Does::Says(b)) => {
                s.write_all(b).await?;
                return Ok(Some(End::Listens));
            }
            Some(Does::Drips(bytes, pause)) => {
                for b in bytes {
                    s.write_all(&[*b]).await?;
                    tokio::time::sleep(*pause).await;
                }
                return Ok(Some(End::Listens));
            }
        }
        s.write_all(good).await?;
        Ok((!right).then_some(End::Listens))
    }

    async fn some<S: AsyncRead + Unpin>(s: &mut S) -> std::io::Result<Vec<u8>> {
        let mut b = vec![0; usize::from(s.read_u8().await?)];
        s.read_exact(&mut b).await?;
        Ok(b)
    }

    fn text(b: Vec<u8>) -> String {
        String::from_utf8(b).unwrap()
    }
}

#[cfg(test)]
mod tests {
    use super::testkit::{serve, At, Does, FakeProxy, Heard, Manners, Notes};
    use super::*;
    use tokio::io::{duplex, DuplexStream};
    use tokio::time::Instant;

    const LOGIN: Option<Login<'static>> = Some(Login {
        name: "x-somebody",
        password: "s3cret-words",
    });
    const TO: To<'static> = To::Name("tracker.example", 443);

    fn locked() -> Manners {
        Manners {
            login: LOGIN.map(|l| (l.name, l.password)),
            ..Manners::default()
        }
    }

    fn instead(m: Manners, at: At, does: Does) -> Manners {
        Manners {
            instead: vec![(at, does)],
            ..m
        }
    }

    /// Over a pipe, so that time can stand still.
    async fn ask(
        m: Manners,
        login: Option<Login<'_>>,
        to: To<'_>,
    ) -> (Result<DuplexStream, SocksErr>, Vec<Heard>) {
        let (ours, its) = duplex(1024);
        let notes = Notes::default();
        let there = tokio::spawn(serve(its, m, notes.clone()));
        let r = connect(ours, login, to).await;
        if r.is_err() {
            // our end is closed, so it has now heard all that was sent
            there.await.unwrap();
        }
        let heard = notes.lock().unwrap().clone();
        (r, heard)
    }

    async fn fails(m: Manners, login: Option<Login<'_>>) -> SocksErr {
        ask(m, login, TO).await.0.expect_err("an error")
    }

    #[tokio::test(start_paused = true)]
    async fn greets_without_login() {
        let (r, heard) = ask(Manners::default(), None, TO).await;
        assert_eq!(r.err(), Some(SocksErr::Reply(5)), "the greeting went well");
        assert_eq!(heard[0], Heard::Greeting(vec![0]));
        assert_eq!(heard.len(), 2, "no login was sent: {heard:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn logs_in() {
        let (r, heard) = ask(locked(), LOGIN, TO).await;
        assert_eq!(r.err(), Some(SocksErr::Reply(5)), "the login went well");
        assert_eq!(heard[0], Heard::Greeting(vec![2]), "nothing else offered");
        let sent = Heard::Login("x-somebody".into(), "s3cret-words".into());
        assert_eq!(heard[1], sent);
    }

    /// Every byte it writes, held against the protocol and not against the fake.
    #[tokio::test(start_paused = true)]
    async fn its_bytes_are_these() {
        let (ours, mut its) = duplex(1024);
        let says = [5, 2, 1, 0, 5, 0, 0, 1, 0, 0, 0, 0, 0, 0];
        its.write_all(&says).await.unwrap();
        drop(connect(ours, LOGIN, TO).await.unwrap());
        let mut wrote = vec![];
        its.read_to_end(&mut wrote).await.unwrap();
        let want = b"\x05\x01\x02\
            \x01\x0ax-somebody\x0cs3cret-words\
            \x05\x01\x00\x03\x0ftracker.example\x01\xbb";
        assert_eq!(wrote, want);
    }

    /// A stream that keeps what is written until it is flushed.
    #[tokio::test(start_paused = true)]
    async fn what_it_says_leaves() {
        let (ours, its) = duplex(1024);
        tokio::spawn(serve(its, locked(), Notes::default()));
        let r = greet(tokio::io::BufStream::new(ours), LOGIN).await;
        assert_eq!(r, Ok(()));
    }

    #[tokio::test(start_paused = true)]
    async fn wrong_login_is_refused() {
        let wrong = Some(Login {
            name: "x-somebody",
            password: "other",
        });
        let (r, heard) = ask(locked(), wrong, TO).await;
        assert_eq!(r.err(), Some(SocksErr::Refused));
        assert_eq!(heard.len(), 2, "it was asked for nothing: {heard:?}");
        assert_eq!(fails(locked(), None).await, SocksErr::NeedsLogin);
        // a login typed in for a proxy that takes none: reqwest would fail there too
        assert_eq!(fails(Manners::default(), LOGIN).await, SocksErr::Refused);
    }

    #[tokio::test(start_paused = true)]
    async fn a_greeting_alone_asks_for_nothing() {
        for (m, login, want) in [
            (Manners::default(), None, Ok(())),
            (locked(), LOGIN, Ok(())),
            (locked(), None, Err(SocksErr::NeedsLogin)),
        ] {
            let (ours, its) = duplex(1024);
            let notes = Notes::default();
            let there = tokio::spawn(serve(its, m, notes.clone()));
            assert_eq!(greet(ours, login).await, want);
            there.await.unwrap(); // the connection is closed
            let heard = notes.lock().unwrap();
            let logs = |h: &Heard| matches!(h, Heard::Greeting(_) | Heard::Login(..));
            assert!(heard.iter().all(logs), "{heard:?}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn asks_by_name_when_given_a_name() {
        let (_, heard) = ask(Manners::default(), None, TO).await;
        assert_eq!(heard[1], Heard::ToName(1, "tracker.example".into(), 443));
    }

    #[tokio::test(start_paused = true)]
    async fn asks_by_address_when_given_one() {
        for a in ["192.0.2.7:6881", "[2001:db8::7]:51413"] {
            let a = a.parse().unwrap();
            let (_, heard) = ask(Manners::default(), None, To::Addr(a)).await;
            assert_eq!(heard[1], Heard::ToAddr(1, a));
        }
        let inside = "[::ffff:192.0.2.7]:80".parse().unwrap();
        let (_, heard) = ask(Manners::default(), None, To::Addr(inside)).await;
        let plain = "192.0.2.7:80".parse().unwrap();
        assert_eq!(heard[1], Heard::ToAddr(1, plain));
    }

    #[tokio::test]
    async fn leads_there_over_a_real_socket() {
        let far = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = FakeProxy::start(Manners {
            leads_to: Some(far.local_addr().unwrap()),
            ..locked()
        })
        .await;
        let dial = tokio::net::TcpStream::connect(proxy.addr).await.unwrap();
        let mut s = connect(dial, LOGIN, TO).await.unwrap();
        let (mut there, _) = far.accept().await.unwrap();
        s.write_all(b"ping").await.unwrap();
        assert_eq!(&hear::<_, 4>(&mut there).await.unwrap(), b"ping");
        there.write_all(b"pong").await.unwrap();
        assert_eq!(&hear::<_, 4>(&mut s).await.unwrap(), b"pong");
        assert_eq!(proxy.heard().len(), 3);
    }

    #[tokio::test(start_paused = true)]
    async fn a_web_server_is_not_socks5() {
        let page = b"HTTP/1.1 400 Bad Request\r\n\r\n".to_vec();
        let m = instead(Manners::default(), At::Greeting, Does::Says(page));
        assert_eq!(fails(m, None).await, SocksErr::NotSocks5);
    }

    /// Each answer that is not as RFC 1928 and 1929 have it, and which error it is.
    #[tokio::test(start_paused = true)]
    async fn a_wrong_answer_is_told_by_its_kind() {
        use SocksErr::*;
        let greeting: &[(&[u8], Option<Login>, SocksErr)] = &[
            (&[4, 0], None, NotSocks5),
            (&[5, 1], None, NotSocks5),
            (&[5, 0xff], None, NeedsLogin),
            (&[5, 2], None, NeedsLogin),
            (&[5, 0], LOGIN, Refused),
            (&[5, 1], LOGIN, NotSocks5),
            (&[5, 0xff], LOGIN, Refused),
            (&[4, 2], LOGIN, NotSocks5),
        ];
        for (says, login, want) in greeting {
            let m = instead(locked(), At::Greeting, Does::Says(says.to_vec()));
            let (r, heard) = ask(m, *login, TO).await;
            assert_eq!(r.err(), Some(*want), "{says:?}");
            assert_eq!(heard.len(), 1, "the login was not sent: {says:?}");
        }
        for (says, want) in [([1, 1], Refused), ([1, 0xff], Refused), ([5, 0], NotSocks5)] {
            let m = instead(locked(), At::Login, Does::Says(says.to_vec()));
            assert_eq!(fails(m, LOGIN).await, want, "{says:?}");
        }
        let request: &[(&[u8], SocksErr)] = &[
            (&[4, 0, 0, 1, 0, 0, 0, 0, 0, 0], NotSocks5),
            (&[5, 0, 1, 1, 0, 0, 0, 0, 0, 0], NotSocks5),
            (&[5, 0, 0, 2, 0, 0, 0, 0, 0, 0], NotSocks5),
            (&[5, 0, 0, 3, 0, 0, 0], NotSocks5),
            (&[5, 1, 0, 1], Reply(1)), // the rest is not waited for
            (&[5, 8, 0, 1, 0, 0, 0, 0, 0, 0], Reply(8)),
            (&[5, 0xee, 0, 9], Reply(0xee)),
        ];
        for (says, want) in request {
            let m = instead(Manners::default(), At::Request, Does::Says(says.to_vec()));
            assert_eq!(fails(m, None).await, *want, "{says:?}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn silence_ends_in_time() {
        async fn ends(m: Manners, limit: Duration) {
            let (ours, its) = duplex(1024);
            tokio::spawn(serve(its, m, Notes::default()));
            let from = Instant::now();
            let r = connect(ours, LOGIN, TO).await;
            assert_eq!(r.err(), Some(SocksErr::Silent));
            let took = from.elapsed();
            // timers go by whole milliseconds
            assert!(
                took >= limit && took <= limit + Duration::from_millis(2),
                "{took:?}"
            );
        }
        let nine = Does::Waits(Duration::from_secs(9));
        // a byte now and then buys no time
        let mut name = vec![5, 0, 0, 3, 200];
        name.resize(400, b'a');
        let drips = Does::Drips(name, Duration::from_secs(1));
        for (at, does, limit) in [
            (At::Greeting, Does::Nothing, GREET_WAIT),
            (At::Login, Does::Nothing, GREET_WAIT),
            (At::Request, Does::Nothing, CONNECT_WAIT),
            (At::Request, drips, CONNECT_WAIT),
        ] {
            ends(instead(locked(), at, does), limit).await;
        }
        // the login has no limit of its own
        let m = Manners {
            instead: vec![(At::Greeting, nine.clone()), (At::Login, nine)],
            ..locked()
        };
        ends(m, GREET_WAIT).await;
    }

    /// A proxy that takes nothing in holds up the writing.
    #[tokio::test(start_paused = true)]
    async fn one_that_does_not_read_ends_in_time_too() {
        let (ours, _its) = duplex(1);
        assert_eq!(connect(ours, None, TO).await.err(), Some(SocksErr::Silent));
    }

    /// The longest address an answer can name is read whole, and not one byte of what follows it.
    #[tokio::test(start_paused = true)]
    async fn a_long_reply_is_cut() {
        for (kind, len) in [(V4, 4), (V6, 16), (NAME, 1), (NAME, 255)] {
            let mut says = vec![5, 0, 0, kind];
            if kind == NAME {
                says.push(len);
            }
            says.resize(says.len() + usize::from(len) + 2, b'a');
            says.extend(b"hello");
            let m = instead(Manners::default(), At::Request, Does::Says(says));
            let mut s = ask(m, None, TO).await.0.unwrap();
            assert_eq!(&hear::<_, 5>(&mut s).await.unwrap(), b"hello");
        }
    }

    /// A proxy that says everything at once and closes, cut at every place.
    #[tokio::test(start_paused = true)]
    async fn cut_anywhere_is_an_error() {
        for login in [None, LOGIN] {
            let mut whole = match login {
                None => vec![5, 0],
                Some(_) => vec![5, 2, 1, 0],
            };
            whole.extend([5, 0, 0, 3, 2, b'a', b'b', 0, 80]);
            for n in 0..=whole.len() {
                let (ours, mut its) = duplex(1024);
                its.write_all(&whole[..n]).await.unwrap();
                its.shutdown().await.unwrap();
                let r = connect(ours, login, TO).await;
                let want = (n < whole.len()).then_some(SocksErr::Cut);
                assert_eq!(r.err(), want, "{n} bytes");
            }
        }
        for at in [At::Greeting, At::Login, At::Request] {
            let m = instead(locked(), at, Does::Closes);
            assert_eq!(fails(m, LOGIN).await, SocksErr::Cut);
        }
    }

    /// A length is one byte: 256 would be sent as 0, and the rest of the name read as something else.
    #[tokio::test(start_paused = true)]
    async fn what_does_not_fit_is_not_sent() {
        let (most, over) = ("a".repeat(255), "a".repeat(256));
        let of = |name, password| Some(Login { name, password });
        for (login, to) in [
            (None, To::Name(&over, 1)),
            (None, To::Name("", 1)),
            (None, To::Name("a.example\0b", 1)),
            (None, To::Name("b\u{fc}cher.example", 1)),
            (None, To::Name("127.0.0.1", 1)),
            (None, To::Name("127.0.0.1.", 1)),
            (None, To::Name("[::1]", 1)),
            (None, To::Name("::1", 1)),
            (None, To::Name("2130706433", 1)),
            (None, To::Name("0x7f.1", 1)),
            (None, To::Name("127.0.0.0X1", 1)),
            (None, To::Name("a/b@c:1", 1)),
            (None, To::Name(".", 1)),
            (of(&over, "a"), TO),
            (of("a", &over), TO),
            (of("", "a"), TO),
            (of("a", ""), TO),
        ] {
            let (ours, mut its) = duplex(1024);
            let r = connect(ours, login, to).await;
            assert_eq!(r.err(), Some(SocksErr::Unsendable));
            assert_eq!(its.read(&mut [0; 8]).await.unwrap(), 0, "no byte was sent");
        }
        for name in [
            &most[..],
            "a_b-1.0x.example.",
            "1.example",
            "xn--bcher-kva.example",
        ] {
            let (_, heard) = ask(Manners::default(), None, To::Name(name, 1)).await;
            assert_eq!(heard[1], Heard::ToName(1, name.into(), 1));
        }
        assert_eq!(
            login_bytes(of(&most, &most)).ok().unwrap().unwrap().len(),
            513
        );
    }

    #[test]
    fn a_login_cannot_be_printed() {
        struct Of<T>(std::marker::PhantomData<T>);
        trait Otherwise {
            const PRINTS: bool = false;
        }
        impl<T> Otherwise for Of<T> {}
        // where `T` has `Debug` this one goes first
        #[allow(dead_code)]
        impl<T: std::fmt::Debug> Of<T> {
            const PRINTS: bool = true;
        }
        const {
            assert!(Of::<SocksErr>::PRINTS);
            assert!(!Of::<Login>::PRINTS);
        }
    }

    /// The one command this client has is CONNECT: no BIND, no UDP ASSOCIATE.
    #[test]
    fn never_bind_never_udp() {
        let code = include_str!("socks.rs");
        let code = code.split("#[cfg(test)]").next().unwrap();
        assert_eq!(code.matches("VERSION, CONNECT, 0").count(), 1);
        // the greeting, the request, and what the answers are held against
        assert_eq!(code.matches("[VERSION,").count(), 2);
        for word in ["Udp", "UDP", "BIND", "ASSOCIATE"] {
            assert!(!code.contains(word), "{word}");
        }
        for to in [TO, To::Addr("192.0.2.7:1".parse().unwrap())] {
            assert_eq!(request(to).ok().unwrap()[..3], [5, 1, 0]);
        }
    }
}
