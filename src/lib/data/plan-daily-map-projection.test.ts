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
 assert.deepEqual(rows.flatMap(d=>d.entries.map(e=>[e.title,e.item.navigationAllowed])),[['visible',false],['family',false]])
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

test('public approved map-only landmark is visible but never an external navigation target',()=>{
 const raw=make()
 const first=raw.planningSections[1]!.geoStops![0]!
 const geo=first.geo as Record<string,unknown>
 geo.provenance='[atlas-map-only-v1] Representative public landmark; not a verified entrance'
 geo.approval={audience:'public',confirmedBy:'fixture',snapshot:geoApprovalSnapshot(['plan',191,'day-1','visible'],geo,'public',raw)}
 const out=projectPublishedPlanMap(owner,raw,sections,false,raw)
 assert.deepEqual(out.flatMap(d=>d.entries.map(e=>[e.title,e.item.navigationAllowed])),[['visible',false]])
 assert.doesNotMatch(JSON.stringify(out),/atlas-map-only|Representative public landmark/)
})

test('removing a map-only marker invalidates the prior approval',()=>{
 const raw=make()
 const first=raw.planningSections[1]!.geoStops![0]!
 const geo=first.geo as Record<string,unknown>
 geo.provenance='[atlas-map-only-v1] Approximate location'
 geo.approval={audience:'public',confirmedBy:'fixture',snapshot:geoApprovalSnapshot(['plan',191,'day-1','visible'],geo,'public',raw)}
 geo.provenance='Precise entrance'
 assert.deepEqual(projectPublishedPlanMap(owner,raw,sections,false,raw),[])
})

test('changing a map-only coordinate invalidates an existing public approval',()=>{
 const raw=make()
 const first=raw.planningSections[1]!.geoStops![0]!
 const geo=first.geo as Record<string,unknown>
 geo.provenance='[atlas-map-only-v1] Approximate location'
 geo.approval={audience:'public',confirmedBy:'fixture',snapshot:geoApprovalSnapshot(['plan',191,'day-1','visible'],geo,'public',raw)}
 geo.latitude=24
 assert.deepEqual(projectPublishedPlanMap(owner,raw,sections,false,raw),[])
})

test('newer draft with changed map-only marker vetoes the old public grant',()=>{
 const raw=make()
 const first=raw.planningSections[1]!.geoStops![0]!
 const geo=first.geo as Record<string,unknown>
 geo.provenance='[atlas-map-only-v1] Approximate location'
 geo.approval={audience:'public',confirmedBy:'fixture',snapshot:geoApprovalSnapshot(['plan',191,'day-1','visible'],geo,'public',raw)}
 const latest=structuredClone(raw) as Record<string,unknown>
 latest._status='draft';latest.updatedAt='new-draft'
 const latestGeo=((latest.planningSections as typeof raw.planningSections)[1]!.geoStops![0]!.geo as Record<string,unknown>)
 latestGeo.provenance='Changed provenance without fresh approval'
 assert.deepEqual(projectPublishedPlanMap(owner,raw,sections,false,latest),[])
})


function regrant(raw:ReturnType<typeof make>, provenance:string, audience:'public'|'family'='public'){
 const geo=raw.planningSections[1]!.geoStops![0]!.geo as Record<string,unknown>
 geo.provenance=provenance
 geo.approval={audience,confirmedBy:'fixture',snapshot:geoApprovalSnapshot(['plan',191,'day-1','visible'],geo,audience,raw)}
 return geo
}
function visibleNavigation(raw:ReturnType<typeof make>){
 return projectPublishedPlanMap(owner,raw,sections,true,raw).flatMap(d=>d.entries).find(e=>e.title==='visible')?.item.navigationAllowed
}
test('missing map-only marker remains navigation-denied even after edit, revoke and fresh public approval',()=>{
 const initial=make()
 regrant(initial,'[atlas-map-only-v1] Representative')
 assert.equal(visibleNavigation(initial),false)
 const edited=structuredClone(initial)
 const geo=edited.planningSections[1]!.geoStops![0]!.geo as Record<string,unknown>
 geo.provenance='Edited source no marker';geo.approval=null
 assert.equal(visibleNavigation(edited),undefined)
 regrant(edited,'Edited source no marker')
 assert.equal(visibleNavigation(edited),false)
 assert.equal(visibleNavigation(initial),false)
})
test('only explicit verified navigation provenance with current public approval can navigate',()=>{
 const raw=make()
 for(const provenance of ['Human provided WGS84','[atlas-navigation-verified-v1]','not [atlas-navigation-verified-v1] Test entrance','[atlas-map-only-v1] [atlas-navigation-verified-v1] source','[atlas-navigation-verified-v1] ']){
  regrant(raw,provenance);assert.equal(visibleNavigation(raw),false,provenance)
 }
 const verified='[atlas-navigation-verified-v1] Verified exact public entrance'
 regrant(raw,verified);assert.equal(visibleNavigation(raw),true)
 regrant(raw,verified,'family');assert.equal(visibleNavigation(raw),false)
})

test('verified navigation still requires current exact grant and public owner',()=>{
 const raw=make();const verified='[atlas-navigation-verified-v1] Verified exact public entrance'
 regrant(raw,verified);assert.equal(visibleNavigation(raw),true)
 const latest=structuredClone(raw);const latestGeo=latest.planningSections[1]!.geoStops![0]!.geo as Record<string,unknown>
 latestGeo.provenance='Updated entrance evidence';assert.deepEqual(projectPublishedPlanMap(owner,raw,sections,false,latest),[])
 const privateRaw={...raw,isPrivate:true};const privateOwner={...owner,isPrivate:true};const geo=privateRaw.planningSections[1]!.geoStops![0]!.geo as Record<string,unknown>
 geo.approval={audience:'public',confirmedBy:'fixture',snapshot:geoApprovalSnapshot(['plan',191,'day-1','visible'],geo,'public',privateRaw)}
 assert.deepEqual(projectPublishedPlanMap(privateOwner,privateRaw,sections,false,privateRaw),[])
 const entries=projectPublishedPlanMap(privateOwner,privateRaw,sections,true,privateRaw).flatMap(d=>d.entries)
 assert.equal(entries.find(e=>e.title==='visible')?.item.navigationAllowed,false)
})
