#!/usr/bin/env bash
# CI only: the tests on the running emulator, then the app itself as a user starts it.
set -euo pipefail
cd "$(dirname "$0")/.."
out=emulator-out
mkdir -p "$out"
apks=android/app/build/outputs/apk
adb install -r "$apks/github/debug/app-github-debug.apk"
adb install -r "$apks/androidTest/github/debug/app-github-debug-androidTest.apk"
adb shell dumpsys package com.google.android.webview | grep -m1 versionName | tee "$out/webview.txt" || true

adb logcat -c
adb shell am instrument -w watch.mote.app.debug.test/watch.mote.app.TestRunner | tee "$out/tests.txt"

adb shell am start -W -n watch.mote.app.debug/watch.mote.app.MainActivity
sleep 20
adb exec-out screencap -p > "$out/started.png"
adb logcat -d > "$out/log.txt"

# `am instrument` ends with 0 whatever the tests did
tr -d '\r' < "$out/tests.txt" | grep -Eq '^OK \([1-9][0-9]* tests?\)'
# the tests' page knew the test server's token all along: the device's log must not
if grep -q 00112233445566778899aabbccddeeff "$out/log.txt"; then echo '::error::the token is in the log'; exit 1; fi
adb shell pidof watch.mote.app.debug
