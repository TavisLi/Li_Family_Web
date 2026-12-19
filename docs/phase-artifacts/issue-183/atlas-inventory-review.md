# Travel Atlas #182／#183 唯讀 inventory

這個入口盤點現存 Plan／Memory 的 owner、狀態、穩定 keys、Geo／Geo Base 與照片關聯摘要。候選採納、內容、Media、migration、部署和發布各走既有的獨立批准。沿用 [#105 Production SELECT-only](../issue-105/slice-1-run-contract.md#production-select-only-accepted-simplified-route)。

## 本機隔離驗收

使用獨立 PG17 測試 cluster，Unix socket 位於權限 0700 的 `/tmp/atlas-inventory-pg17.*`，TLS listener 只綁 `127.0.0.1:59747`。fixture 需空 database `postgres`、本機管理角色 `fixture`、host SCRAM、含 loopback IP SAN 的一次性 CA 憑證 `server.crt`。套用程式只讀取既有 migration snapshot 中的型別與欄位，注入合成資料。執行後保留摘要並關閉隔離 cluster。

```sh
node src/scripts/atlas-inventory.pg.test.mjs /private/tmp/atlas-inventory-pg17.<fixture>
node src/scripts/run-atlas-inventory.mjs --binding
```

## 正式配置批准稿

> 我批准在 `iujasyrvypdcmkmorcud/postgres/public`，以封包指定的既有來源表 owner，對照已合併 commit 和配置 SQL SHA-256，執行一次 `atlas-inventory-provision.sql`。本次只新增 NOLOGIN 無 membership 的 `atlas_inventory_reader`、私有 schema 與單一 security-barrier view。確認來源表 owner 一致、沒有 FORCE RLS、命名與 ACL 無碰撞，以及可信控制平面證據確認 schema 不位於 Data API exposed schemas 或 extra search path。配置後由獨立讀取核對 view 定義、source ownership、完整分母、有效 grants、匿名／Family／Data API 隔離及非目標角色保全。批准自明確回覆起 30 分鐘有效；發現漂移、warning、權限外溢或提交結果不明時停止。

這份批准稿須先補正式 owner、Data API 觀測、已合併 SHA、配置 SQL 雜湊、恢復及獨立讀回方案。配置檔會拒絕角色／命名碰撞及不符的來源表 owner／FORCE RLS。實際 reader 啟用須另行批准，透過既有安全交接發放目標專用憑證，採 SCRAM、LOGIN，`VALID UNTIL` 最長 30 分鐘。憑證及 TLS CA 依已審的既有來源交接，流程禁止將密碼放入 Git、對話、批准檔或收據。讀取窗結束後，按已批准清單執行 NOLOGIN、清空密碼、核對既有 Reader 權限與本角色無活動 session。期限只會拒絕新連線；撤權若須關閉既有 session，須對準本角色及本批連線識別後執行。回收角色／view／schema 是獨立動作，先核對依賴並確認 scope。

## SELECT-only 執行批准稿

> 我批准依已合併 commit、SQL／bundle 雜湊、當期 catalog 指紋、CA 雜湊及可信 Data API 快照，在 Production `iujasyrvypdcmkmorcud/postgres/public`，以專用角色 `atlas_inventory_reader` 經帶 project ref 的 Supavisor session pooler 5432／verify-full 執行一次盤點。批准自明確回覆起 30 分鐘內、且在角色到期前有效。同一連線、REPEATABLE READ READ ONLY、逐句核對；最多 5 次 dispatch／round trips，含一次 ROLLBACK。inventory 最多 768 筆，超過 176 KiB 時只回超限訊號；入站 256 KiB。statement 5 秒、lock 1 秒、idle 5 秒、transaction 20 秒，端到端 25 秒。發現角色／catalog／SQL 漂移、警告、逾時、超限、mapping 不明、批准失效或回滾不明即停止，保留受控收據。

執行人須先核對 Human 原始決定、視圖 owner／RLS 全量可見性與現行控制平面證據。以 `--binding` 輸出的 Node／依賴雜湊建立 plan，綁定 `target`、`role`、`limits`、`binding`、`catalogSha256`、`caSha256`、`dataApi` 及固定的私有 `receiptPath`。正式批准另帶 `planSha256`、`target`、`action=production-read`、`attempts=1`、`revoked=false`、`validFrom`、`validUntil` 和 `humanDecision`，並從原始批准來源核對。入口在連線前排他建立嘗試記錄；已使用的批准不可重送。只有在已批准的執行環境才提供記憶體內的 `ATLAS_INVENTORY_READER_URI`。stdout 只回摘要，完整技術 keys 和計數留在模式 0600 的私有收據。

```sh
node src/scripts/run-atlas-inventory.mjs --production <plan> <approval> <approval-sha256> <ca> <private-receipt>
```

## 超限分批

現有入口遇 769 筆或 payload 超限時停止並回滾。採用名冊預估規模，超限後另定 Plan、Memory 的 owner ID 半開區間，每批由穩定複合 key 排序。新批准固定總分母、區間、每批列數／位元組／時間、查詢數及跨批指紋。優先讓全部頁面共用一個快照；需要跨交易時，先以受批准的完整 owner／revision 指紋對帳，各區間需互斥且聯集等於基線。每批可涵蓋 `current` 與關聯的 `latest_draft`，全量分母只以 owner 計數。超限的既有批准不能拿來重跑分批。
