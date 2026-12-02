import assert from 'node:assert/strict'
import test from 'node:test'
import { observeFamilyPhotoBeforeImageStage } from './travel-memory-family-photo-production-context.mjs'

test('prewrite failure records only the failed stage and sanitized reason', async () => {
  const controller = new AbortController()
  for (const [stage, error, reason] of [
    ['r2-observation', Object.assign(new Error('private key'), { code: 'ETIMEDOUT' }), 'TIMEOUT'],
    ['media-observation', new assert.AssertionError({ message: 'private row' }), 'CHECK_FAILED'],
    ['save-evidence', new Error('private path'), 'UNAVAILABLE'],
  ]) {
    await assert.rejects(observeFamilyPhotoBeforeImageStage(stage, controller.signal, async () => { throw error }),
      actual => {
        assert.deepEqual(actual.beforeImageFailure, { stage, reason })
        assert(!JSON.stringify(actual.beforeImageFailure).includes('private'))
        return true
      })
  }
  controller.abort()
  await assert.rejects(observeFamilyPhotoBeforeImageStage('r2-observation', controller.signal, async () => { throw new Error() }),
    actual => actual.beforeImageFailure.reason === 'RUN_ABORTED')
})
