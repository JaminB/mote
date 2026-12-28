#!/usr/bin/env bash
# The fork as a directory beside the bridge, so a variant can change it. Nothing is pushed anywhere.
set -euo pipefail
rev=$(grep -o 'rev = "[0-9a-f]*"' Cargo.toml | cut -d'"' -f2)
[ -d ../lab/rqbit ] || { git clone -q https://github.com/JaminB/rqbit ../lab/rqbit; git -C ../lab/rqbit checkout -q "$rev"; }
sed -i.bak 's#^librqbit = { git = .*#librqbit = { path = "../lab/rqbit/crates/librqbit" }#' Cargo.toml
grep -n '^librqbit = ' Cargo.toml
# the same short form in the program as the git checkout has: g/rqbit-<16>/<7>
here=$(cd ../lab/rqbit && pwd)
flags=" --remap-path-prefix=$here=g/rqbit-0123456789abcdef/${rev:0:7}"
if command -v cygpath >/dev/null; then flags+=" --remap-path-prefix=$(cygpath -w "$here")=g\\rqbit-0123456789abcdef\\${rev:0:7}"; fi
printf "%s" "$flags" > ../lab/.more-rustflags
touch ../lab/.unlocked
