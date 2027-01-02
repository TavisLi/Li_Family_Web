import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import config from '../../next.config.mjs'

test('Payload API responses cannot be shared across users', async () => {
  const policies = await config.headers()
  const api = policies.at(-1)
  assert.equal(api.source, '/api/:path((?!og-default/?$).*)', 'API policy must follow Payload catch-all Vary rule')
  const require = createRequire(import.meta.url)
  const { pathToRegexp } = require('next/dist/compiled/path-to-regexp')
  const matcher = pathToRegexp(api.source)
  for (const route of ['/api/media/2', '/api/travel-memory-days', '/api/wrapped-snapshots', '/api/graphql', '/api/users/login', '/api/family-media/2/original', '/api/og-default-extra', '/api/og-default/private']) {
    assert(matcher.test(route), `must protect ${route}`)
  }
  for (const route of ['/api/og-default', '/api/og-default/', '/brand/example.png', '/travel/example']) {
    assert.equal(matcher.test(route), false, `must preserve cache policy of ${route}`)
  }
  const headers = new Headers(api.headers.map(({ key, value }) => [key, value]))
  assert.equal(headers.get('cache-control'), 'private, no-store')
  const vary = new Set(headers.get('vary').toLowerCase().split(',').map(value => value.trim()))
  assert.deepEqual(vary, new Set(['sec-ch-prefers-color-scheme', 'cookie', 'authorization']))
  assert.equal(policies.some(({ source, headers }) => source === '/:path*' && headers.some(({ key }) => key.toLowerCase() === 'cache-control')), false, 'do not disable caching for assets and pages globally')
})
