import { LockKeyhole, Sparkles } from 'lucide-react'

import type { WrappedPageData } from '@/lib/data/wrapped'
import { WrappedStoryLoader } from './wrapped-story-loader'

type WrappedPageProps = {
  data: WrappedPageData
}

export function WrappedPage({ data }: WrappedPageProps) {
  if (data.available && data.snapshot) {
    return <WrappedStoryLoader snapshot={data.snapshot} />
  }

  return (
    <main className="min-h-[calc(100vh-3.5rem)] overflow-hidden bg-slate-950 text-white">
      <section className="mx-auto grid min-h-[calc(100vh-3.5rem)] w-full max-w-7xl items-center gap-8 px-5 py-10 lg:grid-cols-[0.92fr_1.08fr]">
        <div>
          <p className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3 py-1 text-sm font-semibold text-cyan-100 backdrop-blur-xl">
            <Sparkles className="size-4" aria-hidden="true" />
            年度時光報告
          </p>
          <h1 className="mt-6 max-w-3xl text-[clamp(2rem,9vw,4.25rem)] font-semibold leading-[1.02] tracking-normal md:text-[clamp(3.25rem,4vw,3.8rem)] lg:whitespace-nowrap">
            年度時光報告正在醞釀
          </h1>
          <p className="mt-6 max-w-2xl text-base leading-8 text-slate-300 md:text-lg">
            {data.previewReason === 'no-published-snapshot'
              ? '目前沒有已發布的年度報告。年度資料尚待整理或確認，並不代表沒有家庭紀錄。'
              : '目前不在年度報告開放期間。開放後可在這裡閱讀完整年度故事。'}
          </p>
          <p className="mt-6 inline-flex items-center gap-2 rounded-md border border-white/15 bg-white/10 px-3 py-2 text-sm font-medium text-slate-200 backdrop-blur-xl">
            <LockKeyhole className="size-4" aria-hidden="true" />
            此頁需以家人模式登入。
          </p>
        </div>

        <div className="rounded-lg border border-white/15 bg-white/10 p-4 shadow-2xl shadow-cyan-950/20 backdrop-blur-xl">
          <div className="flex min-h-64 flex-col justify-end rounded-lg border border-white/15 bg-gradient-to-br from-slate-800 to-cyan-950 p-7 sm:aspect-[4/3]">
            <p className="text-3xl font-semibold text-cyan-100">等待下一份年度報告</p>
            <p className="mt-4 text-sm leading-7 text-slate-300">未開放的年度報告不會在此顯示統計或封面。</p>
          </div>
        </div>
      </section>
    </main>
  )
}
