// What a source wrote: about himself, and to the owner. Strangers' text, held in memory alone and never written to a disk or a
// line of the log. Everything is cut to a size here, so that no driver can forget it.

use super::rules::hidden;
use serde::Serialize;

/// Characters of one message and of a profile, and the lines of either.
pub const MESSAGE_CHARS: usize = 1_000;
pub const ABOUT_CHARS: usize = 4_000;
const LINES: usize = 60;
/// Messages of one person, people who wrote, and messages in all; people who are hidden.
const OF_ONE: usize = 20;
const PEOPLE: usize = 100;
const IN_ALL: usize = 300;
const HIDDEN: usize = 1_000;

/// Plain text of at most `most` characters: no control character and nothing that turns the text round, only the line breaks, at
/// most one empty line in a row. -> and whether something was left off the end
pub fn clean(text: &str, most: usize) -> (String, bool) {
    let mut out = String::new();
    let (mut n, mut lines, mut breaks, mut space) = (0, 1, 0, false);
    let mut chars = text.chars();
    for c in &mut chars {
        match c {
            '\n' => {
                breaks += 1;
                space = false;
                continue;
            }
            ' ' | '\t' => {
                space = true;
                continue;
            }
            // the joiners that make one picture of several are no harm
            '\u{200c}' | '\u{200d}' | '\u{fe0f}' => {}
            c if hidden(c) => continue,
            _ => {}
        }
        let gap = match (out.is_empty(), breaks) {
            (true, _) => "",
            (false, 0) if space => " ",
            (false, 0) => "",
            (false, 1) => "\n",
            (false, _) => "\n\n",
        };
        let more = gap.matches('\n').count();
        if n + gap.len() >= most || lines + more > LINES {
            return (out, true);
        }
        out.push_str(gap);
        out.push(c);
        (n, lines, breaks, space) = (n + gap.len() + 1, lines + more, 0, false);
    }
    (out, false)
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Note {
    pub text: String,
    /// It was longer.
    pub cut: bool,
    /// Unix seconds.
    pub at: u64,
}

struct From {
    source: String,
    notes: Vec<Note>,
    /// When the last one came, by count.
    last: u64,
}

/// What came to one account of one network, in this run.
#[derive(Default)]
pub struct Notes {
    /// The name it was written to.
    owner: String,
    from: Vec<From>,
    hidden: Vec<String>,
    /// Another one with each change.
    serial: u64,
}

impl Notes {
    /// Signed in as this. What was written to another name goes.
    pub fn owner(&mut self, me: &str) {
        if self.owner != me {
            self.clear();
            self.owner = me.into();
        }
    }

    /// All that came goes. Who is hidden stays so.
    pub fn clear(&mut self) {
        if !self.from.is_empty() {
            self.from.clear();
            self.serial += 1;
        }
    }

    pub fn serial(&self) -> u64 {
        self.serial
    }

    pub fn is_hidden(&self, source: &str) -> bool {
        self.hidden.iter().any(|h| h == source)
    }

    /// `at`: what the network says, when that can be; else `now`.
    pub fn add(&mut self, source: &str, text: &str, at: Option<u64>, now: u64) {
        let (text, cut) = clean(text, MESSAGE_CHARS);
        if text.is_empty() || self.is_hidden(source) {
            return;
        }
        let at = at.filter(|t| (1..=now + 86_400).contains(t)).unwrap_or(now);
        let i = match self.from.iter().position(|f| f.source == source) {
            Some(i) => i,
            None => {
                if self.from.len() >= PEOPLE {
                    // the one who has been quiet longest
                    let old = (0..self.from.len()).min_by_key(|i| self.from[*i].last);
                    old.map(|i| self.from.remove(i));
                }
                self.from.push(From {
                    source: source.into(),
                    notes: Vec::new(),
                    last: 0,
                });
                self.from.len() - 1
            }
        };
        let note = Note { text, cut, at };
        // one that the network sends once more
        if self.from[i].notes.contains(&note) {
            return;
        }
        self.serial += 1;
        self.from[i].last = self.serial;
        self.from[i].notes.push(note);
        if self.from[i].notes.len() > OF_ONE {
            self.from[i].notes.remove(0);
        }
        while self.from.iter().map(|f| f.notes.len()).sum::<usize>() > IN_ALL {
            // of whoever wrote most, so that many words of one never push out the one word of another
            let most = (0..self.from.len()).max_by_key(|i| {
                let f = &self.from[*i];
                (f.notes.len(), u64::MAX - f.last)
            });
            let Some(most) = most else { break };
            self.from[most].notes.remove(0);
            if self.from[most].notes.is_empty() {
                self.from.remove(most);
            }
        }
    }

    pub fn of(&self, source: &str) -> &[Note] {
        let f = self.from.iter().find(|f| f.source == source);
        f.map_or(&[], |f| &f.notes)
    }

    pub fn writers(&self) -> impl Iterator<Item = &str> {
        self.from.iter().map(|f| f.source.as_str())
    }

    pub fn hidden(&self) -> impl Iterator<Item = &str> {
        self.hidden.iter().map(String::as_str)
    }

    /// Nothing of him is kept or taken until the bridge ends. false: as many are hidden as can be, and he is not.
    pub fn hide(&mut self, source: &str) -> bool {
        if self.is_hidden(source) {
            return true;
        }
        // one who was hidden stays so: no other takes his place
        if self.hidden.len() >= HIDDEN {
            return false;
        }
        self.hidden.push(source.into());
        self.from.retain(|f| f.source != source);
        self.serial += 1;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_is_plain_and_short() {
        for (was, is) in [
            ("hello there", "hello there"),
            ("  a \t  b  ", "a b"),
            ("a\r\nb\r\n\r\n\r\n\r\nc\n\n", "a\nb\n\nc"),
            ("a\u{0}\u{1b}[31m\u{7f}b", "a[31mb"),
            ("\u{202e}txt.exe\u{2066}\u{feff}", "txt.exe"),
            (
                "<a href=x>y</a> http://example.org/",
                "<a href=x>y</a> http://example.org/",
            ),
            ("👩\u{200d}🎤", "👩\u{200d}🎤"),
            (" \n\t\u{0}", ""),
        ] {
            assert_eq!(clean(was, 100), (is.into(), false), "{was:?}");
        }
        assert_eq!(clean("abcd", 4), ("abcd".into(), false));
        assert_eq!(clean("abcde", 4), ("abcd".into(), true));
        assert_eq!(clean("éééé é", 4), ("éééé".into(), true));
        // the break counts, and is never the last thing
        assert_eq!(clean("abc\nd", 4), ("abc".into(), true));
        let many = "a\n".repeat(LINES + 5);
        let (t, cut) = clean(&many, ABOUT_CHARS);
        assert!(cut && t.lines().count() == LINES);
    }

    fn texts(n: &Notes, who: &str) -> Vec<String> {
        n.of(who).iter().map(|n| n.text.clone()).collect()
    }

    #[test]
    fn so_many_of_one_person_and_the_newest_stay() {
        let mut n = Notes::default();
        for i in 0..OF_ONE + 3 {
            n.add("one", &format!("m{i}"), None, 100);
        }
        assert_eq!(n.of("one").len(), OF_ONE);
        assert_eq!(texts(&n, "one")[0], "m3");
        let was = n.serial();
        n.add("one", "m9", None, 100);
        n.add("one", "\u{0} ", None, 100);
        assert_eq!(n.serial(), was, "once more, and nothing");
        assert!(n.of("two").is_empty());
    }

    #[test]
    fn so_many_people_and_so_many_in_all() {
        let mut n = Notes::default();
        n.add("quiet", "please share something too", None, 1);
        for who in 0..PEOPLE / 2 {
            for i in 0..OF_ONE {
                n.add(&format!("loud{who}"), &format!("m{i}"), None, 1);
            }
        }
        assert_eq!(n.from.iter().map(|f| f.notes.len()).sum::<usize>(), IN_ALL);
        assert_eq!(n.of("quiet").len(), 1, "one word is not pushed out");
        for who in 0..PEOPLE {
            n.add(&format!("new{who}"), "x", None, 1);
        }
        assert!(n.from.len() == PEOPLE && n.of("quiet").is_empty());
        assert_eq!(n.of(&format!("new{}", PEOPLE - 1)).len(), 1);
    }

    #[test]
    fn a_time_that_cannot_be_is_now() {
        let mut n = Notes::default();
        for (i, at) in [Some(50), Some(0), Some(u64::MAX), None]
            .into_iter()
            .enumerate()
        {
            n.add("one", &i.to_string(), at, 100);
        }
        let times: Vec<u64> = n.of("one").iter().map(|n| n.at).collect();
        assert_eq!(times, [50, 100, 100, 100]);
    }

    #[test]
    fn who_is_hidden_is_gone_and_another_name_has_nothing() {
        let mut n = Notes::default();
        n.owner("me");
        n.add("one", "a", None, 1);
        n.add("two", "b", None, 1);
        n.hide("one");
        n.add("one", "c", None, 1);
        assert!(n.of("one").is_empty() && n.is_hidden("one") && !n.is_hidden("two"));
        assert_eq!(n.writers().collect::<Vec<_>>(), ["two"]);
        n.owner("me");
        assert_eq!(n.of("two").len(), 1);
        n.owner("somebody else");
        assert!(n.of("two").is_empty() && n.is_hidden("one"));
        for i in 1..HIDDEN {
            assert!(n.hide(&i.to_string()));
        }
        assert!(!n.hide("one too many") && !n.is_hidden("one too many"));
        assert!(n.hide("one") && n.is_hidden("one"));
        assert_eq!(n.hidden().count(), HIDDEN);
    }
}
