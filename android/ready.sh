#!/usr/bin/env bash
# CI only: waits until Android answers and its user is unlocked. "Boot completed" comes some seconds before that, and an install in between
# can fail without a word. It only asks; it installs nothing and repeats nothing. $1: the time limit in seconds.
set -euo pipefail
limit=${1:-240}

ask () { timeout 20 adb shell "$@" 2> /dev/null | tr -d '\r' || true; }
lacks () { # what is not there yet; nothing when all is
  local user state
  [ "$(ask getprop sys.boot_completed)" = 1 ] || { echo 'its start is not completed'; return; }
  [[ "$(ask pm path android)" == package:* ]] || { echo 'the package manager does not answer'; return; }
  user=$(ask am get-current-user)
  [[ "$user" =~ ^[0-9]+$ ]] || { echo 'it does not name its user'; return; }
  state=$(ask am get-started-user-state "$user")
  [ "$state" = RUNNING_UNLOCKED ] || echo "user $user is not unlocked (${state:-no answer})"
}

while :; do
  why=$(lacks)
  if [ -z "$why" ]; then echo "Android is ready, after $SECONDS s"; exit 0; fi
  if [ "$SECONDS" -ge "$limit" ]; then echo "::error::Android is not ready after $SECONDS s: $why"; exit 1; fi
  sleep 2
done
