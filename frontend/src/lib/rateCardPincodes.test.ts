import { describe, expect, it } from 'vitest'
import { findRate, loadFreight, type FreightSite, type FreightTariff } from './loadFreight'
import { freightTariffFromRow, quoteFreight } from './agencyQuote'

// Rate card PIN codes: a rate matches a PIN quote only when the rate and the request both carry both PINs;
// otherwise the existing place-name match applies.

const rate = (overrides: Partial<FreightTariff> = {}): FreightTariff => ({
  agreementId: 'A1',
  originLabel: 'Pune',
  destinationLabel: 'Delhi',
  originPincode: null,
  destinationPincode: null,
  vehicleType: null,
  rateBasis: 'per_trip',
  rateAmount: 42000,
  effectiveFrom: '2026-11-01',
  effectiveTo: null,
  ...overrides,
})

const pinSite = (pin: string): FreightSite => ({ label: pin, city: null, pincode: pin })

const ASOF = '2026-12-03'

describe('findRate by PIN code', () => {
  it('matches a rate whose PIN pair equals the request PIN pair', () => {
    const tariffs = [rate({ originLabel: 'Hub North', destinationLabel: 'Hub South', originPincode: '411001', destinationPincode: '110001', rateAmount: 39000 })]
    expect(findRate(tariffs, 'A1', pinSite('411001'), pinSite('110001'), null, ASOF)).toMatchObject({ rateAmount: 39000 })
  })

  it('does not match a rate whose PIN pair differs from the request', () => {
    const tariffs = [rate({ originPincode: '411001', destinationPincode: '110001' })]
    expect(findRate(tariffs, 'A1', pinSite('411001'), pinSite('400001'), null, ASOF)).toBeNull()
  })

  it('does not PIN-match a rate that carries only one of its two PIN codes', () => {
    const tariffs = [rate({ originLabel: 'Pune', destinationLabel: 'Delhi', originPincode: '411001', destinationPincode: null })]
    expect(findRate(tariffs, 'A1', pinSite('411001'), pinSite('110001'), null, ASOF)).toBeNull()
  })

  it('does not PIN-match when the request carries only one PIN code', () => {
    const tariffs = [rate({ originPincode: '411001', destinationPincode: '110001' })]
    expect(findRate(tariffs, 'A1', pinSite('411001'), { label: 'Delhi', city: 'Delhi' }, null, ASOF)).toBeNull()
  })

  it('falls back to the place-name match when the rate carries no PIN codes', () => {
    const tariffs = [rate({ rateAmount: 40000 })]
    const pickup = { label: '411001', city: 'Pune', pincode: '411001' }
    const drop = { label: '110001', city: 'Delhi', pincode: '110001' }
    expect(findRate(tariffs, 'A1', pickup, drop, null, ASOF)).toMatchObject({ rateAmount: 40000 })
  })

  it('tries the PIN match before the place-name match within one vehicle key', () => {
    const tariffs = [
      rate({ rateAmount: 40000 }),
      rate({ originLabel: 'Other', destinationLabel: 'Other', originPincode: '411001', destinationPincode: '110001', rateAmount: 37000 }),
    ]
    const pickup = { label: '411001', city: 'Pune', pincode: '411001' }
    const drop = { label: '110001', city: 'Delhi', pincode: '110001' }
    expect(findRate(tariffs, 'A1', pickup, drop, null, ASOF)).toMatchObject({ rateAmount: 37000 })
  })

  it('keeps the own-vehicle rule: a PIN match for any vehicle does not beat the load own vehicle type', () => {
    const tariffs = [
      rate({ originPincode: '411001', destinationPincode: '110001', rateAmount: 30000 }),
      rate({ vehicleType: 'eicher_14ft', originPincode: '411001', destinationPincode: '110001', rateAmount: 38000 }),
    ]
    expect(findRate(tariffs, 'A1', pinSite('411001'), pinSite('110001'), 'eicher_14ft', ASOF)).toMatchObject({ rateAmount: 38000 })
  })

  it('uses the PIN-matched version that is in force, not one that has ended or not started', () => {
    const tariffs = [
      rate({ originPincode: '411001', destinationPincode: '110001', rateAmount: 30000, effectiveFrom: '2026-01-01', effectiveTo: '2026-06-01' }),
      rate({ originPincode: '411001', destinationPincode: '110001', rateAmount: 35000, effectiveFrom: '2026-11-01' }),
      rate({ originPincode: '411001', destinationPincode: '110001', rateAmount: 99000, effectiveFrom: '2026-12-10' }),
    ]
    expect(findRate(tariffs, 'A1', pinSite('411001'), pinSite('110001'), null, ASOF)).toMatchObject({ rateAmount: 35000 })
    // On 2026-07-01 the version that started most recently (2026-01-01) has ended on 2026-06-01: no rate.
    expect(findRate(tariffs, 'A1', pinSite('411001'), pinSite('110001'), null, '2026-07-01')).toBeNull()
  })

  it('never PIN-matches a rate of another agreement', () => {
    const tariffs = [rate({ agreementId: 'A2', originPincode: '411001', destinationPincode: '110001' })]
    expect(findRate(tariffs, 'A1', pinSite('411001'), pinSite('110001'), null, ASOF)).toBeNull()
  })

  it('still prices a planned load by place name, which has no PIN codes', () => {
    const tariffs = [
      rate({ originLabel: 'Hub', destinationLabel: 'Hub 2', originPincode: '411001', destinationPincode: '110001', rateAmount: 37000 }),
      rate({ rateAmount: 42000 }),
    ]
    const r = loadFreight({
      tariffs,
      agreementIds: ['A1'],
      pickup: { label: 'Chakan Plant', city: 'Pune' },
      drop: { label: 'Okhla DC', city: 'Delhi' },
      vehicleType: null,
      totalKg: 0,
      asOf: ASOF,
    })
    expect(r).toEqual({ kind: 'priced', basis: 'per_trip', rate: 42000, amount: 42000 })
  })
})

describe('quoteFreight by PIN code', () => {
  it('prices a PIN-only quote from a PIN-matched rate, with no place names', () => {
    const tariffs: FreightTariff[] = [rate({ originPincode: '411001', destinationPincode: '110001', rateAmount: 37000 })]
    expect(
      quoteFreight({ tariffs, agreementId: 'A1', pickupPin: '411001', dropPin: '110001', vehicleType: 'eicher_14ft', weightKg: null, distanceKm: 1000, asOf: ASOF }),
    ).toEqual({ kind: 'priced', basis: 'per_trip', rate: 37000, amount: 37000 })
  })

  it('prefers the PIN match over a place-name fallback the user typed', () => {
    const tariffs: FreightTariff[] = [
      rate({ originLabel: 'Pune', destinationLabel: 'Delhi', rateAmount: 42000 }),
      rate({ originLabel: 'Hub', destinationLabel: 'Hub 2', originPincode: '411001', destinationPincode: '110001', rateAmount: 37000 }),
    ]
    expect(
      quoteFreight({
        tariffs,
        agreementId: 'A1',
        pickupPin: '411001',
        dropPin: '110001',
        pickupName: 'Pune',
        dropName: 'Delhi',
        vehicleType: 'eicher_14ft',
        weightKg: null,
        distanceKm: 1000,
        asOf: ASOF,
      }),
    ).toEqual({ kind: 'priced', basis: 'per_trip', rate: 37000, amount: 37000 })
  })

  it('uses the place-name fallback when no rate carries the PIN pair', () => {
    const tariffs: FreightTariff[] = [rate({ originLabel: 'Pune', destinationLabel: 'Delhi', rateAmount: 42000 })]
    expect(
      quoteFreight({
        tariffs,
        agreementId: 'A1',
        pickupPin: '411001',
        dropPin: '110001',
        pickupName: 'Pune',
        dropName: 'Delhi',
        vehicleType: 'eicher_14ft',
        weightKg: null,
        distanceKm: 1000,
        asOf: ASOF,
      }),
    ).toEqual({ kind: 'priced', basis: 'per_trip', rate: 42000, amount: 42000 })
  })
})

describe('freightTariffFromRow carries the PIN codes', () => {
  it('maps origin and destination PIN codes from the API row', () => {
    expect(
      freightTariffFromRow({
        id: 't1',
        agreement_id: 'A1',
        origin_label: 'Pune',
        destination_label: 'Delhi',
        origin_pincode: '411001',
        destination_pincode: '110001',
        vehicle_type: null,
        rate_basis: 'per_trip',
        rate_amount: 42000,
        effective_from: '2026-11-01',
        effective_to: null,
      }),
    ).toMatchObject({ originPincode: '411001', destinationPincode: '110001' })
  })
})
