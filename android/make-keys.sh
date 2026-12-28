#!/usr/bin/env bash
# Makes the two keys for releases of Mote's Android app, on the owner's own computer. Needs openssl (Git Bash has it).
#
#   bash make-keys.sh make <new folder>     writes three files, each named after the secret it is for in GitHub's environment `app-release`
#   bash make-keys.sh check <folder>        opens the files again, a copy for example, and says which public lines they belong to
#
# What it prints is public and belongs into android/release-cert.txt and android/release-keys.txt. The files are secret: whoever has
# them can sign an app that phones take for Mote. The trial of a release (android-release.yml) makes its throwaway keys with this too.
set -euo pipefail
umask 077
[ $# = 2 ] && [[ $1 = make || $1 = check ]] || { echo 'usage: bash make-keys.sh make|check <folder>'; exit 2; }
if [ "$1" = make ]; then
  if [ -e "$2" ]; then echo 'give a new folder: keys that are there are never overwritten'; exit 1; fi
  [ -d "$(dirname "$2")" ] || { echo "there is no folder $(dirname "$2") to put it in"; exit 1; }
  mkdir "$2"
fi
[ -d "$2" ] || { echo "there is no folder $2"; exit 1; }
to=$(cd "$2" && pwd)
# What is open for a moment lies here on the computer, never beside a copy on a stick, where a deleted file can be read again.
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
hex () { od -An -v -tx1 | tr -d ' \r\n'; }

if [ "$1" = make ]; then
  printf '%s' "$(openssl rand -hex 24 | tr -d '\r')" > "$to/MOTE_APP_KEYSTORE_PASSWORD.txt"
  # 50 years: Android goes on taking updates only while they are signed with this key. The name is a file's, as Git Bash would take /CN= for a path.
  printf '[req]\nprompt = no\ndistinguished_name = name\nx509_extensions = more\n[name]\nCN = Mote\n[more]\nsubjectKeyIdentifier = hash\n' > config
  openssl req -x509 -newkey rsa:4096 -noenc -sha256 -days 18262 -config config -keyout key -out cert 2> /dev/null
  P=$(cat "$to/MOTE_APP_KEYSTORE_PASSWORD.txt") openssl pkcs12 -export -name mote -inkey key -in cert -passout env:P | base64 -w0 > "$to/MOTE_APP_KEYSTORE.txt"
  openssl genpkey -algorithm ed25519 > "$to/MOTE_APP_NOTE_KEY.txt"
fi

for f in MOTE_APP_KEYSTORE MOTE_APP_KEYSTORE_PASSWORD MOTE_APP_NOTE_KEY; do [ -s "$to/$f.txt" ] || { echo "$f.txt is not there, or empty"; exit 1; }; done
base64 -d "$to/MOTE_APP_KEYSTORE.txt" > store
export P; P=$(cat "$to/MOTE_APP_KEYSTORE_PASSWORD.txt")
openssl pkcs12 -in store -passin env:P -nodes -nocerts -out key
openssl pkcs12 -in store -passin env:P -nokeys -out cert
[ "$(openssl pkey -in key -pubout)" = "$(openssl x509 -in cert -noout -pubkey)" ] || { echo 'the key and its certificate do not belong together'; exit 1; }
app=$(openssl x509 -in cert -outform DER | sha256sum | cut -d' ' -f1)
note=$(openssl pkey -pubout -outform DER < "$to/MOTE_APP_NOTE_KEY.txt" | tail -c 32 | hex)
[[ $app =~ ^[0-9a-f]{64}$ && $note =~ ^[0-9a-f]{64}$ ]] || { echo 'these are not the two keys'; exit 1; }
echo "release-cert.txt $app"
echo "release-keys.txt $note"
