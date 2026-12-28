#!/usr/bin/env bash
# CI only: a signed release on the running emulator, as a user starts it. $1: the release, $2: a debug build to compare with.
# A release may not be opened by a debugger's page and does not write the page's console into the device's log.
set -euo pipefail
cd "$(dirname "$0")/.."
out=emulator-out
mkdir -p "$out"

start () { # <package> <name>: runs, for 20 s
  adb logcat -c
  adb shell am start -W -n "$1/watch.mote.app.MainActivity"
  sleep 20
  adb logcat -d > "$out/$2.txt"
  adb exec-out screencap -p > "$out/$2.png"
  pid=$(adb shell pidof "$1" | tr -d '\r')
  [ -n "$pid" ] || { echo "::error::$1 does not run"; exit 1; }
  adb shell cat /proc/net/unix > "$out/$2-sockets.txt"
}
door () { grep -q "webview_devtools_remote_$pid\$" <(tr -d '\r' < "$out/$1-sockets.txt"); }

adb install "$1"
adb install "$2"
start watch.mote.app.debug debug
door debug || { echo '::error::the debug build has no door for a debugger either: this check proves nothing'; exit 1; }
adb shell am force-stop watch.mote.app.debug
start watch.mote.app release
if door release; then echo '::error::a debugger can open the page of a release'; exit 1; fi
if grep -q 'mote-page' "$out/release.txt"; then echo '::error::a release writes the console of its page into the log'; exit 1; fi
if adb shell run-as watch.mote.app id > /dev/null 2>&1; then echo '::error::a release can be entered (run-as)'; exit 1; fi
if grep -E 'Process: watch\.mote\.app, PID|>>> watch\.mote\.app <<<|ANR in watch\.mote\.app[ (:]' "$out/release.txt"; then echo '::error::the release fell over'; exit 1; fi
echo 'the release runs; no debugger, no console, no way in'
