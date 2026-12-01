import { describe, expect, it } from 'vitest'
import { fuelEfficiencyReport, fuelEfficiencyReportCsv } from './fuelEfficiencyReport'
import type { FuelLogRow, TruckRow } from '../../services/agencyFleetCareApi'

const truck = (id: string, rcNumber: string): TruckRow => ({ id, rc_number: rcNumber, vehicle_type: 'tipper' })

const log = (truckId: string, odometerKm: number, litres: number, pricePerLitre: number): FuelLogRow => ({
  id: `${truckId}-${odometerKm}`,
  truck_id: truckId,
  filled_on: '2026-11-20',
  litres,
  price_per_litre: pricePerLitre,
  total_amount: Math.round(litres * pricePerLitre * 100) / 100,
  odometer_km: odometerKm,
  station: null,
  payment_mode: null,
  receipt_ref: null,
  created_at: '2026-11-20T10:00:00Z',
})

describe('fuelEfficiencyReport', () => {
  it('returns an empty report for empty or missing input', () => {
    const empty = fuelEfficiencyReport({ trucks: [], fuelLogs: [] })
    expect(empty).toEqual({ rows: [], fleetMedianKmPerLitre: null, fleetAveragePricePerLitre: null, fleetTotalLitres: 0 })
    expect(fuelEfficiencyReport(undefined)).toEqual(empty)
    expect(fuelEfficiencyReportCsv(empty)).toBe(
      'Truck,Fills,Km per litre,Average price per litre (INR),Total litres,Low efficiency\r\n',
    )
  })

  it('never flags when fewer than three trucks have a km per litre', () => {
    const report = fuelEfficiencyReport({
      trucks: [truck('T1', 'KA01'), truck('T2', 'KA02')],
      fuelLogs: [
        log('T1', 1000, 50, 90),
        log('T1', 2000, 100, 90),
        log('T2', 1000, 50, 90),
        log('T2', 1250, 100, 90),
      ],
    })
    expect(report.fleetMedianKmPerLitre).toBe(6.25)
    expect(report.rows.map((r) => r.lowEfficiency)).toEqual([false, false])
  })

  it('does not flag a truck exactly fifteen percent below the fleet median', () => {
    const report = fuelEfficiencyReport({
      trucks: [truck('A', 'A1'), truck('B', 'B1'), truck('C', 'C1')],
      fuelLogs: [
        log('A', 1000, 50, 90),
        log('A', 2000, 100, 90),
        log('B', 5000, 50, 90),
        log('B', 6000, 100, 90),
        log('C', 100, 10, 90),
        log('C', 950, 100, 90),
      ],
    })
    expect(report.fleetMedianKmPerLitre).toBe(10)
    expect(report.rows.map((r) => [r.truckId, r.kmPerLitre, r.lowEfficiency])).toEqual([
      ['C', 8.5, false],
      ['A', 10, false],
      ['B', 10, false],
    ])
  })

  it('flags a truck more than fifteen percent below the fleet median', () => {
    const report = fuelEfficiencyReport({
      trucks: [truck('A', 'A1'), truck('B', 'B1'), truck('C', 'C1')],
      fuelLogs: [
        log('A', 1000, 50, 90),
        log('A', 2000, 100, 90),
        log('B', 5000, 50, 90),
        log('B', 6000, 100, 90),
        log('C', 100, 10, 90),
        log('C', 940, 100, 90),
      ],
    })
    expect(report.rows.map((r) => [r.truckId, r.kmPerLitre, r.lowEfficiency])).toEqual([
      ['C', 8.4, true],
      ['A', 10, false],
      ['B', 10, false],
    ])
  })

  it('gives a truck with a single fill a null km per litre and sorts it last', () => {
    const report = fuelEfficiencyReport({
      trucks: [truck('T1', 'KA01'), truck('T2', 'KA02')],
      fuelLogs: [log('T1', 1000, 100, 90), log('T1', 1900, 100, 90), log('T2', 500, 60, 95)],
    })
    const t2 = report.rows.find((r) => r.truckId === 'T2')!
    expect(t2).toMatchObject({ fills: 1, kmPerLitre: null, averagePricePerLitre: 95, totalLitres: 60, lowEfficiency: false })
    expect(report.rows.map((r) => r.truckId)).toEqual(['T1', 'T2'])
  })

  it('sorts worst efficiency first, unknown efficiency last, ties by truck id', () => {
    const report = fuelEfficiencyReport({
      trucks: [truck('A', 'KA01'), truck('B', 'KA02'), truck('C', 'KA03'), truck('D', 'KA04')],
      fuelLogs: [
        log('A', 100, 40, 90),
        log('B', 1000, 100, 90),
        log('B', 1800, 100, 90),
        log('C', 3000, 100, 90),
        log('C', 4200, 100, 90),
        log('D', 2000, 100, 90),
        log('D', 3600, 200, 90),
      ],
    })
    expect(report.rows.map((r) => r.truckId)).toEqual(['B', 'D', 'C', 'A'])
  })

  it('weights the fleet average price per litre by litres bought', () => {
    const report = fuelEfficiencyReport({
      trucks: [truck('T1', 'KA01'), truck('T2', 'KA02')],
      fuelLogs: [log('T1', 1000, 100, 90), log('T2', 500, 50, 100)],
    })
    expect(report.fleetAveragePricePerLitre).toBe(93.33)
    expect(report.fleetTotalLitres).toBe(150)
    expect(report.rows.find((r) => r.truckId === 'T1')!.averagePricePerLitre).toBe(90)
    expect(report.rows.find((r) => r.truckId === 'T2')!.averagePricePerLitre).toBe(100)
  })

  it('never throws on malformed rows', () => {
    expect(fuelEfficiencyReport({ trucks: [], fuelLogs: [{} as FuelLogRow] }).rows).toEqual([])
    const partial = fuelEfficiencyReport({ trucks: [], fuelLogs: [{ id: 'l1', truck_id: 'T1' } as FuelLogRow] })
    expect(partial.rows[0]).toMatchObject({
      truckId: 'T1',
      fills: 1,
      kmPerLitre: null,
      averagePricePerLitre: null,
      totalLitres: 0,
      lowEfficiency: false,
    })
  })
})

describe('fuelEfficiencyReportCsv', () => {
  it('neutralises a leading = so a spreadsheet cannot run it as a formula', () => {
    const report = fuelEfficiencyReport({
      trucks: [truck('T1', '=SUM(A1:A2)')],
      fuelLogs: [log('T1', 1000, 50, 90), log('T1', 1500, 50, 90)],
    })
    const csv = fuelEfficiencyReportCsv(report)
    const dataLine = csv.split('\r\n')[1]
    expect(dataLine).toContain("'=SUM(A1:A2)")
    expect(dataLine.startsWith('=')).toBe(false)
  })
})
