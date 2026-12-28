import assert from 'node:assert/strict'
import test from 'node:test'
import {geoApprovalSnapshot} from '../../payload/collections/travel-geo-review'
import {projectPublishedPlanMap} from './plan-daily-map-projection'

const owner={id:191,slug:'synthetic-plan',_status:'published' as const,isPrivate:false,updatedAt:'2026-12-28T00:00:00Z'}
const make=()=>{
 const raw={...owner,geoAccessRevision:'epoch',planningSections:[{anchor:'daily-itinerary-details',level:1},{anchor:'day-1',level:2,title:{'zh-TW':'Day 1'},geoStops:[] as Record<string,unknown>[]}]}
 for(const [stopKey,audience] of [['visible','public'],['family','family'],['revoked','public'],['changed','public'],['crs','public']] as const){
  const geo={name:{'zh-TW':stopKey,en:stopKey},latitude:25,longitude:121,crs:stopKey==='crs'?'GCJ-02':'WGS84',provenance:'SECRET_PROVENANCE',originalCRS:'WGS84',approval:undefined as unknown}
  if(stopKey!=='revoked')geo.approval={audience,confirmedBy:'SECRET_REVIEWER',snapshot:geoApprovalSnapshot(['plan',191,'day-1',stopKey],geo,audience,raw)}
  if(stopKey==='changed')geo.latitude=26
  raw.planningSections[1]!.geoStops!.push({stopKey,geo})
 }
 return raw
}
const sections=[{anchor:'daily-itinerary-details',level:1,title:'每日行程',body:'__SECTION_BOUNDARY__'},{anchor:'day-1',level:2,title:'Day 1',body:'原始旅行行程'}]
test('anonymous sees only the current public approved WGS84 point',()=>{
 const rows=projectPublishedPlanMap(owner,make(),sections,false,make())
 assert.deepEqual(rows.flatMap(d=>d.entries.map(e=>e.title)),['visible'])
 assert.doesNotMatch(JSON.stringify(rows),/SECRET|family|revoked|changed|GCJ/)
})
test('authenticated reader sees family grants but no private external navigation',()=>{
 const rows=projectPublishedPlanMap(owner,make(),sections,true,make())
 assert.deepEqual(rows.flatMap(d=>d.entries.map(e=>[e.title,e.item.navigationAllowed])),[['visible',true],['family',false]])
})
test('cross-owner, draft, changed revision timestamp and private anonymous reject all',()=>{
 for(const change of [{id:192},{slug:'other'},{_status:'draft'},{updatedAt:'changed'},{isPrivate:true}]){
  assert.deepEqual(projectPublishedPlanMap(owner,{...make(),...change},sections,false,make()),[])
 }
})
test('late revoked approval, missing epoch and duplicate identity fail closed',()=>{
 const raw=make()
 raw.planningSections[1]!.geoStops!.push(raw.planningSections[1]!.geoStops![0]!)
 assert.deepEqual(projectPublishedPlanMap(owner,raw,sections,true,raw),[])
 assert.deepEqual(projectPublishedPlanMap(owner,{...make(),geoAccessRevision:null},sections,true,make()),[])
})
test('unmatched section is not exposed',()=>{
 assert.deepEqual(projectPublishedPlanMap(owner,make(),sections.slice(0,1),true,make()),[])
})
test('newer draft can veto, never add or widen the published grant',()=>{
 const raw=make()
 const latest=structuredClone(raw) as Record<string,unknown>
 latest._status='draft';latest.updatedAt='newer';latest.geoAccessRevision='draft-epoch'
 const stops=(latest.planningSections as typeof raw.planningSections)[1]!.geoStops!
 const first=stops[0]!.geo as Record<string,unknown>
 first.approval={snapshot:null,audience:null,confirmedBy:null}
 assert.deepEqual(projectPublishedPlanMap(owner,raw,sections,true,latest).flatMap(d=>d.entries.map(e=>e.title)),['family'])
})
test('latest is required; opaque client identifier never exposes raw stop key',()=>{
 const raw=make()
 const first=raw.planningSections[1]!.geoStops![0]!
 first.stopKey='PRIVATE_STOP_KEY_191'
 const geo=first.geo as Record<string,unknown>
 geo.approval={audience:'public',confirmedBy:'fixture',snapshot:geoApprovalSnapshot(['plan',191,'day-1','PRIVATE_STOP_KEY_191'],geo,'public',raw)}
 assert.deepEqual(projectPublishedPlanMap(owner,raw,sections,false,null),[])
 const out=projectPublishedPlanMap(owner,raw,sections,false,raw)
 assert.equal(out[0]!.entries[0]!.title,'visible')
 assert.doesNotMatch(JSON.stringify(out),/PRIVATE_STOP_KEY_191/)
})
