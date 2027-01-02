import { APIError, type CollectionBeforeOperationHook, type Where } from 'payload'

export function wrappedHeroPath(path: string): boolean {
  return /^heroMedia(?:$|[._\[])/i.test(path.replace(/^-/, ''))
}

const visibleHero = (): Where => ({
  and: [{ heroMedia: { exists: true } }, { 'heroMedia.familyAssetKey': { exists: false } }],
})
const absentHero = (): Where => ({
  or: [{ heroMedia: { exists: false } }, { 'heroMedia.familyAssetKey': { exists: true } }],
})
function unsupported() {
  return new APIError('不支援以未公開年報封面進行此查詢。', 400)
}

/** Apply the same public-cover projection to filtering/counting before database
 * queries, so hidden private relationships and missing covers are equivalent.
 * Preserve ordinary filters and public hero predicates; never trust client
 * predicates as an authorization grant. */
export function protectWrappedHeroQuery(where: Where | undefined): Where | undefined {
  if (!where || typeof where !== 'object') return where
  const clauses: Where[] = []
  let transformed = false
  for (const [path, constraint] of Object.entries(where)) {
    if (['and', 'or'].includes(path.toLowerCase()) && Array.isArray(constraint)) {
      const items = constraint.map(child => protectWrappedHeroQuery(child) ?? {})
      if (items.some((item, i) => item !== constraint[i])) transformed = true
      clauses.push({ [path.toLowerCase()]: items })
      continue
    }
    if (!wrappedHeroPath(path)) {
      clauses.push({ [path]: constraint })
      continue
    }
    transformed = true
    if (path !== 'heroMedia') {
      // Relationship-path queries can only operate on a visible public hero.
      // A private/unresolved hero and an absent hero both match no subfields.
      clauses.push({ and: [visibleHero(), { [path]: constraint }] })
      continue
    }
    if (!constraint || typeof constraint !== 'object' || Array.isArray(constraint)) throw unsupported()
    for (const [operator, raw] of Object.entries(constraint)) {
      if (operator === 'exists') {
        if (raw === true || raw === 'true') clauses.push(visibleHero())
        else if (raw === false || raw === 'false') clauses.push(absentHero())
        else throw unsupported()
      } else if ((operator === 'equals' || operator === 'not_equals') && (raw === null || raw === 'null')) {
        clauses.push(operator === 'equals' ? absentHero() : visibleHero())
      } else if (operator === 'not_equals' || operator === 'not_in') {
        clauses.push({ or: [absentHero(), { and: [visibleHero(), { heroMedia: { [operator]: raw } }] }] })
      } else {
        clauses.push({ and: [visibleHero(), { heroMedia: { [operator]: raw } }] })
      }
    }
  }
  return transformed ? { and: clauses } : where
}

export const protectFamilyWrappedHeroQueries: CollectionBeforeOperationHook<'wrapped-snapshots'> = ({ args, operation, req, overrideAccess }) => {
  if (overrideAccess || req.user?.collection !== 'users' || req.user.role !== 'family') return args
  if (!['read', 'count', 'readDistinct'].includes(operation)) return args
  // Raw relationship sort or distinct results would reveal private IDs through
  // ordering/grouping, unlike a projected field. Admin queries stay unchanged.
  if ('sort' in args) {
    const sorts = Array.isArray(args.sort) ? args.sort : [args.sort]
    if (sorts.some(sort => typeof sort === 'string' && sort.split(',').some(key => wrappedHeroPath(key.trim())))) throw unsupported()
  }
  if ('field' in args && typeof args.field === 'string' && wrappedHeroPath(args.field)) throw unsupported()
  if ('where' in args) args.where = protectWrappedHeroQuery(args.where)
  return args
}
