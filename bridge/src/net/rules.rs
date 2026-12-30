// The limits on what a stranger sends. Held here, in the layer, so that no driver can forget one.

use super::facts::{Chars, NameForm, LARGEST};

pub const NAME_BYTES: usize = 255;
pub const PATH_PARTS: usize = 16;
pub const PATH_BYTES: usize = 1024;
pub const RAW_BYTES: usize = 1024;
pub const SOURCE_CHARS: usize = 64;
pub const FOLDER_FILES: usize = 2_000;

/// Characters that nobody sees or that turn the text round. Names with one are not shown, so they are not taken.
pub(super) fn hidden(c: char) -> bool {
    c.is_control()
        || matches!(c,
            '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}' | '\u{1160}' | '\u{17b4}' | '\u{17b5}'
            | '\u{180b}'..='\u{180f}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
            | '\u{2060}'..='\u{206f}' | '\u{3164}' | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{ffa0}'
            | '\u{fff0}'..='\u{fffb}' | '\u{1d173}'..='\u{1d17a}' | '\u{e0000}'..='\u{e0fff}')
}

/// One part of a path, or a file's name.
pub fn name_ok(n: &str) -> bool {
    !n.trim().is_empty()
        && n.len() <= NAME_BYTES
        && n != "."
        && n != ".."
        && !n.chars().any(|c| hidden(c) || matches!(c, '/' | '\\'))
}

/// A folder in the network's own form, and its parts as the driver splits it.
pub fn folder_ok(folder: &str, parts: &[String]) -> bool {
    folder.len() <= PATH_BYTES
        && !folder.chars().any(hidden)
        && parts.len() <= PATH_PARTS
        && parts.iter().all(|p| name_ok(p))
}

pub fn size_ok(size: u64, most: Option<u64>) -> bool {
    (1..=most.unwrap_or(LARGEST)).contains(&size)
}

pub fn source_ok(s: &str, form: Option<&NameForm>) -> bool {
    let n = s.chars().count();
    let (min, max) = form.map_or((1, SOURCE_CHARS), |f| {
        (f.min.max(1), f.max.min(SOURCE_CHARS))
    });
    let fits = |c: char| match form.map(|f| f.chars) {
        Some(Chars::Ascii) => c == ' ' || c.is_ascii_graphic(),
        Some(Chars::Word) => c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'),
        _ => !hidden(c),
    };
    (min..=max).contains(&n) && !s.trim().is_empty() && s.chars().all(fits)
}

/// The words of a search: 2 to 120 characters, something to look for, nothing hidden.
pub fn query_ok(q: &str) -> bool {
    (2..=120).contains(&q.chars().count())
        && q.trim() == q
        && q.chars().any(char::is_alphanumeric)
        && !q.chars().any(|c| hidden(c) || c == '\u{2800}')
}

/// What the other side says about the sound. A number that cannot be is none.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize)]
pub struct Audio {
    pub bitrate: Option<u32>,
    pub vbr: Option<bool>,
    pub duration: Option<u32>,
    pub rate: Option<u32>,
    pub depth: Option<u32>,
}

impl Audio {
    pub fn clean(self) -> Audio {
        let most = |v: Option<u32>, m: u32| v.filter(|n| *n <= m);
        Audio {
            bitrate: most(self.bitrate, 100_000),
            vbr: self.vbr,
            duration: most(self.duration, 86_400),
            rate: most(self.rate, 768_000),
            depth: most(self.depth, 64),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names() {
        let long = "é".repeat(127);
        for ok in [
            "01 Example Song.flac",
            "Ünïcödé",
            "日本",
            "a.b",
            "...",
            &long,
        ] {
            assert!(name_ok(ok), "{ok}");
        }
        let long = "é".repeat(128);
        for bad in [
            "",
            " ",
            ".",
            "..",
            "a/b",
            "a\\b",
            "a\0",
            "a\n",
            "a\u{202e}b",
            "a\u{200b}",
            "a\u{fe0f}",
            "a\u{e0101}",
            "\u{3164}",
            &long,
        ] {
            assert!(!name_ok(bad), "{bad:?}");
        }
    }

    #[test]
    fn folders() {
        let parts = |n: usize| vec!["a".to_string(); n];
        assert!(folder_ok("a\\b", &parts(2)) && folder_ok("", &[]));
        assert!(folder_ok("x", &parts(16)) && !folder_ok("x", &parts(17)));
        assert!(folder_ok(&"x".repeat(1024), &parts(1)));
        assert!(!folder_ok(&"x".repeat(1025), &parts(1)));
        assert!(!folder_ok("a\\..", &["a".into(), "..".into()]));
        assert!(!folder_ok("a\n", &parts(1)));
    }

    #[test]
    fn sizes() {
        assert!(size_ok(1, Some(5)) && size_ok(5, Some(5)) && size_ok(LARGEST, None));
        assert!(!size_ok(0, Some(5)) && !size_ok(6, Some(5)) && !size_ok(LARGEST + 1, None));
    }

    #[test]
    fn sources_fit_the_networks_form() {
        let f = |min, max, chars| NameForm { min, max, chars };
        let ascii = f(1, 30, Chars::Ascii);
        assert!(source_ok("example-person", Some(&ascii)) && source_ok("a b", Some(&ascii)));
        for bad in ["", " ", "é", "a\n", &"x".repeat(31)] {
            assert!(!source_ok(bad, Some(&ascii)), "{bad:?}");
        }
        assert!(!source_ok("a b", Some(&f(1, 30, Chars::Word))));
        assert!(source_ok("a_b-c.d", Some(&f(1, 30, Chars::Word))));
        assert!(!source_ok("ab", Some(&f(3, 30, Chars::Any))));
        // never more than 64, whatever the form says
        assert!(source_ok(&"x".repeat(64), None) && !source_ok(&"x".repeat(65), None));
        assert!(!source_ok(&"x".repeat(65), Some(&f(1, 90, Chars::Any))));
        assert!(!source_ok("a\u{202e}", None));
    }

    #[test]
    fn queries() {
        assert!(query_ok("ab") && query_ok(&"x".repeat(120)) && query_ok("日本"));
        for bad in [
            "a",
            " ab",
            "ab ",
            "--",
            "a\u{2800}b",
            "a\u{34f}b",
            "a\nb",
            &"x".repeat(121),
        ] {
            assert!(!query_ok(bad), "{bad:?}");
        }
    }

    #[test]
    fn sound_numbers_that_cannot_be_are_none() {
        let good = Audio {
            bitrate: Some(100_000),
            vbr: Some(true),
            duration: Some(86_400),
            rate: Some(768_000),
            depth: Some(64),
        };
        assert_eq!(good.clean(), good);
        let bad = Audio {
            bitrate: Some(100_001),
            vbr: Some(true),
            duration: Some(86_401),
            rate: Some(768_001),
            depth: Some(65),
        };
        let none = Audio {
            vbr: Some(true),
            ..Audio::default()
        };
        assert_eq!(bad.clean(), none);
    }
}
