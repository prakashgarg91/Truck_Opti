import { describe, expect, it } from 'vitest'
import { splitLoads, type LoadStop, type LoadTruck } from './splitLoads'

const TRUCKS: LoadTruck[] = [
  { id: 'small', capacityKg: 3000 },
  { id: 'big', capacityKg: 10000 },
]

function stop(name: string, weightKg: number): LoadStop {
  return { name, weightKg }
}

function totalAssigned(result: ReturnType<typeof splitLoads>): number[] {
  const assigned = result.routes.flatMap((r) => r.stopIndices)
  const unassigned = result.unassigned.map((u) => u.index)
  return [...assigned, ...unassigned].sort((a, b) => a - b)
}

describe('splitLoads: assignment', () => {
  it('places every stop once, either on a truck or in unassigned', () => {
    const stops = [stop('Pune', 2000), stop('Delhi', 8000), stop('Jaipur', 1500), stop('Agra', 900)]
    const r = splitLoads({ start: 'Mumbai', stops, trucks: TRUCKS })
    expect(totalAssigned(r)).toEqual([0, 1, 2, 3])
    expect(r.unassigned).toEqual([])
  })

  it('never loads a truck above its capacity', () => {
    const stops = [stop('Pune', 2000), stop('Delhi', 8000), stop('Jaipur', 1500), stop('Agra', 900), stop('Nagpur', 1200)]
    const r = splitLoads({ start: 'Mumbai', stops, trucks: TRUCKS })
    for (const route of r.routes) {
      expect(route.loadKg).toBeLessThanOrEqual(route.capacityKg)
      const sum = route.stopIndices.reduce((acc, i) => acc + stops[i].weightKg, 0)
      expect(route.loadKg).toBe(sum)
    }
  })

  it('takes the heaviest stop first and gives it to the largest truck that fits', () => {
    const r = splitLoads({ start: 'Mumbai', stops: [stop('Delhi', 9000), stop('Pune', 2000)], trucks: TRUCKS })
    const big = r.routes.find((route) => route.truckId === 'big')
    expect(big?.stops).toEqual(['Delhi'])
    expect(r.routes.find((route) => route.truckId === 'small')?.stops).toEqual(['Pune'])
  })

  it('orders each truck stops by the route optimiser', () => {
    const r = splitLoads({
      start: 'Mumbai',
      stops: [stop('Delhi', 1000), stop('Pune', 1000)],
      trucks: [{ id: 'only', capacityKg: 5000 }],
    })
    expect(r.routes).toHaveLength(1)
    expect(r.routes[0].stops).toEqual(['Pune', 'Delhi'])
    expect(r.routes[0].km).toBeGreaterThan(0)
  })

  it('is deterministic for the same input', () => {
    const stops = [stop('Pune', 2000), stop('Delhi', 4000), stop('Jaipur', 1500), stop('Agra', 900)]
    expect(splitLoads({ start: 'Mumbai', stops, trucks: TRUCKS })).toEqual(
      splitLoads({ start: 'Mumbai', stops, trucks: TRUCKS })
    )
  })

  it('omits trucks that receive no stops', () => {
    const r = splitLoads({ start: 'Mumbai', stops: [stop('Pune', 500)], trucks: TRUCKS })
    expect(r.routes.map((route) => route.truckId)).toEqual(['big'])
  })
})

describe('splitLoads: reasons for stops that cannot be assigned', () => {
  it('reports a stop heavier than every truck (capacity too small)', () => {
    const r = splitLoads({ start: 'Mumbai', stops: [stop('Delhi', 12000)], trucks: TRUCKS })
    expect(r.routes).toEqual([])
    expect(r.unassigned).toHaveLength(1)
    expect(r.unassigned[0].reason).toMatch(/more than the largest truck/)
  })

  it('reports no remaining space when the fleet is full', () => {
    const r = splitLoads({
      start: 'Mumbai',
      stops: [stop('Delhi', 9000), stop('Pune', 1500), stop('Agra', 2000)],
      trucks: [{ id: 'big', capacityKg: 10000 }],
    })
    expect(r.routes[0].stops).toEqual(['Delhi'])
    expect(r.unassigned.map((u) => u.name)).toEqual(['Pune', 'Agra'])
    expect(r.unassigned[0].reason).toMatch(/no truck has/)
  })

  it('reports an unknown location and does not route it', () => {
    const r = splitLoads({ start: 'Mumbai', stops: [stop('Atlantis', 100), stop('Pune', 100)], trucks: TRUCKS })
    expect(r.unassigned).toEqual([
      expect.objectContaining({ index: 0, name: 'Atlantis', reason: expect.stringMatching(/location not recognised/) }),
    ])
    expect(r.routes[0].stops).toEqual(['Pune'])
  })

  it('reports invalid weights', () => {
    const r = splitLoads({
      start: 'Mumbai',
      stops: [stop('Pune', Number.NaN), stop('Delhi', -5), stop('Agra', 100)],
      trucks: TRUCKS,
    })
    expect(r.unassigned.map((u) => u.index)).toEqual([0, 1])
    expect(r.unassigned[0].reason).toMatch(/invalid/)
  })

  it('reports every stop when the start is unknown', () => {
    const r = splitLoads({ start: 'Nowhere', stops: [stop('Pune', 100)], trucks: TRUCKS })
    expect(r.startLocated).toBe(false)
    expect(r.routes).toEqual([])
    expect(r.unassigned[0].reason).toMatch(/starting point/)
  })

  it('reports every stop when there are no usable trucks', () => {
    const r = splitLoads({
      start: 'Mumbai',
      stops: [stop('Pune', 100)],
      trucks: [{ id: 'zero', capacityKg: 0 }, { id: 'missing', capacityKg: null }, { id: 'nan', capacityKg: Number.NaN }],
    })
    expect(r.routes).toEqual([])
    expect(r.unassigned[0].reason).toMatch(/no truck with a valid rated capacity/)
    expect(r.ignoredTrucks.map((t) => t.truckId)).toEqual(['zero', 'missing', 'nan'])
  })

  it('handles zero stops', () => {
    const r = splitLoads({ start: 'Mumbai', stops: [], trucks: TRUCKS })
    expect(r).toEqual({ startLocated: true, routes: [], unassigned: [], ignoredTrucks: [] })
  })

  it('keeps duplicate stops as separate entries', () => {
    const stops = [stop('Pune', 1000), stop('Pune', 1000), stop('Pune', 1000)]
    const r = splitLoads({ start: 'Mumbai', stops, trucks: [{ id: 'only', capacityKg: 10000 }] })
    expect(r.routes[0].stopIndices.slice().sort((a, b) => a - b)).toEqual([0, 1, 2])
    expect(r.routes[0].loadKg).toBe(3000)
  })
})
