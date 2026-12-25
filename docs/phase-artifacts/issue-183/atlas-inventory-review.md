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

## #242 後續：metadata-only 正式入口（本機交付，尚未批准 Production）

此入口只讀 24 個固定 relation 的 catalog 摘要、三個命名碰撞計數、兩個指定 migration marker 與交易／角色資訊。不讀業務列、照片、座標、EXIF 或完整 ACL 內容；不使用 `atlas_inventory_reader` 或舊照片 Reader。固定 `atlas-metadata-read.sql` SHA-256 `4cf0d27d80c065ec46cd0ba6ab181c75b75413e14ba4083eea62563c0ebb4c4e` 未變更；#242 receipt 的當時 admission disabled／低門檻 fixture／raw-wire UNKNOWN 結論原樣保留。metadata 專用 bundle 如下取得：

```sh
node src/scripts/run-atlas-inventory.mjs --metadata-binding
node --import ./src/scripts/fixtures/issue134-offline-guard.mjs --test src/scripts/atlas-metadata-admission.test.mjs
```

### 必要的外部證據（本 PR 不執行）

1. 核對可信控制平面 Data API enabled、exposedSchemas、extraSearchPath，確認 `travel_atlas_private` 排除；缺任一清單不得將 disabled-only 視為 PASS。保留同 project 的原始觀測、時間與 SHA-256；本入口要求 24 小時內。
2. 只可使用獨立已審核的短效 `atlas_metadata_reader`。若未證實存在，另審最小角色設定、啟用、憑證安全交接、到期／NOLOGIN 回收與獨立讀回；本 PR 不建角色、不調整 PUBLIC、不建立 projection。驗證 LOGIN、NOINHERIT、NOSUPERUSER、NOBYPASSRLS、NOCREATEDB、NOCREATEROLE、NOREPLICATION、無 membership、實際期限。最低權限只允許讀取 catalog 與 `public.payload_migrations(name,batch)` 的兩個 marker（固定 SQL）；以有效權限（含 PUBLIC／間接權限）檢查其他 application table/column/schema、寫入能力、可執行的高權限／有副作用 application 函式，以及 marker 可見性。若角色過寬、RLS 可能遮蔽目標 marker、需變更非目標權限或證據無法獨立取得，停在 BLOCK。此角色設定證據和配置、正式讀取各有其獨立批准。不要用 `postgres` 執行盤點。
3. 角色有效權限的觀測須在真正執行前由獨立可信來源重新驗證（最多 30 分鐘，`validUntil` 不超過觀測時間 +30 分鐘，且涵蓋完整執行）；其原始收據 hash 與 source reference 綁入 plan。固定 SQL 在第一次 SELECT 會重核有效登入身分、角色 flags、membership、期限、read only / repeatable read；**不能即時證明全部有效 grants、原始批准來源或外部撤銷狀態**。將 scope 內的資訊整理成 plan 不等於權威證據；經核准執行人須在啟動前查原始證據、Human 決定、ACL、來源時間與撤銷狀態，證據漂移即停。禁止用自己宣稱 PASS 的觀測替代獨立讀回。

### 待核對 plan 與批准（欄位契約，非批准件）

- plan：`target=iujasyrvypdcmkmorcud/postgres/public`、`role=atlas_metadata_reader`、`sqlPath=src/scripts/atlas-metadata-read.sql`、上述 `sqlSha256`，`limits={queryBudget:6,roundTripBudget:6,rowCap:24,responseByteCap:262144,logicalCatalogBytes:8192,elapsedMs:25000}`、`binding` 為 `--metadata-binding` 實際結果、`poolerHostname` 為獨立核對的 exact Supavisor session pooler hostname、已審 CA 的 `caSha256`、固定絕對 `receiptPath`。父目錄須為執行者所有、權限 0700、canonical 路徑；檔及 `.attempt` 均不得存在，不可 alias 或覆寫。第一個排他 attempt marker 在 DB 連線前建立；保留 marker，即使結果／收據不明也不可再使用同一批准。
- `dataApi`：`project`、`capturedAt`、`enabled`、`exposedSchemas`、`extraSearchPath`、獨立原始憑證的 `sourceRef` 與 `sourceSha256`；以 `reviewDataApi` 要求 PASS。
- `roleEvidence`：`target`、`role`、`status=PASS`、`capturedAt`、`validUntil`、`sourceRef`、`sourceSha256`、`publicAndIndirectGrantsReviewed=true`、`applicationColumnSelect=["public.payload_migrations.name","public.payload_migrations.batch"]`、`otherApplicationAccess=false`、`privilegedApplicationFunctionAccess=false`、`markerVisibility=COMPLETE_FOR_TWO_MARKERS`、`noMemberships=true`、`loginOnlyNonElevatedRole=true`。欄位取自已另行批准、獨立核對的原始證據；尚未取得，不建立虛構非合成收據。
- approval：`target`、`role`、`action=production-metadata-read`、`sqlSha256`、`planSha256`、`attempts=1`、`revoked=false`、`validFrom`／`validUntil`（UTC 且最長 30 分鐘）及 `humanDecision`（實際來源定位）。包含完整 plan／證據的明確 Human 單次批准，核准前不產生可執行件；改任何一項必須重新批准。角色到期、撤銷／漂移或窗口不涵蓋全程均停手。
- 綁定 #105 TLS：專用 `ATLAS_METADATA_READER_URI` 記憶體內交接，不得從其他變數、`.env`、舊憑證或另一路徑 fallback；同 project ref ＋已核准 exact Supavisor session pooler hostname 5432／verify-full、已審 CA hash、連線前 driver 設定與連線後獨立 peer 驗證。唯讀 `BEGIN`、四個固定 SELECT、同連線 `ROLLBACK`，共最多 6 dispatch/round trips；每 statement 5 秒、lock 1 秒、idle 5 秒、transaction 20 秒，端到端 25 秒（保留回滾 5 秒）；logical catalog 8192 bytes、raw inbound 256 KiB、24 列上限。發現異常、端點／角色／期限／hash 漂移、warning／cap／逾時即停，傳輸中斷未確認回滾保持 UNKNOWN，不重連／重試。

以下命令僅在獨立批准與原始證據俱備時才可執行（本 PR 不執行）：

```sh
node src/scripts/run-atlas-inventory.mjs --metadata-production <plan> <approval> <approval-sha256> <ca> <private-receipt>
```

### 收據判讀

私有收據 0600，保留計畫、批准、證據 SHA、角色／target、TLS peer、執行時間、限制、bounded 結果、回滾狀態，stdout 只顯示摘要。不完整 receipt／rollback 為 UNKNOWN。查詢 PASS 與 catalog precheck PASS 必須分開：24 筆名冊的實體存在、共同 owner、一般 relation kind、無 FORCE RLS、無命名碰撞、兩個 marker 各一筆有效批次才可取得 metadata precheck PASS；否則 BLOCK／UNKNOWN。即便 metadata precheck PASS，`formalInventoryReadiness` 仍 UNKNOWN：不能以本結果證明全部 schema fidelity／正式 source owner 的配置資格、projection／Reader 真實 ACL／全量分母、任何寫入或正式 inventory 授權。後續需依既有 #238 配置批准主張另行審核。保留 #182/#183 既有收據，不以 metadata precheck 取代正式盤點。
