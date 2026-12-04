import { describe, expect, it } from 'vitest'
import { driverAdvanceSummary, payableAgeBucket, payablesReport, payableDaysBetween, type PayableBillInput } from './payablesReport'

const bill = (over: Partial<PayableBillInput> = {}): PayableBillInput => ({
  id: 'b1',
  vendor_id: 'v1',
  bill_date: '2026-11-01',
  amount_paise: 100000,
  paid_paise: 0,
  status: 'open',
  ...over,
})

describe('payableAgeBucket', () => {
  it('uses inclusive edges 0-30, 31-60, 61-90 and 90+', () => {
    expect(payableAgeBucket(0)).toBe('days0to30')
    expect(payableAgeBucket(30)).toBe('days0to30')
    expect(payableAgeBucket(31)).toBe('days31to60')
    expect(payableAgeBucket(60)).toBe('days31to60')
    expect(payableAgeBucket(61)).toBe('days61to90')
    expect(payableAgeBucket(90)).toBe('days61to90')
    expect(payableAgeBucket(91)).toBe('days90plus')
  })
})

describe('payableDaysBetween', () => {
  it('counts whole days and rejects malformed or impossible dates', () => {
    expect(payableDaysBetween('2026-11-01', '2026-12-01')).toBe(30)
    expect(payableDaysBetween('2026-12-01', '2026-11-01')).toBe(-30)
    expect(payableDaysBetween('2026-02-30', '2026-03-01')).toBeNull()
    expect(payableDaysBetween('', '2026-03-01')).toBeNull()
  })
})

describe('payablesReport', () => {
  const asOf = '2026-12-04'

  it('ages each open bill by its bill date and sums per vendor and in total', () => {
    const report = payablesReport({
      asOf,
      vendors: [{ id: 'v1', name: 'Ramesh Trucks' }, { id: 'v2', name: 'Sharma Logistics' }],
      bills: [
        bill({ id: 'a', vendor_id: 'v1', bill_date: '2026-11-20', amount_paise: 50000 }), // 14 days: 0-30
        bill({ id: 'b', vendor_id: 'v1', bill_date: '2026-10-01', amount_paise: 70000 }), // 64 days: 61-90
        bill({ id: 'c', vendor_id: 'v2', bill_date: '2026-06-01', amount_paise: 90000 }), // 186 days: 90+
      ],
    })
    expect(report.totals.openBills).toBe(3)
    expect(report.totals.outstandingPaise).toBe(210000)
    expect(report.totals.buckets).toEqual({ days0to30: 50000, days31to60: 0, days61to90: 70000, days90plus: 90000 })
    expect(report.rows.map((r) => r.vendorName)).toEqual(['Ramesh Trucks', 'Sharma Logistics'])
    expect(report.rows[0].outstandingPaise).toBe(120000)
    expect(report.rows[0].buckets.days61to90).toBe(70000)
  })

  it('counts only the unpaid balance of part-paid bills and skips paid and cancelled bills', () => {
    const report = payablesReport({
      asOf,
      vendors: [{ id: 'v1', name: 'V' }],
      bills: [
        bill({ id: 'p', status: 'part_paid', amount_paise: 100000, paid_paise: 40000, bill_date: '2026-11-25' }),
        bill({ id: 'paid', status: 'paid', amount_paise: 999, paid_paise: 999 }),
        bill({ id: 'gone', status: 'cancelled', amount_paise: 999 }),
        bill({ id: 'full', status: 'open', amount_paise: 5000, paid_paise: 5000 }),
      ],
    })
    expect(report.totals.openBills).toBe(1)
    expect(report.totals.outstandingPaise).toBe(60000)
  })

  it('clamps a bill dated after the as-of day to 0-30 and never reports a negative balance', () => {
    const report = payablesReport({
      asOf,
      vendors: [{ id: 'v1', name: 'V' }],
      bills: [bill({ bill_date: '2026-12-10', amount_paise: 30000, paid_paise: 90000 }), bill({ id: 'future', bill_date: '2026-12-10', amount_paise: 30000 })],
    })
    expect(report.totals.outstandingPaise).toBe(30000)
    expect(report.totals.buckets.days0to30).toBe(30000)
  })

  it('leaves out bills whose date cannot be read and counts them', () => {
    const report = payablesReport({ asOf, vendors: [{ id: 'v1', name: 'V' }], bills: [bill({ bill_date: 'not-a-date' })] })
    expect(report.totals.outstandingPaise).toBe(0)
    expect(report.skippedBills).toBe(1)
  })

  it('names an unknown vendor and never throws on null or malformed input', () => {
    const report = payablesReport({ asOf, bills: [bill({ vendor_id: 'ghost' })], vendors: null })
    expect(report.rows[0].vendorName).toBe('Unknown vendor')
    expect(() => payablesReport(null as never)).not.toThrow()
    expect(payablesReport({ asOf: '', bills: null, vendors: null }).totals.outstandingPaise).toBe(0)
  })
})

describe('driverAdvanceSummary', () => {
  it('totals open advances by their unrecovered balance, per driver, largest first', () => {
    const summary = driverAdvanceSummary([
      { id: 'a1', driver_id: 'd1', amount_paise: 200000, recovered_paise: 50000, status: 'open' },
      { id: 'a2', driver_id: 'd2', amount_paise: 300000, recovered_paise: 0, status: 'open' },
      { id: 'a3', driver_id: 'd1', amount_paise: 100000, recovered_paise: 100000, status: 'recovered' },
      { id: 'a4', driver_id: 'd2', amount_paise: 40000, recovered_paise: 0, status: 'cancelled' },
    ])
    expect(summary.openAdvances).toBe(2)
    expect(summary.outstandingPaise).toBe(450000)
    expect(summary.byDriver).toEqual([
      { driverId: 'd2', outstandingPaise: 300000, openAdvances: 1 },
      { driverId: 'd1', outstandingPaise: 150000, openAdvances: 1 },
    ])
  })

  it('returns zeros for null input', () => {
    expect(driverAdvanceSummary(null)).toEqual({ openAdvances: 0, outstandingPaise: 0, byDriver: [] })
  })
})
