"""Download one finite audio track in a caller-owned staging directory.

Usage: download-youtube.py VIDEO_ID BYTE_LIMIT [COOKIES_FILE]
Environment: YOUTUBE_PROXY routes yt-dlp through a proxy (docker compose: the bundled WARP service).
Exit codes: 2 = unexpected result, 3 = exceeds BYTE_LIMIT; yt-dlp errors are printed to stderr.
"""
import json
import os
import sys
from yt_dlp import YoutubeDL

video_id, limit_text, *cookies = sys.argv[1:]
limit = int(limit_text)

def check_size(progress):
    if progress.get("downloaded_bytes", 0) > limit:
        raise SystemExit(3)

def require_recording(info, *, incomplete):
    if info.get("live_status") in ("is_live", "is_upcoming", "post_live"):
        return "A finished recording is required"
    return None

options = {
    "quiet": True, "no_warnings": True, "noprogress": True, "cachedir": False,
    "noplaylist": True, "match_filter": require_recording,
    "format": "bestaudio[protocol=https][ext=m4a]/bestaudio[protocol=https][ext=webm]",
    "outtmpl": "audio.%(ext)s", "max_filesize": limit, "fixup": "never",
    "js_runtimes": {"node": {}}, "socket_timeout": 20, "retries": 2,
    "progress_hooks": [check_size],
}
if cookies:
    options["cookiefile"] = cookies[0]
# The server's datacenter IP is bot-checked by YouTube; docker compose routes yt-dlp through WARP.
if os.environ.get("YOUTUBE_PROXY"):
    options["proxy"] = os.environ["YOUTUBE_PROXY"]
with YoutubeDL(options) as downloader:
    info = downloader.extract_info("https://www.youtube.com/watch?v=" + video_id, download=True)
    if not info or info.get("id") != video_id:
        raise SystemExit(2)
    if (info.get("filesize") or 0) > limit:
        raise SystemExit(3)
    if info.get("ext") not in ("m4a", "webm") or not os.path.isfile(downloader.prepare_filename(info)):
        raise SystemExit(2)
    print(json.dumps({"ext": info["ext"], "title": info.get("track") or info.get("title"),
                      "artist": info.get("artist") or info.get("uploader")}))
