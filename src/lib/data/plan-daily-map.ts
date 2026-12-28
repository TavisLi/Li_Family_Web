import 'server-only'
import {createLocalReq,initTransaction,killTransaction,type PayloadRequest} from 'payload'
import {lockTravelGeoRequest} from '../../payload/collections/travel-geo-lock'
import type {TravelRuntimeRecord} from '../travel-runtime'
import {getCurrentUser} from './auth'
import {getPayloadClient} from './payload'
import {projectPublishedPlanMap,type PublishedPlanDay} from './plan-daily-map-projection'

/** Same-owner authorization and raw read in an isolated transaction protected
 * by the existing travel Geo write lock. Never widen the generic field API. */
export async function readPublishedPlanDailyMap(project:TravelRuntimeRecord):Promise<PublishedPlanDay[]> {
  if(project.kind!=='plan'||!Number.isSafeInteger(project.sourceId)||!project.sourceSections?.length)return []
  let req:PayloadRequest|undefined
  let started=false
  let result:PublishedPlanDay[]=[]
  try {
    const payload=await getPayloadClient()
    const user=await getCurrentUser()
    if(user && (user.collection!=='users'||!['family','admin'].includes(user.role)))return []
    const family=Boolean(user)
    req=await createLocalReq({user:user??undefined,locale:'zh-TW',fallbackLocale:false},payload)
    started=await initTransaction(req)
    if(!started)return []
    // Immediate lock acquisition; if contested, return original text without map.
    await lockTravelGeoRequest(req,'read')
    const owner=await payload.findByID({collection:'travel-plans',id:project.sourceId,overrideAccess:false,depth:0,draft:false,disableErrors:true,req,select:{slug:true,isPrivate:true,_status:true,updatedAt:true}})
    if(!owner||owner._status!=='published'||owner.slug!==project.slug||owner.isPrivate!==project.isPrivate||
      (owner.isPrivate!==false&&!family))return []
    // Only this specific, already-authorized published owner; no related records.
    const raw=await payload.findByID({collection:'travel-plans',id:owner.id,overrideAccess:true,depth:0,draft:false,disableErrors:true,locale:'all',fallbackLocale:false,req,
      select:{slug:true,isPrivate:true,_status:true,updatedAt:true,geoAccessRevision:true,planningSections:{anchor:true,geoStops:true}}})
    if(!raw)return []
    // The latest version may be a newer draft; only use it as a revocation
    // veto, never return its content or allow it to grant publication.
    const latest=await payload.findByID({collection:'travel-plans',id:owner.id,overrideAccess:true,depth:0,draft:true,disableErrors:true,locale:'all',fallbackLocale:false,req,
      select:{slug:true,isPrivate:true,_status:true,updatedAt:true,geoAccessRevision:true,planningSections:{anchor:true,geoStops:true}}})
    result=projectPublishedPlanMap(owner,raw as unknown as Record<string,unknown>,project.sourceSections,family,latest as unknown as Record<string,unknown>|null)
  }catch{result=[]}
  finally{if(started&&req){try{await killTransaction(req)}catch{result=[];console.warn('Plan map transaction cleanup failed')}}}
  return result
}
