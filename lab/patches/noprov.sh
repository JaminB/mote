#!/usr/bin/env bash
# One TLS crypto provider for the process, installed at the start; reqwest brings none of its own. After fork.sh.
set -euo pipefail
sed -i.bak 's#rust-tls = \["reqwest/rustls"#rust-tls = ["reqwest/rustls-no-provider"#' ../lab/rqbit/crates/librqbit/Cargo.toml
grep -n '^rust-tls' ../lab/rqbit/crates/librqbit/Cargo.toml
sed -i.bak 's#^reqwest = { version = "0.13", default-features = false, features = \["rustls", #reqwest = { version = "0.13", default-features = false, features = ["rustls-no-provider", #' Cargo.toml
grep -n '^reqwest' Cargo.toml
perl -0pi -e 's/rustls::ClientConfig::builder_with_provider\(Arc::new\(\s*rustls::crypto::aws_lc_rs::default_provider\(\),\s*\)\)/rustls::ClientConfig::builder_with_provider(Arc::new(provider()))/' src/fetch.rs
cat >> src/fetch.rs <<'RS'

pub(crate) fn provider() -> rustls::crypto::CryptoProvider {
    rustls::crypto::aws_lc_rs::default_provider()
}

pub(crate) fn install_provider() {
    let _ = provider().install_default();
}
RS
perl -0pi -e 's/(pub fn program\(\) -> Result<\(\), String> \{\n)/$1    crate::fetch::install_provider();\n/' src/lib.rs
grep -n 'builder_with_provider(Arc::new(provider()))' src/fetch.rs
grep -n 'install_provider' src/lib.rs
