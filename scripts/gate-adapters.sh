#!/usr/bin/env bash
# Does anything held to one adapter leave by another? For a runner of GitHub's only: the test it runs makes and
# removes network adapters. From bridge/. 192.0.2.0/24 and 2001:db8::/32 are for documentation. The first goes by the
# runner's own adapter unless something holds it off, the second by one made here; `mote-gate.example` is a name nobody
# else asks for.
#
# What it cannot show: nobody answers at an adapter made so, so no TCP connection comes about. That
# one another program turned round is refused, and that open ones end with the VPN, is not tried here.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "only on a runner"; exit 1; }

test=(cargo test --locked --bin mote-bridge)
"${test[@]}" --no-run
# a way out for IPv6, which the runner has none of: without it nothing would be heard however much was sent
sudo ip link add six0 type dummy
sudo ip addr add 2001:db8:9::1/64 dev six0 nodad
sudo ip link set six0 up
sudo ip -6 route add 2001:db8::/32 dev six0

dir=$(mktemp -d)
hear() { # a name for it, and what to hear
  sudo tcpdump -lni any "${@:2}" >"$dir/$1" 2>"$dir/$1.err" &
}
hear heard net 192.0.2.0/24
# questions for names, which it writes out
hear names udp port 53 or tcp port 53
# local discovery's groups are at this port
hear others net 2001:db8::/32 or udp port 6771
sleep 3
# that each would be heard at another adapter
echo x >/dev/udp/192.0.2.9/9
echo x >/dev/udp/2001:db8::9/9
echo x >/dev/udp/239.192.152.143/6771
getent hosts control.mote-gate.example || true
"${test[@]}" a_hold_with_real_adapters -- --ignored --nocapture
sleep 1
sudo pkill tcpdump
wait || true

fail() { echo "$1"; exit 1; }
for f in heard names others; do
  cat "$dir/$f.err"
  # what was not written down may have been the one that counts
  grep -q '^0 packets dropped by kernel' "$dir/$f.err" || fail "packets were lost: $f"
  sed -i '/^$/d' "$dir/$f"
  # tcpdump asks for an adapter's name when it prints: `?` is one that was gone by then, and the test removes only its
  # own. With that one's address it was that one; whatever goes by the runner's adapter is also heard at `eth0`, which
  # stays.
  awk '$2 == "?" && $5 ~ /^10\.77\.0\./ { $2 = "mote0" } { print }' "$dir/$f" >"$dir/$f.named"
  mv "$dir/$f.named" "$dir/$f"
done
heard=$dir/heard names=$dir/names others=$dir/others
# Mote's own names, and the engine's for the first nodes of its DHT
ours='mote-gate|dht\.transmissionbt\.com|dht\.libtorrent\.org'
echo "heard, by adapter, source and destination:"
awk '{ split($5, f, "."); split($7, t, "."); print $2, f[1]"."f[2]"."f[3]"."f[4], t[1]"."t[2]"."t[3]"."t[4] }' "$heard" | sort | uniq -c
grep -E "$ours" "$names" | grep -v 'A? control\.' | awk '{ print $2, $5 }' | sed 's/\.[0-9]*$//' | sort | uniq -c || true
echo "IPv6 and local discovery:"
cat "$others"
grep -v ' mote0 ' "$heard" | grep -q '> 192\.0\.2\.9\.9:' || fail "the capture does not work"
grep -v ' mote0 ' "$names" | grep -q 'control\.mote-gate' || fail "the capture of names does not work"
grep -q '> 2001:db8::9\.9:' "$others" || fail "the capture of IPv6 does not work"
grep -q '> 239\.192\.152\.143\.6771:' "$others" || fail "the capture of local discovery does not work"
if grep -v ' mote0 ' "$heard" | grep -v '> 192\.0\.2\.9\.9:'; then
  fail "sent by another adapter"
fi
if grep -v ' mote0 ' "$names" | grep -E "$ours" | grep -v 'control\.mote-gate'; then
  fail "a name was asked for by another adapter"
fi
# nothing of these is sent under a hold at all, not even through the VPN: only the two from above
n=$(grep -cv -e '> 2001:db8::9\.9:' -e '> 239\.192\.152\.143\.6771: UDP, length 2$' "$others" || true)
[ "$n" = 0 ] || fail "IPv6 or local discovery was sent"
# trackers, the peer, a plugin's request and stream health: with each address the adapter had
for from in 2 3 4; do
  for to in 1 2 3 4 5; do
    grep -q " mote0 .* 10\.77\.0\.$from\.[0-9]* > 192\.0\.2\.$to\." "$heard" || fail "nothing from .$from to .$to"
  done
done
# the DHT's node is asked once, at the start
grep -q " mote0 .* 10\.77\.0\.2\.[0-9]* > 192\.0\.2\.6\." "$heard" || fail "nothing from the DHT"
for name in mote-gate transmissionbt; do
  grep ' mote0 ' "$names" | grep -q "$name" || fail "$name was not asked for through the adapter"
done
