import { describe, expect, it } from 'vitest'
import { buildAccountingFile } from './index'
import { AccountingExportError, type Voucher } from './voucherModel'

const VOUCHER: Voucher = {
  reference: 'expense-e1',
  type: 'Payment',
  date: '2026-11-03',
  narration: 'Fuel',
  lines: [
    { ledger: 'Fuel expense', side: 'debit', amountPaise: 500 },
    { ledger: 'Cash', side: 'credit', amountPaise: 500 },
  ],
}
const OPTIONS = { companyName: 'Co', from: '2026-11-01', to: '2026-11-30' }

describe('buildAccountingFile', () => {
  it('names and types each format', () => {
    expect(buildAccountingFile('tally', [VOUCHER], OPTIONS)).toMatchObject({
      filename: 'tally-vouchers-2026-11-01-to-2026-11-30.xml',
      mimeType: 'application/xml;charset=utf-8',
    })
    expect(buildAccountingFile('busy', [VOUCHER], OPTIONS)).toMatchObject({
      filename: 'busy-vouchers-2026-11-01-to-2026-11-30.csv',
      mimeType: 'text/csv;charset=utf-8',
    })
    expect(buildAccountingFile('generic', [VOUCHER], OPTIONS)).toMatchObject({
      filename: 'ledger-2026-11-01-to-2026-11-30.csv',
      mimeType: 'text/csv;charset=utf-8',
    })
  })

  it('passes the company name to Tally only', () => {
    expect(buildAccountingFile('tally', [VOUCHER], OPTIONS).content).toContain('<SVCURRENTCOMPANY>Co</SVCURRENTCOMPANY>')
    expect(buildAccountingFile('generic', [VOUCHER], { ...OPTIONS, companyName: '' }).content).toContain('expense-e1')
  })

  it('throws for an unbalanced voucher in every format', () => {
    const bad: Voucher = { ...VOUCHER, lines: [VOUCHER.lines[0]] }
    for (const format of ['tally', 'busy', 'generic'] as const) {
      expect(() => buildAccountingFile(format, [bad], OPTIONS)).toThrow(AccountingExportError)
    }
  })
})
