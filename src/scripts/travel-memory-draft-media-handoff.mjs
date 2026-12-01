import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, realpath, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { familyPhotoWrites, projectFamilyPhotoBatch } from './travel-memory-family-photo-reconcile.mjs'

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const canonicalSha = value => sha256(JSON.stringify(value))
const cap = 16 * 1024 * 1024
const hex = /^[a-f0-9]{64}$/

export function buildDraftMediaHandoff({ manifestSha256, runId, supervisor, worker, workerStarted, review,
  registry, prepared, before, after, receipts, verifyPreservation, mergeReceipt }) {
  assert.match(manifestSha256, hex)
  const { plan, limits } = review
  assert.equal(review.status, 'READY_FOR_REVIEW')
  assert.equal(plan.environment, 'production')
  assert.equal(plan.mode, 'family-photo-create')
  assert.equal(plan.ownerBasis, 'ZERO_OWNER_AND_VERSION')
  const operations = plan.entries.length
  const active = plan.batchAssetIds ? projectFamilyPhotoBatch(prepared, plan.batchAssetIds) : prepared
  assert(operations > 0 && operations === active.entries.length)
  assert.equal(limits.mediaCreates, plan.entries.filter(entry => entry.existingMediaId == null).length)
  assert.equal(receipts.length, operations)
  assert.equal(canonicalSha(registry), plan.evidence.registrySha256)
  assert(Number.isSafeInteger(workerStarted.pid) && workerStarted.pid > 0)
  const sessionId = `${runId}:${workerStarted.pid}`
  assert.equal(workerStarted.manifestSha256, manifestSha256)
  for (const terminal of [supervisor, worker]) {
    assert.equal(terminal.status, 'PASS')
    assert.equal(terminal.code, 'FAMILY_PHOTO_PRODUCTION_VERIFIED')
    assert.equal(terminal.automaticRetry, false)
    assert.equal(terminal.manifestSha256, manifestSha256)
    assert.equal(terminal.sessionId, sessionId)
  }
  assert.equal(worker.phase, 'preservation')
  assert.equal(worker.verified, operations)
  assert.equal(worker.terminalExit, 0)
  assert.equal(supervisor.requiresFallback, false)

  let objectCount = 0
  let puts = 0
  let uploadBytes = 0
  for (const [index, entry] of plan.entries.entries()) {
    const receipt = receipts[index]
    assert.equal(receipt.stage, 'VERIFIED')
    assert.equal(receipt.assetId, entry.assetId)
    assert.deepEqual(receipt.objects, entry.objects)
    verifyReceiptIdentity(receipt, entry, plan.environment)
    objectCount += receipt.objects.length
    const writes = familyPhotoWrites(entry)
    puts += writes.length
    uploadBytes += writes.reduce((size, object) => size + object.bytes, 0)
  }
  assert.equal(puts, limits.storagePuts)
  assert.equal(uploadBytes, limits.uploadBytes)
  const [projectRef, database, schema] = plan.target.split('/')
  const scope = { environment: plan.environment, slug: plan.slug, locale: plan.locale, bucket: plan.bucket,
    accountId: plan.accountId, target: { projectRef, database, schema } }
  const preservation = verifyPreservation({ prepared: active, registry, scope, before: before.media, after: after.media, receipts })
  assert(preservation.status === 'PASS' && preservation.verified === operations)
  assert.equal(after.media.protectedState.originId, plan.evidence.originPlanId)
  assert.deepEqual(preservation, after.preservation)
  const merged = receipts.reduce(mergeReceipt, registry)
  const remainingAssets = prepared.entries.filter(({ assetId }) => !merged.assets.find(asset => asset.assetId === assetId)
    ?.locators.some(locator => locator.environment === plan.environment && locator.verified &&
      locator.verifiedByteHash === assetId)).map(({ assetId }) => assetId)
  return { registry: merged, counts: { photos: operations, objects: objectCount, uploadBytes }, preservation, remainingAssets }
}

// A stopped attempt can have a receipt between its final asset write and
// preservation. This inventory never promotes it to a completed handoff.
export function inventoryFamilyPhotoAttempt({ review, checkpoints, receipts }) {
  const { plan } = review
  const approved = new Map(plan.entries.map(entry => [entry.assetId, entry]))
  const touched = new Set()
  const verified = new Map()
  for (const { assetId, stage, key } of checkpoints) {
    const entry = approved.get(assetId)
    assert(entry, 'BLOCK: checkpoint outside approved roster')
    if (stage === 'OBJECT_INTENT' || stage === 'OBJECT_VERIFIED') {
      assert(familyPhotoWrites(entry).some(object => object.key === key), 'BLOCK: checkpoint outside approved object keys')
    } else {
      assert(stage === 'VERIFIED' || stage === 'MEDIA_INTENT' && entry.existingMediaId == null)
    }
    touched.add(assetId)
  }
  for (const receipt of receipts) {
    const entry = approved.get(receipt.assetId)
    assert(entry && !verified.has(receipt.assetId) && receipt.stage === 'VERIFIED')
    assert.deepEqual(receipt.objects, entry.objects)
    verifyReceiptIdentity(receipt, entry, plan.environment)
    verified.set(receipt.assetId, receipt)
  }
  assert(new Set(Array.from(verified.values(), receipt => receipt.mediaId)).size === verified.size)
  return {
    verifiedPendingPreservation: plan.entries.filter(entry => verified.has(entry.assetId)).map(entry => verified.get(entry.assetId)),
    reconcile: plan.entries.filter(entry => !verified.has(entry.assetId) && touched.has(entry.assetId)).map(entry => entry.assetId),
    unattempted: plan.entries.filter(entry => !verified.has(entry.assetId) && !touched.has(entry.assetId)).map(entry => entry.assetId),
  }
}

function verifyReceiptIdentity(receipt, entry, environment) {
  assert.equal(receipt.originalGetSha256, entry.assetId)
  assert.equal(receipt.inputBytes, entry.objects[0].bytes)
  assert.equal(receipt.originalGetBytes, receipt.inputBytes)
  assert(Number.isSafeInteger(receipt.mediaId) && receipt.mediaId > 0)
  if (entry.existingMediaId != null) assert.equal(receipt.mediaId, entry.existingMediaId)
  assert.deepEqual(receipt.locator, { environment, payloadId: receipt.mediaId, verified: true,
    verifiedByteHash: entry.assetId, ...(entry.sourcePath ? { sourcePath: entry.sourcePath } : {}) })
}

export function preserveInterruptedPhotoReceipts({ review, prepared, registry, before, after,
  checkpoints, receipts, verifyPreservation, mergeReceipt }) {
  const { plan } = review
  assert.equal(canonicalSha(registry), plan.evidence.registrySha256)
  assert.equal(before.protectedState.originId, plan.evidence.originPlanId)
  const inventory = inventoryFamilyPhotoAttempt({ review, checkpoints, receipts })
  const verified = inventory.verifiedPendingPreservation
  const active = projectFamilyPhotoBatch(prepared, verified.map(receipt => receipt.assetId))
  const [projectRef, database, schema] = plan.target.split('/')
  const scope = { environment: plan.environment, slug: plan.slug, locale: plan.locale, bucket: plan.bucket,
    accountId: plan.accountId, target: { projectRef, database, schema } }
  const preservation = verifyPreservation({ prepared: active, registry, scope, before, after, receipts: verified })
  assert(preservation.status === 'PASS' && preservation.verified === verified.length)
  return { preservation, registry: verified.reduce(mergeReceipt, registry), reconcile: inventory.reconcile,
    unattempted: inventory.unattempted }
}

async function main([directory, expectedManifest, mode, proofSha, ...rest]) {
  assert(directory && !rest.length && hex.test(expectedManifest))
  assert(mode === '--preserve-verified' ? hex.test(proofSha) : !proofSha && (!mode || mode === '--inventory'))
  const root = await realpath(process.cwd())
  const packet = await realpath(directory)
  assert(packet.startsWith(root + path.sep))
  const packetPath = path.relative(root, packet).split(path.sep).join('/')
  const load = file => import(pathToFileURL(path.join(root, 'src/scripts', file)).href)
  const { manifestHash, verifyManifestFiles } = await load('run-contract.mjs')
  const { familyPhotoPreservationReadback: verifyPreservation } = await load('travel-memory-family-photo-preservation.mjs')
  const { mergeVerifiedMediaReceipt: mergeReceipt } = await load('travel-memory-media-transfer.mjs')
  const bounded = async file => {
    const canonical = await realpath(file)
    assert(canonical.startsWith(root + path.sep))
    const attributes = await stat(canonical)
    assert(attributes.isFile() && attributes.size > 0 && attributes.size <= cap)
    const bytes = await readFile(canonical)
    assert(bytes.length <= cap)
    return bytes
  }
  const manifest = JSON.parse(await bounded(path.join(packet, 'manifest.json')))
  assert.equal(manifestHash(manifest), expectedManifest)
  assert.equal(manifest.approval.action, 'production-media')
  await verifyManifestFiles(manifest, root)
  assert.deepEqual(manifest.scope.expectedEffects, ['travel-memory-family-photo-create'])
  const artifact = async file => {
    const binding = manifest.artifacts.dependencies.find(artifact => artifact.path === file)
    assert(binding)
    const bytes = await bounded(path.join(root, file))
    assert.equal(sha256(bytes), binding.sha256)
    return JSON.parse(bytes)
  }
  const [review, registry, prepared] = ['review.json', 'registry.json', 'prepared.json'].map(file => path.join(packetPath, file))
  const [reviewInput, registryInput, preparedInput] = await Promise.all([review, registry, prepared].map(artifact))
  assert.equal(reviewInput.plan.target, manifest.target)
  const read = file => bounded(path.join(packet, 'attempt-01', file))
  if (mode) {
    const started = JSON.parse(await read('started.json'))
    const terminal = JSON.parse(await read('supervisor-receipt.json'))
    assert.equal(started.manifestSha256, expectedManifest)
    assert.equal(terminal.manifestSha256, expectedManifest)
    assert(terminal.status === 'UNKNOWN' || terminal.status === 'BLOCK', 'BLOCK: settled stopped attempt required')
    const jsonl = async name => {
      const bytes = await read(name).catch(error => { if (error.code !== 'ENOENT') throw error; return null })
      if (!bytes) return []
      assert.equal(bytes.at(-1), 10, 'BLOCK: incomplete journal record')
      return bytes.toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line))
    }
    const journals = { checkpoints: await jsonl('checkpoints.jsonl'), receipts: await jsonl('assets.jsonl') }
    if (mode === '--preserve-verified') {
      const admittedBefore = JSON.parse(await read('before.json'))
      const sealedBefore = await bounded(path.join(root, manifest.artifacts.backup.path))
      assert.equal(sha256(sealedBefore), manifest.artifacts.backup.sha256)
      assert.deepEqual(admittedBefore.media.protectedState, JSON.parse(sealedBefore).media.protectedState)
      const proof = await bounded(path.join(packet, 'interrupted-preservation.json'))
      assert.equal(sha256(proof), proofSha, 'BLOCK: reviewed readback digest drift')
      const { manifestSha256, media } = JSON.parse(proof)
      assert.equal(manifestSha256, expectedManifest)
      const result = preserveInterruptedPhotoReceipts({ review: reviewInput, registry: registryInput, prepared: preparedInput,
        before: admittedBefore.media, after: media, ...journals, verifyPreservation, mergeReceipt })
      await writeFile(path.join(packet, 'verified-registry.json'), JSON.stringify(result.registry, null, 2) + '\n',
        { flag: 'wx', mode: 0o600, flush: true })
      return { status: 'PASS', manifestSha256, verified: result.preservation.verified,
        reconcile: result.reconcile.length, unattempted: result.unattempted.length }
    }
    const result = inventoryFamilyPhotoAttempt({ review: reviewInput, ...journals })
    await writeFile(path.join(packet, 'continuation-inventory.json'), JSON.stringify(result, null, 2) + '\n',
      { flag: 'wx', mode: 0o600, flush: true })
    return { status: 'PASS', manifestSha256: expectedManifest,
      verifiedPendingPreservation: result.verifiedPendingPreservation.length,
      reconcile: result.reconcile.length, unattempted: result.unattempted.length }
  }
  const [supervisor, worker, workerStarted, before, after] = await Promise.all(
    ['supervisor-receipt.json', 'receipt.json', 'worker-started.json', 'before.json', 'after.json']
      .map(async file => JSON.parse(await read(file))),
  )
  const receiptBytes = await read('assets.jsonl')
  const receipts = receiptBytes.toString('utf8').trimEnd().split('\n').map(line => JSON.parse(line))
  const result = buildDraftMediaHandoff({ manifestSha256: expectedManifest, runId: manifest.runId,
    supervisor, worker, workerStarted, review: reviewInput, registry: registryInput, prepared: preparedInput,
    before, after, receipts, verifyPreservation, mergeReceipt })
  const bytes = JSON.stringify(result.registry, null, 2) + '\n'
  await writeFile(path.join(packet, 'verified-registry.json'), bytes, { flag: 'wx', mode: 0o600, flush: true })
  return { status: 'PASS', counts: result.counts, registrySha256: sha256(bytes), uploadManifestSha256: expectedManifest,
    remainingPhotos: result.remainingAssets.length,
    scope: result.remainingAssets.length ? 'local-media-batch-handoff' : 'local-draft-media-handoff', contentWriteAuthorized: false }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    console.log(JSON.stringify(await main(process.argv.slice(2))))
  } catch {
    console.log(JSON.stringify({ status: 'BLOCK', code: 'DRAFT_MEDIA_HANDOFF_UNVERIFIED' }))
    process.exitCode = 1
  }
}
