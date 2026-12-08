import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { isDeepStrictEqual } from 'node:util'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { BasePayload, createLocalReq } from 'payload'
import { assertSelectClientConfig, selectConnectionConfig, selectTlsPeerEvidence } from './family-photo-select-tls.mjs'
import { currentState, evaluateAuthorization, manifestHash, verifyManifestFiles } from './run-contract.mjs'
import type { runApprovedMemoryGeo } from './travel-geo-write'
import { terminalDecision, terminalLedgerState } from './run-executor-terminal.mjs'

const target = 'iujasyrvypdcmkmorcud/postgres/public'
const supervisor = 'src/scripts/run-memory-geo-production.ts'
const worker = 'src/scripts/travel-geo-write.ts'
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
type Mode = 'write' | 'readback'
type WorkerInput = Parameters<typeof runApprovedMemoryGeo>[0]
type Packet = Pick<WorkerInput, 'root' | 'directory' | 'expectedManifest' | 'expectedApproval'>
type Limits = { deadlineMs: number; adminId: number; writerRole: string; readerRole: string; caPath: string; runtimeTreeSha256: string; writerGrants: string[] }

export async function memoryGeoRuntimeFingerprint(root: string) {
  const files: [string, string][] = []
  async function visit(relative: string) {
    const absolute = path.join(root, relative)
    const stat = await lstat(absolute)
    if (stat.isDirectory()) {
      for (const name of (await readdir(absolute)).sort()) await visit(path.join(relative, name))
    } else {
      assert(stat.isFile(), 'Unexpected runtime symlink or special file')
      files.push([relative, sha256(await readFile(absolute))])
    }
  }
  for (const name of ['tsconfig.json', 'src']) await visit(name)
  return sha256(Buffer.from(JSON.stringify(files)))
}

export async function admitMemoryGeo(packet: Packet) {
  const { root, directory, expectedManifest, expectedApproval } = packet
  const manifest = JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf8'))
  assert.equal(manifestHash(manifest), expectedManifest, 'Manifest differs from Human approval')
  assert.equal(manifest.target, target)
  assert.equal(manifest.environment, 'production')
  assert.equal(manifest.approval.action, 'production-content')
  assert.deepEqual(manifest.approval.allowed, ['production-content'])
  assert.deepEqual(manifest.scope.expectedEffects, ['initialize-one-published-private-memory-moment-geo'])
  assert.equal(manifest.runtime.bootstrap.entrypoint, worker)
  assert.equal(manifest.artifacts.executor.path, worker)
  const dependencies = new Map<string, string>(manifest.artifacts.dependencies.map(
    ({ path: file, sha256: digest }: { path: string; sha256: string }) => [file, digest]))
  for (const dependency of [supervisor, 'src/scripts/family-photo-select-tls.mjs', 'src/payload/payload.config.ts']) {
    assert(dependencies.has(dependency), 'Missing sealed runtime file')
  }
  await verifyManifestFiles(manifest, root)
  const approved = await readFile(path.join(directory, 'approval.json'))
  assert.equal(sha256(approved), expectedApproval, 'Human approval record digest changed')
  const approval = JSON.parse(approved.toString('utf8'))
  assert(evaluateAuthorization(manifest, approval).recordMatches, 'Approval differs or expired')
  const limitsPath = path.join(path.relative(await realpath(root), await realpath(directory)), 'supervisor.json')
  const limitsBytes = await readFile(path.join(root, limitsPath))
  assert.equal(sha256(limitsBytes), dependencies.get(limitsPath))
  const limits: Limits = JSON.parse(limitsBytes.toString('utf8'))
  assert(Number.isSafeInteger(limits.deadlineMs) && limits.deadlineMs >= 1000 && limits.deadlineMs <= 60000)
  assert(Number.isSafeInteger(limits.adminId) && limits.adminId > 0)
  assert(limits.writerRole !== limits.readerRole)
  for (const role of [limits.writerRole, limits.readerRole]) {
    assert(/^[a-z_][a-z0-9_]*$/.test(role) && role !== 'postgres')
  }
  assert(dependencies.has(limits.caPath), 'Unsealed CA')
  const ca = await readFile(path.join(root, limits.caPath))
  assert.equal(sha256(ca), dependencies.get(limits.caPath))
  assert.equal(await memoryGeoRuntimeFingerprint(root), limits.runtimeTreeSha256, 'Runtime files drifted')
  assert(Array.isArray(limits.writerGrants) && limits.writerGrants.length > 0 &&
    limits.writerGrants.every(grant => /^public\.[a-z0-9_]+(?:\.[a-z0-9_]+)?:[A-Z]+$/.test(grant)) &&
    new Set(limits.writerGrants).size === limits.writerGrants.length, 'Invalid approved writer grants')
  return { manifest, limits, ca, expiresAt: Date.parse(approval.validUntil) }
}

export function memoryGeoConnection(uri: string, ca: Buffer, role: string, mode: Mode, remaining: number) {
  // Direct PostgreSQL preserves session startup settings, including read-only and timeouts.
  const host = 'db.iujasyrvypdcmkmorcud.supabase.co'
  const config = selectConnectionConfig(uri, { bytes: ca, servername: host })
  assert.equal(config.host, host)
  assert.equal(config.port, 5432)
  assert.equal(config.user, role)
  assert(Number.isSafeInteger(remaining) && remaining > 0 && remaining <= 60000)
  return {
    ...config, ssl: { ...config.ssl, minVersion: 'TLSv1.2' as const, maxVersion: 'TLSv1.3' as const },
    max: 1, connectionTimeoutMillis: Math.min(remaining, 5000),
    query_timeout: remaining, statement_timeout: remaining, lock_timeout: Math.min(remaining, 1000),
    idle_in_transaction_session_timeout: remaining,
    options: `-c search_path=public -c transaction_timeout=${remaining} -c default_transaction_read_only=${mode === 'readback' ? 'on' : 'off'}`,
  }
}

// Evaluate effective privileges, including direct, inherited and PUBLIC grants.
export const effectiveGeoGrantsSql = `
  WITH relations AS (
    SELECT c.oid, n.nspname || '.' || c.relname AS name, c.relkind, c.relowner
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%'
  )
  SELECT name || ':' || privilege AS grant FROM relations
    CROSS JOIN unnest(ARRAY['INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) privilege
    WHERE relkind IN ('r','p','v','m','f') AND has_table_privilege(oid, privilege)
  UNION
  SELECT name || '.' || a.attname || ':' || privilege FROM relations r
    JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped
    CROSS JOIN unnest(ARRAY['INSERT','UPDATE','REFERENCES']) privilege
    WHERE relkind IN ('r','p','v','m','f') AND has_column_privilege(r.oid, a.attnum, privilege)
      AND NOT has_table_privilege(r.oid, privilege)
  UNION
  SELECT name || ':' || privilege FROM relations
    CROSS JOIN unnest(ARRAY['USAGE','UPDATE']) privilege
    WHERE relkind = 'S' AND has_sequence_privilege(oid, privilege)
  UNION SELECT 'ROLE_MEMBERSHIP' FROM pg_auth_members WHERE member = current_user::regrole
  UNION SELECT 'RELATION_OWNERSHIP' FROM relations WHERE relowner = current_user::regrole
  UNION SELECT 'SCHEMA_CREATE' FROM pg_namespace
    WHERE nspname NOT LIKE 'pg_temp_%' AND has_schema_privilege(oid, 'CREATE')
  UNION SELECT 'DATABASE_CREATE' WHERE has_database_privilege(current_database(), 'CREATE')
  UNION SELECT 'SECURITY_DEFINER_EXECUTE' FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog','information_schema')
      AND has_function_privilege(p.oid, 'EXECUTE')
`

export function assertGeoGrants(rows: { grant: string }[], mode: Mode, writerGrants: string[]) {
  assert.deepEqual(rows.map(row => row.grant).sort(), mode === 'write' ? [...writerGrants].sort() : [],
    'Effective database grants differ from the approved profile')
}

async function runMemoryGeoChild(packet: Packet, deadlineEpoch: number) {
  // The operator supplies both digests from the independently verified Human decision.
  const { limits, ca, expiresAt } = await admitMemoryGeo(packet)
  const claimed = await lstat(path.join(packet.directory, 'checkpoints.jsonl')).then(() => true, error => {
    if (error.code !== 'ENOENT') throw error
    return false
  })
  assert(!claimed, 'Prior attempt exists. Reconcile before any further action.')
  assert.notEqual(process.env.PAYLOAD_DROP_DATABASE, 'true')
  const budget = Math.min(limits.deadlineMs, deadlineEpoch - Date.now(), expiresAt - Date.now())
  assert(budget > 0, 'Run deadline elapsed')
  const started = performance.now()
  const signal = AbortSignal.timeout(budget)
  const uris = { write: process.env.MEMORY_GEO_WRITER_URI ?? '', readback: process.env.MEMORY_GEO_READER_URI ?? '' }
  memoryGeoConnection(uris.write, ca, limits.writerRole, 'write', limits.deadlineMs)
  memoryGeoConnection(uris.readback, ca, limits.readerRole, 'readback', limits.deadlineMs)
  const opened: BasePayload[] = []
  async function openRequest(mode: Mode) {
    signal.throwIfAborted()
    const remaining = Math.floor(Math.min(budget - (performance.now() - started), expiresAt - Date.now()))
    const role = mode === 'write' ? limits.writerRole : limits.readerRole
    const pool = memoryGeoConnection(uris[mode], ca, role, mode, remaining)
    const config = await (await import('../payload/payload.config')).default
    signal.throwIfAborted()
    const adapter = postgresAdapter({ pool, schemaName: 'public', push: false, disableCreateDatabase: true, extensions: [] })
    const payload = await new BasePayload().init({
      disableDBConnect: true, disableOnInit: true,
      config: { ...config, telemetry: false,
        typescript: { ...config.typescript, autoGenerate: false },
        db: { ...adapter, name: 'postgres', allowIDOnCreate: false } },
    })
    opened.push(payload)
    assert(payload.db.pg && payload.db.connect)
    // Supplying the pool skips Payload's automatic reconnect. Hot reload skips drop.
    payload.db.pool = new payload.db.pg.Pool(pool)
    await payload.db.connect({ hotReload: true })
    const client = await payload.db.pool.connect()
    try {
      assertSelectClientConfig(client, pool)
      selectTlsPeerEvidence(client, pool.host)
      const { rows } = await client.query(`
        SELECT current_database() AS db, current_schema() AS schema, session_user AS login,
          current_user AS role, current_setting('transaction_read_only') AS readonly,
          (SELECT setting::int FROM pg_settings WHERE name = 'transaction_timeout') AS timeout
        FROM pg_roles WHERE rolname = current_user
          AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
      `)
      assert.deepEqual(rows, [{ db: 'postgres', schema: 'public', login: role, role,
        readonly: mode === 'readback' ? 'on' : 'off', timeout: remaining }])
      assertGeoGrants((await client.query(effectiveGeoGrantsSql)).rows, mode, limits.writerGrants)
    } finally {
      client.release()
    }
    const user = await payload.findByID({ collection: 'users', id: limits.adminId, depth: 0 })
    assert.equal(user.role, 'admin')
    signal.throwIfAborted()
    assert(Date.now() < expiresAt)
    return createLocalReq({ user: { ...user, collection: 'users' } }, payload)
  }
  try {
    const { runApprovedMemoryGeo } = await import('./travel-geo-write')
    let reader: Awaited<ReturnType<typeof openRequest>>
    return await runApprovedMemoryGeo({
      ...packet, signal, deadline: started + budget,
      async openVerifiedRequest(binding) {
        assert.equal(binding.target, target)
        assert.equal(binding.manifestSha256, packet.expectedManifest)
        if (binding.mode === 'readback') {
          assert(reader)
          return reader
        }
        reader = await openRequest('readback')
        return openRequest('write')
      },
    })
  } finally {
    await Promise.allSettled(opened.map(async payload => {
      const pool = payload.db.pool
      try {
        await payload.destroy()
      } finally {
        if (pool && !pool.ending) await pool.end()
      }
    }))
  }
}

export async function finishMemoryGeo(packet: Packet, manifest: Awaited<ReturnType<typeof admitMemoryGeo>>['manifest'],
  ended: { exitCode: number | null; signal: string | null }, forcedDeadline: boolean) {
  const read = (file: string) => readFile(path.join(packet.directory, file)).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  const parse = (bytes: Buffer | null) => {
    try { return bytes && JSON.parse(bytes.toString('utf8')) } catch { return null }
  }
  const [receiptBytes, ledgerBytes, summaryBytes, approvalBytes] = await Promise.all(
    ['receipt.json', 'ledger.json', 'current-state.json', 'approval.json'].map(read))
  const receipt = parse(receiptBytes)
  const ledger = parse(ledgerBytes)
  const summary = parse(summaryBytes)
  const approval = approvalBytes && sha256(approvalBytes) === packet.expectedApproval ? parse(approvalBytes) : null
  const verified = receipt?.manifestSha256 === packet.expectedManifest && receipt?.runId === manifest.runId &&
    typeof receipt.rollbackConfirmed === 'boolean' && (
      (receipt.status === 'PASS' && receipt.stage === 'readback' && receipt.code === 'VERIFIED' &&
        receipt.commitState === 'COMMITTED' && receipt.rollbackConfirmed && receipt.terminalExit === 0) ||
      (receipt.status === 'BLOCK' && receipt.stage === 'apply' && receipt.code === 'PREWRITE_BLOCKED' &&
        receipt.commitState === 'NOT_SENT' && !receipt.rollbackConfirmed && receipt.terminalExit === 1) ||
      (receipt.status === 'UNKNOWN' && receipt.commitState === 'SENT_UNKNOWN' && receipt.terminalExit === 1 &&
        ((receipt.stage === 'apply' && receipt.code === 'RECONCILE_BEFORE_ANY_FURTHER_WRITE' && !receipt.rollbackConfirmed) ||
         (receipt.stage === 'readback' && receipt.code === 'INDEPENDENT_READBACK_UNVERIFIED'))))
  const exitDecision = terminalDecision({ ...ended, signal: ended.signal ?? (forcedDeadline ? 'SIGKILL' : null),
    forcedDeadline, receipt: verified ? receipt : null,
    lastCheckpoint: { commitState: 'UNKNOWN' } })

  let validLedger = false
  let consistent = false
  try {
    const latest = ledger.events.at(-1)
    const derived = currentState(manifest, ledger, approval, [], {}, new Date(latest?.at ?? Date.now()))
    validLedger = !latest || Date.parse(latest.at) <= Date.now()
    consistent = Boolean(validLedger && approval && verified && derived.status === receipt.status && derived.stage === receipt.stage &&
      derived.lastEvidencePath === 'receipt.json' && isDeepStrictEqual(summary, derived))
  } catch {
    // A partial write can leave the ledger or state unreadable.
  }
  if (!exitDecision.requiresFallback && consistent) return exitDecision

  const decision = exitDecision.requiresFallback ? exitDecision : {
    status: 'UNKNOWN', code: 'INCOMPLETE_TERMINAL_EVIDENCE', requiresFallback: true,
  }
  const recovered = validLedger ? ledger : {
    version: 1, runId: manifest.runId, manifestSha256: packet.expectedManifest, events: [],
  }
  // Retain checkpoints in the active ledger. A disputed terminal event is
  // preserved in the original bytes and replaced by the supervisor decision.
  const disputed = recovered.events.at(-1)?.status
  if (disputed && disputed !== 'PENDING') recovered.events.pop()
  const state = terminalLedgerState(manifest, recovered, decision)
  for (const [file, bytes] of [['interrupted-ledger.json', !validLedger || disputed && disputed !== 'PENDING' ? ledgerBytes : null],
    ['interrupted-current-state.json', summaryBytes]] as const) {
    if (bytes) await writeFile(path.join(packet.directory, file), bytes, { mode: 0o600, flag: 'wx' })
  }
  for (const [file, value] of [['supervisor-receipt.json', { ...decision, manifestSha256: packet.expectedManifest }],
    ['ledger.json', recovered], ['current-state.json', state]] as const) {
    await writeFile(path.join(packet.directory, file), JSON.stringify(value) + '\n',
      { mode: 0o600, flag: file === 'supervisor-receipt.json' ? 'wx' : 'w' })
  }
  return decision
}

export async function superviseMemoryGeoProduction(packet: Packet) {
  const { manifest, limits, expiresAt } = await admitMemoryGeo(packet)
  assert(expiresAt - Date.now() >= limits.deadlineMs, 'Approval cannot cover the run deadline')
  const attempt = path.join(packet.directory, 'supervisor-attempt')
  const claimed = await lstat(path.join(packet.directory, 'checkpoints.jsonl')).then(() => true, error => {
    if (error.code !== 'ENOENT') throw error
    return false
  })
  assert(!claimed, 'Prior attempt exists. Reconcile before any further action.')
  const ledger = JSON.parse(await readFile(path.join(packet.directory, 'ledger.json'), 'utf8'))
  assert.deepEqual(ledger, { version: 1, runId: manifest.runId, manifestSha256: packet.expectedManifest, events: [] })
  await mkdir(attempt, { mode: 0o700 })
  const deadline = Math.min(expiresAt, Date.now() + limits.deadlineMs)
  const workerUrl = pathToFileURL(path.join(packet.root, supervisor)).href
  const child = spawn(process.execPath, ['--import', 'tsx', path.join(packet.root, supervisor),
    packet.directory, packet.expectedManifest, packet.expectedApproval, String(deadline)], {
    cwd: packet.root, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: { NODE_ENV: 'production', MEMORY_GEO_WORKER: workerUrl, MEMORY_GEO_WRITER_URI: process.env.MEMORY_GEO_WRITER_URI,
      MEMORY_GEO_READER_URI: process.env.MEMORY_GEO_READER_URI, PAYLOAD_SECRET: process.env.PAYLOAD_SECRET },
  })
  let forced = false
  const stop = () => { child.kill('SIGKILL') }
  const timer = setTimeout(() => { forced = true; stop() }, Math.max(0, deadline - Date.now()))
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  try {
    const [exitCode, signal] = await once(child, 'close').catch(() => [null, null])
    return await finishMemoryGeo(packet, manifest, { exitCode, signal }, forced)
  } finally {
    clearTimeout(timer)
    process.off('SIGTERM', stop)
    process.off('SIGINT', stop)
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [directory, expectedManifest, expectedApproval, workerDeadline] = process.argv.slice(2)
  const packet = { root: process.cwd(), directory, expectedManifest, expectedApproval }
  try {
    if (process.env.MEMORY_GEO_WORKER === import.meta.url) {
      assert(process.connected && Number.isSafeInteger(Number(workerDeadline)))
      assert((await lstat(path.join(directory, 'supervisor-attempt'))).isDirectory())
      process.exitCode = (await runMemoryGeoChild(packet, Number(workerDeadline))).terminalExit
    } else {
      const result = await superviseMemoryGeoProduction(packet)
      console.log(JSON.stringify(result))
      process.exitCode = result.status === 'PASS' ? 0 : 1
    }
  } catch {
    console.error('Memory Geo stopped. Inspect the #105 ledger before any further action.')
    process.exitCode = 1
  }
}
