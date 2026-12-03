import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { tsImport } from 'tsx/esm/api'
import { verifyEvidenceFiles } from './run-contract.mjs'

const git = promisify(execFile)
export const handoffInputNames = [
  'case.json', 'limits.json', 'review.json', 'prepared.json', 'registry.json', 'source.md',
  'original-index.json', 'select-tls-policy.json', 'ca-review.json', 'server-root.crt', 'before.json',
]

export async function verifyFamilyPhotoHandoffEvidence(root, preparation, handoffScope) {
  assert(preparation && /^[a-f0-9]{40}$/.test(preparation.commit), 'BLOCK: missing reviewed commit')
  assert.deepEqual(Object.keys(preparation.inputs ?? {}).sort(), [...handoffInputNames].sort(),
    'BLOCK: incomplete handoff evidence')
  const realRoot = await realpath(root)
  const gitOptions = { cwd: realRoot, timeout: 5000, maxBuffer: 1024 }
  const { stdout } = await git('git', ['rev-parse', 'HEAD'], gitOptions)
  assert.equal(stdout.trim(), preparation.commit, 'BLOCK: reviewed commit changed')
  await git('git', ['diff', '--quiet', 'HEAD', '--'], gitOptions)
    .catch(() => assert.fail('BLOCK: tracked checkout differs from reviewed commit'))
  const { ci: ciFile, reconciliationPlan, reconciliation: receiptFile, inputs } = preparation
  const files = [ciFile, reconciliationPlan, receiptFile, ...Object.values(inputs)]
  for (const item of files) {
    assert(typeof item?.path === 'string' && item.path.startsWith('.travel-media-staging/') &&
      path.normalize(item.path) === item.path && !item.path.split('/').includes('..'), 'BLOCK: invalid handoff evidence path')
  }
  await verifyEvidenceFiles(files, realRoot)
  const readJson = async ({ path: file, sha256 }) => {
    const bytes = await readFile(path.join(realRoot, file))
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256, 'BLOCK: evidence bytes changed before parsing')
    return JSON.parse(bytes)
  }
  const ci = await readJson(ciFile)
  assert(ci.path === '.github/workflows/ci.yml' && ci.status === 'completed' && ci.conclusion === 'success' &&
    ci.head_sha === preparation.commit && Number.isSafeInteger(ci.id) && ci.id > 0, 'BLOCK: CI did not pass for reviewed commit')
  const receipt = await readJson(receiptFile)
  assert(receipt.status === 'PASS' && receipt.rollback === 'CONFIRMED' && receipt.planSha256 === reconciliationPlan.sha256,
    'BLOCK: reconciliation did not pass for the bound plan')
  const [readPlan, review, before, prepared, registry] = await Promise.all([
    readJson(reconciliationPlan), readJson(inputs['review.json']), readJson(inputs['before.json']),
    readJson(inputs['prepared.json']), readJson(inputs['registry.json']),
  ])
  assert(readPlan.kind === 'ONE_ATTEMPT_PRODUCTION_READ' && typeof readPlan.case === 'string' &&
    readPlan.case.length > 0, 'BLOCK: reconciliation case is missing')
  assert(review.status === 'READY_FOR_REVIEW' && review.plan?.environment === 'production' &&
    review.counts?.BLOCK_CONFLICT === 0 && review.counts?.UNKNOWN === 0,
  'BLOCK: review is incomplete')
  assert(before.media?.status === 'PASS' && before.media.rollback === 'CONFIRMED' && before.objects?.status === 'PASS',
    'BLOCK: before-image is incomplete')
  assert(handoffScope && readPlan.case === handoffScope.caseId &&
    readPlan.target === review.plan.target && readPlan.r2?.accountId === handoffScope.accountId &&
    readPlan.r2?.bucket === handoffScope.bucket && review.plan.accountId === handoffScope.accountId &&
    review.plan.bucket === handoffScope.bucket, 'BLOCK: reconciliation scope differs from handoff')
  assert.deepEqual(before.media.binding, before.objects.binding, 'BLOCK: before-image binding differs')
  const binding = before.media.binding
  assert(binding?.scope?.slug === review.plan.slug && binding.scope.locale === review.plan.locale &&
    binding.scope.accountId === handoffScope.accountId && binding.scope.bucket === handoffScope.bucket &&
    [binding.scope.target?.projectRef, binding.scope.target?.database, binding.scope.target?.schema].join('/') === readPlan.target,
  'BLOCK: before-image scope differs from reconciliation')
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
  assert.equal(digest(registry), binding.registrySha256, 'BLOCK: registry differs from before-image')
  const ids = review.plan.batchAssetIds ?? prepared.entries?.map(entry => entry.assetId)
  assert(Array.isArray(ids) && ids.length && new Set(ids).size === ids.length)
  const entries = prepared.entries.filter(entry => ids.includes(entry.assetId))
  assert.deepEqual(entries.map(entry => entry.assetId), ids, 'BLOCK: roster differs from preparation')
  const [{ projectFamilyPhotoBatch, buildFamilyPhotoCreateReview, reviewFamilyPhotoSource },
    { verifyPhotoCreateBeforeImage }, { familyPhotoWriterBatches }] = await Promise.all([
    tsImport('./travel-memory-family-photo-reconcile.mjs', import.meta.url),
    tsImport('./travel-memory-family-photo-before-image.mjs', import.meta.url),
    tsImport('./travel-memory-family-photo-writer.mjs', import.meta.url),
  ])
  const active = review.plan.batchAssetIds ? projectFamilyPhotoBatch(prepared, ids) : prepared
  const boundFile = async file => {
    assert(path.isAbsolute(file), 'BLOCK: reconciliation input path')
    assert(path.isAbsolute(readPlan.checkout ?? ''), 'BLOCK: reconciliation checkout missing')
    const relative = path.relative(readPlan.checkout, file)
    assert(relative.startsWith('.travel-media-staging' + path.sep) &&
      !relative.split(path.sep).includes('..'), 'BLOCK: reconciliation input outside recorded staging')
    const real = await realpath(path.join(realRoot, relative))
    assert(real.startsWith(realRoot + path.sep + '.travel-media-staging' + path.sep), 'BLOCK: reconciliation input outside staging')
    const item = readPlan.files?.find(entry => entry.file === file)
    assert(item && /^[a-f0-9]{64}$/.test(item.hash), 'BLOCK: reconciliation input not bound')
    const bytes = await readFile(real)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), item.hash, 'BLOCK: reconciliation input changed')
    return JSON.parse(bytes)
  }
  const [readPrepared, readRegistry] = await Promise.all([boundFile(readPlan.prepared), boundFile(readPlan.registry)])
  assert.deepEqual(readPrepared.entries, active.entries, 'BLOCK: reconciliation roster differs')
  assert.deepEqual(readRegistry, registry, 'BLOCK: reconciliation registry differs')
  assert.equal(readPlan.expectedTotalBytes, active.entries.flatMap(entry => entry.objects)
    .reduce((sum, object) => sum + object.bytes, 0), 'BLOCK: reconciliation byte budget differs')
  assert.equal(receipt.media, active.entries.length, 'BLOCK: incomplete Media reconciliation')
  assert.equal(receipt.r2, active.entries.length * 4, 'BLOCK: incomplete object reconciliation')
  const receiptDir = path.dirname(path.join(realRoot, receiptFile.path))
  for (const [name, snapshot] of [['media-snapshot.json', before.media], ['r2-snapshot.json', before.objects]]) {
    const observed = JSON.parse(await readFile(path.join(receiptDir, name)))
    assert.deepEqual(observed.entries, snapshot.entries, 'BLOCK: before-image differs from reconciliation')
    assert.deepEqual(observed.binding.scope, snapshot.binding.scope, 'BLOCK: reconciliation observation scope differs')
    assert.equal(observed.binding.preparedSha256, digest(readPrepared), 'BLOCK: reconciliation observation roster differs')
    assert.equal(observed.binding.registrySha256, digest(readRegistry), 'BLOCK: reconciliation observation registry differs')
    assert.equal(observed.status, 'PASS', 'BLOCK: incomplete reconciliation observation')
    if (name === 'media-snapshot.json') {
      assert.equal(observed.rollback, 'CONFIRMED')
      assert.deepEqual(observed.protectedState, snapshot.protectedState, 'BLOCK: protected evidence differs')
    }
  }
  const scope = binding.scope
  const protectedState = verifyPhotoCreateBeforeImage({ prepared: active, registry, scope, before,
    batchAssetIds: review.plan.batchAssetIds })
  const sourceBytes = await readFile(path.join(realRoot, inputs['source.md'].path))
  assert.equal(createHash('sha256').update(sourceBytes).digest('hex'), inputs['source.md'].sha256)
  const sourceMarkdown = sourceBytes.toString('utf8')
  const source = reviewFamilyPhotoSource({ sourceMarkdown, sourceSha256: review.plan.evidence.sourceSha256, prepared, registry, scope })
  assert.equal(protectedState.originId, review.plan.evidence.originPlanId)
  const rebuilt = buildFamilyPhotoCreateReview({ prepared, registry, scope, sourceMarkdown,
    sourceSha256: review.plan.evidence.sourceSha256, batchAssetIds: review.plan.batchAssetIds,
    mediaSnapshot: before.media, objectSnapshot: before.objects,
    current: { status: 'PASS', rollback: 'CONFIRMED', target: readPlan.target, slug: scope.slug, locale: scope.locale,
      ownerCount: 0, versionCount: 0, originPlanSlug: source.originPlanSlug, originPlanId: protectedState.originId,
      receiptSha256: review.plan.evidence.currentReceiptSha256 } })
  const { inputSha256: _inputSha256, ...approved } = review
  assert.deepEqual(rebuilt, approved, 'BLOCK: review differs from before-image')
  familyPhotoWriterBatches(review)
}
