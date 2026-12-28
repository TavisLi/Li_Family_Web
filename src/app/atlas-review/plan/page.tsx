import { notFound } from 'next/navigation'
import { PlanDailyReview } from '@/features/travel/atlas/plan-daily-review'
import { createSyntheticPlan, parseSyntheticAudience, projectSyntheticPlanDays } from '@/features/travel/atlas/plan-daily-projection'
import { atlasReviewEnabled } from '@/features/travel/atlas/atlas-review-access'

export const dynamic = 'force-dynamic'
export const metadata={title:'Travel Plan · 本機合成審查',robots:{index:false,follow:false}}
export default async function SyntheticPlanReview({searchParams}:{searchParams:Promise<{audience?:string|string[]}>}) {
  // Additional local-only gate: no preview/production even when Atlas review is enabled.
  if(process.env.NODE_ENV!=='development'||!atlasReviewEnabled(process.env)|| (process.env.VERCEL_ENV && process.env.VERCEL_ENV!=='development')) notFound()
  const audience=parseSyntheticAudience((await searchParams).audience)
  const days=projectSyntheticPlanDays(createSyntheticPlan(),audience)
  return <PlanDailyReview key={audience} days={days} audience={audience}/>
}
