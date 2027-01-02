# #257｜年報封面關聯防推知補驗（本機）
基線：獨立本機安全候選 87833285f078c5975ee47a556ae495ea2dccf895。此補驗不修改 #258，不讀寫正式環境。

## 已重現的缺口
合成 PG17 中，一份家人可見、已發布的 Travel Memory 及其 Day 引用相同的 private Media。普通家人可依既有旅行授權正向讀到該 Media，但年報引用同一 Media 時，直接 depth 0/1 與窄 populate 都是 null。原本年報關聯過濾仍使用原始關聯：heroMedia.equals 私人 ID、exists=true、heroMedia.familyAssetKey.exists=true、count 與 GraphQL totalDocs 可識別該年報關聯存在。

## 最小修正
- collection read/count/readDistinct 的 beforeOperation，只有普通 family 的使用者自訂 where 封面條件才改寫為可見公開封面語義；private hero 與缺圖等價。exists true 只含有公開封面的報告，exists false 包含隱藏封面及無封面報告。等於/集合/排除條件與巢狀關聯的查詢都受公開封面 guard 控制，AND/OR 保留原本結構。
- 家人 raw heroMedia 排序／distinct 拒絕，避免透過原始 ID 順序或分組推知隱藏關聯。正常年度／普通欄位排序及一般公開封面篩選不變；admin 原始管理查詢、既有 Media/Travel 權限完全保留。
- 既有 afterRead 的 public-eligibility check 繼續保留，基礎 UI 對私有封面保持缺圖安全；無 schema/migration/依賴變更。
- 新增純合成 query 語義回歸及 hook 分流測試，登錄 CI offline allowlist（all/front-end）；與本機真實 PG/REST/GraphQL 檢查互為補充，不假稱純單元測試等於資料庫行為。

## 合成資料
重用前次新建、已核對的獨立 PG17 fixture，只新增合成家人可見的 Travel Memory / Day、缺圖年報。無照片二進位、R2、真人資料或 Production 存取。最終驗收網路限定 loopback，測試後停止本地 server。

## 待決
後續完整安全補丁獨立於 #258，需依確切本機 commit／patch SHA 另行審查及批准推送；正式資料、正式私人封面 Grant、遠端 CI/CodeQL、merge/deployment 均非本合成驗收範圍。

## 驗收結果（2027/01/02 臺北）
- Baseline 真實 API/REST/count：私人 hero equals 2 回傳 2026（totalDocs=1），exists=true 含 private 年度（3），exists=false 僅缺圖年（1），巢狀 familyAssetKey exists=true 回 2026；GraphQL totalDocs 同樣 1。此已確認為真實關聯推知缺口。
- 修正後 production-mode HTTP 41 檢查群組 PASS：兩個普通家人從同一可見 Travel Memory/Day/Media 正向讀到 private ID；年報 depth0/1、窄 populate、GraphQL、HTML/RSC 不回傳 private hero。private equals / nested private exists 均 0，公開 equals/in/exists true 保留兩筆，exists false/equals null 讓隱藏與缺圖同為無封面；and/or、negative predicates、正常年度 sort、admin 直接管理查詢、GraphQL count、首頁與年報匿名/多帳號續讀皆 PASS。
- production HTML/RSC（首頁及年報）Cache-Control 為 private,no-cache,no-store,max-age=0,must-revalidate；REST/GraphQL no-store。Chrome 真實家人及 admin 授權首頁與年報、缺圖、登出後歷史返回與重新進入、改用另一個家人登入全部 PASS；0 外部瀏覽器請求、0 年報私人 hero blob 請求、0 JS page errors。最終本機 production server network guard 阻擋次數 0（全部網路受限），dev 測試啟動時有一次套件非本地 fetch 嘗試被 guard 阻断。
- PASS：build 後 tsc、全站 lint、CI governance、四項相關單測/快取回歸、frontend allowlist 12 files（含新語義回歸）。既有完整 130-file allowlist 在前一安全 patch 已通過，本輪不重跑無關全套。
- Next 及專用 PG17 均停止。無 Production／權限／schema／migration／正式資料操作。遠端 CI/CodeQL 仍待另行批准的提交。
