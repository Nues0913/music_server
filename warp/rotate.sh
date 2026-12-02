#!/bin/sh
# Run by socat for each connection to :1081. Reconnects WARP so yt-dlp gets a new egress IP after
# YouTube bot-checks the current one, then replies "ok" or "error". Rotations are serialized and
# skipped within 30 s of the previous one, so repeated requests cannot keep the proxy offline.
exec 9>/run/warp-rotate.lock
flock 9

last=$(cat /run/warp-rotate.last 2>/dev/null || echo 0)
now=$(date +%s)
if [ $((now - last)) -lt 30 ]; then echo ok; exit 0; fi

warp-cli --accept-tos disconnect >/dev/null 2>&1 || true
warp-cli --accept-tos connect >/dev/null 2>&1 || true
i=0
until curl -fsS -m 5 -x socks5h://127.0.0.1:40000 https://www.cloudflare.com/cdn-cgi/trace 2>/dev/null | grep -q '^warp=on'; do
  i=$((i + 1))
  if [ "$i" -ge 20 ]; then echo "warp rotation failed" >&2; echo error; exit 0; fi
  sleep 1
done
date +%s > /run/warp-rotate.last
echo "warp egress rotated" >&2
echo ok
