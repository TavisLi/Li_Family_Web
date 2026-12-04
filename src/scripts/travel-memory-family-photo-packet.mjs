import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readFile, realpath, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { assertFamilyPhotoImportApproval, familyPhotoBatchApproval } from './family-photo-import-approval.mjs'
import { importPhotoBinding, importRoster } from '../lib/data/family-photo-import-roster.ts'
import { readDatabaseUri } from './family-photo-database-credential.mjs'
import { MetadataSocket } from './family-photo-metadata-socket.mjs'
import { loadSelectCa } from './family-photo-select-ca.mjs'
import { assertSelectClientConfig, prepareSelectDatabaseUri, selectConnectionConfig, selectTlsPeerEvidence } from './family-photo-select-tls.mjs'
import { validateHandoffScope } from './family-photo-keychain-scope.mjs'
import { handoffInputNames, verifyFamilyPhotoHandoffEvidence } from './family-photo-handoff-evidence.mjs'
import { manifestHash, verifyManifestFiles } from './run-contract.mjs'
import { exactFamilyMediaSelect, exactFamilyMediaVisibilitySelect } from './travel-memory-family-media-read.mjs'
import { verifyPhotoCreateBeforeImage } from './travel-memory-family-photo-before-image.mjs'
import { familyPhotoPreservationSql } from './travel-memory-family-photo-preservation.mjs'
import { bindFamilyPhotoProductionContext } from './travel-memory-family-photo-production-context.mjs'
import { familyPhotoWriterBatches } from './travel-memory-family-photo-writer.mjs'
import { buildFamilyPhotoCreateReview, familyPhotoWrites, projectFamilyPhotoBatch, reviewFamilyPhotoSource } from './travel-memory-family-photo-reconcile.mjs'

const target = 'iujasyrvypdcmkmorcud/postgres/public'
const caseId = 'TA-MEM-REAL-001'
const entrypoint = 'src/scripts/run-family-photo-production.mjs'
const slug = '202607-chongqing-yangtze-river-memory'
const credentialSource = '/Users/tien-hsinglee/Project/li-family-web/.env'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const digestPattern = /^[a-f0-9]{64}$/
const sql = [exactFamilyMediaVisibilitySelect, exactFamilyMediaSelect, familyPhotoPreservationSql].join(';\n')
const worker = `import { runFamilyPhotoProductionWorker } from '../../src/scripts/run-family-photo-production-worker.mjs'
import { bindFamilyPhotoPacket } from '../../src/scripts/travel-memory-family-photo-packet.mjs'
const [directory, expectedManifest, expectedApproval] = process.argv.slice(2)
const root = process.cwd()
process.exitCode = await runFamilyPhotoProductionWorker({ root, directory, expectedManifest, expectedApproval,
  bind: input => bindFamilyPhotoPacket({ root, directory, ...input }) })
`
const scopedPayloadFiles = ['payload-import-grant.json', 'payload-import-roster.json']
const packetFiles = [...handoffInputNames.filter(name => name !== 'before.json'),
  'credential-evidence.json', 'handoff-plan.json', 'payload-handoff-local-plan.json', 'keychain-helper']
const runtimeFiles = ['src/lib/data/family-photo-import-roster.ts', 'package.json', 'pnpm-lock.yaml', 'tsconfig.json',
  'src/payload/family-media.ts', 'src/payload/payload-types.ts',
  ...['family-photo-import-approval.mjs', 'family-photo-database-credential.mjs', 'family-photo-metadata-socket.mjs', 'family-photo-select-ca.mjs',
    'family-photo-select-tls.mjs', 'family-photo-handoff-evidence.mjs', 'family-photo-keychain-scope.mjs', 'family-photo-keychain-plan.mjs',
    'family-photo-keychain-form.mjs', 'family-photo-keychain-handoff.mjs', 'travel-memory-family-photo-keychain.swift',
    'issue134-additive-history.mjs', 'issue134-transaction-io.mjs', 'run-contract.mjs', 'run-executor-terminal.mjs',
    'run-family-photo-production.mjs', 'run-family-photo-production-worker.mjs', 'travel-memory-family-media-read.mjs',
    'travel-memory-family-photo-before-image.mjs', 'travel-memory-family-photo-intake.mjs',
    'travel-memory-family-photo-object-read.mjs', 'travel-memory-family-photo-packet.mjs',
    'travel-memory-family-photo-payload-io.mjs', 'travel-memory-family-photo-preservation.mjs',
    'travel-memory-family-photo-production-adapter.mjs', 'travel-memory-family-photo-production-context.mjs',
    'travel-memory-family-photo-r2-io.mjs', 'travel-memory-family-photo-reconcile.mjs', 'travel-memory-family-photo-writer.mjs',
    'travel-memory-media-registry.ts', 'travel-memory-media-transfer.mjs', 'travel-memory-review.mjs',
    'travel-memory-source-v2.ts', 'travel-memory-verified-media-read.mjs'].map(name => 'src/scripts/' + name)]

async function privateDirectory(root, directory) {
  assert.equal(await realpath(root), root)
  const relative = path.relative(root, directory)
  assert.match(relative, /^\.travel-media-staging\/[A-Za-z0-9_-]+$/)
  assert.equal(await realpath(directory), directory)
  const stat = await lstat(directory, { bigint: true })
  assert(stat.isDirectory() && stat.uid === BigInt(process.getuid()) && (stat.mode & 0o077n) === 0n)
  return { relative, identity: { device: String(stat.dev), inode: String(stat.ino) } }
}

async function checkedCase({ root, directory, manifest, verifyOriginals = false }) {
  const { relative, identity } = await privateDirectory(root, directory)
  const packetPath = name => path.join(relative, name)
  assert.deepEqual(manifest.artifacts.executor, { path: packetPath('worker.mjs'), sha256: sha(worker) })
  assert.deepEqual(manifest.artifacts.sql, [{ path: packetPath('observations.sql'), sha256: sha(sql) }])
  assert.equal(manifest.artifacts.backup?.path, packetPath('before.json'))
  const input = async name => {
    const file = path.join(directory, name)
    const stat = await lstat(file)
    assert(stat.isFile() && stat.uid === process.getuid() && (stat.mode & 0o077) === 0 && stat.size <= 16 * 1024 * 1024)
    const bytes = await readFile(file)
    const bound = [...manifest.artifacts.dependencies, ...manifest.artifacts.sql, manifest.artifacts.backup]
      .find(item => item.path === path.join(relative, name))
    assert.equal(sha(bytes), bound?.sha256, 'BLOCK: missing or changed packet input')
    return bytes
  }
  const json = async name => JSON.parse(await input(name))
  const [config, review, prepared, registry, sourceBytes, index, credentials, handoff, payloadHandoff, helper, limits, before] = await Promise.all([
    json('case.json'), json('review.json'), json('prepared.json'), json('registry.json'), input('source.md'),
    json('original-index.json'), json('credential-evidence.json'), json('handoff-plan.json'),
    json('payload-handoff-local-plan.json'), input('keychain-helper'), json('limits.json'),
    json('before.json'),
  ])
  const preparation = handoff.preparation
  const grantFiles = credentials.payloadGrantSha256 === undefined ? [] : scopedPayloadFiles
  assert(preparation && payloadHandoff.case === caseId, 'BLOCK: missing approved handoff evidence')
  assert.deepEqual(payloadHandoff.preparation, preparation, 'BLOCK: credential handoffs disagree on evidence')
  const externalEvidence = [preparation.ci, preparation.reconciliationPlan, preparation.reconciliation]
  const campaign = payloadHandoff.campaign
  if (grantFiles.length) {
    assert(campaign?.path?.startsWith('.travel-media-staging/') && !campaign.path.split('/').includes('..') &&
      digestPattern.test(campaign.sha256), 'BLOCK: whole-roster approval missing')
  } else assert.equal(campaign, undefined)
  const policy = await json('select-tls-policy.json')
  const externalCa = [policy.ca, policy.sourceReview].filter(item =>
    item.path !== packetPath('server-root.crt') && item.path !== packetPath('ca-review.json'))
  assert.deepEqual(manifest.artifacts.dependencies.map(item => item.path).sort(),
    [...runtimeFiles, ...[...packetFiles, ...grantFiles].map(packetPath), ...externalEvidence.map(item => item.path), ...externalCa.map(item => item.path), ...(campaign ? [campaign.path] : [])].sort(),
    'BLOCK: packet dependency closure differs')
  for (const item of externalEvidence) {
    assert(manifest.artifacts.dependencies.some(dep => dep.path === item.path && dep.sha256 === item.sha256),
      'BLOCK: sealed handoff evidence differs')
  }
  for (const name of handoffInputNames) {
    const artifact = [manifest.artifacts.backup, ...manifest.artifacts.dependencies].find(item => item.path === packetPath(name))
    assert.equal(artifact.sha256, preparation.inputs[name]?.sha256, 'BLOCK: sealed input differs from handoff evidence')
  }
  familyPhotoWriterBatches(review)
  const { plan } = review
  assert.equal(plan.target, target)
  assert.equal(plan.slug, slug)
  assert.equal(plan.locale, 'zh-TW')
  assert.equal(plan.ownerBasis, 'ZERO_OWNER_AND_VERSION')
  const scope = { environment: 'production', slug, locale: plan.locale, bucket: plan.bucket,
    accountId: plan.accountId, target: { projectRef: target.split('/')[0], database: 'postgres', schema: 'public' } }
  const sourceMarkdown = sourceBytes.toString('utf8')
  const { originPlanSlug, photos } = reviewFamilyPhotoSource({ sourceMarkdown, scope, prepared, registry, sourceSha256: plan.evidence.sourceSha256 })
  assert.ok(originPlanSlug, 'BLOCK: missing origin Plan')
  assert.equal(sha(sourceBytes), plan.evidence.sourceSha256)
  assert.equal(sha(JSON.stringify(registry)), plan.evidence.registrySha256)
  const active = plan.batchAssetIds ? projectFamilyPhotoBatch(prepared, plan.batchAssetIds) : prepared
  const protectedState = verifyPhotoCreateBeforeImage({ prepared: active, registry, scope, before, batchAssetIds: plan.batchAssetIds })
  assert.equal(protectedState.originId, plan.evidence.originPlanId)
  if (plan.batchAssetIds) {
    if (!grantFiles.length) assert.equal(prepared.entries.length, 842, 'BLOCK: full Source roster required')
    const rebuilt = buildFamilyPhotoCreateReview({ prepared, registry, scope, sourceMarkdown, sourceSha256: plan.evidence.sourceSha256,
      batchAssetIds: plan.batchAssetIds, mediaSnapshot: before.media, objectSnapshot: before.objects,
      current: { status: 'PASS', rollback: before.media.rollback, target, slug, locale: plan.locale, ownerCount: 0,
        versionCount: 0, originPlanSlug, originPlanId: protectedState.originId, receiptSha256: plan.evidence.currentReceiptSha256 } })
    const { inputSha256: _inputSha256, ...approved } = review
    assert.deepEqual(rebuilt, approved, 'BLOCK: approved batch or recovery facts drift')
  } else {
    assert.deepEqual(plan.entries, prepared.entries.map(({ assetId }) => photos.get(assetId)), 'BLOCK: approved roster drift')
  }
  assert.equal(sha(JSON.stringify(before.media)), plan.evidence.mediaSnapshotSha256)
  assert.equal(sha(JSON.stringify(before.objects)), plan.evidence.objectSnapshotSha256)
  const handoffScope = validateHandoffScope(handoff.scope)
  let payloadRoster
  if (credentials.payloadGrantSha256 !== undefined) {
    assert.match(credentials.payloadGrantSha256, digestPattern)
    assert.equal(payloadHandoff.payloadGrantSha256, credentials.payloadGrantSha256, 'BLOCK: scoped Payload grant drift')
    const grantBytes = await input('payload-import-grant.json')
    assert.equal(sha(grantBytes), credentials.payloadGrantSha256, 'BLOCK: scoped Payload configuration drift')
    const grant = JSON.parse(grantBytes)
    const entries = await json('payload-import-roster.json')
    payloadRoster = importRoster(entries)
    assert.equal(payloadRoster.root, grant.rosterRoot, 'BLOCK: scoped Payload roster drift')
    let objects = 0, bytes = 0
    for (const { key, binding } of entries) {
      const photo = photos.get('sha256:' + key)
      assert(photo && binding === importPhotoBinding(photo.altTextSha256, photo.sourcePath ?? null,
        photo.objects.map(({ sha256, bytes }) => [sha256, bytes])), 'BLOCK: scoped Payload photo binding drift')
      objects += photo.objects.length
      bytes += photo.objects.reduce((total, object) => total + object.bytes, 0)
    }
    for (const entry of plan.entries) payloadRoster.proof(entry.assetId.slice(7))
    assert.equal(grant.campaignSha256, campaign.sha256, 'BLOCK: grant approval drift')
    assert(manifest.artifacts.dependencies.some(item => item.path === campaign.path && item.sha256 === campaign.sha256),
      'BLOCK: whole-roster approval not bound')
    const campaignBytes = await readFile(path.join(root, campaign.path))
    assert.equal(sha(campaignBytes), campaign.sha256)
    const whole = JSON.parse(campaignBytes)
    assertFamilyPhotoImportApproval(whole, { target, caseId, rosterRoot: grant.rosterRoot, assets: entries.length, objects, bytes })
    familyPhotoBatchApproval(manifest, whole)
    for (const role of ['admin', 'family']) {
      assert.equal(grant[role].id, credentials[role].id)
      assert.equal(grant[role].digest, credentials[role].digest)
      assert.equal(grant.expiresAt, Date.parse(credentials[role].expiresAt))
    }
  } else {
    assert.equal(payloadHandoff.payloadGrantSha256, undefined, 'BLOCK: missing scoped Payload grant')
  }
  assert.equal(payloadHandoff.scope?.caseId, handoffScope.caseId)
  assert.equal(payloadHandoff.scope?.accountId, handoffScope.accountId)
  assert.equal(payloadHandoff.scope?.bucket, handoffScope.bucket)
  assert.deepEqual(handoff.packetIdentity, identity)
  assert.equal(handoff.packetPath, directory)
  assert.equal(handoffScope.caseId, caseId)
  assert.equal(handoffScope.accountId, scope.accountId)
  assert.equal(handoffScope.bucket, scope.bucket)
  assert.equal(handoff.files['keychain-helper'], sha(helper))
  assert((await lstat(path.join(directory, 'keychain-helper'))).mode & 0o100, 'BLOCK: helper is not executable')
  for (const [name, digest] of Object.entries(handoff.files)) {
    if (name === 'keychain-helper') continue
    assert(manifest.artifacts.dependencies.some(item => item.path === 'src/scripts/' + name && item.sha256 === digest),
      'BLOCK: Keychain source drift')
  }
  assert.deepEqual(Object.keys(handoff.files).sort(), [
    'family-photo-handoff-evidence.mjs', 'family-photo-keychain-form.mjs', 'family-photo-keychain-handoff.mjs',
    'family-photo-keychain-plan.mjs', 'family-photo-keychain-scope.mjs', 'keychain-helper', 'run-contract.mjs',
    'travel-memory-family-photo-keychain.swift',
  ])
  assert(credentials.status === 'PASS' && credentials.case === caseId && credentials.accountId === scope.accountId &&
    credentials.bucket === scope.bucket && credentials.publicAccess === 'OFF')
  assert.equal(credentials.reader.permission, 'Object Read only')
  assert.equal(credentials.parent.permission, 'Object Read & Write')
  for (const kind of ['reader', 'parent', 'admin', 'family']) {
    assert.match(credentials[kind].digest, digestPattern)
    assert(Number.isFinite(Date.parse(credentials[kind].expiresAt)) &&
      Date.parse(credentials[kind].expiresAt) >= Date.parse(manifest.approval.validFrom) + limits.deadlineMs,
      'BLOCK: credential does not cover the approved execution duration')
  }
  if (credentials.payloadGrantSha256 !== undefined) {
    assert.equal(handoff.maxLifetimeHours, 168, 'BLOCK: scoped import requires the seven-day R2 plan')
    const floor = Date.parse(manifest.approval.validFrom) + 24 * 60 * 60 * 1000
    for (const kind of ['reader', 'parent', 'admin', 'family']) {
      assert(Date.parse(credentials[kind].expiresAt) >= floor, 'BLOCK: import credentials have less than one day available')
    }
  }
  assert([credentials.admin.id, credentials.family.id].every(id => Number.isSafeInteger(id) && id > 0))
  assert.notEqual(credentials.admin.id, credentials.family.id)
  assert.notEqual(credentials.reader.digest, credentials.parent.digest)
  assert.equal(index.registrySha256, plan.evidence.registrySha256)
  assert.equal(await realpath(index.root), index.root)
  assert(path.isAbsolute(index.root) && index.root !== path.parse(index.root).root)
  const originals = new Map(index.rows.map(row => [row.assetId, row]))
  assert.equal(originals.size, prepared.entries.length)
  assert.equal(index.rows.length, originals.size)
  const loadOriginal = async id => {
    const row = originals.get(id)
    const file = path.resolve(index.root, row.relativeOriginals[0])
    assert(file.startsWith(index.root + path.sep) && await realpath(file) === file)
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await handle.stat()
      assert(stat.isFile() && stat.size === row.byteSize)
      const bytes = Buffer.alloc(row.byteSize)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
        assert(bytesRead > 0)
        offset += bytesRead
      }
      assert.equal(sha(bytes), id.slice(7))
      return bytes
    } finally { await handle.close() }
  }
  for (const entry of plan.entries) {
    const { assetId, objects } = entry
    const row = originals.get(assetId)
    assert.equal(row?.byteSize, objects[0].bytes)
    assert(Array.isArray(row.relativeOriginals) && typeof row.relativeOriginals[0] === 'string' &&
      !path.isAbsolute(row.relativeOriginals[0]) && !row.relativeOriginals[0].split('/').includes('..'))
    if (verifyOriginals && familyPhotoWrites(entry).length) await loadOriginal(assetId)
  }
  for (const name of ['select-tls-policy.json', 'ca-review.json', 'server-root.crt']) await input(name)
  assert.equal(policy.ca.sha256, sha(await input('server-root.crt')))
  assert.equal(policy.sourceReview.sha256, sha(await input('ca-review.json')))
  const { db } = config
  assert.match(db.host, /^[a-z0-9-]+\.pooler\.supabase\.com$/)
  assert.match(db.loginRole, /^[a-z_][a-z0-9_]*$/)
  assert.equal(db.effectiveRole, db.loginRole)
  assert.equal(db.port, 6543)
  assert.match(config.deploymentSha256, digestPattern)
  assert.match(config.schemaSha256, digestPattern)
  assert.match(config.providerEvidenceSha256, digestPattern)
  const exampleUri = prepareSelectDatabaseUri(`postgresql://${db.loginRole}.${scope.target.projectRef}:fixture@${db.host}:${db.port}/postgres`)
  await loadSelectCa(manifest, root, exampleUri)
  return { planPath: path.join(relative, 'review.json'), review, prepared, registry, sourceMarkdown, originPlanSlug,
    credentialEvidence: credentials, payloadRoster, keychainHelper: { path: path.join(directory, 'keychain-helper'), sha256: sha(helper), scope: handoffScope },
    loadOriginal, protectedState, db }
}

export async function bindFamilyPhotoPacket({ root, directory, manifest, guard, signal, endMs }) {
  const { db, protectedState, ...inputs } = await checkedCase({ root, directory, manifest })
  const require = createRequire(path.join(root, 'package.json'))
  const fromAdapter = createRequire(require.resolve('@payloadcms/db-postgres'))
  assert.equal(fromAdapter('pg/package.json').version, '8.20.0')
  const { Client } = fromAdapter('pg')
  return bindFamilyPhotoProductionContext({ ...inputs, guard, signal, endMs, expectedProtectedState: protectedState,
    async makeDb() {
      guard()
      const uri = prepareSelectDatabaseUri(await readDatabaseUri(credentialSource))
      const ca = await loadSelectCa(manifest, root, uri)
      const raw = new MetadataSocket()
      const config = { ...selectConnectionConfig(uri, ca), stream: raw }
      assert.deepEqual([config.host, config.port, config.user], [db.host, db.port, `${db.loginRole}.${target.split('/')[0]}`])
      const client = new Client(config)
      assertSelectClientConfig(client, config)
      return { Client, client, raw, reader: { database: 'postgres', loginRole: db.loginRole, effectiveRole: db.effectiveRole },
        verifyPeer: peer => selectTlsPeerEvidence(peer, db.host).status === 'PASS' }
    },
    async saveEvidence(name, body) {
      const handle = await open(path.join(directory, 'attempt-01', name), 'wx', 0o600)
      try { await handle.writeFile(JSON.stringify(body) + '\n'); await handle.sync() }
      finally { await handle.close() }
    },
  })
}

// Offline only. The Human approval record is provided separately after reviewing the manifest SHA.
export async function sealFamilyPhotoPacket({ root, directory, runId, validFrom, validUntil }) {
  const { relative } = await privateDirectory(root, directory)
  const artifact = async file => ({ path: file, sha256: sha(await readFile(path.join(root, file))) })
  const output = (name, bytes) => writeFile(path.join(directory, name), bytes, { mode: 0o600, flag: 'wx' })
  const packetPath = name => path.join(relative, name)
  const { packageManager } = JSON.parse(await readFile(path.join(root, 'package.json')))
  const review = JSON.parse(await readFile(path.join(directory, 'review.json')))
  const { deadlineMs } = JSON.parse(await readFile(path.join(directory, 'limits.json')))
  const credentials = JSON.parse(await readFile(path.join(directory, 'credential-evidence.json')))
  const grantFiles = credentials.payloadGrantSha256 === undefined ? [] : scopedPayloadFiles
  const payloadPlan = JSON.parse(await readFile(path.join(directory, 'payload-handoff-local-plan.json')))
  const campaign = grantFiles.length ? payloadPlan.campaign : undefined
  const { preparation } = JSON.parse(await readFile(path.join(directory, 'handoff-plan.json')))
  const policy = JSON.parse(await readFile(path.join(directory, 'select-tls-policy.json')))
  const { scope: handoffScope } = JSON.parse(await readFile(path.join(directory, 'handoff-plan.json')))
  await verifyFamilyPhotoHandoffEvidence(root, preparation, handoffScope)
  assert(Number.isSafeInteger(deadlineMs) && deadlineMs > 0 && deadlineMs <= 10800000)
  const approvalWindowMs = Date.parse(validUntil) - Date.parse(validFrom)
  assert(approvalWindowMs > deadlineMs + 3000)
  assert(approvalWindowMs <= 7 * 24 * 60 * 60 * 1000, 'BLOCK: Production media approval exceeds the seven-day default')
  const manifest = { version: 1, runId, environment: 'production', target,
    runtime: { node: process.versions.node, pnpm: packageManager.slice(5), bootstrap: { entrypoint, envNames: [] }, schemaPush: 'disabled' },
    scope: { include: [caseId, review.plan.batchAssetIds
      ? `Exact batch: ${review.plan.entries.length} photos, ${review.limits.mediaCreates} Media creates, ${review.limits.storagePuts} conditional PUTs and independent readback (up to 3 attempts per settled transient R2 GET)`
      : '842 new private photos and independent preservation readback'],
      exclude: ['draft content', 'deployment', 'release', 'cleanup', ...(review.plan.batchAssetIds
        ? ['existing Media changes', 'existing object changes'] : ['recovery mutation'])],
      expectedEffects: ['travel-memory-family-photo-create'], stopConditions: ['drift', 'conflict', 'warning', 'deadline', 'unknown'],
      baseline: 'Add-only before-image and case evidence bound by artifact SHA-256' },
    artifacts: { executor: { path: packetPath('worker.mjs'), sha256: sha(worker) },
      sql: [{ path: packetPath('observations.sql'), sha256: sha(sql) }],
      backup: await artifact(packetPath('before.json')),
      dependencies: [...await Promise.all([...runtimeFiles, ...[...packetFiles, ...grantFiles].map(packetPath)].map(artifact)),
        preparation.ci, preparation.reconciliationPlan, preparation.reconciliation,
        ...(campaign ? [campaign] : []),
        ...[policy.ca, policy.sourceReview].filter(item =>
          item.path !== packetPath('server-root.crt') && item.path !== packetPath('ca-review.json'))
          .map(({ path: file, sha256 }) => ({ path: file, sha256 }))] },
    approval: { action: 'production-media', allowed: ['production-media'],
      excluded: ['production-content', 'production-migration', 'release', 'destructive-cleanup'], validFrom, validUntil },
  }
  const manifestSha256 = manifestHash(manifest)
  await checkedCase({ root, directory, manifest, verifyOriginals: true })
  await output('observations.sql', sql)
  await output('worker.mjs', worker)
  await verifyManifestFiles(manifest, root)
  await output('ledger.json', JSON.stringify({ version: 1, runId, manifestSha256, events: [] }) + '\n')
  await output('manifest.json', JSON.stringify(manifest, null, 2) + '\n')
  if (campaign) {
    const bytes = await readFile(path.join(root, campaign.path))
    assert.equal(sha(bytes), campaign.sha256)
    const approval = familyPhotoBatchApproval(manifest, JSON.parse(bytes))
    await output('approval.json', JSON.stringify(approval, null, 2) + '\n')
  }
  return manifestSha256
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [directory, runId, validFrom, validUntil, ...rest] = process.argv.slice(2)
    assert(!rest.length && directory && runId && validFrom && validUntil)
    const manifestSha256 = await sealFamilyPhotoPacket({ root: process.cwd(), directory: path.resolve(directory), runId, validFrom, validUntil })
    console.log(JSON.stringify({ status: 'SEALED_OFFLINE', manifestSha256 }))
  } catch {
    console.error('BLOCK: private photo packet did not seal')
    process.exitCode = 1
  }
}
