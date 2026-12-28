//! Is a text signed by one of Mote's release keys? Nothing else: what is signed, and what follows from it, is for who asks.

pub const SIG_LEN: usize = 64;

pub fn hex32(s: &str) -> Option<[u8; 32]> {
    if s.len() != 64 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, o) in out.iter_mut().enumerate() {
        *o = u8::from_str_radix(&s[i * 2..i * 2 + 2], 16).ok()?;
    }
    Some(out)
}

/// Public keys: 64 hex digits per line; `#` comments and blank lines skipped. No key: no updates.
pub fn keys(text: &str) -> Vec<[u8; 32]> {
    text.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .filter_map(hex32)
        .collect()
}

/// Is `sig` an Ed25519 signature over exactly these manifest bytes by one of the keys?
pub fn verify(keys: &[[u8; 32]], manifest: &[u8], sig: &[u8]) -> bool {
    use aws_lc_rs::signature::{UnparsedPublicKey, ED25519};
    sig.len() == SIG_LEN
        && keys.iter().any(|k| {
            UnparsedPublicKey::new(&ED25519, k)
                .verify(manifest, sig)
                .is_ok()
        })
}
