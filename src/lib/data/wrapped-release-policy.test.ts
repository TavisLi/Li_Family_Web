import assert from 'node:assert/strict'
import { isWrappedAvailable } from './phase-7-domain'
import { isWrappedFamilyActor, releasedWrappedWhere, readWrappedSnapshots, projectWrappedHero } from './wrapped-release-policy'
import { WrappedSnapshots } from '../../payload/collections/WrappedSnapshots'

const now = new Date('2027-01-02T10:00:00.000Z')
const family = { collection: 'users', role: 'family' }
const admin = { collection: 'users', role: 'admin' }
const outsider = { collection: 'other', role: 'admin' }
const published = {year:2026,status:'published' as const,publishedAt:'2027-01-02T10:00:00Z'}
assert.equal(isWrappedFamilyActor(null),false)
assert.equal(isWrappedFamilyActor(outsider),false)
assert.equal(isWrappedFamilyActor(family),true)
assert.equal(isWrappedFamilyActor(admin),true)
assert.deepEqual(readWrappedSnapshots(null,now),false)
assert.deepEqual(readWrappedSnapshots(outsider,now),false)
assert.deepEqual(readWrappedSnapshots(admin,now),true)
assert.deepEqual(readWrappedSnapshots(family,now),releasedWrappedWhere(now))
assert.equal(typeof WrappedSnapshots.access?.read,'function')
assert.deepEqual(await WrappedSnapshots.access!.read!({req:{user:null}} as never),false)
assert.deepEqual(await WrappedSnapshots.access!.read!({req:{user:outsider}} as never),false)
assert.equal(await WrappedSnapshots.access!.read!({req:{user:admin}} as never),true)
assert.equal(isWrappedAvailable({currentDate:now,snapshot:published}),true)
assert.equal(isWrappedAvailable({currentDate:new Date('2027-01-02T09:59:59Z'),snapshot:published}),false)
assert.equal(isWrappedAvailable({currentDate:new Date('2028-01-03'),snapshot:published}),true)
assert.equal(isWrappedAvailable({currentDate:now,snapshot:{...published,status:'draft'}}),false)
assert.equal(isWrappedAvailable({currentDate:now,snapshot:{...published,publishedAt:null}}),false)
assert.equal(isWrappedAvailable({currentDate:now,snapshot:{...published,publishedAt:'invalid'}}),false)
const hero = {id:1,type:'photo' as const,altText:'SYNTH_PUBLIC',createdAt:'',updatedAt:'',url:'/api/media/file/synthetic.jpg'}
assert.equal(projectWrappedHero(1),null)
assert.equal(projectWrappedHero({...hero,familyAssetKey:'a'.repeat(64)}),null)
assert.equal(projectWrappedHero({...hero,url:'/api/family-media/1/original'}),null)
assert.equal(projectWrappedHero({...hero,url:null}),null)
assert.equal(projectWrappedHero({...hero,sourcePath:'SYNTH_SOURCE'})?.altText,'SYNTH_PUBLIC')
assert.equal(projectWrappedHero({...hero,sourcePath:'SYNTH_SOURCE'})?.sourcePath,undefined)
const afterRead = WrappedSnapshots.hooks?.afterRead?.[0]
assert(afterRead)
const privateReport = {id: 1, heroMedia: {...hero,familyAssetKey:'b'.repeat(64)}}
const failedLookup = {find: async () => { throw new Error('synthetic unavailable media') }}
assert.deepEqual(await afterRead({doc:privateReport,req:{user:family,payload:failedLookup},overrideAccess:false} as never), {id:1,heroMedia:null})
assert.deepEqual(await afterRead({doc:privateReport,req:{user:admin,payload:failedLookup},overrideAccess:false} as never), privateReport)
assert.equal(projectWrappedHero({...hero,url:null,sizes:{large:{url:'/api/family-media/1/large'}}}),null)
console.log('PASS #257 family release policy unit contract')
