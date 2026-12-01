import { describe, expect, it } from 'vitest'
import { expenseSummaryCsv, expenseSummaryReport, type ExpenseSummaryReport } from './expenseSummaryReport'
import type { ExpenseRow, TruckRow } from '../../services/agencyExpensesApi'
import type { FuelLogRow } from '../../services/agencyFleetCareApi'

const truck = (id: string, rcNumber: string): TruckRow => ({ id, rc_number: rcNumber, vehicle_type: 'tipper' })

const expense = (over: Partial<ExpenseRow> & Pick<ExpenseRow, 'truck_id' | 'spent_on'>): ExpenseRow => ({
  id: 'exp',
  category: 'toll',
  amount_paise: 0,
  note: null,
  created_at: '2026-11-01T00:00:00Z',
  ...over,
})

const fuelLog = (over: Partial<FuelLogRow> & Pick<FuelLogRow, 'truck_id' | 'filled_on'>): FuelLogRow => ({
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

const RANGE = { from: '2026-11-01', to: '2026-12-31' }

const rowOf = (report: ExpenseSummaryReport, category: string) => {
  const row = report.rows.find((r) => r.category === category)
  if (!row) throw new Error(`missing category row: ${category}`)
  return row
}

describe('expenseSummaryReport', () => {
  it('returns the month skeleton with all-zero rows and no trucks for empty input', () => {
    const report = expenseSummaryReport({ ...RANGE, trucks: [], expenses: [], fuelLogs: [] })
    expect(report.months).toEqual(['2026-11', '2026-12'])
    expect(report.rows.map((r) => r.category)).toEqual([
      'fuel',
      'toll',
      'maintenance',
      'driver_allowance',
      'insurance',
      'permit',
      'other',
      'fuel_log',
    ])
    expect(report.rows.every((r) => r.cells.length === 2 && r.cells.every((c) => c === 0) && r.totalPaise === 0)).toBe(true)
    expect(report.monthTotals).toEqual([0, 0])
    expect(report.totalPaise).toBe(0)
    expect(report.topTrucks).toEqual([])

    // Malformed input: missing arrays and a null request must not throw either.
    expect(() => expenseSummaryReport(RANGE)).not.toThrow()
    expect(() => expenseSummaryReport(null)).not.toThrow()
    expect(expenseSummaryReport(null).rows).toHaveLength(8)
  })

  it('keeps both boundary days, splits months and excludes days outside the range', () => {
    const report = expenseSummaryReport({
      ...RANGE,
      trucks: [truck('T1', 'MH12AB1234')],
      expenses: [
        expense({ truck_id: 'T1', spent_on: '2026-10-31', amount_paise: 11111 }),
        expense({ truck_id: 'T1', spent_on: '2026-11-01', amount_paise: 10001 }),
        expense({ truck_id: 'T1', spent_on: '2026-11-30', amount_paise: 20002 }),
        expense({ truck_id: 'T1', spent_on: '2026-12-01', amount_paise: 30003 }),
        expense({ truck_id: 'T1', spent_on: '2026-12-31', amount_paise: 40004 }),
        expense({ truck_id: 'T1', spent_on: '2027-01-01', amount_paise: 55555 }),
      ],
      fuelLogs: [fuelLog({ truck_id: 'T1', filled_on: '2026-11-15', total_amount: 4017.5 })],
    })
    expect(rowOf(report, 'toll').cells).toEqual([30003, 70007])
    expect(rowOf(report, 'fuel_log').cells).toEqual([401750, 0])
    expect(report.monthTotals).toEqual([431753, 70007])
    expect(report.totalPaise).toBe(501760)
  })

  it('derives whole month columns even when the range starts and ends mid-month', () => {
    const report = expenseSummaryReport({
      from: '2026-11-15',
      to: '2026-12-10',
      trucks: [],
      expenses: [expense({ truck_id: null, spent_on: '2026-12-01', amount_paise: 500 })],
      fuelLogs: [],
    })
    expect(report.months).toEqual(['2026-11', '2026-12'])
    expect(rowOf(report, 'toll').cells).toEqual([0, 500])
  })

  it('groups a category outside the expected list into other', () => {
    const wash = { ...expense({ truck_id: null, spent_on: '2026-11-05', amount_paise: 2600 }), category: 'wash' }
    const report = expenseSummaryReport({
      ...RANGE,
      trucks: [],
      expenses: [
        wash as ExpenseRow,
        expense({ truck_id: null, spent_on: '2026-11-06', category: 'other', amount_paise: 1700 }),
      ],
      fuelLogs: [],
    })
    expect(report.rows).toHaveLength(8)
    expect(report.rows.map((r) => r.category)).not.toContain('wash')
    expect(rowOf(report, 'other').cells).toEqual([4300, 0])
    expect(rowOf(report, 'other').totalPaise).toBe(4300)
  })

  it('adds every total exactly in integer paise', () => {
    // Ten fills of 0.10 rupees: 0.1 is not exact in binary, but paise must be.
    const logs = Array.from({ length: 10 }, (_, i) =>
      fuelLog({ truck_id: 'T1', filled_on: `2026-11-${String(i + 1).padStart(2, '0')}`, total_amount: 0.1 })
    )
    const report = expenseSummaryReport({
      ...RANGE,
      trucks: [truck('T1', 'MH12AB1234')],
      expenses: [
        expense({ truck_id: 'T1', spent_on: '2026-11-02', category: 'fuel', amount_paise: 99995 }),
        expense({ truck_id: 'T1', spent_on: '2026-12-02', category: 'maintenance', amount_paise: 33333 }),
        expense({ truck_id: 'T1', spent_on: '2026-12-03', category: 'maintenance', amount_paise: 33333 }),
        expense({ truck_id: 'T1', spent_on: '2026-12-04', category: 'maintenance', amount_paise: 33334 }),
      ],
      fuelLogs: logs,
    })
    expect(rowOf(report, 'fuel_log').totalPaise).toBe(100)
    expect(report.monthTotals).toEqual([100095, 100000])
    const cellSum = report.rows.reduce((acc, r) => acc + r.cells.reduce((a, c) => a + c, 0), 0)
    expect(cellSum).toBe(report.totalPaise)
    expect(report.rows.reduce((acc, r) => acc + r.totalPaise, 0)).toBe(report.totalPaise)
    expect(report.monthTotals.reduce((acc, v) => acc + v, 0)).toBe(report.totalPaise)
    expect(report.totalPaise).toBe(200095)
  })

  it('keeps expense-category fuel separate from fuel-page fuel_log money', () => {
    const report = expenseSummaryReport({
      ...RANGE,
      trucks: [truck('T1', 'MH12AB1234')],
      expenses: [expense({ truck_id: 'T1', spent_on: '2026-11-05', category: 'fuel', amount_paise: 123456 })],
      fuelLogs: [fuelLog({ truck_id: 'T1', filled_on: '2026-11-06', total_amount: 789 })],
    })
    expect(rowOf(report, 'fuel').totalPaise).toBe(123456)
    expect(rowOf(report, 'fuel_log').totalPaise).toBe(78900)
    expect(report.totalPaise).toBe(202356)
  })

  it('ranks the top five trucks by total expense and breaks ties by RC number', () => {
    const report = expenseSummaryReport({
      ...RANGE,
      trucks: [
        truck('T1', 'MH30ZZ0003'),
        truck('T2', 'MH10AA0001'),
        truck('T3', 'MH20BB0002'),
        truck('T4', 'MH40CC0004'), // tied with T1 on 700 paise
        truck('T5', 'MH50DD0005'),
        truck('T6', 'MH60EE0006'),
        truck('T7', 'MH70FF0007'), // seventh spender: drops off
        truck('T0', 'MH99XY0009'), // rostered but idle: never listed
      ],
      expenses: [
        expense({ truck_id: 'T1', spent_on: '2026-11-01', amount_paise: 700 }),
        expense({ truck_id: 'T2', spent_on: '2026-11-01', amount_paise: 900 }),
        expense({ truck_id: 'T3', spent_on: '2026-11-01', amount_paise: 800 }),
        expense({ truck_id: 'T4', spent_on: '2026-11-01', amount_paise: 700 }),
        expense({ truck_id: 'T5', spent_on: '2026-11-01', amount_paise: 600 }),
        expense({ truck_id: 'T6', spent_on: '2026-11-01', amount_paise: 500 }),
        expense({ truck_id: 'T7', spent_on: '2026-11-01', amount_paise: 100 }),
        expense({ truck_id: 'T8', spent_on: '2026-11-01', amount_paise: 9900 }), // not on the roster
        expense({ truck_id: null, spent_on: '2026-11-01', amount_paise: 50000 }), // no truck: matrix only
      ],
      fuelLogs: [fuelLog({ truck_id: 'T2', filled_on: '2026-11-02', total_amount: 50 })],
    })
    expect(report.topTrucks).toHaveLength(5)
    expect(report.topTrucks.map((t) => t.rcNumber)).toEqual([
      'T8',
      'MH10AA0001',
      'MH20BB0002',
      'MH30ZZ0003',
      'MH40CC0004',
    ])
    expect(report.topTrucks[0]).toEqual({ truckId: 'T8', rcNumber: 'T8', totalPaise: 9900 })
    expect(report.topTrucks[1].totalPaise).toBe(5900) // 900 paise expense + 5000 paise fuel log
    // The null-truck expense still counts in the matrix totals.
    expect(report.totalPaise).toBe(69200)
  })

  it('falls back to the months seen in the data when the range span is absurd', () => {
    const report = expenseSummaryReport({
      from: '2000-01-01',
      to: '2099-12-31',
      trucks: [],
      expenses: [expense({ truck_id: null, spent_on: '2026-11-05', amount_paise: 100 })],
      fuelLogs: [],
    })
    expect(report.months).toEqual(['2026-11'])
    expect(report.totalPaise).toBe(100)
  })

  it('treats non-finite amounts as zero and skips rows without a usable day', () => {
    const report = expenseSummaryReport({
      ...RANGE,
      trucks: [truck('T1', 'MH12AB1234')],
      expenses: [
        expense({ truck_id: 'T1', spent_on: '2026-11-01', amount_paise: NaN }),
        expense({ truck_id: 'T1', spent_on: '', amount_paise: 1000 }),
        expense({ truck_id: 'T1', spent_on: '2026-11-02', amount_paise: 2000 }),
      ],
      fuelLogs: [fuelLog({ truck_id: 'T1', filled_on: '2026-11-03', total_amount: NaN })],
    })
    expect(report.totalPaise).toBe(2000)
    expect(rowOf(report, 'toll').cells).toEqual([2000, 0])

    // An unparseable range matches nothing, so no month columns either.
    const broken = expenseSummaryReport({
      from: 'oops',
      to: 'nope',
      expenses: [expense({ truck_id: null, spent_on: '2026-11-05', amount_paise: 100 })],
    })
    expect(broken.months).toEqual([])
    expect(broken.totalPaise).toBe(0)
  })
})

describe('expenseSummaryCsv', () => {
  it('renders the empty report as a zero matrix with a TOTAL row and an empty top-truck section', () => {
    const csv = expenseSummaryCsv(expenseSummaryReport({ ...RANGE, trucks: [], expenses: [], fuelLogs: [] }))
    expect(csv).toBe(
      'Category,2026-11,2026-12,Total (INR)\r\n' +
        'fuel,0.00,0.00,0.00\r\n' +
        'toll,0.00,0.00,0.00\r\n' +
        'maintenance,0.00,0.00,0.00\r\n' +
        'driver_allowance,0.00,0.00,0.00\r\n' +
        'insurance,0.00,0.00,0.00\r\n' +
        'permit,0.00,0.00,0.00\r\n' +
        'other,0.00,0.00,0.00\r\n' +
        'fuel_log,0.00,0.00,0.00\r\n' +
        'TOTAL,0.00,0.00,0.00\r\n' +
        '\r\n' +
        'Truck,Total expense (INR)\r\n'
    )
  })

  it('renders cells as plain rupees and escapes risky RC numbers', () => {
    const report = expenseSummaryReport({
      from: '2026-11-01',
      to: '2026-11-30',
      trucks: [truck('T1', 'MH12,AB1234'), truck('T2', '=SUM(A1:A2)')],
      expenses: [
        expense({ truck_id: 'T1', spent_on: '2026-11-05', amount_paise: 12345 }),
        expense({ truck_id: 'T2', spent_on: '2026-11-06', amount_paise: 1 }),
      ],
      fuelLogs: [fuelLog({ truck_id: 'T1', filled_on: '2026-11-07', total_amount: 40.17 })],
    })
    const csv = expenseSummaryCsv(report)
    const lines = csv.split('\r\n')
    expect(lines[0]).toBe('Category,2026-11,Total (INR)')
    expect(lines[1]).toBe('fuel,0.00,0.00')
    expect(lines[2]).toBe('toll,123.46,123.46')
    expect(lines[8]).toBe('fuel_log,40.17,40.17')
    expect(lines[9]).toBe('TOTAL,163.63,163.63')
    expect(lines[10]).toBe('')
    expect(lines[11]).toBe('Truck,Total expense (INR)')
    // The comma RC is quoted; the formula-shaped RC gets the quote prefix.
    expect(lines[12]).toBe('"MH12,AB1234",163.62')
    expect(lines[13]).toBe("'=SUM(A1:A2),0.01")
    expect(csv.endsWith('\r\n')).toBe(true)
  })
})
