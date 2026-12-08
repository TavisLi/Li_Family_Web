import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { postgresAdapter, sql } from '@payloadcms/db-postgres'
import { BasePayload, createLocalReq, initTransaction } from 'payload'
import { assertSelectClientConfig, selectTlsPeerEvidence } from './family-photo-select-tls.mjs'
import { MetadataSocket } from './family-photo-metadata-socket.mjs'
import { createIssue134PostgresIo } from './issue134-transaction-io.mjs'
import { evaluateAuthorization, manifestHash, verifyManifestFiles } from './run-contract.mjs'
import { assertGeoGrants, effectiveGeoGrantsSql, memoryGeoConnection, memoryGeoRuntimeFingerprint } from './run-memory-geo-production'
import { captureMemoryGeoBeforeImage } from './travel-geo-write'

const target = 'iujasyrvypdcmkmorcud/postgres/public'
const owner = ['memory', 6, 'day-08', 'scene:ac7861b48b3d5341b3da27e1'] as const
const slug = '202607-chongqing-yangtze-river-memory'
const entry = 'src/scripts/run-memory-geo-preflight.ts'
const roleLimits = { write: 4, readback: 40 } as const
type Mode = keyof typeof roleLimits
const byteCap = 262144
const roleMs = 45000
const rollbackMs = 5000
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

export const geoPreflightGrantsSql = `select "grant" from (${effectiveGeoGrantsSql}) as grants order by "grant" limit 513`
export const geoPreflightSessionSql = `
  select current_database() as db, current_schema() as schema, session_user as login,
    current_user as role, current_setting('transaction_read_only') as readonly,
    current_setting('default_transaction_read_only') as default_readonly,
    current_setting('transaction_isolation') as isolation,
    (select setting::int from pg_catalog.pg_settings where name='transaction_timeout') as tx_timeout,
    (select setting::int from pg_catalog.pg_settings where name='statement_timeout') as statement_timeout,
    (select setting::int from pg_catalog.pg_settings where name='lock_timeout') as lock_timeout,
    (select setting::int from pg_catalog.pg_settings where name='idle_in_transaction_session_timeout') as idle_timeout
  from pg_catalog.pg_roles where rolname=current_user
    and not (rolsuper or rolcreatedb or rolcreaterole or rolreplication or rolbypassrls)
`

// This entry has a closed set of transaction controls. Payload only runs reads
// after the same connection proves its startup and transaction modes.
export function checkGeoPreflightQuery(text: string, started: boolean, ended: boolean) {
  const command = text.trim()
  assert(!ended, 'Preflight transaction already ended')
  if (!started) {
    assert(/^begin isolation level repeatable read read only$/i.test(command), 'Preflight requires a read-only BEGIN')
  } else {
    assert(/^rollback$/i.test(command) || command === geoPreflightGrantsSql ||
      (/^select\b/i.test(command) && !command.includes(';')), 'Preflight statement outside read-only scope')
  }
}

type PoolOptions = Parameters<typeof postgresAdapter>[0]['pool']
type RoleOutcome<T> = { status: 'PASS' | 'UNKNOWN' | 'BLOCK'; rollback: 'NOT_STARTED' | 'CONFIRMED' | 'UNKNOWN'; roundTrips: number; inboundBytes: number;
  elapsedMs: number; stage: string; result?: T }

export async function runGeoPreflightRole<T>({
  mode, pool, deadline, authorize, execute, verifyPeer,
}: {
  mode: Mode
  pool: PoolOptions
  deadline: number
  authorize: () => void
  execute: (payload: BasePayload, txId: number | string) => Promise<T>
  verifyPeer: (client: unknown) => void
}): Promise<RoleOutcome<T>> {
  const startedAt = performance.now()
  deadline = Math.min(deadline, startedAt + roleMs)
  const remaining = () => deadline - performance.now()
  const guard = () => { authorize(); assert(remaining() > rollbackMs, 'Preflight rollback reserve reached') }
  guard()
  const config = await (await import('../payload/payload.config')).default
  guard()
  const adapter = postgresAdapter({ pool, push: false, extensions: [], disableCreateDatabase: true,
    transactionOptions: { isolationLevel: 'repeatable read', accessMode: 'read only' } })
  const payload = await new BasePayload().init({ disableDBConnect: true, disableOnInit: true,
    config: { ...config, telemetry: false, typescript: { ...config.typescript, autoGenerate: false },
      db: { ...adapter, name: 'postgres', allowIDOnCreate: false } } })
  assert(payload.db.pg && payload.db.connect)
  const socket = new class extends MetadataSocket {
    ref() { this.raw.ref(); return this }
    unref() { this.raw.unref(); return this }
  }(byteCap)
  let opened = false
  let client: unknown
  let disconnected = false
  let stage = 'connect'
  let began = false
  let ended = false
  let rollback: RoleOutcome<T>['rollback'] = 'NOT_STARTED'
  let status: RoleOutcome<T>['status'] = 'BLOCK'
  let result: T | undefined
  const counters = { queries: 0, roundTrips: 0, responseBytes: 0 }
  const io = createIssue134PostgresIo({ Client: payload.db.pg.Client, counters,
    limits: { queryBudget: roleLimits[mode], roundTripBudget: roleLimits[mode], rowCap: 513, responseByteCap: byteCap },
    guard, getStage: () => stage,
    recoveryReserve: { queries: 1, roundTrips: 1 },
    recoveryGuard: () => assert(remaining() > 0 && !disconnected, 'Preflight rollback deadline'),
    beforeQuery: ((actual: unknown, query: string | { text: string }) => {
      assert.equal(actual, client, 'Unexpected preflight client')
      const text = typeof query === 'string' ? query : query.text
      checkGeoPreflightQuery(text, began, ended)
    }) as unknown as Parameters<typeof createIssue134PostgresIo>[0]['beforeQuery'],
  })
  const timer = setTimeout(() => socket.destroy(), Math.max(0, remaining()))
  socket.once('close', () => { disconnected = true })
  socket.on('error', () => { disconnected = true })
  let txId: number | string | undefined
  const dbPool = new payload.db.pg.Pool({ ...pool, max: 1, connectionTimeoutMillis: 5000, stream: () => {
    assert(!opened, 'One connection per preflight role')
    opened = true
    return socket
  } } as PoolOptions)
  dbPool.on('error', () => { disconnected = true })
  payload.db.pool = dbPool
  try {
    guard()
    await payload.db.connect({ hotReload: true })
    const pinned = await dbPool.connect()
    pinned.on('error', () => { disconnected = true })
    try { verifyPeer(pinned); client = pinned } finally { pinned.release() }
    guard()
    stage = 'begin'
    const req = await createLocalReq({}, payload)
    assert(await initTransaction(req))
    txId = await req.transactionID
    assert(txId != null && io.clientState(client).status === 'T')
    assert(io.snapshotFor(client).transactionControls.begin.confirmed === 1)
    began = true
    stage = 'read-only-checks'
    result = await execute(payload, txId)
    guard()
    status = 'PASS'
  } catch {
    status = opened ? 'UNKNOWN' : 'BLOCK'
  } finally {
    if (txId != null) {
      stage = status === 'PASS' ? 'rollback' : stage
      try {
        await payload.db.rollbackTransaction(txId)
        ended = true
        assert(io.clientState(client).status === 'I' && io.snapshotFor(client).transactionControls.rollback.confirmed === 1)
        rollback = 'CONFIRMED'
      } catch {
        rollback = 'UNKNOWN'
        status = 'UNKNOWN'
      }
    } else if (opened && io.snapshot().transactionControls.begin.attempted) {
      rollback = 'UNKNOWN'
    }
    try {
      socket.destroy()
      await dbPool.end()
    } finally {
      clearTimeout(timer)
      io.restore()
      await payload.destroy()
    }
  }
  if (remaining() < 0 || socket.received >= byteCap || counters.roundTrips > roleLimits[mode]) status = 'UNKNOWN'
  return { status, rollback, roundTrips: counters.roundTrips, inboundBytes: socket.received,
    elapsedMs: Math.ceil(performance.now() - startedAt), stage, ...(status === 'PASS' && { result }) }
}

export async function persistGeoPreflightReceipt(directory: string, manifestSha256: string,
  receipts: readonly (RoleOutcome<unknown> & { mode: Mode })[]) {
  let status: RoleOutcome<unknown>['status'] = 'UNKNOWN'
  const uncertain = receipts.some(receipt => receipt.status === 'UNKNOWN' || receipt.rollback === 'UNKNOWN' ||
    (receipt.status === 'PASS' && receipt.rollback !== 'CONFIRMED'))
  if (!uncertain) {
    if (receipts.some(receipt => receipt.status === 'BLOCK')) status = 'BLOCK'
    else if (receipts.length === 2 && receipts[0]?.mode === 'write' && receipts[1]?.mode === 'readback') status = 'PASS'
  }
  const aggregate = { manifestSha256, status, receipts }
  await writeFile(path.join(directory, 'preflight-receipt.json'), JSON.stringify(aggregate), { flag: 'wx', mode: 0o600 })
  return aggregate.status
}

async function approvedPreflight(root: string, directory: string, expectedManifest: string, expectedApproval: string) {
  const manifest = JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf8'))
  assert.equal(manifestHash(manifest), expectedManifest)
  assert.equal(manifest.environment, 'production')
  assert.equal(manifest.target, target)
  assert.equal(manifest.approval.action, 'production-read')
  assert.deepEqual(manifest.approval.allowed, ['production-read'])
  assert.deepEqual(manifest.scope.expectedEffects, ['inspect-one-memory-geo-before-image'])
  assert.deepEqual(manifest.scope.include, [`v1:${JSON.stringify(owner)}`])
  assert.equal(manifest.artifacts.executor.path, entry)
  assert.equal(manifest.runtime.bootstrap.entrypoint, entry)
  await verifyManifestFiles(manifest, root)
  const bytes = await readFile(path.join(directory, 'approval.json'))
  assert.equal(digest(bytes), expectedApproval)
  const approval = JSON.parse(bytes.toString('utf8'))
  const authorize = () => assert(evaluateAuthorization(manifest, approval).recordMatches, 'Preflight approval not active')
  authorize()
  const references = [...manifest.artifacts.dependencies, ...manifest.artifacts.sql]
  assert(references.some(item => item.path === 'src/scripts/run-memory-geo-production.ts'))
  const readBound = async (relative: string) => {
    const binding = references.find(item => item.path === relative)
    assert(binding)
    const bytes = await readFile(path.join(root, relative))
    assert.equal(digest(bytes), binding.sha256)
    return bytes
  }
  const location = path.relative(root, directory)
  const plan = JSON.parse((await readBound(path.join(location, 'preflight.json'))).toString('utf8'))
  assert.equal(await memoryGeoRuntimeFingerprint(root), plan.runtimeTreeSha256)
  assert.equal((await readBound(path.join(location, 'session.sql'))).toString('utf8'), geoPreflightSessionSql)
  assert.equal((await readBound(path.join(location, 'grants.sql'))).toString('utf8'), geoPreflightGrantsSql)
  assert(Number.isSafeInteger(plan.adminId) && plan.adminId > 0)
  assert(plan.writerRole !== plan.readerRole && [plan.writerRole, plan.readerRole].every(role =>
    typeof role === 'string' && /^[a-z_][a-z0-9_]*$/.test(role) && role !== 'postgres'))
  assert(Array.isArray(plan.writerGrants) && plan.writerGrants.length > 0 && plan.writerGrants.every((grant: unknown) => typeof grant === 'string' &&
    /^public\.[a-z0-9_]+(?:\.[a-z0-9_]+)?:[A-Z]+$/.test(grant)))
  const ca = await readBound(plan.caPath)
  const deadline = performance.now() + 2 * roleMs
  assert(Date.parse(approval.validUntil) - Date.now() >= 2 * roleMs)
  const connections = [
    { mode: 'write' as const, role: plan.writerRole, uri: process.env.MEMORY_GEO_WRITER_URI ?? '' },
    { mode: 'readback' as const, role: plan.readerRole, uri: process.env.MEMORY_GEO_READER_URI ?? '' },
  ].map(connection => ({ ...connection, pool: { ...memoryGeoConnection(connection.uri, ca, connection.role, 'readback', 40000),
    statement_timeout: 5000, query_timeout: 5000, idle_in_transaction_session_timeout: 5000 } }))
  await writeFile(path.join(directory, 'preflight-attempt.json'), JSON.stringify({ manifestSha256: expectedManifest }), { flag: 'wx', mode: 0o600 })
  const receipts = []
  for (const { mode, role, pool } of connections) {
    const receipt = await runGeoPreflightRole({ mode, pool, deadline, authorize,
      verifyPeer(client) { assertSelectClientConfig(client, pool); selectTlsPeerEvidence(client, pool.host) },
      async execute(payload, transactionID) {
        const tx = payload.db.sessions?.[transactionID]?.db as Pick<typeof payload.db.drizzle, 'execute'> | undefined
        assert(tx)
        const session = await tx.execute(sql.raw(geoPreflightSessionSql))
        assert.deepEqual(session.rows, [{ db: 'postgres', schema: 'public', login: role, role, readonly: 'on',
          default_readonly: 'on', isolation: 'repeatable read', tx_timeout: 40000,
          statement_timeout: 5000, lock_timeout: 1000, idle_timeout: 5000 }])
        const grants = await tx.execute(sql.raw(geoPreflightGrantsSql))
        assert(grants.rows.length <= 512)
        assertGeoGrants(grants.rows as { grant: string }[], mode, plan.writerGrants)
        if (mode === 'write') return null
        const selection = await tx.execute(sql`
          select d.id from public.travel_memories p
          join public.travel_memory_days d on d.memory_id = p.id and d._status = 'published'
          join public.travel_memory_days_moments m on m._parent_id = d.id
          where p.id = ${owner[1]} and p.slug = ${slug} and p.is_private and p._status = 'published'
            and d.day_key = ${owner[2]} and m.moment_key = ${owner[3]}
          limit 2
        `)
        assert.equal(selection.rows.length, 1, 'Published private Moment not unique')
        const dayId = Number(selection.rows[0]?.id)
        assert(Number.isSafeInteger(dayId) && dayId > 0)
        const req = await createLocalReq({}, payload)
        req.transactionID = transactionID
        const user = await payload.findByID({ collection: 'users', id: plan.adminId, depth: 0, req })
        req.user = { ...user, collection: 'users' }
        return captureMemoryGeoBeforeImage(req, dayId, owner, slug)
      },
    })
    receipts.push({ mode, ...receipt })
    if (receipt.status !== 'PASS' || receipt.rollback !== 'CONFIRMED') break
  }
  return persistGeoPreflightReceipt(directory, expectedManifest, receipts)
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [directory, manifest, approval] = process.argv.slice(2)
  try {
    const status = await approvedPreflight(process.cwd(), path.resolve(directory), manifest, approval)
    console.log(status)
    process.exitCode = status === 'PASS' ? 0 : 1
  } catch {
    console.error('Preflight stopped. Check the approved packet, credential binding and receipt.')
    process.exitCode = 1
  }
}
