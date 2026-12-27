//! A player's read waiting on one piece that is slow to come while the rest of the swarm delivers.
//! Stock librqbit 9.1 gives a piece to one peer, so such a read waited as long as that peer took;
//! the bridge asked for the file again then (the "kick", 0.8.0 to 0.9.1). The patched librqbit it builds
//! against from 0.9.2 (`Cargo.toml`, `[patch.crates-io]`) lets other peers help with the piece a
//! read waits on, so nothing is decided here any more but what is said: the page's "waiting for one
//! piece" (`oldest`) and one `Held:` log line (`to_say`, `line`). Pure: time, the waits, the torrent's
//! layout and the pieces in flight are passed in.

/// Of the waits of one file's reads, (the byte, since when), the one that counts: the oldest,
/// and of two as old the one nearer the start.
pub fn oldest(waits: impl Iterator<Item = (u64, u64)>) -> Option<(u64, u64)> {
    waits.min_by_key(|&(at, since)| (since, at))
}

/// How long a read must have waited at one place before the log (and the page, `PIECE_WAIT` in
/// `stages.js`) says so, in seconds.
pub const HOLD_SECS: u64 = 12;
/// At most one `Held:` line a torrent in this time.
pub const SAY_MS: u64 = 60_000;

/// Where a player's read of a file waits, and for how many seconds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Read {
    pub file: usize,
    pub at: u64,
    pub waited: u64,
}

/// Where a file lies in its torrent: the piece length, the byte the file starts at, its length.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Span {
    pub piece_len: u64,
    pub offset: u64,
    pub len: u64,
}

/// One `Held:` line's numbers: the piece, how long the read has waited there, how long the piece has
/// been in flight (with one peer or, when it changed hands, several in turn), and how many
/// other peers are asked for chunks it still misses. Never an address.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Held {
    pub piece: u32,
    pub waited: u64,
    pub held: u64,
    pub helpers: usize,
}

/// May a torrent's `Held:` line be written at `now`, its last one written at `said` (ms, monotonic)?
fn say_due(said: Option<u64>, now: u64) -> bool {
    said.is_none_or(|s| now.saturating_sub(s) >= SAY_MS)
}

/// The reads that have waited `HOLD_SECS` or more, the longest first, of two as long the lower file.
pub fn waiting(mut reads: Vec<Read>) -> Vec<Read> {
    reads.retain(|r| r.waited >= HOLD_SECS);
    reads.sort_by_key(|r| (std::cmp::Reverse(r.waited), r.file));
    reads
}

/// The piece that holds byte `at` of a file which starts `file_offset` bytes into the torrent.
fn piece_at(piece_len: u64, file_offset: u64, file_len: u64, at: u64) -> Option<u32> {
    if piece_len == 0 || at >= file_len {
        return None;
    }
    u32::try_from((file_offset + at) / piece_len).ok()
}

/// A torrent's `Held:` line at `now`, its last one written at `said` (ms, monotonic): of its `reads`
/// that waited long enough, the longest whose piece is in flight (`reads` is asked only when a line is due). `span` says where a file lies,
/// `flying` how long a piece has been in flight (s) and how many help with it, None when it is not.
/// None: nothing to say, or not yet.
pub fn to_say(
    said: Option<u64>,
    now: u64,
    reads: impl FnOnce() -> Vec<Read>,
    span: impl Fn(usize) -> Option<Span>,
    flying: impl Fn(u32) -> Option<(u64, usize)>,
) -> Option<Held> {
    if !say_due(said, now) {
        return None;
    }
    waiting(reads()).into_iter().find_map(|r| {
        let s = span(r.file)?;
        let piece = piece_at(s.piece_len, s.offset, s.len, r.at)?;
        let (held, helpers) = flying(piece)?;
        Some(Held {
            piece,
            waited: r.waited,
            held,
            helpers,
        })
    })
}

/// The log line: numbers only (never a hash, a name or an address).
pub fn line(h: &Held) -> String {
    format!(
        "Held: a read has waited {} s on piece {}; in flight for {} s, {} more helping",
        h.waited, h.piece, h.held, h.helpers
    )
}

/// Is `file` one the bridge fetches now: in librqbit's `only_files` and not held by the user (an
/// unknown entry counts as held)?
pub fn selected(only: Option<&[usize]>, held: Option<bool>, file: usize) -> bool {
    held == Some(false) && only.is_some_and(|v| v.contains(&file))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_is_due_once_a_minute() {
        let rows = [
            ("never said", None, 0, true),
            ("just said", Some(5_000), 5_000, false),
            ("59.999 s on", Some(5_000), 64_999, false),
            ("a minute on", Some(5_000), 65_000, true),
            ("a clock behind", Some(5_000), 1_000, false),
        ];
        for (name, said, now, due) in rows {
            assert_eq!(say_due(said, now), due, "{name}");
        }
    }

    #[test]
    fn only_reads_of_12_s_and_more_count_the_longest_first() {
        let r = |file, waited| Read {
            file,
            at: 10 * file as u64,
            waited,
        };
        let rows = [
            ("none", vec![], vec![]),
            ("11 s is an ordinary wait", vec![r(0, 11)], vec![]),
            ("12 s", vec![r(0, 12)], vec![r(0, 12)]),
            (
                "the longest first, the short one out",
                vec![r(0, 13), r(1, 3), r(2, 40)],
                vec![r(2, 40), r(0, 13)],
            ),
            (
                "as long: the lower file",
                vec![r(4, 20), r(1, 20)],
                vec![r(1, 20), r(4, 20)],
            ),
        ];
        for (name, reads, want) in rows {
            assert_eq!(waiting(reads), want, "{name}");
        }
    }

    #[test]
    fn the_piece_is_the_one_under_the_read() {
        // (piece length, the file's offset, its length, the byte): the piece
        let rows = [
            ("in the piece the file starts in", (10, 25, 50, 0), Some(2)),
            ("a piece's last byte", (10, 25, 50, 4), Some(2)),
            ("the next piece's first", (10, 25, 50, 5), Some(3)),
            ("the file's last byte", (10, 25, 50, 49), Some(7)),
            ("past the end", (10, 25, 50, 50), None),
            ("no piece length", (0, 25, 50, 0), None),
            ("past what a piece number holds", (1, 1 << 40, 50, 0), None),
        ];
        for (name, (len, off, file, at), want) in rows {
            assert_eq!(piece_at(len, off, file, at), want, "{name}");
        }
    }

    #[test]
    fn what_is_said_is_the_longest_wait_on_a_piece_in_flight() {
        // file 0: pieces 0-2, file 1: pieces 2-12 (it starts inside piece 2); pieces 5 and 9 are in
        // flight, for 31 s with 2 helpers and for 8 s with none
        let span = |file: usize| {
            let (offset, len) = *[(0, 250), (250, 1000)].get(file)?;
            Some(Span {
                piece_len: 100,
                offset,
                len,
            })
        };
        let flying = |p| match p {
            5 => Some((31, 2)),
            9 => Some((8, 0)),
            _ => None,
        };
        let r = |file, at, waited| Read { file, at, waited };
        let h = |piece, waited, held, helpers| {
            Some(Held {
                piece,
                waited,
                held,
                helpers,
            })
        };
        // (last said, now, the reads): the line
        let rows = [
            ("nobody waits", None, 0, vec![], None),
            ("11 s", None, 0, vec![r(1, 300, 11)], None),
            (
                "the file's own offset counts",
                None,
                0,
                vec![r(1, 300, 12)],
                h(5, 12, 31, 2),
            ),
            (
                "the same byte of file 0 is past its end",
                None,
                0,
                vec![r(0, 300, 12)],
                None,
            ),
            ("not in flight", None, 0, vec![r(0, 100, 99)], None),
            ("no such file", None, 0, vec![r(2, 0, 99)], None),
            (
                "the longest wait first",
                None,
                0,
                vec![r(1, 300, 20), r(1, 700, 40)],
                h(9, 40, 8, 0),
            ),
            (
                "a longer wait on a piece nobody has hides nothing",
                None,
                0,
                vec![r(0, 0, 90), r(1, 300, 20)],
                h(5, 20, 31, 2),
            ),
            (
                "said within the minute",
                Some(5_000),
                64_999,
                vec![r(1, 300, 20)],
                None,
            ),
            (
                "a minute on",
                Some(5_000),
                65_000,
                vec![r(1, 300, 20)],
                h(5, 20, 31, 2),
            ),
        ];
        for (name, said, now, reads, want) in rows {
            assert_eq!(to_say(said, now, || reads, span, flying), want, "{name}");
        }
        // within the minute the waits are not even collected
        let never = || -> Vec<Read> { unreachable!("collected") };
        assert_eq!(to_say(Some(5_000), 5_001, never, span, flying), None);
    }

    #[test]
    fn the_line_says_numbers_only() {
        let h = Held {
            piece: 812,
            waited: 14,
            held: 31,
            helpers: 2,
        };
        assert_eq!(
            line(&h),
            "Held: a read has waited 14 s on piece 812; in flight for 31 s, 2 more helping"
        );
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
    fn the_oldest_wait_counts() {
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
}
