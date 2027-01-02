# #257｜2026 年度時光報告候選
狀態：本機隔離候選，尚未使用正式資料、發布或部署。

## 介面與資料
沿用 WrappedSnapshots、/wrapped、現有翻頁元件。年度摘要、統計、故事三層，統計卡顯示口徑，點選卡片可跳轉，手機直向排版。沒有封面不放假照片；無完整證據顯示「—」，有完整且確定沒有紀錄才顯示 0。此候選的所有示範均為合成資料，沒有真實家庭內容。

## 統計口徑（待確認）
- 範圍：2026/01/01 00:00 至 2027/01/01 00:00（臺北時區、含起點不含終點）；只有日期的欄位視為當地日曆日，有時區的時間戳按臺北時間轉換。
- 旅行：以 Travel Memory 結束日歸年且已發布；排除行程計畫、未完成草稿。跨年旅行不重覆列入兩年。
- 文章：以 Post 的發布日歸年，按 ID 去重。
- 時光：TimelineEvent 只計手動新增事件，避免與旅行、文章、願望來源重複計數。
- 願望：BucketItem 的狀態 completed 且完成日期在年度內；只有目標日不算已完成。
- 各指標為各自的分類，不相加當成總活動數。相同 ID 有衝突、無法解析日期或來源不完整時，該項未確認。
- 純計算 helper 不自行查詢資料庫。正式來源須先完成獨立、經批准的唯讀核對，確定完整及可見性，才允許將數字記錄到草稿；本輪沒有將計算 helper 接到正式資料路徑。
- 年度摘要和故事由家人審閱，允許只使用經授權的家庭內容；不自動帶入照片原始 URL、座標、人物資訊或私人連結。

## 現有行為與待決策
- 現有 /wrapped 及首頁入口以家人登入限定；isWrappedAvailable 僅 UTC 十二月開放，2027/1/2 無法展示 2026 年完整報告。本輪不改政策。建議「人工發布後全年可讀」，日期由已發布時間控制而非每年限定十二月。
- 現有 WrappedSnapshots collection 的匿名 isPrivate=false 及已登入 draft 讀取規則需另行安全審查。建議年度報告只允許家人讀已發布項，管理角色依既有工作規範可管理草稿；直接 API 和快取隔離也需獨立驗收。本輪未改權限。
- 現有 seed 有 2026 年示例資料，不得使用為正式統計；確認正式庫是否已有同年度唯一記錄須有獨立唯讀批准。本輪未執行 seed。
- 下一步：先接受候選內容及決定發布時段，另核准正式只讀資料範圍與安全修訂；通過獨立驗收後再批准寫入草稿與發布。不可因本機畫面通過就標示正式資料或部署完成。

## 本機驗收紀錄（2027/01/02 臺北）
- 基線 main `5c98f89a6ad2d0c36cd57bc7d122f2c5e077820e`，含 #256、#254。專用 worktree/branch `codex/phase-257-annual-wrapped-20270102`。
- Node 24.21.0，pnpm 10.28.0 由既有 corepack cache 使用，offline frozen-lockfile 安裝，未新增依賴或費用。
- PASS: `pnpm build`，完成後 `tsc --noEmit`，`pnpm lint`（無 ESLint warning/error），`node --import tsx src/lib/data/wrapped-annual-report.test.ts`、既有 `phase-7-domain.test.ts`、`git diff --check`。
- PASS: 實際本機 Chrome 320/390/768/1440px，無橫向溢出，首尾翻頁 disabled，統計/故事點選將焦點及畫面帶回故事區，已確認零與未確認「—」可辨，缺封面明示非 loading。
- PASS: 空資料、無已發布報告、季節鎖定頁；季節鎖定不渲染年度封面、數字及故事。
- PASS: 瀏覽器 QA 只允許 loopback:3257，外部請求 0、頁面錯誤 0。QA 路由是暫存、只在本機 development 以環境旗標啟用，驗收後移出 repository。正式 build 不含該路由。
- 未驗收：真實 Production 統計、正式 API family-only 隔離及實際完整報告的發布；保留 BLOCK，不視同本機 PASS。無 Production 連線／寫入、無權限與 schema 修改、無 PR/merge/部署/Issue close。
