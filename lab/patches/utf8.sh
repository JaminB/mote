#!/usr/bin/env bash
# For the size only: names in a torrent are read as UTF-8, with no guess at an older character set. After fork.sh.
set -euo pipefail
f=../lab/rqbit/crates/librqbit_core/src/torrent_metainfo.rs
perl -0pi -e 's/encoding\.decode\(part\)\.0/String::from_utf8_lossy(part)/; s/self\.encoding\.decode\(n\.as_ref\(\)\)\.0/String::from_utf8_lossy(n.as_ref())/; s/(pub fn detect_encoding\(&self\) -> &\x27static Encoding \{\r?\n)/$1        if true {\n            return encoding_rs::UTF_8;\n        }\n/' $f
grep -n 'from_utf8_lossy\|return encoding_rs::UTF_8' $f
[ "$(grep -c 'from_utf8_lossy\|return encoding_rs::UTF_8' $f)" = 3 ]
