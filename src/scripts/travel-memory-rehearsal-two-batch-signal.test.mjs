import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import test from 'node:test'

test('SIGTERM reaps the fixture worker and removes its scratch directory', {timeout:30000}, async () => {
  const scratchNames = async () => new Set((await readdir('/tmp')).filter(name => name.startsWith('memory-rehearsal.')))
  const before = await scratchNames()
  const child = spawn('/bin/sh', ['src/scripts/travel-memory-rehearsal-two-batch-fixture.sh'], {
    env: {...process.env, PATH:process.env.PATH}, stdio:'inherit',
  })
  let scratch, worker
  try {
    for (let i=0;i<150;i++) {
      await new Promise(resolve=>setTimeout(resolve,100))
      scratch=[...await scratchNames()].find(name=>!before.has(name))
      try {
        const ids=execFileSync('pgrep',['-P',String(child.pid)],{encoding:'utf8'}).trim().split('\n')
        for (const id of ids) {
          const name=execFileSync('ps',['-p',id,'-o','args='],{encoding:'utf8'})
          if (name.includes('node')) worker=Number(id)
        }
      } catch {}
      if (scratch && worker) break
    }
    assert(scratch && worker,'fixture worker did not start')
    child.kill('SIGTERM')
    const exit=await new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal})))
    assert.equal(exit.code,143)
    assert(!(await scratchNames()).has(scratch),'scratch directory remains')
    assert.throws(()=>process.kill(worker,0),{code:'ESRCH'})
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
  }
})
