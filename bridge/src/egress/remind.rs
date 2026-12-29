// When the page may remind of a VPN or a proxy: since when the owner has been left alone, and how often he has answered.
// Pure: no file, no clock. The page has the rules (how long it waits, and when it does not remind at all); this keeps
// what it reckons with. Nothing in here ever stops a torrent.

use serde_json::{json, Value};

const VERSION: u64 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Times {
    /// The last choice, the last answer, or the first start that knew of this. Unix seconds.
    pub at: u64,
    /// Reminders answered since the last choice.
    pub n: u32,
    /// The owner wants none.
    pub never: bool,
}

/// What stands in the file, and whether it is to be written anew. `None`: there is no file.
pub fn read(bytes: Option<&[u8]>, now: u64) -> (Times, bool) {
    let Some(b) = bytes else {
        let t = Times {
            at: now,
            n: 0,
            never: false,
        };
        return (t, true);
    };
    let v: Value = serde_json::from_slice(b).unwrap_or_default();
    if let Some(t) = times(&v) {
        return mend(t, now);
    }
    // version 1 had no time, only that the advice was answered. A newer bridge's stays as it is
    let newer = v["v"].as_u64().is_some_and(|v| v > VERSION);
    (answered_now(now), !newer)
}

/// For whatever cannot be read: rather a month too late than each day.
pub fn answered_now(now: u64) -> Times {
    Times {
        at: now,
        n: 1,
        never: false,
    }
}

fn times(v: &Value) -> Option<Times> {
    let o = v.as_object().filter(|o| o.len() == 4)?;
    if o.get("v")?.as_u64()? != VERSION {
        return None;
    }
    Some(Times {
        at: o.get("at")?.as_u64()?,
        n: o.get("n")?.as_u64()?.try_into().ok()?,
        never: o.get("never")?.as_bool()?,
    })
}

pub fn bytes(t: &Times) -> Vec<u8> {
    json!({ "v": VERSION, "at": t.at, "n": t.n, "never": t.never })
        .to_string()
        .into_bytes()
}

/// A clock that was set back would else make the wait as long as it was wrong. `true`: changed.
pub fn mend(t: Times, now: u64) -> (Times, bool) {
    let at = t.at.min(now);
    (Times { at, ..t }, at != t.at)
}

pub fn answered(t: Times, now: u64) -> Times {
    Times {
        at: now,
        n: t.n.saturating_add(1),
        ..t
    }
}

/// A choice does not take back "never".
pub fn chose(t: Times, now: u64) -> Times {
    Times { at: now, n: 0, ..t }
}

pub fn never(t: Times, now: u64) -> Times {
    Times {
        never: true,
        ..answered(t, now)
    }
}

/// The wait begins anew.
pub fn again(t: Times, now: u64) -> Times {
    Times {
        at: now,
        never: false,
        ..t
    }
}

/// For the page: how long ago, never when.
pub fn to_json(t: &Times, now: u64) -> Value {
    json!({ "age": now.saturating_sub(t.at), "n": t.n, "never": t.never })
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_800_000_000;

    fn t(at: u64, n: u32, never: bool) -> Times {
        Times { at, n, never }
    }

    #[test]
    fn an_update_starts_the_week_now() {
        assert_eq!(read(None, NOW), (t(NOW, 0, false), true));
    }

    #[test]
    fn v1_reads_as_answered_now() {
        assert_eq!(
            read(Some(br#"{"v":1,"told":true}"#), NOW),
            (t(NOW, 1, false), true)
        );
    }

    #[test]
    fn what_was_written_is_read_back() {
        for x in [t(NOW, 0, false), t(NOW - 5, 7, true), t(0, u32::MAX, false)] {
            assert_eq!(read(Some(&bytes(&x)), NOW), (x, false));
        }
    }

    #[test]
    fn a_clock_set_back_is_mended_and_written() {
        let late = bytes(&t(NOW + 1, 3, true));
        assert_eq!(read(Some(&late), NOW), (t(NOW, 3, true), true));
        assert_eq!(mend(t(NOW, 3, true), NOW), (t(NOW, 3, true), false));
        // before that is written the page gets no age that is none
        assert_eq!(to_json(&t(NOW + 9, 0, false), NOW)["age"], 0);
        assert_eq!(to_json(&t(NOW - 9, 0, false), NOW)["age"], 9);
    }

    #[test]
    fn unreadable_is_as_answered_now() {
        for b in [
            "",
            "{}",
            "[]",
            "null",
            r#"{"v":1,"told":false}"#,
            r#"{"v":2,"at":1,"n":0}"#,
            r#"{"v":2,"at":-1,"n":0,"never":false}"#,
            r#"{"v":2,"at":1,"n":4294967296,"never":false}"#,
            r#"{"v":2,"at":1,"n":0,"never":0}"#,
            r#"{"v":2,"at":1,"n":0,"never":false,"x":1}"#,
            r#"{"v":0,"at":1,"n":0,"never":false}"#,
        ] {
            let got = read(Some(b.as_bytes()), NOW);
            assert_eq!(got, (answered_now(NOW), true), "{b}");
        }
        let newer = br#"{"v":3,"at":1,"n":0,"never":true}"#;
        assert_eq!(read(Some(newer), NOW), (answered_now(NOW), false));
    }

    #[test]
    fn never_and_again() {
        let x = t(5, 2, false);
        assert_eq!(answered(x, NOW), t(NOW, 3, false));
        assert_eq!(answered(t(5, u32::MAX, false), NOW).n, u32::MAX);
        let no = never(x, NOW);
        assert_eq!(no, t(NOW, 3, true));
        assert_eq!(chose(no, NOW + 1), t(NOW + 1, 0, true));
        assert_eq!(answered(no, NOW + 1), t(NOW + 1, 4, true));
        assert_eq!(again(no, NOW + 2), t(NOW + 2, 3, false));
        assert_eq!(chose(x, NOW), t(NOW, 0, false));
    }
}
