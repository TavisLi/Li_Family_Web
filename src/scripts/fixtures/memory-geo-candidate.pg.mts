// Disposable PG17 Unix-socket acceptance. No application or Production credentials.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { realpath, stat, readFile, writeFile, mkdir, copyFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { postgresAdapter, sql } from '@payloadcms/db-postgres'
import { createLocalReq, getPayload, initTransaction } from 'payload'
import { memoryGeoCandidateEndpoint } from '../../payload/collections/travel-memory-geo-candidate'
import { captureMemoryGeoBeforeImage, prepareTravelGeoWrite, runApprovedMemoryGeo, writeTravelGeo } from '../travel-geo-write'
import { travelAtlasOwnerIdentity } from '../../lib/travel-atlas'

import { geoReviewRevision, readGeoReviewTarget } from '../../payload/collections/travel-geo-review'
import { manifestHash } from '../run-contract.mjs'

const directory=await realpath(process.cwd())
assert.match(directory,/^\/private\/tmp\/memory-geo-candidate\.[a-zA-Z0-9]+$/)
assert.equal((await stat(directory)).mode&0o077,0)
assert.equal(process.env.NODE_ENV,'development')
assert.equal(process.env.TRAVEL_GEO_LOCAL_REVIEW,'1')
assert(!process.env.DATABASE_URI && !Object.keys(process.env).some(name=>name.startsWith('R2_')))
const pool={host:directory,database:'postgres',user:'fixture',port:59745,ssl:false}
const {Client}=createRequire(import.meta.resolve('@payloadcms/db-postgres'))('pg')
const observer=new Client(pool)
await observer.connect()
assert.deepEqual((await observer.query("SELECT current_setting('data_directory') AS dir,current_setting('listen_addresses') AS tcp")).rows,
  [{dir:path.join(directory,'db'),tcp:''}])
const replay=process.argv[2]==='replay'
if(!replay) assert.equal((await observer.query("SELECT count(*)::int n FROM pg_tables WHERE schemaname='public'")).rows[0].n,0)
const config=await (await import('../../payload/payload.config')).default
const payload=await getPayload({config:{...config,telemetry:false,typescript:{...config.typescript,autoGenerate:false},
  db:postgresAdapter({pool,push:!replay})}})
async function request(dayId:number,body:object,origin='http://localhost:3000',admin=true) {
  const req=await createLocalReq({user:{id:1,collection:'users',role:admin?'admin':'family'} as never},payload)
  req.routeParams={id:dayId}
  req.headers=new Headers({origin,host:'localhost:3000'})
  req.json=async()=>body
  const res=await memoryGeoCandidateEndpoint.handler(req)
  return {status:res.status,body:await res.json()}
}
async function assertNonIsolatedTargetDenied() {
  const db=payload.db
  let calls=0
  const blocked=()=>{ calls++; throw new Error('Unexpected database operation') }
  const findByID=payload.findByID
  const update=payload.update
  const owner:['memory',number,string,string]=['memory',1,'day-01','first']
  for (const host of ['127.0.0.1','non-isolated.invalid']) {
    // A real pg Pool with an inert endpoint. The guard must reject before even
    // issuing the peer query. No connection or schema startup is attempted.
    const pool=new db.pg!.Pool({connectionString:'postgresql://fixture@'+host+'/postgres'})
    pool.connect=blocked
    pool.query=blocked
    payload.db={...db,pool,drizzle:{$client:pool,execute:blocked} as unknown as typeof db.drizzle,
      beginTransaction:blocked}
    payload.findByID=blocked
    payload.update=blocked
    try {
      for (const action of ['current','prepare','inspect','accept','reject','adopt']) {
        assert.deepEqual(await request(1,{action}),{status:409,body:{error:'Verified isolated PostgreSQL target required'}})
      }
      const req=await createLocalReq({user:{id:1,collection:'users',role:'admin'} as never},payload)
      await assert.rejects(writeTravelGeo(req,'memory',1,owner,{},'0'.repeat(64),{initializeMemory:true}),
        /verified isolated PostgreSQL/)
      assert.equal(calls,0)
    } finally {
      payload.db=db
      payload.findByID=findByID
      payload.update=update
      await pool.end()
    }
  }
}

async function exercise() {
  await assertNonIsolatedTargetDenied()
  assert.equal((await payload.create({collection:'users',data:{email:'fixture@invalid.test',password:'synthetic-password',
    role:'admin',familyRole:'family',displayName:'Fixture',slug:'fixture'}})).id,1)
  const slug='synthetic-geo-fixture'
  const geo={name:{'zh-TW':'測試地點',en:'Fixture site'},latitude:0,longitude:0,crs:'WGS84',
    originalCRS:'WGS84',provenance:'human-provided-wgs84'}
  const p=await payload.create({collection:'travel-memories',locale:'zh-TW',data:{
    title:'Fixture',slug,startDate:'2026-01-01',endDate:'2026-01-03',isPrivate:true,_status:'draft',
    sourceMetadata:{baseProjection:{keep:'unchanged'}}}})
  const keys=['first','reject','unknown']
  const day=await payload.create({collection:'travel-memory-days',locale:'zh-TW',data:{
    title:'Fixture day',day:1,dayKey:'day-01',memory:p.id,_status:'draft',
    moments:keys.map(key=>({scene:key,momentKey:key,title:key,location:'Fixture site'}))} as never})
  const fence=String.fromCharCode(96).repeat(3)
  const source=['---','sourceVersion: 2','locale: zh-TW','title: Fixture','slug: '+slug,
    "startDate: '2026-01-01'","endDate: '2026-01-03'",'isPrivate: true','---','# 每日',
    fence+'memory-day','day: 1','title: Fixture day','moments:',
    ...keys.flatMap(key=>['  - scene: '+key,'    momentKey: '+key,'    title: '+key,'    location: Fixture site']),fence,''].join('\n')
  async function snapshot() {
    await observer.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    try {
      const versions=(await observer.query('SELECT id,version_source_metadata_base_projection AS base,version__status AS status FROM _travel_memories_v WHERE parent_id=$1 AND latest',[p.id])).rows
      const days=(await observer.query('SELECT id,version__status AS status FROM _travel_memory_days_v WHERE parent_id=$1 AND latest',[day.id])).rows
      assert.equal(versions.length,1); assert.equal(days.length,1)
      const moments=(await observer.query('SELECT moment_key,geo_latitude,geo_longitude,geo_approval_snapshot FROM _travel_memory_days_v_version_moments WHERE _parent_id=$1 ORDER BY _order',[days[0].id])).rows
      const counts=(await observer.query('SELECT (SELECT count(*)::int FROM _travel_memory_days_v WHERE parent_id=$1) AS day,(SELECT count(*)::int FROM _travel_memories_v WHERE parent_id=$2) AS memory',[day.id,p.id])).rows[0]
      return {versions,days,moments,counts}
    } finally { assert.equal((await observer.query('ROLLBACK')).command,'ROLLBACK') }
  }
  const send=(action:string,candidateId:string)=>request(day.id,{action,candidateId})
  const current=async()=> (await request(day.id,{action:'current'})).body.revision
  const prepare=async(momentKey:string,revision:string,reference='Synthetic provenance')=>
    request(day.id,{action:'prepare',source,momentKey,revision,reference,geo})
  const initial=await snapshot(), revision=await current()
  const owner=['memory',p.id,'day-01','first'] as const
  const currentDay=await payload.findByID({collection:'travel-memory-days',id:day.id,locale:'all',draft:true})
  assert.throws(()=>prepareTravelGeoWrite('memory',currentDay,{
    atlasGeoV1:{[travelAtlasOwnerIdentity([...owner])]:geo},
  },[...owner],geo,true),/no owner Base/)
  const geoOnly={...currentDay,moments:currentDay.moments!.map(moment=>
    moment.momentKey==='first'?{...moment,geo}:moment)}
  assert.throws(()=>prepareTravelGeoWrite('memory',geoOnly,{},[...owner],geo,true),/empty Moment/)
  assert.equal(typeof revision,'string')
  assert.equal((await request(day.id,{action:'current'},'http://other.invalid')).status,403)
  assert.equal((await request(day.id,{action:'current'},'http://localhost:3000',false)).status,403)
  process.env.NODE_ENV='production'
  try { assert.equal((await request(day.id,{action:'current'})).status,404) }
  finally { process.env.NODE_ENV='development' }
  assert.equal((await prepare('first','0'.repeat(64))).status,409)
  assert.equal((await prepare('missing',revision)).status,409)
  const reject=(await prepare('reject',revision)).body.candidateId
  assert.equal((await send('reject',reject)).status,200)
  assert.equal((await send('accept',reject)).status,409)
  assert.equal((await send('adopt',reject)).status,409)
  const prepared=await prepare('first',revision)
  assert.equal(prepared.status,200,JSON.stringify(prepared))
  const first=prepared.body.candidateId
  assert.equal((await send('inspect',first)).status,200)
  assert.equal((await send('adopt',first)).status,409)
  assert.equal((await send('accept',first)).status,200)
  assert.deepEqual(await snapshot(),initial)
  const file=path.join(directory,'.travel-media-staging/memory-geo-candidates-v1',first+'.json')
  const original=await readFile(file,'utf8')
  await writeFile(file,original.replace('Synthetic provenance','Changed provenance'))
  assert.equal((await send('adopt',first)).status,409)
  assert.deepEqual(await snapshot(),initial)
  await writeFile(file,original)
  const stale=(await prepare('unknown',revision)).body.candidateId
  assert.equal((await send('accept',stale)).status,200)
  const results=await Promise.all([send('adopt',first),send('adopt',first)])
  assert.deepEqual(results.map(x=>x.status).sort(),[200,409],JSON.stringify(results))
  const adopted=await snapshot()
  assert.deepEqual(adopted.moments[0],{moment_key:'first',geo_latitude:'0',geo_longitude:'0',geo_approval_snapshot:null})
  assert.deepEqual(adopted.moments.slice(1),initial.moments.slice(1))
  assert.deepEqual(adopted.versions[0].base.atlasGeoV1,{[travelAtlasOwnerIdentity(['memory',p.id,'day-01','first'])]:geo})
  assert.equal(adopted.versions[0].base.keep,'unchanged')
  assert.equal(adopted.versions[0].status,'draft')
  assert.equal(adopted.days[0].status,'draft')
  assert.equal(adopted.counts.memory-initial.counts.memory,1)
  assert.equal(adopted.counts.day-initial.counts.day,2)
  assert.equal((await send('adopt',stale)).status,409)
  assert.equal((await prepare('first',await current(),'Different candidate')).status,409)
  assert.deepEqual(await snapshot(),adopted)
  const rolledBack=(await prepare('reject',await current(),'Synthetic rollback')).body.candidateId
  const alternate=(await prepare('reject',await current(),'Alternate after rollback')).body.candidateId
  assert.equal((await send('accept',rolledBack)).status,200)
  assert.equal((await send('accept',alternate)).status,200)
  const update=payload.update.bind(payload)
  let baseUpdateReached=false
  payload.update=(async (...args: Parameters<typeof update>)=>{
    if(args[0].collection==='travel-memories') {
      baseUpdateReached=true
      throw new Error('Synthetic Base write failure')
    }
    return update(...args)
  }) as typeof payload.update
  try { assert.equal((await send('adopt',rolledBack)).body.status,'UNKNOWN') }
  finally { payload.update=update }
  assert.equal(baseUpdateReached,true)
  assert.deepEqual(await snapshot(),adopted)
  assert.equal((await send('adopt',alternate)).body.status,'UNKNOWN')
  assert.deepEqual(await snapshot(),adopted)
  const unknown=(await prepare('unknown',await current(),'Uncertain commit')).body.candidateId
  assert.equal((await send('accept',unknown)).status,200)
  const commit=payload.db.commitTransaction.bind(payload.db)
  payload.db.commitTransaction=async (...args)=>{await commit(...args);throw new Error('Synthetic lost acknowledgement')}
  try { assert.equal((await send('adopt',unknown)).body.status,'UNKNOWN') }
  finally { payload.db.commitTransaction=commit }
  const afterUnknown=await snapshot()
  assert.equal(afterUnknown.counts.memory-adopted.counts.memory,1)
  assert.equal(afterUnknown.counts.day-adopted.counts.day,2)
  for (const [candidateId,status] of [[first,'ALREADY_ADOPTED'],[unknown,'UNKNOWN']]) {
    const child=spawnSync(process.execPath,[...process.execArgv,fileURLToPath(import.meta.url),'replay'],
      {input:JSON.stringify({dayId:day.id,candidateId}),encoding:'utf8',timeout:20000})
    assert.equal(child.status,0,child.stderr)
    assert.deepEqual(JSON.parse(child.stdout.trim().split('\n').at(-1)!),status==='UNKNOWN'
      ? {status:409,body:{status,error:'Attempt already claimed; reconcile independently'}}
      : {status:409,body:{status}})
  }
  assert.deepEqual(await snapshot(),afterUnknown)
  console.log(JSON.stringify({status:'PASS',database:'private PG17 Unix socket',independentRollback:'CONFIRMED',
    cases:['accept/reject no mutation','owner and revision','tamper','parallel claim','restart replay','lost acknowledgement',
      'existing Geo or Base','atomic rollback and alternate candidate blocked','Admin, origin and Production denial','non-isolated local and remote adapter denied before I/O'],productionConnections:0}))
}
async function exercisePublished(scoped = false) {
  const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
  const worker = 'src/scripts/travel-geo-write.ts'
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  for (const file of [worker, 'package.json', 'pnpm-lock.yaml']) {
    await mkdir(path.dirname(path.join(directory, file)), { recursive: true })
    await copyFile(path.join(root, file), path.join(directory, file))
  }
  const pnpm = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).packageManager.slice(5)
  const reader = await getPayload({ key: 'published-geo-fixture-reader',
    config: { ...config, telemetry: false, typescript: { ...config.typescript, autoGenerate: false },
      db: postgresAdapter({ pool, push: false }) } })
  const user = await payload.create({ collection: 'users', data: { email: 'fixture@invalid.test',
    password: 'synthetic-password', role: 'admin', familyRole: 'family', displayName: 'Fixture', slug: 'fixture' } })
  const writerReq = () => createLocalReq({ user: { ...user, collection: 'users' } }, payload)
  const readerReq = () => createLocalReq({ user: { ...user, collection: 'users' } }, reader)
  const geo = { name: { 'zh-TW': '測試地點', en: 'Fixture site' }, latitude: 0, longitude: 0,
    crs: 'WGS84', originalCRS: 'WGS84', provenance: 'human-provided-wgs84' }

  try {
    const checks = scoped ? ['verified', 'scoped-drift'] : ['verified', 'draft-drift', 'existing-geo', 'existing-base', 'base-failure', 'readback-unknown']
    for (const label of checks) {
      const slug = `fixture-${label}`
      const memory = await payload.create({ collection: 'travel-memories', locale: 'zh-TW', data: {
        title: 'Fixture', slug, startDate: '2026-01-01', endDate: '2026-01-03', isPrivate: true, _status: 'published',
        sourceMetadata: { baseProjection: { keep: 'unchanged' } },
      } })
      const day = await payload.create({ collection: 'travel-memory-days', locale: 'zh-TW', data: {
        title: 'Fixture day', day: 1, dayKey: 'day-01', memory: memory.id, _status: 'published',
        moments: [{ momentKey: 'target', title: 'Target' }, { momentKey: 'keep', title: 'Keep' }],
      } })
      const owner = ['memory', memory.id, 'day-01', 'target'] as const
      const identity = travelAtlasOwnerIdentity(owner)
      const before = await readGeoReviewTarget(await readerReq(), 'memory', day.id, false)
      const routes = () => observer.query('SELECT * FROM travel_route_identities ORDER BY id').then(result => result.rows)
      const beforeRoutes = await routes()
      const revision = geoReviewRevision(before.doc, before.parent)
      const candidate = { dayId: day.id, owner, slug, revision, geo, audience: 'family' }
      const packet = path.join(directory, label)
      await mkdir(packet, { mode: 0o700 })
      await writeFile(path.join(packet, 'candidate.json'), JSON.stringify(candidate))
      let backup: unknown = before
      if (scoped) {
        const unscopedReq = await readerReq()
        assert(await initTransaction(unscopedReq))
        try {
          await assert.rejects(captureMemoryGeoBeforeImage(unscopedReq, day.id, owner, slug))
        } finally {
          await reader.db.rollbackTransaction(unscopedReq.transactionID)
        }
        const req = await readerReq()
        assert(await initTransaction(req))
        const txId = await req.transactionID
        assert(txId != null)
        try {
          const tx = reader.db.sessions[txId]?.db as Pick<typeof reader.db.drizzle, 'execute'>
          await tx.execute(sql`set transaction isolation level repeatable read, read only`)
          const captured = await captureMemoryGeoBeforeImage(req, day.id, owner, slug)
          assert.equal(captured.revision, revision)
          assert(!JSON.stringify(captured).includes('Keep'))
          assert(!JSON.stringify(captured).includes('unchanged'))
          backup = label === 'scoped-drift' ? { ...captured, geo: { present: true, value: geo } } : captured
        } finally {
          await reader.db.rollbackTransaction(txId)
        }
      }
      await writeFile(path.join(packet, 'before.json'), JSON.stringify(backup))
      const artifact = async (file: string) => ({ path: file, sha256: sha(await readFile(path.join(directory, file))) })
      const stopConditions = ['drift', 'conflict', 'unknown']
      const manifest = {
        version: 1, runId: label, environment: 'disposable', target: 'private-pg17-fixture',
        runtime: { node: process.versions.node, pnpm, bootstrap: { entrypoint: worker, envNames: [] }, schemaPush: 'disabled' },
        scope: { include: [identity], exclude: ['publish', 'overwrite'], expectedEffects: [
          'initialize-one-published-private-memory-moment-geo',
        ], stopConditions, baseline: revision },
        artifacts: { executor: await artifact(worker), sql: [], backup: await artifact(`${label}/before.json`),
          dependencies: await Promise.all(['package.json', 'pnpm-lock.yaml', `${label}/candidate.json`].map(artifact)) },
        approval: { action: 'local', allowed: ['local'], excluded: ['production-content'],
          validFrom: new Date(Date.now() - 1000).toISOString(), validUntil: new Date(Date.now() + 60000).toISOString() },
      }
      const manifestSha256 = manifestHash(manifest)
      const approval = { source: 'synthetic-test', manifestSha256, action: 'local', environment: manifest.environment,
        target: manifest.target, scope: [identity], baseline: revision, stopConditions,
        validFrom: manifest.approval.validFrom, validUntil: manifest.approval.validUntil, revoked: false }
      const approvalBytes = Buffer.from(JSON.stringify(approval))
      await Promise.all([
        writeFile(path.join(packet, 'manifest.json'), JSON.stringify(manifest)),
        writeFile(path.join(packet, 'approval.json'), approvalBytes),
        writeFile(path.join(packet, 'ledger.json'), JSON.stringify({ version: 1, runId: label, manifestSha256, events: [] })),
      ])
      if (label === 'draft-drift') {
        await payload.update({ collection: 'travel-memory-days', id: day.id, data: { title: 'New draft' }, draft: true })
      }
      if (label === 'existing-geo') {
        await payload.update({ collection: 'travel-memory-days', id: day.id, locale: 'zh-TW',
          data: { moments: [{ momentKey: 'target', title: 'Target', geo: { ...geo, name: 'Existing' } } as never,
            { momentKey: 'keep', title: 'Keep' } as never] } })
      }
      if (label === 'existing-base') {
        await payload.update({ collection: 'travel-memories', id: memory.id,
          data: { sourceMetadata: { baseProjection: { atlasGeoV1: { [identity]: geo } } } } })
      }
      const preExecution = await readGeoReviewTarget(await readerReq(), 'memory', day.id, false)
      const run = () => runApprovedMemoryGeo({
        root: directory, directory: packet, expectedManifest: manifestSha256, expectedApproval: sha(approvalBytes),
        signal: AbortSignal.timeout(20000),
        async openVerifiedRequest({ mode }) {
          if (mode === 'readback' && label === 'readback-unknown') throw new Error('Synthetic lost readback')
          return mode === 'write' ? writerReq() : readerReq()
        },
      })
      const update = payload.update
      if (label === 'base-failure') {
        payload.update = ((...args: Parameters<typeof update>) => {
          if (args[0].collection === 'travel-memories') throw new Error('Synthetic Base write failure')
          return update.apply(payload, args)
        }) as typeof payload.update
      }
      const receipt = await run().finally(() => { payload.update = update })
      if (label === 'verified' || label === 'readback-unknown') {
        assert.deepEqual(await routes(), beforeRoutes, 'the existing route row is untouched')
        assert.equal(receipt.status, label === 'verified' ? 'PASS' : 'UNKNOWN')
        assert.equal(receipt.rollbackConfirmed, label === 'verified')
        assert.equal(receipt.commitState, label === 'verified' ? 'COMMITTED' : 'SENT_UNKNOWN')
        const { doc, parent } = await readGeoReviewTarget(await readerReq(), 'memory', day.id, false)
        assert.equal(doc._status, 'published')
        assert.equal(parent?.isPrivate, true)
        const rows = (doc.moments as Array<{ geo?: { approval?: { snapshot?: string } } }>)
        assert(!rows[0]?.geo?.approval?.snapshot)
        assert.deepEqual(rows[1], (before.doc.moments as unknown[])[1])
        await assert.rejects(run, /already started|EEXIST/)
      } else {
        assert.equal(receipt.status, label === 'base-failure' ? 'UNKNOWN' : 'BLOCK')
        assert.equal(receipt.commitState, label === 'base-failure' ? 'SENT_UNKNOWN' : 'NOT_SENT')
        assert.deepEqual(await readGeoReviewTarget(await readerReq(), 'memory', day.id, false), preExecution)
      }
    }
    console.log(JSON.stringify({ status: 'PASS', checks, replay: 'BLOCK', rollback: 'CONFIRMED', productionConnections: 0 }))
  } finally {
    const readerPool = reader.db.pool
    await reader.destroy()
    if (!readerPool.ending) await readerPool.end()
  }
}
try {
  if(replay) {
    const args=JSON.parse(await readFile('/dev/stdin','utf8'))
    console.log(JSON.stringify(await request(args.dayId,{action:'adopt',candidateId:args.candidateId})))
  } else if (process.argv[2] === 'published-scoped') await exercisePublished(true)
  else if (process.argv[2] === 'published') await exercisePublished()
  else await exercise()
} finally {
  const dbPool=payload.db.pool
  await payload.destroy()
  if(!dbPool.ending) await dbPool.end()
  await observer.end()
}
