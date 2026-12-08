import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { sql } from '@payloadcms/db-postgres'
import { isDeepStrictEqual } from 'node:util'
import { commitTransaction, initTransaction, killTransaction, type PayloadRequest } from 'payload'
import { reconcileTravelGeo, canonicalGeo } from '../lib/travel-geo-value'
import { travelAtlasOwnerIdentity, type TravelAtlasOwnerTuple } from '../lib/travel-atlas'
import { canManageContent } from '../payload/access/is-admin'
import { geoRecord, preserveUntranslatedGeoTitle } from '../payload/collections/travel-geo'
import { preserveTravelRouteIdentity } from '../payload/collections/travel-slug-guard'
import { lockTravelGeoRequest } from '../payload/collections/travel-geo-lock'
import { requireIsolatedMemoryGeoDatabase } from '../payload/collections/travel-memory-geo-isolation'
import { geoApprovalValue, geoContent, geoRows, geoRowPatch, geoReviewRevision, readGeoReviewTarget } from '../payload/collections/travel-geo-review'

import { currentState, evaluateAuthorization, manifestHash, verifyManifestFiles } from './run-contract.mjs'
import { fileEvidenceSink } from './run-executor-evidence.mjs'

type Row = Record<string, unknown>
type Kind = 'plan' | 'memory'

export function prepareTravelGeoWrite(kind: Kind, doc: Row, envelope: unknown, owner: TravelAtlasOwnerTuple, source: unknown, initializeMemory = false) {
  const identity = travelAtlasOwnerIdentity(owner)
  const entry = geoRows(doc, kind, initializeMemory).find(item => travelAtlasOwnerIdentity(item.owner) === identity)
  if (!entry) throw new Error('Exact geo owner not found; reviewed identity mapping required')
  const base = geoRecord(envelope)
  const baselines = geoRecord(base?.atlasGeoV1)
  const current = geoContent(entry.geo)
  if (initializeMemory) {
    if (kind !== 'memory' || (envelope != null && !base) ||
      (base && Object.hasOwn(base, 'atlasGeoV1') && !baselines) ||
      (baselines && Object.hasOwn(baselines, identity)) ||
      !isDeepStrictEqual(current, geoContent(null)) || geoApprovalValue(entry.geo.approval) ||
      (entry.row.geo != null && !geoRecord(entry.row.geo)) ||
      Object.keys(entry.geo).some(key => !Object.hasOwn(current, key) && key !== 'approval')) {
      throw new Error('First Memory Geo requires an empty Moment and no owner Base')
    }
    const value = JSON.parse(canonicalGeo(source)) as Row
    return { action: 'update' as const, beforeImage: current, patch: value,
      nextBase: { ...base, atlasGeoV1: { ...baselines, [identity]: value } } }
  }
  const result = reconcileTravelGeo(source, baselines?.[identity], current)
  return {
    ...result, beforeImage: structuredClone(current),
    patch: result.action === 'update' ? result.value as Row : undefined,
    nextBase: result.base === baselines?.[identity] ? envelope : { ...base, atlasGeoV1: { ...baselines, [identity]: result.base } },
  }
}

// Deliberately separate from the legacy importers. Caller supplies an exact
// reviewed identity, all-locale Source and a revision from the same inventory.
export async function writeTravelGeo(req: PayloadRequest, kind: Kind, id: number, owner: TravelAtlasOwnerTuple, source: unknown, expectedRevision: string, options?: { initializeMemory: true }) {
  if (!canManageContent({ user: req.user })) throw new Error('Admin-controlled geo import required')
  if (options && (process.env.NODE_ENV === 'production' || process.env.TRAVEL_GEO_LOCAL_REVIEW !== '1')) {
    throw new Error('First Memory Geo is local-only')
  }
  if (options && await req.transactionID) throw new Error('First Memory Geo requires its own transaction')
  if (options) await requireIsolatedMemoryGeoDatabase(req)
  return writeGeoTransaction(req, kind, id, owner, source, expectedRevision, options?.initializeMemory)
}

async function writeGeoTransaction(req: PayloadRequest, kind: Kind, id: number, owner: TravelAtlasOwnerTuple,
  source: unknown, expectedRevision: string, initializeMemory?: true, published?: {
    slug: string
    before?: ReturnType<typeof memoryGeoBeforeImage>
    beforeWrite: () => Promise<void>
    beforeCommit: (afterRevision: string) => Promise<void>
  }) {
  if (published && (!canManageContent({ user: req.user }) || await req.transactionID)) {
    throw new Error('Published Geo requires an Admin and a new transaction')
  }
  const started = await initTransaction(req)
  try {
    if (initializeMemory && !started) throw new Error('First Memory Geo requires its own transaction')
    if (initializeMemory && !published) await requireIsolatedMemoryGeoDatabase(req)
    await lockTravelGeoRequest(req)
    const { doc, parent } = await readGeoReviewTarget(req, kind, id, !published)
    if (geoReviewRevision(doc, parent) !== expectedRevision) throw new Error('Geo import conflict: Current changed')
    if (published) {
      requirePublishedOwner(doc, parent, owner, published.slug)
      if (published.before) {
        assert.deepEqual(memoryGeoBeforeImage(doc, parent, owner, published.slug), published.before,
          'Scoped Geo before-image differs under the write lock')
      }
      const latest = await readGeoReviewTarget(req, kind, id)
      if (geoReviewRevision(latest.doc, latest.parent) !== expectedRevision) {
        throw new Error('Published Geo blocked by a different latest version')
      }
    }
    if (initializeMemory && !published && (doc._status !== 'draft' || parent?._status !== 'draft' || parent.isPrivate !== true)) {
      throw new Error('First Memory Geo requires a private draft')
    }
    const metadataOwner = parent ?? doc
    const metadata = geoRecord(metadataOwner.sourceMetadata)
    const envelope = metadata?.baseProjection
    const plan = prepareTravelGeoWrite(kind, doc, envelope, owner, source, initializeMemory)
    if (plan.action === 'conflict') throw new Error('Geo reconciliation conflict')
    if (plan.patch) {
      const names = geoRecord(plan.patch.name)!
      const locales = published ? (['zh-TW', 'en'] as const).filter(locale =>
        locale === 'zh-TW' || names[locale] != null) : ['zh-TW', 'en'] as const
      await published?.beforeWrite()
      for (const locale of locales) {
        await req.payload.update({ collection: kind === 'plan' ? 'travel-plans' : 'travel-memory-days', id,
          data: geoRowPatch(doc, kind, owner, { ...plan.patch, name: names[locale], approval: null }, initializeMemory) as never,
          locale, fallbackLocale: false, draft: doc._status !== 'published', overrideAccess: false, req,
          ...(published && locale === 'en' && { context: { preserveGeoTitle: preserveUntranslatedGeoTitle } }) })
      }
    }
    const readBack = await readGeoReviewTarget(req, kind, id, !published)
    const saved = geoRows(readBack.doc, kind).find(item => travelAtlasOwnerIdentity(item.owner) === travelAtlasOwnerIdentity(owner))
    if (plan.patch && (!saved || canonicalGeo(geoContent(saved.geo)) !== canonicalGeo(plan.patch) || geoRecord(saved.geo.approval)?.snapshot)) throw new Error('Geo content read-back mismatch')
    if (plan.patch && nonTargetGeoRevision(doc, kind, owner, initializeMemory) !== nonTargetGeoRevision(readBack.doc, kind, owner, initializeMemory)) throw new Error('Geo write changed non-target data')
    // Do not advance Base until content has been read back in the same locked
    // transaction. Preserve the owning envelope, other locales/days/assets.
    if (!isDeepStrictEqual(plan.nextBase, envelope)) {
      await req.payload.update({ collection: kind === 'plan' ? 'travel-plans' : 'travel-memories', id: metadataOwner.id as number,
        data: { sourceMetadata: { ...metadata, baseProjection: plan.nextBase } } as never,
        draft: metadataOwner._status !== 'published', overrideAccess: false, req,
        ...(published && { context: { travelRoutePreservation: preserveTravelRouteIdentity } }) })
      const verified = await readGeoReviewTarget(req, kind, id, !published)
      if (!isDeepStrictEqual(geoRecord((verified.parent ?? verified.doc).sourceMetadata)?.baseProjection, plan.nextBase)) throw new Error('Geo Base read-back mismatch')
      if (metadataNonTargetRevision(metadataOwner, kind === 'plan' ? owner : undefined) !== metadataNonTargetRevision(verified.parent ?? verified.doc, kind === 'plan' ? owner : undefined)) throw new Error('Geo Base write changed non-target data')
    }
    const after = published ? await readGeoReviewTarget(req, kind, id, false) : undefined
    const afterRevision = after && geoReviewRevision(after.doc, after.parent)
    if (published && afterRevision) await published.beforeCommit(afterRevision)
    if (started) await commitTransaction(req)
    return { action: plan.action, beforeImage: plan.beforeImage,
      ...(afterRevision && { afterRevision }),
      stats: { create: 0, update: Number(plan.action === 'update'), preserve: Number(plan.action === 'preserve'), conflict: 0, skip: Number(plan.action === 'skip'), delete: 0 } }
  } catch (error) { if (started) await killTransaction(req); throw error }
}

function nonTargetGeoRevision(doc: Row, kind: Kind, owner: TravelAtlasOwnerTuple, includeEmptyMemory = false): string {
  const copy = structuredClone(doc)
  const entry = geoRows(copy, kind, includeEmptyMemory).find(item => travelAtlasOwnerIdentity(item.owner) === travelAtlasOwnerIdentity(owner))
  if (entry) {
    entry.row.geo = null
    if (includeEmptyMemory) {
      // Payload can materialize an empty localized row when adding an English Geo name.
      for (const field of ['title', 'location', 'transport', 'body']) {
        const translations = geoRecord(entry.row[field])
        if (!translations) continue
        for (const locale of ['zh-TW', 'en']) {
          if (translations[locale] === null) delete translations[locale]
        }
      }
    }
  }
  delete copy.updatedAt
  delete copy.geoAccessRevision
  return geoReviewRevision(copy)
}

function metadataNonTargetRevision(doc: Row, owner?: TravelAtlasOwnerTuple): string {
  const copy = structuredClone(doc)
  delete copy.updatedAt
  delete copy.geoAccessRevision
  const metadata = geoRecord(copy.sourceMetadata)
  if (metadata) delete metadata.baseProjection
  if (owner) {
    const entry = geoRows(copy, 'plan').find(item => travelAtlasOwnerIdentity(item.owner) === travelAtlasOwnerIdentity(owner))
    if (entry) entry.row.geo = null
  }
  return geoReviewRevision(copy)
}

function requirePublishedOwner(doc: Row, parent: Row | undefined, owner: TravelAtlasOwnerTuple, slug: string) {
  assert(doc._status === 'published' && parent?._status === 'published' && parent.isPrivate === true &&
    parent.id === owner[1] && parent.slug === slug &&
    geoRows(doc, 'memory', true).some(row => travelAtlasOwnerIdentity(row.owner) === travelAtlasOwnerIdentity(owner)),
  'Published private Moment identity changed')
}

// Persist only this owner's Geo and Base. The server still compares the full
// existing Payload documents in memory with the same revision used by the writer.
export function memoryGeoBeforeImage(doc: Row, parent: Row | undefined, owner: TravelAtlasOwnerTuple, slug: string) {
  requirePublishedOwner(doc, parent, owner, slug)
  const identity = travelAtlasOwnerIdentity(owner)
  const entry = geoRows(doc, 'memory', true).find(item => travelAtlasOwnerIdentity(item.owner) === identity)
  assert(entry)
  const envelope = geoRecord(geoRecord(parent?.sourceMetadata)?.baseProjection)
  const base = geoRecord(envelope?.atlasGeoV1)
  return {
    format: 'memory-geo-before-v1',
    dayId: doc.id,
    identity,
    slug,
    revision: geoReviewRevision(doc, parent),
    geo: Object.hasOwn(entry.row, 'geo') ? { present: true, value: entry.row.geo } : { present: false },
    base: base && Object.hasOwn(base, identity) ? { present: true, value: base[identity] } : { present: false },
  }
}

export async function captureMemoryGeoBeforeImage(req: PayloadRequest, dayId: number, owner: TravelAtlasOwnerTuple, slug: string) {
  assert(canManageContent({ user: req.user }), 'Payload Admin read context required')
  const id = await req.transactionID
  const transaction = id == null ? undefined : req.payload.db.sessions?.[id]?.db as
    Pick<typeof req.payload.db.drizzle, 'execute'> | undefined
  assert(transaction, 'An existing read-only transaction is required')
  const session = await transaction.execute(sql`
    select current_setting('transaction_read_only') as read_only,
           current_setting('transaction_isolation') as isolation
  `)
  assert.deepEqual(session.rows, [{ read_only: 'on', isolation: 'repeatable read' }])
  const { doc, parent } = await readGeoReviewTarget(req, 'memory', dayId, false)
  const before = memoryGeoBeforeImage(doc, parent, owner, slug)
  const latest = await readGeoReviewTarget(req, 'memory', dayId)
  assert.equal(geoReviewRevision(latest.doc, latest.parent), before.revision, 'Latest Payload version differs')
  return before
}

const entrypoint = 'src/scripts/travel-geo-write.ts'
const effect = 'initialize-one-published-private-memory-moment-geo'
const checksum = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
type VerifiedRequest = (input: {
  target: string
  manifestSha256: string
  mode: 'write' | 'readback'
  signal: AbortSignal
}) => Promise<PayloadRequest>

/**
 * Worker entry for a trusted #105 supervisor. The supervisor verifies the Human
 * source, enforces the run deadline and supplies target-verified, bounded Payload
 * adapters (separate instance for readback). No web route opens these adapters.
 */
export async function runApprovedMemoryGeo({
  root, directory, expectedManifest, expectedApproval, openVerifiedRequest, signal, deadline,
}: {
  root: string
  directory: string
  expectedManifest: string
  expectedApproval: string
  openVerifiedRequest: VerifiedRequest
  signal: AbortSignal
  deadline?: number
}) {
  const read = (name: string) => readFile(path.join(directory, name))
  const manifest = JSON.parse((await read('manifest.json')).toString('utf8'))
  const manifestSha256 = manifestHash(manifest)
  assert.equal(manifestSha256, expectedManifest)
  assert(manifest.environment === 'production' || manifest.environment === 'disposable')
  assert.equal(manifest.approval.action, manifest.environment === 'production' ? 'production-content' : 'local')
  assert.deepEqual(manifest.approval.allowed, [manifest.approval.action])
  assert.deepEqual(manifest.scope.expectedEffects, [effect])
  assert.equal(manifest.runtime.bootstrap.entrypoint, entrypoint)
  assert.equal(manifest.artifacts.executor.path, entrypoint)
  assert(manifest.artifacts.backup, 'Sealed before-image required')
  await verifyManifestFiles(manifest, root)
  const approvedBytes = await read('approval.json')
  assert.equal(checksum(approvedBytes), expectedApproval)
  const approval = JSON.parse(approvedBytes.toString('utf8'))
  function checkAuthority() {
    signal.throwIfAborted()
    assert(deadline === undefined || performance.now() < deadline, 'Run deadline elapsed')
    assert(evaluateAuthorization(manifest, approval).recordMatches, 'Exact approval absent or expired')
  }
  checkAuthority()
  const relative = path.relative(await realpath(root), await realpath(directory))
  const candidateBytes = await read('candidate.json')
  assert(manifest.artifacts.dependencies.some((item: { path: string; sha256: string }) =>
    item.path === path.join(relative, 'candidate.json') && item.sha256 === checksum(candidateBytes)), 'Unbound candidate')
  const beforeBytes = await readFile(path.join(root, manifest.artifacts.backup.path))
  assert.equal(checksum(beforeBytes), manifest.artifacts.backup.sha256)
  const { dayId, owner, slug, revision, geo, audience } = JSON.parse(candidateBytes.toString('utf8')) as {
    dayId: number; owner: TravelAtlasOwnerTuple; slug: string; revision: string; geo: unknown; audience: string
  }
  const identity = travelAtlasOwnerIdentity(owner)
  assert(owner[0] === 'memory' && Number.isSafeInteger(dayId) && dayId > 0 && audience === 'family')
  assert.deepEqual(manifest.scope.include, [identity])
  assert.equal(manifest.scope.baseline, revision)
  const point = JSON.parse(canonicalGeo(geo))
  assert(point.crs === 'WGS84' && point.latitude !== null && point.longitude !== null, 'Approved WGS84 point required')
  const before = JSON.parse(beforeBytes.toString('utf8'))
  let scopedBefore: ReturnType<typeof memoryGeoBeforeImage> | undefined
  if (before.format === 'memory-geo-before-v1') {
    assert(before.dayId === dayId && before.identity === identity && before.slug === slug && before.revision === revision,
      'Scoped before-image binding differs')
    assert.deepEqual(Object.keys(before).sort(), ['base', 'dayId', 'format', 'geo', 'identity', 'revision', 'slug'])
    assert.deepEqual(before.base, { present: false }, 'Owner Base already exists')
    scopedBefore = before
  } else {
    assert.equal(before.doc.id, dayId)
    requirePublishedOwner(before.doc, before.parent, owner, slug)
    assert.equal(geoReviewRevision(before.doc, before.parent), revision)
    prepareTravelGeoWrite('memory', before.doc, geoRecord(before.parent.sourceMetadata)?.baseProjection, owner, geo, true)
  }

  currentState(manifest, JSON.parse((await read('ledger.json')).toString('utf8')), approval, [], {})
  const sink = fileEvidenceSink(directory, manifest, signal, { approval })
  await sink.start()
  const binding = { target: manifest.target, manifestSha256, signal }
  let commitState: 'NOT_SENT' | 'SENT_UNKNOWN' | 'COMMITTED' = 'NOT_SENT'
  let rollbackConfirmed = false
  let stage = 'apply'
  let status = 'PASS'
  let code = 'VERIFIED'
  try {
    checkAuthority()
    const writer = await openVerifiedRequest({ ...binding, mode: 'write' })
    if (manifest.environment === 'disposable') await requireIsolatedMemoryGeoDatabase(writer)
    const result = await writeGeoTransaction(writer, 'memory', dayId, owner, geo, revision, true, {
      slug,
      before: scopedBefore,
      async beforeWrite() {
        await sink.checkpoint({ stage, at: new Date().toISOString(), commitState: 'SENT_UNKNOWN' })
        checkAuthority()
        commitState = 'SENT_UNKNOWN'
      },
      async beforeCommit(afterRevision) {
        await sink.checkpoint({ stage, at: new Date().toISOString(), commitState, afterRevision })
        checkAuthority()
      },
    })
    stage = 'readback'
    await sink.checkpoint({ stage, at: new Date().toISOString(), commitState })
    checkAuthority()
    const reader = await openVerifiedRequest({ ...binding, mode: 'readback' })
    assert(reader.payload.db !== writer.payload.db && reader.payload.db.pool !== writer.payload.db.pool &&
      !(await reader.transactionID) && canManageContent({ user: reader.user }), 'Independent readback adapter required')
    if (manifest.environment === 'disposable') await requireIsolatedMemoryGeoDatabase(reader)
    assert(await initTransaction(reader), 'Readback transaction required')
    const transactionID = await reader.transactionID
    assert(transactionID != null)
    try {
      const transaction = reader.payload.db.sessions?.[transactionID]?.db as
        Pick<typeof reader.payload.db.drizzle, 'execute'> | undefined
      assert(transaction, 'Missing readback transaction')
      await transaction.execute(sql`set transaction isolation level repeatable read, read only`)
      const observed = await readGeoReviewTarget(reader, 'memory', dayId, false)
      requirePublishedOwner(observed.doc, observed.parent, owner, slug)
      assert('afterRevision' in result && typeof result.afterRevision === 'string')
      assert.equal(geoReviewRevision(observed.doc, observed.parent), result.afterRevision, 'Independent readback mismatch')
      checkAuthority()
    } finally {
      await reader.payload.db.rollbackTransaction(transactionID)
      delete reader.transactionID
      rollbackConfirmed = true
    }
    commitState = 'COMMITTED'
  } catch {
    status = commitState === 'NOT_SENT' ? 'BLOCK' : 'UNKNOWN'
    code = stage === 'readback' ? 'INDEPENDENT_READBACK_UNVERIFIED' :
      status === 'UNKNOWN' ? 'RECONCILE_BEFORE_ANY_FURTHER_WRITE' : 'PREWRITE_BLOCKED'
  }
  const receipt = { runId: manifest.runId, manifestSha256, stage, status, code, commitState, rollbackConfirmed,
    terminalExit: status === 'PASS' ? 0 : 1 }
  await sink.receipt(receipt)
  return receipt
}
