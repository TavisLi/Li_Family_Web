// Run in a clean checkout containing the transactional V2 importer, against an owned empty cluster.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFile, realpath, stat, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'
import {prepareFamilyPhoto,runFamilyPhotoIntake} from './travel-memory-family-photo-intake.mjs'
import {reconcileFamilyPhotos} from './travel-memory-family-photo-reconcile.mjs'
import {familyPhotoPayloadClient} from './travel-memory-family-photo-payload-io.mjs'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { getPayload } from 'payload'
import { scanTravelMedia } from './travel-memory-media-intake.ts'
import { parseMemorySourceV2 } from './travel-memory-source-v2.ts'
import { applyReviewedNewMemory, previewNewMemory, readNewMemorySnapshot, reconcileNewMemoryRecovery, verifyNewMemory } from './travel-memory-new-review.mjs'

let cliChild
let cancelled = false
process.once('SIGTERM', () => {
  cancelled = true
  if (!cliChild) process.exit(143)
  cliChild.once('close', () => process.exit(143))
  cliChild.kill('SIGTERM')
})

const socket = await realpath(process.argv[2])
assert.match(socket, /^\/(?:private\/)?tmp\/memory-rehearsal\.[A-Za-z0-9]+$/)
assert.equal((await stat(socket)).uid, process.getuid())
assert.equal((await stat(socket)).mode & 0o077, 0)
const ciDb = process.env.TA_MEM_CI_SERVICE === '1' ? process.env.TA_MEM_CI_DB : undefined
if (ciDb !== undefined) assert.match(ciDb, /^ta_mem_[0-9a-f]{24}$/)
const pool = ciDb ? {host:'127.0.0.1',database:ciDb,user:'postgres',port:55444,password:'synthetic',ssl:false}
  : {host:socket,database:'postgres',user:'fixture',port:59744,password:'local-only',ssl:false}
const {Client} = createRequire(import.meta.resolve('@payloadcms/db-postgres'))('pg')
const reader = new Client(pool)
await reader.connect()
const server = (await reader.query("select current_setting('data_directory') as dir, current_setting('listen_addresses') as tcp")).rows[0]
if (ciDb) {
  assert.equal(Number((await reader.query("show server_version_num")).rows[0].server_version_num) >= 170000, true)
  assert.equal((await reader.query("select current_database() as name")).rows[0].name, ciDb)
} else assert.deepEqual(server, {dir:path.join(socket,'db'),tcp:''})
assert.equal((await reader.query("select count(*)::integer n from pg_tables where schemaname='public'")).rows[0].n,0)
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const slug = 'new-fixture-' + randomUUID()
const original = path.join(socket, 'originals')
await mkdir(original)
const photo = path.join(original,'tile.jpeg')
await sharp({create:{width:32,height:32,channels:3,background:'#419359'}}).jpeg().toFile(photo)
const photo2=path.join(original,'second.jpeg')
await sharp({create:{width:32,height:32,channels:3,background:'#ab4322'}}).jpeg().toFile(photo2)
const {registry} = await scanTravelMedia(original, slug, path.join(socket,'intake'))
const asset = registry.assets.find(x=>x.filename==='tile.jpeg')
const firstAsset = registry.assets.find(x=>x.filename==='second.jpeg')
assert(asset && firstAsset)
assert.equal(asset.assetId, 'sha256:'+hash(await readFile(photo)))
const sourceBytes = Buffer.from([
  '---','sourceVersion: 2','locale: zh-TW','title: 合成溪畔旅行','slug: '+slug,
  "startDate: '2026-04-03'","endDate: '2026-04-03'",'isPrivate: true','---',
  '# 每日','```memory-day','day: 1','title: 溪畔','moments:','  - scene: 步道',
  '    title: 走到溪畔','    location: 合成步道','    placements:','      - type: photo',
  '        role: inline','        media: '+asset.assetId,'        caption: 綠色方塊',
  '      - type: photo','        role: inline','        media: '+firstAsset.assetId,'        caption: 紅色方塊','```','',
  '# 資產','```memory-media','assetId: '+asset.assetId,'type: photo','altText: 合成色塊','```','',
  '```memory-media','assetId: '+firstAsset.assetId,'type: photo','altText: 合成紅色','```','',
].join('\n'))
const source = parseMemorySourceV2(sourceBytes.toString())
const config = await (await import('../payload/payload.config.ts')).default
const uploads = path.join(socket,'media')
config.collections.find(c => c.slug === 'media').upload.staticDir = uploads
function fixtureConfig(push) {
  return { ...config, telemetry: false, typescript: { ...config.typescript, autoGenerate: false },
    db: postgresAdapter({ pool, push }) }
}
const payload = await getPayload({config:fixtureConfig(true)})
let independent
try {
  const publicPhoto = await payload.create({collection:'media',locale:'zh-TW',filePath:photo,data:{type:'photo',altText:'合成色塊'}})
  assert.equal('sha256:'+hash(await readFile(path.join(uploads,publicPhoto.filename))),asset.assetId)
  const prepared=await prepareFamilyPhoto(await readFile(photo),asset.assetId)
  const firstPrepared=await prepareFamilyPhoto(await readFile(photo2),firstAsset.assetId)
  const entry={assetId:asset.assetId,altText:'合成色塊',objects:prepared.objects}
  const firstEntry={assetId:firstAsset.assetId,altText:'合成紅色',objects:firstPrepared.objects}
  const plan={environment:'disposable',slug,mode:'family-photo-create',ownerBasis:'ZERO_OWNER_AND_VERSION',bucket:'synthetic',locale:'zh-TW',entries:[firstEntry]}
  const objects=new Map(), receipts=[], docs=new Map(), writes=[]
  let interrupted=false, photoDoc
  const adapter={
    async findMediaByFamilyKey(key){return docs.has(key)?[docs.get(key).id]:[]},
    async putIfAbsent(input){
      assert(!objects.has(input.Key));objects.set(input.Key,input.Body);writes.push(input.Key)
      if(input.Key.startsWith('family-media/'+prepared.familyAssetKey+'/') && objects.size===6 && !interrupted) {
        interrupted=true;throw Error('synthetic disconnect')
      }
    },
    async readVerifiedObject(object){const bytes=objects.get(object.key);return {bytes:bytes.length,sha256:hash(bytes),mimeType:'image/jpeg'}},
    async createMedia(doc){const created=await payload.create({collection:'media',locale:'zh-TW',data:doc});docs.set(doc.familyAssetKey,created);return created.id},
    async readMedia(id){return payload.findByID({collection:'media',locale:'zh-TW',id,depth:0})},
  }
  const originalById=new Map([[asset.assetId,photo],[firstAsset.assetId,photo2]])
  const options={plan,registry,loadOriginal:id=>readFile(originalById.get(id)),adapter,checkpoint:async()=>{},saveReceipt:async x=>receipts.push(x),guard(){}}
  await assert.rejects(runFamilyPhotoIntake({...options,environment:'production'}),/Human decision/)
  let syntheticRequests=0
  await assert.rejects(familyPhotoPayloadClient({session:'synthetic.session.token',role:'admin',expectedId:7,
    signal:new AbortController().signal,guard(){},minimumExpiryMs:Date.now()+60_000,
    fetcher:async()=>{syntheticRequests++;return new Response(JSON.stringify({user:{id:7,role:'admin',collection:'users'},exp:1}),
      {status:200,headers:{'content-type':'application/json'}})}}),/session expires before deadline/)
  assert.equal(syntheticRequests,1)
  assert.equal(objects.size,0)
  assert.equal(receipts.length,0)
  const firstRegistry=await runFamilyPhotoIntake(options)
  const firstLocator=firstRegistry.assets.find(x=>x.assetId===firstAsset.assetId).locators[0]
  const firstWrites=[...writes]
  assert.equal(firstWrites.length,4);assert.equal(receipts.length,1)
  const secondOptions={...options,registry:firstRegistry,plan:{...plan,entries:[entry]}}
  await assert.rejects(runFamilyPhotoIntake(secondOptions),/synthetic disconnect/)
  assert.equal(objects.size,6)
  const scope={environment:'production',slug,locale:'zh-TW',bucket:'synthetic',accountId:'a'.repeat(32),target:{projectRef:'p'.repeat(20),database:'postgres',schema:'public'}}
  const observations={scope,entries:[{assetId:asset.assetId,media:{state:'ABSENT_CONFIRMED'},objects:prepared.objects.map(o=>{
    const bytes=objects.get(o.key);return bytes?{key:o.key,state:'FOUND',bytes:bytes.length,sha256:hash(bytes),mimeType:'image/jpeg'}:{key:o.key,state:'ABSENT_CONFIRMED'}
  })}]}
  const secondRegistry={...registry,assets:[asset]}
  const photoReconciliation=reconcileFamilyPhotos({registry:secondRegistry,scope,prepared:{slug,assets:1,objectCount:4,originalBytes:asset.byteSize,derivativeBytes:prepared.objects.slice(1).reduce((n,o)=>n+o.bytes,0),entries:[{...entry,altTextSha256:hash(Buffer.from(entry.altText))}]},observations})
  assert.equal(photoReconciliation.counts.REVIEW_RECOVERY,1)
  const missingKeys=photoReconciliation.rows[0].objects.filter(o=>o.state==='ABSENT').map(o=>o.key)
  assert.deepEqual(missingKeys,prepared.objects.slice(2).map(o=>o.key))
  const resumed=await runFamilyPhotoIntake({...secondOptions,plan:{...plan,entries:[{...entry,existingMediaId:null,missingKeys}]}})
  assert.equal(objects.size,8);assert.equal(receipts.length,2)
  assert.deepEqual(writes.slice(0,4),firstWrites)
  assert.equal(writes.length,8)
  photoDoc=docs.get(prepared.familyAssetKey)
  assert.equal(resumed.assets.find(x=>x.assetId===asset.assetId).locators[0].payloadId,photoDoc.id)
  assert.equal(resumed.assets.find(x=>x.assetId===firstAsset.assetId).locators[0].payloadId,firstLocator.payloadId)
  asset.locators.push({...resumed.assets.find(x=>x.assetId===asset.assetId).locators[0],environment:'fixture'})
  firstAsset.locators.push({...firstLocator,environment:'fixture'})
  const other=await payload.create({collection:'travel-memories',locale:'en',data:{slug:'protected-memory',title:'Protected title',startDate:'2026-01-01',endDate:'2026-01-02',isPrivate:true,galleryImages:[publicPhoto.id],_status:'draft'}})
  const tables=(await reader.query("select tablename from pg_tables where schemaname='public' and (tablename like '%travel_memor%' or tablename like '%media%' or tablename like '%travel_route%') order by tablename")).rows
  async function snapshot() {
    const map = new Map()
    for (const {tablename} of tables) {
      assert.match(tablename,/^[a-z0-9_]+$/)
      const rows=(await reader.query('select to_jsonb(t)::text body from public."'+tablename+'" t order by 1')).rows
      map.set(tablename,rows.map(row=>row.body))
    }
    return map
  }
  const before=await snapshot()
  const observed = await readNewMemorySnapshot(payload, source, registry, 'fixture')
  const input = { sourceBytes, registryBytes: Buffer.from(JSON.stringify(registry)), slug,
    environment: 'fixture', inventoryBytes: Buffer.from(JSON.stringify(observed)) }
  const publicRegistry = structuredClone(registry)
  publicRegistry.assets.find(x=>x.assetId===asset.assetId).locators[0].payloadId = publicPhoto.id
  const publicPhotoInventory = await readNewMemorySnapshot(payload, source, publicRegistry, 'fixture')
  assert.throws(() => previewNewMemory({ ...input, registryBytes:Buffer.from(JSON.stringify(publicRegistry)),
    inventoryBytes:Buffer.from(JSON.stringify(publicPhotoInventory)) }), /verified private asset key/)
  const wrongVisibility = structuredClone(observed)
  wrongVisibility.inventory.allLocales.media[0].familyAssetKey = null
  assert.throws(() => previewNewMemory({ ...input, inventoryBytes:Buffer.from(JSON.stringify(wrongVisibility)) }),
    /visibility differs across inventory views/)
  assert.throws(() => previewNewMemory({ ...input,
    sourceBytes:Buffer.from(sourceBytes.toString().replace('isPrivate: true','isPrivate: false')) }),
    /visibility does not match/)
  const cli = fileURLToPath(new URL('./travel-memory-new-review.mjs', import.meta.url))
  const runCli = (...args) => new Promise((resolve, reject) => {
    cliChild = execFile(process.execPath, [...process.execArgv, cli, ...args],
      { cwd: socket, encoding: 'utf8', timeout: 15000 }, (error, stdout, stderr) => {
        cliChild = undefined
        if (cancelled) return
        if (error) reject(Object.assign(error, { stdout, stderr }))
        else {
          try { resolve(JSON.parse(stdout)) } catch (parseError) { reject(parseError) }
        }
      })
  })
  const sourceFile = path.join(socket, 'source.md')
  const registryFile = path.join(socket, 'registry.json')
  const inventoryFile = path.join(socket, 'inventory.json')
  const previewFile = path.join(socket, 'preview.json')
  await Promise.all([[sourceFile, sourceBytes], [registryFile, input.registryBytes], [inventoryFile, input.inventoryBytes]]
    .map(([file, bytes]) => writeFile(file, bytes, { flag: 'wx', mode: 0o600 })))
  assert.deepEqual(await runCli('preview', slug, 'fixture', sourceFile, registryFile, inventoryFile, previewFile),
    { status: 'PREVIEW', days: 1, photos: 2 })
  const preview = JSON.parse(await readFile(previewFile))
  assert.equal(preview.status,'PREVIEW')
  assert.equal(preview.photos[0].cameraLocation,'NO_GPS')
  assert.equal(preview.photos[0].geoAdopted,false)
  assert.equal(preview.photos[0].sceneLocation,'合成步道')
  const gpsRegistry = structuredClone(registry)
  gpsRegistry.assets.find(x=>x.assetId===asset.assetId).gps = { latitude: 24, longitude: 121 }
  const gpsPreview = previewNewMemory({ ...input, registryBytes: Buffer.from(JSON.stringify(gpsRegistry)) })
  assert.equal(gpsPreview.photos[0].cameraLocation, 'GPS_REQUIRES_CRS_REVIEW')
  assert.equal(gpsPreview.photos[0].geoAdopted, false)
  const versionOnly = { ...observed, versionCount: 1 }
  assert.throws(() => previewNewMemory({ ...input, inventoryBytes: Buffer.from(JSON.stringify(versionOnly)) }), /version footprint/)
  const changedAlt = Buffer.from(sourceBytes.toString().replace('altText: 合成色塊', 'altText: changed'))
  assert.throws(() => previewNewMemory({ ...input, sourceBytes: changedAlt }))
  const unknown = structuredClone(registry)
  unknown.assets[0].locators = []
  assert.throws(() => previewNewMemory({ ...input, registryBytes: Buffer.from(JSON.stringify(unknown)) }), /BLOCK/)
  const stale = structuredClone(observed)
  stale.inventory.media[0].updatedAt = '2000-01-01T00:00:00.000Z'
  const staleInput = { ...input, inventoryBytes: Buffer.from(JSON.stringify(stale)) }
  const stalePreview = JSON.parse(JSON.stringify(previewNewMemory(staleInput)))
  const apply = (inputs, accepted) => applyReviewedNewMemory(payload, inputs, accepted, 'synthetic-memory.md')
  await assert.rejects(apply(staleInput, stalePreview), /reviewed new Memory inventory/)
  assert.deepEqual(await snapshot(), before)
  const afterRollback = JSON.parse(JSON.stringify(await readNewMemorySnapshot(payload, source, registry, 'fixture')))
  const reconcile = (current, expectedMemoryId) =>
    reconcileNewMemoryRecovery({ preview, beforeBytes: input.inventoryBytes, current, expectedMemoryId })
  assert.deepEqual(reconcile(afterRollback), { status: 'NO_EFFECT_OBSERVED' })
  const result = await apply(input, preview)
  independent = await getPayload({key:'independent-readback',config:fixtureConfig(false)})
  assert.notEqual(independent.db.pool, payload.db.pool)
  const readback = JSON.parse(JSON.stringify(await readNewMemorySnapshot(independent, source, registry, 'fixture')))
  assert.equal(readback.ownerCount, 1)
  assert.ok(readback.versionCount > 0)
  const accepted=verifyNewMemory(preview,readback,result.memoryId)
  assert.deepEqual(reconcile(readback), { status: 'UNKNOWN' })
  assert.deepEqual(reconcile(readback, result.memoryId), { status: 'COMMITTED_VERIFIED', memoryId: result.memoryId })
  const anonMemory = await independent.findByID({collection:'travel-memories',id:result.memoryId,
    overrideAccess:false,disableErrors:true})
  const anonMedia = await independent.findByID({collection:'media',id:photoDoc.id,overrideAccess:false,disableErrors:true})
  assert.equal(anonMemory,null)
  assert.equal(anonMedia,null)
  const readbackFile = path.join(socket, 'independent-readback.json')
  await writeFile(readbackFile, JSON.stringify(readback), { flag: 'wx', mode: 0o600 })
  assert.deepEqual(await runCli('verify', previewFile, readbackFile, String(result.memoryId)), {
    ...accepted, previewSha256: hash(await readFile(previewFile)), readbackSha256: hash(await readFile(readbackFile)),
  })
  assert.deepEqual({ days: accepted.days, moments: accepted.moments, placements: accepted.placements,
    photoPlacements: accepted.photoPlacements, visibility: accepted.visibility, draftStatus: accepted.draftStatus },
  { days: 1, moments: 1, placements: 2, photoPlacements: 2, visibility: 'family', draftStatus: 'draft' })
  const after=await snapshot()
  for (const [table,rows] of before) {
    // Payload can clear latest on its own new revisions. Every pre-existing row
    // belongs to the protected Memory or the independently uploaded Media.
    const observed=new Set(after.get(table))
    for (const row of rows) assert.ok(observed.has(row), 'changed existing row: '+table)
  }
  assert.equal((await reader.query('select count(*)::int n from travel_memories where id=$1 and slug=$2',[result.memoryId,slug])).rows[0].n,1)
  assert.notEqual(result.memoryId,other.id)
  assert.equal((await reader.query('select count(*)::int n from travel_memory_days_moments_placements where media_id=$1',[photoDoc.id])).rows[0].n,1)
  const tampered=structuredClone(readback)
  tampered.inventory.days[0].moments[0].placements[0].caption='wrong'
  assert.throws(()=>verifyNewMemory(preview,tampered,result.memoryId))
  assert.deepEqual(reconcile(tampered, result.memoryId), { status: 'UNKNOWN' })
  const tamperedFile = path.join(socket, 'tampered-readback.json')
  await writeFile(tamperedFile, JSON.stringify(tampered), { flag: 'wx', mode: 0o600 })
  await assert.rejects(runCli('verify', previewFile, tamperedFile, String(result.memoryId)), error => {
    assert.equal(error.code, 1)
    assert.deepEqual(JSON.parse(error.stdout), { status: 'BLOCK', code: 'DRAFT_READBACK_UNVERIFIED' })
    assert.equal(error.stderr, '')
    return true
  })
  console.log(JSON.stringify({accepted,photos:preview.photos.length,protectedTables:tables.length,
    photoResume:'PASS',batches:2,photoReceipts:receipts.length,existingRows:[...before.values()].reduce((n,rows)=>n+rows.length,0),reviewDrift:'ROLLBACK_ZERO_CHANGE',
    recovery:'ABSENT_COMMITTED_UNKNOWN_VERIFIED',unknownLocator:'BLOCK_ZERO_CHANGE',incorrectReadback:'BLOCK',privateMediaBoundary:'PASS',unsafeMediaLocator:'BLOCK'}))
} finally { await reader.end(); await independent?.destroy(); await payload.destroy() }
