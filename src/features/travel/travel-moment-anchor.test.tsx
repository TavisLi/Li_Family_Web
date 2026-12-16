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

test('anchor, scroll, next day, back restores the reading position', async () => {
  window.history.replaceState({}, '', '/day-01#moment-first')
  const target = document.createElement('section')
  target.id = 'moment-first'
  let anchors = 0
  target.scrollIntoView = () => { anchors++ }
  document.body.append(target)
  const container = document.createElement('div')
  document.body.append(container)
  const frames = new Map<number, FrameRequestCallback>()
  let nextFrame = 0
  Object.defineProperty(window, 'requestAnimationFrame', { configurable: true, value: (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame } })
  Object.defineProperty(window, 'cancelAnimationFrame', { configurable: true, value: (id: number) => { frames.delete(id) } })
  let position = 0
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => position })
  window.scrollTo = (_x, y) => { position = Number(y) }
  const mount = async () => {
    const root = createRoot(container as unknown as HTMLElement)
    await act(async () => root.render(<TravelMomentAnchor />))
    return root
  }
  let root = await mount()
  assert.equal(anchors, 1, 'new anchor navigation scrolls')
  position = 1400
  window.dispatchEvent(new window.Event('scroll'))
  await act(async () => root.unmount())
  window.history.pushState({}, '', '/day-02')
  position = 0
  const back = new Promise<void>(resolve => window.addEventListener('popstate', () => resolve(), { once: true }))
  window.history.back()
  await back
  root = await mount()
  assert.equal(anchors, 1, 'history return does not reapply the anchor')
  for (let i = 0; i < 2; i++) {
    const callbacks = [...frames.values()]
    frames.clear()
    callbacks.forEach(callback => callback(0))
  }
  assert.equal(position, 1400, 'history return restores the reading position')
  await act(async () => root.unmount())
  window.history.pushState({}, '', '/day-01#moment-first')
  root = await mount()
  assert.equal(anchors, 2, 'a fresh navigation to the same anchor scrolls')
  await act(async () => root.unmount())
  target.remove()
  container.remove()
})
