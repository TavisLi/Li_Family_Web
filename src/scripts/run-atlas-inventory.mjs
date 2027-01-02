import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { MetadataSocket } from './family-photo-metadata-socket.mjs'
import { assertSelectClientConfig, selectConnectionConfig, selectTlsPeerEvidence } from './family-photo-select-tls.mjs'
import { createIssue134PostgresIo } from './issue134-transaction-io.mjs'
import { reviewDataApi } from './review-data-api-observation.mjs'
import { metadataAdmission, claimMetadataAttempt, assessMetadataCatalog, metadataProject, metadataRole,
  metadataLimits, metadataSqlFile, metadataSqlSha256 } from './atlas-metadata-admission.mjs'
const sha = value => createHash('sha256').update(value).digest('hex')
const root = new URL('../../', import.meta.url)
const role = 'atlas_inventory_reader'
const schema = 'travel_atlas_private'
const project = 'iujasyrvypdcmkmorcud'
const target = project + '/postgres/public'
const view = schema + '.inventory_v1'
const sqlFile = 'src/scripts/atlas-inventory-read.sql'
const boundFiles = [sqlFile, 'src/scripts/atlas-inventory-provision.sql', 'src/scripts/run-atlas-inventory.mjs',
  'src/scripts/family-photo-metadata-socket.mjs', 'src/scripts/family-photo-select-tls.mjs',
  'src/scripts/issue134-transaction-io.mjs', 'src/scripts/issue134-additive-history.mjs',
  'src/scripts/review-data-api-observation.mjs', 'package.json', 'pnpm-lock.yaml']
export const limits = Object.freeze({ queryBudget: 5, roundTripBudget: 5, rowCap: 26, responseByteCap: 262144,
  logicalRows: 768, inventoryBytes: 180224, elapsedMs: 25000 })
const startup = '-c default_transaction_read_only=on -c search_path=pg_catalog -c statement_timeout=5000 -c lock_timeout=1000 -c idle_in_transaction_session_timeout=5000 -c transaction_timeout=20000'

async function bindFiles(files) {
  return { node: process.version, files: Object.fromEntries(await Promise.all(files.map(async file =>
    [file, sha(await readFile(new URL(file, root)))]))) }
}

export async function atlasInventoryBinding() { return bindFiles(boundFiles) }
export async function atlasMetadataBinding() {
  return bindFiles([metadataSqlFile, 'src/scripts/atlas-metadata-admission.mjs',
    ...boundFiles.filter(file => file !== sqlFile && file !== 'src/scripts/atlas-inventory-provision.sql')])
}

function check(condition, code) {
  if (!condition) throw Object.assign(new Error(code), { code })
}

function guardCatalog(rows) {
  const projection = rows.find(row => row.name === view)
  check(rows.length === 25 && new Set(rows.map(row => row.name)).size === 25, 'CATALOG_SHAPE')
  for (const row of rows) {
    const isProjection = row === projection
    check(row.relkind === (isProjection ? 'v' : 'r') && row.reader_select === isProjection &&
      row.reader_extra === false && row.relforcerowsecurity === false &&
      !row.protected_acl?.some(([, anon, authenticated, publicAccess]) =>
        anon !== false || authenticated !== false || publicAccess !== false), 'CATALOG_ACL_DRIFT')
  }
  check(projection?.public_table_select === false && projection.anon_select === false &&
    projection.auth_select === false && projection.service_select === false && projection.same_view_owner === true &&
    projection.private_usage === true, 'PROJECTION_ACL_DRIFT')
  return sha(JSON.stringify(rows))
}

function guardRows(envelope) {
  check(envelope?.over_cap === false && Array.isArray(envelope.inventory) &&
    Number(envelope.row_count) === envelope.inventory.length &&
    envelope.inventory.length <= limits.logicalRows &&
    Buffer.byteLength(JSON.stringify(envelope.inventory)) <= limits.inventoryBytes, 'INVENTORY_CAP_OR_SHAPE')
  const rows = envelope.inventory
  const identities = new Set()
  for (const row of rows) {
    if (row.kind === 'marker' || row.kind === 'ledger') continue
    const parts = [row.kind, row.view_state, row.owner_id]
    if (['day', 'section', 'stop', 'moment'].includes(row.kind)) parts.push(row.section_key)
    if (['stop', 'moment'].includes(row.kind)) parts.push(row.item_key)
    const identity = JSON.stringify(parts)
    check(parts.every(part => part != null && String(part).trim()) && !identities.has(identity) &&
      (row.latest_count == null || row.latest_count === 1) && row.base_state !== 'UNKNOWN' &&
      !row.unresolved_photo_links, 'INVENTORY_IDENTITY_OR_LINK')
    identities.add(identity)
  }
  return rows
}

async function readInventory({ config, verifyPeer, verifyConfig = () => {}, authorize, expectedCatalog, enrolledBinding,
  observe = false, metadata = false, fixtureLimits = null, metadataRoleValidUntil = null }) {
  const binding = await (metadata ? atlasMetadataBinding() : atlasInventoryBinding())
  if (enrolledBinding) assert.deepEqual(binding, enrolledBinding, 'BUNDLE_DRIFT')
  const activeLimits = metadata ? { ...metadataLimits, rowCap: fixtureLimits?.rowCap ?? metadataLimits.rowCap,
    responseByteCap: fixtureLimits?.responseByteCap ?? metadataLimits.responseByteCap } : limits
  const metadataPath = fixtureLimits?.logicalCapTest ? 'src/scripts/fixtures/atlas-metadata-low-cap.sql' : metadataSqlFile
  const bytes = await readFile(new URL(metadata ? metadataPath : sqlFile, root))
  check(metadata ? sha(bytes) === (fixtureLimits?.logicalCapTest ? '0d924ab77d996da9d342bee6403dfb8e9fd2bc6d03e46578bf7ec98dad4ad891' : metadataSqlSha256) : sha(bytes) === binding.files[sqlFile], 'SQL_DRIFT')
  const steps = bytes.toString('utf8').split(/;\n/).filter(Boolean).map(sql => sql + ';')
  check(steps.length === activeLimits.queryBudget, 'SQL_SHAPE')

  const { Client } = createRequire(import.meta.resolve('@payloadcms/db-postgres'))('pg')
  const deadline = performance.now() + activeLimits.elapsedMs
  const socket = new class extends MetadataSocket {
    ref() { this.raw.ref(); return this }
    unref() { this.raw.unref(); return this }
  }(activeLimits.responseByteCap)
  const client = new Client({ ...config, options: startup, stream: () => socket })
  const counters = { queries: 0, roundTrips: 0, responseBytes: 0 }
  let step = 0, wireFailure = false, warning = false, dispatchedBegin = false
  let status = 'BLOCK', code = 'CONNECT', rollback = 'NOT_STARTED'
  let inventory, catalog, snapshot
  client.on('error', () => { wireFailure = true })
  client.on('notice', notice => { if (notice.severity !== 'NOTICE') warning = true })
  const guard = () => {
    authorize()
    check(!wireFailure && !warning && deadline - performance.now() > 5000, 'GUARD_OR_DEADLINE')
  }
  const io = createIssue134PostgresIo({ Client, counters, limits: activeLimits, guard, getStage: () => String(step),
    recoveryReserve: { queries: 1, roundTrips: 1 },
    recoveryGuard: () => check(!wireFailure && performance.now() < deadline, 'ROLLBACK_TRANSPORT'),
    beforeQuery(actual, query) {
      check(actual === client && (typeof query === 'string' ? query : query.text) === steps[step], 'SQL_ORDER_DRIFT')
    },
  })
  const timer = setTimeout(() => socket.destroy(), activeLimits.elapsedMs)
  try {
    guard()
    verifyConfig(client)
    await client.connect()
    verifyPeer(client)
    guard()
    dispatchedBegin = true
    await client.query(steps[step])
    check(io.clientState(client).status === 'T', 'BEGIN_UNVERIFIED')
    if (metadata) {
      const session = (await client.query(steps[++step])).rows
      // pg timestamptz (OID 1184) returns a Date. Date.parse(Date) stringifies it
      // and drops milliseconds, incorrectly rejecting an exact fractional expiry.
      const expiry = session[0]?.rolvaliduntil
      const expiryMs = expiry instanceof Date ? expiry.getTime() : typeof expiry === 'string' ? Date.parse(expiry) : NaN
      check(session.length === 1 && session[0].database === 'postgres' &&
        session[0].login_role === metadataRole && session[0].effective_role === metadataRole &&
        session[0].read_only === 'on' && session[0].isolation === 'repeatable read' &&
        session[0].rolsuper === false && session[0].rolbypassrls === false && session[0].rolinherit === false &&
        session[0].rolcreatedb === false && session[0].rolcreaterole === false && session[0].rolreplication === false &&
        session[0].rolcanlogin === true && ['0', 0].includes(session[0].memberships) &&
        Number.isSafeInteger(expiryMs) && expiryMs > Date.now() + activeLimits.elapsedMs &&
        (metadataRoleValidUntil === null || expiryMs === metadataRoleValidUntil),
      'ROLE_OR_SESSION_DRIFT')
      snapshot = session[0]
      const envelope = (await client.query(steps[++step])).rows
      check(envelope.length === 1 && [24, '24'].includes(envelope[0].row_count) &&
        envelope[0].over_cap === false && Array.isArray(envelope[0].relations) &&
        envelope[0].relations.length === 24 &&
        Buffer.byteLength(JSON.stringify(envelope[0].relations)) <= metadataLimits.logicalCatalogBytes, 'CATALOG_LOGICAL_CAP')
      const relations = envelope[0].relations
      const collision = (await client.query(steps[++step])).rows
      check(collision.length === 1, 'COLLISION_SHAPE')
      const markers = (await client.query(steps[++step])).rows
      check(markers.length === 2, 'MARKER_SHAPE')
      catalog = { relations, collision, markers }
    } else {
      const session = (await client.query(steps[++step])).rows
      check(session.length === 1 && String(session[0].pg_version).startsWith('17') &&
        JSON.stringify(session[0].geo_audiences) === '["family","public"]' &&
        JSON.stringify(session[0].locales) === '["zh-TW","en"]', 'ROLE_OR_SESSION_DRIFT')
      snapshot = session[0]
      catalog = guardCatalog((await client.query(steps[++step])).rows)
      check(observe || catalog === expectedCatalog, 'CATALOG_FINGERPRINT_DRIFT')
      const result = (await client.query(steps[++step])).rows
      check(result.length === 1, 'INVENTORY_RESPONSE_SHAPE')
      inventory = guardRows(result[0])
    }
    guard()
    status = 'PASS'
    code = 'VERIFIED'
  } catch (error) {
    code = /^[A-Z0-9_]{1,80}$/.test(error?.code ?? '') ? error.code : 'READ_STOPPED'
    status = wireFailure ? 'UNKNOWN' : 'BLOCK'
  } finally {
    if (dispatchedBegin) {
      step = steps.length - 1
      try {
        if (io.clientState(client).status === 'BUSY' && !wireFailure) {
          await once(client.connection, 'readyForQuery', {
            signal: AbortSignal.timeout(Math.max(1, Math.floor(deadline - performance.now()))),
          })
        }
        check(['T', 'E'].includes(io.clientState(client).status) && io.clientState(client).pending === 0,
          'ROLLBACK_TRANSACTION_UNKNOWN')
        await client.query(steps[step])
        check(io.clientState(client).status === 'I' && io.snapshotFor(client).transactionControls.rollback.confirmed === 1,
          'ROLLBACK_UNVERIFIED')
        rollback = 'CONFIRMED'
      } catch {
        status = 'UNKNOWN'
        rollback = 'UNKNOWN'
        code = 'ROLLBACK_UNVERIFIED'
      }
    }
    socket.destroy()
    try { await client.end() } finally { clearTimeout(timer); io.restore() }
  }
  return { status, code, rollback, catalog, snapshot, binding, roundTrips: counters.roundTrips, inboundBytes: socket.received,
    ...(status === 'PASS' ? { inventory } : {}) }
}

export async function readAtlasMetadataFixture(config, authorize = () => {}, fixtureLimits = null, metadataRoleValidUntil = null) {
  assert.equal(config.database, 'postgres')
  assert.equal(config.user, 'atlas_metadata_reader')
  assert.ok(config.host === '127.0.0.1' && config.ssl?.rejectUnauthorized === true && Buffer.isBuffer(config.ssl.ca))
  if (fixtureLimits) {
    assert.deepEqual(Object.keys(fixtureLimits).sort(), fixtureLimits.logicalCapTest === true ? ['logicalCapTest', 'responseByteCap', 'rowCap'] : ['responseByteCap', 'rowCap'])
    assert(Number.isSafeInteger(fixtureLimits.rowCap) && fixtureLimits.rowCap >= 1 && fixtureLimits.rowCap <= 24)
    assert(Number.isSafeInteger(fixtureLimits.responseByteCap) && fixtureLimits.responseByteCap >= 1024 && fixtureLimits.responseByteCap <= 262144)
  }
  assert(metadataRoleValidUntil === null || Number.isSafeInteger(metadataRoleValidUntil))
  return readInventory({ config, authorize, metadata: true, fixtureLimits, metadataRoleValidUntil,
    verifyPeer: client => selectTlsPeerEvidence(client, config.host) })
}

export async function readAtlasFixture(config, controls = {}) {
  assert.equal(config.database, 'postgres')
  assert.equal(config.user, role)
  assert.ok(config.host === '127.0.0.1' && config.ssl?.rejectUnauthorized === true && Buffer.isBuffer(config.ssl.ca))
  return readInventory({ config, verifyPeer: client => selectTlsPeerEvidence(client, config.host),
    authorize: controls.authorize ?? (() => {}), expectedCatalog: controls.expectedCatalog, observe: !controls.expectedCatalog })
}

// #105 requires the operator to verify the Human decision and control-plane
// observation at their sources before launching this separately approved entry.
async function production(planPath, approvalPath, approvedSha, caPath, destination) {
  assert.ok(planPath && approvalPath && /^[a-f0-9]{64}$/.test(approvedSha ?? '') && caPath && destination)
  const [planBytes, approvalBytes, ca] = await Promise.all([readFile(planPath), readFile(approvalPath), readFile(caPath)])
  check(sha(approvalBytes) === approvedSha, 'APPROVAL_DRIFT')
  const plan = JSON.parse(planBytes)
  const approval = JSON.parse(approvalBytes)
  const notBefore = Date.parse(approval.validFrom)
  const notAfter = Date.parse(approval.validUntil)
  const freshness = Date.parse(plan.dataApi?.capturedAt)
  const authorize = () => check(approval.planSha256 === sha(planBytes) && approval.target === target &&
    approval.action === 'production-read' && approval.attempts === 1 && approval.revoked === false &&
    typeof approval.humanDecision === 'string' && approval.humanDecision.trim() &&
    notAfter > notBefore && notAfter - notBefore <= 1800000 &&
    Date.now() >= notBefore && Date.now() + limits.elapsedMs < notAfter, 'APPROVAL_SCOPE_OR_EXPIRY')
  authorize()
  assert.deepEqual(plan.limits, limits)
  check(plan.target === target && plan.role === role && sha(ca) === plan.caSha256 &&
    /^[a-f0-9]{64}$/.test(plan.catalogSha256 ?? '') &&
    Date.now() >= freshness && Date.now() - freshness <= 24*60*60*1000 &&
    reviewDataApi(plan.dataApi, { expectedProject: project, privateSchema: schema }).decision === 'PASS', 'EVIDENCE_BINDING')
  assert.deepEqual(await atlasInventoryBinding(), plan.binding)
  // Throw if this exact decision has already been used. The operator supplies
  // one fixed, private receipt location bound by the approved plan.
  check(plan.receiptPath === destination, 'RECEIPT_SCOPE_DRIFT')
  const uri = process.env.ATLAS_INVENTORY_READER_URI
  check(typeof uri === 'string' && uri.length > 0, 'READER_HANDOFF_MISSING')
  const config = selectConnectionConfig(uri, { bytes: ca, servername: new URL(uri).hostname })
  check(config.user === role + '.' + project && config.port === 5432 && config.host.endsWith('.pooler.supabase.com'), 'READER_ENDPOINT_SCOPE')
  await writeFile(destination + '.attempt', approvedSha + '\n', { flag: 'wx', mode: 0o600 })
  const result = await readInventory({ config, enrolledBinding: plan.binding, expectedCatalog: plan.catalogSha256,
    authorize, verifyPeer(client) {
      assertSelectClientConfig(client, config)
      selectTlsPeerEvidence(client, config.host)
    } })
  await writeFile(destination, JSON.stringify(result) + '\n', { flag: 'wx', mode: 0o600 })
  const { inventory, snapshot, ...summary } = result
  console.log(JSON.stringify({ status: summary.status, code: summary.code, rollback: summary.rollback, rows: inventory?.length }))
  if (result.status !== 'PASS') process.exitCode = 1
}


// Separate approval, role, binding, command, receipt and credential handoff.
// No metadata result is a clearance to provision or run the inventory.
async function metadataProduction(planPath, approvalPath, approvedSha, caPath, destination) {
  const [planBytes, approvalBytes, ca] = await Promise.all([readFile(planPath), readFile(approvalPath), readFile(caPath)])
  const { plan, approval, authorize, roleValidUntil } = metadataAdmission({ planBytes, approvalBytes, approvedSha, ca, destination,
    binding: await atlasMetadataBinding() })
  const uri = process.env.ATLAS_METADATA_READER_URI
  check(typeof uri === 'string' && uri.length > 0, 'METADATA_READER_HANDOFF_MISSING')
  const config = selectConnectionConfig(uri, { bytes: ca, servername: new URL(uri).hostname })
  check(config.user === metadataRole + '.' + metadataProject && config.port === 5432 &&
    config.host === plan.poolerHostname, 'METADATA_READER_ENDPOINT_SCOPE')
  authorize()
  await claimMetadataAttempt(destination, approvedSha)
  const startedAt = new Date().toISOString()
  let result, peer
  try {
    result = await readInventory({ config, enrolledBinding: plan.binding, authorize, metadata: true,
      metadataRoleValidUntil: roleValidUntil, verifyConfig: client => {
        assertSelectClientConfig(client, config)
        check(client.connectionParameters.options === startup, 'METADATA_STARTUP_OPTIONS_DRIFT')
      }, verifyPeer: client => {
        assertSelectClientConfig(client, config)
        peer = selectTlsPeerEvidence(client, config.host)
      } })
    const queryStatus = result.status
    const precheck = queryStatus === 'PASS' && result.rollback === 'CONFIRMED' ? assessMetadataCatalog(result.catalog) :
      { status: 'UNKNOWN', code: 'METADATA_PRECHECK_NOT_VERIFIED', formalInventoryReadiness: 'UNKNOWN' }
    result = { ...result, queryStatus, precheck, ...(queryStatus === 'PASS' ?
      { status: precheck.status, code: precheck.code } : {}) }
  } catch {
    result = { status: 'UNKNOWN', code: 'METADATA_EXECUTION_UNVERIFIED', rollback: 'UNKNOWN',
      precheck: { status: 'UNKNOWN', formalInventoryReadiness: 'UNKNOWN' } }
  }
  result.audit = { startedAt, completedAt: new Date().toISOString(), target: plan.target, role: plan.role,
    action: approval.action, poolerHostname: plan.poolerHostname, approvalSha256: approvedSha, planSha256: approval.planSha256,
    humanDecision: approval.humanDecision, sqlSha256: plan.sqlSha256, limits: metadataLimits,
    roleEvidenceSha256: plan.roleEvidence.sourceSha256, dataApiEvidenceSha256: plan.dataApi.sourceSha256,
    peer: peer ?? 'UNKNOWN' }
  // The one-attempt marker remains even if saving the final receipt fails.
  try {
    await writeFile(destination, JSON.stringify(result) + '\n', { flag: 'wx', mode: 0o600 })
  } catch {
    console.error(JSON.stringify({ status: 'UNKNOWN', code: 'METADATA_RECEIPT_UNVERIFIED' }))
    process.exitCode = 1
    return
  }
  console.log(JSON.stringify({ status: result.status, code: result.code, rollback: result.rollback,
    formalInventoryReadiness: 'UNKNOWN' }))
  if (result.status !== 'PASS') process.exitCode = 1
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [command, ...args] = process.argv.slice(2)
    if (command === '--metadata-production' && args.length === 5) await metadataProduction(...args)
    else if (command === '--metadata-binding' && args.length === 0) console.log(JSON.stringify(await atlasMetadataBinding()))
    else if (command === '--binding' && args.length === 0) console.log(JSON.stringify(await atlasInventoryBinding()))
    else if (command === '--production' && args.length === 5) await production(...args)
    else check(false, 'ENTRY_ARGUMENTS')
  } catch (error) {
    console.error(JSON.stringify({ status: 'BLOCK', code: /^[A-Z0-9_]{1,80}$/.test(error?.code ?? '') ? error.code : 'ADMISSION_BLOCKED' }))
    process.exitCode = 1
  }
}
