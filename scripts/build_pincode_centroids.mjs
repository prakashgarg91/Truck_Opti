#!/usr/bin/env node
/**
 * Builds frontend/src/lib/routeOptimizer/pincodeCentroids.json from the GeoNames postal code file
 * for India (IN.txt), so the route planner can place a stop by its 6-digit PIN code.
 *
 * Source: GeoNames postal codes, https://download.geonames.org/export/zip/IN.zip
 * Licence: Creative Commons Attribution 4.0 (https://creativecommons.org/licenses/by/4.0/).
 * The credit line is kept in the JSON file and shown on the Routes page.
 *
 * Rules (a wrong point is worse than no point, because it silently skews a route):
 *   - Only rows with GeoNames accuracy 3 or more are used. Accuracy 1 rows are district-level
 *     estimates; spot checks in Delhi NCR found them 20 to 70 km off (Noida 201301, Sahibabad
 *     201010, Faridabad 121001), so a PIN code with only such rows is left out and the planner
 *     reports it as not located.
 *   - A PIN code's point starts as the median latitude and median longitude of its post offices.
 *     Offices more than SPREAD_LIMIT_KM from it are treated as misplaced and dropped, and the point
 *     is the median of the rest. When fewer than half the offices remain, the PIN code is left out.
 *   - A point outside India's bounding box is left out.
 *   - Coordinates are stored in thousandths of a degree (about 100 m).
 *
 * Usage: node scripts/build_pincode_centroids.mjs <path to IN.txt> [YYYY-MM-DD fetched]
 */

import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const OUT = join(resolve(here, '..'), 'frontend', 'src', 'lib', 'routeOptimizer', 'pincodeCentroids.json')

export const MIN_ACCURACY = 3
export const SPREAD_LIMIT_KM = 25
const INDIA_BOX = { minLat: 6, maxLat: 37.5, minLng: 68, maxLng: 97.5 }

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function haversineKm(a, b) {
  const rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad
  const dLng = (b.lng - a.lng) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2
  return 2 * 6371 * Math.asin(Math.sqrt(h))
}

/** Returns { rows: [[pin, latMilli, lngMilli], ...] sorted by pin, stats }. */
export function buildCentroids(text) {
  const byPin = new Map()
  const allPins = new Set()
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    const cols = line.split('\t')
    if (cols[0] !== 'IN' || !/^[1-9][0-9]{5}$/.test(cols[1])) continue
    allPins.add(cols[1])
    const lat = Number(cols[9])
    const lng = Number(cols[10])
    const accuracy = Number(cols[11])
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !(accuracy >= MIN_ACCURACY)) continue
    if (!byPin.has(cols[1])) byPin.set(cols[1], [])
    byPin.get(cols[1]).push({ lat, lng })
  }

  const rows = []
  let spread = 0
  let outside = 0
  for (const [pin, points] of byPin) {
    const first = { lat: median(points.map((p) => p.lat)), lng: median(points.map((p) => p.lng)) }
    const inliers = points.filter((p) => haversineKm(p, first) <= SPREAD_LIMIT_KM)
    if (inliers.length * 2 < points.length) {
      spread++
      continue
    }
    const centre = { lat: median(inliers.map((p) => p.lat)), lng: median(inliers.map((p) => p.lng)) }
    if (centre.lat < INDIA_BOX.minLat || centre.lat > INDIA_BOX.maxLat || centre.lng < INDIA_BOX.minLng || centre.lng > INDIA_BOX.maxLng) {
      outside++
      continue
    }
    rows.push([Number(pin), Math.round(centre.lat * 1000), Math.round(centre.lng * 1000)])
  }
  rows.sort((a, b) => a[0] - b[0])
  return {
    rows,
    stats: { pinsInSource: allPins.size, kept: rows.length, lowAccuracyOnly: allPins.size - byPin.size, spread, outside },
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const input = process.argv[2]
  if (!input) {
    console.error('Usage: node scripts/build_pincode_centroids.mjs <path to IN.txt> [YYYY-MM-DD fetched]')
    process.exit(1)
  }
  const raw = readFileSync(input)
  const { rows, stats } = buildCentroids(raw.toString('utf8'))
  const doc = {
    credit: 'PIN code locations: GeoNames (geonames.org), CC BY 4.0',
    source: 'https://download.geonames.org/export/zip/IN.zip',
    licence: 'https://creativecommons.org/licenses/by/4.0/',
    fetched: process.argv[3] ?? null,
    sourceSha256: createHash('sha256').update(raw).digest('hex'),
    rules: `accuracy >= ${MIN_ACCURACY}; median of post offices within ${SPREAD_LIMIT_KM} km of the first median; dropped when under half remain`,
    units: 'thousandths of a degree',
    stats,
    // Flat [pin, lat, lng, pin, lat, lng, ...] keeps the file small.
    data: rows.flat(),
  }
  writeFileSync(OUT, JSON.stringify(doc) + '\n')
  console.log(`wrote ${OUT}: ${JSON.stringify(stats)}`)
}
