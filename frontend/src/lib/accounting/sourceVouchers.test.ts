import { describe, expect, it } from 'vitest'
import { expenseVouchers, payrollVouchers } from './sourceVouchers'
import { AccountingExportError, validateVouchers, voucherProblems, type Voucher } from './voucherModel'

const EXPENSES = [
  { id: 'e1', category: 'fuel', amountPaise: 123450, spentOn: '2026-11-03', truckLabel: 'MH12AB1234', note: 'Diesel, 40 L' },
  { id: 'e2', category: 'toll', amountPaise: 4999, spentOn: '2026-11-04', truckLabel: 'KA01CD5678', note: null },
  { id: 'e3', category: 'custom_thing', amountPaise: 100, spentOn: '2026-11-05', truckLabel: '', note: '  ' },
]

const PERIOD = { start: '2026-10-01', end: '2026-10-31' }

describe('expenseVouchers', () => {
  it('makes one balanced Payment voucher per expense with mapped ledgers', () => {
    const vouchers = expenseVouchers(EXPENSES)
    expect(vouchers).toHaveLength(3)
    const fuel = vouchers[0]
    expect(fuel.type).toBe('Payment')
    expect(fuel.reference).toBe('expense-e1')
    expect(fuel.date).toBe('2026-11-03')
    expect(fuel.narration).toBe('Fuel expense - MH12AB1234 - Diesel, 40 L')
    expect(fuel.lines).toEqual([
      { ledger: 'Fuel expense', side: 'debit', amountPaise: 123450 },
      { ledger: 'Cash', side: 'credit', amountPaise: 123450 },
    ])
    expect(vouchers[1].lines[0].ledger).toBe('Toll expense')
  })

  it('falls back to a generic ledger for an unknown category and drops blank detail', () => {
    const last = expenseVouchers(EXPENSES)[2]
    expect(last.lines[0].ledger).toBe('Agency expenses - custom_thing')
    expect(last.narration).toBe('Agency expenses - custom_thing')
  })

  it('balances every voucher it creates', () => {
    expect(() => validateVouchers(expenseVouchers(EXPENSES))).not.toThrow()
  })

  it('returns nothing for empty input', () => {
    expect(expenseVouchers([])).toEqual([])
  })
})

describe('payrollVouchers', () => {
  const paid = {
    driverId: 'd-1', driverLabel: 'Ravi Kumar', basePaise: 1500000, tripsPaise: 250050, advancesPaise: 200000,
    deductionsPaise: 50000, carriedInPaise: 0, netPaise: 1500050, shortfallPaise: 0,
  }
  // Earnings 10000, owed 50000 -> shortfall 40000 becomes a receivable.
  const short = {
    driverId: 'd-2', driverLabel: 'Asha', basePaise: 0, tripsPaise: 10000, advancesPaise: 50000,
    deductionsPaise: 0, carriedInPaise: 0, netPaise: 0, shortfallPaise: 40000,
  }
  // Earnings 100000, carried-in 40000 -> net 60000.
  const carried = {
    driverId: 'd-3', driverLabel: 'Imran', basePaise: 100000, tripsPaise: 0, advancesPaise: 0,
    deductionsPaise: 0, carriedInPaise: 40000, netPaise: 60000, shortfallPaise: 0,
  }

  it('builds one Journal voucher per driver dated the period end and balances each one', () => {
    const vouchers = payrollVouchers(PERIOD, [paid, short, carried])
    expect(vouchers.map((v) => v.reference)).toEqual([
      'payroll-2026-10-01-2026-10-31-d-1',
      'payroll-2026-10-01-2026-10-31-d-2',
      'payroll-2026-10-01-2026-10-31-d-3',
    ])
    expect(vouchers.every((v) => v.type === 'Journal' && v.date === '2026-10-31')).toBe(true)
    expect(() => validateVouchers(vouchers)).not.toThrow()
  })

  it('books earnings, recoveries and the net payable with the configured ledger names', () => {
    const [v] = payrollVouchers(PERIOD, [paid])
    expect(v.lines).toEqual([
      { ledger: 'Driver salary expense', side: 'debit', amountPaise: 1750050 },
      { ledger: 'Driver advances', side: 'credit', amountPaise: 200000 },
      { ledger: 'Driver deductions', side: 'credit', amountPaise: 50000 },
      { ledger: 'Driver payable', side: 'credit', amountPaise: 1500050 },
    ])
  })

  it('moves a shortfall into the receivable and clears a carried-in shortfall', () => {
    const [s, c] = payrollVouchers(PERIOD, [short, carried])
    expect(s.lines).toContainEqual({ ledger: 'Driver shortfall receivable', side: 'debit', amountPaise: 40000 })
    expect(c.lines).toContainEqual({ ledger: 'Driver shortfall receivable', side: 'credit', amountPaise: 40000 })
  })

  it('refuses a line whose net and shortfall do not tie to earnings and owed', () => {
    const broken = { ...paid, netPaise: 1 }
    const [v] = payrollVouchers(PERIOD, [broken])
    expect(() => validateVouchers([v])).toThrow(AccountingExportError)
    expect(voucherProblems(v)[0]).toContain('does not balance')
  })

  it('skips a driver with nothing to record and returns nothing for empty input', () => {
    const zero = { ...paid, basePaise: 0, tripsPaise: 0, advancesPaise: 0, deductionsPaise: 0, netPaise: 0 }
    expect(payrollVouchers(PERIOD, [zero])).toEqual([])
    expect(payrollVouchers(PERIOD, [])).toEqual([])
  })
})

describe('voucher fixtures stay valid', () => {
  it('flags a voucher with one line only', () => {
    const v: Voucher = { reference: 'x', type: 'Payment', date: '2026-11-01', narration: '', lines: [{ ledger: 'Cash', side: 'credit', amountPaise: 5 }] }
    expect(voucherProblems(v)[0]).toContain('at least one debit and one credit')
  })
})
