import { describe, expect, it } from 'vitest'
import { findRate, loadFreight, rupees, todayInIndia, type FreightTariff } from './loadFreight'

const rate = (overrides: Partial<FreightTariff> = {}): FreightTariff => ({
  agreementId: 'A1',
  originLabel: 'Pune',
  destinationLabel: 'Delhi',
  vehicleType: null,
  rateBasis: 'per_trip',
  rateAmount: 42000,
  effectiveFrom: '2026-11-01',
  effectiveTo: null,
  ...overrides,
})

const pune = { label: 'Chakan Plant', city: 'Pune' }
const delhi = { label: 'Okhla DC', city: ' DELHI ' }
const base = { agreementIds: ['A1'], pickup: pune, drop: delhi, vehicleType: 'eicher_14ft', totalKg: 2500, asOf: '2026-12-03' }

describe('loadFreight', () => {
  it('prices a per-trip rate matched on the site cities, ignoring case and spaces', () => {
    expect(loadFreight({ ...base, tariffs: [rate()] })).toEqual({ kind: 'priced', basis: 'per_trip', rate: 42000, amount: 42000 })
  })

  it('prices a per-tonne rate by the load weight', () => {
    const r = loadFreight({ ...base, tariffs: [rate({ rateBasis: 'per_tonne', rateAmount: 1800 })] })
    expect(r).toEqual({ kind: 'priced', basis: 'per_tonne', rate: 1800, amount: 4500 })
  })

  it('returns a per-km rate alone because the plan has no distance', () => {
    expect(loadFreight({ ...base, tariffs: [rate({ rateBasis: 'per_km', rateAmount: 55 })] })).toEqual({ kind: 'per_km', rate: 55 })
  })

  it('prefers the rate for the truck type over an any-vehicle rate', () => {
    const tariffs = [rate({ rateAmount: 40000 }), rate({ vehicleType: 'eicher_14ft', rateAmount: 38000 })]
    expect(loadFreight({ ...base, tariffs })).toMatchObject({ amount: 38000 })
  })

  it('ignores a rate for another truck type', () => {
    expect(loadFreight({ ...base, tariffs: [rate({ vehicleType: 'tata_407' })] })).toEqual({ kind: 'none', reason: 'no_rate' })
  })

  it('matches a site by its label when its city has no rate', () => {
    const tariffs = [rate({ originLabel: 'chakan plant', destinationLabel: 'okhla dc', rateAmount: 39000 })]
    expect(loadFreight({ ...base, tariffs })).toMatchObject({ amount: 39000 })
  })

  it('uses the newest version in force and none that has ended or not started', () => {
    const tariffs = [
      rate({ rateAmount: 30000, effectiveFrom: '2026-01-01' }),
      rate({ rateAmount: 35000, effectiveFrom: '2026-11-01' }),
      rate({ rateAmount: 99000, effectiveFrom: '2026-12-10' }),
    ]
    expect(loadFreight({ ...base, tariffs })).toMatchObject({ amount: 35000 })
    expect(findRate([rate({ effectiveTo: '2026-12-03' })], 'A1', pune, delhi, null, '2026-12-03')).toBeNull()
    expect(findRate([rate({ effectiveTo: '2026-12-04' })], 'A1', pune, delhi, null, '2026-12-03')).not.toBeNull()
  })

  it('uses only the client agreement of the load', () => {
    expect(loadFreight({ ...base, tariffs: [rate({ agreementId: 'A2' })] })).toEqual({ kind: 'none', reason: 'no_rate' })
  })

  it('gives no single price when the load mixes two clients', () => {
    expect(loadFreight({ ...base, agreementIds: ['A1', 'A2', 'A1'], tariffs: [rate()] })).toEqual({ kind: 'none', reason: 'mixed_clients' })
  })

  it('needs both sites', () => {
    expect(loadFreight({ ...base, drop: undefined, tariffs: [rate()] })).toEqual({ kind: 'none', reason: 'no_site' })
  })
})

describe('helpers', () => {
  it('formats rupees the Indian way', () => {
    expect(rupees(142500)).toBe('₹1,42,500')
    expect(rupees(4500.5)).toBe('₹4,500.5')
  })

  it('takes today in India, which is already tomorrow late in the UTC evening', () => {
    expect(todayInIndia(new Date('2026-12-03T19:00:00Z'))).toBe('2026-12-04')
    expect(todayInIndia(new Date('2026-12-03T10:00:00Z'))).toBe('2026-12-03')
  })
})
