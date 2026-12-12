# 音樂服務前後端架構

Fastify 負責 HTTP API 與授權，SQLite 保存曲目和清單，Nginx 傳送音訊並區隔完整 API 與公開管理入口。管理頁使用原生 ES modules。

```text
api/
  src/
    app.ts                         HTTP 應用組裝與共用錯誤邊界
    server.ts / cli.ts             程序啟動、設定及結束
    config.ts                      已有的環境設定驗證
    infrastructure/database.ts     Prisma 連線與 SQLite 設定
    shared/http/                   Bearer 驗證與共用 schema
    modules/
      songs/                       搜尋、公開 DTO、音檔可用性與路由
      playlists/                   schema、規則、transaction、錯誤及路由
      ingestion/                   metadata、內嵌封面讀取、匯入／發布流程與 YouTube 來源去重
      uploads/                     multipart、YouTube 背景下載、容量、上傳所有權及路由
      catalog/                     管理用搜尋、歌曲資訊修改與永久刪除
      admin/                       管理頁及明確允許的靜態資源
    storage/                       路徑、格式、來源檢查、磁碟預算、串流複製及 .import-lock
  public/
    app.js                         頁面組裝
    uploads/
      controller.js                上傳狀態、取消、回復與過期事件保護
      client.js                    HTTP／XHR、timeout、response 與進度
      view.js                      DOM、畫面更新與 listener 綁定／移除
      validation.js                檔案格式與大小規則
    catalog/
      api.js                       /admin/api 的 JSON client，每次從頁面 input 讀取金鑰
      youtube.js                   YouTube 網址提交與工作輪詢
      songs.js                     歌曲搜尋、分頁、編輯表單與刪除確認
  prisma/                          原有 schema 及 migrations
  test/                            DB、HTTP、storage、controller 與瀏覽器測試
  scripts/
    check-architecture.mjs         靜態依賴與循環檢查
    download-youtube.py            yt-dlp 單首下載，由 uploads/youtube.ts 以子程序呼叫
warp/                              Cloudflare 官方 WARP（proxy 模式），只作為 yt-dlp 的出口；rotate.sh 換出口 IP
```

## 後端邊界

`app.ts` 建立具體 service 並交给 routes；routes 只處理驗證、HTTP schema、參數／狀態碼與錯誤映射。service 管資料查詢、操作流程及 transaction。純粹的清單名稱、歌曲參照、排序與公開資料投影放在 model；型別可由 Prisma 推導，但不在 HTTP／管理頁暴露 ORM 私有欄位。

小型專案直接在 service 使用注入的 Prisma Client，避免增加只轉呼叫 ORM 的 repository。檔案操作有自己的 storage 模組，不能反向引用 HTTP／feature。上傳與 CLI 共用 ingestion，避免兩條流程的 metadata、去重及發布規則分歧。

`SongService` 查資料並驗證檔案存在、路徑及大小，route 只回 `X-Accel-Redirect`。音檔 bytes、HEAD／Range、Content-Length 繼續由 Nginx 負責。音訊和封面共用檔案驗證流程，取用同一次 lstat 的檔案大小。每次都重新檢查資料庫狀態，不快取播放權限。

## 清單 transaction 與跨庫契約

同一份清單及其中 entries 共用 revision。rename/add/remove/move 在同一 transaction 內先驗證 owner，再以 `id + ownerId + revision` 的條件更新原子取得版本；受影響筆數為 0 時回 409，不修改 entries。取得版本後若容量、排序、資料驗證或寫入失敗，transaction 連同 revision 增加一起回滾。刪除也以相同 owner/revision 條件刪除，過期確認回 409。

移動項目時只讀取條目 ID 與位置，刪除項目時先核對清單歸屬。把位置變動的條目以參數化 SQL 在交易內一次寫入，位置未變時略過寫入。

Bot 必須傳它實際讀到的 revision。409 後重新讀取並讓使用者確認，不自動重試覆蓋。歌曲與清單共用 `API_TOKEN`，清單再以 `X-Discord-User-Id` 限定擁有者，不能從請求 body 接收 ownerId。

revision 的 HTTP 驗證上限與 Prisma Int 一致，為 2147483647。從 2147483646 更新一次可到達上限；達上限後，rename/add/remove/move 在 transaction 內回 409，不再遞增或修改項目。GET/list 及帶正確版本的整份清單 DELETE 仍可使用，避免清單被版本驗證永久鎖住。過期版本仍回原有的更新衝突，其他擁有者仍回 404。

清單 API 保存及回傳收藏參照，不在讀取清單時檢查音檔或過濾不可用歌曲；本地檔案可能位於 Bot 主機，遠端歌曲也可能暫時無法取得。曲庫檔案不可讀時，歌曲 audio 路由可回 404，但清單 GET/list 仍保留全部 entries、順序、重複收藏及 revision。Bot 在播放時分別解析來源、略過不可用項目並通知使用者；純遠端清單不依賴 Bot 的本地曲庫。新增 HTTP 契約測試使用實際檔案錯誤與注入的 DB 讀取資料驗證這個邊界，不取代原生 Prisma 持久化測試。

`Playlist` 與 `PlaylistEntry` 保存個人清單和排序。升級時，`20261008000000_remove_playlist_import` 只移除已停用的 `import_hash`，保留 ID、entries、revision 和外鍵。本機部署需執行 `npm run db:generate`、`npm run db:migrate` 並重新建置啟動。Docker 在啟動時套用 migration。

## 上傳與資源所有權

`UploadService` 擁有程序內一筆上傳的 slot 與 staging 目錄；finally 清理 staging，即使清理失敗也釋放 slot。`receiveMultipart` 以 pipeline 寫入檔案，限制欄位、大小及磁碟預算，不將音檔全部載入 RAM。

`importFile` 與 `importStagedUpload` 共用 `.import-lock` 和發布流程。CLI 透過串流複製保留 inbox 原件。伺服器自己建立的 `.uploads/upload-*` 檔案可在同一檔案系統上以 rename 移入暫存位置，驗證檔案類型、連結數、大小及雜湊。跨檔案系統時檢查目的端空間再複製。兩條路徑都會去重、解析 metadata、原子改名及建立資料列。失敗清理未發布檔案，並在外層 finally 釋放鎖；原有 crash lock 的人工檢查規則保留。DB rollback 無法撤回檔案系統改名，因此檔案發布失敗補償保持明確。

`server.ts` 透過 `infrastructure/shutdown.ts` 管理停止：SIGTERM、SIGINT 與啟動失敗共用同一個 stop promise，避免重複關閉。Fastify 停止接收新請求並排空已接受的 HTTP 工作後，onClose 才斷開 DB；即使斷線失敗也移除訊號 listeners。測試使用實際 HTTP socket 與注入的 DB 操作確認這個順序，不替代原生 Prisma 交易測試。CLI 在 finally 斷開 DB。程序內 slot 與跨程序 filesystem lock 職責不同，不把記憶體布林值當跨程序鎖。

## YouTube 匯入與曲庫管理

`uploads/youtube.ts` 只解析網址與呼叫下載腳本：`youtubeId` 從 YouTube／YouTube Music 單首連結取出 11 字元影片 ID，忽略 `list` 等參數並拒絕播放清單、其他網域與非 HTTPS。`downloadYoutube` 在上傳 staging 目錄以子程序執行 `scripts/download-youtube.py`，限制時間、輸出與檔案大小，並把 yt-dlp 的錯誤轉成管理頁可讀的 `UploadError`。子程序只繼承必要的執行及網路環境設定，不繼承兩組金鑰、資料庫連線或 `NODE_OPTIONS`。

`download-youtube.py` 先選格式再下載：m4a 才加上 yt-dlp 的縮圖轉 JPEG 與 EmbedThumbnail（需要 ffmpeg、mutagen），把影片縮圖嵌入音檔；webm 不支援內嵌，直接保存。嵌入後的檔案才交給匯入流程計算 SHA-256 與大小，因此資料庫與實際檔案一致。

封面不另外保存：`SongService.cover` 以 `ingestion/cover.ts` 的 `embeddedCover` 從音檔標籤讀出 front cover（或第一張圖），以圖片位元組判定 JPEG／PNG／WebP，超過 5 MiB 或無法辨識時視為沒有封面。回應帶 `Cache-Control: private` 與以音檔 SHA-256 作為的 ETag，Bot 與網站可快取並以 304 驗證；封面由 Node 回傳，不經 X-Accel。

`CoverCache` 依音檔雜湊、inode、mtime 與 ctime 辨識版本，採 LRU 淘汰。上限為 256 筆及 48 MiB 圖片。相同版本的並行讀取共用一個 Promise，同時最多解析三個檔案。沒有圖片的結果可快取，解析失敗則留待重試。

`UploadService` 同時擁有 multipart 上傳與 YouTube 工作的處理 slot：兩者互斥，背景工作狀態保存在程序記憶體（最多 32 筆），`drain()` 讓關閉流程等候進行中的下載。下載完成的檔案交給 `importStagedUpload`，以 `videoId` 建立 `youtube_sources` 紀錄。去重先查影片 ID（音檔完整則不下載），再以 SHA-256 判定相同音檔；歌曲刪除中或原音檔損壞且重新下載內容不同時拋出 `ImportConflictError`，對應 409。

`CatalogService` 提供管理用搜尋（包含停用歌曲）、標籤修改與永久刪除；不改音檔與雜湊。刪除與匯入共用 `storage/importLock.ts` 的 `.import-lock`：先把歌曲標記為 `deleting` 隱藏，再刪檔、刪資料列，`youtube_sources` 以外鍵 cascade 一併移除；中途失敗可用同一請求重試。YouTube、catalog 與上傳路由都以 ADMIN_TOKEN 驗證，routes 只做 schema 與錯誤映射。

Docker 中 yt-dlp 經 `YOUTUBE_PROXY`（預設 `socks5h://warp:1080`）連線，避免 YouTube 對機房 IP 的登入驗證；`warp` 服務以 socat 把 WARP 只綁 loopback 的 SOCKS5 埠開給 compose 網路，不對主機發布、不需 NET_ADMIN。

WARP 出口 IP 被判定為機器人時，`downloadYoutube` 拋出內部的 `BotCheckError`，呼叫 `uploads/egress.ts` 的 `rotateEgress` 連到 `YOUTUBE_EGRESS_CONTROL`（預設 `warp:1081`），成功後只重試一次，失敗則保留原錯誤。控制埠由 socat 對每個連線執行 `warp/rotate.sh`：以 flock 序列化、30 秒內不重複，重新連線並確認 `warp=on` 後回 `ok`，否則回 `error`。API 不送任何資料、等對方回覆並關閉；任何連線錯誤或逾時都視為失敗，不影響原本的錯誤訊息。YouTube 工作本身由 `UploadService` 序列化，因此換 IP 不會與另一個下載重疊。

## 前端邊界

controller 管歌曲佇列、逐首 metadata／狀態、目前 request、busy、啟用狀態與檔案上限，client 管網路，view 管 DOM。多首選檔／拖曳仍依序呼叫單檔 POST /v1/songs，不改 multipart 上限或後端上傳 slot。以 request generation 拒絕已完成／取消上傳的晚到進度，dispose 取消請求並忽略晚到結果、不開始下一首；一般 pagehide 清理 listeners，瀏覽器保留頁面於 bfcache 時保留可恢復狀態。

選檔後由佇列持有 File，清空 picker 以允許再次選取相同檔案；成功／重複會釋放該首 File 並保留結果。格式或大小不符的檔案標記為 invalid 並略過，失敗／取消／待處理的檔案保留供重試。取消停止剩餘項目；個別上傳錯誤繼續，其餘項目遇 401、403 或 507 才停止整批。批次結束釋放 busy，再次提交僅處理未完成項目。重新選檔替換清單，狀態僅存在目前頁面。token 僅來自頁面 input，不寫 localStorage/sessionStorage，不放在 URL。檔名與伺服器回應以 textContent 顯示，靜態資源使用明確清單，保留 CSP、nosniff 與 no-store。

`app.js` 組裝上傳、YouTube 與歌曲管理三個分頁，三者共用同一個金鑰 input。`catalog/api.js` 不依賴其他前端模組；catalog 模組不引用上傳模組，避免兩組狀態互相耦合。

## 驗證與維護

從 `api/` 執行：

```bash
npm ci
npm run db:generate
npm run build
npm run typecheck
npm run check:architecture
npm run test:unit
npm test
```

`test:unit` 不需 Prisma 原生引擎：測管理頁 controller、Chromium 操作（含 YouTube 匯入、編輯與刪除）、HTTP 契約、清單規則、YouTube 網址解析、WARP 換 IP 控制及實際 SQLite migration SQL。Chromium 預設 `/usr/bin/chromium`，可由 BROWSER_PATH 指定；找不到時瀏覽器案例會標記 skip。測試全程使用 fixture／暫存資料，不寫正式曲庫。

`npm test` 另外執行原生 Prisma／SQLite 整合測試：匯入、去重、容量、權限、兩個獨立 Client 的同版本競爭、transaction rollback 與持久化。HTTP contract 測試注入 service，只證明 HTTP 邊界，不能替代這些 DB 測試。正常 generation/build 完成後，Bot 的 `scripts/test-playlist-server.mjs` 驗證真實跨庫 HTTP 與 SQLite。

部署時需產生包含原生引擎的 Prisma Client 並套用 migration。Nginx 的實際音檔傳輸由隔離測試驗證，Discord 語音播放則需在 Bot 端另行驗證。

架構檢查限制 shared/storage/model 的反向依賴、管理頁 view/client 與 catalog 模組的依賴方向、catalog 後端不得引用 uploads，以及静態 runtime 循環。新增功能先放到對應 module，由 app 組裝；需要新的副作用邊界或獨立狀態才抽 service，不機械式增加層級。
