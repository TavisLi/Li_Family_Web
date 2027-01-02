import assert from 'node:assert/strict'
import { buildAnnualReportStats } from './wrapped-annual-report'

const year = 2026
const stats = buildAnnualReportStats(year, {
  memories: { verifiedComplete: true, rows: [
    {id: 1, endDate: '2026-01-01', _status: 'published'},
    {id: 1, endDate: '2026-01-01', _status: 'published'},
    {id: 2, endDate: '2026-12-31', _status: 'draft'},
    {id: 3, endDate: '2026-12-31T16:00:00Z', _status: 'published'},
    {id: 4, endDate: '2025-12-31T16:00:00Z', _status: 'published'},
  ] },
  posts: { verifiedComplete: true, rows: [] },
  events: { verifiedComplete: true, rows: [
    {id: 1, eventDate: '2026-07-01', sourceType: 'manual'},
    {id: 2, eventDate: '2026-07-01', sourceType: 'travel'},
    {id: 3, eventDate: '2026-07-01', sourceType: 'bucket-item'},
  ] },
  wishes: { verifiedComplete: false, rows: [] },
})
assert.deepEqual(stats.map(row => row.value), ['2', '0', '1', '—'])
assert.deepEqual(buildAnnualReportStats(year, {}).map(row => row.value), ['—', '—', '—', '—'])
assert.equal(buildAnnualReportStats(year, { posts: { verifiedComplete: true, rows: [{id: 1, publishedDate: '2026-02-31'}] }} )[1]?.value, '—')
assert.equal(buildAnnualReportStats(year, { wishes: { verifiedComplete: true, rows: [{id: 1, completedAt: null, status: 'completed'}] }} )[3]?.value, '—')
assert.equal(buildAnnualReportStats(year, { posts: { verifiedComplete: true, rows: [{id: 1, publishedDate: '2026-01-01'}, {id: 1, publishedDate: '2025-01-01'}] }} )[1]?.value, '—')
console.log('年度統計口徑 PASS')
