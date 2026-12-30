import assert from 'node:assert/strict'
import test from 'node:test'
import { geoApprovalSnapshot } from '../../payload/collections/travel-geo-review'
import type { TravelRuntimeRecord } from '../travel-runtime'
import { CORRIDOR_MAX_MAP_READS, CORRIDOR_MAX_TOTAL_DAYS, CORRIDOR_MAX_DAYS_PER_MEMORY, CORRIDOR_MAX_RAW_ROWS, readCorridorCoordinateBatches, type CorridorBatchReader } from './travel-corridor-batch'

type Row = Record<string, unknown>
const base = { _status: 'published', updatedAt: '2020-01-01', geoAccessRevision: 'revision', isPrivate: false }
const p = { ...base, id: 1, slug: 'synthetic-plan' }
const m = { ...base, id: 2, slug: 'synthetic-memory' }
const d = { ...base, id: 3, memory: 2, dayKey: 'day-01' }
const point = { name: { 'zh-TW': 'SYNTHETIC_POINT' }, longitude: 45, latitude: 12, crs: 'WGS84', provenance: 'SECRET_SYNTHETIC' }
const rawPlan = { ...p, planningSections: [{ anchor: 'day-1', geoStops: [{ stopKey: 'stop', geo: { ...point, approval: {
  confirmedBy: 'example', audience: 'public', snapshot: geoApprovalSnapshot(['plan', 1, 'day-1', 'stop'], point, 'public', p),
} } }] }] }
const rawDay = { ...d, moments: [{ momentKey: 'moment', geo: { ...point, approval: {
  confirmedBy: 'example', audience: 'public', snapshot: geoApprovalSnapshot(['memory', 2, 'day-01', 'moment'], point, 'public', d, m),
} } }] }
const plan = { id: 'travel-plans:1', sourceId: 1, kind: 'plan', slug: p.slug, isPrivate: false } as TravelRuntimeRecord
const memory = { id: 'travel-memories:2', sourceId: 2, kind: 'memory', slug: m.slug, isPrivate: false } as TravelRuntimeRecord
const result = (...docs: Row[]) => ({ docs, totalDocs: docs.length, hasNextPage: false })
function fixture() {
  const calls: string[] = []
  const reader: CorridorBatchReader = {
    async authorizedOwners(kind, ids) { calls.push('auth '+kind);assert.deepEqual(ids, kind==='plan'?[1]:[2]); return result(kind==='plan'?p:m) },
    async rawOwners(kind, ids, latest) { calls.push((latest?'latest ':'raw ')+kind); assert.deepEqual(ids,kind==='plan'?[1]:[2]);return result(kind==='plan'?rawPlan:m) },
    async authorizedDays(ids, limit) { calls.push('auth days');assert.deepEqual(ids,[2]);assert.equal(limit,CORRIDOR_MAX_TOTAL_DAYS+1);return result(d) },
    async rawDays(ids, latest) { calls.push(latest?'latest days':'raw days');assert.deepEqual(ids,[3]);return result(rawDay) },
  }
  return { calls, reader }
}
test('9 bounded map API operations, authorization before raw owners and exact days, safe coordinate DTO', async () => {
  const { calls, reader } = fixture()
  const coords = await readCorridorCoordinateBatches([plan,memory], false, reader)
  assert.equal(calls.length,CORRIDOR_MAX_MAP_READS)
  assert.deepEqual(calls,['auth plan','raw plan','latest plan','auth memory','raw memory','latest memory','auth days','raw days','latest days'])
  assert.deepEqual([...coords], [[plan.id,[{crs:'WGS84',longitude:45,latitude:12}]],[memory.id,[{crs:'WGS84',longitude:45,latitude:12}]]])
  assert.doesNotMatch(JSON.stringify([...coords]), /SECRET_SYNTHETIC|revision|stop|moment/)
})
test('missing or unauthorized owner prevents privileged read', async () => {
  for (const returned of [result(),result({...p,isPrivate:true}),result({...p,id:7}),result({...p,_status:'draft'})]) {
    const { calls, reader }=fixture();reader.authorizedOwners=async()=>{calls.push('auth plan');return returned}
    await assert.rejects(readCorridorCoordinateBatches([plan], false, reader),/Corridor/)
    assert.deepEqual(calls,['auth plan'])
  }
})
test('unexpected or duplicate raw batch, missing latest and incomplete results fail closed', async()=>{
  for(const returned of [result({...rawPlan,id:9}),result(rawPlan,rawPlan),{...result(rawPlan),hasNextPage:true},result()]){
    const {calls,reader}=fixture();reader.rawOwners=async()=>{calls.push('raw plan');return returned}
    await assert.rejects(readCorridorCoordinateBatches([plan],false,reader),/Corridor batch/)
    assert.deepEqual(calls,['auth plan','raw plan'])
  }
})
test('newly revoked or private parent veto prevents all child queries', async()=>{
  for(const latest of [{...m,isPrivate:true},{...m,geoAccessRevision:'new'}, {...m,_status:'draft',geoAccessRevision:'new'}]){
    const {calls,reader}=fixture();reader.rawOwners=async(kind,ids,isLatest)=>{calls.push(isLatest?'latest memory':'raw memory');return result(isLatest?latest:m)}
    const coords=await readCorridorCoordinateBatches([memory],false,reader)
    assert.equal(coords.size,0)
    assert.deepEqual(calls,['auth memory','raw memory','latest memory'])
  }
})
test('authorized day global/per-memory limits and foreign/draft child fail before any raw day query',async()=>{
  for(const returned of [
    {...result(d),totalDocs:CORRIDOR_MAX_TOTAL_DAYS+1,hasNextPage:true},
    result(...Array.from({length:CORRIDOR_MAX_DAYS_PER_MEMORY+1},(_,i)=>({...d,id:30+i,dayKey:'day-'+i}))),
    result({...d,memory:77}),result({...d,_status:'draft'}),result(d,d),
  ]){
    const {calls,reader}=fixture();reader.authorizedDays=async()=>{calls.push('auth days');return returned}
    await assert.rejects(readCorridorCoordinateBatches([memory],false,reader),/Corridor/)
    assert.deepEqual(calls,['auth memory','raw memory','latest memory','auth days'])
  }
})
test('actual latest veto removes revoked point while keeping only other authorized coordinates',async()=>{
  const {reader}=fixture()
  const revoked=structuredClone(rawDay);revoked.moments[0].geo.approval.snapshot='revoked'
  reader.rawDays=async(_ids,latest)=>result(latest?revoked:rawDay)
  const resultMap=await readCorridorCoordinateBatches([plan,memory],false,reader)
  assert.equal(resultMap.get(plan.id)?.length,1)
  assert.deepEqual(resultMap.get(memory.id),[])
})
test('global raw projection row cap fails closed before building coordinates and additional owners',async()=>{
  const {calls,reader}=fixture()
  reader.rawOwners=async(_kind,_ids,latest)=>{calls.push(latest?'latest plan':'raw plan');return result({...rawPlan,planningSections:Array.from({length:CORRIDOR_MAX_RAW_ROWS+1},()=>({}))})}
  await assert.rejects(readCorridorCoordinateBatches([plan,memory],false,reader),/row budget/)
  assert.deepEqual(calls,['auth plan','raw plan'])
})

test('24-trip / 128-day ceiling has fixed 9 map reads; no extra owner/day calls', async () => {
  const plans = Array.from({length:4},(_,i)=>({...plan,id:'plan:'+String(i+1),sourceId:i+1,slug:'plan-'+i}))
  const memories = Array.from({length:20},(_,i)=>({...memory,id:'memory:'+String(i+100),sourceId:i+100,slug:'memory-'+i}))
  const owners = [...plans,...memories].map(x=>({...base,id:x.sourceId,slug:x.slug}))
  const dayRows = Array.from({length:CORRIDOR_MAX_TOTAL_DAYS},(_,i)=>({...base,id:1000+i,memory:100+i%20,dayKey:'day-'+String(Math.floor(i/20)+1).padStart(2,'0'),moments:[]}))
  const calls:string[]=[]
  const getOwners=(ids:readonly number[])=>result(...owners.filter(o=>ids.includes(o.id)))
  const reader:CorridorBatchReader={
    async authorizedOwners(kind,ids){calls.push('auth '+kind);return getOwners(ids)},
    async rawOwners(kind,ids,latest){calls.push((latest?'latest ':'raw ')+kind);return getOwners(ids)},
    async authorizedDays(ids,limit){calls.push('auth days');assert.equal(ids.length,20);assert.equal(limit,CORRIDOR_MAX_TOTAL_DAYS+1);return result(...dayRows)},
    async rawDays(ids,latest){calls.push(latest?'latest days':'raw days');assert.equal(ids.length,CORRIDOR_MAX_TOTAL_DAYS);return result(...dayRows.filter(d=>ids.includes(d.id)))},
  }
  const map=await readCorridorCoordinateBatches([...plans,...memories],true,reader)
  assert.equal(map.size,24)
  assert([...map.values()].every(coords=>coords.length===0))
  assert.equal(calls.length,CORRIDOR_MAX_MAP_READS)
})

test('missing latest exact owner batch rejects partial map rather than granting published raw data',async()=>{
  const {calls,reader}=fixture()
  reader.rawOwners=async(_kind,_ids,latest)=>{calls.push(latest?'latest plan':'raw plan');return latest?result():result(rawPlan)}
  await assert.rejects(readCorridorCoordinateBatches([plan,memory],false,reader),/Corridor batch/)
  assert.deepEqual(calls,['auth plan','raw plan','latest plan'])
})
