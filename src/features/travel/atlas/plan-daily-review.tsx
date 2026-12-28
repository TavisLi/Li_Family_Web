'use client'

import { useState } from 'react'
import { TravelAtlasMap } from '../travel-atlas-map'
import { buildGoogleMapsNavigation, type TravelAtlasEntry } from '@/lib/travel-atlas'
import type { PlanDailyDay, PlanDailyItem, SyntheticAudience } from './plan-daily-projection'

export function PlanDailyReview({days,audience}:{days:readonly PlanDailyDay[];audience:SyntheticAudience}) {
  const [selectedDay,setSelectedDay]=useState(days[0]?.key ?? '')
  const day=days.find(d=>d.key===selectedDay) ?? days[0]
  return <main className="min-h-screen bg-[#f7f7f2] text-slate-900 pb-12">
    <div className="bg-[#243c36] px-4 py-2 text-center text-xs text-white">本機合成資料 · 不是正式家庭旅程 · 不連外部地圖</div>
    <header className="border-b border-[#dcded3] bg-white"><div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-5 py-3 sm:py-5"><span className="font-serif text-lg font-semibold">Li Family <span className="text-amber-700">✦</span></span><span className="text-sm text-slate-500">Travel Plan</span></div></header>
    <div className="mx-auto max-w-7xl px-4 sm:px-8">
      <div className="mt-3 flex flex-wrap sm:mt-6 items-center gap-2 text-xs"><span className="font-semibold text-slate-600">模擬閱讀者：</span>{([['anonymous','公開訪客'],['family','家人'],['admin-preview','Admin 預覽']] as const).map(([id,label])=><a key={id} href={`/atlas-review/plan?audience=${id}`} aria-current={id===audience?'page':undefined} className={`inline-flex min-h-11 items-center rounded-full border px-3 ${id===audience?'bg-[#243c36] text-white border-[#243c36]':'bg-white border-slate-300'} focus-visible:outline focus-visible:outline-2`}>{label}</a>)}</div>
      <section className="mb-4 mt-4 border-b border-[#dcded3] pb-3 sm:mb-6 sm:mt-9 sm:pb-6"><p className="text-xs font-semibold tracking-widest text-amber-800">A DAY TO EXPLORE · 合成旅程</p><h1 className="mt-2 font-serif text-2xl sm:mt-3 font-semibold sm:text-5xl">把一天走成風景</h1><p className="mt-2 text-sm leading-6 text-slate-600 sm:mt-3 sm:text-base sm:leading-7">每天去哪裡、怎麼走，都能從行程和地圖一起理解。</p></section>
      {!day ? <p role="status" className="rounded-lg border p-5">目前沒有可閱讀的行程。</p> : <>
        <nav aria-label="日期選擇" className="mb-3 flex flex-wrap gap-2 sm:mb-5">{days.map(d=><button key={d.key} type="button" aria-pressed={day.key===d.key} onClick={()=>setSelectedDay(d.key)} className={`min-h-11 rounded-md border px-4 py-2 text-sm font-semibold ${day.key===d.key?'border-[#52675d] bg-[#52675d] text-white':'border-[#dcded3] bg-white text-slate-700'} focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2`}>{d.label}</button>)}</nav>
        <section className="mb-5"><div className="flex flex-wrap items-baseline justify-between gap-2"><h2 className="font-serif text-2xl font-semibold">{day.title}</h2><p role="status" className="text-sm text-slate-600">{day.entries.length} 個行程 · {day.entries.filter(e=>e.coordinate).length} 個可定位</p></div><p className="mt-1 max-w-3xl text-sm leading-6 sm:mt-2 sm:leading-7 text-slate-600">{day.body}</p></section>
        <TravelAtlasMap key={day.key} layout="plan" entries={day.entries} renderSummary={e=><span className="mt-1 block text-xs font-normal tabular-nums text-slate-500">{e.item.time} · {e.item.detail}</span>} renderDetail={e=><PlanStopDetail entry={e}/>} />
        <p className="mt-6 text-xs leading-6 text-slate-500">合成地圖使用本機陸地輪廓；並非實際街道或規劃路線。家人限定／預覽資料不提供對外導航。</p>
      </>}
    </div>
  </main>
}

function PlanStopDetail({entry}:{entry:TravelAtlasEntry<PlanDailyItem>}) {
  const navigation=entry.item.navigationAllowed ? buildGoogleMapsNavigation({coordinate:entry.coordinate,address:entry.item.address}):null
  return <>{entry.item.address && <p>參考地址：{entry.item.address}</p>}{navigation?.status==='ready'?<a href={navigation.href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-md border border-amber-700 px-3 text-sm font-semibold text-amber-800 focus-visible:outline focus-visible:outline-2">在 Google Maps 開啟目的地（合成示意）↗</a>:<p className="text-sm text-slate-500">此地點未提供外部導航；仍可閱讀原行程。</p>}</>
}
