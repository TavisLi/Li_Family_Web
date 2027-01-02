import React from 'react'
import { ImageIcon } from 'lucide-react'
import { PayloadImage } from '@/components/ui/payload-image'
import { resolveDailyHeroMedia, type TravelMemoryDayView } from '@/lib/travel-memory'
import type { Media } from '@/payload/payload-types'
import { CinematicShowcaseClient, type CinematicChapter } from './travel-cinematic-showcase-client'

function preview(text: string | null | undefined, fallback: string) {
  const chars = Array.from(text?.trim() || fallback)
  return chars.length > 280 ? `${chars.slice(0,280).join('')}…` : chars.join('')
}
/** Deliberately omit all storage/identity metadata from client image props. */
export function projectShowcaseMedia(media: Media | number | null | undefined) {
  if (!media || typeof media !== 'object') return null
  const url = media.sizes?.large?.url ?? media.sizes?.medium?.url ?? media.url
  return url ? { altText: media.altText, url } : null
}
function scene(media: Media | number | null | undefined, title: string) {
  const display = projectShowcaseMedia(media)
  if (display) return <PayloadImage key={display.url} className="absolute inset-0 h-full w-full !aspect-auto rounded-none" fallbackLabel={title} fit="cover" media={display} sizes="100vw" tone="travel" />
  return <div className="absolute inset-0 grid place-content-center gap-3 px-6 text-center text-[#d0d6d1]" role="img" aria-label="影像尚未提供"><div className="mx-auto h-px w-16 bg-[#ddae73]"/><ImageIcon className="mx-auto size-7 text-[#ddae73]" aria-hidden="true"/><span className="text-sm">影像尚未提供</span><span className="text-xs text-white/65">保留文字故事，不以示意圖代替照片</span></div>
}
/** Consumes existing authorized Memory+Day view only. Never consumes raw geo or changes access. */
export function TravelCinematicShowcase({view}:{view:TravelMemoryDayView}) {
  const home = `/travel/${encodeURIComponent(view.memory.slug)}`
  const dayPath = `${home}/day/${encodeURIComponent(view.day.dayKey)}`
  const chapters: CinematicChapter[] = [
    { id: 'overview', label:'地區總覽', title:view.memory.title, body:preview(view.memory.summary,'從旅行首頁閱讀全旅程脈絡。'), href:home, linkLabel:'旅行首頁', hasVisual:!!projectShowcaseMedia(view.memory.coverImage), scene:scene(view.memory.coverImage,view.memory.title) },
    { id: `day:${view.day.dayKey}`, label:`Day ${String(view.day.day).padStart(2,'0')}`, title:view.day.title, body:preview(view.day.story || view.day.theme,'閱讀這一天的時間軸與故事。'), href:'#cinematic-day-story', linkLabel:'閱讀完整每日故事', scene:scene(resolveDailyHeroMedia(view.day),view.day.title) }
  ]
  for(const moment of view.day.moments ?? []) {
    const photo = (moment.placements ?? []).find(p=>p.type==='photo' && p.media && typeof p.media==='object' && (p.media.url || p.media.sizes?.large?.url || p.media.sizes?.medium?.url))
    chapters.push({id:`moment:${moment.momentKey}`,label:[moment.time,moment.location].filter(Boolean).join(' · ') || 'Moment',title:moment.title,body:preview(moment.body,'閱讀原始故事片段及已提供影像。'),href:`${dayPath}#moment-${encodeURIComponent(moment.momentKey)}`,linkLabel:'閱讀完整片段',scene:scene(photo?.media,moment.title),caption:photo?.caption})
  }
  return <CinematicShowcaseClient chapters={chapters}/>
}
