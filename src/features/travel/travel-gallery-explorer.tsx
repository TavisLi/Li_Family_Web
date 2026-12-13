'use client'

import React, { useId, useState } from 'react'
import type { TravelAtlasEntry } from '@/lib/travel-atlas'
import { cn } from '@/lib/utils'
import { TravelAtlasMapView } from './travel-atlas-map-view'

export function TravelGalleryExplorer({ entries, cards, children }: {
  entries: readonly TravelAtlasEntry<null>[]
  cards: Record<string, React.ReactNode>
  children: React.ReactNode
}) {
  const [view, setView] = useState<'相簿' | '地圖'>('相簿')
  const id = useId()

  return (
    <div className="mt-8 lg:mt-12">
      <div role="group" aria-label="相簿檢視" className="mb-6 flex gap-6 border-b border-[#cfc2ae] lg:hidden">
        {(['相簿', '地圖'] as const).map(label => (
          <button
            key={label}
            type="button"
            aria-pressed={view === label}
            aria-controls={label === '相簿' ? `${id}-photos` : `${id}-map`}
            className={cn(
              'min-h-11 border-b-2 px-2 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2',
              view === label ? 'border-[#a34031] text-[#a34031]' : 'border-transparent text-[#625a50]',
            )}
            onClick={() => setView(label)}
          >{label}</button>
        ))}
      </div>
      <div className="grid items-start gap-10 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
        <div id={`${id}-map`} className={cn('min-w-0 lg:sticky lg:top-20 lg:block', view === '相簿' && 'hidden')}>
          <TravelAtlasMapView entries={entries} renderDetail={entry => cards[entry.id]} tone="editorial" layout="gallery" />
        </div>
        <div id={`${id}-photos`} className={cn('min-w-0 lg:block', view === '地圖' && 'hidden')}>
          {children}
        </div>
      </div>
    </div>
  )
}
