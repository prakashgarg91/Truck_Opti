import { describe, expect, it } from 'vitest'
import { CITY_COORDINATES, type RoadMatrix } from './distance'
import { orderStops } from './orderStops'

// Road matrices here are hand-made. They stand in for what a routing server would return.
// Node 0 is the start. Node k is the k-th located destination in typed order.

const CITIES = Object.keys(CITY_COORDINATES).filter((c) => c !== 'mumbai')

/** Builds a matrix whose hours are km / 50. `km` is row-major over nodes. */
function matrixFrom(km: number[][]): RoadMatrix {
  return { km, hours: km.map((row) => row.map((v) => v / 50)) }
}

/** Mulberry32, fixed seeds, so property checks reproduce. */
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

/** Cost in km of visiting `order` (indices into the located stops) from node 0, using the matrix. */
function costOf(km: readonly (readonly number[])[], order: readonly number[], returnToStart: boolean): number {
  const nodes = order.map((i) => i + 1)
  let total = 0
  let prev = 0
  for (const node of nodes) {
    total += km[prev][node]
    prev = node
  }
  if (returnToStart) total += km[prev][0]
  return total
}

describe('orderStops with a road matrix', () => {
  // Typed order is Pune, Delhi. Road distances make Delhi the nearer first stop, then Pune.
  // The straight-line estimate keeps the typed order, because Mumbai to Pune is short.
  const road = matrixFrom([
    [0, 1000, 100], // Mumbai -> Pune 1000 km by road, Mumbai -> Delhi 100 km by road
    [1000, 0, 50],
    [100, 50, 0],
  ])

  it('orders by the road matrix when the road order differs from the straight-line order', () => {
    const straight = orderStops({ start: 'Mumbai', destinations: ['Pune', 'Delhi'] })
    expect(straight.order).toEqual([0, 1])

    const byRoad = orderStops({ start: 'Mumbai', destinations: ['Pune', 'Delhi'], road })
    expect(byRoad.order).toEqual([1, 0])
    expect(byRoad.method).toBe('exact')
    expect(byRoad.typedKm).toBe(1050)
    expect(byRoad.optimisedKm).toBe(150)
    expect(byRoad.savedKm).toBe(900)
  })

  it('takes estimated hours from the matrix, not from km divided by the average speed', () => {
    const r = orderStops({ start: 'Mumbai', destinations: ['Pune', 'Delhi'], road })
    // Delhi then Pune: 100 km (2 h) then 50 km (1 h).
    expect(r.estimatedHours).toBeCloseTo(3, 9)
  })

  it('honours the return leg in both km and hours', () => {
    const r = orderStops({ start: 'Mumbai', destinations: ['Pune', 'Delhi'], road, returnToStart: true })
    // Delhi, Pune, back to Mumbai: 100 + 50 + 1000 km.
    expect(r.optimisedKm).toBe(1150)
    expect(r.estimatedHours).toBeCloseTo((2 + 1 + 20), 9)
  })

  it('maps matrix nodes past unlocated and blank names correctly', () => {
    const r = orderStops({
      start: 'Mumbai',
      destinations: ['Pune', 'Atlantis', '   ', 'Delhi'],
      road,
    })
    expect(r.order).toEqual([3, 0])
    expect(r.unlocated).toEqual([1])
  })

  it('rejects a matrix that does not cover the start and the located stops', () => {
    expect(() =>
      orderStops({ start: 'Mumbai', destinations: ['Pune', 'Delhi'], road: matrixFrom([[0, 1], [1, 0]]) })
    ).toThrow(/3 x 3/)
  })

  it('ignores the matrix when the start cannot be located', () => {
    const r = orderStops({ start: 'Atlantis', destinations: ['Pune', 'Delhi'], road })
    expect(r.startLocated).toBe(false)
    expect(r.order).toEqual([])
  })

  it('uses the directed matrix exactly for one-way roads (exact search, 7 stops)', () => {
    const next = rng(4242)
    const names = CITIES.slice(0, 7)
    const n = names.length
    const km = Array.from({ length: n + 1 }, (_, a) =>
      Array.from({ length: n + 1 }, (_, b) => (a === b ? 0 : 10 + Math.floor(next() * 500)))
    )
    const matrix = matrixFrom(km)

    const r = orderStops({ start: 'Mumbai', destinations: names, road: matrix })
    expect(r.method).toBe('exact')

    // Brute force over all orders with the same directed costs.
    const permute = (items: number[]): number[][] =>
      items.length <= 1
        ? [items]
        : items.flatMap((item, i) =>
            permute([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest])
          )
    const best = Math.min(...permute(names.map((_, i) => i)).map((o) => costOf(km, o, false)))
    expect(r.optimisedKm).toBeCloseTo(best, 9)
    expect(costOf(km, r.order, false)).toBeCloseTo(r.optimisedKm, 9)
  })

  it('keeps the directed 2-opt honest for more than 8 stops: a permutation, never worse than typed', () => {
    const next = rng(9001)
    const names = CITIES.slice(0, 12)
    const n = names.length
    const km = Array.from({ length: n + 1 }, (_, a) =>
      Array.from({ length: n + 1 }, (_, b) => (a === b ? 0 : 10 + Math.floor(next() * 500)))
    )

    const r = orderStops({ start: 'Mumbai', destinations: names, road: matrixFrom(km), returnToStart: true })

    expect(r.method === 'heuristic' || r.method === 'typed-order').toBe(true)
    expect([...r.order].sort((a, b) => a - b)).toEqual(names.map((_, i) => i))
    expect(r.optimisedKm).toBeLessThanOrEqual(r.typedKm + 1e-9)
    expect(costOf(km, r.order, true)).toBeCloseTo(r.optimisedKm, 6)
  })

  it('the no-matrix path is unchanged: the same stops with no road argument give the straight-line result', () => {
    const a = orderStops({ start: 'Mumbai', destinations: ['Pune', 'Delhi', 'Jaipur'] })
    const b = orderStops({ start: 'Mumbai', destinations: ['Pune', 'Delhi', 'Jaipur'], road: undefined })
    expect(b).toEqual(a)
  })
})
