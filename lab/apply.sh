#!/usr/bin/env bash
# Size lab: turns the knobs of one variant. Run in bridge/, after "Short source paths" (it adds to that RUSTFLAGS).
#   bash ../lab/apply.sh <target> <knob>...
set -euo pipefail
target=$1; shift
win=false; [ "$target" = x86_64-pc-windows-msvc ] && win=true
rf="${RUSTFLAGS:-}"
cargs=""
cflags=""
out() { echo "$1=$2" >> "$GITHUB_ENV"; echo "  $1=$2"; }
for k in "$@"; do
  echo "knob: $k"
  case $k in
    base) ;;
    sym) out CARGO_PROFILE_RELEASE_STRIP false; $win && out CARGO_PROFILE_RELEASE_DEBUG line-tables-only ;;
    opt-s) out CARGO_PROFILE_RELEASE_OPT_LEVEL s ;;
    # the C runtime's universal part from the system (ucrtbase.dll, in every Windows 10 and 11); vcruntime stays inside
    ucrt) rf+=" -C link-arg=/NODEFAULTLIB:libucrt.lib -C link-arg=/DEFAULTLIB:ucrt.lib" ;;
    # aws-lc without its large precomputed tables
    small) cflags+=" -DOPENSSL_SMALL" ;;
    idna) cargo update -p idna_adapter --precise 1.1.0 ;;
    relr) rf+=" -C link-arg=-Wl,-z,pack-relative-relocs" ;;
    packrel) rf+=" -C link-arg=-Wl,--pack-dyn-relocs=android" ;;
    nounwind) rf+=" -C force-unwind-tables=no"; cflags+=" -fno-asynchronous-unwind-tables -fno-unwind-tables" ;;
    nounwind-rs) rf+=" -C force-unwind-tables=no" ;;
    nounwind-c) cflags+=" -fno-asynchronous-unwind-tables -fno-unwind-tables" ;;
    icfa) rf+=" -C link-arg=-Wl,--icf=all" ;;
    # a stable compiler that takes the unstable options: the version can be pinned like any stable one
    bstd) out RUSTC_BOOTSTRAP 1; cargs+=" -Zbuild-std=std,panic_abort -Zbuild-std-features=optimize_for_size" ;;
    bstd-bt) out RUSTC_BOOTSTRAP 1; cargs+=" -Zbuild-std=std,panic_abort -Zbuild-std-features=optimize_for_size,backtrace" ;;
    # with the standard library's sources installed, their place on the build machine gets into the program
    srcmap) src="$(rustc --print sysroot)"; if $win; then rf+=" --remap-path-prefix=$src\\lib\\rustlib\\src\\rust=/rustc/s"; else rf+=" --remap-path-prefix=$src/lib/rustlib/src/rust=/rustc/s"; fi ;;
    vfe) rf+=" -Zvirtual-function-elimination" ;;
    bstd0) out RUSTC_BOOTSTRAP 1; cargs+=" -Zbuild-std=std,panic_abort" ;;
    bstdu) out RUSTC_BOOTSTRAP 1; cargs+=" -Zbuild-std=std,panic_unwind,panic_abort -Zbuild-std-features=optimize_for_size,panic-unwind" ;;
    outline) rf+=" -C llvm-args=-enable-machine-outliner" ;;
    inl0) rf+=" -C llvm-args=-inline-threshold=0" ;;
    traceoff) sed -i.bak 's/release_max_level_info/release_max_level_off/' Cargo.toml; grep -n release_max Cargo.toml ;;
    icf) rf+=" -C link-arg=-fuse-ld=lld -C link-arg=-Wl,--icf=all" ;;
    nobuildid) rf+=" -C link-arg=-Wl,--build-id=none" ;;
    nstd) cargs+=" -Zbuild-std=std,panic_abort -Zbuild-std-features=optimize_for_size" ;;
    imm) cargs+=" -Zpanic-immediate-abort"; out CARGO_PROFILE_RELEASE_PANIC immediate-abort ;;
    loc) rf+=" -Zlocation-detail=none" ;;
    fmt) rf+=" -Zfmt-debug=none" ;;
    linkargs) rf+=" --print=link-args" ;;
    patch:*) p="../lab/patches/${k#patch:}"; if [ -f "$p.sh" ]; then bash "$p.sh"; else git apply --verbose "$p.diff"; fi ;;
    *) echo "unknown knob $k"; exit 1 ;;
  esac
done
[ -f ../lab/.more-rustflags ] && rf+="$(cat ../lab/.more-rustflags)"
out RUSTFLAGS "$rf"
out LAB_CARGO_ARGS "$cargs"
if [ -f ../lab/.unlocked ]; then out LAB_LOCKED ""; else out LAB_LOCKED --locked; fi
if [ -n "$cflags" ]; then
  if [ "$target" = universal-apple-darwin ]; then ts="aarch64-apple-darwin x86_64-apple-darwin"; else ts=$target; fi
  for t in $ts; do
    v="CFLAGS_${t//-/_}"
    out "$v" "${!v:-}$cflags"
  done
fi
