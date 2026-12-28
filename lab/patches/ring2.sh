#!/usr/bin/env bash
# ring's SHA-1 has no fast path, so pieces are hashed by the `sha1` crate here (it uses the processor's SHA instructions). After ring.sh.
set -euo pipefail
f=../lab/rqbit/crates/sha1w
sed -i.bak 's#^sha1-ring = \["ring"\]#sha1-ring = ["ring", "sha1"]#; s#^ring = { version = "0.17", optional = true }#ring = { version = "0.17", optional = true }\nsha1 = { version = "0.10", optional = true }#' $f/Cargo.toml
sed -i.bak 's#^pub type Sha1 = ring_impl::Sha1Ring;#pub type Sha1 = rc_impl::Sha1Rc;#' $f/src/lib.rs
cat >> $f/src/lib.rs <<'RS'

#[cfg(feature = "sha1-ring")]
mod rc_impl {
    use super::ISha1;
    use sha1::Digest;

    pub struct Sha1Rc {
        h: sha1::Sha1,
    }

    impl ISha1 for Sha1Rc {
        fn new() -> Self {
            Self { h: sha1::Sha1::new() }
        }

        fn update(&mut self, buf: &[u8]) {
            self.h.update(buf);
        }

        fn finish(self) -> [u8; 20] {
            self.h.finalize().into()
        }
    }
}
RS
grep -n 'sha1' $f/Cargo.toml; grep -n 'pub type Sha1 ' $f/src/lib.rs
