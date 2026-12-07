import { createHash } from 'node:crypto'
import { lstat, mkdir, open, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { Endpoint, PayloadRequest } from 'payload'
import { z } from 'zod'

import { travelAtlasOwnerIdentity } from '../../lib/travel-atlas'
import { canonicalGeo } from '../../lib/travel-geo-value'
import { parseMemorySourceV2, resolveMemoryMomentKey } from '../../scripts/travel-memory-source-v2'
import { prepareTravelGeoWrite, writeTravelGeo } from '../../scripts/travel-geo-write'
import { canManageContent } from '../access/is-admin'
import { geoRecord } from './travel-geo'
import { requireIsolatedMemoryGeoDatabase } from './travel-memory-geo-isolation'
import { geoApprovalValue, geoContent, geoReviewRevision, geoRows, readGeoReviewTarget } from './travel-geo-review'

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const sha = z.string().regex(/^[a-f0-9]{64}$/)
const text = z.string().trim().min(1).max(200)
const geoSchema = z.object({
  name: z.object({ 'zh-TW': text, en: text }).strict(),
  latitude: z.number().finite().min(-90).max(90),
  longitude: z.number().finite().min(-180).max(180),
  crs: z.literal('WGS84'), originalCRS: z.literal('WGS84'), provenance: z.literal('human-provided-wgs84'),
}).strict()
const candidateSchema = z.object({
  dayId: z.number().int().positive(),
  owner: z.tuple([z.literal('memory'), z.number().int().positive(), text, text]),
  revision: sha, sourceSha256: sha, sourceRef: text, geo: geoSchema,
  locales: z.tuple([z.literal('zh-TW'), z.literal('en')]),
  audience: z.literal('family'), reference: z.string().trim().min(1).max(500),
}).strict()
const decisionSchema = z.object({ candidateId: sha, action: z.enum(['accept', 'reject']),
  adminId: z.string().min(1) }).strict()
const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('current') }).strict(),
  z.object({ action: z.literal('prepare'), revision: sha, source: z.string().min(1).max(2 * 1024 * 1024),
    momentKey: text, geo: geoSchema, reference: z.string().trim().min(1).max(500) }).strict(),
  z.object({ action: z.enum(['inspect', 'accept', 'reject', 'adopt']), candidateId: sha }).strict(),
])
type Candidate = z.infer<typeof candidateSchema>
type Target = Awaited<ReturnType<typeof readGeoReviewTarget>>

function response(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } })
}

function localGuard(req: PayloadRequest) {
  if (process.env.NODE_ENV === 'production' || process.env.TRAVEL_GEO_LOCAL_REVIEW !== '1') {
    return response({ error: 'Local candidate review unavailable' }, 404)
  }
  if (!canManageContent({ user: req.user })) return response({ error: 'Admin required' }, 403)
  const host = req.headers.get('host')
  const origin = req.headers.get('origin')
  if (!host || !/^(localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(host) || origin !== 'http://' + host) {
    return response({ error: 'Loopback same-origin request required' }, 403)
  }
}

// A shared private directory on the local host. Files are never replaced or removed
// by this flow. Exclusive creation arbitrates across requests and process restarts.
async function candidateDirectory() {
  const staging = path.join(await realpath(process.cwd()), '.travel-media-staging')
  const directory = path.join(staging, 'memory-geo-candidates-v1')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  for (const target of [staging, directory]) {
    const info = await lstat(target)
    if (!info.isDirectory() || info.uid !== process.getuid?.() || await realpath(target) !== target ||
      (target === directory ? (info.mode & 0o077) !== 0 : (info.mode & 0o022) !== 0)) {
      throw new Error('Private candidate directory required')
    }
  }
  return directory
}

async function saveOnce(directory: string, file: string, value: string) {
  const handle = await open(path.join(directory, file), 'wx', 0o600)
  try { await handle.writeFile(value); await handle.sync() }
  finally { await handle.close() }
  // Sync both the file entry and its enclosing directory's entry on first use.
  for (const dir of [directory, path.dirname(directory), path.dirname(path.dirname(directory))]) {
    const parent = await open(dir, 'r')
    try { await parent.sync() } finally { await parent.close() }
  }
}

async function optionalFile(file: string) {
  try { return await readFile(file, 'utf8') }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
}

function requirePrivateDraft({ doc, parent }: Target, dayId: number) {
  if (doc.id !== dayId || doc._status !== 'draft' || parent?._status !== 'draft' || parent.isPrivate !== true) {
    throw new Error('Exact private draft required')
  }
  return parent
}

function verifyCandidate(candidate: Candidate, current: Target) {
  const parent = requirePrivateDraft(current, candidate.dayId)
  if (geoReviewRevision(current.doc, parent) !== candidate.revision) throw new Error('Current changed')
  prepareTravelGeoWrite('memory', current.doc, geoRecord(parent.sourceMetadata)?.baseProjection,
    candidate.owner, candidate.geo, true)
}

async function prepareCandidate(req: PayloadRequest, dayId: number, input: Extract<z.infer<typeof bodySchema>, {action:'prepare'}>) {
  if (Buffer.byteLength(input.source, 'utf8') > 2 * 1024 * 1024) throw new Error('Source exceeds byte limit')
  const source = parseMemorySourceV2(input.source)
  const current = await readGeoReviewTarget(req, 'memory', dayId)
  const parent = requirePrivateDraft(current, dayId)
  const day = source.days?.find(item => current.doc.dayKey === 'day-' + String(item.day).padStart(2, '0'))
  const hits = day?.moments?.flatMap((moment, index) => {
    const location = geoRecord(moment)?.location
    return resolveMemoryMomentKey(source.slug, day.day, moment.scene, moment.momentKey) === input.momentKey &&
      typeof location === 'string' && location.trim() ? [{ index }] : []
  }) ?? []
  if (source.slug !== parent.slug || source.locale !== 'zh-TW' || !source.isPrivate || !day || hits.length !== 1) {
    throw new Error('Source must identify the exact private Moment with a location lead')
  }
  const candidate = candidateSchema.parse({ dayId, owner: ['memory', parent.id, current.doc.dayKey, input.momentKey],
    revision: input.revision, sourceSha256: digest(input.source),
    sourceRef: 'day:' + day.day + '/moment:' + String(hits[0].index + 1) + '/location',
    geo: input.geo, locales: ['zh-TW', 'en'], audience: 'family', reference: input.reference })
  verifyCandidate(candidate, current)
  return candidate
}

async function checkCommitted(req: PayloadRequest, candidate: Candidate) {
  if (await req.transactionID) throw new Error('Independent read-back required')
  await requireIsolatedMemoryGeoDatabase(req)
  const current = await readGeoReviewTarget(req, 'memory', candidate.dayId)
  const parent = requirePrivateDraft(current, candidate.dayId)
  const identity = travelAtlasOwnerIdentity(candidate.owner)
  const entry = geoRows(current.doc, 'memory').find(item => travelAtlasOwnerIdentity(item.owner) === identity)
  const base = geoRecord(geoRecord(parent.sourceMetadata)?.baseProjection)
  const saved = geoRecord(base?.atlasGeoV1)?.[identity]
  const expected = canonicalGeo(candidate.geo)
  if (!entry || canonicalGeo(geoContent(entry.geo)) !== expected || geoApprovalValue(entry.geo.approval) ||
    canonicalGeo(saved) !== expected) throw new Error('Independent Geo/Base read-back did not match')
}

export const memoryGeoCandidateEndpoint: Endpoint = {
  path: '/:id/geo-candidate', method: 'post', handler: async req => {
    const denied = localGuard(req)
    if (denied) return denied
    const dayId = Number(req.routeParams?.id)
    if (!Number.isSafeInteger(dayId) || dayId <= 0) return response({ error: 'Invalid Day' }, 400)
    try {
      if (await req.transactionID) throw new Error('Unexpected candidate transaction')
      await requireIsolatedMemoryGeoDatabase(req)
    } catch {
      return response({ error: 'Verified isolated PostgreSQL target required' }, 409)
    }
    try {
      const input = bodySchema.parse(await req.json!())
      if (input.action === 'current') {
        const current = await readGeoReviewTarget(req, 'memory', dayId)
        requirePrivateDraft(current, dayId)
        return response({ revision: geoReviewRevision(current.doc, current.parent) })
      }
      const directory = await candidateDirectory()
      if (input.action === 'prepare') {
        const candidate = await prepareCandidate(req, dayId, input)
        const bytes = JSON.stringify(candidate)
        const candidateId = digest(bytes)
        await saveOnce(directory, candidateId + '.json', bytes)
        return response({ candidateId, candidate })
      }
      const id = input.candidateId
      const bytes = await readFile(path.join(directory, id + '.json'), 'utf8')
      const candidate = candidateSchema.parse(JSON.parse(bytes))
      if (digest(bytes) !== id || candidate.dayId !== dayId) throw new Error('Candidate binding changed')
      const savedDecision = await optionalFile(path.join(directory, id + '.decision'))
      const decision = savedDecision === undefined ? undefined : decisionSchema.parse(JSON.parse(savedDecision))
      if (decision && decision.candidateId !== id) throw new Error('Decision binding changed')
      const claimFile = digest(travelAtlasOwnerIdentity(candidate.owner)) + '.attempt'
      const claim = await optionalFile(path.join(directory, claimFile))
      if (input.action === 'inspect') {
        const terminal = await optionalFile(path.join(directory, id + '.terminal'))
        return response({ candidateId: id, candidate, decision: decision?.action ?? null, terminal: terminal ?? (claim !== undefined ? 'UNKNOWN' : null) })
      }
      if (claim !== undefined) {
        const terminal = await optionalFile(path.join(directory, id + '.terminal'))
        return response(claim === id && terminal === 'ADOPTED' ? { status: 'ALREADY_ADOPTED' }
          : { status: 'UNKNOWN', error: 'Attempt already claimed; reconcile independently' }, 409)
      }
      verifyCandidate(candidate, await readGeoReviewTarget(req, 'memory', dayId))
      if (input.action === 'accept' || input.action === 'reject') {
        await saveOnce(directory, id + '.decision', JSON.stringify({ candidateId: id, action: input.action, adminId: String(req.user!.id) }))
        return response({ decision: input.action })
      }
      if (decision?.action !== 'accept' || await req.transactionID) throw new Error('Accepted candidate and fresh transaction required')
      await saveOnce(directory, claimFile, id)
      try {
        await writeTravelGeo(req, 'memory', dayId, candidate.owner, candidate.geo, candidate.revision, { initializeMemory: true })
        await checkCommitted(req, candidate)
        await saveOnce(directory, id + '.terminal', 'ADOPTED')
        return response({ status: 'ADOPTED' })
      } catch {
        return response({ status: 'UNKNOWN', error: 'Adoption not verified; reconcile independently before any further action' }, 409)
      }
    } catch {
      return response({ error: 'Candidate operation rejected; verify Source, decision, and Current' }, 409)
    }
  },
}
