//! Carries out what the book of requests says (`wants.rs`, #280): the one place that turns what another Mote asked for
//! into a torrent. It hands the engine the 20 bytes of the hash and nothing else from a request: no name, tracker or
//! address. It never keeps a file, never touches one the owner keeps or holds, and never takes a torrent away that was
//! here before.
//!
//! The book is saved before anything is done, and again after a torrent was added, for its last use moved
//! (`Wants::settle`). While nothing may run here (`held`) nothing is asked of any peer or tracker, and nothing starts.

use super::*;
use crate::{
    cache::{alone_have, clear_lone_pieces, pick_for_disk, shared_bytes, Asked, Go, DISK_MARGIN},
    want_host::{Freed, Host, Round},
    wants::{Details, Known, Line, Next, Rid, Room, State, Undo, Want, Why},
};

/// How long after one failed look for file details the next one begins at the earliest.
const LOOK_PAUSE: std::time::Duration = std::time::Duration::from_secs(10);

/// Nothing another Mote asked for may run now: all is stopped, the way out is shut, somebody watches something
/// that is not whole yet, or a download of the owner's own gets something. The asker hears one word for all of them.
fn held(app: &App) -> bool {
    app.stopped() || app.level.borrow().asked_waits()
}

// ---- what the store and the routes tell the book ----

fn id_of(hx: &str) -> Option<Id20> {
    Id20::from_str(hx).ok()
}

/// The owner made these files his own (`None`: all of the torrent).
pub fn taken_over(app: &App, hx: &str, files: Option<&[usize]>) {
    let (Some(host), Some(id)) = (&app.wants, id_of(hx)) else {
        return;
    };
    let files: Option<Vec<u32>> = files.map(|f| f.iter().map(|i| *i as u32).collect());
    let ours = |w: &crate::wants::Wants| match &files {
        Some(f) => f.iter().any(|f| w.marked(&id, Some(*f))),
        None => w.marked(&id, None),
    };
    if host.read(ours) {
        host.must(&app.store, |w| w.taken_over(&id, files.as_deref()));
    }
}

/// The owner set these files back to `stream`.
pub(super) fn stopped(app: &App, hx: &str, files: &[usize]) {
    let (Some(host), Some(id)) = (&app.wants, id_of(hx)) else {
        return;
    };
    let files: Vec<u32> = files.iter().map(|i| *i as u32).collect();
    if host.read(|w| files.iter().any(|f| w.marked(&id, Some(*f)))) {
        host.must(&app.store, |w| w.owner_stopped(&id, &files));
    }
}

/// For the owner's page: which files a request made warm, and the names of whom it was for. `None`: nothing here was
/// asked for.
pub(super) fn asked_view(app: &App, hx: &str) -> Option<(Vec<u32>, Value)> {
    let (host, id) = (app.wants.as_ref()?, id_of(hx)?);
    let (who, files) = host.read(|w| {
        let (who, _) = w.asked_by(&id)?;
        Some((who, w.warm_files(&id)))
    })?;
    let names = crate::want_host::names(app);
    let who: Vec<&String> = who.iter().filter_map(|p| names.get(p)).collect();
    Some((files, json!(who)))
}

/// The owner plays a file.
pub fn played(app: &App, hx: &str, file: usize) {
    taken_over(app, hx, Some(&[file]));
    his(app, hx, &[file]);
}

/// The owner plays or keeps these files. Only then may others have what was fetched for another Mote (`Origin::asked`): to warm it, or
/// to add its torrent, is not enough.
pub(super) fn his(app: &App, hx: &str, files: &[usize]) {
    let gone = {
        let mut idx = app.store.index.lock().unwrap();
        let Some(o) = idx.torrents.get_mut(hx).and_then(|e| e.origin.as_mut()) else {
            return;
        };
        let was = o.asked.len() + o.before.len();
        let others = |i: &u32| !files.contains(&(*i as usize));
        o.asked.retain(others);
        o.before.retain(others);
        o.asked.len() + o.before.len() < was
    };
    if gone {
        app.store.mark_dirty();
    }
}

/// Writes what the book has marked as asked for into the index, where it stays until `his`. Before a file is fetched for a request,
/// and at a start before the book is settled, which in doubt says that something is the owner's.
pub fn note(app: &App, host: &Host, ids: impl IntoIterator<Item = Id20>) {
    let mut new = false;
    for id in ids {
        let hx = hex(id);
        let n = app.store.entry(&hx).map_or(0, |e| e.files.len() as u32);
        // read first: whoever has the book's lock may ask for the index's
        let all = host.read(|w| {
            let of = (0..n).filter(|i| w.marked(&id, Some(*i)));
            of.collect::<Vec<_>>()
        });
        let mut idx = app.store.index.lock().unwrap();
        let Some(e) = idx.torrents.get_mut(&hx).filter(|_| !all.is_empty()) else {
            continue;
        };
        // also for one without a record: what is known of it now, the owner's word does not undo
        e.tell(None);
        if let Some(o) = &mut e.origin {
            let was = o.asked.len();
            o.asked.extend(all);
            new |= o.asked.len() > was;
        }
    }
    if new {
        app.store.mark_dirty();
    }
}

/// The data of a torrent is gone.
pub(super) fn cleared(app: &App, id: Id20) {
    let Some(host) = &app.wants else { return };
    if host.read(|w| w.hashes().contains(&id.0)) {
        host.must(&app.store, |w| w.cleared(&id));
        host.wake.notify_one();
    }
}

pub(super) fn warm_files(app: &App, id: &Id20) -> Vec<u32> {
    let host = app.wants.as_ref();
    host.map(|h| h.read(|w| w.warm_files(id)))
        .unwrap_or_default()
}

pub(super) fn now_asked(app: &App) -> HashMap<Id20, Asked> {
    let host = app.wants.as_ref();
    host.map(|h| h.read(|w| w.asked_now())).unwrap_or_default()
}

/// The torrents in which files of the owner's own are being fetched (warm, or to be kept), and the bytes they got.
/// Not one he paused, and nothing while no other Mote asked for anything.
pub(super) fn his_downloads(app: &App) -> Vec<([u8; 20], u64)> {
    if app.wants.as_ref().is_none_or(|h| h.read(|w| w.is_empty())) {
        return vec![];
    }
    let alive = page_alive(app);
    let all: Vec<Handle> = app
        .session
        .with_torrents(|it| it.map(|(_, h)| h.clone()).collect());
    let his = |h: Handle| {
        let id = h.info_hash();
        let e = app.store.entry(&hex(id))?;
        let ours = warm_files(app, &id);
        let have = file_bytes(&app.session, &h);
        let open: Vec<usize> = facts(app, id, &have, &e, alive)
            .iter()
            .enumerate()
            .filter(|(i, f)| downloads::to_park(f) && !ours.contains(&(*i as u32)))
            .map(|(i, _)| i)
            .collect();
        let got = match ours.is_empty() {
            true => app.store.fetched(&h),
            // what came for the others is not his
            false => open.iter().filter_map(|i| have.get(*i)).sum(),
        };
        (!open.is_empty()).then_some((id.0, got))
    };
    all.into_iter().filter_map(his).collect()
}

/// What is here of each file, a kept one whole. `None`: the engine does not know now.
fn have_now(app: &App, id: Id20, e: &TorrentEntry) -> Option<Vec<u64>> {
    let h = app.session.get(TorrentIdOrHash::Hash(id));
    let fp = h.as_ref().map(|h| file_bytes(&app.session, h));
    let fp = fp.unwrap_or_default();
    if fp.is_empty() && (h.is_some() || e.cached) {
        return None;
    }
    let of = |(i, f): (usize, &FileEntry)| match app.store.kept_path(f) {
        Some(_) => f.length,
        None => fp.get(i).copied().unwrap_or(0),
    };
    Some(e.files.iter().enumerate().map(of).collect())
}

/// What this bridge knows of a torrent that a pair asks for.
pub fn known(app: &App, w: &Want) -> Known {
    let hx = hex(w.hash);
    let Some(e) = app.store.entry(&hx) else {
        return Known::default();
    };
    let have = have_now(app, w.hash, &e).unwrap_or_default();
    let picked: Vec<usize> = match &w.files {
        Some(f) => f.iter().map(|f| *f as usize).collect(),
        None => (0..e.files.len()).collect(),
    };
    let there = |i: &usize| {
        let f = e.files.get(*i);
        f.is_some_and(|f| have.get(*i).is_some_and(|b| *b >= f.length))
    };
    let len = |i: &usize| e.files.get(*i).map_or(0, |f| f.length);
    Known {
        private: (in_session(app, w.hash) || app.store.has_info(&hx))
            && app.store.private_of(&app.session, w.hash),
        whole: !picked.is_empty() && picked.iter().all(there),
        name: Some(e.name.clone()),
        total: Some(picked.iter().map(len).sum()),
    }
}

/// Why a torrent of this bridge is not named to another Mote, or `None`. One in the index with trackers of its own that
/// is not loaded and whose info file is missing may be private: nobody here can tell.
pub fn stays_here(app: &App, w: &Want) -> Option<&'static str> {
    if known(app, w).private {
        return Some("private");
    }
    let hx = hex(w.hash);
    let e = app.store.entry(&hx)?;
    let told = in_session(app, w.hash) || app.store.has_info(&hx);
    (!told && !e.trackers.is_empty()).then_some("maybe private")
}

// ---- the runner ----

/// Every 2 s, and when a request came.
pub async fn run(app: Arc<App>) {
    let Some(host) = app.wants.clone() else {
        return;
    };
    let mut t = tokio::time::interval(std::time::Duration::from_secs(2));
    t.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = t.tick() => {}
            _ = host.wake.notified() => {}
        }
        for l in step(&app, &host).await {
            if let Some(on) = host.look_begins(l.rid) {
                let (app, host) = (app.clone(), host.clone());
                tokio::spawn(async move {
                    find(&app, &host, &l).await;
                    drop(on);
                    host.wake.notify_one();
                });
            }
        }
    }
}

/// One turn. -> the lines whose file details are to be found
pub(super) async fn step(app: &App, host: &Host) -> Vec<Line> {
    let idle = host.read(|w| w.is_empty());
    if let (Some(s), true) = (&app.space, !idle || host.round.lock().unwrap().is_some()) {
        s.refresh(std::time::Instant::now());
        disk_says(app, host);
    }
    if idle {
        host.save_due(&app.store);
        return vec![];
    }
    let held = held(app);
    let looks = |w: &crate::wants::Wants, rid: &Rid| {
        let l = w.line(rid);
        l.is_some_and(|l| matches!(l.state, State::Details(_)))
    };
    let of = |s: &mut HashMap<Rid, _>| host.read(|w| s.retain(|rid, _| looks(w, rid)));
    of(&mut host.spent.lock().unwrap());
    {
        let _g = app.store.ops.lock().await;
        if app.store.exiting() {
            return vec![];
        }
        let paused = measure(app, host);
        host.pass(|w| {
            w.tick(now(), held, &paused);
            if !held {
                w.give_way();
            }
        });
        carry_out(app, host).await;
        if !held {
            warm(app, host).await;
        }
        room_on_disk(app, host).await;
        host.save_due(&app.store);
    }
    if held {
        return vec![];
    }
    for rid in host.read(|w| w.next_to_start(false)) {
        let indexed = |h: &Id20| app.store.entry(&hex(*h)).is_some();
        let done = host.change(&app.store, |w| {
            let here = w.line(&rid).is_some_and(|l| indexed(&l.hash));
            Ok::<_, ()>(w.start(&rid, here))
        });
        if done.is_err() {
            break; // not saved: nothing starts
        }
    }
    host.read(|w| w.looking())
}

/// Tells the book how much is here. -> the torrents in which the owner holds a file that a request wants
fn measure(app: &App, host: &Host) -> HashSet<Id20> {
    let mut paused = HashSet::new();
    let coming: HashMap<Id20, Vec<u32>> = host.read(|w| w.to_warm()).into_iter().collect();
    for h in host.read(|w| w.hashes()) {
        let id = Id20::new(h);
        let Some(e) = app.store.entry(&hex(id)) else {
            continue;
        };
        let have = have_now(app, id, &e);
        let open = |f: &u32| {
            let i = *f as usize;
            let on = e.files.get(i).is_some_and(|f| f.held);
            on && have
                .as_ref()
                .is_none_or(|h| h.get(i) < Some(&e.files[i].length))
        };
        if coming.get(&id).is_some_and(|f| f.iter().any(open)) {
            paused.insert(id);
        }
        if let Some(have) = have {
            host.pass(|w| w.measured(&id, &have));
        }
    }
    paused
}

/// Undoes what the book says is to be undone, saved first. What cannot be done now stays for the next turn.
/// On a full disk the book may not be saved: asked files in a torrent of the owner's go all the same, since after a
/// crash their marks are still there, and only say of too much that it was asked for.
async fn carry_out(app: &App, host: &Host) {
    let all: Vec<Id20> = host.read(|w| w.pending().iter().map(|u| u.hash).collect());
    let saved = all.is_empty() || host.save(&app.store);
    for id in all {
        if app.store.exiting() {
            return;
        }
        // as it is now: the owner may have made it his while another one was undone
        let Some(u) = host.read(|w| w.pending_of(&id)) else {
            continue;
        };
        if (saved || !u.remove)
            && !app.store.saves.begun(u.hash)
            && !app.store.any_readers(u.hash)
            && !sending(app, &hex(u.hash))
            && undo(app, host, &u).await
        {
            host.must(&app.store, |w| w.undone(&u));
        }
    }
}

async fn undo(app: &App, host: &Host, u: &Undo) -> bool {
    let (id, hx) = (u.hash, hex(u.hash));
    let Some(e) = app.store.entry(&hx) else {
        return true;
    };
    let kept = |i: usize| {
        let f = e.files.get(i);
        f.is_some_and(|f| f.mode == Mode::Keep || f.kept.is_some())
    };
    let his: Vec<u32> = (0..e.files.len() as u32)
        .filter(|i| kept(*i as usize))
        .collect();
    if u.remove {
        if !his.is_empty() {
            // no request keeps anything
            host.must(&app.store, |w| w.taken_over(&id, Some(&his)));
            return false;
        }
        logln!("Asked downloads: taking {hx} away again");
        let done = drop_cache_locked(app, &hx).await;
        return match done.and_then(|()| forget_entry(app, &hx)) {
            Ok(()) => true,
            Err(e) => {
                elogln!("cache: removing {hx}: {}", e.logged());
                false
            }
        };
    }
    let clear: Vec<u32> = u
        .clear
        .iter()
        .copied()
        .filter(|f| !his.contains(f))
        .collect();
    let back: Vec<usize> = {
        let mut idx = app.store.index.lock().unwrap();
        let Some(t) = idx.torrents.get_mut(&hx) else {
            return true;
        };
        let of = u.back.iter().chain(&clear).map(|f| *f as usize);
        let of = of.filter(|i| {
            let f = t.files.get(*i);
            f.is_some_and(|f| f.mode == Mode::Warm && f.kept.is_none())
        });
        of.collect::<Vec<_>>()
            .into_iter()
            .inspect(|i| t.files[*i].mode = Mode::Stream)
            .collect()
    };
    if !back.is_empty() {
        app.store.clear_holds(&hx, &back); // a hold on that download, which is no more
        app.store.mark_dirty();
    }
    if !clear.is_empty() {
        let Some(left) = clear_files(app, host, id, &clear).await else {
            return false;
        };
        if !left.is_empty() {
            logln!("Asked downloads: some files of {hx} cannot be cleared alone here; they stay");
            host.must(&app.store, |w| w.stays(&id, &left));
        }
    }
    apply(app, id).await;
    true
}

/// The cache wants room: what was asked for in a torrent of the owner's goes.
pub(super) async fn clear_part(app: &App, hx: &str) {
    if let (Some(host), Some(id)) = (&app.wants, id_of(hx)) {
        host.must(&app.store, |w| w.clear_asked(&id));
        carry_out(app, host).await;
    }
}

/// The data of these files goes, but for the pieces that another file has a part of (`cache::clear_lone_pieces`). Its
/// pieces are taken from what the engine knows first, then from the disk. -> the files that stay after all, since this
/// disk cannot cut them; `None`: not now
async fn clear_files(app: &App, host: &Host, id: Id20, files: &[u32]) -> Option<Vec<u32>> {
    let hx = hex(id);
    let h = match ensure_loaded(app, &hx, true, vec![]).await {
        Ok(h) if run_of(&h).settled() => h,
        Ok(_) => return None, // being checked
        Err(e) => {
            elogln!("cache: clearing files of {hx}: {}", e.logged());
            return None;
        }
    };
    let geo = geo_of(&h).ok()?;
    let rels = h.with_metadata(|m| {
        let of = m.file_infos.iter();
        of.map(|f| f.relative_filename.clone()).collect::<Vec<_>>()
    });
    let rels = rels.ok()?;
    drop(h);
    let dir = app.store.torrent_dir(&hx);
    let of = files.iter().map(|f| {
        let rel = rels.get(*f as usize)?;
        Some((*f, join_inside(&dir, rel)?))
    });
    let paths: HashMap<u32, PathBuf> = of.flatten().collect();
    let layout = (geo.piece, geo.total, geo.offsets.clone());
    let all = files.to_vec();
    let plan = move || plan_cuts(&layout, &all, &paths, hole::can);
    let cuts = tokio::task::spawn_blocking(plan).await.ok()?;
    let goes: Vec<u32> = cuts.iter().map(|c| c.0).collect();
    let stay = |not: &[u32]| {
        let f = files.iter().filter(|f| !not.contains(f));
        f.copied().collect::<Vec<_>>()
    };
    if goes.is_empty() {
        return Some(files.to_vec());
    }
    // the owner may have taken it over while it was loaded
    let now = host.read(|w| w.pending_of(&id));
    if app.store.any_readers(id) || !now.is_some_and(|u| goes.iter().all(|f| u.clear.contains(f))) {
        return None;
    }
    let mut out = take_out(&app.session, &app.store, id, Resume::Keep).await;
    let Some(have) = out.resume.as_mut() else {
        let _ = out.load(app).await; // its pieces are not known: checked again, then cleared
        return None;
    };
    clear_lone_pieces(have, geo.piece, geo.total, &geo.offsets, &goes);
    // on the disk before their data goes, or a crash between would leave pieces that are claimed and not there
    if let Err(e) = put_resume_off(&app.store.dirs.engine, &hx, have).await {
        elogln!("cache: resume data of {hx}: {e}");
        // a full disk, perhaps, and then this is what helps: with no such file a crash means that all is checked
        remove_resume_files(&app.store.dirs.engine, &hx);
        if resume_path(&app.store.dirs.engine, &hx).exists() {
            let _ = out.load(app).await;
            return None;
        }
    }
    let cut = tokio::task::spawn_blocking(move || {
        let mut bad = Vec::new();
        for (f, c) in cuts {
            if let Some(Err(e)) = c.map(|(p, c)| cut_file(&p, c)) {
                bad.push((f, e.kind())); // the others still go
            }
        }
        bad
    });
    let bad = match cut.await {
        Ok(bad) => bad,
        Err(_) => goes
            .iter()
            .map(|f| (*f, std::io::ErrorKind::Other))
            .collect(),
    };
    if !bad.is_empty() {
        // nobody knows what is there now: every piece is checked
        elogln!(
            "cache: clearing files of {hx}: {:?}; checking it again",
            bad[0].1
        );
        remove_resume_files(&app.store.dirs.engine, &hx);
        out.resume = None;
    }
    let done: Vec<u32> = goes
        .into_iter()
        .filter(|f| !bad.iter().any(|(b, _)| b == f))
        .collect();
    let idx: Vec<usize> = done.iter().map(|f| *f as usize).collect();
    app.store.unwatch(&hx, &idx);
    if let Err(e) = out.load(app).await {
        elogln!("cache: loading {hx} again: {}", e.logged());
    }
    Some(stay(&done))
}

/// A file that goes, and where it is and what of it (`cut_of`); `None`: there is nothing to cut.
type Cut = (u32, Option<(PathBuf, (u64, u64))>);

/// Which of `files` can go, and what of each. One whose end stays needs a hole: where the disk can make none (`hole`)
/// the file stays, and with it the pieces it shares with another that goes. `layout`: the length of a piece and of
/// the torrent, and every file's (offset, length).
fn plan_cuts(
    layout: &(u64, u64, Vec<(u64, u64)>),
    files: &[u32],
    paths: &HashMap<u32, PathBuf>,
    hole: impl Fn(&Path) -> bool,
) -> Vec<Cut> {
    let (piece, total, at) = layout;
    let mut goes = files.to_vec();
    loop {
        let gone = clear_lone_pieces(&mut [], *piece, *total, at, &goes);
        let cut = |f: &u32| {
            let (&(off, len), p) = (at.get(*f as usize)?, paths.get(f)?);
            Some((p.clone(), cut_of(&gone, off, len)?))
        };
        let cuts: Vec<Cut> = goes.iter().map(|f| (*f, cut(f))).collect();
        let ok = |c: &Cut| {
            let c = c.1.as_ref();
            c.is_none_or(|(p, (_, rest))| *rest == u64::MAX || hole(p))
        };
        goes = cuts.iter().filter(|c| ok(c)).map(|c| c.0).collect();
        if goes.len() == cuts.len() {
            return cuts;
        }
    }
}

/// What stays of a file at its two ends: (bytes of its start, where the rest begins), its length for no rest.
/// `gone`: byte ranges of the torrent. `None`: nothing of it goes.
fn cut_of(gone: &[(u64, u64)], off: u64, len: u64) -> Option<(u64, u64)> {
    let end = off.saturating_add(len);
    let hit = gone.iter().find(|(s, e)| *s < end && *e > off)?;
    Some((hit.0.max(off) - off, hit.1.min(end) - off))
        .filter(|(a, b)| a < b)
        .map(|(a, b)| (a, if b >= len { u64::MAX } else { b }))
}

/// A file without its middle; the ends hold parts of pieces that its neighbours need. One whose end stays is never
/// made shorter: nothing that stays is written again.
fn cut_file(p: &Path, (head, rest): (u64, u64)) -> std::io::Result<()> {
    let cut = || {
        if rest < u64::MAX {
            return hole::punch(p, head, rest);
        }
        if head == 0 {
            return std::fs::remove_file(p);
        }
        let f = std::fs::OpenOptions::new().write(true).open(p)?;
        if head < f.metadata()?.len() {
            f.set_len(head)?;
        }
        f.sync_all()
    };
    match cut() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        r => r,
    }
}

/// Sets the files that are being fetched for requests to `warm`: not one the owner holds, keeps, or set otherwise.
async fn warm(app: &App, host: &Host) {
    for (id, files) in host.read(|w| w.to_warm()) {
        let hx = hex(id);
        let Some(e) = app.store.entry(&hx) else {
            continue;
        };
        if app.store.saves.begun(id) && !in_session(app, id) {
            continue;
        }
        let mut files = files;
        files.retain(|f| {
            let f = e.files.get(*f as usize);
            f.is_some_and(|f| f.mode == Mode::Stream && !f.held && f.kept.is_none())
        });
        if files.is_empty() {
            continue;
        }
        let made = host.change(&app.store, |w| {
            w.made_warm(&id, &files);
            Ok::<_, ()>(())
        });
        if made.is_err() {
            return;
        }
        if let Some(t) = app.store.index.lock().unwrap().torrents.get_mut(&hx) {
            for f in &files {
                t.files[*f as usize].mode = Mode::Warm; // its last use stays: nobody used it
            }
        }
        let idx: Vec<usize> = files.iter().map(|f| *f as usize).collect();
        app.store.unwatch(&hx, &idx);
        app.store.mark_dirty();
        match ensure_loaded(app, &hx, true, vec![]).await {
            Ok(_) => apply(app, id).await,
            Err(e) => elogln!("cache: loading {hx}: {}", e.logged()),
        }
    }
}

/// The disk is nearly full: what was asked for goes first. By a reading of the disk from after the last time only.
async fn room_on_disk(app: &App, host: &Host) {
    let Some(s) = &app.space else { return };
    let since = *host.cleared.lock().unwrap();
    let Some(Some(free)) = s.cache_free(since, std::time::Instant::now()) else {
        return;
    };
    let short = DISK_MARGIN.saturating_sub(free);
    if short == 0 || now_asked(app).is_empty() {
        return;
    }
    let rows = cache_rows(app);
    for go in pick_for_disk(&items_of(&rows), short) {
        if app.store.exiting() {
            return;
        }
        logln!(
            "The disk is nearly full: clearing what other Motes asked for in {}",
            go.hash
        );
        clear_one(app, host, &go).await;
        *host.cleared.lock().unwrap() = Some(std::time::Instant::now());
    }
}

/// What is free on the cache's disk, by a reading from after the last time something was cleared, and whether that made
/// it freer. `None`: it is read soon, and until then nothing is cleared and nothing begins; `Some(None)`: not known.
fn disk_says(app: &App, host: &Host) -> Option<Option<u64>> {
    let Some(s) = &app.space else {
        return Some(None);
    };
    let mut round = host.round.lock().unwrap();
    let mut cleared = host.cleared.lock().unwrap();
    let free = s.cache_free(*cleared, std::time::Instant::now())?;
    let open = round.take();
    if let Some(free) = free {
        match open.map(|r| (r.bytes, r.freed(free))) {
            Some((_, Freed::AskAgain(r))) => {
                (*round, *cleared) = (Some(r), s.cache_read_at());
                return None;
            }
            Some((went, Freed::No)) => {
                logln!("Asked downloads: the disk did not get freer; nothing more is cleared for it now");
                host.must(&app.store, |w| w.not_freer(free, went, now()));
            }
            Some((_, Freed::Yes)) | None => {
                if host.read(|w| w.freer_now(free, now())) {
                    host.must(&app.store, |w| w.freer());
                }
            }
        }
    }
    Some(free)
}

/// Clears one thing of the cache for a request. What is the owner's goes only if the bridge knows at this moment that
/// all of it is watched. -> done
async fn clear_one(app: &App, host: &Host, go: &Go) -> bool {
    let Some(id) = id_of(&go.hash) else {
        return false;
    };
    if go.asked_only {
        clear_part(app, &go.hash).await;
        return !host.read(|w| w.pending().iter().any(|u| u.hash == id));
    }
    let brought = host.read(|w| w.asked_by(&id)).is_some_and(|(_, b)| b);
    let used = app.store.any_readers(id) || sending(app, &go.hash);
    if app.store.saves.begun(id) || used || !(brought || his_watched(app, id)) {
        return false;
    }
    logln!(
        "Cache: clearing {} for what another Mote asked for",
        go.hash
    );
    if let Err(e) = drop_cache_locked(app, &go.hash).await {
        elogln!("cache: clearing {}: {}", go.hash, e.logged());
        return false;
    }
    carry_out(app, host).await;
    true
}

fn his_watched(app: &App, id: Id20) -> bool {
    let h = app.session.get(TorrentIdOrHash::Hash(id));
    let e = app.store.entry(&hex(id));
    h.zip(e)
        .is_some_and(|(h, e)| watched::watched_now(app, &h, &e))
}

// ---- the file details, and the start ----

/// File details that came from peers.
struct Found {
    info: Vec<u8>,
    peers: Vec<SocketAddr>,
}

/// Finds the file details of a line that has its turn, then starts it if there is room.
async fn find(app: &Arc<App>, host: &Host, l: &Line) {
    let hx = hex(l.hash);
    let e = app.store.entry(&hx);
    let stored = e.is_some()
        && std::fs::read(app.store.info_path(&hx)).is_ok_and(|b| info_usable(&b, l.hash).is_some());
    if !stored && e.is_some_and(|e| !e.trackers.is_empty()) {
        // the owner's, and its trackers may be a private torrent's: nobody can say now, so it is asked of no one
        host.must(&app.store, |w| w.fail(&l.rid, Why::NoDetails));
        return;
    }
    let found = if stored {
        prepare_load(app, &hx).await;
        None
    } else {
        let got = tokio::select! {
            r = from_peers(app, l) => r,
            _ = until_ended(host, &l.rid) => return,
        };
        if got.is_none() {
            if !held(app) {
                host.pass(|w| w.no_peers(&l.rid));
            }
            tokio::time::sleep(LOOK_PAUSE).await;
            return;
        }
        got
    };
    // until it starts or ends: what was found is not looked for again
    loop {
        let blocked = || app.store.saves.begun(l.hash) && !in_session(app, l.hash);
        let g = ops_clear(&app.store, SAVE_WAIT, blocked).await;
        if !app.store.exiting() && !held(app) {
            begin(app, host, l, found.as_ref()).await;
        }
        drop(g);
        let looks = |w: &crate::wants::Wants| {
            let l = w.line(&l.rid);
            l.is_some_and(|l| matches!(l.state, State::Details(_)))
        };
        let gone = found.is_none() && app.store.entry(&hx).is_none();
        if gone || app.store.exiting() || !host.read(looks) {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    }
}

/// Until the line is taken back or ended, or must wait: the search ends with it.
async fn until_ended(host: &Host, rid: &Rid) {
    let looks = |w: &crate::wants::Wants| {
        let l = w.line(rid);
        l.is_some_and(|l| l.state == State::Details(false))
    };
    while host.read(looks) {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
}

/// Asks the swarm for the file details, by the hash alone. The owner's list shows it meanwhile, under the name the
/// asker gave it.
async fn from_peers(app: &App, l: &Line) -> Option<Found> {
    let stop = app.stop_resolves.notified();
    tokio::pin!(stop);
    let hx = hex(l.hash);
    let given = public_trackers(app).await;
    if held(app) {
        return None;
    }
    let _guard = resolving(&app.store, &hx, l.said.clone(), true);
    let mut level = app.level.subscribe();
    let lr = tokio::select! {
        r = list_magnet(app, build_magnet(&hx, "", &given)) => r.ok()?,
        _ = level.wait_for(|l| l.asked_waits()) => return None,
        _ = &mut stop => return None,
    };
    let (info, ..) = split_torrent(&lr.torrent_bytes).ok()?;
    info_usable(&info, l.hash)?;
    Some(Found {
        info,
        peers: lr.seen_peers,
    })
}

/// The details of a torrent that is not in the index. `None`: this system cannot store its files.
fn details_of(info: &[u8], id: Id20) -> Option<Details> {
    let m = parse_info(info).ok()?;
    let parts: Vec<Vec<String>> = m.files.iter().map(|(p, _)| p.clone()).collect();
    if !torrent_names_ok(&parts, cfg!(windows)) {
        return None;
    }
    let shared = crate::relay_host::layout(info, id).map(|l| {
        let at: Vec<(u64, u64)> = l.files.iter().map(|f| (f.offset, f.len)).collect();
        shared_bytes(l.g.piece_len(), l.g.total, &at)
    });
    let files: Vec<(u64, u64)> = m.files.iter().map(|(_, len)| (*len, 0)).collect();
    Some(Details {
        name: m.name,
        private: m.private,
        // not known: clearing one alone then counts as freeing nothing
        shared: shared.unwrap_or_else(|| files.iter().map(|f| f.0).collect()),
        alone: vec![],
        owners: vec![],
        files,
    })
}

/// The details of one that is. `None`: not known now (being checked, or it could not be loaded).
async fn details_here(app: &App, host: &Host, id: Id20, e: &TorrentEntry) -> Option<Details> {
    let hx = hex(id);
    let h = match ensure_loaded(app, &hx, true, vec![]).await {
        Ok(h) => h,
        Err(e) => {
            elogln!("cache: loading {hx}: {}", e.logged());
            return None;
        }
    };
    if !run_of(&h).settled() {
        return None;
    }
    let have = have_now(app, id, e)?;
    let bits = resume_data(&app.session, id)?;
    let geo = geo_of(&h).ok()?;
    let ours = host.read(|w| w.warm_files(&id));
    let his = |(i, f): (usize, &FileEntry)| {
        let on = f.kept.is_some() || (f.mode != Mode::Stream && !ours.contains(&(i as u32)));
        on.then_some(i as u32)
    };
    Some(Details {
        name: e.name.clone(),
        private: handle_private(&h),
        files: e.files.iter().map(|f| f.length).zip(have).collect(),
        alone: alone_have(&bits, geo.piece, geo.total, &geo.offsets),
        shared: shared_bytes(geo.piece, geo.total, &geo.offsets),
        owners: e.files.iter().enumerate().filter_map(his).collect(),
    })
}

/// What the owner's own downloads still have to fetch: warm, to be kept, and watched.
fn own_coming(app: &App, host: &Host) -> u64 {
    let all: Vec<(String, TorrentEntry)> = {
        let idx = app.store.index.lock().unwrap();
        idx.torrents
            .iter()
            .map(|(h, e)| (h.clone(), e.clone()))
            .collect()
    };
    let alive = page_alive(app);
    #[cfg(not(feature = "networks"))]
    let mut sum = 0u64;
    #[cfg(feature = "networks")]
    let mut sum = app.net.coming(&|h, i| crate::net::api::watched(app, h, i));
    for (hx, e) in all {
        let Some(id) = id_of(&hx) else { continue };
        let ours = host.read(|w| w.warm_files(&id));
        let h = app.session.get(TorrentIdOrHash::Hash(id));
        let have = h.as_ref().map(|h| file_bytes(&app.session, h));
        let have = have.unwrap_or_default();
        let f = facts(app, id, &have, &e, alive);
        for (i, f) in f.iter().enumerate() {
            let wants = f.active || (f.mode != Mode::Stream && !ours.contains(&(i as u32)));
            if wants && !f.complete {
                let left =
                    e.files[i].length - have.get(i).copied().unwrap_or(0).min(e.files[i].length);
                sum = sum.saturating_add(left);
            }
        }
    }
    sum
}

/// Its file details are here: is there room, by what the bridge knows at this moment? If something must go for it,
/// that goes first and all is asked again. Then it is added, the book saved again, and its files are fetched.
/// The caller holds `ops`.
async fn begin(app: &App, host: &Host, l: &Line, found: Option<&Found>) {
    let (id, hx) = (l.hash, hex(l.hash));
    for _ in 0..8 {
        let e = app.store.entry(&hx);
        let new = match (&e, found) {
            (Some(_), Some(f)) => {
                // its stored info dict was torn
                if let Err(e) = store_info(&app.store, &hx, &f.info, id) {
                    return elogln!("cache: {hx}: {}", e.logged());
                }
                None
            }
            (None, Some(f)) => Some(f),
            (None, None) => return, // gone meanwhile: looked for again
            _ => None,
        };
        let d = match (&e, new) {
            (Some(e), _) => match details_here(app, host, id, e).await {
                Some(d) => d,
                None => return,
            },
            (None, f) => match f.and_then(|f| details_of(&f.info, id)) {
                Some(d) => d,
                None => {
                    host.must(&app.store, |w| w.fail(&l.rid, Why::NoDetails));
                    return;
                }
            },
        };
        let Some(disk_free) = disk_says(app, host) else {
            return;
        };
        let asks = |n: &Mutex<crate::nearby::Nearby>| n.lock().unwrap().asks(&l.pid);
        let Some((_, own_limit)) = app.nearby.as_ref().and_then(asks) else {
            return; // it may not ask any more: `pairs_changed` ends the line
        };
        let mut rows = cache_rows(app);
        let base = Room {
            own_limit,
            limit: app.store.limit(),
            items: &[],
            own_coming: own_coming(app, host),
            disk_free,
        };
        let without = Room {
            items: &items_of(&rows),
            ..base
        };
        if host.read(|w| w.clone().details(&l.rid, &d, &without)) == Next::Ended {
            // what is watched is looked up only if it may have to go
            for r in &mut rows {
                r.watched = r.asked == Asked::No && !r.pinned && his_watched(app, r.id);
            }
        }
        let room = Room {
            items: &items_of(&rows),
            ..base
        };
        let next = host.change(&app.store, |w| match w.details(&l.rid, &d, &room) {
            Next::Fetch { clear, .. } if !clear.is_empty() => Err(clear),
            n => Ok(n),
        });
        match next {
            Err(e) => return elogln!("asked downloads: the book is not saved ({:?})", e.kind()),
            Ok(Err(clear)) => {
                let bytes = |go: &Go| {
                    let r = rows.iter().find(|r| r.hx == go.hash);
                    r.map_or(0, |r| match r.asked {
                        Asked::Part { alone, .. } => alone,
                        _ => r.bytes,
                    })
                };
                let goes: Vec<u64> = clear.iter().map(bytes).collect();
                let mine = |i: usize| l.files.as_ref().is_none_or(|f| f.contains(&(i as u32)));
                let files = d.files.iter().enumerate().filter(|(i, _)| mine(*i));
                let need = files.fold(0u64, |s, (_, (len, have))| {
                    s.saturating_add(len.saturating_sub(*have))
                });
                let mut spent = host.spent.lock().unwrap().get(&l.rid).copied();
                let spent = spent.get_or_insert_default();
                if !spent.allows(&goes, need) {
                    logln!("Asked downloads: no room for {hx}, and nothing more is cleared for it");
                    host.must(&app.store, |w| w.fail(&l.rid, Why::Full));
                    return;
                }
                for (go, bytes) in clear.iter().zip(goes) {
                    let looks = |w: &crate::wants::Wants| {
                        let l = w.line(&l.rid);
                        l.is_some_and(|l| matches!(l.state, State::Details(_)))
                    };
                    // taken back, stopped or at the end meanwhile: what is left stays
                    if app.store.exiting() || held(app) || !host.read(looks) {
                        return;
                    }
                    let here = || {
                        let e = app.store.entry(&go.hash)?;
                        Some(have_now(app, id_of(&go.hash)?, &e)?.iter().sum::<u64>())
                    };
                    let was = here();
                    if !clear_one(app, host, go).await {
                        return; // something changed meanwhile: from the beginning, at the next turn
                    }
                    // what cannot be cut stayed
                    let gone = was.zip(here()).map(|(was, is)| was.saturating_sub(is));
                    let bytes = gone.map_or(bytes, |g| g.min(bytes));
                    spent.went(bytes);
                    host.spent.lock().unwrap().insert(l.rid, *spent);
                    if let Some(free) = disk_free {
                        // whoever asked: until the disk has said what came of it nothing more goes
                        let mut round = host.round.lock().unwrap();
                        round.get_or_insert(Round::new(free)).bytes += bytes;
                        *host.cleared.lock().unwrap() = Some(std::time::Instant::now());
                    }
                }
                if disk_free.is_some() {
                    return; // the disk is read again first
                }
            }
            Ok(Ok(Next::Fetch { .. })) => {
                if let Some(f) = new {
                    logln!("Asked downloads: {hx} begins");
                    if let Err(e) =
                        register(app, f.info.clone(), vec![], None, false, f.peers.clone()).await
                    {
                        elogln!("cache: adding {hx}: {}", e.logged());
                        host.must(&app.store, |w| w.fail(&l.rid, Why::NoDetails));
                        return;
                    }
                    host.save(&app.store); // its last use, as `settle` compares it
                }
                note(app, host, [id]);
                warm(app, host).await;
                return;
            }
            Ok(Ok(_)) => return,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("mote-asked-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("index")).unwrap();
        d
    }

    #[test]
    fn a_cut_leaves_what_the_neighbours_need() {
        // pieces of 10; the file is 25..58, of which 30..50 is its own
        assert_eq!(cut_of(&[(30, 50)], 25, 33), Some((5, 25)));
        assert_eq!(cut_of(&[(30, 60)], 25, 33), Some((5, u64::MAX)));
        assert_eq!(cut_of(&[(20, 60)], 25, 33), Some((0, u64::MAX)));
        assert_eq!(cut_of(&[(0, 20), (60, 90)], 25, 33), None);
        assert_eq!(cut_of(&[], 25, 33), None);
        let d = dir("cut");
        let p = d.join("f");
        let all: Vec<u8> = (0..33).collect();
        let left = |cut| {
            std::fs::write(&p, &all).unwrap();
            cut_file(&p, cut).unwrap();
            std::fs::read(&p).ok()
        };
        assert_eq!(left((5, u64::MAX)), Some(all[..5].to_vec()));
        assert_eq!(left((0, u64::MAX)), None);
        for rest in [25, u64::MAX] {
            cut_file(&p, (0, rest)).unwrap(); // there is no such file any more
        }
        // its end stays: a hole or nothing, and never shorter
        std::fs::write(&p, &all).unwrap();
        let could = hole::can(&p);
        let done = cut_file(&p, (5, 25)).is_ok();
        assert!(!done || could);
        let now = std::fs::read(&p).unwrap();
        assert_eq!((&now[..5], &now[25..]), (&all[..5], &all[25..]));
        assert!(done || now == all);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_file_that_needs_a_hole_the_disk_cannot_make_stays() {
        // pieces of 10: a 0..15, b 15..35, c 35..58, d 58..70, e 70..80
        let at = vec![(0, 15), (15, 20), (35, 23), (58, 12), (70, 10)];
        let layout = (10, 80, at);
        let paths: HashMap<u32, PathBuf> = (0..5).map(|i| (i, i.to_string().into())).collect();
        let plan = |files: &[u32], hole: bool| {
            let cuts = plan_cuts(&layout, files, &paths, |_| hole);
            let of = |c: Cut| (c.0, c.1.map(|(p, c)| (p.display().to_string(), c)));
            cuts.into_iter().map(of).collect::<Vec<_>>()
        };
        let all = u64::MAX;
        let cut = |f: u32, a, b| (f, Some((f.to_string(), (a, b))));
        assert_eq!(plan(&[1, 2], true), [cut(1, 5, all), cut(2, 0, 15)]);
        assert!(plan(&[1, 2], false).is_empty(), "b's end is c's start then");
        assert_eq!(plan(&[1, 3, 4], false), [cut(3, 2, all), cut(4, 0, all)]);
        assert_eq!(plan(&[4], false), [cut(4, 0, all)]);
        // nothing of it is in a piece of its own: nothing to cut, and no hole asked for
        let layout = (10, 30, vec![(0, 12), (12, 6), (18, 12)]);
        assert_eq!(plan_cuts(&layout, &[1], &paths, |_| false), [(1, None)]);
    }

    /// The engine gets the hash, and the only mode a request sets is `warm`.
    #[test]
    fn nothing_but_the_hash_of_a_request_reaches_the_engine() {
        let code = include_str!("asked.rs");
        let code = &code[..code.find("#[cfg(test)]").unwrap()];
        let code: String = code.chars().filter(|c| !c.is_whitespace()).collect();
        let n = |s: &str| code.matches(s).count();
        assert_eq!(
            n("list_magnet(app,build_magnet(&hx,\"\",&given))"),
            n("list_magnet(")
        );
        assert_eq!(
            n("lethx=hex(l.hash);letgiven=public_trackers(app).await;"),
            1
        );
        assert_eq!((n("list_magnet("), n("register(")), (1, 1));
        assert_eq!(
            n("register(app,f.info.clone(),vec![],None,false,f.peers.clone())"),
            1
        );
        assert_eq!(n(".mode=Mode::"), 2);
        assert_eq!((n(".mode=Mode::Warm;"), n(".mode=Mode::Stream)")), (1, 1));
        assert!(!code.contains(".kept=") && !code.contains(".held="));
        // what is the owner's is asked about again right before it goes
        assert!(code.contains("!(brought||his_watched(app,id)){returnfalse;}"));
    }

    #[cfg(not(windows))]
    mod with_a_session {
        use super::{test_support::*, *};
        use crate::{
            nearby::{hex as hexs, Data, Nearby, Pair, PairChange},
            relay::Pid,
            wants::{seal_request, Door, Request},
        };
        use axum::{
            body::Body,
            http::{header, Method, StatusCode},
        };
        use tower::ServiceExt;

        const A: &str = "p0000001";
        const B: &str = "p0000002";
        const PORT: u16 = 8765;
        const KB: usize = 1024;

        fn pair(pid: &str, n: u8) -> Pair {
            Pair {
                pid: pid.into(),
                secret: [n; 32],
                name: format!("device {n}"),
                bid: format!("{n}").repeat(16),
                ip: std::net::Ipv4Addr::new(192, 168, 1, n),
                made: 1,
                stream: true,
                via: None,
                new: false,
                fetch: true,
                fetch_ask: false,
                fetch_room: None,
                sync: false,
                plugins: false,
                own: None,
                back: None,
            }
        }

        /// The whole `App`, sharing on (no listener is bound), and two devices that may ask.
        async fn app(name: &str, limit: u64) -> (PathBuf, Arc<App>) {
            let d = dir(name);
            let mut app = test_app(&d, limit).await;
            let a = Arc::get_mut(&mut app).unwrap();
            a.shares = Some(Mutex::new(crate::share::Shares {
                on: true,
                ..Default::default()
            }));
            let data = Data {
                pairs: vec![pair(A, 1), pair(B, 2)],
                ..Data::default()
            };
            a.nearby = Some(Mutex::new(Nearby::new(data).unwrap().0));
            a.wants = Host::load(&d.join("index"), now()).map(Arc::new);
            let none = tokio::spawn(async {});
            *app.share_listener.lock().unwrap() = Some((PORT, none));
            crate::want_host::settle(&app, true);
            (d, app)
        }

        fn host(app: &App) -> Arc<Host> {
            app.wants.clone().unwrap()
        }

        struct Sent {
            method: Method,
            host: String,
            peer: [u8; 4],
            origin: bool,
            kind: &'static str,
        }

        fn plain() -> Sent {
            Sent {
                method: Method::POST,
                host: format!("192.168.1.2:{PORT}"),
                peer: [127, 0, 0, 1],
                origin: false,
                kind: "application/octet-stream",
            }
        }

        async fn send(app: &Arc<App>, uri: &str, s: Sent, body: Vec<u8>) -> (StatusCode, Vec<u8>) {
            let ends = crate::share::Ends {
                peer: (s.peer, 40_000).into(),
                local: ([127, 0, 0, 1], PORT).into(),
            };
            let mut r = axum::http::Request::builder()
                .method(s.method)
                .uri(uri)
                .header(header::HOST, s.host)
                .header(header::CONTENT_TYPE, s.kind)
                .extension(axum::extract::ConnectInfo(ends));
            if s.origin {
                r = r.header(header::ORIGIN, "https://a.example");
            }
            let r = r.body(Body::from(body)).unwrap();
            let r = crate::api::share_router(app.clone())
                .oneshot(r)
                .await
                .unwrap();
            let code = r.status();
            let b = axum::body::to_bytes(r.into_body(), 1 << 20).await.unwrap();
            (code, b.to_vec())
        }

        fn sealed(pid: &str, e: [u8; 8], c: u64, op: &Value) -> (Request, Vec<u8>, String) {
            let secret = [pid.as_bytes()[7] - b'0'; 32];
            let id = Pid::parse(pid).unwrap();
            let (r, b) =
                seal_request(Door::Want, &secret, id, e, c, op.to_string().as_bytes()).unwrap();
            let q = format!(
                "/pair/{pid}/want?e={}&c={c}&n={}&m={}",
                hexs(&e),
                hexs(&r.nonce),
                hexs(&r.tag(&secret))
            );
            (r, b, q)
        }

        /// One request, asked again under the epoch the bridge names, as another Mote does it. -> its book
        async fn says(app: &Arc<App>, pid: &str, op: Value) -> (u16, Value) {
            let secret = [pid.as_bytes()[7] - b'0'; 32];
            let (mut e, mut c) = ([0; 8], 0);
            for _ in 0..2 {
                let (r, b, uri) = sealed(pid, e, c, &op);
                let (code, got) = send(app, &uri, plain(), b).await;
                let v = r.open_answer(&secret, code.as_u16(), &got);
                let v: Value = v.map_or(Value::Null, |b| serde_json::from_slice(&b).unwrap());
                if code != StatusCode::CONFLICT {
                    return (code.as_u16(), v);
                }
                e = crate::nearby::unhex(v["epoch"].as_str().unwrap()).unwrap();
                c = v["next"].as_u64().unwrap();
            }
            panic!("no epoch")
        }

        /// The share listener's routes behind a real connection, for the asking side.
        async fn door(app: &Arc<App>) -> u16 {
            let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = l.local_addr().unwrap().port();
            let a = app.clone();
            let r =
                axum::Router::new().fallback(move |u: axum::http::Uri, b: axum::body::Bytes| {
                    let a = a.clone();
                    async move { send(&a, &u.to_string(), plain(), b.to_vec()).await }
                });
            tokio::spawn(async move { axum::serve(l, r).await.unwrap() });
            port
        }

        async fn asks(app: &Arc<App>, pid: &str, h: Id20, f: Value) -> Value {
            let mut op = json!({ "v": 1, "op": "ask", "h": hex(h), "n": "said" });
            if !f.is_null() {
                op["f"] = f;
            }
            let (code, v) = says(app, pid, op).await;
            assert_eq!(code, 200, "{v}");
            v["wants"].as_array().unwrap().last().unwrap().clone()
        }

        fn info_of(d: &Path, files: &[(&str, Vec<u8>)]) -> (Vec<u8>, Id20) {
            let tmp = d.join("tmp");
            std::fs::create_dir_all(&tmp).unwrap();
            let info = test_torrent(&tmp, files);
            let _ = std::fs::remove_dir_all(&tmp);
            let id = parse_info(&info).unwrap().hash;
            (info, id)
        }

        async fn settled(app: &App, id: Id20) -> Handle {
            for _ in 0..1000 {
                if let Some(h) = app.session.get(TorrentIdOrHash::Hash(id)) {
                    if run_of(&h).settled() {
                        return h;
                    }
                }
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
            panic!("still checked")
        }

        /// Puts files on the disk as if peers had sent them, and has them checked.
        async fn arrives(app: &App, id: Id20, files: &[(&str, &[u8])]) {
            {
                let _g = app.store.ops.lock().await;
                // with its data on the disk, and no word of what is there
                let out = take_out(&app.session, &app.store, id, Resume::Discard).await;
                remove_resume_files(&app.store.dirs.engine, &hex(id));
                let to = app.store.torrent_dir(&hex(id));
                std::fs::create_dir_all(&to).unwrap();
                for (n, b) in files {
                    std::fs::write(to.join(n), b).unwrap();
                }
                out.load(app).await.unwrap();
            }
            settled(app, id).await;
        }

        /// The owner's own torrent, with these files whole.
        async fn owns(app: &App, info: &[u8], files: &[(&str, &[u8])]) -> Id20 {
            let id = test_register(app, info).await.info_hash();
            settled(app, id).await;
            arrives(app, id, files).await;
            id
        }

        /// One turn of the runner; what it looks for, it finds.
        async fn turn(app: &Arc<App>, infos: &[&[u8]]) {
            let host = host(app);
            for l in step(app, &host).await {
                let info = infos.iter().find(|i| parse_info(i).unwrap().hash == l.hash);
                let f = Found {
                    info: info.unwrap().to_vec(),
                    peers: vec![],
                };
                // the second time what is here was checked
                for _ in 0..2 {
                    {
                        let _g = app.store.ops.lock().await;
                        begin(app, &host, &l, Some(&f)).await;
                    }
                    if app.session.get(TorrentIdOrHash::Hash(l.hash)).is_some() {
                        settled(app, l.hash).await;
                    }
                }
            }
            step(app, &host).await;
        }

        fn line(app: &App, pid: &str, id: Id20) -> Value {
            let v = host(app).read(|w| w.book(pid, false, None));
            let all = v["wants"].as_array().unwrap();
            let l = all.iter().find(|l| l["h"] == hex(id));
            l.cloned().unwrap_or(Value::Null)
        }

        fn state(app: &App, pid: &str, id: Id20) -> String {
            let l = line(app, pid, id);
            let word = |k: &str| l[k].as_str().unwrap_or("").to_string();
            format!("{} {}", word("state"), word("why")).trim().into()
        }

        fn modes(app: &App, id: Id20) -> Vec<Mode> {
            let e = app.store.entry(&hex(id));
            e.map_or(vec![], |e| e.files.iter().map(|f| f.mode).collect())
        }

        /// Is it in the list this reader gets, and is it lent to them?
        fn shown(app: &Arc<App>, pid: Option<&str>, id: Id20) -> (bool, bool) {
            use crate::relay_host::Holder;
            let all = crate::api::share_torrents(app, pid);
            let lent = Lending(app.clone(), pid.map(str::to_string)).held(id);
            (all.iter().any(|t| t.info_hash == hex(id)), lent.is_some())
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn the_door_takes_a_pairs_sealed_request_and_nothing_else() {
            let (d, app) = app("door", 1 << 30).await;
            let look = json!({ "v": 1, "op": "look" });
            let (code, v) = says(&app, A, look.clone()).await;
            assert_eq!(
                (code, v),
                (
                    200,
                    json!({ "v": 1, "ask": false, "room": null, "wants": [] })
                )
            );
            let (_, b, uri) = sealed(A, [0; 8], 9, &look);
            let (code, got) = send(&app, &uri, plain(), b.clone()).await;
            assert_eq!(code, StatusCode::CONFLICT);
            assert!(!String::from_utf8_lossy(&got).contains("epoch"), "sealed");
            // the guard, before anything of it is read
            type Change = fn(&mut Sent);
            let changes: [(Change, u16); 7] = [
                (|s| s.method = Method::GET, 405),
                (|s| s.method = Method::HEAD, 405),
                (|s| s.method = Method::PUT, 405),
                (|s| s.origin = true, 403),
                (|s| s.host = format!("mote.example:{PORT}"), 403),
                (|s| s.peer = [203, 0, 113, 7], 403),
                (|s| s.kind = "application/json", 415),
            ];
            for (i, (change, want)) in changes.into_iter().enumerate() {
                let mut s = plain();
                change(&mut s);
                assert_eq!(send(&app, &uri, s, b.clone()).await.0.as_u16(), want, "{i}");
            }
            // one empty 404 for all that has no right MAC, or may not ask
            let mut other = b.clone();
            other[20] ^= 1;
            let mac = |uri: &str| {
                let last = if uri.ends_with('0') { "1" } else { "0" };
                format!("{}{last}", &uri[..uri.len() - 1])
            };
            for (uri, b) in [
                (uri.clone(), other),
                (mac(&uri), b.clone()),
                (uri.replace(A, "p0000009"), b.clone()),
                (uri.replace(A, B), b.clone()),
                (
                    uri.clone(),
                    vec![7; crate::wants::BODY_MAX + crate::nearby::SEAL_EXTRA + 1],
                ),
                (uri.clone(), vec![]),
                (uri.split('?').next().unwrap().into(), b.clone()),
            ] {
                let (code, got) = send(&app, &uri, plain(), b).await;
                assert_eq!((code.as_u16(), got.len()), (404, 0), "{uri}");
            }
            // each counter once
            let ask = json!({ "v": 1, "op": "ask", "h": "11".repeat(20), "n": "a" });
            let (_, v) = says(&app, A, ask.clone()).await;
            assert_eq!(v["wants"].as_array().unwrap().len(), 1);
            let (r, b, uri) = sealed(A, [0; 8], 0, &look);
            let (_, got) = send(&app, &uri, plain(), b).await;
            let v = r.open_answer(&[1; 32], 409, &got).unwrap();
            let v: Value = serde_json::from_slice(&v).unwrap();
            let e = crate::nearby::unhex(v["epoch"].as_str().unwrap()).unwrap();
            let c = v["next"].as_u64().unwrap();
            let (r, b, uri) = sealed(
                A,
                e,
                c,
                &json!({ "v": 1, "op": "ask", "h": "11".repeat(20), "n": "a", "tr": "x" }),
            );
            let (code, got) = send(&app, &uri, plain(), b.clone()).await;
            assert_eq!(code, StatusCode::BAD_REQUEST, "a field too many");
            assert!(r.open_answer(&[1; 32], 400, &got).is_some());
            let (code, _) = send(&app, &uri, plain(), b).await;
            assert_eq!(code, StatusCode::CONFLICT, "the same bytes again");
            // looking has a pace of its own
            let mut codes = vec![];
            for _ in 0..3 {
                codes.push(says(&app, B, look.clone()).await.0);
            }
            assert!(codes[0] == 200 && codes.contains(&429), "{codes:?}");
            // a pair whose owner has not said yet that it is theirs, with the right MAC
            let new = |on| app.nearby.as_ref().unwrap().lock().unwrap().data.pairs[1].new = on;
            let (_, b, uri) = sealed(B, [0; 8], 0, &look);
            new(true);
            let (code, got) = send(&app, &uri, plain(), b.clone()).await;
            assert_eq!((code.as_u16(), got.len()), (404, 0));
            new(false);
            assert_eq!(send(&app, &uri, plain(), b).await.0, StatusCode::CONFLICT);
            // the switch
            let n = app.nearby.as_ref().unwrap();
            let off = |d: &Data| {
                assert!(!d.pairs[0].fetch);
                Ok::<_, ()>(())
            };
            n.lock()
                .unwrap()
                .set_fetch(A, PairChange::Fetch(false), off)
                .unwrap();
            let (_, b, uri) = sealed(A, e, c + 1, &look);
            assert_eq!(send(&app, &uri, plain(), b).await.0, StatusCode::NOT_FOUND);
            let _ = std::fs::remove_dir_all(&d);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn allowed_once_it_starts_with_no_press_and_stops_with_the_switch() {
            let (d, app) = app("start", 1 << 30).await;
            let (info, id) = info_of(
                &d,
                &[("a.mkv", vec![1; 40 * KB]), ("b.mkv", vec![2; 40 * KB])],
            );
            assert_eq!(asks(&app, A, id, json!([1])).await["state"], "line");
            assert!(
                app.store.entry(&hex(id)).is_none(),
                "nothing before its turn"
            );
            turn(&app, &[&info]).await;
            assert_eq!(modes(&app, id), [Mode::Stream, Mode::Warm]);
            assert_eq!(state(&app, A, id), "fetching");
            assert!(app.store.entry(&hex(id)).unwrap().trackers.is_empty());
            assert_no_tracker_asked(&app);
            // in no other list, and lent to nobody else
            assert!(shown(&app, Some(A), id).0);
            assert_eq!(shown(&app, Some(B), id), (false, false));
            assert_eq!(shown(&app, None, id), (false, false));
            let t = torrent_json(&app, &hex(id)).unwrap();
            assert_eq!(t["asked"], json!(["device 1"]));
            assert_eq!(
                (&t["files"][0]["asked"], &t["files"][1]["asked"]),
                (&json!(false), &json!(true))
            );
            assert_eq!(host(&app).read(|w| w.counts()), (0, 1));
            // it comes, whole
            arrives(&app, id, &[("b.mkv", &[2; 40 * KB])]).await;
            // the first file's last piece is shared with it and is not there: the rest is
            step(&app, &host(&app)).await;
            assert!(
                !d.join("keep").exists()
                    || std::fs::read_dir(d.join("keep")).unwrap().next().is_none()
            );
            assert!(line(&app, A, id)["done"].as_u64().unwrap() > 0);
            // the switch off
            let n = app.nearby.as_ref().unwrap();
            let done =
                n.lock()
                    .unwrap()
                    .set_fetch(A, PairChange::Fetch(false), |_| Ok::<_, ()>(()));
            done.unwrap();
            crate::want_host::pairs_changed(&app);
            step(&app, &host(&app)).await;
            assert_eq!(state(&app, A, id), "no off");
            // nothing more is fetched; what came stays in the cache, still as asked for
            assert_eq!(modes(&app, id), [Mode::Stream; 2]);
            assert!(now_asked(&app).contains_key(&id));
            assert_eq!(shown(&app, Some(B), id), (false, false));
            // until the owner removes it with its data
            let rid = crate::nearby::unhex(line(&app, A, id)["rid"].as_str().unwrap()).unwrap();
            host(&app).must(&app.store, |w| w.remove(&rid, true));
            for _ in 0..2 {
                step(&app, &host(&app)).await; // its files first, then the torrent
            }
            assert!(app.store.entry(&hex(id)).is_none(), "brought for it");
            assert!(!app.store.torrent_dir(&hex(id)).exists());
            let _ = std::fs::remove_dir_all(&d);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn with_a_question_each_time_nothing_happens_before_the_yes() {
            let (d, app) = app("question", 1 << 30).await;
            app.nearby.as_ref().unwrap().lock().unwrap().data.pairs[0].fetch_ask = true;
            let (info, id) = info_of(&d, &[("a.mkv", vec![1; 40 * KB])]);
            let l = asks(&app, A, id, Value::Null).await;
            assert_eq!(l["state"], "wait");
            for _ in 0..3 {
                assert!(
                    step(&app, &host(&app)).await.is_empty(),
                    "looks for nothing"
                );
            }
            assert!(app.store.entry(&hex(id)).is_none());
            assert!(app.session.get(TorrentIdOrHash::Hash(id)).is_none());
            assert_no_tracker_asked(&app);
            let rid = crate::nearby::unhex(l["rid"].as_str().unwrap()).unwrap();
            host(&app).must(&app.store, |w| w.answer(&rid, true));
            turn(&app, &[&info]).await;
            assert_eq!(state(&app, A, id), "fetching");
            let _ = std::fs::remove_dir_all(&d);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn in_a_new_installation_it_waits_for_the_choice() {
            let (d, mut app) = app("unasked", 1 << 30).await;
            Arc::get_mut(&mut app).unwrap().gate = crate::egress::Gate::unasked();
            let (info, id) = info_of(&d, &[("a.mkv", vec![1; 40 * KB])]);
            asks(&app, A, id, Value::Null).await;
            for _ in 0..2 {
                turn(&app, &[&info]).await;
                assert_eq!(state(&app, A, id), "line held");
                assert!(app.store.entry(&hex(id)).is_none());
                assert!(app.session.get(TorrentIdOrHash::Hash(id)).is_none());
            }
            app.gate.stop(false);
            step(&app, &host(&app)).await;
            turn(&app, &[&info]).await;
            assert_eq!(state(&app, A, id), "fetching");
            let _ = std::fs::remove_dir_all(&d);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_vpn_or_a_proxy_that_is_not_there_starts_nothing_and_ends_what_runs() {
            let none = crate::egress::Place {
                dir: None,
                mine: false,
            };
            let vpn = crate::egress::Gate::vpn_set(none);
            let at = "127.0.0.1:9".parse().unwrap();
            let proxy = crate::egress::Gate::behind(at, None, &Default::default());
            type Turn = fn(&crate::egress::Gate, bool);
            let of_vpn: Turn = |g, on| g.vpn_there(on);
            let of_proxy: Turn = |g, on| g.proxy_says(on);
            for (name, gate, there) in [("vpn", vpn, of_vpn), ("proxy", proxy, of_proxy)] {
                let (d, mut app) = app(name, 1 << 30).await;
                Arc::get_mut(&mut app).unwrap().gate = gate;
                let (info, id) = info_of(&d, &[("a.mkv", vec![1; 40 * KB])]);
                there(&app.gate, false);
                asks(&app, A, id, Value::Null).await;
                turn(&app, &[&info]).await;
                assert_eq!(state(&app, A, id), "line held", "{name}");
                assert!(app.store.entry(&hex(id)).is_none());
                there(&app.gate, true);
                step(&app, &host(&app)).await;
                turn(&app, &[&info]).await;
                assert_eq!(state(&app, A, id), "fetching", "{name}");
                there(&app.gate, false);
                step(&app, &host(&app)).await;
                assert_eq!(state(&app, A, id), "fetching held", "{name}");
                there(&app.gate, true);
                step(&app, &host(&app)).await;
                assert_eq!(state(&app, A, id), "fetching", "{name}");
                let _ = std::fs::remove_dir_all(&d);
            }
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_closed_gate_starts_nothing_and_says_only_that_it_waits() {
            let (d, app) = app("gate", 1 << 30).await;
            let (info, id) = info_of(&d, &[("a.mkv", vec![1; 40 * KB])]);
            app.gate.stop(true);
            asks(&app, A, id, Value::Null).await;
            turn(&app, &[&info]).await;
            assert_eq!(state(&app, A, id), "line held");
            assert!(app.store.entry(&hex(id)).is_none());
            app.gate.stop(false);
            app.level.send_modify(|l| l.stream_first = true);
            turn(&app, &[&info]).await;
            assert_eq!(
                state(&app, A, id),
                "line held",
                "the same word while a film is watched"
            );
            app.level.send_modify(|l| l.stream_first = false);
            step(&app, &host(&app)).await;
            turn(&app, &[&info]).await;
            assert_eq!(state(&app, A, id), "fetching");
            let _ = std::fs::remove_dir_all(&d);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_private_torrent_is_refused_before_it_is_added() {
            let (d, app) = app("private", 1 << 30).await;
            let (mut info, _) = info_of(&d, &[("a.mkv", vec![1; 40 * KB])]);
            info.pop();
            info.extend(b"7:privatei1ee");
            let id = parse_info(&info).unwrap().hash;
            asks(&app, A, id, Value::Null).await;
            turn(&app, &[&info]).await;
            assert_eq!(state(&app, A, id), "no private");
            assert!(app.store.entry(&hex(id)).is_none());
            assert!(app.session.get(TorrentIdOrHash::Hash(id)).is_none());
            let _ = std::fs::remove_dir_all(&d);
        }

        /// Its trackers may be a private torrent's, and nothing here says whether it is one.
        #[tokio::test(flavor = "multi_thread")]
        async fn the_owners_torrent_with_trackers_and_no_info_is_asked_of_nobody() {
            let (d, app) = app("noinfo", 1 << 30).await;
            let id = Id20::new([7; 20]);
            let mut e = entry(vec![file(Mode::Stream, false, false)]);
            e.trackers = vec!["udp://tracker.example:1".into()];
            let put = |e| app.store.index.lock().unwrap().torrents.insert(hex(id), e);
            put(e);
            asks(&app, A, id, Value::Null).await;
            let host = host(&app);
            step(&app, &host).await;
            let looks = step(&app, &host).await;
            assert_eq!(looks.len(), 1);
            app.gate.stop(true); // so that this test asks nobody either if it is wrong
            find(&app, &host, &looks[0]).await;
            assert_eq!(state(&app, A, id), "no nodetails");
            assert!(app.store.entry(&hex(id)).is_some(), "it stays the owner's");
            assert_no_tracker_asked(&app);
            let _ = std::fs::remove_dir_all(&d);
        }

        /// A torrent of the owner's: only what was asked for changes, and only that goes back.
        #[tokio::test(flavor = "multi_thread")]
        async fn in_the_owners_torrent_only_what_was_asked_for_goes_again() {
            let (d, app) = app("his", 1 << 30).await;
            // pieces of 16 KiB: the third holds the end of a and the start of b, and so on
            let (a, b, c) = (vec![1u8; 40 * KB], vec![2u8; 60 * KB], vec![3u8; 40 * KB]);
            let (info, id) = info_of(
                &d,
                &[
                    ("a.mkv", a.clone()),
                    ("b.mkv", b.clone()),
                    ("c.mkv", c.clone()),
                ],
            );
            owns(&app, &info, &[("a.mkv", &a)]).await;
            let was = app.store.entry(&hex(id)).unwrap();
            asks(&app, A, id, json!([1])).await;
            turn(&app, &[&info]).await;
            assert_eq!(modes(&app, id), [Mode::Stream, Mode::Warm, Mode::Stream]);
            assert_eq!(app.store.entry(&hex(id)).unwrap().last_used, was.last_used);
            assert!(shown(&app, Some(B), id).0, "it was in the list before");
            arrives(&app, id, &[("b.mkv", &b), ("c.mkv", &c)]).await;
            step(&app, &host(&app)).await;
            assert_eq!(state(&app, A, id), "there");
            assert_eq!(
                have_now(&app, id, &was).unwrap(),
                [40, 60, 40].map(|n| n * KB as u64)
            );
            // the owner removes it with its data
            let rid = crate::nearby::unhex(line(&app, A, id)["rid"].as_str().unwrap()).unwrap();
            host(&app).must(&app.store, |w| w.remove(&rid, true));
            step(&app, &host(&app)).await;
            settled(&app, id).await;
            assert_eq!(modes(&app, id), [Mode::Stream; 3]);
            let have = have_now(&app, id, &was).unwrap();
            assert_eq!(
                (have[0], have[2]),
                (40 * KB as u64, 40 * KB as u64),
                "the neighbours are whole"
            );
            assert!(have[1] < 32 * KB as u64, "{have:?}");
            let on_disk = |n: &str| std::fs::read(app.store.torrent_dir(&hex(id)).join(n)).unwrap();
            assert_eq!((on_disk("a.mkv"), on_disk("c.mkv")), (a.clone(), c.clone()));
            // and a check of every piece says the same
            arrives(&app, id, &[]).await;
            assert_eq!(have_now(&app, id, &was).unwrap(), have);
            let _ = std::fs::remove_dir_all(&d);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_held_file_is_never_started_and_a_played_one_is_the_owners() {
            let (d, app) = app("held", 1 << 30).await;
            let (a, b) = (vec![1u8; 40 * KB], vec![2u8; 60 * KB]);
            let (info, id) = info_of(&d, &[("a.mkv", a.clone()), ("b.mkv", b)]);
            owns(&app, &info, &[("a.mkv", &a)]).await;
            if let Some(t) = app.store.index.lock().unwrap().torrents.get_mut(&hex(id)) {
                t.files[1].held = true;
            }
            asks(&app, A, id, json!([1])).await;
            turn(&app, &[&info]).await;
            step(&app, &host(&app)).await;
            assert_eq!(modes(&app, id), [Mode::Stream; 2]);
            if let Some(t) = app.store.index.lock().unwrap().torrents.get_mut(&hex(id)) {
                t.files[1].held = false;
            }
            step(&app, &host(&app)).await;
            assert_eq!(modes(&app, id), [Mode::Stream, Mode::Warm]);
            played(&app, &hex(id), 1);
            assert!(!host(&app).read(|w| w.marked(&id, None)));
            let rid = crate::nearby::unhex(line(&app, A, id)["rid"].as_str().unwrap()).unwrap();
            host(&app).must(&app.store, |w| w.remove(&rid, true));
            step(&app, &host(&app)).await;
            assert_eq!(
                modes(&app, id),
                [Mode::Stream, Mode::Warm],
                "his from then on"
            );
            let _ = std::fs::remove_dir_all(&d);
        }

        /// What others may have of it over a network is another question than whose it is in the cache.
        #[tokio::test(flavor = "multi_thread")]
        async fn for_sharing_only_playing_and_keeping_make_it_the_owners() {
            let (d, app) = app("origin", 1 << 30).await;
            let (a, b) = (vec![1u8; 40 * KB], vec![2u8; 60 * KB]);
            let c = vec![3u8; 50 * KB];
            let files = [
                ("a.mp3", a.clone()),
                ("b.mp3", b.clone()),
                ("c.mp3", c.clone()),
            ];
            let (info, id) = info_of(&d, &files);
            let hx = hex(id);
            let is = || {
                let o = app.store.entry(&hx).unwrap().origin.unwrap();
                (o.all, o.asked.into_iter().collect::<Vec<_>>())
            };
            owns(&app, &info, &[("a.mp3", &a)]).await;
            assert_eq!(is(), (Some(true), vec![]));
            asks(&app, A, id, json!([1, 2])).await;
            turn(&app, &[&info]).await;
            assert_eq!(is().1, [1, 2]);
            // warm, and added again: his in the cache, and no more than that
            set_mode(&app, &hx, None, Mode::Warm).await.unwrap();
            taken_over(&app, &hx, None);
            assert!(!host(&app).read(|w| w.marked(&id, None)));
            assert_eq!(is().1, [1, 2]);
            played(&app, &hx, 0);
            assert_eq!(is().1, [1, 2]);
            played(&app, &hx, 1);
            assert_eq!(is().1, [2]);
            set_mode(&app, &hx, Some(2), Mode::Keep).await.unwrap();
            assert_eq!(is().1, Vec::<u32>::new());

            // one that came for another Mote alone, and a crash before the index was written
            let (info, id) = info_of(&d, &[("d.mp3", a.clone()), ("e.mp3", b.clone())]);
            let hx = hex(id);
            asks(&app, A, id, json!([0])).await;
            turn(&app, &[&info]).await;
            let entry = |with: &dyn Fn(&mut TorrentEntry)| {
                let mut i = app.store.index.lock().unwrap();
                let e = i.torrents.get_mut(&hx).unwrap();
                with(e);
                e.origin.clone().unwrap()
            };
            let o = entry(&|_| ());
            assert_eq!((o.all, o.asked), (None, [0, 1].into()), "by its id alone");
            // played just before the crash: for the cache all of it is the owner's now
            entry(&|e| {
                e.last_used += 7;
                e.origin.as_mut().unwrap().asked.clear();
            });
            host(&app).save(&app.store);
            entry(&|e| e.last_used += 7);
            let again = Host::load(&d.join("index"), now()).unwrap();
            note(&app, &again, [id]);
            assert_eq!(entry(&|_| ()).asked, [0, 1].into());
            let _ = std::fs::remove_dir_all(&d);
        }

        /// The owner's film stays in every case; what was asked for goes first.
        #[tokio::test(flavor = "multi_thread")]
        async fn the_owners_never_goes_for_what_is_asked() {
            let (d, app) = app("room", 100 * KB as u64).await;
            let (a, b) = (vec![1u8; 60 * KB], vec![2u8; 60 * KB]);
            let (his, hid) = info_of(&d, &[("his.mkv", a.clone())]);
            let (big, bid) = info_of(&d, &[("big.mkv", b.clone())]);
            let (small, sid) = info_of(&d, &[("small.mkv", vec![3; 30 * KB])]);
            owns(&app, &his, &[("his.mkv", &a)]).await;
            if let Some(t) = app.store.index.lock().unwrap().torrents.get_mut(&hex(hid)) {
                t.last_used = 1; // the oldest of all
            }
            asks(&app, A, bid, Value::Null).await;
            turn(&app, &[&big]).await;
            assert_eq!(state(&app, A, bid), "no full");
            assert!(app.store.entry(&hex(bid)).is_none());
            asks(&app, A, sid, Value::Null).await;
            turn(&app, &[&small]).await;
            arrives(&app, sid, &[("small.mkv", &[3; 30 * KB])]).await;
            step(&app, &host(&app)).await;
            assert_eq!(state(&app, A, sid), "there");
            tick(&app).await;
            assert_eq!(state(&app, A, sid), "there", "both fit");
            // now the owner's own grows
            app.store.set_limit(80 * KB as u64);
            tick(&app).await;
            step(&app, &host(&app)).await;
            assert_eq!(state(&app, A, sid), "no cleared");
            assert!(app.store.entry(&hex(sid)).is_none());
            let e = app.store.entry(&hex(hid)).unwrap();
            assert_eq!(have_now(&app, hid, &e).unwrap(), [60 * KB as u64]);
            let _ = std::fs::remove_dir_all(&d);
        }

        /// An item of a network is the owner's: it counts, and nothing another Mote asks for puts it out, however old it is.
        #[cfg(feature = "networks")]
        #[tokio::test(flavor = "multi_thread")]
        async fn an_item_of_a_network_counts_and_never_goes_for_what_is_asked() {
            let (d, mut app) = app("item", 100 * KB as u64).await;
            let (h, net) = crate::net::left(&app.store.dirs, &app.gate, 60 * KB, 1);
            Arc::get_mut(&mut app).unwrap().net = net;
            let here = |app: &App| app.net.state().1;
            assert_eq!(here(&app), 60 * KB as u64);
            let rows = cache_rows(&app);
            assert_eq!((&rows[0].hx, rows[0].asked), (&h, Asked::No));
            assert!(!rows[0].pinned && !rows[0].watched);
            let (big, bid) = info_of(&d, &[("big.mkv", vec![2; 60 * KB])]);
            let (small, sid) = info_of(&d, &[("small.mkv", vec![3; 30 * KB])]);
            asks(&app, A, bid, Value::Null).await;
            turn(&app, &[&big]).await;
            assert_eq!(state(&app, A, bid), "no full");
            asks(&app, A, sid, Value::Null).await;
            turn(&app, &[&small]).await;
            arrives(&app, sid, &[("small.mkv", &[3; 30 * KB])]).await;
            step(&app, &host(&app)).await;
            tick(&app).await;
            assert_eq!(state(&app, A, sid), "there", "both fit");
            assert_eq!(here(&app), 60 * KB as u64);
            // too much for both: what was asked for goes, although the item is older
            app.store.set_limit(80 * KB as u64);
            tick(&app).await;
            step(&app, &host(&app)).await;
            assert_eq!(state(&app, A, sid), "no cleared");
            assert_eq!(here(&app), 60 * KB as u64);
            // and when it is too much by itself it goes like a torrent of the owner's
            app.store.set_limit(50 * KB as u64);
            tick(&app).await;
            assert_eq!(here(&app), 0);
            let _ = std::fs::remove_dir_all(&d);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_nearly_full_disk_clears_what_was_asked_for_first() {
            let (d, mut app) = app("disk", 1 << 30).await;
            let free = Arc::new(AtomicU64::new(DISK_MARGIN * 2));
            let f = free.clone();
            let space = crate::space::Space::counting(move || (f.load(Ordering::SeqCst), 0));
            Arc::get_mut(&mut app).unwrap().space = Some(space);
            let a = vec![1u8; 40 * KB];
            let (his, hid) = info_of(&d, &[("his.mkv", a.clone())]);
            let (info, id) = info_of(&d, &[("a.mkv", vec![3; 30 * KB])]);
            owns(&app, &his, &[("his.mkv", &a)]).await;
            let read = |at| {
                let app = app.clone();
                async move {
                    app.space.as_ref().unwrap().refresh(at);
                    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                }
            };
            let t0 = std::time::Instant::now();
            read(t0).await;
            asks(&app, A, id, Value::Null).await;
            turn(&app, &[&info]).await;
            assert_eq!(state(&app, A, id), "fetching");
            free.store(DISK_MARGIN - 1, Ordering::SeqCst);
            read(t0 + crate::space::EVERY * 2).await;
            step(&app, &host(&app)).await;
            step(&app, &host(&app)).await;
            assert_eq!(state(&app, A, id), "no cleared");
            assert!(app.store.entry(&hex(id)).is_none());
            let e = app.store.entry(&hex(hid)).unwrap();
            assert_eq!(have_now(&app, hid, &e).unwrap(), [40 * KB as u64]);
            let _ = std::fs::remove_dir_all(&d);
        }

        fn rid(app: &App, pid: &str, id: Id20) -> Rid {
            crate::nearby::unhex(line(app, pid, id)["rid"].as_str().unwrap()).unwrap()
        }

        /// The owner takes a request away, with its data.
        fn removed(app: &App, pid: &str, id: Id20) {
            let rid = rid(app, pid, id);
            host(app).must(&app.store, |w| w.remove(&rid, true));
        }

        fn chmod(p: &Path, mode: &str) {
            let c = std::process::Command::new("chmod")
                .arg(mode)
                .arg(p)
                .status();
            assert!(c.unwrap().success());
        }

        /// The owner has watched all of it; last used at `at`.
        fn has_watched(app: &App, id: Id20, at: u64) {
            let files = (0..modes(app, id).len()).collect();
            let told = watched::Told {
                files,
                watched: true,
            };
            let done = app
                .store
                .tell_watched(id, &told, now(), |_| watched::Open::Nobody);
            done.unwrap();
            let mut idx = app.store.index.lock().unwrap();
            idx.torrents.get_mut(&hex(id)).unwrap().last_used = at;
        }

        fn have(app: &App, id: Id20) -> Vec<u64> {
            have_now(app, id, &app.store.entry(&hex(id)).unwrap()).unwrap_or_default()
        }

        fn kb(n: &[u64]) -> Vec<u64> {
            n.iter().map(|n| n * KB as u64).collect()
        }

        /// The owner's a.mkv, and b.mkv and c.mkv beside it that were asked for; all of it is here. Pieces of 16 KiB.
        async fn his_and_asked(app: &Arc<App>, d: &Path, n: u8, files: Value) -> Id20 {
            let of = |x: u8, len: usize| vec![x + n; len * KB];
            let (a, b, c) = (of(1, 40), of(2, 60), of(3, 40));
            let all = [
                ("a.mkv", a.clone()),
                ("b.mkv", b.clone()),
                ("c.mkv", c.clone()),
            ];
            let (info, id) = info_of(d, &all);
            owns(app, &info, &[("a.mkv", &a)]).await;
            asks(app, A, id, files).await;
            turn(app, &[&info]).await;
            arrives(app, id, &[("b.mkv", &b), ("c.mkv", &c)]).await;
            step(app, &host(app)).await;
            assert_eq!(state(app, A, id), "there");
            id
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn what_the_owner_plays_while_another_is_undone_stays() {
            let (d, app) = app("anew", 1 << 30).await;
            let b = vec![9u8; 40 * KB];
            let (info, tid) = info_of(&d, &[("t.mkv", b.clone())]);
            asks(&app, A, tid, Value::Null).await;
            turn(&app, &[&info]).await;
            arrives(&app, tid, &[("t.mkv", &b)]).await;
            step(&app, &host(&app)).await;
            // one that is undone before it, in the order of the hashes
            let mut n = 0;
            let first = loop {
                let id = his_and_asked(&app, &d, n, json!([1])).await;
                if id.0 < tid.0 {
                    break id;
                }
                n += 1;
            };
            removed(&app, A, first);
            removed(&app, A, tid);
            let host = host(&app);
            {
                let _g = app.store.ops.lock().await;
                // the second begins when the first waits for the disk
                tokio::join!(carry_out(&app, &host), async {
                    assert!(host.read(|w| w.pending().len()) == 2);
                    played(&app, &hex(tid), 0);
                });
            }
            settled(&app, first).await;
            assert!(have(&app, first)[1] < 60 * KB as u64);
            assert_eq!(have(&app, tid), kb(&[40]));
            for _ in 0..3 {
                step(&app, &host).await;
            }
            assert_eq!(have(&app, tid), kb(&[40]));
            let _ = std::fs::remove_dir_all(&d);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_file_the_disk_cannot_cut_stays_whole_and_is_not_tried_for_ever() {
            let (d, app) = app("nohole", 1 << 30).await;
            let id = his_and_asked(&app, &d, 0, json!([1])).await;
            let b = app.store.torrent_dir(&hex(id)).join("b.mkv");
            chmod(&b, "444");
            removed(&app, A, id);
            step(&app, &host(&app)).await;
            settled(&app, id).await;
            assert_eq!(have(&app, id), kb(&[40, 60, 40]));
            assert_eq!(std::fs::read(&b).unwrap(), vec![2; 60 * KB]);
            assert_eq!(modes(&app, id), [Mode::Stream; 3]);
            assert!(host(&app).read(|w| w.pending().is_empty()));
            let left = Asked::Part {
                bytes: 60 * KB as u64,
                alone: 0,
                run: None,
            };
            assert_eq!(now_asked(&app)[&id], left, "asked for, and no room");
            let _ = std::fs::remove_dir_all(&d);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn after_a_cut_that_failed_every_piece_is_checked() {
            let (d, app) = app("cutfails", 1 << 30).await;
            let id = his_and_asked(&app, &d, 0, json!([1, 2])).await;
            let dir = app.store.torrent_dir(&hex(id));
            chmod(&dir, "555"); // c.mkv cannot be deleted, b.mkv can be cut
            removed(&app, A, id);
            step(&app, &host(&app)).await;
            chmod(&dir, "755");
            settled(&app, id).await;
            let now = have(&app, id);
            assert_eq!(now[0], 40 * KB as u64);
            assert!(now[1] < 32 * KB as u64 && now[2] > 0, "{now:?}");
            assert_eq!(std::fs::read(dir.join("c.mkv")).unwrap(), vec![3; 40 * KB]);
            assert!(host(&app).read(|w| w.pending().is_empty()));
            arrives(&app, id, &[]).await;
            assert_eq!(have(&app, id), now, "what it claims is there");
            let _ = std::fs::remove_dir_all(&d);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn what_was_asked_for_is_cleared_also_when_the_book_cannot_be_saved() {
            let (d, app) = app("fullbook", 1 << 30).await;
            let id = his_and_asked(&app, &d, 0, json!([1])).await;
            let book = d.join("index").join("wants.json");
            std::fs::remove_file(&book).unwrap();
            std::fs::create_dir_all(book.join("x")).unwrap(); // nothing can take its place
            {
                let _g = app.store.ops.lock().await;
                clear_part(&app, &hex(id)).await;
            }
            assert!(!host(&app).save(&app.store));
            settled(&app, id).await;
            let now = have(&app, id);
            assert_eq!((now[0], now[2]), (40 * KB as u64, 40 * KB as u64));
            assert!(now[1] < 32 * KB as u64, "{now:?}");
            let _ = std::fs::remove_dir_all(&d);
        }

        /// What is watched to the end goes, the oldest first, and what is not stays, though it is older.
        #[tokio::test(flavor = "multi_thread")]
        async fn a_watched_torrent_makes_room_and_no_other() {
            let (d, app) = app("watched", 130 * KB as u64).await;
            let one = |n: u8| ("x.mkv", vec![n; 40 * KB]);
            let mut ids = vec![];
            for n in 0..3 {
                let (info, _) = info_of(&d, &[one(n)]);
                ids.push(owns(&app, &info, &[("x.mkv", &one(n).1)]).await);
            }
            has_watched(&app, ids[1], 5);
            has_watched(&app, ids[2], 9);
            if let Some(t) = app
                .store
                .index
                .lock()
                .unwrap()
                .torrents
                .get_mut(&hex(ids[0]))
            {
                t.last_used = 1;
            }
            let (info, id) = info_of(&d, &[one(7)]);
            asks(&app, A, id, Value::Null).await;
            turn(&app, &[&info]).await;
            assert_eq!(state(&app, A, id), "fetching");
            assert!(!app.store.torrent_dir(&hex(ids[1])).exists());
            assert!(!app.store.entry(&hex(ids[1])).unwrap().cached);
            assert_eq!(have(&app, ids[0]), kb(&[40]));
            assert_eq!(have(&app, ids[2]), kb(&[40]), "no more than needed");
            let _ = std::fs::remove_dir_all(&d);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_request_that_ends_while_it_makes_room_clears_no_more() {
            let (d, app) = app("ends", 100 * KB as u64).await;
            let one = |n: u8, len: usize| ("x.mkv", vec![n; len * KB]);
            let mut ids = vec![];
            for n in 0..2 {
                let (info, id) = info_of(&d, &[one(n, 40)]);
                ids.push(owns(&app, &info, &[("x.mkv", &one(n, 40).1)]).await);
                has_watched(&app, id, 5 + u64::from(n));
            }
            let (info, id) = info_of(&d, &[one(7, 90)]);
            asks(&app, A, id, Value::Null).await;
            let host = host(&app);
            let looks = step(&app, &host).await;
            let f = Found {
                info,
                peers: vec![],
            };
            {
                let _g = app.store.ops.lock().await;
                let first = TorrentIdOrHash::Hash(ids[0]);
                tokio::join!(begin(&app, &host, &looks[0], Some(&f)), async {
                    while app.session.get(first).is_some() {
                        tokio::task::yield_now().await;
                    }
                    host.must(&app.store, |w| w.drop_own(A, &looks[0].rid, 5));
                });
            }
            assert!(!app.store.entry(&hex(ids[0])).unwrap().cached);
            assert_eq!(have(&app, ids[1]), kb(&[40]), "for nothing");
            assert!(app.store.entry(&hex(id)).is_none());
            let _ = std::fs::remove_dir_all(&d);
        }

        /// Three watched films of 40 KB, and a disk with 10 KB beside the margin and what `more` says.
        async fn films(name: &str, more: Arc<AtomicU64>) -> (PathBuf, Arc<App>, Vec<Id20>) {
            let (d, mut app) = app(name, 1 << 30).await;
            let free = move || DISK_MARGIN + 10 * KB as u64 + more.load(Ordering::Relaxed);
            let space = crate::space::Space::counting(move || (free(), 0));
            Arc::get_mut(&mut app).unwrap().space = Some(space);
            let mut ids = vec![];
            for n in 0..3 {
                let film = [("x.mkv", vec![n; 40 * KB])];
                let (info, id) = info_of(&d, &film);
                ids.push(owns(&app, &info, &[("x.mkv", &film[0].1)]).await);
                has_watched(&app, id, 5 + u64::from(n));
            }
            (d, app, ids)
        }

        /// The disk is read again, as `n` readings after `t0`, and the runner has its turn.
        async fn reads(app: &Arc<App>, t0: std::time::Instant, n: u32, infos: &[&[u8]]) {
            let at = t0 + crate::space::EVERY * 2 * n;
            app.space.as_ref().unwrap().refresh(at);
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            turn(app, infos).await;
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_disk_that_does_not_get_freer_costs_one_watched_torrent() {
            let more = Arc::new(AtomicU64::new(0));
            let (d, mut app, ids) = films("snapshots", more.clone()).await;
            let of = |n: u8| info_of(&d, &[("x.mkv", vec![n; 30 * KB])]);
            let (one, two, three) = (of(7), of(8), of(9));
            let infos: [&[u8]; 3] = [&one.0, &two.0, &three.0];
            asks(&app, A, one.1, Value::Null).await;
            asks(&app, B, two.1, Value::Null).await;
            let t0 = std::time::Instant::now();
            reads(&app, t0, 0, &infos).await;
            assert!(!app.store.entry(&hex(ids[0])).unwrap().cached);
            reads(&app, t0, 1, &infos).await;
            assert_ne!(state(&app, A, one.1), "no full", "it is read once more");
            for n in 2..6 {
                reads(&app, t0, n, &infos).await;
            }
            let left = |app: &App| {
                assert_eq!(have(app, ids[1]), kb(&[40]));
                assert_eq!(have(app, ids[2]), kb(&[40]));
            };
            assert_eq!(state(&app, A, one.1), "no full");
            assert_eq!(state(&app, B, two.1), "no full");
            left(&app);
            // over a restart too
            let book = Host::load(&d.join("index"), now()).map(Arc::new);
            Arc::get_mut(&mut app).unwrap().wants = book;
            crate::want_host::settle(&app, true);
            asks(&app, A, three.1, Value::Null).await;
            for n in 6..9 {
                reads(&app, t0, n, &infos).await;
            }
            assert_eq!(state(&app, A, three.1), "no full");
            left(&app);
            // clearly more room, and it goes on
            more.store(crate::wants::CLEARLY_MORE, Ordering::Relaxed);
            asks(&app, B, three.1, Value::Null).await;
            for n in 9..12 {
                reads(&app, t0, n, &infos).await;
            }
            assert_eq!(state(&app, B, three.1), "fetching");
            left(&app);
            let _ = std::fs::remove_dir_all(&d);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_disk_that_gets_freer_a_little_later_is_enough() {
            let more = Arc::new(AtomicU64::new(0));
            let (d, app, ids) = films("later", more.clone()).await;
            let (info, id) = info_of(&d, &[("x.mkv", vec![7; 30 * KB])]);
            asks(&app, A, id, Value::Null).await;
            let t0 = std::time::Instant::now();
            reads(&app, t0, 0, &[&info]).await;
            reads(&app, t0, 1, &[&info]).await;
            more.store(40 * KB as u64, Ordering::Relaxed);
            for n in 2..4 {
                reads(&app, t0, n, &[&info]).await;
            }
            assert_eq!(state(&app, A, id), "fetching");
            assert!(!app.store.entry(&hex(ids[0])).unwrap().cached);
            assert_eq!(have(&app, ids[1]), kb(&[40]));
            let _ = std::fs::remove_dir_all(&d);
        }

        /// Both sides of it: `want_ask.rs` asks over a connection, `want_host.rs` answers.
        #[tokio::test(flavor = "multi_thread")]
        async fn ask_look_and_drop_go_round() {
            use crate::{remotes::Scope, want_ask as wa};
            let (d, app) = app("round", 1 << 30).await;
            let (_, id) = info_of(&d, &[("a.mkv", vec![1u8; 48 * KB])]);
            let h = wa::tests::host_at(door(&app).await, [1; 32], A);
            let me = wa::Asker::default();
            me.note_list(&h, br#"{"v":1,"torrents":[],"fetch":1}"#, h.ip, 0);
            let to = Scope::TestLoopback;
            let body = json!({ "hash": hex(id), "name": "A film", "files": [0] }).to_string();
            let (op, _) = wa::ask_body(body.as_bytes()).unwrap();
            let b = me.ask(to, &h, Some(false), &op, 0).await.unwrap();
            let l = &b["wants"][0];
            assert_eq!((&l["n"], &l["h"]), (&json!("A film"), &json!(hex(id))));
            assert_eq!(l["state"], "line");
            assert_eq!(b["ask"], false);
            let look = json!({ "v": 1, "op": "look" });
            let again = me.ask(to, &h, Some(false), &look, 0).await.unwrap();
            assert_eq!(again, b, "the answer just had");
            let op = json!({ "v": 1, "op": "drop", "rid": l["rid"] });
            let b = me.ask(to, &h, Some(false), &op, 0).await.unwrap();
            assert_eq!(b["wants"], json!([]));
            // no longer allowed there
            {
                let mut n = app.nearby.as_ref().unwrap().lock().unwrap();
                let off = PairChange::Fetch(false);
                n.set_fetch(A, off, |_| Ok::<_, ()>(())).unwrap();
            }
            assert_eq!(
                me.ask(to, &h, Some(false), &op, 0).await,
                Err(wa::Fail::NotAllowed)
            );
            let _ = std::fs::remove_dir_all(&d);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_file_the_owner_keeps_of_an_asked_torrent_stays() {
            let (d, app) = app("keeps", 1 << 30).await;
            let (a, b) = (vec![1u8; 48 * KB], vec![2u8; 60 * KB]);
            let (info, id) = info_of(&d, &[("a.mkv", a.clone()), ("b.mkv", b.clone())]);
            asks(&app, A, id, Value::Null).await;
            turn(&app, &[&info]).await;
            arrives(&app, id, &[("a.mkv", &a), ("b.mkv", &b)]).await;
            step(&app, &host(&app)).await;
            assert!(!shown(&app, Some(B), id).0);
            set_mode(&app, &hex(id), Some(0), Mode::Keep).await.unwrap();
            let kept = || {
                let e = app.store.entry(&hex(id)).unwrap();
                app.store.kept_path(&e.files[0])
            };
            for _ in 0..200 {
                if kept().is_some() {
                    break;
                }
                tick(&app).await;
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            let path = kept().expect("kept");
            settled(&app, id).await;
            assert!(shown(&app, Some(B), id).0, "his torrent now");
            removed(&app, A, id);
            for _ in 0..3 {
                step(&app, &host(&app)).await;
                settled(&app, id).await;
            }
            assert_eq!(std::fs::read(&path).unwrap(), a);
            let e = app.store.entry(&hex(id)).unwrap();
            assert_eq!(
                (e.files[0].mode, e.files[1].mode),
                (Mode::Keep, Mode::Stream)
            );
            let now = have(&app, id);
            assert!(
                now[0] == 48 * KB as u64 && now[1] < 16 * KB as u64,
                "{now:?}"
            );
            assert!(host(&app).read(|w| w.pending().is_empty() && !w.marked(&id, None)));
            let _ = std::fs::remove_dir_all(&d);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn the_owners_download_goes_first_while_it_gets_something() {
            let (d, mut app) = app("first", 1 << 30).await;
            let start = std::time::Instant::now() - std::time::Duration::from_secs(100);
            Arc::get_mut(&mut app).unwrap().clock = start;
            let (his, hid) = info_of(&d, &[("his.mkv", vec![1; 40 * KB])]);
            let (info, id) = info_of(&d, &[("a.mkv", vec![2; 40 * KB])]);
            owns(&app, &his, &[]).await;
            set_mode(&app, &hex(hid), None, Mode::Warm).await.unwrap();
            asks(&app, A, id, Value::Null).await;
            tick(&app).await;
            turn(&app, &[&info]).await;
            assert_eq!(state(&app, A, id), "line held");
            assert!(app.store.entry(&hex(id)).is_none());
            // nothing came for a minute
            app.pressure.lock().unwrap().his_wait(60);
            tick(&app).await;
            for _ in 0..2 {
                turn(&app, &[&info]).await;
            }
            assert_eq!(state(&app, A, id), "fetching");
            let wants = |id| {
                let h = app.session.get(TorrentIdOrHash::Hash(id)).unwrap();
                h.only_files().is_none_or(|f| !f.is_empty()) && run_of(&h) != Run::Paused
            };
            tick(&app).await;
            assert!(wants(id) && wants(hid));
            // his gets something again
            app.store.set_fetched_base(hid, 1 << 20);
            tick(&app).await;
            step(&app, &host(&app)).await;
            assert_eq!(state(&app, A, id), "fetching held");
            assert!(!wants(id) && wants(hid));
            // he pauses it
            let mut idx = app.store.index.lock().unwrap();
            idx.torrents.get_mut(&hex(hid)).unwrap().files[0].held = true;
            drop(idx);
            assert!(his_downloads(&app).is_empty());
            let _ = std::fs::remove_dir_all(&d);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn what_the_owner_sets_back_to_stream_is_not_taken_up_again() {
            let (d, app) = app("back", 1 << 30).await;
            let (info, id) = info_of(&d, &[("a.mkv", vec![1; 40 * KB])]);
            asks(&app, A, id, Value::Null).await;
            turn(&app, &[&info]).await;
            assert_eq!(modes(&app, id), [Mode::Warm]);
            set_mode(&app, &hex(id), None, Mode::Stream).await.unwrap();
            for _ in 0..3 {
                turn(&app, &[&info]).await;
            }
            assert_eq!(modes(&app, id), [Mode::Stream], "it is his now, and stays");
            assert_eq!(state(&app, A, id), "no removed");
            assert!(shown(&app, Some(B), id).0);
            let _ = std::fs::remove_dir_all(&d);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_save_that_fails_changes_nothing() {
            let (d, app) = app("save", 1 << 30).await;
            std::fs::remove_dir_all(d.join("index")).unwrap();
            std::fs::write(d.join("index"), "not a directory").unwrap();
            let op = json!({ "v": 1, "op": "ask", "h": "11".repeat(20), "n": "a" });
            assert_eq!(says(&app, A, op).await.0, 500);
            assert!(host(&app).read(|w| w.is_empty()));
            let _ = std::fs::remove_dir_all(&d);
        }
    }
}
