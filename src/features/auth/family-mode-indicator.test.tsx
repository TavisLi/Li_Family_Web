import assert from 'node:assert/strict'
import test, { mock } from 'node:test'
import React, { createElement } from 'react'
import { Window } from 'happy-dom'
import type { FamilySession } from '@/lib/data/auth-session'

Object.defineProperty(globalThis, 'React', { value: React, configurable: true })
const dom = new Window({ url: 'http://localhost/travel/synthetic' })
Object.defineProperty(globalThis, 'window', { value: dom, configurable: true })
Object.defineProperty(globalThis, 'document', { value: dom.document, configurable: true })
Object.defineProperty(globalThis, 'navigator', { value: dom.navigator, configurable: true })
Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true })
mock.module('next/navigation', { exports: { usePathname: () => '/travel/synthetic', useRouter: () => ({ replace() {}, refresh() {} }) } })
const { act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { FamilyModeIndicator } = await import('./family-mode-indicator')

test('only a successful logout replaces the complete browser document and permits retry on failure', async t => {
  const replacements: string[] = []
  const calls: Array<{ url: string; method?: string; credentials?: RequestCredentials }> = []
  let result: 'http-fail' | 'network-fail' | 'success' = 'http-fail'
  const originalFetch = globalThis.fetch
  const originalReplace = dom.location.replace
  Object.defineProperty(dom.location, 'replace', { configurable: true, value: (url: string) => { replacements.push(url) } })
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method, credentials: init?.credentials })
    if (result === 'network-fail') throw new Error('synthetic network failure')
    return new Response(null, { status: result === 'success' ? 204 : 500 })
  }) as typeof fetch
  const session = {
    isFamilyMode: true,
    user: { id: 1 },
    displayName: '合成家人',
    familyRole: 'family',
  } as unknown as FamilySession
  const container = dom.document.createElement('div')
  dom.document.body.appendChild(container)
  const root = createRoot(container as unknown as HTMLElement)
  t.after(async () => {
    await act(async () => root.unmount())
    container.remove()
    globalThis.fetch = originalFetch
    Object.defineProperty(dom.location, 'replace', { configurable: true, value: originalReplace })
  })
  await act(async () => root.render(createElement(FamilyModeIndicator, { session })))
  const button = container.querySelector('button')
  assert.ok(button)
  await act(async () => button.click())
  assert.deepEqual(replacements, [])
  assert.match(container.querySelector('[role="alert"]')?.textContent ?? '', /無法確認登出成功/)
  assert.equal(button.disabled, false)

  result = 'network-fail'
  await act(async () => button.click())
  assert.deepEqual(replacements, [])
  assert.match(container.querySelector('[role="alert"]')?.textContent ?? '', /無法確認登出成功/)
  assert.equal(button.disabled, false)

  result = 'success'
  await act(async () => button.click())
  assert.deepEqual(replacements, ['/'])
  assert.equal(container.querySelector('[role="alert"]'), null)
  assert.equal(button.disabled, true)
  assert.deepEqual(calls, Array.from({ length: 3 }, () => ({
    url: '/api/users/logout', method: 'POST', credentials: 'include',
  })))
})
