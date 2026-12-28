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
bash android/quiet.sh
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
  if grep -Eq '^OK \([1-9][0-9]* tests?\)' "$out/$name.txt"; then return 0; fi
  windows "$name"
  return 1
}
windows () { # after a failure: what lies over Mote, and who has the focus. Kept whole as <what>-windows.txt
  { timeout 30 adb shell dumpsys window; timeout 30 adb shell dumpsys input; } 2>&1 | tr -d '\r' > "$out/$1-windows.txt" || true
  grep -iE 'mCurrentFocus|mFocusedApp|FocusedApplication|FocusedWindow|FocusRequest|Not Responding' "$out/$1-windows.txt" | sort -u | head -20 || true
}
run () { once "$1" tests "$@"; }

started () { # the app itself, as a user starts it
  adb shell pm clear $app || return 1
  adb shell am start -W -n $app/watch.mote.app.MainActivity || return 1
  sleep 20
  adb exec-out screencap -p > "$out/started.png"
  adb shell pidof $app
}

version=$(node scripts/app-release.mjs version)
code=$(node scripts/app-release.mjs code "$version") # next.apk's (android.yml)

# Mote updates itself (UpdaterTest): from a server on this computer, with a note signed by a throwaway key. good: next.apk; foreign: the same
# signed with another key; other: another app. $key: the public half.
offers () {
  local tools="$ANDROID_HOME/build-tools/36.0.0" dir=android/offers c
  rm -rf "$dir"
  mkdir -p "$dir"
  openssl genpkey -algorithm ed25519 -out "$dir/note.pem"
  key=$(openssl pkey -in "$dir/note.pem" -pubout -outform DER | tail -c 32 | od -An -vtx1 | tr -d ' \n')
  keytool -genkeypair -keystore "$dir/other.p12" -storetype PKCS12 -storepass throwaway -alias x -keyalg RSA -keysize 2048 -dname CN=x > /dev/null 2>&1
  for c in good foreign other; do mkdir -p "$dir/$c/app-latest" "$dir/$c/app-v$version"; done
  cp android/next.apk "$dir/good/app-v$version/mote-$version.apk"
  "$tools/apksigner" sign --ks "$dir/other.p12" --ks-pass pass:throwaway --out "$dir/foreign/app-v$version/mote-$version.apk" android/next.apk
  cp "$apks/androidTest/github/debug/app-github-debug-androidTest.apk" "$dir/other/app-v$version/mote-$version.apk"
  for c in good foreign other; do
    MOTE_APP_NOTE_KEY=$(cat "$dir/note.pem") node scripts/app-release.mjs note "$dir/$c/app-v$version/mote-$version.apk" "$version" 2026-12-03 "x-later a line that this app does not know" > "$dir/$c/app-latest/mote-app.manifest"
  done
  rm "$dir/note.pem" "$dir/other.p12"
  python3 -m http.server 8899 --bind 127.0.0.1 --directory "$dir" > "$out/offers.txt" 2>&1 &
  server=$!
  trap 'kill $logs $server 2> /dev/null || true' EXIT
  adb reverse tcp:8899 tcp:8899
}
# The last test presses "restart to finish": Android ends the app with the test in it, so nobody is left to say OK. What counts is the
# version that is there afterwards, and that the test had no complaint before.
updates () {
  local i
  adb shell am instrument -w -e bridge real -e key "$key" -e class "watch.mote.app.UpdaterTest#installs" $app.test/watch.mote.app.TestRunner | tr -d '\r' | tee "$out/installs.txt" || true
  if grep -q 'FAILURES!!!' "$out/installs.txt"; then windows installs; return 1; fi
  for i in $(seq 30); do
    adb shell dumpsys package $app > "$out/updated.txt"
    if grep -q "versionCode=$code " "$out/updated.txt"; then return 0; fi
    sleep 2
  done
  echo '::error::Mote did not update itself'
  windows installs
  return 1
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
  grep -q "versionCode=$code " "$out/package.txt" || { echo '::error::the second build is not there'; bad=1; }
  run UpdateTest#after "${with[@]}" || bad=1

  if [ "$1" = yes ]; then # the same once more, but Mote does it
    adb uninstall $app
    adb install "$apks/github/debug/app-github-debug.apk" || bad=1
    notes
    offers
    run UpdaterTest#refuses -e bridge real -e key "$key" || bad=1
    run UpdaterTest#comesBack -e bridge real -e key "$key" || bad=1
    adb shell appops set $app REQUEST_INSTALL_PACKAGES allow # the user's yes in Android's settings
    run UpdaterTest#staysWhenWanted -e bridge real -e key "$key" || bad=1
    adb shell pm clear $app
    adb shell appops set $app REQUEST_INSTALL_PACKAGES allow
    run UpdateTest#before "${with[@]}" || bad=1
    updates || bad=1
    run UpdateTest#after "${with[@]}" || bad=1
    run UpdaterTest#keeps -e bridge real -e key "$key" || bad=1
  fi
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
