import type { Metadata } from 'next'

import { TravelCorridorAtlas } from '@/features/travel/travel-corridor-atlas'
import { TravelIndexPage } from '@/features/travel/travel-index-page'
import { getTravelCorridor } from '@/lib/data/travel-corridor'
import { metadataImageUrl } from '@/lib/site-metadata'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  alternates: {
    canonical: '/travel',
  },
  title: 'Travel',
  description: 'Web Li 家庭旅行索引廊道，收納規劃中、過往規劃與旅行回憶。',
  openGraph: {
    images: [{ url: metadataImageUrl(null) }],
  },
}

export default async function TravelPage() {
  const now = new Date()
  const { projects, entries, mapDataUnavailable } = await getTravelCorridor(now)

  return <TravelIndexPage currentDate={now} projects={projects} corridor={<TravelCorridorAtlas entries={entries} mapDataUnavailable={mapDataUnavailable} />} />
}
