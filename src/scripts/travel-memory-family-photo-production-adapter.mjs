import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { S3Client } from '@aws-sdk/client-s3'
import { observeFamilyPhotoObjects } from './travel-memory-family-photo-object-read.mjs'

import { familyPhotoIntakeAdapter } from './travel-memory-family-photo-intake.mjs'
import { familyPhotoPayloadClient } from './travel-memory-family-photo-payload-io.mjs'
import { boundFamilyPhotoR2, FamilyPhotoWriteError } from './travel-memory-family-photo-r2-io.mjs'
import { familyPhotoWrites } from './travel-memory-family-photo-reconcile.mjs'
import { familyPhotoWriterBatches, familyPhotoWriterLimits } from './travel-memory-family-photo-writer.mjs'

const accountId = '4c01c77e704e10d493bdc1912bb12076'
const bucket = 'li-family-web-family-media-prod'

const options = { region: 'auto', endpoint: 'https://' + accountId + '.r2.cloudflarestorage.com', forcePathStyle: true,
    followRegionRedirects: false, maxAttempts: 1, requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED' }

function verifyChild(credentials, batch) {
  const { sessionToken, accessKeyId, secretAccessKey } = credentials
  assert(typeof sessionToken === 'string' && Buffer.byteLength(sessionToken) <= familyPhotoWriterLimits.maxSessionTokenBytes)
  const value = Buffer.from(sessionToken, 'base64').toString()
  assert(value.startsWith('jwt/'))
  const jwt = value.slice(4)
  const parts = jwt.split('.')
  assert.equal(parts.length, 3)
  assert.equal(secretAccessKey, createHash('sha256').update(jwt).digest('hex'))
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url'))
  assert.equal(claims.bucket, bucket)
  assert.equal(claims.sub, accountId)
  assert.equal(claims.iss, accessKeyId)
  assert.equal(claims.aud, accountId + '.r2.cloudflarestorage.com')
  assert.deepEqual(claims.actions, ['PutObject'])
  assert.equal(claims.scope, undefined)
  assert.deepEqual(claims.paths, { objectPaths: [...batch.keys], prefixPaths: [] })
  const now = Math.floor(Date.now() / 1000)
  assert(Number.isSafeInteger(claims.iat) && claims.iat <= now &&
    Number.isSafeInteger(claims.exp) && claims.exp >= now + 15 &&
    claims.exp - claims.iat <= familyPhotoWriterLimits.credentialSeconds)
}

// The sealed worker supplies authenticated session material, independent R2
// reader credentials and a trusted one-photo issuer. No parent is accepted.
export async function familyPhotoProductionAdapter({ review, writer, reader, readerCredentials, payloadRoster, issueWriter, guard, signal, endMs }) {
  assert.equal(review.plan.accountId, accountId)
  assert.equal(review.plan.bucket, bucket)
  assert(writer.id !== reader.id && writer.session !== reader.session)
  assert.equal(writer.grantSha256, reader.grantSha256, 'BLOCK: Payload import grants differ')
  const batches = familyPhotoWriterBatches(review)
  const entries = review.plan.entries
  const objects = entries.flatMap(familyPhotoWrites)
  const byKey = new Map(batches.flatMap((batch, index) => batch.keys.map(key => [key, { batch, objects: familyPhotoWrites(entries[index]) }])))

  const minimumExpiryMs = writer.grantSha256 ? Math.max(endMs, Date.now() + 24 * 60 * 60 * 1000) : endMs
  const proof = payloadRoster?.proof
  const photoObjects = new Map(entries.map(entry => [entry.assetId.slice(7),
    entry.objects.map(({ sha256, bytes }) => [sha256, bytes])]))
  const payload = await familyPhotoPayloadClient({ session: writer.session, role: 'admin', expectedId: writer.id, grantSha256: writer.grantSha256, proof, photoObjects, guard, signal, minimumExpiryMs })
  const readPayload = await familyPhotoPayloadClient({ session: reader.session, role: 'family', expectedId: reader.id, grantSha256: reader.grantSha256, proof, guard, signal, minimumExpiryMs })
  const readClient = new S3Client({ ...options, credentials: readerCredentials })
  const readStorage = !objects.length ? { config: readClient.config, async send() { throw new Error('BLOCK: no object readback keys') } } : await boundFamilyPhotoR2({ storage: readClient, accountId, bucket, objects, phase: 'readback', guard, retryReads: Boolean(review.plan.batchAssetIds) })
  const attempted = new Set()
  let active
  const writeStorage = { config: { maxAttempts: async () => 1 }, async send(command, sendOptions) {
    guard()
    const key = command.input.Key
    const entry = byKey.get(key)
    assert(entry && !attempted.has(key), 'BLOCK: Writer key outside scope or repeated')
    if (active?.batch !== entry.batch) {
      assert.equal(key, entry.batch.keys[0], 'BLOCK: Writer must start at first object')
      active?.storage.destroy()
      let credentials
      try {
        credentials = await issueWriter(entry.batch)
        verifyChild(credentials, entry.batch)
        assert.notEqual(credentials.accessKeyId, readerCredentials.accessKeyId, 'BLOCK: R2 reader must be independent')
      } catch (error) {
        throw new FamilyPhotoWriteError('writer-credential', error)
      }
      const storage = new S3Client({ ...options, credentials })
      const bound = await boundFamilyPhotoR2({ storage, accountId, bucket, objects: entry.objects, phase: 'write', guard })
      active = { batch: entry.batch, storage, bound }
    }
    attempted.add(key)
    return active.bound.send(command, sendOptions)
  } }
  const adapter = await familyPhotoIntakeAdapter({ bucket, writeStorage, readStorage, payload, readPayload, guard, signal,
    actors: { writer: payload.actor, reader: readPayload.actor } })
  return { adapter, readCounters: () => readStorage.counters?.(), close() { active?.storage.destroy(); readClient.destroy() } }
}

export async function observeFamilyPhotoAbsence({ prepared, binding, credentials, guard, signal, allowMatches = false }) {
  const entries = prepared.entries.map(({ assetId }) => ({ assetId, objects: [] }))
  const byAsset = new Map(entries.map(entry => [entry.assetId, entry]))
  const sdk = new S3Client({ ...options, credentials })
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(60 * 60 * 1000)])
  try {
    const storage = await boundFamilyPhotoR2({
      storage: sdk, accountId, bucket, objects: prepared.entries.flatMap(entry => entry.objects), phase: allowMatches ? 'readback' : 'absence', guard, retryReads: allowMatches,
    })
    await observeFamilyPhotoObjects({ storage, bucket, entries: prepared.entries, guard, signal: timeout,
      saveObservation(assetId, observation) {
        if (!allowMatches) assert.equal(observation.state, 'ABSENT_CONFIRMED', 'BLOCK: R2 baseline changed')
        byAsset.get(assetId).objects.push(observation)
      },
    })
    return { status: 'PASS', binding, entries, counters: storage.counters() }
  } finally {
    sdk.destroy()
  }
}
