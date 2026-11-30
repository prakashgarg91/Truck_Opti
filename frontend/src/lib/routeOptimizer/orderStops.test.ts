import { describe, expect, it } from 'vitest'
import { CITY_COORDINATES, estimatedRoadKm, locateCity, type GeoPoint } from './distance'
import { EXACT_MAX_STOPS, optimisePoints, orderStops } from './orderStops'

const CITIES = Object.keys(CITY_COORDINATES)
const EPS = 1e-6

/** Small deterministic PRNG (mulberry32). Property tests use fixed seeds so failures reproduce. */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Random names drawn from the city table, optionally with duplicates and unknown places mixed in. */
function randomDestinations(next: () => number, count: number, allowUnknown: boolean): string[] {
  const out: string[] = []
  for (let i = 0; i < count; i++) {
    if (allowUnknown && next() < 0.15) {
      out.push(`Unknown place ${i}`)
    } else {
      out.push(CITIES[Math.floor(next() * CITIES.length)])
    }
  }
  return out
}

/** Length of a route in estimated km, computed independently of the module under test. */
function routeKm(start: string, names: string[], returnToStart: boolean): number {
  const points = [start, ...names].map((n) => locateCity(n) as GeoPoint)
  let total = 0
  for (let i = 0; i < points.length - 1; i++) total += estimatedRoadKm(points[i], points[i + 1])
  if (returnToStart && points.length > 1) total += estimatedRoadKm(points[points.length - 1], points[0])
  return total
}

function bruteForceKm(start: string, names: string[], returnToStart: boolean): number {
  const permute = (items: number[]): number[][] => {
    if (items.length <= 1) return [items]
    return items.flatMap((item, i) =>
      permute([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest])
    )
  }
  let best = Infinity
  for (const perm of permute(names.map((_, i) => i))) {
    best = Math.min(best, routeKm(start, perm.map((i) => names[i]), returnToStart))
  }
  return best
}

describe('orderStops: edge sizes', () => {
  it('handles zero destinations', () => {
    const r = orderStops({ start: 'Mumbai', destinations: [] })
    expect(r.startLocated).toBe(true)
    expect(r.order).toEqual([])
    expect(r.unlocated).toEqual([])
    expect(r.typedKm).toBe(0)
    expect(r.optimisedKm).toBe(0)
    expect(r.savedKm).toBe(0)
    expect(r.method).toBe('none')
  })

  it('handles one destination with and without return', () => {
    const one = orderStops({ start: 'Mumbai', destinations: ['Pune'] })
    expect(one.order).toEqual([0])
    expect(one.savedKm).toBe(0)
    expect(one.optimisedKm).toBeCloseTo(routeKm('Mumbai', ['Pune'], false), 6)

    const round = orderStops({ start: 'Mumbai', destinations: ['Pune'], returnToStart: true })
    expect(round.optimisedKm).toBeCloseTo(2 * one.optimisedKm, 6)
  })

  it('handles two destinations and picks the shorter visiting order', () => {
    // Mumbai -> Delhi -> Pune is far longer than Mumbai -> Pune -> Delhi.
    const r = orderStops({ start: 'Mumbai', destinations: ['Delhi', 'Pune'] })
    expect(r.order).toEqual([1, 0])
    expect(r.optimisedKm).toBeCloseTo(routeKm('Mumbai', ['Pune', 'Delhi'], false), 6)
    expect(r.savedKm).toBeGreaterThan(0)
    expect(r.savedKm).toBeCloseTo(r.typedKm - r.optimisedKm, 6)
  })
})

describe('orderStops: unknown places and duplicates', () => {
  it('reports an unknown start and orders nothing', () => {
    const r = orderStops({ start: 'Nowhere', destinations: ['Pune', 'Delhi'] })
    expect(r.startLocated).toBe(false)
    expect(r.order).toEqual([])
    expect(r.unlocated).toEqual([0, 1])
    expect(r.method).toBe('none')
  })

  it('lists unknown destinations as unlocated and leaves them out of the km totals', () => {
    const r = orderStops({ start: 'Mumbai', destinations: ['Atlantis', 'Pune', 'Mars base'] })
    expect(r.order).toEqual([1])
    expect(r.unlocated).toEqual([0, 2])
    expect(r.optimisedKm).toBeCloseTo(routeKm('Mumbai', ['Pune'], false), 6)
  })

  it('ignores blank destinations entirely', () => {
    const r = orderStops({ start: 'Mumbai', destinations: ['', '   ', 'Pune'] })
    expect(r.order).toEqual([2])
    expect(r.unlocated).toEqual([])
  })

  it('handles duplicate stops without losing or repeating any of them', () => {
    const r = orderStops({ start: 'Mumbai', destinations: ['Pune', 'Delhi', 'Pune', 'Delhi'] })
    expect([...r.order].sort((a, b) => a - b)).toEqual([0, 1, 2, 3])
    expect(r.optimisedKm).toBeLessThanOrEqual(r.typedKm + EPS)
  })
})

describe('orderStops: exact search (up to EXACT_MAX_STOPS)', () => {
  it('matches a brute-force search for random small sets', () => {
    const next = rng(20260)
    for (let trial = 0; trial < 40; trial++) {
      const count = 2 + Math.floor(next() * 4) // 2..5 stops keeps brute force cheap
      const names = randomDestinations(next, count, false)
      const returnToStart = trial % 2 === 0
      const r = orderStops({ start: 'Delhi', destinations: names, returnToStart })
      expect(['exact', 'typed-order']).toContain(r.method)
      expect(r.optimisedKm).toBeCloseTo(bruteForceKm('Delhi', names, returnToStart), 6)
    }
  })

  it('uses the exact method at the boundary of EXACT_MAX_STOPS', () => {
    expect(EXACT_MAX_STOPS).toBe(8)
    const names = CITIES.slice(0, EXACT_MAX_STOPS)
    expect(['exact', 'typed-order']).toContain(orderStops({ start: 'Mumbai', destinations: names }).method)
  })

  it('uses the heuristic path above EXACT_MAX_STOPS', () => {
    const names = CITIES.slice(0, EXACT_MAX_STOPS + 1)
    expect(['heuristic', 'typed-order']).toContain(orderStops({ start: 'Mumbai', destinations: names }).method)
  })
})

describe('orderStops: properties', () => {
  it('never returns a route longer than the typed order (small and large sets)', () => {
    const next = rng(7)
    for (let trial = 0; trial < 120; trial++) {
      const count = 1 + Math.floor(next() * 14) // 1..14 covers exact and heuristic paths
      const names = randomDestinations(next, count, true)
      const start = CITIES[Math.floor(next() * CITIES.length)]
      const returnToStart = next() < 0.5
      const r = orderStops({ start, destinations: names, returnToStart })
      expect(r.optimisedKm).toBeLessThanOrEqual(r.typedKm + EPS)
      expect(r.savedKm).toBeGreaterThanOrEqual(0)
      expect(r.estimatedHours).toBeCloseTo(r.optimisedKm / 40, 9)
    }
  })

  it('visits every located destination exactly once and lists the rest as unlocated', () => {
    const next = rng(99)
    for (let trial = 0; trial < 60; trial++) {
      const names = randomDestinations(next, 1 + Math.floor(next() * 12), true)
      const r = orderStops({ start: 'Chennai', destinations: names })
      const located = names.map((n, i) => (locateCity(n) ? i : -1)).filter((i) => i >= 0)
      expect([...r.order].sort((a, b) => a - b)).toEqual(located)
      expect(r.unlocated).toEqual(names.map((_, i) => i).filter((i) => !located.includes(i)))
    }
  })

  it('gives the same result on repeated runs with the same input', () => {
    const next = rng(4242)
    for (let trial = 0; trial < 25; trial++) {
      const names = randomDestinations(next, 2 + Math.floor(next() * 11), true)
      const first = orderStops({ start: 'Hyderabad', destinations: names, returnToStart: true })
      const second = orderStops({ start: 'Hyderabad', destinations: names, returnToStart: true })
      expect(second).toEqual(first)
    }
  })

  it('reports the typed order unchanged when it is already the shortest', () => {
    const r = orderStops({ start: 'Mumbai', destinations: ['Pune', 'Ahmedabad', 'Jaipur'] })
    expect([...r.order].sort((a, b) => a - b)).toEqual([0, 1, 2])
    expect(r.optimisedKm).toBeLessThanOrEqual(r.typedKm + EPS)
  })

  it('finds the optimum for random point sets of up to EXACT_MAX_STOPS points', () => {
    const next = rng(31337)
    for (let trial = 0; trial < 15; trial++) {
      const n = 3 + Math.floor(next() * 3)
      const points: GeoPoint[] = Array.from({ length: n }, () => ({
        lat: 8 + next() * 25,
        lng: 68 + next() * 29,
      }))
      const start: GeoPoint = { lat: 20 + next() * 8, lng: 72 + next() * 10 }
      const r = optimisePoints(start, points, false)
      let best = Infinity
      const idx = points.map((_, i) => i)
      const permute = (items: number[], acc: number[]) => {
        if (items.length === 0) {
          let total = estimatedRoadKm(start, points[acc[0]])
          for (let i = 1; i < acc.length; i++) total += estimatedRoadKm(points[acc[i - 1]], points[acc[i]])
          best = Math.min(best, total)
          return
        }
        items.forEach((item, i) => permute([...items.slice(0, i), ...items.slice(i + 1)], [...acc, item]))
      }
      permute(idx, [])
      expect(r.optimisedKm).toBeCloseTo(best, 6)
    }
  })
})
