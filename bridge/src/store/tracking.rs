use super::*;
use crate::trackers::{Act, At};

/// A tracker list checked now (`trackers::filter`), and what it taught this run remembered.
/// Every one is kept (`keep`); only the usable ones go to librqbit (a log line for the rest).
pub(super) async fn checked_trackers(
    app: &App,
    h: &str,
    list: &[String],
) -> crate::trackers::TrackerDecision {
    let d = crate::trackers::learn_given(&app.store.seen, list, |l| async move {
        crate::trackers::filter(&app.gate, &l).await
    })
    .await;
    log_check(h, list.len(), &d);
    d
}

fn log_check(h: &str, of: usize, d: &crate::trackers::TrackerDecision) {
    if d.refused > 0 {
        logln!(
            "Trackers: {} of {of} for {h} not used (not public); kept, checked again later",
            d.refused
        );
    }
    if d.skipped > 0 {
        logln!(
            "Trackers: {} of {of} for {h} did not resolve; kept, not used until they do",
            d.skipped
        );
    }
    if d.over > 0 {
        logln!(
            "Trackers: {} of {of} for {h} not kept (over the limit, or too long)",
            d.over
        );
    }
}

/// The stored trackers of a torrent that librqbit may use in this run. The stored list never
/// changes here. A torrent that is not private also gets up to 12 usable public-list trackers
/// (`trackers::public_list`, checked the same way) beside its own, and only those when none of its
/// own is usable (0.8.0; before, only then); they are never stored. Whether a handle has them is
/// read off the handle (`trackers::fallback_in_use`, `public_in_use`), not remembered here.
/// Nothing is resolved here (a
/// load runs under `ops`, which every route waits on): what this run has not checked yet is
/// handed to `tracker_upkeep`, which checks it and loads a paused torrent again if that changes
/// what it gets.
pub(super) fn session_trackers(app: &App, stored: &[String], private: bool) -> Vec<String> {
    let load = crate::trackers::view(
        &app.store.seen.lock().unwrap(),
        stored,
        private,
        &crate::trackers::public_list(),
        None,
        false,
        std::time::Instant::now(),
    )
    .load;
    if queue_asks(&app.store, load.ask) {
        app.store.upkeep.notify_one();
    }
    load.given
}

/// Queue a load's asks for `tracker_upkeep`, each name once: every load of a torrent that is not
/// private leaves the public names it lacks, and a temporary run (`--no-cache`) has no upkeep to
/// take them (it then gets public trackers only when a request waits for them, `ask_first`).
/// Whether anything was asked.
fn queue_asks(store: &Store, ask: Vec<String>) -> bool {
    if ask.is_empty() {
        return false;
    }
    let mut q = store.to_ask.lock().unwrap();
    for t in ask {
        if !q.contains(&t) {
            q.push(t);
        }
    }
    true
}

/// A changed public list (`tracklist::apply`): its new names are checked by `tracker_upkeep`, as a
/// load's asks are; nothing is given to librqbit before a check found it usable.
pub fn ask_later(app: &App, names: Vec<String>) {
    if queue_asks(&app.store, names) {
        app.store.upkeep.notify_one();
    }
}

/// Check those of `list` this run has not checked yet (or not lately), within the deadline: at
/// most `MAX_NAMES` in one round, in lists of 32, none dropped. What one round could not take goes
/// back to `tracker_upkeep`, ahead of what was asked meanwhile, which asks it next. Whether
/// anything went back. Never called under `ops`.
pub(super) async fn ask_trackers(app: &App, list: &[String]) -> bool {
    ask_with(&app.store, list, |l| async move {
        crate::trackers::filter_many(&app.gate, &l).await.0
    })
    .await
}

/// `ask_trackers` with the resolver `check` (`filter_many` at run time).
async fn ask_with<F, Fut>(store: &Store, list: &[String], check: F) -> bool
where
    F: FnOnce(Vec<Vec<String>>) -> Fut,
    Fut: std::future::Future<Output = Vec<crate::trackers::TrackerDecision>>,
{
    let ask = store
        .seen
        .lock()
        .unwrap()
        .split(list, std::time::Instant::now())
        .1;
    let left = crate::trackers::learn(&store.seen, ask, check).await;
    if left.is_empty() {
        return false;
    }
    store.to_ask.lock().unwrap().splice(0..0, left);
    store.upkeep.notify_one();
    true
}

/// Does an upkeep pass that was woken go on to reload handles (`refresh_trackers`) after its
/// round of asks? Not while asks are left for the next round, which follows at once: the reloads
/// wait for the last round, so a long list costs one pass of at most `RELOADS_PER_PASS`, not one
/// per round.
fn refresh_after(asks_left: bool) -> bool {
    !asks_left
}

/// Before a load that a request waits for (play, mode, resume), and before `ops` is taken: check
/// now, within the one 3 s deadline, what the load would otherwise leave for later (after a start
/// with no network, its trackers until the next pass). A torrent already loaded needs nothing.
pub async fn prepare_load(app: &App, hx: &str) {
    let Ok(id) = Id20::from_str(hx) else {
        return;
    };
    prepare_motes(app, hx, id);
    if app.session.get(TorrentIdOrHash::Hash(id)).is_some() {
        return;
    }
    let Some(e) = app.store.entry(hx) else {
        return;
    };
    let private = app.store.private_of(&app.session, id);
    crate::trackers::learn_for_load(
        &app.store.seen,
        &e.trackers,
        private,
        std::time::Instant::now(),
        |l| async move { crate::trackers::filter_many(&app.gate, &l).await.0 },
    )
    .await;
}

/// Asks the paired bridges that lend what they hold of this torrent, loaded or not. No request waits
/// for it: `follow_lenders` sets them on the torrent, running or not, once one holds a piece.
fn prepare_motes(app: &App, hx: &str, id: Id20) {
    if !app.pull.on() {
        return;
    }
    // before the bridges are read: one taken away from here on is not asked by this load
    let since = app.pull.generation();
    let hosts = app
        .nearby
        .as_ref()
        .map(|n| n.lock().unwrap().data.hosts.clone())
        .unwrap_or_default();
    if app.store.entry(hx).is_none() {
        return;
    }
    // no bridge that allowed this one left: `prepare` lets go of the lenders
    let private = app.store.private_of(&app.session, id);
    let info = app.store.info_path(hx);
    let g = move || crate::relay_pull::geometry_of(&std::fs::read(info).ok()?, id);
    let _ = app.pull.prepare_since(id.0, private, g, hosts, since);
}

/// Follows what the lenders say, for as long as the bridge runs: a torrent one of them holds pieces
/// of has them as one more peer, beside the ordinary ones, and loses them when the setting goes off
/// or none is left (`Pull::give`; a handle loaded later gets them in `add_stored`).
pub async fn follow_lenders(app: Arc<App>) {
    let mut changed = app.pull.changed();
    let again = app.pull.again();
    loop {
        tokio::select! {
            r = changed.changed() => if r.is_err() { return },
            () = again.notified() => {}
        }
        // several changes at once (a lender's answers, a connection that ends) are one look
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        changed.borrow_and_update();
        let all = app
            .session
            .with_torrents(|it| it.map(|(_, h)| h.clone()).collect::<Vec<_>>());
        for h in all {
            app.pull.give(&app.session, &h, || handle_private(&h));
        }
        app.pull.relist();
    }
}

/// `prepare_load` for several torrents a request will load (resume all), before `ops`: one check
/// of everything they lack, within the one 3 s deadline in all.
pub(super) async fn prepare_loads(app: &App, hxs: &[String]) {
    let loads: Vec<(Vec<String>, bool)> = hxs
        .iter()
        .filter_map(|hx| Some((hx, Id20::from_str(hx).ok()?)))
        .filter(|(_, id)| app.session.get(TorrentIdOrHash::Hash(*id)).is_none())
        .filter_map(|(hx, id)| {
            let trackers = app.store.entry(hx)?.trackers;
            Some((trackers, app.store.private_of(&app.session, id)))
        })
        .collect();
    if loads.is_empty() {
        return;
    }
    let checked = crate::trackers::learn_for_loads(
        &app.store.seen,
        &loads,
        std::time::Instant::now(),
        |lists| async move { crate::trackers::filter_many(&app.gate, &lists).await.0 },
    )
    .await;
    if checked {
        // A torrent already loaded (paused) may share a tracker this check found usable: upkeep
        // reloads it, as it would have after a load that left the tracker to ask.
        app.store.upkeep.notify_one();
    }
}

/// Should this loaded handle be loaded again for its trackers (`trackers::view`), from what this
/// run knows (no lookup)? Whether it is private comes from the handle: no disk read here. Whether
/// it ran in this run (`Runtime::ran`), from memory.
pub(super) fn reload_of(app: &App, h: &Handle, stored: &[String]) -> crate::trackers::Reload {
    let private = handle_private(h);
    let ran = app.store.ran(h.info_hash());
    let seen = app.store.seen.lock().unwrap();
    need_of(&seen, None, h, private, ran, stored)
}

/// `reload_of` with the parsed sets of `Seen` made once for a whole pass (`known`).
fn need_of(
    seen: &crate::trackers::Seen,
    known: Option<&crate::trackers::Known>,
    h: &Handle,
    private: bool,
    ran: bool,
    stored: &[String],
) -> crate::trackers::Reload {
    let handle = handle_trackers(h);
    crate::trackers::view_with(
        seen,
        known,
        stored,
        private,
        &crate::trackers::public_list(),
        Some(&handle),
        ran,
        std::time::Instant::now(),
    )
    .held
    .map_or(crate::trackers::Reload::Keep, crate::trackers::Held::need)
}

/// At most this many handles are loaded again for their trackers in one upkeep pass: each one
/// takes it out of the session and checks a sample of its pieces (`Removed::load`).
const RELOADS_PER_PASS: usize = 4;
/// A pass that left handles to load again comes back for them after this long.
const RELOAD_AGAIN: std::time::Duration = std::time::Duration::from_secs(120);

/// Which handles one `tracker_upkeep` pass loads again: those paused and unread (`cands`: index,
/// what `Held::need` said, paused and nobody reads it) with a refused tracker first, then those
/// with a gain, at most `limit` in all; the rest wait for a later pass.
fn pick_reloads(cands: &[(usize, crate::trackers::Reload, bool)], limit: usize) -> Vec<usize> {
    use crate::trackers::Reload;
    let of = |want: Reload| {
        cands
            .iter()
            .filter(move |(_, r, idle)| *r == want && *idle)
            .map(|(i, _, _)| *i)
    };
    of(Reload::Refused)
        .chain(of(Reload::Gain))
        .take(limit)
        .collect()
}

/// A handle, as one pass sees it.
#[derive(Clone, Copy, Debug)]
struct Cand {
    need: crate::trackers::Reload,
    run: Run,
    /// It can be loaded again now.
    now: bool,
    /// It cannot now, but once its check, its reader or the sync of its data has ended.
    wait: bool,
}

/// Which handles this pass loads again, by their index, and whether another pass has to come back soon. After the
/// gate opened, running ones go first, and one that has to wait keeps the passes coming: the ordinary passes leave a
/// running torrent alone, so it would stay without trackers until its next pause.
fn this_pass(cands: &[Cand], at: At) -> (Vec<usize>, bool) {
    let opened = at == At::Opened;
    let of = |running: bool| -> Vec<(usize, crate::trackers::Reload, bool)> {
        let all = cands.iter().enumerate();
        all.filter(|(_, c)| (opened && c.run.runs()) == running)
            .map(|(i, c)| (i, c.need, c.now))
            .collect()
    };
    let mut all = pick_reloads(&of(true), usize::MAX);
    all.extend(pick_reloads(&of(false), usize::MAX));
    let waits = opened && cands.iter().any(|c| c.wait);
    let more = waits || all.len() > RELOADS_PER_PASS;
    all.truncate(RELOADS_PER_PASS);
    (all, more)
}

/// How a check of every stored tracker went.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Recheck {
    /// Not one name answered: the network is not up yet. Nothing was changed.
    Offline,
    /// Checked; this many trackers did not resolve and are kept, skipped for now.
    Done { skipped: usize },
}

/// The first wait after a start-up pass that found no network, doubled each time it still finds
/// none, up to `OFFLINE_MAX`.
const OFFLINE_FIRST: std::time::Duration = std::time::Duration::from_secs(15);
const OFFLINE_MAX: std::time::Duration = std::time::Duration::from_secs(300);
/// While stored trackers do not resolve, they are all checked again this often.
const SKIPPED_AGAIN: std::time::Duration = std::time::Duration::from_secs(30 * 60);

/// How long to wait after `r` before the next look. `backoff` is the next wait while offline,
/// reset once the network answers. After a pass that answered, the next look comes after
/// `SKIPPED_AGAIN`, and checks again only if some answer may have changed by then
/// (`Seen::recheck_due`: a name that did not answer, or one refused for a private answer).
fn next_recheck(r: Recheck, backoff: &mut std::time::Duration) -> std::time::Duration {
    match r {
        Recheck::Offline => {
            let w = *backoff;
            *backoff = (w * 2).min(OFFLINE_MAX);
            w
        }
        Recheck::Done { .. } => {
            *backoff = OFFLINE_FIRST;
            SKIPPED_AGAIN
        }
    }
}

/// Check every stored torrent's trackers again (one bounded resolution pass over the distinct
/// names) and remember which librqbit may use in this run. Nothing stored changes: a tracker
/// refused now (a private answer) or silent (no network yet) is asked again later. A pass in
/// which no name answers at all says so (`Recheck::Offline`): a start at login may come before
/// the network.
pub(super) async fn recheck_trackers(app: &App) -> Recheck {
    // no name may be asked for; `tracker_upkeep` comes again when the gate opens
    if app.gate.closed() {
        return Recheck::Offline;
    }
    let lists: Vec<Vec<String>> = app
        .store
        .index
        .lock()
        .unwrap()
        .torrents
        .values()
        .filter(|e| !e.trackers.is_empty())
        .map(|e| e.trackers.clone())
        .collect();
    let any = !app.store.index.lock().unwrap().torrents.is_empty();
    if !any {
        // A fresh install: the public list is checked in the background (`tracker_upkeep`), not
        // here, which the listener waits for; the first add then knows it.
        app.store
            .to_ask
            .lock()
            .unwrap()
            .extend(crate::trackers::public_list());
        app.store.upkeep.notify_one();
        return Recheck::Done { skipped: 0 };
    }
    // The public list is checked in the same pass, first: names are looked up in list order, at
    // most `MAX_NAMES`, and in a large library the last list is the one left out.
    let lists: Vec<Vec<String>> = std::iter::once(crate::trackers::public_list())
        .chain(lists)
        .collect();
    // Offline, every name is only silent: remembered as such, so the loads that follow do not
    // each wait for the deadline.
    let (verdicts, answered) =
        crate::trackers::learn_all(&app.store.seen, &lists, |l| async move {
            crate::trackers::filter_many(&app.gate, &l).await
        })
        .await;
    let (mut refused, mut skipped) = (0, 0);
    for d in verdicts.iter().skip(1) {
        refused += d.refused;
        skipped += d.skipped;
    }
    if !answered {
        logln!("Trackers: no tracker name resolved (no network yet?); checking again later");
        return Recheck::Offline;
    }
    if refused > 0 {
        logln!("Trackers: {refused} stored tracker(s) not used (not public); kept");
    }
    if skipped > 0 {
        logln!("Trackers: {skipped} stored tracker(s) did not resolve; kept, checked again later");
    }
    Recheck::Done { skipped }
}

/// Of the trackers a handle was loaded with, the torrent's own (an index rebuilt from the handle
/// alone): all but public-list trackers (every URL ever on the list, `is_fallback`), so none is
/// ever stored, put in a magnet or shared. A private torrent is never given one, so all of its
/// handle's are its own, a URL that is also on the public list included (its next load could not
/// get it back otherwise). librqbit's `.session` keeps what a handle was given, so one
/// restored from an earlier run may hold that run's fallback, which this run never gave; every
/// fallback URL, of this run's list or an earlier one's (`is_fallback`), is left out then (a
/// torrent whose own were spelt like them gets them as its fallback anyway). An `http` one is left
/// out only of a handle from a run behind a proxy (`trackers::from_a_proxied_run`): in any other it
/// is the torrent's own, and a direct run would not give it back.
pub(super) fn own_trackers(given: Vec<String>, private: bool) -> Vec<String> {
    if private {
        return given;
    }
    let proxied = crate::trackers::from_a_proxied_run(&given);
    let own = |t: &String| {
        !crate::trackers::is_fallback(t) || !(proxied || crate::netguard::tracker_is_udp(t))
    };
    given.into_iter().filter(own).collect()
}

/// The trackers a loaded torrent was given, as strings.
pub(super) fn handle_trackers(h: &Handle) -> Vec<String> {
    h.shared().trackers.iter().map(|u| u.to_string()).collect()
}

/// After a later check: a torrent loaded with trackers this run refused, or lacking a usable one
/// (loaded while the network was down; public ones only as `Held::need` says), is loaded again with the right ones, if it is paused and
/// nobody reads it (`trackers::view`, `Held::need`, `action`); at most `RELOADS_PER_PASS` at a time, since each one
/// checks some of its data. A running one keeps its list until it is next paused, except after
/// the gate opened (`At::Opened`). Whether some were
/// left for a later pass (`this_pass`).
pub(super) async fn refresh_trackers(app: &App, at: At) -> bool {
    let _g = app.store.ops.lock().await;
    if app.store.exiting() {
        return false; // `pause_all` woke this: a take-out now would lose what `flush_all` is to write
    }
    let handles: Vec<(Handle, TorrentEntry)> = app
        .session
        .with_torrents(|it| it.map(|(_, h)| h.clone()).collect::<Vec<_>>())
        .into_iter()
        .filter_map(|h| {
            let e = app.store.entry(&hex(h.info_hash()))?;
            Some((h, e))
        })
        .collect();
    // What each needs, under one lock of `Seen` and its URLs parsed once for the pass.
    let privates: Vec<(bool, bool)> = handles
        .iter()
        .map(|(h, _)| (handle_private(h), app.store.ran(h.info_hash())))
        .collect();
    let needs: Vec<crate::trackers::Reload> = {
        let seen = app.store.seen.lock().unwrap();
        let known = seen.known();
        handles
            .iter()
            .zip(privates)
            .map(|((h, e), (private, ran))| {
                need_of(&seen, Some(&known), h, private, ran, &e.trackers)
            })
            .collect()
    };
    let cands: Vec<Cand> = handles
        .iter()
        .zip(needs)
        .map(|((h, _), r)| {
            let readers = app.store.any_readers(h.info_hash());
            let run = run_of(h);
            let act = crate::trackers::action(r, run, readers, at);
            // one whose data is being synced after its pause is left for when that ended (`leave`)
            let left = act == Act::Reload && app.store.saves.leave(h.info_hash());
            let due = act == Act::Reload && !left;
            // the whole info dict checked, not only that it is there: a reload with a torn one
            // fails and leaves a handle that worked unloaded, and here nothing forces it
            let idle = reload_made(due, || app.store.info_ok(h.info_hash())) == Made::Reload;
            Cand {
                need: r,
                run,
                now: idle,
                // one in error is not waited for: nothing says when that ends, and `apply` starts it anew
                wait: left || (act == Act::Later && run != Run::Errored),
            }
        })
        .collect();
    let (picked, more) = this_pass(&cands, at);
    for i in picked {
        let (h, e) = &handles[i];
        let id = h.info_hash();
        let hx = hex(id);
        logln!("Trackers: loading {hx} again with this run's trackers");
        let out = take_out(&app.session, &app.store, id, Resume::Keep).await;
        if !wants_data(e) {
            // loaded again when next asked for; its verified pieces wait for it on disk
            out.park(&app.store.dirs.engine, &app.store.unloaded).await;
        } else if let Err(err) = out.load(app).await {
            elogln!("cache: reloading {hx}: {}", err.logged());
        }
    }
    more
}

/// Is a reload due before this handle starts (`reload_refused`'s question, asked alone): it holds a
/// tracker this run refused and nobody reads it. A pre-roll asks it to start nothing that needs one.
pub(super) fn refused_reload_due(app: &App, h: &Handle, own: Option<usize>) -> bool {
    let id = h.info_hash();
    let run = run_of(h);
    let readers = app.store.readers_besides(id, own);
    let reloads =
        |need| crate::trackers::action(need, run, readers, At::BeforeStart) == Act::Reload;
    // Asked first, with the worst need: a live or read handle costs no walk of `Seen`.
    reloads(crate::trackers::Reload::Refused)
        && app
            .store
            .entry(&hex(id))
            .is_some_and(|e| reloads(reload_of(app, h, &e.trackers)))
}

/// Before a paused handle starts (a play, a lease, warm or keep): one holding a tracker this run
/// refused is loaded again first, so it never announces there. Only when nobody reads it (an open
/// stream holds the old handle); `own`: the file of a stream request asking, whose own `Opening`
/// does not count. With its info dict gone it is not taken out (its load would fail) and not
/// started either: the caller gets an error and the handle stays paused until the magnet is
/// added again (`reload_made`: `Made::Refuse`). The caller holds `ops`.
pub async fn reload_refused(app: &App, h: Handle, own: Option<usize>) -> Result<Handle, Fail> {
    let id = h.info_hash();
    let hx = hex(id);
    if app.store.exiting() {
        return Err(Fail::Busy("the bridge is stopping".into()));
    }
    let due = refused_reload_due(app, &h, own);
    let need = match reload_made(due, || app.store.has_info(&hx)) {
        Made::Reload => true,
        Made::Leave => false,
        Made::Refuse => return Err(refused_without_info(&app.store, id)),
    };
    reload_when(h, need, async {
        logln!("Trackers: {hx} holds a tracker refused in this run; loading it again first");
        // librqbit 9.1 deletes the piece bitfield with the handle; it is taken before and put
        // back before the load, so only a torrent still checking is hashed in full.
        let out = take_out(&app.session, &app.store, id, Resume::Keep).await;
        out.load(app)
            .await
            .inspect_err(|err| elogln!("cache: reloading {hx}: {}", err.logged()))
    })
    .await
}

/// What becomes of a tracker reload (`reload_made`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Made {
    /// None is due: the handle goes on as it is.
    Leave,
    /// Taken out and loaded again.
    Reload,
    /// Due, but its info dict is gone: not taken out (the load would fail and the torrent leave
    /// the session). `reload_refused` then refuses to start it (it holds a refused tracker);
    /// `refresh_trackers` leaves it as it is.
    Refuse,
}

/// Is a tracker reload that is `due` made? Only while the torrent's info dict is on disk
/// (`on_disk`, asked only when one is due: one metadata call, nothing parsed): the reload takes
/// the handle out and loads it again from that file, and without it the load fails and the torrent
/// leaves the session, to wait in `Store::unloaded` until its magnet is added again. A torn file
/// still gets through (the load then fails as before).
fn reload_made(due: bool, on_disk: impl FnOnce() -> bool) -> Made {
    match (due, due && on_disk()) {
        (false, _) => Made::Leave,
        (true, true) => Made::Reload,
        (true, false) => Made::Refuse,
    }
}

/// `reload_refused`'s answer for `Made::Refuse`: an error, said in the log once per torrent (the
/// tick asks every 2 s while it is wanted) until its metadata is noted again or it is forgotten.
fn refused_without_info(store: &Store, id: Id20) -> Fail {
    if store.say_no_info_once(id) {
        elogln!(
            "cache: {} holds a tracker refused in this run and its metadata is missing; not started",
            hex(id)
        );
    }
    Fail::NotFound("torrent metadata missing; add the magnet again".into())
}

/// What a caller of `reload_refused` goes on with: the handle it had when nothing is reloaded
/// (`need` false: `reload` never runs), else the new one, or nothing when the load failed. The
/// old handle is out of the session by then: streaming from it, selecting its files or unpausing
/// it would act on a deleted torrent, so it is never handed back.
async fn reload_when<H>(
    old: H,
    need: bool,
    reload: impl std::future::Future<Output = Result<H, Fail>>,
) -> Result<H, Fail> {
    if !need {
        return Ok(old);
    }
    drop(old);
    reload.await
}

/// Does `apply` go on to start the paused handle `old` after `reload_refused` answered `r`? Only
/// when nothing was reloaded: a new handle is checking its data (the next tick goes on with it),
/// and a failed reload left none (`old` is deleted; unpausing it would restart nothing real).
pub(super) fn start_after_reload<H>(
    old: &H,
    r: &Result<H, Fail>,
    same: impl Fn(&H, &H) -> bool,
) -> bool {
    matches!(r, Ok(n) if same(n, old))
}

/// Checks the stored trackers again while the start-up pass found no network (backing off), and
/// every `SKIPPED_AGAIN` while any answer may change (`Seen::recheck_due`: a name silent, or
/// refused for a private answer, which a captive portal gives), and reloads paused torrents whose
/// trackers changed. Woken early (`Store::upkeep`) by a load that left trackers to check, and by a
/// pause (and by the gate, when it opens), so a torrent that was read while its trackers changed gets them once it stops. Runs for
/// the whole run; resolves only here and in the add path, never under `ops`.
///
/// `gate`: the gate's state from before the check that gave `first`. `after_proxy`: the first direct run after one
/// behind a proxy (`List::starts`), whose running torrents get their own `udp:` trackers back too.
pub async fn tracker_upkeep(
    app: Arc<App>,
    first: Recheck,
    mut gate: tokio::sync::watch::Receiver<crate::egress::Pass>,
    after_proxy: bool,
) {
    let mut backoff = OFFLINE_FIRST;
    let mut r = first;
    // until a pass has reloaded all that the open gate has trackers for
    let mut at = At::Upkeep;
    let mut wait = next_recheck(r, &mut backoff);
    if after_proxy {
        at = At::Opened;
        wait = wait.min(OFFLINE_FIRST);
    }
    loop {
        let start = tokio::time::Instant::now();
        let woken = tokio::select! {
            _ = tokio::time::sleep(wait) => false,
            _ = app.store.upkeep.notified() => true,
            _ = crate::egress::opens(&mut gate) => {
                (r, backoff, at) = (Recheck::Offline, OFFLINE_FIRST, At::Opened);
                false
            }
        };
        if woken {
            let mut ask: Vec<String> = std::mem::take(&mut *app.store.to_ask.lock().unwrap());
            // first asked, first checked (a round takes at most `MAX_NAMES`; the rest come back)
            let mut once = HashSet::new();
            ask.retain(|t| once.insert(t.clone()));
            let left = ask_trackers(&app, &ask).await;
            let more = refresh_after(left) && refresh_trackers(&app, At::Upkeep).await;
            wait = wait.saturating_sub(start.elapsed());
            if more {
                wait = wait.min(RELOAD_AGAIN);
            }
            continue;
        }
        if r == Recheck::Offline || app.store.seen.lock().unwrap().recheck_due() {
            r = recheck_trackers(&app).await;
        }
        let more = r != Recheck::Offline && refresh_trackers(&app, at).await;
        if r != Recheck::Offline && !more {
            if let Some(l) = app.tracklist.as_ref().filter(|_| at == At::Opened) {
                l.mark(crate::trackers::proxied()).await;
            }
            at = At::Upkeep;
        }
        wait = next_recheck(r, &mut backoff);
        if more {
            wait = wait.min(RELOAD_AGAIN);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Nothing waits for a lender: `prepare_load` only starts the asking, and a lender is set on the
    /// handles in one place each for those loaded before and after it is known.
    #[test]
    fn no_load_waits_for_a_lender() {
        let code = include_str!("tracking.rs");
        let code = &code[..code.find("#[cfg(test)]").unwrap()];
        let sq: String = code.chars().filter(|c| !c.is_whitespace()).collect();
        for want in [
            "prepare_motes(app,hx,id);ifapp.session.get(",
            "letsince=app.pull.generation();lethosts=app",
            "letg=move||crate::relay_pull::geometry_of(&std::fs::read(info).ok()?,id);let_=app.pull.prepare_since(id.0,private,g,hosts,since);}",
            "forhinall{app.pull.give(&app.session,&h,||handle_private(&h));}",
        ] {
            assert_eq!(sq.matches(want).count(), 1, "{want}");
        }
        let load: String = include_str!("session.rs")
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect();
        assert_eq!(
            load.matches("app.pull.give(&app.session,&h,||private);Ok(h)}")
                .count(),
            1
        );
    }

    /// A round of more than `MAX_NAMES` asks gives the rest back to upkeep, ahead of what was asked
    /// while it ran, and wakes it; a round that took everything gives nothing back.
    #[tokio::test]
    async fn asks_left_by_a_round_go_back_first_and_wake_upkeep() {
        let d = std::env::temp_dir().join(format!("mote-ask-left-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let store = crate::store::test_support::test_store(&d);
        let many = |p: &str, n: usize| -> Vec<String> {
            (0..n)
                .map(|i| format!("udp://{p}{i}.example.org:6969/announce"))
                .collect()
        };
        let silent = |l: Vec<Vec<String>>| {
            l.iter()
                .map(|l| crate::netguard::decide_trackers(l, &HashMap::new(), &|_| false))
                .collect::<Vec<_>>()
        };
        let woken = |s: &Store| {
            let n = s.upkeep.notified();
            tokio::pin!(n);
            n.as_mut().enable()
        };
        // 512 or fewer: all taken, nothing back, upkeep not woken
        assert!(!ask_with(&store, &many("a", 512), |l| async move { silent(l) }).await);
        assert!(store.to_ask.lock().unwrap().is_empty());
        assert!(!woken(&store));
        // 600: the 88 left go back, before one asked while the round ran
        let ask = many("b", 600);
        let late = "udp://late.example.org:6969/announce".to_string();
        let left = ask_with(&store, &ask, |l| {
            store.to_ask.lock().unwrap().push(late.clone());
            async move { silent(l) }
        })
        .await;
        assert!(left);
        let queued = store.to_ask.lock().unwrap().clone();
        assert_eq!(queued.len(), 89);
        assert_eq!(queued[..88], ask[512..]);
        assert_eq!(queued[88], late);
        assert!(woken(&store), "upkeep woken for them");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn after_the_opening_running_ones_go_first_and_one_that_has_to_wait_stays_due() {
        use crate::trackers::Reload::*;
        let c = |need, run, now, wait| Cand {
            need,
            run,
            now,
            wait,
        };
        let mut all = vec![c(Refused, Run::Paused, true, false); 5];
        all.push(c(Gain, Run::Live, true, false));
        assert_eq!(this_pass(&all, At::Opened), (vec![5, 0, 1, 2], true));
        assert_eq!(this_pass(&all, At::Upkeep), (vec![0, 1, 2, 3], true));
        assert_eq!(this_pass(&all[..4], At::Opened), (vec![0, 1, 2, 3], false));
        // watched, checking its data, or being saved
        for run in [Run::Live, Run::Checking { will_run: true }, Run::Paused] {
            let one = [c(Gain, run, false, true)];
            assert_eq!(this_pass(&one, At::Opened), (vec![], true), "{run:?}");
            assert_eq!(this_pass(&one, At::Upkeep), (vec![], false), "{run:?}");
        }
        let never = [c(Gain, Run::Errored, false, false)];
        assert_eq!(this_pass(&never, At::Opened), (vec![], false));
    }

    #[test]
    fn reloads_wait_for_the_last_round_of_asks() {
        assert!(!refresh_after(true));
        assert!(refresh_after(false));
    }

    #[test]
    fn an_upkeep_pass_loads_again_a_few_idle_handles_refusals_first() {
        use crate::trackers::Reload::*;
        let c = vec![
            (0, Gain, true),
            (1, Keep, true),
            (2, Refused, true),
            (3, Gain, false), // read or running: waits for its pause
            (4, Gain, true),
            (5, Refused, false),
            (6, Gain, true),
        ];
        assert_eq!(pick_reloads(&c, usize::MAX), vec![2, 0, 4, 6]);
        assert_eq!(pick_reloads(&c, 2), vec![2, 0]);
        assert!(pick_reloads(&c, 0).is_empty());
        assert!(pick_reloads(&[(0, Keep, true)], 4).is_empty());
    }

    /// The `http` addresses that only a run behind a proxy gives were no public ones before it.
    #[test]
    fn an_http_tracker_of_ones_own_outlives_a_lost_index() {
        let web = crate::trackers::PUBLIC_WEB.map(String::from).to_vec();
        let udp = crate::trackers::FALLBACK[0].to_string();
        let mine = "http://tracker.example.org:80/announce".to_string();
        for own in [&web[..1], &web[1..]] {
            let held = [own, std::slice::from_ref(&udp)].concat();
            assert_eq!(own_trackers(held, false), own);
        }
        // all of them, as such a run gives them, with one that the fetched list added
        let more = "https://w.example.org:443/announce".to_string();
        let p = crate::trackers::Public::with_fetched(&[], std::slice::from_ref(&more));
        crate::trackers::with_public(p, || {
            let held = [vec![mine.clone()], web.clone(), vec![more.clone()]].concat();
            assert_eq!(own_trackers(held, false), std::slice::from_ref(&mine));
        });
    }

    #[test]
    fn the_fallback_is_never_taken_for_a_torrents_own_trackers() {
        // An index rebuilt from a handle: no fallback tracker is stored, given this run or not
        // (librqbit's `.session` keeps a handle's trackers from an earlier run, false).
        let fb = crate::trackers::public_list();
        assert!(own_trackers(fb.clone(), false).is_empty());
        assert!(own_trackers(vec![], false).is_empty());
        let mine = "udp://tracker.example.org:1337/announce".to_string();
        assert_eq!(
            own_trackers(vec![mine.clone(), fb[0].clone()], false),
            std::slice::from_ref(&mine)
        );
        // an earlier run's fallback, names since left out of it included
        let old: Vec<String> = crate::trackers::FALLBACK_SKIPPED
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert!(own_trackers(old, false).is_empty());
        // 0.8.0: the rest of the public list, which a handle now holds beside its own
        let more: Vec<String> = crate::trackers::PUBLIC_MORE
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert!(own_trackers(more.clone(), false).is_empty());
        let union: Vec<String> = std::iter::once(mine.clone()).chain(more).collect();
        assert_eq!(
            own_trackers(union.clone(), false),
            std::slice::from_ref(&mine)
        );
        let mut e = crate::cache::leak::entry();
        e.trackers = own_trackers(union, false);
        for m in [
            e.public_magnet("08ada5a7a6183aae1e09d831df6748d566095a10"),
            e.original_magnet("08ada5a7a6183aae1e09d831df6748d566095a10"),
        ] {
            assert!(!m.contains("qu.ax") && !m.contains("dler"), "{m}");
        }
        let mut e = crate::cache::leak::entry();
        e.trackers = own_trackers(fb.clone(), false);
        let m = e.public_magnet("08ada5a7a6183aae1e09d831df6748d566095a10");
        assert!(!m.contains("opentrackr"), "{m}");
        // What a torrent with no trackers stores and shares holds no fallback tracker.
        let mut e = crate::cache::leak::entry();
        e.trackers = vec![];
        for m in [
            e.public_magnet("08ada5a7a6183aae1e09d831df6748d566095a10"),
            e.original_magnet("08ada5a7a6183aae1e09d831df6748d566095a10"),
        ] {
            assert!(!m.contains("tr="), "{m}");
        }
        let v = added_json("08ada5a7a6183aae1e09d831df6748d566095a10", &e);
        assert_eq!(v["announce"].as_array().unwrap().len(), 0);
        assert!(!v.to_string().contains("opentrackr"));
    }

    /// Review of #69: an index rebuilt from a private torrent's handle keeps every tracker of it,
    /// one that is also on the public list included: a private torrent is never given a public one,
    /// and its next load (own only) could not get it back.
    #[test]
    fn a_private_torrents_own_trackers_survive_an_index_rebuild() {
        let hop = crate::trackers::PUBLIC_MORE[0].to_string();
        let fb = crate::trackers::FALLBACK[0].to_string();
        let mine = "udp://tracker.example.org:1337/announce".to_string();
        let held = vec![mine.clone(), hop.clone(), fb.clone()];
        assert_eq!(own_trackers(held.clone(), true), held);
        assert_eq!(own_trackers(held, false), vec![mine]);
    }

    /// 0.8.0: a fetched tracker a handle holds (`tracklist.rs`) is never stored as the torrent's
    /// own, so it never reaches a magnet or a shared list; a private torrent's handle holds only
    /// its own, so every one is kept.
    #[test]
    fn a_fetched_tracker_is_never_stored_with_a_torrent() {
        let list: Vec<String> = (0..3)
            .map(|i| format!("udp://f{i}.example.org:6969/announce"))
            .collect();
        let mine = "udp://tracker.example.org:1337/announce".to_string();
        let held = vec![mine.clone(), list[0].clone(), list[2].clone()];
        let p = crate::trackers::Public::with_fetched(&list, &list);
        crate::trackers::with_public(p, || {
            assert_eq!(
                own_trackers(held.clone(), false),
                std::slice::from_ref(&mine)
            );
            assert_eq!(own_trackers(held.clone(), true), held);
            let mut e = crate::cache::leak::entry();
            e.trackers = own_trackers(held.clone(), false);
            for m in [
                e.public_magnet("08ada5a7a6183aae1e09d831df6748d566095a10"),
                e.original_magnet("08ada5a7a6183aae1e09d831df6748d566095a10"),
            ] {
                assert!(
                    !m.contains("f0.example") && !m.contains("f2.example"),
                    "{m}"
                );
            }
            assert!(!added_json("08ada5a7a6183aae1e09d831df6748d566095a10", &e)
                .to_string()
                .contains("f0.example"));
        });
        // the setting off: the list is the built-in one, every URL the file held still known
        let off = crate::trackers::Public::with_fetched(&[], &list);
        crate::trackers::with_public(off, || {
            assert_eq!(
                own_trackers(held.clone(), false),
                std::slice::from_ref(&mine)
            );
        });
    }

    /// Review of #69: every load of a torrent that is not private queues the public names it
    /// lacks; a name already waiting is not queued again (a temporary run has no upkeep to take them).
    #[test]
    fn a_name_waiting_to_be_asked_is_queued_once() {
        let d = std::env::temp_dir().join(format!("mote-queue-once-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let store = crate::store::test_support::test_store(&d);
        assert!(!queue_asks(&store, vec![]));
        let public = crate::trackers::public_list();
        for _ in 0..3 {
            assert!(queue_asks(&store, public.clone()));
        }
        let own = "udp://tracker.example.org:1337/announce".to_string();
        assert!(queue_asks(&store, vec![own.clone(), public[0].clone()]));
        let q = store.to_ask.lock().unwrap().clone();
        assert_eq!(q.len(), public.len() + 1);
        assert_eq!(q[..public.len()], public);
        assert_eq!(q[public.len()], own);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Review of #69: upkeep (which now also reloads a handle that works, for public trackers)
    /// reloads only with a whole info dict; a torn one would leave the torrent unloaded.
    #[test]
    fn upkeep_reloads_only_with_a_whole_info_dict() {
        let d = std::env::temp_dir().join(format!("mote-info-ok-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let store = crate::store::test_support::test_store(&d);
        let public = b"d6:lengthi1e4:name1:x12:piece lengthi16384e6:pieces20:aaaaaaaaaaaaaaaaaaaae";
        let id = parse_info(public).unwrap().hash;
        let hx = hex(id);
        assert_eq!(
            reload_made(true, || store.info_ok(id)),
            Made::Refuse,
            "none"
        );
        std::fs::create_dir_all(store.info_path(&hx).parent().unwrap()).unwrap();
        std::fs::write(store.info_path(&hx), &public[..20]).unwrap();
        assert!(store.has_info(&hx));
        assert_eq!(
            reload_made(true, || store.info_ok(id)),
            Made::Refuse,
            "torn"
        );
        let other = Id20::from_str("0000000000000000000000000000000000000001").unwrap();
        std::fs::write(store.info_path(&hex(other)), public).unwrap();
        assert!(!store.info_ok(other), "another torrent's");
        std::fs::write(store.info_path(&hx), public).unwrap();
        assert_eq!(reload_made(true, || store.info_ok(id)), Made::Reload);
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Hazard 6.1: a tracker reload takes the handle out and loads it from `<hash>.info`; with
    /// that file gone the load fails and the torrent leaves the session for `Store::unloaded` until
    /// its magnet is added again. The disk is asked only when a reload is due.
    #[test]
    fn a_reload_is_made_only_with_the_info_dict_on_disk() {
        let asked = std::cell::Cell::new(0);
        let asked = &asked;
        let on = |there: bool| {
            move || {
                asked.set(asked.get() + 1);
                there
            }
        };
        // (due, on disk) -> what becomes of it
        assert_eq!(reload_made(false, on(true)), Made::Leave);
        assert_eq!(reload_made(false, on(false)), Made::Leave);
        assert_eq!(asked.get(), 0, "nothing due: the disk is not asked");
        assert_eq!(reload_made(true, on(true)), Made::Reload);
        assert_eq!(
            reload_made(true, on(false)),
            Made::Refuse,
            "no info dict: not taken out, and not started"
        );
        assert_eq!(asked.get(), 2);

        let d = std::env::temp_dir().join(format!("mote-has-info-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let store = crate::store::test_support::test_store(&d);
        let hx = crate::store::test_support::H;
        assert_eq!(reload_made(true, || store.has_info(hx)), Made::Refuse);
        std::fs::create_dir_all(store.info_path(hx).parent().unwrap()).unwrap();
        std::fs::write(store.info_path(hx), b"d4:na").unwrap();
        assert_eq!(
            reload_made(true, || store.has_info(hx)),
            Made::Reload,
            "a torn one still gets through"
        );
        // the refusal is said once per torrent, again once its metadata is noted or it is forgotten
        let id = Id20::from_str(hx).unwrap();
        assert!(store.say_no_info_once(id));
        assert!(!store.say_no_info_once(id));
        assert!(matches!(
            refused_without_info(&store, id),
            Fail::NotFound(_)
        ));
        store.note_private(id, false);
        assert!(store.say_no_info_once(id), "an add wrote it since");
        store.forget_runtime(id, Gone::Data);
        assert!(store.say_no_info_once(id), "its data dropped");
        store.forget_runtime(id, Gone::Torrent);
        assert!(store.say_no_info_once(id), "forgotten");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn rechecks_back_off_while_offline_then_look_again_every_half_hour() {
        let mut b = OFFLINE_FIRST;
        let waits: Vec<_> = (0..6)
            .map(|_| next_recheck(Recheck::Offline, &mut b).as_secs())
            .collect();
        assert_eq!(waits, [15, 30, 60, 120, 240, 300]);
        assert_eq!(
            next_recheck(Recheck::Done { skipped: 2 }, &mut b),
            SKIPPED_AGAIN
        );
        assert_eq!(b, OFFLINE_FIRST, "the network answered: back off afresh");
        // Nothing skipped now still looks again later: an add may leave one skipped meanwhile.
        assert_eq!(
            next_recheck(Recheck::Done { skipped: 0 }, &mut b),
            SKIPPED_AGAIN
        );
    }

    /// Bug 4: once a reload took the old handle out, a failed load leaves the caller nothing to go
    /// on with (streaming from, selecting files of or unpausing a deleted torrent).
    /// `reload_refused` is `reload_when` around the take-out and load, and `apply` starts the
    /// handle only by `start_after_reload`.
    #[tokio::test]
    async fn a_failed_reload_gives_no_handle_back() {
        let fail = || async { Err::<i32, _>(Fail::Internal("x".into())) };
        let ran = std::sync::atomic::AtomicBool::new(false);
        let r = reload_when(1, false, async {
            ran.store(true, Ordering::Relaxed);
            Ok(2)
        })
        .await;
        assert_eq!(r.unwrap(), 1, "nothing reloaded");
        assert!(!ran.load(Ordering::Relaxed), "and nothing taken out");
        assert_eq!(reload_when(1, true, async { Ok(2) }).await.unwrap(), 2);
        assert!(
            reload_when(1, true, fail()).await.is_err(),
            "not the old one"
        );

        let same = |a: &i32, b: &i32| a == b;
        assert!(
            start_after_reload(&1, &Ok(1), same),
            "nothing reloaded: start it"
        );
        assert!(
            !start_after_reload(&1, &Ok(2), same),
            "a new one checks first"
        );
        assert!(
            !start_after_reload(&1, &Err(Fail::Internal("x".into())), same),
            "a failed reload: never the deleted one"
        );
    }
}
