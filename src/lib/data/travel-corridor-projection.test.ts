import assert from 'node:assert/strict'
import test from 'node:test'
import { geoApprovalSnapshot } from '../../payload/collections/travel-geo-review'
import { projectAuthorizedCorridorCoordinates as project } from './travel-corridor-projection'
import { createCorridorEntries, filterCorridorEntries } from '../travel-corridor'
import { projectTravelAtlasEntries } from '../travel-atlas'
import type { TravelRuntimeRecord } from '../travel-runtime'

const owner = { id: 42, slug: 'synthetic-plan', isPrivate: false, _status: 'published', updatedAt: '2020-01-01', geoAccessRevision: 'revision' }
const point = { name: { 'zh-TW': 'SYNTHETIC_HIDDEN_NAME' }, longitude: 0, latitude: 0, crs: 'WGS84', provenance: 'SYNTHETIC_SECRET_PROVENANCE' }
const coordinate = { longitude: 0, latitude: 0, crs: 'WGS84' }

function plan(audience: 'public' | 'family' = 'public') {
  const raw = { ...owner, planningSections: [{ anchor: 'intro', geoStops: [{ stopKey: 'secret-stop', geo: {
    ...point, approval: { confirmedBy: 'SYNTHETIC_SECRET_REVIEWER', audience, snapshot: geoApprovalSnapshot(['plan', owner.id, 'intro', 'secret-stop'], point, audience, owner) },
  } }] }] }
  return { kind: 'plan' as const, authorized: owner, raw, latest: structuredClone(raw), family: false }
}
test('plan only publishes exact approved coordinates, strips raw metadata and supports zero', () => {
  assert.deepEqual(project(plan()), [coordinate])
  assert.deepEqual(project(plan('family')), [])
  assert.deepEqual(project({ ...plan('family'), family: true }), [coordinate])
  assert.doesNotMatch(JSON.stringify(project(plan())), /SECRET|revision|stop/)
})
test('plan authorization, latest draft veto, coordinate changes, revision and approval removal fail closed', () => {
  const input = plan()
  assert.deepEqual(project({ ...input, authorized: { ...owner, _status: 'draft' } }), [])
  assert.deepEqual(project({ ...input, authorized: { ...owner, slug: 'other' } }), [])
  assert.deepEqual(project({ ...input, latest: null }), [])
  assert.deepEqual(project({ ...input, latest: { ...input.latest, geoAccessRevision: 'new' } }), [])
  assert.deepEqual(project({ ...input, latest: { ...input.latest, isPrivate: true } }), [])
  const revoked = structuredClone(input.latest)
  revoked.planningSections[0].geoStops[0].geo.approval.snapshot = ''
  assert.deepEqual(project({ ...input, latest: revoked }), [])
  const draft = structuredClone(input.latest)
  draft._status = 'draft'
  draft.planningSections[0].geoStops[0].geo.latitude = 1
  assert.deepEqual(project({ ...input, latest: draft }), [])
  const duplicated = structuredClone(input.raw)
  duplicated.planningSections[0].geoStops.push(duplicated.planningSections[0].geoStops[0])
  assert.deepEqual(project({ ...input, raw: duplicated, latest: duplicated }), [])
})
test('Memory requires separately authorized published parent and day; draft/revoked parent and foreign day cannot leak', () => {
  const parent = { ...owner, id: 10, slug: 'memory', geoAccessRevision: 'parent-revision' }
  const day = { id: 2, memory: 10, dayKey: 'day-01', _status: 'published', updatedAt: '2020-01-01', geoAccessRevision: 'day-revision' }
  const raw = { ...day, moments: [{ momentKey: 'moment-secret', geo: { ...point, approval: {
    confirmedBy: 'reviewer', audience: 'public', snapshot: geoApprovalSnapshot(['memory', 10, 'day-01', 'moment-secret'], point, 'public', day, parent),
  } } }] }
  const input = { kind: 'memory' as const, authorized: day, raw, latest: raw, parent: { authorized: parent, raw: parent, latest: parent }, family: false }
  assert.deepEqual(project(input), [coordinate])
  assert.deepEqual(project({ ...input, parent: undefined }), [])
  assert.deepEqual(project({ ...input, authorized: { ...day, _status: 'draft' } }), [])
  assert.deepEqual(project({ ...input, authorized: { ...day, memory: 9 } }), [])
  assert.deepEqual(project({ ...input, parent: { ...input.parent, latest: { ...parent, isPrivate: true } } }), [])
  assert.deepEqual(project({ ...input, parent: { ...input.parent, latest: { ...parent, _status: 'draft', geoAccessRevision: 'new' } } }), [])
  const revoked = structuredClone(raw)
  revoked.moments[0].geo.approval.snapshot = 'revoked'
  assert.deepEqual(project({ ...input, latest: revoked }), [])
})
test('trip list/counts, active/archived/memory, exact-coordinate distinct trip grouping and no-coordinate fallback', () => {
  function trip(slug: string, kind: 'plan'|'memory', startDate: string, endDate: string) {
    return { id: slug, slug, kind, title: slug, startDate, endDate } as TravelRuntimeRecord
  }
  const projects = [trip('active', 'plan', '2030-01-01', '2030-01-02'), trip('archived','plan','2020-01-01','2020-01-02'), trip('memory','memory','2020-01-01','2020-01-02'), trip('no-coordinate','memory','2020-01-01','2020-01-02')]
  const a = coordinate as { crs: 'WGS84'; latitude: number; longitude: number }
  const b = { ...a, latitude: 1 }
  const entries = createCorridorEntries(projects, new Map([['active', [a,a,b]], ['archived',[a]], ['memory',[b]]]), new Date('2026-01-01'))
  assert.deepEqual(entries.map(e => e.item.status), ['active','archived','completed','completed'])
  const projected = projectTravelAtlasEntries(entries)
  assert.equal(projected.listItems.length, 4)
  assert.equal(projected.markers.length, 4)
  assert.deepEqual(projected.groups.map(g => g.markers.map(m => m.id)), [['active','archived'],['active','memory']])
  const filtered = projectTravelAtlasEntries(filterCorridorEntries(entries, '2020','completed'))
  assert.deepEqual(filtered.listItems.map(e=>e.id), ['memory','no-coordinate'])
  assert.deepEqual(filtered.groups.map(g => g.markers.map(m=>m.id)), [['memory']])
  assert.equal(filterCorridorEntries(entries, '2030','completed').length, 0)
})
