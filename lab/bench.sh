#!/usr/bin/env bash
# Size lab: the stand-in crypto program in several builds on one machine, run in turn. Sizes and speeds.
set -uo pipefail
cd "$(dirname "$0")/bench"
exe=""; case "${OS:-}" in Windows*) exe=.exe; export RUSTFLAGS="-C target-feature=+crt-static" ;; esac
host=$(rustc -vV | sed -n 's/^host: //p')
variants="aws:z: aws:z:bstd ring,rcsha1:z:"
for v in $variants; do
  IFS=: read -r feat opt more <<< "$v"
  label="$feat-$opt${more:+-$more}"
  if [ "$more" = bstd ]; then
    RUSTC_BOOTSTRAP=1 CARGO_PROFILE_RELEASE_OPT_LEVEL=$opt cargo build --release --locked --features "$feat" --target "$host" --target-dir "t-$label" \
      -Zbuild-std=std,panic_abort -Zbuild-std-features=optimize_for_size 2>&1 | tail -2
    mkdir -p "t-$label/release" && cp "t-$label/$host/release/lab-bench$exe" "t-$label/release/"
  else
    CARGO_PROFILE_RELEASE_OPT_LEVEL=$opt cargo build --release --locked --features "$feat" --target-dir "t-$label" 2>&1 | tail -2
  fi
  echo "BENCHSIZE $label $(wc -c < "t-$label/release/lab-bench$exe" | tr -d ' ')"
done
for round in 1 2; do
  for v in $variants; do
    IFS=: read -r feat opt more <<< "$v"
    label="$feat-$opt${more:+-$more}"
    "t-$label/release/lab-bench$exe" "$label"
  done
done
exit 0
