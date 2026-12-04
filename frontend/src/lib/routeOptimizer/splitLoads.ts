/**
 * Splits stops across trucks by weight, then orders each truck's stops with orderStops.
 * Pure and deterministic.
 *
 * Assignment is greedy first-fit-decreasing:
 * - stops are taken heaviest first (ties: input order);
 * - trucks are tried largest capacity first (ties: id ascending);
 * - each stop goes to the first truck with enough remaining capacity.
 * This is a fast heuristic, not an optimal bin-packing solver.
 *
 * Places are found with `locate` (default locateCity, known city names only); the Routes page passes
 * the same PIN code aware locator it gives orderStops. Road matrices are not used here: km and hours
 * are always the straight-line estimate (see distance.ts).
 *
 * Stops that cannot be routed are returned in `unassigned` with a reason, never dropped silently:
 * unknown location, invalid weight, heavier than every truck, or no remaining space.
 * Trucks with no recorded or valid capacity are listed in `ignoredTrucks`.
 *
 * The truck-ranking module (truckSelection/scoreTrucks) is not used here: it ranks trucks for a
 * dated order against reservation windows and needs fields a route plan does not have.
 */

import { locateCity } from './distance'
import { orderStops, type PlaceLocate } from './orderStops'

export interface LoadStop {
  readonly name: string
  readonly weightKg: number
}

export interface LoadTruck {
  readonly id: string
  /** Rated payload in kg. Null, zero, negative or non-finite means the truck cannot be loaded. */
  readonly capacityKg: number | null
}

export interface SplitLoadsInput {
  readonly start: string
  readonly stops: readonly LoadStop[]
  readonly trucks: readonly LoadTruck[]
  readonly returnToStart?: boolean
  /**
   * How a place name becomes a point, as in orderStops. Defaults to locateCity (known city names
   * only). Used for the start, every stop, and the per-truck ordering.
   */
  readonly locate?: PlaceLocate
}

export interface TruckRoute {
  readonly truckId: string
  readonly capacityKg: number
  readonly loadKg: number
  /** Stop names in visiting order. */
  readonly stops: readonly string[]
  /** Indices into input.stops, in visiting order. */
  readonly stopIndices: readonly number[]
  readonly km: number
  readonly estimatedHours: number
}

export interface UnassignedStop {
  readonly index: number
  readonly name: string
  readonly weightKg: number
  readonly reason: string
}

export interface IgnoredTruck {
  readonly truckId: string
  readonly reason: string
}

export interface SplitLoadsResult {
  readonly startLocated: boolean
  /** One entry per truck that received at least one stop, in truck order. */
  readonly routes: readonly TruckRoute[]
  readonly unassigned: readonly UnassignedStop[]
  readonly ignoredTrucks: readonly IgnoredTruck[]
}

interface TruckSlot {
  readonly truckId: string
  readonly capacityKg: number
  remainingKg: number
  readonly stopIndices: number[]
}

function isValidWeight(weight: number): boolean {
  return Number.isFinite(weight) && weight >= 0
}

function describeKg(value: number): string {
  return `${Math.round(value).toLocaleString('en-IN')} kg`
}

export function splitLoads(input: SplitLoadsInput): SplitLoadsResult {
  const returnToStart = input.returnToStart === true
  const locate = input.locate ?? locateCity
  const ignoredTrucks: IgnoredTruck[] = []

  const slots: TruckSlot[] = []
  for (const truck of input.trucks) {
    const capacity = truck.capacityKg
    if (capacity === null || !Number.isFinite(capacity) || capacity <= 0) {
      ignoredTrucks.push({ truckId: truck.id, reason: 'no valid rated capacity recorded' })
      continue
    }
    slots.push({ truckId: truck.id, capacityKg: capacity, remainingKg: capacity, stopIndices: [] })
  }
  slots.sort((a, b) => b.capacityKg - a.capacityKg || (a.truckId < b.truckId ? -1 : a.truckId > b.truckId ? 1 : 0))

  const unassigned: UnassignedStop[] = []
  const unassignedReason = (index: number, reason: string) => {
    const stop = input.stops[index]
    unassigned.push({ index, name: stop.name, weightKg: stop.weightKg, reason })
  }

  if (!locate(input.start)) {
    input.stops.forEach((_, index) => unassignedReason(index, 'starting point not recognised'))
    return { startLocated: false, routes: [], unassigned, ignoredTrucks }
  }

  const candidates: number[] = []
  input.stops.forEach((stop, index) => {
    if (!isValidWeight(stop.weightKg)) {
      unassignedReason(index, 'weight not recorded or invalid')
    } else if (!locate(stop.name)) {
      unassignedReason(index, 'location not recognised, so the stop cannot be routed')
    } else {
      candidates.push(index)
    }
  })

  const heaviestFirst = [...candidates].sort(
    (a, b) => input.stops[b].weightKg - input.stops[a].weightKg || a - b
  )
  const largestCapacity = slots.length > 0 ? slots[0].capacityKg : 0

  for (const index of heaviestFirst) {
    const weight = input.stops[index].weightKg
    if (slots.length === 0) {
      unassignedReason(index, 'no truck with a valid rated capacity')
      continue
    }
    if (weight > largestCapacity) {
      unassignedReason(index, `weighs ${describeKg(weight)}, more than the largest truck (${describeKg(largestCapacity)})`)
      continue
    }
    const slot = slots.find((s) => s.remainingKg >= weight)
    if (!slot) {
      const freeKg = Math.max(...slots.map((s) => s.remainingKg))
      unassignedReason(index, `no truck has ${describeKg(weight)} free (largest free space ${describeKg(freeKg)})`)
      continue
    }
    slot.remainingKg -= weight
    slot.stopIndices.push(index)
  }

  const routes: TruckRoute[] = []
  for (const slot of slots) {
    if (slot.stopIndices.length === 0) continue
    // Typed order for the baseline is the input order of this truck's stops.
    const indices = [...slot.stopIndices].sort((a, b) => a - b)
    const ordered = orderStops({
      start: input.start,
      destinations: indices.map((i) => input.stops[i].name),
      returnToStart,
      locate,
    })
    const stopIndices = ordered.order.map((k) => indices[k])
    routes.push({
      truckId: slot.truckId,
      capacityKg: slot.capacityKg,
      loadKg: slot.capacityKg - slot.remainingKg,
      stops: stopIndices.map((i) => input.stops[i].name),
      stopIndices,
      km: ordered.optimisedKm,
      estimatedHours: ordered.estimatedHours,
    })
  }

  unassigned.sort((x, y) => x.index - y.index)
  return { startLocated: true, routes, unassigned, ignoredTrucks }
}
