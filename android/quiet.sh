#!/usr/bin/env bash
# CI only: Android's own "isn't responding" and "keeps stopping" windows of other apps lie over Mote and take its taps and its back key.
# The setting keeps new ones away. One from the start of the emulator is there before anything can be set, the launcher's mostly: it is told
# to close, which ends that app, and has to be gone. For Mote itself the log is asked at the end (scripts/android-log.mjs).
set -euo pipefail
adb shell settings put global hide_error_dialogs 1
for i in $(seq 30); do
  windows=$(adb shell dumpsys window windows | tr -d '\r' || true)
  # no answer, or one that names no window at all, proves nothing
  if grep -q 'Window #' <<< "$windows"; then
    there=$(grep -oE 'Application (Not Responding|Error): [^ }]+' <<< "$windows" | sort -u || true)
    [ -n "$there" ] || exit 0
    if grep -q ' watch\.mote\.app' <<< "$there"; then echo "::error::Mote itself: $there"; exit 1; fi
    echo "over the screen since the start, closed: $there"
    adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS > /dev/null || true
  fi
  sleep 2
done
echo "::error::a window of Android stays over the screen: ${there:-the windows cannot be listed}"
exit 1
