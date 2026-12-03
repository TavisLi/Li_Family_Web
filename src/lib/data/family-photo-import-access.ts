import { createHash, timingSafeEqual } from 'node:crypto'

const hex = /^[a-f0-9]{64}$/
export const importDayMs = 24 * 60 * 60 * 1000
export const importIdentityLifetimeMs = 7 * importDayMs

export type ImportRole = 'admin' | 'family'
type Actor = { id: number; digest: string }
type Grant = {
  startsAt: number
  expiresAt: number
  admin: Actor
  family: Actor
  assetKeys: string[]
}

export const importDigest = (value: string) => createHash('sha256').update(value).digest('hex')

function validActor(value?: Actor) {
  return value && Number.isSafeInteger(value.id) && value.id > 0 && hex.test(value.digest)
}

export function authorizeFamilyPhotoImport(raw: string | undefined, headers: Headers, now: number) {
  if (!raw || raw.length > 56000) return null
  if (headers.get('x-family-photo-grant') !== importDigest(raw)) return null
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(headers.get('authorization') ?? '')
  if (!match) return null

  let grant: Grant
  try { grant = JSON.parse(raw) } catch { return null }
  if (!grant || !validActor(grant.admin) || !validActor(grant.family) ||
    grant.admin.id === grant.family.id || grant.admin.digest === grant.family.digest ||
    !Number.isSafeInteger(grant.startsAt) || !Number.isSafeInteger(grant.expiresAt) ||
    grant.startsAt > now || grant.expiresAt <= now || grant.expiresAt - grant.startsAt > importIdentityLifetimeMs ||
    !Array.isArray(grant.assetKeys) || grant.assetKeys.length < 1 || grant.assetKeys.length > 842 ||
    !grant.assetKeys.every(key => typeof key === 'string' && hex.test(key))) return null
  const assetKeys = new Set(grant.assetKeys)
  if (assetKeys.size !== grant.assetKeys.length) return null
  const digest = Buffer.from(importDigest(match[1]), 'hex')
  for (const role of ['admin', 'family'] as const) {
    if (timingSafeEqual(digest, Buffer.from(grant[role].digest, 'hex'))) {
      return { role, id: grant[role].id, expiresAt: grant.expiresAt, assetKeys }
    }
  }
  return null
}
