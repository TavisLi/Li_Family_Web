export type TravelPlanPresentation = 'active' | 'archived'

const travelDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
})

/** The family travel calendar is displayed in Taipei civil dates.
 * Payload's date picker stores local-midnight instants, which may be the
 * previous UTC date. Do not make the year filter depend on server timezone. */
export function travelCalendarDate(value: Date | string): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const date = typeof value === 'string' ? new Date(value) : value
  if (!Number.isFinite(date.getTime())) return ''
  const parts = travelDateFormatter.formatToParts(date)
  return ['year','month','day'].map(key => parts.find(part => part.type === key)?.value ?? '').join('-')
}

/** A plan stays a plan after its travel date. The date only decides which lobby
 * section presents it; it never promotes the document into a travel memory. */
export function classifyTravelPlan(
  endDate: Date | string,
  currentDate: Date = new Date(),
): TravelPlanPresentation {
  const end = travelCalendarDate(endDate)
  const now = travelCalendarDate(currentDate)
  return end && now && end < now ? 'archived' : 'active'
}
