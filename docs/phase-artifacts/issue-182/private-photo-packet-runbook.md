# #182 私人照片執行封包與恢復

本流程適用於已審的新增照片批次與其後的新草稿。照片、草稿與清理分別使用獨立的 #105 批准。批准須以當期、實際可見的讀回為基準。

1. 在獨立的 Production 唯讀批准下，使用 `readFamilyMediaSnapshot` 與
   `familyPhotoProtectedObserver` 取得同一交易的 Media 快照、零 Memory／版本、
   唯一 origin Plan 及保全 fingerprint。用獨立 R2 reader 觀測相同 roster 的
   exact keys。以 `capturePhotoCreateBeforeImage` 核對相同 target、Registry、
   roster、rollback 和完整缺席，保存其輸出為 `before.json`。同一份快照用於
   `buildFamilyPhotoCreateReview`。保留審過的讀取收據和部署／schema 證據。
2. 準備工作樹內 `.travel-media-staging/<新封包目錄>`，目錄 0700、檔案 0600，
   已審 Keychain helper 為 0700。同一目錄下使用 #209 產生 `handoff-plan.json`
   及 helper。另準備 `review.json`、`prepared.json`、`registry.json`、`source.md`、
   `original-index.json`（原件根路徑、Registry SHA 與逐筆資產 ID、bytes、相對路徑）、
   `before.json`、`credential-evidence.json`（僅正式交接與角色證據摘要）、
   `select-tls-policy.json`、`ca-review.json` 及 `server-root.crt`。
   TLS policy 的兩個檔案引用使用目前工作樹相對路徑及已審 SHA。
   `case.json` 固定 `db: { host, port, loginRole, effectiveRole }` 及部署、schema、
   provider 證據的 `deploymentSha256`、`schemaSha256`、`providerEvidenceSha256`。
   Human 核對這些摘要所指的獨立證據、CA 來源及角色權限。
   `limits.json` 固定 `deadlineMs`。
3. 在指定 Node 版本離線執行
   `node --import tsx src/scripts/travel-memory-family-photo-packet.mjs <封包目錄> <run-id> <UTC-start> <UTC-end>`。
   產生器核對完整原件 bytes、Source、Registry、before-image、helper 和已審 CA，
   產出 worker、SQL、manifest 和 ledger。保留 canonical manifest SHA；既有輸出採
   exclusive create。部分封存失敗時保留原目錄，另用新目錄準備。
4. 在獨立媒體批准下，依 #105 核對 approval 的 Human 來源及 SHA，以
   `run-family-photo-production.mjs` 附封包、manifest SHA 及 approval SHA
   啟動一次。Worker 只從封包讀取程式與 case inputs。資料庫憑證沿用 #105
   的 standing source 在記憶體讀取，由 exact host、角色與 CA 限制，DB 讀取
   使用原有 transaction/wire 觀測。首次寫入前重取 before-image，比對受保護
   fingerprint。每張保留 intent、物件 SHA、獨立讀回、Media ID 及終局保全收據。

照片及草稿皆使用新增範圍的 before-image。照片基準是 exact Media 和物件缺席，
以及保護範圍不變的 fingerprint；若發現任何既有列、物件或衝突，需重新審查。
草稿基準保存由授權讀取取得的 `readNewMemorySnapshot` 原始 bytes，由已審
`previewNewMemory` 綁定 SHA。需確認零 Memory／版本／Day、全語系 Media
投影與可重用的來源關聯。草稿資料庫交易與獨立讀回沿用 V2 importer。

停止後保存封包、ledger、intent、逐筆收據及原件。在另行批准的唯讀讀回中，
沿用 Media／R2 reconcile 判定完整重用、部分完成、衝突或 UNKNOWN。
照片在所有物件及 Media 身分均可獨立證實時才可重用。草稿用
`reconcileNewMemoryRecovery` 比對已審 before-image 與獨立讀回。commit
身分可信且完整匹配時採計成功；只見原基準時記錄 NO_EFFECT_OBSERVED；
任何未歸因的版本、Media 或關係差異維持 UNKNOWN。這些結論均不授權重送。

如需移除已歸因的新增資料，先就 exact IDs、keys、hash 與現存引用取得
before-image 和獨立清理批准。在已核對保全的交易內處理已確認的草稿關係、
Day、版本及 Memory。照片須經完整反向引用確認，才可移除本批新增且不再被
引用的 Media 和 exact R2 keys。先驗證關係已解除與 Media 列處理結果，
再核對並移除無引用的物件。對帳 UNKNOWN 時保留已發生效果及證據，另行審查。
以獨立讀回核對目標缺席及非目標保全。若受保護資料出現差異，將該範圍交獨立
事故處理；聚合 fingerprint 可驗證差異，沒有足夠資料可重建既有列。
