import assert from 'node:assert/strict'
import type { Where } from 'payload'
import { protectWrappedHeroQuery, wrappedHeroPath, protectFamilyWrappedHeroQueries } from './wrapped-hero-query'

assert.equal(wrappedHeroPath('heroMedia'), true)
assert.equal(wrappedHeroPath('heroMedia.familyAssetKey'), true)
assert.equal(wrappedHeroPath('heroMedia__familyAssetKey'), true)
assert.equal(wrappedHeroPath('year'), false)
const normal = { year: { equals: 2026 } }
assert.deepEqual(protectWrappedHeroQuery(normal), normal)
const privateEq = protectWrappedHeroQuery({ heroMedia:{ equals:2 } })
assert.match(JSON.stringify(privateEq), /familyAssetKey/)
assert.match(JSON.stringify(privateEq), /"equals":2/)
const noHero = protectWrappedHeroQuery({ heroMedia:{ exists:false } })
assert.match(JSON.stringify(noHero), /"or"/)
assert.match(JSON.stringify(noHero), /heroMedia.familyAssetKey":{"exists":true}/)
const nested = protectWrappedHeroQuery({ and:[normal,{or:[{heroMedia:{exists:true}},{'heroMedia.familyAssetKey':{exists:true}}]}] })
assert.match(JSON.stringify(nested), /familyAssetKey/)
assert.match(JSON.stringify(nested), /"and"/)
assert.deepEqual(protectWrappedHeroQuery(undefined),undefined)
const family = { collection: 'users', role: 'family' }
const admin = { collection: 'users', role: 'admin' }
const raw = { where: { heroMedia: { equals: 2 } } }
for (const operation of ['read', 'count', 'readDistinct']) {
  const input = structuredClone(raw)
  const projected = protectFamilyWrappedHeroQueries({ args: input, operation, req: { user: family }, overrideAccess: false } as never)
  assert.deepEqual(projected, { where: privateEq })
  const management = structuredClone(raw)
  assert.deepEqual(protectFamilyWrappedHeroQueries({ args: management, operation, req: { user: admin }, overrideAccess: false } as never), raw)
}
assert.throws(() => protectFamilyWrappedHeroQueries({ args: { sort: ['year', '-heroMedia.id'] }, operation: 'read', req: { user: family }, overrideAccess: false } as never))
assert.throws(() => protectFamilyWrappedHeroQueries({ args: { field: 'heroMedia' }, operation: 'readDistinct', req: { user: family }, overrideAccess: false } as never))
const ordinarySort = { sort: '-year', where: normal }
assert.deepEqual(protectFamilyWrappedHeroQueries({ args: ordinarySort, operation: 'read', req: { user: family }, overrideAccess: false } as never), ordinarySort)
// Synthetic rows model the visible projection. The actual PG/REST/GraphQL
// behavior is separately exercised in the local acceptance receipt.
type FixtureRow = { year: number; heroMedia?: { id: number; altText: string; familyAssetKey?: string } }
const rows: FixtureRow[] = [
  { year: 2026, heroMedia: { id: 2, altText: 'PRIVATE', familyAssetKey: 'a' } },
  { year: 2025, heroMedia: { id: 1, altText: 'PUBLIC' } },
  { year: 2024 },
]
function matches(row: FixtureRow, where: Where): boolean {
  return Object.entries(where).every(([key, constraint]) => {
    if (Array.isArray(constraint)) {
      return key.toLowerCase() === 'or' ? constraint.some(item => matches(row,item)) : constraint.every(item => matches(row,item))
    }
    const value = key === 'heroMedia' ? row.heroMedia?.id :
      key === 'heroMedia.familyAssetKey' ? row.heroMedia?.familyAssetKey :
      key === 'heroMedia.altText' ? row.heroMedia?.altText : row.year
    return Object.entries(constraint ?? {}).every(([op, target]) => {
      switch (op) {
        case 'exists': return (value != null) === (target === true)
        case 'equals': return value === target
        case 'not_equals': return value !== target
        case 'in': return Array.isArray(target) && target.includes(value)
        case 'not_in': return Array.isArray(target) && !target.includes(value)
        default: throw new Error('Unhandled fixture operator')
      }
    })
  })
}
for (const [query, years] of [
  [{ heroMedia: { equals: 2 } }, []],
  [{ heroMedia: { equals: 1 } }, [2025]],
  [{ heroMedia: { exists: true } }, [2025]],
  [{ heroMedia: { exists: false } }, [2026,2024]],
  [{ heroMedia: { equals: null } }, [2026,2024]],
  [{ heroMedia: { not_equals: null } }, [2025]],
  [{ heroMedia: { not_equals: 2 } }, [2026,2025,2024]],
  [{ heroMedia: { in: [1,2] } }, [2025]],
  [{ heroMedia: { not_in: [1,2] } }, [2026,2024]],
  [{ 'heroMedia.familyAssetKey': { exists: true } }, []],
  [{ 'heroMedia.altText': { equals: 'PRIVATE' } }, []],
  [{ 'heroMedia.altText': { equals: 'PUBLIC' } }, [2025]],
  [{ or: [{heroMedia:{equals:2}},{year:{equals:2024}}] }, [2024]],
] as [Where, number[]][]) {
  const protectedWhere = protectWrappedHeroQuery(query)!
  assert.deepEqual(rows.filter(row => matches(row, protectedWhere)).map(row => row.year),years)
}
console.log('PASS #257 wrapped hero query projection unit contract')
