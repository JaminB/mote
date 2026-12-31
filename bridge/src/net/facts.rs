// What a network is, as its driver states it: the only source of every sentence about risk (`GET /net/drivers`). Fixed in the
// driver's code, the same for every owner. And the one table of what may be fetched.

use serde::Serialize;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Can {
    Search,
    Browse,
    Share,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Music,
    Film,
    Book,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Sources {
    Persons,
    Servers,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
#[allow(dead_code)] // all the page knows; the drivers here need not say each
pub enum AccountKind {
    None,
    UserPass,
    UrlUserPass,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
#[allow(dead_code)]
pub enum MadeUp {
    Allowed,
    Unsaid,
    Against,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Chars {
    /// Printable ASCII.
    Ascii,
    /// Letters, digits, `_`, `-`, `.`.
    Word,
    Any,
}

#[derive(Clone, Copy, Debug, Serialize)]
pub struct NameForm {
    pub min: usize,
    pub max: usize,
    pub chars: Chars,
}

/// What a link of the network says: where something is there, or which file it is, whoever has it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Says {
    Where,
    What,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct LinkFacts {
    /// Before `://`, in lower case. `link.rs` says which there may be.
    pub scheme: &'static str,
    pub says: Says,
}

#[derive(Clone, Copy, Debug, Serialize)]
pub struct Seen {
    pub operator: &'static [&'static str],
    pub others: &'static [&'static str],
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub searches_a_minute: Option<u32>,
    /// Seconds a search waits for answers.
    pub collect: Option<u32>,
    pub sign_ins_a_day: Option<u32>,
    pub same_address: Option<u32>,
}

#[derive(Clone, Copy, Debug, Serialize)]
pub struct TalkFacts {
    pub direct: bool,
    pub rooms: bool,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Facts {
    pub id: &'static str,
    pub name: &'static str,
    pub rules: Option<&'static str>,
    pub foreign: bool,
    pub can: &'static [Can],
    pub kinds: &'static [Kind],
    pub shares: &'static [Kind],
    pub sources: Sources,
    pub account: AccountKind,
    pub first_sign_in_makes_account: bool,
    /// Nobody is asked to sign in: the bridge makes a name at the owner's first press for it (`first.rs`).
    pub makes_name: bool,
    pub password_reset: bool,
    pub one_place: bool,
    pub one_answer: bool,
    pub lists: bool,
    pub name_form: Option<NameForm>,
    pub unused_name_days: Option<u32>,
    pub made_up_names: MadeUp,
    /// May a new made-up name at each start of the bridge be offered there? Each one leaves an account behind.
    pub new_each_start: bool,
    pub clear_login: bool,
    pub clear_data: bool,
    pub checks: bool,
    pub line: bool,
    /// A file arrives from its start to its end only.
    pub ordered: bool,
    pub list_seen: bool,
    pub sharers_first: bool,
    pub seen: Seen,
    pub limits: Limits,
    /// The network's own links, when it has some (`Driver::read_link`).
    pub link: Option<LinkFacts>,
    /// The only names the driver dials by itself.
    pub hosts: &'static [&'static str],
    pub talk: TalkFacts,
    /// What a source wrote about himself can be asked for (`Driver::about`).
    pub profile: bool,
    /// People can write to the owner there (`Said::Wrote`). Shown, and never answered.
    pub messages: bool,
}

impl Facts {
    pub fn can(&self, c: Can) -> bool {
        self.can.contains(&c)
    }
    /// Can the bridge make a name there by itself?
    pub fn makes(&self) -> bool {
        self.makes_name && self.name_form.is_some() && super::account::Kind::Kept.fits(self)
    }
}

const MIB: u64 = 1024 * 1024;
const GIB: u64 = 1024 * MIB;
const PICTURES: (&[&str], u64) = (&["jpg", "jpeg", "png", "webp"], 20 * MIB);
/// The largest file of any kind: also for a row whose ending is of no kind, which is shown and never fetched.
pub const LARGEST: u64 = 64 * GIB;

/// A kind's endings, and how large a file with one may be.
fn table(k: Kind) -> &'static [(&'static [&'static str], u64)] {
    match k {
        Kind::Music => &[
            (
                &[
                    "mp3", "flac", "ogg", "opus", "m4a", "aac", "wav", "aiff", "aif", "ape", "wv",
                    "alac", "wma", "mpc",
                ],
                2 * GIB,
            ),
            PICTURES,
        ],
        Kind::Film => &[
            (&["mp4", "m4v", "mkv", "webm", "avi", "mov"], LARGEST),
            (&["srt", "vtt", "ass"], 4 * MIB),
            PICTURES,
        ],
        Kind::Book => &[
            (&["m4b", "mp3", "m4a", "flac", "ogg", "opus"], 4 * GIB),
            (&["epub", "pdf"], 512 * MIB),
            PICTURES,
        ],
    }
}

/// The ending of a name: lower case, at most 8 letters and digits, else empty.
pub fn ending(name: &str) -> String {
    match name.rsplit_once('.') {
        Some((stem, e))
            if !stem.is_empty()
                && (1..=8).contains(&e.len())
                && e.bytes().all(|b| b.is_ascii_alphanumeric()) =>
        {
            e.to_ascii_lowercase()
        }
        _ => String::new(),
    }
}

/// How large may a file with this name be on a network of these kinds? `None`: it is not fetched at all.
pub fn largest(kinds: &[Kind], name: &str) -> Option<u64> {
    let e = ending(name);
    kinds
        .iter()
        .flat_map(|k| table(*k))
        .filter(|(all, _)| all.contains(&e.as_str()))
        .map(|(_, most)| *most)
        .max()
}

/// A song by its ending.
pub fn music(name: &str) -> bool {
    table(Kind::Music)[0].0.contains(&ending(name).as_str())
}

/// A sound file by its ending, of whatever kind.
pub fn sound(name: &str) -> bool {
    let e = ending(name);
    table(Kind::Music)[0].0.contains(&e.as_str()) || table(Kind::Book)[0].0.contains(&e.as_str())
}

/// May a file with the one name take the place of one with the other? Both sound, or both of one row of the table.
pub fn alike(a: &str, b: &str) -> bool {
    let (x, y) = (ending(a), ending(b));
    let both = |all: &[&str]| all.contains(&x.as_str()) && all.contains(&y.as_str());
    let rows = [Kind::Music, Kind::Film, Kind::Book];
    sound(a) && sound(b) || rows.iter().flat_map(|k| table(*k)).any(|r| both(r.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_ending_is_plain_and_short() {
        for (n, e) in [
            ("a.FLAC", "flac"),
            ("a.b.mp3", "mp3"),
            ("a", ""),
            (".mp3", ""),
            ("a.", ""),
            ("a.toolongext", ""),
            ("a.m p", ""),
            ("a.é", ""),
        ] {
            assert_eq!(ending(n), e, "{n}");
        }
    }

    #[test]
    fn each_kind_has_its_endings_and_sizes() {
        use Kind::*;
        for (k, n, most) in [
            (Music, "a.flac", Some(2 * GIB)),
            (Music, "a.jpg", Some(20 * MIB)),
            (Music, "a.m4b", None),
            (Music, "a.mkv", None),
            (Film, "a.mkv", Some(64 * GIB)),
            (Film, "a.srt", Some(4 * MIB)),
            (Film, "a.mp3", None),
            (Book, "a.m4b", Some(4 * GIB)),
            (Book, "a.epub", Some(512 * MIB)),
            (Book, "a.srt", None),
        ] {
            assert_eq!(largest(&[k], n), most, "{k:?} {n}");
            for bad in ["a.exe", "a.zip", "a", "a.html", "a.svg", "a.lnk"] {
                assert_eq!(largest(&[k], bad), None, "{bad}");
            }
        }
        // of several kinds the largest
        assert_eq!(largest(&[Music, Book], "a.mp3"), Some(4 * GIB));
        for (a, b) in [
            ("a.flac", "b.MP3"),
            ("a.m4b", "b.wv"),
            ("a.jpg", "b.png"),
            ("a.mkv", "b.mp4"),
        ] {
            assert!(alike(a, b), "{a} {b}");
        }
        for (a, b) in [
            ("a.flac", "b.jpg"),
            ("a.mkv", "b.mp3"),
            ("a.mkv", "b.srt"),
            ("a", "b"),
            ("a.exe", "b.exe"),
        ] {
            assert!(!alike(a, b), "{a} {b}");
        }
        assert!(music("a.WV") && !music("a.m4b") && !music("a.jpg") && !music("a"));
        assert!(sound("a.m4b") && sound("a.wv") && !sound("a.jpg") && !sound("a.mp4"));
    }
}
