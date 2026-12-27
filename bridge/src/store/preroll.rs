//! Hot start: the head of a file a page shows next (`viewers` `next`), fetched before play is pressed.
//!
//! The bridge opens a librqbit stream of the file itself and never reads it. librqbit fetches, ahead of
//! anything else, the pieces from an open stream's position to 32 MiB further (`cache::PREROLL_HEAD`),
//! whether or not the file is selected, and keeps a torrent connected while a stream of an unfinished
//! file is open. So with nothing selected, only that window arrives: the head, then (the stream moved
//! to `cache::preroll_at`) the tail. Nothing here touches the index: no mode, no hold, no `lastUsed`.

use super::*;
use tokio::io::AsyncSeekExt;

/// One file being pre-rolled: a stream of the handle it was opened on, held at `at`.
pub(super) struct Held {
    handle: Handle,
    /// librqbit's `FileStream` (not nameable from outside the crate).
    stream: Box<dyn tokio::io::AsyncSeek + Send + Unpin>,
    at: u64,
}

/// A torrent stopped on a full disk: nothing is pre-rolled until that clears.
fn disk_full(app: &App) -> bool {
    let handles: Vec<Handle> = app
        .session
        .with_torrents(|it| it.map(|(_, h)| h.clone()).collect());
    handles.iter().any(|h| {
        torrent_error(h).is_some_and(|t| classify_error(&t, cfg!(windows)) == Why::DiskFull)
    })
}

/// A loaded torrent as the pick sees it: its files as the plan does, and where each lies in its
/// verified pieces (for `preroll_at` and `preroll_window`).
struct Candidate {
    views: Vec<FileView>,
    have: Vec<u8>,
    piece: u64,
    total: u64,
    /// (offset in the torrent, length) per file
    files: Vec<(u64, u64)>,
}

/// A torrent, if it may be pre-rolled at all: settled (not checking) and not in librqbit's error
/// state, so a pre-roll never asks for a restart; and, paused, startable as it is (no tracker reload
/// due), so one that cannot be pre-rolled takes no place.
fn candidate(app: &App, hx: &str, alive: bool) -> Option<Candidate> {
    let id = Id20::from_str(hx).ok()?;
    let h = app.session.get(TorrentIdOrHash::Hash(id))?;
    match run_of(&h) {
        Run::Live => {}
        Run::Paused if !refused_reload_due(app, &h, None) => {}
        _ => return None,
    }
    let e = app.store.entry(hx)?;
    let api = librqbit::Api::new(app.session.clone(), None);
    let (have, _) = api.api_dump_haves(TorrentIdOrHash::Hash(id)).ok()?;
    let (piece, total, files) = h
        .with_metadata(|m| {
            let files = m
                .file_infos
                .iter()
                .map(|fi| (fi.offset_in_torrent, fi.len))
                .collect();
            let l = m.lengths();
            (l.default_piece_length() as u64, l.total_length(), files)
        })
        .ok()?;
    Some(Candidate {
        views: views(app, &h, &e, alive),
        have: have.as_raw_slice().to_vec(),
        piece,
        total,
        files,
    })
}

impl Candidate {
    /// Where its file `i` would be held, `None` once its head and tail are on disk (or no such file).
    fn at(&self, i: usize) -> Option<u64> {
        let &(off, len) = self.files.get(i)?;
        crate::cache::preroll_at(&self.have, self.piece, self.total, off, len)
    }
}

/// The files of `id` the bridge pre-rolls now: those pages name in `next` that
/// `viewers::pick_prerolls` takes, of torrents already loaded in this run (none is loaded or added
/// for it), while `downloads::preroll_allowed`.
pub(super) fn picked_prerolls(app: &App, id: Id20) -> Vec<usize> {
    let hx = hex(id);
    if !app.viewers.lock().unwrap().names_next(now(), &hx) {
        return Vec::new();
    }
    picked_all(app)
        .into_iter()
        .filter(|(h, _)| *h == hx)
        .map(|(_, i)| i)
        .collect()
}

/// Every file the bridge pre-rolls now, of any torrent: worked out once per tick (`tick` keeps it
/// in `Store::tick_pick` while it brings every torrent in line), afresh for any other caller.
fn picked_all(app: &App) -> Vec<(String, usize)> {
    if let Some(p) = app.store.tick_pick.lock().unwrap().as_ref() {
        return p.clone();
    }
    pick_now(app)
}

/// `picked_all`, worked out now.
pub(super) fn pick_now(app: &App) -> Vec<(String, usize)> {
    let t = now();
    let level = *app.level.borrow();
    if !downloads::preroll_allowed(level, app.quiet.load(Ordering::SeqCst), disk_full(app)) {
        return Vec::new();
    }
    let files = app.viewers.lock().unwrap().next_files(t);
    let alive = page_alive(app);
    // a pre-roll never makes the bridge evict anything: one not yet held starts only while its
    // window fits under the limit (held ones are pinned, and their bytes are in `used` already)
    let mut used: Option<Option<u64>> = None;
    let mut reserved = 0u64;
    let mut seen: HashMap<String, Option<Candidate>> = HashMap::new();
    crate::viewers::pick_prerolls(&files, |h, i| {
        let Some(c) = seen
            .entry(h.to_string())
            .or_insert_with(|| candidate(app, h, alive))
            .as_ref()
        else {
            return false;
        };
        if !crate::cache::may_preroll(&c.views, i, level.starved) || c.at(i).is_none() {
            return false;
        }
        let held = Id20::from_str(h)
            .is_ok_and(|id| app.store.prerolls.lock().unwrap().contains_key(&(id, i)));
        if held {
            return true;
        }
        let used = *used.get_or_insert_with(|| app.store.persistent.then(|| cache_used(app)));
        let Some(used) = used else {
            return true;
        };
        let window = crate::cache::preroll_window(c.piece, c.files[i].1);
        if !crate::cache::preroll_fits(used, reserved, window, app.store.limit()) {
            return false;
        }
        reserved += window;
        true
    })
}

impl Store {
    /// Does `id` hold a pre-roll now (eviction leaves it alone: `cache::evict_pinned`)?
    pub(super) fn holds_preroll(&self, id: Id20) -> bool {
        self.prerolls.lock().unwrap().keys().any(|(x, _)| *x == id)
    }
}

/// The torrents holding a pre-roll now: brought in line with the rest when a lease changes, so one a
/// newer title displaced pauses at once, not at the next tick.
pub fn preroll_holders(app: &App) -> Vec<String> {
    let mut out: Vec<String> = app
        .store
        .prerolls
        .lock()
        .unwrap()
        .keys()
        .map(|(id, _)| hex(*id))
        .collect();
    out.sort();
    out.dedup();
    out
}

/// The plan as carried out: a pre-roll makes the torrent run (`Plan::run`) only when it can start
/// as it is. One that would have to be loaded again first (it holds a tracker refused in this run)
/// is not pre-rolled: a pre-roll never reloads a handle; the play does that.
pub(super) fn with_preroll(app: &App, h: &Handle, run: Run, mut p: Plan) -> Plan {
    if !p.run && !p.preroll.is_empty() && run == Run::Paused && refused_reload_due(app, h, None) {
        p.preroll.clear();
    }
    p.run = p.runs();
    p
}

/// A stream of file `i` on a torrent that may have nothing selected, with every peer librqbit let go
/// called back. librqbit notes the stream before it calls them back (our patch, `mote-helpers-4`), but
/// lets a peer go in two steps: a look whether a stream needs it, then the letting go. A stream opened
/// just in between misses that peer until another stream opens, and nothing is selected that would call
/// it back. A second stream, let go at once, does.
pub async fn open_stream(
    h: Handle,
    i: usize,
) -> Result<impl tokio::io::AsyncRead + tokio::io::AsyncSeek + Send + Unpin + 'static, String> {
    let s = h.clone().stream(i).await.map_err(|e| format!("{e:#}"))?;
    drop(h.stream(i).await.map_err(|e| format!("{e:#}"))?);
    Ok(s)
}

/// Hold a stream on each of `files` of `h` at its `preroll_at` place, and let go of every other this
/// torrent holds (or one opened on a handle that has since been replaced). Caller holds `ops`.
pub(super) async fn hold_prerolls(app: &App, h: &Handle, files: &[usize]) {
    let id = h.info_hash();
    // Other torrents' pre-rolls the pick no longer takes (a newer title displaced them, a stream
    // started playing) let go now, whichever torrent is brought in line: the caps and stream first
    // hold at once, not only at those torrents' own next pass (which pauses them).
    let others = app
        .store
        .prerolls
        .lock()
        .unwrap()
        .keys()
        .any(|(x, _)| *x != id);
    let all: Vec<(Id20, usize)> = if others {
        picked_all(app)
            .into_iter()
            .filter_map(|(hx, i)| Some((Id20::from_str(&hx).ok()?, i)))
            .collect()
    } else {
        Vec::new()
    };
    let stale: Vec<Held> = {
        let mut held = app.store.prerolls.lock().unwrap();
        let gone: Vec<(Id20, usize)> = held
            .iter()
            .filter(|((x, i), k)| {
                if *x == id {
                    !files.contains(i) || !Arc::ptr_eq(&k.handle, h)
                } else {
                    !all.contains(&(*x, *i))
                }
            })
            .map(|(k, _)| *k)
            .collect();
        gone.iter().filter_map(|k| held.remove(k)).collect()
    };
    drop(stale);
    if files.is_empty() {
        return;
    }
    let Some(places) = places(app, h, files) else {
        return;
    };
    let hx = hex(id);
    for (i, at) in places {
        let had = app.store.prerolls.lock().unwrap().remove(&(id, i));
        let mut k = match had {
            Some(k) => k,
            None => match open_stream(h.clone(), i).await {
                Ok(stream) => Held {
                    handle: h.clone(),
                    stream: Box::new(stream),
                    at: 0,
                },
                Err(e) => {
                    elogln!(
                        "cache: pre-roll of {hx} file {i}: {}",
                        crate::log::no_paths(&e)
                    );
                    continue;
                }
            },
        };
        if k.at != at {
            if let Err(e) = k.stream.seek(std::io::SeekFrom::Start(at)).await {
                elogln!(
                    "cache: pre-roll of {hx} file {i}: {}",
                    crate::log::no_paths(&format!("{e:#}"))
                );
                continue;
            }
            k.at = at;
        }
        app.store.prerolls.lock().unwrap().insert((id, i), k);
    }
}

/// Where each of `files` is held (`preroll_at`), from the torrent's verified pieces.
fn places(app: &App, h: &Handle, files: &[usize]) -> Option<Vec<(usize, u64)>> {
    let id = h.info_hash();
    let api = librqbit::Api::new(app.session.clone(), None);
    let (have, _) = api.api_dump_haves(TorrentIdOrHash::Hash(id)).ok()?;
    h.with_metadata(|m| {
        let piece = m.lengths().default_piece_length() as u64;
        let total = m.lengths().total_length();
        files
            .iter()
            .filter_map(|&i| {
                let fi = m.file_infos.get(i)?;
                let at = crate::cache::preroll_at(
                    have.as_raw_slice(),
                    piece,
                    total,
                    fi.offset_in_torrent,
                    fi.len,
                )?;
                Some((i, at))
            })
            .collect()
    })
    .ok()
}

impl Store {
    /// Let go of every pre-roll of `id` (it leaves the session, its data goes, or it is in error).
    pub(super) fn drop_prerolls(&self, id: Id20) {
        let gone: Vec<Held> = {
            let mut held = self.prerolls.lock().unwrap();
            let keys: Vec<(Id20, usize)> = held.keys().filter(|(x, _)| *x == id).copied().collect();
            keys.iter().filter_map(|k| held.remove(k)).collect()
        };
        drop(gone);
    }

    /// Pre-rolls whose torrent left the session, or was loaded again, go (`tick`).
    pub(super) fn sweep_prerolls(&self, session: &librqbit::Session) {
        let gone: Vec<Held> = {
            let mut held = self.prerolls.lock().unwrap();
            let keys: Vec<(Id20, usize)> = held
                .iter()
                .filter(|((id, _), k)| {
                    session
                        .get(TorrentIdOrHash::Hash(*id))
                        .is_none_or(|h| !Arc::ptr_eq(&h, &k.handle))
                })
                .map(|(k, _)| *k)
                .collect();
            keys.iter().filter_map(|k| held.remove(k)).collect()
        };
        drop(gone);
    }
}

#[cfg(test)]
mod tests {

    /// Against two real librqbit sessions on 127.0.0.1 (one seeds, one fetches; no DHT, trackers or
    /// discovery): a stream held and never read, on a torrent that selects nothing, brings the head
    /// of the file and then, moved to `preroll_at`, its tail, and nothing in between; the file stays
    /// unselected. Not on Windows: the seed listens, and the firewall there asks the user about every
    /// new test program.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_held_stream_brings_the_head_then_the_tail_and_nothing_else() {
        use super::*;
        use crate::cache::{file_ranges, preroll_at, PREROLL_HEAD, PREROLL_TAIL};
        use crate::store::test_support::*;
        use librqbit::{ListenerMode, ListenerOptions, Session, SessionOptions};
        use std::time::Duration;
        const PIECE: u64 = 16384;
        let d = std::env::temp_dir().join(format!("mote-preroll-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let (seed_dir, get_dir) = (d.join("seed"), d.join("get"));
        std::fs::create_dir_all(&seed_dir).unwrap();
        std::fs::create_dir_all(&get_dir).unwrap();
        let len = PREROLL_HEAD + 16 * 1024 * 1024;
        let data: Vec<u8> = (0..len).map(|i| (i / PIECE % 251) as u8).collect();
        let info = test_torrent(&seed_dir, &[("a.mkv", data)]);
        let quiet = |listen| SessionOptions {
            dht: None,
            disable_local_service_discovery: true,
            listen,
            ..Default::default()
        };
        let seed = Session::new_with_opts(
            seed_dir.clone(),
            quiet(Some(ListenerOptions {
                mode: ListenerMode::TcpOnly,
                listen_addr: (std::net::Ipv4Addr::LOCALHOST, 0).into(),
                ipv4_only: true,
                ..Default::default()
            })),
        )
        .await
        .unwrap();
        let add = AddTorrent::TorrentFileBytes(torrent_bytes(&info, &[]).into());
        let opts = AddTorrentOptions {
            overwrite: true,
            output_folder: Some(seed_dir.to_str().unwrap().into()),
            ..Default::default()
        };
        let s = seed.add_torrent(add, Some(opts)).await.unwrap();
        s.into_handle()
            .unwrap()
            .wait_until_initialized()
            .await
            .unwrap();
        let at = seed.listen_addr().unwrap();

        let mut o = quiet(None);
        o.disable_upload = true; // as the bridge runs by default
        let get = Session::new_with_opts(get_dir.clone(), o).await.unwrap();
        let add = AddTorrent::TorrentFileBytes(torrent_bytes(&info, &[]).into());
        let opts = AddTorrentOptions {
            paused: true,
            only_files: Some(vec![]),
            overwrite: true,
            output_folder: Some(get_dir.to_str().unwrap().into()),
            initial_peers: Some(vec![at]),
            ..Default::default()
        };
        let h = get.add_torrent(add, Some(opts)).await.unwrap();
        let h = h.into_handle().unwrap();
        h.wait_until_initialized().await.unwrap();
        // as `apply_as` does: started, then the stream opened
        get.unpause(&h).await.unwrap();
        let mut stream = open_stream(h.clone(), 0).await.unwrap();
        let api = librqbit::Api::new(get.clone(), None);
        let id = TorrentIdOrHash::Hash(h.info_hash());
        let have = || api.api_dump_haves(id).unwrap().0.as_raw_slice().to_vec();
        let ranges = || file_ranges(&have(), PIECE, len, 0, len);
        async fn until(want: impl Fn() -> bool, show: impl Fn() -> String) {
            let deadline = std::time::Instant::now() + Duration::from_secs(60);
            while !want() {
                assert!(std::time::Instant::now() < deadline, "{}", show());
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        }
        let show = || format!("{:?}", ranges());
        until(|| preroll_at(&have(), PIECE, len, 0, len) != Some(0), show).await;
        // a moment more: nothing past the head arrives
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert_eq!(ranges(), vec![(0, PREROLL_HEAD)]);
        let tail = preroll_at(&have(), PIECE, len, 0, len).unwrap();
        assert_eq!(tail, len - PREROLL_TAIL);
        stream.seek(std::io::SeekFrom::Start(tail)).await.unwrap();
        let both = vec![(0, PREROLL_HEAD), (tail, len)];
        until(|| ranges() == both, show).await;
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert_eq!(ranges(), both);
        assert_eq!(h.only_files(), Some(vec![]), "never selected");
        assert_eq!(
            preroll_at(&have(), PIECE, len, 0, len),
            None,
            "done: let go"
        );
        drop(stream);
        get.stop().await;
        seed.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }

    /// Opening a pre-roll's stream on a running torrent with nothing selected calls back every
    /// peer librqbit had let go: with one `stream()` alone its dialler lets some go again, before
    /// it sees the stream, and they stay so. 300 peers, so that it is at work meanwhile.
    #[cfg(not(windows))]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_held_stream_calls_back_every_peer_let_go() {
        use super::*;
        use crate::store::test_support::*;
        use librqbit::{Session, SessionOptions};
        use std::time::{Duration, Instant};
        const PEERS: u16 = 300;
        let d = std::env::temp_dir().join(format!("mote-preroll-peers-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let (made, got) = (d.join("made"), d.join("got"));
        std::fs::create_dir_all(&made).unwrap();
        std::fs::create_dir_all(&got).unwrap();
        let info = test_torrent(&made, &[("a.mkv", vec![7; 100_000])]);
        let o = SessionOptions {
            dht: None,
            disable_local_service_discovery: true,
            disable_upload: true,
            ..Default::default()
        };
        let get = Session::new_with_opts(got.clone(), o).await.unwrap();
        // nobody listens there: each is refused at once
        let peers = (0..PEERS).map(|i| ([127, 0, 0, 2], 1000 + i).into());
        let opts = AddTorrentOptions {
            paused: true,
            only_files: Some(vec![]),
            overwrite: true,
            output_folder: Some(got.to_str().unwrap().into()),
            initial_peers: Some(peers.collect()),
            ..Default::default()
        };
        let add = AddTorrent::TorrentFileBytes(torrent_bytes(&info, &[]).into());
        let h = get.add_torrent(add, Some(opts)).await.unwrap();
        let h = h.into_handle().unwrap();
        h.wait_until_initialized().await.unwrap();
        get.unpause(&h).await.unwrap();
        let count = |what: fn(&str) -> bool| {
            let all =
                serde_json::from_value(serde_json::json!({ "state": "all" })).unwrap_or_default();
            let peers = h.live().unwrap().per_peer_stats_snapshot(all).peers;
            peers.values().filter(|p| what(p.state)).count()
        };
        let until = |what: fn(&str) -> bool, n: usize| {
            let count = &count;
            async move {
                let at = Instant::now();
                while count(what) != n && at.elapsed() < Duration::from_secs(30) {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
                count(what)
            }
        };
        let all = usize::from(PEERS);
        assert_eq!(
            until(|s| s == "not needed", all).await,
            all,
            "nothing wanted"
        );
        let stream = open_stream(h.clone(), 0).await.unwrap();
        // the dialler has been through its whole queue
        assert_eq!(until(|s| s == "queued", 0).await, 0);
        assert_eq!(count(|s| s == "not needed"), 0, "let go again");
        drop(stream);
        get.stop().await;
        let _ = std::fs::remove_dir_all(&d);
    }
}
