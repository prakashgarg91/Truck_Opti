// Generic ledger CSV for any accounting package or spreadsheet review: one row
// per ledger line with the header date,voucher_type,ledger,debit,credit,narration,reference.
// Pure. Amounts are plain decimal rupees ("1234.50"); the empty side is blank.

import { csvDocument, paiseToPlain } from './csvSafe'
import { validateVouchers, type Voucher } from './voucherModel'

export const GENERIC_LEDGER_HEADER = ['date', 'voucher_type', 'ledger', 'debit', 'credit', 'narration', 'reference']

export function buildGenericLedgerCsv(vouchers: Voucher[]): string {
  validateVouchers(vouchers)
  const rows: (string | number)[][] = []
  for (const v of vouchers) {
    for (const line of v.lines) {
      const debit = line.side === 'debit'
      rows.push([
        v.date,
        v.type,
        line.ledger.trim(),
        debit ? paiseToPlain(line.amountPaise) : '',
        debit ? '' : paiseToPlain(line.amountPaise),
        v.narration,
        v.reference,
      ])
    }
  }
  return csvDocument(GENERIC_LEDGER_HEADER, rows)
}
