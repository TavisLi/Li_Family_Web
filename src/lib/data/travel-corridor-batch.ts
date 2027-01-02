import type { TravelRuntimeRecord } from '../travel-runtime'
import type { Wgs84Coordinate } from '../travel-atlas'
import { currentPublishedCorridorOwner, projectAuthorizedCorridorCoordinates } from './travel-corridor-projection'

export const CORRIDOR_MAX_TRIPS = 24
export const CORRIDOR_MAX_DAYS_PER_MEMORY = 64
/** Global authorized day budget, independent of private/draft counts. */
export const CORRIDOR_MAX_TOTAL_DAYS = 128
/** At most 9 map reads + 2 initial authorized index reads; on failure 2 list-only reads. */
export const CORRIDOR_MAX_MAP_READS = 9
/** Bound projection work/client payload; this is not a DB wire-byte limit. */
export const CORRIDOR_MAX_RAW_ROWS = 2048

type Row = Record<string, unknown>
type OwnerKind = 'plan' | 'memory'
type ReadResult = { docs: readonly Row[]; totalDocs: number; hasNextPage: boolean }

export interface CorridorBatchReader {
  authorizedOwners(kind: OwnerKind, ids: readonly number[]): Promise<ReadResult>
  rawOwners(kind: OwnerKind, ids: readonly number[], latest: boolean): Promise<ReadResult>
  authorizedDays(memoryIds: readonly number[], limit: number): Promise<ReadResult>
  rawDays(ids: readonly number[], latest: boolean): Promise<ReadResult>
}

function id(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function exactBatch(result: ReadResult, requested: readonly number[]): Map<number, Row> {
  const allowed = new Set(requested)
  const rows = new Map<number, Row>()
  if (allowed.size !== requested.length || result.hasNextPage || result.totalDocs !== requested.length ||
      result.docs.length !== requested.length) throw new Error('Corridor batch incomplete or over budget')
  for (const row of result.docs) {
    if (!id(row.id) || !allowed.has(row.id) || rows.has(row.id)) throw new Error('Corridor batch owner mismatch')
    rows.set(row.id, row)
  }
  return rows
}

function countRows(kind: OwnerKind, rows: ReadonlyMap<number, Row>): number {
  let count = 0
  for (const doc of rows.values()) {
    const array = kind === 'plan' ? doc.planningSections : doc.moments
    if (!Array.isArray(array)) continue
    count += array.length
    if (kind === 'plan') for (const entry of array) {
      if (entry && typeof entry === 'object' && Array.isArray(entry.geoStops)) count += entry.geoStops.length
    }
  }
  return count
}

/** Under an owning-layer shared Geo lock, batch only exact authorized IDs.
 * No raw query occurs for IDs that did not pass the normal access read.
 * Any ambiguous/missing/over-budget batch fails the entire map; caller re-reads list authorization. */
export async function readCorridorCoordinateBatches(
  projects: readonly TravelRuntimeRecord[],
  family: boolean,
  reader: CorridorBatchReader,
): Promise<Map<string, readonly Wgs84Coordinate[]>> {
  if (projects.length > CORRIDOR_MAX_TRIPS) throw new Error('Corridor trip budget exceeded')
  let reads = 0
  let rawRows = 0
  const read = async (fn: () => Promise<ReadResult>) => {
    if (++reads > CORRIDOR_MAX_MAP_READS) throw new Error('Corridor map read budget exceeded')
    return fn()
  }
  function checkRows(kind: OwnerKind, rows: ReadonlyMap<number, Row>) {
    rawRows += countRows(kind, rows)
    if (rawRows > CORRIDOR_MAX_RAW_ROWS) throw new Error('Corridor projection row budget exceeded')
  }
  const coordinates = new Map<string, readonly Wgs84Coordinate[]>()
  for (const kind of ['plan', 'memory'] as const) {
    const group = projects.filter(project => project.kind === kind)
    if (!group.length) continue
    const ids = group.map(project => project.sourceId)
    if (!ids.every(id)) throw new Error('Corridor owner identity invalid')
    const authorized = exactBatch(await read(() => reader.authorizedOwners(kind, ids)), ids)
    for (const project of group) {
      const owner = authorized.get(project.sourceId)!
      if (owner._status !== 'published' || owner.slug !== project.slug || owner.isPrivate !== project.isPrivate ||
          (!family && owner.isPrivate !== false)) throw new Error('Corridor owner access changed')
    }
    // Raw read only the exact set that passed the preceding ordinary access query.
    const raw = exactBatch(await read(() => reader.rawOwners(kind, ids, false)), ids)
    if (kind === 'plan') checkRows(kind, raw)
    const latest = exactBatch(await read(() => reader.rawOwners(kind, ids, true)), ids)
    if (kind === 'plan') {
      checkRows(kind, latest)
      for (const project of group) coordinates.set(project.id, projectAuthorizedCorridorCoordinates({
        kind, authorized: authorized.get(project.sourceId)!, raw: raw.get(project.sourceId)!,
        latest: latest.get(project.sourceId)!, family,
      }))
      continue
    }
    // Before any child query, require the parent authorization/current/latest
    // identity and snapshot revision boundary. A revoked/legacy parent grants no child points.
    const validParents = ids.filter(ownerId => currentPublishedCorridorOwner({
      authorized: authorized.get(ownerId)!, raw: raw.get(ownerId)!, latest: latest.get(ownerId)!, family,
    }))
    if (!validParents.length) continue
    const parentIds = new Set(validParents)
    const days = await read(() => reader.authorizedDays(validParents, CORRIDOR_MAX_TOTAL_DAYS + 1))
    if (days.hasNextPage || days.totalDocs !== days.docs.length || days.docs.length > CORRIDOR_MAX_TOTAL_DAYS)
      throw new Error('Corridor global day budget exceeded')
    const dayIds = days.docs.map(day => day.id)
    if (!dayIds.every(id)) throw new Error('Corridor day identity invalid')
    const dayRows = exactBatch(days, dayIds)
    const counts = new Map<number, number>()
    for (const day of dayRows.values()) {
      if (day._status !== 'published' || !id(day.memory) || !parentIds.has(day.memory))
        throw new Error('Corridor day parent/access mismatch')
      const count = (counts.get(day.memory) ?? 0) + 1
      if (count > CORRIDOR_MAX_DAYS_PER_MEMORY) throw new Error('Corridor per-memory day budget exceeded')
      counts.set(day.memory, count)
    }
    if (!dayIds.length) continue
    // Only already-authorized child IDs, both published and latest veto versions.
    const rawDays = exactBatch(await read(() => reader.rawDays(dayIds, false)), dayIds)
    checkRows('memory', rawDays)
    const latestDays = exactBatch(await read(() => reader.rawDays(dayIds, true)), dayIds)
    checkRows('memory', latestDays)
    const byParent = new Map<number, Wgs84Coordinate[]>()
    for (const [dayId, day] of dayRows) {
      const ownerId = day.memory as number
      const parent = { authorized: authorized.get(ownerId)!, raw: raw.get(ownerId)!, latest: latest.get(ownerId)! }
      const points = projectAuthorizedCorridorCoordinates({
        kind, authorized: day, raw: rawDays.get(dayId)!, latest: latestDays.get(dayId)!, parent, family,
      })
      const list = byParent.get(ownerId) ?? []
      list.push(...points)
      byParent.set(ownerId, list)
    }
    for (const project of group) coordinates.set(project.id, byParent.get(project.sourceId) ?? [])
  }
  return coordinates
}
