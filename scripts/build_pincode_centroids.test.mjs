// Rules of the PIN code table builder (scripts/build_pincode_centroids.mjs).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildCentroids } from './build_pincode_centroids.mjs'

const row = (pin, lat, lng, acc) => ['IN', pin, 'Office', 'State', '01', 'District', '1', '', '', String(lat), String(lng), String(acc)].join('\t')

test('keeps accuracy 3 and 4 rows and leaves out PIN codes with only district estimates', () => {
  const { rows, stats } = buildCentroids([row('110001', 28.6369, 77.2183, 3), row('201301', 28.5569, 77.528, 1)].join('\n'))
  assert.deepEqual(rows, [[110001, 28637, 77218]])
  assert.equal(stats.lowAccuracyOnly, 1)
})

test('a misplaced office is dropped and the point is the median of the rest', () => {
  const text = [
    row('560001', 12.9914, 77.5944, 3),
    row('560001', 12.9914, 77.5944, 3),
    row('560001', 12.9920, 77.5950, 3),
    row('560001', 13.2257, 77.575, 4), // about 26 km north
  ].join('\n')
  assert.deepEqual(buildCentroids(text).rows, [[560001, 12991, 77594]])
})

test('a PIN code whose offices disagree is left out, never averaged', () => {
  const text = [row('123456', 28.0, 77.0, 3), row('123456', 29.0, 78.0, 3)].join('\n')
  const { rows, stats } = buildCentroids(text)
  assert.deepEqual(rows, [])
  assert.equal(stats.spread, 1)
})

test('rows are sorted, and points outside India or malformed PIN codes are ignored', () => {
  const text = [row('600001', 13.091, 80.283, 4), row('110001', 28.6369, 77.2183, 3), row('012345', 28, 77, 3), row('999999', 51.5, -0.1, 3)].join('\n')
  const { rows, stats } = buildCentroids(text)
  assert.deepEqual(rows.map((r) => r[0]), [110001, 600001])
  assert.equal(stats.outside, 1)
})
