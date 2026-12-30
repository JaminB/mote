// Another copy of a file: finding one, binding the file to it, and looking for a song again and again. What fits is decided in
// `again.rs`. The bytes of two people never stand in one part: it is thrown away first, unless a check value says they are the same.

use super::again::{fit, quality, same_bytes, too_large, Fit, Looking, Want, EVERY, LOOKING};
use super::driver::Found;
use super::facts::{alike, largest, sound, Can, Kind};
use super::handles::{random, Asker, Thing, What};
use super::item;
use super::layer::{fresh, on_disk, unix, Around, Live, Net, No, State};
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
    /// The owner has neither taken it off the list since, nor stopped everything.
    fn stands(&self, st: &State) -> bool {
        self.looking.as_ref().is_none_or(|(n, id)| {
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

/// Are the bytes that are here given up? One that is only played is tried again by nobody.
fn given_up(f: &item::File, l: &Live) -> bool {
    f.have.sum() == 0 || f.mode == Mode::Stream || l.failed.is_some() || l.tries >= PATIENCE
}

/// Is it time for another copy? Only the owner's press gave it a `want`.
fn stuck(f: &item::File, l: &Live) -> bool {
    let theirs = !matches!(l.why, "" | "disk" | "limit" | "gate");
    let most = if f.have.sum() == 0 { 1 } else { PATIENCE };
    let wanted = f.mode != Mode::Stream || l.played();
    let failed = l.failed.is_some() || l.tries >= most;
    f.want.is_some() && wanted && theirs && failed && idle(f, l)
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
        let want = self.wanted(of.as_ref(), said)?;
        let known = of.and_then(|(h, i)| self.st().items.get(&h)?.remote(i));
        let (mut all, mut no) = (Vec::new(), None);
        for n in (0..self.count()).filter(|n| self.finds(*n)) {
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
        let (mark, old, same) = {
            let mut st = self.st();
            let word = self.word(&st, n);
            if word != "ready" {
                return Err(No::new(409, word));
            }
            if matches!(&by, By::Itself(g) if !g.stands(&st)) {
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
            if same {
                // what is here stays, and whoever reads goes on
                l.stop();
            } else {
                l.end();
                item.files[i].clear();
                (l.part, l.unsaid, l.copy) = (fresh(), 1, fresh());
            }
            // nothing is fetched until it is bound
            l.clearing += 1;
            l.tell();
            (l.copy, old, same)
        };
        {
            let gone = same
                || match std::fs::remove_file(self.part(h, i)) {
                    Err(e) => e.kind() == std::io::ErrorKind::NotFound,
                    Ok(()) => true,
                };
            let along = self.left_out_goes_along(h, i, (&old.0, &old.1), (facts.id, &to));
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
                item.bind(i, facts.id, to);
                if !same {
                    // whoever began to read meanwhile was told the old length
                    l.copy = fresh();
                }
            }
            l.tell();
            along?;
        }
        self.write(h, false);
        self.poke.notify_one();
        Ok(())
    }

    /// The one place for it: a file, or an artist, that the owner left out of sharing under the old copy's names must stay left out
    /// under the new one's. Nothing is shared yet; with `share.rs` (#403) it is done here, before the file is bound and before anything
    /// of the new copy is asked for. `Err`: it could not be written down, and the file stays with the old copy.
    fn left_out_goes_along(
        &self,
        _h: &str,
        _i: usize,
        _old: (&str, &Remote),
        _new: (&str, &Remote),
    ) -> Result<(), No> {
        Ok(())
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
            .filter(|n| self.finds(*n) && ready(st, *n))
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
            // paused, on its way just now, or here and not yet looked at: later
            let free = |l: &Looking| {
                l.of.as_ref().is_none_or(|k| {
                    let f = st.items.get(&k.0).and_then(|x| x.files.get(k.1));
                    f.is_some_and(|f| {
                        let l = st.live.get(k);
                        !f.held && !f.full() && l.is_none_or(|l| idle(f, l) && given_up(f, l))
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
        let done = {
            let mut st = self.st();
            // the owner may have bound it to something else since
            let is = |x: &item::Item| {
                let copy = x.files.get(i).is_some_and(|f| f.copy.is_some());
                !copy || x.remote(i).is_some_and(|now| same_bytes(&now, &row_of))
            };
            let stands = g.stands(&st) && st.items.get(&h).is_some_and(is);
            let State {
                nets, items, live, ..
            } = &mut *st;
            let f = items.get_mut(&h).and_then(|x| x.files.get_mut(i));
            let f = f.ok_or(No::new(404, "unknown"))?;
            let failed = live.get(&key).is_some_and(|l| l.failed.is_some());
            let goes = f.whole() || (!f.held && !failed && f.length <= limit);
            if stands && goes {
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
            stands && goes
        };
        if !done {
            // nobody but this call has touched it yet
            if new && self.untouched(&h) {
                let _ = self.forget(&h, None);
            }
            return Err(No::new(409, "changed"));
        }
        self.save(&h, false);
        self.poke.notify_one();
        Ok(key)
    }

    fn untouched(&self, h: &str) -> bool {
        let st = self.st();
        let unread = st
            .live
            .iter()
            .filter(|(k, _)| k.0 == h)
            .all(|(_, l)| !l.read_or_fetched());
        let plain = |f: &item::File| f.mode == Mode::Stream && f.want.is_none() && f.here() == 0;
        unread && st.items.get(h).is_some_and(|x| x.files.iter().all(plain))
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
    ) -> Result<Value, No> {
        if !self.finds(n) {
            return Err(No::new(400, "no-search"));
        }
        if self.places.data.is_none() {
            return Err(No::new(409, "cache-off"));
        }
        let want = self.wanted(of.as_ref(), said)?;
        let new = Looking {
            id: random(),
            want,
            of,
            last: None,
            next: unix(),
        };
        {
            let all = &mut self.st().nets[n].who.looking;
            // one without a file has one as soon as something was found
            let same = |l: &&Looking| l.want == new.want && (new.of.is_none() || l.of == new.of);
            if let Some(l) = all.iter().find(same) {
                return Ok(l.to_json());
            }
            if all.len() >= LOOKING {
                return Err(No::new(409, "too-many"));
            }
            all.push(new.clone());
        }
        if !self.saved(n).await {
            let all = &mut self.st().nets[n].who.looking;
            all.retain(|l| l.id != new.id);
            return Err(No::new(500, "not-saved"));
        }
        self.poke.notify_one();
        Ok(new.to_json())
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
    use super::super::tests::*;
    use super::*;
    use crate::testnet::flac;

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
            let l = k.net.look_for(0, None, Want::parse(&want)).await.unwrap();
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
        assert!(new && k.net.untouched(&h));
        assert_eq!(make().await, Ok((h.clone(), i, false)));
        k.net.set_mode(&h, Some(0), Mode::Warm, u64::MAX).unwrap();
        assert!(!k.net.untouched(&h), "somebody wants it");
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
            let l = k.net.look_for(0, None, Some(want.clone())).await.unwrap();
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
