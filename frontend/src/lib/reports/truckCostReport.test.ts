import { describe, expect, it } from 'vitest'
import { truckCostReport, truckCostReportCsv } from './truckCostReport'
import type { FuelLogRow, TruckRow, TyreEventRow, TyreRow } from '../../services/agencyFleetCareApi'
import type { ExpenseRow } from '../../services/agencyExpensesApi'

const truck = (id: string, rcNumber: string): TruckRow => ({ id, rc_number: rcNumber, vehicle_type: 'tipper' })

const log = (over: Partial<FuelLogRow> & Pick<FuelLogRow, 'truck_id' | 'filled_on'>): FuelLogRow => ({
  id: 'log',
  litres: 0,
  price_per_litre: 0,
  total_amount: 0,
  odometer_km: 0,
  station: null,
  payment_mode: null,
  receipt_ref: null,
  created_at: '2026-11-01T00:00:00Z',
  ...over,
})

const tyre = (id: string, cost: number): TyreRow => ({
  id,
  serial_no: id,
  brand: 'MRF',
  size: '10.00R20',
  purchase_date: '2026-10-01',
  cost,
  status: 'fitted',
  truck_id: null,
  position: null,
  version: 1,
  created_at: '2026-10-01T00:00:00Z',
})

const fit = (tyreId: string, truckId: string, eventOn: string): TyreEventRow => ({
  id: `fit-${tyreId}-${truckId}-${eventOn}`,
  tyre_id: tyreId,
  truck_id: truckId,
  event: 'fit',
  position: 'FL',
  odometer_km: 1000,
  event_on: eventOn,
  notes: null,
  created_at: `${eventOn}T00:00:00Z`,
})

const expense = (over: Partial<ExpenseRow> & Pick<ExpenseRow, 'truck_id' | 'spent_on'>): ExpenseRow => ({
  id: 'exp',
  category: 'toll',
  amount_paise: 0,
  note: null,
  created_at: '2026-11-01T00:00:00Z',
  ...over,
})

const RANGE = { from: '2026-11-01', to: '2026-11-30' }

describe('truckCostReport', () => {
  it('returns no rows and zero totals for empty input, without throwing', () => {
    const report = truckCostReport({ ...RANGE, trucks: [], fuelLogs: [], tyres: [], tyreEvents: [], expenses: [] })
    expect(report.rows).toEqual([])
    expect(report.totals).toEqual({
      litres: 0,
      fuelCost: 0,
      otherExpensesCost: 0,
      tyrePurchaseCost: 0,
      totalCost: 0,
      kmRun: 0,
      costPerKm: null,
    })

    // Malformed input: missing arrays entirely must not throw either.
    expect(() => truckCostReport(RANGE)).not.toThrow()
    expect(truckCostReport(RANGE).rows).toEqual([])
  })

  it('still lists a truck with no activity in the range with zeros', () => {
    const report = truckCostReport({
      ...RANGE,
      trucks: [truck('T1', 'MH12AB1234'), truck('T2', 'MH14CD5678')],
      fuelLogs: [log({ truck_id: 'T1', filled_on: '2026-11-10', litres: 40, total_amount: 4000, odometer_km: 1000 })],
      tyres: [],
      tyreEvents: [],
      expenses: [],
    })
    expect(report.rows.map((r) => r.truckId)).toEqual(['T1', 'T2'])
    expect(report.rows[1]).toMatchObject({
      rcNumber: 'MH14CD5678',
      litres: 0,
      fuelCost: 0,
      otherExpensesCost: 0,
      tyrePurchaseCost: 0,
      totalCost: 0,
      kmRun: 0,
      costPerKm: null,
    })
  })

  it('includes both boundary days and excludes days outside the range', () => {
    const report = truckCostReport({
      ...RANGE,
      trucks: [truck('T1', 'MH12AB1234')],
      fuelLogs: [
        log({ truck_id: 'T1', filled_on: '2026-10-31', litres: 11, total_amount: 1100, odometer_km: 100 }),
        log({ truck_id: 'T1', filled_on: '2026-11-01', litres: 20, total_amount: 2000, odometer_km: 1000 }),
        log({ truck_id: 'T1', filled_on: '2026-11-30', litres: 30, total_amount: 3000, odometer_km: 1600 }),
        log({ truck_id: 'T1', filled_on: '2026-12-01', litres: 40, total_amount: 4000, odometer_km: 9999 }),
      ],
      tyres: [tyre('TY1', 18000), tyre('TY2', 19000), tyre('TY3', 20000)],
      tyreEvents: [
        fit('TY1', 'T1', '2026-10-31'), // before the range
        fit('TY2', 'T1', '2026-11-01'), // first boundary day
        fit('TY3', 'T1', '2026-11-30'), // last boundary day
      ],
      expenses: [
        expense({ truck_id: 'T1', spent_on: '2026-10-31', amount_paise: 11111 }),
        expense({ truck_id: 'T1', spent_on: '2026-11-30', amount_paise: 50050 }),
        expense({ truck_id: 'T1', spent_on: '2026-12-01', amount_paise: 22222 }),
      ],
    })
    expect(report.rows[0]).toEqual({
      truckId: 'T1',
      rcNumber: 'MH12AB1234',
      litres: 50,
      fuelCost: 5000,
      // 50050 paise -> 500.50 rupees
      otherExpensesCost: 500.5,
      // TY2 and TY3 were fitted inside the range; TY1 before it.
      tyrePurchaseCost: 39000,
      totalCost: 44500.5,
      // 1600 - 1000 over the two in-range logs.
      kmRun: 600,
      // 44500.5 / 600 = 74.1675 -> 74.17
      costPerKm: 74.17,
    })
  })

  it('computes cost per km from the total cost and the odometer spread', () => {
    const report = truckCostReport({
      ...RANGE,
      trucks: [truck('T1', 'MH12AB1234'), truck('T2', 'MH14CD5678')],
      fuelLogs: [
        log({ truck_id: 'T1', filled_on: '2026-11-01', litres: 40, total_amount: 4000, odometer_km: 1000 }),
        log({ truck_id: 'T1', filled_on: '2026-11-20', litres: 50, total_amount: 5000, odometer_km: 1600 }),
        // One fill only: no distance, so no cost per km even though money was spent.
        log({ truck_id: 'T2', filled_on: '2026-11-05', litres: 80, total_amount: 8000, odometer_km: 2000 }),
      ],
      tyres: [],
      tyreEvents: [],
      expenses: [],
    })
    const t1 = report.rows.find((r) => r.truckId === 'T1')!
    expect(t1.kmRun).toBe(600)
    expect(t1.totalCost).toBe(9000)
    expect(t1.costPerKm).toBe(15)
    const t2 = report.rows.find((r) => r.truckId === 'T2')!
    expect(t2.kmRun).toBe(0)
    expect(t2.costPerKm).toBeNull()

    // Totals aggregate every row; 9000 + 8000 over 600 km = 28.33 per km.
    expect(report.totals).toMatchObject({ litres: 170, fuelCost: 17000, totalCost: 17000, kmRun: 600, costPerKm: 28.33 })
  })

  it('converts expense paise to rupees and keeps fuel expenses out of other expenses', () => {
    const report = truckCostReport({
      ...RANGE,
      trucks: [truck('T1', 'MH12AB1234')],
      fuelLogs: [log({ truck_id: 'T1', filled_on: '2026-11-10', litres: 10, total_amount: 1000, odometer_km: 500 })],
      tyres: [],
      tyreEvents: [],
      expenses: [
        expense({ truck_id: 'T1', spent_on: '2026-11-11', category: 'toll', amount_paise: 25050 }),
        expense({ truck_id: 'T1', spent_on: '2026-11-12', category: 'maintenance', amount_paise: 10100 }),
        // Fuel expense: goes to the fuel column, not other expenses.
        expense({ truck_id: 'T1', spent_on: '2026-11-13', category: 'fuel', amount_paise: 50000 }),
        // No truck, so it belongs to no row.
        expense({ truck_id: null, spent_on: '2026-11-14', amount_paise: 50000 }),
      ],
    })
    expect(report.rows[0].otherExpensesCost).toBe(351.5)
    expect(report.rows[0].fuelCost).toBe(1500)
    expect(report.rows[0].totalCost).toBe(1851.5)
  })

  it('adds fuel expense entries to the fuel cost without changing litres, and only inside the range', () => {
    const report = truckCostReport({
      ...RANGE,
      trucks: [truck('T1', 'MH12AB1234')],
      fuelLogs: [log({ truck_id: 'T1', filled_on: '2026-11-10', litres: 40, total_amount: 4000, odometer_km: 1000 })],
      tyres: [],
      tyreEvents: [],
      expenses: [
        expense({ truck_id: 'T1', spent_on: '2026-11-13', category: 'fuel', amount_paise: 150050 }),
        // Outside the range: excluded.
        expense({ truck_id: 'T1', spent_on: '2026-12-01', category: 'fuel', amount_paise: 99900 }),
      ],
    })
    // Fuel logs and fuel expense entries have no shared reference, so both are summed (no dedupe).
    expect(report.rows[0]).toMatchObject({ litres: 40, fuelCost: 5500.5, otherExpensesCost: 0, totalCost: 5500.5 })
    expect(report.totals.fuelCost).toBe(5500.5)
  })

  it('attributes a moved tyre purchase once, to the truck of its first fit in the range', () => {
    const report = truckCostReport({
      ...RANGE,
      trucks: [truck('T1', 'MH12AB1234'), truck('T2', 'MH14CD5678')],
      fuelLogs: [],
      tyres: [tyre('TY1', 15000)],
      tyreEvents: [
        // Listed out of order on purpose: T1 is the first fit by date.
        fit('TY1', 'T2', '2026-11-20'),
        fit('TY1', 'T1', '2026-11-05'),
      ],
      expenses: [],
    })
    expect(report.rows.find((r) => r.truckId === 'T1')!.tyrePurchaseCost).toBe(15000)
    expect(report.rows.find((r) => r.truckId === 'T2')!.tyrePurchaseCost).toBe(0)
    expect(report.totals.tyrePurchaseCost).toBe(15000)
  })

  it('puts a tyre bought in the range and never fitted in it into the Unfitted row', () => {
    const report = truckCostReport({
      ...RANGE,
      trucks: [truck('T1', 'MH12AB1234')],
      fuelLogs: [],
      tyres: [
        { ...tyre('TY2', 9000), purchase_date: '2026-11-15' },
        // Bought before the range and never fitted in it: not a purchase of this period.
        tyre('TY3', 7000),
      ],
      tyreEvents: [],
      expenses: [],
    })
    expect(report.rows.map((r) => r.rcNumber)).toEqual(['MH12AB1234', 'Unfitted'])
    expect(report.rows[1]).toMatchObject({ tyrePurchaseCost: 9000, totalCost: 9000, kmRun: 0, costPerKm: null })
    expect(report.totals.tyrePurchaseCost).toBe(9000)
  })

  it('counts a tyre once even when it is fitted, removed and refitted in the range', () => {
    const report = truckCostReport({
      ...RANGE,
      trucks: [truck('T1', 'MH12AB1234')],
      fuelLogs: [],
      tyres: [tyre('TY1', 18000.25)],
      tyreEvents: [
        // Removed and fitted again inside the range: still one purchase.
        fit('TY1', 'T1', '2026-11-02'),
        { ...fit('TY1', 'T1', '2026-11-20'), event: 'remove' },
        fit('TY1', 'T1', '2026-11-25'),
        // Fitted on another truck: not T1's cost.
        fit('TY1', 'T9', '2026-11-26'),
      ],
      expenses: [],
    })
    expect(report.rows[0].tyrePurchaseCost).toBe(18000.25)
    expect(report.totals.tyrePurchaseCost).toBe(18000.25)
  })

  it('treats non-finite numbers as zero instead of poisoning the row', () => {
    const report = truckCostReport({
      ...RANGE,
      trucks: [truck('T1', 'MH12AB1234')],
      fuelLogs: [
        log({ truck_id: 'T1', filled_on: '2026-11-01', litres: 20, total_amount: 2000, odometer_km: 1000 }),
        log({ truck_id: 'T1', filled_on: '2026-11-02', litres: NaN, total_amount: NaN, odometer_km: NaN }),
        log({ truck_id: 'T1', filled_on: '2026-11-03', litres: 10, total_amount: 1000, odometer_km: 1600 }),
      ],
      tyres: [tyre('TY1', NaN)],
      tyreEvents: [fit('TY1', 'T1', '2026-11-05')],
      expenses: [expense({ truck_id: 'T1', spent_on: '2026-11-06', amount_paise: NaN })],
    })
    expect(report.rows[0]).toMatchObject({ litres: 30, fuelCost: 3000, otherExpensesCost: 0, tyrePurchaseCost: 0, kmRun: 600 })
  })

  it('orders rows by RC number regardless of truck input order', () => {
    const report = truckCostReport({
      ...RANGE,
      trucks: [truck('T3', 'MH30ZZ0003'), truck('T1', 'MH10AA0001'), truck('T2', 'MH20BB0002')],
      fuelLogs: [],
      tyres: [],
      tyreEvents: [],
      expenses: [],
    })
    expect(report.rows.map((r) => r.rcNumber)).toEqual(['MH10AA0001', 'MH20BB0002', 'MH30ZZ0003'])
  })
})

describe('truckCostReportCsv', () => {
  it('renders a header, one line per truck and a TOTAL line', () => {
    const csv = truckCostReportCsv(truckCostReport({ ...RANGE, trucks: [], fuelLogs: [], tyres: [], tyreEvents: [], expenses: [] }))
    expect(csv).toBe(
      'Truck,Litres,Fuel cost (logs + expense entries) (INR),Other expenses (INR),Tyre purchases (attributed to first truck fitted) (INR),Total cost (INR),Km run,Cost per km (INR)\r\n' +
        'TOTAL,0.00,0.00,0.00,0.00,0.00,0,\r\n'
    )
  })

  it('escapes an RC number containing a comma and one starting with =', () => {
    const csv = truckCostReportCsv(
      truckCostReport({
        ...RANGE,
        trucks: [truck('T1', 'MH12,AB1234'), truck('T2', '=SUM(A1:A2)')],
        fuelLogs: [
          log({ truck_id: 'T1', filled_on: '2026-11-01', litres: 40, total_amount: 4000, odometer_km: 1000 }),
          log({ truck_id: 'T1', filled_on: '2026-11-30', litres: 50, total_amount: 5000, odometer_km: 1600 }),
        ],
        tyres: [],
        tyreEvents: [],
        expenses: [expense({ truck_id: 'T2', spent_on: '2026-11-10', amount_paise: 12345 })],
      })
    )
    const lines = csv.split('\r\n')
    // The = RC sorts first and gets the formula-guard quote prefix; the comma RC is quoted.
    expect(lines[1]).toBe("'=SUM(A1:A2),0.00,0.00,123.45,0.00,123.45,0,")
    expect(lines[2]).toBe('"MH12,AB1234",90.00,9000.00,0.00,0.00,9000.00,600,15.00')
    expect(lines[3]).toBe('TOTAL,90.00,9000.00,123.45,0.00,9123.45,600,15.21')
    expect(csv.endsWith('\r\n')).toBe(true)
  })
})
