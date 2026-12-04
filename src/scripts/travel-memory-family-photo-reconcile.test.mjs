import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { familyPhotoObjectKey, familyPhotoVariants } from '../payload/family-media.ts'
import { exactFamilyMediaSelect, exactFamilyMediaVisibilitySelect, observeFamilyMedia, readFamilyMediaSnapshot, verifyFamilyMediaVisibility } from './travel-memory-family-media-read.mjs'
import { observeFamilyPhotoObjects } from './travel-memory-family-photo-object-read.mjs'
import { buildFamilyPhotoCreateReview, familyPhotoObservationBinding, reconcileFamilyPhotos, reconcileFamilyPhotoSnapshots } from './travel-memory-family-photo-reconcile.mjs'
import { sha256 } from './travel-memory-review.mjs'

function fixture(size = 1) {
  const scope = { slug: 'fixture-family', locale: 'zh-TW', environment: 'production',
    accountId: 'a'.repeat(32), bucket: 'fixture-family-bucket',
    target: { projectRef: 'p'.repeat(20), database: 'postgres', schema: 'public' } }
  const assets = Array.from({ length: size }, (_, index) => ({
    assetId: 'sha256:' + (index + 1).toString(16).padStart(64, '0'),
    filename: 'fixture.jpeg', files: ['fixture.jpeg'], byteSize: 100,
    mimeType: 'image/jpeg', width: 100, height: 100, provenance: 'local-file', locators: [],
  }))
  const entries = assets.map(asset => ({
    assetId: asset.assetId, altTextSha256: 'b'.repeat(64),
    objects: familyPhotoVariants.map((variant, index) => ({
      key: familyPhotoObjectKey(asset.assetId.slice(7), variant), variant,
      bytes: index === 0 ? 100 : 50, sha256: index === 0 ? asset.assetId.slice(7) : 'c'.repeat(64),
      mimeType: 'image/jpeg',
    })),
  }))
  const prepared = { slug: scope.slug, assets: size, entries,
    objectCount: size * 4, originalBytes: size * 100, derivativeBytes: size * 150 }
  const absent = { state: 'ABSENT_CONFIRMED' }
  const observations = { scope: structuredClone(scope), entries: entries.map(entry => ({
    assetId: entry.assetId, media: { ...absent }, objects: entry.objects.map(object => ({ key: object.key, ...absent })),
  })) }
  return { scope, prepared, registry: { version: 1, travelSlug: scope.slug, assets }, observations }
}

test('only explicit absence makes the full 842-asset candidate eligible for create review', () => {
  const input = fixture(842)
  const ready = reconcileFamilyPhotos(input)
  assert.deepEqual([ready.status, ready.assets, ready.objectCount, ready.totalBytes, ready.counts.REVIEW_CREATE],
    ['READY_FOR_REVIEW', 842, 3368, 210500, 842])

  input.observations.entries[0].objects.pop()
  input.observations.entries.pop()
  const incomplete = reconcileFamilyPhotos(input)
  assert.deepEqual([incomplete.status, incomplete.counts.UNKNOWN], ['BLOCK', 2])
  assert.equal(reconcileFamilyPhotos({ ...input, observations: null }).counts.UNKNOWN, 842)
})

test('per-photo reuse requires the exact unowned family row and complete byte readback', () => {
  const input = fixture()
  const [entry] = input.prepared.entries
  const [seen] = input.observations.entries
  seen.media = { state: 'FOUND', id: 123, familyAssetKey: entry.assetId.slice(7), ownerId: null,
    sourcePath: null, publicStorage: false, type: 'photo', mimeType: 'image/jpeg',
    bytes: 100, altTextSha256: entry.altTextSha256 }
  seen.objects = entry.objects.map(object => ({ ...object, state: 'FOUND' }))
  assert.equal(reconcileFamilyPhotos(input).rows[0].decision, 'REUSE_MEDIA')
  seen.media.ownerId = 99
  assert.equal(reconcileFamilyPhotos(input).rows[0].decision, 'BLOCK_CONFLICT')
  seen.media.ownerId = null
  delete seen.objects[0].sha256
  assert.equal(reconcileFamilyPhotos(input).rows[0].decision, 'UNKNOWN')
  seen.objects[0].sha256 = 'd'.repeat(64)
  assert.equal(reconcileFamilyPhotos(input).rows[0].decision, 'BLOCK_CONFLICT')
})

test('partial assets go to recovery review and out-of-scope identities never match', () => {
  const input = fixture()
  const [entry] = input.prepared.entries
  const [seen] = input.observations.entries
  seen.objects[0] = { ...entry.objects[0], state: 'FOUND' }
  assert.equal(reconcileFamilyPhotos(input).rows[0].decision, 'REVIEW_RECOVERY')
  seen.objects.push(seen.objects[0])
  assert.throws(() => reconcileFamilyPhotos(input), /duplicate identity/)
  seen.objects.pop()
  seen.objects[0].key = 'elsewhere.jpeg'
  assert.throws(() => reconcileFamilyPhotos(input), /unexpected or duplicate identity/)
  input.observations.scope.bucket = 'wrong-bucket'
  assert.throws(() => reconcileFamilyPhotos(input), /scope drift/)
})

test('the exact Media reader observes 842 IDs in nine bounded queries', async () => {
  const { scope, prepared } = fixture(842)
  const batchSizes = []
  const result = await observeFamilyMedia({
    entries: prepared.entries, slug: scope.slug, locale: scope.locale, guard() {},
    verifyVisibility: async () => true,
    async query(text, [keys, aliases, locale]) {
      assert.equal(text, exactFamilyMediaSelect)
      assert.equal(locale, scope.locale)
      batchSizes.push(keys.length)
      assert.deepEqual(aliases, Array(keys.length).fill(null))
      return { rows: keys.map(key => ({ requested_key: key, id: null })) }
    },
  })
  assert.deepEqual(batchSizes, [100, 100, 100, 100, 100, 100, 100, 100, 42])
  assert.equal(result.length, 842)
  assert(result.every(item => item.media.state === 'ABSENT_CONFIRMED'))
})

test('the Media visibility gate rejects a filtered, writable or wrong-role session', async () => {
  const bound = { database: 'fixture', loginRole: 'reader', effectiveRole: 'reader' }
  const row = { database_name: 'fixture', login_role: 'reader', effective_role: 'reader',
    read_only: 'on', isolation: 'repeatable read', complete_visibility: true }
  const verify = actual => verifyFamilyMediaVisibility({ ...bound, async query(text, values) {
    assert.equal(text, exactFamilyMediaVisibilitySelect)
    assert.deepEqual(values, [])
    return { rows: [actual] }
  } })
  assert.equal(await verify(row), true)
  for (const drift of [{ complete_visibility: false }, { read_only: 'off' },
    { isolation: 'read committed' }, { effective_role: 'unexpected' }]) {
    await assert.rejects(verify({ ...row, ...drift }), /visibility unproven/)
  }
})

test('the bounded Media session admits only the bound roster and requires wire-confirmed rollback', async () => {
  const input = fixture(842)
  const reader = { database: 'postgres', loginRole: 'reader', effectiveRole: 'reader' }
  const binding = familyPhotoObservationBinding(input)
  const raw = { cap: 256 * 1024, destroy() {} }
  const sent = []
  class Client extends EventEmitter {
    connection = Object.assign(new EventEmitter(), { stream: raw })
    async connect() { sent.push('CONNECT') }
    async end() {}
    async query({ text, values }) {
      sent.push(text)
      const command = text === exactFamilyMediaSelect ? 'SELECT' : text.trim().split(' ')[0]
      const rows = text === exactFamilyMediaVisibilitySelect ?
        [{ database_name: 'postgres', login_role: 'reader', effective_role: 'reader',
          read_only: 'on', isolation: 'repeatable read', complete_visibility: true }] :
        text === exactFamilyMediaSelect ? values[0].map(requested_key => ({ requested_key, id: null })) : []
      for (const row of rows) this.connection.emit('message', { name: 'dataRow', length: 85, row })
      this.connection.emit('message', { name: 'commandComplete', text: command, length: 10 })
      this.connection.emit('message', { name: 'readyForQuery',
        status: command === 'ROLLBACK' ? this.rollbackState : 'T', length: 5 })
      return { command, rows }
    }
  }
  const run = (rollbackState, extra = {}) => readFamilyMediaSnapshot({ ...input, binding, reader, raw, Client,
    client: Object.assign(new Client(), { rollbackState }), authorize() {}, verifyPeer: () => true, ...extra })
  const drift = await run('I', { binding: { ...binding, registrySha256: '0'.repeat(64) } })
  assert.equal(drift.status, 'BLOCK')
  assert.deepEqual(drift.diagnostic, { step: 'admission', reason: 'CHECK_FAILED' })
  assert.deepEqual(sent, [])
  const accepted = await run('I')
  assert.equal(accepted.status, 'PASS')
  assert.equal(accepted.rollback, 'CONFIRMED')
  assert.equal(accepted.counters.queries, 15)
  assert.equal(accepted.entries.length, 842)
  assert.equal(sent.filter(text => text === exactFamilyMediaSelect).length, 9)
  const protectedRun = await run('I', { observeProtected: async query => {
    await query('SELECT 1', [])
    return { originId: 1, protectedSha256: 'a'.repeat(64) }
  } })
  assert.equal(protectedRun.status, 'PASS')
  assert.equal(protectedRun.rollback, 'CONFIRMED')
  assert.equal(protectedRun.counters.queries, 16)
  assert.equal(protectedRun.entries.length, 842)
  assert.deepEqual(protectedRun.protectedState, { originId: 1, protectedSha256: 'a'.repeat(64) })
  const unknown = await run('T')
  assert.equal(unknown.status, 'UNKNOWN')
  assert.equal(unknown.entries, undefined)
  assert.equal(unknown.diagnostic.step, 'rollback')
  const rejected = await run('I', { verifyPeer() {
    throw new assert.AssertionError({ message: 'private TLS details' })
  } })
  assert.equal(rejected.status, 'BLOCK')
  assert.deepEqual(rejected.diagnostic, { step: 'tls', reason: 'CHECK_FAILED' })
  assert.equal(rejected.counters.roundTrips, 0)
  assert(!JSON.stringify(rejected).includes('private'))
})

test('Media visibility denial and incomplete result coverage never produce absence', async () => {
  const { scope, prepared } = fixture()
  let calls = 0
  const options = { entries: prepared.entries, slug: scope.slug, locale: scope.locale,
    guard() {}, async query() { calls++; return { rows: [] } } }
  await assert.rejects(observeFamilyMedia({ ...options, verifyVisibility: async () => false }), /visibility unproven/)
  assert.equal(calls, 0)
  await assert.rejects(observeFamilyMedia({ ...options, verifyVisibility: async () => true }), /missing Media coverage/)
  assert.equal(calls, 1)
})

test('SQL and R2 observations join only after both receipts bind the same approved roster', async () => {
  const { scope, prepared, registry } = fixture(2)
  const input = { scope, prepared, registry }
  const binding = familyPhotoObservationBinding(input)
  const mediaRows = await observeFamilyMedia({ entries: prepared.entries, slug: scope.slug, locale: scope.locale,
    guard() {}, verifyVisibility: async () => true,
    async query(text, [keys]) {
      assert.equal(text, exactFamilyMediaSelect)
      return { rows: keys.map(key => ({ requested_key: key, id: null })) }
    },
  })
  const objectRows = new Map(prepared.entries.map(({ assetId }) => [assetId, { assetId, objects: [] }]))
  await observeFamilyPhotoObjects({ entries: prepared.entries, bucket: scope.bucket, guard() {},
    signal: AbortSignal.timeout(1000),
    storage: { config: { maxAttempts: async () => 1 }, async send() {
      throw Object.assign(new Error('fixture'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } })
    } },
    saveObservation: async (assetId, row) => { objectRows.get(assetId).objects.push(row) },
  })

  const mediaSnapshot = { binding, status: 'PASS', rollback: 'CONFIRMED', entries: mediaRows }
  const objectSnapshot = { binding, status: 'PASS', entries: [...objectRows.values()] }
  const result = reconcileFamilyPhotoSnapshots({ ...input, mediaSnapshot, objectSnapshot })
  assert.equal(result.status, 'READY_FOR_REVIEW')
  assert.equal(result.counts.REVIEW_CREATE, 2)
  assert.match(result.evidence.mediaSnapshotSha256, /^[a-f0-9]{64}$/)
  assert.match(result.evidence.objectSnapshotSha256, /^[a-f0-9]{64}$/)

  const failedMedia = { ...mediaSnapshot, rollback: 'UNKNOWN' }
  assert.throws(() => reconcileFamilyPhotoSnapshots({ ...input, mediaSnapshot: failedMedia, objectSnapshot }), /confirmed rollback/)
  const driftedScope = { ...binding, scope: { ...scope, bucket: 'other-bucket' } }
  assert.throws(() => reconcileFamilyPhotoSnapshots({ ...input, mediaSnapshot, objectSnapshot: {
    ...objectSnapshot, binding: driftedScope,
  } }), /R2 snapshot binding drift/)
  const incomplete = { ...objectSnapshot, entries: objectSnapshot.entries.slice(1) }
  const blocked = reconcileFamilyPhotoSnapshots({ ...input, mediaSnapshot, objectSnapshot: incomplete })
  assert.equal(blocked.status, 'BLOCK')
  assert.equal(blocked.counts.UNKNOWN, 1)
})

test('media approval preview uses reviewed text, retains verified reuses, and excludes any unresolved recovery', () => {
  const { scope, prepared, registry, observations } = fixture(2)
  const altText = 'Synthetic reviewed text'
  for (const entry of prepared.entries) entry.altTextSha256 = sha256(altText)
  const sourceMarkdown = ['---', 'sourceVersion: 2', 'locale: zh-TW', 'title: Review fixture', `slug: ${scope.slug}`,
    'startDate: "2026-11-20"', 'endDate: "2026-11-20"', 'isPrivate: true', 'originPlan: fixture-plan',
    '---', '', ...prepared.entries.flatMap(({ assetId }) =>
      ['```memory-media', `assetId: ${assetId}`, 'type: photo', `altText: ${altText}`, '```', '']),
  ].join('\n')
  const binding = familyPhotoObservationBinding({ scope, prepared, registry })
  const existing = prepared.entries[1]
  observations.entries[1].media = { state: 'FOUND', id: 37, familyAssetKey: existing.assetId.slice(7), ownerId: null,
    sourcePath: null, publicStorage: false, type: 'photo', mimeType: 'image/jpeg',
    bytes: 100, altTextSha256: sha256(altText) }
  observations.entries[1].objects = existing.objects.map(object => ({ ...object, state: 'FOUND' }))
  const target = [scope.target.projectRef, scope.target.database, scope.target.schema].join('/')
  const input = { scope, prepared, registry, sourceMarkdown, sourceSha256: sha256(sourceMarkdown),
    current: { status: 'PASS', rollback: 'CONFIRMED', slug: scope.slug, locale: scope.locale, target,
      ownerCount: 0, versionCount: 0, originPlanSlug: 'fixture-plan', originPlanId: 42, receiptSha256: 'a'.repeat(64) },
    mediaSnapshot: { binding, status: 'PASS', rollback: 'CONFIRMED', entries: observations.entries },
    objectSnapshot: { binding, status: 'PASS', entries: observations.entries } }
  const output = buildFamilyPhotoCreateReview(input)
  assert.equal(output.status, 'READY_FOR_REVIEW')
  assert.deepEqual(output.limits, { mediaCreates: 1, storagePuts: 4, uploadBytes: 250 })
  assert.deepEqual(output.reuses, [{ assetId: existing.assetId, mediaId: 37 }])
  assert.deepEqual(output.writerScope, {
    accountId: scope.accountId,
    bucket: scope.bucket,
    actions: ['PutObject'],
    objectPaths: prepared.entries[0].objects.map(object => object.key),
  })
  assert.equal(output.plan.target, target)
  assert.equal(output.plan.entries.length, 1)
  assert.equal(output.plan.entries[0].altText, altText)
  assert.equal(output.plan.evidence.sourceSha256, input.sourceSha256)
  assert.throws(() => buildFamilyPhotoCreateReview({ ...input, current: { ...input.current, versionCount: 1 } }), /Current new-owner/)
  assert.throws(() => buildFamilyPhotoCreateReview({ ...input, sourceMarkdown: sourceMarkdown.replace(altText, 'Drift') }), /Source SHA/)
  const edited = sourceMarkdown.replace(altText, 'Drift')
  assert.throws(() => buildFamilyPhotoCreateReview({ ...input, sourceMarkdown: edited, sourceSha256: sha256(edited) }), /altText SHA/)
  observations.entries[0].objects[0] = { ...prepared.entries[0].objects[0], state: 'FOUND' }
  const blocked = buildFamilyPhotoCreateReview(input)
  assert.equal(blocked.status, 'BLOCK')
  assert.equal(blocked.plan, null)
  assert.equal(blocked.writerScope, null)
  assert.equal(blocked.counts.REVIEW_RECOVERY, 1)
})

test('Media bigint byte counts are converted only when exact and bounded', async () => {
  const { scope, prepared } = fixture()
  const assetId = prepared.entries[0].assetId
  const key = assetId.slice(7)
  const row = { requested_key: key, id: 19, family_key_matches: true, alias_matches: true,
    type: 'photo', mime_type: 'image/jpeg', bytes: '100', alt_text_sha: 'b'.repeat(64),
    public_storage: false, has_owner: false }
  const observe = value => observeFamilyMedia({ entries: [{ assetId }], slug: scope.slug, locale: scope.locale,
    guard() {}, verifyVisibility: async () => true, query: async () => ({ rows: [{ ...row, bytes: value }] }) })
  assert.equal((await observe('100'))[0].media.bytes, 100)
  for (const value of ['100.0', '-1', '01', '9007199254740993', '33554433', null]) {
    assert.equal((await observe(value))[0].media.state, 'CONFLICT')
  }
})
