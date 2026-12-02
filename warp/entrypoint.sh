#!/bin/sh
set -eu

warp-svc --accept-tos >/proc/1/fd/1 2>&1 &
svc=$!

# Wait for the daemon socket.
i=0
until warp-cli --accept-tos status >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -le 30 ] || { echo "warp-svc did not start" >&2; exit 1; }
  sleep 1
done

# Registration persists in /var/lib/cloudflare-warp (a volume), so restarts reuse it.
warp-cli --accept-tos registration show >/dev/null 2>&1 || warp-cli --accept-tos registration new
warp-cli --accept-tos mode proxy
warp-cli --accept-tos proxy port 40000
warp-cli --accept-tos connect

socat TCP-LISTEN:1080,fork,reuseaddr TCP:127.0.0.1:40000 &
fwd=$!
# Egress rotation control for the API (see rotate.sh); compose-internal like :1080.
# -t: keep the rotation running after the client half-closes (socat's default is 0.5 s).
socat -t 60 TCP-LISTEN:1081,fork,reuseaddr SYSTEM:/rotate.sh &
ctl=$!

trap 'kill "$ctl" "$fwd" "$svc" 2>/dev/null' TERM INT
# Exit (and let Docker restart us) if any process dies.
while kill -0 "$svc" 2>/dev/null && kill -0 "$fwd" 2>/dev/null && kill -0 "$ctl" 2>/dev/null; do sleep 5; done
exit 1
