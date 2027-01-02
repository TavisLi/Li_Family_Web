'use client'

import { useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, LockKeyhole, Sparkles } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { ImageFallback } from '@/components/ui/image-fallback'
import { PayloadImage } from '@/components/ui/payload-image'
import type { WrappedSnapshot } from '@/payload/payload-types'

type WrappedStoryProps = {
  snapshot: WrappedSnapshot
  /** Explicitly set only by the local synthetic review harness. */
  synthetic?: boolean
}

export function WrappedStory({ snapshot, synthetic = false }: WrappedStoryProps) {
  const slides = useMemo(() => buildSlides(snapshot), [snapshot])
  const [index, setIndex] = useState(0)
  const currentIndex = Math.min(index, slides.length - 1)
  const slide = slides[currentIndex]!
  const stats = snapshot.stats ?? []
  const blocks = snapshot.blocks ?? []
  const storyRef = useRef<HTMLElement>(null)
  const go = (next: number) => setIndex(Math.min(Math.max(next, 0), slides.length - 1))
  const goFromCard = (next: number) => {
    go(next)
    storyRef.current?.focus()
    storyRef.current?.scrollIntoView({ block: 'start' })
  }

  return (
    <main className="min-h-[calc(100vh-3.5rem)] bg-slate-950 text-white">
      <section className="relative mx-auto grid w-full max-w-6xl gap-6 px-4 py-8 sm:px-6 md:py-14">
        <header className="space-y-3">
          {synthetic ? (
            <p className="rounded-md border border-amber-300/40 bg-amber-100/10 px-4 py-2 text-sm font-semibold text-amber-100">合成示範，不是 {snapshot.year} 年實際資料</p>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-300">
            <p className="inline-flex items-center gap-2 font-semibold text-cyan-100"><Sparkles className="size-4" aria-hidden="true" /> 年度時光報告 · {snapshot.year}</p>
            <p className="inline-flex items-center gap-2"><LockKeyhole className="size-4" aria-hidden="true" /> 家人模式</p>
          </div>
          <h1 className="text-3xl font-semibold leading-tight sm:text-5xl">{snapshot.year}，我們一起走過。</h1>
          <p className="text-sm leading-relaxed text-slate-300">1 月 1 日至 12 月 31 日 · 臺北時間</p>
        </header>

        <div className="grid gap-4 lg:grid-cols-[0.92fr_1.08fr]">
          <div className="overflow-hidden rounded-xl border border-white/15 bg-gradient-to-br from-slate-800 to-cyan-950 p-5 shadow-xl sm:p-7">
            {snapshot.heroMedia && typeof snapshot.heroMedia !== 'number' ? (
              <PayloadImage className="aspect-[4/3] rounded-lg" fallbackLabel="年度封面尚未提供" media={snapshot.heroMedia} priority sizes="(min-width: 1024px) 42vw, 100vw" tone="leo" />
            ) : (
              <div className="flex min-h-40 flex-col justify-end rounded-lg border border-cyan-100/15 bg-slate-950/30 p-5 sm:aspect-[4/3]">
                <p className="text-5xl font-semibold tracking-tight text-cyan-100 sm:text-7xl">{snapshot.year}</p>
                <ImageFallback className="mt-3 aspect-auto min-h-16 border-0 bg-none shadow-none before:hidden" label="暫無年度封面照片" tone="leo" />
              </div>
            )}
            <p className="mt-4 text-sm leading-7 text-slate-300">年度統計以當年可確認的紀錄為準。未確認的資料以「—」表示，與已確認為零不同。</p>
          </div>
          <article id="annual-story" ref={storyRef} tabIndex={-1} className="flex scroll-mt-20 min-h-72 min-w-0 flex-col justify-between rounded-xl border border-white/15 bg-slate-900 p-5 sm:p-8" aria-live="polite" aria-atomic="true">
            <div className="min-w-0">
              <p className="font-medium text-cyan-200">{slide.section}</p>
              <h2 className="mt-4 break-words text-2xl font-semibold leading-tight sm:text-4xl">{slide.title}</h2>
              {slide.value !== null ? <p className="mt-5 break-words text-4xl font-semibold text-cyan-100 sm:text-6xl">{slide.value}</p> : null}
              <p className="mt-5 break-words text-base leading-8 text-slate-200">{slide.body}</p>
            </div>
            <div className="mt-8 flex items-center justify-between gap-2">
              <Button className="h-11 bg-white/10 px-3 text-white" disabled={currentIndex === 0} type="button" variant="outline" onClick={() => go(currentIndex - 1)}>
                <ChevronLeft className="size-4" aria-hidden="true" /> 上一頁
              </Button>
              <p className="shrink-0 text-xs font-medium text-slate-300 sm:text-sm">{currentIndex + 1} / {slides.length}</p>
              <Button className="h-11 bg-white/10 px-3 text-white" disabled={currentIndex === slides.length - 1} type="button" variant="outline" onClick={() => go(currentIndex + 1)}>
                下一頁 <ChevronRight className="size-4" aria-hidden="true" />
              </Button>
            </div>
          </article>
        </div>
        <section aria-labelledby="annual-stats-title">
          <h2 id="annual-stats-title" className="text-xl font-semibold">這一年，留下哪些紀錄？</h2>
          {stats.length ? (
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {stats.map((stat, position) => (
                <button type="button" className="flex min-w-0 flex-col items-start rounded-lg border border-white/15 bg-slate-900 p-4 text-left hover:border-cyan-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-200" key={stat.id ?? position} onClick={() => goFromCard(position + 1)} aria-controls="annual-story" aria-pressed={currentIndex === position + 1}>
                  <span className="block break-words text-3xl font-semibold text-cyan-100">{stat.value?.trim() || '—'}</span>
                  <span className="mt-2 block break-words font-medium text-slate-100">{stat.label}</span>
                  <span className="mt-2 block break-words text-sm leading-6 text-slate-300">{stat.note || '統計口徑尚未提供。'}</span>
                </button>
              ))}
            </div>
          ) : <p className="mt-4 rounded-lg border border-white/15 bg-slate-900 p-4 text-slate-300">年度統計尚未整理，並不代表沒有紀錄。</p>}
        </section>
        <section aria-labelledby="annual-stories-title">
          <h2 id="annual-stories-title" className="text-xl font-semibold">這一年的故事</h2>
          {blocks.length ? (
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {blocks.map((block, position) => (
                <button type="button" className="flex min-w-0 flex-col items-start rounded-lg border border-white/15 bg-slate-900 p-4 text-left hover:border-cyan-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-cyan-200" key={block.id ?? position} onClick={() => goFromCard(stats.length + position + 1)} aria-controls="annual-story" aria-pressed={currentIndex === stats.length + position + 1}>
                  <span className="block text-sm font-medium text-cyan-200">{blockLabels[block.kind]}</span>
                  <span className="mt-2 block break-words font-medium">{block.title}</span>
                  <span className="mt-2 block text-sm text-slate-300">閱讀故事 ›</span>
                </button>
              ))}
            </div>
          ) : <p className="mt-4 rounded-lg border border-white/15 bg-slate-900 p-4 text-slate-300">尚無已收錄的年度故事。</p>}
        </section>
      </section>
    </main>
  )
}

const blockLabels: Record<NonNullable<WrappedSnapshot['blocks']>[number]['kind'], string> = {
  travel: '旅行記憶', memory: '時光紀錄', blog: '年度文字', wish: '共同願望',
}

function buildSlides(snapshot: WrappedSnapshot) {
  return [
    { section: '年度序曲', title: '把日子，留成故事。', body: snapshot.summary || '年度摘要尚未整理。', value: null },
    ...(snapshot.stats ?? []).map(stat => ({ section: '年度統計', title: stat.label, body: stat.note || '統計口徑尚未提供。', value: stat.value?.trim() || '—' })),
    ...(snapshot.blocks ?? []).map(block => ({ section: blockLabels[block.kind], title: block.title, body: block.body || '故事內容尚未提供。', value: block.accent ?? null })),
  ]
}
