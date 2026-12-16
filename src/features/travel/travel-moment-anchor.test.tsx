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
  const replace = window.history.replaceState.bind(window.history)
  let writes = 0
  window.history.replaceState = (...args) => { writes++; return replace(...args) }
  let root = await mount()
  assert.equal(anchors, 1, 'new anchor navigation scrolls')
  for (let i = 0; i < 500; i++) {
    position = i
    window.dispatchEvent(new window.Event('scroll'))
  }
  assert.equal(writes, 1, 'continuous scrolling does not write history')
  position = 1400
  window.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  await act(async () => root.unmount())
  window.history.replaceState = replace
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


test('a rejected history marker does not throw or override browser restoration', async () => {
  window.history.replaceState({}, '', '/day-03#moment-limited')
  const target = document.createElement('section')
  target.id = 'moment-limited'
  let anchors = 0
  target.scrollIntoView = () => { anchors++ }
  document.body.append(target)
  const container = document.createElement('div')
  document.body.append(container)
  const replace = window.history.replaceState.bind(window.history)
  window.history.replaceState = () => { throw new DOMException('rate limited', 'SecurityError') }
  const root = createRoot(container as unknown as HTMLElement)
  await act(async () => root.render(<TravelMomentAnchor />))
  for (let i = 0; i < 200; i++) window.dispatchEvent(new window.Event('scroll'))
  assert.equal(anchors, 1)
  assert.deepEqual(window.history.state, {})
  await act(async () => root.unmount())
  window.history.replaceState = replace
  target.remove()
  container.remove()
})

test('a history marker without an in-memory position leaves restoration to the browser', async () => {
  window.history.replaceState({ travelMomentAnchor: { entry: '/day-04#moment-reload', key: 'expired' } }, '', '/day-04#moment-reload')
  const target = document.createElement('section')
  target.id = 'moment-reload'
  let anchors = 0
  let restores = 0
  target.scrollIntoView = () => { anchors++ }
  window.scrollTo = () => { restores++ }
  document.body.append(target)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container as unknown as HTMLElement)
  await act(async () => root.render(<TravelMomentAnchor />))
  assert.equal(anchors, 0)
  assert.equal(restores, 0)
  await act(async () => root.unmount())
  target.remove()
  container.remove()
})
