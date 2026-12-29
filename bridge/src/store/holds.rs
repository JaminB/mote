use super::*;

/// What the cache knows about each file of a loaded torrent right now.
pub(super) fn facts(
    app: &App,
    id: Id20,
    fp: &[u64],
    e: &TorrentEntry,
    page_alive: bool,
) -> Vec<Facts> {
    let t = now();
    let hx = hex(id);
    let viewers = app.viewers.lock().unwrap();
    let act = app.store.activity.lock().unwrap();
    e.files
        .iter()
        .enumerate()
        .map(|(i, f)| {
            let kept = app.store.kept_path(f).is_some();
            let a = act.get(&(id, i));
            let readers = a.is_some_and(|a| a.readers.load(Ordering::Relaxed) > 0);
            Facts {
                mode: f.mode,
                complete: kept || fp.get(i).is_some_and(|&b| b >= f.length),
                kept,
                active: crate::viewers::file_active(
                    readers,
                    a.is_some_and(|a| a.reading(t)),
                    page_alive,
                    viewers.view(t, &hx, i),
                ),
                hold: app.store.hold(&hx, i, f.held),
                peeking: a.is_some_and(|a| a.peekers.load(Ordering::Relaxed) > 0),
                reader_waiting: readers && a.is_some_and(|a| a.waiting.load(Ordering::Relaxed)),
            }
        })
        .collect()
}

pub(super) fn views(
    app: &App,
    h: &ManagedTorrent,
    e: &TorrentEntry,
    page_alive: bool,
) -> Vec<FileView> {
    facts(
        app,
        h.info_hash(),
        &file_bytes(&app.session, h),
        e,
        page_alive,
    )
    .iter()
    .map(view_of)
    .collect()
}

pub(super) fn view_of(f: &Facts) -> FileView {
    FileView {
        mode: f.mode,
        complete: f.complete,
        kept: f.kept,
        active: f.active,
        hold: f.hold,
        next: false,
    }
}

/// Why background work waits right now, if it does.
pub fn blocked(app: &App) -> Option<&'static str> {
    downloads::background_blocked(*app.level.borrow(), app.stopped())
}

/// Why a peek of this file is refused, if it is. Data on disk is always readable; missing data waits
/// while background work does (503), and is not fetched past the user's pause (409: asking again soon
/// is no better).
pub fn peek_refused(app: &App, id: Id20, e: &TorrentEntry, idx: usize) -> Option<Fail> {
    let f = facts(app, id, &loaded_progress(app, id), e, page_alive(app));
    peek_refusal(f.get(idx)?, blocked(app))
}

fn peek_refusal(f: &Facts, blocked: Option<&str>) -> Option<Fail> {
    if f.complete || f.kept {
        return None;
    }
    if !downloads::peek_ok(f.active, f.hold) {
        return Some(Fail::Conflict("paused".into()));
    }
    blocked.map(|why| Fail::Busy(why.into()))
}

/// Facts of every loaded torrent, for the stream-first level.
pub(super) fn all_facts(app: &App) -> Vec<Facts> {
    let alive = page_alive(app);
    let handles: Vec<Handle> = app
        .session
        .with_torrents(|it| it.map(|(_, h)| h.clone()).collect());
    let mut out = Vec::new();
    for h in handles {
        if let Some(e) = app.store.entry(&hex(h.info_hash())) {
            out.extend(facts(
                app,
                h.info_hash(),
                &file_bytes(&app.session, &h),
                &e,
                alive,
            ));
        }
    }
    out
}

/// A lease or a player's read arrived: raise stream-first at once if a watched file is
/// incomplete (the starve count moves only on ticks).
pub fn observe(app: &App) {
    let incomplete = downloads::stream_incomplete(&all_facts(app));
    let l = app.pressure.lock().unwrap().observe(now(), incomplete);
    app.level
        .send_if_modified(|cur| std::mem::replace(cur, l) != l);
}

/// A page was in touch lately, or a TV waits for bytes now (its page may be long closed).
pub fn page_alive(app: &App) -> bool {
    app.tv_waits.load(Ordering::Relaxed) > 0
        || now().saturating_sub(app.seen.load(Ordering::Relaxed)) < PAGE_TIMEOUT_SECS
}

// ---- "fetching now": the user's pauses, stop all, and the list. ----

/// The files a pause or resume names: one, or the whole torrent.
fn scope(app: &App, hx: &str, idx: Option<usize>) -> Result<(TorrentEntry, Vec<usize>), Fail> {
    let e = app
        .store
        .entry(hx)
        .ok_or_else(|| Fail::NotFound("unknown torrent".into()))?;
    let files = match idx {
        Some(i) if i < e.files.len() => vec![i],
        Some(_) => return Err(Fail::NotFound("no such file".into())),
        None => (0..e.files.len()).collect(),
    };
    Ok((e, files))
}

fn loaded_progress(app: &App, id: Id20) -> Vec<u64> {
    app.session
        .get(TorrentIdOrHash::Hash(id))
        .map(|h| file_bytes(&app.session, &h))
        .unwrap_or_default()
}

/// Hold what is being fetched of these files now (files that would start later are not held).
fn hold_files(app: &App, id: Id20, e: &TorrentEntry, files: &[usize]) {
    let hx = hex(id);
    let f = facts(app, id, &loaded_progress(app, id), e, page_alive(app));
    for &i in files {
        if let Some(h) = f.get(i).and_then(downloads::hold_for_pause) {
            app.store.set_hold(&hx, i, h);
        }
    }
}

/// Brings these torrents in line; the caller's section saves the index after it (`with_ops_saved`).
async fn settle(app: &App, ids: &[Id20]) -> Value {
    settle_as(app, ids, Asked::Auto).await
}

/// `settle` for the user's resume: an errored torrent among them that is wanted again is started
/// again even when that checks all its data (a full disk the user has freed, say).
async fn settle_as(app: &App, ids: &[Id20], asked: Asked) -> Value {
    for &id in ids {
        apply_as(app, id, asked).await;
    }
    refresh_downloads(app)
}

/// POST …/pause: hold a torrent's (or one file's) fetching files.
pub async fn pause_files(app: &Arc<App>, hx: &str, idx: Option<usize>) -> Result<Value, Fail> {
    let hx = hx.to_string();
    with_ops_saved(
        app,
        |_| false,
        move |a| async move {
            let (app, hx) = (&*a, hx.as_str());
            let (e, files) = scope(app, hx, idx)?;
            let id = Id20::from_str(hx).map_err(fail_internal)?;
            hold_files(app, id, &e, &files);
            Ok(settle(app, &[id]).await)
        },
    )
    .await
}

/// POST …/resume: end the user's hold on a torrent (or one file).
pub async fn resume_files(app: &Arc<App>, hx: &str, idx: Option<usize>) -> Result<Value, Fail> {
    prepare_load(app, hx).await;
    let hx = hx.to_string();
    let id = Id20::from_str(&hx).map_err(fail_internal)?;
    let blocked = move |app: &App| start_blocked(app, id, None);
    with_ops_saved(app, blocked, move |a| async move {
        let (app, hx) = (&*a, hx.as_str());
        let (e, files) = scope(app, hx, idx)?;
        let id = Id20::from_str(hx).map_err(fail_internal)?;
        let loaded = load_for_resume(app, hx, &e, &files).await;
        end_holds(&app.store, hx, &files, loaded)?;
        Ok(settle_as(app, &[id], Asked::User).await)
    })
    .await
}

/// Does resuming these files need the torrent loaded? A warm or keep file is fetched with no page, so
/// yes; a streamed one is loaded when it is played.
fn load_needed(e: &TorrentEntry, files: &[usize]) -> bool {
    files.iter().any(|&i| {
        e.files
            .get(i)
            .is_some_and(|f| f.mode != Mode::Stream && f.kept.is_none())
    })
}

/// Loads a torrent whose resumed files need it; one librqbit stopped with an error is started
/// again first (the user asks: even when that checks all its data), so its holds end only once
/// that worked. Within its backoff the holds end now: the user's ask is noted, and the bridge starts
/// it by itself once the backoff runs out (`ErrorRetry::take`).
async fn load_for_resume(
    app: &App,
    hx: &str,
    e: &TorrentEntry,
    files: &[usize],
) -> Result<(), Fail> {
    if load_needed(e, files) {
        let h = ensure_loaded(app, hx, true, vec![]).await?;
        resumed(restart_errored(app, &h, Asked::User).await)?;
    }
    Ok(())
}

/// What a resume makes of the restart of its torrent: only a failed load keeps the holds.
fn resumed(r: Restart) -> Result<(), Fail> {
    match r {
        Restart::Failed(f) => Err(f),
        Restart::NotErrored | Restart::Started | Restart::GaveUp | Restart::Wait(_) => Ok(()),
    }
}

/// The hold ends only when the torrent it is on could be loaded; else it stays, to be tried again.
pub(super) fn end_holds(
    store: &Store,
    hx: &str,
    files: &[usize],
    loaded: Result<(), Fail>,
) -> Result<(), Fail> {
    loaded?;
    store.clear_holds(hx, files);
    store.unwatch(hx, files); // fetched again
    Ok(())
}

/// POST /downloads/stop: hold everything fetching, cancel every resolve, and make background
/// work wait until `resume all`.
pub async fn stop_all(app: &Arc<App>) -> Value {
    app.stops.fetch_add(1, Ordering::SeqCst);
    app.quiet.store(true, Ordering::SeqCst);
    app.stop_resolves.notify_waiters();
    with_ops_saved(
        app,
        |_| false,
        move |a| async move {
            let app = &*a;
            let ids: Vec<Id20> = app
                .session
                .with_torrents(|it| it.map(|(_, h)| h.info_hash()).collect());
            for &id in &ids {
                if let Some(e) = app.store.entry(&hex(id)) {
                    hold_files(app, id, &e, &(0..e.files.len()).collect::<Vec<_>>());
                }
            }
            settle(app, &ids).await
        },
    )
    .await
}

/// POST /downloads/stop with `{"except": "watched"}`: parks every background fetch, in one step. A file somebody
/// watches goes on until nobody does, and any can be played, so it does not matter who starts to watch
/// meanwhile. Not a stop all: no resolve ends, nothing is made to wait, and a resume all under way wins.
pub async fn stop_unwatched(app: &Arc<App>) -> Value {
    with_ops_saved(
        app,
        |_| false,
        move |a| async move {
            let app = &*a;
            let ids: Vec<Id20> = app
                .session
                .with_torrents(|it| it.map(|(_, h)| h.info_hash()).collect());
            let (mut changed, mut paused, mut later) = (Vec::new(), 0u64, 0u64);
            for id in ids {
                let hx = hex(id);
                let Some(e) = app.store.entry(&hx) else {
                    continue;
                };
                let all = facts(app, id, &loaded_progress(app, id), &e, page_alive(app));
                let park = all
                    .iter()
                    .enumerate()
                    .filter(|(_, f)| downloads::to_park(f));
                let before = paused + later;
                for (i, f) in park {
                    app.store.set_hold(&hx, i, Hold::Parked);
                    *(if f.active { &mut later } else { &mut paused }) += 1;
                }
                if paused + later > before {
                    changed.push(id);
                }
            }
            let mut v = settle(app, &changed).await;
            v["paused"] = paused.into();
            v["pausedLater"] = later.into();
            v
        },
    )
    .await
}

/// May a resume all go on once it holds `ops`? Not when a stop all started after it did (it
/// waited outside `ops` for the tracker check): that stop is the newer press and stays.
fn resume_still_wanted(stops_at_start: u64, stops_now: u64) -> bool {
    stops_at_start == stops_now
}

/// Every torrent with a held file: its entry and the held files.
fn held_files(app: &App) -> Vec<(String, TorrentEntry, Vec<usize>)> {
    app.store
        .index
        .lock()
        .unwrap()
        .torrents
        .iter()
        .map(|(h, e)| {
            let f: Vec<usize> = (0..e.files.len()).filter(|&i| e.files[i].held).collect();
            (h.clone(), e.clone(), f)
        })
        .filter(|(_, _, f)| !f.is_empty())
        .collect()
}

/// POST /downloads/resume: every hold ends, and background work may run again. A torrent that cannot
/// be loaded keeps its hold; the rest resume, and the answer is the error.
pub async fn resume_all(app: &Arc<App>) -> Result<Value, Fail> {
    let stops = app.stops.load(Ordering::SeqCst);
    // The torrents this will load (warm and keep files) get their trackers checked first, all
    // together and outside `ops`, as `resume_files` does for one.
    let to_load: Vec<String> = held_files(app)
        .into_iter()
        .filter(|(_, e, f)| load_needed(e, f))
        .map(|(h, _, _)| h)
        .collect();
    prepare_loads(app, &to_load).await;
    let blocked = |app: &App| {
        held_files(app).iter().any(|(h, e, f)| {
            load_needed(e, f) && Id20::from_str(h).is_ok_and(|id| start_blocked(app, id, None))
        })
    };
    with_ops_saved(app, blocked, move |a| async move {
        let app = &*a;
        if !resume_still_wanted(stops, app.stops.load(Ordering::SeqCst)) {
            // A stop all came while this waited for the check: the newer press wins.
            let ids: Vec<Id20> = app
                .session
                .with_torrents(|it| it.map(|(_, h)| h.info_hash()).collect());
            return Ok(settle(app, &ids).await);
        }
        app.quiet.store(false, Ordering::SeqCst);
        let held = held_files(app);
        let mut failed = None;
        for (hx, e, files) in &held {
            let loaded = load_for_resume(app, hx, e, files).await;
            if let Err(f) = end_holds(&app.store, hx, files, loaded) {
                elogln!("cache: resuming {hx}: {}", f.logged());
                failed = Some(f);
            }
        }
        let ids: Vec<Id20> = app
            .session
            .with_torrents(|it| it.map(|(_, h)| h.info_hash()).collect());
        let v = settle_as(app, &ids, Asked::User).await;
        match failed {
            None => Ok(v),
            Some(f) => Err(f),
        }
    })
    .await
}

/// Rebuild the "fetching now" list (every tick and after every pause): `GET /downloads` and
/// `_dl` on the events stream serve it as built.
pub fn refresh_downloads(app: &App) -> Value {
    let alive = page_alive(app);
    let t = now();
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64);
    let handles: Vec<Handle> = app
        .session
        .with_torrents(|it| it.map(|(_, h)| h.clone()).collect());
    let mut torrents = Vec::new();
    let mut sampled_keys: HashSet<(String, usize)> = HashSet::new();
    for h in handles {
        let id = h.info_hash();
        let hx = hex(id);
        let Some(e) = app.store.entry(&hx) else {
            continue;
        };
        let s = h.stats();
        let fp = file_bytes(&app.session, &h);
        let f = facts(app, id, &fp, &e, alive);
        let (peers, down, up) = s.live.as_ref().map_or((0, 0, 0), |l| {
            (
                l.snapshot.peer_stats.live as u64,
                l.download_speed.as_bytes(),
                l.upload_speed.as_bytes(),
            )
        });
        let mut files = Vec::new();
        for (i, x) in f.iter().enumerate() {
            let candidate = !x.complete
                && !x.kept
                && (x.active || x.mode != Mode::Stream || x.peeking || x.hold != Hold::None);
            if !candidate {
                continue;
            }
            let have = fp.get(i).copied().unwrap_or(0);
            let sampled = app
                .store
                .rates
                .lock()
                .unwrap()
                .sample((&hx, i), have, now_ms);
            sampled_keys.insert((hx.clone(), i));
            files.push(downloads::FileIn {
                index: i,
                path: e.files[i].path.clone(),
                length: e.files[i].length,
                have,
                facts: *x,
                sampled,
            });
        }
        torrents.push(downloads::TorrentIn {
            hash: hx,
            name: e.name.clone(),
            state: run_of(&h).name(),
            peers,
            down,
            up,
            files,
        });
    }
    app.store
        .rates
        .lock()
        .unwrap()
        .retain(|h, i| sampled_keys.contains(&(h.to_string(), i)));
    let resolving: Vec<downloads::ResolvingIn> = app
        .store
        .resolving
        .lock()
        .unwrap()
        .iter()
        .map(|r| downloads::ResolvingIn {
            hash: r.hash.clone(),
            name: r.name.clone(),
            since: r.since,
            background: r.background,
        })
        .collect();
    let v = downloads::snapshot(&downloads::Input {
        at: t,
        level: *app.level.borrow(),
        quiet: app.stopped(),
        torrents,
        resolving,
    });
    #[cfg(feature = "networks")]
    let v = crate::net::api::with_rows(app, v);
    *app.downloads.lock().unwrap() = Arc::from(v.to_string());
    v
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::test_support::*;

    #[test]
    fn resuming_loads_only_what_is_fetched_without_a_page() {
        let e = entry(vec![
            file(Mode::Stream, true, false),
            file(Mode::Warm, true, false),
            file(Mode::Keep, false, true),
        ]);
        assert!(load_needed(&e, &[0, 1]) && load_needed(&e, &[1]));
        assert!(!load_needed(&e, &[0]));
        assert!(!load_needed(&e, &[2]), "already kept");
        assert!(!load_needed(&e, &[9]));
    }

    #[test]
    fn a_stop_all_during_resume_alls_tracker_check_wins() {
        assert!(resume_still_wanted(3, 3));
        assert!(!resume_still_wanted(3, 4));
    }

    #[test]
    fn a_hold_outlives_a_failed_load() {
        let d = std::env::temp_dir().join(format!("mote-store-holds-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        let dirs = Dirs {
            data: d.clone(),
            cache: d.join("cache"),
            keep: d.join("keep"),
            engine: d.join("cache"),
        };
        let store = Store::new(dirs, true, 1000);
        let e = entry(vec![
            file(Mode::Warm, false, false),
            file(Mode::Stream, false, false),
        ]);
        store.index.lock().unwrap().torrents.insert(H.into(), e);
        store.set_hold(H, 0, Hold::Parked);
        store.set_hold(H, 1, Hold::Stopped);
        let hold = |i: usize| store.hold(H, i, store.entry(H).unwrap().files[i].held);
        let gone = Err(Fail::NotFound("torrent metadata missing".into()));
        assert!(end_holds(&store, H, &[0, 1], gone).is_err());
        assert_eq!((hold(0), hold(1)), (Hold::Parked, Hold::Stopped));
        end_holds(&store, H, &[0], Ok(())).unwrap();
        assert_eq!((hold(0), hold(1)), (Hold::None, Hold::Stopped));
        std::fs::remove_dir_all(&d).unwrap();
    }

    /// A film streams, an episode is kept while it is watched, the next one is kept and named `next`, two more
    /// files are fetched for later.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn everything_but_what_is_watched_is_parked_in_one_step() {
        let d = std::env::temp_dir().join(format!("mote-stop-except-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let made = d.join("made");
        std::fs::create_dir_all(&made).unwrap();
        std::fs::create_dir_all(d.join("index")).unwrap();
        let names = ["film", "now", "next", "keep", "warm", "off"];
        let data: Vec<(&str, Vec<u8>)> = names.iter().map(|n| (*n, vec![7; 50_000])).collect();
        let info = test_torrent(&made, &data);
        let app = test_app(&d, u64::MAX).await;
        let h = test_register(&app, &info).await;
        let hx = hex(h.info_hash());
        // nothing is fetched for later: nothing to pause
        let none = stop_unwatched(&app).await;
        assert_eq!(
            (&none["paused"], &none["pausedLater"]),
            (&0.into(), &0.into())
        );
        let modes = [
            Mode::Stream,
            Mode::Keep,
            Mode::Keep,
            Mode::Keep,
            Mode::Warm,
            Mode::Stream,
        ];
        {
            let mut i = app.store.index.lock().unwrap();
            let e = i.torrents.get_mut(&hx).unwrap();
            for (f, m) in e.files.iter_mut().zip(modes) {
                f.mode = m;
            }
        }
        let lease = |watch: &str| {
            let body = format!(
                r#"{{"client":"0123456789abcdef","watch":[{watch}],"idle":[],"next":[["{hx}",2]]}}"#
            );
            let (c, l) = crate::viewers::parse(body.as_bytes()).unwrap();
            app.viewers.lock().unwrap().set(now(), c, l).unwrap();
        };
        lease(&format!(r#"["{hx}",0],["{hx}",1]"#));
        let looks = || {
            let e = app.store.entry(&hx).unwrap();
            let f = facts(&app, h.info_hash(), &[], &e, true);
            let fetched: Vec<bool> = f
                .iter()
                .map(|f| downloads::wanted(f.mode, f.active, f.hold, false))
                .collect();
            let held: Vec<bool> = e.files.iter().map(|f| f.held).collect();
            (fetched, held)
        };
        assert_eq!(looks().0, [true, true, true, true, true, false]);

        let v = stop_unwatched(&app).await;
        assert_eq!((&v["paused"], &v["pausedLater"]), (&3.into(), &1.into()));
        let (fetched, held) = looks();
        assert_eq!(fetched, [true, true, false, false, false, false]);
        assert_eq!(held, [false, true, true, true, true, false]);
        assert!(!app.quiet.load(Ordering::SeqCst), "nothing else waits");
        assert_eq!(app.stops.load(Ordering::SeqCst), 0, "no resolve is ended");
        let (saved, _) = load_index(&d.join("index").join("index.json"), now());
        assert!(saved.torrents[&hx].files[1].held, "on disk");
        let again = stop_unwatched(&app).await;
        assert_eq!(
            (&again["paused"], &again["pausedLater"]),
            (&0.into(), &0.into())
        );

        // the next episode starts: it plays, and the one before is not fetched any more
        lease(&format!(r#"["{hx}",2]"#));
        settle(&app, &[h.info_hash()]).await;
        assert_eq!(looks().0, [false, false, true, false, false, false]);
        // nobody watches
        lease("");
        settle(&app, &[h.info_hash()]).await;
        assert_eq!(looks(), (vec![false; 6], held.clone()));

        // the old request holds what is watched too
        lease(&format!(r#"["{hx}",0]"#));
        stop_all(&app).await;
        assert!(!looks().0[0] && app.quiet.load(Ordering::SeqCst));
        app.session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }

    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn the_gates_hold_writes_no_held_flag() {
        let d = std::env::temp_dir().join(format!("mote-gate-hold-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let made = d.join("made");
        std::fs::create_dir_all(&made).unwrap();
        std::fs::create_dir_all(d.join("index")).unwrap();
        let info = test_torrent(&made, &[("a", vec![7; 50_000]), ("b", vec![8; 50_000])]);
        let app = test_app(&d, u64::MAX).await;
        let h = test_register(&app, &info).await;
        let hx = hex(h.info_hash());
        app.store.set_hold(&hx, 1, Hold::Stopped);
        let held = || -> Vec<bool> {
            let e = app.store.entry(&hx).unwrap();
            e.files.iter().map(|f| f.held).collect()
        };
        assert!(!app.stopped() && blocked(&app).is_none());

        app.gate.stop(true);
        assert!(app.stopped() && blocked(&app) == Some("stopped"));
        assert_eq!(refresh_downloads(&app)["quiet"], Value::Bool(true));
        assert!(!app.quiet.load(Ordering::SeqCst));
        assert_eq!(held(), [false, true], "what the owner paused, and no more");
        // a magnet somebody asks for is refused, not left waiting
        let magnet = format!("magnet:?xt=urn:btih:{H}");
        let r = crate::store::add(&app, magnet.as_bytes(), false).await;
        assert!(matches!(r, Err(Fail::Conflict(m)) if m == "stopped"));

        // `resume all` lifts the owner's pauses, never the gate
        resume_all(&app).await.map_err(|f| f.logged()).unwrap();
        assert_eq!(held(), [false, false]);
        assert!(app.gate.closed() && app.stopped());
        app.store.set_hold(&hx, 1, Hold::Stopped);
        app.gate.stop(false);
        assert!(!app.stopped());
        assert_eq!(held(), [false, true], "and what was paused stays paused");
        app.session.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn peeks_of_missing_data_wait_or_are_refused() {
        let f = Facts {
            mode: Mode::Warm,
            complete: false,
            kept: false,
            active: false,
            hold: Hold::None,
            peeking: false,
            reader_waiting: false,
        };
        assert!(peek_refusal(&f, None).is_none());
        assert!(matches!(
            peek_refusal(&f, Some("a stream is playing")),
            Some(Fail::Busy(_))
        ));
        let held = Facts {
            hold: Hold::Parked,
            ..f
        };
        for b in [None, Some("a stream is playing")] {
            assert!(matches!(peek_refusal(&held, b), Some(Fail::Conflict(_))));
        }
        // on disk: always readable
        let done = Facts {
            complete: true,
            ..held
        };
        assert!(peek_refusal(&done, Some("stopped")).is_none());
    }

    /// A2: a resume ends its holds unless the restart's load failed; within the backoff too (the
    /// bridge starts it by itself once that runs out, as the user asked).
    #[test]
    fn a_resume_within_the_backoff_ends_its_holds() {
        let w = std::time::Duration::from_secs(9);
        assert!(resumed(Restart::Wait(w)).is_ok());
        assert!(resumed(Restart::Started).is_ok());
        assert!(resumed(Restart::NotErrored).is_ok());
        assert!(resumed(Restart::GaveUp).is_ok());
        assert!(resumed(Restart::Failed(Fail::Internal("x".into()))).is_err());
    }
}
