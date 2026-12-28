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
if [ "$1" = make ]; then mkdir "$2" || { echo 'give a new folder: keys that are there are never overwritten'; exit 1; }; fi
cd "$2"
trap 'rm -f key.tmp cert.tmp store.tmp' EXIT
hex () { od -An -v -tx1 | tr -d ' \r\n'; }

if [ "$1" = make ]; then
  printf '%s' "$(openssl rand -hex 24 | tr -d '\r')" > MOTE_APP_KEYSTORE_PASSWORD.txt
  # 50 years: Android goes on taking updates only while they are signed with this key. The name is a file's, as Git Bash would take /CN= for a path.
  printf '[req]\nprompt = no\ndistinguished_name = name\nx509_extensions = more\n[name]\nCN = Mote\n[more]\nsubjectKeyIdentifier = hash\n' > cert.tmp
  openssl req -x509 -newkey rsa:4096 -noenc -sha256 -days 18262 -config cert.tmp -keyout key.tmp -out store.tmp 2> /dev/null
  P=$(cat MOTE_APP_KEYSTORE_PASSWORD.txt) openssl pkcs12 -export -name mote -inkey key.tmp -in store.tmp -passout env:P | base64 -w0 > MOTE_APP_KEYSTORE.txt
  openssl genpkey -algorithm ed25519 -out MOTE_APP_NOTE_KEY.txt
fi

base64 -d MOTE_APP_KEYSTORE.txt > store.tmp
export P; P=$(cat MOTE_APP_KEYSTORE_PASSWORD.txt)
openssl pkcs12 -in store.tmp -passin env:P -nodes -nocerts -out key.tmp
openssl pkcs12 -in store.tmp -passin env:P -nokeys -out cert.tmp
[ "$(openssl pkey -in key.tmp -pubout)" = "$(openssl x509 -in cert.tmp -noout -pubkey)" ] || { echo 'the key and its certificate do not belong together'; exit 1; }
cert=$(openssl x509 -in cert.tmp -outform DER | sha256sum | cut -d' ' -f1)
note=$(openssl pkey -in MOTE_APP_NOTE_KEY.txt -pubout -outform DER | tail -c 32 | hex)
[[ $cert =~ ^[0-9a-f]{64}$ && $note =~ ^[0-9a-f]{64}$ ]] || { echo 'these are not the two keys'; exit 1; }
echo "release-cert.txt $cert"
echo "release-keys.txt $note"
