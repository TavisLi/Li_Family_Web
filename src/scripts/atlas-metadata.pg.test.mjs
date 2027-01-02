import assert from 'node:assert/strict'
import { readFile, mkdir, chmod } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { checkServerIdentity } from 'node:tls'
import { atlasMetadataBinding, readAtlasMetadataFixture } from './run-atlas-inventory.mjs'
import { assessMetadataCatalog, assessMetadataMarkers, claimMetadataAttempt, metadataAdmission, metadataAction, metadataLimits, metadataProject, metadataRole, metadataSqlFile, metadataSqlSha256, metadataTarget } from './atlas-metadata-admission.mjs'
import { selectConnectionConfig, assertSelectClientConfig } from './family-photo-select-tls.mjs'
const dir = process.argv[2]
assert.match(dir ?? '', /^\/private\/tmp\/atlas-meta-fixture\.[A-Za-z0-9]+$/)
assert.equal(process.env.DATABASE_URI, undefined)
const { Client } = createRequire(import.meta.resolve('@payloadcms/db-postgres'))('pg')
const admin = new Client({ host: dir, port: 59747, database: 'postgres', user: 'fixture' })
await admin.connect()
try {
  const identity = (await admin.query("SELECT current_setting('data_directory') dir,current_setting('listen_addresses') ip")).rows[0]
  assert.deepEqual(identity, { dir: dir + '/db', ip: '127.0.0.1' })
  const roleExpiryMs = Math.floor((Date.now() + 10 * 60000) / 1000) * 1000 + 337
  const roleExpiry = new Date(roleExpiryMs).toISOString()
  await admin.query("CREATE ROLE atlas_metadata_reader LOGIN NOINHERIT PASSWORD 'synthetic-only' VALID UNTIL '" + roleExpiry + "'")
  // Exactly the same 24 name set and migration snapshot column types used by the production catalog query.
  const schema = JSON.parse(await readFile(new URL('../migrations/20261208_110105_photo_coordinates.json', import.meta.url)))
  const quote = value => "'" + value.replaceAll("'", "''") + "'"
  const ident = value => '"' + value.replaceAll('"', '""') + '"'
  for (const type of Object.values(schema.enums)) await admin.query('CREATE TYPE public.' + ident(type.name) + ' AS ENUM (' + type.values.map(quote).join(',') + ')')
  const fixed = await readFile(new URL('./atlas-metadata-read.sql', import.meta.url), 'utf8')
  const names = [...fixed.split('FROM pg_catalog.unnest(ARRAY[')[1].split(']) AS x(name)')[0].matchAll(/'([^']+)'/g)].map(x => x[1])
  assert.equal(names.length, 24)
  for (const name of names) {
    const columns = Object.values(schema.tables['public.' + name].columns).map(col =>
      ident(col.name) + ' ' + (/^[a-z_][a-z0-9_]*$/i.test(col.type) && schema.enums['public.' + col.type] ? 'public.' + ident(col.type) : col.type))
    await admin.query('CREATE TABLE public.' + ident(name) + ' (' + columns.join(',') + ')')
  }
  await admin.query('ALTER TABLE public.payload_migrations ENABLE ROW LEVEL SECURITY')
  await admin.query(`CREATE POLICY atlas_metadata_reader_two_markers ON public.payload_migrations AS PERMISSIVE FOR SELECT TO atlas_metadata_reader USING (name::text = ANY (ARRAY['20261031_052622_issue180_optional_geo','20261208_110105_photo_coordinates']::text[]))`)
  await admin.query("INSERT INTO public.payload_migrations(id,name,batch) VALUES (1,'20261031_052622_issue180_optional_geo',1),(2,'20261208_110105_photo_coordinates',2),(3,'synthetic-hidden-marker',3)")
  await admin.query('GRANT USAGE ON SCHEMA public TO atlas_metadata_reader')
  await admin.query('GRANT SELECT(name,batch) ON public.payload_migrations TO atlas_metadata_reader')
  const config = { host: '127.0.0.1', port: 59747, database: 'postgres', user: 'atlas_metadata_reader',
    password: 'synthetic-only', ssl: { ca: await readFile(dir + '/server.crt'), rejectUnauthorized: true,
      servername: 'localhost', checkServerIdentity: (_, certificate) => checkServerIdentity('127.0.0.1', certificate) } }
  const sha = b => createHash('sha256').update(b).digest('hex')
  const binding = await atlasMetadataBinding()
  const privateDir = dir + '/synthetic-receipts'; await mkdir(privateDir, { mode: 0o700 }); await chmod(privateDir, 0o700)
  const receiptPath = privateDir + '/metadata.json'
  const ca = config.ssl.ca
  const now = Date.now(); const stamp = n => new Date(n).toISOString()
  const plan = { target: metadataTarget, role: metadataRole, sqlPath: metadataSqlFile, sqlSha256: metadataSqlSha256,
    limits: metadataLimits, binding, poolerHostname: 'fixture.pooler.supabase.com', caSha256: sha(ca), receiptPath,
    dataApi: { project: metadataProject, capturedAt: stamp(now - 5000), enabled: false, exposedSchemas: [], extraSearchPath: ['public','extensions'], sourceRef: 'synthetic-data-api', sourceSha256: 'a'.repeat(64) },
    roleEvidence: { target: metadataTarget, role: metadataRole, status: 'PASS', capturedAt: stamp(now - 1000), validUntil: roleExpiry,
      sourceRef: 'synthetic-role-evidence', sourceSha256: 'b'.repeat(64), publicAndIndirectGrantsReviewed: true,
      applicationColumnSelect: ['public.payload_migrations.name','public.payload_migrations.batch'], otherApplicationAccess: false,
      privilegedApplicationFunctionAccess: false, markerVisibility: 'COMPLETE_FOR_TWO_MARKERS', noMemberships: true, loginOnlyNonElevatedRole: true } }
  const planBytes = Buffer.from(JSON.stringify(plan))
  const approval = { target: metadataTarget, role: metadataRole, action: metadataAction, sqlSha256: metadataSqlSha256,
    planSha256: sha(planBytes), attempts: 1, revoked: false, validFrom: stamp(now), validUntil: stamp(now + 5 * 60000), humanDecision: 'synthetic only' }
  const approvalBytes = Buffer.from(JSON.stringify(approval)); const approvedSha = sha(approvalBytes)
  const admitted = metadataAdmission({ planBytes, approvalBytes, approvedSha, ca, destination: receiptPath, binding })
  assert.equal(admitted.roleValidUntil, roleExpiryMs)
  const pooled = selectConnectionConfig('postgresql://'+metadataRole+'.'+metadataProject+':synthetic-only@fixture.pooler.supabase.com:5432/postgres?sslmode=verify-full', { bytes: ca, servername: 'fixture.pooler.supabase.com' })
  assert.equal(pooled.user, metadataRole+'.'+metadataProject); assert.equal(pooled.port, 5432); assert.equal(pooled.host, plan.poolerHostname)
  assertSelectClientConfig(new Client(pooled), pooled) // no connection to synthetic pooler host
  await claimMetadataAttempt(receiptPath, approvedSha)
  await assert.rejects(claimMetadataAttempt(receiptPath, approvedSha), { code: 'ATTEMPT_ALREADY_USED_OR_RECEIPT_EXISTS' })
  assert.equal((await readFile(receiptPath+'.attempt','utf8')).trim(), approvedSha)
  const result = await readAtlasMetadataFixture(config, admitted.authorize, null, admitted.roleValidUntil)
  assert.equal(result.status, 'PASS', JSON.stringify(result))
  assert.equal(result.rollback, 'CONFIRMED')
  assert.equal(result.roundTrips, 6)
  assert.equal(result.catalog.relations.length, 24)
  assert(result.snapshot.rolvaliduntil instanceof Date)
  assert.equal(result.snapshot.rolvaliduntil.getTime(), roleExpiryMs)
  assert(result.catalog.relations.every(x => typeof x.oid === 'string' && x.owner === 'fixture'))
  assert.equal(assessMetadataCatalog(result.catalog).status, 'PASS')
  assert.equal(assessMetadataCatalog(result.catalog).formalInventoryReadiness, 'UNKNOWN')
  assert(result.inboundBytes < metadataLimits.responseByteCap)
  const drift = await readAtlasMetadataFixture(config, admitted.authorize, null, admitted.roleValidUntil + 1)
  assert.equal(drift.status, 'BLOCK'); assert.equal(drift.code, 'ROLE_OR_SESSION_DRIFT'); assert.equal(drift.roundTrips, 3); assert.equal(drift.rollback, 'CONFIRMED')
  const logicalCap = await readAtlasMetadataFixture(config, admitted.authorize, { rowCap: 24, responseByteCap: 262144, logicalCapTest: true }, admitted.roleValidUntil)
  assert.equal(logicalCap.status, 'BLOCK'); assert.equal(logicalCap.code, 'CATALOG_LOGICAL_CAP'); assert.equal(logicalCap.roundTrips, 4); assert.equal(logicalCap.rollback, 'CONFIRMED')
  const shortExpiry = new Date(Date.now() + 15000).toISOString()
  await admin.query("ALTER ROLE atlas_metadata_reader VALID UNTIL '" + shortExpiry + "'")
  const short = await readAtlasMetadataFixture(config, () => {}, null, Date.parse(shortExpiry))
  assert.equal(short.status, 'BLOCK'); assert.equal(short.code, 'ROLE_OR_SESSION_DRIFT'); assert.equal(short.roundTrips, 3); assert.equal(short.rollback, 'CONFIRMED')
  await admin.query("ALTER ROLE atlas_metadata_reader VALID UNTIL '" + roleExpiry + "'")
  assert.equal(result.catalog.markers.length, 2)
  assert.equal(typeof result.catalog.markers[0].min_batch, 'string')
  assert.equal(assessMetadataMarkers(result.catalog.markers), true)
  await admin.query('UPDATE public.payload_migrations SET batch=1.5 WHERE name=\'20261031_052622_issue180_optional_geo\'')
  const fractional = await readAtlasMetadataFixture(config)
  assert.equal(assessMetadataMarkers(fractional.catalog.markers), false)
  assert.equal(assessMetadataCatalog(fractional.catalog).code, 'METADATA_MARKER_UNVERIFIED')
  await admin.query('UPDATE public.payload_migrations SET batch=1 WHERE name=\'20261031_052622_issue180_optional_geo\'')
  let checks = 0
  const revoked = await readAtlasMetadataFixture(config, () => {
    if (++checks > 5) throw Object.assign(new Error('synthetic'), { code: 'APPROVAL_REVOKED' })
  })
  assert.equal(revoked.code, 'APPROVAL_REVOKED')
  assert.equal(revoked.rollback, 'CONFIRMED')
  assert(revoked.roundTrips < 6)
  await admin.query('ALTER ROLE atlas_metadata_reader CREATEDB')
  const privileged = await readAtlasMetadataFixture(config)
  assert.equal(privileged.code, 'ROLE_OR_SESSION_DRIFT')
  assert.equal(privileged.rollback, 'CONFIRMED')
  await admin.query('ALTER ROLE atlas_metadata_reader NOCREATEDB')
  const blocker = new Client({ host: dir, port: 59747, database: 'postgres', user: 'fixture' })
  await blocker.connect()
  try {
    await blocker.query('BEGIN; LOCK TABLE public.payload_migrations IN ACCESS EXCLUSIVE MODE')
    const timed = await readAtlasMetadataFixture(config)
    assert.equal(timed.code, '55P03')
    assert.equal(timed.rollback, 'CONFIRMED')
  } finally {
    await blocker.query('ROLLBACK')
    await blocker.end()
  }
  await admin.query("ALTER ROLE atlas_metadata_reader NOLOGIN PASSWORD NULL VALID UNTIL '1970-01-01 UTC'")
  const cleanup = (await admin.query("SELECT NOT rolcanlogin AND rolvaliduntil='1970-01-01 UTC'::timestamptz AS disabled, (SELECT count(*)::int FROM pg_stat_activity WHERE usename='atlas_metadata_reader') AS active FROM pg_roles WHERE rolname='atlas_metadata_reader'")).rows[0]
  assert.deepEqual(cleanup, { disabled: true, active: 0 })
  console.log(JSON.stringify({ status: 'PASS', cases: ['metadata-entry','24-real-relations','two-numeric-markers','ms-exact-role-expiry','one-ms-drift-rejected','short-expiry-rejected','logical-cap-rollback','sha-admission','one-attempt-receipt','pooler-identity-simulated','cleanup-zero-sessions','rollback','revocation','role-denial','lock-timeout-rollback'], productionConnections: 0 }))
} finally {
  await admin.query('DROP POLICY IF EXISTS atlas_metadata_reader_two_markers ON public.payload_migrations')
  await admin.query('REVOKE SELECT(name,batch) ON public.payload_migrations FROM atlas_metadata_reader')
  await admin.query('REVOKE USAGE ON SCHEMA public FROM atlas_metadata_reader')
  await admin.query('DROP ROLE atlas_metadata_reader')
  await admin.end()
}
