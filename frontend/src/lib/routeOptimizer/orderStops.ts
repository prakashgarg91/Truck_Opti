/**
 * Visiting order for a truck's stops, from a fixed start. Pure and deterministic.
 *
 * - Up to EXACT_MAX_STOPS located destinations: every permutation is checked, so the result is optimal.
 * - More stops: nearest-neighbour construction, then 2-opt improvement until no swap helps.
 * - The result is never longer than the typed order. If the heuristic does not beat the typed
 *   order, the typed order is returned (method 'typed-order').
 * - Optional return to start adds the final leg back to the start point.
 *
 * Distances are estimated road kilometres (see distance.ts). Destinations that cannot be located
 * are not visited; their indices are returned in `unlocated` so the caller can decide what to do.
 */

import { estimatedHours, estimatedRoadKm, locateCity } from './distance'
import type { GeoPoint, RoadMatrix } from './distance'

export const EXACT_MAX_STOPS = 8

const EPSILON = 1e-9

/** Square table of km between nodes. Either the straight-line estimate or a road matrix. */
type DistanceTable = readonly (readonly number[])[]

export type OrderMethod = 'exact' | 'heuristic' | 'typed-order'

export interface OrderPointsResult {
  /** Indices into the `points` argument, in visiting order. */
  readonly order: readonly number[]
  readonly typedKm: number
  readonly optimisedKm: number
  readonly method: OrderMethod
}

export interface OrderStopsInput {
  readonly start: string
  /** Destination names in the order the user typed them. Blank names are ignored. */
  readonly destinations: readonly string[]
  readonly returnToStart?: boolean
  /**
   * Optional road matrix over the start and the located destinations (see RoadMatrix). When given,
   * km and hours come from the matrix instead of the straight-line estimate. When omitted, the
   * result is exactly the straight-line estimate.
   */
  readonly road?: RoadMatrix
  /**
   * How a place name becomes a point. Defaults to locateCity (known city names only). The Routes
   * page passes a locator that also reads PIN codes (see pincodes.ts).
   */
  readonly locate?: PlaceLocate
}

/** Turns a place name into a point, or null when it cannot be located. Must not guess. */
export type PlaceLocate = (place: string) => GeoPoint | null

export interface LocatedStops {
  /** Null when the start point cannot be located. */
  readonly startPoint: GeoPoint | null
  /** Indices into the destinations that resolved to a city, in typed order. Blank names are skipped. */
  readonly located: readonly number[]
  /** Indices into the destinations that could not be located. Blank names are skipped. */
  readonly unlocated: readonly number[]
  /** Coordinates of `located`, in the same order. */
  readonly points: readonly GeoPoint[]
}

export interface OrderStopsResult {
  /** False when the start point cannot be located. Nothing is ordered in that case. */
  readonly startLocated: boolean
  /** Indices into `destinations`, in visiting order. Located destinations only. */
  readonly order: readonly number[]
  /** Indices into `destinations` that could not be located. Blank names are never listed. */
  readonly unlocated: readonly number[]
  readonly method: OrderMethod | 'none'
  readonly returnToStart: boolean
  /** Estimated km for the typed order over located destinations (plus return leg when set). */
  readonly typedKm: number
  /** Estimated km for the returned order (plus return leg when set). */
  readonly optimisedKm: number
  /** typedKm minus optimisedKm. Never negative. */
  readonly savedKm: number
  readonly estimatedHours: number
}

/** Distance matrix over node 0 (start) and nodes 1..n (points[i - 1]). */
function distanceMatrix(start: GeoPoint, points: readonly GeoPoint[]): DistanceTable {
  const nodes = [start, ...points]
  return nodes.map((a) => nodes.map((b) => estimatedRoadKm(a, b)))
}

/** Km for a visiting sequence of node indices (1..n). The start (node 0) is implicit at both ends. */
function sequenceKm(dist: DistanceTable, seq: readonly number[], returnToStart: boolean): number {
  if (seq.length === 0) return 0
  let total = dist[0][seq[0]]
  for (let i = 1; i < seq.length; i++) total += dist[seq[i - 1]][seq[i]]
  if (returnToStart) total += dist[seq[seq.length - 1]][0]
  return total
}

/** Exhaustive search over permutations of 1..n in lexicographic order. The typed order comes first, so ties keep it. */
function exactBest(dist: DistanceTable, n: number, returnToStart: boolean): number[] {
  let best = Array.from({ length: n }, (_, i) => i + 1)
  let bestKm = sequenceKm(dist, best, returnToStart)
  const current: number[] = []
  const used = new Array<boolean>(n + 1).fill(false)

  const visit = (depth: number, partialKm: number) => {
    if (partialKm >= bestKm - EPSILON) return
    if (depth === n) {
      const total = returnToStart ? partialKm + dist[current[n - 1]][0] : partialKm
      if (total < bestKm - EPSILON) {
        bestKm = total
        best = current.slice()
      }
      return
    }
    for (let node = 1; node <= n; node++) {
      if (used[node]) continue
      const prev = depth === 0 ? 0 : current[depth - 1]
      used[node] = true
      current.push(node)
      visit(depth + 1, partialKm + dist[prev][node])
      current.pop()
      used[node] = false
    }
  }
  visit(0, 0)
  return best
}

function nearestNeighbour(dist: DistanceTable, n: number): number[] {
  const seq: number[] = []
  const used = new Array<boolean>(n + 1).fill(false)
  let from = 0
  for (let step = 0; step < n; step++) {
    let next = -1
    for (let node = 1; node <= n; node++) {
      if (used[node]) continue
      if (next === -1 || dist[from][node] < dist[from][next]) next = node
    }
    used[next] = true
    seq.push(next)
    from = next
  }
  return seq
}

/**
 * 2-opt for a directed (road) matrix. Reversing a segment changes the cost of the edges inside it
 * when the matrix is not symmetric, so the delta counts the inside edges in both directions.
 * The start (node 0) is never moved. Used only when a road matrix is given.
 */
function twoOptDirected(dist: DistanceTable, seq: number[], returnToStart: boolean): number[] {
  const n = seq.length
  let improved = true
  while (improved) {
    improved = false
    for (let i = 0; i < n - 1; i++) {
      for (let j = i + 1; j < n; j++) {
        const prev = i === 0 ? 0 : seq[i - 1]
        const first = seq[i]
        const last = seq[j]
        const hasNext = j + 1 < n || returnToStart
        const next = j + 1 < n ? seq[j + 1] : 0
        let forward = 0
        let backward = 0
        for (let k = i; k < j; k++) {
          forward += dist[seq[k]][seq[k + 1]]
          backward += dist[seq[k + 1]][seq[k]]
        }
        const removed = dist[prev][first] + forward + (hasNext ? dist[last][next] : 0)
        const added = dist[prev][last] + backward + (hasNext ? dist[first][next] : 0)
        if (added < removed - EPSILON) {
          const reversed = seq.slice(i, j + 1).reverse()
          seq.splice(i, reversed.length, ...reversed)
          improved = true
        }
      }
    }
  }
  return seq
}

/** 2-opt: reverse a segment while that shortens the route. The start (node 0) is never moved. */
function twoOpt(dist: DistanceTable, seq: number[], returnToStart: boolean): number[] {
  const n = seq.length
  let improved = true
  while (improved) {
    improved = false
    for (let i = 0; i < n - 1; i++) {
      for (let j = i + 1; j < n; j++) {
        const prev = i === 0 ? 0 : seq[i - 1]
        const first = seq[i]
        const last = seq[j]
        const hasNext = j + 1 < n || returnToStart
        const next = j + 1 < n ? seq[j + 1] : 0
        const removed = dist[prev][first] + (hasNext ? dist[last][next] : 0)
        const added = dist[prev][last] + (hasNext ? dist[first][next] : 0)
        if (added < removed - EPSILON) {
          const reversed = seq.slice(i, j + 1).reverse()
          seq.splice(i, reversed.length, ...reversed)
          improved = true
        }
      }
    }
  }
  return seq
}

/**
 * Orders already-located points. `points[i]` is visited as node i + 1 in the typed order.
 * Returns indices into `points`. When `road` is given, `road.km` (over start + points) replaces
 * the straight-line estimate for every distance in the search.
 */
export function optimisePoints(
  start: GeoPoint,
  points: readonly GeoPoint[],
  returnToStart = false,
  road?: RoadMatrix
): OrderPointsResult {
  const n = points.length
  const dist: DistanceTable = road ? road.km : distanceMatrix(start, points)
  const typed = Array.from({ length: n }, (_, i) => i + 1)
  const typedKm = sequenceKm(dist, typed, returnToStart)
  const typedResult: OrderPointsResult = {
    order: typed.map((node) => node - 1),
    typedKm,
    optimisedKm: typedKm,
    method: 'typed-order',
  }

  if (n <= 1) return typedResult

  let seq: number[]
  let method: OrderMethod
  if (n <= EXACT_MAX_STOPS) {
    seq = exactBest(dist, n, returnToStart)
    method = 'exact'
  } else {
    const start0 = nearestNeighbour(dist, n)
    seq = road ? twoOptDirected(dist, start0, returnToStart) : twoOpt(dist, start0, returnToStart)
    method = 'heuristic'
  }

  const optimisedKm = sequenceKm(dist, seq, returnToStart)
  if (optimisedKm >= typedKm - EPSILON) return typedResult
  return { order: seq.map((node) => node - 1), typedKm, optimisedKm, method }
}

/**
 * Splits destinations into located and unlocated stops, and gives the coordinates that a road
 * matrix must cover: the start, then `points` in the same order as `located`.
 */
export function locateStops(
  start: string,
  destinations: readonly string[],
  locate: PlaceLocate = locateCity
): LocatedStops {
  const located: number[] = []
  const unlocated: number[] = []
  const points: GeoPoint[] = []
  destinations.forEach((name, index) => {
    if (name.trim() === '') return
    const point = locate(name)
    if (point) {
      located.push(index)
      points.push(point)
    } else {
      unlocated.push(index)
    }
  })
  return { startPoint: locate(start), located, unlocated, points }
}

/** Sum of road hours along a visiting sequence of point indices, with the same start and return rules. */
function hoursAlong(hours: DistanceTable, order: readonly number[], returnToStart: boolean): number {
  if (order.length === 0) return 0
  const nodes = order.map((i) => i + 1)
  let total = hours[0][nodes[0]]
  for (let i = 1; i < nodes.length; i++) total += hours[nodes[i - 1]][nodes[i]]
  if (returnToStart) total += hours[nodes[nodes.length - 1]][0]
  return total
}

function isSquare(table: DistanceTable, size: number): boolean {
  return table.length === size && table.every((row) => row.length === size)
}

/** Orders destination names from a named start. Unknown places are reported, never guessed. */
export function orderStops(input: OrderStopsInput): OrderStopsResult {
  const returnToStart = input.returnToStart === true
  const stops = locateStops(input.start, input.destinations, input.locate)
  const { startPoint, located, unlocated, points } = stops

  if (!startPoint) {
    return {
      startLocated: false,
      order: [],
      unlocated: [...located, ...unlocated].sort((a, b) => a - b),
      method: 'none',
      returnToStart,
      typedKm: 0,
      optimisedKm: 0,
      savedKm: 0,
      estimatedHours: 0,
    }
  }

  if (input.road) {
    const size = points.length + 1
    if (!isSquare(input.road.km, size) || !isSquare(input.road.hours, size)) {
      throw new Error(`Road matrix must be ${size} x ${size}: the start followed by the located stops`)
    }
  }

  const result = optimisePoints(startPoint, points, returnToStart, input.road)
  return {
    startLocated: true,
    order: result.order.map((i) => located[i]),
    unlocated,
    method: points.length === 0 ? 'none' : result.method,
    returnToStart,
    typedKm: result.typedKm,
    optimisedKm: result.optimisedKm,
    savedKm: Math.max(0, result.typedKm - result.optimisedKm),
    estimatedHours: input.road
      ? hoursAlong(input.road.hours, result.order, returnToStart)
      : estimatedHours(result.optimisedKm),
  }
}
