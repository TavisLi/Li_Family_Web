import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { chmod, lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { atlasMetadataBinding } from './run-atlas-inventory.mjs'
import { assessMetadataCatalog, claimMetadataAttempt, metadataAdmission, metadataAction, metadataLimits,
  metadataProject, metadataRole, metadataSqlFile, metadataSqlSha256, metadataTarget } from './atlas-metadata-admission.mjs'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const ca = Buffer.from('synthetic only, never a real CA')
const ref = 'synthetic-only evidence reference'
const stamp = time => new Date(time).toISOString()
const fixedNow = Date.UTC(2026, 11, 25, 3)
const binding = await atlasMetadataBinding()
const destination = '/tmp/synthetic-metadata/receipt.json'
const offlineGuard = fileURLToPath(new URL('./fixtures/issue134-offline-guard.mjs', import.meta.url))
const entry = fileURLToPath(new URL('./run-atlas-inventory.mjs', import.meta.url))

function packets(now = fixedNow, receiptPath = destination) {
  const plan = { target: metadataTarget, role: metadataRole, sqlPath: metadataSqlFile, sqlSha256: metadataSqlSha256,
    poolerHostname: 'fixture.pooler.supabase.com', limits: { ...metadataLimits }, binding: structuredClone(binding), caSha256: sha(ca), receiptPath,
    dataApi: { project: metadataProject, capturedAt: stamp(now - 5000), enabled: false,
      exposedSchemas: ['public'], extraSearchPath: ['public'], sourceRef: ref, sourceSha256: 'a'.repeat(64) },
    roleEvidence: { status: 'PASS', target: metadataTarget, role: metadataRole, capturedAt: stamp(now - 5000),
      validUntil: stamp(now + 600000), sourceRef: ref, sourceSha256: 'b'.repeat(64),
      applicationColumnSelect: ['public.payload_migrations.name', 'public.payload_migrations.batch'],
      publicAndIndirectGrantsReviewed: true, otherApplicationAccess: false, privilegedApplicationFunctionAccess: false,
      noMemberships: true, loginOnlyNonElevatedRole: true, markerVisibility: 'COMPLETE_FOR_TWO_MARKERS' } }
  const approval = { target: metadataTarget, role: metadataRole, action: metadataAction, sqlSha256: metadataSqlSha256,
    validFrom: stamp(now - 1000), validUntil: stamp(now + 600000), attempts: 1, revoked: false, humanDecision: ref }
  return { plan, approval }
}
function signed({ plan, approval }) {
  const planBytes = Buffer.from(JSON.stringify(plan))
  const approvalBytes = Buffer.from(JSON.stringify({ ...approval, planSha256: sha(planBytes) }))
  return { planBytes, approvalBytes, approvedSha: sha(approvalBytes) }
}
function admit(packet = packets(), options = {}) {
  return metadataAdmission({ ...signed(packet), ca, destination: packet.plan.receiptPath, binding, now: () => fixedNow, ...options })
}

test('metadata exact SQL binding and isolated approval, recheck expiry', () => {
  assert.equal(binding.files[metadataSqlFile], metadataSqlSha256)
  const packet = packets()
  let time = fixedNow
  const result = admit(packet, { now: () => time })
  assert.equal(result.roleValidUntil, fixedNow + 600000)
  time += 600000
  assert.throws(result.authorize, { code: 'APPROVAL_SCOPE_OR_EXPIRY' })
})

test('reject approval drift, alternate purpose, role, scope, retries, invalid window', () => {
  assert.throws(() => admit(packets(), { approvedSha: 'a'.repeat(64) }), { code: 'APPROVAL_DRIFT' })
  for (const bad of [ { role: 'atlas_inventory_reader' }, { action: 'production-read' }, { target: 'other' },
    { sqlSha256: '0'.repeat(64) }, { attempts: 2 }, { revoked: true }, { humanDecision: '' },
    { validFrom: stamp(fixedNow + 1000) }, { validUntil: stamp(fixedNow + 25000) },
    { validUntil: stamp(fixedNow + 1800001) } ]) {
    const packet = packets()
    Object.assign(packet.approval, bad)
    assert.throws(() => admit(packet), { code: 'APPROVAL_SCOPE_OR_EXPIRY' })
  }
  const packet = packets()
  packet.plan.limits.roundTripBudget = 7
  assert.throws(() => admit(packet), { code: 'METADATA_SCOPE_OR_LIMITS' })
})

test('reject unapproved SQL, CA, binding, receipt path and evidence', () => {
  for (const bad of [{ sqlPath: 'src/scripts/fixtures/atlas-metadata-low-cap.sql' },
    { sqlSha256: '0'.repeat(64) }, { poolerHostname: 'example.invalid' }, { caSha256: '0'.repeat(64) }, { target: 'other' }, { role: 'postgres' }]) {
    const p = packets(); Object.assign(p.plan, bad)
    assert.throws(() => admit(p), { code: 'METADATA_SCOPE_OR_LIMITS' })
  }
  const p = packets(); p.plan.binding.files[metadataSqlFile] = '0'.repeat(64)
  assert.throws(() => admit(p), { code: 'BUNDLE_DRIFT' })
  assert.throws(() => admit(packets(), { destination: destination + '.other' }), { code: 'RECEIPT_SCOPE_DRIFT' })
  for (const bad of [{ exposedSchemas: null }, { extraSearchPath: ['travel_atlas_private'] }, { sourceSha256: '' }]) {
    const p = packets(); Object.assign(p.plan.dataApi, bad)
    assert.throws(() => admit(p), { code: 'DATA_API_EVIDENCE_UNVERIFIED' })
  }
  const stale = packets(); stale.plan.dataApi.capturedAt = stamp(fixedNow - 86400001)
  assert.throws(() => admit(stale), { code: 'DATA_API_EVIDENCE_STALE' })
})

test('reject missing, stale, expired or overbroad effective role proof before handoff', () => {
  for (const bad of [{ capturedAt: stamp(fixedNow - 1800001) }, { validUntil: stamp(fixedNow + 25000) },
    { capturedAt: stamp(fixedNow + 1000) }, { validUntil: stamp(fixedNow + 1800000) }]) {
    const p = packets(); Object.assign(p.plan.roleEvidence, bad)
    assert.throws(() => admit(p), { code: 'ROLE_EVIDENCE_STALE_OR_EXPIRED' })
  }
  for (const bad of [{ status: 'UNKNOWN' }, { role: 'postgres' }, { target: 'other' }, { otherApplicationAccess: true },
    { publicAndIndirectGrantsReviewed: false }, { privilegedApplicationFunctionAccess: true },
    { applicationColumnSelect: ['public.payload_migrations.*'] }, { markerVisibility: 'UNKNOWN' },
    { noMemberships: false }, { loginOnlyNonElevatedRole: false }, { sourceSha256: null }]) {
    const p = packets(); Object.assign(p.plan.roleEvidence, bad)
    assert.throws(() => admit(p), { code: 'MINIMUM_ROLE_EVIDENCE_UNVERIFIED' })
  }
  const missing = packets(); delete missing.plan.roleEvidence
  assert.throws(() => admit(missing), { code: 'ROLE_EVIDENCE_STALE_OR_EXPIRED' })
})

test('one-attempt marker is exclusive and rejects non-private or occupied destinations', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'atlas-meta-admission-')))
  try {
    const dst = join(dir, 'receipt.json')
    await chmod(dir, 0o755)
    await assert.rejects(claimMetadataAttempt(dst, 'a'.repeat(64)), { code: 'RECEIPT_DIRECTORY_NOT_PRIVATE' })
    await chmod(dir, 0o700)
    await writeFile(dst, 'existing', { mode: 0o600 })
    await assert.rejects(claimMetadataAttempt(dst, 'a'.repeat(64)), { code: 'ATTEMPT_ALREADY_USED_OR_RECEIPT_EXISTS' })
    const other = join(dir, 'fresh.json')
    const claimed = await Promise.allSettled([claimMetadataAttempt(other, 'a'.repeat(64)), claimMetadataAttempt(other, 'a'.repeat(64))])
    assert.equal(claimed.filter(x => x.status === 'fulfilled').length, 1)
    assert.equal((await lstat(other + '.attempt')).mode & 0o777, 0o600)
    assert.equal(await readFile(other + '.attempt', 'utf8'), 'a'.repeat(64) + '\n')
    await assert.rejects(claimMetadataAttempt(other, 'a'.repeat(64)), { code: 'ATTEMPT_ALREADY_USED_OR_RECEIPT_EXISTS' })
  } finally { await rm(dir, { recursive: true, force: true }) }
})

const sql = await readFile(new URL('./atlas-metadata-read.sql', import.meta.url), 'utf8')
function catalogFixture() {
  const nameList = sql.split('FROM pg_catalog.unnest(ARRAY[')[1].split(']) AS x(name)')[0]
  const relations = [...nameList.matchAll(/'([^']+)'/g)].map((match, index) => ({ name: match[1], oid: index + 1,
    owner: 'synthetic_owner', relkind: 'r', relrowsecurity: true, relforcerowsecurity: false, policy_count: '1', catalog_sha256: 'a'.repeat(64) }))
  return { relations, collision: [{ schema_count: '0', reader_count: '0', view_count: '0' }],
    markers: ['20261031_052622_issue180_optional_geo', '20261208_110105_photo_coordinates'].map(name =>
      ({ name, marker_count: '1', min_batch: 2, max_batch: 2 })) }
}
test('precheck rejects missing relations, differing owners, FORCE RLS, collisions and missing migration markers', () => {
  assert.equal(assessMetadataCatalog(catalogFixture()).status, 'PASS')
  assert.equal(assessMetadataCatalog(catalogFixture()).formalInventoryReadiness, 'UNKNOWN')
  for (const [change, code] of [
    [c => c.relations.pop(), 'METADATA_RELATION_SET'],
    [c => { c.relations[0].oid = null }, 'METADATA_RELATION_OWNER_OR_RLS'],
    [c => { c.relations[0].policy_count = null }, 'METADATA_RELATION_OWNER_OR_RLS'],
    [c => { c.relations[0].relforcerowsecurity = true }, 'METADATA_RELATION_OWNER_OR_RLS'],
    [c => { c.relations[1].owner = 'another' }, 'METADATA_RELATION_OWNER_OR_RLS'],
    [c => { c.collision[0].schema_count = '1' }, 'INVENTORY_NAME_COLLISION_OR_UNKNOWN'],
    [c => { c.markers[0].marker_count = '0' }, 'METADATA_MARKER_UNVERIFIED'],
    [c => { c.markers[1].min_batch = null }, 'METADATA_MARKER_UNVERIFIED'],
  ]) {
    const candidate = catalogFixture(); change(candidate)
    assert.deepEqual(assessMetadataCatalog(candidate), { status: 'BLOCK', code, formalInventoryReadiness: 'UNKNOWN' })
  }
})

test('actual PostgreSQL numeric migration batches preserve canonical safe-integer strings', () => {
  const c = catalogFixture(); c.markers.forEach(m => { m.min_batch = '2'; m.max_batch = '2' })
  assert.equal(assessMetadataCatalog(c).status, 'PASS')
  for (const value of ['2.5', '2.0', '2e0', '02', '-1', '', '9007199254740992', null, -1, 2.5]) {
    const bad = catalogFixture(); bad.markers[0].min_batch = value; bad.markers[0].max_batch = value
    assert.equal(assessMetadataCatalog(bad).code, 'METADATA_MARKER_UNVERIFIED')
  }
  const mismatch = catalogFixture(); mismatch.markers[0].min_batch = '2'; mismatch.markers[0].max_batch = '3'
  assert.equal(assessMetadataCatalog(mismatch).code, 'METADATA_MARKER_UNVERIFIED')
  const duplicate = catalogFixture(); duplicate.markers[0].marker_count = '2'
  assert.equal(assessMetadataCatalog(duplicate).code, 'METADATA_MARKER_UNVERIFIED')
})

test('real CLI refuses incomplete admission, unavailable handoff and invalid endpoint offline', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'atlas-meta-entry-')))
  try {
    const receipt = join(dir, 'receipt.json')
    const planFile = join(dir, 'plan.json'), approvalFile = join(dir, 'approval.json'), caFile = join(dir, 'ca.pem')
    await writeFile(caFile, ca)
    async function run(packet, uri) {
      const { planBytes, approvalBytes, approvedSha } = signed(packet)
      await writeFile(planFile, planBytes); await writeFile(approvalFile, approvalBytes)
      const child = spawnSync(process.execPath, ['--import', offlineGuard, entry, '--metadata-production',
        planFile, approvalFile, approvedSha, caFile, receipt], { encoding: 'utf8',
        env: uri == null ? {} : { ATLAS_METADATA_READER_URI: uri } })
      assert.equal(child.status, 1)
      assert.equal(child.stdout, '')
      await assert.rejects(lstat(receipt + '.attempt'), { code: 'ENOENT' })
      return JSON.parse(child.stderr)
    }
    const invalid = packets(Date.now(), receipt); invalid.plan.roleEvidence.otherApplicationAccess = true
    assert.deepEqual(await run(invalid), { status: 'BLOCK', code: 'MINIMUM_ROLE_EVIDENCE_UNVERIFIED' })
    assert.deepEqual(await run(packets(Date.now(), receipt)), { status: 'BLOCK', code: 'METADATA_READER_HANDOFF_MISSING' })
    assert.deepEqual(await run(packets(Date.now(), receipt), 'postgresql://synthetic:synthetic@example.invalid:5432/postgres?sslmode=verify-full'),
      { status: 'BLOCK', code: 'SELECT_URI_IDENTITY_INVALID' })
    for (const endpoint of [
      'atlas_metadata_reader.' + metadataProject + ':synthetic@other.pooler.supabase.com:5432',
      'atlas_inventory_reader.' + metadataProject + ':synthetic@fixture.pooler.supabase.com:5432',
      'atlas_metadata_reader.' + metadataProject + ':synthetic@fixture.pooler.supabase.com:6543',
    ]) assert.deepEqual(await run(packets(Date.now(), receipt), 'postgresql://' + endpoint + '/postgres?sslmode=verify-full'),
      { status: 'BLOCK', code: 'METADATA_READER_ENDPOINT_SCOPE' })
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('precheck accepts canonical PostgreSQL JSONB oid strings without rewriting receipt values', () => {
  const catalog = catalogFixture()
  catalog.relations.forEach(row => { row.oid = String(row.oid) })
  catalog.relations[0].oid = '4294967295'
  const before = structuredClone(catalog)
  assert.deepEqual(assessMetadataCatalog(catalog), {
    status: 'PASS', code: 'METADATA_PRECHECK_VERIFIED', formalInventoryReadiness: 'UNKNOWN',
  })
  assert.deepEqual(catalog, before)
  catalog.relations[0].oid = 4294967295
  assert.equal(assessMetadataCatalog(catalog).status, 'PASS')
})

test('precheck rejects noncanonical or out-of-range PostgreSQL OIDs', () => {
  for (const oid of [null, undefined, false, true, {}, [], 0, -1, 1.5, NaN, Infinity,
    4294967296, '', '0', '-1', '+1', '01', '1.0', '1e1', ' 1', '1 ', '1\n', '4294967296', '99999999999999999999']) {
    const catalog = catalogFixture()
    catalog.relations[0].oid = oid
    assert.deepEqual(assessMetadataCatalog(catalog), {
      status: 'BLOCK', code: 'METADATA_RELATION_OWNER_OR_RLS', formalInventoryReadiness: 'UNKNOWN',
    }, String(oid))
  }
})
