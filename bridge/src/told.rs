//! What linked Motes give this one, as each said last in its sealed list, and what they ended since: kept for the owner's page
//! until he has read it, in `<data>/told.json`, also over a restart. So a change made while this Mote was off is told once, at
//! its next start. Decisions only: `nudge.rs` asks, keeps the file and tells others.

use crate::{nearby::pid_ok, remotes::MAX_REMOTES};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const FILE: &str = "told.json";
const VERSION: u64 = 1;
/// What can end, as the page and the file name it. The first four stand in `Gives`; "sharing": it gives nothing to anybody for
/// now; "link": it removed this Mote.
const WORDS: [&str; 6] = ["stream", "fetch", "sync", "plugins", "sharing", "link"];
const SHARING: usize = 4;
const LINK: usize = 5;
const MAX_NEWS: usize = MAX_REMOTES * WORDS.len();

/// What a pair is given, as its list says (`"gives"`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Gives {
    /// It may play what is here.
    pub stream: bool,
    /// It may ask for downloads here.
    pub fetch: bool,
    /// Keeping in step is on here.
    pub sync: bool,
    /// It sees which plugins are here.
    pub plugins: bool,
}

impl Gives {
    fn all(self) -> [bool; 4] {
        [self.stream, self.fetch, self.sync, self.plugins]
    }
}

/// Into the sealed list, outside its etag: a short answer (`same`) has it too.
pub fn mark_list(v: &mut Value, gives: Gives) {
    v["gives"] = json!(gives);
}

/// What `list` says of itself: its etag, and what it gives; a Mote from before this says nothing of that.
pub fn read(list: &[u8]) -> (Option<String>, Option<Gives>) {
    #[derive(Deserialize)]
    struct List {
        etag: Option<String>,
        gives: Option<Value>,
    }
    let Ok(l) = serde_json::from_slice::<List>(list) else {
        return (None, None);
    };
    let gives = l.gives.and_then(|g| serde_json::from_value(g).ok());
    (l.etag.filter(|e| crate::remotes::etag_ok(e)), gives)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stands {
    On,
    /// It is there, and its sharing is off.
    Paused,
    /// It does not know this Mote any more.
    Unlinked,
}

/// A Mote that let this one in.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct There {
    /// `Host::id` and `Host::pid`: linked anew it has another pair, and begins again.
    id: String,
    pid: String,
    stands: Stands,
    gives: Option<Gives>,
    /// Since when each of `WORDS` is off, in Unix seconds; 0: it is not, or was never on.
    since: [u64; WORDS.len()],
}

/// Something that ended there and the owner has not read.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct News {
    pub n: u64,
    pub id: String,
    pub what: String,
    /// When this Mote heard of it.
    pub at: u64,
    /// It ended while this Mote was off.
    pub missed: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Book {
    next: u64,
    there: Vec<There>,
    news: Vec<News>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Stored {
    v: u64,
    next: u64,
    there: Vec<There>,
    news: Vec<News>,
}

impl Book {
    pub fn file_bytes(&self) -> Vec<u8> {
        let s = Stored {
            v: VERSION,
            next: self.next,
            there: self.there.clone(),
            news: self.news.clone(),
        };
        serde_json::to_vec_pretty(&s).unwrap_or_default()
    }

    pub fn parse_file(b: &[u8]) -> Result<Book, String> {
        let s: Stored = serde_json::from_slice(b).map_err(|e| e.to_string())?;
        if s.v != VERSION {
            return Err("written by another version".into());
        }
        let id = |x: &str| crate::remotes::id_ok(x);
        let there = s.there.iter().all(|t| id(&t.id) && pid_ok(&t.pid));
        let known = |n: &News| s.there.iter().any(|t| t.id == n.id);
        let news = s.news.iter();
        let fits = |n: &News| known(n) && n.n < s.next && WORDS.contains(&n.what.as_str());
        if !there || !news.clone().all(fits) {
            return Err("bad entry".into());
        }
        if s.there.len() > MAX_REMOTES || news.len() > MAX_NEWS || s.next == u64::MAX {
            return Err("too many entries".into());
        }
        Ok(Book {
            next: s.next,
            there: s.there,
            news: s.news,
        })
    }

    /// Only of the Motes that this one is linked with now: (`Host::id`, `Host::pid`).
    pub fn only(&mut self, hosts: &[(&str, &str)]) {
        let there = |t: &There| hosts.contains(&(t.id.as_str(), t.pid.as_str()));
        self.there.retain(there);
        let left = &self.there;
        self.news.retain(|n| left.iter().any(|t| t.id == n.id));
    }

    fn end(&mut self, id: &str, what: usize, now: u64, missed: bool) {
        self.back(id, what);
        self.news.push(News {
            n: self.next,
            id: id.into(),
            what: WORDS[what].into(),
            at: now,
            missed,
        });
        self.next += 1;
    }

    /// It is on again: what was not read yet is no news any more.
    fn back(&mut self, id: &str, what: usize) {
        self.news.retain(|n| n.id != id || n.what != WORDS[what]);
    }

    /// Its list came. `uses`: of the first four of `WORDS`, what this Mote makes use of; what it does not is noted without a word
    /// to the owner. What a Mote gives when it is first heard is no news either.
    pub fn heard(
        &mut self,
        (id, pid): (&str, &str),
        gives: Option<Gives>,
        uses: [bool; 4],
        (now, missed): (u64, bool),
    ) {
        let at = match self.there.iter().position(|t| t.id == id) {
            Some(i) if self.there[i].pid == pid => i,
            old => {
                if let Some(i) = old {
                    self.there.remove(i);
                    self.news.retain(|n| n.id != id);
                }
                self.there.push(There {
                    id: id.into(),
                    pid: pid.into(),
                    stands: Stands::On,
                    gives: None,
                    since: [0; WORDS.len()],
                });
                self.there.len() - 1
            }
        };
        let mut t = self.there[at].clone();
        t.stands = Stands::On;
        for what in [SHARING, LINK] {
            t.since[what] = 0;
            self.back(id, what);
        }
        if let (Some(was), Some(is)) = (t.gives, gives) {
            let (was, is) = (was.all(), is.all());
            for what in 0..4 {
                match (was[what], is[what]) {
                    (true, false) => {
                        t.since[what] = now;
                        if uses[what] {
                            self.end(id, what, now, missed);
                        }
                    }
                    (_, true) => {
                        t.since[what] = 0;
                        self.back(id, what);
                    }
                    _ => {}
                }
            }
        }
        t.gives = gives.or(t.gives);
        self.there[at] = t;
    }

    /// It gives nothing any more: it paused sharing, or removed this Mote. One that was never heard ends nothing.
    pub fn ended(&mut self, (id, pid): (&str, &str), how: Stands, (now, missed): (u64, bool)) {
        let its = |t: &&mut There| t.id == id && t.pid == pid;
        let Some(t) = self.there.iter_mut().find(its) else {
            return;
        };
        let what = match how {
            Stands::On => return,
            Stands::Paused if t.stands != Stands::On => return,
            Stands::Unlinked if t.stands == Stands::Unlinked => return,
            Stands::Paused => SHARING,
            Stands::Unlinked => LINK,
        };
        t.stands = how;
        t.since[what] = now;
        if what == LINK {
            self.news.retain(|n| n.id != id); // that says it all
        }
        self.end(id, what, now, missed);
    }

    /// The owner has read these. -> was one of them there?
    pub fn seen(&mut self, read: &[u64]) -> bool {
        let before = self.news.len();
        self.news.retain(|n| !read.contains(&n.n));
        self.news.len() != before
    }

    pub fn news(&self) -> &[News] {
        &self.news
    }

    /// How each linked Mote stands, for the page.
    pub fn there_json(&self) -> Value {
        let row = |t: &There| {
            let off = WORDS.iter().zip(t.since).filter(|(_, at)| *at > 0);
            let since: serde_json::Map<String, Value> =
                off.map(|(w, at)| (w.to_string(), at.into())).collect();
            json!({ "id": t.id, "stands": t.stands, "gives": t.gives, "since": since })
        };
        self.there.iter().map(row).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: (&str, &str) = ("0000000a", "p000000a");
    const ALL: Gives = Gives {
        stream: true,
        fetch: true,
        sync: true,
        plugins: true,
    };
    const USED: [bool; 4] = [true; 4];

    fn news(b: &Book) -> Vec<(&str, u64, bool)> {
        let of = |n: &News| {
            (
                WORDS.iter().find(|w| **w == n.what).copied(),
                n.at,
                n.missed,
            )
        };
        b.news()
            .iter()
            .map(of)
            .map(|(w, a, m)| (w.unwrap(), a, m))
            .collect()
    }

    #[test]
    fn what_a_list_says_it_gives_is_read_whole_or_not_at_all() {
        let mut v = json!({ "v": 1, "torrents": [], "etag": "0123456789abcdef" });
        let bytes = |v: &Value| v.to_string().into_bytes();
        let etag = Some("0123456789abcdef".to_string());
        assert_eq!(read(&bytes(&v)), (etag.clone(), None), "from before this");
        mark_list(&mut v, ALL);
        assert_eq!(read(&bytes(&v)), (etag.clone(), Some(ALL)));
        v["gives"]["later"] = json!("more");
        assert_eq!(read(&bytes(&v)).1, Some(ALL), "a newer one says more");
        for bad in [
            json!({ "stream": true, "fetch": true, "sync": true }),
            json!({ "stream": 1, "fetch": true, "sync": true, "plugins": true }),
            json!(true),
            json!(null),
        ] {
            v["gives"] = bad;
            assert_eq!(read(&bytes(&v)), (etag.clone(), None), "{}", v["gives"]);
        }
        v["etag"] = json!("../../x");
        assert_eq!(read(&bytes(&v)).0, None);
        assert_eq!(read(b"[]"), (None, None));
    }

    #[test]
    fn what_ends_there_is_told_once() {
        let mut b = Book::default();
        b.heard(
            A,
            Some(Gives {
                fetch: false,
                ..ALL
            }),
            USED,
            (10, true),
        );
        assert_eq!(news(&b), [], "what is first heard is no news");
        let now = Gives {
            fetch: false,
            sync: false,
            ..ALL
        };
        b.heard(A, Some(now), USED, (20, true));
        assert_eq!(news(&b), [("sync", 20, true)]);
        b.heard(A, Some(now), USED, (30, false));
        assert_eq!(news(&b), [("sync", 20, true)], "nothing changed");
        assert_eq!(b.there_json()[0]["since"], json!({ "sync": 20 }));
        let n = b.news()[0].n;
        assert!(!b.seen(&[n + 1]) && b.seen(&[n]) && !b.seen(&[n]));
        b.heard(A, Some(now), USED, (40, false));
        assert_eq!(news(&b), []);
        // off again is another one
        b.heard(A, Some(ALL), USED, (50, false));
        assert_eq!(b.there_json()[0]["since"], json!({}));
        b.heard(A, Some(now), USED, (60, false));
        assert_eq!(news(&b), [("fetch", 60, false), ("sync", 60, false)]);
        assert!(b.news().iter().all(|x| x.n > n));
        // turned on again before the owner read it: nothing to say
        b.heard(A, Some(ALL), USED, (70, false));
        assert_eq!(news(&b), []);
    }

    #[test]
    fn what_this_mote_does_not_use_is_noted_without_a_word() {
        let mut b = Book::default();
        b.heard(A, Some(ALL), USED, (10, false));
        b.heard(
            A,
            Some(Gives::default()),
            [false, true, false, false],
            (20, false),
        );
        assert_eq!(news(&b), [("fetch", 20, false)]);
        let since = json!({ "stream": 20, "fetch": 20, "sync": 20, "plugins": 20 });
        assert_eq!(b.there_json()[0]["since"], since);
    }

    #[test]
    fn a_mote_that_says_nothing_of_it_ends_nothing() {
        let mut b = Book::default();
        b.heard(A, None, USED, (10, false));
        b.heard(A, Some(Gives::default()), USED, (20, false));
        b.heard(A, Some(ALL), USED, (30, false));
        b.heard(A, None, USED, (40, false)); // an older version again
        assert_eq!(news(&b), []);
        b.heard(A, Some(Gives { sync: false, ..ALL }), USED, (50, false));
        assert_eq!(news(&b), [("sync", 50, false)], "against what it said last");
    }

    #[test]
    fn pausing_and_unlinking_are_told_and_taken_back_when_it_is_there_again() {
        let mut b = Book::default();
        b.ended(A, Stands::Unlinked, (5, false));
        assert_eq!(b, Book::default(), "never heard");
        b.heard(A, Some(ALL), USED, (10, false));
        b.ended(A, Stands::Paused, (20, false));
        b.ended(A, Stands::Paused, (21, false));
        assert_eq!(news(&b), [("sharing", 20, false)]);
        b.heard(A, Some(ALL), USED, (30, false));
        assert_eq!(
            (news(&b), &b.there_json()[0]["stands"]),
            (vec![], &json!("on"))
        );
        b.heard(A, Some(Gives::default()), USED, (40, false));
        b.ended(A, Stands::Unlinked, (50, true));
        b.ended(A, Stands::Unlinked, (51, true));
        b.ended(A, Stands::Paused, (52, true));
        assert_eq!(news(&b), [("link", 50, true)], "that says it all");
        b.ended((A.0, "p000000b"), Stands::Unlinked, (53, true));
        // linked anew
        b.heard((A.0, "p000000b"), Some(ALL), USED, (60, false));
        assert_eq!((news(&b), b.there.len()), (vec![], 1));
        b.ended(A, Stands::Unlinked, (70, false));
        assert_eq!(news(&b), [], "of the link that is gone");
    }

    #[test]
    fn only_linked_motes_are_kept() {
        let mut b = Book::default();
        let other = ("0000000b", "p000000b");
        for x in [A, other] {
            b.heard(x, Some(ALL), USED, (10, false));
            b.ended(x, Stands::Unlinked, (20, false));
        }
        b.only(&[A, (other.0, "p000000c")]);
        assert_eq!((b.there.len(), b.news.len()), (1, 1));
        b.only(&[]);
        assert_eq!((b.there.len(), b.news.len()), (0, 0));
    }

    #[test]
    fn the_file_is_read_back_strictly() {
        let mut b = Book::default();
        b.heard(A, Some(ALL), USED, (10, false));
        b.heard(A, Some(Gives::default()), USED, (20, true));
        assert_eq!(Book::parse_file(&b.file_bytes()).unwrap(), b);
        let good: Value = serde_json::from_slice(&b.file_bytes()).unwrap();
        type Edit = fn(&mut Value);
        let bad: [(&str, Edit); 10] = [
            ("version", |v| v["v"] = json!(2)),
            ("a field more", |v| v["x"] = json!(1)),
            ("a field less", |v| {
                v.as_object_mut().unwrap().remove("next");
            }),
            ("id", |v| v["there"][0]["id"] = json!("../../x")),
            ("pid", |v| v["there"][0]["pid"] = json!("x")),
            ("stands", |v| v["there"][0]["stands"] = json!("maybe")),
            ("what", |v| v["news"][0]["what"] = json!("files")),
            ("of nobody", |v| v["news"][0]["id"] = json!("0000000f")),
            ("its number", |v| v["news"][0]["n"] = json!(99)),
            ("too many", |v| {
                let t = v["there"][0].clone();
                v["there"] = json!(vec![t; MAX_REMOTES + 1]);
            }),
        ];
        for (why, edit) in bad {
            let mut v = good.clone();
            edit(&mut v);
            assert!(Book::parse_file(v.to_string().as_bytes()).is_err(), "{why}");
        }
        assert!(Book::parse_file(b"").is_err());
    }
}
