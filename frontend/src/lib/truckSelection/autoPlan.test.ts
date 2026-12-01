import { describe, expect, it } from 'vitest'
import { autoPlan, type PlannableOrder } from './autoPlan'
import type { TruckCandidate } from './scoreTrucks'

function order(over: Partial<PlannableOrder> & { orderId: string }): PlannableOrder {
  return {
    weightKg: 2000,
    volumeCbm: null,
    pickup: { city: 'Mumbai' },
    drop: { city: 'Pune' },
    requiredType: null,
    pickupAt: '2026-11-10T06:00:00Z',
    dropBy: null,
    ...over,
  }
}

function truck(over: Partial<TruckCandidate> & { id: string }): TruckCandidate {
  return {
    type: null,
    status: 'available',
    capacityKg: 3000,
    reservedWindows: [],
    location: null,
    homeBase: null,
    ...over,
  }
}

describe('autoPlan assignment', () => {
  it('plans heaviest first and sends the leftover orders to unassigned when there are more orders than trucks', () => {
    const result = autoPlan(
      [order({ orderId: 'o1', weightKg: 2800 }), order({ orderId: 'o2', weightKg: 2300 }), order({ orderId: 'o3', weightKg: 1000 })],
      [truck({ id: 't1', capacityKg: 3000 }), truck({ id: 't2', capacityKg: 2400 })]
    )
    expect(result.assignments.map((a) => [a.orderId, a.truckId])).toEqual([
      ['o1', 't1'],
      ['o2', 't2'],
    ])
    expect(result.unassigned).toEqual([
      { orderId: 'o3', reason: 'No free truck left: 2 trucks were taken by heavier orders in this plan' },
    ])
  })

  it('never books the same truck twice in one plan', () => {
    const result = autoPlan(
      [1, 2, 3, 4].map((n) => order({ orderId: `o${n}`, weightKg: 100 * n })),
      [truck({ id: 'only', capacityKg: 3000 })]
    )
    const truckIds = result.assignments.map((a) => a.truckId)
    expect(truckIds).toEqual(['only'])
    expect(new Set(truckIds).size).toBe(truckIds.length)
  })

  it('gives the single truck to the heaviest order, not to the small one that arrived first', () => {
    const result = autoPlan(
      [order({ orderId: 'light', weightKg: 800 }), order({ orderId: 'heavy', weightKg: 2500 })],
      [truck({ id: 'solo', capacityKg: 3000 })]
    )
    expect(result.assignments).toEqual([
      {
        orderId: 'heavy',
        truckId: 'solo',
        reasons: [
          'Carries 83% of rated capacity (2,500 kg of 3,000 kg)',
          'Truck location not recorded, so deadhead distance to pickup is unknown',
          'Return distance from drop to home base is unknown',
        ],
      },
    ])
    expect(result.unassigned).toEqual([
      { orderId: 'light', reason: 'No free truck left: 1 truck was taken by heavier orders in this plan' },
    ])
  })

  it('carries rankTrucks reasons for the truck that was taken', () => {
    const result = autoPlan([order({ orderId: 'o1', weightKg: 2800 })], [truck({ id: 't1', capacityKg: 3000 })])
    expect(result.assignments[0].reasons[0]).toBe('Carries 93% of rated capacity (2,800 kg of 3,000 kg)')
  })
})

describe('autoPlan busy trucks', () => {
  // Finding 5: the same truck id listed twice must be planned once.
  it('a truck id listed twice is planned once, so the second order gets no truck', () => {
    const result = autoPlan(
      [order({ orderId: 'o1', weightKg: 2000 }), order({ orderId: 'o2', weightKg: 1000 })],
      [truck({ id: 't1', capacityKg: 3000 }), truck({ id: 't1', capacityKg: 3000 })]
    )
    expect(result.assignments.map((a) => [a.orderId, a.truckId])).toEqual([['o1', 't1']])
    expect(result.unassigned.map((u) => u.orderId)).toEqual(['o2'])
  })

  it('excludes busy trucks up front and names them with the busy reason', () => {
    const result = autoPlan([order({ orderId: 'o1' })], [truck({ id: 't1', label: 'Ashok • MH01' })], {
      busyTruckIds: new Set(['t1']),
    })
    expect(result.assignments).toEqual([])
    expect(result.unassigned).toEqual([{ orderId: 'o1', reason: 'Ashok • MH01: Already on a job' }])
  })

  it('accepts busyTruckIds as an array as well as a set', () => {
    const result = autoPlan([order({ orderId: 'o1' })], [truck({ id: 't1' })], { busyTruckIds: ['t1'] })
    expect(result.unassigned).toEqual([{ orderId: 'o1', reason: 't1: Already on a job' }])
  })

  it('mixes the exhaustion reason with the busy reason when the free pool ran out', () => {
    const result = autoPlan(
      [order({ orderId: 'o1', weightKg: 2000 }), order({ orderId: 'o2', weightKg: 1500 })],
      [truck({ id: 't1' }), truck({ id: 't2', capacityKg: 2400 })],
      { busyTruckIds: new Set(['t1']) }
    )
    expect(result.assignments.map((a) => [a.orderId, a.truckId])).toEqual([['o1', 't2']])
    expect(result.unassigned).toEqual([
      {
        orderId: 'o2',
        reason: 'No free truck left: 1 truck was taken by heavier orders in this plan. t1: Already on a job',
      },
    ])
  })
})

describe('autoPlan empty and malformed input', () => {
  it('returns empty results for empty or null inputs without throwing', () => {
    expect(autoPlan([], [])).toEqual({ assignments: [], unassigned: [] })
    expect(autoPlan(null, null)).toEqual({ assignments: [], unassigned: [] })
    expect(autoPlan(undefined, undefined, {})).toEqual({ assignments: [], unassigned: [] })
  })

  it('explains an order when the fleet itself is empty', () => {
    const result = autoPlan([order({ orderId: 'o1' })], [])
    expect(result.assignments).toEqual([])
    expect(result.unassigned).toEqual([
      { orderId: 'o1', reason: 'No trucks in the fleet yet. Add a vehicle before assigning a job.' },
    ])
  })

  it('lands a malformed order in unassigned instead of throwing', () => {
    const result = autoPlan([order({ orderId: 'bad', weightKg: 0 })], [truck({ id: 't1' })])
    expect(result.assignments).toEqual([])
    expect(result.unassigned).toEqual([
      {
        orderId: 'bad',
        reason: 'The order weight is not recorded, so trucks cannot be checked for capacity.',
      },
    ])
  })
})

describe('autoPlan determinism', () => {
  const fleet = [truck({ id: 't1', capacityKg: 3000 }), truck({ id: 't2', capacityKg: 2400 }), truck({ id: 't3', capacityKg: 1000 })]
  const orders = [
    order({ orderId: 'd', weightKg: 100 }),
    order({ orderId: 'c', weightKg: 900 }),
    order({ orderId: 'b', weightKg: 2300 }),
    order({ orderId: 'a', weightKg: 2800 }),
  ]

  it('returns an identical plan on repeated calls with the same input', () => {
    expect(autoPlan(orders, fleet)).toEqual(autoPlan(orders, fleet))
  })

  it('gives the same plan whatever order the inputs arrive in', () => {
    expect(autoPlan([...orders].reverse(), [...fleet].reverse())).toEqual(autoPlan(orders, fleet))
  })
})

describe('autoPlan unassigned reasons', () => {
  it('carries rankTrucks split suggestion for an order too heavy for every truck', () => {
    const result = autoPlan(
      [order({ orderId: 'h', weightKg: 12000 })],
      [truck({ id: 'a', capacityKg: 3000 }), truck({ id: 'b', capacityKg: 5000 })]
    )
    expect(result.assignments).toEqual([])
    expect(result.unassigned).toEqual([
      {
        orderId: 'h',
        reason: 'No single truck can carry 12,000 kg. The eligible fleet covers 8,000 kg, short by 4,000 kg.',
      },
    ])
  })

  it('carries rankTrucks exclusion reasons when trucks fail other rules', () => {
    const result = autoPlan(
      [order({ orderId: 'typed', requiredType: 'eicher_14ft' })],
      [truck({ id: 't1', type: 'eicher_17ft' }), truck({ id: 't2', type: 'volvo_40ft' })]
    )
    expect(result.unassigned).toEqual([
      {
        orderId: 'typed',
        reason:
          't1: Vehicle type is eicher_17ft, the job needs eicher_14ft | t2: Vehicle type is volvo_40ft, the job needs eicher_14ft',
      },
    ])
  })
})
