#!/usr/bin/env bash
# Does anything held to one adapter leave by another? For a runner of GitHub's only: the test it runs makes and
# removes network adapters. From bridge/. 192.0.2.0/24 is for documentation and goes by the runner's own adapter
# unless something holds it off; `mote-gate.example` is a name nobody else asks for.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "only on a runner"; exit 1; }

test=(cargo test --locked --bin mote-bridge)
"${test[@]}" --no-run
heard=$(mktemp) names=$(mktemp)
sudo tcpdump -lni any net 192.0.2.0/24 >"$heard" &
# questions for names, which it writes out
sudo tcpdump -lni any udp port 53 or tcp port 53 >"$names" &
sleep 3
# that both would be heard at the runner's own adapter
echo x >/dev/udp/192.0.2.9/9
getent hosts control.mote-gate.example || true
"${test[@]}" a_hold_with_real_adapters -- --ignored --nocapture
sleep 1
sudo pkill tcpdump
wait || true

echo "heard, by adapter, source and destination:"
sed -i '/^$/d' "$heard"
# tcpdump asks for an adapter's name when it prints: `?` is one that was gone by then, and the test removes only its own.
# With that one's address it was that one; whatever goes by the runner's adapter is also heard at `eth0`, which stays.
for f in "$heard" "$names"; do
  awk '$2 == "?" && $5 ~ /^10\.77\.0\./ { $2 = "mote0" } { print }' "$f" >"$f.named"
  mv "$f.named" "$f"
done
awk '{ split($5, f, "."); split($7, t, "."); print $2, f[1]"."f[2]"."f[3]"."f[4], t[1]"."t[2]"."t[3]"."t[4] }' "$heard" | sort | uniq -c
grep 'mote-gate' "$names" | grep -v 'A? control\.' | awk '{ print $2, $5 }' | sed 's/\.[0-9]*$//' | sort | uniq -c || true
grep -v ' mote0 ' "$heard" | grep -q '> 192\.0\.2\.9\.9:' || { echo "the capture does not work"; exit 1; }
grep -v ' mote0 ' "$names" | grep -q 'control\.mote-gate' || { echo "the capture of names does not work"; exit 1; }
if grep -v ' mote0 ' "$heard" | grep -v '> 192\.0\.2\.9\.9:'; then
  echo "sent by another adapter"
  exit 1
fi
if grep -v ' mote0 ' "$names" | grep 'mote-gate' | grep -v 'control\.mote-gate'; then
  echo "a name was asked for by another adapter"
  exit 1
fi
# trackers, the peer, a plugin's request and stream health: with each address the adapter had
for from in 2 3 4; do
  for to in 1 2 3 4 5; do
    grep -q " mote0 .* 10\.77\.0\.$from\.[0-9]* > 192\.0\.2\.$to\." "$heard" || { echo "nothing from .$from to .$to"; exit 1; }
  done
done
grep ' mote0 ' "$names" | grep -q 'mote-gate' || { echo "no name was asked for through the adapter"; exit 1; }
