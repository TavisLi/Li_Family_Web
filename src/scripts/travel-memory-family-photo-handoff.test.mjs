import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { familyPhotoProtectedObserver, familyPhotoPreservationReadback } from './travel-memory-family-photo-preservation.mjs'
import { familyPhotoObjectKey, familyPhotoVariants } from '../payload/family-media.ts'
import { bindFamilyPhotoProductionContext, readFamilyPhotoKeychain } from './travel-memory-family-photo-production-context.mjs'
import { handoffScopeFingerprint } from './family-photo-keychain-scope.mjs'

const hash = value => createHash('sha256').update(value).digest('hex')

test('Keychain handoff is fixed to the role service, checks the digest and clears the read buffer', async () => {
  const session = 'synthetic.header.value'
  const stdout = Buffer.from(JSON.stringify({ session }))
  const options = { kind: 'family', caseId: 'TA-MEM-REAL-001', account: 'tien-hsinglee', digest: hash(session), signal: new AbortController().signal,
    async read(file, args, options) {
      assert.equal(file, '/usr/bin/security')
      assert.deepEqual(args, ['find-generic-password', '-a', 'tien-hsinglee', '-s', 'TA-MEM-REAL-001:payload-family', '-w',
      path.join(homedir(), 'Library/Keychains/login.keychain-db')])
      assert.equal(options.maxBuffer, 8192)
      return { stdout }
    },
  }
  assert.deepEqual(await readFamilyPhotoKeychain(options), { session })
  assert(stdout.every(byte => byte === 0))
  const mismatched = Buffer.from(JSON.stringify({ session }))
  await assert.rejects(readFamilyPhotoKeychain({ ...options, digest: hash('other'), read: async () => ({ stdout: mismatched }) }),
    /scoped Keychain handoff failed/)
  assert(mismatched.every(byte => byte === 0))
  await assert.rejects(readFamilyPhotoKeychain({ ...options, async read() {
    throw Object.assign(new Error('fixture timeout'), { killed: true })
  } }), { keychainStage: 'family', keychainResult: 'TIMEOUT' })
})

test('R2 reads require the exact bound helper and never fall back to security', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'family-photo-helper-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'helper')
  await writeFile(file, 'fixture helper')
  const value = { accessKeyId: 'a'.repeat(32), secretAccessKey: 'b'.repeat(64) }
  let calls = 0
  const scope = { caseId: 'SYNTHETIC-A', accountId: '1'.repeat(32), bucket: 'fixture-a-bucket', keychainAccount: 'fixture-user' }
  assert.notEqual(handoffScopeFingerprint(scope), handoffScopeFingerprint({ ...scope, bucket: 'fixture-b-bucket' }))
  assert.notEqual(handoffScopeFingerprint(scope), handoffScopeFingerprint({ ...scope, accountId: '2'.repeat(32) }))
  const options = { kind: 'reader', caseId: scope.caseId, account: scope.keychainAccount, digest: hash(value.accessKeyId),
    signal: new AbortController().signal, helper: { path: file, sha256: hash('fixture helper'), scope }, expectedScope: scope,
    async read(command, args) {
      calls++
      assert.equal(command, file)
      assert.deepEqual(args, ['read', 'reader', scope.caseId, scope.keychainAccount, handoffScopeFingerprint(scope)])
      return { stdout: Buffer.from(JSON.stringify(value)) }
    } }
  assert.deepEqual(await readFamilyPhotoKeychain(options), value)
  await assert.rejects(readFamilyPhotoKeychain({ ...options, caseId: 'SYNTHETIC-B' }), /scoped Keychain handoff failed/)
  await assert.rejects(readFamilyPhotoKeychain({ ...options, expectedScope: { ...scope, bucket: 'fixture-b-bucket' } }), /scoped Keychain handoff failed/)
  await assert.rejects(readFamilyPhotoKeychain({ ...options, helper: undefined }), /scoped Keychain handoff failed/)
  await writeFile(file, 'changed')
  await assert.rejects(readFamilyPhotoKeychain(options), /scoped Keychain handoff failed/)
  assert.equal(calls, 1)
})

test('protected snapshots reject ownership or visibility drift and unapproved exclude ids', async () => {
  const result = { visible: true, no_owner: true, no_version: true, origin_id: 9, added_locales_clean: true,
    protected: ['_travel_memories_v', '_travel_plans_v', 'media', 'media_locales', 'media_rels', 'travel_memories', 'travel_plans']
      .map(name => ({ name, count: 0, digest: hash('') })) }
  const options = { slug: 'fixture-memory', originSlug: 'fixture-plan', originId: 9 }
  const observe = familyPhotoProtectedObserver(options)
  const snapshot = await observe(async (text, values) => {
    assert.deepEqual(values, ['fixture-memory', 'fixture-plan', []])
    assert.match(text, /row_security_active/)
    return { rows: [result] }
  })
  assert.equal(snapshot.originId, 9)
  await assert.rejects(observe(async () => ({ rows: [{ ...result, visible: false }] })), /visibility drift/)
  await assert.rejects(observe(async () => ({ rows: [{ ...result, no_version: false }] })), /visibility drift/)
  await assert.rejects(observe(async () => ({ rows: [{ ...result, added_locales_clean: false }] })), /visibility drift/)
  assert.throws(() => familyPhotoProtectedObserver({ ...options, addedIds: [1, 1] }))
  const before = { status: 'PASS', rollback: 'CONFIRMED', protectedState: snapshot }
  assert.throws(() => familyPhotoPreservationReadback({ before,
    after: { ...before, protectedState: { ...snapshot, protectedSha256: hash('changed') } } }), /protected data changed/)
})

test('the scoped Writer is read during bootstrap and cannot sign before the before-image', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'family-photo-writer-bootstrap-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'helper')
  const sessions = { admin: 'a'.repeat(43), family: 'f'.repeat(43) }
  const r2 = { reader: '1'.repeat(32), parent: '2'.repeat(32) }
  const script = `#!/bin/sh
printf '%s\\n' "$2" >> "$0.calls"
case "$2" in
  admin) printf '%s' '${JSON.stringify({ session: sessions.admin })}' ;;
  family) printf '%s' '${JSON.stringify({ session: sessions.family })}' ;;
  reader) printf '%s' '${JSON.stringify({ accessKeyId: r2.reader, secretAccessKey: 'a'.repeat(64) })}' ;;
  parent) test ! -e "$0.block-parent" || exit 1
    printf '%s' '${JSON.stringify({ accessKeyId: r2.parent, secretAccessKey: 'b'.repeat(64) })}' ;;
  *) exit 1 ;;
esac
`
  await writeFile(file, script, { mode: 0o700 })
  const scope = { caseId: 'SYNTHETIC-BOOTSTRAP', accountId: '4c01c77e704e10d493bdc1912bb12076',
    bucket: 'li-family-web-family-media-prod', keychainAccount: 'fixture-user' }
  const assetHash = 'c'.repeat(64), assetId = 'sha256:' + assetHash
  const objects = familyPhotoVariants.map(variant => ({ variant, key: familyPhotoObjectKey(assetHash, variant),
    bytes: 1, sha256: assetHash, mimeType: 'image/jpeg' }))
  const keys = objects.map(object => object.key)
  const expiresAt = new Date(Date.now() + 2 * 86400000).toISOString()
  const evidence = value => ({ digest: hash(value), expiresAt })
  const review = { status: 'READY_FOR_REVIEW', limits: { storagePuts: 4, mediaCreates: 1, uploadBytes: 4 },
    counts: { BLOCK_CONFLICT: 0, UNKNOWN: 0, REUSE_MEDIA: 0, REVIEW_CREATE: 1, REVIEW_RECOVERY: 0 },
    writerScope: { accountId: scope.accountId, bucket: scope.bucket, actions: ['PutObject'], objectPaths: keys },
    plan: { target: 'iujasyrvypdcmkmorcud/postgres/public', slug: 'fixture-memory', locale: 'zh-TW',
      mode: 'family-photo-create', environment: 'production', ...scope,
      evidence: { sourceSha256: hash('fixture source'), originPlanId: 9 },
      batchAssetIds: [assetId], entries: [{ assetId, objects, missingKeys: keys, existingMediaId: null }] } }
  const noRemote = () => assert.fail('bootstrap must not access remote data')
  const input = { review, prepared: { entries: [{ assetId, objects }] }, registry: {}, sourceMarkdown: 'fixture source',
    signal: new AbortController().signal, guard() {}, makeDb: noRemote, saveEvidence: noRemote, endMs: Date.now() + 60000,
    keychainHelper: { scope, path: file, sha256: hash(script) },
    credentialEvidence: { case: scope.caseId, payloadGrantSha256: 'd'.repeat(64),
      admin: { id: 1, ...evidence(sessions.admin) }, family: { id: 2, ...evidence(sessions.family) },
      reader: evidence(r2.reader), parent: evidence(r2.parent) } }

  await writeFile(file + '.block-parent', '')
  await assert.rejects(bindFamilyPhotoProductionContext(input), { keychainStage: 'parent', keychainResult: 'UNAVAILABLE' })
  await rm(file + '.block-parent')
  const context = await bindFamilyPhotoProductionContext(input)
  t.after(() => context.close())
  assert.equal(Object.hasOwn(context, 'parent'), false)
  await assert.rejects(context.issueWriter({ assetId, keys, bytes: 4 }), { name: 'AssertionError' })
  assert.equal(await readFile(file + '.calls', 'utf8'), 'admin\nfamily\nreader\nparent\nadmin\nfamily\nreader\nparent\n')
})
