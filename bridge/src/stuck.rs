//! A player's read waiting on one piece that a slow or choking peer holds, while the rest of the
//! swarm delivers. librqbit 9.1 gives a stream's piece to the first peer that asks and never gives
//! it again by priority: only a peer ten times slower than the asker loses it (`try_steal`), and a
//! choke mid-piece leaves it where it is. So one piece at the play head can stay the only hole for
//! a minute while dozens after it arrive. `decide` says when that is what happens; the store then
//! deselects and reselects the file (`requeue`), which queues every missing piece of it again, the
//! held one included, for the next peer that asks. Pure: time and the torrent's counters are passed in.

/// How long the same piece must be the hole before it is asked for again.
pub const HOLD_MS: u64 = 12_000;
/// Other pieces that must have arrived meanwhile: a swarm that delivers nothing is not helped.
pub const MIN_OTHERS: u64 = 4;
/// The wait must be this many times the mean time of the pieces that arrived meanwhile.
pub const SLOWER: u64 = 3;
/// Live peers needed: with one, there is nobody else to ask.
pub const MIN_PEERS: u32 = 2;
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

/// The piece a read at `at` bytes into a file waits on, if that piece is missing from `have`
/// (librqbit's bitfield, the first piece in the high bit of the first byte).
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
    let had = have
        .get((p / 8) as usize)
        .is_some_and(|b| b & (0x80 >> (p % 8)) != 0);
    (!had).then(|| u32::try_from(p).ok()).flatten()
}

/// What to do about the torrent `w` watches, seen as `r` at `now` (ms, monotonic).
pub fn decide(w: &mut Watch, r: &Reading, now: u64) -> Verdict {
    w.kicks.retain(|&k| now.saturating_sub(k) < WINDOW_MS);
    let Some((file, piece)) = r.hole.filter(|_| r.live && r.selected) else {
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
    };
    let h = match &mut w.hole {
        Some(h) if (h.file, h.piece) == (file, piece) => h,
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
                hole: None,
                ..seen(122, 188 * S)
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

    #[test]
    fn counters_going_backwards_start_over() {
        let mut w = started();
        // paused and started again by librqbit: its counters begin at 0
        assert_eq!(decide(&mut w, &seen(10, 40 * S), 18 * S), Verdict::Wait);
        assert!(!kicked(decide(&mut w, &seen(30, 120 * S), 29 * S)));
        assert!(kicked(decide(&mut w, &seen(30, 120 * S), 30 * S)));
        // the time alone going backwards too
        let mut w = started();
        assert_eq!(decide(&mut w, &seen(122, 50 * S), 18 * S), Verdict::Wait);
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
