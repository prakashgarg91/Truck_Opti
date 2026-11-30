// Busy voucher CSV: one row per ledger line, grouped by Voucher No. Pure.
// Dates are DD-MM-YYYY (the Indian convention Busy uses). The column layout is
// a common Busy voucher-import layout; confirm it against the Busy import
// template of the installed Busy version before relying on it.

import { csvDocument, paiseToPlain } from './csvSafe'
import { validateVouchers, type Voucher } from './voucherModel'

export const BUSY_HEADER = ['Date', 'Voucher Type', 'Voucher No', 'Ledger Name', 'Debit', 'Credit', 'Narration']

/** 2026-11-30 -> 30-11-2026. Input must already be validated. */
export function busyDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-')
  return `${d}-${m}-${y}`
}

export function buildBusyCsv(vouchers: Voucher[]): string {
  validateVouchers(vouchers)
  const rows: (string | number)[][] = []
  for (const v of vouchers) {
    for (const line of v.lines) {
      const debit = line.side === 'debit'
      rows.push([
        busyDate(v.date),
        v.type,
        v.reference,
        line.ledger.trim(),
        debit ? paiseToPlain(line.amountPaise) : '',
        debit ? '' : paiseToPlain(line.amountPaise),
        v.narration,
      ])
    }
  }
  return csvDocument(BUSY_HEADER, rows)
}
