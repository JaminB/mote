#!/usr/bin/env bash
# Size lab: the stand-in crypto program in several builds on one machine, run in turn. Sizes and speeds.
set -uo pipefail
cd "$(dirname "$0")/bench"
exe=""; case "${OS:-}" in Windows*) exe=.exe; export RUSTFLAGS="-C target-feature=+crt-static" ;; esac
variants="aws:z: aws:s: aws:3: aws:z:small ring:z: ring:s:"
for v in $variants; do
  IFS=: read -r feat opt small <<< "$v"
  label="$feat-$opt${small:+-small}"
  ( [ -n "$small" ] && export CFLAGS="-DOPENSSL_SMALL"
    CARGO_PROFILE_RELEASE_OPT_LEVEL=$opt cargo build --release --locked --features "$feat" --target-dir "t-$label" 2>&1 | tail -2 )
  echo "BENCHSIZE $label $(wc -c < "t-$label/release/lab-bench$exe" | tr -d ' ')"
done
for round in 1 2; do
  for v in $variants; do
    IFS=: read -r feat opt small <<< "$v"
    label="$feat-$opt${small:+-small}"
    "t-$label/release/lab-bench$exe" "$label"
  done
done
exit 0
