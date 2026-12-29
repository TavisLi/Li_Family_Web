import 'server-only'
import { createLocalReq, initTransaction, killTransaction, type PayloadRequest, type Where } from 'payload'
import { lockTravelGeoRequest } from '../../payload/collections/travel-geo-lock'
import type { User } from '@/payload/payload-types'
import { mergeTravelRuntimeRecords, type TravelRuntimeRecord } from '../travel-runtime'
import { createCorridorEntries } from '../travel-corridor'
import type { Wgs84Coordinate } from '../travel-atlas'
import { getCurrentUser, userReq } from './auth'
import { getPayloadClient } from './payload'
import { CORRIDOR_MAX_TRIPS, readCorridorCoordinateBatches, type CorridorBatchReader } from './travel-corridor-batch'

const LIMIT = CORRIDOR_MAX_TRIPS // Preserve the existing authorized travel index list.
type Payload = Awaited<ReturnType<typeof getPayloadClient>>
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

/** Every privileged query is restricted to exact IDs established by the
 * preceding normal-access batch in the same shared lock transaction. */
function corridorReader(payload: Payload, req: PayloadRequest): CorridorBatchReader {
  const base = { req, depth: 0 } as const
  const rawArgs = { ...base, overrideAccess: true, locale: 'all', fallbackLocale: false } as const
  const authorizedArgs = { ...base, draft: false, overrideAccess: false } as const
  const byIds = (ids: readonly number[]) => ({ id: { in: [...ids] } })
  const daySelect = { memory: true, dayKey: true, _status: true, updatedAt: true } as const
  return {
    async authorizedOwners(kind, ids) {
      const where = { and: [published, byIds(ids)] }
      const args = { ...authorizedArgs, limit: ids.length + 1, where, select: ownerSelect }
      return kind === 'plan'
        ? payload.find({ collection: 'travel-plans', ...args })
        : payload.find({ collection: 'travel-memories', ...args })
    },
    async rawOwners(kind, ids, latest) {
      const args = { ...rawArgs, draft: latest, limit: ids.length + 1, where: byIds(ids) }
      return kind === 'plan'
        ? payload.find({ collection: 'travel-plans', ...args, select: { ...rawOwnerSelect, planningSections: { anchor: true, geoStops: true } } })
        : payload.find({ collection: 'travel-memories', ...args, select: rawOwnerSelect })
    },
    authorizedDays(memoryIds, limit) {
      return payload.find({ collection: 'travel-memory-days', ...authorizedArgs, limit,
        where: { and: [published, { memory: { in: [...memoryIds] } }] }, select: daySelect, sort: 'dayKey' })
    },
    rawDays(ids, latest) {
      return payload.find({ collection: 'travel-memory-days', ...rawArgs, draft: latest, limit: ids.length + 1, where: byIds(ids),
        select: { ...daySelect, geoAccessRevision: true, moments: { momentKey: true, geo: true } } })
    },
  }
}

/** One authorization/Geo-lock transaction for common list and projections.
 * If the map lock or any raw projection read fails, re-read only ordinary
 * authorized index records; never reveal hidden counts or partial map results. */
export async function getTravelCorridor(now = new Date()) {
  const payload = await getPayloadClient()
  const user = await getCurrentUser()
  const recognized = !user || (user.collection === 'users' && ['family', 'admin'].includes(user.role))
  if (!recognized) return { projects: [], entries: [], mapDataUnavailable: false }
  const family = !!user
  let req: PayloadRequest | undefined
  let started = false
  let projects: TravelRuntimeRecord[] | undefined
  let coordinates = new Map<string, readonly Wgs84Coordinate[]>()
  try {
    req = await createLocalReq({ user: user ?? undefined, locale: 'zh-TW', fallbackLocale: false }, payload)
    started = await initTransaction(req)
    if (!started) throw new Error('Travel lock transaction unavailable')
    await lockTravelGeoRequest(req, 'read')
    projects = await authorizedProjects(payload, user, req)
    coordinates = await readCorridorCoordinateBatches(projects, family, corridorReader(payload, req))
  } catch {
    projects = undefined
    coordinates.clear()
  } finally {
    if (started && req) {
      try { await killTransaction(req) } catch { projects = undefined; coordinates.clear() }
    }
  }
  // Expose only a generic availability state, not the underlying reason or any counts.
  const mapDataUnavailable = projects === undefined
  projects ??= await authorizedProjects(payload, user)
  return { projects, entries: createCorridorEntries(projects, coordinates, now), mapDataUnavailable: mapDataUnavailable && projects.length > 0 }
}
