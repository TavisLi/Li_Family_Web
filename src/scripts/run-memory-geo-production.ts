import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { BasePayload, createLocalReq } from 'payload'
import { assertSelectClientConfig, selectConnectionConfig, selectTlsPeerEvidence } from './family-photo-select-tls.mjs'
import { evaluateAuthorization, manifestHash, verifyManifestFiles } from './run-contract.mjs'
import { runApprovedMemoryGeo } from './travel-geo-write'

const target = 'iujasyrvypdcmkmorcud/postgres/public'
const supervisor = 'src/scripts/run-memory-geo-production.ts'
const worker = 'src/scripts/travel-geo-write.ts'
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
type Mode = 'write' | 'readback'
type WorkerInput = Parameters<typeof runApprovedMemoryGeo>[0]
type Packet = Pick<WorkerInput, 'root' | 'directory' | 'expectedManifest' | 'expectedApproval'>
type Limits = { deadlineMs: number; adminId: number; writerRole: string; readerRole: string; caPath: string }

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
  return { limits, ca, expiresAt: Date.parse(approval.validUntil) }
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

export async function superviseMemoryGeoProduction(packet: Packet, onDeadline?: () => void) {
  // The operator supplies both digests from the independently verified Human decision.
  const { limits, ca, expiresAt } = await admitMemoryGeo(packet)
  const claimed = await lstat(path.join(packet.directory, 'checkpoints.jsonl')).then(() => true, error => {
    if (error.code !== 'ENOENT') throw error
    return false
  })
  assert(!claimed, 'Prior attempt exists. Reconcile before any further action.')
  assert.notEqual(process.env.PAYLOAD_DROP_DATABASE, 'true')
  const started = performance.now()
  assert(expiresAt - Date.now() >= limits.deadlineMs, 'Approval cannot cover the run deadline')
  const signal = AbortSignal.timeout(limits.deadlineMs)
  if (onDeadline) signal.addEventListener('abort', onDeadline, { once: true })
  const uris = { write: process.env.MEMORY_GEO_WRITER_URI ?? '', readback: process.env.MEMORY_GEO_READER_URI ?? '' }
  memoryGeoConnection(uris.write, ca, limits.writerRole, 'write', limits.deadlineMs)
  memoryGeoConnection(uris.readback, ca, limits.readerRole, 'readback', limits.deadlineMs)
  const opened: BasePayload[] = []
  try {
    return await runApprovedMemoryGeo({
      ...packet, signal, deadline: started + limits.deadlineMs,
      async openVerifiedRequest(binding) {
        assert.equal(binding.target, target)
        assert.equal(binding.manifestSha256, packet.expectedManifest)
        signal.throwIfAborted()
        const { mode } = binding
        const remaining = Math.floor(Math.min(limits.deadlineMs - (performance.now() - started), expiresAt - Date.now()))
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
        } finally {
          client.release()
        }
        const user = await payload.findByID({ collection: 'users', id: limits.adminId, depth: 0 })
        assert.equal(user.role, 'admin')
        signal.throwIfAborted()
        assert(Date.now() < expiresAt)
        return createLocalReq({ user: { ...user, collection: 'users' } }, payload)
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
    if (onDeadline) signal.removeEventListener('abort', onDeadline)
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const [directory, expectedManifest, expectedApproval] = process.argv.slice(2)
  superviseMemoryGeoProduction({ root: process.cwd(), directory, expectedManifest, expectedApproval }, () => {
    process.stderr.write('Memory Geo deadline reached. Inspect the #105 ledger before any further action.\n')
    process.exit(124)
  })
    .then(receipt => { console.log(JSON.stringify(receipt)); process.exitCode = receipt.terminalExit })
    .catch(() => { console.error('Memory Geo terminated without a terminal receipt. Inspect the #105 ledger before any further action.'); process.exitCode = 1 })
}
