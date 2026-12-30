// What others get from here: answers to their searches, lists, and files, all of it only through the layer's `Shelf`.

use super::people::{put, Person, SOON};
use super::session::{is_name, Key, Session};
use super::wire::{message, packed, In, Out};
use crate::net::driver::NetErr;
use crate::net::send::{Deny, Shelf, Taker};
use std::collections::BTreeMap;
use std::sync::atomic::Ordering::Relaxed;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::sync::{mpsc, oneshot, OwnedSemaphorePermit};
use tokio::time::{timeout, Instant};

/// Until they took all of a file and closed the link, which is theirs to do.
const CLOSES: Duration = Duration::from_secs(60);
/// What is shared is told to the server again at most this often.
const TELLS: Duration = Duration::from_millis(if cfg!(test) { 10 } else { 10_000 });

/// Why somebody does not get a file, in the words that programs there know.
fn word(d: Deny) -> &'static str {
    match d {
        Deny::NotShared => "File not shared.",
        Deny::Full | Deny::TooMany => "Too many files",
        Deny::Range | Deny::Late => "Cancelled",
        Deny::Closed => "Pending shutdown.",
    }
}

/// Folders with their files, as a list has them.
fn write_folders(o: &mut Out, all: &[(String, u64)]) {
    let mut by: BTreeMap<&str, Vec<(&str, u64)>> = BTreeMap::new();
    for (name, size) in all {
        if let Some((folder, name)) = name.rsplit_once('\\') {
            by.entry(folder).or_default().push((name, *size));
        }
    }
    o.num(by.len() as u32);
    for (folder, files) in by {
        o.text(folder).num(files.len() as u32);
        for (name, size) in files {
            o.file(name, size);
        }
    }
}

/// A wish that waits here, taken out unless a later one of the same took its place.
struct Waits<'a>(&'a Session, &'a Key, u32);

impl Waits<'_> {
    fn is_last(&self) -> bool {
        self.0.st().line.get(self.1).is_some_and(|w| w.0 == self.2)
    }
}

impl Drop for Waits<'_> {
    fn drop(&mut self) {
        if self.is_last() {
            self.0.st().line.remove(self.1);
        }
    }
}

struct Offer<'a>(&'a Session, (String, u32));

impl Drop for Offer<'_> {
    fn drop(&mut self) {
        self.0.st().offers.remove(&self.1);
    }
}

/// Counted as going out while it lives.
struct Going<'a>(&'a Session);

impl<'a> Going<'a> {
    fn new(s: &'a Session) -> Going<'a> {
        s.going.fetch_add(1, Relaxed);
        Going(s)
    }
}

impl Drop for Going<'_> {
    fn drop(&mut self) {
        self.0.going.fetch_sub(1, Relaxed);
    }
}

impl Session {
    /// Ours, while something is shared.
    fn open_shelf(&self) -> Option<Shelf> {
        self.shelf.clone().filter(|_| *self.sharing.borrow())
    }

    fn taker(&self, p: &Person) -> Taker {
        Taker {
            name: p.name.clone(),
            ip: Some(p.ip),
            first: self.st().first.contains(&p.name),
        }
    }

    /// Tells the server how much is shared, at first and whenever that changed.
    pub(super) async fn tell_shares(&self) {
        // nobody can connect to us, so nobody gets its searches from us
        self.send(message(100, |o| {
            o.flag(false);
        }));
        let Some(shelf) = &self.shelf else {
            return std::future::pending().await;
        };
        let (mut news, mut told) = (shelf.changed(), None);
        loop {
            news.borrow_and_update();
            let now = shelf.counts();
            if told != Some(now) {
                told = Some(now);
                let (files, folders) = now;
                self.send(message(35, |o| {
                    o.num(folders).num(files);
                }));
                self.sharing.send_replace(files > 0);
            }
            if news.changed().await.is_err() {
                return std::future::pending().await;
            }
            tokio::time::sleep(TELLS).await;
        }
    }

    /// Somebody searches: who, the number of the search and the words.
    pub(super) fn searched(self: &Arc<Self>, i: &mut In) -> Option<()> {
        let (who, token, words) = (i.name()?, i.num()?, i.text()?);
        let Ok(words) = std::str::from_utf8(words) else {
            return Some(());
        };
        let Some(shelf) = self.open_shelf() else {
            return Some(());
        };
        if who == self.me || !is_name(&who) {
            return Some(());
        }
        // `*` stands for the beginning of a word there, and here any part of a word is found anyway
        let words = words.split_whitespace().map(|w| w.trim_start_matches('*'));
        let words = words.collect::<Vec<_>>().join(" ");
        let me = self.clone();
        self.quick(async move {
            let _ = me.answer(&shelf, &who, token, &words).await;
        });
        Some(())
    }

    /// The same from the tree, where a number that says nothing comes first.
    pub(super) fn passed_down(self: &Arc<Self>, i: &mut In) -> Option<()> {
        i.num()?;
        self.searched(i)
    }

    async fn answer(
        self: &Arc<Self>,
        shelf: &Shelf,
        who: &str,
        token: u32,
        words: &str,
    ) -> Result<(), NetErr> {
        let never = self.st().never.clone();
        let names = shelf.find(words, &never).await;
        if names.is_empty() {
            return Ok(());
        }
        let p = self.person(who, false).await?;
        let _room = p.room().ok_or(NetErr::Limit)?;
        p.send_by(async {
            let mut all = names.now().await;
            // nor is a name with such a word in it told when somebody finds it by others
            all.retain(|f| {
                let name = f.name.to_lowercase();
                !never.iter().any(|n| name.contains(n))
            });
            let (going, waiting) = (self.going.load(Relaxed), self.st().line.len());
            (!all.is_empty()).then(|| {
                packed(9, |o| {
                    o.text(&self.me).num(token).num(all.len() as u32);
                    for f in &all {
                        o.file(&f.name, f.size);
                    }
                    o.flag(going == 0 && waiting == 0)
                        .num(self.speed.load(Relaxed))
                        .num(waiting as u32)
                        // none that only some people may have
                        .num(0)
                        .num(0);
                })
            })
        })
        .await
    }

    /// Somebody wants to see all, or one folder under a number of his.
    pub(super) fn lists(self: &Arc<Self>, p: &Arc<Person>, one: Option<(u32, Vec<u8>)>) {
        let Some(shelf) = self.open_shelf() else {
            return;
        };
        let Some(room) = p.room() else { return };
        let (me, p) = (self.clone(), p.clone());
        self.quick(async move {
            let _room = room;
            let folder = one.as_ref().map(|o| &o.1[..]);
            // he asked too often: silence, which costs less than an answer
            let Ok(names) = shelf.list(&me.taker(&p), folder).await else {
                return;
            };
            let _busy = p.busy();
            let all = async {
                let all = names.now().await.into_iter();
                let all: Vec<_> = all.map(|f| (f.name, f.size)).collect();
                let pack = move || match one {
                    None => packed(5, |o| {
                        write_folders(o, &all);
                        o.num(0).num(0);
                    }),
                    Some((token, folder)) => packed(37, |o| {
                        o.num(token).text(folder);
                        write_folders(o, &all);
                    }),
                };
                tokio::task::spawn_blocking(pack).await.ok()
            };
            let _ = p.send_by(all).await;
        });
    }

    /// Somebody wants a file. `old`: he asked in the way of old programs, whose number the answer needs.
    pub(super) fn wants_file(self: &Arc<Self>, p: &Arc<Person>, path: Vec<u8>, old: Option<u32>) {
        let (me, him, n) = (self.clone(), p.clone(), self.token());
        let key = (p.name.clone(), path);
        let no = |d: Deny| refusal(&key.1, d, old);
        let Some(shelf) = self.open_shelf() else {
            return self.say_soon(p, no(Deny::NotShared));
        };
        let full = no(Deny::Full);
        let Some(room) = p.room() else { return };
        let (asks, places) = mpsc::channel(1);
        {
            // the line of the layer has its own, smaller limits
            let mut st = self.st();
            st.line.insert(key.clone(), (n, asks));
        }
        let mine = key.clone();
        let took = self.long(async move {
            let waits = Waits(&me, &mine, n);
            me.give(&shelf, (him, room), &waits, places, old).await;
        });
        if !took {
            self.st().line.remove(&key);
            self.say_soon(p, full);
        }
    }

    fn say_soon(&self, p: &Arc<Person>, b: Vec<u8>) {
        let Some(room) = p.room() else { return };
        let p = p.clone();
        self.quick(async move {
            let _ = p.send(b).await;
            drop(room);
        });
    }

    async fn give(
        self: &Arc<Self>,
        shelf: &Shelf,
        // whom to answer, and the room for that
        (p, room): (Arc<Person>, OwnedSemaphorePermit),
        waits: &Waits<'_>,
        mut places: mpsc::Receiver<()>,
        old: Option<u32>,
    ) {
        let (who, path) = waits.1;
        let ticket = match shelf.ask(self.taker(&p), path).await {
            Ok(t) => t,
            Err(d) => {
                if d != Deny::Late || waits.is_last() {
                    let _ = p.send(refusal(path, d, old)).await;
                }
                return;
            }
        };
        if let Some(token) = old {
            let queued = message(41, |o| {
                o.num(token).flag(false).text("Queued");
            });
            let _ = p.send(queued).await;
        }
        drop((p, room));
        let turn = loop {
            tokio::select! {
                r = ticket.turn() => break r,
                Some(()) = places.recv() => {
                    let place = message(44, |o| {
                        o.text(path).num(ticket.place());
                    });
                    // on the link he asked on; without it he does not wait for the answer
                    let p = self.st().people.get(who).cloned();
                    if let Some(p) = p {
                        let _ = p.send(place).await;
                    }
                }
            }
        };
        if let Err(d) = turn {
            // a later wish of his for the same took over: nothing is refused
            if waits.is_last() {
                if let Ok(p) = self.person(who, false).await {
                    let _ = p.send(refusal(path, d, None)).await;
                }
            }
            return;
        }
        if let Err((true, _)) = self.hand_over(ticket, who, path).await {
            let failed = message(46, |o| {
                o.text(path);
            });
            if let Ok(p) = self.person(who, false).await {
                let _ = p.send(failed).await;
            }
        }
    }

    /// His turn. `Err`: it broke off, and whether he waits for it still.
    async fn hand_over(
        self: &Arc<Self>,
        ticket: crate::net::send::Ticket,
        who: &str,
        path: &[u8],
    ) -> Result<(), (bool, NetErr)> {
        let no = |e| (false, e);
        let token = self.token();
        let (says, yes) = oneshot::channel();
        let offer = Offer(self, (who.into(), token));
        self.st().offers.insert(offer.1.clone(), says);
        let p = self.person(who, false).await.map_err(no)?;
        {
            let _busy = p.busy();
            let turn = message(40, |o| {
                o.num(1).num(token).text(path).long(ticket.size());
            });
            p.send(turn).await.map_err(no)?;
            match timeout(SOON, yes).await {
                Ok(Ok(true)) => {}
                _ => return Err(no(NetErr::Refused)),
            }
        }
        drop(offer);
        let broke = |e| (true, e);
        let at = self.address(who).await.map_err(broke)?;
        let mut link = self.reach(who, at, "F", false).await.map_err(broke)?;
        put(&mut link, &token.to_le_bytes()).await.map_err(broke)?;
        let offset = timeout(SOON, link.read_u64_le()).await;
        let offset = offset.map_err(|_| broke(NetErr::Timeout))?;
        let offset = offset.map_err(|e| broke(e.into()))?;
        let out = ticket.send(offset).await.map_err(|_| broke(NetErr::Gone))?;
        let (bytes, since) = (out.size - offset, Instant::now());
        let mut link = {
            let _going = Going::new(self);
            out.over(link).await.map_err(broke)?
        };
        let took = since.elapsed().as_secs_f64().max(0.001);
        // whoever closes first could cut what is still under way
        let _ = timeout(CLOSES, link.read_u8()).await;
        // of a file that was over at once it says nothing about the line
        if bytes >= 1 << 20 {
            let speed = (bytes as f64 / took).min(f64::from(u32::MAX)) as u32;
            self.speed.store(speed, Relaxed);
            self.send(message(121, |o| {
                o.num(speed);
            }));
        }
        Ok(())
    }
}

/// No, in the way he asked.
fn refusal(path: &[u8], d: Deny, old: Option<u32>) -> Vec<u8> {
    match old {
        Some(token) => message(41, |o| {
            o.num(token).flag(false).text(word(d));
        }),
        None => message(50, |o| {
            o.text(path).text(word(d));
        }),
    }
}
