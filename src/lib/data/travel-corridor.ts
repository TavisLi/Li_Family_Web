import 'server-only'
import { createLocalReq, initTransaction, killTransaction, type PayloadRequest, type Where } from 'payload'
import { lockTravelGeoRequest } from '../../payload/collections/travel-geo-lock'
import type { User } from '@/payload/payload-types'
import { mergeTravelRuntimeRecords, type TravelRuntimeRecord } from '../travel-runtime'
import { createCorridorEntries } from '../travel-corridor'
import type { Wgs84Coordinate } from '../travel-atlas'
import { getCurrentUser, userReq } from './auth'
import { getPayloadClient } from './payload'
import { projectAuthorizedCorridorCoordinates } from './travel-corridor-projection'

const LIMIT = 24 // Preserve the existing travel index's bounded list.
const DAY_LIMIT = 64
type Row = Record<string, unknown>
type Payload = Awaited<ReturnType<typeof getPayloadClient>>
const row = (value: unknown) => value as Row
const published = { _status: { equals: 'published' } } as const
const ownerSelect = { slug: true, isPrivate: true, _status: true, updatedAt: true } as const
const rawOwnerSelect = { ...ownerSelect, geoAccessRevision: true } as const

async function authorizedProjects(payload: Payload, user: User | null, req?: PayloadRequest) {
  const where: Where = { and: [published, { startDate: { exists: true } }, { endDate: { exists: true } }, ...(!user ? [{ isPrivate: { equals: false } }] : [])] }
  const common = { depth: 1, limit: LIMIT, draft: false, overrideAccess: false, where, sort: '-startDate', ...(req ? { req } : userReq(user)) } as const
  const select = { ...ownerSelect, createdAt: true, startDate: true, endDate: true, coverImage: true, title: true, summary: true, sourceMetadata: { sourceFile: true } } as const
  const plans = await payload.find({ collection: 'travel-plans', ...common, select })
  const memories = await payload.find({ collection: 'travel-memories', ...common, select })
  return mergeTravelRuntimeRecords(plans.docs, memories.docs, LIMIT)
}

async function ownerPoints(payload: Payload, req: PayloadRequest, project: TravelRuntimeRecord, family: boolean): Promise<Wgs84Coordinate[]> {
  if (!Number.isSafeInteger(project.sourceId)) return []
  const id = project.sourceId
  const authorizedArgs = { id, req, depth: 0, draft: false, overrideAccess: false, disableErrors: true } as const
  const rawArgs = { id, req, depth: 0, overrideAccess: true, disableErrors: true, locale: 'all', fallbackLocale: false } as const
  if (project.kind === 'plan') {
    const authorized = await payload.findByID({ collection: 'travel-plans', ...authorizedArgs, select: ownerSelect })
    if (!authorized || authorized._status !== 'published' || authorized.slug !== project.slug ||
      authorized.isPrivate !== project.isPrivate || (!family && authorized.isPrivate !== false)) return []
    const select = { ...rawOwnerSelect, planningSections: { anchor: true, geoStops: true } } as const
    const raw = await payload.findByID({ collection: 'travel-plans', ...rawArgs, draft: false, select })
    const latest = await payload.findByID({ collection: 'travel-plans', ...rawArgs, draft: true, select })
    return raw ? projectAuthorizedCorridorCoordinates({ kind: 'plan', authorized: row(authorized), raw: row(raw), latest: latest ? row(latest) : null, family }) : []
  }
  const authorized = await payload.findByID({ collection: 'travel-memories', ...authorizedArgs, select: ownerSelect })
  if (!authorized || authorized._status !== 'published' || authorized.slug !== project.slug ||
    authorized.isPrivate !== project.isPrivate || (!family && authorized.isPrivate !== false)) return []
  const raw = await payload.findByID({ collection: 'travel-memories', ...rawArgs, draft: false, select: rawOwnerSelect })
  const latest = await payload.findByID({ collection: 'travel-memories', ...rawArgs, draft: true, select: rawOwnerSelect })
  if (!raw || !latest) return []
  const parent = { authorized: row(authorized), raw: row(raw), latest: row(latest) }
  const daySelect = { memory: true, dayKey: true, _status: true, updatedAt: true } as const
  const days = await payload.find({ collection: 'travel-memory-days', depth: 0, limit: DAY_LIMIT, draft: false, overrideAccess: false, req,
    where: { and: [published, { memory: { equals: id } }] }, select: daySelect, sort: 'dayKey' })
  const result: Wgs84Coordinate[] = []
  for (const day of days.docs) {
    if (day._status !== 'published' || day.memory !== id) continue
    const select = { ...daySelect, geoAccessRevision: true, moments: { momentKey: true, geo: true } } as const
    const current = await payload.findByID({ collection: 'travel-memory-days', ...rawArgs, id: day.id, draft: false, select })
    const newest = await payload.findByID({ collection: 'travel-memory-days', ...rawArgs, id: day.id, draft: true, select })
    if (current) result.push(...projectAuthorizedCorridorCoordinates({ kind: 'memory', authorized: row(day), raw: row(current), latest: newest ? row(newest) : null, parent, family }))
  }
  return result
}

/** One authorization/Geo-lock transaction for common list and projections.
 * If the map lock or any raw projection read fails, re-read only ordinary
 * authorized index records; never reveal hidden counts or partial map results. */
export async function getTravelCorridor(now = new Date()) {
  const payload = await getPayloadClient()
  const user = await getCurrentUser()
  const recognized = !user || (user.collection === 'users' && ['family', 'admin'].includes(user.role))
  if (!recognized) return { projects: [], entries: [] }
  const family = !!user
  let req: PayloadRequest | undefined
  let started = false
  let projects: TravelRuntimeRecord[] | undefined
  const coordinates = new Map<string, readonly Wgs84Coordinate[]>()
  try {
    req = await createLocalReq({ user: user ?? undefined, locale: 'zh-TW', fallbackLocale: false }, payload)
    started = await initTransaction(req)
    if (!started) throw new Error('Travel lock transaction unavailable')
    await lockTravelGeoRequest(req, 'read')
    projects = await authorizedProjects(payload, user, req)
    for (const project of projects) coordinates.set(project.id, await ownerPoints(payload, req, project, family))
  } catch {
    projects = undefined
    coordinates.clear()
  } finally {
    if (started && req) {
      try { await killTransaction(req) } catch { projects = undefined; coordinates.clear() }
    }
  }
  projects ??= await authorizedProjects(payload, user)
  return { projects, entries: createCorridorEntries(projects, coordinates, now) }
}
