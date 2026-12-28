#!/usr/bin/env bash
# CI only: PlayTest and outside.mjs on the running emulator, with the real bridge and films that come from this machine (films.py).
# The emulator itself sometimes dies under a film, or its connection breaks before the first. Then, and only when no check had failed, it leaves dead=yes for the workflow's
# second try; a film that stands still is a failure at once. $1: 1 | 2, which try.
set -uo pipefail
cd "$(dirname "$0")/.."
out=emulator-out/$1
mkdir -p "$out"
apks=android/app/build/outputs/apk
app=watch.mote.app.debug

alive () { [ "$(timeout 20 adb shell getprop sys.boot_completed 2> /dev/null | tr -d '\r')" = 1 ]; }

root () { # adb as root; right after the start its connection can still close under the question
  local i
  for i in $(seq 20); do
    adb root > /dev/null 2>&1 || true
    timeout 30 adb wait-for-device || true
    if [ "$(timeout 20 adb shell id -u 2> /dev/null | tr -d '\r')" = 0 ]; then return 0; fi
    sleep 2
  done
  echo '::error::adb does not become root'
  return 1
}

# The runner's own servers under a public address, since the bridge asks no tracker in a private network. What is not led to them
# is refused: the torrents are ordinary ones, so the bridge also asks Mote's public trackers and the DHT.
films () {
  python3 android/films.py > "$out/films.txt" 2>&1 &
  root || return 1
  adb shell iptables -t nat -A OUTPUT -p tcp -d 93.184.216.35 --dport 80 -j DNAT --to-destination 10.0.2.2:8081 || return 1
  adb shell "iptables -A OUTPUT -o lo -j ACCEPT && iptables -A OUTPUT -d 10.0.2.2 -j ACCEPT && iptables -A OUTPUT -d 10.0.2.15 -j ACCEPT && iptables -A OUTPUT -j REJECT && ip6tables -A OUTPUT -o lo -j ACCEPT && ip6tables -A OUTPUT -j REJECT" || return 1
  local i # the network comes some seconds after the start; without it the last line would prove nothing
  for i in $(seq 30); do
    adb shell 'toybox nc -w 5 10.0.2.2 8081 < /dev/null' && break
    # Android can lose the Wi-Fi's default route while it starts ("Error adding route" of netd) and does not ask for it again
    if [ "$i" = 10 ]; then adb shell svc wifi disable; sleep 2; adb shell svc wifi enable; fi
    sleep 2
  done
  [ "$i" -lt 30 ] || { echo '::error::the films are not in reach'; return 1; }
  if adb shell 'toybox nc -w 5 1.1.1.1 80 < /dev/null'; then echo '::error::the outside is still in reach'; return 1; fi
}

pictures () {
  local f
  for f in $(timeout 20 adb shell 'ls /data/local/tmp/play*.png' 2> /dev/null | tr -d '\r'); do timeout 20 adb pull "$f" "$out/"; done > /dev/null 2>&1
}

test_it () {
  adb install -r "$apks/github/debug/app-github-debug.apk" || return 1
  adb install -r "$apks/androidTest/github/debug/app-github-debug-androidTest.apk" || return 1
  adb shell pm grant $app android.permission.POST_NOTIFICATIONS || return 1
  adb shell settings put secure immersive_mode_confirmations confirmed || return 1 # Android's own card at the first full screen takes the back key
  bash android/quiet.sh || return 1
  films || return 1
  adb logcat >> "$out/log.txt" &
  (while sleep 15; do pictures; done) & # as they come: the emulator may not live to the end
  # Not a word, and before the time was up (124): the connection to the emulator broke before anything of Mote ran. After "adb root" it does
  # that once more some seconds later, when Android is slow to start. Then it is asked again, on the new connection.
  local i code
  for i in 1 2 3; do
    timeout 900 adb shell am instrument -w -e bridge real -e class watch.mote.app.PlayTest $app.test/watch.mote.app.TestRunner | tr -d '\r' | tee "$out/PlayTest.txt"
    code=${PIPESTATUS[0]}
    unheard=no
    if [ "$code" = 124 ] || [ -s "$out/PlayTest.txt" ]; then break; fi
    unheard=yes
    sleep 5
    timeout 60 adb wait-for-device || break
    adb logcat >> "$out/log.txt" &
  done
  pictures
  grep -Eq '^OK \(1 test\)' "$out/PlayTest.txt" || return 1
  timeout 1500 node android/outside.mjs "$out" | tee "$out/outside.txt"
  return "${PIPESTATUS[0]}"
}

unheard=no
test_it
passed=$?
sleep 2
kill $(jobs -p) 2> /dev/null
timeout 60 adb logcat -d >> "$out/log.txt" 2> /dev/null # what Android still holds: the log above may have broken off
ran=(); [ $passed = 0 ] && ran=(--ran)
node scripts/android-log.mjs "$out/log.txt" "${ran[@]}" || exit 1
[ $passed = 0 ] && exit 0
if ! grep -hq '^FAILED' "$out/PlayTest.txt" "$out/outside.txt" 2> /dev/null && { [ $unheard = yes ] || grep -q 'System has crashed' "$out/PlayTest.txt" 2> /dev/null || ! alive; }; then
  echo "::warning::the emulator itself died under a film, or lost its connection before one (try $1)"
  if [ "$1" = 1 ]; then echo dead=yes >> "$GITHUB_OUTPUT"; exit 0; fi
fi
exit 1
