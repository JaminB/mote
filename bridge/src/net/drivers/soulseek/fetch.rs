// What the owner wants of somebody: a file, a folder, a whole list.
//
// A file is asked for by name and has a place in that person's line. When its turn comes they say so, hear yes, and open a link of their
// own for it; Mote cannot be called, so they have the server ask us to do that.

use super::people::{put, Ask};
use super::session::{is_name, Key, Session, Word};
use super::wire::{folders, message, remote, start_of, text, unpack, In};
use crate::net::driver::*;
use crate::net::rules::RAW_BYTES;
use crate::net::Remote;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::sync::{mpsc, oneshot};
use tokio::time::{sleep_until, timeout, Instant};

/// Without a no in this time the wish stands in their line: nobody says yes to it.
const NO_COMES: Duration = Duration::from_secs(10);
/// Between two questions for the place in a line.
const PLACE: Duration = Duration::from_secs(300);
/// From our yes to the link with the file.
const FILE_COMES: Duration = Duration::from_secs(if cfg!(test) { 8 } else { 60 });
const LIST: Duration = Duration::from_secs(300);
const FOLDER: usize = 16 << 20;
/// Somebody's whole list once it is unpacked.
const LIST_WHOLE: usize = if cfg!(target_os = "android") { 32 } else { 96 } << 20;
/// Of one folder, more than the layer takes.
const FILES: usize = 4_000;
const OLD: usize = 1_000;

/// What they say when they do not give a file. Programs differ in how they write it.
pub fn reason(why: &[u8]) -> NetErr {
    let why = String::from_utf8_lossy(why).to_lowercase();
    match why.trim_end_matches('.') {
        "file not shared" | "file read error" | "remote file error" => NetErr::Gone,
        "pending shutdown" => NetErr::Offline,
        w if w.starts_with("too many") => NetErr::Full,
        _ => NetErr::Refused,
    }
}

/// The path as they wrote it.
fn path_of(f: &Remote) -> Vec<u8> {
    match (&f.raw, f.folder.is_empty()) {
        (Some(raw), _) => raw.clone(),
        (None, true) => f.name.clone().into_bytes(),
        (None, false) => format!("{}\\{}", f.folder, f.name).into_bytes(),
    }
}

/// Nobody waits for this file any more.
struct Unwant<'a>(&'a Session, Key, u32);

impl Drop for Unwant<'_> {
    fn drop(&mut self) {
        let mut st = self.0.st();
        if st.wants.get(&self.1).is_some_and(|w| w.0 == self.2) {
            st.wants.remove(&self.1);
            st.comes
                .retain(|k, path| k.0 != self.1 .0 || *path != self.1 .1);
        }
    }
}

struct Unasked<'a>(&'a Session, &'a str);

/// The same for what somebody was asked about himself.
struct Silent<'a>(&'a Session, &'a str);

impl Drop for Silent<'_> {
    fn drop(&mut self) {
        let mut st = self.0.st();
        if st.abouts.get(self.1).is_some_and(|a| a.is_closed()) {
            st.abouts.remove(self.1);
        }
    }
}

impl Drop for Unasked<'_> {
    fn drop(&mut self) {
        let mut st = self.0.st();
        if st.lists.get(self.1).is_some_and(|a| a.says.is_closed()) {
            st.lists.remove(self.1);
        }
    }
}

impl Session {
    pub async fn fetch(
        self: &Arc<Self>,
        f: &Remote,
        offset: u64,
        ev: Events,
    ) -> Result<Incoming, NetErr> {
        if !is_name(&f.source) {
            return Err(NetErr::Gone);
        }
        let key = (f.source.clone(), path_of(f));
        let (to, mut words) = mpsc::channel(16);
        let n = self.token();
        {
            let mut st = self.st();
            if st.over {
                return Err(NetErr::Offline);
            }
            st.wants.insert(key.clone(), (n, to));
        }
        let _gone = Unwant(self, key.clone(), n);
        let wish = || {
            message(43, |o| {
                o.text(&key.1);
            })
        };
        let first = self.person(&f.source, true).await?;
        first.send(wish()).await?;
        ev.say(Turn::Asked);
        // the link is needed until then; later they call when something happens
        let mut waits = Some(first.busy());
        let (mut next, mut queued, mut asked, mut turn) =
            (Instant::now() + NO_COMES, false, false, false);
        let mut link = loop {
            let word = tokio::select! {
                w = words.recv() => Some(w.ok_or(NetErr::Offline)?),
                _ = sleep_until(next) => None,
            };
            match word {
                None if turn => return Err(NetErr::Timeout),
                None => {
                    waits.take();
                    if !queued {
                        (queued, asked) = (true, false);
                        ev.say(Turn::Queued(None));
                    }
                    let p = self.person(&f.source, true).await?;
                    if asked {
                        // no word since the last question: they may have forgotten us, and the same wish twice is one wish
                        p.send(wish()).await?;
                    }
                    let place = message(51, |o| {
                        o.text(&key.1);
                    });
                    p.send(place).await?;
                    (asked, next) = (true, Instant::now() + PLACE);
                }
                Some(Word::Place(n)) => {
                    (queued, asked) = (true, false);
                    ev.say(Turn::Queued(Some(n)));
                }
                Some(Word::No(why)) => return Err(why),
                Some(Word::Turn(token, size, p)) => {
                    waits.take();
                    // old programs write 0 for what does not fit their number
                    if size != f.size && size != 0 {
                        self.answer_turn(&p, token, false);
                        return Err(NetErr::Changed);
                    }
                    {
                        // one number for a file, the last they said
                        let comes = &mut self.st().comes;
                        comes.retain(|k, path| k.0 != key.0 || *path != key.1);
                        comes.insert((key.0.clone(), token), key.1.clone());
                    }
                    self.answer_turn(&p, token, true);
                    // saying it again gives them no more time
                    if !turn {
                        (turn, next) = (true, Instant::now() + FILE_COMES);
                    }
                }
                Some(Word::Link(l)) => break l,
            }
        };
        put(&mut link, &offset.to_le_bytes()).await?;
        ev.say(Turn::Started);
        Ok(Incoming {
            size: f.size,
            body: Box::new(link.take(f.size.saturating_sub(offset))),
        })
    }

    pub async fn browse(self: &Arc<Self>, at: &Place, out: Rows<Entry>) -> Result<(), NetErr> {
        let (who, folder) = match at {
            Place::Top => return Err(NetErr::Refused),
            Place::Source(who) => (who, None),
            Place::Folder { source, folder } => (source, Some(folder)),
        };
        if !is_name(who) {
            return Err(NetErr::Gone);
        }
        let _gone = Unasked(self, who);
        let (says, wait) = oneshot::channel();
        {
            let mut st = self.st();
            if st.over {
                return Err(NetErr::Offline);
            }
            if st.lists.get(who).is_some_and(|a| !a.says.is_closed()) {
                return Err(NetErr::Limit);
            }
            let ask = Ask {
                folder: folder.is_some(),
                says,
            };
            st.lists.insert(who.clone(), ask);
        }
        let bytes = folder.map(|f| {
            let old = self.st().old.get(&(who.clone(), f.clone())).cloned();
            old.unwrap_or_else(|| f.clone().into_bytes())
        });
        let token = self.token();
        let p = self.person(who, true).await?;
        let _busy = p.busy();
        p.send(match &bytes {
            None => message(4, |_| {}),
            Some(f) => message(36, |o| {
                o.num(token).text(f);
            }),
        })
        .await?;
        let b = timeout(LIST, wait).await.map_err(|_| NetErr::Timeout)?;
        let b = b.map_err(|_| NetErr::Protocol)?;
        let (me, who) = (self.clone(), who.clone());
        // a long list takes a while to unpack
        let read = move || match bytes {
            None => me.whole_list(&who, &b, &out),
            Some(f) => me.one_folder(&who, &f, token, &b, &out),
        };
        let done = tokio::task::spawn_blocking(read).await;
        done.ok().flatten().ok_or(NetErr::Protocol)
    }

    /// What somebody wrote about himself. A picture that comes with it is never read.
    pub async fn about(self: &Arc<Self>, who: &str) -> Result<String, NetErr> {
        if !is_name(who) {
            return Err(NetErr::Gone);
        }
        let _gone = Silent(self, who);
        let (says, wait) = oneshot::channel();
        {
            let mut st = self.st();
            if st.over {
                return Err(NetErr::Offline);
            }
            if st.abouts.get(who).is_some_and(|a| !a.is_closed()) {
                return Err(NetErr::Limit);
            }
            st.abouts.insert(who.into(), says);
        }
        let p = self.person(who, true).await?;
        let _busy = p.busy();
        p.send(message(15, |_| {})).await?;
        let b = timeout(LIST, wait).await.map_err(|_| NetErr::Timeout)?;
        let b = b.map_err(|_| NetErr::Protocol)?;
        let words = start_of(&mut In(&b)).ok_or(NetErr::Protocol)?;
        Ok(text(&words).0)
    }

    fn whole_list(&self, who: &str, b: &[u8], out: &Rows<Entry>) -> Option<()> {
        let b = unpack(b, LIST_WHOLE)?;
        folders(&mut In(&b), 0, |at, n, _| {
            n == 0 || self.push_folder(who, at, Some(n), out)
        })
    }

    fn one_folder(
        &self,
        who: &str,
        asked: &[u8],
        token: u32,
        b: &[u8],
        out: &Rows<Entry>,
    ) -> Option<()> {
        let b = unpack(b, FOLDER)?;
        let mut i = In(&b);
        // the answer to another question
        if i.num()? != token || i.text()? != asked {
            return None;
        }
        folders(&mut i, FILES, |at, n, files| {
            if at != asked {
                let below = at.strip_prefix(asked);
                let below = below.is_some_and(|rest| rest.starts_with(b"\\"));
                return !below || self.push_folder(who, at, Some(n), out);
            }
            files.into_iter().all(|r| {
                if r.path.len() > RAW_BYTES {
                    return true;
                }
                let name = super::wire::cut(r.path).map_or(r.path, |p| p.1);
                let file = Found {
                    file: remote(who, at, name, &r),
                    audio: r.audio,
                    free: None,
                    speed: None,
                    queue: None,
                };
                more(out.push(Entry::File(file)))
            })
        })
    }

    fn push_folder(&self, who: &str, at: &[u8], n: Option<u32>, out: &Rows<Entry>) -> bool {
        // no name is that long, and it would be written out and kept here
        if at.len() > RAW_BYTES {
            return true;
        }
        self.note_folder(who, at);
        more(out.push(Entry::Folder {
            source: who.into(),
            folder: text(at).0,
            files: n,
        }))
    }

    /// The bytes behind a folder's name, when it was no UTF-8: they know it by those only. Nobody comes here with more than `RAW_BYTES`,
    /// so `OLD` of them are about 1 MiB.
    fn note_folder(&self, who: &str, at: &[u8]) {
        let (name, whole) = text(at);
        if !whole {
            let old = &mut self.st().old;
            if old.len() < OLD {
                old.insert((who.into(), name), at.into());
            }
        }
    }

    pub fn note_old(&self, f: &Remote) {
        let raw = f.raw.as_deref().and_then(super::wire::cut);
        if let Some((folder, _)) = raw {
            self.note_folder(&f.source, folder);
        }
    }
}

fn more(p: Push) -> bool {
    !matches!(p, Push::Full | Push::Closed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn why_somebody_does_not_give_a_file() {
        for (why, is) in [
            ("File not shared.", NetErr::Gone),
            ("File not shared", NetErr::Gone),
            ("File read error.", NetErr::Gone),
            ("Remote file error", NetErr::Gone),
            ("Pending shutdown.", NetErr::Offline),
            ("Too many files", NetErr::Full),
            ("Too many megabytes", NetErr::Full),
            ("Banned", NetErr::Refused),
            ("Cancelled", NetErr::Refused),
            ("anything else", NetErr::Refused),
            ("", NetErr::Refused),
        ] {
            assert_eq!(reason(why.as_bytes()), is, "{why}");
        }
        assert_eq!(reason(b"\xff\xfe"), NetErr::Refused);
    }
}
