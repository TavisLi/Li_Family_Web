import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tsImport } from 'tsx/esm/api'
import { handoffInputNames } from '../family-photo-handoff-evidence.mjs'

export const fixtureGit = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()

export function initHandoffFixtureRepo(root) {
  fixtureGit(root, 'init', '-q')
  fixtureGit(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgSign=false',
    'commit', '-q', '--allow-empty', '-m', 'fixture')
}

export async function fixtureHandoffEvidence(root, directory, writeInputs = true, caseId = 'TA-MEM-REAL-001') {
  const commit = fixtureGit(root, 'rev-parse', 'HEAD')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const put = async (name, content) => {
    const file = path.join(directory, name)
    if (content !== undefined) await writeFile(file, JSON.stringify(content), { mode: 0o600 })
    return { path: path.relative(root, file), sha256: createHash('sha256').update(await readFile(file)).digest('hex') }
  }
  const ci = await put('ci-receipt.json', { path: '.github/workflows/ci.yml', id: 42,
    status: 'completed', conclusion: 'success', head_sha: commit })
  if (writeInputs) {
    const { familyPhotoObjectKey, familyPhotoVariants } = await tsImport('../../payload/family-media.ts', import.meta.url)
    const { familyPhotoObservationBinding, buildFamilyPhotoCreateReview } = await tsImport('../travel-memory-family-photo-reconcile.mjs', import.meta.url)
    const sha = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex')
    const assetId = 'sha256:' + '1'.repeat(64), slug = 'fixture-family', altText = 'Synthetic photo'
    const scope = { environment: 'production', slug, locale: 'zh-TW', accountId: '1'.repeat(32),
      bucket: 'fixture-a-bucket', target: { projectRef: 'p'.repeat(20), database: 'postgres', schema: 'public' } }
    const entry = { assetId, altTextSha256: sha(altText), objects: familyPhotoVariants.map((variant, index) => ({
      key: familyPhotoObjectKey(assetId.slice(7), variant), variant, bytes: index ? 50 : 100,
      sha256: index ? 'c'.repeat(64) : assetId.slice(7), mimeType: 'image/jpeg',
    })) }
    const prepared = { slug, assets: 1, entries: [entry], objectCount: 4, originalBytes: 100, derivativeBytes: 150 }
    const registry = { version: 1, travelSlug: slug, assets: [{ assetId, filename: 'fixture.jpeg',
      files: ['fixture.jpeg'], byteSize: 100, mimeType: 'image/jpeg', width: 100, height: 100, provenance: 'local-file', locators: [] }] }
    const source = ['---', 'sourceVersion: 2', 'locale: zh-TW', 'title: Synthetic packet', 'slug: ' + slug,
      'startDate: "2026-01-01"', 'endDate: "2026-01-01"', 'isPrivate: true', 'originPlan: fixture-plan', '---', '',
      '```memory-media', 'assetId: ' + assetId, 'type: photo', 'altText: ' + altText, '```', ''].join('\n')
    const binding = familyPhotoObservationBinding({ prepared, registry, scope })
    const before = { media: { status: 'PASS', rollback: 'CONFIRMED', binding,
      protectedState: { originId: 42, protectedSha256: 'c'.repeat(64) }, entries: [{ assetId, media: { state: 'ABSENT_CONFIRMED' } }] },
    objects: { status: 'PASS', binding, entries: [{ assetId, objects: entry.objects.map(({ key }) => ({ key, state: 'ABSENT_CONFIRMED' })) }] } }
    const target = Object.values(scope.target).join('/')
    const review = buildFamilyPhotoCreateReview({ prepared, registry, scope, sourceMarkdown: source, sourceSha256: sha(source),
      batchAssetIds: [assetId], mediaSnapshot: before.media, objectSnapshot: before.objects,
      current: { status: 'PASS', rollback: 'CONFIRMED', target, slug, locale: scope.locale,
        ownerCount: 0, versionCount: 0, originPlanSlug: 'fixture-plan', originPlanId: 42, receiptSha256: 'a'.repeat(64) } })
    for (const name of handoffInputNames) await put(name, { fixture: name })
    for (const [name, value] of Object.entries({ 'prepared.json': prepared, 'registry.json': registry,
      'before.json': before, 'review.json': review })) await put(name, value)
    await writeFile(path.join(directory, 'source.md'), source)
  }
  const inputs = Object.fromEntries(await Promise.all(handoffInputNames.map(async name =>
    [name, await put(name)])))
  const prepared = JSON.parse(await readFile(path.join(directory, 'prepared.json')))
  const registry = JSON.parse(await readFile(path.join(directory, 'registry.json')))
  const before = JSON.parse(await readFile(path.join(directory, 'before.json')))
  const { projectFamilyPhotoBatch, familyPhotoObservationBinding } = await tsImport('../travel-memory-family-photo-reconcile.mjs', import.meta.url)
  const review = JSON.parse(await readFile(path.join(directory, 'review.json')))
  const active = review.plan.batchAssetIds ? projectFamilyPhotoBatch(prepared, review.plan.batchAssetIds) : prepared
  const readPrepared = { ...active }
  const readPreparedPath = path.join(directory, 'observed-prepared.json')
  const readRegistryPath = path.join(directory, 'observed-registry.json')
  await writeFile(readPreparedPath, JSON.stringify(readPrepared))
  await writeFile(readRegistryPath, JSON.stringify(registry))
  const hash = bytes => createHash('sha256').update(bytes).digest('hex')
  const scope = before.media.binding.scope
  const readPlan = { kind: 'ONE_ATTEMPT_PRODUCTION_READ', case: caseId, checkout: root, target: review.plan.target,
    r2: { accountId: scope.accountId, bucket: scope.bucket }, prepared: readPreparedPath, registry: readRegistryPath,
    expectedTotalBytes: active.entries.flatMap(entry => entry.objects).reduce((sum, object) => sum + object.bytes, 0),
    files: [{ file: readPreparedPath, hash: hash(await readFile(readPreparedPath)) },
      { file: readRegistryPath, hash: hash(await readFile(readRegistryPath)) }] }
  const reconciliationPlan = await put('reconciliation-plan.json', readPlan)
  const reconciliation = await put('reconciliation-receipt.json', { status: 'PASS', rollback: 'CONFIRMED',
    planSha256: reconciliationPlan.sha256, media: active.entries.length, r2: active.entries.length * 4 })
  const binding = familyPhotoObservationBinding({ prepared: readPrepared, registry, scope })
  await put('media-snapshot.json', { ...before.media, binding })
  await put('r2-snapshot.json', { ...before.objects, binding })
  return { commit, ci, reconciliationPlan, reconciliation, inputs }
}
