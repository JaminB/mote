#!/usr/bin/env bash
# Size lab: one RESULT line for a built program, and its sections.
#   bash ../lab/report.sh <id> <target> <program>
set -uo pipefail
id=$1; target=$2; prog=$3
raw=$(wc -c < "$prog" | tr -d ' ')
d=$(mktemp -d)
name=mote-bridge; case $prog in *.exe) name=mote-bridge.exe ;; esac
cp "$prog" "$d/$name"
n() { wc -c < "$1" | tr -d ' '; }
line="RESULT id=$id target=$target raw=$raw"
if [ "$name" = mote-bridge ]; then
  ( cd "$d" && tar --format=ustar -cf b.tar mote-bridge 2>/dev/null || tar --format ustar -cf b.tar mote-bridge )
  ( cd "$d" && tar --format=ustar -czf rel.tar.gz mote-bridge 2>/dev/null || tar --format ustar -czf rel.tar.gz mote-bridge )
  line+=" targz=$(n "$d/rel.tar.gz")"
  src="$d/b.tar"
else
  src="$d/$name"
fi
gzip -9 -k -c "$src" > "$d/g9" && line+=" gz9=$(n "$d/g9")"
command -v zopfli >/dev/null && zopfli -c "$src" > "$d/zo" && line+=" zopfli=$(n "$d/zo")"
command -v xz >/dev/null && xz -9e -k -c "$src" > "$d/xz" && line+=" xz=$(n "$d/xz")"
command -v zstd >/dev/null && zstd -q -19 -c "$src" > "$d/zs" && line+=" zstd19=$(n "$d/zs")"
command -v brotli >/dev/null && brotli -q 11 -c "$src" > "$d/br" && line+=" brotli=$(n "$d/br")"
echo "$line"
echo "PATHS id=$id rustup=$(grep -a -c 'rustup' "$prog") runner=$(grep -a -o '[A-Za-z]:[\\/]Users[\\/]runner[a-z]*\|/home/runner\|/Users/runner' "$prog" | wc -l | tr -d ' ') sample=$(grep -a -o '[A-Za-z/:\\._-]*rustup[A-Za-z0-9/:\\._-]*' "$prog" | head -1)"
echo "$line" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
size=$(ls "$(rustc --print sysroot)"/lib/rustlib/*/bin/llvm-size* 2>/dev/null | head -1)
if [ -n "$size" ]; then echo "SECTIONS id=$id"; "$size" -A "$prog" | awk 'NF>=2 && $2+0 > 0 { printf "SEC %s %s %d\n", "'"$id"'", $1, $2 }'; fi
rm -rf "$d"
exit 0
