#!/usr/bin/env bash
# CI only: the tests on the running emulator, then the app itself as a user starts it.
# $1: yes | no, was the bridge library built? With yes the tests with the real bridge must run.
set -euo pipefail
cd "$(dirname "$0")/.."
out=emulator-out
mkdir -p "$out"
apks=android/app/build/outputs/apk
app=watch.mote.app.debug
sdk=$(adb shell getprop ro.build.version.sdk | tr -d '\r')

system () { adb shell pidof system_server 2> /dev/null | tr -d '\r' || true; }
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
settled () { # Android answers
  local i
  for i in $(seq 60); do
    if [ "$(adb shell getprop sys.boot_completed | tr -d '\r')" = 1 ] && adb shell pm path android > /dev/null 2>&1 && adb shell am get-current-user > /dev/null 2>&1; then return 0; fi
    sleep 3
  done
  echo '::error::Android does not come back'
  return 1
}

# The Android 10 emulator sometimes starts its system before that has been told how much memory Java may have. It then runs with 16 MB
# instead of 512 and can die of that, whatever the tests do. Started once more it knows. (The emulator action's heap-size would not
# help: the value is there, only late.)
if [ "$sdk" -lt 30 ]; then
  root
  adb shell 'stop; setprop sys.boot_completed 0; start'
  sleep 5
  settled
  adb shell 'input keyevent 82; wm dismiss-keyguard'
fi

adb logcat -c
adb logcat > "$out/log.txt" &
logs=$!
trap 'kill $logs 2> /dev/null || true' EXIT

adb install -r "$apks/github/debug/app-github-debug.apk"
adb install -r "$apks/androidTest/github/debug/app-github-debug-androidTest.apk"
adb shell settings put global hide_error_dialogs 1 # of other apps; for Mote itself the log is asked at the end
notes () { adb shell pm grant $app android.permission.POST_NOTIFICATIONS 2> /dev/null || true; } # older Androids have none
notes
adb shell dumpsys package com.google.android.webview | grep -m1 versionName | tee "$out/webview.txt" || true

# Once more, and only when Android's own system process died meanwhile, which another number proves once Android answers again. Never
# after a test that said it failed. What the first try said is kept as <what>-first.txt.
once () { # <what> <command> [arguments]
  local what=$1 was now; shift
  settled || return 1
  was=$(system)
  if "$@"; then return 0; fi
  if grep -q 'FAILURES!!!' "$out/$what.txt" 2> /dev/null; then return 1; fi
  sleep 5
  settled || return 1
  now=$(system)
  if [ -z "$was" ] || [ -z "$now" ] || [ "$was" = "$now" ]; then return 1; fi
  echo "::warning::the emulator's system died in $what: once more"
  [ ! -f "$out/$what.txt" ] || mv "$out/$what.txt" "$out/$what-first.txt"
  "$@"
}

# `am instrument` ends with 0 whatever the tests did
tests () { # <class> [more arguments]
  local name=$1; shift
  adb shell am instrument -w "$@" -e class "watch.mote.app.$name" $app.test/watch.mote.app.TestRunner | tr -d '\r' | tee "$out/$name.txt" || true
  grep -Eq '^OK \([1-9][0-9]* tests?\)' "$out/$name.txt"
}
run () { once "$1" tests "$@"; }

started () { # the app itself, as a user starts it
  adb shell pm clear $app || return 1
  adb shell am start -W -n $app/watch.mote.app.MainActivity || return 1
  sleep 20
  adb exec-out screencap -p > "$out/started.png"
  adb shell pidof $app
}

bad=0
if [ "$sdk" -lt 30 ]; then
  run OldDeviceTest || bad=1
else
  run PageTest || bad=1
  run FilesTest || bad=1
  run WorkTest || bad=1
  run ArrivalsTest || bad=1
  run HostileTest || bad=1
  if [ "$1" = yes ]; then
    adb shell pm clear $app
    run RealBridgeTest -e bridge real || bad=1
    mv "$out/HostileTest.txt" "$out/HostileTest-stand-in.txt"
    run HostileTest -e bridge real || bad=1
  fi
  # A second build over the first: the same key, and the library is still there, the bridge's settings too. The first is the build that
  # users have (first.apk, android.yml) where it can still be had, else one of the same code.
  with=(); [ "$1" = yes ] && with=(-e bridge real)
  if [ -f android/first.apk ]; then
    adb uninstall $app
    adb install android/first.apk || bad=1
    notes
    echo 'the update begins at the build that users have' | tee "$out/first.txt"
  else
    adb shell pm clear $app
  fi
  run UpdateTest#before "${with[@]}" || bad=1
  adb install -r android/next.apk || bad=1
  adb shell dumpsys package $app > "$out/package.txt"
  grep -q 'versionCode=2 ' "$out/package.txt" || { echo '::error::the second build is not there'; bad=1; }
  run UpdateTest#after "${with[@]}" || bad=1
fi

once 'the start of the app' started || { echo '::error::the app did not start'; bad=1; }
sleep 2
kill $logs 2> /dev/null || true
timeout 60 adb logcat -d >> "$out/log.txt" 2> /dev/null || true # what Android still holds: the log above may have broken off
ran=(); [ $bad = 0 ] && ran=(--ran)
node scripts/android-log.mjs "$out/log.txt" "${ran[@]}" || bad=1
# the tests' page knew the test server's token all along: the device's log must not
if grep -q 00112233445566778899aabb "$out/log.txt"; then echo '::error::the token is in the log'; bad=1; fi
exit $bad
