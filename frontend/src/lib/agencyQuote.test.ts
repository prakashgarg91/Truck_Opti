import { describe, expect, it } from 'vitest'
import type { FreightTariff } from './loadFreight'
import { freightTariffFromRow, isValidPincode, quoteFreight, serviceability, estimateDistanceKm, hasActiveRateForVehicle } from './agencyQuote'

const rate = (overrides: Partial<FreightTariff> = {}): FreightTariff => ({
  agreementId: 'A1',
  originLabel: '411001',
  destinationLabel: '110001',
  vehicleType: 'eicher_14ft',
  rateBasis: 'per_trip',
  rateAmount: 42000,
  effectiveFrom: '2026-11-01',
  effectiveTo: null,
  ...overrides,
})

const pune = { lat: 18.5204, lng: 73.8567 }
const delhi = { lat: 28.6139, lng: 77.209 }
const base = { agreementId: 'A1', pickupPin: '411001', dropPin: '110001', vehicleType: 'eicher_14ft', weightKg: null, distanceKm: 1000, asOf: '2026-12-03' }

describe('isValidPincode', () => {
  it('accepts exactly six digits and nothing else', () => {
    expect(isValidPincode('411001')).toBe(true)
    expect(isValidPincode(' 411001 ')).toBe(true)
    expect(isValidPincode('41100')).toBe(false)
    expect(isValidPincode('4110011')).toBe(false)
    expect(isValidPincode('41100a')).toBe(false)
    expect(isValidPincode('')).toBe(false)
  })
})

describe('freightTariffFromRow', () => {
  it('maps the API row to the planner tariff shape', () => {
    expect(
      freightTariffFromRow({
        id: 't1',
        agreement_id: 'A1',
        origin_label: 'Pune',
        destination_label: 'Delhi',
        origin_pincode: null,
        destination_pincode: null,
        vehicle_type: null,
        rate_basis: 'per_km',
        rate_amount: 55,
        effective_from: '2026-11-01',
        effective_to: null,
      }),
    ).toEqual({
      agreementId: 'A1',
      originLabel: 'Pune',
      destinationLabel: 'Delhi',
      originPincode: null,
      destinationPincode: null,
      vehicleType: null,
      rateBasis: 'per_km',
      rateAmount: 55,
      effectiveFrom: '2026-11-01',
      effectiveTo: null,
    })
  })
})

describe('hasActiveRateForVehicle', () => {
  it('counts a rate for the vehicle or an any-vehicle rate that is in force', () => {
    expect(hasActiveRateForVehicle([rate()], 'A1', 'eicher_14ft', '2026-12-03')).toBe(true)
    expect(hasActiveRateForVehicle([rate({ vehicleType: null })], 'A1', 'eicher_14ft', '2026-12-03')).toBe(true)
  })

  it('ignores another vehicle, another client, a future rate and an ended rate', () => {
    expect(hasActiveRateForVehicle([rate({ vehicleType: 'tata_407' })], 'A1', 'eicher_14ft', '2026-12-03')).toBe(false)
    expect(hasActiveRateForVehicle([rate({ agreementId: 'A2' })], 'A1', 'eicher_14ft', '2026-12-03')).toBe(false)
    expect(hasActiveRateForVehicle([rate({ effectiveFrom: '2026-12-10' })], 'A1', 'eicher_14ft', '2026-12-03')).toBe(false)
    expect(hasActiveRateForVehicle([rate({ effectiveTo: '2026-12-03' })], 'A1', 'eicher_14ft', '2026-12-03')).toBe(false)
  })
})

describe('serviceability', () => {
  const ok = { pickup: pune, drop: delhi, tariffs: [rate()], agreementId: 'A1', vehicleType: 'eicher_14ft', vehicleLabel: 'Eicher 14 ft', asOf: '2026-12-03' }

  it('is serviceable when both PINs are located and a rate is in force for the vehicle', () => {
    expect(serviceability(ok)).toEqual({ ok: true })
  })

  it('gives a plain reason for an unlocated pickup or drop PIN', () => {
    expect(serviceability({ ...ok, pickup: null })).toEqual({
      ok: false,
      reason: 'The pickup PIN code is not in the PIN code table, so the stop cannot be placed.',
    })
    expect(serviceability({ ...ok, drop: null })).toMatchObject({ ok: false, reason: expect.stringContaining('drop PIN code') })
  })

  it('names the vehicle when the client has no rate for it', () => {
    expect(serviceability({ ...ok, tariffs: [] })).toEqual({ ok: false, reason: 'This client has no rate in force for Eicher 14 ft.' })
  })
})

describe('estimateDistanceKm', () => {
  it('is the straight line times the road factor, rounded to 0.1 km', () => {
    const km = estimateDistanceKm(pune, delhi)
    // Straight line Pune to Delhi is about 1,166 km, so the estimate is about 1,516 km.
    expect(km).toBeGreaterThan(1450)
    expect(km).toBeLessThan(1600)
    expect(Math.round(km * 10) / 10).toBe(km)
  })
})

describe('quoteFreight', () => {
  it('prices a per-trip rate through the planner pricing', () => {
    expect(quoteFreight({ ...base, tariffs: [rate()] })).toEqual({ kind: 'priced', basis: 'per_trip', rate: 42000, amount: 42000 })
  })

  it('prices a per-tonne rate by the entered weight', () => {
    const tariffs = [rate({ rateBasis: 'per_tonne', rateAmount: 1800 })]
    expect(quoteFreight({ ...base, tariffs, weightKg: 2500 })).toEqual({ kind: 'priced', basis: 'per_tonne', rate: 1800, amount: 4500 })
  })

  it('asks for a weight rather than pricing a per-tonne rate at zero', () => {
    expect(quoteFreight({ ...base, tariffs: [rate({ rateBasis: 'per_tonne' })] })).toEqual({ kind: 'needs_weight' })
  })

  it('multiplies a per-km rate by the estimated distance and labels it as an estimate', () => {
    expect(quoteFreight({ ...base, tariffs: [rate({ rateBasis: 'per_km', rateAmount: 55 })], distanceKm: 1516.4 })).toEqual({
      kind: 'per_km',
      rate: 55,
      estimateAmount: 83402,
    })
  })

  it('matches the rate card by a typed place name as well as the PIN', () => {
    const tariffs = [rate({ originLabel: 'Chakan Plant', destinationLabel: 'Okhla DC', rateAmount: 39000 })]
    expect(quoteFreight({ ...base, tariffs, pickupName: ' chakan plant ', dropName: 'OKHLA DC' })).toMatchObject({ amount: 39000 })
    expect(quoteFreight({ ...base, tariffs })).toEqual({ kind: 'none', reason: 'no_rate' })
  })
})
