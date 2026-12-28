#!/usr/bin/env bash
# CI only: signs a release of the app, in a job that builds nothing. $1: the unsigned APK, $2: the signed one.
# The key: MOTE_APP_KEYSTORE (a PKCS12 file in base64, one key in it) and MOTE_APP_KEYSTORE_PASSWORD. It lies on the runner's disk
# only while apksigner runs, and nothing here prints it.
set -euo pipefail
tools="$ANDROID_HOME/build-tools/36.0.0"
[ -n "${MOTE_APP_KEYSTORE:-}" ] && [ -n "${MOTE_APP_KEYSTORE_PASSWORD:-}" ] || { echo '::error::no key for the app (MOTE_APP_KEYSTORE, MOTE_APP_KEYSTORE_PASSWORD)'; exit 1; }
"$tools/zipalign" -c -P 16 4 "$1"
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
(umask 077; printf '%s' "$MOTE_APP_KEYSTORE" | base64 -d > "$dir/key.p12")
"$tools/apksigner" sign --ks "$dir/key.p12" --ks-type PKCS12 --ks-pass env:MOTE_APP_KEYSTORE_PASSWORD --out "$2" "$1"
rm -f "$2.idsig"
