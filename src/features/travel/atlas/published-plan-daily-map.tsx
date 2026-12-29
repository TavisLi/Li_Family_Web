'use client'

import {useState} from 'react'
import {TravelAtlasMap} from '../travel-atlas-map'
import {buildGoogleMapsNavigation} from '@/lib/travel-atlas'
import type {PublishedPlanDay} from '@/lib/data/plan-daily-map-projection'

export function PublishedPlanDailyMap({days}:{days:readonly PublishedPlanDay[]}) {
  const [selected,setSelected]=useState(days[0]?.key??'')
  const day=days.find(d=>d.key===selected)??days[0]
  if(!day)return null
  return <section aria-label="每日旅行地圖" className="mx-auto w-full max-w-7xl px-4 pb-12 sm:px-8">
    <div className="mb-4 border-b border-[#dcded3] pb-3 sm:mb-6 sm:pb-6">
      <p className="text-xs font-semibold tracking-widest text-amber-800">TRAVEL PLAN · 每日行程</p>
      <h2 className="mt-2 font-serif text-2xl font-semibold sm:text-4xl">把一天走成風景</h2>
      <p className="mt-2 text-sm leading-6 text-slate-600">選擇日期，探索已確認的旅行地點。完整行程文字保留在下方。</p>
    </div>
    <nav aria-label="日期選擇" className="mb-3 flex flex-wrap gap-2 sm:mb-5">{days.map(d=><button key={d.key} type="button" aria-pressed={day.key===d.key} onClick={()=>setSelected(d.key)} className={`min-h-11 rounded-md border px-4 py-2 text-sm font-semibold ${day.key===d.key?'border-[#52675d] bg-[#52675d] text-white':'border-[#dcded3] bg-white text-slate-700'} focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2`}>{d.label}</button>)}</nav>
    <h3 className="mb-3 font-serif text-xl font-semibold">{day.title}</h3>
    <TravelAtlasMap key={day.key} layout="plan" entries={day.entries} renderDetail={entry=>{
      const link=entry.item.navigationAllowed?buildGoogleMapsNavigation({coordinate:entry.coordinate}):null
      return link?.status==='ready'?<a href={link.href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-md border border-amber-700 px-3 text-sm font-semibold text-amber-800 focus-visible:outline focus-visible:outline-2">在 Google Maps 開啟目的地 ↗</a>:<p className="text-sm text-slate-500">僅供地圖參考，不提供對外導航；請另行確認入口、停車或集合點。</p>
    }}/>
    <p className="mt-4 text-xs leading-6 text-slate-500">本機陸地輪廓為位置示意，並非街道或實際路線；僅公開且已確認的導航目的地提供對外導航。</p>
  </section>
}
