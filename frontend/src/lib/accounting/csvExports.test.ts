import { describe, expect, it } from 'vitest'
import { buildBusyCsv, busyDate, BUSY_HEADER } from './busyCsv'
import { buildGenericLedgerCsv, GENERIC_LEDGER_HEADER } from './genericLedgerCsv'
import { AccountingExportError, type Voucher } from './voucherModel'
import { paiseToPlain } from '../payrollCsv'

/** Parses the CRLF CSV these builders write; handles quoted cells with commas, quotes and newlines. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"'
        i++
      } else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
      i++
    } else cell += ch
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows
}

const VOUCHERS: Voucher[] = [
  {
    reference: 'expense-e1',
    type: 'Payment',
    date: '2026-11-03',
    narration: 'Fuel, diesel "40 L"',
    lines: [
      { ledger: 'Fuel expense', side: 'debit', amountPaise: 123450 },
      { ledger: 'Cash', side: 'credit', amountPaise: 123450 },
    ],
  },
  {
    reference: 'payroll-x',
    type: 'Journal',
    date: '2026-10-31',
    narration: 'Driver pay',
    lines: [
      { ledger: 'Driver salary expense', side: 'debit', amountPaise: 1999 },
      { ledger: 'Driver advances', side: 'credit', amountPaise: 1000 },
      { ledger: 'Driver payable', side: 'credit', amountPaise: 999 },
    ],
  },
]

/** Sums debit and credit per voucher reference from parsed rows; both must match. */
function assertBalancedRows(rows: string[][], debitCol: number, creditCol: number, refCol: number) {
  const totals = new Map<string, { dr: number; cr: number }>()
  for (const r of rows) {
    const t = totals.get(r[refCol]) ?? { dr: 0, cr: 0 }
    t.dr += Math.round(Number(r[debitCol] || 0) * 100)
    t.cr += Math.round(Number(r[creditCol] || 0) * 100)
    totals.set(r[refCol], t)
  }
  for (const [ref, t] of totals) expect({ ref, ...t, balanced: t.dr === t.cr }).toEqual({ ref, dr: t.dr, cr: t.cr, balanced: true })
}

describe('buildBusyCsv', () => {
  it('writes the Busy header, one row per ledger line, and DD-MM-YYYY dates', () => {
    const rows = parseCsv(buildBusyCsv(VOUCHERS))
    expect(rows[0]).toEqual(BUSY_HEADER)
    expect(rows).toHaveLength(1 + 5)
    expect(rows[1]).toEqual(['03-11-2026', 'Payment', 'expense-e1', 'Fuel expense', '1234.50', '', 'Fuel, diesel "40 L"'])
    expect(rows[2]).toEqual(['03-11-2026', 'Payment', 'expense-e1', 'Cash', '', '1234.50', 'Fuel, diesel "40 L"'])
  })

  it('every voucher balances in the file', () => {
    const rows = parseCsv(buildBusyCsv(VOUCHERS)).slice(1)
    assertBalancedRows(rows, 4, 5, 2)
  })

  it('neutralises formula-looking narrations and ledger names', () => {
    const v: Voucher = {
      ...VOUCHERS[0],
      narration: '=HYPERLINK("http://x")',
      lines: [
        { ledger: '+Cash', side: 'debit', amountPaise: 100 },
        { ledger: '@Bank', side: 'credit', amountPaise: 100 },
      ],
    }
    const text = buildBusyCsv([v])
    expect(text).toContain(`"'=HYPERLINK(""http://x"")"`)
    expect(text).toContain(`'+Cash`)
    expect(text).toContain(`'@Bank`)
  })

  it('returns just the header for empty input', () => {
    expect(buildBusyCsv([])).toBe(BUSY_HEADER.join(',') + '\r\n')
  })

  it('refuses an unbalanced voucher', () => {
    const bad: Voucher = { ...VOUCHERS[0], lines: [VOUCHERS[0].lines[0]] }
    expect(() => buildBusyCsv([bad])).toThrow(AccountingExportError)
  })

  it('formats dates DD-MM-YYYY', () => {
    expect(busyDate('2026-11-30')).toBe('30-11-2026')
  })
})

describe('buildGenericLedgerCsv', () => {
  it('writes the generic header and one row per line with ISO dates', () => {
    const rows = parseCsv(buildGenericLedgerCsv(VOUCHERS))
    expect(rows[0]).toEqual(GENERIC_LEDGER_HEADER)
    expect(GENERIC_LEDGER_HEADER).toEqual(['date', 'voucher_type', 'ledger', 'debit', 'credit', 'narration', 'reference'])
    expect(rows[1]).toEqual(['2026-11-03', 'Payment', 'Fuel expense', '1234.50', '', 'Fuel, diesel "40 L"', 'expense-e1'])
    expect(rows).toHaveLength(1 + 5)
  })

  it('every voucher balances in the file', () => {
    const rows = parseCsv(buildGenericLedgerCsv(VOUCHERS)).slice(1)
    assertBalancedRows(rows, 3, 4, 6)
  })

  it('guards every formula trigger character in text cells', () => {
    for (const trigger of ['=1+1', '+91 98', '-5', '@SUM(A1)', '\tcmd', '\rcmd']) {
      const v: Voucher = { ...VOUCHERS[1], narration: trigger }
      const row = parseCsv(buildGenericLedgerCsv([v]))[1]
      expect(row[5].startsWith("'")).toBe(true)
    }
  })

  it('keeps plain narrations unchanged', () => {
    expect(parseCsv(buildGenericLedgerCsv([VOUCHERS[1]]))[1][5]).toBe('Driver pay')
  })

  it('returns just the header for empty input', () => {
    expect(buildGenericLedgerCsv([])).toBe(GENERIC_LEDGER_HEADER.join(',') + '\r\n')
  })

  it('refuses an unbalanced voucher', () => {
    const bad: Voucher = { ...VOUCHERS[0], lines: [{ ...VOUCHERS[0].lines[0], amountPaise: 0 }, VOUCHERS[0].lines[1]] }
    expect(() => buildGenericLedgerCsv([bad])).toThrow(AccountingExportError)
  })
})

describe('paise-safe decimal output', () => {
  it('prints paise as exact two-decimal rupees', () => {
    expect(paiseToPlain(1999)).toBe('19.99')
    expect(paiseToPlain(5)).toBe('0.05')
    expect(paiseToPlain(1)).toBe('0.01')
    expect(paiseToPlain(100000)).toBe('1000.00')
    expect(paiseToPlain(123450)).toBe('1234.50')
  })
  it('keeps exact sums for values that floats get wrong', () => {
    const v: Voucher = {
      reference: 'r',
      type: 'Payment',
      date: '2026-11-01',
      narration: 'n',
      lines: [
        { ledger: 'A', side: 'debit', amountPaise: 1999 },
        { ledger: 'B', side: 'credit', amountPaise: 1999 },
      ],
    }
    expect(parseCsv(buildGenericLedgerCsv([v]))[1][3]).toBe('19.99')
  })
})
