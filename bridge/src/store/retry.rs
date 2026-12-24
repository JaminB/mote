use super::*;

/// The first wait after a restart from an error, doubled after each one up to `RETRY_MAX`, and
/// forgotten once a torrent went `RETRY_FORGET` without a restart.
const RETRY_FIRST: std::time::Duration = std::time::Duration::from_secs(30);
const RETRY_MAX: std::time::Duration = std::time::Duration::from_secs(600);
const RETRY_FORGET: std::time::Duration = std::time::Duration::from_secs(1200);

/// Why librqbit stopped a torrent, as far as a restart cares.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Why {
    /// The disk (or the user's quota) is full: nothing changes until the user frees space.
    DiskFull,
    Other,
}

/// librqbit's error text (`torrent_error`: its error chain, `{e:?}`) read for a full disk. By the
/// words, and by the OS's own error number for this OS only (`windows`: `cfg!(windows)`): Windows'
/// 112 is a full disk, Linux's 112 is "host is down". Windows says `(os error 112)` after a localised
/// message; Linux, macOS and Android write through `pwritev` and say `ENOSPC: No space left on
/// device`, or `No space left on device (os error 28)` past 2 GiB on a 32-bit system.
pub(super) fn classify_error(text: &str, windows: bool) -> Why {
    let t = text.to_ascii_lowercase();
    let words = [
        "enospc",
        "edquot",
        "no space left",
        "not enough space",
        "quota exceeded",
    ];
    let nums: &[&str] = if windows {
        // ERROR_DISK_FULL, ERROR_HANDLE_DISK_FULL, ERROR_DISK_QUOTA_EXCEEDED
        &["(os error 112)", "(os error 39)", "(os error 1295)"]
    } else {
        &["(os error 28)"]
    };
    if words.iter().chain(nums).any(|w| t.contains(w)) {
        Why::DiskFull
    } else {
        Why::Other
    }
}

/// Who wants an errored torrent started again: the bridge itself (a lease, warm, keep: every tick),
/// or the user (a play, a resume, resume all).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Asked {
    Auto,
    User,
}

/// What `ErrorRetry::take` decides for a torrent in librqbit's error state.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Retry {
    /// Start it again now (counted).
    Now,
    /// Its backoff has not run out yet.
    Wait,
    /// Not by itself: a disk still full, or a start that would check every piece. A play or a
    /// resume starts it. Decided afresh each time, never stored.
    GiveUp,
}

/// Restarts of torrents in librqbit's error state, per torrent: the first at once, then no sooner
/// than 30 s after the last, doubling up to 10 min, so an error that stays does not spin. The bridge
/// restarts one by itself only when that is cheap (its verified pieces are on disk) and the disk was
/// not full; the user's play or resume always may, once the backoff allows. Also the backoff of a
/// kept file that could not be moved (keyed `<hash>/<file>`). Memory only.
#[derive(Default)]
pub(super) struct ErrorRetry {
    /// key -> (the last try, the wait before the next)
    last: HashMap<String, (std::time::Instant, std::time::Duration)>,
    /// Torrents whose "not by itself" was already said, until they are started again.
    said: HashSet<String>,
    /// Torrents a user's play or resume found within their backoff, and until when that ask
    /// stands: a start once the backoff ran out counts as the user's, whoever asks (the bridge's own
    /// tick, two seconds later, if the torrent is still wanted), within one more backoff period.
    /// Later, or once it was seen running, the ask is old and the bridge's own rules apply again.
    user_waits: HashMap<String, std::time::Instant>,
}

impl ErrorRetry {
    /// May `key` be tried again now (its backoff ran out, or it has none)?
    pub(super) fn ready(&self, key: &str, now: std::time::Instant) -> bool {
        self.last
            .get(key)
            .is_none_or(|&(at, wait)| now.saturating_duration_since(at) >= wait)
    }

    /// How long until `key` may be tried again (zero when it may now).
    pub fn left(&self, key: &str, now: std::time::Instant) -> std::time::Duration {
        self.last
            .get(key)
            .map_or(std::time::Duration::ZERO, |&(at, wait)| {
                wait.saturating_sub(now.saturating_duration_since(at))
            })
    }

    /// Did a user ask for `hx` while it waited (`take`), and does that ask still stand at `now`?
    pub(super) fn user_waits(&self, hx: &str, now: std::time::Instant) -> bool {
        self.user_waits.get(hx).is_some_and(|&until| now <= until)
    }

    /// Count a try of `key` now: the next waits 30 s, then twice as long each time.
    pub(super) fn record(&mut self, key: &str, now: std::time::Instant) {
        let wait = match self.last.get(key) {
            Some(&(at, wait)) if now.saturating_duration_since(at) < RETRY_FORGET => {
                (wait * 2).min(RETRY_MAX)
            }
            _ => RETRY_FIRST,
        };
        self.last.insert(key.to_string(), (now, wait));
    }

    /// May `hx` (in librqbit's error state with `why`) be started again now? `cheap`: a resume
    /// file of the right length is on disk, so a start checks a sample of pieces, not all of them.
    /// `Now` is counted.
    pub fn take(
        &mut self,
        hx: &str,
        now: std::time::Instant,
        why: Why,
        cheap: bool,
        asked: Asked,
    ) -> Retry {
        if !self.ready(hx, now) {
            if let (Asked::User, Some(&(at, wait))) = (asked, self.last.get(hx)) {
                // honoured by a start within one backoff period after the backoff ends
                self.user_waits.insert(hx.to_string(), at + wait + wait);
            }
            return Retry::Wait;
        }
        let stands = self.user_waits(hx, now);
        self.user_waits.remove(hx);
        let asked = if stands { Asked::User } else { asked };
        if asked == Asked::Auto && (why == Why::DiskFull || !cheap) {
            return Retry::GiveUp;
        }
        self.record(hx, now);
        self.said.remove(hx);
        Retry::Now
    }

    /// Whether "not by itself" is still to be said for `hx` (true once per error).
    pub fn say_once(&mut self, hx: &str) -> bool {
        self.said.insert(hx.to_string())
    }

    /// `record`, unless `key` is within its backoff already: a try the caller counted itself
    /// (`load_unloaded`) is not counted twice.
    pub(super) fn record_once(&mut self, key: &str, now: std::time::Instant) {
        if self.ready(key, now) {
            self.record(key, now);
        }
    }

    /// `hx` is seen running (not in error): a later error is said again (`say_once`), and an ask
    /// made while it waited is used up.
    pub(super) fn running(&mut self, hx: &str) {
        self.said.remove(hx);
        self.user_waits.remove(hx);
    }

    /// One key's count goes (a kept file that moved after all).
    pub(super) fn forget_one(&mut self, key: &str) {
        self.last.remove(key);
    }

    /// A torrent forgotten or its data dropped: its count, and its kept files' counts, go.
    pub fn forget(&mut self, hx: &str) {
        let files = format!("{hx}/");
        self.last.retain(|k, _| k != hx && !k.starts_with(&files));
        self.said.remove(hx);
        self.user_waits.remove(hx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::test_support::*;

    #[test]
    fn a_torrent_in_error_is_started_again_with_a_backoff() {
        use std::time::{Duration, Instant};
        let mut r = ErrorRetry::default();
        let t0 = Instant::now();
        let s = Duration::from_secs;
        let mut take = |at| r.take(H, at, Why::Other, true, Asked::Auto) == Retry::Now;
        // the first at once, then 30 s, 60 s, ... up to 10 min between restarts
        assert!(take(t0));
        assert!(!take(t0 + s(29)));
        assert!(take(t0 + s(30)));
        assert!(!take(t0 + s(30 + 59)));
        assert!(take(t0 + s(90)));
        let mut at = t0 + s(90);
        let mut wait = s(120);
        for _ in 0..8 {
            assert!(!take(at + wait - s(1)));
            at += wait;
            assert!(take(at));
            wait = (wait * 2).min(RETRY_MAX);
        }
        assert_eq!(wait, s(600), "capped at 10 min");
        // 20 min without a restart: forgotten, the next wait is 30 s again
        let later = at + s(1200);
        assert!(take(later));
        assert!(!take(later + s(29)));
        assert!(take(later + s(30)));
        // another torrent has its own count
        assert_eq!(
            r.take("ab", later, Why::Other, true, Asked::Auto),
            Retry::Now
        );
    }

    /// The whole rule: (why, cheap, asked) once the backoff allows, and every one of them while it
    /// does not. The bridge by itself restarts only a cheap one whose disk was not full; the user
    /// always may. A give-up is not counted: it is decided again next time.
    #[test]
    fn who_may_restart_an_errored_torrent_and_when() {
        use std::time::{Duration, Instant};
        let t0 = Instant::now();
        let s = Duration::from_secs;
        for why in [Why::DiskFull, Why::Other] {
            for cheap in [false, true] {
                for asked in [Asked::Auto, Asked::User] {
                    let want = if asked == Asked::User || (why == Why::Other && cheap) {
                        Retry::Now
                    } else {
                        Retry::GiveUp
                    };
                    let case = format!("{why:?} cheap={cheap} {asked:?}");
                    let mut r = ErrorRetry::default();
                    assert_eq!(r.take(H, t0, why, cheap, asked), want, "{case}");
                    // a give-up counts nothing: the same answer at once
                    if want == Retry::GiveUp {
                        assert_eq!(r.take(H, t0, why, cheap, asked), Retry::GiveUp, "{case}");
                        assert_eq!(
                            r.take(H, t0, why, cheap, Asked::User),
                            Retry::Now,
                            "{case}: the user still may"
                        );
                    }
                    // within the backoff every caller waits, the user too
                    for w in [Why::DiskFull, Why::Other] {
                        for c in [false, true] {
                            for a in [Asked::Auto, Asked::User] {
                                assert_eq!(r.take(H, t0 + s(29), w, c, a), Retry::Wait, "{case}");
                            }
                        }
                    }
                    // the user asked within it (above): the next start is the user's
                    assert_eq!(
                        r.take(H, t0 + s(30), why, cheap, asked),
                        Retry::Now,
                        "{case}"
                    );
                }
            }
        }
    }

    /// A user's play or resume within the backoff is not lost: the start once it runs out counts
    /// as the user's, whoever asks then (the tick's own pass), a full disk or no resume file too.
    /// The flag is used once, and forget clears it; the bridge's own ask within the backoff sets
    /// nothing.
    #[test]
    fn a_users_ask_within_the_backoff_is_kept_for_the_next_start() {
        use std::time::{Duration, Instant};
        let t0 = Instant::now();
        let s = Duration::from_secs;
        let auto = |why, cheap| {
            if why == Why::Other && cheap {
                Retry::Now
            } else {
                Retry::GiveUp
            }
        };
        for why in [Why::DiskFull, Why::Other] {
            for cheap in [false, true] {
                let case = format!("{why:?} cheap={cheap}");
                // the bridge's own ask within the backoff: nothing kept
                let mut r = ErrorRetry::default();
                assert_eq!(r.take(H, t0, why, cheap, Asked::User), Retry::Now);
                assert_eq!(r.left(H, t0 + s(10)), s(20), "{case}");
                assert_eq!(r.take(H, t0 + s(10), why, cheap, Asked::Auto), Retry::Wait);
                assert_eq!(
                    r.take(H, t0 + s(30), why, cheap, Asked::Auto),
                    auto(why, cheap),
                    "{case}"
                );
                // the user's: the tick's start once it ran out is the user's
                let mut r = ErrorRetry::default();
                assert_eq!(r.take(H, t0, why, cheap, Asked::User), Retry::Now);
                assert_eq!(r.take(H, t0 + s(10), why, cheap, Asked::User), Retry::Wait);
                assert!(r.user_waits(H, t0 + s(10)));
                assert_eq!(
                    r.take(H, t0 + s(20), why, cheap, Asked::Auto),
                    Retry::Wait,
                    "{case}: still waits"
                );
                assert_eq!(
                    r.take(H, t0 + s(30), why, cheap, Asked::Auto),
                    Retry::Now,
                    "{case}"
                );
                assert!(!r.user_waits(H, t0 + s(30)), "{case}: used once");
                assert_eq!(
                    r.take(H, t0 + s(90), why, cheap, Asked::Auto),
                    auto(why, cheap),
                    "{case}"
                );
                // forget clears it
                let mut r = ErrorRetry::default();
                assert_eq!(r.take(H, t0, why, cheap, Asked::User), Retry::Now);
                assert_eq!(r.take(H, t0 + s(10), why, cheap, Asked::User), Retry::Wait);
                r.forget(H);
                assert!(!r.user_waits(H, t0 + s(10)));
                assert_eq!(r.left(H, t0 + s(10)), Duration::ZERO);
                assert_eq!(
                    r.take(H, t0 + s(10), why, cheap, Asked::Auto),
                    auto(why, cheap),
                    "{case}"
                );
            }
        }
    }

    /// A user's ask within the backoff goes stale: once the torrent was seen running, and one
    /// backoff period after the backoff ended. Then the bridge's own rules apply again.
    #[test]
    fn a_users_ask_within_the_backoff_goes_stale() {
        use std::time::{Duration, Instant};
        let t0 = Instant::now();
        let s = Duration::from_secs;
        let day = s(86_400);
        // the reviewer's case: asked, seen running, a full disk a day later
        let mut r = ErrorRetry::default();
        assert_eq!(r.take(H, t0, Why::DiskFull, false, Asked::User), Retry::Now);
        assert_eq!(
            r.take(H, t0 + s(5), Why::DiskFull, false, Asked::User),
            Retry::Wait
        );
        r.running(H);
        let later = t0 + day;
        assert_eq!(
            r.take(H, later, Why::DiskFull, false, Asked::Auto),
            Retry::GiveUp
        );
        // seen running inside the window: used up even then
        let mut r = ErrorRetry::default();
        assert_eq!(r.take(H, t0, Why::DiskFull, false, Asked::User), Retry::Now);
        assert_eq!(
            r.take(H, t0 + s(5), Why::DiskFull, false, Asked::User),
            Retry::Wait
        );
        r.running(H);
        assert_eq!(
            r.take(H, t0 + s(31), Why::DiskFull, false, Asked::Auto),
            Retry::GiveUp
        );
        // never seen running: honoured until one backoff period (30 s) after the backoff (30 s)
        for (at, want) in [
            (s(59), Retry::Now),
            (s(60), Retry::Now),
            (s(61), Retry::GiveUp),
        ] {
            let mut r = ErrorRetry::default();
            assert_eq!(r.take(H, t0, Why::DiskFull, false, Asked::User), Retry::Now);
            assert_eq!(
                r.take(H, t0 + s(5), Why::DiskFull, false, Asked::User),
                Retry::Wait
            );
            assert_eq!(r.user_waits(H, t0 + at), want == Retry::Now, "{at:?}");
            assert_eq!(
                r.take(H, t0 + at, Why::DiskFull, false, Asked::Auto),
                want,
                "{at:?}"
            );
            assert!(!r.user_waits(H, t0 + at), "gone either way");
        }
        // a day later without anything in between
        let mut r = ErrorRetry::default();
        assert_eq!(r.take(H, t0, Why::DiskFull, false, Asked::User), Retry::Now);
        assert_eq!(
            r.take(H, t0 + s(5), Why::DiskFull, false, Asked::User),
            Retry::Wait
        );
        assert_eq!(
            r.take(H, t0 + day, Why::DiskFull, false, Asked::Auto),
            Retry::GiveUp
        );
    }

    /// A load that failed starts its backoff at once (the tick does not try it again in the same
    /// pass), and one the tick counted itself is not counted twice.
    #[test]
    fn a_failed_load_waits_its_backoff_counted_once() {
        use std::time::{Duration, Instant};
        let t0 = Instant::now();
        let k = load_key(H);
        let mut r = ErrorRetry::default();
        r.record_once(&k, t0);
        assert!(!r.ready(&k, t0), "not again in the same tick");
        assert_eq!(r.left(&k, t0), RETRY_FIRST);
        r.record_once(&k, t0 + Duration::from_secs(1));
        assert_eq!(r.left(&k, t0), RETRY_FIRST, "counted once");
        r.record_once(&k, t0 + RETRY_FIRST);
        assert_eq!(
            r.left(&k, t0 + RETRY_FIRST),
            RETRY_FIRST * 2,
            "the next failure doubles"
        );
    }

    #[test]
    fn a_give_up_is_said_once_until_the_torrent_starts_again() {
        let t0 = std::time::Instant::now();
        let mut r = ErrorRetry::default();
        assert!(r.say_once(H));
        assert!(!r.say_once(H));
        assert!(r.say_once("ab"), "per torrent");
        assert_eq!(r.take(H, t0, Why::DiskFull, false, Asked::User), Retry::Now);
        assert!(r.say_once(H), "said again after a restart");
        // an error that cleared some other way (seen running): a later one is said again
        assert!(!r.say_once(H));
        r.running(H);
        assert!(r.say_once(H), "said again once seen running");
    }

    #[test]
    fn forgetting_a_torrent_forgets_its_restarts_and_its_kept_files() {
        let t0 = std::time::Instant::now();
        let mut r = ErrorRetry::default();
        r.record(H, t0);
        r.record(&format!("{H}/0"), t0);
        r.record(&format!("{H}/12"), t0);
        r.record("ab/0", t0);
        assert!(r.say_once(H));
        assert!(!r.ready(H, t0));
        r.forget(H);
        assert!(r.ready(H, t0));
        assert!(r.ready(&format!("{H}/0"), t0));
        assert!(r.ready(&format!("{H}/12"), t0));
        assert!(!r.ready("ab/0", t0), "another torrent's stays");
        assert!(r.say_once(H), "said again");
    }

    #[test]
    fn a_full_disk_is_known_by_its_words_and_this_oss_number() {
        // Windows, through librqbit's chain (`{e:?}`): its context, then the OS's localised words
        let win = "error writing to file 0 (\"a.mkv\")\n\nCaused by:\n    There is not enough space on the disk. (os error 112)";
        assert_eq!(classify_error(win, true), Why::DiskFull);
        // another language: the number alone
        let de = "error writing to file 0 (\"a.mkv\")\n\nCaused by:\n    Auf dem Datenträger ist nicht genügend Speicherplatz vorhanden. (os error 112)";
        assert_eq!(classify_error(de, true), Why::DiskFull);
        assert_eq!(classify_error("x (os error 39)", true), Why::DiskFull);
        assert_eq!(classify_error("x (os error 1295)", true), Why::DiskFull);
        // Linux, macOS, Android: pwritev through nix
        let nix = "error writing to file 1 (\"b.mkv\")\n\nCaused by:\n    0: error calling pwritev\n    1: ENOSPC: No space left on device";
        assert_eq!(classify_error(nix, false), Why::DiskFull);
        // past 2 GiB on a 32-bit system: std's write
        let std = "error writing to file 0 (\"a\")\n\nCaused by:\n    No space left on device (os error 28)";
        assert_eq!(classify_error(std, false), Why::DiskFull);
        assert_eq!(
            classify_error("EDQUOT: Disk quota exceeded", false),
            Why::DiskFull
        );
        // another OS's number means another thing: Linux's 112 is "host is down"
        assert_eq!(classify_error("x (os error 112)", false), Why::Other);
        assert_eq!(classify_error("x (os error 28)", true), Why::Other);
        // not a full disk
        let denied =
            "error writing to file 0 (\"a\")\n\nCaused by:\n    Access is denied. (os error 5)";
        assert_eq!(classify_error(denied, true), Why::Other);
        assert_eq!(
            classify_error("EACCES: Permission denied", false),
            Why::Other
        );
        assert_eq!(classify_error("", false), Why::Other);
        // the log's copy, without its file names, says the same (`/state`'s err is not changed)
        for (t, w) in [
            (win, true),
            (de, true),
            (nix, false),
            (std, false),
            (denied, true),
        ] {
            let logged = crate::log::no_paths(t);
            assert!(
                !logged.contains(".mkv") && !logged.contains("(\"a\")"),
                "{logged}"
            );
            assert_eq!(classify_error(&logged, w), classify_error(t, w), "{t}");
            assert!(logged.ends_with(t.lines().last().unwrap()), "{logged}");
        }
    }
}
