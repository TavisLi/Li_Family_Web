import assert from 'node:assert/strict'
import test from 'node:test'
import { projectSyntheticPlanDays, createSyntheticPlan, parseSyntheticAudience } from './plan-daily-projection'
import { geoApprovalSnapshot } from '../../../payload/collections/travel-geo-review'
import { buildGoogleMapsNavigation, projectTravelAtlasEntries, resolveTravelAtlasSelection } from '../../../lib/travel-atlas'

const all = (audience: 'anonymous'|'family'|'admin-preview') => projectSyntheticPlanDays(createSyntheticPlan(), audience)
const titles = (audience: 'anonymous'|'family'|'admin-preview') => all(audience).flatMap(d => d.entries.map(e => e.title))
test('anonymous excludes family-only, draft, revoked, stale and mismatched approvals from serialized DTO', () => {
  const days = all('anonymous')
  assert.deepEqual(days.map(d=>d.key), ['day-01','day-02'])
  assert.deepEqual(titles('anonymous'), ['晨間碼頭','河畔咖啡','河岸公園','老街漫步','山城展館','返回車站'])
  const wire = JSON.stringify(days)
  for (const denied of ['PRIVATE_SENTINEL', 'DRAFT_SENTINEL', 'REVOKED_SENTINEL','STALE_SENTINEL','WRONG_OWNER_SENTINEL','provenance','snapshot','confirmedBy']) assert.ok(!wire.includes(denied), denied)
})
test('family receives approved family stop, not draft; preview never sends draft navigation', () => {
  assert.ok(titles('family').includes('PRIVATE_SENTINEL'))
  assert.ok(!titles('family').includes('DRAFT_SENTINEL'))
  assert.ok(titles('admin-preview').includes('DRAFT_SENTINEL'))
  assert.equal(all('family').flatMap(d=>d.entries).find(e=>e.title==='PRIVATE_SENTINEL')?.item.navigationAllowed,false)
  assert.equal(all('admin-preview').flatMap(d=>d.entries).find(e=>e.title==='DRAFT_SENTINEL')?.item.navigationAllowed,false)
})
test('same-coordinate stations remain in source order, two days retain stable identity', () => {
  const days=all('anonymous'); const first=projectTravelAtlasEntries(days[0].entries)
  assert.equal(first.markers.length,3); assert.equal(first.groups.length,2)
  assert.equal(first.groups[0].markers.length,2)
  assert.equal(new Set(days.flatMap(d=>d.entries.map(e=>e.id))).size,6)
  assert.equal(resolveTravelAtlasSelection(days[0].entries[0].id,days[1].entries.map(e=>e.id)),null)
})
test('missing coordinate keeps authorized text, unknown CRS cannot become a navigation link, zero point valid', () => {
  const initial = all('anonymous').flatMap(d=>d.entries)
  const missing=initial.find(e=>e.title==='老街漫步')!; assert.equal(missing.coordinate,undefined)
  assert.equal(buildGoogleMapsNavigation({address:missing.item.address}).status,'ready')
  const unknown=initial.find(e=>e.title==='山城展館')!; assert.equal(unknown.coordinate,undefined); assert.equal(unknown.item.navigationAllowed,false)
  const fixture=createSyntheticPlan(); const station=fixture.plan.planningSections[1].geoStops[1]; station.geo.latitude=0; station.geo.longitude=0; station.geo.approval!.snapshot=geoApprovalSnapshot(['plan',191,'day-02','station'],station.geo,'public',fixture.plan); const zero=projectSyntheticPlanDays(fixture,'anonymous')[1].entries.find(e=>e.title==='返回車站')!; assert.deepEqual(zero.coordinate,{crs:'WGS84',latitude:0,longitude:0})
})
test('private owner and draft plan cannot leak headings, counts, or markers to anonymous', () => {
  const raw=createSyntheticPlan(); raw.plan.isPrivate=true
  assert.deepEqual(projectSyntheticPlanDays(raw,'anonymous'),[])
  raw.plan.isPrivate=false; raw.plan._status='draft'
  assert.deepEqual(projectSyntheticPlanDays(raw,'anonymous'),[])
  assert.deepEqual(projectSyntheticPlanDays(raw,'family'),[])
})
test('unknown revision and duplicate stable identity fail closed', () => {
  const raw=createSyntheticPlan(); raw.plan.geoAccessRevision='changed'
  assert.equal(projectSyntheticPlanDays(raw,'anonymous').flatMap(d=>d.entries).length,0)
  const duplicate=createSyntheticPlan(); duplicate.plan.planningSections[0].geoStops.push(duplicate.plan.planningSections[0].geoStops[0])
  assert.deepEqual(projectSyntheticPlanDays(duplicate,'anonymous'),[])
})
test('unrecognized simulated audience uses anonymous', () => {
  for (const input of [undefined,'admin','bad','', ['family']]) assert.equal(parseSyntheticAudience(input),'anonymous')
})
