use super::*;

/// A tracker list checked now (`trackers::filter`), and what it taught this run remembered.
/// Every one is kept (`keep`); only the usable ones go to librqbit (a log line for the rest).
pub(super) async fn checked_trackers(
    app: &App,
    h: &str,
    list: &[String],
) -> crate::trackers::TrackerDecision {
    let d = crate::trackers::filter(list).await;
    app.store
        .seen
        .lock()
        .unwrap()
        .record(list, &d, std::time::Instant::now());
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

/// The stored trackers of a torrent that librqbit may use in this run. Those this run has not
/// checked yet (or found not usable a while ago) are checked first, within the deadline. The
/// stored list never changes here.
/// With none of them usable, the public fallback (`trackers::FALLBACK`), checked the same way, is
/// given instead (never to a private torrent); it is never stored. Whether a handle has it is read
/// off the handle (`trackers::fallback_in_use`), not remembered here. Nothing is resolved here (a
/// load runs under `ops`, which every route waits on): what this run has not checked yet is
/// handed to `tracker_upkeep`, which checks it and loads a paused torrent again if that changes
/// what it gets.
pub(super) fn session_trackers(app: &App, stored: &[String], private: bool) -> Vec<String> {
    let load = app
        .store
        .seen
        .lock()
        .unwrap()
        .plan(stored, private, std::time::Instant::now());
    if !load.ask.is_empty() {
        app.store.to_ask.lock().unwrap().extend(load.ask);
        app.store.upkeep.notify_one();
    }
    load.given
}

/// Check those of `list` this run has not checked yet (or not lately), within the deadline.
/// Never called under `ops`.
pub(super) async fn ask_trackers(app: &App, list: &[String]) {
    let ask = app
        .store
        .seen
        .lock()
        .unwrap()
        .split(list, std::time::Instant::now())
        .1;
    crate::trackers::learn(&app.store.seen, ask, |l| async move {
        crate::trackers::filter(&l).await
    })
    .await;
}

/// Before a load that a request waits for (play, mode, resume), and before `ops` is taken: check
/// now, within the one 3 s deadline, what the load would otherwise leave for later (after a start
/// with no network, its trackers until the next pass). A torrent already loaded needs nothing.
pub async fn prepare_load(app: &App, hx: &str) {
    let Ok(id) = Id20::from_str(hx) else {
        return;
    };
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
        |l| async move { crate::trackers::filter(&l).await },
    )
    .await;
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
        |lists| async move { crate::trackers::filter_many(&lists).await.0 },
    )
    .await;
    if checked {
        // A torrent already loaded (paused) may share a tracker this check found usable: upkeep
        // reloads it, as it would have after a load that left the tracker to ask.
        app.store.upkeep.notify_one();
    }
}

/// Should this loaded handle be loaded again for its trackers (`trackers::reload_need`), from what
/// this run knows (no lookup)? Whether it is private comes from the handle: no disk read here.
pub(super) fn reload_of(app: &App, h: &Handle, stored: &[String]) -> crate::trackers::Reload {
    let private = handle_private(h);
    let seen = app.store.seen.lock().unwrap();
    let (want, fallback) = seen.session(stored, private);
    crate::trackers::reload_need(&seen, &handle_trackers(h), &want, fallback)
}

/// At most this many handles are loaded again for their trackers in one upkeep pass: each one
/// takes it out of the session and checks a sample of its pieces (`Removed::load`).
const RELOADS_PER_PASS: usize = 4;
/// A pass that left handles to load again comes back for them after this long.
const RELOAD_AGAIN: std::time::Duration = std::time::Duration::from_secs(120);

/// At start-up, is a restored handle loaded again for its trackers? Only one that runs (librqbit
/// restored it live, after a hard kill) with a tracker this run refused: a paused one announces
/// nothing, and gets its trackers at its next load (`reload_refused`) or from `tracker_upkeep`.
/// Before 0.7.4 every handle whose list differed was, so a start-up lookup that was slow for one
/// name checked every piece of every torrent again.
pub(super) fn reload_at_start(r: crate::trackers::Reload, paused: bool) -> bool {
    r == crate::trackers::Reload::Refused && !paused
}

/// Which handles one `tracker_upkeep` pass loads again: those paused and unread (`cands`: index,
/// what `reload_need` said, paused and nobody reads it) with a refused tracker first, then those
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
        return Recheck::Done { skipped: 0 };
    }
    let own = lists.len();
    // The fallback is checked in the same pass, for the torrents with no usable tracker of their own.
    let mut lists = lists;
    lists.push(crate::trackers::fallback_list());
    let t = std::time::Instant::now();
    let (verdicts, answered) = crate::trackers::filter_many(&lists).await;
    let mut seen = app.store.seen.lock().unwrap();
    let (mut refused, mut skipped) = (0, 0);
    for (i, (list, d)) in lists.iter().zip(&verdicts).enumerate() {
        // Offline, every name is only silent: remembered as such, so the loads that follow do
        // not each wait for the deadline.
        seen.record(list, d, t);
        if i < own {
            refused += d.refused;
            skipped += d.skipped;
        }
    }
    drop(seen);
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
/// alone): all but fallback trackers. librqbit's `.session` keeps what a handle was given, so one
/// restored from an earlier run may hold that run's fallback, which this run never gave; every
/// fallback URL, of this run's list or an earlier one's (`is_fallback`), is left out then (a
/// torrent whose own were spelt like them gets them as its fallback anyway).
pub(super) fn own_trackers(given: Vec<String>) -> Vec<String> {
    given
        .into_iter()
        .filter(|t| !crate::trackers::is_fallback(t))
        .collect()
}

/// The trackers a loaded torrent was given, as strings.
pub(super) fn handle_trackers(h: &Handle) -> Vec<String> {
    h.shared().trackers.iter().map(|u| u.to_string()).collect()
}

/// After a later check: a torrent loaded with trackers this run refused, or lacking a usable one
/// (loaded while the network was down), is loaded again with the right ones, if it is paused and
/// nobody reads it (`trackers::reload_need`); at most `RELOADS_PER_PASS` at a time, since each one
/// checks some of its data. A running one keeps its list until it is next paused. Whether some were
/// left for a later pass.
async fn refresh_trackers(app: &App) -> bool {
    let _g = app.store.ops.lock().await;
    let handles: Vec<(Handle, TorrentEntry)> = app
        .session
        .with_torrents(|it| it.map(|(_, h)| h.clone()).collect::<Vec<_>>())
        .into_iter()
        .filter_map(|h| {
            let e = app.store.entry(&hex(h.info_hash()))?;
            Some((h, e))
        })
        .collect();
    let cands: Vec<(usize, crate::trackers::Reload, bool)> = handles
        .iter()
        .enumerate()
        .map(|(i, (h, e))| {
            let r = reload_of(app, h, &e.trackers);
            let due = r != crate::trackers::Reload::Keep
                && run_of(h) == Run::Paused
                && !app.store.any_readers(h.info_hash());
            let idle = reload_made(due, || app.store.has_info(&hex(h.info_hash()))) == Made::Reload;
            (i, r, idle)
        })
        .collect();
    let picked = pick_reloads(&cands, RELOADS_PER_PASS);
    let wanted = pick_reloads(&cands, usize::MAX).len();
    for i in picked.iter().copied() {
        let (h, e) = &handles[i];
        let id = h.info_hash();
        let hx = hex(id);
        logln!("Trackers: loading {hx} again with this run's trackers");
        let out = take_out(&app.session, &app.store, id, Resume::Keep).await;
        if !wants_data(e) {
            // loaded again when next asked for; its verified pieces wait for it on disk
            out.park(&app.store.dirs.cache, &app.store.unloaded).await;
        } else if let Err(err) = out.load(app).await {
            elogln!("cache: reloading {hx}: {err:?}");
        }
    }
    wanted > picked.len()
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
    let due = app
        .store
        .entry(&hx)
        .is_some_and(|e| reload_of(app, &h, &e.trackers) == crate::trackers::Reload::Refused)
        && !app.store.readers_besides(id, own);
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
            .inspect_err(|err| elogln!("cache: reloading {hx}: {err:?}"))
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
/// pause, so a torrent that was read while its trackers changed gets them once it stops. Runs for
/// the whole run; resolves only here and in the add path, never under `ops`.
pub async fn tracker_upkeep(app: Arc<App>, first: Recheck) {
    let mut backoff = OFFLINE_FIRST;
    let mut r = first;
    let mut wait = next_recheck(r, &mut backoff);
    loop {
        let start = tokio::time::Instant::now();
        let woken = tokio::select! {
            _ = tokio::time::sleep(wait) => false,
            _ = app.store.upkeep.notified() => true,
        };
        if woken {
            let mut ask: Vec<String> = std::mem::take(&mut *app.store.to_ask.lock().unwrap());
            ask.sort();
            ask.dedup();
            ask_trackers(&app, &ask).await;
            let more = refresh_trackers(&app).await;
            wait = wait.saturating_sub(start.elapsed());
            if more {
                wait = wait.min(RELOAD_AGAIN);
            }
            continue;
        }
        if r == Recheck::Offline || app.store.seen.lock().unwrap().recheck_due() {
            r = recheck_trackers(&app).await;
        }
        let more = r != Recheck::Offline && refresh_trackers(&app).await;
        wait = next_recheck(r, &mut backoff);
        if more {
            wait = wait.min(RELOAD_AGAIN);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_start_up_loads_again_only_a_running_handle_with_a_refused_tracker() {
        use crate::trackers::Reload;
        // a handle still checking its data after a hard kill runs once that ends: it counts
        assert!(Run::Live.runs());
        assert!(Run::Checking { will_run: true }.runs());
        assert!(!Run::Checking { will_run: false }.runs());
        assert!(!Run::Paused.runs());
        assert!(!Run::Errored.runs());
        assert!(reload_at_start(
            Reload::Refused,
            !Run::Checking { will_run: true }.runs()
        ));
        assert!(!reload_at_start(
            Reload::Refused,
            !Run::Checking { will_run: false }.runs()
        ));
        assert!(reload_at_start(Reload::Refused, false));
        assert!(!reload_at_start(Reload::Refused, true));
        assert!(!reload_at_start(Reload::Gain, false));
        assert!(!reload_at_start(Reload::Gain, true));
        assert!(!reload_at_start(Reload::Keep, false));
    }

    /// Where a tracker reload is decided (B1-B5), whose rule it asks, and the answer.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum At {
        /// `reconcile`
        Start,
        /// `apply_as` and the stream path, just before a paused handle starts
        BeforeStart,
        /// `refresh_trackers` (and `pause`'s wake)
        Upkeep,
    }
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    enum Act {
        Leave,
        Reload,
        /// not now: a later upkeep pass (woken by `pause`)
        Later,
    }

    /// The whole tracker reload policy, one row per (where, run state, need, other readers): 90
    /// rows. Each `(at, run)` line gives the answer for `Keep`, `Refused`, `Gain`, each without and
    /// with another reader.
    fn policy_rows() -> Vec<(At, Run, crate::trackers::Reload, bool, Act)> {
        use crate::trackers::Reload::*;
        use Act::*;
        use At::*;
        let ct = Run::Checking { will_run: true };
        let cf = Run::Checking { will_run: false };
        let p = Run::Paused;
        let l = Run::Live;
        let e = Run::Errored;
        let lines: [(At, Run, [Act; 6]); 15] = [
            //                Keep           Refused          Gain
            (Start, ct, [Leave, Leave, Reload, Reload, Leave, Leave]),
            (Start, cf, [Leave, Leave, Leave, Leave, Leave, Leave]),
            (Start, p, [Leave, Leave, Leave, Leave, Leave, Leave]),
            (Start, l, [Leave, Leave, Reload, Reload, Leave, Leave]),
            (Start, e, [Leave, Leave, Leave, Leave, Leave, Leave]),
            (BeforeStart, ct, [Leave, Leave, Leave, Leave, Leave, Leave]),
            (BeforeStart, cf, [Leave, Leave, Reload, Leave, Leave, Leave]),
            (BeforeStart, p, [Leave, Leave, Reload, Leave, Leave, Leave]),
            (BeforeStart, l, [Leave, Leave, Leave, Leave, Leave, Leave]),
            (BeforeStart, e, [Leave, Leave, Leave, Leave, Leave, Leave]),
            (Upkeep, ct, [Leave, Leave, Later, Later, Later, Later]),
            (Upkeep, cf, [Leave, Leave, Later, Later, Later, Later]),
            (Upkeep, p, [Leave, Leave, Reload, Later, Reload, Later]),
            (Upkeep, l, [Leave, Leave, Later, Later, Later, Later]),
            (Upkeep, e, [Leave, Leave, Later, Later, Later, Later]),
        ];
        let mut rows = Vec::new();
        for (at, run, acts) in lines {
            for (k, need) in [Keep, Refused, Gain].into_iter().enumerate() {
                for (j, readers) in [false, true].into_iter().enumerate() {
                    rows.push((at, run, need, readers, acts[k * 2 + j]));
                }
            }
        }
        rows
    }

    /// The policy table against the code as it stood before `action` (commit 1 of PR 6b): `Start`
    /// is `reload_at_start`, `Upkeep` is `pick_reloads` (and `pause` wakes upkeep for anything but
    /// `Keep`), `BeforeStart` is the rule the stream path and `reload_refused` write out (tied to
    /// the code by `tracker_policy_as_before_is_the_code`): a refused tracker, the paused flag set
    /// (`Paused`, or `Checking` that will not run; an errored handle never gets that far) and no
    /// other reader.
    #[test]
    fn tracker_policy_as_before() {
        use crate::trackers::Reload;
        let rows = policy_rows();
        assert_eq!(rows.len(), 90);
        for (at, run, need, readers, want) in rows {
            let row = format!("{at:?} {run:?} {need:?} readers={readers}");
            let got = match at {
                At::Start => {
                    if reload_at_start(need, !run.runs()) {
                        Act::Reload
                    } else {
                        Act::Leave
                    }
                }
                At::BeforeStart => {
                    let flagged = matches!(run, Run::Paused | Run::Checking { will_run: false });
                    if need == Reload::Refused && flagged && !readers {
                        Act::Reload
                    } else {
                        Act::Leave
                    }
                }
                At::Upkeep => {
                    let idle = run == Run::Paused && !readers;
                    if !pick_reloads(&[(0, need, idle)], usize::MAX).is_empty() {
                        Act::Reload
                    } else if need != Reload::Keep {
                        Act::Later
                    } else {
                        Act::Leave
                    }
                }
            };
            assert_eq!(got, want, "{row}");
        }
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

    #[test]
    fn the_fallback_is_never_taken_for_a_torrents_own_trackers() {
        // An index rebuilt from a handle: no fallback tracker is stored, given this run or not
        // (librqbit's `.session` keeps a handle's trackers from an earlier run).
        let fb = crate::trackers::fallback_list();
        assert!(own_trackers(fb.clone()).is_empty());
        assert!(own_trackers(vec![]).is_empty());
        let mine = "udp://tracker.example.org:1337/announce".to_string();
        assert_eq!(
            own_trackers(vec![mine.clone(), fb[0].clone()]),
            std::slice::from_ref(&mine)
        );
        // an earlier run's fallback, names since left out of it included
        let old: Vec<String> = crate::trackers::FALLBACK_SKIPPED
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert!(own_trackers(old).is_empty());
        let mut e = crate::cache::leak::entry();
        e.trackers = own_trackers(fb.clone());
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
