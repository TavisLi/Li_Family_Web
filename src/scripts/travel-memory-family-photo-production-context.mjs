import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

import { capturePhotoCreateBeforeImage } from './travel-memory-family-photo-before-image.mjs'
import { readFamilyMediaSnapshot } from './travel-memory-family-media-read.mjs'
import { familyPhotoProtectedObserver, familyPhotoPreservationReadback } from './travel-memory-family-photo-preservation.mjs'
import { observeFamilyPhotoAbsence } from './travel-memory-family-photo-production-adapter.mjs'
import { buildFamilyPhotoCreateReview, familyPhotoObservationBinding, projectFamilyPhotoBatch } from './travel-memory-family-photo-reconcile.mjs'
import { familyPhotoWriterBatches, signFamilyPhotoWriter } from './travel-memory-family-photo-writer.mjs'
import { handoffScopeFingerprint, validateHandoffScope } from './family-photo-keychain-scope.mjs'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const exec = promisify(execFile)
const keychainServices = Object.freeze({ admin: 'payload-admin', family: 'payload-family',
  reader: 'private-r2-writer-readback', parent: 'private-r2-writer-parent' })

export async function readFamilyPhotoKeychain({ kind, caseId, account, digest, signal, helper, expectedScope, grantSha256, read = exec }) {
  assert(Object.hasOwn(keychainServices, kind) && /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(caseId ?? '') &&
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(account ?? '') && /^[a-f0-9]{64}$/.test(digest))
  let buffer
  try {
    const r2 = kind === 'parent' || kind === 'reader'
    const useHelper = r2 || grantSha256 !== undefined
    if (useHelper) {
      assert(helper && path.isAbsolute(helper.path) && /^[a-f0-9]{64}$/.test(helper.sha256))
      const scope = validateHandoffScope(helper.scope)
      assert.deepEqual(scope, validateHandoffScope(expectedScope), 'BLOCK: approved scope mismatch')
      assert(scope.caseId === caseId && scope.keychainAccount === account, 'BLOCK: Keychain scope mismatch')
      assert.equal(sha(await readFile(helper.path)), helper.sha256, 'BLOCK: Keychain helper drift')
    }
    const command = useHelper ? helper.path : '/usr/bin/security'
    const fingerprint = r2 ? handoffScopeFingerprint(helper.scope) : grantSha256
    const args = useHelper ? ['read', kind, caseId, account, fingerprint] :
      ['find-generic-password', '-a', account, '-s', caseId + ':' + (grantSha256 ? 'import-' + kind + ':' + grantSha256 : keychainServices[kind]), '-w',
        path.join(homedir(), 'Library/Keychains/login.keychain-db')]
    const result = await read(command, args,
      { encoding: 'buffer', timeout: 120000, maxBuffer: 8192, signal })
    buffer = result.stdout
    assert(Buffer.isBuffer(buffer))
    const value = JSON.parse(buffer)
    if (kind === 'admin' || kind === 'family') {
      assert.deepEqual(Object.keys(value), ['session'])
      assert.equal(sha(value.session), digest)
      if (grantSha256 !== undefined) {
        assert(/^[a-f0-9]{64}$/.test(grantSha256) && /^[A-Za-z0-9_-]{43}$/.test(value.session))
      }
    } else {
      assert.deepEqual(Object.keys(value).sort(), ['accessKeyId', 'secretAccessKey'])
      assert(/^[a-f0-9]{32}$/.test(value.accessKeyId) && /^[a-f0-9]{64}$/.test(value.secretAccessKey))
      assert.equal(sha(value.accessKeyId), digest)
    }
    return value
  } catch (error) {
    throw Object.assign(new Error('BLOCK: scoped Keychain handoff failed'), {
      keychainStage: kind, keychainResult: !signal?.aborted && error?.killed === true ? 'TIMEOUT' : 'UNAVAILABLE',
    })
  } finally {
    buffer?.fill(0)
  }
}

// The sealed entry binds the CA/pg factory, scope and handoff receipts before calling this.
export async function observeFamilyPhotoBeforeImageStage(stage, signal, operation) {
  try {
    return await operation()
  } catch (error) {
    const reason = signal.aborted ? 'RUN_ABORTED'
      : error?.name === 'TimeoutError' || error?.code === 'ETIMEDOUT' ? 'TIMEOUT'
      : error?.name === 'AssertionError' ? 'CHECK_FAILED' : 'UNAVAILABLE'
    throw Object.assign(new Error('BLOCK: before-image observation failed', { cause: error }),
      { beforeImageFailure: { stage, reason, ...(error?.mediaDiagnostic ? { media: error.mediaDiagnostic } : {}) } })
  }
}

export async function bindFamilyPhotoProductionContext({
  planPath, review, prepared: fullPrepared, registry, sourceMarkdown, originPlanSlug, makeDb, credentialEvidence, payloadRoster, loadOriginal,
  signal, guard, endMs, saveEvidence, keychainHelper, expectedProtectedState,
}) {
  const { plan } = review
  const { batchAssetIds } = plan
  const prepared = batchAssetIds ? projectFamilyPhotoBatch(fullPrepared, batchAssetIds) : fullPrepared
  const scope = { environment: 'production', slug: plan.slug, locale: plan.locale, bucket: plan.bucket,
    accountId: plan.accountId, target: { projectRef: 'iujasyrvypdcmkmorcud', database: 'postgres', schema: 'public' } }
  assert.equal(plan.target, 'iujasyrvypdcmkmorcud/postgres/public')
  assert.equal(scope.bucket, 'li-family-web-family-media-prod')
  assert.equal(scope.accountId, '4c01c77e704e10d493bdc1912bb12076')
  const handoffScope = validateHandoffScope(keychainHelper?.scope)
  assert(handoffScope.caseId === credentialEvidence.case && handoffScope.bucket === scope.bucket &&
    handoffScope.accountId === scope.accountId, 'BLOCK: credential scope mismatch')
  const expectedHandoffScope = { caseId: credentialEvidence.case, accountId: scope.accountId,
    bucket: scope.bucket, keychainAccount: handoffScope.keychainAccount }
  assert.equal(sha(sourceMarkdown), plan.evidence.sourceSha256)
  const grantSha256 = credentialEvidence.payloadGrantSha256
  if (grantSha256 !== undefined) {
    const floor = Math.max(endMs, Date.now() + 24 * 60 * 60 * 1000)
    for (const kind of ['parent', 'reader', 'admin', 'family']) {
      assert(Date.parse(credentialEvidence[kind].expiresAt) >= floor, 'BLOCK: import credentials have less than one day available')
    }
  }
  const expires = kind => {
    const time = Date.parse(credentialEvidence[kind].expiresAt)
    assert(time >= endMs, 'BLOCK: credential expires before run window ends')
    return time
  }
  const read = async kind => {
    guard()
    expires(kind)
    return readFamilyPhotoKeychain({ kind, caseId: handoffScope.caseId, account: handoffScope.keychainAccount,
      digest: credentialEvidence[kind].digest, signal, grantSha256,
      helper: keychainHelper, expectedScope: expectedHandoffScope })
  }
  const writer = { id: credentialEvidence.admin.id, grantSha256, ...await read('admin') }
  const reader = { id: credentialEvidence.family.id, grantSha256, ...await read('family') }
  const readerCredentials = await read('reader')
  assert.notEqual(writer.id, reader.id)
  assert.notEqual(credentialEvidence.parent.digest, credentialEvidence.reader.digest)
  expires('parent')
  const binding = familyPhotoObservationBinding({ prepared, registry, scope })
  const roster = new Map(familyPhotoWriterBatches(review).map(batch => [batch.assetId, batch]))
  const createMedia = new Set(plan.entries.filter(entry => entry.existingMediaId == null).map(entry => entry.assetId))
  const issued = new Set()
  const originId = plan.evidence.originPlanId
  let before
  const observe = (stage, operation) => observeFamilyPhotoBeforeImageStage(stage, signal, operation)
  const capture = async addedIds => {
    guard()
    const snapshot = await readFamilyMediaSnapshot({ ...await makeDb(), prepared, registry, binding, authorize: guard, signal,
      observeProtected: familyPhotoProtectedObserver({ slug: plan.slug, originSlug: originPlanSlug, originId, addedIds }) })
    if (snapshot.status !== 'PASS' || snapshot.rollback !== 'CONFIRMED') {
      throw Object.assign(new Error('BLOCK: Media snapshot unverified'), {
        mediaDiagnostic: { ...snapshot.diagnostic, status: snapshot.status, rollback: snapshot.rollback,
          roundTrips: snapshot.counters.roundTrips },
      })
    }
    return snapshot
  }
  // Complete local Keychain access before the potentially long read-only baseline.
  // The parent stays private to this closure and cannot sign before admission.
  const parent = review.limits.storagePuts > 0 ? await read('parent').then(loaded => ({
    accessKeyId: loaded.accessKeyId, secretAccessKey: Buffer.from(loaded.secretAccessKey, 'utf8'),
  })) : undefined
  return {
    planPath, registry, loadOriginal, writer, reader, readerCredentials, payloadRoster,
    async observeCurrent() {
      assert(!before, 'BLOCK: repeated baseline observation')
      const image = await capturePhotoCreateBeforeImage({ prepared, registry, scope, batchAssetIds }, {
        observeObjects: () => observe('r2-observation', () =>
          observeFamilyPhotoAbsence({ prepared, binding, credentials: readerCredentials, guard, signal, allowMatches: Boolean(batchAssetIds) })),
        observeMedia: () => observe('media-observation', () => capture([])),
        saveObservation: observation => observe('save-evidence', () => saveEvidence('before.json', observation)),
      })
      before = image.media
      assert.deepEqual(before.protectedState, expectedProtectedState, 'BLOCK: protected before-image drift')
      return buildFamilyPhotoCreateReview({ prepared: fullPrepared, batchAssetIds, registry, scope, sourceMarkdown, sourceSha256: plan.evidence.sourceSha256,
        current: { status: 'PASS', rollback: before.rollback, target: plan.target, slug: plan.slug, locale: plan.locale,
          ownerCount: 0, versionCount: 0, originPlanId: originId, originPlanSlug, receiptSha256: sha(JSON.stringify(before)) },
        mediaSnapshot: before, objectSnapshot: image.objects })
    },
    async issueWriter(batch) {
      assert(before && parent && !issued.has(batch.assetId))
      const allowed = roster.get(batch.assetId)
      assert.deepEqual(batch, allowed, 'BLOCK: issuer cannot expand approved paths')
      guard()
      issued.add(batch.assetId)
      return signFamilyPhotoWriter({ accountId: scope.accountId, bucket: scope.bucket, batch: allowed, parent,
        issuedAt: Math.floor(Date.now() / 1000), expiresBy: Math.floor(Math.min(endMs, expires('parent')) / 1000) })
    },
    async verifyPreservation(receipts) {
      assert(before && receipts.length === roster.size)
      const ids = receipts.filter(({ assetId }) => createMedia.has(assetId)).map(({ mediaId }) => mediaId)
      const after = await capture(ids)
      const result = familyPhotoPreservationReadback({ prepared, registry, scope, before, after, receipts })
      await saveEvidence('after.json', { media: after, preservation: result })
      return result.status === 'PASS'
    },
    close() { parent?.secretAccessKey.fill(0) },
  }
}
