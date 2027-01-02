'use client'

import Link from 'next/link'
import { ArrowLeft, ArrowRight, CirclePause, Play } from 'lucide-react'
import React, { useEffect, useRef, useState, type ReactNode } from 'react'

export type CinematicChapter = { id: string; label: string; title: string; body: string; href: string; linkLabel: string; scene: ReactNode; hasVisual?: boolean; caption?: string | null }

export function CinematicShowcaseClient({ chapters }: { chapters: readonly CinematicChapter[] }) {
  const [chapterId, setChapterId] = useState(chapters[0]?.id)
  const [stopped, setStopped] = useState(false)
  const [systemReduced, setSystemReduced] = useState(true)
  const scene = useRef<HTMLDivElement>(null)
  const motion = useRef<Animation | null>(null)
  const pendingMotion = useRef(false)
  const current = Math.max(0, chapters.findIndex((chapter) => chapter.id === chapterId))
  const active = chapters[current]
  const reduced = stopped || systemReduced
  function cancelMotion() { motion.current?.cancel(); motion.current = null }
  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)')
    function synchronize() { cancelMotion(); setSystemReduced(preference.matches) }
    function stopOnDeparture() { cancelMotion() }
    synchronize()
    preference.addEventListener('change', synchronize)
    document.addEventListener('visibilitychange', stopOnDeparture)
    window.addEventListener('pagehide', stopOnDeparture)
    return () => { preference.removeEventListener('change', synchronize); document.removeEventListener('visibilitychange', stopOnDeparture); window.removeEventListener('pagehide', stopOnDeparture); cancelMotion() }
  }, [])
  function select(index: number) { cancelMotion(); if (index === current) return; pendingMotion.current = true; setChapterId(chapters[index]?.id) }
  useEffect(() => {
    cancelMotion()
    const requested = pendingMotion.current
    pendingMotion.current = false
    if (requested && !reduced && !document.hidden && scene.current?.animate) {
      motion.current = scene.current.animate([{ opacity: 0.8, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 280, easing: 'ease-out' })
    }
    return cancelMotion
  }, [active?.id, reduced])
  if (!active) return null
  const isOverview = active.id === 'overview'
  // Day opens with text on the left; ensuing moments alternate like a printed monograph.
  const paperImageFirst = current % 2 === 0
  const chapterNumber = String(current+1).padStart(2,'0')
  const totalNumber = String(chapters.length).padStart(2,'0')
  const action = 'inline-flex min-h-11 items-center justify-center gap-2 border border-white/30 px-4 py-2 text-sm font-semibold text-[#f3efe6] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#ddae73] disabled:opacity-40'
  const caption = <figcaption className={`flex flex-wrap items-baseline justify-between gap-2 px-4 py-3 text-xs leading-5 ${isOverview ? 'text-[#ddd7c9]' : 'text-[#4c6159]'}`}><span>{active.caption || active.label}</span><span className="font-mono tabular-nums">{!isOverview && '圖版 '}{chapterNumber} / {totalNumber}</span></figcaption>
  return <section id="cinematic-showcase" aria-labelledby="showcase-heading" className="scroll-mt-24 mx-auto w-full max-w-7xl bg-[#0d0f0e] px-4 py-10 sm:px-6 md:px-10 md:py-16" data-cinematic-showcase="true">
    <header className="mb-6 flex flex-wrap items-end justify-between gap-5 border-b border-[#a98a62]/40 pb-5">
      <div><p className="text-xs tracking-[0.16em] text-[#d8b989]">電影式旅程</p><h2 id="showcase-heading" className="mt-2 font-serif text-3xl font-medium leading-tight text-[#f5f2eb] md:text-5xl">一日，逐幕展開</h2><p className="mt-2 max-w-xl text-sm leading-7 text-[#c3c9c3]">從地區總覽到每日篇章，由你決定觀看順序。</p></div>
      <button className={action} type="button" aria-pressed={reduced} disabled={systemReduced} onClick={() => { cancelMotion(); setStopped(!stopped) }}>{reduced ? <Play className="size-4" aria-hidden="true" /> : <CirclePause className="size-4" aria-hidden="true" />}{systemReduced ? '依系統關閉動態' : stopped ? '開啟動態' : '關閉動態'}</button>
    </header>
    <div className="mb-5 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-white/15 pb-4" data-showcase-transport="true">
      <button className={`${action} w-full max-w-28 justify-self-start !gap-1 !px-2 whitespace-nowrap`} type="button" disabled={current===0} onClick={()=>select(current-1)}><ArrowLeft className="size-4 shrink-0" aria-hidden="true"/>上一幕</button>
      <p role="status" aria-live="polite" className="min-w-0 text-center text-xs text-[#d8b989]"><span className="sr-only">第 {current+1} / {chapters.length} 幕 · {active.label}</span><span aria-hidden="true" className="font-mono tabular-nums whitespace-nowrap">#{chapterNumber} / {totalNumber}</span></p>
      <button className={`${action} w-full max-w-28 justify-self-end !gap-1 !px-2 whitespace-nowrap`} type="button" disabled={current===chapters.length-1} onClick={()=>select(current+1)}>下一幕<ArrowRight className="size-4 shrink-0" aria-hidden="true"/></button>
    </div>
    <div ref={scene} className="min-w-0" data-showcase-scene="true" data-showcase-presentation={isOverview ? 'cinema' : 'editorial'}>
      {isOverview ? <div>
        <figure className="relative min-w-0 bg-[#182421]">
          {active.hasVisual ? <div className="relative isolate flex min-h-[20rem] aspect-[4/5] items-end overflow-hidden md:min-h-[25rem] md:aspect-[21/9]" data-showcase-screen="true">
            {active.scene}
            <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#090d0c] via-[#090d0c]/75 to-transparent"/>
            <div className="relative z-10 w-full px-5 pb-6 pt-24 text-[#fffaf0] sm:px-8 md:px-12 md:pb-12" data-showcase-hero-title="true">
              <p className="mb-3 flex items-center gap-3 text-sm font-medium tracking-wide text-[#ecd4a7]"><span aria-hidden="true" className="h-px w-8 bg-[#ecd4a7]"/>序幕 · {active.label}</p>
              <h3 className="max-w-4xl break-words font-serif text-[2.3rem] font-medium leading-[1.16] [overflow-wrap:anywhere] md:text-6xl lg:text-7xl">{active.title}</h3>
            </div>
          </div> : <div className="relative aspect-[4/3] overflow-hidden md:aspect-[21/9]" data-showcase-screen="true">{active.scene}</div>}
          {caption}
        </figure>
        <div className="grid min-w-0 gap-5 px-1 py-7 text-[#f5f2eb] md:grid-cols-[1.1fr_0.9fr] md:gap-14 md:px-6 md:py-9">
          {!active.hasVisual && <div className="md:col-span-2"><p className="text-xs text-[#d8b989]">{active.label}</p><h3 className="mt-3 break-words font-serif text-3xl font-medium leading-[1.2] md:text-5xl">{active.title}</h3></div>}
          <div className="min-w-0"><p className="whitespace-pre-wrap break-words text-base leading-7 text-[#d8ded8]">{active.body}</p></div>
          <Link href={active.href} prefetch={false} className="inline-flex min-h-11 w-fit items-center gap-2 self-start border-b border-[#d8b989] text-sm font-semibold text-[#d8b989] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 md:justify-self-end">{active.linkLabel}<ArrowRight className="size-4" aria-hidden="true" /></Link>
        </div>
      </div> : <div className="bg-[#f5f2eb] text-[#202c29]">
        <div className={`grid min-w-0 gap-6 px-5 py-8 sm:px-9 md:items-center md:gap-10 md:px-10 md:py-12 lg:gap-14 lg:px-14 lg:py-16 ${paperImageFirst ? 'md:grid-cols-[1.12fr_0.88fr]' : 'md:grid-cols-[0.85fr_1.15fr]'}`} data-showcase-paper-spread={paperImageFirst ? 'plate-first' : 'copy-first'}>
          <div className={`min-w-0 ${paperImageFirst ? 'md:order-2' : ''}`} data-showcase-copy="true">
            <div className="mb-5 flex flex-wrap items-baseline gap-3 border-b border-[#a99d88] pb-4"><span aria-hidden="true" className="font-serif text-5xl font-medium leading-none text-[#61756a] md:text-6xl">{chapterNumber}</span><span className="min-w-0 break-words text-sm font-medium text-[#53685c]">{active.label}</span></div>
            <h3 className="break-words font-serif text-3xl font-medium leading-[1.2] md:text-4xl">{active.title}</h3>
            <p className="mt-5 max-w-prose whitespace-pre-wrap break-words text-base leading-8 text-[#35463e]">{active.body}</p>
            <Link href={active.href} prefetch={false} className="mt-5 inline-flex min-h-11 items-center gap-2 border-b border-[#53685c] text-sm font-semibold text-[#354b41] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4">{active.linkLabel}<ArrowRight className="size-4" aria-hidden="true" /></Link>
          </div>
          <figure className={`min-w-0 ${paperImageFirst ? 'md:order-1' : ''}`} data-showcase-plate="true">
            <div className={`relative aspect-[4/3] overflow-hidden bg-[#182421] ${paperImageFirst ? 'md:aspect-[5/4]' : 'md:aspect-[16/10]'}`} data-showcase-screen="true">{active.scene}</div>
            {caption}
          </figure>
        </div>
      </div>}
      <p className="mt-4 border-l border-[#d8b989]/70 pl-3 text-xs leading-6 text-[#bcc5bd]">本展示尚未連結有序地理投影，保留完整文字時間軸，不以照片推測位置。</p>
    </div>
    <details className="mt-4 border-b border-white/15"><summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold tracking-wide text-[#d8b989] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">直接選擇電影章節</summary><nav aria-label="電影章節"><ol className="grid gap-0 md:max-h-[19rem] md:overflow-y-auto">{chapters.map((chapter,i)=><li key={chapter.id} className="border-b border-white/10"><button type="button" aria-current={current===i?'step':undefined} onClick={()=>select(i)} className={`grid min-h-12 w-full min-w-0 grid-cols-[3rem_minmax(0,1fr)] items-center gap-3 px-2 py-3 text-left text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#d8b989] ${current===i?'bg-[#233330] text-[#d8b989]':'text-[#e0e3dc] hover:bg-white/5'}`}><span className="font-mono tabular-nums">{String(i+1).padStart(2,'0')}</span><span className="break-words">{chapter.label} · {chapter.title}</span></button></li>)}</ol></nav></details>
  </section>
}
