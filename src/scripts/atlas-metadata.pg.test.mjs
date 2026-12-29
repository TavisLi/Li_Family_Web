import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { checkServerIdentity } from 'node:tls'
import { readAtlasMetadataFixture } from './run-atlas-inventory.mjs'
import { assessMetadataMarkers } from './atlas-metadata-admission.mjs'
const dir = process.argv[2]
assert.match(dir ?? '', /^\/private\/tmp\/atlas-meta-fixture\.[A-Za-z0-9]+$/)
assert.equal(process.env.DATABASE_URI, undefined)
const { Client } = createRequire(import.meta.resolve('@payloadcms/db-postgres'))('pg')
const admin = new Client({ host: dir, port: 59747, database: 'postgres', user: 'fixture' })
await admin.connect()
try {
  const identity = (await admin.query("SELECT current_setting('data_directory') dir,current_setting('listen_addresses') ip")).rows[0]
  assert.deepEqual(identity, { dir: dir + '/db', ip: '127.0.0.1' })
  await admin.query("CREATE ROLE atlas_metadata_reader LOGIN NOINHERIT PASSWORD 'synthetic-only' VALID UNTIL '2099-01-01'")
  await admin.query('CREATE TABLE public.payload_migrations (name text,batch numeric)')
  await admin.query("INSERT INTO public.payload_migrations VALUES ('20261031_052622_issue180_optional_geo',1),('20261208_110105_photo_coordinates',2)")
  await admin.query('GRANT USAGE ON SCHEMA public TO atlas_metadata_reader')
  await admin.query('GRANT SELECT(name,batch) ON public.payload_migrations TO atlas_metadata_reader')
  const config = { host: '127.0.0.1', port: 59747, database: 'postgres', user: 'atlas_metadata_reader',
    password: 'synthetic-only', ssl: { ca: await readFile(dir + '/server.crt'), rejectUnauthorized: true,
      servername: 'localhost', checkServerIdentity: (_, certificate) => checkServerIdentity('127.0.0.1', certificate) } }
  const result = await readAtlasMetadataFixture(config)
  assert.equal(result.status, 'PASS', JSON.stringify(result))
  assert.equal(result.rollback, 'CONFIRMED')
  assert.equal(result.roundTrips, 6)
  assert.equal(result.catalog.relations.length, 24)
  assert.equal(result.catalog.markers.length, 2)
  assert.equal(typeof result.catalog.markers[0].min_batch, 'string')
  assert.equal(assessMetadataMarkers(result.catalog.markers), true)
  await admin.query('UPDATE public.payload_migrations SET batch=1.5 WHERE name=\'20261031_052622_issue180_optional_geo\'')
  const fractional = await readAtlasMetadataFixture(config)
  assert.equal(assessMetadataMarkers(fractional.catalog.markers), false)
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
  console.log(JSON.stringify({ status: 'PASS', cases: ['metadata-entry','24-row','two-markers','rollback','revocation','role-denial','lock-timeout-rollback'], productionConnections: 0 }))
} finally {
  await admin.query('REVOKE SELECT(name,batch) ON public.payload_migrations FROM atlas_metadata_reader')
  await admin.query('REVOKE USAGE ON SCHEMA public FROM atlas_metadata_reader')
  await admin.query('DROP ROLE atlas_metadata_reader')
  await admin.end()
}
