import type { Where } from 'payload'
import type { Media } from '@/payload/payload-types'

type Actor = { collection?: string | null; role?: string | null } | null | undefined

/** A recognized user, never just any authenticated collection. */
export function isWrappedFamilyActor(user: Actor): boolean {
  return user?.collection === 'users' && (user.role === 'family' || user.role === 'admin')
}

export function releasedWrappedWhere(now: Date): Where {
  return { and: [
    { status: { equals: 'published' } },
    { publishedAt: { exists: true } },
    { publishedAt: { less_than_equal: now.toISOString() } },
  ] }
}

export function readWrappedSnapshots(user: Actor, now = new Date()): boolean | Where {
  if (!isWrappedFamilyActor(user)) return false
  if (user?.role === 'admin') return true // Content manager's collection access, not the public-facing release gate.
  if (!Number.isFinite(now.getTime())) return false
  return releasedWrappedWhere(now)
}

/** Public cover only until a dedicated family-only media grant has been independently validated.
 * No private image links or unrelated media metadata enter the client report projection.
 */
export function projectWrappedHero(media: Media | number | null | undefined): Media | null {
  if (!media || typeof media !== 'object' || media.type !== 'photo' || media.familyAssetKey != null) return null
  const publicUrl = (value: string | null | undefined): string | null => {
    if (!value) return null
    try {
      const url = new URL(value, 'https://wrapped.invalid')
      if (!['http:', 'https:'].includes(url.protocol) || /(?:^|\/)family-media(?:\/|$)/i.test(decodeURIComponent(url.pathname))) return null
      return value
    } catch { return null }
  }
  const url = publicUrl(media.url)
  const sizes = Object.fromEntries(['thumbnail', 'medium', 'large'].map(name => {
    const size = media.sizes?.[name as 'thumbnail' | 'medium' | 'large']
    return [name, { url: publicUrl(size?.url), width: size?.width, height: size?.height }]
  })) as Media['sizes']
  if (!url && !sizes?.large?.url && !sizes?.medium?.url) return null
  return { id: media.id, type: 'photo', altText: media.altText, createdAt: media.createdAt, updatedAt: media.updatedAt, width: media.width, height: media.height, url, sizes }
}
