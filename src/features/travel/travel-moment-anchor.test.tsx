import assert from 'node:assert/strict'
import { test } from 'node:test'
import React, { act } from 'react'
import { Window } from 'happy-dom'
import { TravelMomentAnchor } from './travel-moment-anchor'

const window = new Window({ url: 'http://localhost/day#moment-test%3Aone' })
Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true })
const { createRoot } = await import('react-dom/client')

test('scrolls only an existing Moment after the day content mounts', async () => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  const calls: string[] = []
  const target = document.createElement('section')
  target.id = 'moment-test:one'
  target.scrollIntoView = () => { calls.push(target.id) }
  document.body.append(target)
  await act(async () => root.render(<TravelMomentAnchor />))
  assert.deepEqual(calls, ['moment-test:one'])
  await act(async () => root.unmount())
  target.remove()
  container.remove()
})

test('ignores missing, unrelated and malformed fragments', async () => {
  const unrelated = document.createElement('section')
  unrelated.id = 'other'
  let calls = 0
  unrelated.scrollIntoView = () => { calls++ }
  document.body.append(unrelated)
  for (const hash of ['#moment-missing', '#other', '#moment-%ZZ', '']) {
    window.location.hash = hash
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container as unknown as HTMLElement)
    await act(async () => root.render(<TravelMomentAnchor />))
    await act(async () => root.unmount())
    container.remove()
  }
  assert.equal(calls, 0)
  unrelated.remove()
})
