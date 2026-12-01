import { describe, expect, it } from 'vitest'
import { haversineKm, rankTrucks, utilisationScore, type TruckCandidate, type TruckOrder } from './scoreTrucks'

const MUMBAI = { lat: 19.076, lng: 72.8777 }
const PUNE = { lat: 18.5204, lng: 73.8567 }
const NASHIK = { lat: 19.9975, lng: 73.7898 }

const ORDER: TruckOrder = {
  weightKg: 2000,
  volumeCbm: null,
  pickup: { city: 'Mumbai', point: MUMBAI },
  drop: { city: 'Pune', point: PUNE },
  requiredType: 'eicher_14ft',
  pickupAt: '2026-11-10T06:00:00Z',
  dropBy: '2026-11-10T18:00:00Z',
}

function truck(over: Partial<TruckCandidate> & { id: string }): TruckCandidate {
  return {
    type: 'eicher_14ft',
    status: 'available',
    capacityKg: 3000,
    reservedWindows: [],
    location: null,
    homeBase: null,
    ...over,
  }
}

describe('rankTrucks hard filters', () => {
  it('passes a truck that meets every rule and lists it as ranked', () => {
    const result = rankTrucks(ORDER, [truck({ id: 'ok' })])
    expect(result.ranked.map((r) => r.truckId)).toEqual(['ok'])
    expect(result.excluded).toEqual([])
    expect(result.explanation).toBeNull()
  })

  it('excludes a truck whose type differs from the required type, with the reason', () => {
    const result = rankTrucks(ORDER, [truck({ id: 'wrong', type: 'eicher_17ft' })])
    expect(result.ranked).toEqual([])
    expect(result.excluded).toEqual([
      { truckId: 'wrong', label: 'wrong', reasons: ['Vehicle type is eicher_17ft, the job needs eicher_14ft'] },
    ])
  })

  it('uses the supplied type label in reasons so raw catalog codes do not reach the UI', () => {
    const labels: Record<string, string> = { eicher_17ft: 'Eicher 17ft (5T)', eicher_14ft: 'Eicher 14ft (3T)' }
    const result = rankTrucks(ORDER, [truck({ id: 'wrong', type: 'eicher_17ft' })], {
      typeLabel: (code) => labels[code] ?? 'Other truck type',
    })
    expect(result.excluded[0].reasons).toEqual([
      'Vehicle type is Eicher 17ft (5T), the job needs Eicher 14ft (3T)',
    ])
  })

  it('accepts any type when the order has no required type', () => {
    const result = rankTrucks({ ...ORDER, requiredType: null }, [truck({ id: 'any', type: 'volvo_40ft' })])
    expect(result.ranked.map((r) => r.truckId)).toEqual(['any'])
  })

  it('excludes a truck whose capacity is below the weight', () => {
    const result = rankTrucks(ORDER, [truck({ id: 'small', capacityKg: 1500 })])
    expect(result.excluded[0].reasons).toEqual(['Capacity 1,500 kg is below the 2,000 kg load'])
  })

  it('excludes a truck with no recorded capacity rather than guessing that it fits', () => {
    const result = rankTrucks(ORDER, [truck({ id: 'unknown', capacityKg: null })])
    expect(result.ranked).toEqual([])
    expect(result.excluded[0].reasons).toEqual([
      'Capacity is not recorded, so the load cannot be confirmed to fit',
    ])
  })

  it('excludes trucks in maintenance, maintenance-blocked and inactive trucks', () => {
    const result = rankTrucks(ORDER, [
      truck({ id: 'm1', status: 'maintenance' }),
      truck({ id: 'm2', maintenanceBlocked: true }),
      truck({ id: 'i1', status: 'inactive' }),
    ])
    expect(result.ranked).toEqual([])
    expect(result.excluded.map((e) => e.reasons[0])).toEqual([
      'In maintenance, not available for dispatch',
      'In maintenance, not available for dispatch',
      'Truck is inactive',
    ])
  })

  it('excludes a truck with a reservation overlapping the trip window', () => {
    const result = rankTrucks(ORDER, [
      truck({
        id: 'busy',
        reservedWindows: [{ start: '2026-11-10T10:00:00Z', end: '2026-11-10T14:00:00Z' }],
      }),
    ])
    expect(result.ranked).toEqual([])
    expect(result.excluded[0].reasons[0]).toMatch(/^Already reserved 2026-11-10T10:00:00\.000Z to 2026-11-10T14:00:00\.000Z$/)
  })

  it('treats back-to-back reservations (end equals pickup, start equals drop) as not overlapping', () => {
    const result = rankTrucks(ORDER, [
      truck({
        id: 'adjacent',
        reservedWindows: [
          { start: '2026-11-09T00:00:00Z', end: '2026-11-10T06:00:00Z' },
          { start: '2026-11-10T18:00:00Z', end: '2026-11-11T00:00:00Z' },
        ],
      }),
    ])
    expect(result.ranked.map((r) => r.truckId)).toEqual(['adjacent'])
  })

  it('excludes a truck whose reservation dates cannot be read', () => {
    const result = rankTrucks(ORDER, [
      truck({ id: 'bad-date', reservedWindows: [{ start: 'not-a-date', end: '2026-11-10T14:00:00Z' }] }),
    ])
    expect(result.ranked).toEqual([])
    expect(result.excluded[0].reasons[0]).toContain('unreadable dates')
  })

  it('excludes a truck whose insurance expires before the drop day', () => {
    const result = rankTrucks(ORDER, [truck({ id: 'ins', insuranceExpiry: '2026-11-09' })])
    expect(result.excluded[0].reasons).toEqual(['Insurance expires 2026-11-09, before the 2026-11-10 drop'])
  })

  it('excludes a truck whose fitness certificate expires before the drop day', () => {
    const result = rankTrucks(ORDER, [truck({ id: 'fit', fitnessExpiry: '2026-11-01' })])
    expect(result.excluded[0].reasons).toEqual([
      'Fitness certificate expires 2026-11-01, before the 2026-11-10 drop',
    ])
  })

  it('excludes a truck whose PUC expired before the drop day', () => {
    const result = rankTrucks(ORDER, [truck({ id: 'puc', pucExpiry: '2026-11-08' })])
    expect(result.excluded[0].reasons).toEqual(['PUC expired on 2026-11-08'])
  })

  it('excludes a truck whose permit expired before the drop day', () => {
    const result = rankTrucks(ORDER, [truck({ id: 'permit', permitExpiry: '2026-10-31' })])
    expect(result.excluded[0].reasons).toEqual(['Permit expired on 2026-10-31'])
  })

  it('keeps a document that expires on the drop day, and never blocks on an unrecorded expiry', () => {
    const result = rankTrucks(ORDER, [
      truck({ id: 'same-day', insuranceExpiry: '2026-11-10', fitnessExpiry: null }),
      truck({ id: 'unrecorded', insuranceExpiry: undefined, fitnessExpiry: undefined }),
    ])
    expect(result.ranked.map((r) => r.truckId).sort()).toEqual(['same-day', 'unrecorded'])
  })

  it('keeps a PUC and permit that expire on the drop day, and never blocks on an unrecorded expiry', () => {
    const result = rankTrucks(ORDER, [
      truck({ id: 'same-day', pucExpiry: '2026-11-10', permitExpiry: '2026-11-10' }),
      truck({ id: 'unrecorded', pucExpiry: null, permitExpiry: undefined }),
    ])
    expect(result.ranked.map((r) => r.truckId).sort()).toEqual(['same-day', 'unrecorded'])
  })

  it('excludes a truck whose volume is below the order volume, and ignores volume when either side is unknown', () => {
    const withVolume = { ...ORDER, volumeCbm: 30 }
    const small = rankTrucks(withVolume, [truck({ id: 'tight', volumeCbm: 20 })])
    expect(small.excluded[0].reasons).toEqual(['Volume 20 cbm is below the 30 cbm load'])
    const unknown = rankTrucks(withVolume, [truck({ id: 'no-volume', volumeCbm: null })])
    expect(unknown.ranked.map((r) => r.truckId)).toEqual(['no-volume'])
  })

  it('lists every reason for a truck that fails several filters', () => {
    const result = rankTrucks(ORDER, [
      truck({ id: 'many', type: 'volvo_40ft', status: 'maintenance', capacityKg: 500 }),
    ])
    expect(result.excluded[0].reasons).toEqual([
      'Vehicle type is volvo_40ft, the job needs eicher_14ft',
      'In maintenance, not available for dispatch',
      'Capacity 500 kg is below the 2,000 kg load',
    ])
  })
})

describe('rankTrucks scoring and explanations', () => {
  it('prefers a 70-95% full truck over a grossly oversized one of the same type', () => {
    const result = rankTrucks(ORDER, [
      truck({ id: 'snug', capacityKg: 2400 }), // 83% full
      truck({ id: 'oversize', capacityKg: 3000 }), // 67% full
    ])
    expect(result.ranked.map((r) => r.truckId)).toEqual(['snug', 'oversize'])
    expect(result.ranked[1].reasons).toContain('Only 67% loaded, so this truck is oversized for the load')
  })

  it('prefers the truck closer to the pickup (deadhead) when fill is equal', () => {
    const result = rankTrucks(ORDER, [
      truck({ id: 'far', capacityKg: 2400, location: { point: NASHIK } }),
      truck({ id: 'near', capacityKg: 2400, location: { point: MUMBAI } }),
    ])
    expect(result.ranked.map((r) => r.truckId)).toEqual(['near', 'far'])
    expect(result.ranked[0].deadheadKm).toBe(0)
    expect(result.ranked[1].deadheadKm).toBeGreaterThan(100)
    expect(result.ranked[1].reasons).toContain(`${Math.round(result.ranked[1].deadheadKm as number)} km deadhead to pickup`)
  })

  it('says the deadhead is zero when the truck is already in the pickup city', () => {
    const result = rankTrucks(ORDER, [truck({ id: 'city', location: { city: 'mumbai' } })])
    expect(result.ranked[0].deadheadKm).toBe(0)
    expect(result.ranked[0].reasons).toContain('Already in the pickup city, no deadhead')
  })

  it('scores an unknown location neutrally and says so, without excluding the truck', () => {
    const result = rankTrucks(ORDER, [truck({ id: 'unknown-loc', location: null })])
    expect(result.ranked).toHaveLength(1)
    expect(result.ranked[0].deadheadKm).toBeNull()
    expect(result.ranked[0].reasons).toContain('Truck location not recorded, so deadhead distance to pickup is unknown')
  })

  it('prefers the truck whose home base is closer to the drop (fewer empty return km)', () => {
    const result = rankTrucks(ORDER, [
      truck({ id: 'far-home', capacityKg: 2400, location: { point: MUMBAI }, homeBase: { lat: 28.6, lng: 77.2 } }),
      truck({ id: 'near-home', capacityKg: 2400, location: { point: MUMBAI }, homeBase: PUNE }),
    ])
    expect(result.ranked.map((r) => r.truckId)).toEqual(['near-home', 'far-home'])
    expect(result.ranked[0].emptyReturnKm).toBe(0)
  })

  it('uses the binding constraint (volume when it is fuller than weight) for utilisation', () => {
    const result = rankTrucks({ ...ORDER, volumeCbm: 25 }, [
      truck({ id: 'vol', capacityKg: 3000, volumeCbm: 27 }), // weight 67%, volume 93%
    ])
    expect(result.ranked[0].utilisation).toBe(0.93)
  })
})

describe('rankTrucks determinism and tie-breaking', () => {
  it('breaks a full tie by truck id ascending, whatever the input order', () => {
    const a = truck({ id: 'a-truck', capacityKg: 2400, location: { point: MUMBAI } })
    const b = truck({ id: 'b-truck', capacityKg: 2400, location: { point: MUMBAI } })
    const forward = rankTrucks(ORDER, [a, b])
    const backward = rankTrucks(ORDER, [b, a])
    expect(forward.ranked.map((r) => r.truckId)).toEqual(['a-truck', 'b-truck'])
    expect(backward).toEqual(forward)
  })

  it('returns an identical result on repeated calls with the same input', () => {
    const fleet = [
      truck({ id: 'x', capacityKg: 3000, location: { point: NASHIK } }),
      truck({ id: 'y', capacityKg: 2400, location: { point: MUMBAI } }),
      truck({ id: 'z', type: 'volvo_40ft' }),
    ]
    expect(rankTrucks(ORDER, fleet)).toEqual(rankTrucks(ORDER, fleet))
  })

  it('returns every passing truck sorted by score, best first, for a larger fleet', () => {
    const fleet = [2400, 2500, 2600, 2700, 2800].map((capacityKg, i) =>
      truck({ id: `t${i}`, capacityKg, location: { point: MUMBAI } })
    )
    const result = rankTrucks(ORDER, fleet)
    expect(result.ranked).toHaveLength(5)
    expect(result.ranked[0].score).toBeGreaterThanOrEqual(result.ranked[1].score)
  })
})

describe('rankTrucks empty fleet and invalid orders', () => {
  it('explains an empty fleet instead of returning a silent empty list', () => {
    const result = rankTrucks(ORDER, [])
    expect(result).toEqual({
      ranked: [],
      excluded: [],
      split: null,
      explanation: 'No trucks in the fleet yet. Add a vehicle before assigning a job.',
    })
  })

  it('refuses an order with no recorded weight', () => {
    const result = rankTrucks({ ...ORDER, weightKg: 0 }, [truck({ id: 'x' })])
    expect(result.ranked).toEqual([])
    expect(result.explanation).toBe('The order weight is not recorded, so trucks cannot be checked for capacity.')
  })

  it('refuses an order with an unreadable pickup time', () => {
    const result = rankTrucks({ ...ORDER, pickupAt: 'soon' }, [truck({ id: 'x' })])
    expect(result.explanation).toBe('The pickup time is not valid.')
  })

  it('refuses an order whose drop-by time is not after pickup', () => {
    const result = rankTrucks({ ...ORDER, dropBy: '2026-11-10T05:00:00Z' }, [truck({ id: 'x' })])
    expect(result.explanation).toBe('The drop-by time must be after the pickup time.')
  })
})

describe('rankTrucks when nothing can take the order', () => {
  it('explains the exclusions when every truck fails a non-capacity rule', () => {
    const result = rankTrucks(ORDER, [truck({ id: 'a', status: 'maintenance' }), truck({ id: 'b', status: 'inactive' })])
    expect(result.split).toBeNull()
    expect(result.explanation).toBe('No truck passes every check. 2 trucks were excluded, see the reasons.')
  })

  it('proposes a greedy split when the order is heavier than any truck, largest truck first', () => {
    const result = rankTrucks({ ...ORDER, weightKg: 9000 }, [
      truck({ id: 'a', capacityKg: 3000 }),
      truck({ id: 'big', capacityKg: 6000 }),
      truck({ id: 'b', capacityKg: 3000 }),
    ])
    expect(result.ranked).toEqual([])
    expect(result.split).toEqual({
      legs: [
        { truckId: 'big', loadKg: 6000, capacityKg: 6000 },
        { truckId: 'a', loadKg: 3000, capacityKg: 3000 },
      ],
      shortfallKg: 0,
      explanation: 'No single truck can carry 9,000 kg. Split across 2 trucks: 6,000 kg on big, 3,000 kg on a.',
    })
    expect(result.explanation).toBe(result.split?.explanation)
  })

  it('reports the shortfall when the eligible fleet cannot carry the whole order', () => {
    const result = rankTrucks({ ...ORDER, weightKg: 12000 }, [
      truck({ id: 'big', capacityKg: 6000 }),
      truck({ id: 'mid', capacityKg: 3000 }),
    ])
    expect(result.split?.shortfallKg).toBe(3000)
    expect(result.split?.explanation).toBe(
      'No single truck can carry 12,000 kg. The eligible fleet covers 9,000 kg, short by 3,000 kg.'
    )
  })

  it('does not split over trucks that fail a non-capacity rule', () => {
    const result = rankTrucks({ ...ORDER, weightKg: 9000 }, [
      truck({ id: 'wrong-type', type: 'volvo_40ft', capacityKg: 25000 }),
      truck({ id: 'ok', capacityKg: 6000 }),
    ])
    expect(result.split?.legs.map((l) => l.truckId)).toEqual(['ok'])
    expect(result.split?.shortfallKg).toBe(3000)
  })

  it('does not propose a split when some truck could carry the whole order but was excluded for another reason', () => {
    const result = rankTrucks(ORDER, [truck({ id: 'big-busy', capacityKg: 6000, status: 'maintenance' })])
    expect(result.split).toBeNull()
    expect(result.explanation).toBe('No truck passes every check. 1 truck was excluded, see the reasons.')
  })
})

describe('utilisationScore and haversineKm', () => {
  it('scores the ideal 70-95% band at 100 and penalises oversize and overload', () => {
    expect(utilisationScore(0.7)).toBe(100)
    expect(utilisationScore(0.95)).toBe(100)
    expect(utilisationScore(0.35)).toBeCloseTo(50, 5)
    expect(utilisationScore(1)).toBeCloseTo(90, 5)
    expect(utilisationScore(0)).toBe(0)
    expect(utilisationScore(Number.NaN)).toBe(0)
  })

  it('computes great-circle distance', () => {
    expect(haversineKm(MUMBAI, MUMBAI)).toBe(0)
    const mumbaiPune = haversineKm(MUMBAI, PUNE)
    expect(mumbaiPune).toBeGreaterThan(115)
    expect(mumbaiPune).toBeLessThan(125)
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111.2, 0)
  })
})
