import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { isRecordId, isStoredPhotoCoordinates } from '../lib/photo-coordinates'
import { isFamilyAssetKey } from '../payload/family-media'
import { assertSelectClientConfig, selectTlsPeerEvidence } from './family-photo-select-tls.mjs'
import { assertGeoGrants, effectiveGeoGrantsSql, memoryGeoConnection } from './run-memory-geo-production'
import { currentState, evaluateAuthorization, manifestHash, verifyManifestFiles } from './run-contract.mjs'
import { fileEvidenceSink } from './run-executor-evidence.mjs'

const productionTarget = 'iujasyrvypdcmkmorcud/postgres/public'
const entrypoint = 'src/scripts/run-photo-coordinates.ts'
const statePath = 'src/scripts/photo-coordinate-state.sql'
const updatePath = 'src/scripts/photo-coordinate-update.sql'
const digest = (value: Buffer) => createHash('sha256').update(value).digest('hex')

type Coordinate = { memoryId: number; latitude: number; longitude: number } | null
type Photo = { id: number; familyAssetKey: string; coordinates: Coordinate }
type Connection = {
  query: (text: string, values?: unknown[]) => Promise<{ command: string; rows: Record<string, unknown>[] }>
  close: () => Promise<void>
}
type OpenVerifiedConnection = (input: {
  mode: 'write' | 'readback'; target: string; signal: AbortSignal; manifestSha256: string; deadline: number; role: string
}) => Promise<Connection>

function validatePhotos(rows: Photo[], memoryId: number, allowNull: boolean) {
  assert(Array.isArray(rows) && rows.length >= 1 && rows.length <= 842, 'Invalid roster size')
  const ids = new Set<number>()
  const keys = new Set<string>()
  for (const row of rows) {
    assert.deepEqual(Object.keys(row).sort(), ['coordinates', 'familyAssetKey', 'id'])
    assert(isRecordId(row.id) && row.id <= 2147483647 && isFamilyAssetKey(row.familyAssetKey))
    assert(!ids.has(row.id) && !keys.has(row.familyAssetKey), 'Duplicate photo identity')
    assert((allowNull && row.coordinates === null) ||
      (isStoredPhotoCoordinates(row.coordinates) && row.coordinates.memoryId === memoryId), 'Invalid coordinates or owner')
    ids.add(row.id)
    keys.add(row.familyAssetKey)
  }
}

const sessionSql = `
SELECT session_user AS login, current_user AS role, pg_backend_pid() AS pid,
       current_setting('transaction_read_only') AS mode,
       NOT EXISTS (
         SELECT 1 FROM pg_catalog.pg_roles
         WHERE rolname IN ('anon', 'authenticated') AND
           (has_column_privilege(oid, 'public.media', 'photo_coordinates', 'SELECT') OR
            has_column_privilege(oid, 'public.media', 'photo_coordinates', 'INSERT') OR
            has_column_privilege(oid, 'public.media', 'photo_coordinates', 'UPDATE'))
       ) AND NOT EXISTS (
         SELECT 1 FROM pg_catalog.pg_class
         CROSS JOIN LATERAL aclexplode(relacl) acl
         WHERE oid = 'public.media'::regclass AND acl.grantee = 0
           AND acl.privilege_type IN ('SELECT', 'INSERT', 'UPDATE')
       ) AS "columnPrivate"
`

export async function runApprovedPhotoCoordinates({
  root, directory, expectedManifest, expectedApproval, signal, deadline, openVerifiedConnection,
}: {
  root: string; directory: string; expectedManifest: string; expectedApproval: string
  signal: AbortSignal; deadline: number; openVerifiedConnection: OpenVerifiedConnection
}) {
  const read = (name: string) => readFile(path.join(directory, name))
  const manifest = JSON.parse((await read('manifest.json')).toString())
  assert.equal(manifestHash(manifest), expectedManifest)
  const action = manifest.environment === 'production' ? 'production-media' : 'local'
  assert(['production', 'disposable'].includes(manifest.environment))
  assert.equal(manifest.approval.action, action)
  assert.deepEqual(manifest.approval.allowed, [action])
  if (manifest.environment === 'production') assert.equal(manifest.target, productionTarget)
  for (const file of ['src/lib/photo-coordinates.ts', 'src/payload/family-media.ts',
    'src/scripts/run-contract.mjs', 'src/scripts/run-executor-evidence.mjs',
    'src/scripts/run-memory-geo-production.ts', 'src/scripts/family-photo-select-tls.mjs']) {
    assert(manifest.artifacts.dependencies.some((item: { path: string }) => item.path === file), 'Unsealed runtime dependency')
  }
  assert.equal(manifest.runtime.bootstrap.entrypoint, entrypoint)
  assert.equal(manifest.artifacts.executor.path, entrypoint)
  assert(manifest.artifacts.backup)
  assert.deepEqual(manifest.artifacts.sql.map((file: { path: string }) => file.path).sort(), [statePath, updatePath])
  await verifyManifestFiles(manifest, root)

  const authority = await read('approval.json')
  assert.equal(digest(authority), expectedApproval)
  const approval = JSON.parse(authority.toString())
  function checkAuthority() {
    signal.throwIfAborted()
    assert(Number.isFinite(deadline) && performance.now() < deadline, 'Deadline exceeded')
    assert(evaluateAuthorization(manifest, approval).recordMatches, 'Approval absent or expired')
  }
  checkAuthority()

  const packetPath = path.join(path.relative(await realpath(root), await realpath(directory)), 'coordinates.json')
  const roster = await read('coordinates.json')
  assert(manifest.artifacts.dependencies.some((file: { path: string; sha256: string }) =>
    file.path === packetPath && file.sha256 === digest(roster)), 'Unbound coordinate roster')
  const backupPath = path.join(root, manifest.artifacts.backup.path)
  if (manifest.environment === 'production') {
    for (const file of [directory, path.join(directory, 'coordinates.json'), backupPath]) {
      assert(((await stat(file)).mode & 0o077) === 0, 'Private packet permissions required')
    }
  }
  const backup = await readFile(backupPath)
  assert.equal(digest(backup), manifest.artifacts.backup.sha256)
  assert.equal(manifest.scope.baseline, digest(backup))
  const { memoryId, photos, operation, writerRole, readerRole } = JSON.parse(roster.toString()) as {
    memoryId: number; photos: Photo[]; operation: 'backfill' | 'restore'; writerRole: string; readerRole: string
  }
  const before: Photo[] = JSON.parse(backup.toString())
  assert(isRecordId(memoryId) && memoryId <= 2147483647)
  assert(operation === 'backfill' || operation === 'restore')
  assert.deepEqual(manifest.scope.expectedEffects, [`${operation}-private-memory-photo-coordinates`])
  assert(writerRole !== readerRole &&
    [writerRole, readerRole].every(role => typeof role === 'string' && /^[a-z_][a-z0-9_]*$/.test(role)))
  validatePhotos(photos, memoryId, operation === 'restore')
  validatePhotos(before, memoryId, true)
  const identities = (rows: Photo[]) => rows.map(({ id, familyAssetKey }) => [id, familyAssetKey])
  photos.sort((a, b) => a.id - b.id)
  before.sort((a, b) => a.id - b.id)
  assert.deepEqual(identities(before), identities(photos))
  const ids = photos.map(({ id }) => id)
  assert.deepEqual(manifest.scope.include, ids.map(id => `memory:${memoryId}/media:${id}`))
  const updates = photos.map(({ id, familyAssetKey, coordinates }, index) => ({
    id, familyAssetKey, previous: before[index].coordinates, next: coordinates,
  }))
  const [stateSql, updateSql] = await Promise.all([statePath, updatePath].map(async file => {
    const bytes = await readFile(path.join(root, file))
    assert(manifest.artifacts.sql.some((entry: { path: string; sha256: string }) =>
      entry.path === file && entry.sha256 === digest(bytes)))
    return bytes.toString()
  }))

  currentState(manifest, JSON.parse((await read('ledger.json')).toString()), approval, [], {})
  const sink = fileEvidenceSink(directory, manifest, signal, { approval })
  await sink.start()
  const binding = { target: manifest.target, signal, manifestSha256: expectedManifest, deadline }
  let stage = 'apply'
  let commitState = 'NOT_SENT'
  let writeBegun = false
  let writeRollback = false
  let readbackRollback = false
  let status = 'UNKNOWN'
  let writerPid: unknown
  let heldReader: Connection | undefined

  async function transaction(mode: 'write' | 'readback', role: string, readerPreflight = false) {
    checkAuthority()
    const connection = mode === 'write' ? await openVerifiedConnection({ ...binding, mode, role }) : heldReader
    assert(connection)
    if (mode === 'readback' && !readerPreflight) heldReader = undefined
    let begun = false
    let committed = false
    try {
      const query = (text: string, values?: unknown[]) => {
        checkAuthority()
        return connection.query(text, values)
      }
      const isWrite = mode === 'write'
      const begin = await query(isWrite ? 'BEGIN ISOLATION LEVEL SERIALIZABLE' :
        'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
      assert.equal(begin.command, 'BEGIN')
      begun = true
      if (isWrite) writeBegun = true
      const { rows } = await query(sessionSql)
      assert.equal(rows.length, 1)
      const session = rows[0]
      assert(session.login === role && session.role === role && session.columnPrivate === true)
      assert.equal(session.mode, isWrite ? 'off' : 'on')
      assert(isRecordId(session.pid))
      if (isWrite) writerPid = session.pid
      else if (!readerPreflight) assert.notEqual(session.pid, writerPid, 'Independent connection required')
      const observed = await query(stateSql, [ids, memoryId])
      if (isWrite) {
        assert(isDeepStrictEqual(observed.rows, before), 'Photo identity, owner or before-image drift')
        await sink.checkpoint({ stage, at: new Date().toISOString(), beforeSha256: digest(backup) })
        const changed = await query(updateSql, [JSON.stringify(updates)])
        assert.deepEqual(changed.rows.map(row => row.id).sort((a, b) => Number(a) - Number(b)), ids)
        await sink.checkpoint({ stage, at: new Date().toISOString(), commitState: 'SENT_UNKNOWN' })
        checkAuthority()
        commitState = 'SENT_UNKNOWN'
        assert.equal((await connection.query('COMMIT')).command, 'COMMIT')
        committed = true
        commitState = 'COMMITTED'
      } else {
        assert(isDeepStrictEqual(observed.rows, readerPreflight ? before : photos), 'Independent reader observed drift')
      }
    } finally {
      try {
        if (begun && !committed) {
          assert.equal((await connection.query('ROLLBACK')).command, 'ROLLBACK')
          if (mode === 'write') writeRollback = true
          else if (!readerPreflight) readbackRollback = true
        }
      } finally {
        if (!readerPreflight) await connection.close()
      }
    }
  }

  try {
    try {
      heldReader = await openVerifiedConnection({ ...binding, mode: 'readback', role: readerRole })
      await transaction('readback', readerRole, true)
      await transaction('write', writerRole)
      stage = 'readback'
      await sink.checkpoint({ stage, at: new Date().toISOString(), commitState })
      await transaction('readback', readerRole)
      status = 'PASS'
    } finally {
      await heldReader?.close()
    }
  } catch {
    status = commitState === 'NOT_SENT' && (!writeBegun || writeRollback) ? 'BLOCK' : 'UNKNOWN'
  }
  const receipt = { runId: manifest.runId, manifestSha256: expectedManifest, stage, commitState, status,
    writeRollback, readbackRollback, verified: status === 'PASS' ? photos.length : 0,
    terminalExit: status === 'PASS' ? 0 : 1 }
  await sink.receipt(receipt)
  return receipt
}

// Production loads credentials only after the worker admits the one-shot packet.
async function main() {
  const [directory, expectedManifest, expectedApproval, caPath, ...extra] = process.argv.slice(2)
  assert(directory && expectedManifest && expectedApproval && caPath && extra.length === 0)
  const root = process.cwd()
  const budget = 60_000
  const signal = AbortSignal.timeout(budget)
  const require = createRequire(import.meta.resolve('@payloadcms/db-postgres'))
  const { Client } = require('pg') as {
    Client: new (config: ReturnType<typeof memoryGeoConnection>) => Connection & {
      connect(): Promise<void>; end(): Promise<void>; on(event: 'error', listener: () => void): void
    }
  }
  const result = await runApprovedPhotoCoordinates({
    root, directory, expectedManifest, expectedApproval, signal, deadline: performance.now() + budget,
    async openVerifiedConnection({ mode, target, role, deadline }) {
      assert.equal(target, productionTarget)
      const manifest = JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf8'))
      assert.equal(manifestHash(manifest), expectedManifest)
      assert.equal(manifest.environment, 'production')
      const ca = await readFile(path.resolve(root, caPath))
      assert(manifest.artifacts.dependencies.some((file: { path: string; sha256: string }) =>
        file.path === caPath && file.sha256 === digest(ca)), 'Unsealed CA')
      const expiry = Date.parse(manifest.approval.validUntil)
      const remaining = Math.floor(Math.min(deadline - performance.now(), expiry - Date.now()))
      const uri = (mode === 'write' ? process.env.PHOTO_COORDINATE_WRITER_URI : process.env.PHOTO_COORDINATE_READER_URI) ?? ''
      const config = memoryGeoConnection(uri, ca, role, mode, remaining)
      const client = new Client(config)
      client.on('error', () => {})
      const abort = () => { void client.end().catch(() => {}) }
      const close = async () => {
        signal.removeEventListener('abort', abort)
        await client.end()
      }
      signal.throwIfAborted()
      signal.addEventListener('abort', abort, { once: true })
      try {
        await client.connect()
        assertSelectClientConfig(client, config)
        selectTlsPeerEvidence(client, config.host)
        const verified = await client.query(`
          SELECT current_database() AS db, current_schema() AS schema, session_user AS login,
            current_user AS role, current_setting('transaction_read_only') AS readonly, (SELECT setting::int FROM pg_catalog.pg_settings
              WHERE name = 'transaction_timeout') AS timeout
          FROM pg_catalog.pg_roles WHERE rolname = current_user
            AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
        `)
        assert.deepEqual(verified.rows, [{ db: 'postgres', schema: 'public', login: role, role,
          readonly: mode === 'readback' ? 'on' : 'off', timeout: remaining }])
        const grants = await client.query(effectiveGeoGrantsSql)
        assertGeoGrants(grants.rows as { grant: string }[], mode, ['public.media.photo_coordinates:UPDATE'])
        return { query: client.query.bind(client), close }
      } catch (error) {
        await close()
        throw error
      }
    },
  })
  console.log(JSON.stringify({ status: result.status, verified: result.verified }))
  process.exitCode = result.terminalExit
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    console.error('Photo-coordinate batch stopped before a terminal receipt was available. Inspect the private ledger.')
    process.exitCode = 1
  })
}
