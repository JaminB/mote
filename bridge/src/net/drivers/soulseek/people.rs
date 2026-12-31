// Links to people: one for questions and answers, kept only while something happens on it, and one for each file.

use super::fetch::reason;
use super::session::{Session, Word};
use super::wire::{answer, message, read_part, short, unpack, In};
use crate::net::driver::*;
use std::future::Future;
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering::Relaxed};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt, ReadHalf, WriteHalf};
use tokio::sync::{oneshot, watch, Mutex, OwnedSemaphorePermit, Semaphore};
use tokio::time::{timeout, Instant};

/// A link on which nothing happens is given back, sooner when it was only for an answer to a search: there are few places.
const IDLE: u64 = 10_000;
const IDLE_FOUND: u64 = 1_000;
/// While an answer is waited for on it.
const IDLE_BUSY: u64 = 120_000;
/// A link on which nobody waits for anything ends after this, whatever comes on it: whoever still wants something calls again.
const OLDEST: Duration = Duration::from_secs(180);
/// Answers to somebody that wait to go out, his calls that are being answered, and his answers to searches on one link.
const UNSENT: usize = 8;
const CALLS: usize = 2;
const ANSWERS: usize = 16;
/// The first words on a link.
pub const SOON: Duration = Duration::from_secs(30);
const WRITE: Duration = Duration::from_secs(120);
/// Rows of one person that are read: the layer takes no more.
const KEEP: usize = 1_000;
const FOUND_PACKED: usize = 1 << 20;
const FOUND: usize = 4 << 20;
const FOLDER_PACKED: usize = 2 << 20;
/// Somebody's whole list. On a phone there is less room.
const LIST_PACKED: usize = if cfg!(target_os = "android") { 8 } else { 16 } << 20;

/// What somebody says about himself: the whole answer, which may bring a picture, and how much of its beginning is kept. The
/// picture is passed over unread.
const ABOUT: usize = 8 << 20;
const ABOUT_KEPT: usize = 4 + 64 * 1024;

/// A list that somebody was asked for: all of it, or the folder asked for under a number.
pub struct Ask {
    pub folder: bool,
    pub says: oneshot::Sender<Vec<u8>>,
}

pub struct Person {
    pub name: String,
    pub ip: IpAddr,
    out: Mutex<Option<WriteHalf<Link>>>,
    over: watch::Sender<bool>,
    since: Instant,
    /// When something came or went last, and how long nothing may.
    last: AtomicU64,
    idle: AtomicU64,
    busy: AtomicUsize,
    unsent: Arc<Semaphore>,
    /// The searches he answered on this link, by the number he said.
    answered: std::sync::Mutex<Vec<u32>>,
}

/// Something is waited for on this link.
pub struct Busy<'a>(&'a Person);

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.busy.fetch_sub(1, Relaxed);
        self.0.beat();
    }
}

/// A call that is being answered.
struct Call(Arc<Session>, String);

impl Call {
    /// `None`: there are enough of his.
    fn new(s: &Arc<Session>, who: &str) -> Option<Call> {
        let mut st = s.st();
        let n = st.calls.get(who).copied().unwrap_or(0);
        (n < CALLS).then(|| {
            st.calls.insert(who.into(), n + 1);
            Call(s.clone(), who.into())
        })
    }
}

impl Drop for Call {
    fn drop(&mut self) {
        let calls = &mut self.0.st().calls;
        match calls.get_mut(&self.1) {
            Some(n) if *n > 1 => *n -= 1,
            _ => drop(calls.remove(&self.1)),
        }
    }
}

/// A message that was cut in the middle leaves a link on which nothing makes sense any more.
struct Torn<'a>(&'a Person, bool);

impl Drop for Torn<'_> {
    fn drop(&mut self) {
        if self.1 {
            self.0.close();
        }
    }
}

impl Person {
    fn new(who: &str, ip: IpAddr, out: Option<WriteHalf<Link>>) -> Person {
        Person {
            name: who.into(),
            ip,
            out: Mutex::new(out),
            over: watch::Sender::new(false),
            since: Instant::now(),
            last: AtomicU64::new(0),
            idle: AtomicU64::new(IDLE),
            busy: AtomicUsize::new(0),
            unsent: Arc::new(Semaphore::new(UNSENT)),
            answered: Default::default(),
        }
    }

    fn beat(&self) {
        let now = self.since.elapsed().as_millis() as u64;
        self.last.store(now, Relaxed);
    }

    pub fn is_over(&self) -> bool {
        *self.over.borrow()
    }

    pub fn close(&self) {
        self.over.send_replace(true);
    }

    async fn is_closed(&self) {
        let mut over = self.over.subscribe();
        let _ = over.wait_for(|o| *o).await;
    }

    pub fn busy(&self) -> Busy<'_> {
        self.busy.fetch_add(1, Relaxed);
        self.idle.store(IDLE, Relaxed);
        self.beat();
        Busy(self)
    }

    /// For one more answer to him, until it went out. `None`: he does not read the ones before, and the link ends.
    pub fn room(&self) -> Option<OwnedSemaphorePermit> {
        let room = self.unsent.clone().try_acquire_owned().ok();
        if room.is_none() {
            self.close();
        }
        room
    }

    async fn nothing_happens(&self) {
        loop {
            tokio::time::sleep(Duration::from_millis(250)).await;
            let quiet =
                (self.since.elapsed().as_millis() as u64).saturating_sub(self.last.load(Relaxed));
            let most = match self.busy.load(Relaxed) {
                0 if self.since.elapsed() >= OLDEST => return,
                0 => self.idle.load(Relaxed),
                _ => IDLE_BUSY,
            };
            if quiet >= most {
                return;
            }
        }
    }

    /// What `make` gives, made only once it is this message's turn: names go out as they are at that moment. `None`: nothing goes.
    pub async fn send_by(&self, make: impl Future<Output = Option<Vec<u8>>>) -> Result<(), NetErr> {
        let write = async {
            let mut out = self.out.lock().await;
            let out = out.as_mut().ok_or(NetErr::Protocol)?;
            let Some(b) = make.await else { return Ok(()) };
            let mut torn = Torn(self, true);
            let one = async {
                // a list on a slow line is no silence
                for piece in b.chunks(64 * 1024) {
                    out.write_all(piece).await?;
                    self.beat();
                }
                out.flush().await
            };
            timeout(WRITE, one).await.map_err(|_| NetErr::Timeout)??;
            torn.1 = false;
            Ok(())
        };
        tokio::select! {
            _ = self.is_closed() => Err(NetErr::Protocol),
            r = write => r,
        }
    }

    pub async fn send(&self, b: Vec<u8>) -> Result<(), NetErr> {
        self.send_by(async { Some(b) }).await
    }
}

/// The first words on a link of ours.
pub async fn put(link: &mut Link, b: &[u8]) -> Result<(), NetErr> {
    let all = async {
        link.write_all(b).await?;
        link.flush().await
    };
    Ok(timeout(SOON, all).await.map_err(|_| NetErr::Timeout)??)
}

impl Session {
    /// `ours`: for something the owner wants, and not for what they want of us.
    pub async fn dial(&self, who: &str, at: SocketAddr, ours: bool) -> Result<Link, NetErr> {
        let to = self.place(at);
        match ours {
            true => self.gate.source(who, &to).await,
            false => self.gate.asker(who, &to).await,
        }
    }

    /// A link to somebody who did not ask for one, with the word what it is for: `P` for questions, `F` for a file, `D` for the tree.
    pub async fn reach(
        &self,
        who: &str,
        at: SocketAddr,
        what: &str,
        ours: bool,
    ) -> Result<Link, NetErr> {
        let link = self.dial(who, at, ours).await;
        if link.is_err() {
            self.moved(who);
        }
        let mut link = link?;
        let hello = short(1, |o| {
            o.text(&self.me).text(what).num(0);
        });
        put(&mut link, &hello).await?;
        Ok(link)
    }

    fn there(&self, who: &str) -> Option<Arc<Person>> {
        let p = self.st().people.get(who).cloned();
        p.filter(|p| !p.is_over())
    }

    /// The link for questions to somebody: the one that is there, or a new one.
    pub async fn person(self: &Arc<Self>, who: &str, ours: bool) -> Result<Arc<Person>, NetErr> {
        if let Some(p) = self.there(who) {
            p.beat();
            return Ok(p);
        }
        let at = self.address(who).await?;
        let link = self.reach(who, at, "P", ours).await?;
        self.meet(who, at.ip(), link)
    }

    fn meet(self: &Arc<Self>, who: &str, ip: IpAddr, link: Link) -> Result<Arc<Person>, NetErr> {
        let (hears, out) = tokio::io::split(link);
        let p = Arc::new(Person::new(who, ip, Some(out)));
        {
            let mut st = self.st();
            if st.over {
                return Err(NetErr::Closed);
            }
            st.people.insert(who.into(), p.clone());
        }
        self.spawn(self.clone().talk(p.clone(), hears));
        Ok(p)
    }

    /// The server says that somebody could not reach us and wants to be called.
    pub(super) fn called(self: &Arc<Self>, who: String, what: &str, at: SocketAddr, token: u32) {
        let me = self.clone();
        let cannot = |who: &str| {
            message(1001, |o| {
                o.num(token).text(who);
            })
        };
        let (file, ours, waits) = {
            let st = self.st();
            let of = |k: &String| *k == who;
            let comes = st.comes.keys().any(|k| of(&k.0));
            let asked = st.lists.contains_key(&who) || st.abouts.contains_key(&who);
            // whom the owner wants something of, and not only somebody who may have found something
            let waits = st.wants.keys().any(|k| of(&k.0)) || asked;
            let ours = waits || !st.searches.is_empty();
            match what {
                "F" if comes => (true, true, true),
                "P" if ours => (false, true, waits),
                "P" if *self.sharing.borrow() => (false, false, false),
                // a file nobody waits for, a child in the tree, or nothing we know
                _ => return self.send(cannot(&who)),
            }
        };
        let no = cannot(&who);
        let Some(call) = Call::new(self, &who) else {
            return self.send(no);
        };
        let (no, busy) = (no.clone(), no);
        let go = async move {
            let _call = call;
            let go = async {
                let mut link = me.dial(&who, at, ours).await?;
                let hello = short(0, |o| {
                    o.num(token);
                });
                put(&mut link, &hello).await?;
                Ok::<_, NetErr>(link)
            };
            match go.await {
                Err(_) => me.send(no),
                Ok(link) if file => me.file_comes(&who, link).await,
                Ok(link) => {
                    if at.port() != 0 {
                        me.knows(&who, at);
                    }
                    let _ = me.meet(&who, at.ip(), link);
                }
            }
        };
        let went = match waits {
            true => self.owns(go),
            false => self.quick(go),
        };
        if !went {
            self.send(busy);
        }
    }

    /// The other side of a file says which one it is.
    async fn file_comes(&self, who: &str, mut link: Link) {
        let Ok(Ok(n)) = timeout(SOON, link.read_u32_le()).await else {
            return;
        };
        let to = {
            let mut st = self.st();
            let path = st.comes.remove(&(who.to_string(), n));
            path.and_then(|path| st.wants.get(&(who.to_string(), path)).map(|w| w.1.clone()))
        };
        if let Some(to) = to {
            let _ = to.try_send(Word::Link(link));
        }
    }

    async fn talk(self: Arc<Self>, p: Arc<Person>, mut r: ReadHalf<Link>) {
        let hear = async {
            let most = |code| self.most(&p, code);
            let keep = |code| (code == 16 && most(code) > 0).then_some(ABOUT_KEPT);
            while let Some((code, b)) = read_part(&mut r, true, most, keep, || p.beat()).await? {
                if let Some(b) = b {
                    p.beat();
                    // many wishes at once are no fault: the next is read when an answer before it is out
                    let _ = p.unsent.acquire().await;
                    self.heard(&p, code, b).ok_or(NetErr::Protocol)?;
                }
            }
            Ok::<(), NetErr>(())
        };
        tokio::select! {
            _ = hear => {}
            _ = p.nothing_happens() => {}
            _ = p.is_closed() => {}
        }
        p.close();
        // whoever writes hears of it and lets go
        p.out.lock().await.take();
        let mut st = self.st();
        if st.people.get(&p.name).is_some_and(|x| Arc::ptr_eq(x, &p)) {
            st.people.remove(&p.name);
            st.lists.remove(&p.name);
            st.abouts.remove(&p.name);
        }
    }

    /// How long a message of somebody may be. 0: nobody asked for it, or it is not known here.
    fn most(&self, p: &Person, code: u32) -> usize {
        let asked = |folder| {
            self.st()
                .lists
                .get(&p.name)
                .is_some_and(|a| a.folder == folder)
        };
        match code {
            4 => 64,
            5 if asked(false) => LIST_PACKED,
            16 if self.st().abouts.contains_key(&p.name) => ABOUT,
            37 if asked(true) => FOLDER_PACKED,
            9 if !self.st().searches.is_empty() => FOUND_PACKED,
            36 | 40 | 41 | 43 | 44 | 46 | 50 | 51 => 8 * 1024,
            _ => 0,
        }
    }

    /// `None`: it makes no sense, and the link ends.
    fn heard(self: &Arc<Self>, p: &Arc<Person>, code: u32, b: Vec<u8>) -> Option<()> {
        let mut i = In(&b);
        match code {
            4 => self.lists(p, None),
            36 => {
                let (token, folder) = (i.num()?, i.text()?.to_vec());
                self.lists(p, Some((token, folder)));
            }
            5 | 37 => {
                let ask = self.st().lists.remove(&p.name);
                if let Some(a) = ask {
                    let _ = a.says.send(b);
                }
            }
            16 => {
                let ask = self.st().abouts.remove(&p.name);
                if let Some(a) = ask {
                    let _ = a.send(b);
                }
            }
            9 => {
                // the number stands inside, so whatever it is it costs the unpacking
                if p.answered.lock().unwrap().len() >= ANSWERS {
                    return None;
                }
                let b = unpack(&b, FOUND)?;
                let (says, token, rows) = answer(&b, &p.name, KEEP)?;
                // whoever answers in another's name is nobody
                if says != p.name {
                    return None;
                }
                {
                    let mut all = p.answered.lock().unwrap();
                    if all.contains(&token) {
                        return None;
                    }
                    all.push(token);
                }
                p.idle.store(IDLE_FOUND, Relaxed);
                let open = self.st().searches.get(&token).cloned();
                let Some(open) = open else {
                    // too late for one that ended is no reason to cut what the owner waits for on this link
                    return (p.busy.load(Relaxed) > 0).then_some(());
                };
                for r in rows {
                    self.note_old(&r.file);
                    if matches!(open.rows.push(r), Push::Full | Push::Closed) {
                        open.full.send_replace(true);
                        break;
                    }
                }
            }
            40 => {
                let (way, token, path) = (i.num()?, i.num()?, i.text()?.to_vec());
                match way {
                    // the old way to ask for a file: its place is in the line like any other's
                    0 => self.wants_file(p, path, Some(token)),
                    1 => {
                        let size = i.long()?;
                        let turn = Word::Turn(token, size, p.clone());
                        if !self.say(p, path, turn) {
                            self.answer_turn(p, token, false);
                        }
                    }
                    _ => return None,
                }
            }
            41 => {
                let (token, yes) = (i.num()?, i.flag()?);
                let waits = self.st().offers.remove(&(p.name.clone(), token));
                if let Some(w) = waits {
                    let _ = w.send(yes);
                }
            }
            43 => self.wants_file(p, i.text()?.to_vec(), None),
            51 => {
                let key = (p.name.clone(), i.text()?.to_vec());
                if let Some(w) = self.st().line.get(&key) {
                    let _ = w.1.try_send(());
                }
            }
            44 => {
                let (path, n) = (i.text()?.to_vec(), i.num()?);
                self.say(p, path, Word::Place(n));
            }
            46 => {
                let path = i.text()?.to_vec();
                self.say(p, path, Word::No(NetErr::Protocol));
            }
            50 => {
                let (path, why) = (i.text()?.to_vec(), i.text()?);
                self.say(p, path, Word::No(reason(why)));
            }
            _ => {}
        }
        Some(())
    }

    /// Tells the fetch of a file. `false`: nobody waits for it.
    fn say(&self, p: &Person, path: Vec<u8>, w: Word) -> bool {
        let st = self.st();
        let to = st.wants.get(&(p.name.clone(), path));
        to.is_some_and(|to| to.1.try_send(w).is_ok())
    }

    /// Yes or no to a transfer that they offer.
    pub fn answer_turn(&self, p: &Arc<Person>, token: u32, yes: bool) {
        let Some(room) = p.room() else { return };
        let p = p.clone();
        let says = async move {
            let _room = room;
            let b = message(41, |o| {
                o.num(token).flag(yes);
                if !yes {
                    o.text("Cancelled");
                }
            });
            let _ = p.send(b).await;
        };
        match yes {
            true => self.owns(says),
            false => self.quick(says),
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Whether the link ends within `most`, while a small word comes on it each second.
    async fn ends(p: &Person, most: Duration) -> bool {
        let chats = async {
            loop {
                p.beat();
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        };
        tokio::select! {
            _ = p.nothing_happens() => true,
            _ = chats => unreachable!(),
            _ = tokio::time::sleep(most) => false,
        }
    }

    #[tokio::test(start_paused = true)]
    async fn small_talk_keeps_no_link() {
        let p = Person::new("one", [8, 8, 4, 4].into(), None);
        assert!(!ends(&p, OLDEST - SOON).await);
        // not while something is waited for on it
        let busy = p.busy();
        assert!(!ends(&p, OLDEST).await);
        drop(busy);
        assert!(ends(&p, Duration::from_secs(1)).await);
    }
}
