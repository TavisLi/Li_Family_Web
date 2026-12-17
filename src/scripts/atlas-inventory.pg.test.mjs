// Run against a fresh PG17 fixture started on loopback with a fixture CA.
import assert from 'node:assert/strict'
import { readFile, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { randomBytes } from 'node:crypto'
import { checkServerIdentity } from 'node:tls'
import { readAtlasFixture, limits } from './run-atlas-inventory.mjs'
import { reviewDataApi } from './review-data-api-observation.mjs'

const directory = await realpath(process.argv[2] ?? '')
assert.match(directory, /^(?:\/private)?\/tmp\/atlas-inventory-pg17\.[A-Za-z0-9]+$/)
assert.equal(process.env.DATABASE_URI, undefined)
const { Client } = createRequire(import.meta.resolve('@payloadcms/db-postgres'))('pg')
const port = 59747
const fixture = new Client({ host: directory, port, database: 'postgres', user: 'fixture', ssl: false })
await fixture.connect()
const q = statement => fixture.query(statement)
const source = new URL('./atlas-inventory-provision.sql', import.meta.url)
const schema = JSON.parse(await readFile(new URL('../migrations/20261208_110105_photo_coordinates.json', import.meta.url)))
const quote = value => "'" + value.replaceAll("'", "''") + "'"
const ident = value => '"' + value.replaceAll('"', '""') + '"'
const cases = []
try {
  assert.deepEqual((await q("SELECT current_setting('data_directory') dir,current_setting('listen_addresses') ip,left(current_setting('server_version_num'),2) version")).rows,
    [{ dir: directory + '/db', ip: '127.0.0.1', version: '17' }])
  assert.equal((await q("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname='public'")).rows[0].n, 0)
  for (const name of ['anon', 'authenticated', 'service_role', 'photo_coordinate_reader']) await q('CREATE ROLE ' + ident(name))
  for (const type of Object.values(schema.enums)) {
    await q('CREATE TYPE public.' + ident(type.name) + ' AS ENUM (' + type.values.map(quote).join(',') + ')')
  }
  const names = (await readFile(new URL('./atlas-inventory-read.sql', import.meta.url), 'utf8')).match(/'(payload_migrations,[a-z0-9_,]+)'/)[1].split(',')
  for (const name of names) {
    const columns = Object.values(schema.tables['public.' + name].columns).map(col =>
      ident(col.name) + ' ' + (/^[a-z_][a-z0-9_]*$/i.test(col.type) && schema.enums['public.' + col.type] ? 'public.' + ident(col.type) : col.type))
    await q('CREATE TABLE public.' + ident(name) + ' (' + columns.join(',') + ')')
  }
  await q(`
    INSERT INTO public.payload_migrations(id,name,batch) VALUES
      (1,'20261031_052622_issue180_optional_geo',1),(2,'20261208_110105_photo_coordinates',2);
    INSERT INTO public.travel_plans(id,_status,is_private,end_date) VALUES (1,'published',false,'2020-01-01'),(2,'draft',true,'2099-01-01');
    INSERT INTO public.travel_plans_planning_sections(id,_parent_id,anchor) VALUES ('s1',1,'fixed-anchor');
    INSERT INTO public.geo_stops(id,_parent_id,stop_key,geo_latitude,geo_longitude,geo_crs) VALUES ('stop1','s1','stop-key',0,0,'WGS84');
    UPDATE public.travel_plans SET source_metadata_base_projection=jsonb_build_object('atlasGeoV1',jsonb_build_object('v1:["plan",1,"fixed-anchor","stop-key"]','{}'::jsonb)) WHERE id=1;
    INSERT INTO public.travel_memories(id,_status,is_private) VALUES (1,'published',true),(2,'draft',true);
    INSERT INTO public._travel_memories_v(id,parent_id,version__status,version_is_private,latest,snapshot) VALUES
      (1,1,'draft',true,true,false),(2,1,'draft',true,false,false);
    INSERT INTO public.travel_memory_days(id,memory_id,day_key,_status) VALUES (1,1,'day-01','published');
    INSERT INTO public.travel_memory_days_moments(id,_parent_id,moment_key) VALUES ('moment1',1,'moment-key');
    INSERT INTO public.media(id,type,photo_coordinates) VALUES (1,'photo','{"latitude":12.34567,"longitude":98.76543,"memoryId":1}');
    INSERT INTO public.travel_memory_days_moments_placements(id,_parent_id,type,media_id,placement_key) VALUES ('p1','moment1','photo',1,'photo-key');
    UPDATE public.travel_memories SET source_metadata_base_projection='{"secret_test_marker":"canary"}'::jsonb WHERE id=1;
    ALTER TABLE public.travel_memories ENABLE ROW LEVEL SECURITY;
    GRANT USAGE ON SCHEMA public TO photo_coordinate_reader;
    GRANT SELECT(id) ON public.travel_memories TO photo_coordinate_reader;
    CREATE POLICY photo_roster ON public.travel_memories FOR SELECT TO photo_coordinate_reader USING (id=1);
  `)
  await q('ALTER TABLE public.travel_memories FORCE ROW LEVEL SECURITY')
  await assert.rejects(q(await readFile(source, 'utf8')), /Atlas source owner or RLS differs/)
  await q('ROLLBACK; ALTER TABLE public.travel_memories NO FORCE ROW LEVEL SECURITY')
  await q(await readFile(source, 'utf8'))
  const password = randomBytes(24).toString('hex')
  const activate = expiry => q('ALTER ROLE atlas_inventory_reader LOGIN PASSWORD ' + quote(password) + ' VALID UNTIL ' + quote(expiry))
  await activate(new Date(Date.now() + 20*60000).toISOString())
  const config = { host: '127.0.0.1', port, user: 'atlas_inventory_reader', database: 'postgres', password,
    ssl: { ca: await readFile(directory + '/server.crt'), rejectUnauthorized: true, servername: 'localhost',
      checkServerIdentity: (_, certificate) => checkServerIdentity('127.0.0.1', certificate) }, connectionTimeoutMillis: 2000 }
  const first = await readAtlasFixture(config)
  assert.equal(first.status, 'PASS', JSON.stringify(first))
  assert.equal(first.rollback, 'CONFIRMED')
  assert.equal(first.roundTrips, 5)
  assert.equal(first.inventory.filter(row => row.kind === 'marker' && row.marker_count === 1).length, 2)
  assert.deepEqual(first.inventory.filter(row => row.kind === 'plan').map(row => row.plan_bucket), ['archived', 'active'])
  assert.equal(first.inventory.filter(row => row.kind === 'memory' && row.view_state === 'current').length, 2)
  assert.equal(first.inventory.filter(row => row.kind === 'memory' && row.view_state === 'latest_draft').length, 1)
  assert.equal(first.inventory.find(row => row.kind === 'stop').base_state, 'PRESENT')
  assert.equal(first.inventory.find(row => row.kind === 'stop').geo_state, 'VALID')
  assert.equal(first.inventory.find(row => row.kind === 'moment').gps_media, 1)
  assert.doesNotMatch(JSON.stringify(first.inventory), /12\.34567|98\.76543|secret_test_marker|canary/)
  cases.push('TLS_AND_SNAPSHOT','RLS_FULL_DENOMINATOR','CURRENT_AND_LATEST_DRAFT','NO_PRIVATE_PAYLOAD')
  await q('SET ROLE photo_coordinate_reader')
  assert.equal((await q('SELECT count(id)::int AS n FROM public.travel_memories')).rows[0].n, 1)
  await q('RESET ROLE')
  for (const role of ['anon','authenticated','service_role','photo_coordinate_reader','atlas_inventory_reader']) {
    await q('SET ROLE ' + ident(role))
    await assert.rejects(q(role === 'atlas_inventory_reader' ? 'SELECT id FROM public.travel_memories' :
      'SELECT * FROM travel_atlas_private.inventory_v1'), { code: '42501' })
    await q('RESET ROLE')
  }
  const dataApi = { project: 'fixture', capturedAt: new Date().toISOString(), enabled: true, exposedSchemas: ['public'], extraSearchPath: [] }
  const context = { expectedProject: 'fixture', privateSchema: 'travel_atlas_private' }
  assert.equal(reviewDataApi(dataApi, context).decision, 'PASS')
  assert.equal(reviewDataApi({ ...dataApi, extraSearchPath: ['travel_atlas_private'] }, context).decision, 'BLOCK')
  cases.push('FORCE_RLS_DENIED','READER_AND_API_ACL','DATA_API_OBSERVATION_NEGATIVE')

  const drift = await readAtlasFixture(config, { expectedCatalog: '0'.repeat(64) })
  assert.deepEqual([drift.code,drift.roundTrips,drift.rollback], ['CATALOG_FINGERPRINT_DRIFT',4,'CONFIRMED'])
  let authorizations = 0
  const stopped = await readAtlasFixture(config, { authorize() {
    if (++authorizations > 5) throw Object.assign(new Error('fixture revoked'), { code: 'APPROVAL_REVOKED' })
  } })
  assert.equal(stopped.status, 'BLOCK')
  assert.equal(stopped.rollback, 'CONFIRMED')
  assert(stopped.roundTrips < 5)
  cases.push('CATALOG_DRIFT_ROLLBACK','REVOCATION_ROLLBACK')

  const initialCount = first.inventory.length
  await q('INSERT INTO public.travel_plans(id,_status,is_private,end_date) SELECT s,\'published\',false,\'2099-01-01\' FROM generate_series(3,' + (limits.logicalRows - initialCount + 2) + ') s')
  const full = await readAtlasFixture(config, { expectedCatalog: first.catalog })
  assert.equal(full.status, 'PASS', JSON.stringify(full))
  assert.equal(full.inventory.length, 768)
  await q("INSERT INTO public.travel_plans(id,_status) VALUES (9999,'published')")
  const overflow = await readAtlasFixture(config, { expectedCatalog: first.catalog })
  assert.deepEqual([overflow.status,overflow.code,overflow.rollback,overflow.inventory], ['BLOCK','INVENTORY_CAP_OR_SHAPE','CONFIRMED',undefined])
  cases.push('768_ROWS','769_STOPS_WITHOUT_PARTIAL_RESULT')
  await q("DELETE FROM public.travel_plans WHERE id=9999; UPDATE public.travel_plans_planning_sections SET anchor=repeat('x',170000)")
  const oversized = await readAtlasFixture(config, { expectedCatalog: first.catalog })
  assert.deepEqual([oversized.status,oversized.code,oversized.rollback,oversized.inventory],
    ['BLOCK','INVENTORY_CAP_OR_SHAPE','CONFIRMED',undefined])
  assert(oversized.inboundBytes < limits.responseByteCap)
  await q("UPDATE public.travel_plans_planning_sections SET anchor='fixed-anchor'")
  cases.push('PAYLOAD_BYTE_CAP_ROLLBACK')

  const blocker = new Client({ host: directory, port, database: 'postgres', user: 'fixture' })
  await blocker.connect()
  try {
    await blocker.query('BEGIN; LOCK TABLE public.travel_plans IN ACCESS EXCLUSIVE MODE')
    const timeout = await readAtlasFixture(config)
    assert.deepEqual([timeout.code,timeout.rollback], ['55P03','CONFIRMED'])
  } finally {
    await blocker.query('ROLLBACK')
    await blocker.end()
  }
  cases.push('LOCK_TIMEOUT_ROLLBACK')
  await q(`
    ALTER VIEW travel_atlas_private.inventory_v1 RENAME TO fixture_inventory;
    REVOKE SELECT ON travel_atlas_private.fixture_inventory FROM atlas_inventory_reader;
    CREATE FUNCTION travel_atlas_private.fixture_slow() RETURNS boolean
    LANGUAGE plpgsql VOLATILE AS $$ BEGIN PERFORM pg_sleep(6); RETURN true; END $$;
    CREATE VIEW travel_atlas_private.inventory_v1 WITH (security_barrier=true) AS
      SELECT * FROM travel_atlas_private.fixture_inventory WHERE travel_atlas_private.fixture_slow();
    GRANT SELECT ON travel_atlas_private.inventory_v1 TO atlas_inventory_reader;
  `)
  const statementTimeout = await readAtlasFixture(config)
  assert.deepEqual([statementTimeout.code,statementTimeout.rollback], ['57014','CONFIRMED'])
  cases.push('STATEMENT_TIMEOUT_ROLLBACK')
  await activate('2000-01-01T00:00:00Z')
  assert.equal((await readAtlasFixture(config)).rollback, 'NOT_STARTED')
  await activate(new Date(Date.now() + 20*60000).toISOString())
  await q('ALTER ROLE atlas_inventory_reader NOLOGIN PASSWORD NULL')
  assert.equal((await readAtlasFixture(config)).rollback, 'NOT_STARTED')
  await q('DROP SCHEMA travel_atlas_private CASCADE; DROP ROLE atlas_inventory_reader')
  assert.equal((await q("SELECT count(*)::int AS n FROM pg_roles WHERE rolname='atlas_inventory_reader'")).rows[0].n,0)
  cases.push('SCRAM_EXPIRY','NOLOGIN_REVOCATION','SCHEMA_AND_ROLE_CLEANUP')
  console.log(JSON.stringify({ status: 'PASS', cases, binding: first.binding, catalogSha256: first.catalog,
    rowsAtCap: full.inventory.length, wireBytesAtCap: full.inboundBytes, firstRollback: first.rollback, productionConnections: 0 }))
} finally {
  await fixture.end()
}
