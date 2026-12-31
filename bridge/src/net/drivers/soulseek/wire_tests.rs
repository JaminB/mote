// The messages against bytes written by hand, and against bytes of nobody at all.

use super::fetch::reason;
use super::wire::*;
use rand::{rngs::StdRng, Rng, SeedableRng};

/// Path, size and what is said of the sound.
type Said<'a> = (&'a [u8], u64, &'a [(u32, u32)]);

fn answer_of(rows: &[Said]) -> Vec<u8> {
    let mut b = Vec::new();
    let num = |b: &mut Vec<u8>, n: u32| b.extend(n.to_le_bytes());
    num(&mut b, 3);
    b.extend(b"one");
    num(&mut b, 77);
    num(&mut b, rows.len() as u32);
    for (path, size, facts) in rows {
        b.push(1);
        num(&mut b, path.len() as u32);
        b.extend(*path);
        b.extend(size.to_le_bytes());
        num(&mut b, 0);
        num(&mut b, facts.len() as u32);
        for (what, is) in *facts {
            num(&mut b, *what);
            num(&mut b, *is);
        }
    }
    b.push(1);
    num(&mut b, 5_000);
    num(&mut b, 9);
    b
}

#[test]
fn a_message_is_its_length_its_number_and_its_fields() {
    let b = message(26, |o| {
        o.num(258).text("ab");
    });
    let want = [14, 0, 0, 0, 26, 0, 0, 0, 2, 1, 0, 0, 2, 0, 0, 0, b'a', b'b'];
    assert_eq!(b, want);
    let b = short(1, |o| {
        o.text("a").text("P").num(0);
    });
    let want = [
        15, 0, 0, 0, 1, 1, 0, 0, 0, b'a', 1, 0, 0, 0, b'P', 0, 0, 0, 0,
    ];
    assert_eq!(b, want);
    let b = packed(9, |o| {
        o.long(1);
    });
    assert_eq!(b[4..8], [9, 0, 0, 0]);
    let whole = [1, 0, 0, 0, 0, 0, 0, 0];
    assert_eq!(unpack(&b[8..], 8).unwrap(), whole);
    assert_eq!(unpack(&b[8..], 7), None);
    assert_eq!(unpack(&b[8..10], 8), None);
}

#[test]
fn an_address_begins_with_the_highest_byte() {
    let at = |b: [u8; 8]| In(&b).at().map(|a| a.to_string());
    assert_eq!(
        at([4, 3, 2, 1, 0xba, 8, 0, 0]).as_deref(),
        Some("1.2.3.4:2234")
    );
    // no port there is
    assert_eq!(at([4, 3, 2, 1, 0, 0, 1, 0]).as_deref(), Some("1.2.3.4:0"));
    assert_eq!(In(&[1, 2, 3, 4, 5]).at(), None);
}

#[test]
fn nothing_is_read_that_is_not_there() {
    assert_eq!(In(&[]).byte(), None);
    assert_eq!(In(&[1, 2, 3]).num(), None);
    assert_eq!(In(&[1; 7]).long(), None);
    assert_eq!(In(&[2, 0, 0, 0, b'a']).text(), None);
    assert_eq!(In(&[255, 255, 255, 255, b'a']).text(), None);
    assert_eq!(In(&[1, 0, 0, 0, b'a']).text(), Some(&b"a"[..]));
    // a name that is no text is nobody's
    assert_eq!(In(&[1, 0, 0, 0, 0xff]).name().as_deref(), Some(""));
    let two = [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    assert_eq!(In(&two).count(4), Some(2));
    assert_eq!(In(&two).count(5), None);
    assert_eq!(In(&[255, 255, 255, 255]).count(usize::MAX), None);
}

#[tokio::test]
async fn a_link_ends_at_a_length_that_cannot_be() {
    use crate::net::driver::NetErr;
    let go = async |b: &[u8], most: usize| {
        let mut b = b;
        read(&mut b, true, |_| most, || {}).await
    };
    let hello = message(7, |o| {
        o.text("abc");
    });
    assert_eq!(
        go(&hello, 7).await.unwrap(),
        Some((7, Some(hello[8..].to_vec())))
    );
    assert_eq!(go(&hello, 6).await, Err(NetErr::Protocol), "too long");
    assert_eq!(go(&hello, 0).await.unwrap(), Some((7, None)), "passed over");
    assert_eq!(go(&[], 9).await.unwrap(), None, "they are through");
    for bad in [
        &hello[..hello.len() - 1],
        &hello[..6],
        &hello[..2],
        &[3, 0, 0, 0, 1, 2, 3],
        &[0, 0, 0, 0],
        &[255, 255, 255, 255, 1, 0, 0, 0],
        &[1, 0, 0, 4, 1, 0, 0, 0],
    ] {
        for most in [0, 1 << 30] {
            assert_eq!(go(bad, most).await, Err(NetErr::Protocol), "{bad:?}");
        }
    }
    // one that says it is long is not believed before it is
    let mut b = &[0, 0, 0, 3, 9, 0, 0, 0, 1][..];
    assert!(read(&mut b, true, |_| 1 << 30, || {}).await.is_err());
}

#[test]
fn an_answer_to_a_search() {
    let facts = [(0, 900), (1, 240), (2, 1), (4, 44_100), (5, 16), (99, 3)];
    let b = answer_of(&[
        (b"Music\\Album\\one.flac", 5, &facts),
        (b"no folder.flac", 6, &[]),
        (b"Caf\xe9\\\x80 two.mp3", 7, &[]),
    ]);
    let (who, token, rows) = answer(&b, "one", 10).unwrap();
    assert_eq!((who.as_str(), token, rows.len()), ("one", 77, 2));
    let r = &rows[0];
    assert_eq!(
        (&r.file.folder[..], &r.file.name[..]),
        ("Music\\Album", "one.flac")
    );
    assert_eq!((r.file.size, &r.file.raw), (5, &None));
    let a = r.audio;
    assert_eq!(
        (a.bitrate, a.duration, a.vbr, a.rate, a.depth),
        (Some(900), Some(240), Some(true), Some(44_100), Some(16))
    );
    assert_eq!(
        (r.free, r.speed, r.queue),
        (Some(true), Some(5_000), Some(9))
    );
    let r = &rows[1].file;
    assert_eq!((&r.folder[..], &r.name[..]), ("Café", "€ two.mp3"));
    assert_eq!(r.raw.as_deref(), Some(&b"Caf\xe9\\\x80 two.mp3"[..]));

    assert_eq!(answer(&b, "one", 1).unwrap().2.len(), 1);
    // cut anywhere it is no answer
    for n in 0..b.len() {
        assert!(answer(&b[..n], "one", 10).is_none(), "{n}");
    }
    let many: Vec<(u32, u32)> = (0..33).map(|n| (n, n)).collect();
    assert!(answer(&answer_of(&[(b"a\\b", 1, &many)]), "one", 10).is_none());
    assert!(answer(&answer_of(&[(b"a\\b", 1, &many[..32])]), "one", 10).is_some());
    let long = [b"a\\".to_vec(), vec![b'b'; 1023]].concat();
    let rows = |n| {
        answer(&answer_of(&[(&long[..n], 1, &[])]), "one", 10)
            .unwrap()
            .2
    };
    assert_eq!((rows(1024).len(), rows(1025).len()), (1, 0));
}

#[test]
fn folders_with_their_files() {
    let b = message(0, |o| {
        o.num(2).text("A").num(2).file("1", 1).file("2", 2);
        o.text("B").num(0);
    });
    let b = &b[8..];
    let mut all = Vec::new();
    let mut go = |b: &[u8], keep, stop: bool| {
        all.clear();
        let r = folders(&mut In(b), keep, |at, n, files| {
            all.push((at.to_vec(), n, files.len()));
            !stop
        });
        (r.is_some(), all.clone())
    };
    let (a, z) = (b"A".to_vec(), b"B".to_vec());
    assert_eq!(
        go(b, 9, false),
        (true, vec![(a.clone(), 2, 2), (z.clone(), 0, 0)])
    );
    assert_eq!(go(b, 1, false).1[0], (a.clone(), 2, 1));
    assert_eq!(go(b, 9, true), (true, vec![(a, 2, 2)]));
    for n in 0..b.len() {
        assert!(!go(&b[..n], 9, false).0, "{n}");
    }
    // more of them than there can be
    assert!(!go(&[255, 255, 255, 255, 0, 0, 0, 0], 9, false).0);
}

#[test]
fn old_letters() {
    assert_eq!(text("né".as_bytes()), ("né".into(), true));
    assert_eq!(text(b"\x80\x9f\xe9\x81"), ("€Ÿé\u{81}".into(), false));
    let all: Vec<u8> = (0x80..=0xff).collect();
    let (t, whole) = text(&all);
    assert!(!whole && t.chars().count() == 128 && !t.contains('\u{fffd}'));
}

/// Whatever comes, reading it ends, and takes no more than there is.
#[test]
fn bytes_of_nobody() {
    let mut r = StdRng::seed_from_u64(293);
    let good = answer_of(&[(b"Music\\one.flac", 5, &[(0, 900)]), (b"a\\b", 1, &[])]);
    for n in 0..20_000 {
        let b: Vec<u8> = match n % 2 {
            0 => (0..r.random_range(0..200)).map(|_| r.random()).collect(),
            // a right one with some bytes turned
            _ => {
                let mut b = good.clone();
                for _ in 0..r.random_range(1..4) {
                    let at = r.random_range(0..b.len());
                    b[at] = if r.random() { r.random() } else { 0 };
                }
                b
            }
        };
        if let Some((_, _, rows)) = answer(&b, "one", 5) {
            assert!(rows.len() <= 5);
        }
        let mut got = 0;
        folders(&mut In(&b), 5, |_, _, files| {
            got += files.len();
            true
        });
        assert!(got <= b.len());
        let _ = unpack(&b, 1000);
        text(&b);
        reason(&b);
    }
}

#[test]
fn a_cut_through_a_letter_leaves_the_rest_as_it_was() {
    // a text that says it is longer than what is here: cut inside the second letter
    let mut cut = 9u32.to_le_bytes().to_vec();
    cut.extend(&"€€".as_bytes()[..4]);
    assert_eq!(start_of(&mut In(&cut)), Some("€".as_bytes().to_vec()));
    // whole, or wrong for another reason: as it came
    for bytes in [&b"ab\xe2"[..], b"\x93now\x94"] {
        let mut whole = (bytes.len() as u32).to_le_bytes().to_vec();
        whole.extend(bytes);
        assert_eq!(start_of(&mut In(&whole)), Some(bytes.to_vec()));
    }
}
