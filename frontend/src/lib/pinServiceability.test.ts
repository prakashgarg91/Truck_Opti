import { describe, expect, it } from 'vitest'
import type { FreightTariff } from './loadFreight'
import { clientPinCoverage, isLaneActive, pinPairLanes, pinServiceability } from './pinServiceability'

const lane = (overrides: Partial<FreightTariff> = {}): FreightTariff => ({
  agreementId: 'A1',
  originLabel: 'Hub North',
  destinationLabel: 'Hub South',
  originPincode: '411001',
  destinationPincode: '110001',
  vehicleType: 'eicher_14ft',
  rateBasis: 'per_trip',
  rateAmount: 37000,
  effectiveFrom: '2026-11-01',
  effectiveTo: null,
  ...overrides,
})

const ASOF = '2026-12-03'
const base = {
  pickupPin: '411001',
  dropPin: '110001',
  pickupLocated: true,
  dropLocated: true,
  agreementId: 'A1',
  clientName: 'Acme Logistics',
  vehicleType: 'eicher_14ft',
  asOf: ASOF,
}

describe('isLaneActive', () => {
  it('is active from the start date up to, not including, the end date', () => {
    expect(isLaneActive(lane(), ASOF)).toBe(true)
    expect(isLaneActive(lane({ effectiveFrom: ASOF }), ASOF)).toBe(true)
    expect(isLaneActive(lane({ effectiveTo: ASOF }), ASOF)).toBe(false)
    expect(isLaneActive(lane({ effectiveTo: '2026-12-04' }), ASOF)).toBe(true)
  })

  it('is not active before it starts', () => {
    expect(isLaneActive(lane({ effectiveFrom: '2026-12-10' }), ASOF)).toBe(false)
  })
})

describe('pinPairLanes', () => {
  it('matches only lanes that carry both PIN codes, in the same direction', () => {
    const tariffs = [
      lane(),
      lane({ originPincode: '110001', destinationPincode: '411001' }),
      lane({ destinationPincode: null }),
      lane({ originPincode: null, destinationPincode: null, originLabel: '411001', destinationLabel: '110001' }),
    ]
    expect(pinPairLanes(tariffs, '411001', '110001')).toHaveLength(1)
  })
})

describe('pinServiceability', () => {
  it('is serviceable by an active lane and reports the lane and client', () => {
    const result = pinServiceability({ ...base, tariffs: [lane()] })
    expect(result).toMatchObject({ kind: 'serviceable', clientName: 'Acme Logistics', lane: { effectiveFrom: '2026-11-01', vehicleType: 'eicher_14ft' } })
  })

  it('accepts an any-vehicle lane for the chosen vehicle', () => {
    expect(pinServiceability({ ...base, tariffs: [lane({ vehicleType: null })] })).toMatchObject({ kind: 'serviceable' })
  })

  it('is not serviceable for a vehicle mismatch and says the client has a lane for another vehicle', () => {
    expect(pinServiceability({ ...base, tariffs: [lane({ vehicleType: 'tata_407' })] })).toEqual({
      kind: 'no_active_lane',
      clientName: 'Acme Logistics',
      reason: 'other_vehicle',
    })
  })

  it('is not serviceable for an expired lane', () => {
    expect(pinServiceability({ ...base, tariffs: [lane({ effectiveFrom: '2026-01-01', effectiveTo: '2026-06-01' })] })).toEqual({
      kind: 'no_active_lane',
      clientName: 'Acme Logistics',
      reason: 'expired',
    })
  })

  it('is not serviceable for a lane that starts later', () => {
    expect(pinServiceability({ ...base, tariffs: [lane({ effectiveFrom: '2026-12-10' })] })).toEqual({
      kind: 'no_active_lane',
      clientName: 'Acme Logistics',
      reason: 'not_started',
    })
  })

  it('reports no lane when no client lane carries the PIN pair', () => {
    expect(pinServiceability({ ...base, tariffs: [] })).toEqual({ kind: 'no_active_lane', clientName: 'Acme Logistics', reason: 'no_lane' })
  })

  it('does not count a lane of another client', () => {
    expect(pinServiceability({ ...base, tariffs: [lane({ agreementId: 'A2' })] })).toMatchObject({ kind: 'no_active_lane', reason: 'no_lane' })
  })

  it('does not count a place-name lane as serviceability (PIN-only)', () => {
    const cityLane = lane({ originPincode: null, destinationPincode: null, originLabel: 'Pune', destinationLabel: 'Delhi' })
    expect(pinServiceability({ ...base, tariffs: [cityLane] })).toMatchObject({ kind: 'no_active_lane', reason: 'no_lane' })
  })

  it('reports PINs unknown when a PIN is not in the table, naming the missing side', () => {
    expect(pinServiceability({ ...base, dropLocated: false, tariffs: [] })).toEqual({ kind: 'pins_unknown', missing: ['drop'] })
    expect(pinServiceability({ ...base, pickupLocated: false, dropLocated: false, tariffs: [] })).toEqual({
      kind: 'pins_unknown',
      missing: ['pickup', 'drop'],
    })
  })

  it('still reports serviceable when a lane exists, even if a PIN is missing from the table', () => {
    expect(pinServiceability({ ...base, pickupLocated: false, tariffs: [lane()] })).toMatchObject({ kind: 'serviceable' })
  })
})

describe('clientPinCoverage', () => {
  const clients = [
    { id: 'A1', client_name: 'Acme Logistics', status: 'active' },
    { id: 'A2', client_name: 'Beta Freight', status: 'active' },
    { id: 'A3', client_name: 'Gamma Cargo', status: 'inactive' },
    { id: 'A4', client_name: 'Delta Movers', status: 'active' },
  ]

  it('lists every client with an active lane for the PIN pair, any vehicle, and the vehicles it covers', () => {
    const tariffs = [
      lane({ agreementId: 'A1', vehicleType: 'eicher_14ft', effectiveFrom: '2026-11-01' }),
      lane({ agreementId: 'A1', vehicleType: 'tata_407', effectiveFrom: '2026-10-01' }),
      lane({ agreementId: 'A2', vehicleType: null, effectiveFrom: '2026-09-01' }),
    ]
    const rows = clientPinCoverage({ clients, tariffs, pickupPin: '411001', dropPin: '110001', asOf: ASOF })
    expect(rows.find((r) => r.agreementId === 'A1')).toMatchObject({
      status: 'active',
      activeVehicleTypes: ['eicher_14ft', 'tata_407'],
      activeFrom: '2026-10-01',
    })
    expect(rows.find((r) => r.agreementId === 'A2')).toMatchObject({ status: 'active', activeVehicleTypes: [null] })
  })

  it('marks a client whose only lane has expired, and a client with no lane', () => {
    const tariffs = [lane({ agreementId: 'A3', effectiveFrom: '2026-01-01', effectiveTo: '2026-06-01' })]
    const rows = clientPinCoverage({ clients, tariffs, pickupPin: '411001', dropPin: '110001', asOf: ASOF })
    expect(rows.find((r) => r.agreementId === 'A3')).toMatchObject({ status: 'inactive_lane', activeVehicleTypes: [], activeFrom: null, clientStatus: 'inactive' })
    expect(rows.find((r) => r.agreementId === 'A4')).toMatchObject({ status: 'no_lane' })
  })

  it('keeps clients with a lane for other PIN codes out of this PIN pair', () => {
    const tariffs = [lane({ agreementId: 'A2', originPincode: '400001' })]
    const rows = clientPinCoverage({ clients, tariffs, pickupPin: '411001', dropPin: '110001', asOf: ASOF })
    expect(rows.find((r) => r.agreementId === 'A2')).toMatchObject({ status: 'no_lane' })
  })

  it('keeps the client order given', () => {
    const rows = clientPinCoverage({ clients, tariffs: [], pickupPin: '411001', dropPin: '110001', asOf: ASOF })
    expect(rows.map((r) => r.agreementId)).toEqual(['A1', 'A2', 'A3', 'A4'])
  })
})
