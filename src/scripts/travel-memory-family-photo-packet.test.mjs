import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, X509Certificate } from 'node:crypto'
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

import { importPhotoBinding, importRoster } from '../lib/data/family-photo-import-roster.ts'
import { familyPhotoObjectKey, familyPhotoVariants } from '../payload/family-media.ts'
import { admitFamilyPhotoProduction } from './run-family-photo-production.mjs'
import { fixtureHandoffEvidence } from './fixtures/family-photo-handoff-evidence.mjs'
import { capturePhotoCreateBeforeImage, projectFamilyPhotoBeforeImage, verifyPhotoCreateBeforeImage } from './travel-memory-family-photo-before-image.mjs'
import { sealFamilyPhotoPacket } from './travel-memory-family-photo-packet.mjs'
import { buildFamilyPhotoCreateReview, familyPhotoObservationBinding } from './travel-memory-family-photo-reconcile.mjs'
import { familyPhotoWriterLimits } from './travel-memory-family-photo-writer.mjs'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const root = await realpath(process.cwd())

test('offline seal binds an exact recovery batch and before-image to #105 admission', async t => {
  const staging = path.join(root, '.travel-media-staging')
  await mkdir(staging, { mode: 0o700, recursive: true })
  const directory = await mkdtemp(path.join(staging, 'packet-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const put = (name, data) => writeFile(path.join(directory, name),
    typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data), { mode: 0o600 })
  const originals = path.join(directory, 'originals')
  await mkdir(originals, { mode: 0o700 })
  const scope = { environment: 'production', slug: '202607-chongqing-yangtze-river-memory', locale: 'zh-TW',
    accountId: 'a'.repeat(32), bucket: 'synthetic-bucket',
    target: { projectRef: 'iujasyrvypdcmkmorcud', database: 'postgres', schema: 'public' } }
  const target = Object.values(scope.target).join('/')
  const { assets: count, bytes } = familyPhotoWriterLimits
  const altText = 'Synthetic photo'
  const assets = [], entries = [], rows = []
  const originalBytes = 16
  const derivativeBytes = bytes - count * originalBytes
  for (let n = 0; n < count; n++) {
    const data = Buffer.alloc(originalBytes)
    data.writeUInt32BE(n)
    const assetId = 'sha256:' + sha(data), filename = n + '.jpg'
    await put(path.join('originals', filename), data)
    assets.push({ assetId, filename, files: [filename], mimeType: 'image/jpeg', width: 1, height: 1,
      byteSize: originalBytes, provenance: 'local-file', locators: [] })
    rows.push({ assetId, byteSize: originalBytes, relativeOriginals: [filename] })
    entries.push({ assetId, altTextSha256: sha(altText), objects: familyPhotoVariants.map((variant, i) => ({
      variant, key: familyPhotoObjectKey(assetId.slice(7), variant), mimeType: 'image/jpeg',
      sha256: i === 0 ? assetId.slice(7) : 'b'.repeat(64),
      bytes: i === 0 ? originalBytes : Math.floor(derivativeBytes / (count * 3)) +
        Number(n * 3 + i - 1 < derivativeBytes % (count * 3)),
    })) })
  }
  const prepared = { slug: scope.slug, assets: count, objectCount: count * 4,
    originalBytes: count * originalBytes, derivativeBytes, entries }
  const registry = { version: 1, travelSlug: scope.slug, assets }
  const sourceMarkdown = ['---', 'sourceVersion: 2', 'locale: zh-TW', 'title: Synthetic packet', 'slug: ' + scope.slug,
    'startDate: "2026-01-01"', 'endDate: "2026-01-01"', 'isPrivate: true', 'originPlan: fixture-plan', '---', '',
    ...entries.flatMap(({ assetId }) => ['```memory-media', 'assetId: ' + assetId, 'type: photo', 'altText: ' + altText, '```', '']),
  ].join('\n')
  const binding = familyPhotoObservationBinding({ prepared, registry, scope })
  const before = { media: { status: 'PASS', rollback: 'CONFIRMED', binding,
    protectedState: { originId: 42, protectedSha256: 'c'.repeat(64) },
    entries: entries.map(({ assetId }) => ({ assetId, media: { state: 'ABSENT_CONFIRMED' } })) },
  objects: { status: 'PASS', binding, entries: entries.map(({ assetId, objects }) =>
    ({ assetId, objects: objects.map(({ key }) => ({ key, state: 'ABSENT_CONFIRMED' })) })) } }
  assert.deepEqual(await capturePhotoCreateBeforeImage({ prepared, registry, scope }, {
    observeMedia: async () => before.media,
    observeObjects: async () => before.objects,
  }), before)
  const conflicted = structuredClone(before)
  conflicted.objects.entries[0].objects[0].state = 'UNKNOWN'
  assert.throws(() => verifyPhotoCreateBeforeImage({ prepared, registry, scope, before: conflicted }))
  const batchAssetIds = [entries[1].assetId]
  const batchBefore = projectFamilyPhotoBeforeImage({ prepared, registry, scope, before, batchAssetIds })
  batchBefore.objects.entries[0].objects[0] = { ...entries[1].objects[0], state: 'FOUND' }
  const review = buildFamilyPhotoCreateReview({ prepared, registry, scope, sourceMarkdown, sourceSha256: sha(sourceMarkdown),
    batchAssetIds, mediaSnapshot: batchBefore.media, objectSnapshot: batchBefore.objects,
    current: { status: 'PASS', rollback: 'CONFIRMED', target, slug: scope.slug, locale: scope.locale,
      ownerCount: 0, versionCount: 0, originPlanSlug: 'fixture-plan', originPlanId: 42, receiptSha256: 'a'.repeat(64) } })
  assert.equal(review.counts.REVIEW_RECOVERY, 1)
  assert.deepEqual(review.plan.entries[0].missingKeys, entries[1].objects.slice(1).map(object => object.key))
  assert.equal(review.limits.storagePuts, 3)
  const item = await lstat(directory, { bigint: true })
  const helper = '#!/bin/sh\nexit 1\n'
  await put('keychain-helper', helper)
  await chmod(path.join(directory, 'keychain-helper'), 0o700)
  const names = ['family-photo-keychain-form.mjs', 'family-photo-keychain-handoff.mjs', 'family-photo-keychain-plan.mjs',
    'family-photo-keychain-scope.mjs', 'travel-memory-family-photo-keychain.swift', 'family-photo-handoff-evidence.mjs', 'run-contract.mjs']
  const files = { 'keychain-helper': sha(helper), ...Object.fromEntries(await Promise.all(names.map(async name =>
    [name, sha(await readFile(path.join(root, 'src/scripts', name)))]))) }
  const caseId = 'TA-MEM-REAL-001'
  const host = 'fixture.pooler.supabase.com'
  const shaFixture = 'f'.repeat(64)
  const expiresAt = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString()
  const handoff = { maxLifetimeHours: 168, packetPath: directory, packetIdentity: { device: String(item.dev), inode: String(item.ino) }, files,
    scope: { caseId, accountId: scope.accountId, bucket: scope.bucket, keychainAccount: 'fixture' } }
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=Fixture',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-keyout', path.join(originals, 'fixture.key'),
    '-out', path.join(directory, 'server-root.crt')], { stdio: 'ignore' })
  const caFile = path.join(directory, 'server-root.crt')
  await chmod(caFile, 0o600)
  const cert = await readFile(caFile)
  const ca = { path: path.relative(root, caFile), sha256: sha(cert), derSha256: sha(new X509Certificate(cert).raw) }
  const caReview = { projectRef: scope.target.projectRef, sha256: ca.sha256, derSha256: ca.derSha256, ca: true, selfSignatureValid: true,
    sourceDashboard: `https://supabase.com/dashboard/project/${scope.target.projectRef}/database/settings`, checkedAt: new Date().toISOString() }
  const raw = value => JSON.stringify(value)
  const sourceReview = { path: path.relative(root, path.join(directory, 'ca-review.json')), sha256: sha(raw(caReview)) }
  const policy = { version: 1, mode: 'verify-full', target, servername: host, port: 6543,
    connectionMode: 'shared-transaction-pooler', trust: 'reviewed-project-ca-only', fallbackAllowed: false, ca, sourceReview }
  const credentialEvidence = { status: 'PASS', case: caseId, bucket: scope.bucket, accountId: scope.accountId,
    publicAccess: 'OFF', admin: { id: 1, digest: 'a'.repeat(64), expiresAt }, family: { id: 2, digest: 'b'.repeat(64), expiresAt },
    reader: { permission: 'Object Read only', digest: 'c'.repeat(64), expiresAt },
    parent: { permission: 'Object Read & Write', digest: 'd'.repeat(64), expiresAt } }
  const window = { validFrom: new Date(Date.now() - 1000).toISOString(), validUntil: expiresAt }
  const photo = entries[1]
  const roster = [{ key: photo.assetId.slice(7), binding: importPhotoBinding(photo.altTextSha256, null,
    photo.objects.map(({ sha256, bytes }) => [sha256, bytes])) }]
  const { root: rosterRoot } = importRoster(roster)
  const campaign = { source: 'Synthetic whole-roster decision', action: 'production-media', target, caseId, rosterRoot,
    maxAssets: 1, maxObjects: photo.objects.length, maxBytes: photo.objects.reduce((total, object) => total + object.bytes, 0),
    ...window, revoked: false }
  const campaignBinding = { path: path.relative(root, path.join(directory, 'campaign.json')), sha256: sha(raw(campaign)) }
  const grant = { admin: credentialEvidence.admin, family: credentialEvidence.family, rosterRoot,
    campaignSha256: campaignBinding.sha256, expiresAt: Date.parse(expiresAt) }
  credentialEvidence.payloadGrantSha256 = sha(raw(grant))
  const inputs = { 'payload-import-grant.json': grant, 'payload-import-roster.json': roster, 'campaign.json': campaign, 'case.json': { deploymentSha256: shaFixture, schemaSha256: shaFixture, providerEvidenceSha256: shaFixture,
    db: { host, port: 6543, loginRole: 'fixture', effectiveRole: 'fixture' } }, 'review.json': review, 'prepared.json': prepared,
  'registry.json': registry, 'source.md': sourceMarkdown, 'before.json': batchBefore, 'handoff-plan.json': handoff,
  'credential-evidence.json': credentialEvidence, 'select-tls-policy.json': policy, 'ca-review.json': caReview,
  'original-index.json': { root: originals, registrySha256: sha(raw(registry)), rows }, 'limits.json': { deadlineMs: 5000 } }
  await Promise.all(Object.entries(inputs).map(([name, data]) => put(name, data)))
  // A reopened handoff retains the previously reviewed TLS policy paths.
  const previousCa = path.join(originals, 'previous-ca.crt')
  const previousReview = path.join(originals, 'previous-ca-review.json')
  await writeFile(previousCa, cert, { mode: 0o600 })
  await writeFile(previousReview, raw(caReview), { mode: 0o600 })
  policy.ca.path = path.relative(root, previousCa)
  policy.sourceReview.path = path.relative(root, previousReview)
  await put('select-tls-policy.json', policy)
  handoff.preparation = await fixtureHandoffEvidence(root, directory, false)
  await put('handoff-plan.json', handoff)
  const payloadPlan = { case: caseId, scope: handoff.scope, preparation: handoff.preparation,
    payloadGrantSha256: credentialEvidence.payloadGrantSha256, campaign: campaignBinding }
  await put('payload-handoff-local-plan.json', { ...payloadPlan, preparation: { ...handoff.preparation, commit: shaFixture.slice(0, 40) } })
  await assert.rejects(sealFamilyPhotoPacket({ root, directory, runId: 'synthetic', ...window }), /handoffs disagree/)
  await put('payload-handoff-local-plan.json', payloadPlan)
  credentialEvidence.admin.expiresAt = new Date(Date.now() + 180000).toISOString()
  await put('credential-evidence.json', credentialEvidence)
  await assert.rejects(sealFamilyPhotoPacket({ root, directory, runId: 'synthetic', ...window }))
  credentialEvidence.admin.expiresAt = expiresAt
  await put('credential-evidence.json', credentialEvidence)
  const expectedManifest = await sealFamilyPhotoPacket({ root, directory, runId: 'synthetic', ...window })
  const admission = { root, directory, expectedManifest, expectedApproval: 'e'.repeat(64) }
  await assert.rejects(admitFamilyPhotoProduction(admission), /Human record checksum changed/)
  const manifest = JSON.parse(await readFile(path.join(directory, 'manifest.json')))
  assert.match(manifest.scope.include[1], /1 photos, 1 Media creates, 3 conditional PUTs/)
  const approval = await readFile(path.join(directory, 'approval.json'))
  assert.equal(JSON.parse(approval).source, campaign.source)
  admission.expectedApproval = sha(approval)
  await admitFamilyPhotoProduction(admission)
  await put('campaign.json', { ...campaign, revoked: true })
  await assert.rejects(admitFamilyPhotoProduction(admission), /artifact bytes changed/)
  await put('campaign.json', campaign)
  await writeFile(previousReview, '{}')
  await assert.rejects(admitFamilyPhotoProduction(admission), /artifact bytes changed/)
  await writeFile(previousReview, raw(caReview))
  const ci = await readFile(path.join(root, handoff.preparation.ci.path))
  await put('ci-receipt.json', '{}')
  await assert.rejects(admitFamilyPhotoProduction(admission), /artifact bytes changed/)
  await put('ci-receipt.json', ci)
  await put('keychain-helper', helper + '# drift\n')
  await assert.rejects(admitFamilyPhotoProduction(admission), /artifact bytes changed/)
})
