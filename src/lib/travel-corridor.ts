import type { TravelRuntimeRecord } from './travel-runtime'
import { classifyTravelPlan, travelCalendarDate } from './travel-domain'
import type { TravelAtlasEntry, Wgs84Coordinate } from './travel-atlas'

export type CorridorStatus = 'active' | 'archived' | 'completed'
export type CorridorTrip = {
  slug: string
  year: string
  status: CorridorStatus
  range: string
}
export type CorridorEntry = TravelAtlasEntry<CorridorTrip>
export const corridorStatusLabel: Record<CorridorStatus, string> = {
  active: '規劃中', archived: '過往規劃', completed: '旅行回憶',
}

/** Only consumes the owning layer's already authorized published projects and coordinates. */
export function createCorridorEntries(projects: readonly TravelRuntimeRecord[], coords: ReadonlyMap<string, readonly Wgs84Coordinate[]>, now: Date): CorridorEntry[] {
  return projects.map(project => ({
    id: project.slug,
    title: project.title,
    coordinates: coords.get(project.id) ?? [],
    item: {
      slug: project.slug,
      year: travelCalendarDate(project.startDate).slice(0, 4),
      status: project.kind === 'memory' ? 'completed' : classifyTravelPlan(project.endDate, now),
      range: `${travelCalendarDate(project.startDate)} – ${travelCalendarDate(project.endDate)}`,
    },
  }))
}

export function filterCorridorEntries(entries: readonly CorridorEntry[], year: string, status: CorridorStatus | 'all'): CorridorEntry[] {
  return entries.filter(entry => (year === 'all' || entry.item.year === year) && (status === 'all' || entry.item.status === status))
}
