// A network's own link (`scheme://…`): where something is there, or what it is. Its driver alone reads and writes it, with no gate in
// hand, so nobody is asked by that. Here is what holds for every network: which schemes there may be, the limits on what a link says,
// and that none names an account of this bridge. A link is text of a stranger: no refusal and no line of the log repeats any of it.

use super::driver::Place;
use super::facts::{largest, LinkFacts, Says};
use super::handles::Asker;
use super::layer::{on_disk, Net, No};
use super::rules::{folder_ok, hidden, name_ok, size_ok, source_ok};
use serde_json::{json, Value};
use std::sync::Arc;

pub const LINK_BYTES: usize = 2048;
/// Schemes that mean something else to Mote or to a browser.
const NOT_FOR_A_NETWORK: [&str; 9] = [
    "magnet",
    "http",
    "https",
    "mote",
    "file",
    "data",
    "blob",
    "content",
    "javascript",
];

/// What a link says. A driver may give anything: the layer checks each part.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Linked {
    /// Where it is: a file of a folder, or without a name the folder, which is in the network's own form.
    Where {
        source: String,
        folder: String,
        name: Option<String>,
    },
    /// Which file it is, whoever has it.
    What {
        sum: Vec<u8>,
        size: u64,
        name: String,
    },
}

/// One part of a link: every byte but letters, digits, `-`, `.`, `_` and `~` as `%XX`.
pub fn escape(part: &str) -> String {
    let one = |b: u8| match b {
        b'-' | b'.' | b'_' | b'~' => (b as char).to_string(),
        b if b.is_ascii_alphanumeric() => (b as char).to_string(),
        b => format!("%{b:02X}"),
    };
    part.bytes().map(one).collect()
}

/// The other way round; anything that is no escape stays as it is. `None`: a `%` without two hex digits, or no UTF-8.
pub fn unescape(part: &str) -> Option<String> {
    let mut out = Vec::with_capacity(part.len());
    let mut all = part.bytes();
    while let Some(b) = all.next() {
        out.push(match b {
            b'%' => {
                let mut hex = || (all.next()? as char).to_digit(16);
                (hex()? * 16 + hex()?) as u8
            }
            b => b,
        });
    }
    String::from_utf8(out).ok()
}

fn scheme_ok(s: &str) -> bool {
    let rest =
        |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'+' | b'-' | b'.');
    s.len() <= 16
        && s.starts_with(|c: char| c.is_ascii_lowercase())
        && s.bytes().all(rest)
        && !NOT_FOR_A_NETWORK.contains(&s)
}

/// The links of network `n` among all of them: none when its scheme is not for a network, or an earlier one has it.
fn given(all: &[Option<LinkFacts>], n: usize) -> Option<LinkFacts> {
    let its = all[n].filter(|l| scheme_ok(l.scheme))?;
    let taken = all[..n].iter().flatten().any(|l| l.scheme == its.scheme);
    (!taken).then_some(its)
}

/// Text that could be a link, as its scheme and the rest.
fn split(link: &str) -> Option<(String, &str)> {
    if link.len() > LINK_BYTES || link.chars().any(hidden) {
        return None;
    }
    let (scheme, rest) = link.split_once("://")?;
    let word = |c: char| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.');
    let ok = scheme.starts_with(|c: char| c.is_ascii_alphabetic()) && scheme.chars().all(word);
    ok.then(|| (scheme.to_ascii_lowercase(), rest))
}

impl Net {
    fn links(&self, n: usize) -> Option<LinkFacts> {
        let all: Vec<_> = (0..self.count()).map(|n| self.facts(n).link).collect();
        given(&all, n)
    }

    /// Does all of it pass the limits, as a row of the network has to?
    fn linked_ok(&self, n: usize, says: Says, what: &Linked) -> bool {
        let f = self.facts(n);
        match what {
            Linked::Where {
                source,
                folder,
                name,
            } => {
                let parts = self.slots[n].driver.parts(folder);
                says == Says::Where
                    && source_ok(source, f.name_form.as_ref())
                    && folder_ok(folder, &parts)
                    && name.as_ref().map_or(!parts.is_empty(), |n| name_ok(n))
            }
            Linked::What { sum, size, name } => {
                says == Says::What
                    && (16..=64).contains(&sum.len())
                    && name_ok(name)
                    && size_ok(*size, largest(f.kinds, name))
            }
        }
    }

    /// The link as Mote writes it. `None`: there is none, or it would not say this very thing to who reads it.
    fn as_link(&self, n: usize, what: &Linked) -> Option<String> {
        let l = self.links(n)?;
        if !self.linked_ok(n, l.says, what) {
            return None;
        }
        let driver = &self.slots[n].driver;
        let rest = driver.write_link(what)?;
        let link = format!("{}://{rest}", l.scheme);
        let plain = link.len() <= LINK_BYTES && link.bytes().all(|b| b.is_ascii_graphic());
        (plain && driver.read_link(&rest).as_ref() == Some(what)).then_some(link)
    }

    fn not_ours(&self, n: usize, what: &Linked) -> Result<(), No> {
        match what {
            Linked::Where { source, .. } if self.is_account(n, source)? => Err(No::new(409, "own")),
            _ => Ok(()),
        }
    }

    /// The network a link is of, and what stands behind the scheme.
    fn network_of<'a>(&self, link: &'a str) -> Result<(usize, &'a str), No> {
        let (scheme, rest) = split(link).ok_or(No::new(400, "link"))?;
        let its = |n: &usize| self.links(*n).is_some_and(|l| l.scheme == scheme);
        let n = (0..self.count()).find(its);
        Ok((n.ok_or(No::new(404, "no-driver"))?, rest))
    }

    /// With what it says, and the link as Mote writes it. Nobody is asked and nothing is noted.
    fn read_link(&self, link: &str) -> Result<(usize, Linked, String), No> {
        let bad = No::new(400, "link");
        let (n, rest) = self.network_of(link)?;
        let what = self.slots[n].driver.read_link(rest).ok_or(bad)?;
        let link = self.as_link(n, &what).ok_or(bad)?;
        self.not_ours(n, &what)?;
        Ok((n, what, link))
    }

    fn link_json(&self, n: usize, what: &Linked, link: String) -> Value {
        let (says, folder, from, name) = match what {
            Linked::Where {
                source,
                folder,
                name,
            } => {
                let last = || self.slots[n].driver.parts(folder).pop();
                let called = name.clone().or_else(last);
                (Says::Where, name.is_none(), Some(source), called)
            }
            Linked::What { name, .. } => (Says::What, false, None, Some(name.clone())),
        };
        json!({ "network": self.facts(n).id, "says": says, "folder": folder, "from": from, "name": name, "link": link })
    }

    pub fn link_says(&self, link: &str) -> Result<Value, No> {
        let (n, what, link) = self.read_link(link)?;
        Ok(self.link_json(n, &what, link))
    }

    /// Where a link of a place leads: only there is a list to ask for. The owner pressed on it, so a record that could not be read
    /// before is tried again: whether the link names an account here stands in there.
    pub fn link_place(&self, link: &str) -> Result<(usize, Place, Option<String>), No> {
        let (n, _) = self.network_of(link)?;
        on_disk(|| self.read_late(n));
        match self.read_link(link)? {
            (
                n,
                Linked::Where {
                    source,
                    folder,
                    name,
                },
                _,
            ) => Ok((n, Place::Folder { source, folder }, name)),
            _ => Err(No::new(400, "no-list")),
        }
    }

    /// The folder a link says, as `browse` gives it to the owner's own screen, with the row of its file as `linked`.
    pub async fn browse_link(self: &Arc<Self>, link: &str) -> Result<Value, No> {
        // read anew: the login made at the press may have this very name
        let (n, place, name) = self.link_place(link)?;
        self.browse_at(Asker::default(), n, place, None, Some(name))
            .await
    }

    /// The link of an item's folder, or of one file where it comes from now.
    pub fn link_of(&self, h: &str, i: Option<usize>) -> Result<Value, No> {
        let (net, source, folder, file) = {
            let st = self.st();
            let unknown = No::new(404, "unknown");
            let x = st.items.get(h).ok_or(unknown)?;
            match i {
                None => (x.net.clone(), x.source.clone(), x.folder.clone(), None),
                Some(i) => {
                    let r = x.remote(i).ok_or(unknown)?;
                    let (source, folder) = (r.source.clone(), r.folder.clone());
                    (x.net_of(i).to_string(), source, folder, Some(r))
                }
            }
        };
        let n = self.slot_of(&net).ok_or(No::new(404, "no-driver"))?;
        let none = No::new(409, "no-link");
        let what = match (self.links(n).ok_or(none)?.says, file) {
            // whose name was no UTF-8 has none that a link could say
            (Says::Where, Some(r)) if r.raw.is_some() => return Err(none),
            (Says::Where, r) => Linked::Where {
                source,
                folder,
                name: r.map(|r| r.name),
            },
            (Says::What, Some(r)) => Linked::What {
                sum: r.check.ok_or(none)?.to_vec(),
                size: r.size,
                name: r.name,
            },
            (Says::What, None) => return Err(none),
        };
        self.not_ours(n, &what)?;
        let link = self.as_link(n, &what).ok_or(none)?;
        Ok(self.link_json(n, &what, link))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_part_is_escaped_and_read_back() {
        for (plain, link) in [
            ("aZ09-._~", "aZ09-._~"),
            ("a b/c", "a%20b%2Fc"),
            ("100% #1?&+", "100%25%20%231%3F%26%2B"),
            ("é日", "%C3%A9%E6%97%A5"),
        ] {
            assert_eq!(escape(plain), link);
            assert_eq!(unescape(link).as_deref(), Some(plain));
        }
        // what is not escaped is itself
        assert_eq!(unescape("a b+?#é%c3%a9").as_deref(), Some("a b+?#éé"));
        for bad in ["%", "%2", "a%", "%zz", "%+1", "%é", "%ff", "%C3"] {
            assert_eq!(unescape(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_scheme_is_a_networks_own_and_given_once() {
        for ok in ["example", "a", "x-y.z+1"] {
            assert!(scheme_ok(ok), "{ok}");
        }
        for bad in ["", "1a", "Example", "a b", "a:", "é", "abcdefghijklmnopq"] {
            assert!(!scheme_ok(bad), "{bad}");
        }
        assert!(!NOT_FOR_A_NETWORK.iter().any(|s| scheme_ok(s)));
        let l = |scheme| {
            Some(LinkFacts {
                scheme,
                says: Says::Where,
            })
        };
        let all = [l("one"), None, l("one"), l("https"), l("two")];
        let got = |n| given(&all, n).map(|l| l.scheme);
        assert_eq!(
            [0, 1, 2, 3, 4].map(got),
            [Some("one"), None, None, None, Some("two")]
        );
    }

    /// A driver whose scheme were refused would have no links, and nobody would see why.
    #[tokio::test]
    async fn every_network_that_is_built_in_has_its_scheme() {
        let slots = super::super::slots().await;
        let all: Vec<_> = slots.iter().map(|s| s.driver.facts().link).collect();
        for n in 0..all.len() {
            assert_eq!(given(&all, n), all[n]);
        }
    }

    #[test]
    fn what_could_be_a_link() {
        let got = split("ExAmple://a b/c://d");
        assert_eq!(got, Some(("example".into(), "a b/c://d")));
        let full = format!("x://{}", "a".repeat(LINK_BYTES - 4));
        assert!(split(&full).is_some() && split(&format!("{full}a")).is_none());
        for bad in [
            "",
            "example",
            "example:/a/b",
            "://a/b",
            "1x://a/b",
            " example://a/b",
            "ex ample://a/b",
            "é://a/b",
            "example://a/b\n",
            "example://a/\0b",
            "example://a/\u{202e}b",
        ] {
            assert_eq!(split(bad), None, "{bad:?}");
        }
    }
}
