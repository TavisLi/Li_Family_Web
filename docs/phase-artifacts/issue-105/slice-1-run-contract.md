# Issue #105 — Slice 1 run contract

Base: `main` at `da75f504273add4f549a6e3383e6746e42e2ded4`. This slice defines local evidence bookkeeping only. It does not run a preflight, a mutation, or Preview QA.

## Production SELECT-only: accepted simplified route

Human accepted this policy on 2026-11-03. For new, separately authorized Production SELECT-only operations, this section supersedes requirements elsewhere in this contract for a dedicated trusted host, custom admission, ledger, approval provider, formal runner route, or the Slice 1 manifest/inspector evidence format. Existing trusted tools and concise records may satisfy the controls below. This does not change existing runtime behavior or make a tool trusted by assertion.

- Before execution, obtain an identifiable, unrevoked Human decision approving the exact project and environment, purpose, SQL, data scope, tool, execution count, validity period, limits and stop conditions. Confirm the decision from its source; an agent-created record is not approval. A change to an approved item requires a new decision. An expired, revoked or consumed one-attempt approval cannot be reused.
- Verify the actual tool and connection are read-only, project-scoped and authorized for the minimum required access. Verify the effective role and relevant RLS visibility or record them as UNKNOWN and stop when needed for the conclusion. Do not infer complete counts from filtered visibility: label each count's visible scope; if RLS can filter it, do not call it a total.
- Restrict execution to the approved SQL and set and enforce appropriate query/round-trip, row, response-byte and elapsed-time limits, including statement timeout where supported. Confirm equivalent effective controls before execution when a tool cannot enforce a proposed limit. A SELECT must not invoke side-effecting functions or other write paths.
- Stop on target or scope drift, unverified permissions or limits, warning, cap, timeout, failure or UNKNOWN; preserve available evidence and do not automatically retry, reconnect or fall back. Save a concise audit record with the Human decision source, target, SQL or hash, tool and role, limits, time, result and evidence location, excluding secrets and unnecessary private data.

Preserve historical packets, receipts, hashes and consumed approvals unchanged. This route grants no Production access by itself and does not change Production mutation, migration, destructive operation, deployment, merge or other independent gates, including their existing admission and evidence requirements. Sealed runs retain their original conditions; an old approval is not expanded by this policy.

## Exact Production media approval window

For a new, immutable Production media manifest, use a seven-calendar-day Human approval window by default. The window covers delayed launch and interruption recovery so that waiting for availability does not force the photo preparation work to be repeated. A different duration requires a concrete operational reason and must remain within any provider credential lifetime bound by the packet.

The manifest hash, target, exact asset and object scope, write ceilings, baseline, stop conditions and excluded actions remain fixed for the whole window. Before each launch or resumed attempt, the runner must revalidate the Human approval, credential scope and expiry, fresh per-asset observations, database role/TLS/rollback, and protected-data fingerprint. A change invalidates the affected evidence and requires a new exact approval.

Credential validity and approval validity are separate clocks. Credentials must cover the complete active run and are checked at launch. This policy does not extend or renew a credential, revive an expired or revoked approval, authorize another write attempt after an unresolved write, or permit blind replay. Verified per-asset receipts remain reusable after interruption when their hashes and bindings validate. A stopped run resumes only through the exact reconciliation and recovery branches in its newly admitted manifest.

For a new, one-attempt Production credential-handoff approval, use a seven-calendar-day window by default, bound to the exact handoff plan, target, roles, permissions, and stop conditions. This lets the Human start the approved handoff when available. It does not keep a form open for seven days or extend the resulting credential lifetime. Once started, a loopback form remains open for at most the plan's short handoff duration (30 minutes by default); open it only when the Human is ready. Consuming the one permitted attempt does not authorize a retry.

Before requesting a short-lived credential handoff, complete every credential-independent step: fresh read-only reconciliation, recovery decision, exact roster and object scope, before-image, writer limits, CI, and all offline manifest inputs. Bind them to both the R2 and Payload Admin/Family plans using the same `preparation` record. Record the reviewed Git commit, the saved passing CI workflow run for that commit, the reconciliation plan and its passing receipt with confirmed rollback, and the offline inputs. Each private file reference carries its repository-relative path and SHA-256. Confirm the CI result from its GitHub source when capturing it.

Both handoff entries must verify that record before opening a form and again before dispatching a login or Keychain write. Missing or changed files, a changed tracked checkout, or CI evidence for a different commit blocks the handoff. Use the saved evidence during the seven-day window. The final manifest carries the same evidence fingerprints and binds the new session identities after handoff read-back. The existing Supervisor and Worker continue to verify current Production data before writing.

At handoff and again at launch, calculate each credential's remaining lifetime against the packet's full execution deadline plus startup and shutdown margin. Schedule the handoff close to launch so the run receives the provider's full available lifetime. If the credential cannot cover that interval, do not request or use it yet. Keep the seven-day Human approval window independent so review or scheduling delays do not consume credential lifetime. The runner must fail admission before any write when the calculated interval does not fit.

The seven-day default does not change historical sealed packets or receipts. The packet producer must enforce the default for new media manifests and provide an explicit, reviewable override when a shorter or longer window is justified.

## Scoped Media progress policy

For large Media imports, the project direction is one Human decision for a fixed roster, with execution split into batches. The decision records the case, Production target, roster digest, allowed read and create operations, aggregate asset, object and byte limits, expiry, revocation, and stop conditions. Each batch manifest retains its own exact scope and cites the same decision only when the runner can verify that its scope is a subset, the remaining budget covers it, and the decision is still valid. A change to those boundaries requires a fresh decision.

Size batches by measured reconciliation, upload and independent read-back time plus startup and shutdown margin within the shortest remaining credential lifetime. Record request, byte, time and concurrency limits. For repeatable imports, prefer an expiring, revocable import identity that can act only on the approved scope and supports independent read-back. Enable unattended execution only after the identity and runner pass isolated tests for scope enforcement, expiry, interruption and resume. Until then use the current manifest admission rules.

For TA-MEM-REAL-001 and other large Travel Memory imports using a dedicated identity, use seven calendar days by default for the import writer and independent reader. At first launch and at resumption, require at least 24 hours of usable time on the credentials that would otherwise require Human provisioning, as well as coverage for the full batch deadline and startup and shutdown margins. A verified renewal mechanism may maintain that availability within the same approved identity, scope, budget and expiry. Worker-issued credentials for individual operations may have shorter lifetimes when the runner obtains them automatically. Verify actual provider expiry and revocation, and preserve verified receipts across credential renewal.

For each Travel Memory, any Human-operated sign-in or identity verification is a one-time setup for the entire approved photo roster. Batch boundaries, interruptions and credential renewal within the approved scope must require no further Human sign-in or identity verification. TA-MEM-REAL-001 requires a form-free credential path. Reuse the batch runner, its roster and its independent read-back controls. If a provider or the existing Payload session cannot meet these requirements, resolve the credential route before scheduling Production execution. Admit a new route only after the scoped writer and independent reader pass the existing isolation checks.

Persist write intent, per-asset read-back receipts and aggregate usage. Resume with fresh scoped reconciliation, reuse verified receipts when their bindings still match, and repair only confirmed gaps under the same decision. An unresolved write, privacy drift, or exceeded budget stops the affected work. A read failure may be retried only within its bound and without repeating an uncertain write. A stop receipt records the failing prewrite stage and a sanitized reason so recovery can target the failed check.

## Payload Keychain handoff continuity

Before any new Admin/Family Payload login, inspect the exact login Keychain file used by the handoff helper and both exact service/account pairs. Record only item presence, role, expiry, and a digest comparison; never expose session bytes. Reuse a present session only when its role, identity, scope, digest, and remaining lifetime satisfy the newly admitted run.

If an exact-name item is expired, remove only that item from the inspected Keychain, preserve the cleanup receipt, then admit one fresh login per required role. If an item is still valid, do not overwrite it or send another login merely to refresh the receipt. If lookup reports absent while the Keychain API reports a duplicate, stop before login and diagnose with metadata-only Keychain search plus the numeric OSStatus. Do not repeat login posts to discover a save error.

After storage, read back both exact services from the same explicit Keychain, verify role and expiry, and compare each session digest with the login receipt before reporting handoff PASS. A save failure records the failing role, Keychain operation, numeric OSStatus, and whether any item created by that attempt was rolled back. Never include credentials or raw Keychain output. An UNKNOWN result does not authorize another login attempt.

This check is a required handoff preflight and receipt contract for future #105-operated Payload handoffs. It does not authorize Production reads or media writes. Existing sealed handoffs retain their original rules.

## Files for one run

Keep one run directory with `manifest.json`, `ledger.json`, `evidence.json`, and `dependencies.json`. `approval.json` exists only after a separate human decision. `current-state.json` is generated; never edit it by hand. Raw receipts and query output may live beside these files, with their paths referenced from ledger events.

The checked-in [local example](./slice-1-example/manifest.json) is replayable with the inspector. Its ledger has no execution events and its current-state correctly says `PENDING` / `NO_APPROVAL`; it is an example of the bookkeeping contract, not an approved operation.

The manifest is the immutable proposal for one run. Its required fields are:

| Field | Meaning |
| --- | --- |
| `version`, `runId`, `environment`, `target` | Contract version and exact target |
| `runtime.node`, `runtime.pnpm`, `runtime.bootstrap.entrypoint`, `runtime.bootstrap.envNames`, `runtime.schemaPush` | Runtime and bootstrap; env **names only**, with schema push `disabled` |
| `scope.include`, `scope.exclude`, `scope.baseline` | Exact affected and protected scope plus current baseline identity |
| `scope.expectedEffects`, `scope.stopConditions` | Intended side effects and fail closed conditions |
| `artifacts.executor`, `artifacts.sql[]`, `artifacts.backup`, `artifacts.dependencies[]` | Repository relative paths and SHA-256 of actual file bytes; dependencies include `package.json` and `pnpm-lock.yaml`; `backup` may be `null` for nonmutating runs |
| `approval.action`, `approval.allowed`, `approval.excluded`, `approval.validFrom`, `approval.validUntil` | Proposed authorization envelope, not an approval |

An approval record names a human decision source and repeats the manifest hash, action, environment, target, included scope, baseline, stop conditions and validity period. The inspector compares every field, checks revocation and time, and gives specific mismatch reasons. `recordMatches: true` means the record is internally consistent; `sourceNeedsVerification: true` means a human or trusted external system must still confirm that the cited decision exists and covers the action. A file created by the agent never grants itself Production authority. An absent record returns `NO_APPROVAL`. A changed manifest requires new approval; a matching, live, unrevoked approval can be reused after its source is confirmed.

The ledger is `{ "version": 1, "runId": "...", "manifestSha256": "...", "events": [...] }`. Each event has `sequence`, ISO `at`, `stage`, `status` (`PENDING`, `PASS`, `BLOCK`, or `UNKNOWN`) and `evidencePath`. Sequence starts at 1 and stays contiguous. `BLOCK` and `UNKNOWN` are terminal for that run. The generated current-state shows the latest stage/status, last evidence path, approval match, and each evidence dependency decision. Historical raw evidence remains in its original file; the summary is the recovery entry point.

## Evidence invalidation

Each item in `evidence.json` has `kind`, `status`, `path`, `sha256`, and `dependsOn`. The inspector verifies the evidence file's actual bytes. `dependencies.json` holds the corresponding current fingerprints. Missing or changed dependencies invalidate the evidence. Unrelated fingerprints do not.

| Evidence kind | Required fingerprints |
| --- | --- |
| `rehearsal` | manifest, executor, SQL, backup, schema |
| `preflight` | manifest, executor, SQL, backup, schema, data |
| `preview-qa` | commit, deployment, authentication entry, routes, data, schema |

`data` and `schema` must identify the actual inspected snapshot or metadata, not a generic environment label. Preview evidence is tied to the exact deployment and authenticated route entry. This slice only evaluates fingerprints; the executor, collection of trusted fingerprints, complete restore/drift tests, GET-only method evidence, and receipt generation belong to Slices 2–3. A PASS here does not imply those later gates passed.

For a nonmutating manifest with `artifacts.backup: null`, rehearsal and preflight evidence is always invalid with `changed: ["backup"]`, even if `dependencies.json` supplies a backup fingerprint. Preview QA has no backup dependency and is evaluated normally.

Run the local inspector with:

```sh
node src/scripts/run-contract-inspect.mjs <run-directory> <repository-root>
```

It verifies the actual Node version, the `packageManager` version, and each listed file's bytes before replacing `current-state.json`. On missing files, changed bytes, invalid ledger, or malformed inputs, it exits without updating that summary. Keep the failed command output as evidence and treat any prior summary as stale. The inspector makes no network or database connection.

## Slice 1 verification and boundary

Focused tests cover actual backup bytes, approval reuse/invalidation, relevant evidence changes, and terminal `UNKNOWN`. No Production inventory or approval was obtained for #105 in this slice. Slices 2–3 and the Issue-wide acceptance criteria remain open; this document is not a Production approval package.
