//! What a torrent here is to a network its music could be shared on (`net/shared.rs`): only looked at, nothing is loaded or started.

use super::*;
use crate::relay_host::{layout, whole};

/// Of a private torrent, or nobody can tell. `loaded`: what its handle says.
pub fn private(app: &App, id: Id20) -> bool {
    app.store.private_of(&app.session, id)
}

/// Has it, or had it, a tracker that is not on Mote's public list? Such a tracker may be a closed group's, also without the mark of a
/// private torrent. One that is not stored, or that another Mote held back, counts too, and so does a list as long as the bridge
/// stores, which may have lost some.
pub fn own_tracker(e: &TorrentEntry) -> bool {
    e.trackers.len() >= crate::netguard::MAX_TRACKERS
        || !e.trackers.iter().all(|t| crate::trackers::is_fallback(t))
        || e.origin.as_ref().and_then(|o| o.all) == Some(false)
}

/// Can nobody tell whether it has one, or who asked for this file, and has the owner not vouched for the file?
pub fn untold(e: &TorrentEntry, i: u32) -> bool {
    let Some(o) = &e.origin else {
        return true;
    };
    (!e.has_all_trackers() || o.before.contains(&i)) && !o.vouched.contains(&i)
}

/// Was this file fetched because another Mote asked for it, and has the owner neither played nor kept it since?
pub fn asked(e: &TorrentEntry, i: u32) -> bool {
    e.origin.as_ref().is_some_and(|o| o.asked.contains(&i))
}

/// The owner vouches for these files of a torrent here: whatever nobody can tell of them, others may have them. Not for a private one, nor for one that is
/// known to have, or to have had, a tracker off the public list. What another Mote asked for stays out. -> how many it
/// changed
pub fn vouch(app: &App, id: Id20, files: &[u32]) -> Result<usize, &'static str> {
    if private(app, id) {
        return Err("private");
    }
    // what the book knows is known from here on
    if let Some(w) = &app.wants {
        super::asked::note(app, w, [id]);
    }
    let mut idx = app.store.index.lock().unwrap();
    let e = idx.torrents.get_mut(&hex(id)).ok_or("unknown")?;
    if own_tracker(e) {
        return Err("tracker");
    }
    let new: Vec<u32> = files.iter().copied().filter(|i| untold(e, *i)).collect();
    if !new.is_empty() {
        e.vouch(&new);
        app.store.mark_dirty();
    }
    Ok(new.len())
}

/// Where each file is that is whole: kept, or in the cache with every piece of it checked. `None` for all of them when its info dict
/// is not there. On a thread that may wait for the disk.
pub fn whole_files(
    store: &Store,
    id: Id20,
    loaded: impl FnOnce(Id20) -> Option<Option<Vec<u8>>>,
) -> Vec<Option<PathBuf>> {
    let Some(held) = held_in(store, id, loaded) else {
        return Vec::new();
    };
    let info = std::fs::read(&held.info).ok();
    let l = info.and_then(|i| layout(&i, id));
    l.map(|l| whole(&held, &l)).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::test_support::*;

    #[test]
    fn a_tracker_that_is_not_on_the_public_list_is_enough() {
        let public = crate::trackers::public_list();
        let of = |t: Vec<String>| {
            let mut e = entry(vec![]);
            e.trackers = t;
            e.origin = Some(Origin::default());
            own_tracker(&e)
        };
        assert!(!of(vec![]));
        assert!(!public.is_empty() && !of(public.clone()));
        let own = "https://tracker.example.org/0123/announce".to_string();
        assert!(of(vec![own.clone()]));
        assert!(of([public, vec![own]].concat()));
        // one that was not stored, or was held back
        let told = |all| {
            let mut e = entry(vec![]);
            e.origin = Some(Origin {
                all,
                ..Origin::default()
            });
            (own_tracker(&e), untold(&e, 0))
        };
        assert_eq!(told(Some(true)), (false, false));
        assert_eq!(told(Some(false)), (true, true));
        assert_eq!(told(None), (false, true));
        let mut e = entry(vec![]);
        assert!(untold(&e, 0) && !asked(&e, 0), "no record");
        e.vouch(&[0]);
        assert!(!untold(&e, 0) && untold(&e, 1) && !own_tracker(&e));
        e.tell(Some(false));
        assert!(untold(&e, 0) && own_tracker(&e), "the word is taken back");
        let one = Origin {
            all: Some(true),
            before: [1].into(),
            ..Origin::default()
        };
        e.origin = Some(one);
        assert!(!untold(&e, 0) && untold(&e, 1));
        // the list may have been cut
        let one = crate::trackers::public_list()[0].clone();
        assert!(!of(vec![one.clone(); 31]) && of(vec![one; 32]));
    }

    #[test]
    fn a_file_is_whole_when_it_is_kept_or_every_piece_was_checked() {
        let d = std::env::temp_dir().join(format!("mote-whole-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let store = test_store(&d);
        // pieces of 16 KiB: 0 to 2 with bytes of a, 2 and 3 of b
        let files = [("a.mp3", vec![1; 40_000]), ("b.mp3", vec![2; 20_000])];
        std::fs::create_dir_all(&d).unwrap();
        let probe = test_torrent(&d, &files);
        let id = parse_info(&probe).unwrap().hash;
        let hx = hex(id);
        let out = store.torrent_dir(&hx);
        std::fs::create_dir_all(&out).unwrap();
        let info = test_torrent(&out, &files);
        std::fs::create_dir_all(store.info_path(&hx).parent().unwrap()).unwrap();
        std::fs::write(store.info_path(&hx), info).unwrap();
        let row = |path: &str, length: u64| FileEntry {
            path: path.into(),
            length,
            ..file(Mode::Stream, false, false)
        };
        let mut e = entry(vec![row("t/a.mp3", 40_000), row("t/b.mp3", 20_000)]);
        let put = |e: &TorrentEntry| {
            let mut i = store.index.lock().unwrap();
            i.torrents.insert(hx.clone(), e.clone());
        };
        put(&e);
        let look = |bits: Option<Option<u8>>| {
            let all = whole_files(&store, id, |_| bits.map(|b| b.map(|b| vec![b])));
            all.iter().map(Option::is_some).collect::<Vec<_>>()
        };
        assert_eq!(look(Some(Some(0xf0))), [false, false], "the index says no");
        e.cached = true;
        put(&e);
        assert_eq!(look(Some(Some(0xf0))), [true, true]);
        assert_eq!(look(Some(Some(0xe0))), [true, false]);
        assert_eq!(
            look(Some(Some(0xd0))),
            [false, false],
            "the piece they share"
        );
        assert_eq!(look(Some(Some(0x30))), [false, true]);
        assert_eq!(look(Some(None)), [false, false], "while it is checked");
        assert_eq!(look(None), [false, false], "no record of its pieces");
        // kept, and only at its length
        std::fs::create_dir_all(&store.dirs.keep).unwrap();
        e.files[0].kept = Some("a.mp3".into());
        put(&e);
        assert_eq!(look(Some(Some(0))), [false, false]);
        std::fs::write(store.dirs.keep.join("a.mp3"), vec![1; 39_999]).unwrap();
        assert_eq!(look(Some(Some(0))), [false, false]);
        std::fs::write(store.dirs.keep.join("a.mp3"), vec![1; 40_000]).unwrap();
        assert_eq!(look(Some(None)), [true, false]);
        // cut off in the cache under a good record
        std::fs::write(out.join("b.mp3"), vec![2; 19_999]).unwrap();
        assert_eq!(look(Some(Some(0xf0))), [true, false]);
        // without its info dict nothing is known
        std::fs::remove_file(store.info_path(&hx)).unwrap();
        assert!(look(Some(Some(0xf0))).is_empty());
        let _ = std::fs::remove_dir_all(&d);
    }
}
