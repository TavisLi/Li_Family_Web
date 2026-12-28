/** Server-side SYNTHETIC review data only. Never use this persona selector as application auth. */
import { geoApprovalSnapshot } from '../../../payload/collections/travel-geo-review'
import { travelAtlasOwnerIdentity, validateWgs84Coordinate, type TravelAtlasEntry, type Wgs84Coordinate } from '../../../lib/travel-atlas'

export type SyntheticAudience = 'anonymous' | 'family' | 'admin-preview'
export type PlanDailyItem = { time: string; detail: string; address?: string; navigationAllowed: boolean }
export type PlanDailyDay = { key: string; label: string; title: string; body: string; entries: TravelAtlasEntry<PlanDailyItem>[] }
type Geo = { name: { 'zh-TW': string; en: string }; latitude: number | null; longitude: number | null; crs: string | null; provenance: string; originalCRS: string | null; approval?: { audience: 'public'|'family'; snapshot: string; confirmedBy: string } }
type Stop = { stopKey: string; geo: Geo; time: string; detail: string; publicAddress?: string; previewOnly?: boolean }
type Section = { anchor: string; label: string; title: string; body: string; geoStops: Stop[] }
type Plan = { id: number; _status: 'published'|'draft'; isPrivate: boolean; geoAccessRevision: string; planningSections: Section[] }
type Fixture = { plan: Plan }
export function parseSyntheticAudience(value: unknown): SyntheticAudience {
  return value === 'family' || value === 'admin-preview' ? value : 'anonymous'
}

/** Demonstrates the approval + access filter at the server boundary. The real
 * collection/role/read path is deliberately not wired: production must use the
 * authenticated owning data layer and independently approved safe projection. */
export function projectSyntheticPlanDays({plan}: Fixture, audience: SyntheticAudience): PlanDailyDay[] {
  if (plan._status !== 'published' && audience !== 'admin-preview') return []
  if (plan.isPrivate && audience === 'anonymous') return []
  const ids = new Set<string>(); const sections = new Set<string>()
  try {
    return plan.planningSections.map(section => {
      if (!section.anchor || sections.has(section.anchor)) throw new Error('invalid section identity')
      sections.add(section.anchor)
      const entries: TravelAtlasEntry<PlanDailyItem>[] = []
      for (const stop of section.geoStops) {
        const owner = ['plan',plan.id,section.anchor,stop.stopKey] as const
        const id=travelAtlasOwnerIdentity(owner)
        if(ids.has(id)) throw new Error('duplicate stop identity')
        ids.add(id)
        const geo=stop.geo; const a=geo.approval
        if(!a || !a.confirmedBy || (a.audience!=='public' && a.audience!=='family')) continue
        if(a.audience==='family' && audience==='anonymous') continue
        if(stop.previewOnly && audience!=='admin-preview') continue
        if(a.snapshot!==geoApprovalSnapshot(owner,geo,a.audience,plan)) continue
        const result=validateWgs84Coordinate(geo.latitude===null && geo.longitude===null && geo.crs===null ? undefined : {latitude:geo.latitude,longitude:geo.longitude,crs:geo.crs})
        const coordinate: Wgs84Coordinate|undefined = result.valid ? result.coordinate : undefined
        // A separate synthetic address is pre-authorized as public text for the fixture.
        // Never infer a real address from raw Geo or widen an address grant.
        const isPublic = a.audience==='public' && !plan.isPrivate && plan._status==='published' && !stop.previewOnly
        const address=isPublic && !coordinate && result.valid===false && result.reason==='missing' && !geo.crs ? stop.publicAddress : undefined
        const navigationAllowed=isPublic && Boolean(coordinate || address)
        entries.push({id,title:geo.name['zh-TW'],...(coordinate?{coordinate}:{}),item:{time:stop.time,detail:stop.detail,...(address?{address}:{}),navigationAllowed}})
      }
      return {key:section.anchor,label:section.label,title:section.title,body:section.body,entries}
    })
  } catch { return [] } // malformed canonical values, IDs or approvals fail closed
}

/** Fictional itinerary, no family coordinates or private production data. */
export function createSyntheticPlan(): Fixture {
  const stop=(key:string,title:string,time:string,detail:string,latitude:number|null,longitude:number|null,crs:string|null='WGS84'):Stop=>({stopKey:key,time,detail,geo:{name:{'zh-TW':title,en:title},latitude,longitude,crs,provenance:'synthetic fixture only',originalCRS:crs}})
  const day1:Section={anchor:'day-01',label:'Day 01 · 6月12日',title:'河港城的第一天',body:'清晨從河邊出發。午前沿河散步，午後走進老街，讓行程留一點自由時間。',geoStops:[
    stop('wharf','晨間碼頭','08:30','沿河散步，預留早餐時間。',35.0116,135.7681),
    stop('cafe','河畔咖啡','10:00','與碼頭同地點，咖啡與休息。',35.0116,135.7681),
    stop('garden','河岸公園','11:30','沿河散步後，留一段綠地時間。',35.026,135.739),
    {...stop('old-town','老街漫步','14:00','位置未確認，依已提供的地址查詢。',null,null,null),publicAddress:'合成河港城老街（示例地址）'},
    stop('family','PRIVATE_SENTINEL','15:00','合成家人限定地點。',35.02,135.78),
    stop('revoked','REVOKED_SENTINEL','16:00','合成撤回。',35.03,135.79),
  ]}
  const day2:Section={anchor:'day-02',label:'Day 02 · 6月13日',title:'山間與回程',body:'上午參觀展館，下午回到車站。若無可確認的位置，請以原行程文字為準。',geoStops:[
    stop('museum','山城展館','09:00','座標系統未確認，不使用外部導航。',34.6,135.5,'GCJ-02'),
    stop('station','返回車站','15:30','回到車站，預留轉乘時間。',34.6937,135.5023),
    {...stop('draft','DRAFT_SENTINEL','16:00','合成 Admin 預覽，不屬正式資料。',34.7,135.6),previewOnly:true},
    stop('stale','STALE_SENTINEL','17:00','合成失效批准。',34.8,135.7),
    stop('wrong-owner','WRONG_OWNER_SENTINEL','18:00','合成 owner 不匹配。',34.9,135.8),
  ]}
  const plan:Plan={id:191,_status:'published',isPrivate:false,geoAccessRevision:'synthetic-epoch-1',planningSections:[day1,day2]}
  for(const s of plan.planningSections) for(const p of s.geoStops) {
    if(p.stopKey==='revoked')continue
    const audience=p.stopKey==='family'?'family':'public'
    const owner=['plan',plan.id,s.anchor,p.stopKey==='wrong-owner'?'other-owner':p.stopKey] as const
    p.geo.approval={audience,snapshot:geoApprovalSnapshot(owner,p.geo,audience,plan),confirmedBy:'synthetic-reviewer'}
    if(p.stopKey==='stale')p.geo.longitude=135.71
  }
  return {plan}
}
