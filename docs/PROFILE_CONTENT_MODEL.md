# Profile Studio 內容模型

公開模式、本機模式、AI 回答檔與手動 Markdown 編輯共用同一份內容契約。`src/content` 是網站唯一來源；Studio 的瀏覽器草稿不是另一個公開資料庫。

## 本機 Studio

Windows 建議直接雙擊 `start-studio.cmd`，或執行：

```powershell
.\start-studio.cmd
```

在 Windows PowerShell 可使用 `npm.cmd run studio`；其他環境使用 `npm run studio`。

此命令同時啟動：

- `http://localhost:4321/studio/`：Profile Studio 主編輯器；頂端 route 會在同一分頁前往籤詩與 Icon 工具。
- `http://localhost:4322`：只綁定 loopback、沒有獨立 UI 的背景寫入 API。

背景 API 不會部署到 `dist`，GitHub Pages 上也不存在。公開 `/studio/` 使用 `localStorage` 保存文字、IndexedDB 保存圖片 Blob，並以 ZIP 匯入／匯出；不會嘗試連線 GitHub。以 `npm run studio` 啟動時，同一頁會偵測背景 API，只有使用者按下「儲存到專案」才把通過檔頭驗證的 PNG、JPG、WebP 或 GIF（單檔上限 5 MB）寫入 `public/images/`，再套用內容。

所有欄位都即時送入嵌入的正式首頁；首頁與 Studio 使用同一份正式 CSS、ProfileRenderer 結構及 Icon catalog。唱盤會在 renderer 更新後重新掛載正式 YouTube Player；今日手氣也會重新綁定抽籤事件。播放清單或籤桶資料未變時會保留現有互動節點；修改籤桶時才換入新資料，避免編輯其它文字便中斷播放或清除已抽結果。寫入仍保持明確按鈕，不會因輸入事件自動修改檔案。

唱盤共用 `src/scripts/youtube-player.ts`，直接使用 YouTube 跨來源 iframe，不在正式頁或 Studio 預覽載入第三方 API 腳本。控制介面只允許 cue、play、pause、load 與 seek，檢查回傳 origin、來源視窗、widget ID 與資料型別。其 widget 訊息格式來自 YouTube 的播放器實作，並非有版本保證的公開 wire API；若供應商調整格式，需重新驗證交握與播放控制。啟動失敗會顯示重試操作，不退回載入外部腳本。預覽更新會保留已連接的播放器 section，支援 `moveBefore` 的瀏覽器也會在重排 section 時保留 iframe 的播放狀態。

連結管理分為個人資料下方的社群 Icons，以及首頁 Links 卡片。新增社群時先從內建服務與 Icon 選擇；「自訂網站」使用一般網站名稱、URL 與箭頭 Icon。若目前建置允許公開 Studio，Links 尾端會由程式加入「建立你的自介網站」入口；它不是使用者內容，不會寫進 `src/content/links` 或匯出的回答檔。

圖片板塊是 `blocks/*.md` 中的 `layout: image`。Studio 可上傳圖片、使用 `/images/` 專案路徑，或保留公開 HTTPS 圖片網址，並建立滿版、左右分割、海報式版型，設定比例、裁切焦點、替代文字、Markdown 附文及顯示錨點。`placement` 會實際錨定在 Links 前、Links 後或 About 後；若對應首頁板塊被隱藏，圖片板塊會移到主要內容尾端，避免內容消失。

「完成設定」集中 ZIP、JSON、匯入、還原與本機儲存。完整 ZIP 會包含回答檔和瀏覽器中的上傳圖片；單獨 JSON 會保存文字、籤桶、`/images/` 路徑與 HTTPS 網址，但不包含圖片 Blob。

字型使用 `src/data/font-presets.json` 白名單。`system` 不發出外部請求；其他選項由 Google Fonts 載入，且目前只收錄 SIL Open Font License 1.1 字型。內文與展示標題可分開設定。

## 欄位責任

| 使用者操作 | 實際檔案 | 驗證來源 |
|---|---|---|
| 基本資料、字型、字級、About 排版 | `profile/main.md` | Studio + Astro collection schema |
| 首頁五大板塊順序、顯示與標題 | `profile/main.md` 的 `homeOrder`、`homeVisibility`、`aboutHeading`、`linksHeading` | 順序固定五個唯一值；顯示設定可為任意子集合 |
| 社群連結 | `links/*.md` | URL protocol、content schema |
| 自介卡片 | `sections/*.md` | `order`、`visible`、layout |
| 圖片板塊 | `blocks/*.md` | 圖片路徑或 HTTPS 網址、區域、版型、比例、焦點與替代文字 |
| 播放清單／抽籤／網頁內嵌 | `blocks/*.md` | 各 block 的條件驗證 |
| 籤桶內容 | `fortunes.json` | 共用籤桶模組的 ID、等級、分類、訊息、啟用數與 revision 驗證 |

籤桶管理採整份檔案儲存：搜尋不改變來源順序，只有上移／下移操作會改變草稿順序。`profile.answers.json` 的選填 `fortune` 物件包含標題、說明與籤桶；舊版回答檔沒有此物件時，套用流程會保留專案既有籤詩。籤詩頁直接儲存時若偵測到 `fortunes.json` 已被外部修改，Studio 會拒絕覆寫並要求重新載入。

唱盤欄位在 Studio、AI 回答檔與手動 Markdown 三種入口都接受 YouTube 播放清單完整網址或 playlist ID；`si` 等分享參數可以保留，程式載入時會自動取出 `list` ID，Studio 儲存時則只保留 ID。`embedBlocks` 接受一般網站網址、Notion／YouTube 網址或整段 iframe；共用 parser 只取出安全的 `src` 與高度，YouTube 會轉成正式 embed URL，Notion 查詢參數則保留。`preview` 產生簡化連結卡片，`inline` 則嘗試 iframe 內嵌，實際是否允許仍取決於來源網站的回應標頭。

## 為什麼線上 Studio 不直接發布

GitHub Pages 是靜態主機，無法安全地在公開頁面直接改 repository 檔案。若做可發布的線上 CMS，就需要 OAuth、後端、權限與 token 保存。這個版本只會在 `auto` allowlist 或 `public` 模式產生公開 `/studio/`；進入的訪客能編輯、正式預覽與下載設定包，但頁面不持有 repository 權限。真正寫檔仍在本機進行，因此保留 Git review、沒有後端成本，也不會把 token 放進瀏覽器。

`ONLINE_STUDIO_MODE=auto` 是正式部署預設值，會比對 `ONLINE_STUDIO_ALLOWED_REPOSITORIES` 與 `ONLINE_STUDIO_ALLOWED_SITES`；未命中的 fork／網域不生成 `/studio/` 及其籤詩、Icon 子路由與入口。`public` 明確公開，`off` 明確關閉。`npm run studio` 屬於本機專案模式，不受正式部署開關限制。

未來若需要真正的非開發者線上發佈，可在不改內容模型的前提下增加 GitHub App/OAuth 後端；後端只要產生同一套 Markdown 即可。

## 擴充原則

`sharing`（`enabled`、`publicUrl`、`showTemplateCredit`）寫入 `profile/main.md` 的同名物件，由 `scripts/profile-sharing.mjs` 共用驗證。`enabled` 控制公開首頁 QR Code 入口，不限制 Studio 名片製作；`showTemplateCredit` 僅控制分享圖署名。`scripts/studio-public-url.mjs` 從 Astro site/base 推算 Studio 的 `defaultPublicUrl`，只有開發模式才可讀取 GitHub origin 作為備援；靜態建置不使用本機 origin，也不輸出原始 remote、憑證或專案路徑。建議網址只供顯示，使用者輸入或按「採用建議網址」才寫入草稿的 `sharing.publicUrl`。空白時公開首頁使用當下的 HTTPS 網址及路徑，不含查詢參數或錨點；Studio 預覽與產圖不套用推算值。`media.socialImage` 寫入 `socialImage`，使用既有圖片驗證、交易式寫入、去重命名與 ZIP 引用篩選。嵌套 frontmatter 使用 YAML serializer 保持型別。`ProfileRenderer` 與動態 renderer 都透過 `createShareProfile()` 提供相同資料，`ProfileShare` 使用獨立的 `profile-qr.js` 在 renderer 更新時同步 QR Code 與網站連結。正式首頁與 iframe 預覽均不載入名片產圖面板；名片 Canvas 產生、下載、圖片分享與 OG 封面保存僅由 Studio 提供。QR 在本機編碼；名片長文字省略、外部圖片／字型失敗有明確退回提示。OG 封面由使用者明確產生保存，build 不連線抓圖或重新產圖。

情境模板位於 `scripts/profile-presets.mjs`，只更新 `appearance`。`appearance.hiddenSections` 與 `appearance.showImages` 分別寫入 `profile/main.md` 的同名欄位，控制版面而不更改卡片、播放清單或圖片內容。舊回答檔預設不隱藏任何板塊、顯示圖片。正式與預覽 renderer 都讀取這些設定；圖片原錨點被隱藏時移到尾端，除非已關閉圖片板塊。

- 新增一般內容欄位時，同步更新 `src/content.config.ts`、Studio／回答檔執行期驗證與 JSON Schema；URL 欄位應沿用共用的安全協定規則。
- 新增全新視覺 block 時，才修改 Astro component 與 CSS。
- 所有寫入路徑必須限制於 `src/content` 或 `public/images`。
- AI 產生的檔案使用 `generated-` 前綴，讓重複套用可預測，並避免刪除手寫檔案。

## v1.3 專案更新介面

`scripts/profile-contract.mjs` 集中管理答案版本、apply mode、外觀預設、數值範圍與共用 enum。`profile-answers.mjs` 負責把完整 replace 文件或部分 merge patch 解析成已驗證答案與 update key 集合。

`scripts/profile-project.mjs` 是本機寫入的深模組：它驗證圖片、建立 `src/content` 與 `public/images` 暫存副本、配置不覆蓋的檔名、執行 content writer、輸出帶 token 的唯讀 plan，最後以 project-level queue 和 atomic writes 提交。apply 必須帶回使用者確認的 plan token；若底層內容或套用結果已改變，就要求重新預覽。Studio 只透過 `/api/project/plan` 與 `/api/project/apply` 使用這個介面。

前端 `src/scripts/studio-media.js` 封裝 IndexedDB 與圖片序列化，`src/scripts/studio-project.js` 封裝本機 plan/apply transport；`online-studio.js` 保留編輯狀態與 UI 協調，不再自行逐檔寫入。

本機 transport 由 `createStudioApiClient()` 讀取終端機啟動連結中的 `studio-token` fragment，立即清除網址中的憑證，以同分頁 sessionStorage 保持主 Studio／籤詩頁與重新整理的連線，並在所有 API 請求附加 Authorization。服務只在記憶體保留本次隨機憑證，不加入 Astro env 或 bootstrap，也不在 API 回傳；未帶憑證的請求無法讀寫 adapter。新分頁需使用啟動連結，服務重啟後舊憑證失效。同源預覽仍受信任，此控制不提供 OS 使用者隔離。

`readSettingsZip()` 在保存資料前驗證 local headers、central directory、EOCD、CRC 與資源預算（50 MB 整包／128 項目／64 KB metadata／2 MB 回答文件／64 張圖片／每張 5 MB／圖片總量 40 MB）。先驗證所有 ZIP 項目，再只保存回答文件引用的圖片；既有 immutable Blob 不因匯入而刪除。直接內嵌則共用 `isSafeInlineEmbedUrl()`：答案、Markdown schema 與兩個 renderer 都拒絕本機名稱、私人／保留 IP 與帳密；預覽連結仍接受一般 HTTP(S)。此位址檢查不包含 DNS 或重新導向驗證。

`studio-draft.js` 集中管理主 Studio 與籤詩頁的草稿版本、跨分頁寫入鎖與衝突偵測。專案識別由 `scripts/studio-scope.mjs` 產生不含本機路徑的雜湊；IndexedDB 也依相同識別隔離。主 Studio 的撤銷記錄只存於目前分頁，保留 immutable Blob 以復原圖片。輸出前由 `referencedStudioImages()` 篩選目前引用的圖片；同名圖片的配置與圖片交易另受共同鎖保護。

答案驗證的錯誤可附帶 `path`，例如 `links.1.url`。`studio-validation.js` 只負責將該路徑映射到編輯欄位，不另寫一套驗證規則。正式頁只載入小型 `profile-preview-loader.js`；確認是 `?studioPreview=1` iframe 後才載入完整預覽橋接與 renderer。
