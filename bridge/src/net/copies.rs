// Another copy of a file: finding one, binding the file to it, and looking for a song again and again. What fits is decided in
// `again.rs`. The bytes of two people never stand in one part: it is thrown away first, unless a check value says they are the same.

use super::again::{fit, quality, same_bytes, too_large, Fit, Looking, Want, EVERY, LOOKING};
use super::driver::Found;
use super::facts::{alike, largest, sound, Can, Kind};
use super::handles::{random, Asker, Thing, What};
use super::item;
use super::layer::{fresh, on_disk, unix, Around, Live, Net, No, State};
use super::share;
use super::Remote;
use crate::cache::Mode;
use crate::log;
use serde_json::{json, Value};
use std::cmp::Reverse;
use std::collections::VecDeque;
use std::sync::Arc;
use tokio::task::JoinHandle;

/// Between two searches that the bridge makes by itself, whatever for.
const BETWEEN: u64 = 60_000;
/// And until the next one for the same file.
const AGAIN: u64 = 3_600_000;
/// So many failures in a row until the bytes that are here are given up for another copy. With none here one is enough.
const PATIENCE: u32 = 4;
/// So many copies are gone through for one file.
const TRIED: usize = 10;
/// How many of the last ones are told.
const TOLD: usize = 20;

/// What the rows of a search are for.
pub(super) enum For {
    Page,
    /// Each row says how it fits this song, and the file as it is now.
    Find(Box<(Want, Option<Remote>)>),
    /// Nobody is shown them.
    Bridge(Vec<Found>),
}

/// What the bridge does by itself about copies.
#[derive(Default)]
pub(super) struct Seeks {
    run: Option<JoinHandle<()>>,
    /// No other one before this time.
    at: u64,
    /// Another one after each "stop all": what was begun before it brings nothing new.
    pub(super) stops: u64,
    moved: VecDeque<Value>,
    arrived: VecDeque<Value>,
}

/// One search of the bridge's own.
struct Goal {
    want: Want,
    of: Option<(String, usize)>,
    /// From the list of what is looked for, on this network.
    looking: Option<(usize, String)>,
    nets: Vec<usize>,
    /// `Seeks::stops` when it began.
    stops: u64,
}

impl Goal {
    /// The owner has neither taken it off the list since, nor stopped everything, and the network it was found on is still searched.
    fn stands(&self, st: &State, n: usize) -> bool {
        let searched = st.nets[n].who.search;
        searched
            && self.looking.as_ref().is_none_or(|(n, id)| {
                let all = &st.nets[*n].who.looking;
                st.seeks.stops == self.stops && all.iter().any(|l| l.id == *id)
            })
    }
}

enum By<'a> {
    Owner,
    Itself(&'a Goal),
}

/// Nothing goes on for it now, and it is not all here.
fn idle(f: &item::File, l: &Live) -> bool {
    !f.held && !f.full() && l.jobs.is_empty() && l.busy == 0 && l.clearing == 0
}

/// Did its source fail since the file was bound to it: for good, or often enough for what is here? One that waits has not failed.
fn given_up(f: &item::File, l: &Live) -> bool {
    let most = if f.have.sum() == 0 { 1 } else { PATIENCE };
    l.failed.is_some() || l.tries >= most
}

/// Has nobody but the call that made it asked for this item? Whoever does leaves something in `live`.
fn untouched(st: &State, h: &str) -> bool {
    let plain = |f: &item::File| f.mode == Mode::Stream && f.want.is_none() && f.here() == 0;
    let any = st.live.keys().any(|k| k.0 == h);
    !any && st.items.get(h).is_some_and(|x| x.files.iter().all(plain))
}

/// While the list of what was left out makes no sense nothing is shared, and the owner is told that it is lost. Else it
/// must be on the disk: one that is only in the memory is gone with the bridge.
fn noted(r: share::Saved) -> Result<(), No> {
    match r {
        Ok(true) | Err("left-unreadable") => Ok(()),
        _ => Err(No::new(500, "not-saved")),
    }
}

/// Is it time for another copy? Only the owner's press gave it a `want`.
fn stuck(f: &item::File, l: &Live) -> bool {
    let theirs = !matches!(l.why, "" | "disk" | "limit" | "gate");
    let wanted = f.mode != Mode::Stream || l.played();
    f.want.is_some() && wanted && theirs && given_up(f, l) && idle(f, l)
}

impl Live {
    /// Asked for anew: what went wrong before counts no more.
    pub(super) fn again(&mut self) {
        (self.tries, self.try_at, self.failed, self.wrong) = (0, 0, None, 0);
    }
}

/// `[network, source, folder, name, size]`, for the item's attachment in the library: a hint there, which no route takes.
fn hint(net: &str, r: &Remote) -> Value {
    json!([net, r.source, r.folder, r.name, r.size])
}

fn push(to: &mut VecDeque<Value>, v: Value) {
    to.push_back(v);
    if to.len() > TOLD {
        to.pop_front();
    }
}

impl Net {
    fn finds(&self, n: usize) -> bool {
        self.facts(n).can(Can::Search) && self.facts(n).kinds.contains(&Kind::Music)
    }

    /// The song to look for: said with this press, or before. For a file it is noted, and only from then on may the bridge go on with
    /// another copy of it by itself.
    fn wanted(&self, of: Option<&(String, usize)>, said: Option<Want>) -> Result<Want, No> {
        let none = No::new(400, "want");
        let Some((h, i)) = of else {
            return said.ok_or(none);
        };
        self.known(h, Some(*i))?;
        let (want, new) = {
            let mut st = self.st();
            let now = self.ms();
            let State { items, live, .. } = &mut *st;
            let f = items.get_mut(h).and_then(|x| x.files.get_mut(*i));
            let f = f.ok_or(No::new(404, "unknown"))?;
            if !sound(&f.name) {
                return Err(No::new(400, "kind"));
            }
            let want = said.or_else(|| f.want.clone()).ok_or(none)?;
            let l = live.entry((h.clone(), *i)).or_default();
            // the owner chooses now
            l.sought = Some(now);
            l.tried.clear();
            let new = f.want.as_ref() != Some(&want);
            f.want = Some(want.clone());
            (want, new)
        };
        if new {
            self.save(h, false);
        }
        Ok(want)
    }

    /// Searches for a song on every network that can, for the owner to choose.
    pub fn find(
        self: &Arc<Self>,
        of: Option<(String, usize)>,
        said: Option<Want>,
    ) -> Result<Value, No> {
        if self.count() == 0 {
            return Err(No::new(404, "no-driver"));
        }
        let nets: Vec<usize> = (0..self.count()).filter(|n| self.finds(*n)).collect();
        // before the song is noted
        let allowed = |n: &usize| self.may_search(*n).is_ok();
        if !nets.is_empty() && !nets.iter().any(allowed) {
            return Err(No::new(409, "no-search"));
        }
        let want = self.wanted(of.as_ref(), said)?;
        let known = of.and_then(|(h, i)| self.st().items.get(&h)?.remote(i));
        let (mut all, mut no) = (Vec::new(), None);
        for n in nets.into_iter().filter(allowed) {
            let what = For::Find(Box::new((want.clone(), known.clone())));
            match self.search_for(n, Asker::default(), want.query(), true, what) {
                Ok(s) => all.push(json!({ "net": self.facts(n).id, "search": s })),
                Err(e) => no = no.or(Some(e)),
            }
        }
        match all.is_empty() {
            true => Err(no.unwrap_or(No::new(400, "no-search"))),
            false => Ok(json!({ "searches": all })),
        }
    }

    /// How a row fits what is looked for.
    pub(super) fn fits(&self, n: usize, w: &Want, f: &Found, known: Option<&Remote>) -> Fit {
        let folders = self.slots[n].driver.parts(&f.file.folder);
        fit(w, &f.file, &folders, &f.audio, known)
    }

    /// The owner chose this row for the file.
    pub fn use_copy(
        self: &Arc<Self>,
        h: &str,
        i: usize,
        row: &str,
        limit: u64,
    ) -> Result<Value, No> {
        let unknown = No::new(404, "unknown");
        if self.count() == 0 {
            return Err(unknown);
        }
        let now = self.ms();
        // only one that the owner's own screen was given in this run
        let t = self.st().handles.get(&Asker::default(), row, now);
        let t = t.ok_or(unknown)?;
        let What::File(r) = &t.what else {
            return Err(unknown);
        };
        self.bind(h, i, (t.net, r.clone()), limit, By::Owner)?;
        self.copy_of(h, i)
    }

    /// Where a file comes from, when that is not where it was listed first, and what song it is.
    pub fn copy_of(&self, h: &str, i: usize) -> Result<Value, No> {
        self.known(h, Some(i))?;
        let st = self.st();
        let x = st.items.get(h).ok_or(No::new(404, "unknown"))?;
        let f = &x.files[i];
        let copy = f.copy.as_ref().map(|c| hint(&c.net, &c.at));
        let want = f.want.as_ref().map(Want::to_json);
        Ok(json!({ "copy": copy, "want": want }))
    }

    /// From now on the file comes from there.
    fn bind(
        self: &Arc<Self>,
        h: &str,
        i: usize,
        to: (usize, Remote),
        limit: u64,
        by: By,
    ) -> Result<(), No> {
        on_disk(|| self.bind_now(h, i, to, limit, by))
    }

    fn bind_now(
        self: &Arc<Self>,
        h: &str,
        i: usize,
        (n, to): (usize, Remote),
        limit: u64,
        by: By,
    ) -> Result<(), No> {
        let unknown = No::new(404, "unknown");
        let facts = self.facts(n);
        let key = (h.to_string(), i);
        let looked = matches!(&by, By::Itself(g) if g.looking.is_some());
        // to the end: the same item made anew waits, and its part is not the one that goes here
        let _one = self.save_lock(h);
        let (mark, same) = {
            let mut st = self.st();
            let word = self.word(&st, n);
            if word != "ready" {
                return Err(No::new(409, word));
            }
            if matches!(&by, By::Itself(g) if !g.stands(&st, n)) {
                return Err(No::new(409, "changed"));
            }
            let State { items, live, .. } = &mut *st;
            let item = items.get_mut(h).ok_or(unknown)?;
            let old = item.remote(i).ok_or(No::new(404, "no such file"))?;
            let old = (item.net_of(i).to_string(), old);
            let f = &mut item.files[i];
            let l = live.entry(key.clone()).or_default();
            if let By::Itself(g) = &by {
                // it may have gone on meanwhile, or the owner changed something
                let still = match looked {
                    true => idle(f, l) && given_up(f, l),
                    false => stuck(f, l),
                };
                if !still || (!looked && f.want.as_ref() != Some(&g.want)) {
                    return Err(No::new(409, "changed"));
                }
            }
            if f.kept.is_some() {
                return Err(No::new(409, "kept"));
            }
            if l.busy != 0 || l.clearing > 0 {
                return Err(No::new(409, "busy"));
            }
            let most = largest(facts.kinds, &to.name);
            if !alike(&f.called(), &to.name) || most.is_none_or(|m| to.size > m) {
                return Err(No::new(409, "kind"));
            }
            let mode = match f.mode {
                Mode::Stream if looked => Mode::Warm,
                m => m,
            };
            if mode == Mode::Warm && to.size > limit {
                return Err(No::new(409, "too-large"));
            }
            f.mode = mode;
            if matches!(by, By::Owner) {
                f.held = false;
                l.tried.clear();
            } else if let Some(n) = self.slot_of(item.net_of(i)) {
                l.tried.push((n, old.1.source.clone()));
            }
            l.again();
            let same = (old.0 == facts.id && old.1 == to) || same_bytes(&old.1, &to);
            // noted also for another copy: when the change fails, the file still comes from here. A change that works forgets it
            item.files[i].cut |= l.stop();
            // otherwise what is here stays, and whoever reads goes on
            if !same {
                l.end();
                item.files[i].clear();
                (l.part, l.unsaid, l.copy) = (fresh(), 1, fresh());
            }
            // nothing is fetched until it is bound
            l.clearing += 1;
            l.tell();
            (l.copy, same)
        };
        if !same {
            // others get nothing of the old copy after this
            self.shut_file(h, i as u32);
        }
        {
            let gone = same
                || match std::fs::remove_file(self.part(h, i)) {
                    Err(e) => e.kind() == std::io::ErrorKind::NotFound,
                    Ok(()) => true,
                };
            let along = match gone {
                true => self.left_out_goes_along(h, i, facts.id, &to),
                false => Ok(()),
            };
            let mut st = self.st();
            let State { items, live, .. } = &mut *st;
            let l = live.get_mut(&key).filter(|l| l.copy == mark);
            let (item, l) = items.get_mut(h).zip(l).ok_or(unknown)?;
            l.clearing = l.clearing.saturating_sub(1);
            if !gone {
                // the old bytes are still there: nothing of another copy is written over them
                l.fail("disk", self.ms());
                l.tell();
                return Err(No::new(507, "disk"));
            }
            if along.is_ok() {
                item.bind(i, facts.id, to.clone());
                if !same {
                    // whoever began to read meanwhile was told the old length
                    l.copy = fresh();
                }
            }
            l.tell();
            along?;
        }
        // the owner may have left it out just before it was bound, and then this place is not marked yet
        let _ = self.left_out_goes_along(h, i, facts.id, &to);
        // it may go by another name now, or not go out at all
        self.share.changed();
        self.recheck(Some(h));
        self.write(h, false);
        self.poke.notify_one();
        Ok(())
    }

    /// What the owner left out of sharing stays out where the file goes on: its own mark is by its first name and stays, and here the
    /// new copy's place gets one. `Err`: it could not be noted, and the file stays with the old copy.
    fn left_out_goes_along(&self, h: &str, i: usize, net: &str, to: &Remote) -> Result<(), No> {
        let Some(t) = self.holding(h) else {
            return Ok(());
        };
        let from = share::From::Net(net.into(), to.source.clone(), to.folder.clone());
        let now = (from, to.name.clone());
        noted(self.share.leave_along(t, i as u32, now))
    }

    /// The files that go on from elsewhere, and what was looked for and found: the last ones, for `_dl`. They name nobody.
    pub fn told(&self) -> (Value, Value) {
        let st = self.st();
        let all = |v: &VecDeque<Value>| v.iter().cloned().collect();
        (all(&st.seeks.moved), all(&st.seeks.arrived))
    }

    // ---- by itself ----

    /// Begins the bridge's next search of its own, if one is due. Only what the owner pressed for is searched for, one search at a
    /// time, and only on a network that is ready.
    pub(super) fn seek(self: &Arc<Self>, st: &mut State, open: bool, around: &Around) {
        let now = self.ms();
        if self.count() == 0 {
            return;
        }
        self.came(st);
        let runs = st.seeks.run.as_ref().is_some_and(|r| !r.is_finished());
        if !open || runs || now < st.seeks.at {
            return;
        }
        let ready = |st: &State, n| self.state_word(n, &st.nets[n], open).0 == "ready";
        let nets: Vec<usize> = (0..self.count())
            .filter(|n| self.finds(*n) && st.nets[*n].who.search && ready(st, *n))
            .filter(|n| self.slots[*n].driver.may_look())
            .collect();
        if nets.is_empty() {
            return;
        }
        let file = |read: bool| {
            let mut all = st.live.iter();
            let (k, _) = all.find(|((h, i), l)| {
                let Some(x) = st.items.get(h) else {
                    return false;
                };
                let at = self.slot_of(x.net_of(*i));
                let sought = l.sought.is_some_and(|t| now.saturating_sub(t) < AGAIN);
                l.played() == read
                    && !sought
                    && l.tried.len() < TRIED
                    && stuck(&x.files[*i], l)
                    // of one that is turned off or signed out nothing is asked, here neither
                    && at.is_some_and(|n| ready(st, n))
            })?;
            let want = st.items.get(&k.0)?.files[k.1].want.clone()?;
            Some(Goal {
                want,
                of: Some(k.clone()),
                looking: None,
                nets: nets.clone(),
                stops: st.seeks.stops,
            })
        };
        let list = || {
            // paused, on its way, not failed yet, or here and not yet looked at: later
            let free = |l: &Looking| {
                l.of.as_ref().is_none_or(|k| {
                    let f = st.items.get(&k.0).and_then(|x| x.files.get(k.1));
                    f.is_some_and(|f| {
                        let l = st.live.get(k);
                        !f.held && !f.full() && l.is_some_and(|l| idle(f, l) && given_up(f, l))
                    })
                })
            };
            let all = nets.iter().find_map(|n| {
                let mut all = st.nets[*n].who.looking.iter();
                Some((*n, all.find(|l| l.due(unix()) && free(l))?))
            });
            all.map(|(n, l)| Goal {
                want: l.want.clone(),
                of: l.of.clone(),
                looking: Some((n, l.id.clone())),
                nets: vec![n],
                stops: st.seeks.stops,
            })
        };
        // "stop all" leaves what somebody plays
        let rest = !around.quiet;
        let next = file(true)
            .or_else(|| list().filter(|_| rest))
            .or_else(|| file(false).filter(|_| rest));
        let Some(g) = next else { return };
        if let Some(l) = g.of.as_ref().and_then(|k| st.live.get_mut(k)) {
            l.sought = Some(now);
        }
        if let Some((n, id)) = &g.looking {
            let mut all = st.nets[*n].who.looking.iter_mut();
            if let Some(l) = all.find(|l| l.id == *id) {
                (l.last, l.next) = (Some(unix()), unix() + EVERY);
            }
        } else {
            // one search an hour for a file, also when it is on the list
            for n in &g.nets {
                let all = st.nets[*n].who.looking.iter_mut();
                all.filter(|l| l.of == g.of)
                    .for_each(|l| l.next = unix() + EVERY);
            }
        }
        st.seeks.at = now + BETWEEN;
        let (me, limit) = (self.clone(), around.limit);
        st.seeks.run = Some(tokio::spawn(async move { me.go(g, limit).await }));
    }

    async fn go(self: Arc<Self>, g: Goal, limit: u64) {
        if let Some((n, _)) = g.looking {
            // it is on the disk before it is asked: a bridge that starts again and again asks no more often
            if !self.saved(n).await {
                return;
            }
        }
        let Some(to) = self.best(&g).await else {
            return;
        };
        match &g.of {
            Some((h, i)) => {
                if self.bind(h, *i, to, limit, By::Itself(&g)).is_err() {
                    return;
                }
                let v = json!({ "h": h, "i": i, "at": unix() * 1000 });
                push(&mut self.st().seeks.moved, v);
            }
            None => {
                if self.new_item(to, &g, limit).await.is_err() {
                    return;
                }
                if let Some((n, _)) = g.looking {
                    self.saved(n).await;
                }
            }
        }
        log::line(log::Level::Info, "networks: another copy was found");
    }

    /// What is here and was looked at leaves the list of what is looked for, and what the owner deleted. Not before: a file that turns
    /// out to be another one is looked for again.
    fn came(self: &Arc<Self>, st: &mut State) {
        let State {
            nets, items, seeks, ..
        } = st;
        for (n, x) in nets.iter_mut().enumerate() {
            let had = x.who.looking.len();
            x.who.looking.retain(|l| {
                let Some((h, i)) = &l.of else { return true };
                match items.get(h).and_then(|x| x.files.get(*i)) {
                    Some(f) if !f.whole() => return true,
                    Some(_) => {
                        let v = json!({ "id": l.id, "h": h, "i": i, "at": unix() * 1000 });
                        push(&mut seeks.arrived, v);
                    }
                    None => {}
                }
                false
            });
            if x.who.looking.len() < had {
                let me = self.clone();
                tokio::task::spawn_blocking(move || me.save_settings(n));
            }
        }
    }

    async fn saved(self: &Arc<Self>, n: usize) -> bool {
        let me = self.clone();
        let saved = tokio::task::spawn_blocking(move || me.save_settings(n)).await;
        saved.unwrap_or(false)
    }

    /// The best copy among the rows of searches of its own. `None` when there is only a lesser one: that is the owner's to take.
    async fn best(self: &Arc<Self>, g: &Goal) -> Option<(usize, Remote)> {
        let begin = |n: &usize| {
            let what = For::Bridge(Vec::new());
            let s = self.search_for(*n, Asker::bridge(), g.want.query(), true, what);
            s.ok().map(|s| (*n, s))
        };
        let all: Vec<(usize, String)> = g.nets.iter().filter_map(begin).collect();
        let mut rows = Vec::new();
        for (n, sid) in all {
            rows.extend(self.rows_of(&sid).await.into_iter().map(|f| (n, f)));
        }
        let (known, tried) = match &g.of {
            None => (None, Vec::new()),
            Some(k) => {
                let st = self.st();
                let x = st.items.get(&k.0)?;
                let now = (self.slot_of(x.net_of(k.1))?, x.remote(k.1)?);
                let mut tried = st.live.get(k).map_or(Vec::new(), |l| l.tried.clone());
                tried.push((now.0, now.1.source.clone()));
                (Some(now.1), tried)
            }
        };
        let was = |n: usize, s: &str| {
            let same = |t: &(usize, String)| t.0 == n && self.slots[n].driver.same_source(&t.1, s);
            tried.iter().any(same)
        };
        rows.retain(|(n, f)| !was(*n, &f.file.source) && !too_large(&f.file, &f.audio));
        if g.of.is_none() {
            // the owner has it already, bound to something else: that is his, and no longer this row
            rows.retain(|(n, f)| self.elsewhere(*n, &f.file).is_none());
        }
        let of = |(n, f): &(usize, Found)| {
            let fit = self.fits(*n, &g.want, f, known.as_ref());
            let far = quality(&f.file, &f.audio).map_or(9, |q| (q as u8).abs_diff(g.want.q as u8));
            // whoever can send it now, then the quality that was asked for before a better one
            let now = f.free == Some(true);
            let line = Reverse(f.queue.unwrap_or(u64::MAX));
            (fit, now, Reverse(far), line, f.speed)
        };
        let best = rows.into_iter().max_by_key(of)?;
        (of(&best).0 >= Fit::Song).then_some((best.0, best.1.file))
    }

    /// All of a search of the bridge's own, once it has ended.
    async fn rows_of(&self, sid: &str) -> Vec<Found> {
        loop {
            let mut says = {
                let mut st = self.st();
                let Some(s) = st.searches.get_mut(sid) else {
                    return Vec::new();
                };
                if s.ended.is_some() {
                    let s = st.searches.remove(sid);
                    return match s.map(|s| s.what) {
                        Some(For::Bridge(rows)) => rows,
                        _ => Vec::new(),
                    };
                }
                s.says.subscribe()
            };
            let _ = says.changed().await;
        }
    }

    /// The item that has this row's file and gets it from elsewhere now, with other bytes.
    fn elsewhere(&self, n: usize, r: &Remote) -> Option<String> {
        let one = std::slice::from_ref(r);
        let (h, i) = self.have_item(n, &r.source, &r.folder, one)?;
        let st = self.st();
        let (x, i) = (st.items.get(&h)?, *i.first()?);
        let same = x.files[i].copy.is_none() || same_bytes(&x.remote(i)?, r);
        (!same).then_some(h)
    }

    /// A song that is looked for without a file: this row's file. When there is an item with it already, that one is the owner's: nothing
    /// but its mode changes, and not when he paused it.
    async fn new_item(
        self: &Arc<Self>,
        (n, r): (usize, Remote),
        g: &Goal,
        limit: u64,
    ) -> Result<(String, usize), No> {
        let (who, shown) = (Asker::bridge(), (1, r.size));
        let row_of = r.clone();
        let what = What::File(r);
        let row = {
            let mut st = self.st();
            st.handles.give(&who, Thing { net: n, what }, self.ms())
        };
        let made = self.of_handles(&who, None, vec![row], shown).await;
        self.st().handles.forget_asker(&who);
        let (h, i, new) = made?;
        let i = *i.first().ok_or(No::new(404, "unknown"))?;
        let key = (h.clone(), i);
        // does it still go? And has nobody asked for this file before?
        let goes = |st: &State| {
            let x = st.items.get(&h)?;
            let f = x.files.get(i)?;
            // the owner may have bound it to something else since
            let is = f.copy.is_none() || x.remote(i).is_some_and(|now| same_bytes(&now, &row_of));
            let failed = st.live.get(&key).is_some_and(|l| l.failed.is_some());
            let goes = f.whole() || (!f.held && !failed && f.length <= limit);
            let first = f.mode == Mode::Stream && f.here() == 0;
            (g.stands(st, n) && is && goes).then_some(first)
        };
        let first = goes(&self.st());
        let noted = match self.holding(&h).filter(|_| first == Some(true)) {
            Some(t) => noted(on_disk(|| self.share.leave_new(&t, i as u32))),
            None => Ok(()),
        };
        let done = noted.is_ok() && {
            let mut st = self.st();
            let goes = goes(&st).is_some();
            let State { nets, items, .. } = &mut *st;
            let f = items.get_mut(&h).and_then(|x| x.files.get_mut(i));
            if let Some(f) = f.filter(|_| goes) {
                if new && f.want.is_none() {
                    f.want = Some(g.want.clone());
                }
                if f.mode == Mode::Stream {
                    f.mode = Mode::Warm;
                }
                // from now on it is looked for as this file, until it is whole
                if let Some((n, id)) = &g.looking {
                    let mut all = nets[*n].who.looking.iter_mut();
                    if let Some(l) = all.find(|l| l.id == *id) {
                        l.of = Some(key.clone());
                    }
                }
            }
            goes
        };
        if !done {
            if new {
                // unless somebody else has touched it since
                let _ = on_disk(|| self.forget_now(&h, None, |st| untouched(st, &h)));
            }
            return Err(No::new(409, "changed"));
        }
        self.save(&h, false);
        self.poke.notify_one();
        Ok(key)
    }

    // ---- what the owner keeps looking for ----

    pub fn looking(&self, n: usize) -> Value {
        let st = self.st();
        let all = st.nets[n].who.looking.iter().map(Looking::to_json);
        json!({ "items": all.collect::<Value>(), "max": LOOKING, "every": EVERY })
    }

    pub async fn look_for(
        self: &Arc<Self>,
        n: usize,
        of: Option<(String, usize)>,
        said: Option<Want>,
        limit: u64,
    ) -> Result<Value, No> {
        if !self.finds(n) {
            return Err(No::new(400, "no-search"));
        }
        self.may_search(n)?;
        if self.places.data.is_none() {
            return Err(No::new(409, "cache-off"));
        }
        if let Some((h, i)) = &of {
            let st = self.st();
            let f = st.items.get(h).and_then(|x| x.files.get(*i));
            if f.is_some_and(|f| f.mode == Mode::Stream && f.length > limit) {
                return Err(No::new(409, "too-large"));
            }
        }
        let want = self.wanted(of.as_ref(), said)?;
        let stops = self.st().seeks.stops;
        let _one = self.one[n].looking.lock().await;
        let new = Looking {
            id: random(),
            want,
            of,
            last: None,
            next: unix(),
        };
        let there = {
            let all = &mut self.st().nets[n].who.looking;
            // one without a file has one as soon as something was found
            let same = |l: &&Looking| l.want == new.want && (new.of.is_none() || l.of == new.of);
            let there = all.iter().find(same).map(Looking::to_json);
            if there.is_none() {
                if all.len() >= LOOKING {
                    return Err(No::new(409, "too-many"));
                }
                all.push(new.clone());
            }
            there
        };
        if there.is_none() && !self.saved(n).await {
            let all = &mut self.st().nets[n].who.looking;
            all.retain(|l| l.id != new.id);
            return Err(No::new(500, "not-saved"));
        }
        // only now: its own source is asked first, and another copy is taken once that one failed
        if let Some((h, i)) = &new.of {
            self.wanted_here(h, *i, limit, stops);
        }
        self.poke.notify_one();
        Ok(there.unwrap_or_else(|| new.to_json()))
    }

    /// Unless the owner stopped everything since the press, or bound it to a copy that is too large.
    fn wanted_here(&self, h: &str, i: usize, limit: u64, stops: u64) {
        {
            let mut st = self.st();
            let same = st.seeks.stops == stops;
            let f = st.items.get_mut(h).and_then(|x| x.files.get_mut(i));
            match f.filter(|f| same && f.mode == Mode::Stream && f.length <= limit) {
                Some(f) => f.mode = Mode::Warm,
                None => return,
            }
        }
        self.save(h, false);
    }

    /// At once in the memory; `Err`: it is still in the file.
    pub async fn look_no_more(self: &Arc<Self>, n: usize, id: &str) -> Result<(), No> {
        {
            let all = &mut self.st().nets[n].who.looking;
            let had = all.len();
            all.retain(|l| l.id != id);
            if all.len() == had {
                return Err(No::new(404, "unknown"));
            }
        }
        match self.saved(n).await {
            true => Ok(()),
            false => Err(No::new(500, "not-saved")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::driver::Login;
    use super::super::drivers::example::Example;
    use super::super::layer::{Places, Slot};
    use super::super::tests::*;
    use super::*;
    use crate::testnet::flac;
    use std::sync::atomic::Ordering;

    fn goal(k: &Kit, l: &Value, title: &str) -> Goal {
        let want =
            json!({ "artist": "Example Artist", "title": title, "duration": 10, "q": "full" });
        Goal {
            want: Want::parse(&want).unwrap(),
            of: None,
            looking: Some((0, l["id"].as_str().unwrap().into())),
            nets: vec![0],
            stops: k.net.st().seeks.stops,
        }
    }

    /// The bridge finds a song in an item that the owner has already.
    #[tokio::test]
    async fn an_item_of_the_owners_stays_as_he_left_it() {
        for what in [
            "paused",
            "failed",
            "bound",
            "stop all",
            "off the list",
            "free",
        ] {
            let k = Kit::on().await;
            k.beat.abort();
            let (h, _) = k.fetch(Mode::Warm).await;
            let want = json!({ "artist": "Example Artist", "title": "First", "duration": 10, "q": "full" });
            let l = k
                .net
                .look_for(0, None, Want::parse(&want), u64::MAX)
                .await
                .unwrap();
            let g = goal(&k, &l, "First");
            let r = k.net.st().items[&h].remote(0).unwrap();
            match what {
                "paused" => k.net.hold(&h, Some(0), true).unwrap(),
                "failed" => {
                    let mut st = k.net.st();
                    let l = st.live.get_mut(&(h.clone(), 0)).unwrap();
                    l.fail("gone", 0);
                }
                "bound" => {
                    // whatever the owner chose, and all of it is here
                    let mut st = k.net.st();
                    let x = st.items.get_mut(&h).unwrap();
                    let mut other = r.clone();
                    (other.source, other.size) = ("example-other".into(), 500);
                    x.bind(0, "example", other);
                    x.files[0].have.add(0, 500);
                    x.files[0].checked = true;
                }
                "stop all" => k.net.hold_all(true),
                "off the list" => {
                    let id = l["id"].as_str().unwrap();
                    k.net.look_no_more(0, id).await.unwrap();
                }
                _ => {}
            }
            let before = k.net.st().items[&h].clone();
            assert_eq!(k.net.elsewhere(0, &r).is_some(), what == "bound");
            let done = k.net.new_item((0, r), &g, u64::MAX).await;
            assert_eq!(k.net.st().items.get(&h), Some(&before), "{what}");
            let st = k.net.st();
            let failed = st.live[&(h.clone(), 0)].failed;
            assert_eq!(failed, (what == "failed").then_some("gone"));
            let of = st.nets[0].who.looking.first().map(|l| l.of.clone());
            if what == "free" {
                assert_eq!(done, Ok((h.clone(), 0)));
                assert_eq!(of, Some(Some((h, 0))));
            } else {
                assert_eq!(done.unwrap_err().1, "changed", "{what}");
                assert_eq!(of, (what != "off the list").then_some(None), "{what}");
            }
        }
    }

    /// What was there already is known by the one place that puts an item in, however long the question before it took.
    #[tokio::test]
    async fn only_the_call_that_made_an_item_says_so() {
        let k = Kit::on().await;
        let r = k.find("01 first").await;
        let row = r["items"][0]["file"].as_str().unwrap().to_string();
        let size = r["items"][0]["size"].as_u64().unwrap();
        let make = || {
            let me = Asker::default();
            let (net, row) = (k.net.clone(), row.clone());
            async move { net.of_handles(&me, None, vec![row], (1, size)).await }
        };
        let (h, i, new) = make().await.unwrap();
        assert!(new && untouched(&k.net.st(), &h));
        k.net.hold_all(true);
        assert!(untouched(&k.net.st(), &h), "nothing of it was paused");
        // the owner opens it, only to play
        assert_eq!(make().await, Ok((h.clone(), i, false)));
        assert!(!untouched(&k.net.st(), &h));
        let no = k.net.forget_now(&h, None, |st| untouched(st, &h));
        assert_eq!(no.unwrap_err().1, "changed");
        assert!(k.net.st().items.contains_key(&h));
    }

    /// The press took a while to be written, and something else came first.
    #[tokio::test]
    async fn a_press_that_was_overtaken_fetches_nothing() {
        let k = Kit::on().await;
        k.beat.abort();
        let (h, _) = k.fetch(Mode::Stream).await;
        let mode = || k.net.st().items[&h].files[0].mode;
        let stops = k.net.st().seeks.stops;
        k.net.wanted_here(&h, 0, 1, stops);
        assert_eq!(mode(), Mode::Stream, "too large");
        k.net.hold_all(true);
        k.net.wanted_here(&h, 0, u64::MAX, stops);
        assert_eq!(mode(), Mode::Stream, "stopped");
        k.net.wanted_here(&h, 0, u64::MAX, stops + 1);
        assert_eq!(mode(), Mode::Warm);
    }

    /// What was searched for as a played file is not searched for again as one on the list.
    #[tokio::test]
    async fn one_search_an_hour_for_a_file_on_the_list_too() {
        let k = Kit::on().await;
        k.beat.abort();
        let (h, _) = k.fetch(Mode::Warm).await;
        let want =
            json!({ "artist": "Example Artist", "title": "First", "duration": 10, "q": "full" });
        let of = Some((h.clone(), 0));
        let l = k.net.look_for(0, of, Want::parse(&want), u64::MAX);
        l.await.unwrap();
        let r = k.net.read(&h, 0, 0, true).unwrap();
        let due = || k.net.st().nets[0].who.looking[0].due(unix());
        assert!(due());
        {
            let mut st = k.net.st();
            let l = st.live.get_mut(&(h.clone(), 0)).unwrap();
            l.fail("gone", 0);
            l.sought = None;
        }
        let watched = |_: &str, _| false;
        let around = Around {
            starved: false,
            quiet: false,
            limit: u64::MAX,
            watched: &watched,
            own: &Default::default,
        };
        k.net.seek(&mut k.net.st(), true, &around);
        assert!(k.net.st().seeks.run.is_some() && !due());
        drop(r);
    }

    /// A network that says when it may be asked again.
    #[tokio::test]
    async fn what_nobody_pressed_for_waits_until_the_network_may_be_asked() {
        let mut k = Kit::on().await;
        k.beat.abort();
        k.net.stop();
        let driver = Example::new(k.fake.addr);
        let slot = Slot {
            driver: driver.clone(),
            login: Some(Login::new("example-owner", "example-word")),
        };
        let places = Places {
            cache: k.dir.join("cache"),
            keep: k.dir.join("keep"),
            data: Some(k.dir.join("data")),
        };
        driver.rests.store(true, Ordering::Relaxed);
        k.net = Net::new(vec![slot], k.gate.clone(), places).searchable();
        k.beat = beating(&k.net, &k.starved);
        k.net.turn(0, true);
        k.state("ready").await;
        let want =
            json!({ "artist": "Example Artist", "title": "First", "duration": 10, "q": "full" });
        let l = k.net.look_for(0, None, Want::parse(&want), u64::MAX);
        l.await.unwrap();
        // the owner's own search does not wait
        k.find("first").await;
        some().await;
        let itself = || {
            let all = k.fake.asked.lock().unwrap();
            let all = all.iter().filter(|v| v["do"] == "search");
            all.map(|v| v["itself"] == true).collect::<Vec<_>>()
        };
        assert_eq!(itself(), [false]);
        assert!(k.net.st().nets[0].who.looking[0].due(unix()), "not lost");
        driver.rests.store(false, Ordering::Relaxed);
        until("searched", || itself() == [false, true]).await;
    }

    /// A copy that was just bound and waits, and a file that is only played: neither has failed.
    #[tokio::test]
    async fn only_what_failed_is_given_up_for_a_song_that_is_looked_for() {
        for (what, moves) in [
            ("waits", false),
            ("stream", false),
            ("failed", true),
            ("failed with something here", false),
            ("failed, then bound", false),
        ] {
            let k = Kit::on().await;
            k.beat.abort();
            let (h, _) = k.fetch(Mode::Warm).await;
            let want = json!({ "artist": "Example Artist", "title": "First", "duration": 10, "q": "full" });
            let of = Some((h.clone(), 0));
            let l = k.net.look_for(0, of.clone(), Want::parse(&want), u64::MAX);
            let mut g = goal(&k, &l.await.unwrap(), "First");
            g.of = of;
            let mut to = k.net.st().items[&h].remote(0).unwrap();
            (to.source, to.size) = ("example-friend".into(), 500);
            if what == "stream" {
                k.net.set_mode(&h, Some(0), Mode::Stream, 0).unwrap();
            }
            if what.starts_with("failed") {
                let mut st = k.net.st();
                let key = (h.clone(), 0);
                st.live.entry(key).or_default().fail("offline", 0);
                if what.contains("something") {
                    st.items.get_mut(&h).unwrap().files[0].have.add(0, 100);
                }
            }
            if what.ends_with("bound") {
                to.source = "example-other".into();
                let to = (0, to.clone());
                k.net.bind(&h, 0, to, u64::MAX, By::Owner).unwrap();
            }
            to.source = "example-friend".into();
            let r = k.net.bind(&h, 0, (0, to), u64::MAX, By::Itself(&g));
            assert_eq!(
                r.map_err(|e| e.1).err(),
                (!moves).then_some("changed"),
                "{what}"
            );
        }
    }

    /// The owner takes it off the list, or stops everything, while it is still searched for.
    #[tokio::test]
    async fn what_is_found_too_late_begins_nothing() {
        for what in ["found", "off the list", "stop all"] {
            let k = Kit::on().await;
            k.beat.abort();
            k.fake
                .share("example-friend", "Example Artist", "Song.flac", flac(MB, 5));
            let want =
                json!({ "artist": "Example Artist", "title": "Song", "duration": 10, "q": "full" });
            let want = Want::parse(&want).unwrap();
            let l = k
                .net
                .look_for(0, None, Some(want.clone()), u64::MAX)
                .await
                .unwrap();
            let id = l["id"].as_str().unwrap().to_string();
            let g = Goal {
                want,
                of: None,
                looking: Some((0, id.clone())),
                nets: vec![0],
                stops: k.net.st().seeks.stops,
            };
            let to = k.net.best(&g).await.unwrap();
            match what {
                "stop all" => k.net.hold_all(true),
                "off the list" => k.net.look_no_more(0, &id).await.unwrap(),
                _ => {}
            }
            let r = k.net.new_item(to, &g, u64::MAX).await;
            if what == "found" {
                assert_eq!(k.file(&r.unwrap().0, 0)["mode"], "warm");
                continue;
            }
            assert_eq!(r.unwrap_err().1, "changed", "{what}");
            assert!(k.net.st().items.is_empty(), "{what}: no item stays");
        }
    }
}
