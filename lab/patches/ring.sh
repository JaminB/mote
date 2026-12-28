#!/usr/bin/env bash
# ring in place of aws-lc-rs, for the size only: the pairing key becomes single-use here. After noprov.sh.
set -euo pipefail
f=../lab/rqbit
sed -i.bak 's#^aws-lc-rs = { workspace = true, optional = true }#ring = { version = "0.17", optional = true }#; s#^sha1-ring = \["aws-lc-rs"\]#sha1-ring = ["ring"]#' $f/crates/sha1w/Cargo.toml
sed -i.bak 's/aws_lc_rs/ring/g' $f/crates/sha1w/src/lib.rs
grep -n 'ring' $f/crates/sha1w/Cargo.toml
sed -i.bak 's#^aws-lc-rs = .*#ring = "0.17"#; s#^rustls = { version = "0.23", default-features = false, features = \["aws_lc_rs", #rustls = { version = "0.23", default-features = false, features = ["ring", #' Cargo.toml
grep -n '^ring\|^rustls' Cargo.toml
grep -rl 'aws_lc_rs' src | xargs sed -i.bak 's/aws_lc_rs/ring/g'
perl -0pi -e 's/ring::rand::fill\(&mut b\)/ring::rand::SecureRandom::fill(&ring::rand::SystemRandom::new(), &mut b)/; s/key: agreement::PrivateKey,/key: std::sync::Mutex<Option<agreement::EphemeralPrivateKey>>,/; s/agreement::PrivateKey::generate\(&agreement::X25519\)/agreement::EphemeralPrivateKey::generate(&agreement::X25519, &ring::rand::SystemRandom::new())/; s/Ok\(KeyPair \{ key, pk \}\)/Ok(KeyPair { key: std::sync::Mutex::new(Some(key)), pk })/; s/agreement::agree\(&self\.key, peer, \(\), \|s\| Ok\(s\.to_vec\(\)\)\)\s*\.ok\(\)/agreement::agree_ephemeral(self.key.lock().ok()?.take()?, &peer, |s| s.to_vec()).ok()/' src/nearby.rs
grep -n 'EphemeralPrivateKey\|agree_ephemeral\|SecureRandom' src/nearby.rs
