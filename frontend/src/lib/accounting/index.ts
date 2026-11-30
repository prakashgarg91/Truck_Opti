// Accounting exports for the agency pages: one voucher model, three file formats.

import { buildBusyCsv } from './busyCsv'
import { buildGenericLedgerCsv } from './genericLedgerCsv'
import { buildTallyXml } from './tallyXml'
import type { Voucher } from './voucherModel'

export type AccountingFormat = 'tally' | 'busy' | 'generic'

export interface AccountingFile {
  filename: string
  mimeType: string
  content: string
}

export interface AccountingFileOptions {
  /** Tally only: the company name exactly as it appears in Tally. */
  companyName: string
  /** Period shown in the file name, YYYY-MM-DD. */
  from: string
  to: string
}

const FORMAT_LABEL: Record<AccountingFormat, string> = {
  tally: 'tally-vouchers',
  busy: 'busy-vouchers',
  generic: 'ledger',
}

/** Builds one downloadable accounting file. Throws AccountingExportError for invalid data. */
export function buildAccountingFile(format: AccountingFormat, vouchers: Voucher[], options: AccountingFileOptions): AccountingFile {
  const base = `${FORMAT_LABEL[format]}-${options.from}-to-${options.to}`
  if (format === 'tally') {
    return {
      filename: `${base}.xml`,
      mimeType: 'application/xml;charset=utf-8',
      content: buildTallyXml(vouchers, { companyName: options.companyName }),
    }
  }
  const content = format === 'busy' ? buildBusyCsv(vouchers) : buildGenericLedgerCsv(vouchers)
  return { filename: `${base}.csv`, mimeType: 'text/csv;charset=utf-8', content }
}

export { AccountingExportError, isIsoDate, validateVouchers, voucherProblems } from './voucherModel'
export type { LedgerLine, LedgerSide, Voucher, VoucherType } from './voucherModel'
export { DEFAULT_LEDGER_NAMES, expenseLedgerName } from './ledgers'
export type { LedgerNames } from './ledgers'
export { countSkippedInvoices, expenseVouchers, invoiceVouchers, payrollVouchers } from './sourceVouchers'
export type { ExpenseSource, InvoiceSkipCounts, InvoiceSource, InvoiceSourceStatus, PayrollLineSource } from './sourceVouchers'
export { buildTallyXml, tallyDate, xmlText } from './tallyXml'
export { buildBusyCsv, busyDate, BUSY_HEADER } from './busyCsv'
export { buildGenericLedgerCsv, GENERIC_LEDGER_HEADER } from './genericLedgerCsv'
