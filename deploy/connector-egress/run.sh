#!/bin/bash
# Called by the system service. All filtering is inside the disposable network namespace.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
dir=/run/kosmora-egress
name=kosmora-connector-egress
image=node@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
test "$(id -u)" = 0
test ! -L "$dir"
install -d -o 65532 -g 65532 -m 0700 "$dir"
test ! -e "$dir/https.sock" || test -S "$dir/https.sock"
id=$(docker run --network bridge --rm --pull never --name "$name" -d --read-only \
  --user 65532:65532 --security-opt no-new-privileges --cap-drop ALL --memory 96m --pids-limit 32 \
  --cpus .3 --mount type=bind,src="$dir",dst="$dir" \
  --mount type=bind,src="$PWD",dst=/opt/relay,readonly \
  "$image" sleep infinity)
cleanup(){
  docker rm -f "$id" >/dev/null 2>&1 || true
  if test -S "$dir/https.sock"; then rm -- "$dir/https.sock"; fi
}
trap cleanup EXIT
trap 'exit 0' TERM INT
pid=$(docker inspect -f '{{.State.Pid}}' "$id")
test "$pid" -gt 1
test "$(readlink /proc/"$pid"/ns/net)" != "$(readlink /proc/self/ns/net)"
local_ips=$(ip -4 -o addr show scope global | awk '{split($4,a,"/");print a[1]}' | sort -u | paste -sd, -)
test -n "$local_ips"
# No forwarding or DNS in the relay. The API supplies one validated binary IPv4 address.
nsenter -t "$pid" -n nft -f - <<RULES
table inet kosmora_egress {
 chain input {
  type filter hook input priority filter; policy drop;
  ct state established accept
 }
 chain output {
  type filter hook output priority filter; policy drop;
  ip daddr { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/16, 192.88.99.0/24, 192.168.0.0/16, 198.18.0.0/15, 198.51.100.0/24, 203.0.113.0/24, 224.0.0.0/3, 168.63.129.16 } counter reject
  ip daddr { $local_ips } counter reject
  meta nfproto ipv4 tcp dport 443 counter accept
  counter reject
 }
}
RULES
test "$(docker inspect -f '{{.State.Pid}}' "$id")" = "$pid"
rm -f -- "$dir/https.sock"
docker exec "$id" node /opt/relay/relay.mjs &
child=$!
wait "$child"
exit 1
