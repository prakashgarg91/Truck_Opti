import { describe, expect, it } from 'vitest'
import { AccountingExportError, isIsoDate, validateVouchers, voucherProblems, type Voucher } from './voucherModel'

const balanced: Voucher = {
  reference: 'ref-1',
  type: 'Payment',
  date: '2026-11-30',
  narration: 'Diesel',
  lines: [
    { ledger: 'Fuel expense', side: 'debit', amountPaise: 1999 },
    { ledger: 'Cash', side: 'credit', amountPaise: 1999 },
  ],
}

describe('isIsoDate', () => {
  it('accepts real calendar dates only', () => {
    expect(isIsoDate('2026-11-30')).toBe(true)
    expect(isIsoDate('2024-02-29')).toBe(true)
    expect(isIsoDate('2026-02-29')).toBe(false)
    expect(isIsoDate('2026-13-01')).toBe(false)
    expect(isIsoDate('30-11-2026')).toBe(false)
    expect(isIsoDate('')).toBe(false)
  })
})

describe('voucherProblems', () => {
  it('reports nothing for a balanced voucher', () => {
    expect(voucherProblems(balanced)).toEqual([])
  })

  it('reports an unbalanced voucher with both totals in paise', () => {
    const v = { ...balanced, lines: [balanced.lines[0], { ledger: 'Cash', side: 'credit' as const, amountPaise: 1998 }] }
    expect(voucherProblems(v)[0]).toBe('Voucher ref-1 does not balance: debits 1999 paise, credits 1998 paise.')
  })

  it('rejects non-integer, zero, negative and unsafe amounts', () => {
    for (const amountPaise of [0, -5, 10.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
      const v = { ...balanced, lines: [{ ...balanced.lines[0], amountPaise }, balanced.lines[1]] }
      expect(voucherProblems(v).join(' ')).toMatch(/positive whole number of paise|too large/)
    }
  })

  it('rejects a blank reference, bad date, blank ledger and a missing side', () => {
    expect(voucherProblems({ ...balanced, reference: '  ' })).toContain('A voucher has no reference.')
    expect(voucherProblems({ ...balanced, date: '2026-02-30' })[0]).toContain('invalid date')
    expect(voucherProblems({ ...balanced, lines: [{ ...balanced.lines[0], ledger: ' ' }, balanced.lines[1]] })[0]).toContain('without a ledger name')
    expect(voucherProblems({ ...balanced, lines: [{ ...balanced.lines[0], side: 'both' as never }, balanced.lines[1]] })[0]).toContain('unknown side')
  })
})

describe('validateVouchers', () => {
  it('passes an empty list and throws the first problem for an unbalanced voucher', () => {
    expect(() => validateVouchers([])).not.toThrow()
    const bad = { ...balanced, lines: [balanced.lines[0]] }
    expect(() => validateVouchers([balanced, bad])).toThrow(AccountingExportError)
  })
})
