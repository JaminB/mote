#!/usr/bin/env bash
# What makes an APK large: its largest parts as they lie in it (compressed), as a table. $1: the APK.
set -euo pipefail
echo "### The largest parts of $(basename "$1")"
echo
echo '| Part | Bytes in the APK |'
echo '| --- | ---: |'
# the page's files by folder, all dex files as one, everything else by its name
unzip -v "$1" | awk '
  NF >= 8 && length($7) == 8 && $7 != "--------" {
    name = $8
    if (name ~ /^assets\/www\/[^\/]+\//) { split(name, p, "/"); name = p[1] "/" p[2] "/" p[3] "/" }
    else if (name ~ /^classes[0-9]*\.dex$/) name = "classes*.dex"
    size[name] += $3
  }
  END { for (n in size) printf "%d %s\n", size[n], n }' | sort -rn | sed -n 1,10p | while read -r bytes name; do echo "| \`$name\` | $bytes |"; done
