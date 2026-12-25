//! A player's read waiting on one piece that a slow or choking peer holds, while the rest of the
//! swarm delivers. librqbit 9.1 gives a stream's piece to the first peer that asks and never gives
//! it again by priority while it is in flight; another peer takes it over only once it has been in
//! flight ten times that peer's own mean piece time (`try_steal`), and a choke mid-piece leaves it
//! where it is. So one piece at the play head can stay the only hole for a minute while dozens after
//! it arrive. `decide` says when that is what happens; the store then deselects and reselects the
//! file (`requeue`), which marks every missing piece of it queued again. librqbit's `inflight` is
//! left as it is, so the priority loop of `acquire_piece` (which skips in-flight pieces) never hands
//! the stuck piece out; only its file-order loop does, so it is kicked only with at most
//! `AHEAD_MAX` queued pieces ahead of it there (`first_queued`). Pure: time, the bitfield and the torrent's counters are passed in.

use std::{
    collections::{HashMap, HashSet},
    hash::Hash,
    ops::Range,
    path::Path,
};

/// `Read::at` when no player's read waits.
pub const NO_WAIT: u64 = u64::MAX;

/// Of the waits of one file's reads, (the byte, since when), the one the tick watches: the oldest,
/// and of two as old the one nearer the start.
pub fn oldest(waits: impl Iterator<Item = (u64, u64)>) -> Option<(u64, u64)> {
    waits.min_by_key(|&(at, since)| (since, at))
}

/// How long the same piece must be the hole before it is asked for again.
pub const HOLD_MS: u64 = 12_000;
/// Other pieces that must have arrived meanwhile: a swarm that delivers nothing is not helped.
pub const MIN_OTHERS: u64 = 4;
/// The wait must be this many times the mean time of the pieces that arrived meanwhile.
pub const SLOWER: u64 = 3;
/// Live peers needed: with one, there is nobody else to ask.
pub const MIN_PEERS: u32 = 2;
/// How long a hole may be away (no read waits, the torrent still live) since a read last waited
/// on it, and still be the same hole when it is back: a player between two requests is still
/// waiting on it. A time, not a count of ticks: a tick waits for `ops`, which a tracker upkeep
/// pass can hold (a keep copy across volumes held it for a minute before 0.8.1).
pub const ABSENT_MS: u64 = 8_000;
/// Kicks for one hole, the second no sooner than `AGAIN_MS` after the first.
pub const PER_HOLE: u8 = 2;
pub const AGAIN_MS: u64 = 60_000;
/// Kicks for one torrent within `WINDOW_MS`.
pub const PER_TORRENT: usize = 4;
pub const WINDOW_MS: u64 = 600_000;

/// What the tick sees of one torrent now.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Reading {
    /// librqbit runs it (`Run::Live`): not paused, checking or in error.
    pub live: bool,
    /// The file the player waits in is selected and not held by the user.
    pub selected: bool,
    /// (file, piece) a player's read waits on, the piece confirmed missing.
    pub hole: Option<(usize, u32)>,
    /// The hole would be among the first pieces librqbit hands out once the file is reselected
    /// (`first_queued`): otherwise a kick only throws away the work of the file's other in-flight
    /// pieces and the stuck one stays where it is.
    pub first: bool,
    /// librqbit's `downloaded_and_checked_pieces` and `total_piece_download_ms` (reset on a pause).
    pub pieces: u64,
    pub piece_ms: u64,
    /// Live peers.
    pub peers: u32,
}

/// What is remembered of one torrent between ticks.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Watch {
    hole: Option<Hole>,
    /// When it was kicked within the last `WINDOW_MS`, whatever the hole.
    kicks: Vec<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Hole {
    file: usize,
    piece: u32,
    /// Since when it is the hole (or since the last kick or a fresh baseline).
    since: u64,
    pieces: u64,
    piece_ms: u64,
    kicks: u8,
    last_kick: u64,
    /// When a read last waited on it (`ABSENT_MS`).
    seen: u64,
}

/// One kick's numbers, for the log line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Kick {
    pub file: usize,
    pub waited_ms: u64,
    pub others: u64,
    pub mean_ms: u64,
    /// 1 or 2: which kick of this hole.
    pub nth: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// Watching (or just started to).
    Wait,
    /// Ask for the piece again now.
    Kick(Kick),
    /// No hole to watch: the watch of a hole, if there was one, is gone.
    Drop,
}

/// The log line of a kick: numbers only (never a hash, a name, a piece or an address).
pub fn line(k: &Kick) -> String {
    format!(
        "Stuck: one piece waited {} s while {} others arrived (mean {:.1} s); asked again (kick {} of {PER_HOLE})",
        k.waited_ms / 1000,
        k.others,
        k.mean_ms as f64 / 1000.0,
        k.nth
    )
}

impl Watch {
    /// Nothing worth keeping: the store may forget the entry.
    pub fn idle(&self) -> bool {
        self.hole.is_none() && self.kicks.is_empty()
    }
}

/// Is piece `p` in `have` (librqbit's bitfield, the first piece in the high bit of the first byte)?
fn has(have: &[u8], p: u64) -> bool {
    have.get((p / 8) as usize)
        .is_some_and(|b| b & (0x80 >> (p % 8)) != 0)
}

/// The piece a read at `at` bytes into a file waits on, if that piece is missing from `have`.
pub fn hole_at(
    have: &[u8],
    piece_len: u64,
    file_offset: u64,
    file_len: u64,
    at: u64,
) -> Option<u32> {
    if piece_len == 0 || at >= file_len {
        return None;
    }
    let p = (file_offset + at) / piece_len;
    (!has(have, p)).then(|| u32::try_from(p).ok()).flatten()
}

/// The order librqbit's live torrent walks its files in when it hands out queued pieces: by
/// relative path, compared as a `Path` (by components). librqbit 9.1, `torrent_state/live/mod.rs`:
///
/// ```text
/// let mut pri = (0..paused.metadata.file_infos.len()).collect::<Vec<usize>>();
/// // sort by filename, cause many torrents have random sort order.
/// pri.sort_unstable_by_key(|id| { ... .map(|fi| fi.relative_filename.as_path()) });
/// ```
pub fn file_order(paths: &[&Path]) -> Vec<usize> {
    let mut pri: Vec<usize> = (0..paths.len()).collect();
    pri.sort_unstable_by_key(|&i| paths[i]);
    pri
}

/// The pieces of one file in the order librqbit hands out its queued ones. librqbit 9.1,
/// `file_info.rs` `iter_piece_priorities`:
///
/// ```text
/// let first = once(r.start);
/// let last = once(r.start + r.len().overflowing_sub(1).0);
/// let mid = r.clone().skip(1).take(r.len().overflowing_sub(2).0);
/// first.chain(last).chain(mid).take(r.len())
/// ```
fn piece_order(r: Range<u32>) -> impl Iterator<Item = u32> {
    let len = r.len();
    let first = std::iter::once(r.start);
    let last = std::iter::once(r.start.wrapping_add(len.wrapping_sub(1) as u32));
    let mid = r.clone().skip(1).take(len.wrapping_sub(2));
    first.chain(last).chain(mid).take(len)
}

/// Missing pieces of the hole's own file that may come before it in `piece_order`. The file's last
/// piece comes second there, and a player reading from the start (a Matroska file whose tail the
/// browser never reads) leaves it missing, so with none allowed a hole in the middle never counts as
/// first. One queued piece ahead costs one peer's acquire: the first peer to ask takes it, the next
/// takes the hole.
pub const AHEAD_MAX: usize = 1;

/// One file of the torrent, as `first_queued` reads it: its pieces and whether it is selected.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Span {
    pub file: usize,
    pub pieces: Range<u32>,
    pub selected: bool,
}

/// Would `hole` of `file` be the first piece librqbit's file-order loop hands out once `file` is
/// deselected and selected again? `spans` in `file_order`. librqbit 9.1, `piece_tracker.rs`
/// `acquire_piece`: the priority loop skips in-flight pieces (`!self.inflight.contains_key(&piece)`)
/// and `update_only_files` leaves `inflight` as it is, so the stuck piece comes only from
/// `iter_queued_pieces` (`chunk_tracker.rs`): files in that order, an unfinished file's queued
/// pieces in `piece_order`. A queued piece is a selected one not had (and not in flight, but after
/// the reselect every missing piece of `file` is queued, its in-flight ones too). So: at most
/// `AHEAD_MAX` pieces before it in this file's order missing, none missing and selected in a file
/// earlier in the order (a piece it shares with this file aside: queued once, it is counted in this
/// file's order), and the hole not inside another selected file's pieces (deselecting `file` would
/// keep it selected, so it would not be queued again). The selected pieces are worked out once a
/// call, so a torrent of thousands of files costs its pieces plus its files.
pub fn first_queued(have: &[u8], spans: &[Span], file: usize, hole: u32) -> bool {
    let Some(own) = spans.iter().find(|s| s.file == file) else {
        return false;
    };
    let shared = spans
        .iter()
        .any(|s| s.file != file && s.selected && s.pieces.contains(&hole));
    if !own.pieces.contains(&hole) || shared {
        return false;
    }
    // which pieces some selected file holds, once a call (files x pieces is too slow for a season
    // pack, every tick a read waits)
    let end = spans.iter().map(|s| s.pieces.end).max().unwrap_or(0);
    let mut selected = vec![false; end as usize];
    for s in spans.iter().filter(|s| s.selected) {
        for p in s.pieces.clone() {
            selected[p as usize] = true;
        }
    }
    let queued = |p: u32| selected[p as usize] && !has(have, u64::from(p));
    // files walked before this one; a piece this file shares with one of them is queued once, and
    // counted below in this file's order
    for s in spans.iter().take_while(|s| s.file != file) {
        if s.pieces
            .clone()
            .any(|p| !own.pieces.contains(&p) && queued(p))
        {
            return false;
        }
    }
    let mut ahead = 0;
    for p in piece_order(own.pieces.clone()) {
        if p == hole {
            return true;
        }
        if !has(have, u64::from(p)) {
            ahead += 1;
            if ahead > AHEAD_MAX {
                return false;
            }
        }
    }
    false
}

/// The files of a torrent as `first_queued` reads them, in `file_order`, from each file's path,
/// pieces and whether it is padding: selected when `only` names it and it is no padding file
/// (librqbit's `compute_selected_pieces` leaves padding out).
pub fn spans(files: &[(&Path, Range<u32>, bool)], only: Option<&[usize]>) -> Vec<Span> {
    let paths: Vec<&Path> = files.iter().map(|f| f.0).collect();
    file_order(&paths)
        .into_iter()
        .map(|i| Span {
            file: i,
            pieces: files[i].1.clone(),
            selected: !files[i].2 && only.is_some_and(|v| v.contains(&i)),
        })
        .collect()
}

/// May a read waiting at `hole` in a file be kicked: the file fetched, the piece missing, and it
/// handed out first (`first`, the `first_queued` answer)? What `watched` asks, so a lower file
/// whose hole is not first does not hide a higher one whose hole is.
pub fn kickable(fetched: bool, hole: Option<u32>, first: impl FnOnce(u32) -> bool) -> bool {
    fetched && hole.is_some_and(first)
}

/// Is `file` one the bridge fetches now: in librqbit's `only_files` and not held by the user (an
/// unknown entry counts as held)?
pub fn selected(only: Option<&[usize]>, held: Option<bool>, file: usize) -> bool {
    held == Some(false) && only.is_some_and(|v| v.contains(&file))
}

/// The two selections `requeue` sets, without `idx` and then as it was; none when `idx` is not
/// selected (there is nothing to ask again for).
pub fn reselect(cur: Option<Vec<usize>>, idx: usize) -> Option<(HashSet<usize>, HashSet<usize>)> {
    let all: HashSet<usize> = cur?.into_iter().collect();
    if !all.contains(&idx) {
        return None;
    }
    let mut without = all.clone();
    without.remove(&idx);
    Some((without, all))
}

/// One file's open reads, as the tick sees them: how many players read it, where one waits.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Read {
    pub file: usize,
    pub readers: usize,
    pub at: u64,
}

/// The read the tick watches: of the files a player waits in, the lowest one `kickable` says may be
/// kicked (so one stuck file is not hidden by another that cannot be), else the lowest.
pub fn watched(reads: &[Read], kickable: impl Fn(usize, u64) -> bool) -> Option<(usize, u64)> {
    let mut waiting: Vec<(usize, u64)> = reads
        .iter()
        .filter(|r| r.readers > 0 && r.at != NO_WAIT)
        .map(|r| (r.file, r.at))
        .collect();
    waiting.sort_unstable();
    waiting
        .iter()
        .copied()
        .find(|&(f, at)| kickable(f, at))
        .or(waiting.first().copied())
}

/// `decide` for the torrent `key` of `all`, forgetting its watch once there is nothing to keep.
pub fn step<K: Hash + Eq>(all: &mut HashMap<K, Watch>, key: K, r: &Reading, now: u64) -> Verdict {
    let w = all.entry(key).or_default();
    let v = decide(w, r, now);
    if w.idle() {
        all.retain(|_, w| !w.idle());
    }
    v
}

/// What to do about the torrent `w` watches, seen as `r` at `now` (ms, monotonic).
pub fn decide(w: &mut Watch, r: &Reading, now: u64) -> Verdict {
    w.kicks.retain(|&k| now.saturating_sub(k) < WINDOW_MS);
    let Some((file, piece)) = r.hole.filter(|_| r.live && r.selected) else {
        // no read waits now, the torrent still live: the hole stays, with its age, a few seconds
        let away = |h: &Hole| r.live && r.hole.is_none() && now.saturating_sub(h.seen) <= ABSENT_MS;
        if w.hole.as_ref().is_some_and(away) {
            return Verdict::Wait;
        }
        w.hole = None;
        return Verdict::Drop;
    };
    let fresh = Hole {
        file,
        piece,
        since: now,
        pieces: r.pieces,
        piece_ms: r.piece_ms,
        kicks: 0,
        last_kick: 0,
        seen: now,
    };
    let h = match &mut w.hole {
        Some(h) if (h.file, h.piece) == (file, piece) => {
            h.seen = now;
            h
        }
        other => {
            *other = Some(fresh);
            return Verdict::Wait;
        }
    };
    if r.pieces < h.pieces || r.piece_ms < h.piece_ms || now < h.since {
        // librqbit counts again from 0 after a pause: what was measured is gone
        *h = Hole {
            kicks: h.kicks,
            last_kick: h.last_kick,
            ..fresh
        };
        return Verdict::Wait;
    }
    let waited = now - h.since;
    let others = r.pieces - h.pieces;
    let spent = r.piece_ms - h.piece_ms;
    let stuck = waited >= HOLD_MS
        && others >= MIN_OTHERS
        && waited.saturating_mul(others) >= SLOWER.saturating_mul(spent)
        && r.peers >= MIN_PEERS
        && r.first
        && h.kicks < PER_HOLE
        && (h.kicks == 0 || now.saturating_sub(h.last_kick) >= AGAIN_MS)
        && w.kicks.len() < PER_TORRENT;
    if !stuck {
        return Verdict::Wait;
    }
    w.kicks.push(now);
    let k = Kick {
        file,
        waited_ms: waited,
        others,
        mean_ms: spent / others,
        nth: h.kicks + 1,
    };
    *h = Hole {
        kicks: k.nth,
        last_kick: now,
        ..fresh
    };
    Verdict::Kick(k)
}

#[cfg(test)]
mod tests {
    use super::*;

    const S: u64 = 1000;

    /// A live torrent waiting in file 0 on piece 7, two peers.
    fn seen(pieces: u64, piece_ms: u64) -> Reading {
        Reading {
            live: true,
            selected: true,
            hole: Some((0, 7)),
            first: true,
            pieces,
            piece_ms,
            peers: 2,
        }
    }

    /// A watch started at t = 0 on piece 7 with the counters at (100, 100 s).
    fn started() -> Watch {
        let mut w = Watch::default();
        assert_eq!(decide(&mut w, &seen(100, 100 * S), 0), Verdict::Wait);
        w
    }

    fn kicked(v: Verdict) -> bool {
        matches!(v, Verdict::Kick(_))
    }

    #[test]
    fn the_table() {
        // (name, reading at t, t): what decide says of a watch started at 0 with (100, 100 s)
        let stuck = seen(122, 100 * S + 22 * 4 * S);
        let rows: Vec<(&str, Reading, u64, bool)> = vec![
            // 44 others at 1 s each: only its age holds it back
            ("a hole 11 s old waits", seen(144, 144 * S), 11 * S, false),
            ("3 others done waits", seen(103, 103 * S), 18 * S, false),
            (
                "younger than three means waits",
                // 5 others at 5 s each: a wait of 14 s is under 15 s
                seen(105, 125 * S),
                14 * S,
                false,
            ),
            ("a stuck hole is kicked", stuck, 18 * S, true),
            (
                "12 s, 4 others and three means, all exactly, is kicked",
                seen(104, 116 * S),
                12 * S,
                true,
            ),
            (
                "a dead swarm is never kicked",
                seen(100, 100 * S),
                120 * S,
                false,
            ),
            (
                "one peer is never kicked",
                Reading { peers: 1, ..stuck },
                18 * S,
                false,
            ),
            (
                "a hole librqbit would not hand out first waits",
                Reading {
                    first: false,
                    ..stuck
                },
                18 * S,
                false,
            ),
            (
                "a file not selected is never kicked",
                Reading {
                    selected: false,
                    ..stuck
                },
                18 * S,
                false,
            ),
        ];
        for (name, r, t, kick) in rows {
            let mut w = started();
            assert_eq!(kicked(decide(&mut w, &r, t)), kick, "{name}");
        }
    }

    #[test]
    fn a_kick_says_its_numbers() {
        let mut w = started();
        let v = decide(&mut w, &seen(122, 100 * S + 22 * 4 * S), 18 * S);
        assert_eq!(
            v,
            Verdict::Kick(Kick {
                file: 0,
                waited_ms: 18 * S,
                others: 22,
                mean_ms: 4 * S,
                nth: 1,
            })
        );
    }

    #[test]
    fn the_line_says_numbers_only() {
        let k = Kick {
            file: 3,
            waited_ms: 18_400,
            others: 22,
            mean_ms: 4_000,
            nth: 1,
        };
        assert_eq!(
            line(&k),
            "Stuck: one piece waited 18 s while 22 others arrived (mean 4.0 s); asked again (kick 1 of 2)"
        );
    }

    #[test]
    fn a_paused_or_checking_torrent_drops_the_watch() {
        for r in [
            Reading {
                live: false,
                ..seen(0, 0)
            },
            Reading {
                selected: false,
                ..seen(122, 188 * S)
            },
            Reading {
                live: false,
                hole: None,
                ..seen(0, 0)
            },
        ] {
            let mut w = started();
            assert_eq!(decide(&mut w, &r, 18 * S), Verdict::Drop, "{r:?}");
            assert!(w.idle());
            // back as it was: a new watch, not the old one's 18 s
            assert_eq!(
                decide(&mut w, &seen(122, 188 * S), 19 * S),
                Verdict::Wait,
                "{r:?}"
            );
            assert!(!kicked(decide(&mut w, &seen(130, 220 * S), 30 * S)));
            assert!(kicked(decide(&mut w, &seen(130, 220 * S), 31 * S)));
        }
    }

    /// No read waits for a moment (a player between two requests, a read that ended and one about
    /// to begin): the hole keeps its age for up to `ABSENT_MS` since a read last waited on it,
    /// however many ticks that is (a tick waits for `ops`, which a tracker upkeep pass can hold).
    #[test]
    fn a_hole_away_up_to_8_s_keeps_its_age() {
        assert_eq!(ABSENT_MS, 8_000);
        let away = Reading {
            hole: None,
            selected: false,
            first: false,
            ..seen(110, 140 * S)
        };
        let back = seen(122, 188 * S);
        // (name, the ticks without it, in ms since the watch began at 0, kept)
        let rows: &[(&str, &[u64], bool)] = &[
            ("one tick away", &[2_000], true),
            ("7.9 s in many ticks", &[2_000, 4_000, 6_000, 7_900], true),
            ("7.9 s in one", &[7_900], true),
            ("8 s exactly", &[8_000], true),
            ("8.1 s", &[2_000, 8_100], false),
            ("a 60 s gap in only 2 ticks", &[2_000, 62_000], false),
        ];
        for &(name, ticks, kept) in rows {
            let mut w = started();
            for (i, &t) in ticks.iter().enumerate() {
                let last = i + 1 == ticks.len();
                let want = if last && !kept {
                    Verdict::Drop
                } else {
                    Verdict::Wait
                };
                assert_eq!(decide(&mut w, &away, t), want, "{name} at {t}");
            }
            assert_eq!(!w.idle(), kept, "{name}");
            let t = ticks.last().unwrap() + 10 * S;
            match decide(&mut w, &back, t) {
                // back: waited since 0, kicked as if it had never been away
                Verdict::Kick(k) => {
                    assert!(kept, "{name}");
                    assert_eq!((k.waited_ms, k.nth), (t, 1), "{name}");
                }
                // gone: a new watch starts
                Verdict::Wait => assert!(!kept, "{name}"),
                v => panic!("{name}: {v:?}"),
            }
        }
        // the 8 s count from the last time a read waited on it, not from when it began
        let mut w = started();
        for t in [2, 4, 6, 8, 10, 12, 14, 16] {
            let r = if t % 6 == 0 { seen(101, 101 * S) } else { away };
            assert_eq!(decide(&mut w, &r, t * S), Verdict::Wait, "{t}");
        }
        assert!(kicked(decide(&mut w, &back, 18 * S)));
        // a paused torrent is not away: dropped at once
        let mut w = started();
        let paused = Reading {
            live: false,
            ..away
        };
        assert_eq!(decide(&mut w, &paused, 2 * S), Verdict::Drop);
        assert!(w.idle());
    }

    #[test]
    fn counters_going_backwards_start_over() {
        let mut w = started();
        // paused and started again by librqbit: its counters begin at 0
        assert_eq!(decide(&mut w, &seen(10, 40 * S), 18 * S), Verdict::Wait);
        assert!(!kicked(decide(&mut w, &seen(30, 120 * S), 29 * S)));
        assert!(kicked(decide(&mut w, &seen(30, 120 * S), 30 * S)));
        // the piece time alone going backwards
        let mut w = started();
        assert_eq!(decide(&mut w, &seen(122, 50 * S), 18 * S), Verdict::Wait);
        // the pieces alone going backwards (the time spent forwards)
        let mut w = started();
        assert_eq!(decide(&mut w, &seen(10, 200 * S), 18 * S), Verdict::Wait);
        assert!(!kicked(decide(&mut w, &seen(30, 220 * S), 29 * S)));
        assert!(kicked(decide(&mut w, &seen(30, 220 * S), 30 * S)));
        // the clock alone going backwards (the counters forwards): measured again from then
        let mut w = Watch::default();
        assert_eq!(decide(&mut w, &seen(100, 100 * S), 100 * S), Verdict::Wait);
        assert_eq!(decide(&mut w, &seen(122, 188 * S), 50 * S), Verdict::Wait);
        assert!(!kicked(decide(&mut w, &seen(144, 210 * S), 61 * S)));
        assert!(kicked(decide(&mut w, &seen(144, 210 * S), 62 * S)));
    }

    #[test]
    fn a_reset_does_not_give_a_hole_its_kicks_back() {
        let mut w = started();
        assert!(kicked(decide(&mut w, &seen(122, 188 * S), 18 * S)));
        assert!(kicked(decide(&mut w, &seen(200, 260 * S), 78 * S)));
        // paused and started again: librqbit's counters begin at 0, the hole is the same
        assert_eq!(decide(&mut w, &seen(0, 0), 80 * S), Verdict::Wait);
        for t in [100, 200, 400] {
            assert!(!kicked(decide(&mut w, &seen(t, t * S / 4), t * S)), "{t}");
        }
    }

    #[test]
    fn a_hole_not_first_spends_nothing() {
        let mut w = started();
        let not_first = Reading {
            first: false,
            ..seen(122, 188 * S)
        };
        assert_eq!(decide(&mut w, &not_first, 18 * S), Verdict::Wait);
        // it is first now (the pieces before it came): kicked as the first of its two
        match decide(&mut w, &seen(130, 200 * S), 20 * S) {
            Verdict::Kick(k) => assert_eq!((k.nth, k.waited_ms), (1, 20 * S)),
            v => panic!("{v:?}"),
        }
    }

    #[test]
    fn a_new_hole_starts_over() {
        for hole in [Some((0, 8)), Some((1, 7))] {
            let mut w = started();
            let r = Reading {
                hole,
                ..seen(122, 188 * S)
            };
            assert_eq!(decide(&mut w, &r, 18 * S), Verdict::Wait, "{hole:?}");
            let later = Reading {
                hole,
                ..seen(140, 260 * S)
            };
            assert!(!kicked(decide(&mut w, &later, 29 * S)), "{hole:?}");
            assert!(kicked(decide(&mut w, &later, 30 * S)), "{hole:?}");
        }
    }

    #[test]
    fn the_second_kick_waits_60_s_and_there_is_no_third() {
        let mut w = started();
        assert!(kicked(decide(&mut w, &seen(122, 188 * S), 18 * S)));
        // stuck again at once by every other measure: not before 60 s after the first
        assert!(!kicked(decide(&mut w, &seen(200, 260 * S), 77 * S)));
        match decide(&mut w, &seen(200, 260 * S), 78 * S) {
            Verdict::Kick(k) => assert_eq!((k.nth, k.waited_ms, k.others), (2, 60 * S, 78)),
            v => panic!("{v:?}"),
        }
        // no third, however long
        for t in [140, 300, 3000] {
            assert!(!kicked(decide(&mut w, &seen(900, 900 * S), t * S)), "{t}");
        }
        assert!(!w.idle());
    }

    #[test]
    fn four_kicks_a_torrent_in_ten_minutes() {
        let mut w = Watch::default();
        let (mut t, mut n) = (0, 100);
        let mut times = vec![];
        // a new hole every time: each kicked once, until the torrent's four are used
        for piece in 0..8u32 {
            let r = |n| Reading {
                hole: Some((0, piece)),
                ..seen(n, n * S)
            };
            assert_eq!(decide(&mut w, &r(n), t), Verdict::Wait);
            n += 10;
            t += 13 * S;
            if kicked(decide(&mut w, &r(n), t)) {
                times.push(t);
            }
        }
        assert_eq!(times.len(), 4, "{times:?}");
        // ten minutes after the first, one more may go
        let r = |n| Reading {
            hole: Some((0, 99)),
            ..seen(n, n * S)
        };
        let first = times[0];
        assert_eq!(
            decide(&mut w, &r(n), first + 600 * S - 13 * S),
            Verdict::Wait
        );
        n += 10;
        assert!(!kicked(decide(&mut w, &r(n), first + 600 * S - 1)));
        assert!(kicked(decide(&mut w, &r(n), first + 600 * S)));
    }

    /// A bitfield of 32 pieces with `had` set.
    fn bits(had: &[u32]) -> Vec<u8> {
        let mut b = vec![0u8; 4];
        for &p in had {
            b[(p / 8) as usize] |= 0x80 >> (p % 8);
        }
        b
    }

    fn span(file: usize, pieces: Range<u32>, selected: bool) -> Span {
        Span {
            file,
            pieces,
            selected,
        }
    }

    #[test]
    fn librqbit_walks_a_file_first_last_then_the_rest() {
        // its own test's rows (`file_info.rs`)
        let it = |r: Range<u32>| piece_order(r).collect::<Vec<_>>();
        assert_eq!(it(0..0), Vec::<u32>::new());
        assert_eq!(it(0..1), vec![0]);
        assert_eq!(it(0..2), vec![0, 1]);
        assert_eq!(it(0..3), vec![0, 2, 1]);
        assert_eq!(it(4..8), vec![4, 7, 5, 6]);
    }

    #[test]
    fn librqbit_walks_the_files_by_path() {
        let p = |s: &'static str| Path::new(s);
        // by components: "a" before "a.mkv", though '.' sorts before '/' as text
        assert_eq!(
            file_order(&[p("b.mkv"), p("a/z.mkv"), p("a.mkv")]),
            vec![1, 2, 0]
        );
        assert_eq!(file_order(&[p("x"), p("y")]), vec![0, 1]);
    }

    #[test]
    fn only_a_hole_handed_out_first_is_kicked() {
        // one file of pieces 0..10: librqbit hands out 0, 9, then 1..=8
        let one = [span(0, 0..10, true)];
        let before5 = [0, 9, 1, 2, 3, 4];
        // (name, have, file, hole, first)
        let rows: Vec<(&str, Vec<u8>, usize, u32, bool)> = vec![
            ("the file's first piece", bits(&[]), 0, 0, true),
            ("the last, after the first", bits(&[0]), 0, 9, true),
            (
                "the last, the first missing: one ahead",
                bits(&[]),
                0,
                9,
                true,
            ),
            (
                "the play head, all before it here",
                bits(&before5),
                0,
                5,
                true,
            ),
            (
                "the last missing, 1..4 had: one ahead",
                bits(&[0, 1, 2, 3, 4]),
                0,
                5,
                true,
            ),
            (
                "the last and one more missing",
                bits(&[0, 1, 2, 4]),
                0,
                5,
                false,
            ),
            (
                "after a seek, two before it missing",
                bits(&[0, 9, 1, 2]),
                0,
                5,
                false,
            ),
            (
                "the first and the last missing",
                bits(&[1, 2, 3, 4]),
                0,
                5,
                false,
            ),
            ("not in the file", bits(&before5), 0, 12, false),
            ("no such file", bits(&before5), 1, 5, false),
        ];
        for (name, have, file, hole, first) in rows {
            assert_eq!(first_queued(&have, &one, file, hole), first, "{name}");
        }
    }

    #[test]
    fn a_file_earlier_in_librqbits_order_comes_first() {
        // file 1 is walked before file 0 (its name sorts first); they share no piece
        let had0 = [10, 19, 11, 12];
        let both = [span(1, 0..10, true), span(0, 10..20, true)];
        let mut all1: Vec<u32> = (0..10).collect();
        all1.extend(had0);
        assert!(first_queued(&bits(&all1), &both, 0, 13), "file 1 done");
        let mut gap = all1.clone();
        gap.retain(|&p| p != 4);
        assert!(
            !first_queued(&bits(&gap), &both, 0, 13),
            "file 1 lacks a piece"
        );
        // a file walked later does not hold up one walked before it
        assert!(
            first_queued(&bits(&[0, 9, 1, 2]), &both, 1, 3),
            "file 0 comes after"
        );
        // not selected: its missing pieces are not queued
        let off = [span(1, 0..10, false), span(0, 10..20, true)];
        assert!(first_queued(&bits(&had0), &off, 0, 13));
        // ... unless one of them is a selected file's too
        let shared = [span(1, 0..11, false), span(0, 10..20, true)];
        assert!(
            first_queued(&bits(&had0), &shared, 0, 13),
            "piece 10 is had"
        );
        // piece 10 missing is queued once, as file 0's first: one piece ahead of the hole
        assert!(
            first_queued(&bits(&[19, 11, 12]), &shared, 0, 13),
            "one ahead"
        );
        assert!(!first_queued(&bits(&[19, 11]), &shared, 0, 13), "two ahead");
        // a season pack: the earlier-named, unselected neighbour shares the file's first piece
        assert!(
            first_queued(&bits(&[]), &shared, 0, 10),
            "the hole is that first piece"
        );
        // a selected earlier file sharing that piece: it is still walked once, in file 0
        let both_share = [span(1, 0..11, true), span(0, 10..20, true)];
        let mut done1: Vec<u32> = (0..10).collect();
        done1.extend([19, 11, 12]);
        assert!(
            first_queued(&bits(&done1), &both_share, 0, 13),
            "piece 10 one ahead"
        );
        assert!(
            !first_queued(&bits(&done1), &both_share, 0, 15),
            "10 and 13 ahead"
        );
    }

    #[test]
    fn a_torrent_of_many_files_is_judged_the_same() {
        // 5,000 one-piece files, walked in index order; the hole is in the last one
        let n = 5_000u32;
        let spans: Vec<Span> = (0..n).map(|i| span(i as usize, i..i + 1, true)).collect();
        let mut have = vec![0xffu8; (n as usize).div_ceil(8)];
        let clear = |b: &mut Vec<u8>, p: u32| b[(p / 8) as usize] &= !(0x80 >> (p % 8));
        clear(&mut have, n - 1);
        assert!(
            first_queued(&have, &spans, (n - 1) as usize, n - 1),
            "all before it had"
        );
        clear(&mut have, 1_234);
        assert!(
            !first_queued(&have, &spans, (n - 1) as usize, n - 1),
            "an earlier file lacks one"
        );
    }

    #[test]
    fn a_hole_another_selected_file_shares_is_never_kicked() {
        // piece 4 ends file 0 and starts file 1 (walked after it)
        let both = [span(0, 0..5, true), span(1, 4..10, true)];
        assert!(
            !first_queued(&bits(&[0]), &both, 0, 4),
            "file 1 keeps it selected"
        );
        let alone = [span(0, 0..5, true), span(1, 4..10, false)];
        assert!(first_queued(&bits(&[0]), &alone, 0, 4));
    }

    #[test]
    fn a_file_is_fetched_when_selected_and_not_held() {
        let only = [0, 2];
        assert!(selected(Some(&only), Some(false), 2));
        assert!(!selected(Some(&only), Some(true), 2), "held");
        assert!(!selected(Some(&only), None, 2), "no entry: held");
        assert!(!selected(Some(&only), Some(false), 1), "not selected");
        assert!(!selected(None, Some(false), 0), "no selection");
    }

    #[test]
    fn reselecting_is_without_the_file_then_as_it_was() {
        let set = |v: &[usize]| v.iter().copied().collect::<HashSet<usize>>();
        assert_eq!(
            reselect(Some(vec![3, 0, 5]), 0),
            Some((set(&[3, 5]), set(&[0, 3, 5])))
        );
        assert_eq!(reselect(Some(vec![3, 5]), 0), None, "not selected");
        assert_eq!(reselect(None, 0), None);
    }

    #[test]
    fn the_oldest_wait_is_watched() {
        let w = |v: &[(u64, u64)]| oldest(v.iter().copied());
        assert_eq!(w(&[]), None);
        assert_eq!(
            w(&[(900, 20), (100, 10), (50, 30)]),
            Some((100, 10)),
            "the oldest"
        );
        assert_eq!(
            w(&[(900, 10), (100, 10)]),
            Some((100, 10)),
            "as old: nearer the start"
        );
    }

    #[test]
    fn the_watched_read_is_the_lowest_that_may_be_kicked() {
        let r = |file, readers, at| Read { file, readers, at };
        let reads = [
            r(4, 1, 50),
            r(1, 1, 10),
            r(2, 1, 20),
            r(0, 0, 5),
            r(3, 1, NO_WAIT),
        ];
        assert_eq!(
            watched(&reads, |_, _| true),
            Some((1, 10)),
            "the lowest waiting"
        );
        assert_eq!(
            watched(&reads, |f, _| f != 1),
            Some((2, 20)),
            "1 cannot be kicked"
        );
        assert_eq!(
            watched(&reads, |_, _| false),
            Some((1, 10)),
            "none can: the lowest"
        );
        // no reader (a read that ended) and no wait are not looked at
        assert_eq!(watched(&[r(0, 0, 5), r(1, 2, NO_WAIT)], |_, _| true), None);
    }

    #[test]
    fn a_lower_file_whose_hole_is_not_first_does_not_hide_a_higher_one() {
        // file 1's name sorts first, so librqbit walks it before file 0
        let two = [span(1, 10..20, true), span(0, 0..10, true)];
        let hole = |f: usize, _at: u64| Some(if f == 0 { 5 } else { 12 });
        let pick = |have: &[u8]| {
            let r = [
                Read {
                    file: 0,
                    readers: 1,
                    at: 1,
                },
                Read {
                    file: 1,
                    readers: 1,
                    at: 1,
                },
            ];
            watched(&r, |f, at| {
                kickable(true, hole(f, at), |p| first_queued(have, &two, f, p))
            })
        };
        // file 1 lacks 13..=18: file 0's hole is not first, file 1's is
        assert_eq!(pick(&bits(&[10, 19, 11, 0, 9, 1, 2, 3, 4])), Some((1, 1)));
        // file 1 done: file 0's hole is first, and it is the lower
        let mut done: Vec<u32> = (10..20).collect();
        done.extend([0, 9, 1, 2, 3, 4]);
        assert_eq!(pick(&bits(&done)), Some((0, 1)));
        assert!(!kickable(false, Some(5), |_| true), "not fetched");
        assert!(!kickable(true, None, |_| true), "no hole");
        assert!(!kickable(true, Some(5), |_| false), "not first");
        assert!(kickable(true, Some(5), |_| true));
    }

    #[test]
    fn a_padding_file_is_never_selected() {
        let p = |s: &'static str| Path::new(s);
        let files = [
            (p("b.mkv"), 2..5, false),
            (p(".pad/0"), 1..2, true),
            (p("a.mkv"), 0..2, false),
        ];
        let got = spans(&files, Some(&[0, 1, 2]));
        assert_eq!(
            got,
            vec![
                span(1, 1..2, false),
                span(2, 0..2, true),
                span(0, 2..5, true)
            ],
            "by path; the padding file not selected though named"
        );
        assert!(spans(&files, Some(&[2]))
            .iter()
            .all(|s| s.selected == (s.file == 2)));
        assert!(spans(&files, None).iter().all(|s| !s.selected));
    }

    #[test]
    fn an_idle_watch_is_forgotten() {
        let mut all: HashMap<u8, Watch> = HashMap::new();
        assert_eq!(step(&mut all, 1, &seen(100, 100 * S), 0), Verdict::Wait);
        assert_eq!(all.len(), 1);
        let gone = Reading {
            hole: None,
            ..seen(100, 100 * S)
        };
        for t in [2, 4, 6, 8] {
            assert_eq!(step(&mut all, 1, &gone, t * S), Verdict::Wait);
            assert_eq!(all.len(), 1, "kept while away");
        }
        assert_eq!(step(&mut all, 1, &gone, 9 * S), Verdict::Drop);
        assert!(all.is_empty(), "nothing to keep");
        // a watch with a recent kick stays, without its hole
        step(&mut all, 2, &seen(100, 100 * S), 0);
        assert!(kicked(step(&mut all, 2, &seen(122, 188 * S), 18 * S)));
        let held = Reading {
            hole: Some((0, 7)),
            selected: false,
            ..gone
        };
        assert_eq!(step(&mut all, 2, &held, 19 * S), Verdict::Drop);
        assert_eq!(all.len(), 1);
    }

    #[test]
    fn the_hole_is_a_missing_piece_at_the_read() {
        // pieces of 10 bytes; the file starts at 25 in the torrent and is 50 long
        let have = [0b1010_0000u8, 0];
        assert_eq!(
            hole_at(&have, 10, 25, 50, 0),
            None,
            "byte 25: piece 2 is there"
        );
        assert_eq!(
            hole_at(&have, 10, 25, 50, 5),
            Some(3),
            "byte 30: piece 3, missing"
        );
        assert_eq!(hole_at(&have, 10, 25, 50, 14), Some(3));
        assert_eq!(hole_at(&have, 10, 0, 50, 5), None, "piece 0 is there");
        assert_eq!(hole_at(&have, 10, 0, 50, 15), Some(1));
        assert_eq!(hole_at(&have, 10, 25, 50, 50), None, "past the end");
        assert_eq!(hole_at(&have, 0, 25, 50, 0), None);
        assert_eq!(
            hole_at(&have, 10, 0, 500, 200),
            Some(20),
            "past the bitfield: missing"
        );
    }
}
