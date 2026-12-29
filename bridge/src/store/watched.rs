//! Which files the owner watched to the end (#280): the bridge's own record (`FileEntry::watched`), so that a
//! download asked for by another Mote may make room by old things that were watched, and by nothing else.
//!
//! The page says it (`PUT /t/{hash}/watched`). The bridge takes it back by itself, without a word from any page,
//! at everything that can mean "I want this again": it is played again, warmed, kept, resumed, or its data goes.
//! Every doubt ends in "not watched", which only means that the file stays.

use super::*;
use crate::cache::{comes_beside, own_bytes, watched_out, Beside};
use serde::Deserialize;

/// Files one request may name (a page sends more in several).
pub const MAX_FILES: usize = 5000;
pub const BODY_LIMIT: usize = 64 * 1024;

#[derive(Deserialize, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Told {
    pub files: Vec<usize>,
    pub watched: bool,
}

/// Exactly `{"files":[<idx>,…],"watched":<bool>}`: a field twice, another field or no file is refused.
pub fn parse_told(body: &[u8]) -> Result<Told, String> {
    if !body.trim_ascii_start().starts_with(b"{") {
        return Err("body must be a JSON object".into()); // serde reads a list as a struct too
    }
    let t: Told = serde_json::from_slice(body)
        .map_err(|_| "body must be {\"files\":[…],\"watched\":true or false}")?;
    if t.files.is_empty() || t.files.len() > MAX_FILES {
        return Err(format!("files: 1 to {MAX_FILES}"));
    }
    Ok(t)
}

/// Does a player's read that starts at `start` say that the file is played again? `ending`: it was marked while a
/// player had it open, and one has it open since: then what is read behind its middle is still the end of that play.
fn plays_again(ending: bool, start: u64, len: u64) -> bool {
    !ending || start < len / 2
}

/// What a library document says of its files.
#[derive(Default, Debug, PartialEq, Eq)]
struct Marks {
    /// File -> when it was marked as watched (unix seconds).
    watched: HashMap<usize, u64>,
    /// Files with a place to go on from.
    places: HashSet<usize>,
}

/// The two fields of a page's document that say what was watched (`w`) and where one stopped (`pos`). What cannot be
/// read is no mark; a place that cannot be read is one.
fn marks_of(doc: &str) -> Marks {
    let mut m = Marks::default();
    let Ok(v) = serde_json::from_str::<Value>(doc) else {
        return m;
    };
    if let Some(w) = v["w"].as_object() {
        m.watched = w
            .iter()
            .filter_map(|(k, t)| Some((k.parse().ok()?, t.as_u64().filter(|t| *t > 0)?)))
            .collect();
    }
    if let Some(p) = v["pos"].as_object() {
        m.places = p.keys().filter_map(|k| k.parse().ok()).collect();
    }
    m
}

/// An old mark has the time of the page that set it, and that clock may run ahead of the bridge's.
const CLOCKS_APART_S: u64 = 86_400;

/// May a mark from before the bridge kept its own be taken over? Only one that is newer, by more than two clocks
/// differ, than everything the bridge knows to have happened to the torrent (`last_used`) and to the file's data on
/// the disk (`written`).
fn takes_old(at: u64, now: u64, last_used: u64, written: Option<u64>) -> bool {
    let after = |t: u64| at > t.saturating_add(CLOCKS_APART_S);
    at <= now && after(last_used) && written.is_some_and(after)
}

/// Who has a file open now?
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Open {
    Nobody,
    /// Only pages that say what they show.
    Pages,
    /// A TV, or a reader no page answers for (another player): it may be anywhere in the file.
    Reader,
}

fn written_at(p: &Path) -> Option<u64> {
    let t = std::fs::metadata(p).ok()?.modified().ok()?;
    Some(t.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs())
}

impl Store {
    /// The page's word. A file that somebody else is reading is not marked: his one read began before the mark, so
    /// nothing would take it back when he stops halfway.
    pub fn tell_watched(
        &self,
        id: Id20,
        told: &Told,
        now: u64,
        open: impl Fn(usize) -> Open,
    ) -> Result<(), Fail> {
        let hx = hex(id);
        let open: Vec<(usize, Open)> = told.files.iter().map(|&i| (i, open(i))).collect();
        let mut idx = self.index.lock().unwrap();
        let e = idx
            .torrents
            .get_mut(&hx)
            .ok_or_else(|| Fail::NotFound("unknown torrent".into()))?;
        if told.files.iter().any(|i| *i >= e.files.len()) {
            return Err(Fail::NotFound("no such file".into()));
        }
        let mut ending = self.ending.lock().unwrap();
        for (i, open) in open {
            let on = told.watched && open != Open::Reader;
            e.files[i].watched = on.then_some(now);
            ending.remove(&(id, i));
            if on && open == Open::Pages {
                ending.insert((id, i));
            }
        }
        drop((ending, idx));
        self.mark_dirty();
        Ok(())
    }

    /// These files are wanted again, or their data goes: nobody has watched them.
    pub(super) fn unwatch(&self, hx: &str, files: &[usize]) {
        let mut any = false;
        if let Some(e) = self.index.lock().unwrap().torrents.get_mut(hx) {
            for &i in files {
                any |= e
                    .files
                    .get_mut(i)
                    .is_some_and(|f| f.watched.take().is_some());
            }
        }
        if any {
            self.mark_dirty();
        }
    }

    /// A player (never a peek) reads the file from `start` on.
    pub fn read_by_player(&self, id: Id20, i: usize, start: u64) {
        let hx = hex(id);
        let len = match self.index.lock().unwrap().torrents.get(&hx) {
            Some(e) => match e.files.get(i) {
                Some(f) if f.watched.is_some() => f.length,
                _ => return,
            },
            None => return,
        };
        let ending = self.ending.lock().unwrap().contains(&(id, i));
        if plays_again(ending, start, len) {
            self.ending.lock().unwrap().remove(&(id, i));
            self.unwatch(&hx, &[i]);
        }
    }

    /// The id of this bridge's marks; `None` where none are kept.
    pub fn marks_id(&self) -> Option<String> {
        let idx = self.index.lock().unwrap();
        idx.marks_id.clone().filter(|_| self.persistent)
    }

    /// Plays that were at their end and are over: the next read of such a file is a new play.
    pub(super) fn sweep_ending(&self, open: impl Fn(Id20, usize) -> bool) {
        self.ending.lock().unwrap().retain(|(id, i)| open(*id, *i));
    }

    /// Once per index: marks the library holds from before the bridge kept its own, where they are certain
    /// (`takes_old`). Before librqbit opens a file, which may touch its time.
    pub fn take_old_marks(&self, now: u64, doc: impl Fn(&str) -> Option<String>) {
        let all: Vec<(String, TorrentEntry)> = {
            let mut idx = self.index.lock().unwrap();
            if idx.marks_id.is_none() {
                idx.marks_id = crate::tickets::new_id().ok();
                // "not watched" may wait in a browser for the id that is lost, and would never arrive
                let files = idx.torrents.values_mut().flat_map(|e| &mut e.files);
                files.for_each(|f| f.watched = None);
                self.mark_dirty();
            }
            if idx.marks.is_some() {
                return;
            }
            idx.marks = Some(now);
            let t = idx.torrents.iter().filter(|(_, e)| e.cached);
            t.map(|(h, e)| (h.clone(), e.clone())).collect()
        };
        self.mark_dirty();
        for (hx, e) in all {
            let Some(m) = doc(&hx).map(|d| marks_of(&d)) else {
                continue;
            };
            let due = |i: &usize, at: u64| at <= now && at > e.last_used && !m.places.contains(i);
            if !m.watched.iter().any(|(i, at)| due(i, *at)) {
                continue;
            }
            let info = std::fs::read(self.info_path(&hx)).ok();
            let Some(meta) = info.and_then(|b| parse_info(&b).ok()) else {
                continue;
            };
            for (i, at) in m.watched.iter().filter(|(i, at)| due(i, **at)) {
                let (Some(f), Some((parts, _))) = (e.files.get(*i), meta.files.get(*i)) else {
                    continue;
                };
                let at_disk = join_inside(&self.torrent_dir(&hx), &rel_of(parts));
                let written = at_disk.and_then(|p| written_at(&p));
                if f.kept.is_none() && takes_old(*at, now, e.last_used, written) {
                    if let Some(t) = self.index.lock().unwrap().torrents.get_mut(&hx) {
                        t.files[*i].watched = Some(*at);
                    }
                }
            }
        }
    }
}

/// Who has the file open: more readers than pages that show it means that one is nobody's page. A TV's read says so
/// by itself: a page that read the file to its end has no read open any more.
pub fn held_open(app: &App, id: Id20, i: usize) -> Open {
    let pages = app.viewers.lock().unwrap().showing(now(), &hex(id), i);
    let act = app.store.activity.lock().unwrap().get(&(id, i)).cloned();
    let (tvs, readers) = act.map_or((0, 0), |a| {
        let n = |c: &AtomicUsize| c.load(Ordering::SeqCst);
        (n(&a.renderers), n(&a.opening) + n(&a.readers))
    });
    open_as(pages, readers, tvs)
}

/// `tvs`: those of the readers that are a TV's.
fn open_as(pages: usize, readers: usize, tvs: usize) -> Open {
    match (pages, readers) {
        _ if tvs > 0 => Open::Reader,
        (0, 0) => Open::Nobody,
        (p, r) if r > p => Open::Reader,
        _ => Open::Pages,
    }
}

/// Does a page's player hold this file, or is it being read?
pub fn open_now(app: &App, id: Id20, i: usize) -> bool {
    let v = app.viewers.lock().unwrap().view(now(), &hex(id), i);
    v.watch
        || v.idle
        || app
            .store
            .activity
            .lock()
            .unwrap()
            .get(&(id, i))
            .is_some_and(|a| a.in_use())
}

/// Per file: is it known to be watched, and which of its cached bytes stand for themselves? `doc`: what the library
/// says now. It can only take away: a file it does not call watched, or names a place in, is not.
fn known(
    e: &TorrentEntry,
    doc: Option<&str>,
    have: &[u8],
    piece: u64,
    total: u64,
    at: &[(u64, u64)],
) -> (Vec<bool>, Vec<u64>) {
    let m = doc.map(marks_of);
    let place = |i: usize| m.as_ref().is_some_and(|m| m.places.contains(&i));
    let whole: Vec<bool> = (0..at.len())
        .map(|i| {
            e.files.get(i).is_some_and(|f| f.watched.is_some())
                && m.as_ref().is_none_or(|m| m.watched.contains_key(&i))
                && !place(i)
        })
        .collect();
    // what only came with the piece of a watched neighbour, and what only goes with a film
    let loose: Vec<bool> = (0..at.len())
        .map(|i| {
            let f = e.files.get(i);
            !place(i) && f.is_some_and(|f| f.mode == Mode::Stream && !f.held)
        })
        .collect();
    let mut own = own_bytes(have, piece, total, at, &whole, &loose);
    let beside: Vec<Option<Beside>> = (0..at.len())
        .map(|i| {
            let f = e.files.get(i).filter(|f| f.mode != Mode::Keep && !f.held);
            f.filter(|_| !place(i) && !whole[i])
                .and_then(|f| comes_beside(&f.path, f.length))
        })
        .collect();
    let sum = |of: &dyn Fn(usize) -> bool| -> u128 {
        let on = own.iter().enumerate().filter(|(i, _)| of(*i));
        on.map(|(_, b)| u128::from(*b)).sum()
    };
    // more than a trifle beside what was watched: then the pictures are the content
    let small = sum(&|i| beside[i] == Some(Beside::Extra)) * 10 < sum(&|i| whole[i]);
    for (b, beside) in own.iter_mut().zip(&beside) {
        match beside {
            Some(Beside::Subtitles) => *b = 0,
            Some(Beside::Extra) if small => *b = 0,
            _ => {}
        }
    }
    (whole, own)
}

/// Is all that the cache holds of this torrent known to be watched to its end (`CacheItem::watched`)? Reads the
/// library's document: asked when room is needed, not at every tick.
#[allow(dead_code)] // the runner of asked downloads asks it (#280)
pub fn watched_now(app: &App, h: &Handle, e: &TorrentEntry) -> bool {
    if e.files.iter().all(|f| f.watched.is_none()) {
        return false;
    }
    let id = h.info_hash();
    let Some(have) = resume_data(&app.session, id) else {
        return false;
    };
    let doc = app.library.as_ref().and_then(|l| l.one(&hex(id)));
    let of = h.with_metadata(|m| {
        let at: Vec<(u64, u64)> = m
            .file_infos
            .iter()
            .map(|f| (f.offset_in_torrent, f.len))
            .collect();
        let l = m.lengths();
        let piece = u64::from(l.default_piece_length());
        known(e, doc.as_deref(), &have, piece, l.total_length(), &at)
    });
    let Ok((whole, own)) = of else {
        return false;
    };
    watched_out(&views(app, h, e, page_alive(app)), &own, &whole)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::holds::end_holds;
    use crate::store::test_support::*;

    fn id() -> Id20 {
        Id20::from_str(H).unwrap()
    }

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("mote-watched-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn with(name: &str, n: usize) -> Store {
        let s = test_store(&dir(name));
        let files = (0..n).map(|_| file(Mode::Stream, false, false)).collect();
        s.index
            .lock()
            .unwrap()
            .torrents
            .insert(H.into(), entry(files));
        s
    }

    fn marks(s: &Store) -> Vec<Option<u64>> {
        let e = s.entry(H).unwrap();
        e.files.iter().map(|f| f.watched).collect()
    }

    fn told(files: &[usize], watched: bool) -> Told {
        Told {
            files: files.to_vec(),
            watched,
        }
    }

    #[test]
    fn only_the_exact_body_is_read() {
        let ok = parse_told(br#" {"files":[0,2],"watched":true}"#).unwrap();
        assert_eq!(ok, told(&[0, 2], true));
        for bad in [
            &br#"{"files":[0]}"#[..],
            br#"{"watched":true}"#,
            br#"{"files":[],"watched":true}"#,
            br#"{"files":[-1],"watched":true}"#,
            br#"{"files":["0"],"watched":true}"#,
            br#"{"files":[0],"watched":1}"#,
            br#"{"files":[0],"watched":null}"#,
            br#"{"files":[0],"watched":true,"at":5}"#,
            br#"{"files":[0],"watched":false,"watched":true}"#,
            br#"[[0],true]"#,
            b"",
        ] {
            assert!(parse_told(bad).is_err(), "{}", String::from_utf8_lossy(bad));
        }
        let many = |n: usize| {
            let f: Vec<usize> = (0..n).collect();
            parse_told(
                json!({ "files": f, "watched": true })
                    .to_string()
                    .as_bytes(),
            )
        };
        assert!(many(MAX_FILES).is_ok());
        assert!(many(MAX_FILES + 1).is_err());
    }

    #[test]
    fn the_page_marks_and_unmarks_and_nothing_unknown() {
        let s = with("tell", 3);
        s.tell_watched(id(), &told(&[0, 2], true), 50, |_| Open::Nobody)
            .unwrap();
        assert_eq!(marks(&s), [Some(50), None, Some(50)]);
        s.tell_watched(id(), &told(&[2], false), 60, |_| Open::Nobody)
            .unwrap();
        assert_eq!(marks(&s), [Some(50), None, None]);
        // one file that is not there refuses all
        assert!(s
            .tell_watched(id(), &told(&[1, 3], true), 70, |_| Open::Nobody)
            .is_err());
        assert_eq!(marks(&s), [Some(50), None, None]);
        let other = Id20::from_str(&"b".repeat(40)).unwrap();
        assert!(s
            .tell_watched(other, &told(&[0], true), 70, |_| Open::Nobody)
            .is_err());
    }

    /// The end of the play that set the mark is read on; any other read is a new play.
    #[test]
    fn played_again_it_is_not_watched() {
        let s = with("again", 1);
        let mark = |open: bool| {
            let open = if open { Open::Pages } else { Open::Nobody };
            s.tell_watched(id(), &told(&[0], true), 50, |_| open)
                .unwrap()
        };
        mark(true);
        s.read_by_player(id(), 0, 9);
        s.read_by_player(id(), 0, 5);
        assert_eq!(marks(&s), [Some(50)], "still the end of it");
        s.read_by_player(id(), 0, 4);
        assert_eq!(marks(&s), [None], "from before its middle");
        mark(true);
        s.sweep_ending(|_, _| true);
        s.read_by_player(id(), 0, 9);
        assert_eq!(marks(&s), [Some(50)]);
        s.sweep_ending(|_, _| false);
        s.read_by_player(id(), 0, 9);
        assert_eq!(marks(&s), [None], "closed, then opened again near its end");
        mark(false);
        s.read_by_player(id(), 0, 9);
        assert_eq!(marks(&s), [None], "marked by hand, then played");
        s.read_by_player(id(), 7, 0); // no such file
    }

    #[test]
    fn a_reader_without_a_page_keeps_its_file() {
        let s = with("tv", 1);
        s.read_by_player(id(), 0, 0); // the TV's only request
        let mark = |open| {
            s.tell_watched(id(), &told(&[0], true), 50, |_| open)
                .unwrap()
        };
        mark(Open::Reader); // elsewhere, while the TV reads
        s.sweep_ending(|_, _| false); // it stops at 40 %
        assert_eq!(marks(&s), [None]);
        mark(Open::Nobody);
        mark(Open::Reader);
        assert_eq!(marks(&s), [None], "nor does an older mark stay");
        assert_eq!(open_as(0, 0, 0), Open::Nobody);
        assert_eq!(open_as(1, 0, 0), Open::Pages, "read to its end");
        assert_eq!(open_as(2, 2, 0), Open::Pages);
        assert_eq!(open_as(1, 2, 0), Open::Reader, "another player");
        assert_eq!(open_as(0, 1, 0), Open::Reader);
        let act = Arc::new(Activity::default());
        let tv = RendererRead::new(&act);
        let n = act.renderers.load(Ordering::SeqCst);
        assert_eq!(
            open_as(1, 1, n),
            Open::Reader,
            "a TV, and a page that read to the end"
        );
        drop(tv);
        assert_eq!(act.renderers.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn a_new_id_ends_the_marks_of_the_old_one() {
        let s = with("newid", 2);
        s.tell_watched(id(), &told(&[0], true), 50, |_| Open::Nobody)
            .unwrap();
        s.index.lock().unwrap().marks = Some(1);
        s.take_old_marks(60, |_| None);
        assert_eq!(marks(&s), [None, None]);
        let first = s.marks_id();
        s.tell_watched(id(), &told(&[0], true), 70, |_| Open::Nobody)
            .unwrap();
        s.take_old_marks(80, |_| None);
        assert_eq!((marks(&s), s.marks_id()), (vec![Some(70), None], first));
    }

    #[test]
    fn a_hold_that_ends_takes_the_mark_away() {
        let s = with("ends", 2);
        s.tell_watched(id(), &told(&[0, 1], true), 50, |_| Open::Nobody)
            .unwrap();
        assert!(end_holds(&s, H, &[1], Err(Fail::Conflict("no".into()))).is_err());
        assert_eq!(marks(&s), [Some(50), Some(50)]);
        end_holds(&s, H, &[1], Ok(())).unwrap();
        assert_eq!(marks(&s), [Some(50), None]);
    }

    /// Every place that fetches or throws away at a press, or drops data, takes the mark away.
    #[test]
    fn every_way_to_want_it_again_is_wired() {
        let body = |src: &str, sig: &str| {
            let at = src.find(sig).unwrap_or_else(|| panic!("{sig}"));
            let end = src[at..].find("\n}\n").unwrap();
            src[at..at + end].to_string()
        };
        let m = include_str!("mod.rs");
        for sig in ["pub async fn set_mode(", "async fn drop_cache_locked("] {
            assert!(body(m, sig).contains(".unwatch("), "{sig}");
        }
        let kept = body(include_str!("keep.rs"), "pub async fn delete_kept(");
        assert!(kept.contains(".unwatch("));
        assert!(body(m, "pub async fn reconcile(").contains("watched = None"));
        assert!(body(m, "pub async fn tick(").contains("sweep_ending("));
        let api = include_str!("../api.rs");
        assert!(body(api, "async fn serve(").contains(
            "if how != Reader::Peek {\n        app.store.read_by_player(id, idx, start);"
        ));
        // from before the file is opened until the answer's body ends
        let serve = body(api, "async fn serve(");
        let tv = serve
            .find("let tv_read = renderer.then(|| store::RendererRead::new(&act));")
            .unwrap();
        assert!(tv < serve.find("store::Opening::new(&act)").unwrap());
        assert!(serve.contains("deliver(&app, guarded, &fname, &span, dl, renderer, tv_read)"));
        assert!(body(api, "pub(crate) fn deliver(").contains("let _open = &tv_read;"));
    }

    #[test]
    fn a_document_is_read_strictly() {
        let m = marks_of(
            r#"{"w":{"0":100,"1":0,"2":"5","x":7,"3":1.5},"pos":{"4":[9,10,11],"5":null}}"#,
        );
        assert_eq!(m.watched, HashMap::from([(0, 100)]));
        assert_eq!(m.places, HashSet::from([4, 5]));
        for none in ["", "[]", "7", r#"{"w":[1],"pos":3}"#, r#"{"x":1}"#] {
            assert_eq!(marks_of(none), Marks::default());
        }
    }

    #[test]
    fn an_old_mark_must_be_newer_than_all_the_bridge_knows() {
        let day = CLOCKS_APART_S;
        assert!(takes_old(day + 100, day + 200, 99, Some(99)));
        assert!(!takes_old(day + 100, day + 200, 100, Some(99)));
        assert!(!takes_old(day + 100, day + 200, 99, Some(100)));
        assert!(!takes_old(100, 200, 100, Some(50)), "used since");
        assert!(!takes_old(100, 200, 50, Some(100)), "fetched since");
        assert!(!takes_old(100, 200, 50, None), "not known");
        assert!(!takes_old(201, 200, 50, Some(50)), "a clock ahead");
        // marked at 23 by a phone 3 hours ahead; played again at 21
        assert!(!takes_old(23 * 3600, 23 * 3600 + 1800, 21 * 3600, Some(0)));
    }

    /// Over a real info dict and real files.
    #[test]
    fn old_marks_are_taken_once_and_only_where_certain() {
        let d = dir("old");
        let s = test_store(&d);
        let at = s.torrent_dir("x");
        std::fs::create_dir_all(&at).unwrap();
        let names = ["a.mkv", "b.mkv", "c.mkv", "d.mkv"];
        let files: Vec<_> = names.iter().map(|n| (*n, vec![1u8; 10])).collect();
        let info = test_torrent(&at, &files);
        let hx = hex(parse_info(&info).unwrap().hash);
        std::fs::rename(&at, s.torrent_dir(&hx)).unwrap();
        let ip = s.info_path(&hx);
        std::fs::create_dir_all(ip.parent().unwrap()).unwrap();
        std::fs::write(&ip, &info).unwrap();
        let t = now();
        let put = |last_used: u64| {
            let mut e = entry((0..4).map(|_| file(Mode::Stream, false, false)).collect());
            e.cached = true;
            e.last_used = last_used;
            s.index.lock().unwrap().torrents.insert(hx.clone(), e);
        };
        // 0: newer than its data; 1: older; 2: it has a place too; 3: no mark
        let doc = json!({ "w": { "0": t + 2 * CLOCKS_APART_S, "1": t - 100, "2": t + 2 * CLOCKS_APART_S }, "pos": { "2": [5, 10, t] } });
        let take = || {
            s.take_old_marks(t + 3 * CLOCKS_APART_S, |h| {
                (h == hx).then(|| doc.to_string())
            })
        };
        let got = || {
            let e = s.entry(&hx).unwrap();
            e.files.iter().map(|f| f.watched).collect::<Vec<_>>()
        };
        put(t - 500);
        take();
        assert_eq!(got(), [Some(t + 2 * CLOCKS_APART_S), None, None, None]);
        put(t - 500);
        take();
        assert_eq!(got(), [None; 4], "once");
        // the marks have a name, for as long as their file: an older bridge drops it with them
        let name = || s.index.lock().unwrap().marks_id.clone();
        let named = name().unwrap();
        assert!(
            s.marks_id().is_none() || s.persistent,
            "none without a data directory"
        );
        assert!(named.len() == 32 && named.bytes().all(|b| b.is_ascii_hexdigit()));
        take();
        assert_eq!(name().as_ref(), Some(&named));
        let text = serde_json::to_string(&*s.index.lock().unwrap()).unwrap();
        let read: Index = serde_json::from_str(&text).unwrap();
        assert_eq!(read.marks_id, Some(named.clone()));
        s.index.lock().unwrap().marks_id = None;
        take();
        assert!(name().is_some_and(|n| n != named));
        s.index.lock().unwrap().marks = None;
        put(t + CLOCKS_APART_S);
        take();
        assert_eq!(got(), [None; 4], "the torrent was used since");
    }

    fn known_of(e: &TorrentEntry, doc: Option<&str>, have: &[u8]) -> (Vec<bool>, Vec<u64>) {
        let mut off = 0;
        let at: Vec<_> = e
            .files
            .iter()
            .map(|f| {
                off += f.length;
                (off - f.length, f.length)
            })
            .collect();
        known(e, doc, have, 8, off, &at)
    }

    /// Three files of 10 bytes in pieces of 8: 0-9, 10-19, 20-29 over pieces 0..=3.
    #[test]
    fn a_neighbours_piece_is_not_a_file_of_its_own() {
        let mut e = entry(vec![file(Mode::Stream, false, false); 3]);
        e.files[0].watched = Some(5);
        let have = [0b1100_0000];
        assert_eq!(
            known_of(&e, None, &have),
            (vec![true, false, false], vec![10, 0, 0])
        );
        // one more piece is the second file's own
        let (_, own) = known_of(&e, None, &[0b1110_0000]);
        assert!(own[1] > 0);
        // asked for by a press, held or with a place in it: all of it counts
        for (mode, held) in [
            (Mode::Warm, false),
            (Mode::Keep, false),
            (Mode::Stream, true),
        ] {
            let mut e = e.clone();
            (e.files[1].mode, e.files[1].held) = (mode, held);
            assert_eq!(known_of(&e, None, &have).1, [10, 6, 0]);
        }
        let place = r#"{"w":{"0":5},"pos":{"1":[3,9,9]}}"#;
        assert_eq!(known_of(&e, Some(place), &have).1, [10, 6, 0]);
    }

    #[test]
    fn the_library_can_only_take_a_mark_away() {
        let mut e = entry(vec![file(Mode::Stream, false, false); 2]);
        e.files[0].watched = Some(5);
        let whole = |doc| known_of(&e, doc, &[0xff]).0;
        assert_eq!(whole(None), [true, false], "no document says nothing");
        assert_eq!(whole(Some(r#"{"w":{"0":9,"1":9}}"#)), [true, false]);
        assert_eq!(whole(Some(r#"{"w":{"1":9}}"#)), [false, false], "unmarked");
        assert_eq!(
            whole(Some(r#"{"w":{"0":9},"pos":{"0":[1,2,3]}}"#)),
            [false, false],
            "half watched again"
        );
        assert_eq!(whole(Some(r#"{"x":1}"#)), [false, false], "removed");
    }

    #[test]
    fn a_films_subtitles_go_with_it_unless_kept_or_held() {
        let mut e = entry(vec![file(Mode::Warm, false, false); 2]);
        e.files[0].watched = Some(5);
        e.files[1].path = "a.en.srt".into();
        assert_eq!(known_of(&e, None, &[0xff]).1, [10, 0]);
        e.files[1].held = true;
        assert_eq!(known_of(&e, None, &[0xff]).1, [10, 10]);
        e.files[1].held = false;
        e.files[1].mode = Mode::Keep;
        assert_eq!(known_of(&e, None, &[0xff]).1, [10, 10]);
    }

    #[test]
    fn pictures_that_are_the_content_stay() {
        let mut e = entry(vec![file(Mode::Warm, false, false); 3]);
        e.files[0].watched = Some(5);
        e.files[1].path = "a/1.jpg".into();
        e.files[2].path = "a/2.nfo".into();
        assert_eq!(known_of(&e, None, &[0xff]).1, [10, 10, 10]);
        // under a tenth of what was watched, together
        e.files[0].length = 101;
        (e.files[1].length, e.files[2].length) = (4, 6);
        assert_eq!(known_of(&e, None, &[0xff; 2]).1, [101, 0, 0]);
        e.files[0].length = 100;
        assert_eq!(known_of(&e, None, &[0xff; 2]).1, [100, 4, 6]);
    }

    /// The whole of it over a real session: marked it may go, played again or warmed it stays.
    #[cfg(not(windows))]
    #[tokio::test]
    async fn a_loaded_torrent_says_whether_it_is_watched_out() {
        let d = dir("app");
        let app = test_app(&d, 1 << 30).await;
        let tmp = d.join("tmp");
        std::fs::create_dir_all(&tmp).unwrap();
        let info = test_torrent(
            &tmp,
            &[("a.mkv", vec![7; 40_000]), ("b.mkv", vec![8; 40_000])],
        );
        let hx = hex(parse_info(&info).unwrap().hash);
        std::fs::rename(&tmp, app.store.torrent_dir(&hx)).unwrap();
        let h = test_register(&app, &info).await;
        for _ in 0..500 {
            if run_of(&h).settled() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        let id = h.info_hash();
        assert_eq!(file_bytes(&app.session, &h), [40_000, 40_000]);
        let out = || watched_now(&app, &h, &app.store.entry(&hx).unwrap());
        let tell = |f: &[usize], on| {
            app.store
                .tell_watched(id, &told(f, on), now(), |_| Open::Nobody)
        };
        assert!(!out());
        tell(&[0], true).unwrap();
        assert!(!out(), "the other one is not watched yet");
        tell(&[1], true).unwrap();
        assert!(out());
        app.store.read_by_player(id, 1, 0);
        assert!(!out(), "played again");
        tell(&[1], true).unwrap();
        // a piece of the first file lent to another Mote; the second one's mark stays
        assert!(out());
        crate::relay_host::Holder::lent(&Lending(app.clone()), id, &[0]);
        assert!(!out(), "streamed to another Mote");
        assert!(app.store.entry(&hx).unwrap().files[1].watched.is_some());
        tell(&[0], true).unwrap();
        set_mode(&app, &hx, Some(0), Mode::Warm).await.unwrap();
        assert!(!out(), "warmed by a press");
        tell(&[0], true).unwrap();
        assert!(out());
        drop_cache(&app, &hx).await.unwrap();
        let e = app.store.entry(&hx).unwrap();
        assert!(e.files.iter().all(|f| f.watched.is_none()), "its data went");
        let _ = std::fs::remove_dir_all(&d);
    }
}
