'use client'

import React, { useId, useState } from 'react'
import type { TravelAtlasEntry } from '@/lib/travel-atlas'
import { cn } from '@/lib/utils'
import { TravelAtlasMapView } from './travel-atlas-map-view'

export function TravelGalleryExplorer({ entries, cards, children, style }: {
  entries: readonly TravelAtlasEntry<{ day: number | null; time?: string | null }>[]
  cards: Record<string, React.ReactNode>
  children: React.ReactNode
  style: 'editorial-journal' | 'cinematic-timeline' | 'family-scrapbook'
}) {
  const [view, setView] = useState<'相簿' | '地圖'>('相簿')
  const id = useId()

  return (
    <div className="mt-8 lg:mt-12">
      <div role="group" aria-label="相簿檢視" className={cn("mb-6 flex gap-6 border-b lg:hidden", style === "cinematic-timeline" ? "border-white/20" : "border-[#cfc2ae]")}>
        {(['相簿', '地圖'] as const).map(label => (
          <button
            key={label}
            type="button"
            aria-pressed={view === label}
            aria-controls={label === '相簿' ? `${id}-photos` : `${id}-map`}
            className={cn(
              'min-h-11 border-b-2 px-2 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2',
              style === 'cinematic-timeline'
                ? (view === label ? 'border-[#ddae73] text-[#ddae73]' : 'border-transparent text-white/70')
                : (view === label ? 'border-[#a34031] text-[#a34031]' : 'border-transparent text-[#625a50]'),
            )}
            onClick={() => setView(label)}
          >{label}</button>
        ))}
      </div>
      <div className="grid items-start gap-10">
        <div id={`${id}-map`} className={cn('min-w-0 lg:block', style === 'cinematic-timeline' && 'gallery-cinematic', view === '相簿' && 'hidden')}>
          <TravelAtlasMapView entries={entries} renderDetail={entry => cards[entry.id]} renderSummary={entry => <span className="block text-xs font-mono opacity-80">{entry.item.day !== null ? `DAY ${entry.item.day}` : "旅程影像"}{entry.item.time ? ` · ${entry.item.time}` : ""}</span>} tone="editorial" layout="gallery" galleryStyle={style} />
        </div>
        <div id={`${id}-photos`} className={cn('min-w-0 lg:block', view === '地圖' && 'hidden')}>
          {children}
        </div>
      </div>
    </div>
  )
}
