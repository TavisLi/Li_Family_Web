'use client'

import React, { useEffect, useId, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import type { TravelAtlasEntry } from '@/lib/travel-atlas'
import { cn } from '@/lib/utils'
import { TravelAtlasMapView } from './travel-atlas-map-view'

export function TravelGalleryExplorer({ entries, cards, children, style }: {
  entries: readonly TravelAtlasEntry<{ day: number | null; time?: string | null }>[]
  cards: Record<string, React.ReactNode>
  children: React.ReactNode
  style: 'editorial-journal' | 'cinematic-timeline' | 'family-scrapbook'
}) {
  const searchParams = useSearchParams()
  const view = searchParams?.get('view') === 'map' ? '地圖' : '相簿'

  function setView(label: '相簿' | '地圖') {
    // Display preference only; never persist photo IDs, coordinates, or private data.
    // Next synchronizes native history updates with useSearchParams without a fetch.
    const url = new URL(window.location.href)
    if (label === '地圖') url.searchParams.set('view', 'map')
    else url.searchParams.delete('view')
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
  }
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

/** A native navigation revalidates authorization and avoids a stalled client RSC
 * transition when returning from a story. Preserve only the display preference. */
export function GalleryNavigationLink({ href, children, ...props }: Omit<React.ComponentProps<'a'>, 'href'> & { href: string }) {
  const searchParams = useSearchParams()
  const [pending, setPending] = useState(false)
  const target = new URL(href, 'https://gallery.invalid')
  if (searchParams?.get('view') === 'map' && target.searchParams.get('type') !== 'youtube') {
    target.searchParams.set('view', 'map')
  }
  useEffect(() => {
    const reset = () => setPending(false)
    window.addEventListener('pageshow', reset)
    return () => window.removeEventListener('pageshow', reset)
  }, [])
  return <a {...props} href={`${target.pathname}${target.search}${target.hash}`} aria-busy={pending || undefined} onClick={event => {
    props.onClick?.(event)
    if (!event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) setPending(true)
  }}>
    {children}{pending && <span role="status" className="ml-2 text-xs font-normal">載入中…</span>}
  </a>
}
