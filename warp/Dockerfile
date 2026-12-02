# Cloudflare WARP in local-proxy mode, used only as yt-dlp's egress so YouTube does not see the
# datacenter IP. Proxy mode needs no TUN device or NET_ADMIN; socat exposes the loopback-only
# WARP SOCKS5 port (1080) and the egress rotation control (1081) to the compose network.
FROM debian:bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg socat \
 && curl -fsSL https://pkg.cloudflareclient.com/pubkey.gpg | gpg --dearmor -o /usr/share/keyrings/cloudflare-warp-archive-keyring.gpg \
 && echo "deb [signed-by=/usr/share/keyrings/cloudflare-warp-archive-keyring.gpg] https://pkg.cloudflareclient.com/ bookworm main" \
    > /etc/apt/sources.list.d/cloudflare-client.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends cloudflare-warp \
 && rm -rf /var/lib/apt/lists/* \
 && command -v warp-svc && command -v warp-cli && command -v flock
COPY entrypoint.sh rotate.sh /
EXPOSE 1080 1081
HEALTHCHECK --interval=60s --timeout=10s --start-period=30s --retries=3 \
  CMD curl -fsS -m 8 -x socks5h://127.0.0.1:40000 https://www.cloudflare.com/cdn-cgi/trace | grep -q '^warp=on'
ENTRYPOINT ["/entrypoint.sh"]
