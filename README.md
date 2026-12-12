# 遠端音樂曲庫

Fastify + Prisma + SQLite 音樂 API，Nginx 負責串流。支援搜尋、播放、上傳、YouTube／YouTube Music 匯入、歌曲資訊編輯、刪除與停用。

## 選擇入口

| 用途 | 預設入口 | 可用功能 |
| --- | --- | --- |
| Discord Bot 或其他受信任的用戶端 | `http://127.0.0.1:14080` | 搜尋、封面、音訊串流、播放清單、管理與健康檢查 |
| Cloudflare Tunnel 的本機來源 | `http://127.0.0.1:14081` | 管理頁、檔案上傳、YouTube 匯入與曲庫編輯。播放用的 `GET /v1/songs`、音訊、封面與清單 API 回傳 404 |

Bot 使用 `API_TOKEN`，管理操作使用獨立的 `ADMIN_TOKEN`。公開管理頁時，請將 Tunnel 指向第二個入口。兩個入口共用同一份曲庫。

- [Docker 部署](#docker-部署)包含 Cloudflare Tunnel 和 Tailscale 分流設定。
- [Linux 本機開發](#linux-本機開發)提供主機 Nginx 和 Docker Nginx 設定。
- [串流與連線診斷](#串流與連線診斷)說明如何判讀分段請求、限流與傳輸中斷。
- [測試方式](api/test/README.md)與[程式架構](docs/architecture.md)供開發和維護時參考。

## Docker 部署

準備 Docker Engine、Compose plugin 與 OpenSSL。在專案根目錄執行下列指令。

```bash
bash scripts/setup.sh
# 依下方部署方式調整 .env，再啟動服務
docker compose config --quiet
docker compose up -d --build --wait
```

API 設定在根目錄 `.env`，資料在 `data/container/{db,audio,inbox}`；憑證與 ACME 帳號保存在 `nginx-acme` named volume，WARP 註冊資料保存在 `warp-state` named volume，建置與 DB migration 自動執行。Compose 包含 `api`、`nginx` 與只供 YouTube 下載使用的 `warp` 三個服務。

`SERVER_NAME` 預設留空，適合本機或 Tunnel 部署。若要由 Nginx 管理 HTTPS，請填入單一網域，例如 `music.example.com`，並依下方主機發布埠說明設定 HTTP 與 HTTPS。Nginx 會透過 ACME 申請和續期憑證。

### Cloudflare Tunnel 上傳、Tailscale 播放

在後端透過 `tailscale ip -4` 取得主機位址，將下列範例的 `<TAILSCALE_IPV4>` 替換成該位址。只調整根目錄 `.env` 的這四個欄位，保留原有金鑰和資料目錄。

```dotenv
HTTP_BIND=<TAILSCALE_IPV4>
HTTP_PORT=14080
UPLOAD_PORT=14081
SERVER_NAME=
```

在音樂主機安裝並執行 `cloudflared`。在 Cloudflare 將公開網域（例如 `music.example.com`）的 Published application 指向 `http://127.0.0.1:14081`。這個入口提供 `/admin`、頁面資源、檔案上傳，以及需要 ADMIN_TOKEN 的 YouTube 匯入與曲庫編輯／刪除 API（`/admin/api/`）。若網域已有指向舊主機的 DNS 記錄，等本機入口驗證通過再切換到 Tunnel。

在 Bot 的 `.env` 將 `REMOTE_MUSIC_API_URL` 設為 `http://<TAILSCALE_IPV4>:14080/`，`REMOTE_MUSIC_API_TOKEN` 使用後端的 `API_TOKEN`。確認 tailnet 規則允許 Bot 連 TCP `14080`。

啟動後，在後端主機驗證 `curl -fsS http://127.0.0.1:14081/admin/config`，並確認公開網域的 `GET /v1/songs` 回 `404`。在 Bot 主機驗證 `http://<TAILSCALE_IPV4>:14080/health`，再試播歌曲。公開上傳的請求仍受 Cloudflare 方案的大小限制，可依方案調低 `MAX_AUDIO_BYTES`。

### 更新既有部署

確認目前沒有上傳、匯入或播放，再備份資料庫與音檔。若更新涉及 Nginx 的單檔掛載，請重建 Nginx 容器以載入新設定。

```bash
git pull --ff-only
docker compose config --quiet
docker compose up -d --build --wait api warp
docker compose up -d --no-deps --force-recreate nginx
docker compose exec nginx nginx -t
docker compose ps
```

使用主機版 Nginx 時，請同步更新下方設定範例中的 `limit_conn_zone` 與 `limit_req_zone`，再載入新版 `nginx/locations.conf`。

需要直接檢視或修正資料庫時，執行 `bash scripts/prisma-studio.sh`，在主機的 `http://127.0.0.1:5555` 開啟 Prisma Studio（只綁定本機，遠端請用 SSH tunnel）。直接修改資料不會經過 API 的去重與檔案檢查，刪除歌曲請改用管理頁。

### 修改主機發布埠

下列 `192.0.2.10` 是文件範例，使用時請改為主機實際綁定的 IP。

用根目錄 `.env` 的 `HTTP_BIND` 和 `HTTP_PORT` 調整完整 API 的入口。若要由容器直接提供 HTTPS，請在 `docker-compose.yml` 的 `services.nginx.ports` 加入 HTTPS 映射，例如 `'192.0.2.10:8443:443'`，再執行 `docker compose up -d`。此時使用 `https://music.example.com:8443/admin` 存取。

ACME HTTP-01 的申請與續期仍要求**外部 80 埠**能抵達容器的 80。若主機 HTTP 改為 8080，可設定路由器 `外部 80 → 主機 8080 → 容器 80`；只有外部 8080 可連入無法完成此驗證。

## Linux 本機開發

需要 Node.js 22.12+、npm 與 OpenSSL。從根目錄執行：

```bash
bash scripts/setup.sh
cd api
npm ci
npm run db:generate
npm run db:migrate
npm run dev
```

API 使用 `api/.env`，資料在 `data/{db,audio,inbox}`，監聽 `127.0.0.1:3000`。播放音檔必須經過以下其中一個 Nginx 入口。

### 本機 Nginx

1. 選擇下方的 HTTP 或 HTTP／HTTPS 版本，完成該版本的 Nginx 套件安裝。
2. 從**專案根目錄**執行以下指令，讓 Nginx 可以引用專案的共用規則：

   ```bash
   sudo mkdir -p /etc/nginx/snippets
   sudo ln -s "$PWD/nginx/locations.conf" /etc/nginx/snippets/music-locations.conf
   ```

3. 將選定版本的 conf 存成 `/etc/nginx/conf.d/music.conf`，把 `music.example.com` 換成你的網域，`/srv/music_server/data/audio` 換成實際音檔目錄。
4. 完成下方的憑證目錄（HTTPS）與音檔權限設定後，再檢查並套用 Nginx 設定。

**網域 HTTP**

安裝一般 Nginx 即可，不需要 ACME 模組：`sudo apt install nginx`。

```nginx
# /etc/nginx/conf.d/music.conf
limit_conn_zone $binary_remote_addr zone=per_client:1m;
limit_req_zone $binary_remote_addr zone=api_rate:1m rate=10r/s;
limit_conn_zone $binary_remote_addr zone=audio_connections:1m;
limit_req_zone $binary_remote_addr zone=audio_rate:1m rate=30r/s;
limit_req_zone $binary_remote_addr zone=cover_rate:1m rate=10r/s;

server {
    listen 80 default_server;
    return 444;
}

server {
    listen 80;
    server_name music.example.com;

    set $audio_root "/srv/music_server/data/audio";
    set $api_backend "127.0.0.1:3000";
    include /etc/nginx/snippets/music-locations.conf;
}
```

**網域 HTTP／HTTPS，自動取得憑證**

加入 Nginx 官方的下載來源與簽章金鑰，安裝 `sudo apt install -y nginx nginx-module-acme`，並在 `/etc/nginx/nginx.conf` 最前面載入模組：

```nginx
load_module /usr/lib/nginx/modules/ngx_http_acme_module.so;
```

```nginx
# /etc/nginx/conf.d/music.conf
resolver 1.1.1.1 valid=10s ipv6=off;
limit_conn_zone $binary_remote_addr zone=per_client:1m;
limit_req_zone $binary_remote_addr zone=api_rate:1m rate=10r/s;
limit_conn_zone $binary_remote_addr zone=audio_connections:1m;
limit_req_zone $binary_remote_addr zone=audio_rate:1m rate=30r/s;
limit_req_zone $binary_remote_addr zone=cover_rate:1m rate=10r/s;

acme_issuer letsencrypt {
    uri https://acme-v02.api.letsencrypt.org/directory;
    state_path /var/lib/nginx/music-acme;
    ssl_trusted_certificate /etc/ssl/certs/ca-certificates.crt;
    accept_terms_of_service;
}

server {
    listen 80 default_server;
    return 444;
}

server {
    listen 443 ssl default_server;
    ssl_reject_handshake on;
    return 444;
}

server {
    listen 80;
    listen 443 ssl;
    server_name music.example.com;

    acme_certificate letsencrypt;
    ssl_certificate $acme_certificate;
    ssl_certificate_key $acme_certificate_key;
    ssl_certificate_cache max=2;
    ssl_protocols TLSv1.2 TLSv1.3;

    set $audio_root "/srv/music_server/data/audio";
    set $api_backend "127.0.0.1:3000";
    include /etc/nginx/snippets/music-locations.conf;
}
```

建立憑證保存目錄，擁有者要與 `/etc/nginx/nginx.conf` 的 worker `user` 相同；以下以 `nginx` 為例：

```bash
sudo install -d -o nginx -m 700 /var/lib/nginx/music-acme
```

以下假設專案位於 `/srv/music_server`，Nginx worker 使用 `www-data`。請依實際路徑與 worker 帳號調整，讓它能讀取 `data/audio` 並穿越父目錄。

```bash
sudo apt install acl
sudo setfacl -m u:www-data:--x /srv/music_server /srv/music_server/data
# 現有音檔可讀、音檔目錄可穿越
sudo setfacl -R -m u:www-data:rX /srv/music_server/data/audio
# 後續建立的音檔繼承讀取權限
sudo setfacl -m d:u:www-data:rx /srv/music_server/data/audio
# 用實際音檔驗證；退出碼 0 表示可讀取
sudo -u www-data test -r /srv/music_server/data/audio/example.mp3
```

網站設定、共用規則與權限都完成後，檢查並套用：

```bash
sudo nginx -t && sudo systemctl reload-or-restart nginx
```

### 使用 Docker Nginx

停止本機 API 後重新啟動，讓 Docker 網橋能連線：

```bash
cd api
HOST=0.0.0.0 npm run dev
```

另開終端機，在根目錄執行：

```bash
API_UPSTREAM=host.docker.internal:3000 MUSIC_DATA_ROOT=./data \
  docker compose up -d --no-deps nginx
```

## 上傳、匯入與停用

開啟 `/admin`，輸入 **ADMIN_TOKEN**，選擇音檔後上傳。金鑰位於目前模式的 `.env`；**API_TOKEN** 供搜尋、播放及清單管理使用，兩個金鑰須不同且至少 32 字元。

管理頁可一次選取或拖曳多首音檔，逐首填寫歌名／演出者、移除不需要的歌曲，再依序上傳。每首預設上限 256 MiB，畫面顯示各首進度、成功、重複、失敗與批次統計。留空的 title／artist 沿用音檔標籤或原始檔名；金鑰不存入瀏覽器儲存空間。

個別檔案失敗時繼續處理其餘歌曲；429 限流會等待 1–3 秒後重試同一首，最多額外重試兩次，等待期間可立即取消。持續限流、金鑰無效或磁碟空間不足會停止整批；網路中斷等結果不明的寫入不會自動重送。取消批次會中止目前傳送並保留尚未完成的歌曲；再次按「上傳歌曲」只重試失敗或未完成項目，已成功／重複的歌曲不會再傳送。取消時若伺服器已完成入庫，重試會由後端去重。重新選檔會替換目前清單；未完成的檔案僅保留在目前頁面，重新整理後須重新選取。

### YouTube／YouTube Music 匯入

在管理頁切到「YouTube 匯入」，貼上單首歌曲的網址。支援 `youtube.com/watch`、`youtu.be`、`m.youtube.com`、`music.youtube.com/watch`、Shorts、live 與 embed 連結；網址中的 `list`、`si`、`t` 等參數會被忽略，只匯入目前那首。播放清單、專輯與頻道網址不支援。

伺服器在背景用 yt-dlp 下載音軌（m4a 或 webm，不轉檔），**存檔到曲庫**後再供播放。m4a 會把影片縮圖嵌入成封面，因此存檔與 SHA-256 都包含封面，資料庫記錄的是嵌入後的雜湊與大小；webm 無法內嵌封面，維持原樣。管理頁每 1.5 秒查詢一次工作狀態。去重分兩層：同一支影片 ID 已在曲庫且音檔完整時，不會再下載；不同影片若下載到相同音檔，以 SHA-256 判定為重複。直播、首播與尚未結束的影片會被拒絕。下載與音檔上傳共用容量與大小限制，同時只處理一筆工作。匯入狀態保留在程序記憶體，API 重啟後可重新提交同一網址。

Docker 映像已包含 Python、yt-dlp、EJS、FFmpeg 與 Mutagen。本機執行時，請為 Python 3 安裝相容的 yt-dlp、yt-dlp-ejs 和 mutagen，另安裝 FFmpeg。

Compose 將 API 容器的記憶體上限設為 768 MiB，包含封面快取與下載子程序。WARP 容器上限為 256 MiB。下載子程序只繼承必要的執行環境、語系、代理與憑證路徑設定，不繼承 API 和管理金鑰或 API 的 `NODE_OPTIONS`。

**WARP 出口**：伺服器位於雲端機房時，YouTube 會把機房 IP 判定為機器人並要求登入。Compose 內的 `warp` 服務以 Cloudflare 官方 `cloudflare-warp` 套件（`warp/Dockerfile`）在 proxy 模式執行，只有 yt-dlp 經由 `socks5h://warp:1080` 連線，API、串流與網頁不受影響。WARP 不需 NET_ADMIN、不對主機開放埠，健康檢查確認 `warp=on`。WARP 的出口 IP 也可能被 YouTube 判定為機器人；此時 API 會透過 `warp:1081`（`YOUTUBE_EGRESS_CONTROL`）要求 WARP 重新連線換一個出口 IP，再自動重試一次，約多花 1–2 秒，使用者不需操作。同一時間只會有一次換 IP，且 30 秒內不重複更換。若主機 IP 不會被要求登入、想直接連線，在根目錄 `.env` 設定 `YOUTUBE_PROXY=` 與 `YOUTUBE_EGRESS_CONTROL=`（皆為空值）。YouTube 未來可能封鎖 WARP 出口；把 WARP 當伺服器出口在 Cloudflare 條款上屬灰色地帶。

若換過出口 IP 後仍出現「YouTube 要求伺服器登入驗證」，可稍後再試；若持續發生，代表 YouTube 已大範圍封鎖 WARP，需要改用其他出口（調整 `YOUTUBE_PROXY`）。下載 YouTube 內容須自行遵守 YouTube 服務條款，僅供個人使用。

### 封面

`GET /v1/songs/:id/cover` 使用 API_TOKEN。首次讀取會解析音檔內嵌圖片，優先使用 front cover。每個 API 程序在記憶體中最多保留 256 筆結果及 48 MiB 圖片，包含無封面的結果。每次請求仍會驗證啟用狀態、路徑與檔案大小，檔案變動後重新解析。支援 `If-None-Match`，可避免重複傳送圖片。

上傳或 CLI 匯入的音檔若已內嵌封面就能直接使用；新的 YouTube 匯入（m4a）會自動內嵌影片縮圖。此功能上線前匯入的 YouTube 歌曲沒有封面，因影片 ID 去重不會重新下載。

### 編輯與刪除

「編輯與刪除」可搜尋歌名及演出者（包含停用中的歌曲），修改歌名、歌手／演出者、專輯、曲風、發行年份與曲序。修改存入 SQLite，既有音檔與 SHA-256 不變；新匯入的音檔會自動讀取內嵌的專輯、曲風、年份與曲序標籤。永久刪除前會再次確認，刪除資料列、YouTube 來源紀錄及曲庫音檔，既有播放清單中的參照與快照保留。刪除先把歌曲標記為刪除中並隱藏；若磁碟操作失敗，可再次刪除同一首。刪除與匯入共用 `.import-lock`，同時進行時回 409。

YouTube 匯入、編輯與刪除都使用與上傳相同的 ADMIN_TOKEN，頁面上只需輸入一次。

### CLI 匯入與停用

將音檔放進目前模式的 inbox，再執行：

```bash
# Linux 本機：在 api/ 執行
npm run import
npm run cli -- disable <song-id>
npm run cli -- enable <song-id>

# Docker：在專案根目錄執行
docker compose exec api node dist/cli.js import
docker compose exec api node dist/cli.js disable <song-id>
docker compose exec api node dist/cli.js enable <song-id>
```

匯入只掃 inbox 第一層，支援 mp3、flac、wav、ogg、opus、m4a、webm。流程為檔案／容量檢查 → 串流複製及 SHA-256 → metadata 辨識 → 私有檔案改名 → Prisma 建檔。原始檔保留，同雜湊不重複匯入；失敗清理暫存並且不產生可見曲目。

上傳以串流寫入暫存。上傳和 YouTube 下載完成後，在相同檔案系統內直接移動暫存檔，逐段驗證大小和 SHA-256，跨檔案系統時才複製。每個 API 程序同時只允許一筆上傳／匯入；磁碟應預留最多兩倍單檔大小及 MIN_FREE_BYTES。格式與 metadata 檢查不包含整首解碼驗證。

停用拒絕新播放請求，保留音檔且不打斷既有串流。管理頁可永久刪除歌曲與音檔。匯入使用 `.import-lock`；異常退出時，確認沒有匯入工作後再清理殘留鎖及 `.part`。

## API

搜尋、播放及清單管理使用 `Authorization: Bearer <API_TOKEN>`；上傳、YouTube 匯入與曲庫管理使用 `Authorization: Bearer <ADMIN_TOKEN>`。回傳 JSON 使用 camelCase，不包含私有 fileKey／磁碟路徑。

| API | 用途 |
| --- | --- |
| GET /health | DB、歌曲表及清單表可用時 200，否則 503 |
| POST /v1/songs | multipart 音檔上傳，使用 ADMIN_TOKEN |
| GET /v1/songs?query=&cursor=&limit=25 | 標題／演出者部分搜尋；items 與 nextCursor，limit 為 1–25 |
| GET /v1/songs/:id | 標題、演出者、專輯、曲風、年份、曲序、時長、MIME、大小、SHA-256、更新時間 |
| GET /v1/songs/:id/audio | 驗證曲目與檔案後，由 Nginx 傳送音檔 |
| HEAD /v1/songs/:id/audio | 取得完整 Content-Length，仍須授權 |
| GET /v1/songs/:id/cover | 回傳音檔內嵌的封面（JPEG／PNG／WebP），沒有封面時 404；`ETag` 為音檔 SHA-256，可用 `If-None-Match` 取得 304 |
| POST /admin/api/youtube | `{url}`，開始背景匯入，回 202 `{id}`；使用 ADMIN_TOKEN |
| GET /admin/api/youtube/:id | 工作狀態 `{state, songId?, message?}`，state 為 downloading／imported／duplicate／failed |
| GET /admin/api/songs?query=&cursor= | 管理用搜尋，包含停用歌曲與 status，每頁 25 筆 |
| PATCH /admin/api/songs/:id | 修改 title／artist／album／genre／year／trackNumber，至少一個欄位；文字欄位傳 null 或空字串為清除；回 204 |
| DELETE /admin/api/songs/:id | 永久刪除歌曲與音檔，可重複呼叫；回 204 |

POST 欄位：`file` 必填，`title`／`artist` 選填，各最多 500 字元。

```bash
curl -H "Authorization: Bearer <ADMIN_TOKEN>" \
  -F 'file=@song.mp3' -F 'title=歌曲名稱' -F 'artist=演出者' \
  https://music.example.com/v1/songs
```

新增回傳 201：`{status:"imported",id,song}`；重複檔案回傳 200：`{status:"duplicate",id,song}`，不覆寫既有標籤或停用狀態。去重會確認實際音檔的大小與 SHA-256，缺失或損壞時以相同有效來源原子修復原音檔，保留歌曲 ID 與 UUID 檔名；來源 inbox 原檔仍保留。重複歌曲不增加曲庫配額，但複製及驗證仍需要磁碟預留空間。錯誤包含 401 金鑰、400 無效音訊／欄位、413 超限、415 格式、409 正在上傳／匯入、507 空間／配額不足、503 內部／資料庫／非預期 I/O 故障。輸入錯誤記 INFO，容量不足記 WARN，未預期系統故障記 ERROR；HTTP 格式與大小錯誤保留原 4xx。

Nginx 支援單一 Range，`/protected-audio/` 為 internal。SQLite 使用 WAL、單一連線與有界快取；一般索引不保證加速任意中文子字串搜尋。

### 串流與連線診斷

完整 API 入口依來源 IP 分開計算音訊、封面與一般 API 的請求速率。音訊每秒 30 次，允許額外突發 45 次，最多同時 16 條音訊連線。封面與一般 API 各每秒 10 次。封面可由 Nginx 暫存在每條連線最多約 1 MiB 的記憶體緩衝區，不寫入代理暫存檔。音訊沿用 `sendfile` 和單段 Range。

```bash
docker compose logs --timestamps --since 1h nginx
docker compose logs --timestamps --since 1h api
docker compose ps
docker compose stats --no-stream
```

- API 的 `responseTime` 單位是毫秒。音訊路由回應 200 只代表授權與檔案檢查成功。成功的健康檢查省略記錄，失敗仍記 503。YouTube 背景工作另記錄結果及 `durationMs`。
- Compose 的 Nginx 存取記錄包含 `operation`、最終 HTTP 狀態、傳輸位元組數 `bytes`、預期長度 `length`、總秒數 `seconds` 及上游秒數 `upstreamSeconds`。請求分類省略 IP、曲目 ID、網址和查詢字串。
- 206 代表分段傳輸，416 代表範圍超出檔案，429 代表限流。若 `complete` 為空或出現 499，請對照切歌與跳轉時間。播放器也可能主動中止舊連線。HEAD 與 304 原本就不傳送檔案內容。
- 修改 `nginx.conf` 或 `locations.conf` 後，若單檔掛載仍指向舊檔，請在沒有播放時執行 `docker compose up -d --no-deps --force-recreate nginx`，再用 `docker compose exec nginx nginx -t` 驗證。

## Discord Bot 整合與個人播放清單

支援本服務 API 的 Discord Bot 可將遠端曲庫與本機歌曲加入同一播放佇列或個人播放清單。以下為跨主機 Tailscale 部署的 **Bot 端** `.env` 範例，請填入後端位址和播放金鑰。

```dotenv
REMOTE_MUSIC_API_URL=http://<TAILSCALE_IPV4>:14080/
REMOTE_MUSIC_API_TOKEN=your_music_server_api_token
REMOTE_MUSIC_MODE=stream
REMOTE_MUSIC_BUFFER_SECONDS=3
```

`REMOTE_MUSIC_API_URL` 必須是可以串流音檔的 **Nginx 完整 API 入口**。使用 Docker Compose 預設值時，同一主機的 Bot 可使用 `http://127.0.0.1:14080/`。跨主機可使用 Tailscale 位址，或可連通的 HTTPS 完整 API 入口。直接連 Fastify 的 `3000` 埠只能取得 `X-Accel-Redirect`，無法播放音檔。

歌曲與個人清單共用 `REMOTE_MUSIC_API_URL`、`REMOTE_MUSIC_API_TOKEN`；Token 使用目前部署模式的 `API_TOKEN`，上傳管理使用另外的 `ADMIN_TOKEN`。Docker 模式的金鑰在根目錄 `.env`，本機 API 模式則在 `api/.env`；兩份既有設定不會自動同步。請透過安全的環境設定將金鑰提供給 Bot，不要提交金鑰到 Git。

Bot 的音樂與清單指令、歌曲自動完成及面板選歌皆預設遠端；本地曲庫需明確指定 `source:local`。`/music reload` 預設重新讀取遠端曲庫，`/music reload source:local` 才會掃描 Bot 本地音檔。既有清單項目依儲存的來源播放，進場音樂仍使用原本的本地音檔設定。

Bot 端的常用操作：

| 指令 | 用途 |
| --- | --- |
| `/music library` | 瀏覽本服務的曲庫 |
| `/music play song:歌曲` | 播放遠端歌曲或加入共用佇列 |
| `/playlist create name:通勤` | 建立自己的清單 |
| `/playlist add playlist:通勤 song:歌曲` | 預設收藏遠端曲目；本地需指定 `source:local` |
| `/playlist add-current playlist:通勤` | 收藏 Bot 目前播放的曲目 |
| `/playlist play playlist:通勤 shuffle:true` | 將清單加入播放，可選隨機順序 |

每個 Discord 使用者可在 Bot 管理多份清單，包含改名、刪除、增刪歌曲及排序。Bot 的清單管理回覆僅本人可見；播放加入所在伺服器的共用佇列。播放控制、音量、循環及指定秒數跳轉對本地與遠端歌曲共用，完整指令及上限以 Bot 的 README 為準。需部署包含 `/playlist` 的 Bot 版本並重新啟動，全球指令同步可能需要等候 Discord。

**清單服務驗證**

清單 API 與歌曲 API 共用 Server 的 `API_TOKEN`，不需另外啟用或產生清單金鑰。Bot 只需設定 `REMOTE_MUSIC_API_URL` 和 `REMOTE_MUSIC_API_TOKEN`；所有清單管理透過同一個 Server API，清單一律由 Server SQLite 儲存。

每個清單 API 請求使用 `Authorization: Bearer <API_TOKEN>` 與 `X-Discord-User-Id`。Bot 必須從 Discord interaction 的 `user.id` 取得身分，不可接受使用者自行輸入他人的 ID。Server 驗證 API 金鑰後，以該使用者 ID 限定所有查詢及修改。此金鑰授權受信任的 Bot 讀取歌曲及管理使用者清單，請保存在服務端，不要交給 Discord 使用者或放入瀏覽器；跨主機請使用受信任的 Tailscale 連線或 HTTPS。上傳仍需獨立的 `ADMIN_TOKEN`。

舊的 `PLAYLIST_API_URL`、`PLAYLIST_API_TOKEN` 和 `PLAYLIST_BOT_TOKEN` 已停用，可從環境設定移除。既有 `API_TOKEN` 與資料庫沿用，升級不需更換金鑰或搬移清單。

**資料保存與曲目異動**

- 本服務保存遠端音檔、曲目索引及所有個人清單。清單存於 SQLite 的 `playlists`／`playlist_entries`，需持久掛載並備份目前部署模式的 DB 目錄。清單以 Discord 使用者 ID 歸屬，每人最多 20 份、每份 100 首。刪除清單只刪收藏項目，不刪音檔或歌曲資料。
- Bot 必須完整設定共用 API 網址與金鑰才能使用清單功能；設定缺少、不完整或服務故障時會回報錯誤。所有清單操作都經由 API 存取資料庫。
- Bot 的清單保存遠端曲目 ID 與 API 網址，播放前重新查詢歌曲。停用或移除曲目後，Bot 會略過無法取得的歌曲並回報，原收藏仍保留；全部無法取得時不開始播放。
- 更換本服務的對外 API 網址後，需在 Bot 重新加入受影響的遠端收藏；還原本服務資料時請保留曲目 ID。
- `stream` 模式邊接收邊播放；指定秒數跳轉需重新讀取並解碼到目標位置，受 Bot 載入逾時限制。慢速網路可選 `download`，先下載並驗證大小及 SHA-256 後播放。

整合檢查請先完成[測試說明](api/test/README.md)中的 `test:smoke`，確認 Nginx 的授權、HEAD、Range 與音檔串流正常，再於 Discord 使用遠端選歌與清單播放。只有 `/health` 成功不代表音檔串流已就緒。

## 播放清單 API 與升級

下列介面皆需 `API_TOKEN` 及 `X-Discord-User-Id`（17–20 位數的 Discord ID）。其他使用者的清單／項目回傳 404；驗證失敗為 401，格式錯誤為 400，容量、重複名稱與過期版本為 409。所有寫入在 SQLite transaction 內執行，讀寫結果都有 `Cache-Control: no-store`。

| 方法與路徑 | 請求／結果 |
| --- | --- |
| `GET /v1/playlists` | `{items: Playlist[]}`，只回傳該使用者的清單 |
| `POST /v1/playlists` | `{name, tracks?: Track[]}`，201 回傳新清單 |
| `GET /v1/playlists/:id` | 讀取自己的完整清單 |
| `PATCH /v1/playlists/:id` | `{name, revision}`，重新命名 |
| `DELETE /v1/playlists/:id` | `{revision}`，204 無內容 |
| `POST /v1/playlists/:id/entries` | `{tracks, revision}`，整批加入歌曲 |
| `PATCH /v1/playlists/:id/entries/:entryId` | `{position, revision}`，移到從 1 起算的位置 |
| `DELETE /v1/playlists/:id/entries/:entryId` | `{revision}`，移除指定項目 |

`Playlist` 包含 `id`、`ownerId`、`name`、`revision`、依序排列的 `entries`。`Track` 包含 `source: local|remote`、`id`、`title`、選用 `artist`；遠端曲目另須 `library`（原 API 網址）。`entries` 比 `Track` 多出獨立的 UUID `entryId`，因此重複收藏同一歌曲仍可分別排序及移除。標題／演出者最多 500 字，清單名稱正規化後為 1–60 字；同一使用者不可使用重複名稱。新增清單／加入歌曲請求上限 512 KiB，不接受音檔、磁碟路徑或金鑰作為收藏資料。

移動或移除歌曲時，伺服器會在同一筆交易中批次更新位置有變動的項目。修改前請先讀取清單，提交回傳的 `revision`。版本過期時整個 transaction 會回滾，請重新讀取後由使用者確認操作，勿自動覆蓋。

`revision` 上限為 2147483647。到達上限後，重新命名與項目新增／移除／排序會回 409，避免版本溢位；清單仍可讀取及以目前版本整份刪除，需要繼續編輯時請建立新清單。

升級步驟：

1. 備份現有 SQLite；暫停 Bot 的清單寫入。
2. 更新 Server 並執行 `bash scripts/setup.sh`。本機從 `api/` 執行 `npm ci && npm run db:generate && npm run db:migrate && npm run build` 並重新啟動 Server；Docker 執行 `docker compose up -d --build`，啟動時自動套用 migration，保留既有歌曲與清單。移除清單匯入功能的 migration 僅刪除已停用的匯入摘要欄位，不刪除清單或歌曲。
3. Bot 沿用 `REMOTE_MUSIC_API_URL`、`REMOTE_MUSIC_API_TOKEN`（Server 的 `API_TOKEN`），更新並建置 Bot；舊的清單專用設定可移除。
4. 重新啟動 Bot，驗證 `/playlist list`、新增、排序及播放；跨主機部署須確認 Nginx 入口可用。

若 Prisma 回報空白的 `Schema engine error`，請檢查執行環境是否帶入了限制過嚴的 `RUST_LOG`；可使用 `RUST_LOG=info npm run db:migrate`。Prisma CLI 與 Client 固定使用 6.19.3。

`npm test` 會在暫存 SQLite 驗證原歌曲 API 與清單權限、CRUD、容量、版本競態、持久化。兩個專案完成建置後，可在 Bot 根目錄執行 `node scripts/test-playlist-server.mjs ../music_server/api`，以真實 HTTP 與 SQLite 驗證跨專案流程，不會修改正式資料。

## 環境變數

Docker 部署修改根目錄 `.env`；Linux 本機 API 修改 `api/.env`。`scripts/setup.sh` 會建立缺少的檔案與隨機金鑰，既有的兩份設定不會自動同步。以下是範例設定值；金鑰請使用腳本產生的值。

| 設定 | 範例／預設值 | 用途 |
| --- | --- | --- |
| `API_TOKEN` | 腳本產生的 64 字元隨機金鑰 | 搜尋、查詢、播放及個人清單管理授權；至少 32 字元，必須替換範例占位文字 |
| `ADMIN_TOKEN` | 另一組隨機金鑰 | 上傳、YouTube 匯入與曲庫編輯／刪除授權；至少 32 字元且須與 API_TOKEN 不同，留空會停用這些管理功能 |
| `MAX_AUDIO_BYTES` | `268435456`（256 MiB） | 每首音檔大小上限；HTTP 上傳即使設更大仍限制為 256 MiB，CLI 匯入使用設定值 |
| `MIN_FREE_BYTES` | `536870912`（512 MiB） | 上傳／匯入時要求保留的磁碟空間 |
| `LIBRARY_QUOTA_BYTES` | `10737418240`（10 GiB） | 曲庫容量上限，包含停用曲目 |

容量設定單位為 bytes，必須是大於 0 的安全整數；`0` 不代表無上限。

**根目錄 `.env`：Docker 與 Nginx 設定**

| 設定 | 預設值 | 用途 |
| --- | --- | --- |
| `SERVER_NAME` | 留空 | 留空使用本地 IP 的 HTTP；例如 `music.example.com` 啟用網域 HTTP 與自動 HTTPS，不填協定或連接埠 |
| `HTTP_BIND` | `127.0.0.1` | 完整 API 在主機上的綁定位址，可指定後端的 Tailscale IPv4 |
| `HTTP_PORT` | `14080` | 完整 API 在主機上的 HTTP 埠 |
| `UPLOAD_PORT` | `14081` | 上傳入口在主機上的埠，綁定於 `127.0.0.1`，供同一台主機的 `cloudflared` 使用 |
| `MUSIC_API_IMAGE` | `remote-music-api:local` | API 映像檔名稱；部署指令會在主機建置此映像檔 |
| `MUSIC_DATA_ROOT` | `./data/container` | Docker 掛載的主機資料根目錄，底下包含 db／audio／inbox；更改路徑不會自動搬移既有資料 |
| `YOUTUBE_PROXY` | `socks5h://warp:1080` | yt-dlp 使用的 proxy；預設走 compose 內的 WARP，設成空值則直接連線 |
| `YOUTUBE_EGRESS_CONTROL` | `warp:1081` | 被 YouTube 判定為機器人時，要求 WARP 換出口 IP 並重試一次；設成空值則停用 |
| `API_UPSTREAM` | `api:3000` | Nginx 轉發的 API 位址；完整 Docker 部署保留預設，本機 API 搭配 Docker Nginx 使用 `host.docker.internal:3000` |

Docker 容器內的 Nginx 會監聽容器介面。直接在主機執行 Nginx 時，請修改 conf 裡的 `listen`，例如 `listen 192.0.2.10:80;`。

**`api/.env`：Linux 本機 API 設定**

| 設定 | 範例設定值 | 用途 |
| --- | --- | --- |
| `DATABASE_URL` | `file:../../data/db/songs.db?connection_limit=1&socket_timeout=5` | SQLite 位址，file 相對路徑以 `api/prisma/schema.prisma` 所在目錄為基準 |
| `AUDIO_DIRECTORY` | `../data/audio` | 保存音檔的目錄，相對於 API 指令的工作目錄 |
| `IMPORT_DIRECTORY` | `../data/inbox` | CLI 匯入掃描的目錄，相對於 API 指令的工作目錄 |
| `HOST` | `127.0.0.1` | API 監聽位址；搭配 Docker Nginx 時使用 `0.0.0.0`；API 連接埠固定為 3000 |
| `LOG_LEVEL` | `info` | API 日誌等級，例如 `debug`、`info`、`warn`、`error` |

本機指令請從 `api/` 執行。Docker API 的 DB、音檔與 inbox 路徑分別固定為 `/srv/music-db/songs.db`、`/srv/music-audio`、`/srv/music-inbox`，HOST 固定為 `0.0.0.0`、LOG_LEVEL 為 `info`；修改 `api/.env` 不影響 Docker 部署。

修改根目錄 `.env` 後，在根目錄執行 `docker compose up -d` 套用設定；只執行 `restart` 不會更新容器環境變數。本機 API 修改設定後，停止並重新執行 `npm run dev`。本機 Nginx 直接修改 `/etc/nginx/conf.d/music.conf`，檢查設定後重新載入；不讀取 `.env`。

Docker 與本機預設使用不同資料目錄，避免同時寫入同一個 SQLite。`.env` 包含金鑰，請勿提交到 Git。
