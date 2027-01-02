import type { BucketItem, Post, TimelineEvent, TravelMemory, WrappedSnapshot } from '@/payload/payload-types'

type VerifiedSource<T> = { verifiedComplete: boolean; rows: readonly T[] }
type AnnualSources = {
  memories?: VerifiedSource<Pick<TravelMemory, 'id' | 'endDate' | '_status'>>
  posts?: VerifiedSource<Pick<Post, 'id' | 'publishedDate'>>
  events?: VerifiedSource<Pick<TimelineEvent, 'id' | 'eventDate' | 'sourceType'>>
  wishes?: VerifiedSource<Pick<BucketItem, 'id' | 'completedAt' | 'status'>>
}
type AnnualStat = NonNullable<WrappedSnapshot['stats']>[number]

/** Date-only records are calendar dates; instants are interpreted in Asia/Taipei. */
function calendarYear(date: string | null | undefined): number | null {
  if (!date) return null
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(date)
  const match = /^\d{4}-\d{2}-\d{2}/.exec(date)
  if (!match) return null
  const calendarDate = new Date(match[0] + 'T00:00:00.000Z')
  if (!Number.isFinite(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== match[0]) return null
  if (dateOnly) return calendarDate.getUTCFullYear()
  if (!/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(date)) return null
  const instant = new Date(date)
  if (!Number.isFinite(instant.getTime())) return null
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', year: 'numeric' }).format(instant))
}

function count<T extends { id: number }>(
  source: VerifiedSource<T> | undefined,
  year: number,
  include: (row: T) => boolean,
  date: (row: T) => string | null | undefined,
): number | null {
  if (!source?.verifiedComplete) return null
  const unique = new Map<number, string>()
  let total = 0
  for (const row of source.rows) {
    if (!Number.isSafeInteger(row.id)) return null
    const included = include(row)
    const stamp = included ? date(row) : null
    const signature = JSON.stringify([included, stamp])
    if (unique.has(row.id)) {
      if (unique.get(row.id) !== signature) return null
      continue
    }
    unique.set(row.id, signature)
    if (!included) continue
    const rowYear = calendarYear(stamp)
    if (rowYear === null) return null
    if (rowYear === year) total++
  }
  return total
}

function stat(label: string, total: number | null, definition: string): AnnualStat {
  return { label, value: total === null ? '—' : String(total), note: total === null ? `資料尚未確認。${definition}` : definition }
}

/** Pure calculation only. Caller must verify source completeness and family visibility beforehand. */
export function buildAnnualReportStats(year: number, sources: AnnualSources): AnnualStat[] {
  return [
    stat('完成並發布的旅行記憶', count(sources.memories, year, row => row._status === 'published', row => row.endDate), '以旅程結束日歸年，只計已發布的 Travel Memory；行程計畫與草稿不列入。'),
    stat('年度文章', count(sources.posts, year, () => true, row => row.publishedDate), '依文章發布日歸年，每篇文章只計一次。'),
    stat('手動記錄的時光事件', count(sources.events, year, row => row.sourceType === 'manual', row => row.eventDate), '只計手動新增的時光事件，排除由旅行、文章與願望衍生的事件。'),
    stat('完成的共同願望', count(sources.wishes, year, row => row.status === 'completed', row => row.completedAt), '只計狀態已完成且有完成日期的願望。'),
  ]
}
