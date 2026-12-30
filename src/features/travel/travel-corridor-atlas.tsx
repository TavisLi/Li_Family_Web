'use client'

import React, { useMemo, useState } from 'react'
import Link from 'next/link'
import { TravelAtlasMap } from './travel-atlas-map'
import { corridorStatusLabel, filterCorridorEntries, type CorridorEntry, type CorridorStatus } from '@/lib/travel-corridor'

export function TravelCorridorAtlas({ entries, mapDataUnavailable = false }: { entries: readonly CorridorEntry[]; mapDataUnavailable?: boolean }) {
  const [year, setYear] = useState('all')
  const [status, setStatus] = useState<CorridorStatus | 'all'>('all')
  const years = useMemo(() => [...new Set(entries.map(entry => entry.item.year))].sort().reverse(), [entries])
  const filtered = useMemo(() => filterCorridorEntries(entries, year, status), [entries, year, status])
  return (
    <section aria-labelledby="corridor-atlas-heading" className="mx-auto w-full max-w-7xl px-5 pb-10">
      <div className="rounded-2xl border border-white/80 bg-white/70 p-4 shadow-sm sm:p-6">
        <p className="text-xs font-bold uppercase tracking-widest text-[#365b4c]">Travel Atlas</p>
        <h2 id="corridor-atlas-heading" className="mt-2 text-2xl font-semibold text-slate-950 md:text-3xl">從地圖探索家庭旅程</h2>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">依年份與狀態探索目前索引的旅程（最近 24 趟）。只顯示已核准的位置；缺少座標的旅行仍可閱讀。地圖不是實際行經路線，也不提供對外導航。</p>
        <div className="my-4 grid grid-cols-1 items-end gap-3 sm:flex sm:flex-wrap">
          <label className="grid min-w-0 flex-1 gap-1 text-sm font-semibold text-slate-800 sm:flex-none">年份
            <select className="min-h-11 rounded-md border border-slate-400 bg-white px-3 text-slate-950" value={year} onChange={event => setYear(event.target.value)}>
              <option value="all">全部年份</option>
              {years.map(value => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
          <label className="grid min-w-0 flex-1 gap-1 text-sm font-semibold text-slate-800 sm:flex-none">狀態
            <select className="min-h-11 rounded-md border border-slate-400 bg-white px-3 text-slate-950" value={status} onChange={event => setStatus(event.target.value as CorridorStatus | 'all')}>
              <option value="all">全部狀態</option>
              {Object.entries(corridorStatusLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <button type="button" className="min-h-11 rounded-md border border-slate-400 px-4 text-sm font-semibold hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50" disabled={year === 'all' && status === 'all'} onClick={() => { setYear('all'); setStatus('all') }}>清除篩選</button>
          <p role="status" aria-live="polite" className="min-h-11 self-end py-3 text-sm font-semibold text-slate-700">顯示 {filtered.length} / {entries.length} 趟旅行</p>
        </div>
        {filtered.length === 0 ? <p className="rounded-md border border-slate-300 bg-white p-5 text-slate-700">目前沒有符合篩選條件的旅行，請調整年份或狀態。</p> :
          <TravelAtlasMap key={year + ':' + status} entries={filtered} layout="corridor" tone="editorial" corridorDataUnavailable={mapDataUnavailable}
            renderSummary={entry => <span className="mt-1 block text-xs font-normal">{corridorStatusLabel[entry.item.status]} · {entry.item.range}</span>}
            renderLink={entry => <Link prefetch={false} className="inline-flex min-h-11 items-center text-sm font-semibold text-[#365b4c] underline underline-offset-4 focus-visible:outline focus-visible:outline-2" href={`/travel/${entry.item.slug}`}>前往{entry.title} →</Link>}
          />}
      </div>
    </section>
  )
}
