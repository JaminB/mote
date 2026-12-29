// The id of a folder at a source, as it was listed once: 40 hex digits like a torrent's hash, worked out only here and only over
// input the layer would take as rows.

use aws_lc_rs::digest::{Context, SHA256};

/// One file of the list.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Listed {
    pub name: String,
    pub size: u64,
    /// The name's bytes as they came, when they were not UTF-8.
    pub raw: Option<Vec<u8>>,
}

/// In the order that numbers the files, or `None`: a name stands there twice.
pub fn sorted(files: Vec<Listed>) -> Option<Vec<Listed>> {
    // names alone, by reference: a sort the program has anyway. It goes by their bytes
    let mut names: Vec<&String> = files.iter().map(|f| &f.name).collect();
    names.sort();
    let at = files.iter().map(|f| names.binary_search(&&f.name).ok());
    let at = at.collect::<Option<Vec<usize>>>()?;
    let mut out: Vec<Option<Listed>> = files.iter().map(|_| None).collect();
    // of a name that stands there twice both find the same place, and another stays empty
    for (f, at) in files.into_iter().zip(at) {
        out[at] = Some(f);
    }
    out.into_iter().collect()
}

/// `files` as `sorted` gives them. Every part carries its length and the count comes first, so no two inputs give the same bytes.
/// `k`: 16 random bytes made with the item, without which the id would prove a guess at where it came from.
pub fn id(k: &[u8; 16], network: &str, source: &str, folder: &str, files: &[Listed]) -> String {
    let mut c = Context::new(&SHA256);
    let number = |c: &mut Context, n: u64| c.update(&n.to_be_bytes());
    let part = |c: &mut Context, x: &[u8]| {
        number(c, x.len() as u64);
        c.update(x);
    };
    part(&mut c, b"mote-net-1");
    part(&mut c, k);
    for x in [network, source, folder] {
        part(&mut c, x.as_bytes());
    }
    number(&mut c, files.len() as u64);
    for f in files {
        part(&mut c, f.name.as_bytes());
        number(&mut c, f.size);
        part(&mut c, f.raw.as_deref().unwrap_or(&[]));
    }
    crate::nearby::hex(&c.finish().as_ref()[..20])
}

const URL64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// 16 bytes as 22 characters of base64url.
pub fn text(b: &[u8; 16]) -> String {
    let n = u128::from_be_bytes(*b);
    // 128 bits: 21 characters of 6 and one of the last 2, filled up with zeros
    let six = |i: u32| match i {
        0..=20 => (n >> (122 - 6 * i)) & 63,
        _ => (n & 3) << 4,
    };
    (0..22).map(|i| URL64[six(i) as usize] as char).collect()
}

/// The other way round; only the one form `text` gives.
pub fn bytes(s: &str) -> Option<[u8; 16]> {
    if s.len() != 22 {
        return None;
    }
    let mut n: u128 = 0;
    for (i, c) in s.bytes().enumerate() {
        let six = URL64.iter().position(|x| *x == c)? as u128;
        n = match i {
            0..=20 => (n << 6) | six,
            _ => (n << 2) | (six >> 4),
        };
    }
    let b = n.to_be_bytes();
    (text(&b) == s).then_some(b)
}

#[cfg(test)]
mod tests {
    use super::*;

    const K: [u8; 16] = [7; 16];
    fn f(name: &str, size: u64) -> Listed {
        Listed {
            name: name.into(),
            size,
            raw: None,
        }
    }
    fn of(files: &[Listed]) -> String {
        id(&K, "example", "someone", "Music\\Album", files)
    }

    /// Worked out once more by hand, from the text of the specification.
    #[test]
    fn as_it_is_specified() {
        let mut all = Vec::new();
        let p = |v: &mut Vec<u8>, x: &[u8]| {
            v.extend((x.len() as u64).to_be_bytes());
            v.extend(x);
        };
        for x in [
            &b"mote-net-1"[..],
            &K,
            b"example",
            b"someone",
            b"Music\\Album",
        ] {
            p(&mut all, x);
        }
        all.extend(2u64.to_be_bytes());
        p(&mut all, b"a.mp3");
        all.extend(5u64.to_be_bytes());
        p(&mut all, b"");
        p(&mut all, b"b.mp3");
        all.extend(6u64.to_be_bytes());
        p(&mut all, b"b\xff.mp3");
        let want = aws_lc_rs::digest::digest(&SHA256, &all);
        let raw = Listed {
            raw: Some(b"b\xff.mp3".to_vec()),
            ..f("b.mp3", 6)
        };
        let got = of(&[f("a.mp3", 5), raw]);
        assert_eq!(got, crate::nearby::hex(&want.as_ref()[..20]));
        assert_eq!(got.len(), 40);
    }

    #[test]
    fn everything_counts() {
        let base = of(&[f("a", 1), f("b", 2)]);
        let raw = Listed {
            raw: Some(b"b".to_vec()),
            ..f("b", 2)
        };
        let l = [f("a", 1), f("b", 2)];
        for other in [
            of(&[f("a", 1)]),
            of(&[f("a", 1), f("b", 3)]),
            of(&[f("a", 1), raw]),
            // what a separator between the parts would let collide
            of(&[f("a\n1\nb", 2)]),
            id(&[8; 16], "example", "someone", "Music\\Album", &l),
            id(&K, "shelf", "someone", "Music\\Album", &l),
            id(&K, "example", "someoneMusic", "\\Album", &l),
        ] {
            assert_ne!(base, other);
        }
    }

    #[test]
    fn the_order_is_that_of_the_bytes_and_a_name_stands_once() {
        let s = sorted(vec![f("b", 1), f("B", 2), f("é", 3), f("a", 4)]).unwrap();
        let names: Vec<_> = s.iter().map(|x| x.name.as_str()).collect();
        assert_eq!(names, ["B", "a", "b", "é"]);
        assert_eq!(sorted(vec![f("a", 1), f("b", 1), f("a", 2)]), None);
    }

    #[test]
    fn sixteen_bytes_as_text() {
        for b in [[0; 16], [255; 16], K, *b"0123456789abcdef"] {
            let t = text(&b);
            assert_eq!(t.len(), 22);
            assert_eq!(bytes(&t), Some(b));
        }
        let zeros = "A".repeat(21);
        for bad in ["", &zeros, &format!("{zeros}B"), &format!("{zeros}+")] {
            assert_eq!(bytes(bad), None, "{bad}");
        }
    }
}
