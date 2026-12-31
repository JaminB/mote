// How the messages are written: a length, a number that says which message it is, and its fields, all numbers with their lowest byte
// first. Everything read here is a stranger's: nothing is believed about how long or how many something is until the bytes for it are
// there, and what makes no sense is `None`, which ends that one link.

use crate::net::driver::{Found, NetErr};
use crate::net::rules::{Audio, RAW_BYTES};
use crate::net::Remote;
use miniz_oxide::deflate::compress_to_vec_zlib;
use miniz_oxide::inflate::decompress_to_vec_zlib_with_limit;
use std::net::{Ipv4Addr, SocketAddr};
use tokio::io::{AsyncRead, AsyncReadExt};

/// Nobody has a reason to send a message longer than this, also not one that is passed over unread.
const LONGEST: usize = 64 << 20;
/// Of one file: a mark, two lengths, a size and how many facts follow.
const FILE_BYTES: usize = 21;
/// Facts about the sound of one file.
const FACTS: u32 = 32;

/// A message as it is put together.
pub struct Out(Vec<u8>);

impl Out {
    pub fn byte(&mut self, n: u8) -> &mut Out {
        self.0.push(n);
        self
    }
    pub fn flag(&mut self, yes: bool) -> &mut Out {
        self.byte(yes.into())
    }
    pub fn num(&mut self, n: u32) -> &mut Out {
        self.0.extend(n.to_le_bytes());
        self
    }
    pub fn long(&mut self, n: u64) -> &mut Out {
        self.0.extend(n.to_le_bytes());
        self
    }
    pub fn text(&mut self, t: impl AsRef<[u8]>) -> &mut Out {
        let t = t.as_ref();
        self.num(t.len() as u32).0.extend(t);
        self
    }
    /// A file of ours, by the name it is to have there. What is not known of its sound is not said.
    pub fn file(&mut self, name: &str, size: u64) -> &mut Out {
        self.byte(1).text(name).long(size).text("").num(0)
    }
}

fn whole(code: &[u8], fill: impl FnOnce(&mut Out)) -> Vec<u8> {
    let mut o = Out(vec![0; 4]);
    o.0.extend(code);
    fill(&mut o);
    let len = (o.0.len() - 4) as u32;
    o.0[..4].copy_from_slice(&len.to_le_bytes());
    o.0
}

/// To the server, and to people about files.
pub fn message(code: u32, fill: impl FnOnce(&mut Out)) -> Vec<u8> {
    whole(&code.to_le_bytes(), fill)
}

/// The first of a link to somebody, and those of the tree.
pub fn short(code: u8, fill: impl FnOnce(&mut Out)) -> Vec<u8> {
    whole(&[code], fill)
}

/// One whose fields are packed.
pub fn packed(code: u32, fill: impl FnOnce(&mut Out)) -> Vec<u8> {
    let mut o = Out(Vec::new());
    fill(&mut o);
    let small = compress_to_vec_zlib(&o.0, 6);
    message(code, |o| o.0.extend(small))
}

/// `None`: it is broken, or longer than `most` once it is unpacked.
pub fn unpack(b: &[u8], most: usize) -> Option<Vec<u8>> {
    decompress_to_vec_zlib_with_limit(b, most).ok()
}

/// What is left to read of a message.
pub struct In<'a>(pub &'a [u8]);

impl<'a> In<'a> {
    fn take(&mut self, n: usize) -> Option<&'a [u8]> {
        let (a, b) = self.0.split_at_checked(n)?;
        self.0 = b;
        Some(a)
    }
    pub fn byte(&mut self) -> Option<u8> {
        self.take(1).map(|b| b[0])
    }
    pub fn flag(&mut self) -> Option<bool> {
        self.byte().map(|b| b != 0)
    }
    pub fn num(&mut self) -> Option<u32> {
        let b = self.take(4)?.try_into().ok()?;
        Some(u32::from_le_bytes(b))
    }
    pub fn long(&mut self) -> Option<u64> {
        let b = self.take(8)?.try_into().ok()?;
        Some(u64::from_le_bytes(b))
    }
    pub fn text(&mut self) -> Option<&'a [u8]> {
        let n = self.num()?;
        self.take(usize::try_from(n).ok()?)
    }
    /// Somebody's name there, empty when it is no text: the server hands on what strangers wrote, and that is no fault of the server.
    pub fn name(&mut self) -> Option<String> {
        Some(String::from_utf8(self.text()?.to_vec()).unwrap_or_default())
    }
    /// So many of something that takes at least `each` bytes: more than could be here are none.
    pub fn count(&mut self, each: usize) -> Option<usize> {
        let n = usize::try_from(self.num()?).ok()?;
        (n.checked_mul(each)? <= self.0.len()).then_some(n)
    }
    /// An address and a port. The highest byte of the number is the address's first part. A port that is none is 0, like that of
    /// somebody who cannot be reached.
    pub fn at(&mut self) -> Option<SocketAddr> {
        let (ip, port) = (self.num()?, self.num()?);
        Some((Ipv4Addr::from(ip), u16::try_from(port).unwrap_or(0)).into())
    }
}

/// The next message: its number, and its fields when `most` lets them in. One it says 0 of is passed over unread. `None`: the other
/// side is through. `beat` is told whenever something came that is wanted, so that a long message on a slow line is no silence.
pub async fn read(
    r: &mut (impl AsyncRead + Unpin),
    wide: bool,
    most: impl Fn(u32) -> usize,
    beat: impl Fn(),
) -> Result<Option<(u32, Option<Vec<u8>>)>, NetErr> {
    read_part(r, wide, most, |_| None, beat).await
}

/// The same, where of some messages only the beginning is wanted: `keep` says how much. The rest is passed over unread, and such
/// a message is wanted also where `most` says 0, which sets no other bound than `LONGEST` then.
pub async fn read_part(
    r: &mut (impl AsyncRead + Unpin),
    wide: bool,
    most: impl Fn(u32) -> usize,
    keep: impl Fn(u32) -> Option<usize>,
    beat: impl Fn(),
) -> Result<Option<(u32, Option<Vec<u8>>)>, NetErr> {
    let mut len = [0; 4];
    if r.read(&mut len[..1]).await? == 0 {
        return Ok(None);
    }
    r.read_exact(&mut len[1..]).await?;
    let (len, head) = (u32::from_le_bytes(len) as usize, if wide { 4 } else { 1 });
    if !(head..=LONGEST).contains(&len) {
        return Err(NetErr::Protocol);
    }
    let mut code = [0; 4];
    r.read_exact(&mut code[..head]).await?;
    let (code, len) = (u32::from_le_bytes(code), len - head);
    let (most, keep) = (most(code), keep(code));
    if most > 0 && len > most {
        return Err(NetErr::Protocol);
    }
    // it grows with what came, whatever length was said
    let (mut b, mut left, mut buf) = (Vec::new(), len, [0; 8 * 1024]);
    while left > 0 {
        let n = r.read(&mut buf[..left.min(8 * 1024)]).await?;
        if n == 0 {
            return Err(NetErr::Protocol);
        }
        let room = keep.map_or(n, |k| k.saturating_sub(b.len()).min(n));
        if most > 0 || keep.is_some() {
            b.extend_from_slice(&buf[..room]);
            beat();
        }
        left -= n;
    }
    Ok(Some((code, (most > 0 || keep.is_some()).then_some(b))))
}

/// A text of which only the beginning may be here: what there is of it. A letter of UTF-8 that the cut went through is left out,
/// or `text` would take the whole beginning for an old kind of text.
pub fn start_of(i: &mut In<'_>) -> Option<Vec<u8>> {
    let said = usize::try_from(i.num()?).ok()?;
    let n = said.min(i.0.len());
    let (mut a, b) = i.0.split_at(n);
    i.0 = b;
    if n < said {
        if let Err(e) = std::str::from_utf8(a) {
            if e.error_len().is_none() {
                a = &a[..e.valid_up_to()];
            }
        }
    }
    Some(a.to_vec())
}

/// What stands for the bytes 0x80 to 0x9f in Windows-1252, which programs from before UTF-8 wrote; the empty places are themselves.
const OLD: &str = "€\u{81}‚ƒ„…†‡ˆ‰Š‹Œ\u{8d}Ž\u{8f}\u{90}‘’“”•–—˜™š›œ\u{9d}žŸ";

/// A path as text, and whether that says what its bytes were.
pub fn text(b: &[u8]) -> (String, bool) {
    if let Ok(t) = std::str::from_utf8(b) {
        return (t.into(), true);
    }
    let one = |b: &u8| match b {
        0x80..=0x9f => OLD.chars().nth(usize::from(b - 0x80)).unwrap_or('\u{fffd}'),
        b => char::from(*b),
    };
    (b.iter().map(one).collect(), false)
}

/// A file as a list says it: the whole path in an answer to a search, the name alone in a folder.
pub struct Row<'a> {
    pub path: &'a [u8],
    pub size: u64,
    pub audio: Audio,
}

fn row<'a>(i: &mut In<'a>) -> Option<Row<'a>> {
    if i.byte()? == 0 {
        return None;
    }
    let (path, size) = (i.text()?, i.long()?);
    i.text()?;
    let n = i.count(8)?;
    if n > FACTS as usize {
        return None;
    }
    let mut audio = Audio::default();
    for _ in 0..n {
        let (what, is) = (i.num()?, i.num()?);
        match what {
            0 => audio.bitrate = Some(is),
            1 => audio.duration = Some(is),
            2 => audio.vbr = Some(is == 1),
            4 => audio.rate = Some(is),
            5 => audio.depth = Some(is),
            _ => {}
        }
    }
    Some(Row { path, size, audio })
}

/// Every file of a list, one after the other. `None`: it breaks off.
fn rows<'a>(i: &mut In<'a>, mut each: impl FnMut(Row<'a>)) -> Option<()> {
    for _ in 0..i.count(FILE_BYTES)? {
        each(row(i)?);
    }
    Some(())
}

/// A row of somebody's, from the bytes of its folder and its name. With `raw`, the whole path as it came, when that was no UTF-8.
pub fn remote(source: &str, folder: &[u8], name: &[u8], r: &Row) -> Remote {
    let ((folder_is, a), (name_is, b)) = (text(folder), text(name));
    Remote {
        source: source.into(),
        folder: folder_is,
        name: name_is,
        size: r.size,
        raw: (!a || !b).then(|| [folder, b"\\", name].concat()),
        check: None,
    }
}

/// Folder and name of a whole path. `None`: it has no folder.
pub fn cut(path: &[u8]) -> Option<(&[u8], &[u8])> {
    let at = path.iter().rposition(|b| *b == b'\\')?;
    Some((&path[..at], &path[at + 1..]))
}

/// An answer to a search: who says he answers, to which one, and his rows, at most `keep` of them.
pub fn answer(b: &[u8], who: &str, keep: usize) -> Option<(String, u32, Vec<Found>)> {
    let mut i = In(b);
    let (says, token) = (i.name()?, i.num()?);
    let mut all = Vec::new();
    rows(&mut i, |r| {
        let at = cut(r.path).filter(|_| all.len() < keep && r.path.len() <= RAW_BYTES);
        if let Some((folder, name)) = at {
            all.push(Found {
                file: remote(who, folder, name, &r),
                audio: r.audio,
                free: None,
                speed: None,
                queue: None,
            });
        }
    })?;
    let (free, speed, queue) = (i.flag()?, i.num()?, i.num()?);
    for f in &mut all {
        (f.free, f.speed, f.queue) = (Some(free), Some(speed.into()), Some(queue.into()));
    }
    Some((says, token, all))
}

/// Folders, each with how many files it has and the first `keep` of them. `each` says whether it wants to hear more. `None`: it breaks
/// off.
pub fn folders<'a>(
    i: &mut In<'a>,
    keep: usize,
    mut each: impl FnMut(&'a [u8], u32, Vec<Row<'a>>) -> bool,
) -> Option<()> {
    for _ in 0..i.count(8)? {
        let at = i.text()?;
        let (mut all, mut n) = (Vec::new(), 0);
        rows(i, |r| {
            n += 1;
            if all.len() < keep {
                all.push(r);
            }
        })?;
        if !each(at, n, all) {
            break;
        }
    }
    Some(())
}
