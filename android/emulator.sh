#!/usr/bin/env bash
# CI only: the tests on the running emulator, then the app itself as a user starts it.
# $1: yes | no, was the bridge library built? With yes the tests with the real bridge must run.
set -euo pipefail
cd "$(dirname "$0")/.."
out=emulator-out
mkdir -p "$out"
apks=android/app/build/outputs/apk
adb install -r "$apks/github/debug/app-github-debug.apk"
adb install -r "$apks/androidTest/github/debug/app-github-debug-androidTest.apk"
adb shell dumpsys package com.google.android.webview | grep -m1 versionName | tee "$out/webview.txt" || true

# `am instrument` ends with 0 whatever the tests did
run () { # <class> [more arguments]
  local name=$1; shift
  adb shell am instrument -w "$@" -e class "watch.mote.app.$name" watch.mote.app.debug.test/watch.mote.app.TestRunner | tr -d '\r' | tee "$out/$name.txt"
  grep -Eq '^OK \([1-9][0-9]* tests?\)' "$out/$name.txt"
}

adb logcat -c
trap 'adb logcat -d > "$out/log.txt"' EXIT
run PageTest
if [ "$1" = yes ]; then
  adb shell pm clear watch.mote.app.debug
  run RealBridgeTest -e bridge real
  adb shell pm clear watch.mote.app.debug
fi

adb shell am start -W -n watch.mote.app.debug/watch.mote.app.MainActivity
sleep 20
adb exec-out screencap -p > "$out/started.png"
adb shell pidof watch.mote.app.debug
# the tests' page knew the test server's token all along: the device's log must not
adb logcat -d > "$out/log.txt"
if grep -q 00112233445566778899aabbccddeeff "$out/log.txt"; then echo '::error::the token is in the log'; exit 1; fi
