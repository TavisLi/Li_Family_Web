# #257｜家人專屬、發布後全年可讀安全候選（本機）
狀態：隔離候選；未推送、未更新 PR #258、未合併或部署；正式資料及權限驗收仍 BLOCK。

## Scope
- 基線 PR #258 head 26824ba27e776eb5b9478a5881b059193549a22d，獨立本機分支 codex/phase-257-family-release-policy-20270102。
- WrappedSnapshots collection：匿名及非 users/family/admin 主體拒絕。普通 family 只讀 status published 且發布日存在且已到達的項目，isPrivate=false 不例外。管理員保留原有草稿管理用途；家人前台同樣必須經 release 條件。
- 取消 UTC 十二月限制，正式發布後全年與跨年可讀。首頁、/wrapped 先過濾可讀項目再按年度選取；未發布或未到期的較新報告不遮蔽已發布舊報告。未有可讀報告時，首頁 CTA 不回傳年或摘要。
- 不新增任何私人 Media 權限。普通家人讀年報時，另以原有 Media collection access 確認封面確為公開存放，否則一律 null；私有 storage、查詢錯誤與無法解析關聯時都退回無圖。管理員前台也只投影已確認的非私有封面及顯示必要欄位，不把來源路徑或私人 Media key 傳入 RSC/client。管理 API 的既有管理權不擴大。
- 既有 API private,no-store 規則補入年報路由回歸；CI offline allowlist 納入新 release-policy、年度統計單測與既有 phase-7 測試。
- 無欄位、schema、migration、資料內容或正式權限變更。

## 合成驗收
- 本機 Node 24.21.0 / pnpm 10.28.0，既存離線快取固定依賴。Build → tsc --noEmit、全站 lint（無 ESLint 警告或錯誤）、CI governance planner/validator、release policy/統計/phase-7/API cache focused tests 均 PASS。
- 以新建獨立 PostgreSQL 17 fixture，明確核對空庫、資料目錄、127.0.0.1 專用 port；只建立合成的兩位家人、一個管理者、六筆年報、兩個 Media placeholder；沒有私密照片二進位、R2 連線、正式資料或帳號。
- 實際 Next REST/GraphQL/HTML/RSC production mode 27 個檢查群組 PASS。包括匿名與無效 token/cookie、兩家人、admin 管理、admin 前台、isPrivate=false 不放寬、draft/future/missing publish time、depth 0/1 及 narrow populate、private hero key/alt/URL 不回傳、未發布報告不進前台、跨帳號 RSC 再讀、未發布空頁與首頁 CTA。年報頁 production headers private,no-cache,no-store；REST / GraphQL private,no-store。GraphQL production introspection 預設拒絕；驗收使用已在 dev 核實的 query。
- 真實 Chrome family/admin 390px 及 1440px 缺圖畫面、登出、兩步歷史返回與直接進入年報頁 PASS；外部瀏覽器網路請求 0、私人封面請求 0、JS page errors 0。
- 最終 production mode server 與 HTTP QA 以強制 Node network guard 限定 synthetic PG/Next loopback；Payload 3.90.2 的 debug 遙測設定只在本機使用，避免本機遙測送出（先前 guard 確認擋下一次套件遙測請求）；最後 production 重驗 guard 拒絕次數為 0、未發送外部請求。本機 dev 初次 HTTP 驗收未載入 guard，當時設定的停用遙測環境變數不被套件認可，無法證明匿名套件遙測未嘗試發送；全部測試資料均為合成，無個資或 Production 連線。
- 測試後停止 Next 及專用 PG fixture，未留下 server。

## 尚需獨立決策
- 這是新的存取政策而非 #258 已批准候選的一部分，需固定完整 patch/新 head 及獨立審查後才可 push 或申請 PR；不得直接修改 #258 head。
- 正式資料 read-only approval 需明確限定來源、年度、欄位與獨立回讀；既有 2026 唯一 snapshot、正式內容及實際私有封面尚未讀取。不能把合成數字當作正式成果。
- 不擴充私人封面讀取 grant。若正式年報要引用私人照片，另定專屬 Media 授權、關聯與 GET-only privacy verification；在此以前使用可讀的非私有已批准封面或保持缺圖。
- 任何正式 merge / deployment / content write / publish 需要各自的授權與驗收。
