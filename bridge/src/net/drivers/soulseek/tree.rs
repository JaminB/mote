// The tree that carries everybody's searches: each program gets them from one above it and passes them on to some below. Mote takes a
// place in it only while something is shared, and has nobody below, since nobody can connect to it.

use super::people::SOON;
use super::session::{is_name, Session};
use super::wire::{message, read, In};
use crate::net::driver::*;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tokio::task::JoinSet;
use tokio::time::{timeout, Instant};

/// Searches come all the time: one that is still so long is no way to them any more.
const STILL: Duration = Duration::from_secs(180);
/// Between two words to the server about where we stand below the same parent, which can change its own place as often as it likes.
const STANDS: Duration = Duration::from_millis(if cfg!(test) { 500 } else { 10_000 });
/// No tree is that high.
const HIGHEST: i32 = 1_000;

struct Parent {
    link: Link,
    name: String,
    level: Option<i32>,
    root: Option<String>,
}

impl Parent {
    /// `Ok(true)`: a search came. Those of a candidate go unanswered, or each would be answered once for every candidate.
    async fn next(&mut self, s: Option<&Arc<Session>>) -> Result<bool, NetErr> {
        let most = |c| match c {
            0 | 4 => 16,
            3 | 5 => 4 * 1024,
            _ => 0,
        };
        let next = timeout(STILL, read(&mut self.link, false, most, || {}));
        let next = next.await.map_err(|_| NetErr::Timeout)??;
        let (code, b) = next.ok_or(NetErr::Protocol)?;
        let b = b.unwrap_or_default();
        self.takes(code, &mut In(&b), s).ok_or(NetErr::Protocol)
    }

    fn takes(&mut self, code: u32, i: &mut In, s: Option<&Arc<Session>>) -> Option<bool> {
        match code {
            3 => {
                match s {
                    Some(s) => s.passed_down(i)?,
                    None => {
                        i.num()?;
                        i.text()?;
                    }
                }
                return Some(true);
            }
            4 => {
                let level = i.num()? as i32;
                if !(0..=HIGHEST).contains(&level) {
                    return None;
                }
                self.level = Some(level);
                if level == 0 {
                    self.root = Some(self.name.clone());
                }
            }
            // it goes on to the server, so it has to be a name there
            5 => self.root = Some(i.name().filter(|r| is_name(r))?),
            _ => {}
        }
        Some(false)
    }

    /// Where we are below it.
    fn place(&self) -> Option<(u32, &str)> {
        Some((self.level? as u32 + 1, self.root.as_deref()?))
    }
}

impl Session {
    pub(super) async fn tree(self: &Arc<Self>) {
        let mut sharing = self.sharing.subscribe();
        loop {
            if sharing.wait_for(|s| *s).await.is_err() {
                return;
            }
            tokio::select! {
                _ = self.below() => {}
                _ = sharing.wait_for(|s| !*s) => {}
            }
        }
    }

    /// Looks for a parent, stays with it, and looks for another when it is gone.
    async fn below(self: &Arc<Self>) {
        let mut offers = self.parents.subscribe();
        loop {
            self.send(message(71, |o| {
                o.flag(true);
            }));
            self.stands(0, &self.me);
            let mut parent = loop {
                let all = offers.borrow_and_update().clone();
                if let Some(p) = self.first_of(all).await {
                    break p;
                }
                if offers.changed().await.is_err() {
                    return;
                }
            };
            self.send(message(71, |o| {
                o.flag(false);
            }));
            let (mut told, mut next) = (None, Instant::now());
            loop {
                let place = parent.place().map(|(n, r)| (n, r.to_string()));
                // what changed too soon is told with a later message: they come all the time
                if place != told && Instant::now() >= next {
                    if let Some((level, root)) = &place {
                        self.stands(*level, root);
                    }
                    (told, next) = (place, Instant::now() + STANDS);
                }
                tokio::select! {
                    r = parent.next(Some(self)) => if r.is_err() {
                        break;
                    },
                    // the server says that all is built anew
                    _ = offers.wait_for(|all| all.is_empty()) => break,
                }
            }
            // whom it offered before may be gone too, and it was not left without a reason
            self.parents.send_replace(Vec::new());
            offers.borrow_and_update();
        }
    }

    fn stands(&self, level: u32, root: &str) {
        self.send(message(126, |o| {
            o.num(level);
        }));
        self.send(message(127, |o| {
            o.text(root);
        }));
    }

    /// The first of them that has a place itself and passes on a search.
    async fn first_of(self: &Arc<Self>, all: Vec<(String, SocketAddr)>) -> Option<Parent> {
        let mut tries = JoinSet::new();
        for (who, at) in all {
            let me = self.clone();
            let one = async move {
                let mut p = Parent {
                    link: me.reach(&who, at, "D", false).await?,
                    name: who,
                    level: None,
                    root: None,
                };
                let mut searched = false;
                while !searched || p.place().is_none() {
                    searched |= p.next(None).await?;
                }
                Ok::<_, NetErr>(p)
            };
            tries.spawn(timeout(SOON * 2, one));
        }
        while let Some(r) = tries.join_next().await {
            if let Ok(Ok(Ok(p))) = r {
                return Some(p);
            }
        }
        None
    }
}
