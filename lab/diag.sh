#!/usr/bin/env bash
# Size lab: does -C force-unwind-tables=no change what the compiler writes for a function, with panic=abort?
set -uo pipefail
d=$(mktemp -d); cd "$d"
printf '#[inline(never)]\npub fn g(x: &[u32]) -> u32 { x.iter().sum::<u32>() + x[3] }\npub fn f(x: &[u32]) -> u32 { g(x) + 1 }\n' > t.rs
for t in x86_64-unknown-linux-musl x86_64-unknown-linux-gnu; do
  for extra in "" "-C force-unwind-tables=no"; do
    rustc --crate-type lib --emit=llvm-ir,obj -C panic=abort -C opt-level=z --target $t $extra t.rs -o a 2>&1 | head -5
    echo "DIAG target=$t extra='$extra' uwtable=$(grep -c 'uwtable' a.ll) nounwind=$(grep -c 'nounwind' a.ll) eh_frame=$(readelf -S -W a.o | grep -c 'eh_frame')"
    grep '^attributes' a.ll | head -4
    rm -f a.ll a.o
  done
done
rustc -Z unstable-options --print target-spec-json --target x86_64-unknown-linux-musl 2>/dev/null | grep -i 'uwtable' || RUSTC_BOOTSTRAP=1 rustc -Z unstable-options --print target-spec-json --target x86_64-unknown-linux-musl | grep -i -E 'uwtable|static-position|panic' 
exit 0
