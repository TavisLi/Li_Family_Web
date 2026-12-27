import assert from 'node:assert/strict'
import test from 'node:test'
import { clusterGalleryScreenPoints } from './gallery-marker-clusters'

test('near points cluster without conflating identity; distant points stay separate', () => {
  assert.deepEqual(clusterGalleryScreenPoints([
    { value: 'A', x: 10, y: 10 }, { value: 'B', x: 30, y: 20 },
    { value: 'C', x: 110, y: 110 },
  ]), [['A', 'B'], ['C']])
})
test('when projected positions separate at the next zoom, markers separate', () => {
  assert.deepEqual(clusterGalleryScreenPoints([
    { value: 'A', x: 10, y: 10 }, { value: 'B', x: 58, y: 10 },
  ]), [['A'], ['B']])
})
test('rechecks collisions after a cluster center moves', () => {
  const points = [{value: 'A', x: 0, y: 0}, {value: 'B', x: 42, y: 0}, {value: 'C', x: 65, y: 0}]
  // A+B center is 21; that still overlaps C.
  assert.deepEqual(clusterGalleryScreenPoints(points), [['A', 'B', 'C']])
})
