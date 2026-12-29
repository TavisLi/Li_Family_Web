import {isDeepStrictEqual} from 'node:util'
import {geoApprovalSnapshot, geoApprovalValue, geoContent, geoRows} from '../../payload/collections/travel-geo-review'
import {geoRecord} from '../../payload/collections/travel-geo'
import {travelAtlasOwnerIdentity, validateWgs84Coordinate, type TravelAtlasEntry} from '../travel-atlas'
import type {TravelPlan} from '../../payload/payload-types'

type Owner = Pick<TravelPlan,'id'|'slug'|'isPrivate'|'_status'|'updatedAt'>
type Section = Pick<NonNullable<TravelPlan['planningSections']>[number], 'anchor'|'level'|'title'|'body'|'displayDay'|'displayDate'>
export type PublishedPlanStop = {navigationAllowed:boolean}
export type PublishedPlanDay = {key:string; label:string; title:string; entries:TravelAtlasEntry<PublishedPlanStop>[]}

/** Only invoked by the owning server read, under the same travel transaction lock.
 * DTO contains no raw Geo, grant snapshot, provenance, Base, hidden counts or IDs. */
export function projectPublishedPlanMap(owner:Owner,raw:Record<string,unknown>,sections:readonly Section[],family:boolean,latest:Record<string,unknown>|null):PublishedPlanDay[] {
  if(owner._status!=='published' || raw._status!=='published' || owner.id!==raw.id ||
    owner.slug!==raw.slug || owner.updatedAt!==raw.updatedAt || owner.isPrivate!==raw.isPrivate ||
    (owner.isPrivate!==false && !family) || typeof raw.geoAccessRevision!=='string' || !raw.geoAccessRevision.trim()) return []
  // The most recent version is a veto only. In particular, a newer draft
  // withdrawal must never leave an older published grant visible.
  if(!latest||latest.id!==raw.id||latest.slug!==raw.slug||latest.isPrivate!==raw.isPrivate||
    (latest._status!=='published'&&latest._status!=='draft')||
    (latest._status==='published'&&latest.updatedAt!==raw.updatedAt))return []
  try {
    const currentByIdentity=new Map(geoRows(latest,'plan').map(entry=>[travelAtlasOwnerIdentity(entry.owner),entry.geo]))
    const bySection=new Map<string,TravelAtlasEntry<PublishedPlanStop>[]>()
    const keys=new Set(sections.map(s=>s.anchor))
    if(keys.size!==sections.length)return []
    for(const entry of geoRows(raw,'plan')){
      if(!keys.has(entry.owner[2]))continue
      const geo=entry.geo; const approval=geoRecord(geo.approval)
      if(!approval || typeof approval.confirmedBy!=='string' || !approval.confirmedBy.trim())continue
      const audience=approval.audience
      if(audience!=='public' && audience!=='family')continue
      if(audience==='family'&&!family)continue
      if(approval.snapshot!==geoApprovalSnapshot(entry.owner,geo,audience,raw))continue
      const current=currentByIdentity.get(travelAtlasOwnerIdentity(entry.owner))
      if(!current||!isDeepStrictEqual(geoApprovalValue(geo.approval),geoApprovalValue(current.approval))||
        !isDeepStrictEqual(geoContent(geo),geoContent(current)))continue
      const coord=validateWgs84Coordinate({crs:geo.crs,latitude:geo.latitude,longitude:geo.longitude})
      const name=geoRecord(geo.name)?.['zh-TW']
      if(!coord.valid || typeof name!=='string' || !name.trim())continue
      // Navigation is a separate positive assertion of a verified exact
      // destination, bound to the current Admin approval via geoContent.
      // Missing/edited/legacy provenance is map-only even after reapproval.
      // Never infer a verified entrance from a published WGS84 point alone.
      const navigationPrefix='[atlas-navigation-verified-v1] '
      const verifiedNavigation=typeof geo.provenance==='string'&&geo.provenance.startsWith(navigationPrefix)&&
        Boolean(geo.provenance.slice(navigationPrefix.length).trim())
      const list=bySection.get(entry.owner[2])??[]
      list.push({id:'',title:name,coordinate:coord.coordinate,
        item:{navigationAllowed:audience==='public'&&owner.isPrivate===false&&verifiedNavigation}})
      bySection.set(entry.owner[2],list)
    }
    const days:PublishedPlanDay[]=[]
    let day:PublishedPlanDay|undefined
    for(const section of sections){
      if(section.level===1)day=undefined
      const isDay=section.level!==1 && (/^\s*(?:🚢|🌿)?\s*Day\s+\d+\b/i.test(section.title)||Boolean(section.displayDay?.trim()))
      if(isDay){
        day={key:section.anchor,label:[section.displayDay,section.displayDate].filter(Boolean).join(' · ')||section.title,title:section.title,entries:[]}
        days.push(day)
      }else if(section.level<=2){day=undefined}
      if(day)day.entries.push(...(bySection.get(section.anchor)??[]))
    }
    // No unapproved stop presence or count is reflected. Original section text remains unchanged.
    return days.filter(d=>d.entries.length>0).map(day=>({...day,entries:day.entries.map((entry,index)=>({...entry,id:`stop-${index+1}`}))}))
  }catch{return []}
}
