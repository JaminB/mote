// MD5 (RFC 1321) of a short text: the sign-in has one in it. It protects nothing, and nothing else here uses it.

const TURNS: [[u32; 4]; 4] = [
    [7, 12, 17, 22],
    [5, 9, 14, 20],
    [4, 11, 16, 23],
    [6, 10, 15, 21],
];

/// As 32 lower-case hex digits.
pub fn hex(text: &[u8]) -> String {
    let mut all = text.to_vec();
    all.push(0x80);
    all.resize((all.len() + 8).next_multiple_of(64) - 8, 0);
    all.extend((text.len() as u64 * 8).to_le_bytes());
    let mut sum: [u32; 4] = [0x6745_2301, 0xefcd_ab89, 0x98ba_dcfe, 0x1032_5476];
    for block in all.chunks(64) {
        let word = |i: usize| u32::from_le_bytes([0, 1, 2, 3].map(|n| block[4 * i + n]));
        let [mut a, mut b, mut c, mut d] = sum;
        for i in 0..64 {
            let (f, at) = match i / 16 {
                0 => ((b & c) | (!b & d), i),
                1 => ((d & b) | (!d & c), 5 * i + 1),
                2 => (b ^ c ^ d, 3 * i + 5),
                _ => (c ^ (b | !d), 7 * i),
            };
            // the RFC's own definition of its 64 constants
            let k = (((i + 1) as f64).sin().abs() * 4_294_967_296.0) as u32;
            let x = [a, f, k, word(at % 16)];
            let x = x.into_iter().fold(0, u32::wrapping_add);
            let next = b.wrapping_add(x.rotate_left(TURNS[i / 16][i % 4]));
            (a, d, c, b) = (d, c, b, next);
        }
        for (s, x) in sum.iter_mut().zip([a, b, c, d]) {
            *s = s.wrapping_add(x);
        }
    }
    let bytes = sum.iter().flat_map(|s| s.to_le_bytes());
    bytes.map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::hex;

    /// The RFC's own, and lengths around the edge of a block.
    #[test]
    fn sums() {
        for (text, sum) in [
            ("", "d41d8cd98f00b204e9800998ecf8427e"),
            ("a", "0cc175b9c0f1b6a831c399e269772661"),
            ("abc", "900150983cd24fb0d6963f7d28e17f72"),
            ("message digest", "f96b697d7cb7938d525a2f31aaf161d0"),
            (
                "12345678901234567890123456789012345678901234567890123456789012345678901234567890",
                "57edf4a22be3c955ac49da2e2107b67a",
            ),
        ] {
            assert_eq!(hex(text.as_bytes()), sum);
        }
        let all: std::collections::HashSet<_> = (54..67).map(|n| hex(&vec![b'a'; n])).collect();
        assert_eq!(all.len(), 13);
    }
}
