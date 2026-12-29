//! Stream first, and "fetching now": what a watched stream holds back, the user's pauses, and the
//! list the bridge page shows. Pure decisions; `store/holds.rs` carries them out.
//!
//! While a watched file is incomplete (`stream_first`) the bridge resolves no background magnets
//! and serves no peek of missing data. While that stream also waits on peers (`starved`), warm and
//! keep downloads step aside. A user hold stops a file until it is resumed or, for a parked
//! warm/keep file, until it is played.

use crate::cache::Mode;
use serde_json::{json, Value};
use std::collections::HashMap;

/// `stream_first` stays on this long after the last moment a watched file was incomplete.
pub const FIRST_HOLD_SECS: u64 = 10;
/// Ticks (2 s each) in a row a watched reader must wait on peers before warm/keep yield.
pub const STARVE_SAMPLES: u8 = 2;
/// Warm/keep resume this long after the stream last waited.
pub const YIELD_HOLD_SECS: u64 = 60;
pub const MAX_FILES_LISTED: usize = 50;
pub const MAX_RESOLVING: usize = 32;
/// Longest name and path sent, in characters: a stranger's magnet can carry any name, and the page
/// refuses a list with one over its own limits (js/downloads.js).
pub const MAX_NAME: usize = 300;
pub const MAX_PATH: usize = 1000;
/// Below this a time left is not worth showing.
const ETA_MIN_BPS: u64 = 1024;
const ETA_MAX_SECS: u64 = 99 * 3600;
const RATE_ALPHA: f64 = 0.3;
/// The list before the first tick.
pub const EMPTY: &str = r#"{"at":0,"streamFirst":false,"starved":false,"quiet":false,"down":0,"up":0,"held":0,"items":[]}"#;

/// A user's hold on one file. `Stopped`: it was watched when paused; nothing is fetched.
/// `Parked`: a warm/keep file nobody watched; its background fetch is off, playing still works.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Hold {
    #[default]
    None,
    Parked,
    Stopped,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub struct Level {
    pub stream_first: bool,
    pub starved: bool,
    /// A download of the owner's own gets something (`HisFirst`).
    pub his_first: bool,
}

impl Level {
    /// What other Motes asked for waits.
    pub fn asked_waits(self) -> bool {
        self.stream_first || self.his_first
    }
}

/// A download of the owner's that got less than `HIS_LEAST` in this long does not hold up what other Motes asked for.
pub const HIS_WAIT_S: u64 = 60;
pub const HIS_LEAST: u64 = 1 << 20;

/// The owner's own downloads go before what other Motes asked for, as long as they get something. One that has just
/// begun counts as if it had.
#[derive(Default, Debug)]
pub struct HisFirst(std::collections::HashMap<[u8; 20], Got>);

/// The bytes it had at that time, and whether it got enough before.
#[derive(Debug)]
struct Got {
    had: u64,
    at: u64,
    on: bool,
}

impl HisFirst {
    /// `now`: seconds of a clock that never goes back. `open`: the torrents in which files of the owner's are being
    /// fetched, and the bytes they got.
    fn step(&mut self, now: u64, open: &[([u8; 20], u64)]) -> bool {
        self.0.retain(|h, _| open.iter().any(|(o, _)| o == h));
        let mut on = false;
        for (h, got) in open {
            let e = self.0.entry(*h).or_insert(Got {
                had: *got,
                at: now,
                on: true,
            });
            e.had = e.had.min(*got); // counted anew
            let enough = got - e.had >= HIS_LEAST;
            if enough || now.saturating_sub(e.at) >= HIS_WAIT_S {
                (e.had, e.at, e.on) = (*got, now, enough);
            }
            on |= e.on;
        }
        on
    }
}

/// One file as these decisions see it.
#[derive(Clone, Copy, Debug)]
pub struct Facts {
    pub mode: Mode,
    pub complete: bool,
    pub kept: bool,
    /// Watched: `viewers::file_active`.
    pub active: bool,
    pub hold: Hold,
    /// A peek read of it is open.
    pub peeking: bool,
    /// A reader of it waits on peers right now.
    pub reader_waiting: bool,
}

/// Does librqbit fetch this file?
pub fn wanted(mode: Mode, active: bool, hold: Hold, starved: bool) -> bool {
    match hold {
        Hold::Stopped => false,
        Hold::Parked => active,
        Hold::None => active || (matches!(mode, Mode::Warm | Mode::Keep) && !starved),
    }
}

/// May a peek fetch missing data of this file? Not past the user's pause; a parked file someone
/// plays is being fetched anyway.
pub fn peek_ok(active: bool, hold: Hold) -> bool {
    match hold {
        Hold::None => true,
        Hold::Parked => active,
        Hold::Stopped => false,
    }
}

/// An open peek the torrent must be connected for.
pub fn peek_waiting(files: &[Facts]) -> bool {
    files
        .iter()
        .any(|f| f.peeking && !f.complete && !f.kept && peek_ok(f.active, f.hold))
}

/// The hold a pause puts on a file, or `None` when there is nothing of it to pause.
pub fn hold_for_pause(f: &Facts) -> Option<Hold> {
    if f.complete || f.kept {
        return None;
    }
    if f.active {
        return (f.hold != Hold::Stopped).then_some(Hold::Stopped);
    }
    to_park(f).then_some(Hold::Parked)
}

/// Is there a background fetch of it to park? Watched or not: a parked file goes on while it is watched,
/// can be played at any time, and stays parked when nobody watches it any more.
pub fn to_park(f: &Facts) -> bool {
    let unfinished = !f.complete && !f.kept;
    unfinished && matches!(f.mode, Mode::Warm | Mode::Keep) && f.hold == Hold::None
}

/// Holds settle on every tick: done files lose them, a stopped file nobody watches any more
/// goes back to its mode (a warm/keep one stays parked), and a parked stream-mode file has
/// nothing left to park.
pub fn next_hold(f: &Facts) -> Hold {
    if f.complete || f.kept {
        return Hold::None;
    }
    match f.hold {
        Hold::Stopped if !f.active => match f.mode {
            Mode::Stream => Hold::None,
            _ => Hold::Parked,
        },
        Hold::Parked if f.mode == Mode::Stream => Hold::None,
        h => h,
    }
}

/// A watched file still missing data (a stopped one does not count: nothing is fetched for it).
pub fn stream_incomplete(files: &[Facts]) -> bool {
    files
        .iter()
        .any(|f| f.active && !f.complete && !f.kept && f.hold != Hold::Stopped)
}

/// A watched, incomplete file whose reader waits on peers.
pub fn reader_waiting(files: &[Facts]) -> bool {
    files
        .iter()
        .any(|f| f.active && !f.complete && !f.kept && f.hold != Hold::Stopped && f.reader_waiting)
}

/// How hard the watched streams press on everything else, with hold times so the level does
/// not flap between ticks.
#[derive(Default, Debug)]
pub struct Pressure {
    first_until: u64,
    run: u8,
    yield_until: u64,
    his: HisFirst,
    his_first: bool,
}

impl Pressure {
    fn level(&mut self, now: u64) -> Level {
        let stream_first = now < self.first_until;
        if !stream_first {
            self.yield_until = 0;
            self.run = 0;
        }
        Level {
            stream_first,
            starved: stream_first && now < self.yield_until,
            his_first: self.his_first,
        }
    }

    /// Once per housekeeping tick, before `tick`: see `HisFirst::step`.
    pub fn his(&mut self, now: u64, open: &[([u8; 20], u64)]) {
        self.his_first = self.his.step(now, open);
    }

    /// `secs` pass in which no download of the owner's gets anything.
    #[cfg(all(test, not(windows)))]
    pub fn his_wait(&mut self, secs: u64) {
        self.his.0.values_mut().for_each(|g| g.at -= secs);
    }

    /// Between ticks (a lease or a read arrived): may raise `stream_first`, never counts waiting.
    pub fn observe(&mut self, now: u64, incomplete: bool) -> Level {
        if incomplete {
            self.first_until = now + FIRST_HOLD_SECS;
        }
        self.level(now)
    }

    /// Once per housekeeping tick.
    pub fn tick(&mut self, now: u64, incomplete: bool, waiting: bool) -> Level {
        if incomplete {
            self.first_until = now + FIRST_HOLD_SECS;
        }
        if incomplete && waiting {
            self.run = self.run.saturating_add(1);
            if self.run >= STARVE_SAMPLES {
                self.yield_until = now + YIELD_HOLD_SECS;
            }
        } else {
            self.run = 0;
        }
        self.level(now)
    }
}

/// Why background work (magnet resolves, peeks of missing data) waits, if it does.
pub fn background_blocked(l: Level, quiet: bool) -> Option<&'static str> {
    if quiet {
        Some("stopped")
    } else if l.stream_first {
        Some("a stream is playing")
    } else {
        None
    }
}

/// May the bridge pre-roll anything (`viewers` `next`, `cache::Plan::preroll`)? Never beside a stream
/// that plays (stream first wins outright: a pre-roll takes no bandwidth from it, and a player is
/// never one), nor while everything is stopped, nor while a torrent stopped on a full disk.
pub fn preroll_allowed(l: Level, quiet: bool, disk_full: bool) -> bool {
    background_blocked(l, quiet).is_none() && !disk_full
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Why {
    Watching,
    Keep,
    Warm,
    Peek,
}

impl Why {
    pub fn name(self) -> &'static str {
        match self {
            Why::Watching => "watching",
            Why::Keep => "keep",
            Why::Warm => "warm",
            Why::Peek => "peek",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Status {
    Fetching,
    Paused,
    Waiting,
}

impl Status {
    pub fn name(self) -> &'static str {
        match self {
            Status::Fetching => "fetching",
            Status::Paused => "paused",
            Status::Waiting => "waiting",
        }
    }
}

/// The file's row in "fetching now", if it has one.
pub fn row(f: &Facts, l: Level) -> Option<(Why, Status)> {
    if f.complete || f.kept {
        return None;
    }
    let why = if f.active {
        Why::Watching
    } else if f.mode == Mode::Keep {
        Why::Keep
    } else if f.mode == Mode::Warm {
        Why::Warm
    } else if f.peeking {
        Why::Peek
    } else {
        return None;
    };
    let status = match f.hold {
        Hold::Stopped => Status::Paused,
        Hold::Parked if !f.active => Status::Paused,
        _ if wanted(f.mode, f.active, f.hold, l.starved) => Status::Fetching,
        Hold::None if why != Why::Peek => Status::Waiting, // warm/keep yielding to a starved stream
        _ if why == Why::Peek => Status::Fetching,
        _ => return None,
    };
    Some((why, status))
}

/// Per-file download rates from successive verified byte counts (librqbit has no per-file rate).
#[derive(Default, Debug)]
pub struct Rates {
    seen: HashMap<(String, usize), (u64, u64, f64)>,
}

impl Rates {
    /// Bytes per second, smoothed. The first sample, and one after the count went backwards
    /// (a re-check, dropped data), is 0.
    pub fn sample(&mut self, key: (&str, usize), bytes: u64, now_ms: u64) -> u64 {
        let k = (key.0.to_string(), key.1);
        match self.seen.get_mut(&k) {
            None => {
                self.seen.insert(k, (bytes, now_ms, 0.0));
                0
            }
            Some(s) if bytes < s.0 => {
                *s = (bytes, now_ms, 0.0);
                0
            }
            Some(s) => {
                let dt = now_ms.saturating_sub(s.1);
                if dt == 0 {
                    return s.2 as u64;
                }
                let inst = (bytes - s.0) as f64 * 1000.0 / dt as f64;
                s.2 = RATE_ALPHA * inst + (1.0 - RATE_ALPHA) * s.2;
                s.0 = bytes;
                s.1 = now_ms;
                s.2 as u64
            }
        }
    }

    pub fn retain(&mut self, keep: impl Fn(&str, usize) -> bool) {
        self.seen.retain(|(h, i), _| keep(h, *i));
    }
}

/// One fetching file alone gets the torrent's rate; several share it by their sampled rates.
pub fn file_rate(torrent_bps: u64, fetching_in_torrent: usize, sampled: u64) -> u64 {
    if fetching_in_torrent == 1 {
        torrent_bps
    } else {
        sampled.min(torrent_bps)
    }
}

/// Seconds left, or `None` when too slow to say.
pub fn eta(remaining: u64, bps: u64) -> Option<u64> {
    if remaining == 0 {
        return Some(0);
    }
    if bps < ETA_MIN_BPS {
        return None;
    }
    Some(remaining.div_ceil(bps).min(ETA_MAX_SECS))
}

pub struct FileIn {
    pub index: usize,
    /// The index's display path (never a filesystem path).
    pub path: String,
    pub length: u64,
    pub have: u64,
    pub facts: Facts,
    /// From `Rates::sample`.
    pub sampled: u64,
}

pub struct TorrentIn {
    pub hash: String,
    pub name: String,
    /// live | paused | checking
    pub state: &'static str,
    pub peers: u64,
    pub down: u64,
    pub up: u64,
    pub files: Vec<FileIn>,
}

pub struct ResolvingIn {
    pub hash: String,
    pub name: String,
    /// Unix seconds it started.
    pub since: u64,
    pub background: bool,
}

pub struct Input {
    pub at: u64,
    pub level: Level,
    pub quiet: bool,
    pub torrents: Vec<TorrentIn>,
    pub resolving: Vec<ResolvingIn>,
}

fn cut_name(s: &str) -> String {
    s.chars().take(MAX_NAME).collect()
}

/// The end of a path is what names the file.
fn cut_path(s: &str) -> String {
    let n = s.chars().count();
    s.chars().skip(n.saturating_sub(MAX_PATH)).collect()
}

/// The "fetching now" list: `GET /downloads` and `_dl` on the events stream.
pub fn snapshot(input: &Input) -> Value {
    let mut items = Vec::new();
    let (mut down, mut up, mut held) = (0u64, 0u64, 0usize);
    for t in &input.torrents {
        down += t.down;
        up += t.up;
        held += t
            .files
            .iter()
            .filter(|f| f.facts.hold != Hold::None)
            .count();
        let mut rows: Vec<(&FileIn, Why, Status)> = t
            .files
            .iter()
            .filter_map(|f| row(&f.facts, input.level).map(|(w, s)| (f, w, s)))
            .collect();
        if rows.is_empty() {
            continue;
        }
        let fetching = rows
            .iter()
            .filter(|r| r.2 == Status::Fetching && r.1 != Why::Peek)
            .count();
        let have: u64 = rows.iter().map(|r| r.0.have.min(r.0.length)).sum();
        let length: u64 = rows.iter().map(|r| r.0.length).sum();
        rows.sort_by_key(|r| (r.2 != Status::Fetching, r.1 != Why::Watching, r.0.index));
        let more = rows.len().saturating_sub(MAX_FILES_LISTED);
        let files: Vec<Value> = rows
            .iter()
            .take(MAX_FILES_LISTED)
            .map(|(f, why, status)| {
                let d = if *status == Status::Fetching {
                    file_rate(t.down, fetching.max(1), f.sampled)
                } else {
                    0
                };
                json!({
                    "index": f.index, "path": cut_path(&f.path), "length": f.length, "have": f.have.min(f.length),
                    "why": why.name(), "mode": f.facts.mode, "status": status.name(), "down": d,
                    "eta": if *status == Status::Fetching { eta(f.length.saturating_sub(f.have), d) } else { None },
                })
            })
            .collect();
        items.push(json!({
            "infoHash": t.hash, "name": cut_name(&t.name), "state": t.state, "peers": t.peers,
            "down": t.down, "up": t.up, "have": have, "length": length,
            "eta": eta(length.saturating_sub(have), t.down), "more": more, "files": files,
        }));
    }
    for r in input.resolving.iter().take(MAX_RESOLVING) {
        items.push(json!({
            "infoHash": r.hash, "name": cut_name(&r.name), "state": "resolving", "why": "metadata",
            "since": input.at.saturating_sub(r.since), "background": r.background, "files": [],
        }));
    }
    json!({
        "at": input.at, "streamFirst": input.level.stream_first, "starved": input.level.starved,
        "quiet": input.quiet, "down": down, "up": up, "held": held, "items": items,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn f(mode: Mode) -> Facts {
        Facts {
            mode,
            complete: false,
            kept: false,
            active: false,
            hold: Hold::None,
            peeking: false,
            reader_waiting: false,
        }
    }
    const MODES: [Mode; 3] = [Mode::Stream, Mode::Warm, Mode::Keep];
    const HOLDS: [Hold; 3] = [Hold::None, Hold::Parked, Hold::Stopped];

    #[test]
    fn the_owners_downloads_go_first_while_they_get_something() {
        let (a, b) = ([1; 20], [2; 20]);
        let mut p = Pressure::default();
        let mut on = |now, open: &[([u8; 20], u64)]| {
            p.his(now, open);
            let l = p.tick(1, false, false);
            assert_eq!(p.observe(1, false), l, "between ticks too");
            assert!(l.asked_waits() == l.his_first && !l.stream_first && !l.starved);
            l.his_first
        };
        assert!(!on(0, &[]));
        assert!(on(1, &[(a, 5)]), "just begun");
        assert!(on(60, &[(a, 5)]));
        assert!(!on(61, &[(a, 5)]), "nothing for 60 s");
        let much = 5 + HIS_LEAST;
        assert!(!on(62, &[(a, much - 1)]), "a little");
        assert!(on(63, &[(a, much)]), "and again");
        assert!(on(122, &[(a, much + 9)]) && !on(123, &[(a, much + 9)]));
        assert!(!on(124, &[(a, 2)]), "less is not more");
        assert!(on(125, &[(a, 2), (b, 0)]), "another one began");
        assert!(!on(126, &[(a, 2)]), "and is done");
        // 1 KB/s holds nobody up after the first minute, 20 KB/s does
        for (rate, held) in [(1000, 60), (20_000, 400)] {
            assert!(!on(200, &[]));
            let mut held_at = |t: &u64| on(*t, &[(b, (t - 200) * rate)]);
            assert_eq!(
                (200..600).map(|t| held_at(&t)).filter(|h| *h).count(),
                held,
                "{rate}"
            );
        }
    }

    #[test]
    fn wanted_truth_table() {
        for m in MODES {
            let bg = m != Mode::Stream;
            for active in [false, true] {
                for starved in [false, true] {
                    assert_eq!(
                        wanted(m, active, Hold::None, starved),
                        active || (bg && !starved),
                        "{m:?} {active} {starved}"
                    );
                    assert_eq!(wanted(m, active, Hold::Parked, starved), active);
                    assert!(!wanted(m, active, Hold::Stopped, starved));
                }
            }
        }
    }

    #[test]
    fn only_background_fetches_are_parked_and_a_watched_one_goes_on() {
        for mode in MODES {
            for hold in HOLDS {
                for active in [false, true] {
                    let x = Facts {
                        hold,
                        active,
                        ..f(mode)
                    };
                    let park = mode != Mode::Stream && hold == Hold::None;
                    assert_eq!(to_park(&x), park, "{x:?}");
                    if !park {
                        continue;
                    }
                    let parked = Facts {
                        hold: Hold::Parked,
                        ..x
                    };
                    assert_eq!(wanted(mode, active, parked.hold, false), active);
                    // its viewer gone, and back again
                    let left = Facts {
                        active: false,
                        ..parked
                    };
                    assert_eq!(next_hold(&parked), Hold::Parked);
                    assert_eq!(next_hold(&left), Hold::Parked);
                    assert!(!wanted(mode, false, Hold::Parked, false));
                    assert!(wanted(mode, true, Hold::Parked, true));
                }
            }
            for (complete, kept) in [(true, false), (false, true)] {
                assert!(!to_park(&Facts {
                    complete,
                    kept,
                    ..f(mode)
                }));
            }
        }
    }

    #[test]
    fn a_peek_never_fetches_past_a_pause() {
        assert!(peek_ok(false, Hold::None) && peek_ok(true, Hold::None));
        assert!(peek_ok(true, Hold::Parked) && !peek_ok(false, Hold::Parked));
        assert!(!peek_ok(true, Hold::Stopped) && !peek_ok(false, Hold::Stopped));
        let p = Facts {
            peeking: true,
            ..f(Mode::Warm)
        };
        assert!(peek_waiting(&[f(Mode::Warm), p]));
        for hold in [Hold::Parked, Hold::Stopped] {
            assert!(!peek_waiting(&[Facts { hold, ..p }]));
        }
        assert!(!peek_waiting(&[Facts {
            complete: true,
            ..p
        }]));
        assert!(!peek_waiting(&[f(Mode::Warm)]));
    }

    #[test]
    fn long_names_are_cut_not_refused() {
        let long = "\u{1f600}".repeat(5000);
        let resolving = |hash: &str, name: &str| ResolvingIn {
            hash: hash.repeat(20),
            name: name.into(),
            since: 0,
            background: true,
        };
        let v = snapshot(&Input {
            at: 1,
            level: Level::default(),
            quiet: false,
            torrents: vec![TorrentIn {
                hash: "ab".repeat(20),
                name: long.clone(),
                state: "live",
                peers: 0,
                down: 0,
                up: 0,
                files: vec![FileIn {
                    path: format!("{long}/film.mkv"),
                    ..file(
                        0,
                        Facts {
                            active: true,
                            ..f(Mode::Stream)
                        },
                    )
                }],
            }],
            resolving: vec![resolving("cd", &long), resolving("ef", "Sintel")],
        });
        // the page counts UTF-16 units: at most 1000 for a name, 4096 for a path
        let units = |v: &Value| v.as_str().unwrap().encode_utf16().count();
        assert!(units(&v["items"][0]["name"]) <= 1000);
        assert!(units(&v["items"][1]["name"]) <= 1000);
        assert_eq!(v["items"][2]["name"], "Sintel");
        let path = &v["items"][0]["files"][0]["path"];
        assert!(units(path) <= 4096);
        assert!(path.as_str().unwrap().ends_with("/film.mkv"));
    }

    #[test]
    fn pausing_holds_what_is_fetching() {
        let watched = Facts {
            active: true,
            ..f(Mode::Stream)
        };
        assert_eq!(hold_for_pause(&watched), Some(Hold::Stopped));
        assert_eq!(
            hold_for_pause(&Facts {
                hold: Hold::Stopped,
                ..watched
            }),
            None
        );
        // a parked warm file being watched: pausing it stops it
        assert_eq!(
            hold_for_pause(&Facts {
                mode: Mode::Warm,
                hold: Hold::Parked,
                ..watched
            }),
            Some(Hold::Stopped)
        );
        assert_eq!(hold_for_pause(&f(Mode::Keep)), Some(Hold::Parked));
        assert_eq!(hold_for_pause(&f(Mode::Warm)), Some(Hold::Parked));
        assert_eq!(
            hold_for_pause(&Facts {
                hold: Hold::Parked,
                ..f(Mode::Warm)
            }),
            None
        );
        assert_eq!(hold_for_pause(&f(Mode::Stream)), None, "nothing fetching");
        assert_eq!(
            hold_for_pause(&Facts {
                complete: true,
                ..watched
            }),
            None
        );
        assert_eq!(
            hold_for_pause(&Facts {
                kept: true,
                ..f(Mode::Keep)
            }),
            None
        );
    }

    #[test]
    fn holds_settle() {
        for m in MODES {
            for h in HOLDS {
                let done = Facts {
                    hold: h,
                    complete: true,
                    ..f(m)
                };
                assert_eq!(next_hold(&done), Hold::None, "complete");
                assert_eq!(
                    next_hold(&Facts {
                        kept: true,
                        complete: false,
                        ..done
                    }),
                    Hold::None,
                    "kept"
                );
            }
        }
        let stopped = |m, active| Facts {
            hold: Hold::Stopped,
            active,
            ..f(m)
        };
        assert_eq!(next_hold(&stopped(Mode::Stream, false)), Hold::None);
        assert_eq!(next_hold(&stopped(Mode::Warm, false)), Hold::Parked);
        assert_eq!(next_hold(&stopped(Mode::Keep, false)), Hold::Parked);
        assert_eq!(next_hold(&stopped(Mode::Stream, true)), Hold::Stopped);
        let parked = |m, active| Facts {
            hold: Hold::Parked,
            active,
            ..f(m)
        };
        assert_eq!(next_hold(&parked(Mode::Stream, true)), Hold::None);
        assert_eq!(next_hold(&parked(Mode::Warm, true)), Hold::Parked);
        assert_eq!(next_hold(&parked(Mode::Keep, false)), Hold::Parked);
        assert_eq!(next_hold(&f(Mode::Warm)), Hold::None);
    }

    #[test]
    fn what_counts_as_a_stream() {
        let w = Facts {
            active: true,
            ..f(Mode::Stream)
        };
        assert!(stream_incomplete(&[f(Mode::Warm), w]));
        assert!(!stream_incomplete(&[f(Mode::Warm)]), "warm is not watched");
        assert!(!stream_incomplete(&[Facts {
            complete: true,
            ..w
        }]));
        assert!(!stream_incomplete(&[Facts { kept: true, ..w }]));
        assert!(
            !stream_incomplete(&[Facts {
                hold: Hold::Stopped,
                ..w
            }]),
            "a stopped file is not streaming"
        );
        assert!(!reader_waiting(&[w]));
        let waits = Facts {
            reader_waiting: true,
            ..w
        };
        assert!(reader_waiting(&[waits]));
        assert!(!reader_waiting(&[Facts {
            active: false,
            ..waits
        }]));
        assert!(!reader_waiting(&[Facts {
            hold: Hold::Stopped,
            ..waits
        }]));
    }

    #[test]
    fn pressure_holds_and_starves() {
        let mut p = Pressure::default();
        assert_eq!(p.tick(100, false, false), Level::default());
        let on = p.observe(100, true);
        assert!(on.stream_first && !on.starved);
        assert!(p.tick(109, false, false).stream_first, "held for 10 s");
        assert!(!p.tick(110, false, false).stream_first);
        // waiting must be seen on two ticks in a row; observe never counts
        assert!(!p.tick(200, true, true).starved);
        assert!(!p.observe(201, true).starved);
        assert!(!p.tick(202, true, false).starved, "the run broke");
        assert!(!p.tick(204, true, true).starved);
        assert!(p.tick(206, true, true).starved);
        // yield is held 60 s after the last waiting sample, while the stream lasts
        assert!(p.tick(240, true, false).starved);
        assert!(p.tick(265, true, false).starved);
        assert!(!p.tick(266, true, false).starved);
        // starved clears at once when stream_first does
        p.tick(300, true, true);
        assert!(p.tick(302, true, true).starved);
        let l = p.tick(313, false, false);
        assert!(!l.stream_first && !l.starved);
        assert!(!p.observe(314, true).starved, "a new stream starts fresh");
    }

    #[test]
    fn empty_is_a_snapshot() {
        let e: Value = serde_json::from_str(EMPTY).unwrap();
        let s = snapshot(&Input {
            at: 0,
            level: Level::default(),
            quiet: false,
            torrents: vec![],
            resolving: vec![],
        });
        assert_eq!(e, s);
    }

    #[test]
    fn a_pre_roll_yields_to_everything() {
        let first = Level {
            stream_first: true,
            starved: false,
            ..Level::default()
        };
        let starved = Level {
            stream_first: true,
            starved: true,
            ..Level::default()
        };
        assert!(preroll_allowed(Level::default(), false, false));
        for (l, quiet, full) in [
            (first, false, false),
            (starved, false, false),
            (Level::default(), true, false),
            (Level::default(), false, true),
            (first, true, true),
        ] {
            assert!(!preroll_allowed(l, quiet, full), "{l:?} {quiet} {full}");
        }
    }

    #[test]
    fn background_blocked_words() {
        assert_eq!(background_blocked(Level::default(), false), None);
        let s = Level {
            stream_first: true,
            starved: false,
            ..Level::default()
        };
        assert_eq!(background_blocked(s, false), Some("a stream is playing"));
        assert_eq!(background_blocked(s, true), Some("stopped"));
        assert_eq!(background_blocked(Level::default(), true), Some("stopped"));
    }

    #[test]
    fn rows() {
        let l = Level::default();
        let starved = Level {
            stream_first: true,
            starved: true,
            ..Level::default()
        };
        let w = Facts {
            active: true,
            mode: Mode::Keep,
            peeking: true,
            ..f(Mode::Stream)
        };
        assert_eq!(row(&w, l), Some((Why::Watching, Status::Fetching)));
        assert_eq!(row(&f(Mode::Keep), l), Some((Why::Keep, Status::Fetching)));
        assert_eq!(row(&f(Mode::Warm), l), Some((Why::Warm, Status::Fetching)));
        assert_eq!(
            row(&f(Mode::Warm), starved),
            Some((Why::Warm, Status::Waiting))
        );
        assert_eq!(
            row(
                &Facts {
                    peeking: true,
                    ..f(Mode::Stream)
                },
                starved
            ),
            Some((Why::Peek, Status::Fetching))
        );
        assert_eq!(row(&f(Mode::Stream), l), None);
        assert_eq!(
            row(
                &Facts {
                    hold: Hold::Parked,
                    ..f(Mode::Keep)
                },
                l
            ),
            Some((Why::Keep, Status::Paused))
        );
        assert_eq!(
            row(
                &Facts {
                    hold: Hold::Parked,
                    ..w
                },
                starved
            ),
            Some((Why::Watching, Status::Fetching)),
            "a parked file plays"
        );
        assert_eq!(
            row(
                &Facts {
                    hold: Hold::Stopped,
                    ..w
                },
                l
            ),
            Some((Why::Watching, Status::Paused))
        );
        assert_eq!(
            row(
                &Facts {
                    complete: true,
                    ..w
                },
                l
            ),
            None
        );
        assert_eq!(row(&Facts { kept: true, ..w }, l), None);
        for (w, n) in [
            (Why::Watching, "watching"),
            (Why::Keep, "keep"),
            (Why::Warm, "warm"),
            (Why::Peek, "peek"),
        ] {
            assert_eq!(w.name(), n);
        }
    }

    #[test]
    fn rates() {
        let mut r = Rates::default();
        assert_eq!(r.sample(("a", 0), 1000, 0), 0, "first sample");
        assert_eq!(r.sample(("a", 0), 11_000, 1000), 3000); // 0.3 * 10 000
        assert_eq!(r.sample(("a", 0), 11_000, 1000), 3000, "same instant");
        assert_eq!(r.sample(("a", 0), 21_000, 2000), 5100); // 0.3*10000 + 0.7*3000
        assert_eq!(r.sample(("a", 0), 500, 3000), 0, "went backwards");
        r.sample(("b", 1), 0, 0);
        r.retain(|h, _| h == "b");
        assert_eq!(r.sample(("a", 0), 9000, 4000), 0, "forgotten");
        assert_eq!(file_rate(5000, 1, 10), 5000);
        assert_eq!(file_rate(5000, 2, 10), 10);
        assert_eq!(file_rate(5000, 2, 9000), 5000);
        assert_eq!(eta(0, 0), Some(0));
        assert_eq!(eta(10_000, 1023), None);
        assert_eq!(eta(10_000, 1024), Some(10));
        assert_eq!(eta(u64::MAX / 2, 1024), Some(99 * 3600));
    }

    fn file(index: usize, facts: Facts) -> FileIn {
        FileIn {
            index,
            path: format!("T/{index}.mkv"),
            length: 100_000,
            have: 40_000,
            facts,
            sampled: 2048,
        }
    }

    #[test]
    fn snapshot_lists_caps_and_counts() {
        let mut files: Vec<FileIn> = (0..60).map(|i| file(i, f(Mode::Keep))).collect();
        files[59].facts.active = true;
        files[3].facts.hold = Hold::Parked;
        files.push(file(60, f(Mode::Stream))); // nothing: no row
        let t = TorrentIn {
            hash: "a".repeat(40),
            name: "T".into(),
            state: "live",
            peers: 7,
            down: 100_000,
            up: 3000,
            files,
        };
        let one = TorrentIn {
            hash: "b".repeat(40),
            name: "One".into(),
            state: "live",
            peers: 1,
            down: 4096,
            up: 0,
            files: vec![file(
                2,
                Facts {
                    active: true,
                    ..f(Mode::Stream)
                },
            )],
        };
        let idle = TorrentIn {
            hash: "c".repeat(40),
            name: "Idle".into(),
            state: "paused",
            peers: 0,
            down: 0,
            up: 0,
            files: vec![file(0, f(Mode::Stream))],
        };
        let resolving: Vec<ResolvingIn> = (0..40)
            .map(|i| ResolvingIn {
                hash: format!("{i:040x}"),
                name: String::new(),
                since: 990,
                background: i % 2 == 0,
            })
            .collect();
        let s = snapshot(&Input {
            at: 1000,
            level: Level {
                stream_first: true,
                starved: false,
                ..Level::default()
            },
            quiet: false,
            torrents: vec![t, one, idle],
            resolving,
        });
        assert_eq!(s["streamFirst"], true);
        assert_eq!(s["down"], 104_096);
        assert_eq!(s["up"], 3000);
        assert_eq!(s["held"], 1);
        let items = s["items"].as_array().unwrap();
        assert_eq!(
            items.len(),
            2 + MAX_RESOLVING,
            "the idle torrent is not listed"
        );
        let a = &items[0];
        assert_eq!(a["more"], 10);
        let fs = a["files"].as_array().unwrap();
        assert_eq!(fs.len(), MAX_FILES_LISTED);
        assert_eq!(
            fs[0]["index"], 59,
            "fetching first, the watched file first of those"
        );
        assert_eq!(fs[0]["why"], "watching");
        assert_eq!(fs[1]["index"], 0, "then by index");
        assert_eq!(fs[1]["why"], "keep");
        assert_eq!(fs[1]["down"], 2048, "several fetching: their own rate");
        assert!(fs.iter().all(|f| f["index"] != 3), "paused rows come last");
        assert_eq!(a["length"], 100_000 * 60);
        let b = &items[1];
        assert_eq!(b["files"][0]["down"], 4096, "alone: the torrent's rate");
        assert_eq!(b["files"][0]["eta"], 15);
        assert_eq!(b["files"][0]["path"], "T/2.mkv");
        let r = &items[2];
        assert_eq!(r["state"], "resolving");
        assert_eq!(r["since"], 10);
        assert_eq!(r["background"], true);
        assert_eq!(r["files"].as_array().unwrap().len(), 0);
    }
}
