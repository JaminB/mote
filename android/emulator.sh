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
adb shell pm grant watch.mote.app.debug android.permission.POST_NOTIFICATIONS || true # older Androids have none
adb shell dumpsys package com.google.android.webview | grep -m1 versionName | tee "$out/webview.txt" || true

# `am instrument` ends with 0 whatever the tests did
run () { # <class> [more arguments]
  local name=$1; shift
  local try
  for try in 1 2; do
    adb shell am instrument -w "$@" -e class "watch.mote.app.$name" watch.mote.app.debug.test/watch.mote.app.TestRunner | tr -d '\r' | tee "$out/$name.txt" || true
    # the emulator's Android itself fell over (seen with API 29), which says nothing about the app: once more, and only then
    grep -q 'System has crashed' "$out/$name.txt" || break
    echo "::warning::the emulator's system crashed in $name"
    sleep 60
    adb wait-for-device
    until [ "$(adb shell getprop sys.boot_completed | tr -d '\r')" = 1 ] && adb shell pm path watch.mote.app.debug > /dev/null; do sleep 5; done
  done
  grep -Eq '^OK \([1-9][0-9]* tests?\)' "$out/$name.txt"
}

adb logcat -c
trap 'adb logcat -d > "$out/log.txt"' EXIT
bad=0
if [ "$(adb shell getprop ro.build.version.sdk | tr -d '\r')" -lt 30 ]; then
  run OldDeviceTest || bad=1
else
  run PageTest || bad=1
  run FilesTest || bad=1
  run WorkTest || bad=1
  run ArrivalsTest || bad=1
  run HostileTest || bad=1
  if [ "$1" = yes ]; then
    adb shell pm clear watch.mote.app.debug
    run RealBridgeTest -e bridge real || bad=1
    mv "$out/HostileTest.txt" "$out/HostileTest-stand-in.txt"
    run HostileTest -e bridge real || bad=1
  fi
  # A second build of the same code over the first: the same key, and the library is still there, the bridge's settings too. Once there
  # is a published APK, that one goes in first.
  with=(); [ "$1" = yes ] && with=(-e bridge real)
  adb shell pm clear watch.mote.app.debug
  run UpdateTest#before "${with[@]}" || bad=1
  adb install -r android/next.apk || bad=1
  adb shell dumpsys package watch.mote.app.debug > "$out/package.txt"
  grep -q 'versionCode=2 ' "$out/package.txt" || { echo '::error::the second build is not there'; bad=1; }
  run UpdateTest#after "${with[@]}" || bad=1
fi

adb shell pm clear watch.mote.app.debug
adb shell am start -W -n watch.mote.app.debug/watch.mote.app.MainActivity
sleep 20
adb exec-out screencap -p > "$out/started.png"
adb shell pidof watch.mote.app.debug
# the tests' page knew the test server's token all along: the device's log must not
adb logcat -d > "$out/log.txt"
if grep -q 00112233445566778899aabb "$out/log.txt"; then echo '::error::the token is in the log'; bad=1; fi
exit $bad
