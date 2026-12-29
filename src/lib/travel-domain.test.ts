import assert from 'node:assert/strict'

import { classifyTravelPlan, travelCalendarDate } from './travel-domain'

assert.equal(
  classifyTravelPlan('2027-02-08T00:00:00.000Z', new Date('2026-08-01T00:00:00.000Z')),
  'active',
)
assert.equal(
  classifyTravelPlan('2026-07-08T00:00:00.000Z', new Date('2026-08-01T00:00:00.000Z')),
  'archived',
)
assert.equal(
  classifyTravelPlan('2026-08-01T23:59:59.000Z', new Date('2026-08-01T08:00:00.000Z')),
  'active',
)

assert.equal(travelCalendarDate('2029-12-31T16:00:00.000Z'), '2030-01-01')
assert.equal(travelCalendarDate('2030-01-01'), '2030-01-01')
assert.equal(classifyTravelPlan('2029-12-31T16:00:00.000Z', new Date('2030-01-01T15:59:59.000Z')), 'active')
assert.equal(classifyTravelPlan('2029-12-31T16:00:00.000Z', new Date('2030-01-01T16:00:00.000Z')), 'archived')
