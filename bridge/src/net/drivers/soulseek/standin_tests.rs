// A server and people to talk to, all of them on 127.0.0.1 and none of them real. What they do is each test's own to say: they only
// read and write whole messages.

use super::wire::{message, short, In, Out};
use super::Soulseek;
use crate::egress::{Dest, Gate};
use crate::net::driver::{BoxFut, Login};
use crate::net::layer::{Net, Places, Slot};
use crate::net::send::Here;
use crate::net::share::{parse_names, From, Holding, Its, List, Own};
use crate::net::tests::{beating, folder, until};
use crate::testnet::flac;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::{Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU8, Ordering::Relaxed};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;

pub const ME: &str = "example-owner";
pub const PASS: &str = "example-word-7f3a";
pub const ITEM: &str = "00112233445566778899aabbccddeeff00112233";
pub const FIRST: &str = "Music\\Example Artist\\Example Album (2001)\\01 First.flac";
pub const SECOND: &str = "Music\\Example Artist\\Example Album (2001)\\02 Second.flac";

type Msg = (u32, Vec<u8>);

/// Longer than anything waits here for something of its own accord, but the 10 s of a line.
const LONG: Duration = Duration::from_secs(25);

pub async fn soon<T>(what: &str, f: impl std::future::Future<Output = T>) -> T {
    let r = tokio::time::timeout(LONG, f).await;
    r.unwrap_or_else(|_| panic!("never: {what}"))
}

/// A frame without its length. `None`: they closed, or cut it.
async fn frame(s: &mut (impl AsyncReadExt + Unpin)) -> Option<Vec<u8>> {
    let n = s.read_u32_le().await.ok()?;
    let mut b = vec![0; n as usize];
    s.read_exact(&mut b).await.ok()?;
    Some(b)
}

/// How the server answers a sign-in.
#[derive(Clone, Copy, PartialEq)]
pub enum Hello {
    Yes,
    No(&'static str),
    Closes,
    Nothing,
}

pub struct Server {
    pub addr: SocketAddr,
    pub hello: Mutex<Hello>,
    pub logins: Mutex<Vec<(String, String)>>,
    /// All it was told after the sign-in.
    pub heard: Mutex<Vec<Msg>>,
    /// Who can be dialled where. Somebody not in here is not there.
    pub at: Mutex<HashMap<String, SocketAddr>>,
    link: Mutex<Option<mpsc::UnboundedSender<Vec<u8>>>>,
    /// Links that are no sign-in: behind a proxy everybody is at one address.
    strays: mpsc::UnboundedSender<Conn>,
}

impl Server {
    async fn start() -> (Arc<Server>, mpsc::UnboundedReceiver<Conn>) {
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (strays, all) = mpsc::unbounded_channel();
        let s = Arc::new(Server {
            addr: l.local_addr().unwrap(),
            hello: Mutex::new(Hello::Yes),
            logins: Mutex::default(),
            heard: Mutex::default(),
            at: Mutex::default(),
            link: Mutex::default(),
            strays,
        });
        let me = Arc::downgrade(&s);
        tokio::spawn(async move {
            while let Ok((link, _)) = l.accept().await {
                let Some(me) = me.upgrade() else { return };
                tokio::spawn(me.serve(link));
            }
        });
        (s, all)
    }

    async fn serve(self: Arc<Self>, mut link: TcpStream) {
        let Some(first) = frame(&mut link).await else {
            return;
        };
        if first.get(..4) != Some(&[1, 0, 0, 0]) {
            let _ = self.strays.send(Conn::of(&first, link));
            return;
        }
        let mut i = In(&first[4..]);
        let who = (i.name().unwrap(), i.name().unwrap());
        self.logins.lock().unwrap().push(who.clone());
        let hello = *self.hello.lock().unwrap();
        let answer = match hello {
            Hello::Yes => message(1, |o| {
                o.flag(true).text("Welcome").num(0x0808_0808);
                o.text(super::md5::hex(who.1.as_bytes())).flag(false);
            }),
            Hello::No(why) => message(1, |o| {
                o.flag(false).text(why);
            }),
            Hello::Closes => return,
            Hello::Nothing => {
                let _ = frame(&mut link).await;
                return;
            }
        };
        let (mut r, mut w) = link.into_split();
        w.write_all(&answer).await.unwrap();
        let (to, mut out) = mpsc::unbounded_channel::<Vec<u8>>();
        *self.link.lock().unwrap() = Some(to);
        let writes = tokio::spawn(async move {
            while let Some(b) = out.recv().await {
                if w.write_all(&b).await.is_err() {
                    return;
                }
            }
        });
        while let Some(b) = frame(&mut r).await {
            let mut i = In(&b);
            let (code, rest) = (i.num().unwrap(), i.0.to_vec());
            if code == 3 {
                let who = In(&rest).name().unwrap();
                let at = self.at.lock().unwrap().get(&who).copied();
                self.send(message(3, |o| {
                    address(o.text(&who), at);
                    o.num(0).byte(0).byte(0);
                }));
            }
            self.heard.lock().unwrap().push((code, rest));
        }
        writes.abort();
    }

    pub fn send(&self, b: Vec<u8>) {
        let link = self.link.lock().unwrap().clone();
        let _ = link.expect("signed in").send(b);
    }

    /// Ends the sign-in from its side.
    pub fn hang_up(&self) {
        self.link.lock().unwrap().take();
    }

    pub fn told(&self, code: u32) -> Vec<Vec<u8>> {
        let all = self.heard.lock().unwrap();
        let of = all.iter().filter(|m| m.0 == code);
        of.map(|m| m.1.clone()).collect()
    }

    /// The `n`th message of this kind, counted from 1.
    pub async fn hears(&self, code: u32, n: usize) -> Vec<u8> {
        until(&format!("{n} of {code}"), || self.told(code).len() >= n).await;
        self.told(code)[n - 1].clone()
    }

    /// Hands on that `who` wants to be called back.
    pub fn call(&self, who: &Person, what: &str, token: u32, first: bool) {
        self.send(message(18, |o| {
            address(o.text(&who.name).text(what), Some(who.at));
            o.num(token).flag(first).num(0).num(0);
        }));
    }
}

/// The first part of the address is the highest byte of its number.
fn address(o: &mut Out, at: Option<SocketAddr>) {
    let none = SocketAddr::from(([0, 0, 0, 0], 0));
    let at = at.unwrap_or(none);
    let std::net::IpAddr::V4(ip) = at.ip() else {
        unreachable!()
    };
    o.num(u32::from(ip)).num(at.port().into());
}

/// A link that Mote opened to somebody.
pub struct Conn {
    /// What it says it is for, or the number of the call it answers.
    pub what: Result<String, u32>,
    pub s: TcpStream,
}

impl Conn {
    fn of(first: &[u8], s: TcpStream) -> Conn {
        let mut i = In(first);
        let what = match i.byte().unwrap() {
            0 => Err(i.num().unwrap()),
            1 => {
                assert_eq!(i.name().unwrap(), ME);
                let what = i.name().unwrap();
                assert_eq!(i.num(), Some(0));
                Ok(what)
            }
            n => panic!("no first message: {n}"),
        };
        Conn { what, s }
    }

    pub async fn write(&mut self, b: &[u8]) {
        self.s.write_all(b).await.unwrap();
    }

    /// Of one that may be closed already.
    pub async fn try_write(&mut self, b: &[u8]) {
        let _ = self.s.write_all(b).await;
    }

    pub async fn hears(&mut self) -> Option<Msg> {
        let b = soon("a message", frame(&mut self.s)).await?;
        let mut i = In(&b);
        Some((i.num().unwrap(), i.0.to_vec()))
    }

    /// The next message, which is this one.
    pub async fn wants(&mut self, code: u32) -> Vec<u8> {
        let (is, b) = self.hears().await.expect("a message");
        assert_eq!(is, code);
        b
    }

    pub async fn is_closed(&mut self) {
        while self.hears().await.is_some() {}
    }
}

/// Somebody on the network, who can be dialled at an address of the internet that leads here.
pub struct Person {
    pub name: String,
    pub at: SocketAddr,
    conns: mpsc::UnboundedReceiver<Conn>,
}

impl Person {
    pub async fn called(&mut self, what: &str) -> Conn {
        let c = soon("a call", self.conns.recv()).await.unwrap();
        assert_eq!(c.what.as_deref(), Ok(what));
        c
    }

    /// Mote calls back because the server said so.
    pub async fn answers(&mut self, token: u32) -> Conn {
        let c = soon("an answer to a call", self.conns.recv())
            .await
            .unwrap();
        assert_eq!(c.what, Err(token));
        c
    }

    pub fn nobody_called(&mut self) -> bool {
        self.conns.try_recv().is_err()
    }
}

pub struct World {
    pub net: Arc<Net>,
    pub driver: Arc<Soulseek>,
    pub server: Arc<Server>,
    pub strays: mpsc::UnboundedReceiver<Conn>,
    pub gate: Gate,
    dir: PathBuf,
    beat: tokio::task::JoinHandle<()>,
    people: AtomicU8,
}

impl Drop for World {
    fn drop(&mut self) {
        self.beat.abort();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl World {
    pub async fn new() -> World {
        let (server, strays) = Server::start().await;
        let at = Dest::Here(server.addr);
        World::by(server, strays, at, crate::testnet::open_gate())
    }

    /// The server is behind a proxy, which leads everybody to it.
    pub async fn behind(p: impl AsyncFnOnce(SocketAddr) -> Gate) -> World {
        let (server, strays) = Server::start().await;
        let gate = p(server.addr).await;
        World::by(server, strays, Dest::Fixed(super::HOST, super::PORT), gate)
    }

    fn by(
        server: Arc<Server>,
        strays: mpsc::UnboundedReceiver<Conn>,
        at: Dest,
        gate: Gate,
    ) -> World {
        let dir = folder();
        let driver = Soulseek::at(at);
        let slot = Slot {
            driver: driver.clone(),
            login: Some(Login::new(ME, PASS)),
        };
        let places = Places {
            cache: dir.join("cache"),
            keep: dir.join("keep"),
            data: Some(dir.join("data")),
        };
        let net = Net::new(vec![slot], gate.clone(), places).searchable();
        let beat = beating(&net, &Arc::default());
        World {
            net,
            driver,
            server,
            strays,
            gate,
            dir,
            beat,
            people: AtomicU8::new(1),
        }
    }

    pub async fn on() -> World {
        let w = World::new().await;
        w.net.turn(0, true);
        w.state("ready").await;
        w
    }

    pub fn now(&self) -> Value {
        self.net.json()["networks"][0].clone()
    }

    pub async fn state(&self, want: &str) {
        until(&format!("state {want}"), || self.now()["state"] == want).await;
    }

    pub fn later(&self, ms: u64) {
        self.net.ahead.fetch_add(ms, Relaxed);
    }

    /// Somebody, whom the server knows to be there.
    pub async fn person(&self, name: &str) -> Person {
        let n = self.people.fetch_add(1, Relaxed);
        let at = SocketAddr::from((Ipv4Addr::new(8, 8, 4, n), 2234));
        let l = TcpListener::bind("127.0.0.1:0").await.unwrap();
        self.driver
            .near
            .lock()
            .unwrap()
            .insert(at, l.local_addr().unwrap());
        self.server.at.lock().unwrap().insert(name.into(), at);
        let (to, conns) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = l.accept().await {
                if let Some(first) = frame(&mut s).await {
                    let _ = to.send(Conn::of(&first, s));
                }
            }
        });
        Person {
            name: name.into(),
            at,
            conns,
        }
    }

    /// Shares an album of songs with these sizes, and waits until the server was told.
    pub async fn shares(&self, sizes: &[usize]) {
        let files = sizes.iter().enumerate().map(|(n, size)| {
            let at = self.dir.join("cache").join(format!("song-{n}"));
            std::fs::write(&at, flac(*size, n as u8)).unwrap();
            Its {
                name: format!("local {n}.flac"),
                called: format!("local {n}.flac"),
                now: None,
                length: *size as u64,
                at: Some(at),
                asked: false,
                untold: false,
            }
        });
        let all = Holding {
            h: ITEM.into(),
            from: From::Torrent,
            private: false,
            tracker: false,
            files: files.collect(),
        };
        let names = json!({ ITEM: { "kind": "music", "artist": "Example Artist", "album": "Example Album", "year": 2001,
            "files": { "0": "01 First", "1": "02 Second", "2": "03 Third" } } });
        let names = parse_names(names.as_object().unwrap()).unwrap();
        let may = |h: &str| (h == ITEM).then(|| (all.clone(), Own::of([])));
        self.net.share.name(names, may, |_| true).unwrap();
        self.net.sends.open(Arc::new(Music {
            net: Arc::downgrade(&self.net),
            all: all.clone(),
        }));
        self.net.set_share(0, true).await.unwrap();
        let want = message(35, |o| {
            o.num(1).num(sizes.len() as u32);
        });
        until("told what is shared", || {
            self.server
                .told(35)
                .last()
                .is_some_and(|b| b[..] == want[8..])
        })
        .await;
    }
}

struct Music {
    net: Weak<Net>,
    all: Holding,
}

impl Here for Music {
    fn holding(&self, h: &str) -> Option<Holding> {
        (h == ITEM).then(|| self.all.clone())
    }
    fn list(&self, old: Duration) -> BoxFut<'_, Arc<List>> {
        Box::pin(async move {
            let net = self.net.upgrade().unwrap();
            let was = net.share.within(old);
            was.unwrap_or_else(|| net.share.list(|| vec![self.all.clone()]))
        })
    }
    fn room(&self, _bytes: usize) -> BoxFut<'_, ()> {
        Box::pin(async {})
    }
}

/// A message of a branch, whose number is one byte.
pub fn branch(code: u8, fill: impl FnOnce(&mut Out)) -> Vec<u8> {
    short(code, fill)
}
