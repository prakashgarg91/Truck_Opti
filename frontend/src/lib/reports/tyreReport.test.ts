import { describe, expect, it } from 'vitest'
import { tyreReport, tyreReportCsv } from './tyreReport'
import type { TruckRow, TyreEventRow, TyreRow } from '../../services/agencyFleetCareApi'

const truck = (id: string, rcNumber: string): TruckRow => ({ id, rc_number: rcNumber, vehicle_type: 'tipper' })

const tyre = (id: string, over: Partial<TyreRow> = {}): TyreRow => ({
  id,
  serial_no: id,
  brand: 'MRF',
  size: '10.00R20',
  purchase_date: '2026-10-01',
  cost: 18000,
  status: 'stock',
  truck_id: null,
  position: null,
  version: 1,
  created_at: '2026-10-01T00:00:00Z',
  ...over,
})

const event = (
  tyreId: string,
  over: Partial<TyreEventRow> & Pick<TyreEventRow, 'event' | 'event_on'>
): TyreEventRow => ({
  id: `ev-${tyreId}-${over.event}-${over.event_on}`,
  tyre_id: tyreId,
  truck_id: null,
  position: null,
  odometer_km: null,
  notes: null,
  created_at: `${over.event_on}T00:00:00Z`,
  ...over,
})

describe('tyreReport', () => {
  it('returns no rows and no brands for empty input, without throwing', () => {
    const report = tyreReport({ tyres: [], tyreEvents: [], trucks: [] })
    expect(report.rows).toEqual([])
    expect(report.brands).toEqual([])

    // Malformed input: missing arrays entirely must not throw either.
    expect(() => tyreReport({})).not.toThrow()
    expect(tyreReport({}).rows).toEqual([])
  })

  it('gives a tyre with no events life 0 and no cost per 1000 km', () => {
    const report = tyreReport({
      tyres: [tyre('TY1', { status: 'fitted', truck_id: 'T1', position: 'FL' })],
      tyreEvents: [],
      trucks: [truck('T1', 'MH12AB1234')],
    })
    expect(report.rows[0]).toMatchObject({
      lifeKm: 0,
      costPerThousandKm: null,
      currentTruckRc: 'MH12AB1234',
      currentPosition: 'FL',
    })
  })

  it('includes stock and retired tyres, not only fitted ones', () => {
    const report = tyreReport({ tyres: [tyre('TY1', { status: 'fitted' }), tyre('TY2', { status: 'retired' })] })
    expect(report.rows.map((r) => r.status)).toEqual(['fitted', 'retired'])
    // Retired: nothing is fitted now.
    expect(report.rows[1].currentTruckRc).toBeNull()
    expect(report.rows[1].currentPosition).toBeNull()
  })

  it('computes life km from the events and cost per 1000 km from the purchase cost', () => {
    const report = tyreReport({
      tyres: [tyre('TY1', { cost: 18000, status: 'retired' })],
      tyreEvents: [
        event('TY1', { event: 'fit', event_on: '2026-01-01', truck_id: 'T1', position: 'FL', odometer_km: 10000 }),
        event('TY1', { event: 'remove', event_on: '2026-03-01', truck_id: 'T1', odometer_km: 16000 }),
        event('TY1', { event: 'fit', event_on: '2026-04-01', truck_id: 'T2', position: 'RR', odometer_km: 17000 }),
        // A rotate keeps the same run; its odometer is the latest reading of the current fit.
        event('TY1', { event: 'rotate', event_on: '2026-05-01', truck_id: 'T2', position: 'RR2', odometer_km: 20000 }),
      ],
      trucks: [],
    })
    // 6000 km on the first truck plus 3000 km on the second.
    expect(report.rows[0].lifeKm).toBe(9000)
    // 18000 rupees over 9000 km = 2000 rupees per 1000 km.
    expect(report.rows[0].costPerThousandKm).toBe(2000)
  })

  it('orders events by event date before computing life', () => {
    const report = tyreReport({
      tyres: [tyre('TY1')],
      tyreEvents: [
        event('TY1', { event: 'remove', event_on: '2026-03-01', odometer_km: 16000 }),
        event('TY1', { event: 'fit', event_on: '2026-01-01', odometer_km: 10000 }),
      ],
      trucks: [],
    })
    expect(report.rows[0].lifeKm).toBe(6000)
  })

  it('ignores tyres with no life km in the brand averages and sorts brands best-first', () => {
    const report = tyreReport({
      tyres: [
        tyre('A1', { brand: 'Apollo', cost: 20000 }), // never fitted: 0 life
        tyre('A2', { brand: 'Apollo', cost: 30000 }), // never fitted: 0 life
        tyre('M1', { brand: 'MRF', cost: 18000 }),
        tyre('M2', { brand: 'MRF', cost: 22000 }),
        tyre('J1', { brand: 'JK', cost: 9000 }),
      ],
      tyreEvents: [
        // MRF: M1 runs 90000 km (200 per 1000), M2 runs 55000 km (400 per 1000).
        event('M1', { event: 'fit', event_on: '2026-01-01', odometer_km: 0 }),
        event('M1', { event: 'remove', event_on: '2026-06-01', odometer_km: 90000 }),
        event('M2', { event: 'fit', event_on: '2026-01-01', odometer_km: 0 }),
        event('M2', { event: 'remove', event_on: '2026-03-01', odometer_km: 55000 }),
        // JK: 9000 rupees over 25000 km = 360 per 1000.
        event('J1', { event: 'fit', event_on: '2026-01-01', odometer_km: 0 }),
        event('J1', { event: 'remove', event_on: '2026-02-01', odometer_km: 25000 }),
      ],
      trucks: [],
    })
    expect(report.brands).toEqual([
      { brand: 'MRF', tyreCount: 2, averageLifeKm: 72500, averageCostPerThousandKm: 300 },
      { brand: 'JK', tyreCount: 1, averageLifeKm: 25000, averageCostPerThousandKm: 360 },
      { brand: 'Apollo', tyreCount: 2, averageLifeKm: null, averageCostPerThousandKm: null },
    ])
  })

  it('leaves the RC blank when the fitted truck is not in the truck list', () => {
    const report = tyreReport({
      tyres: [tyre('TY1', { status: 'fitted', truck_id: 'TX', position: 'FL' })],
      trucks: [truck('T1', 'MH12AB1234')],
    })
    expect(report.rows[0].currentTruckRc).toBeNull()
    expect(report.rows[0].currentPosition).toBe('FL')
  })

  it('treats non-finite costs and odometers as zero instead of poisoning the row', () => {
    const report = tyreReport({
      tyres: [tyre('TY1', { cost: NaN })],
      tyreEvents: [
        event('TY1', { event: 'fit', event_on: '2026-01-01', odometer_km: NaN }),
        event('TY1', { event: 'remove', event_on: '2026-02-01', odometer_km: NaN }),
      ],
      trucks: [],
    })
    expect(report.rows[0]).toMatchObject({ purchaseCost: 0, lifeKm: 0, costPerThousandKm: null })
  })
})

describe('tyreReportCsv', () => {
  it('renders both section headers even for an empty report', () => {
    const csv = tyreReportCsv({ rows: [], brands: [] })
    expect(csv).toBe(
      'Serial,Brand,Size,Status,Purchase cost (INR),Life km,Cost per 1000 km (INR),Current truck,Position\r\n' +
        '\r\n' +
        'Brand,Tyres,Average life km,Average cost per 1000 km (INR)\r\n'
    )
  })

  it('escapes a serial with a comma and a brand starting with =, and leaves blanks empty', () => {
    const csv = tyreReportCsv(
      tyreReport({
        tyres: [
          tyre('TY1', { serial_no: 'SER,001', brand: '=CMD', status: 'fitted', truck_id: 'T1', position: 'FL' }),
          tyre('TY2', { serial_no: 'SER002' }),
        ],
        tyreEvents: [
          event('TY1', { event: 'fit', event_on: '2026-01-01', odometer_km: 10000 }),
          event('TY1', { event: 'remove', event_on: '2026-06-01', odometer_km: 19000 }),
        ],
        trucks: [truck('T1', 'MH12AB1234')],
      })
    )
    const lines = csv.split('\r\n')
    // TY1: 18000 rupees over 9000 km = 2000 per 1000; the comma serial is quoted, the = brand guarded.
    expect(lines[1]).toBe('"SER,001",\'=CMD,10.00R20,fitted,18000.00,9000,2000.00,MH12AB1234,FL')
    // TY2: nothing fitted and no life, so those cells stay empty.
    expect(lines[2]).toBe('SER002,MRF,10.00R20,stock,18000.00,0,,,')
    // Blank separator, then the brand summary: =CMD first (2000 per 1000), MRF has no life at all.
    expect(lines[4]).toBe('Brand,Tyres,Average life km,Average cost per 1000 km (INR)')
    expect(lines[5]).toBe("'=CMD,1,9000,2000.00")
    expect(lines[6]).toBe('MRF,1,,')
    expect(csv.endsWith('\r\n')).toBe(true)
  })
})
