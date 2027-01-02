import 'server-only'

import { redirect } from 'next/navigation'
import type { WrappedSnapshot } from '@/payload/payload-types'
import { requireFamilyUser, userReq, type FamilySession } from './auth'
import { getPayloadClient } from './payload'
import { isWrappedAvailable } from './phase-7-domain'
import { isWrappedFamilyActor, projectWrappedHero, releasedWrappedWhere } from './wrapped-release-policy'

export type WrappedPageData = {
  snapshot: WrappedSnapshot | null
  available: boolean
  previewReason: 'no-published-snapshot'
}

export type WrappedHomeCta = {
  locked: boolean
  available: boolean
  year?: number
  summary?: string | null
}

export async function getWrappedPageData(): Promise<WrappedPageData> {
  const user = await requireFamilyUser('/family/login?next=/wrapped')
  if (!isWrappedFamilyActor(user)) redirect('/family/login?next=/wrapped')
  const currentDate = new Date()
  const payload = await getPayloadClient()
  const result = await payload.find({
    collection: 'wrapped-snapshots',
    depth: 1,
    limit: 1,
    overrideAccess: false,
    pagination: false,
    req: {
      user,
    },
    sort: '-year',
    where: releasedWrappedWhere(currentDate),
  })
  const snapshot = result.docs[0] ?? null
  const available = isWrappedAvailable({
    currentDate,
    snapshot,
  })

  return {
    snapshot: available && snapshot ? { ...snapshot, heroMedia: projectWrappedHero(snapshot.heroMedia) } : null,
    available,
    previewReason: 'no-published-snapshot',
  }
}

export async function getWrappedHomeCta(
  familySession: FamilySession,
): Promise<WrappedHomeCta> {
  if (!familySession.isFamilyMode || !isWrappedFamilyActor(familySession.user)) {
    return {
      locked: true,
      available: false,
    }
  }

  const currentDate = new Date()
  const payload = await getPayloadClient()
  const result = await payload.find({
    collection: 'wrapped-snapshots',
    depth: 0,
    select: { year: true, status: true, publishedAt: true, summary: true },
    limit: 1,
    overrideAccess: false,
    pagination: false,
    sort: '-year',
    where: releasedWrappedWhere(currentDate),
    ...userReq(familySession.user),
  })
  const snapshot = result.docs[0] ?? null
  const available = isWrappedAvailable({
    currentDate,
    snapshot,
  })

  if (!available || !snapshot) return { locked: false, available: false }
  return { locked: false, available: true, year: snapshot.year, summary: snapshot.summary }
}
