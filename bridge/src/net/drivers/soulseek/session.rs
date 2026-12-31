// One sign-in: the link to the server, what it tells, and all that lives no longer than it.

use super::people::{Ask, Person};
use super::wire::{message, read, read_part, start_of, text, In};
use super::{Soulseek, FACTS};
use crate::egress::Dest;
use crate::net::driver::*;
use crate::net::rules::source_ok;
use crate::net::send::Shelf;
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering::Relaxed};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWriteExt};
use tokio::sync::{mpsc, oneshot, watch, Semaphore};
use tokio::task::JoinSet;
use tokio::time::Instant;

/// The number that the public description sets aside for programs with none of their own, and which of those this is.
const VERSION: u32 = 177;
const MINOR: u32 = 1;
/// Nobody listens here. It is what is said, so that nobody is sent to a port of somebody else.
const NO_PORT: u32 = 0;
/// Without a word for so long a link through a home router may be forgotten there.
const PING: Duration = Duration::from_secs(300);
/// So many sign-ins in a row that end without an answer can be no room. After that the server has something against this program.
const CLOSES: u32 = 3;
/// Of a message somebody wrote, what is kept: more than the layer takes of it.
const LETTER: usize = 16 * 1024;
const ADDRESS: Duration = Duration::from_secs(15);
const ADDRESS_KEPT: Duration = Duration::from_secs(600);
/// Questions for an address at once, addresses that are remembered, and phrases.
const MANY: usize = 1_000;
/// People who go first.
const FIRSTS: usize = 100_000;
/// What runs at once for what others send, and those who wait here for a file.
const QUICK: usize = 256;
const GIVES: usize = 128;
/// The same for what brings the owner's own files, so that no stranger can hold it up.
const OWNS: usize = 32;

/// When the bridge may search by itself: only once the server said how often. It outlives a sign-in: signing in again is no way around it.
#[derive(Default)]
pub struct Looks {
    every: Option<Duration>,
    last: Option<Instant>,
}

impl Looks {
    pub fn free(&self) -> bool {
        let since = |every| self.last.is_none_or(|t| t.elapsed() >= every);
        self.every.is_some_and(since)
    }
    pub fn take(&mut self) -> bool {
        let free = self.free();
        if free {
            self.last = Some(Instant::now());
        }
        free
    }
    pub fn say(&mut self, seconds: u32) {
        self.every = Some(Duration::from_secs(seconds.max(60).into()));
    }
}

#[cfg(test)]
pub type Near = Arc<Mutex<HashMap<SocketAddr, SocketAddr>>>;

/// A search that is open: where its rows go, and that it wants no more.
pub struct Open {
    pub rows: Rows<Found>,
    pub full: watch::Sender<bool>,
}

/// What a file that is waited for hears.
pub enum Word {
    Place(u32),
    No(NetErr),
    /// It is our turn: the number of the transfer, the size, and who to answer.
    Turn(u32, u64, Arc<Person>),
    Link(Link),
}

/// By a person and the bytes of a path there.
pub type Key = (String, Vec<u8>);

#[derive(Default)]
pub struct State {
    pub over: bool,
    pub searches: HashMap<u32, Arc<Open>>,
    asked: HashMap<String, Vec<oneshot::Sender<SocketAddr>>>,
    known: HashMap<String, (SocketAddr, Instant)>,
    pub people: HashMap<String, Arc<Person>>,
    pub lists: HashMap<String, Ask>,
    /// Whose words about himself are waited for.
    pub abouts: HashMap<String, oneshot::Sender<Vec<u8>>>,
    pub wants: HashMap<Key, (u32, mpsc::Sender<Word>)>,
    /// Transfers we said yes to, by who sends and their number.
    pub comes: HashMap<(String, u32), Vec<u8>>,
    /// Transfers of ours that wait for a yes.
    pub offers: HashMap<(String, u32), oneshot::Sender<bool>>,
    /// Who waits here for what; a message asks for the place.
    pub line: HashMap<Key, (u32, mpsc::Sender<()>)>,
    pub first: HashSet<String>,
    /// How many calls of each are being answered.
    pub calls: HashMap<String, usize>,
    /// Words that no answer may have in it.
    pub never: Vec<String>,
    /// The bytes of folders whose name was no UTF-8.
    pub old: HashMap<(String, String), Vec<u8>>,
}

type Job = BoxFut<'static, ()>;

pub struct Session {
    pub gate: NetGate,
    pub me: String,
    pub shelf: Option<Shelf>,
    out: mpsc::Sender<Vec<u8>>,
    /// To the layer: what somebody wrote.
    up: Up,
    run: mpsc::UnboundedSender<Job>,
    quick: Arc<Semaphore>,
    gives: Arc<Semaphore>,
    owns: Arc<Semaphore>,
    st: Mutex<State>,
    looks: Arc<Mutex<Looks>>,
    tokens: AtomicU32,
    pub parents: watch::Sender<Vec<(String, SocketAddr)>>,
    pub sharing: watch::Sender<bool>,
    /// Files on their way out, and the last one's bytes a second.
    pub going: AtomicUsize,
    pub speed: AtomicU32,
    #[cfg(test)]
    near: Near,
}

/// Could somebody there have this name?
pub fn is_name(who: &str) -> bool {
    source_ok(who, FACTS.name_form.as_ref())
}

fn login(user: &str, pass: &str) -> Vec<u8> {
    let sum = super::md5::hex(format!("{user}{pass}").as_bytes());
    message(1, |o| {
        o.text(user).text(pass).num(VERSION).text(sum).num(MINOR);
    })
}

/// Why they did not let us in.
pub fn refused(why: &[u8]) -> NetErr {
    match why {
        b"INVALIDPASS" => NetErr::Taken,
        b"INVALIDUSERNAME" => NetErr::BadName,
        // no room, or none for new names: neither says anything against us
        b"SVRFULL" | b"SVRPRIVATE" => NetErr::Full,
        // against this program and not the login, which has to be there for the next one
        b"INVALIDVERSION" => NetErr::Silent,
        _ => NetErr::Refused,
    }
}

/// How long a message of the server may be. 0: it is not for us.
fn most(code: u32) -> usize {
    match code {
        1 | 160 => 64 * 1024,
        3 | 18 | 26 | 93 | 102 => 4 * 1024,
        41 | 104 | 130 => 64,
        69 => 4 << 20,
        _ => 0,
    }
}

/// Ends what is left of a sign-in, however it ended.
struct End(Arc<Session>);

impl Drop for End {
    fn drop(&mut self) {
        self.0.end();
    }
}

impl Soulseek {
    pub(super) async fn sign_in(
        &self,
        account: Option<Login>,
        gate: NetGate,
        up: Up,
    ) -> Result<(), NetErr> {
        let a = account.ok_or(NetErr::Refused)?;
        let mut link = gate.server(&self.server).await?;
        let said = async {
            link.write_all(&login(a.user(), a.pass())).await?;
            link.flush().await?;
            loop {
                match read(&mut link, true, |c| if c == 1 { most(c) } else { 0 }, || {}).await? {
                    Some((1, Some(b))) => return Ok(b),
                    Some(_) => {}
                    None => return Err(NetErr::Protocol),
                }
            }
        };
        let said = match said.await {
            // it says nothing when it wants nothing of us, and nobody knows what it does with one too many of an address
            Err(NetErr::Protocol) => {
                let n = self.closes.fetch_add(1, Relaxed) + 1;
                return Err(if n > CLOSES {
                    NetErr::Silent
                } else {
                    NetErr::Full
                });
            }
            r => r?,
        };
        self.closes.store(0, Relaxed);
        let mut i = In(&said);
        if !i.flag().ok_or(NetErr::Protocol)? {
            return Err(refused(i.text().ok_or(NetErr::Protocol)?));
        }
        i.text().ok_or(NetErr::Protocol)?;
        let ours = i.num().ok_or(NetErr::Protocol)?;
        up.say(Said::SeenAt(std::net::Ipv4Addr::from(ours).into()));

        let ((out, sends), (run, jobs)) = (mpsc::channel(QUICK), mpsc::unbounded_channel());
        let s = Arc::new(Session {
            gate,
            me: a.user().into(),
            shelf: self.shelf.lock().unwrap().clone(),
            out,
            up,
            run,
            quick: Arc::new(Semaphore::new(QUICK)),
            gives: Arc::new(Semaphore::new(GIVES)),
            owns: Arc::new(Semaphore::new(OWNS)),
            st: Mutex::default(),
            looks: self.looks.clone(),
            tokens: AtomicU32::new(rand::random()),
            parents: Default::default(),
            sharing: Default::default(),
            going: AtomicUsize::new(0),
            speed: AtomicU32::new(0),
            #[cfg(test)]
            near: self.near.clone(),
        });
        let _end = End(s.clone());
        *self.now.lock().unwrap() = Some(s.clone());
        s.send(message(2, |o| {
            o.num(NO_PORT);
        }));
        // here, and not away
        s.send(message(28, |o| {
            o.num(2);
        }));
        s.up.say(Said::Me(s.me.clone()));
        s.up.say(Said::Ready);
        let (hears, writes) = tokio::io::split(link);
        tokio::select! {
            r = s.hear(hears) => r,
            r = s.write(writes, sends) => r,
            _ = work(jobs) => Ok(()),
            _ = s.tell_shares() => Ok(()),
            _ = s.tree() => Ok(()),
            _ = s.ping() => Ok(()),
        }
    }
}

/// Runs what comes, and ends all of it with the sign-in.
async fn work(mut jobs: mpsc::UnboundedReceiver<Job>) {
    let mut all = JoinSet::new();
    loop {
        tokio::select! {
            j = jobs.recv() => match j {
                Some(j) => drop(all.spawn(j)),
                None => return,
            },
            _ = all.join_next(), if !all.is_empty() => {}
        }
    }
}

impl Session {
    pub fn st(&self) -> MutexGuard<'_, State> {
        self.st.lock().unwrap()
    }

    /// Whoever still waits for something of it hears that nothing comes.
    pub fn end(&self) {
        let was = std::mem::replace(
            &mut *self.st(),
            State {
                over: true,
                ..State::default()
            },
        );
        for o in was.searches.values() {
            o.full.send_replace(true);
        }
        for p in was.people.values() {
            p.close();
        }
    }

    /// A number that nothing else has now.
    pub fn token(&self) -> u32 {
        self.tokens.fetch_add(1, Relaxed)
    }

    /// To the server. It is dropped when the server takes nothing any more, which ends the sign-in anyway.
    pub fn send(&self, b: Vec<u8>) {
        let _ = self.out.try_send(b);
    }

    pub fn spawn(&self, f: impl Future<Output = ()> + Send + 'static) {
        let _ = self.run.send(Box::pin(f));
    }

    /// The same for what somebody else made us do: only so many at once. `false`: that is not done.
    pub fn quick(&self, f: impl Future<Output = ()> + Send + 'static) -> bool {
        self.within(&self.quick, f)
    }
    pub fn long(&self, f: impl Future<Output = ()> + Send + 'static) -> bool {
        self.within(&self.gives, f)
    }
    pub fn owns(&self, f: impl Future<Output = ()> + Send + 'static) -> bool {
        self.within(&self.owns, f)
    }
    fn within(&self, of: &Arc<Semaphore>, f: impl Future<Output = ()> + Send + 'static) -> bool {
        let Ok(place) = of.clone().try_acquire_owned() else {
            return false;
        };
        self.spawn(async move {
            f.await;
            drop(place);
        });
        true
    }

    /// Where somebody is. The gate refuses what no stranger may send us to.
    pub fn place(&self, at: SocketAddr) -> Dest {
        #[cfg(test)]
        {
            let near = self.near.lock().unwrap().get(&at).copied();
            // no test ever leaves this computer
            let out = crate::netguard::ip_public(at.ip()) && at.port() >= 1024;
            let nobody = out.then(|| ([127, 0, 0, 1], 9).into());
            if let Some(a) = near.or(nobody) {
                return Dest::Here(a);
            }
        }
        Dest::Heard(at)
    }

    async fn write(
        &self,
        mut w: tokio::io::WriteHalf<Link>,
        mut sends: mpsc::Receiver<Vec<u8>>,
    ) -> Result<(), NetErr> {
        while let Some(b) = sends.recv().await {
            let one = async {
                w.write_all(&b).await?;
                w.flush().await
            };
            let r = tokio::time::timeout(Duration::from_secs(60), one).await;
            r.map_err(|_| NetErr::Timeout)??;
        }
        Ok(())
    }

    async fn ping(&self) {
        loop {
            tokio::time::sleep(PING).await;
            self.send(message(32, |_| {}));
        }
    }

    async fn hear(self: &Arc<Self>, mut r: impl AsyncRead + Unpin) -> Result<(), NetErr> {
        // a message for the owner, however long: one that was not taken would come again each time
        let keep = |code| (code == 22).then_some(LETTER);
        while let Some((code, b)) = read_part(&mut r, true, most, keep, || {}).await? {
            if let Some(b) = b {
                match code {
                    22 => self.written(&b).await.ok_or(NetErr::Protocol)?,
                    _ => self.told(code, &b).ok_or(NetErr::Protocol)??,
                }
            }
        }
        Err(NetErr::Protocol)
    }

    /// `None`: it makes no sense. What only a stranger can have written wrong is passed over instead.
    fn told(self: &Arc<Self>, code: u32, b: &[u8]) -> Option<Result<(), NetErr>> {
        let mut i = In(b);
        match code {
            3 => {
                let (who, at) = (i.name()?, i.at()?);
                let waits = self.st().asked.remove(&who);
                for w in waits.into_iter().flatten() {
                    let _ = w.send(at);
                }
            }
            18 => {
                let (who, what, at, token) = (i.name()?, i.name()?, i.at()?, i.num()?);
                let first = i.flag()?;
                if is_name(&who) {
                    self.goes_first(&who, first);
                    self.called(who, &what, at, token);
                }
            }
            26 => self.searched(&mut i)?,
            41 => return Some(Err(NetErr::Elsewhere)),
            69 => {
                let mut all = HashSet::new();
                for _ in 0..i.count(4)?.min(FIRSTS) {
                    let who = i.name()?;
                    if is_name(&who) {
                        all.insert(who);
                    }
                }
                self.st().first = all;
            }
            // what the tree passes down, from the server itself while we have no place in it
            93 => {
                if i.byte()? == 3 {
                    let _ = self.passed_down(&mut i);
                }
            }
            102 => {
                let mut all = Vec::new();
                for _ in 0..i.count(12)?.min(10) {
                    let (who, at) = (i.name()?, i.at()?);
                    if is_name(&who) {
                        all.push((who, at));
                    }
                }
                self.parents.send_replace(all);
            }
            104 => self.looks.lock().unwrap().say(i.num()?),
            // the tree is built anew
            130 => drop(self.parents.send_replace(Vec::new())),
            160 => {
                let mut all = Vec::new();
                for _ in 0..i.count(4)?.min(MANY) {
                    let t = super::wire::text(i.text()?).0.trim().to_lowercase();
                    if !t.is_empty() {
                        all.push(t);
                    }
                }
                self.st().never = all;
            }
            _ => {}
        }
        Some(Ok(()))
    }

    /// Somebody wrote to the owner: the word that it came goes first, whatever the rest is worth. It waits for its turn on the
    /// way out, so that none of many is lost.
    async fn written(&self, b: &[u8]) -> Option<()> {
        let mut i = In(b);
        let id = i.num()?;
        let got = message(23, |o| {
            o.num(id);
        });
        let _ = self.out.send(got).await;
        let letter = || {
            let (at, who) = (i.num()?, i.name()?);
            Some((at, who, start_of(&mut i)?))
        };
        if let Some((at, who, words)) = { letter }().filter(|l| is_name(&l.1)) {
            self.up.say(Said::Wrote {
                source: who,
                text: text(&words).0,
                at: Some(at.into()),
            });
        }
        Some(())
    }

    fn goes_first(&self, who: &str, yes: bool) {
        let first = &mut self.st().first;
        if !yes {
            first.remove(who);
        } else if first.len() < FIRSTS {
            first.insert(who.into());
        }
    }

    /// Where somebody can be dialled, asked of the server once for all who want to know.
    pub async fn address(&self, who: &str) -> Result<SocketAddr, NetErr> {
        let wait = {
            let mut st = self.st();
            st.known.retain(|_, k| k.1.elapsed() < ADDRESS_KEPT);
            if let Some(k) = st.known.get(who) {
                return Ok(k.0);
            }
            if st.over || st.asked.len() >= MANY {
                return Err(NetErr::Limit);
            }
            let (says, wait) = oneshot::channel();
            let all = st.asked.entry(who.into()).or_default();
            all.retain(|w| !w.is_closed());
            all.push(says);
            if all.len() == 1 {
                self.send(message(3, |o| {
                    o.text(who);
                }));
            }
            wait
        };
        let at = tokio::time::timeout(ADDRESS, wait).await;
        if at.is_err() {
            // the next one asks anew
            let mut st = self.st();
            st.asked.retain(|_, all| {
                all.retain(|w| !w.is_closed());
                !all.is_empty()
            });
        }
        let at = at
            .map_err(|_| NetErr::Timeout)?
            .map_err(|_| NetErr::Offline)?;
        match (at.ip().is_unspecified(), at.port()) {
            (true, _) => Err(NetErr::Offline),
            // nobody can call them, and Mote cannot be called
            (_, 0) => Err(NetErr::Unreachable),
            _ => {
                self.knows(who, at);
                Ok(at)
            }
        }
    }

    pub fn knows(&self, who: &str, at: SocketAddr) {
        let known = &mut self.st().known;
        if known.len() < MANY {
            known.insert(who.into(), (at, Instant::now()));
        }
    }

    pub fn moved(&self, who: &str) {
        self.st().known.remove(who);
    }

    /// A search of the owner's, or of the bridge's own within what the server allows.
    pub async fn search(&self, text: &str, itself: bool, rows: Rows<Found>) -> Result<(), NetErr> {
        if itself && !self.looks.lock().unwrap().take() {
            return Err(NetErr::Limit);
        }
        let token = self.token();
        let full = watch::Sender::new(false);
        let mut ends = full.subscribe();
        self.st()
            .searches
            .insert(token, Arc::new(Open { rows, full }));
        let _gone = Gone(self, token);
        self.send(message(if itself { 103 } else { 26 }, |o| {
            o.num(token).text(text);
        }));
        let _ = ends.wait_for(|e| *e).await;
        Ok(())
    }
}

/// The layer ends a search by dropping it: from then on no answer to it is read.
struct Gone<'a>(&'a Session, u32);

impl Drop for Gone<'_> {
    fn drop(&mut self) {
        self.0.st().searches.remove(&self.1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn the_bridge_searches_by_itself_only_as_often_as_the_server_says() {
        let mut l = Looks::default();
        let go = |s| tokio::time::advance(Duration::from_secs(s));
        assert!(!l.free() && !l.take(), "it said nothing yet");
        l.say(720);
        assert!(l.free() && l.take() && !l.free() && !l.take());
        go(719).await;
        assert!(!l.free());
        go(1).await;
        assert!(l.take());
        l.say(1200);
        go(1199).await;
        assert!(!l.free());
        go(1).await;
        assert!(l.take());
        // never without a pause, whatever it says
        l.say(0);
        go(59).await;
        assert!(!l.free());
        go(1).await;
        assert!(l.free());
    }

    #[test]
    fn why_a_sign_in_was_refused() {
        for (why, is) in [
            ("INVALIDPASS", NetErr::Taken),
            ("INVALIDUSERNAME", NetErr::BadName),
            ("SVRFULL", NetErr::Full),
            ("SVRPRIVATE", NetErr::Full),
            ("INVALIDVERSION", NetErr::Silent),
            ("EMPTYPASSWORD", NetErr::Refused),
            ("BANNED", NetErr::Refused),
            ("invalidpass", NetErr::Refused),
            ("", NetErr::Refused),
        ] {
            assert_eq!(refused(why.as_bytes()), is, "{why}");
        }
    }

    #[test]
    fn the_sign_in_as_it_is_written() {
        let b = login("ab", "cd");
        let mut i = In(&b);
        assert_eq!(i.num(), Some(b.len() as u32 - 4));
        assert_eq!((i.num(), i.name()), (Some(1), Some("ab".into())));
        assert_eq!((i.name(), i.num()), (Some("cd".into()), Some(177)));
        let sum = super::super::md5::hex(b"abcd");
        assert_eq!((i.name(), i.num()), (Some(sum), Some(1)));
        assert!(i.0.is_empty());
    }
}
