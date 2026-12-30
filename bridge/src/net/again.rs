// Is a row another copy of a song that is wanted? Pure: over what a row says, which is a stranger's word, and what the page said of the
// song. When it is not sure, it is no copy: the wrong song behind a name is worse than none.

use super::facts::{ending, sound};
use super::rules::{hidden, Audio};
use super::Remote;
use serde_json::{json, Value};

const TEXT: usize = 200;
/// Seconds between two lengths of one song.
const NEAR: u32 = 2;

/// The song, as the page knows it from its tags. Only out of a request that a press of the owner made, never out of a document.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Want {
    pub artist: String,
    pub title: String,
    pub album: Option<String>,
    pub no: Option<u32>,
    /// Seconds.
    pub duration: Option<u32>,
    /// This quality or a better one.
    pub q: Quality,
}

/// As `js/copies.js` has it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Quality {
    Low,
    Good,
    High,
    Full,
}

const QUALITIES: [(Quality, &str); 4] = [
    (Quality::Low, "low"),
    (Quality::Good, "good"),
    (Quality::High, "high"),
    (Quality::Full, "full"),
];

/// How a row fits, the best last.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Fit {
    No,
    /// The song, in a quality below the wanted one: only the owner takes it.
    Lesser,
    Song,
    /// The song, and as many bytes as the file had: most likely that very file.
    Size,
    /// The network's check value says that it is the same file.
    Same,
}

impl Fit {
    pub fn word(self) -> Option<&'static str> {
        match self {
            Fit::No => None,
            Fit::Lesser => Some("lesser"),
            Fit::Song => Some("song"),
            Fit::Size => Some("size"),
            Fit::Same => Some("same"),
        }
    }
}

/// The same bytes for certain, so that what is here of the one goes on with the other.
pub fn same_bytes(a: &Remote, b: &Remote) -> bool {
    a.check.is_some() && a.check == b.check && a.size == b.size
}

impl Want {
    /// Exactly these keys, and words that something can be told by.
    pub fn parse(v: &Value) -> Option<Want> {
        const KEYS: [&str; 6] = ["artist", "title", "album", "no", "duration", "q"];
        let o = v
            .as_object()
            .filter(|o| o.keys().all(|k| KEYS.contains(&k.as_str())))?;
        let text = |v: &Value| {
            let s = v.as_str()?;
            let ok = s.chars().count() <= TEXT && !s.chars().any(hidden);
            ok.then(|| s.trim().to_string())
        };
        // not said, or `null`
        let has = |k: &str| o.get(k).filter(|v| !v.is_null());
        let number = |k: &str, most: u32| match has(k) {
            None => Some(None),
            Some(v) => {
                let n = u32::try_from(v.as_u64()?).ok()?;
                (n <= most).then_some(Some(n).filter(|n| *n > 0))
            }
        };
        let q = o.get("q")?.as_str()?;
        let w = Want {
            artist: text(o.get("artist")?)?,
            title: text(o.get("title")?)?,
            album: match has("album") {
                None => None,
                Some(v) => Some(text(v)?).filter(|a| !a.is_empty()),
            },
            no: number("no", 9_999)?,
            duration: number("duration", 86_400)?,
            q: QUALITIES.iter().find(|x| x.1 == q)?.0,
        };
        // and words that can be searched for: one alone may be too long
        let told = !words(&w.artist).is_empty() && !title(&w.title).is_empty();
        (told && !w.query().is_empty()).then_some(w)
    }

    pub fn to_json(&self) -> Value {
        let q = QUALITIES.iter().find(|x| x.0 == self.q).map(|x| x.1);
        json!({ "artist": self.artist, "title": self.title, "album": self.album, "no": self.no, "duration": self.duration, "q": q })
    }

    /// What to search for: the artist and the title, as whole words within a search's length.
    pub fn query(&self) -> String {
        let mut q = String::new();
        for w in words(&self.artist).into_iter().chain(title(&self.title)) {
            let space = usize::from(!q.is_empty());
            if q.chars().count() + space + w.chars().count() > 120 {
                break;
            }
            if !q.is_empty() {
                q.push(' ');
            }
            q.push_str(&w);
        }
        q
    }
}

// ---- words ----

/// Lower case letters and digits. "the" and "and" (also "&") are written or left out as somebody likes.
fn words(s: &str) -> Vec<String> {
    let s: String = s
        .to_lowercase()
        .chars()
        .filter(|c| !matches!(c, '\'' | '\u{2019}' | '`'))
        .collect();
    s.split(|c: char| !c.is_alphanumeric())
        .filter(|w| !matches!(*w, "" | "the" | "and"))
        .map(str::to_string)
        .collect()
}

/// `artist - title`, `artist_-_title`: the parts of a name.
fn parts(s: &str) -> Vec<Vec<String>> {
    let s = s.replace('_', " ").replace(['\u{2013}', '\u{2014}'], "-");
    let all = s.split(" - ").map(|p| words(&without_guests(p)));
    all.filter(|p| !p.is_empty()).collect()
}

/// `First Song (feat. Somebody) (Part 2)`: the guests end with their bracket, or where the next one opens. What follows is the song's.
fn without_guests(s: &str) -> String {
    let mut at = 0;
    for w in s.split(|c: char| !c.is_alphanumeric()) {
        let (before, end) = (&s[..at], at + w.len());
        let guests = matches!(&*w.to_lowercase(), "feat" | "ft" | "featuring");
        if guests && before.contains(char::is_alphanumeric) {
            let rest = &s[end..];
            let to = match before.trim_end().ends_with(['(', '[']) {
                true => rest.find([')', ']']),
                false => rest.find(['(', '[']),
            };
            return format!("{before} {}", &rest[to.unwrap_or(rest.len())..]);
        }
        at = end + s[end..].chars().next().map_or(0, char::len_utf8);
    }
    s.into()
}

fn number(w: &str) -> bool {
    !w.is_empty() && w.bytes().all(|b| b.is_ascii_digit())
}

/// Says something of the file and nothing of the song. An "8 bit" song is another recording.
fn noise(w: &str) -> bool {
    let unit = w.trim_start_matches(|c: char| c.is_ascii_digit());
    let n = &w[..w.len() - unit.len()];
    const WORDS: [&str; 15] = [
        "flac",
        "mp3",
        "aac",
        "m4a",
        "ogg",
        "opus",
        "wav",
        "alac",
        "lossless",
        "cbr",
        "vbr",
        "web",
        "vinyl",
        "remaster",
        "remastered",
    ];
    match unit {
        "bit" | "bits" => sample(n),
        "kbps" | "khz" | "hz" => true,
        _ => WORDS.contains(&w),
    }
}

/// The bits of a sample.
fn sample(n: &str) -> bool {
    matches!(n, "16" | "24" | "32")
}

fn year(w: &str) -> bool {
    w.len() == 4 && number(w) && (w.starts_with("19") || w.starts_with("20"))
}

/// Without what is only said of the file, at its end.
fn bare(mut p: Vec<String>) -> Vec<String> {
    loop {
        // "2009 remaster", "remastered 2009" and "16 bit"; of "part 2 flac" the number is the song's
        let of = |x: Option<&String>| x.map_or("", String::as_str).to_string();
        let (last, before) = (of(p.last()), of(p.iter().rev().nth(1)));
        let made = |w: &str| w.starts_with("remaster");
        let two = match &*last {
            "bit" | "bits" => sample(&before),
            "kbps" | "khz" | "hz" => number(&before),
            _ => (made(&last) && year(&before)) || (made(&before) && year(&last)),
        };
        if !two && !noise(&last) {
            return p;
        }
        p.truncate(p.len() - if two { 2 } else { 1 });
    }
}

fn title(s: &str) -> Vec<String> {
    parts(s).into_iter().flat_map(bare).collect()
}

/// Another recording, or another cut of one. Some are as long as the song itself.
const OTHERS: [&str; 34] = [
    "live",
    "remix",
    "remixed",
    "remixes",
    "mix",
    "cover",
    "covers",
    "covered",
    "karaoke",
    "instrumental",
    "instrumentals",
    "acoustic",
    "unplugged",
    "demo",
    "demos",
    "edit",
    "edited",
    "extended",
    "tribute",
    "rehearsal",
    "medley",
    "mashup",
    "bootleg",
    "slowed",
    "sped",
    "nightcore",
    "8d",
    "session",
    "sessions",
    "acapella",
    "cappella",
    "commentary",
    "clean",
    "version",
];

/// How many such words are there? "8 bit" is one too, and "24 bit" is not.
fn others(all: &[String]) -> usize {
    let bit = |i: usize, w: &str| {
        let own = w.trim_end_matches("bits").trim_end_matches("bit");
        let n = match own {
            "" if i > 0 => all[i - 1].as_str(),
            _ => own,
        };
        own.len() < w.len() && number(n) && !sample(n)
    };
    let is = |(i, w): &(usize, &String)| OTHERS.contains(&w.as_str()) || bit(*i, w);
    all.iter().enumerate().filter(is).count()
}

/// Do the folders or the guests say that it is another recording? Such a word counts as said only in a folder, or a part of its name, that is the
/// title, the artist or the album: a song named "Live Forever" says nothing of a folder "Live in Example Town". And an album with such a
/// word must be there. The file's own name is made of nothing but these three (`named`), but for what stands among its guests.
fn another(w: &Want, folders: &[String], stem: &str) -> bool {
    let album = w.album.as_deref().map(words).unwrap_or_default();
    let told = [title(&w.title), words(&w.artist), album.clone()];
    // with a number in front, or its year behind
    let is = |p: &[String], of: &[String]| {
        let n = p.iter().take(2).take_while(|w| number(w)).count();
        let to = p.len() - usize::from(p.last().is_some_and(|w| year(w)));
        !of.is_empty() && (0..=n).any(|n| p[n..] == *of || p.get(n..to) == Some(of))
    };
    let mut seen = others(&album) == 0;
    for (folder, name) in folders
        .iter()
        .map(|f| (true, f.as_str()))
        .chain([(false, stem)])
    {
        let all: Vec<Vec<String>> = parts(name).into_iter().map(bare).collect();
        let whole = bare(words(name));
        seen |= is(&whole, &album) || all.iter().any(|p| is(p, &album));
        let said = |p: &[String]| told.iter().any(|t| is(p, t));
        // over the words as they stand, also those of the guests
        let had = others(&words(name));
        let lost = all.iter().map(|p| others(p)).sum::<usize>() != had;
        let loose = || all.iter().any(|p| others(p) > 0 && !said(p));
        let other = match folder {
            true => !said(&whole) && (lost || loose()),
            false => lost,
        };
        if had > 0 && other {
            return true;
        }
    }
    !seen
}

/// Is the name made of the title, and beside it of nothing but the artist, the album and a number before it? One behind it is the
/// song's ("First Song - 2"). Guests, and what is said of the file, are not looked at here: see `another`.
fn named(w: &Want, stem: &str) -> bool {
    let all = parts(stem).into_iter().map(bare);
    // nothing is left of "First Song - Remastered"'s second part
    let all: Vec<Vec<String>> = all.filter(|p| !p.is_empty()).collect();
    let (title, artist) = (title(&w.title), words(&w.artist));
    let album = w.album.as_deref().map(words).unwrap_or_default();
    let mut seen = false;
    let mut at = 0;
    while at < all.len() {
        // a title or an artist may have a dash of its own
        let next = (at + 1..=all.len().min(at + 3)).find_map(|to| {
            let all: Vec<&String> = all[at..to].iter().flatten().collect();
            let numbers = if seen { 0 } else { 2.min(all.len()) };
            (0..=numbers).find_map(|n| {
                if !all[..n].iter().all(|w| number(w)) {
                    return None;
                }
                let is = |p: &Vec<String>| !p.is_empty() && all[n..].iter().copied().eq(p.iter());
                if is(&title) {
                    return Some((to, true));
                }
                (is(&artist) || is(&album) || (n > 0 && n == all.len())).then_some((to, false))
            })
        });
        let Some((to, t)) = next else { return false };
        (at, seen) = (to, seen || t);
    }
    seen
}

/// Is a folder, a part of its name or a part of the file's name the artist?
fn by(w: &Want, folders: &[String], stem: &str) -> bool {
    let artist = words(&w.artist);
    let is = |s: &str| words(s) == artist || parts(s).into_iter().any(|p| bare(p) == artist);
    folders.iter().any(|f| is(f)) || {
        // before the title a number may stand
        let of = parts(stem).into_iter().map(bare);
        of.into_iter().any(|p| {
            let n = p.iter().take(2).take_while(|w| number(w)).count();
            (0..=n).any(|n| p[n..] == artist[..])
        })
    }
}

/// By the ending and the bitrate, as the network says it, or as the size and the length do. `None`: nobody knows.
pub fn quality(r: &Remote, a: &Audio) -> Option<Quality> {
    if ["flac", "alac", "wav", "aiff", "aif", "ape", "wv"].contains(&ending(&r.name).as_str()) {
        return Some(Quality::Full);
    }
    let by_size = || {
        let s = a.duration.filter(|s| *s > 0)?;
        Some(r.size / 125 / u64::from(s))
    };
    let k = a
        .bitrate
        .map(u64::from)
        .filter(|b| *b > 0)
        .or_else(by_size)?;
    Some(match k {
        256.. => Quality::High,
        160.. => Quality::Good,
        _ => Quality::Low,
    })
}

/// Can a song of that length be so large? What the bridge takes by itself pushes other things out of the cache. Without loss the most is
/// 24 bits at 192 kHz, else 640 kbit/s, and 32 MiB more for pictures.
pub fn too_large(r: &Remote, a: &Audio) -> bool {
    let full = quality(r, &Audio::default()) == Some(Quality::Full);
    let second = if full { 1_200_000 } else { 80_000 };
    a.duration
        .is_some_and(|s| r.size > u64::from(s) * second + (32 << 20))
}

/// `folders`: of the row's path. `known`: the file as it is bound now, when there is one.
pub fn fit(w: &Want, r: &Remote, folders: &[String], a: &Audio, known: Option<&Remote>) -> Fit {
    if !sound(&r.name) {
        return Fit::No;
    }
    if known.is_some_and(|k| same_bytes(k, r)) {
        return Fit::Same;
    }
    let stem = r.name.rsplit_once('.').map_or("", |x| x.0);
    if !named(w, stem) || !by(w, folders, stem) || another(w, folders, stem) {
        return Fit::No;
    }
    // without a length the words alone are not enough
    let size = known.is_some_and(|k| k.size == r.size && ending(&k.name) == ending(&r.name));
    let long = match (w.duration, a.duration) {
        (Some(a), Some(b)) => a.abs_diff(b) <= NEAR,
        _ => size,
    };
    if !long {
        return Fit::No;
    }
    match quality(r, a) {
        _ if size => Fit::Size,
        Some(q) if q >= w.q => Fit::Song,
        None if w.q == Quality::Low => Fit::Song,
        _ => Fit::Lesser,
    }
}

// ---- what keeps being looked for ----

/// So many for one network, and so many seconds until the next search for one.
pub const LOOKING: usize = 10;
pub const EVERY: u64 = 3600;

/// One song that is searched for again and again, because the owner pressed so.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Looking {
    pub id: String,
    pub want: Want,
    /// For this file; else a fit becomes an item of its own.
    pub of: Option<(String, usize)>,
    /// Unix seconds.
    pub last: Option<u64>,
    pub next: u64,
}

impl Looking {
    pub fn to_json(&self) -> Value {
        let mut v = json!({ "id": self.id, "want": self.want.to_json(), "last": self.last, "next": self.next });
        if let Some((h, i)) = &self.of {
            (v["h"], v["i"]) = (h.as_str().into(), (*i).into());
        }
        v
    }

    /// Exactly what `to_json` writes.
    pub fn parse(v: &Value) -> Option<Looking> {
        let o = v.as_object()?;
        let of = match (o.get("h"), o.get("i"), o.len()) {
            (None, None, 4) => None,
            (Some(h), Some(i), 6) => {
                let h = h.as_str().filter(|h| crate::cache::is_hex_hash(h))?;
                Some((h.to_string(), usize::try_from(i.as_u64()?).ok()?))
            }
            _ => return None,
        };
        let id = o.get("id")?.as_str()?;
        super::id::bytes(id)?;
        Some(Looking {
            id: id.into(),
            want: Want::parse(o.get("want")?)?,
            of,
            last: match o.get("last")? {
                Value::Null => None,
                v => Some(v.as_u64()?),
            },
            next: o.get("next")?.as_u64()?,
        })
    }

    /// Is a search due? A clock that was set back does not put it off for longer than the hour.
    pub fn due(&self, now: u64) -> bool {
        self.next <= now || self.next > now + EVERY
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn want() -> Want {
        Want::parse(&json!({ "artist": "The Example Artist", "title": "First Song", "album": "Example Album", "duration": 200, "q": "high" }))
            .unwrap()
    }
    fn row(path: &str, seconds: Option<u32>, bitrate: Option<u32>) -> (Remote, Vec<String>, Audio) {
        let mut all: Vec<String> = path.split('/').map(str::to_string).collect();
        let name = all.pop().unwrap();
        let r = Remote {
            source: "example-person".into(),
            folder: all.join("\\"),
            name,
            size: 5_000_000,
            raw: None,
            check: None,
        };
        let a = Audio {
            duration: seconds,
            bitrate,
            ..Audio::default()
        };
        (r, all, a)
    }
    fn fits(w: &Want, path: &str, s: Option<u32>, b: Option<u32>, known: Option<&Remote>) -> Fit {
        let (r, folders, a) = row(path, s, b);
        fit(w, &r, &folders, &a, known)
    }

    /// One table: the row's path, its length, its bitrate, and what it is.
    #[test]
    fn which_row_is_the_song() {
        use Fit::*;
        const AT: &str = "Music/Example Artist/Example Album";
        let table: &[(&str, Option<u32>, Option<u32>, Fit)] = &[
            ("01 First Song.mp3", Some(200), Some(320), Song),
            ("First Song.flac", Some(200), None, Song),
            (
                "01. Example Artist - First Song.mp3",
                Some(202),
                Some(256),
                Song,
            ),
            ("1-01 First Song.mp3", Some(198), Some(320), Song),
            (
                "Example_Artist_-_First_Song.mp3",
                Some(200),
                Some(320),
                Song,
            ),
            (
                "Example Artist - Example Album - 01 - First Song.mp3",
                Some(200),
                Some(320),
                Song,
            ),
            (
                "First Song (feat. Somebody).mp3",
                Some(200),
                Some(320),
                Song,
            ),
            (
                "First Song (feat. Somebody) (Part 2).mp3",
                Some(200),
                Some(320),
                No,
            ),
            (
                "First Song feat. Somebody (Part 2).mp3",
                Some(200),
                Some(320),
                No,
            ),
            ("First Song ft. Somebody [FLAC].flac", Some(200), None, Song),
            ("First Song (2009 Remaster).mp3", Some(200), Some(320), Song),
            ("First Song [FLAC 16bit 44khz].flac", Some(200), None, Song),
            // the quality
            ("First Song.mp3", Some(200), Some(192), Lesser),
            ("First Song.mp3", Some(200), Some(96), Lesser),
            // 5,000,000 bytes in 200 s are 200 kbit/s
            ("First Song.mp3", Some(200), None, Lesser),
            // the length
            ("First Song.mp3", Some(203), Some(320), No),
            ("First Song.mp3", Some(197), Some(320), No),
            ("First Song.mp3", None, Some(320), No),
            // another song
            ("Second Song.mp3", Some(200), Some(320), No),
            ("First Song 2.mp3", Some(200), Some(320), No),
            ("First Song - 2.mp3", Some(200), Some(320), No),
            ("First Song - Remastered.mp3", Some(200), Some(320), Song),
            ("First Song - FLAC.flac", Some(200), None, Song),
            ("01 - First Song.mp3", Some(200), Some(320), Song),
            (
                "First Song - Example Artist.mp3",
                Some(200),
                Some(320),
                Song,
            ),
            ("First Song 2 [FLAC].flac", Some(200), None, No),
            ("First Song 2 (Remastered).mp3", Some(200), Some(320), No),
            ("First Song Again.mp3", Some(200), Some(320), No),
            ("My First Song.mp3", Some(200), Some(320), No),
            ("First.mp3", Some(200), Some(320), No),
            ("01.mp3", Some(200), Some(320), No),
            ("Somebody - First Song.mp3", Some(200), Some(320), No),
            // another recording, as long as the song
            ("First Song (Live).mp3", Some(200), Some(320), No),
            ("First Song (Instrumental).flac", Some(200), None, No),
            ("First Song - Karaoke Version.mp3", Some(200), Some(320), No),
            ("First Song (Clean).mp3", Some(200), Some(320), No),
            (
                "First Song feat. Somebody Live.mp3",
                Some(200),
                Some(320),
                No,
            ),
            (
                "First Song ft. Somebody Remix.mp3",
                Some(200),
                Some(320),
                No,
            ),
            (
                "First Song feat. Somebody - Acoustic.mp3",
                Some(200),
                Some(320),
                No,
            ),
            (
                "First Song (feat. Somebody Live).mp3",
                Some(200),
                Some(320),
                No,
            ),
            (
                "First Song [feat. Somebody] (Remix).mp3",
                Some(200),
                Some(320),
                No,
            ),
            (
                "First Song feat. Somebody 8 Bit.mp3",
                Some(200),
                Some(320),
                No,
            ),
            ("First Song (8 Bit).mp3", Some(200), Some(320), No),
            ("First Song 8bit.mp3", Some(200), Some(320), No),
            ("First Song [24 bit].flac", Some(200), None, Song),
            // no sound
            ("First Song.jpg", Some(200), Some(320), No),
            ("First Song", Some(200), Some(320), No),
        ];
        for (name, s, b, is) in table {
            assert_eq!(
                fits(&want(), &format!("{AT}/{name}"), *s, *b, None),
                *is,
                "{name} {s:?} {b:?}"
            );
        }
        // whose it is, and what the folders say of it
        for (path, is) in [
            ("Example Artist/First Song.mp3", Song),
            ("Example Artist - Example Album (2001)/First Song.mp3", Song),
            ("x/Example Artist - First Song.mp3", Song),
            ("x/01 The Example Artist - First Song.mp3", Song),
            ("First Song.mp3", No),
            ("Music/First Song.mp3", No),
            ("Example Artist Tribute Band/First Song.mp3", No),
            ("Example Artist Junior/First Song.mp3", No),
            ("Example Artist/Live in Example Town/First Song.mp3", No),
            ("Example Artist/Karaoke Hits/First Song.mp3", No),
            ("Example Artist/8 Bit/First Song.mp3", No),
            ("Example Artist/Example Album (8bit)/First Song.mp3", No),
            ("Example Artist/Example Album [24 bit]/First Song.mp3", Song),
            ("Example Artist/24bit/First Song.mp3", Song),
        ] {
            assert_eq!(
                fits(&want(), path, Some(200), Some(320), None),
                is,
                "{path}"
            );
        }
    }

    #[test]
    fn a_live_song_is_not_the_other_one_and_a_name_with_a_dash_is_found() {
        let mut w = want();
        w.title = "First Song (Live)".into();
        let at = |n: &str| format!("Example Artist/{n}.mp3");
        let is = |w: &Want, n: &str| fits(w, &at(n), Some(200), Some(320), None);
        assert_eq!(is(&w, "First Song (Live)"), Fit::Song);
        assert_eq!(is(&w, "First Song"), Fit::No);
        assert_eq!(is(&w, "Example Artist - First Song - Live"), Fit::Song);
        assert_eq!(is(&w, "First Song (Live) feat. Somebody"), Fit::Song);
        assert_eq!(is(&w, "First Song (Live) feat. Somebody Remix"), Fit::No);
        // the record it was on was a live one, and a row that does not say so may be the other recording
        let mut w = want();
        w.album = Some("Live in Example Town".into());
        assert_eq!(is(&w, "First Song"), Fit::No);
        // a band may have such a name
        let mut w = want();
        w.artist = "Live".into();
        assert_eq!(
            fits(&w, "Live/First Song.mp3", Some(200), Some(320), None),
            Fit::Song
        );
        w.artist = "Example - Artist".into();
        w.title = "First - Song - Remastered 2009".into();
        assert_eq!(is(&w, "Example - Artist - First - Song"), Fit::Song);
        w.title = "First - Song - 2009 Remaster".into();
        assert_eq!(is(&w, "01 First - Song"), Fit::Song);
        w.title = "99 Songs".into();
        w.artist = "Example Artist".into();
        assert_eq!(is(&w, "99 Songs"), Fit::Song);
        assert_eq!(is(&w, "03 99 Songs"), Fit::Song);
        assert_eq!(is(&w, "Songs"), Fit::No);
    }

    #[test]
    fn what_cannot_be_searched_for_is_no_song() {
        let of = |n: usize| {
            Want::parse(&json!({ "artist": "a".repeat(n), "title": "Song", "q": "low" }))
        };
        assert_eq!(of(120).unwrap().query(), "a".repeat(120));
        assert_eq!(of(121), None);
    }

    /// Such a word in the title hides none in a folder.
    #[test]
    fn a_word_in_the_title_says_nothing_of_a_folder() {
        for word in [
            "Live", "Mix", "Cover", "Version", "Clean", "Session", "Demo",
        ] {
            let mut w = want();
            w.title = format!("{word} Forever");
            let is = |w: &Want, dir: &str| {
                let at = format!("Example Artist/{dir}{}.mp3", w.title);
                fits(w, &at, Some(201), Some(320), None)
            };
            for (dir, fit) in [
                ("", Fit::Song),
                ("Example Album/", Fit::Song),
                (&*format!("{word} Forever/"), Fit::Song),
                (&*format!("2001 - {word} Forever (2001) [FLAC]/"), Fit::Song),
                (&*format!("{word} in Example Town/"), Fit::No),
                (&*format!("{word}/"), Fit::No),
                (&*format!("Example Album (feat. {word})/"), Fit::No),
                (&*format!("{word} Forever - {word}/"), Fit::No),
            ] {
                assert_eq!(is(&w, dir), fit, "{word}: {dir}");
            }
            // the album has the word, and the row says that it is from there
            let mut w = want();
            w.album = Some(format!("{word} in Example Town"));
            for (dir, fit) in [
                (&*format!("{word} in Example Town/"), Fit::Song),
                (&*format!("1999 {word} in Example Town (1999)/"), Fit::Song),
                ("", Fit::No),
                ("Example Album/", Fit::No),
                (&*format!("{word} in Another Town/"), Fit::No),
            ] {
                assert_eq!(is(&w, dir), fit, "album, {word}: {dir}");
            }
        }
    }

    #[test]
    fn a_song_is_not_larger_than_its_length_allows() {
        let of = |name: &str, s, size| {
            let (mut r, _, a) = row(name, s, None);
            r.size = size;
            too_large(&r, &a)
        };
        assert!(of("a.flac", Some(200), 2 << 30) && of("a.mp3", Some(200), 100 << 20));
        assert!(!of("a.flac", Some(200), 250 << 20) && !of("a.mp3", Some(200), 20 << 20));
        assert!(!of("a.flac", None, 2 << 30), "nobody said how long it is");
    }

    #[test]
    fn a_size_says_more_than_a_length_and_a_check_value_everything() {
        let at = "Example Artist/First Song.mp3";
        let (known, _, _) = row("x/whatever.mp3", None, None);
        // without a length only the size speaks for it, and then its quality is the one that was there
        assert_eq!(fits(&want(), at, None, None, Some(&known)), Fit::Size);
        assert_eq!(
            fits(&want(), at, Some(200), Some(96), Some(&known)),
            Fit::Size
        );
        let mut other = known.clone();
        other.size += 1;
        assert_eq!(fits(&want(), at, None, None, Some(&other)), Fit::No);
        assert_eq!(
            fits(&want(), at, Some(200), Some(320), Some(&other)),
            Fit::Song
        );
        // the size of another kind of file says nothing, and none of it makes another song of it
        other = known.clone();
        other.name = "whatever.ogg".into();
        assert_eq!(fits(&want(), at, None, None, Some(&other)), Fit::No);
        assert_eq!(
            fits(
                &want(),
                "Example Artist/Second.mp3",
                None,
                None,
                Some(&known)
            ),
            Fit::No
        );
        assert_eq!(
            fits(&want(), at, Some(300), Some(320), Some(&known)),
            Fit::No,
            "said to be longer"
        );

        let (mut a, f, audio) = row("x/any name at all.mp3", None, None);
        let mut b = known.clone();
        (a.check, b.check) = (Some([1; 32]), Some([1; 32]));
        assert_eq!(fit(&want(), &a, &f, &audio, Some(&b)), Fit::Same);
        b.check = Some([2; 32]);
        assert_eq!(fit(&want(), &a, &f, &audio, Some(&b)), Fit::No);
        // two files without one are not the same
        (a.check, b.check) = (None, None);
        assert!(!same_bytes(&a, &b));
        assert!(Fit::Same > Fit::Size && Fit::Size > Fit::Song && Fit::Song > Fit::Lesser);
    }

    #[test]
    fn a_want_is_taken_in_its_form_only() {
        let w = want();
        assert_eq!(Want::parse(&w.to_json()), Some(w.clone()));
        assert_eq!(w.query(), "example artist first song");
        let least = json!({ "artist": "A", "title": "B", "q": "low" });
        assert!(Want::parse(&least).is_some());
        let with = |k: &str, v: Value| {
            let mut x = least.clone();
            x[k] = v;
            Want::parse(&x)
        };
        assert_eq!(with("album", Value::Null).unwrap().album, None);
        assert_eq!(with("duration", json!(0)).unwrap().duration, None);
        assert!(with("title", json!("x".repeat(200))).is_some());
        for (k, bad) in [
            ("artist", json!("")),
            ("artist", json!(" - ")),
            ("artist", json!(7)),
            ("title", json!("...")),
            ("title", json!("x".repeat(201))),
            ("title", json!("a\u{202e}b")),
            ("title", json!("a\nb")),
            ("album", json!("a\0")),
            ("no", json!(-1)),
            ("no", json!(10_000)),
            ("duration", json!(86_401)),
            ("duration", json!("200")),
            ("q", json!("best")),
            ("source", json!("somebody")),
        ] {
            assert_eq!(with(k, bad.clone()), None, "{k}: {bad}");
        }
        for k in ["artist", "title", "q"] {
            let mut x = least.clone();
            x.as_object_mut().unwrap().remove(k);
            assert_eq!(Want::parse(&x), None, "{k}");
        }
        let long = Want {
            title: "word ".repeat(40),
            ..w
        };
        assert!(super::super::rules::query_ok(&long.query()));
    }

    #[test]
    fn what_is_looked_for_is_read_as_it_was_written() {
        let mut l = Looking {
            id: super::super::handles::random(),
            want: want(),
            of: None,
            last: None,
            next: 5000,
        };
        assert_eq!(Looking::parse(&l.to_json()), Some(l.clone()));
        (l.of, l.last) = (Some(("ab".repeat(20), 3)), Some(1400));
        let good = l.to_json();
        assert_eq!(Looking::parse(&good), Some(l.clone()));
        for (k, bad) in [
            ("id", json!("x")),
            ("h", json!("../x")),
            ("i", json!(-1)),
            ("next", Value::Null),
            ("last", json!("x")),
            ("want", json!({})),
            ("more", json!(1)),
        ] {
            let mut v = good.clone();
            v[k] = bad;
            assert_eq!(Looking::parse(&v), None, "{k}");
        }
        assert!(!l.due(4999) && l.due(5000) && l.due(9000));
        // the clock went back by more than an hour
        assert!(!l.due(1400) && l.due(1399));
    }
}
