import assert from 'node:assert/strict'
import test from 'node:test'
import {readFile,mkdtemp,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {parseTravelMarkdown} from './seed-content'
import {buildTravelPlanProjection} from './travel-seed-projections'
import {parseMemorySourceV2,projectMemoryV2} from './travel-memory-source-v2'

const planPath='docs/templates/planning-travel-source-template.md'
const memoryPath='docs/templates/travel-memory-source-template.md'
const planPlace='海風市・海岸區：海風博物館（合成示例）'
const memoryPlace='海風鎮・海岸區：海風鎮沙灘（合成示例）'
const syntheticEntry={slug:'209901-offline-plan',title:'Synthetic local plan',status:'planning' as const,sourceFile:planPath}
const resolve={member:()=>1,plan:()=>2,media:()=>3}

test('both canonical templates use ordinary human location clues, not raw technical fields',async()=>{
 const plan=await parseTravelMarkdown(planPath,syntheticEntry)
 assert.ok(plan.dailyItinerary?.flatMap(day=>day.segments??[]).some(part=>part.activity===planPlace))
 const planOutput=JSON.stringify(buildTravelPlanProjection(plan as unknown as Record<string,unknown>))
 assert.ok(planOutput.includes(planPlace))
 assert.doesNotMatch(planOutput,/"geoStops":|"latitude":|"longitude":|"approval":/)
 const memory=parseMemorySourceV2(await readFile(memoryPath,'utf8'))
 assert.ok(memory.days?.flatMap(day=>day.moments??[]).some(moment=>'location' in moment && moment.location===memoryPlace))
 const output=projectMemoryV2(memory,resolve)
 assert.ok(JSON.stringify(output.days).includes(memoryPlace))
 assert.doesNotMatch(JSON.stringify(output.days),/"geo":\{|latitude|longitude|approval.snapshot/)
})

test('legacy source and missing location work without guessing or obligating coordinates',async()=>{
 const dir=await mkdtemp(path.join(tmpdir(),'geo-template-synthetic-'))
 try{
  const originalPlan=await readFile(planPath,'utf8')
  const path2=path.join(dir,'legacy-plan.md')
  await writeFile(path2,originalPlan.replaceAll(planPlace,'景點A'))
  const legacy=await parseTravelMarkdown(path2,syntheticEntry)
  assert.ok(legacy.dailyItinerary?.flatMap(day=>day.segments??[]).some(s=>s.activity==='景點A'))
  const memText=await readFile(memoryPath,'utf8')
  const legacyMemory=parseMemorySourceV2(memText.replace(memoryPlace,'海風鎮沙灘'))
  assert.ok(JSON.stringify(projectMemoryV2(legacyMemory,resolve).days).includes('海風鎮沙灘'))
  const without=memText.replace(/^    location: .*\n/m,'')
  const mem=parseMemorySourceV2(without)
  const firstMoment=mem.days?.[0]?.moments?.[0]
  assert.ok(firstMoment && !('location' in firstMoment))
  assert.doesNotMatch(JSON.stringify(projectMemoryV2(mem,resolve).days),/"geo":\{|latitude|longitude|approval.snapshot/)
 }finally {await rm(dir,{recursive:true,force:true})}
})
